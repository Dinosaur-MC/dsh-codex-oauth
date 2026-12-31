/**
 * The host service, driven against stand-in seams.
 *
 * These tests exist because the interesting behaviour of this plugin is
 * entirely in how it maps one seam's vocabulary onto a request/response
 * surface — and that mapping is the part no type can check. Everything else
 * (the OAuth protocol, token storage, refresh) belongs to upstream and is not
 * simulated here.
 *
 * A real Cordis context is used rather than a hand-rolled `ctx` object,
 * because one of the things under test is that the nested injects actually
 * deliver the seams.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { CodexAuthService } from '../lib/index.js'

// Keep persisted quota-guard settings away from the user's real DSH_HOME.
const originalHome = process.env.DSH_HOME
const testHome = await mkdtemp(join(tmpdir(), 'codex-oauth-host-'))
process.env.DSH_HOME = testHome
after(async () => {
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  await rm(testHome, { recursive: true, force: true })
})

/** FLOW_KEY as the credential seam renders it. */
const KEY = 'llm-pi-ai/openai-codex'

/**
 * A stand-in for `ctx.authorization`: it records the interaction it was handed
 * and settles only when the test says so, which is what makes the in-flight
 * states observable.
 */
class FakeAuthorization extends Service {
  constructor(ctx) {
    super(ctx, 'authorization')
    this.interaction = null
    this.settle = null
    this.fail = null
    this.begins = 0
    this.cancels = 0
    /** Models the committing window, where authorization.cancel() is a no-op. */
    this.ignoreCancel = false
  }

  begin(request) {
    this.begins += 1
    this.interaction = request.interaction
    return new Promise((resolve, reject) => {
      this.settle = (status) => resolve({ status })
      this.fail = (error) => reject(error)
    })
  }

  cancel() {
    this.cancels += 1
    if (!this.ignoreCancel) this.settle?.('cancelled')
    return undefined
  }

  describe(key) {
    if (key !== KEY) return undefined
    return { key, label: 'OpenAI (ChatGPT Plus/Pro)', methods: [{ id: 'oauth', label: 'Sign in' }], inFlight: this.settle !== null }
  }

  /** Push one notice, as the flow would. */
  notify(notice) {
    this.interaction.notify(notice)
  }

  /** Ask one question, as the flow would. Attach a handler before awaiting. */
  prompt(prompt) {
    return this.interaction.prompt(prompt)
  }
}

/** A stand-in for `ctx.credentials`, holding at most one record. */
class FakeCredentials extends Service {
  constructor(ctx) {
    super(ctx, 'credentials')
    this.records = new Map()
    this.deleted = []
  }

  async readRecord(key) {
    return this.records.get(key)
  }

  async deleteRecord(key) {
    this.deleted.push(key)
    this.records.delete(key)
  }

  async describeRecord(key) {
    return { configured: this.records.has(key) }
  }
}

/** A stand-in for `ctx.settings`, answering one describe() shape. */
class FakeSettings extends Service {
  constructor(ctx, providers, sections) {
    super(ctx, 'settings')
    this.providers = providers
    this.sections = sections
    this.throws = false
  }

  describe() {
    if (this.throws) throw new Error('settings unavailable')
    if (this.sections !== undefined) return this.sections
    return [{
      ns: 'llm-pi-ai',
      value: { providers: this.providers },
    }]
  }
}

/**
 * Assemble a context with the given seams and one constructed service.
 *
 * `service` is deliberately the TRACEABLE PROXY that `ctx.get()` hands out,
 * not the instance the constructor returned. Cordis wraps every service in a
 * proxy before a caller sees it, and a Remote invocation reaches the method
 * through that proxy — where a `#private` member is unreachable and a field
 * assignment lands on the proxy instead of the service. Driving the raw
 * instance would pass while the real path failed, which is exactly the bug the
 * staging probe found.
 *
 * @param options - which seams to mount, and the settings document to answer.
 * @returns the root context, the proxied service, and the stand-in seams.
 */
