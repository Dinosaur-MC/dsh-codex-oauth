import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildResetRadar, disabledResetRadar, parseAiDeadline, parseAiResetAlert, parseStatusPayload, ResetRadarReader,
  RESET_ACTIVE_TTL_MS, RESET_ENDPOINT_RPM, RESET_MAX_RETRIES, RESET_MIN_FORCE_MS, RESET_TTL_MS,
} from '../lib/reset-radar.js'
import {
  RESET_CACHE_FILE, RESET_CACHE_TTL_MS, clearResetCache, loadResetCache, parseResetCache, saveResetCache,
} from '../lib/reset-cache.js'

const NOW = Date.UTC(2026, 11, 29, 18, 0, 0)
const LATEST_AT = Date.UTC(2026, 11, 29, 0, 0, 0)
const SCHEDULED_AT = Date.UTC(2026, 11, 30, 8, 0, 0)

function event(id, announcedAt, extra = {}) {
  return {
    id, reset_type: 'regular', announced_at: new Date(announcedAt).toISOString(),
    text: `event ${id}`, source: { type: 'x_post', author: 'thsottiaux', url: `https://x.com/thsottiaux/status/${id}` },
    ...extra,
  }
}

function tiboStatus(overrides = {}) {
  return {
    data: {
      latest_reset: event('2137685978311720999', LATEST_AT),
      scheduled_reset: {
        id: '2137714741552595054', status: 'scheduled', reset_type: 'regular',
        announced_at: '2026-12-29T00:58:05.000Z', scheduled_for: new Date(SCHEDULED_AT).toISOString(),
        text: '@mgeorgi We will reset again tomorrow',
        translation: { text: '我们明天会再次重置', language: 'zh-CN' },
        source: { type: 'x_post', author: 'thsottiaux', url: 'https://x.com/thsottiaux/status/2137714741552595054' },
      },
      active_watch: {
        id: 'watch-1', observed_at: '2026-12-29T10:00:00.000Z', expires_at: '2026-12-30T10:00:00.000Z',
        text: 'A reset may land tomorrow', reset_chance_percent: 42,
        forecast_window: { start: '2026-12-30T08:00:00.000Z', end: '2026-12-31T08:00:00.000Z' },
        source: { url: 'https://x.com/thsottiaux/status/watch1' },
      },
      stats: { total: 82, last_reset_at: new Date(LATEST_AT).toISOString(), avg_interval_days: 5.8 },
      ...overrides,
    },
    stale: false,
    time_assessment: { state: 'upcoming', confidence: 'low', window_start: null, window_end: new Date(SCHEDULED_AT).toISOString(), reason: 'reference deadline' },
    provenance: { watch_expired: false },
  }
}

function tiboHistory() {
  return { data: [
    event('2137685978311720999', LATEST_AT, { translation: { text: 'Codex 使用限额已重置。' } }),
    event('2137338978378641753', LATEST_AT - 5 * 86_400_000),
    event('banked-1', LATEST_AT - 7 * 86_400_000, { reset_type: 'banked', text: 'Banked reset is online' }),
  ] }
}

function codexStatus(overrides = {}) {
  return { data: {
    latest_reset: event('2137685978311720999', LATEST_AT),
    scheduled_reset: {
      id: '2137714741552595054', reset_type: 'regular', announced_at: '2026-12-29T00:58:05.000Z',
      scheduled_for: new Date(SCHEDULED_AT).toISOString(), text: '@mgeorgi We will reset again tomorrow',
      source: { url: 'https://x.com/thsottiaux/status/2137714741552595054' },
    },
    active_watch: null, stats: { total: 82 },
    ...overrides,
  }, meta: { generated_at: '2026-12-29T17:59:00.000Z' } }
}

function codexHistory() {
  return { data: [
    event('2137685978311720999', LATEST_AT),
    event('2137338978378641753', LATEST_AT - 5 * 86_400_000),
  ], pagination: { has_more: true } }
}

