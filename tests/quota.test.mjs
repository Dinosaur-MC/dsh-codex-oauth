import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  QuotaReader, parseQuota,
  QUOTA_TTL_MS, MIN_FORCE_INTERVAL_MS, FAILURE_BACKOFF_MS, EXPIRED_BACKOFF_MS,
  RATE_LIMIT_BASE_MS, MAX_BACKOFF_MS,
} from '../lib/quota.js'

const now = 1_800_000_000_000
const payload = {
  rate_limit: {
    primary_window: { used_percent: 26, limit_window_seconds: 18_000, reset_at: now / 1000 + 60, reset_after_seconds: 59 },
    secondary_window: { used_percent: 100, limit_window_seconds: 604_800, reset_after_seconds: 600 },
  },
  email: 'never-return-this',
  code_review_rate_limit: { primary_window: { used_percent: 50 } },
}

test('only standard windows cross the wire; convert used to remaining and seconds to ms', () => {
  assert.deepEqual(parseQuota(payload, now), {
    state: 'ready', checkedAt: now, windows: [
      { kind: 'primary', remaining: 74, durationSeconds: 18000, resetsAt: now + 60_000 },
      { kind: 'secondary', remaining: 0, durationSeconds: 604800, resetsAt: now + 600_000 },
    ],
  })
})

test('missing and malformed windows are not reported as full or empty', () => {
  for (const used_percent of [null, undefined, true, '60', NaN, -1, 101]) {
    assert.deepEqual(parseQuota({ rate_limit: { primary_window: { used_percent } } }, now), { state: 'unavailable' })
  }
  assert.deepEqual(parseQuota({ rate_limit: { secondary_window: { used_percent: 0 } } }, now).windows,
    [{ kind: 'secondary', remaining: 100, durationSeconds: null, resetsAt: null }])
  assert.deepEqual(parseQuota(null, now), { state: 'unavailable' })
})

const grant = { kind: 'grant', payload: { type: 'oauth', access: 'fake-access', refresh: 'not-used', accountId: 'fake-id' } }
const store = { async readRecord(key) { assert.equal(key, 'llm-pi-ai/openai-codex'); return grant } }

test('quota uses the current OAuth access only, at a fixed URL without redirects', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload))
  const reader = new QuotaReader()
  const quota = await reader.read(store)
  assert.equal(quota.state, 'ready')
  assert.doesNotMatch(JSON.stringify(quota), /fake-|not-used|never-return/)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(options.headers, { Accept: 'application/json', Authorization: 'Bearer fake-access', 'ChatGPT-Account-Id': 'fake-id' })
  assert.ok(options.signal instanceof AbortSignal)
  reader.invalidate()
  await reader.read({ readRecord: async () => ({ kind: 'grant', payload: { type: 'oauth', access: 'second' } }) })
  assert.deepEqual(fetch.mock.calls[1].arguments[1].headers, { Accept: 'application/json', Authorization: 'Bearer second' })
})

test('missing, non-OAuth and expired grants never start network or auth operations', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload))
  for (const record of [undefined, { kind: 'api-key', key: 'unused' }, { kind: 'grant', payload: { access: 'wrong' } }]) {
    assert.deepEqual(await new QuotaReader().read({ readRecord: async () => record }), { state: 'signedOut' })
  }
  const expired = { kind: 'grant', payload: { ...grant.payload, expires: 1 } }
  assert.deepEqual(await new QuotaReader().read({ readRecord: async () => expired }), { state: 'expired' })
  assert.deepEqual(await new QuotaReader().read(undefined), { state: 'unavailable' })
  assert.equal(fetch.mock.callCount(), 0)
})

test('HTTP errors, invalid JSON and network errors expose only safe states', async (t) => {
  const reader = new QuotaReader()
  let response
  t.mock.method(globalThis, 'fetch', async () => {
    if (!response) throw new Error('fake-access')
    return response
  })
  assert.deepEqual(await reader.read(store), { state: 'unavailable' })
  for (const [status, state] of [[401, 'expired'], [429, 'limited'], [503, 'unavailable'], [200, 'unavailable']]) {
    response = new Response('fake-access', { status })
    reader.invalidate()
    assert.deepEqual(await reader.read(store), { state })
  }
})

test('a successful snapshot is reused within the TTL and forced refreshes keep a minimum interval', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 20 + calls, limit_window_seconds: 18_000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  const reader = new QuotaReader()
  const first = await reader.read(store)
  assert.equal(first.state, 'ready')
  assert.deepEqual(await reader.read(store), first)
  assert.equal(calls, 1)
  // A forced refresh inside the minimum interval still answers with the cache.
  assert.deepEqual(await reader.read(store, { force: true }), first)
  assert.equal(calls, 1)
  clock += MIN_FORCE_INTERVAL_MS - 1
  assert.deepEqual(await reader.read(store, { force: true }), first)
  assert.equal(calls, 1)
  clock += 1
  const forced = await reader.read(store, { force: true })
  assert.notDeepEqual(forced, first)
  assert.equal(forced.windows[0].remaining, 78)
  assert.equal(calls, 2)
  await reader.read(store)
  assert.equal(calls, 2)
})

