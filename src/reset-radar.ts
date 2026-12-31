/**
 * Public Codex reset radar: aggregates community reset history and upcoming
 * reset signals from three sources without treating any of them as an official
 * OpenAI feed.
 *
 * - TIBO (tibo.cc): documented public API, includes Codex Resets history with
 *   Chinese translations, a scheduled announcement, active watch and time
 *   assessment.
 * - Codex Resets (codex-resets.com): the upstream community tracker, used as
 *   the primary fallback when TIBO's cache is unavailable.
 * - AI Reset Alert (airesetalert.com): an independent tracker whose rendered
 *   hero is parsed conservatively for a second, corroborating forecast.
 *
 * @module dsh-codex-oauth/reset-radar
 */
import type {
  ResetEvent, ResetKind, ResetPrediction, ResetPredictionKind, ResetSourceId,
  ResetRadar, ResetSourceView, ResetStats,
} from './wire.ts'
import {
  clearResetCache, loadResetCache, saveResetCache,
  RESET_CACHE_TTL_MS, RESET_ENDPOINT_KEYS,
  type CachedResetEndpoint, type ResetEndpointKey,
} from './reset-cache.ts'

export { RESET_CACHE_FILE, RESET_CACHE_TTL_MS } from './reset-cache.ts'

/** Automatic refresh interval when there is no active reset prediction. */
export const RESET_TTL_MS = 5 * 60_000
/** Automatic refresh while a prediction exists and may still change: once per hour per endpoint. */
export const RESET_ACTIVE_TTL_MS = 60 * 60_000
/** Minimum gap between two manual refreshes (10 per minute per endpoint). */
export const RESET_MIN_FORCE_MS = 6_000
/** Hard per-endpoint cap over a rolling minute, including retries. */
export const RESET_ENDPOINT_RPM = 10
export const RESET_RATE_WINDOW_MS = 60_000
/** Automatic retries of one failed endpoint within a refresh round. */
export const RESET_MAX_RETRIES = 2
export const RESET_RETRY_BASE_MS = 1_000
/** Per-request deadline. */
export const RESET_REQUEST_TIMEOUT_MS = 8_000
/** Maximum history rows kept in one snapshot. */
export const RESET_HISTORY_LIMIT = 40

const SOURCE: Record<ResetSourceId, { readonly name: string; readonly url: string }> = {
  'tibo': { name: 'TIBO', url: 'https://tibo.cc/' },
  'codex-resets': { name: 'Codex Resets', url: 'https://codex-resets.com/' },
  'airesetalert': { name: 'AI Reset Alert', url: 'https://airesetalert.com/en/' },
}

const URLS = {
  tiboStatus: 'https://tibo.cc/api/v1/status',
  tiboResets: 'https://tibo.cc/api/v1/resets?limit=40',
  codexStatus: 'https://codex-resets.com/api/v1/status',
  codexResets: 'https://codex-resets.com/api/v1/resets?limit=40',
  aiPage: 'https://airesetalert.com/en/',
} as const

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

const X_HOSTS = ['x.com', 'twitter.com'] as const
const RESET_HOSTS = ['x.com', 'twitter.com', 'codex-resets.com', 'tibo.cc'] as const
const AI_HOSTS = ['airesetalert.com'] as const

/** Only credential-free HTTPS URLs from an allowed host survive normalization. */
function safeUrl(value: unknown, allowedHosts: readonly string[]): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
    const allowed = allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))
    return allowed ? url.href : null
  } catch {
    return null
  }
}

/** Resolve a relative link against its source site, rejecting malformed or foreign targets. */
function safeRelativeUrl(base: string, value: unknown, allowedHosts: readonly string[]): string | null {
  if (typeof value !== 'string') return null
  try {
    return safeUrl(new URL(value, base).href, allowedHosts)
  } catch {
    return null
  }
}

function kindOf(value: unknown): ResetKind {
  const raw = text(value)?.toLowerCase()
  if (raw === 'regular') return 'regular'
  if (raw === 'banked') return 'banked'
  return 'other'
}

function parseEvent(raw: unknown): ResetEvent | null {
  if (!record(raw)) return null
  const announcedAt = timestamp(raw['announced_at'])
  const body = text(raw['text'])
  if (announcedAt === null || body === null) return null
  const source = record(raw['source']) ? raw['source'] : null
  const translation = record(raw['translation']) ? text(raw['translation']['text']) : null
  const sourceUrl = safeUrl(source?.['url'], RESET_HOSTS)
  return {
    id: text(raw['id']) ?? sourceUrl ?? `event-${String(announcedAt)}`,
    kind: kindOf(raw['reset_type']),
    announcedAt,
    text: body,
    translation,
    sourceUrl,
    author: text(source?.['author']),
  }
}