async function harness(options = {}) {
  const ctx = new Context()
  const authorization = options.authorization === false ? null : new FakeAuthorization(ctx)
  const credentials = options.credentials === false ? null : new FakeCredentials(ctx)
  const settings = options.settings === false
    ? null
    : new FakeSettings(ctx, options.providers ?? { 'openai-codex': {} }, options.sections)
  if (options.records !== undefined && credentials !== null) {
    for (const [key, value] of Object.entries(options.records)) credentials.records.set(key, value)
  }
  const instance = new CodexAuthService(ctx)
  // The nested injects run on their own fibers; one turn is enough for the
  // services provided above to reach them.
  await new Promise((resolve) => setTimeout(resolve, 5))
  const service = ctx.get('codexAuth')
  assert.notEqual(service, undefined, 'the service did not register under its key')
  return { ctx, service, instance, authorization, credentials, settings }
}

test('the service exports exactly the Remote methods the client declares', async () => {
  const { ctx, instance } = await harness()
  assert.deepEqual(
    remoteMethods(instance).map((marker) => marker.method),
    ['status', 'signIn', 'answer', 'cancel', 'signOut', 'quota', 'cachedQuota', 'refreshQuota', 'setGuard', 'resumeGuard', 'cancelGuardWaiting', 'cancelGuardWaitingForSession', 'resetRadar', 'refreshResetRadar', 'setResetEnabled'],
  )
  assert.equal(instance.typertRemote.serviceKey, 'codexAuth')
  assert.equal(instance.typertRemote.namespace, 'codexAuth')
  await ctx.fiber.dispose()
})

test('resetRadar aggregates community sources through the service', async (t) => {
  const { ctx, service } = await harness()
  let tiboStatusCalls = 0
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = String(input)
    if (url.includes('chatgpt.com')) return Response.json({})
    if (url.includes('tibo.cc/api/v1/status')) {
      tiboStatusCalls += 1
      return Response.json({ data: {
        latest_reset: { id: 'r1', reset_type: 'regular', announced_at: '2026-12-29T00:00:00.000Z', text: 'Reset done' },
        scheduled_reset: { id: 's1', reset_type: 'regular', text: 'We will reset tomorrow', scheduled_for: '2026-12-30T08:00:00.000Z' },
        active_watch: null, stats: { total: 1 },
      } })
    }
    if (url.includes('tibo.cc/api/v1/resets')) return Response.json({ data: [
      { id: 'r1', reset_type: 'regular', announced_at: '2026-12-29T00:00:00.000Z', text: 'Reset done', translation: { text: '重置完成' } },
    ] })
    if (url.includes('codex-resets.com/api/v1/')) return Response.json({ data: [] })
    if (url.includes('airesetalert.com')) return new Response('<html><body>not the tracker</body></html>', { status: 200 })
    return new Response('not found', { status: 404 })
  })
  // Default-off: no community request is made before the user opts in.
  const off = await service.resetRadar()
  assert.equal(off.enabled, false)
  assert.equal(off.state, 'unavailable')
  assert.equal(off.forecastSignature, '')
  assert.equal(tiboStatusCalls, 0)
  await assert.rejects(() => service.setResetEnabled('not-json'), /重置动态设置无效/)
  await assert.rejects(() => service.setResetEnabled(JSON.stringify({ enabled: 'yes' })), /重置动态设置无效/)
  const first = await service.setResetEnabled(JSON.stringify({ enabled: true }))
  assert.equal(first.enabled, true)
  assert.equal(first.state, 'ready')
  assert.equal(first.history.length, 1)
  assert.equal(first.lastReset?.translation, '重置完成')
  assert.equal(first.predictions[0]?.id, 's1')
  assert.equal(tiboStatusCalls, 1)
  assert.deepEqual(JSON.parse(await readFile(join(testHome, 'codex-oauth-reset.json'), 'utf8')), { enabled: true })
  const cacheFile = join(testHome, 'codex-oauth-reset-cache.json')
  const cachedPayload = JSON.parse(await readFile(cacheFile, 'utf8'))
  assert.equal(cachedPayload.version, 1)
  assert.ok(cachedPayload.endpoints.tiboStatus && cachedPayload.endpoints.tiboHistory && cachedPayload.endpoints.ai)
  // A second automatic call is served by the host cache.
  const second = await service.resetRadar()
  assert.equal(second.fetchedAt, first.fetchedAt)
  assert.equal(tiboStatusCalls, 1)
  // The forced endpoint answers (the minimum-interval gate still protects upstream).
  const forced = await service.refreshResetRadar()
  assert.equal(forced.state, 'ready')
  const disabled = await service.setResetEnabled(JSON.stringify({ enabled: false }))
  assert.equal(disabled.enabled, false)
  assert.deepEqual(JSON.parse(await readFile(join(testHome, 'codex-oauth-reset.json'), 'utf8')), { enabled: false })
  const afterDisable = await service.resetRadar()
  assert.equal(afterDisable.enabled, false)
  assert.equal(tiboStatusCalls, 1)
  // Disabling removes the persisted cache as well.
  await assert.rejects(() => access(cacheFile))
  await ctx.fiber.dispose()
})