test('a passed reset window or the TTL triggers the next automatic read', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  let resetIn = 5
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: Math.floor(clock / 1000) + resetIn },
      },
    })
  })
  const reader = new QuotaReader()
  await reader.read(store)
  await reader.read(store)
  assert.equal(calls, 1)
  clock += 5_000
  resetIn = 3600
  const afterReset = await reader.read(store)
  assert.equal(afterReset.state, 'ready')
  assert.equal(calls, 2)
  clock += 1_000
  await reader.read(store)
  assert.equal(calls, 2)
  clock += QUOTA_TTL_MS
  await reader.read(store)
  assert.equal(calls, 3)
})

test('429 respects Retry-After and then backs off exponentially up to the cap', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  let headers = { 'retry-after': '30' }
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return new Response('{}', { status: 429, headers })
  })
  const retryAfterReader = new QuotaReader()
  assert.deepEqual(await retryAfterReader.read(store), { state: 'limited' })
  assert.equal(calls, 1)
  await retryAfterReader.read(store, { force: true })
  await retryAfterReader.read(store)
  assert.equal(calls, 1)
  clock += 29_000
  await retryAfterReader.read(store, { force: true })
  assert.equal(calls, 1)
  clock += 1_000
  await retryAfterReader.read(store, { force: true })
  assert.equal(calls, 2)

  const reader = new QuotaReader()
  headers = {}
  calls = 0
  clock = now
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    await reader.read(store)
    assert.equal(calls, attempt)
    const expected = Math.min(MAX_BACKOFF_MS, RATE_LIMIT_BASE_MS * 2 ** (attempt - 1))
    if (attempt === 6) break
    clock += expected - 1
    await reader.read(store, { force: true })
    assert.equal(calls, attempt)
    clock += 1
  }
})

test('expired and failed reads share short cooldowns before retrying', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let status = 503
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return new Response('{}', { status })
  })
  const reader = new QuotaReader()
  assert.deepEqual(await reader.read(store), { state: 'unavailable' })
  clock += FAILURE_BACKOFF_MS - 1
  await reader.read(store, { force: true })
  assert.equal(calls, 1)
  clock += 1
  status = 401
  assert.deepEqual(await reader.read(store), { state: 'expired' })
  assert.equal(calls, 2)
  clock += EXPIRED_BACKOFF_MS - 1
  await reader.read(store, { force: true })
  assert.equal(calls, 2)
  clock += 1
  status = 503
  assert.deepEqual(await reader.read(store, { force: true }), { state: 'unavailable' })
  assert.equal(calls, 3)
})

test('subscribers see only committed results, a broken listener is isolated, and invalidation clears the cache', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10 * calls, limit_window_seconds: 18_000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  const reader = new QuotaReader()
  reader.subscribe(() => { throw new Error('broken listener') })
  const seen = []
  const stop = reader.subscribe((quota) => { seen.push(quota.state) })
  await reader.read(store)
  await reader.read(store)
  assert.deepEqual(seen, ['ready'])
  assert.equal(reader.snapshot().state, 'ready')
  clock += MIN_FORCE_INTERVAL_MS
  await reader.read(store, { force: true })
  assert.deepEqual(seen, ['ready', 'ready'])
  stop()
  clock += MIN_FORCE_INTERVAL_MS
  await reader.read(store, { force: true })
  assert.deepEqual(seen, ['ready', 'ready'])
  reader.invalidate()
  assert.equal(reader.snapshot(), undefined)
})

test('a caller-supplied TTL shortens cache freshness for that read', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  const reader = new QuotaReader()
  await reader.read(store)
  clock += 60_000
  await reader.read(store)
  assert.equal(calls, 1)
  await reader.read(store, { ttlMs: 60_000 })
  assert.equal(calls, 2)
  clock += 59_999
  await reader.read(store, { ttlMs: 60_000 })
  assert.equal(calls, 2)
  clock += 1
  await reader.read(store, { ttlMs: 60_000 })
  assert.equal(calls, 3)
})

test('invalidate aborts an in-flight read without committing or notifying', async (t) => {
  const started = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    started.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const reader = new QuotaReader()
  const seen = []
  reader.subscribe((quota) => seen.push(quota.state))
  const pending = reader.read(store)
  const signal = await started.promise
  reader.invalidate()
  assert.equal(signal.aborted, true)
  assert.deepEqual(await pending, { state: 'unavailable' })
  assert.deepEqual(seen, [])
  assert.equal(reader.snapshot(), undefined)
  assert.equal(fetch.mock.callCount(), 1)
})

test('an invalid caller TTL falls back to the default five-minute TTL', async (t) => {
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  const reader = new QuotaReader()
  await reader.read(store)
  clock += 60_000
  await reader.read(store, { ttlMs: -1 })
  await reader.read(store, { ttlMs: Number.NaN })
  assert.equal(calls, 1)
})