function parseEventsPayload(payload: unknown): readonly ResetEvent[] {
  if (!record(payload) || !Array.isArray(payload['data'])) return []
  const events: ResetEvent[] = []
  const seen = new Set<string>()
  for (const raw of payload['data']) {
    const event = parseEvent(raw)
    if (event === null || seen.has(event.id)) continue
    seen.add(event.id)
    events.push(event)
  }
  return events.sort((a, b) => b.announcedAt - a.announcedAt)
}

function predictionFrom(
  raw: unknown,
  source: ResetSourceId,
  kind: ResetPredictionKind,
  assessment?: unknown,
): ResetPrediction | null {
  if (!record(raw)) return null
  const sourceRecord = record(raw['source']) ? raw['source'] : null
  const windowRecord = record(raw['forecast_window']) ? raw['forecast_window'] : null
  const assessmentRecord = record(assessment) ? assessment : null
  const sourceUrl = safeUrl(sourceRecord?.['url'], RESET_HOSTS) ?? safeUrl(raw['url'], RESET_HOSTS)
  const body = text(raw['text']) ?? text(raw['summary']) ?? text(raw['display_text']) ?? ''
  const id = text(raw['id']) ?? text(raw['record_id']) ?? sourceUrl
  if (id === null && sourceUrl === null && body === '') return null
  return {
    id: id ?? `${source}-${String(timestamp(raw['announced_at'] ?? raw['observed_at']) ?? 0)}`,
    source,
    kind,
    announcedAt: timestamp(raw['announced_at'] ?? raw['observed_at'] ?? raw['created_at'] ?? raw['updated_at']),
    scheduledFor: timestamp(raw['scheduled_for'] ?? raw['scheduledFor']),
    windowStart: timestamp(windowRecord?.['start'] ?? windowRecord?.['start_at'] ?? windowRecord?.['from'])
      ?? timestamp(raw['window_start']) ?? timestamp(assessmentRecord?.['window_start']),
    windowEnd: timestamp(windowRecord?.['end'] ?? windowRecord?.['end_at'] ?? windowRecord?.['to'])
      ?? timestamp(raw['window_end']) ?? timestamp(assessmentRecord?.['window_end']),
    endExclusive: assessmentRecord?.['end_exclusive'] === true,
    expiresAt: timestamp(raw['expires_at']),
    confidence: text(raw['confidence']) ?? text(assessmentRecord?.['confidence']),
    probability: numberValue(raw['reset_chance_percent'] ?? raw['probability_percent'] ?? raw['chance_percent']),
    text: body,
    translation: record(raw['translation']) ? text(raw['translation']['text']) : null,
    sourceUrl,
    reason: text(raw['reason']) ?? text(assessmentRecord?.['reason']),
  }
}

interface ParsedStatus {
  readonly latest: ResetEvent | null
  readonly scheduled: ResetPrediction | null
  readonly watch: ResetPrediction | null
  readonly total: number | null
}

/** Normalize the shared status envelope used by TIBO and Codex Resets. */
export function parseStatusPayload(payload: unknown, source: ResetSourceId): ParsedStatus | null {
  if (!record(payload)) return null
  const data = record(payload['data']) ? payload['data'] : null
  if (data === null) return null
  const assessment = record(payload['time_assessment']) ? payload['time_assessment'] : null
  const provenance = record(payload['provenance']) ? payload['provenance'] : null
  const scheduledRaw = data['scheduled_reset']
  const scheduled = record(scheduledRaw) ? predictionFrom(scheduledRaw, source, 'scheduled', assessment) : null
  const watchRaw = data['active_watch']
  const watchExpired = provenance?.['watch_expired'] === true
  const watch = !watchExpired && record(watchRaw)
    ? predictionFrom(watchRaw, source, 'watch', record(watchRaw['time_assessment']) ? watchRaw['time_assessment'] : null)
    : null
  const stats = record(data['stats']) ? data['stats'] : null
  return {
    latest: parseEvent(data['latest_reset']),
    scheduled,
    watch,
    total: stats === null ? null : numberValue(stats['total']),
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'",
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower.startsWith('#x') || lower.startsWith('#')) {
      const code = Number.parseInt(lower.startsWith('#x') ? lower.slice(2) : lower.slice(1), lower.startsWith('#x') ? 16 : 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match
      try { return String.fromCodePoint(code) } catch { return match }
    }
    return NAMED_ENTITIES[lower] ?? match
  })
}