function aiPage() {
  return [
    '<section class="reset-hero hero-wait">',
    '<span class="hero-badge">Reset coming</span>',
    '<p class="hero-label">Expected</p><p class="hero-big">before Dec 30, 08:00 UTC</p>',
    '<a class="hero-link" href="/en/reset/2137714741552595054/">View this round</a>',
    '<figure class="hero-quote"><figcaption><a href="https://x.com/thsottiaux/status/2137714741552595054">',
    '<time datetime="2026-12-29T00:58:05Z">Dec 29</time></a></figcaption><blockquote>We will reset again tomorrow</blockquote></figure>',
    '</section>',
    '<a class="reset-row is-open" href="/en/reset/2137714741552595054/"><time datetime="2026-12-29T00:58:05Z">Dec 29</time></a>',
    '<a class="reset-row" href="/en/reset/2/"><time datetime="2026-12-29T00:00:00Z">Dec 29</time></a>',
  ].join('')
}

test('buildResetRadar normalizes history and merges predictions with provenance', () => {
  const radar = buildResetRadar({
    now: NOW,
    tiboStatus: tiboStatus(), tiboHistory: tiboHistory(),
    codexStatus: codexStatus(), codexHistory: codexHistory(),
    aiHtml: aiPage(),
  })
  assert.equal(radar.enabled, true)
  assert.equal(radar.state, 'ready')
  assert.equal(radar.stale, false)
  assert.equal(radar.lastReset?.id, '2137685978311720999')
  assert.equal(radar.lastReset?.translation, 'Codex 使用限额已重置。')
  assert.equal(radar.history.length, 3)
  assert.equal(radar.history[0].id, '2137685978311720999')
  assert.equal(radar.history[2].kind, 'banked')
  assert.equal(radar.stats.total, 82)
  assert.equal(radar.stats.sampleSize, 1)
  assert.equal(radar.stats.avgIntervalDays, 5)
  assert.equal(radar.stats.medianIntervalDays, 5)
  // TIBO's scheduled announcement, AI Reset Alert's independent echo, then
  // TIBO's active watch. Codex Resets' duplicate announcement is deduped.
  assert.deepEqual(radar.predictions.map((p) => `${p.source}:${p.kind}`), [
    'tibo:scheduled', 'airesetalert:expected', 'tibo:watch',
  ])
  const scheduled = radar.predictions[0]
  assert.equal(scheduled.scheduledFor, SCHEDULED_AT)
  assert.equal(scheduled.windowEnd, SCHEDULED_AT)
  assert.equal(scheduled.translation, '我们明天会再次重置')
  assert.equal(scheduled.confidence, 'low')
  assert.equal(radar.predictions[1].id, '2137714741552595054')
  assert.equal(radar.predictions[1].scheduledFor, SCHEDULED_AT)
  assert.equal(radar.predictions[2].probability, 42)
  assert.equal(radar.predictions[2].windowStart, Date.UTC(2026, 11, 30, 8, 0, 0))
  assert.match(radar.forecastSignature, /^[0-9a-f]{16}$/)
  assert.deepEqual(radar.sources.map((s) => s.ok), [true, true, true])
  assert.equal(radar.sources[0].eventCount, 3)
  assert.equal(radar.sources[2].eventCount, 2)
})

test('disabledResetRadar is the immediate off snapshot with no source data', () => {
  const radar = disabledResetRadar(NOW)
  assert.equal(radar.enabled, false)
  assert.equal(radar.state, 'unavailable')
  assert.equal(radar.fetchedAt, NOW)
  assert.deepEqual(radar.history, [])
  assert.deepEqual(radar.predictions, [])
  assert.deepEqual(radar.sources, [])
  assert.equal(radar.forecastSignature, '')
  assert.equal(radar.stats.total, 0)
})