test('a fresh service instance serves the persisted reset cache before refreshing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-reuse-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let online = true
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = String(input)
    if (!online) return new Response('missing', { status: 404 })
    if (url.includes('tibo.cc/api/v1/status')) {
      return Response.json({ data: {
        latest_reset: { id: 'r1', reset_type: 'regular', announced_at: '2026-12-29T00:00:00.000Z', text: 'Reset done' },
        scheduled_reset: null, active_watch: null, stats: { total: 1 },
      } })
    }
    if (url.includes('tibo.cc/api/v1/resets')) {
      return Response.json({ data: [
        { id: 'r1', reset_type: 'regular', announced_at: '2026-12-29T00:00:00.000Z', text: 'Reset done' },
      ] })
    }
    if (url.includes('codex-resets.com/api/v1/status')) {
      return Response.json({ data: { latest_reset: null, scheduled_reset: null, active_watch: null, stats: { total: 1 } } })
    }
    if (url.includes('codex-resets.com/api/v1/resets')) return Response.json({ data: [] })
    if (url.includes('airesetalert.com')) {
      return new Response('<section class="reset-hero"><span class="hero-badge">No reset today</span></section>', { status: 200 })
    }
    return new Response('not found', { status: 404 })
  })
  try {
    const first = await harness()
    const enabled = await first.service.setResetEnabled(JSON.stringify({ enabled: true }))
    assert.equal(enabled.state, 'ready')
    assert.equal(enabled.history.length, 1)
    await first.ctx.fiber.dispose()
    assert.ok(await readFile(join(home, 'codex-oauth-reset-cache.json'), 'utf8'))
    online = false
    const second = await harness()
    const reused = await second.service.resetRadar()
    assert.equal(reused.enabled, true)
    assert.equal(reused.state, 'ready')
    assert.equal(reused.history.length, 1)
    assert.equal(reused.fetchedAt, enabled.fetchedAt)
    await second.service.setResetEnabled(JSON.stringify({ enabled: false }))
    await assert.rejects(() => access(join(home, 'codex-oauth-reset-cache.json')))
    await second.ctx.fiber.dispose()
  } finally {
    process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('reset radar settings default off and persist across service instances', async (t) => {
  // Use a dedicated home so this test can leave the feature enabled for the
  // second instance without affecting the shared test home.
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.mock.method(globalThis, 'fetch', async () => new Response('offline', { status: 404 }))
  try {
    const first = await harness()
    assert.equal((await first.service.resetRadar()).enabled, false)
    await first.ctx.fiber.dispose()
    const settingsModule = await import('../lib/reset-settings.js')
    settingsModule.saveResetSettings({ enabled: true }, home)
    const second = await harness()
    // Reads the persisted switch; no setter call is needed to observe it.
    const snapshot = await second.service.resetRadar()
    assert.equal(snapshot.enabled, true)
    await second.service.setResetEnabled(JSON.stringify({ enabled: false }))
    await second.ctx.fiber.dispose()
    assert.deepEqual(settingsModule.loadResetSettings(home), { enabled: false })
  } finally {
    process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('a failed reset settings write leaves the switch off', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-blocked-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    // A directory at the settings path makes the atomic save fail.
    await mkdir(join(home, 'codex-oauth-reset.json'))
    const { ctx, service } = await harness()
    await assert.rejects(() => service.setResetEnabled(JSON.stringify({ enabled: true })), /重置动态设置保存失败/)
    assert.equal((await service.resetRadar()).enabled, false)
    await ctx.fiber.dispose()
  } finally {
    process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('every Remote method survives the proxy Cordis hands a caller', async () => {
  // The methods are what the Gateway reflects over, and it calls them on
  // the traceable proxy. This is the regression guard for the private-field
  // and field-assignment hazards documented on the class.
  const { ctx, service } = await harness()
  const status = await service.status()
  assert.equal(status.ready, true)
  assert.equal((await service.signIn()).phase, 'running')
  assert.equal((await service.cancel()).phase, 'cancelled')
  assert.equal((await service.signOut()).signedIn, false)
  assert.deepEqual(await service.quota(), { state: 'signedOut' })
  await ctx.fiber.dispose()
})

test('concurrent quota reads share a request and sign-out aborts it', async (t) => {
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  const started = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    started.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const one = service.quota()
  const two = service.quota()
  const signal = await started.promise
  await service.signOut()
  assert.equal(signal.aborted, true)
  assert.deepEqual(await one, { state: 'unavailable' })
  assert.deepEqual(await two, { state: 'unavailable' })
  assert.deepEqual(await service.quota(), { state: 'signedOut' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('quota reads share one cached snapshot and forced refreshes are rate-limited', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  let calls = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10 + calls, limit_window_seconds: 18000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  const first = await service.quota()
  assert.equal(first.state, 'ready')
  assert.deepEqual(await service.quota(), first)
  assert.equal(fetch.mock.callCount(), 1)
  // The UI's explicit refresh is forced but still coalesced inside 10 seconds.
  assert.deepEqual(await service.refreshQuota(), first)
  assert.equal(fetch.mock.callCount(), 1)
  clock += 10_000
  const forced = await service.refreshQuota()
  assert.equal(fetch.mock.callCount(), 2)
  assert.notDeepEqual(forced, first)
  assert.deepEqual(await service.quota(), forced)
})

test('cachedQuota exposes the shared snapshot without starting a request', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  // The signed-out startup prefetch must not commit a cached signed-out result
  // (or its failure cooldown) before a grant exists.
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(await service.cachedQuota(), null)
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 } },
  }))
  const quota = await service.quota()
  assert.equal(quota.state, 'ready')
  assert.deepEqual(await service.cachedQuota(), quota)
  assert.equal(fetch.mock.callCount(), 1)
})

test('credentials ready at startup warm the shared quota cache before any UI read', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 },
      },
    })
  })
  const { ctx, service } = await harness({
    records: { [KEY]: { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } } },
  })
  t.after(() => ctx.fiber.dispose())
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if ((await service.cachedQuota())?.state === 'ready') break
  }
  assert.equal((await service.cachedQuota())?.state, 'ready')
  assert.equal((await service.status()).quota?.state, 'ready')
  assert.equal(calls, 1)
})