function visibleText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function classText(html: string, name: string): string | null {
  const pattern = new RegExp(`<([a-z0-9]+)\\b[^>]*class="[^"]*\\b${name}\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/\\1>`, 'i')
  const match = pattern.exec(html)
  return match === null ? null : text(visibleText(match[2] ?? ''))
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const

/** Parse the one date shape AI Reset Alert renders: "before Dec 30, 08:00 UTC". */
export function parseAiDeadline(value: string, announcedAt: number | null, now: number): number | null {
  const date = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b/i.exec(value)
  const time = /\b(\d{1,2}):(\d{2})\s*(?:UTC|GMT)\b/i.exec(value)
  if (date === null || time === null) return null
  const month = MONTHS.indexOf(date[1]!.toLowerCase() as (typeof MONTHS)[number])
  const day = Number(date[2])
  const hour = Number(time[1])
  const minute = Number(time[2])
  if (month < 0 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const baseYear = new Date(announcedAt ?? now).getUTCFullYear()
  let parsed = Date.UTC(baseYear, month, day, hour, minute)
  if (announcedAt !== null && parsed < announcedAt - 7 * 86_400_000) {
    parsed = Date.UTC(baseYear + 1, month, day, hour, minute)
  }
  return Number.isFinite(parsed) ? parsed : null
}

/** One independently rendered AI Reset Alert hero and the visible history rows. */
export interface AiResetAlertView {
  readonly prediction: ResetPrediction | null
  readonly eventCount: number
  readonly latestAt: number | null
}

/** Parse the independent site's static HTML without executing any page code. */
export function parseAiResetAlert(html: string, now: number): AiResetAlertView | null {
  if (!/<section\b[^>]*class="[^"]*\breset-hero\b/i.test(html) && !/class="[^"]*\breset-row\b/i.test(html)) return null
  const rows = [...html.matchAll(/<a\b[^>]*class="[^"]*\breset-row\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi)]
  let latestAt: number | null = null
  for (const row of rows) {
    const time = /<time\b[^>]*datetime="([^"]+)"/i.exec(row[0])
    const parsed = time === null ? null : timestamp(decodeEntities(time[1] ?? ''))
    if (parsed !== null && (latestAt === null || parsed > latestAt)) latestAt = parsed
  }
  const hero = /<section\b[^>]*class="[^"]*\breset-hero\b[^"]*"[^>]*>([\s\S]*?)<\/section>/i.exec(html)
  let prediction: ResetPrediction | null = null
  if (hero !== null) {
    const inner = hero[1] ?? ''
    const badge = classText(inner, 'hero-badge') ?? ''
    const big = classText(inner, 'hero-big') ?? ''
    const captionTime = /<figcaption[\s\S]*?<time\b[^>]*datetime="([^"]+)"/i.exec(inner)
    const announcedAt = captionTime === null ? null : timestamp(decodeEntities(captionTime[1] ?? ''))
    const quote = /<blockquote[\s\S]*?>([\s\S]*?)<\/blockquote>/i.exec(inner)
    const body = quote === null ? '' : visibleText(quote[1] ?? '')
    const heroLink = /<a\b[^>]*class="[^"]*\bhero-link\b[^"]*"[^>]*href="([^"]+)"/i.exec(inner)
    const siteUrl = heroLink === null ? null
      : safeRelativeUrl(SOURCE.airesetalert.url, decodeEntities(heroLink[1] ?? ''), AI_HOSTS)
    const xLink = /<figcaption[\s\S]*?<a\b[^>]*href="([^"]+)"/i.exec(inner)
    const sourceUrl = xLink === null ? siteUrl
      : safeUrl(decodeEntities(xLink[1] ?? ''), X_HOSTS) ?? siteUrl
    const idMatch = siteUrl === null ? null : /\/reset\/([^/]+)\/?/.exec(siteUrl)
    if (/^(?:reset coming|reset expected|expected|scheduled|reset scheduled)\b/i.test(badge.trim())) {
      prediction = {
        id: idMatch?.[1] ?? sourceUrl ?? `airesetalert-${String(announcedAt ?? now)}`,
        source: 'airesetalert',
        kind: 'expected',
        announcedAt,
        scheduledFor: parseAiDeadline(big, announcedAt, now),
        windowStart: null,
        windowEnd: null,
        endExclusive: false,
        expiresAt: null,
        confidence: null,
        probability: null,
        text: body !== '' ? body : big,
        translation: null,
        sourceUrl,
        reason: null,
      }
    }
  }
  return { prediction, eventCount: rows.length, latestAt }
}

function payloadStale(payload: unknown, now: number): boolean {
  if (!record(payload)) return false
  if (payload['stale'] === true) return true
  const meta = record(payload['meta']) ? payload['meta'] : null
  const generated = timestamp(payload['upstream_generated_at']) ?? timestamp(meta?.['generated_at'])
  return generated !== null && now - generated > 20 * 60_000
}

function round1(value: number): number { return Math.round(value * 10) / 10 }