test('expired watches are dropped and a failed source is reported without hiding the rest', () => {
  const status = tiboStatus({
    active_watch: {
      id: 'watch-old', observed_at: '2026-12-28T10:00:00.000Z',
      expires_at: '2026-12-29T10:00:00.000Z', text: 'old watch',
    },
  })
  const radar = buildResetRadar({
    now: NOW, tiboStatus: status, tiboHistory: tiboHistory(),
    codexStatus: null, codexHistory: null, aiHtml: null,
    problems: { 'codex-resets': 'HTTP 503', airesetalert: 'timeout' },
  })
  assert.equal(radar.state, 'ready')
  assert.deepEqual(radar.predictions.map((p) => p.kind), ['scheduled'])
  assert.equal(radar.sources[1].ok, false)
  assert.equal(radar.sources[1].problem, 'HTTP 503')
  assert.equal(radar.sources[2].problem, 'timeout')
  // The TIBO snapshot itself is stale, so the aggregated view says so.
  const stale = buildResetRadar({
    now: NOW, tiboStatus: { ...status, stale: true }, tiboHistory: { ...tiboHistory(), stale: true },
    codexStatus: null, codexHistory: null, aiHtml: null,
  })
  assert.equal(stale.state, 'ready')
  assert.equal(stale.sources[0].stale, true)
  assert.equal(stale.stale, true)
  const gone = buildResetRadar({
    now: NOW, tiboStatus: null, tiboHistory: null, codexStatus: null, codexHistory: null, aiHtml: null,
  })
  assert.equal(gone.state, 'unavailable')
  assert.equal(gone.stale, true)
  assert.deepEqual(gone.sources.map((s) => s.ok), [false, false, false])
  assert.equal(gone.forecastSignature, '')
})

test('Codex Resets is the fallback history and announcement source when TIBO fails', () => {
  const radar = buildResetRadar({
    now: NOW, tiboStatus: null, tiboHistory: { data: [{ broken: true }] },
    codexStatus: codexStatus(), codexHistory: codexHistory(), aiHtml: null,
    problems: { tibo: 'HTTP 503', airesetalert: 'HTTP 429' },
  })
  assert.equal(radar.state, 'ready')
  assert.equal(radar.stale, false)
  assert.equal(radar.history.length, 2)
  assert.equal(radar.predictions.length, 1)
  assert.equal(radar.predictions[0].source, 'codex-resets')
  assert.equal(radar.lastReset?.id, '2137685978311720999')
})

test('history left over from a failed status source is marked stale', () => {
  const radar = buildResetRadar({
    now: NOW, tiboStatus: null, tiboHistory: tiboHistory(),
    codexStatus: null, codexHistory: null, aiHtml: null,
    problems: { tibo: 'timeout' },
  })
  assert.equal(radar.state, 'ready')
  assert.equal(radar.history.length, 3)
  assert.equal(radar.stale, true)
  assert.equal(radar.sources[0].ok, false)
})

test('AI Reset Alert parsing is conservative about the hero and deadline', () => {
  const view = parseAiResetAlert(aiPage(), NOW)
  assert.equal(view?.eventCount, 2)
  assert.equal(view?.prediction?.sourceUrl, 'https://x.com/thsottiaux/status/2137714741552595054')
  assert.equal(view?.prediction?.text, 'We will reset again tomorrow')
  assert.equal(view?.latestAt, Date.UTC(2026, 11, 29, 0, 58, 5))
  assert.equal(parseAiDeadline('before Dec 30, 08:00 UTC', Date.UTC(2026, 11, 29, 0, 58, 5), NOW), SCHEDULED_AT)
  assert.equal(parseAiDeadline('before Jan 2, 08:00 UTC', Date.UTC(2026, 11, 29, 0, 58, 5), NOW), Date.UTC(2027, 0, 2, 8, 0, 0))
  assert.equal(parseAiDeadline('soon', NOW, NOW), null)
  // A hero with no live announcement and no forecast badge is not a prediction.
  const idle = parseAiResetAlert('<section class="reset-hero"><span class="hero-badge">No reset today</span></section>', NOW)
  assert.equal(idle?.prediction, null)
  assert.equal(parseAiResetAlert('<html>not the tracker</html>', NOW), null)
})

test('a malformed AI hero link is ignored without discarding healthy sources', () => {
  const badHero = '<section class="reset-hero"><span class="hero-badge">Reset coming</span><p class="hero-big">before Dec 30, 08:00 UTC</p><a class="hero-link" href="http://[">bad</a><figcaption><time datetime="2026-12-29T00:58:05Z">Dec 29</time></figcaption><blockquote>We will reset</blockquote></section>'
  assert.doesNotThrow(() => parseAiResetAlert(badHero, NOW))
  const parsed = parseAiResetAlert(badHero, NOW)
  assert.equal(parsed?.prediction?.sourceUrl, null)
  assert.equal(parsed?.prediction?.text, 'We will reset')
  const radar = buildResetRadar({
    now: NOW, tiboStatus: tiboStatus(), tiboHistory: tiboHistory(),
    codexStatus: null, codexHistory: null, aiHtml: badHero,
  })
  assert.equal(radar.state, 'ready')
  assert.deepEqual(radar.predictions.map((p) => p.source), ['tibo', 'airesetalert', 'tibo'])
  assert.equal(radar.sources[2].ok, true)
})