test('a completed sign-in warms quota while auto-resume is disabled', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  const { ctx, service, authorization, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 3600 },
      },
    })
  })
  await service.signIn()
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  authorization.settle('authorized')
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if ((await service.cachedQuota())?.state === 'ready') break
  }
  assert.equal((await service.cachedQuota())?.state, 'ready')
  assert.equal(calls, 1)
})

test('an active Codex agent near a threshold shortens the shared quota TTL', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  const { ctx, service, credentials } = await harness()
  t.after(async () => {
    await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
    await ctx.fiber.dispose()
  })
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  let reads = 0
  t.mock.method(globalThis, 'fetch', async () => {
    reads += 1
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 80, limit_window_seconds: 18000, reset_at: Math.floor(clock / 1000) + 3600 },
      },
    })
  })
  await service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 15, sevenDayThreshold: 0 }))
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (reads >= 1) break
  }
  assert.equal(reads, 1)
  assert.equal((await service.status()).guard.paused, false)
  // Without Codex activity the five-minute TTL still serves the cache.
  clock += 55_000
  assert.equal((await service.quota()).state, 'ready')
  assert.equal(reads, 1)
  // A completed Codex stream marks the agent active; near the threshold the
  // next read sees a 60-second TTL and refreshes the shared source.
  const wrapped = ctx.waterfall('llm/stream', { provider: 'openai-codex' }, () => (async function* () {
    yield { type: 'text-delta', index: 0, text: 'hello' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const iterator = wrapped[Symbol.asyncIterator]()
  assert.equal((await iterator.next()).value.text, 'hello')
  assert.equal((await iterator.next()).value.reason.kind, 'stop')
  assert.equal((await iterator.next()).done, true)
  assert.equal(reads, 1)
  // Activity was just refreshed by the completed stream; 6 seconds later it is
  // still active, the snapshot is past the 60-second TTL, and a read refreshes.
  clock += 6_000
  const refreshed = await service.quota()
  assert.equal(refreshed.state, 'ready')
  assert.equal(reads, 2)
})

test('a forced refresh updates the guard and resumes held requests without its timer', async (t) => {
  await writeFile(join(testHome, 'codex-oauth-guard.json'), JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, { kind: 'grant', payload: { type: 'oauth', access: 'test-only' } })
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  let used = 98
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    rate_limit: {
      primary_window: { used_percent: used, limit_window_seconds: 18000, reset_at: Math.floor(clock / 1000) + 3600 },
    },
  }))
  await service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }))
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if ((await service.status()).guard.paused) break
  }
  assert.equal((await service.status()).guard.paused, true)
  let innerCalls = 0
  const inner = () => {
    innerCalls += 1
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
  const held = ctx.waterfall('llm/stream', { provider: 'openai-codex' }, inner)[Symbol.asyncIterator]().next()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((await service.status()).guard.waiting, 1)
  used = 20
  clock += 11_000
  const refreshed = await service.refreshQuota()
  assert.equal(refreshed.windows[0].remaining, 80)
  const released = await held
  assert.equal(released.value.reason.kind, 'stop')
  assert.equal(innerCalls, 1)
  assert.equal((await service.status()).guard.paused, false)
  assert.equal((await service.status()).guard.waiting, 0)
  await service.setGuard(JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
})
test('status reports the seams as ready once they arrive', async () => {
  const { ctx, service } = await harness()
  const status = await service.status()
  assert.equal(status.ready, true)
  assert.equal(status.signedIn, false)
  assert.equal(status.routeConfigured, true)
  assert.equal(status.flowAvailable, true)
  assert.equal(status.flowLabel, 'OpenAI (ChatGPT Plus/Pro)')
  assert.equal(status.attempt.phase, 'idle')
  assert.deepEqual(status.guard, {
    enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0,
    paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {},
  })
  await ctx.fiber.dispose()
})

