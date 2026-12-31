/**
 * The sign-in surface for the `openai-codex` route.
 *
 * Everything this class does is translation. The protocol belongs to pi-ai,
 * the conversation belongs to `ctx.authorization`, the credential record
 * belongs to `ctx.credentials`, and the route belongs to `llm-pi-ai`. What is
 * missing upstream is a surface that calls `begin()` and renders what the flow
 * says, so that is the whole of what is here:
 *
 *   signIn()  → ctx.authorization.begin({ key, method, interaction })
 *   status()  → the seam's own bookkeeping + the stored grant + the route probe
 *   answer()  → the return value of the one prompt the flow is waiting on
 *   cancel()  → ctx.authorization.cancel(key)
 *   signOut() → ctx.credentials.deleteRecord(key)
 *   quota()   → read-only usage request with the existing OAuth grant
 *
 * Token writes and refresh remain exclusively with pi-ai. A quota lookup
 * cannot start a login, refresh a grant or change the inference route.
 *
 * @module dsh-codex-oauth/service
 */
import { AuthorizationDeclinedError, type AuthorizationService } from '@deepseek-ai/dsh-authorization'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import { FLOW_KEY, LOGIN_METHOD, grantFacts, maskAccountId } from './flow.ts'
import { loadGuardConfig, parseGuardConfig, QuotaGuard, saveGuardConfig } from './guard.ts'
import type { AttemptPhase, AttemptView, CodexQuota, CodexStatus, GuardConfig, NoticeView, PromptView, ResetRadar } from './wire.ts'
import { QuotaReader } from './quota.ts'
import { clearResetCache } from './reset-cache.ts'
import { disabledResetRadar, ResetRadarReader } from './reset-radar.ts'
import { loadResetSettings, parseResetSettings, resetSettingsHome, saveResetSettings, type ResetSettings } from './reset-settings.ts'
import { RouteProbe, type SettingsLike } from './route.ts'

/** The Cordis service key, which is also the Remote wire namespace. */
const SERVICE_KEY = 'codexAuth'

export type {
  AttemptPhase,
  AttemptView,
  CodexQuota,
  CodexStatus,
  GuardConfig,
  GuardReason,
  GuardView,
  NoticeView,
  PromptOptionView,
  PromptView,
  QuotaWindow,
  ResetEvent,
  ResetKind,
  ResetPrediction,
  ResetPredictionKind,
  ResetRadar,
  ResetSourceId,
  ResetSourceView,
  ResetStats,
} from './wire.ts'

/**
 * A prompt the flow is waiting on, plus the two ways it can settle.
 *
 * Both are idempotent: a question is answered at most once, and a prompt that
 * arrives while the flow is already settling cannot resolve twice. The flow
 * races a typed answer against a browser callback, so a losing prompt is the
 * normal case rather than an error path.
 */
interface PendingPrompt {
  readonly view: PromptView
  answer(value: string): void
  decline(): void
}

/** The mutable half of one attempt: what the panel reads and what it answers. */
interface Attempt {
  phase: AttemptPhase
  notice: NoticeView | null
  prompt: PendingPrompt | null
  error: string | null
  /** Resolves once the upstream attempt reaches a terminal phase. */
  readonly settled: Promise<void>
  /** Resolve {@link settled}; safe to call more than once. */
  finish(): void
}

/** The seams this plugin drives, filled in as the host mounts them. */
interface Seams {
  authorization: AuthorizationService | undefined
  credentials: CredentialProvider | undefined
  settings: SettingsLike | undefined
}