test('external links are restricted to credential-free HTTPS from allowed hosts', () => {
  const history = { data: [
    { ...event('ok', LATEST_AT), source: { url: 'https://x.com/thsottiaux/status/1' } },
    { ...event('http', LATEST_AT - 1), source: { url: 'http://evil.example/phish' } },
    { ...event('foreign', LATEST_AT - 2), source: { url: 'https://evil.example/phish' } },
    { ...event('creds', LATEST_AT - 3), source: { url: 'https://user:pass@x.com/thsottiaux/status/1' } },
  ] }
  const radar = buildResetRadar({
    now: NOW, tiboStatus: null, tiboHistory: history,
    codexStatus: null, codexHistory: null, aiHtml: null,
  })
  const byId = Object.fromEntries(radar.history.map((entry) => [entry.id, entry.sourceUrl]))
  assert.equal(byId.ok, 'https://x.com/thsottiaux/status/1')
  assert.equal(byId.http, null)
  assert.equal(byId.foreign, null)
  assert.equal(byId.creds, null)
  const evilHero = '<section class="reset-hero"><span class="hero-badge">Reset coming</span><p class="hero-big">before Dec 30, 08:00 UTC</p><a class="hero-link" href="//evil.example/phish">x</a><blockquote>Hi</blockquote></section>'
  assert.equal(parseAiResetAlert(evilHero, NOW)?.prediction?.sourceUrl, null)
  const relHero = '<section class="reset-hero"><span class="hero-badge">Reset coming</span><a class="hero-link" href="/en/reset/123/">x</a><blockquote>Hi</blockquote></section>'
  assert.equal(parseAiResetAlert(relHero, NOW)?.prediction?.sourceUrl, 'https://airesetalert.com/en/reset/123/')
})

test('negative or unrelated hero badges are not predictions', () => {
  for (const badge of ['No reset coming', 'Nothing coming soon', 'No reset today']) {
    const page = '<section class="reset-hero"><span class="hero-badge">' + badge + '</span><p class="hero-big">before Dec 30, 08:00 UTC</p><blockquote>soon</blockquote></section>'
    assert.equal(parseAiResetAlert(page, NOW)?.prediction, null, badge)
  }
})

test('history is capped to the newest 40 rows even when upstream returns more', () => {
  const many = { data: Array.from({ length: 45 }, (_, index) => event('e' + String(index), LATEST_AT - index * 3_600_000)) }
  const radar = buildResetRadar({
    now: NOW, tiboStatus: tiboStatus({ latest_reset: null, stats: { total: 45 } }), tiboHistory: many,
    codexStatus: null, codexHistory: null, aiHtml: null,
  })
  assert.equal(radar.history.length, 40)
  assert.equal(radar.history[0].id, 'e0')
  assert.equal(radar.history.at(-1).id, 'e39')
})

test('a failed history subrequest is visible on an otherwise reachable source', async () => {
  const reader = new ResetRadarReader({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes('tibo.cc/api/v1/status')) return Response.json(tiboStatus({ active_watch: null }))
      if (url.includes('tibo.cc/api/v1/resets')) return new Response('down', { status: 503 })
      return new Response('down', { status: 503 })
    },
    now: () => NOW,
    retryDelayMs: 0,
  })
  await reader.read()
  const radar = await reader.read()
  assert.equal(radar.state, 'ready')
  assert.equal(radar.sources[0].ok, true)
  assert.equal(radar.sources[0].problem, 'HTTP 503')
  assert.equal(radar.sources[0].stale, true)
  assert.equal(radar.sources[0].eventCount, 0)
  assert.equal(radar.stale, true)
})