test('an unmounted seam is reported, not thrown', async () => {
  const noAuth = await harness({ authorization: false })
  assert.equal((await noAuth.service.status()).ready, false)
  assert.equal((await noAuth.service.status()).flowAvailable, false)
  await assert.rejects(() => noAuth.service.signIn(), /授权服务/)
  await noAuth.ctx.fiber.dispose()

  const noStore = await harness({ credentials: false })
  assert.equal((await noStore.service.status()).ready, false)
  await assert.rejects(() => noStore.service.signOut(), /凭证服务/)
  await noStore.ctx.fiber.dispose()
})

test('a missing route is reported as false, and an unreadable one as unknown', async () => {
  const missing = await harness({ providers: {} })
  assert.equal((await missing.service.status()).routeConfigured, false)
  await missing.ctx.fiber.dispose()

  const absent = await harness({ settings: false })
  assert.equal((await absent.service.status()).routeConfigured, null)
  await absent.ctx.fiber.dispose()

  const broken = await harness()
  broken.settings.throws = true
  assert.equal((await broken.service.status()).routeConfigured, null)
  await broken.ctx.fiber.dispose()
})

test('a route declared as a standalone provider row also counts as configured', async () => {
  // `llm-pi-ai-provider` rows live under their own profile-chosen namespace,
  // not under llm-pi-ai's providers dictionary.
  const row = await harness({
    sections: [{ ns: 'codex-row', value: { provider: 'openai-codex', displayName: 'Codex' } }],
  })
  assert.equal((await row.service.status()).routeConfigured, true)
  await row.ctx.fiber.dispose()
})

test('quota guard settings validate, persist and reload', async () => {
  const first = await harness()
  await assert.rejects(() => first.service.setGuard('not-json'), /自动接续设置无效/)
  await assert.rejects(() => first.service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 101, sevenDayThreshold: 0 })), /自动接续设置无效/)
  const updated = await first.service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 }))
  assert.equal(updated.guard.enabled, true)
  assert.equal(updated.guard.fiveHourThreshold, 5)
  assert.equal(updated.guard.sevenDayThreshold, 10)
  assert.equal(updated.guard.paused, false)
  const saved = JSON.parse(await readFile(join(testHome, 'codex-oauth-guard.json'), 'utf8'))
  assert.deepEqual(saved, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  await first.ctx.fiber.dispose()

  const second = await harness()
  const reloaded = await second.service.status()
  assert.equal(reloaded.guard.enabled, true)
  assert.equal(reloaded.guard.fiveHourThreshold, 5)
  assert.equal(reloaded.guard.sevenDayThreshold, 10)
  const disabled = await second.service.setGuard(JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }))
  assert.equal(disabled.guard.enabled, false)
  await second.ctx.fiber.dispose()
})


