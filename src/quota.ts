import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { FLOW_KEY } from './flow.ts'
import type { CodexQuota, QuotaWindow } from './wire.ts'

// Never accept a destination, account or header from the browser or a custom route.
const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const UNAVAILABLE = { state: 'unavailable' } as const

/** How long a successful quota snapshot is reused before the next upstream read. */
export const QUOTA_TTL_MS = 5 * 60_000

/** Minimum gap between two user-forced upstream reads. */
export const MIN_FORCE_INTERVAL_MS = 10_000

/** Cooldowns for non-429 failures; all callers share them. */
export const FAILURE_BACKOFF_MS = 15_000
export const EXPIRED_BACKOFF_MS = 60_000

/** 429 without Retry-After starts at one minute and backs off exponentially. */
export const RATE_LIMIT_BASE_MS = 60_000
export const MAX_BACKOFF_MS = 15 * 60_000
const REQUEST_TIMEOUT_MS = 10_000

export interface QuotaReadOptions {
  /** User-initiated refresh: bypass the TTL but keep the rate-limit gate. */
  readonly force?: boolean
  /** Effective cache TTL for this read; defaults to QUOTA_TTL_MS. */
  readonly ttlMs?: number | undefined
  /**
   * Warm the source before a view needs it. A signed-out result is returned
   * without being committed, so it cannot start a cooldown before sign-in.
   */
  readonly prefetch?: boolean
}

interface AttemptOutcome {
  readonly quota: CodexQuota
  readonly retryAfterMs?: number | undefined
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function seconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 1e10
}

/** Project the standard Codex limits, not code reviews or model-specific extras. */
export function parseQuota(data: unknown, checkedAt: number): CodexQuota {
  if (!object(data) || !object(data.rate_limit)) return UNAVAILABLE
  const windows: QuotaWindow[] = []
  for (const kind of ['primary', 'secondary'] as const) {
    const raw = data.rate_limit[`${kind}_window`]
    if (!object(raw)) continue
    const used = raw.used_percent
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) continue
    const resetsAt = seconds(raw.reset_at) ? raw.reset_at * 1000
      : seconds(raw.reset_after_seconds) ? checkedAt + raw.reset_after_seconds * 1000 : null
    windows.push({
      kind,
      remaining: Math.round((100 - used) * 100) / 100,
      durationSeconds: seconds(raw.limit_window_seconds) ? raw.limit_window_seconds : null,
      resetsAt,
    })
  }
  return windows.length ? { state: 'ready', windows, checkedAt } : UNAVAILABLE
}

/** Race a promise against an abort signal so a stuck credential read cannot hang a refresh. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/** Parse Retry-After as delta-seconds or an HTTP date, bounded to the backoff ceiling. */
function retryAfterMs(response: Response, now: number): number | undefined {
  let raw: string | null = null
  try {
    raw = response.headers.get('retry-after')
  } catch {
    raw = null
  }
  if (raw === null || raw.trim() === '') return undefined
  const numeric = Number(raw)
  if (Number.isFinite(numeric) && numeric > 0) return Math.min(MAX_BACKOFF_MS, numeric * 1000)
  const date = Date.parse(raw)
  if (Number.isFinite(date)) {
    const delay = date - now
    if (delay > 0) return Math.min(MAX_BACKOFF_MS, delay)
  }
  return undefined
}

/**
 * The single host-side quota source.
 *
 * It caches the latest snapshot, coalesces concurrent reads into one upstream
 * request, serves cache hits to every consumer (auto-resume gate, settings,
 * composer ring), and gates forced/user refreshes with a minimum interval plus
 * shared 429/expiry/failure cooldowns. No snapshot is persisted.
 */
export class QuotaReader {
  private pending: { controller: AbortController; result: Promise<CodexQuota> } | undefined
  private value: CodexQuota | undefined
  private lastAttemptAt = 0
  private retryAt = 0
  private rateLimitCount = 0
  private readonly listeners = new Set<(quota: CodexQuota) => void>()

  /** Abort any in-flight read and discard the cached snapshot (sign-out/sign-in/plugin disposal). */
  invalidate(): void {
    this.pending?.controller.abort()
    this.pending = undefined
    this.value = undefined
    this.lastAttemptAt = 0
    this.retryAt = 0
    this.rateLimitCount = 0
  }

  /** Latest snapshot observed by any consumer, or undefined before the first read. */
  snapshot(): CodexQuota | undefined {
    return this.value
  }