function readerFetch(counts, { failAll = false, calm = false } = {}) {
  return async (input) => {
    const url = String(input)
    const key = url.includes('tibo.cc/api/v1/status') ? 'tiboStatus'
      : url.includes('tibo.cc/api/v1/resets') ? 'tiboHistory'
        : url.includes('codex-resets.com/api/v1/status') ? 'codexStatus'
          : url.includes('codex-resets.com/api/v1/resets') ? 'codexHistory' : 'ai'
    counts[key] = (counts[key] ?? 0) + 1
    if (failAll) return new Response('down', { status: 503 })
    if (key === 'ai') {
      const html = calm
        ? '<section class="reset-hero"><span class="hero-badge">No reset today</span></section>'
        : aiPage()
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
    }
    const payload = key === 'tiboStatus'
      ? tiboStatus(calm ? { scheduled_reset: null, active_watch: null } : {})
      : key === 'tiboHistory' ? tiboHistory()
        : key === 'codexStatus' ? codexStatus(calm ? { scheduled_reset: null, active_watch: null } : {})
          : codexHistory()
    return Response.json(payload)
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

test('ResetRadarReader caches and refreshes in the background after the active interval', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({ fetchImpl: readerFetch(counts), now: () => clock, retryDelayMs: 0 })
  await reader.read()
  const first = await reader.read()
  assert.equal(first.state, 'ready')
  assert.equal(first.predictions.length, 3)
  assert.equal(counts.tiboStatus, 1)
  assert.equal(counts.ai, 1)
  // A second automatic read inside the interval is served from cache.
  clock += RESET_ACTIVE_TTL_MS - 1
  const cached = await reader.read()
  assert.equal(cached.fetchedAt, first.fetchedAt)
  assert.equal(counts.tiboStatus, 1)
  // Once due, the cached snapshot is returned immediately and refreshed behind it.
  clock += 1
  const stale = await reader.read()
  assert.equal(stale.fetchedAt, first.fetchedAt)
  assert.equal(stale.refreshing, true)
  await settle()
  assert.equal(counts.tiboStatus, 2)
  const updated = await reader.read()
  assert.equal(updated.fetchedAt, clock)
  assert.equal(updated.refreshing, undefined)
  assert.equal(counts.tiboStatus, 2)
})

test('the idle automatic interval is five minutes and active is one hour', () => {
  assert.equal(RESET_TTL_MS, 5 * 60_000)
  assert.equal(RESET_ACTIVE_TTL_MS, 60 * 60_000)
})

test('ResetRadarReader waits five minutes between automatic refreshes with no prediction', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({
    fetchImpl: readerFetch(counts, { calm: true }), now: () => clock, retryDelayMs: 0,
  })
  await reader.read()
  const first = await reader.read()
  assert.equal(first.state, 'ready')
  assert.equal(first.predictions.length, 0)
  assert.equal(counts.tiboStatus, 1)
  clock += RESET_TTL_MS - 1
  await reader.read()
  assert.equal(counts.tiboStatus, 1)
  clock += 1
  const stale = await reader.read()
  assert.equal(stale.fetchedAt, first.fetchedAt)
  await settle()
  assert.equal(counts.tiboStatus, 2)
  clock += 1
  const updated = await reader.read()
  assert.equal(updated.fetchedAt, NOW + RESET_TTL_MS)
})

test('manual refresh respects the force interval and the 10 RPM per-endpoint cap', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({
    fetchImpl: readerFetch(counts, { calm: true }), now: () => clock, retryDelayMs: 0,
  })
  await reader.read()
  await reader.read()
  assert.equal(counts.tiboStatus, 1)
  // The manual gate spaces refreshes by 6 seconds: 10 in any rolling minute.
  for (let index = 1; index < RESET_ENDPOINT_RPM; index += 1) {
    clock += RESET_MIN_FORCE_MS
    await reader.read({ force: true })
    assert.equal(counts.tiboStatus, index + 1)
    assert.equal(counts.ai, index + 1)
  }
  assert.equal(counts.tiboStatus, RESET_ENDPOINT_RPM)
  // Too soon after the last manual refresh: cache only, no upstream request.
  clock += 3_000
  await reader.read({ force: true })
  assert.equal(counts.tiboStatus, RESET_ENDPOINT_RPM)
  // Once the rolling minute frees one slot, one more refresh is allowed.
  clock += 3_000
  await reader.read({ force: true })
  assert.equal(counts.tiboStatus, RESET_ENDPOINT_RPM + 1)
})

