import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildResetRadar, disabledResetRadar, parseAiDeadline, parseAiResetAlert, parseStatusPayload, ResetRadarReader,
  RESET_FAILURE_BACKOFF_MS, RESET_MIN_FORCE_MS, RESET_TTL_MS,
} from '../lib/reset-radar.js'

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

function codexStatus() {
  return { data: {
    latest_reset: event('2137685978311720999', LATEST_AT),
    scheduled_reset: {
      id: '2137714741552595054', reset_type: 'regular', announced_at: '2026-12-29T00:58:05.000Z',
      scheduled_for: new Date(SCHEDULED_AT).toISOString(), text: '@mgeorgi We will reset again tomorrow',
      source: { url: 'https://x.com/thsottiaux/status/2137714741552595054' },
    },
    active_watch: null, stats: { total: 82 },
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
  })
  const radar = await reader.read()
  assert.equal(radar.state, 'ready')
  assert.equal(radar.sources[0].ok, true)
  assert.equal(radar.sources[0].problem, 'HTTP 503')
  assert.equal(radar.sources[0].stale, true)
  assert.equal(radar.sources[0].eventCount, 0)
  assert.equal(radar.stale, true)
})

function readerFetch(counts, { failAll = false } = {}) {
  return async (input) => {
    const url = String(input)
    const key = url.includes('tibo.cc/api/v1/status') ? 'tiboStatus'
      : url.includes('tibo.cc/api/v1/resets') ? 'tiboHistory'
        : url.includes('codex-resets.com/api/v1/status') ? 'codexStatus'
          : url.includes('codex-resets.com/api/v1/resets') ? 'codexHistory' : 'ai'
    counts[key] = (counts[key] ?? 0) + 1
    if (failAll) return new Response('down', { status: 503 })
    if (key === 'ai') return new Response(aiPage(), { status: 200, headers: { 'content-type': 'text/html' } })
    const payload = key === 'tiboStatus' ? tiboStatus()
      : key === 'tiboHistory' ? tiboHistory()
        : key === 'codexStatus' ? codexStatus() : codexHistory()
    return Response.json(payload)
  }
}

test('ResetRadarReader caches, enforces the force interval, and retries after backoff', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({ fetchImpl: readerFetch(counts), now: () => clock })
  const first = await reader.read()
  assert.equal(first.state, 'ready')
  assert.equal(counts.tiboStatus, 1)
  assert.equal(counts.ai, 1)
  await reader.read()
  assert.equal(counts.tiboStatus, 1)
  // A forced refresh inside the minimum interval still returns the cache.
  clock += 5_000
  await reader.read({ force: true })
  assert.equal(counts.tiboStatus, 1)
  // Past the minimum force gap, an explicit refresh goes upstream.
  clock += RESET_MIN_FORCE_MS
  await reader.read({ force: true })
  assert.equal(counts.tiboStatus, 2)
  // Past the TTL, an automatic read refreshes too.
  clock += RESET_TTL_MS
  await reader.read()
  assert.equal(counts.tiboStatus, 3)
})

test('ResetRadarReader reports all-source failure and backs off instead of hammering', async () => {
  let clock = NOW
  const counts = {}
  const reader = new ResetRadarReader({ fetchImpl: readerFetch(counts, { failAll: true }), now: () => clock })
  const first = await reader.read()
  assert.equal(first.state, 'unavailable')
  assert.deepEqual(first.sources.map((s) => s.problem), ['HTTP 503', 'HTTP 503', 'HTTP 503'])
  assert.equal(counts.tiboStatus, 1)
  clock += 10_000
  await reader.read()
  assert.equal(counts.tiboStatus, 1)
  clock += RESET_FAILURE_BACKOFF_MS
  await reader.read()
  assert.equal(counts.tiboStatus, 2)
  // Partial success clears the backoff and keeps the healthy source visible.
  const partial = new ResetRadarReader({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.includes('tibo.cc/api/v1/status')) return Response.json(tiboStatus({ active_watch: null }))
      if (url.includes('tibo.cc/api/v1/resets')) return Response.json(tiboHistory())
      return new Response('down', { status: 503 })
    },
    now: () => NOW,
  })
  const snapshot = await partial.read()
  assert.equal(snapshot.state, 'ready')
  assert.equal(snapshot.sources[0].ok, true)
  assert.equal(snapshot.sources[2].ok, false)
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