test('setGuard does not claim success when settings cannot be persisted', async () => {
  const { ctx, service } = await harness()
  const blocker = join(testHome, 'guard-write-blocker')
  await writeFile(blocker, 'not a directory')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = blocker
  try {
    await assert.rejects(
      () => service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 })),
      /自动接续设置保存失败/,
    )
    const status = await service.status()
    assert.equal(status.guard.enabled, false)
  } finally {
    process.env.DSH_HOME = previous
    await ctx.fiber.dispose()
  }
})

test('the llm/stream gate suspends Codex requests while paused and releases them on disable', async (t) => {
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, {
    kind: 'grant',
    payload: { type: 'oauth', access: 'test-only', accountId: 'acct-0123456789abcdef' },
  })
  const reset = Math.floor(Date.now() / 1000) + 3600
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    rate_limit: {
      primary_window: { used_percent: 98, limit_window_seconds: 18000, reset_at: reset },
      secondary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: reset + 86400 },
    },
  }))
  await service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }))
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if ((await service.status()).guard.paused) break
  }
  const paused = await service.status()
  assert.equal(paused.guard.paused, true)
  assert.deepEqual(paused.guard.reasons, ['fiveHour'])
  let innerCalls = 0
  const inner = () => {
    innerCalls += 1
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
  const pending = ctx.waterfall('llm/stream', { provider: 'openai-codex' }, inner)[Symbol.asyncIterator]().next()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(innerCalls, 0)
  await ctx.waterfall('llm/stream', { provider: 'deepseek' }, inner)[Symbol.asyncIterator]().next()
  assert.equal(innerCalls, 1)
  await service.setGuard(JSON.stringify({ enabled: false, fiveHourThreshold: 5, sevenDayThreshold: 0 }))
  const released = await pending
  assert.equal(released.value.reason.kind, 'stop')
  assert.equal(innerCalls, 2)
})

test('cancelGuardWaiting ends held requests and resumeGuard releases them immediately', async (t) => {
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, {
    kind: 'grant',
    payload: { type: 'oauth', access: 'test-only', accountId: 'acct-0123456789abcdef' },
  })
  const reset = Math.floor(Date.now() / 1000) + 3600
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    rate_limit: {
      primary_window: { used_percent: 98, limit_window_seconds: 18000, reset_at: reset },
      secondary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: reset + 86400 },
    },
  }))
  await service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }))
  for (let i = 0; i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if ((await service.status()).guard.paused) break
  }
  assert.equal((await service.status()).guard.paused, true)
  let innerCalls = 0
  const inner = () => {
    innerCalls += 1
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
  const first = ctx.waterfall('llm/stream', { provider: 'openai-codex' }, inner)[Symbol.asyncIterator]().next()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((await service.status()).guard.waiting, 1)
  const cancelled = await service.cancelGuardWaiting()
  assert.equal(cancelled.guard.waiting, 0)
  assert.equal(cancelled.guard.paused, true)
  const ended = await first
  assert.equal(ended.value.reason.kind, 'aborted')
  assert.equal(ended.value.reason.failure.code, 'ABORTED')
  assert.equal(innerCalls, 0)
  const second = ctx.waterfall('llm/stream', { provider: 'openai-codex' }, inner)[Symbol.asyncIterator]().next()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((await service.status()).guard.waiting, 1)
  const resumed = await service.resumeGuard()
  assert.equal(resumed.guard.paused, false)
  assert.equal(resumed.guard.waiting, 0)
  const released = await second
  assert.equal(released.value.reason.kind, 'stop')
  assert.equal(innerCalls, 1)
  const third = await ctx.waterfall('llm/stream', { provider: 'openai-codex' }, inner)[Symbol.asyncIterator]().next()
  assert.equal(third.value.reason.kind, 'stop')
  assert.equal(innerCalls, 2)
  assert.equal((await service.status()).guard.paused, false)
})