test('ResetRadarReader retries transient failures a bounded number of times', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({
    fetchImpl: readerFetch(counts, { failAll: true }), now: () => clock, retryDelayMs: 0,
  })
  await reader.read()
  const first = await reader.read()
  assert.equal(first.state, 'unavailable')
  assert.deepEqual(first.sources.map((source) => source.problem), ['HTTP 503', 'HTTP 503', 'HTTP 503'])
  const attempts = RESET_MAX_RETRIES + 1
  assert.equal(counts.tiboStatus, attempts)
  assert.equal(counts.ai, attempts)
  // No hammering: a read inside the idle wait does not reach upstream again.
  clock += 10_000
  const waiting = await reader.read()
  assert.equal(waiting.state, 'unavailable')
  assert.equal(counts.tiboStatus, attempts)
  // After the idle interval one more bounded round runs.
  clock += RESET_TTL_MS - 10_000
  await reader.read()
  await reader.read()
  assert.equal(counts.tiboStatus, attempts * 2)
  // A transient failure on the first attempt recovers on retry.
  const recoveredCounts = {}
  const base = readerFetch(recoveredCounts)
  let failOnce = false
  const recovered = new ResetRadarReader({
    fetchImpl: async (input, init) => {
      if (String(input).includes('tibo.cc/api/v1/status') && !failOnce) {
        failOnce = true
        recoveredCounts.tiboStatus = (recoveredCounts.tiboStatus ?? 0) + 1
        return new Response('down', { status: 503 })
      }
      return base(input, init)
    },
    now: () => clock,
    retryDelayMs: 0,
  })
  await recovered.read()
  const ok = await recovered.read()
  assert.equal(ok.state, 'ready')
  assert.equal(ok.sources[0].ok, true)
  assert.equal(recoveredCounts.tiboStatus, 2)
  // A permanent 4xx is not retried.
  const notFound = {}
  const noRetry = new ResetRadarReader({
    fetchImpl: async (input) => {
      const url = String(input)
      const key = url.includes('tibo.cc/api/v1/status') ? 'tiboStatus' : 'other'
      notFound[key] = (notFound[key] ?? 0) + 1
      return new Response('missing', { status: 404 })
    },
    now: () => clock,
    retryDelayMs: 0,
  })
  await noRetry.read()
  const missing = await noRetry.read()
  assert.equal(missing.state, 'unavailable')
  assert.equal(notFound.tiboStatus, 1)
})

test('a timeout while reading a JSON body is reported as timeout, not invalid JSON', async () => {
  const counts = {}
  const base = readerFetch(counts)
  const reader = new ResetRadarReader({
    fetchImpl: async (input) => {
      if (String(input).includes('tibo.cc/api/v1/status')) {
        counts.tiboStatus = (counts.tiboStatus ?? 0) + 1
        return {
          ok: true, status: 200,
          json: async () => { throw new DOMException('signal timed out', 'TimeoutError') },
        }
      }
      return base(input)
    },
    now: () => NOW,
    retryDelayMs: 0,
  })
  await reader.read()
  const timedOut = await reader.read()
  assert.equal(timedOut.sources[0].problem, 'timeout')
  assert.equal(counts.tiboStatus, RESET_MAX_RETRIES + 1)

  const invalidCounts = {}
  const invalidBase = readerFetch(invalidCounts)
  const invalid = new ResetRadarReader({
    fetchImpl: async (input) => {
      if (String(input).includes('tibo.cc/api/v1/status')) {
        invalidCounts.tiboStatus = (invalidCounts.tiboStatus ?? 0) + 1
        return {
          ok: true, status: 200,
          json: async () => { throw new SyntaxError('Unexpected token') },
        }
      }
      return invalidBase(input)
    },
    now: () => NOW,
    retryDelayMs: 0,
  })
  await invalid.read()
  const brokenJson = await invalid.read()
  assert.equal(brokenJson.sources[0].problem, 'invalid JSON')
  assert.equal(invalidCounts.tiboStatus, RESET_MAX_RETRIES + 1)
})