  /** Observe every committed read result (cache hits do not notify again). */
  subscribe(listener: (quota: CodexQuota) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Read the shared quota snapshot.
   * @param credentials - the mounted credential seam.
   * @param options - force bypasses the normal TTL but respects all rate gates.
   * @returns the latest quota, from cache or a fresh upstream request.
   */
  read(credentials: CredentialProvider | undefined, options: QuotaReadOptions = {}): Promise<CodexQuota> {
    if (!credentials) return Promise.resolve(UNAVAILABLE)
    if (this.pending) return this.pending.result
    const now = Date.now()
    const force = options.force === true
    const ttlMs = typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : QUOTA_TTL_MS
    if (this.retryAt > now) return Promise.resolve(this.value ?? UNAVAILABLE)
    if (this.value !== undefined) {
      if (!force && this.isFresh(this.value, now, ttlMs)) return Promise.resolve(this.value)
      if (force && now - this.lastAttemptAt < MIN_FORCE_INTERVAL_MS) return Promise.resolve(this.value)
    }
    this.lastAttemptAt = now
    const controller = new AbortController()
    const result = this.request(credentials, controller.signal)
      .then((outcome) => {
        if (this.pending?.controller !== controller) return outcome.quota
        // A background warm-up must not turn "not signed in yet" into a
        // cached signed-out result with a failure cooldown.
        if (options.prefetch === true && outcome.quota.state === 'signedOut') return outcome.quota
        this.commit(outcome, Date.now())
        return outcome.quota
      })
      .finally(() => {
        if (this.pending?.controller === controller) this.pending = undefined
      })
    this.pending = { controller, result }
    return result
  }

  private isFresh(quota: CodexQuota, now: number, ttlMs: number): boolean {
    if (quota.state !== 'ready') return false
    if (now - quota.checkedAt >= ttlMs) return false
    for (const window of quota.windows) {
      if (window.resetsAt !== null && window.resetsAt <= now) return false
    }
    return true
  }

  private commit(outcome: AttemptOutcome, now: number): void {
    const quota = outcome.quota
    this.value = quota
    if (quota.state === 'ready') {
      this.retryAt = 0
      this.rateLimitCount = 0
    } else if (quota.state === 'limited') {
      this.rateLimitCount = Math.min(this.rateLimitCount + 1, 8)
      const fallback = Math.min(MAX_BACKOFF_MS, RATE_LIMIT_BASE_MS * 2 ** (this.rateLimitCount - 1))
      const delay = Math.min(MAX_BACKOFF_MS, Math.max(1_000, outcome.retryAfterMs ?? fallback))
      this.retryAt = now + delay
    } else if (quota.state === 'expired') {
      this.retryAt = now + EXPIRED_BACKOFF_MS
    } else {
      this.retryAt = now + FAILURE_BACKOFF_MS
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(quota)
      } catch {
        // A consumer failure must not break quota reads or other subscribers.
      }
    }
  }

  private async request(credentials: CredentialProvider, signal: AbortSignal): Promise<AttemptOutcome> {
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      const record = await untilAborted(credentials.readRecord(FLOW_KEY), deadline)
      if (record?.kind !== 'grant' || !object(record.payload)) return { quota: { state: 'signedOut' } }
      const { type, access, accountId, expires } = record.payload
      if (type !== 'oauth' || typeof access !== 'string' || !access.trim()) return { quota: { state: 'signedOut' } }
      if (typeof expires === 'number' && expires <= Date.now()) return { quota: { state: 'expired' } }
      deadline.throwIfAborted()
      const response = await fetch(USAGE_URL, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${access}`,
          ...(typeof accountId === 'string' && accountId ? { 'ChatGPT-Account-Id': accountId } : {}),
        },
        redirect: 'error',
        signal: deadline,
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        if (response.status === 401) return { quota: { state: 'expired' } }
        if (response.status === 429) {
          return {
            quota: { state: 'limited' },
            retryAfterMs: retryAfterMs(response, Date.now()),
          }
        }
        return { quota: UNAVAILABLE }
      }
      const data: unknown = await response.json()
      return { quota: deadline.aborted ? UNAVAILABLE : parseQuota(data, Date.now()) }
    } catch {
      // Never serialize upstream text, request headers or transport errors to Remote.
      return { quota: UNAVAILABLE }
    }
  }
}