test('cancelGuardWaitingForSession cancels only that session\'s held requests', async (t) => {
  // A dedicated home avoids inheriting an enabled guard from an earlier test.
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-session-guard-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, service, credentials } = await harness()
    t.after(() => ctx.fiber.dispose())
    credentials.records.set(KEY, {
      kind: 'grant',
      payload: { type: 'oauth', access: 'test-only', accountId: 'acct-0123456789abcdef' },
    })
    const reset = Math.floor(Date.now() / 1000) + 3600
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      rate_limit: {
        primary_window: { used_percent: 98, limit_window_seconds: 18000, reset_at: reset },
        secondary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: reset + 86400 },
      },
    }))
    await service.setGuard(JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }))
    for (let i = 0; i < 100; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
      if ((await service.status()).guard.paused) break
    }
    let innerCalls = 0
    const inner = () => {
      innerCalls += 1
      return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })()
    }
    const a = ctx.waterfall('llm/stream', { provider: 'openai-codex', sessionId: 'session-a' }, inner)[Symbol.asyncIterator]().next()
    const b = ctx.waterfall('llm/stream', { provider: 'openai-codex', sessionId: 'session-b' }, inner)[Symbol.asyncIterator]().next()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const held = (await service.status()).guard
    assert.equal(held.waiting, 2)
    assert.deepEqual(held.waitingBySession, { 'session-a': 1, 'session-b': 1 })
    await assert.rejects(() => service.cancelGuardWaitingForSession('   '), /缺少会话标识/)
    const cancelled = await service.cancelGuardWaitingForSession('session-a')
    assert.equal(cancelled.guard.waiting, 1)
    assert.deepEqual(cancelled.guard.waitingBySession, { 'session-b': 1 })
    const ended = await a
    assert.equal(ended.value.reason.kind, 'aborted')
    assert.equal(innerCalls, 0)
    await service.resumeGuard()
    const released = await b
    assert.equal(released.value.reason.kind, 'stop')
    assert.equal(innerCalls, 1)
  } finally {
    process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('a sign-in carries the flow notice and question through to the caller', async () => {
  const { ctx, service, authorization } = await harness()

  const started = await service.signIn()
  assert.equal(started.phase, 'running')

  authorization.notify({ message: 'Enter this code', url: 'https://example.test/device', code: 'ABCD-EFGH' })
  const pending = authorization.prompt({ kind: 'select', message: 'Pick one', options: [{ id: 'browser', label: 'Browser' }] })
  pending.catch(() => {})

  const waiting = await service.status()
  assert.equal(waiting.attempt.phase, 'running')
  assert.deepEqual(waiting.attempt.notice, {
    message: 'Enter this code',
    url: 'https://example.test/device',
    code: 'ABCD-EFGH',
  })
  assert.deepEqual(waiting.attempt.prompt, {
    kind: 'select',
    message: 'Pick one',
    placeholder: null,
    options: [{ id: 'browser', label: 'Browser', description: null }],
  })

  await service.answer('browser')
  assert.equal(await pending, 'browser')

  authorization.settle('authorized')
  await new Promise((resolve) => setTimeout(resolve, 5))
  const settled = await service.status()
  assert.equal(settled.attempt.phase, 'authorized')
  assert.equal(settled.attempt.prompt, null)
  // A finished sign-in must not keep its authorize URL on the wire.
  assert.equal(settled.attempt.notice, null)
  await ctx.fiber.dispose()
})

test('a notice arriving after the attempt settled is never exposed', async () => {
  // The flow should stop notifying once it settles, but a late callback must
  // not put an authorize URL back on the wire for a terminal attempt.
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  authorization.settle('authorized')
  await new Promise((resolve) => setTimeout(resolve, 5))
  authorization.notify({ message: 'late', url: 'https://auth.example.test/authorize?late=1' })
  const status = await service.status()
  assert.equal(status.attempt.phase, 'authorized')
  assert.equal(status.attempt.notice, null)
  await ctx.fiber.dispose()
})

test('a second sign-in while one runs reports the live attempt instead of failing', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  const again = await service.signIn()
  assert.equal(again.phase, 'running')
  // The seam refuses a second `begin()` for a live key; reaching it would have
  // thrown ALREADY_IN_FLIGHT out to the caller.
  assert.equal(authorization.begins, 1)
  await ctx.fiber.dispose()
})

test('answering with no question pending is an error, not a no-op', async () => {
  const { ctx, service } = await harness()
  await assert.rejects(() => service.answer('anything'), /没有等待回答的问题/)
  await ctx.fiber.dispose()
})