test('the persisted cache is served immediately and survives a failed refresh for 30 days', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-cache-'))
  try {
    let clock = NOW
    const counts = {}
    const online = readerFetch(counts)
    let offline = false
    const reader = new ResetRadarReader({
      fetchImpl: async (input, init) => offline ? new Response('down', { status: 503 }) : online(input, init),
      now: () => clock, cacheHome: home, retryDelayMs: 0,
    })
    await reader.read()
    const first = await reader.read()
    assert.equal(first.state, 'ready')
    assert.equal(first.history.length, 3)
    const stored = JSON.parse(await readFile(join(home, RESET_CACHE_FILE), 'utf8'))
    assert.equal(stored.version, 1)
    assert.equal(stored.endpoints.tiboStatus.fetchedAt, NOW)
    assert.ok(stored.endpoints.tiboHistory.value.data.length > 0)
    assert.equal(typeof stored.endpoints.ai.value, 'string')

    offline = true
    clock += 86_400_000
    const warmer = new ResetRadarReader({
      fetchImpl: async () => new Response('down', { status: 503 }),
      now: () => clock, cacheHome: home, retryDelayMs: 0,
    })
    const cached = await warmer.read()
    assert.equal(cached.state, 'ready')
    assert.equal(cached.history.length, 3)
    assert.equal(cached.fetchedAt, NOW)
    await settle()
    const afterFailure = await warmer.read()
    assert.equal(afterFailure.state, 'ready')
    assert.equal(afterFailure.history.length, 3)
    assert.equal(afterFailure.sources[0].problem, 'HTTP 503')
    assert.equal(afterFailure.sources[0].stale, true)
    assert.equal(afterFailure.stale, true)

    // Past 30 days the cached payloads are ignored and the read goes upstream.
    clock = NOW + RESET_CACHE_TTL_MS + 1
    const expired = new ResetRadarReader({
      fetchImpl: async () => new Response('down', { status: 503 }),
      now: () => clock, cacheHome: home, retryDelayMs: 0,
    })
    await expired.read()
    const gone = await expired.read()
    assert.equal(gone.state, 'unavailable')
    assert.equal(gone.history.length, 0)
    clearResetCache(home)
    assert.equal(loadResetCache(home, clock), null)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('parseResetCache validates entries and drops expired or malformed payloads', () => {
  const fresh = NOW - 1_000
  const raw = {
    version: 1,
    endpoints: {
      tiboStatus: { fetchedAt: fresh, value: tiboStatus() },
      tiboHistory: { fetchedAt: NOW - RESET_CACHE_TTL_MS - 1, value: tiboHistory() },
      codexStatus: { fetchedAt: fresh, value: codexStatus() },
      codexHistory: { fetchedAt: fresh, value: { data: 'not-an-array' } },
      ai: { fetchedAt: fresh, value: 42 },
    },
  }
  const parsed = parseResetCache(raw, NOW)
  assert.deepEqual(Object.keys(parsed.endpoints).sort(), ['codexStatus', 'tiboStatus'])
  assert.equal(parsed.endpoints.tiboStatus.fetchedAt, fresh)
  assert.equal(parseResetCache({ version: 2, endpoints: raw.endpoints }, NOW), null)
  assert.equal(parseResetCache({ version: 1, endpoints: {} }, NOW), null)
  const future = parseResetCache({ version: 1, endpoints: { tiboStatus: { fetchedAt: NOW + 60_000, value: tiboStatus() } } }, NOW)
  assert.equal(future.endpoints.tiboStatus.fetchedAt, NOW)
  assert.equal(parseResetCache(raw, NOW + RESET_CACHE_TTL_MS + 1, RESET_CACHE_TTL_MS), null)
  // saveResetCache persists and loadResetCache reads the same payload back.
  assert.equal(typeof saveResetCache, 'function')
})

test('parseStatusPayload tolerates missing fields and never fabricates a time', () => {
  assert.equal(parseStatusPayload(null, 'tibo'), null)
  const empty = parseStatusPayload({ data: { latest_reset: null, scheduled_reset: null, active_watch: null, stats: null } }, 'tibo')
  assert.deepEqual(empty, { latest: null, scheduled: null, watch: null, total: null })
  const scheduled = parseStatusPayload({
    data: { scheduled_reset: { id: 's', text: 'We will reset tomorrow', source: { url: 'javascript:alert(1)' } } },
  }, 'tibo')
  assert.equal(scheduled?.scheduled?.scheduledFor, null)
  assert.equal(scheduled?.scheduled?.sourceUrl, null)
  assert.equal(scheduled?.scheduled?.windowStart, null)
})