/** One string member, with the empty string treated as absent. */
function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Credential-shaped fields pi-ai may echo back inside an error message. */
const SECRET_JSON = /("(?:access_token|refresh_token|id_token|authorization_code|code_verifier|device_auth_id|user_code|api[_-]?key|token|secret|password|code)"\s*:\s*)"(?:\\.|[^"\\])*"/gi
const SECRET_FORM = /\b(access_token|refresh_token|id_token|authorization_code|code_verifier|device_auth_id|user_code|api[_-]?key|token|secret|password|code)=([^&\s"']+)/gi
const BEARER_VALUE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi
const JWT_VALUE = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g

/**
 * Turn a caught error into a bounded message that is safe to show in the panel.
 *
 * pi-ai's Codex OAuth flow embeds upstream response bodies in some failures,
 * and a malformed token response can therefore contain an access or refresh
 * token. Those must not reach the browser or a session log, so
 * credential-shaped values are redacted and the result is truncated.
 * @param error - what the flow threw.
 * @returns a display-safe message.
 */
function safeErrorMessage(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error)
  text = text.replace(JWT_VALUE, '[redacted]')
  text = text.replace(SECRET_JSON, '$1"[redacted]"')
  text = text.replace(SECRET_FORM, '$1=[redacted]')
  text = text.replace(BEARER_VALUE, '$1[redacted]')
  text = text.replace(LONG_TOKEN, '[redacted]')
  return text.length > 280 ? `${text.slice(0, 280)}…` : text
}

/** Wait for an attempt to settle, but never longer than `ms`. */
async function settleWithin(settled: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      settled,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * The `codexAuth` Remote service.
 *
 * It mounts unconditionally and reports what it cannot do, rather than
 * declaring the seams as required dependencies. That is a boot-safety
 * decision, not a stylistic one: this package is composed into a profile's
 * `dsh.profile.bundles`, where an entry that never activates fails the whole
 * application boot rather than merely going quiet. A composition missing
 * `authorization` or `credentials` therefore has to produce a panel that says
 * so, and it does — `status().ready` is false and every action refuses.
 */
export class CodexAuthService extends TypertRemoteService {
  /**
   * The seams, filled in as the host mounts them.
   *
   * A readonly CONTAINER whose contents change, rather than a field that gets
   * reassigned, and deliberately not a `#private` field. Both are forced by how
   * Cordis hands a service to its caller: `ctx.get()` returns a traceable
   * PROXY, and a Remote call reaches the method through it. A `#private` member
   * is unreachable through a proxy — the brand check is on the proxy, not on
   * the target, so every method would throw "Cannot read private member" — and
   * a plain field assignment lands on the proxy rather than on the service.
   * Mutating the contents of a container read through the proxy is the shape
   * that works, and it is the shape the harness's own services use.
   */
  private readonly seams: Seams = { authorization: undefined, credentials: undefined, settings: undefined }

  /** The memoized route read. Container semantics, for the reason above. */
  private readonly route: RouteProbe
  private readonly usage = new QuotaReader()
  private readonly radar = new ResetRadarReader({ cacheHome: resetSettingsHome() })
  /** Persisted opt-in switch; a container for the same proxy reason as `seams`. */
  private readonly resetSettings: { enabled: boolean } = { ...loadResetSettings() }
  private readonly guard: QuotaGuard

  /** The one live attempt, if any. Container semantics, for the reason above. */
  private readonly state: { attempt: Attempt | null } = { attempt: null }

  /**
   * @param ctx - the owning context, which this Service registers itself in.
   */
  constructor(ctx: Context) {
    super(ctx, SERVICE_KEY)
    // A persisted cache belongs to the enabled feature; clear a stale one when off.
    if (!this.resetSettings.enabled) clearResetCache(resetSettingsHome())
    this.route = new RouteProbe(() => this.seams.settings)
    this.guard = new QuotaGuard(
      // The guard's forced reads (sign-in, config change, a failed request
      // against a healthy cache) must reach the source's force path, not just
      // its cache TTL.
      (options) => this.readQuota(options),
      loadGuardConfig(),
    )
    // Every committed read from the shared quota source is pushed to the
    // guard, so a UI/forced refresh updates the gate without another request.
    ctx.effect(() => this.usage.subscribe((quota) => {
      this.guard.observeQuota(quota)
    }), 'codex-oauth: quota updates')

    // Every seam arrives through a nested inject, so nothing here gates the
    // plugin's own activation. See the class note.
    ctx.inject(['authorization'], (scoped: Context) => {
      this.seams.authorization = scoped.authorization
    })
    ctx.inject(['credentials'], (scoped: Context) => {
      this.seams.credentials = scoped.credentials
      this.warmQuota()
    })
    ctx.inject(['settings'], (scoped: Context) => {
      this.seams.settings = scoped.get('settings') as SettingsLike
    })

    // A sign-in still waiting for its human must not outlive the plugin that
    // shows it: the pending question is withdrawn and the attempt cancelled
    // upstream, rather than left to time out against the device-code deadline.
    ctx.effect(() => () => {
      this.usage.invalidate()
      this.radar.invalidate()
      this.state.attempt?.prompt?.decline()
      this.state.attempt?.finish()
      this.state.attempt = null
      this.seams.authorization?.cancel(FLOW_KEY)
    }, 'codex-oauth: withdraw a running sign-in')

    // Request-level gate: suspend Codex model calls while the quota guard is
    // paused, and observe terminal quota failures on the returned stream.
    ctx.effect(() => {
      const events = ctx as unknown as {
        on?: (event: string, listener: (options: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>, options?: { readonly global?: boolean }) => () => void
      }
      let disposeGate: (() => void) | undefined
      if (typeof events.on === 'function') {
        try {
          disposeGate = events.on('llm/stream', (options, next) => this.guard.wrap(options, next), { global: true })
        } catch (error) {
          console.warn('[dsh-codex-oauth] could not install the quota guard llm/stream gate', error)
        }
      } else {
        console.warn('[dsh-codex-oauth] ctx.on unavailable; quota guard llm/stream gate not installed')
      }
      return () => {
        disposeGate?.()
        this.guard.dispose()
      }
    }, 'codex-oauth: quota guard stream gate')
  }

  /**
   * How Codex sign-in stands: the stored grant, the route, and the attempt.
   *
   * Every field is safe for a browser. The account id is masked here rather
   * than in the panel, so the full one has no path to the wire at all.
   */
  @Remote
  async status(): Promise<CodexStatus> {
    const authorization = this.seams.authorization
    const credentials = this.seams.credentials
    const ready = authorization !== undefined && credentials !== undefined

    let signedIn = false
    let accountId: string | null = null
    let planType: string | null = null
    let expiresAt: number | null = null
    if (credentials !== undefined) {
      try {
        const facts = grantFacts(await credentials.readRecord(FLOW_KEY))
        signedIn = facts.signedIn
        accountId = maskAccountId(facts.accountId)
        planType = facts.planType
        expiresAt = facts.expiresAt
      } catch {
        // An unreadable store is "not signed in" for display purposes; the
        // request path does its own read and reports its own error.
      }
    }

    const entry = authorization?.describe(FLOW_KEY)
    return {
      ready,
      signedIn,
      accountId,
      planType,
      expiresAt,
      routeConfigured: this.route.read(),
      flowAvailable: entry !== undefined,
      flowLabel: entry === undefined ? null : entry.label,
      attempt: this.attemptView(),
      guard: this.guard.view(),
      quota: this.usage.snapshot() ?? null,
    }
  }

  /**
   * Begin the sign-in, or report the one already running.
   *
   * Returns as soon as the attempt is under way: the flow itself takes minutes
   * (a human has to finish it in a browser), so {@link status} is how a caller
   * follows it.
   */
  @Remote
  async signIn(): Promise<AttemptView> {
    const authorization = this.seams.authorization
    if (authorization === undefined) throw new Error('Harness 的授权服务未就绪，无法发起登录')

    // One attempt per key is the seam's own rule, and a second `begin()` would
    // be refused with ALREADY_IN_FLIGHT. Reporting the live attempt is the
    // answer the caller actually wants, so the refusal never has to surface.
    if (this.state.attempt?.phase === 'running') return this.attemptView()

    let resolveSettled!: () => void
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve })
    const attempt: Attempt = {
      phase: 'running', notice: null, prompt: null, error: null,
      settled, finish: () => { resolveSettled() },
    }
    this.state.attempt = attempt

    const interaction = {
      notify: (notice: { message?: unknown; url?: unknown; code?: unknown }) => {
        // The seam's vocabulary: a device-code notice carries where to go and
        // what to type there together, so the two can never drift apart.
        attempt.notice = {
          message: textOf(notice.message) ?? '',
          url: textOf(notice.url),
          code: textOf(notice.code),
        }
      },
      prompt: (prompt: PromptShape) => new Promise<string>((resolve, reject) => {
        let settled = false
        let signal: AbortSignal | undefined
        const onAbort = (): void => {
          if (settled) return
          settled = true
          detach()
          withdraw()
          // Not AuthorizationDeclinedError: a withdrawn prompt is a retired
          // race branch, not the human declining the whole attempt.
          reject(new Error('the authorization prompt was withdrawn'))
        }
        const withdraw = (): void => {
          if (attempt.prompt === pending) attempt.prompt = null
        }
        const detach = (): void => {
          if (signal !== undefined) signal.removeEventListener('abort', onAbort)
        }
        const pending: PendingPrompt = {
          view: promptView(prompt),
          answer: (value) => {
            if (settled) return
            settled = true
            detach()
            withdraw()
            resolve(value)
          },
          decline: () => {
            if (settled) return
            settled = true
            detach()
            withdraw()
            reject(new AuthorizationDeclinedError('the user cancelled the sign-in'))
          },
        }
        // A second question while one is open would strand the first, which is
        // the seam's contract to prevent and this line's to survive.
        attempt.prompt?.decline()
        attempt.prompt = pending
        signal = prompt.signal
        if (signal !== undefined) {
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }
      }),
    }

    void authorization.begin({ key: FLOW_KEY, method: LOGIN_METHOD, interaction }).then(
      (outcome) => {
        attempt.prompt?.decline()
        // The attempt is terminal now. Dropping the browser notice keeps a
        // finished sign-in from handing its stale authorize URL back to the
        // panel, which would reopen it on every settings visit.
        attempt.notice = null
        attempt.phase = outcome.status === 'authorized' ? 'authorized' : 'cancelled'
        if (outcome.status === 'authorized') {
          this.usage.invalidate()
          this.warmQuota()
        }
        // A route the user has just added or removed is exactly the kind of
        // change that follows a sign-in, so the memo is dropped with it.
        this.route.invalidate()
        attempt.finish()
      },
      (error: unknown) => {
        attempt.prompt?.decline()
        attempt.notice = null
        attempt.phase = 'failed'
        attempt.error = safeErrorMessage(error)
        attempt.finish()
      },
    )

    return this.attemptView()
  }

  /**
   * Answer the question the flow is blocked on.
   * @param value - typed text, or the chosen option's id.
   * @returns the attempt as it stands after the answer.
   */
  @Remote
  async answer(value: string): Promise<AttemptView> {
    const prompt = this.state.attempt?.prompt
    if (prompt === null || prompt === undefined) throw new Error('当前没有等待回答的问题')
    prompt.answer(typeof value === 'string' ? value : '')
    return this.attemptView()
  }

  /**
   * Withdraw the attempt.
   *
   * The human saying no is an outcome, not a fault, so this reports the
   * attempt rather than throwing.
   */
  @Remote
  async cancel(): Promise<AttemptView> {
    const attempt = this.state.attempt
    if (attempt !== null && attempt.phase === 'running') {
      attempt.prompt?.decline()
      attempt.notice = null
    }
    this.seams.authorization?.cancel(FLOW_KEY)
    // The terminal phase is the upstream outcome's to report. `cancel()` is a
    // no-op while a credential commit is in flight, and marking the attempt
    // cancelled here would lie until that commit lands (and would stop the
    // client's poll before it could see the real outcome).
    if (attempt !== null && attempt.phase === 'running') await settleWithin(attempt.settled, 500)
    return this.attemptView()
  }

  /**
   * Forget the credential.
   *
   * The record is the whole of the local session — there is no second copy
   * anywhere, here or in the browser — so deleting it is the entire sign-out.
   */
  @Remote
  async signOut(): Promise<CodexStatus> {
    const credentials = this.seams.credentials
    if (credentials === undefined) throw new Error('Harness 的凭证服务未就绪，无法退出登录')
    this.state.attempt?.prompt?.decline()
    this.state.attempt?.finish()
    this.state.attempt = null
    this.seams.authorization?.cancel(FLOW_KEY)
    await credentials.deleteRecord(FLOW_KEY)
    this.usage.invalidate()
    this.guard.onSignedOut()
    this.route.invalidate()
    return this.status()
  }

  /**
   * Read through the shared source with the guard's effective TTL. When the
   * Codex agent has been active near a threshold, that TTL is shorter than
   * the five-minute default; rate-limit/failure gates are unchanged.
   * @param options - force bypasses the TTL while keeping the rate gates.
   * @returns the latest snapshot.
   */
  private readQuota(options: { readonly force?: boolean; readonly prefetch?: boolean } = {}): Promise<CodexQuota> {
    return this.usage.read(this.seams.credentials, {
      ...options,
      ttlMs: this.guard.quotaTtlMs(),
    })
  }

  /**
   * Fill the shared quota cache as early as possible, so the first composer
   * ring paints without waiting for an upstream round trip. Signed-out hosts
   * do not commit the prefetch (see QuotaReader); guard-enabled hosts keep
   * their refresh generation, and all TTL/single-flight/cooldown rules hold.
   */
  private warmQuota(): void {
    if (this.seams.credentials === undefined) return
    if (this.guard.getConfig().enabled) {
      void this.guard.refreshNow()
      return
    }
    void this.readQuota({ prefetch: true }).catch(() => {})
  }

  @Remote
  async quota(): Promise<CodexQuota> {
    return this.readQuota()
  }

  /**
   * The shared host snapshot, or null when no quota read has completed yet.
   * Unlike quota() this never starts an upstream request; the UI uses it for
   * an instant first paint and refreshes only when there is no cache.
   */
  @Remote
  async cachedQuota(): Promise<CodexQuota | null> {
    return this.usage.snapshot() ?? null
  }

  /**
   * Force a fresh quota read from the shared source. The source still enforces
   * its minimum manual-refresh interval and shared failure/rate-limit cooldowns.
   */
  @Remote
  async refreshQuota(): Promise<CodexQuota> {
    return this.readQuota({ force: true })
  }

  /**
   * Persist and apply the quota-guard settings.
   * @param payload - JSON with `enabled`, `fiveHourThreshold` and `sevenDayThreshold`.
   * @returns the refreshed status including the live guard view.
   */
  @Remote
  async setGuard(payload: string): Promise<CodexStatus> {
    let parsed: GuardConfig | null = null
    try {
      const raw: unknown = JSON.parse(typeof payload === 'string' ? payload : '')
      parsed = parseGuardConfig(raw)
    } catch {
      parsed = null
    }
    if (parsed === null) throw new Error('自动接续设置无效：需要布尔开关和 0–100 的阈值')
    try {
      saveGuardConfig(parsed)
    } catch (error) {
      console.warn('[dsh-codex-oauth] could not persist quota guard settings:', error instanceof Error ? error.message : String(error))
      throw new Error('自动接续设置保存失败，请检查 DSH 配置目录是否可写')
    }
    this.guard.configure(parsed)
    return this.status()
  }

  /** Release waiting Codex requests now; the gate stays open until quota recovers. */
  @Remote
  async resumeGuard(): Promise<CodexStatus> {
    this.guard.resumeNow()
    return this.status()
  }

  /** Cancel Codex requests currently waiting at the quota gate. */
  @Remote
  async cancelGuardWaiting(): Promise<CodexStatus> {
    this.guard.cancelWaiting()
    return this.status()
  }

  /** Cancel only the Codex requests held for one Session. */
  @Remote
  async cancelGuardWaitingForSession(sessionId: string): Promise<CodexStatus> {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('缺少会话标识')
    this.guard.cancelWaiting(sessionId)
    return this.status()
  }

  /**
   * Aggregated community reset history and next-reset predictions. While the
   * persisted switch is off this returns immediately without network I/O.
   */
  @Remote
  async resetRadar(): Promise<ResetRadar> {
    if (!this.resetSettings.enabled) return disabledResetRadar()
    return this.radar.read()
  }

  /** Force a refresh of the reset radar; manual refreshes are capped at 10 RPM per endpoint. */
  @Remote
  async refreshResetRadar(): Promise<ResetRadar> {
    if (!this.resetSettings.enabled) return disabledResetRadar()
    return this.radar.read({ force: true })
  }

  /**
   * Persist and apply the reset-radar switch. Disabling aborts an in-flight
   * refresh and removes both the in-memory snapshot and the persisted 30-day
   * cache, so no further community requests are made until the user turns the
   * feature back on.
   * @param payload - JSON with `enabled`.
   * @returns the enabled radar (fresh when switched on) or the disabled snapshot.
   */
  @Remote
  async setResetEnabled(payload: string): Promise<ResetRadar> {
    let parsed: ResetSettings | null = null
    try {
      parsed = parseResetSettings(JSON.parse(typeof payload === 'string' ? payload : ''))
    } catch {
      parsed = null
    }
    if (parsed === null) throw new Error('重置动态设置无效：需要布尔开关')
    try {
      saveResetSettings(parsed)
    } catch (error) {
      console.warn('[dsh-codex-oauth] could not persist reset radar settings:', error instanceof Error ? error.message : String(error))
      throw new Error('重置动态设置保存失败，请检查 DSH 配置目录是否可写')
    }
    const wasEnabled = this.resetSettings.enabled
    this.resetSettings.enabled = parsed.enabled
    if (!parsed.enabled) {
      this.radar.invalidate({ clearCache: true })
      return disabledResetRadar()
    }
    if (!wasEnabled) this.radar.invalidate()
    const snapshot = await this.radar.read({ force: true })
    // A concurrent disable may have landed while the read was in flight; do
    // not hand back an enabled-looking snapshot against the persisted switch.
    if (!this.resetSettings.enabled) return disabledResetRadar()
    return snapshot
  }

  /** The wire view of the current attempt, defaulting to idle. */
  private attemptView(): AttemptView {
    const attempt = this.state.attempt
    if (attempt === null) {
      return { phase: 'idle', notice: null, prompt: null, error: null }
    }
    return {
      phase: attempt.phase,
      // A browser notice belongs to a live attempt only; anything terminal
      // must never carry an authorize URL the card would open again.
      notice: attempt.phase === 'running' ? attempt.notice : null,
      prompt: attempt.prompt === null ? null : attempt.prompt.view,
      error: attempt.error,
    }
  }
}

/** The seam's own prompt shape, as this plugin reads it structurally. */
interface PromptShape {
  readonly kind?: unknown
  readonly message?: unknown
  readonly placeholder?: unknown
  readonly options?: unknown
  readonly signal?: AbortSignal
}

/**
 * Narrow one seam prompt into the view a panel renders.
 *
 * An unrecognised `kind` becomes `text`: the seam's vocabulary is closed, so
 * the only way to reach the fallback is a version skew, and offering a text
 * field is a better answer to an unexpected question than rendering nothing.
 */
function promptView(prompt: PromptShape): PromptView {
  const kind = prompt.kind === 'select' || prompt.kind === 'secret' ? prompt.kind : 'text'
  const rawOptions = Array.isArray(prompt.options) ? prompt.options : null
  return {
    kind,
    message: textOf(prompt.message) ?? '',
    placeholder: textOf(prompt.placeholder),
    options: rawOptions === null
      ? null
      : rawOptions.map((option: { id?: unknown; label?: unknown; description?: unknown }) => ({
        id: textOf(option.id) ?? '',
        label: textOf(option.label) ?? '',
        description: textOf(option.description),
      })),
  }
}