test('cancelling settles the attempt as cancelled and withdraws it upstream', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  authorization.notify({ message: 'A browser window should open.', url: 'https://auth.example.test/authorize?x=1' })
  const state = await service.cancel()
  assert.equal(state.phase, 'cancelled')
  assert.equal(state.notice, null)
  assert.equal(authorization.cancels, 1)
  await ctx.fiber.dispose()
})

test('a flow failure becomes a message on the attempt', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  authorization.notify({ message: 'A browser window should open.', url: 'https://auth.example.test/authorize?x=1' })
  authorization.fail(new Error('Device flow timed out'))
  await new Promise((resolve) => setTimeout(resolve, 5))
  const status = await service.status()
  assert.equal(status.attempt.phase, 'failed')
  assert.equal(status.attempt.error, 'Device flow timed out')
  assert.equal(status.attempt.notice, null)
  await ctx.fiber.dispose()
})

test('a flow failure never forwards credentials echoed by the upstream error', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  authorization.fail(new Error(
    'OpenAI Codex token exchange response missing fields: {"access_token":"SECRET_ACCESS","refresh_token":"SECRET_REFRESH","expires_in":"soon"}',
  ))
  await new Promise((resolve) => setTimeout(resolve, 5))
  const status = await service.status()
  assert.equal(status.attempt.phase, 'failed')
  assert.match(status.attempt.error, /missing fields/)
  assert.match(status.attempt.error, /\[redacted\]/)
  assert.doesNotMatch(status.attempt.error, /SECRET_ACCESS|SECRET_REFRESH/)
  await ctx.fiber.dispose()
})

test('a prompt withdrawn by its own signal disappears without cancelling the attempt', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  const controller = new AbortController()
  const pending = authorization.prompt({ kind: 'text', message: 'Paste code', signal: controller.signal })
  const failure = pending.then(() => null, (error) => error)
  assert.equal((await service.status()).attempt.prompt?.message, 'Paste code')
  controller.abort()
  const error = await failure
  assert.notEqual(error, null)
  // A retired race branch is not the human declining the whole sign-in.
  assert.equal(error.name, 'Error')
  const after = await service.status()
  assert.equal(after.attempt.phase, 'running')
  assert.equal(after.attempt.prompt, null)
  await ctx.fiber.dispose()
})

test('cancel does not claim success while an upstream commit cannot be interrupted', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  authorization.notify({ message: 'A browser window should open.', url: 'https://auth.example.test/authorize?x=1' })
  authorization.ignoreCancel = true
  const afterCancel = await service.cancel()
  // The host waited for the upstream outcome, which is still running; the
  // live poll therefore continues and discovers the real result.
  assert.equal(afterCancel.phase, 'running')
  assert.equal(afterCancel.notice, null)
  authorization.settle('authorized')
  await new Promise((resolve) => setTimeout(resolve, 5))
  const settled = await service.status()
  assert.equal(settled.attempt.phase, 'authorized')
  assert.equal(settled.attempt.notice, null)
  await ctx.fiber.dispose()
})

test('status never returns an unmasked short account id', async (t) => {
  const { ctx, service, credentials } = await harness()
  t.after(() => ctx.fiber.dispose())
  credentials.records.set(KEY, {
    kind: 'grant', payload: { type: 'oauth', access: 'test-only', accountId: 'short' },
  })
  const status = await service.status()
  assert.equal(status.signedIn, true)
  assert.equal(status.accountId, null)
})

test('sign-out deletes the record and re-reads the state', async () => {
  const { ctx, service, credentials } = await harness()
  credentials.records.set(KEY, {
    kind: 'grant',
    payload: { type: 'oauth', access: 'opaque', expires: 1, accountId: 'acct-0123456789abcdef' },
  })
  const before = await service.status()
  assert.equal(before.signedIn, true)
  // The unmasked id must not be what the wire carries.
  assert.equal(before.accountId, 'acct-012…cdef')

  const after = await service.signOut()
  assert.deepEqual(credentials.deleted, [KEY])
  assert.equal(after.signedIn, false)
  await ctx.fiber.dispose()
})

test('unloading the plugin withdraws a running sign-in', async () => {
  const { ctx, service, authorization } = await harness()
  await service.signIn()
  await ctx.fiber.dispose()
  assert.equal(authorization.cancels >= 1, true)
})