function hashSignature(parts: readonly string[]): string {
  if (parts.length === 0) return ''
  let a = 0x811c9dc5
  let b = 0x9e3779b9
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index)
      a = Math.imul(a ^ code, 0x01000193)
      b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13)
    }
    a = Math.imul(a ^ 0xff, 0x01000193)
    b = Math.imul(b ^ 0x9e3779b9, 0xc2b2ae35) ^ (b >>> 16)
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`
}

function statsOf(history: readonly ResetEvent[], lastReset: ResetEvent | null, now: number, total: number): ResetStats {
  const regular = history.filter((event) => event.kind === 'regular').slice(0, 20).reverse()
  const intervals: number[] = []
  for (let index = 1; index < regular.length; index += 1) {
    const current = regular[index]
    const prior = regular[index - 1]
    if (current === undefined || prior === undefined) continue
    const days = (current.announcedAt - prior.announcedAt) / 86_400_000
    if (days > 0) intervals.push(days)
  }
  const sorted = [...intervals].sort((a, b) => a - b)
  const average = intervals.length === 0 ? null : intervals.reduce((sum, value) => sum + value, 0) / intervals.length
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length === 0 ? null
    : sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
  const lastResetAt = lastReset?.announcedAt ?? null
  return {
    total,
    sampleSize: intervals.length,
    avgIntervalDays: average === null ? null : round1(average),
    medianIntervalDays: median === null ? null : round1(median),
    lastResetAt,
    daysSinceLast: lastResetAt === null ? null : Math.max(0, round1((now - lastResetAt) / 86_400_000)),
  }
}

/** Everything one refresh collected, with failures represented as source problems. */
export interface RadarInput {
  readonly now: number
  readonly enabled?: boolean | undefined
  readonly tiboStatus: unknown
  readonly tiboHistory: unknown
  readonly codexStatus: unknown
  readonly codexHistory: unknown
  readonly aiHtml: string | null
  readonly problems?: Partial<Record<ResetSourceId, string>> | undefined
  readonly fetchedAt?: Partial<Record<ResetSourceId, number | null>> | undefined
}

/** Pure aggregation: no network, no clock reads beyond the supplied `now`. */
export function buildResetRadar(input: RadarInput): ResetRadar {
  const now = input.now
  // Keep the caller's problems and isolate each parser: one malformed payload
  // must never discard the other sources' data.
  const problems: Partial<Record<ResetSourceId, string>> = { ...(input.problems ?? {}) }
  let tiboStatus: ParsedStatus | null = null
  try { tiboStatus = parseStatusPayload(input.tiboStatus, 'tibo') } catch { problems.tibo = 'invalid payload' }
  let codexStatus: ParsedStatus | null = null
  try { codexStatus = parseStatusPayload(input.codexStatus, 'codex-resets') } catch { problems['codex-resets'] = 'invalid payload' }
  let tiboEvents: readonly ResetEvent[] = []
  try { tiboEvents = parseEventsPayload(input.tiboHistory) } catch { problems.tibo = 'invalid payload' }
  let codexEvents: readonly ResetEvent[] = []
  try { codexEvents = parseEventsPayload(input.codexHistory) } catch { problems['codex-resets'] = 'invalid payload' }
  let ai: AiResetAlertView | null = null
  if (input.aiHtml !== null) {
    try { ai = parseAiResetAlert(input.aiHtml, now) } catch { problems.airesetalert = 'invalid payload' }
  }
  const tiboOk = tiboStatus !== null
  const codexOk = codexStatus !== null
  const aiOk = ai !== null
  const tiboStale = tiboOk && (payloadStale(input.tiboStatus, now) || payloadStale(input.tiboHistory, now) || problems.tibo !== undefined)
  const codexStale = codexOk && (payloadStale(input.codexStatus, now) || payloadStale(input.codexHistory, now) || problems['codex-resets'] !== undefined)
  const fetchedAt = input.fetchedAt ?? {}
  const knownFetchedAt = [fetchedAt.tibo, fetchedAt['codex-resets'], fetchedAt.airesetalert]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const snapshotFetchedAt = knownFetchedAt.length > 0 ? Math.max(...knownFetchedAt) : now
  const sources: ResetSourceView[] = [
    {
      id: 'tibo', name: SOURCE.tibo.name, url: SOURCE.tibo.url, ok: tiboOk, stale: tiboStale,
      fetchedAt: fetchedAt.tibo ?? (tiboOk ? now : null),
      eventCount: tiboOk ? tiboEvents.length : null,
      latestAt: tiboStatus?.latest?.announcedAt ?? tiboEvents[0]?.announcedAt ?? null,
      problem: problems.tibo ?? (tiboOk ? null : 'unavailable'),
    },
    {
      id: 'codex-resets', name: SOURCE['codex-resets'].name, url: SOURCE['codex-resets'].url,
      ok: codexOk, stale: codexStale,
      fetchedAt: fetchedAt['codex-resets'] ?? (codexOk ? now : null),
      eventCount: codexOk ? codexEvents.length : null,
      latestAt: codexStatus?.latest?.announcedAt ?? codexEvents[0]?.announcedAt ?? null,
      problem: problems['codex-resets'] ?? (codexOk ? null : 'unavailable'),
    },
    {
      id: 'airesetalert', name: SOURCE.airesetalert.name, url: SOURCE.airesetalert.url, ok: aiOk, stale: false,
      fetchedAt: fetchedAt.airesetalert ?? (aiOk ? now : null),
      eventCount: ai?.eventCount ?? null,
      latestAt: ai?.latestAt ?? null,
      problem: problems.airesetalert ?? (aiOk ? null : 'unavailable'),
    },
  ]

  const tiboFresh = tiboOk && !tiboStale && tiboEvents.length > 0
  const codexFresh = codexOk && !codexStale && codexEvents.length > 0
  let history: readonly ResetEvent[] = tiboFresh ? tiboEvents
    : codexFresh ? codexEvents
      : tiboEvents.length > 0 ? tiboEvents : codexEvents
  let lastReset: ResetEvent | null
  if (history === tiboEvents) lastReset = tiboStatus?.latest ?? history[0] ?? codexStatus?.latest ?? null
  else if (history === codexEvents) lastReset = codexStatus?.latest ?? history[0] ?? tiboStatus?.latest ?? null
  else lastReset = tiboStatus?.latest ?? codexStatus?.latest ?? null
  if (lastReset !== null) {
    // Prefer the history row when it has richer fields (for example TIBO's
    // Chinese translation), rather than the bare latest_reset stub.
    const enriched = history.find((event) => event.id === lastReset!.id)
    if (enriched !== undefined) lastReset = enriched
  }
  if (lastReset !== null && !history.some((event) => event.id === lastReset!.id)) {
    history = [lastReset, ...history].sort((a, b) => b.announcedAt - a.announcedAt)
  }
  const historySource = history === tiboEvents ? 'tibo' : history === codexEvents ? 'codex-resets' : null
  if (history.length > RESET_HISTORY_LIMIT) history = history.slice(0, RESET_HISTORY_LIMIT)
  const total = historySource === 'tibo' ? (tiboStatus?.total ?? history.length)
    : historySource === 'codex-resets' ? (codexStatus?.total ?? history.length)
      : (tiboStatus?.total ?? codexStatus?.total ?? history.length)

  const predictions: ResetPrediction[] = []
  const seen = new Set<string>()
  const add = (prediction: ResetPrediction | null, key: string): void => {
    if (prediction === null || seen.has(key)) return
    if (prediction.kind === 'watch' && prediction.expiresAt !== null && prediction.expiresAt <= now) return
    seen.add(key)
    predictions.push(prediction)
  }
  if (tiboStatus !== null) {
    add(tiboStatus.scheduled, `scheduled:${tiboStatus.scheduled?.id ?? ''}`)
    add(tiboStatus.watch, `watch:${tiboStatus.watch?.id ?? ''}`)
  }
  if (codexStatus !== null) {
    add(codexStatus.scheduled, `scheduled:${codexStatus.scheduled?.id ?? ''}`)
    add(codexStatus.watch, `watch:${codexStatus.watch?.id ?? ''}`)
  }
  if (ai?.prediction !== undefined && ai?.prediction !== null) {
    add(ai.prediction, `ai:${ai.prediction.kind}:${ai.prediction.id}`)
  }
  const kindRank: Record<ResetPredictionKind, number> = { scheduled: 0, expected: 1, watch: 2 }
  const sourceRank: Record<ResetSourceId, number> = { tibo: 0, 'codex-resets': 1, airesetalert: 2 }
  predictions.sort((a, b) => (kindRank[a.kind] - kindRank[b.kind])
    || (sourceRank[a.source] - sourceRank[b.source])
    || ((a.scheduledFor ?? a.windowEnd ?? Infinity) - (b.scheduledFor ?? b.windowEnd ?? Infinity)))
  const forecastSignature = hashSignature(predictions.map((prediction) => [
    prediction.source, prediction.kind, prediction.id,
    String(prediction.scheduledFor ?? ''), String(prediction.windowStart ?? ''),
    String(prediction.windowEnd ?? ''), prediction.text,
  ].join(':')))

  const freshStatus = (tiboOk && !tiboStale) || (codexOk && !codexStale)
  const historyStale = history.length > 0
    ? (historySource === 'tibo' ? (!tiboOk || tiboStale)
      : historySource === 'codex-resets' ? (!codexOk || codexStale) : true)
    : !freshStatus
  const anyUsable = tiboOk || codexOk || aiOk || history.length > 0
  return {
    enabled: input.enabled !== false,
    state: anyUsable ? 'ready' : 'unavailable',
    fetchedAt: snapshotFetchedAt,
    stale: !anyUsable || historyStale,
    lastReset,
    history,
    predictions,
    forecastSignature,
    stats: statsOf(history, lastReset, now, total),
    sources,
  }
}

/** The immediate snapshot served while the feature is switched off. */
export function disabledResetRadar(now: number = Date.now()): ResetRadar {
  return {
    enabled: false, state: 'unavailable', fetchedAt: now, stale: false,
    lastReset: null, history: [], predictions: [], forecastSignature: '',
    stats: { total: 0, sampleSize: 0, avgIntervalDays: null, medianIntervalDays: null, lastResetAt: null, daysSinceLast: null },
    sources: [],
  }
}

type AttemptResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: string; readonly retryable: boolean }

function problemOf(error: unknown): string {
  if (record(error) && typeof error['name'] === 'string') {
    if (error['name'] === 'TimeoutError' || error['name'] === 'AbortError') return 'timeout'
  }
  return 'network error'
}

/** Response headers arrived but the body failed: SyntaxError is bad JSON, aborts are timeouts. */
function bodyProblemOf(error: unknown): string {
  if (record(error) && typeof error['name'] === 'string' && error['name'] === 'SyntaxError') return 'invalid JSON'
  return problemOf(error)
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function signalFor(parent: AbortSignal): AbortSignal {
  if (typeof AbortSignal.timeout === 'function' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([parent, AbortSignal.timeout(RESET_REQUEST_TIMEOUT_MS)])
  }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, RESET_REQUEST_TIMEOUT_MS)
  timer.unref?.()
  const onAbort = (): void => {
    clearTimeout(timer)
    controller.abort(parent.reason)
  }
  if (parent.aborted) onAbort()
  else parent.addEventListener('abort', onAbort, { once: true })
  return controller.signal
}

function abortableWait(
  ms: number,
  signal: AbortSignal,
  sleepImpl: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined,
): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve()
  if (sleepImpl !== undefined) return sleepImpl(ms, signal)
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

const MAX_HTML_CHARS = 1_000_000

/** Read a response body with a hard character cap instead of buffering it all first. */
async function readTextLimited(response: Response, max: number): Promise<string | null> {
  const stream = response.body
  if (stream === null || typeof stream.getReader !== 'function') {
    const body = await response.text()
    return body.length > max ? null : body
  }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let output = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > max) {
        void reader.cancel().catch(() => {})
        return null
      }
      output += decoder.decode(chunk.value, { stream: true })
    }
    output += decoder.decode()
    return output.length > max ? null : output
  } finally {
    reader.releaseLock()
  }
}

interface EndpointSpec {
  readonly key: ResetEndpointKey
  readonly url: string
  readonly kind: 'json' | 'html'
}

const ENDPOINTS: readonly EndpointSpec[] = [
  { key: 'tiboStatus', url: URLS.tiboStatus, kind: 'json' },
  { key: 'tiboHistory', url: URLS.tiboResets, kind: 'json' },
  { key: 'codexStatus', url: URLS.codexStatus, kind: 'json' },
  { key: 'codexHistory', url: URLS.codexResets, kind: 'json' },
  { key: 'ai', url: URLS.aiPage, kind: 'html' },
]

export interface ResetRadarReaderOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly now?: (() => number) | undefined
  /** Directory of the persisted 30-day cache; omitted disables persistence. */
  readonly cacheHome?: string | undefined
  /** Base retry delay after a transient failure; doubles per attempt. */
  readonly retryDelayMs?: number | undefined
  readonly sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined
}

export interface ResetRadarReadOptions {
  readonly force?: boolean | undefined
}

/**
 * Host-side cached aggregator: cache-first reads with background refresh,
 * a 30-day persisted payload cache, per-endpoint rate limiting, bounded
 * retries and a single flight per refresh.
 */
export class ResetRadarReader {
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly cacheHome: string | undefined
  private readonly retryDelayMs: number
  private readonly sleepImpl: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined
  private readonly endpoints = new Map<ResetEndpointKey, CachedResetEndpoint>()
  private readonly endpointProblems = new Map<ResetEndpointKey, string>()
  private readonly requestTimes = new Map<ResetEndpointKey, number[]>()
  private pending: { controller: AbortController; result: Promise<ResetRadar> } | undefined
  private value: ResetRadar | undefined
  private cacheLoaded = false
  private lastAttemptAt: number | null = null
  private lastManualAt: number | null = null
  private generation = 0

  constructor(options: ResetRadarReaderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => Date.now())
    this.cacheHome = options.cacheHome
    this.retryDelayMs = options.retryDelayMs ?? RESET_RETRY_BASE_MS
    this.sleepImpl = options.sleep
  }

  /**
   * Abort an in-flight refresh and drop in-memory state. The persisted cache
   * is kept on plugin shutdown and removed only when the user disables the feature.
   */
  invalidate(options: { readonly clearCache?: boolean } = {}): void {
    this.generation += 1
    this.pending?.controller.abort()
    this.pending = undefined
    this.endpoints.clear()
    this.endpointProblems.clear()
    this.requestTimes.clear()
    this.value = undefined
    this.cacheLoaded = false
    this.lastAttemptAt = null
    this.lastManualAt = null
    if (options.clearCache === true && this.cacheHome !== undefined) clearResetCache(this.cacheHome)
  }

  /** Latest snapshot built in this process without starting a read. */
  snapshot(): ResetRadar | undefined { return this.value }

  /**
   * Cache-first read. A cached snapshot is returned immediately; when due, a
   * background refresh updates the cache for the next read. A cold cache (no
   * entries yet) also returns the empty snapshot immediately and refreshes in
   * the background, so the first settings-card open never blocks on a full
   * round of endpoint timeouts. A forced manual read waits for fresh data
   * unless the manual interval rejects it, in which case the cached snapshot
   * is returned.
   */
  async read(options: ResetRadarReadOptions = {}): Promise<ResetRadar> {
    const now = this.now()
    this.ensureCacheLoaded(now)
    this.pruneExpired(now)
    const force = options.force === true
    if (this.pending !== undefined) {
      if (force || this.endpoints.size === 0) return this.pending.result
      return { ...this.snapshotNow(now), refreshing: true }
    }
    if (force) {
      if (this.lastManualAt !== null && now - this.lastManualAt < RESET_MIN_FORCE_MS) {
        return this.snapshotNow(now)
      }
      this.lastManualAt = now
      return this.startRefresh(now)
    }
    if (this.endpoints.size === 0) {
      const due = this.lastAttemptAt === null || now - this.lastAttemptAt >= RESET_TTL_MS
      if (!due) return this.snapshotNow(now)
      // Cold cache: do not block the caller on a full refresh round (each
      // endpoint can take several timed-out attempts). Return the empty
      // snapshot now and refresh in the background, like the warm path.
      void this.startRefresh(now).catch(() => {})
      return { ...this.snapshotNow(now), refreshing: true }
    }
    const current = this.snapshotNow(now)
    if (this.autoRefreshDue(now, current)) {
      void this.startRefresh(now).catch(() => {})
      return { ...current, refreshing: true }
    }
    return current
  }

  private ensureCacheLoaded(now: number): void {
    if (this.cacheLoaded) return
    this.cacheLoaded = true
    if (this.cacheHome === undefined) return
    const cached = loadResetCache(this.cacheHome, now)
    if (cached === null) return
    for (const key of RESET_ENDPOINT_KEYS) {
      const entry = cached.endpoints[key]
      if (entry !== undefined) this.endpoints.set(key, entry)
    }
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of [...this.endpoints]) {
      if (now - entry.fetchedAt > RESET_CACHE_TTL_MS) this.endpoints.delete(key)
    }
  }

  private autoRefreshDue(now: number, current: ResetRadar): boolean {
    const interval = current.predictions.length > 0 ? RESET_ACTIVE_TTL_MS : RESET_TTL_MS
    return this.lastAttemptAt === null || now - this.lastAttemptAt >= interval
  }

  private startRefresh(now: number): Promise<ResetRadar> {
    const controller = new AbortController()
    const generation = this.generation
    this.lastAttemptAt = now
    const result = this.refreshRound(controller.signal, generation)
      .catch(() => this.snapshotNow(this.now()))
      .finally(() => {
        if (this.pending?.controller === controller) this.pending = undefined
      })
    this.pending = { controller, result }
    return result
  }

  private async refreshRound(signal: AbortSignal, generation: number): Promise<ResetRadar> {
    const results = await Promise.all(ENDPOINTS.map(async (spec) => ({
      spec, result: await this.fetchWithRetry(spec, signal),
    })))
    if (generation !== this.generation) return this.snapshotNow(this.now())
    const completedAt = this.now()
    let changed = false
    for (const { spec, result } of results) {
      if (result.ok) {
        this.endpoints.set(spec.key, { fetchedAt: completedAt, value: result.value })
        this.endpointProblems.delete(spec.key)
        changed = true
      } else {
        this.endpointProblems.set(spec.key, result.problem)
      }
    }
    if (changed) this.persist(completedAt)
    return this.snapshotNow(this.now())
  }

  private persist(now: number): void {
    if (this.cacheHome === undefined) return
    this.pruneExpired(now)
    const endpoints: Partial<Record<ResetEndpointKey, CachedResetEndpoint>> = {}
    for (const key of RESET_ENDPOINT_KEYS) {
      const entry = this.endpoints.get(key)
      if (entry !== undefined) endpoints[key] = entry
    }
    try {
      saveResetCache({ endpoints }, this.cacheHome)
    } catch (error) {
      console.warn('[dsh-codex-oauth] could not persist reset radar cache:', error instanceof Error ? error.message : String(error))
    }
  }

  private allowRequest(key: ResetEndpointKey, now: number): boolean {
    const cutoff = now - RESET_RATE_WINDOW_MS
    const log = (this.requestTimes.get(key) ?? []).filter((at) => at > cutoff)
    if (log.length >= RESET_ENDPOINT_RPM) {
      this.requestTimes.set(key, log)
      return false
    }
    log.push(now)
    this.requestTimes.set(key, log)
    return true
  }

  private async fetchWithRetry(spec: EndpointSpec, signal: AbortSignal): Promise<AttemptResult> {
    let last: AttemptResult = { ok: false, problem: 'network error', retryable: true }
    let attempted = false
    for (let attempt = 0; attempt <= RESET_MAX_RETRIES; attempt += 1) {
      if (signal.aborted) return { ok: false, problem: 'aborted', retryable: false }
      if (!this.allowRequest(spec.key, this.now())) {
        return attempted ? last : { ok: false, problem: 'rate limited', retryable: false }
      }
      attempted = true
      const result = spec.kind === 'json' ? await this.json(spec.url, signal) : await this.html(spec.url, signal)
      if (result.ok) return result
      last = result
      if (!result.retryable || attempt === RESET_MAX_RETRIES || signal.aborted) return result
      await abortableWait(this.retryDelayMs * 2 ** attempt, signal, this.sleepImpl).catch(() => {})
    }
    return last
  }

  private async json(url: string, signal: AbortSignal): Promise<AttemptResult> {
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: 'application/json' }, redirect: 'error', signal: signalFor(signal),
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return { ok: false, problem: `HTTP ${String(response.status)}`, retryable: retryableStatus(response.status) }
      }
      try {
        return { ok: true, value: await response.json() as unknown }
      } catch (error) {
        // A timeout or abort while reading the body is not a JSON syntax error.
        return { ok: false, problem: bodyProblemOf(error), retryable: true }
      }
    } catch (error) {
      return { ok: false, problem: problemOf(error), retryable: !signal.aborted }
    }
  }

  private async html(url: string, signal: AbortSignal): Promise<AttemptResult> {
    try {
      const response = await this.fetchImpl(url, {
        headers: { Accept: 'text/html' }, redirect: 'error', signal: signalFor(signal),
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return { ok: false, problem: `HTTP ${String(response.status)}`, retryable: retryableStatus(response.status) }
      }
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > MAX_HTML_CHARS) {
        void response.body?.cancel().catch(() => {})
        return { ok: false, problem: 'response too large', retryable: false }
      }
      try {
        const body = await readTextLimited(response, MAX_HTML_CHARS)
        if (body === null) return { ok: false, problem: 'response too large', retryable: false }
        return { ok: true, value: body }
      } catch (error) {
        return { ok: false, problem: problemOf(error), retryable: true }
      }
    } catch (error) {
      return { ok: false, problem: problemOf(error), retryable: !signal.aborted }
    }
  }

  private sourceFetchedAt(source: 'tibo' | 'codex-resets'): number | null {
    const statusKey: ResetEndpointKey = source === 'tibo' ? 'tiboStatus' : 'codexStatus'
    const historyKey: ResetEndpointKey = source === 'tibo' ? 'tiboHistory' : 'codexHistory'
    const status = this.endpoints.get(statusKey)
    if (status === undefined) return null
    const history = this.endpoints.get(historyKey)
    return Math.max(status.fetchedAt, history?.fetchedAt ?? 0)
  }

  private sourceProblems(): Partial<Record<ResetSourceId, string>> {
    const problems: Partial<Record<ResetSourceId, string>> = {}
    const tiboStatus = this.endpointProblems.get('tiboStatus')
    const tiboHistory = this.endpointProblems.get('tiboHistory')
    if (tiboStatus !== undefined) problems.tibo = tiboStatus
    else if (tiboHistory !== undefined) problems.tibo = tiboHistory
    const codexStatus = this.endpointProblems.get('codexStatus')
    const codexHistory = this.endpointProblems.get('codexHistory')
    if (codexStatus !== undefined) problems['codex-resets'] = codexStatus
    else if (codexHistory !== undefined) problems['codex-resets'] = codexHistory
    const ai = this.endpointProblems.get('ai')
    if (ai !== undefined) problems.airesetalert = ai
    return problems
  }

  private snapshotNow(now: number): ResetRadar {
    const tiboStatus = this.endpoints.get('tiboStatus')
    const tiboHistory = this.endpoints.get('tiboHistory')
    const codexStatus = this.endpoints.get('codexStatus')
    const codexHistory = this.endpoints.get('codexHistory')
    const ai = this.endpoints.get('ai')
    const snapshot = buildResetRadar({
      now,
      tiboStatus: tiboStatus?.value ?? null,
      tiboHistory: tiboHistory?.value ?? null,
      codexStatus: codexStatus?.value ?? null,
      codexHistory: codexHistory?.value ?? null,
      aiHtml: typeof ai?.value === 'string' ? ai.value : null,
      problems: this.sourceProblems(),
      fetchedAt: {
        tibo: this.sourceFetchedAt('tibo'),
        'codex-resets': this.sourceFetchedAt('codex-resets'),
        airesetalert: ai?.fetchedAt ?? null,
      },
    })
    this.value = snapshot
    return snapshot
  }
}
