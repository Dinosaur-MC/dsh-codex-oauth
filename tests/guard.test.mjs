import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GUARD_DEFAULTS, GUARD_FILE, QuotaGuard, isQuotaExhaustionFailure,
  loadGuardConfig, parseGuardConfig, resetMinutesFromMessage, saveGuardConfig, windowMatches,
  ACTIVE_TTL_MS, ACTIVITY_WINDOW_MS, IN_FLIGHT_MAX_MS,
} from '../lib/guard.js'

const ACTIVITY_WINDOW_EXPECTED_MS = 10_000

const flush = async () => { await new Promise((resolve) => setImmediate(resolve)) }

function quota(remainingPrimary, remainingSecondary, primaryResetAt, secondaryResetAt) {
  return {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining: remainingPrimary, durationSeconds: 18_000, resetsAt: primaryResetAt },
      { kind: 'secondary', remaining: remainingSecondary, durationSeconds: 604_800, resetsAt: secondaryResetAt },
    ],
  }
}

function streamText(text) {
  return (async function* () {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

test('guard settings validate and round-trip through the DSH home file', async () => {
  assert.deepEqual(parseGuardConfig({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }), {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0,
  })
  assert.equal(parseGuardConfig({ enabled: true, fiveHourThreshold: 101, sevenDayThreshold: 0 }), null)
  assert.equal(parseGuardConfig({ enabled: true, fiveHourThreshold: -1, sevenDayThreshold: 0 }), null)
  assert.equal(parseGuardConfig({ enabled: 'yes', fiveHourThreshold: 5, sevenDayThreshold: 0 }), null)
  assert.equal(parseGuardConfig(null), null)

  const home = await mkdtemp(join(tmpdir(), 'codex-guard-'))
  try {
    assert.deepEqual(loadGuardConfig(home), GUARD_DEFAULTS)
    saveGuardConfig({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 }, home)
    assert.deepEqual(loadGuardConfig(home), { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
    assert.deepEqual(JSON.parse(await readFile(join(home, GUARD_FILE), 'utf8')), {
      enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('window matching and quota-error recognition distinguish real exhaustion from transient limits', () => {
  const five = { kind: 'primary', remaining: 5, durationSeconds: 18_000, resetsAt: null }
  const seven = { kind: 'secondary', remaining: 5, durationSeconds: 604_800, resetsAt: null }
  assert.equal(windowMatches(five, 'fiveHour'), true)
  assert.equal(windowMatches(five, 'sevenDay'), false)
  assert.equal(windowMatches(seven, 'sevenDay'), true)
  assert.equal(windowMatches({ ...five, durationSeconds: null }, 'fiveHour'), true)
  assert.equal(windowMatches({ ...seven, durationSeconds: null }, 'sevenDay'), true)

  assert.equal(isQuotaExhaustionFailure({ code: 'QUOTA', message: 'anything' }), true)
  assert.equal(isQuotaExhaustionFailure({ code: 'ACCOUNT_QUOTA', message: 'anything' }), true)
  assert.equal(isQuotaExhaustionFailure({ code: 'RATE_LIMIT', message: '429 Too Many Requests' }), false)
  assert.equal(isQuotaExhaustionFailure({
    code: 'PI_AI_ERROR', status: 429,
    message: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~12 min.',
  }), true)
  assert.equal(isQuotaExhaustionFailure(new Error('usage_limit_reached')), true)
  assert.equal(isQuotaExhaustionFailure(new Error('insufficient_quota')), true)
  // The production Codex error the strict patterns used to miss: filler words
  // between the noun and the verb, and a retry hint in the same sentence.
  assert.equal(isQuotaExhaustionFailure({
    code: 'PI_AI_ERROR',
    message: 'Codex error: The usage limit has been reached',
  }), true)
  assert.equal(isQuotaExhaustionFailure({
    code: 'PI_AI_ERROR',
    message: 'The usage limit has been reached. Try again in 12 min.',
  }), true)
  assert.equal(isQuotaExhaustionFailure(new Error("You've hit your usage limit")), true)
  assert.equal(isQuotaExhaustionFailure(new Error('You have reached your quota for this period')), true)
  assert.equal(isQuotaExhaustionFailure(new Error('You are out of quota')), true)
  assert.equal(isQuotaExhaustionFailure({ code: 'USAGE_LIMIT_REACHED', message: '' }), true)
  // Negations must not read as exhaustion; transient rate limits stay open.
  assert.equal(isQuotaExhaustionFailure(new Error('The quota has not been reached')), false)
  assert.equal(isQuotaExhaustionFailure(new Error('Your quota was not exceeded')), false)
  assert.equal(isQuotaExhaustionFailure({ code: 'RATE_LIMIT', message: 'Rate limit reached, try again later' }), false)
  assert.equal(resetMinutesFromMessage('You have hit your ChatGPT usage limit. Try again in ~12 min.'), 12)
  assert.equal(resetMinutesFromMessage('The usage limit has been reached. Try again in 12 min.'), 12)
  assert.equal(resetMinutesFromMessage('Try again in 2 hours.'), 120)
  assert.equal(resetMinutesFromMessage('something else'), undefined)
})

test('threshold pauses at the remaining percentage and resumes after the window resets', async (t) => {
  const start = 1_800_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let quotaValue = quota(5, 80, start + 60_000, start + 3_600_000)
  let reads = 0
  const guard = new QuotaGuard(async () => { reads += 1; return quotaValue }, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    let view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['fiveHour'])
    assert.equal(view.resumeAt, start + 60_000)

    quotaValue = quota(100, 80, start + 5 * 3_600_000, start + 3_600_000)
    t.mock.timers.tick(60_500)
    await flush()
    assert.equal(guard.view().paused, false)
    t.mock.timers.tick(500)
    await flush()
    await flush()
    assert.equal(reads >= 2, true)

    // A 7-day threshold uses the secondary window and is independent of 5h.
    quotaValue = quota(90, 8, start + 3_700_000, start + 120_000)
    await guard.refreshNow()
    view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['sevenDay'])
    assert.equal(view.resumeAt, start + 120_000)

    // Disabling the guard fails open immediately for a waiting request.
    let nextCalls = 0
    const wrapped = guard.wrap({ provider: 'openai-codex' }, () => {
      nextCalls += 1
      return streamText('released')
    })
    const pending = wrapped[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(nextCalls, 0)
    guard.configure({ enabled: false, fiveHourThreshold: 5, sevenDayThreshold: 10 })
    const first = await pending
    assert.equal(first.value.text, 'released')
    assert.equal(nextCalls, 1)
    assert.equal(guard.view().paused, false)
  } finally {
    guard.dispose()
  }
})

test('0% thresholds use model quota errors and hold only Codex requests until resume', async (t) => {
  const start = 2_000_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const guard = new QuotaGuard(async () => quota(50, 80, start + 3_600_000, start + 7_200_000), {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
  })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, false)

    guard.noteFailure({
      code: 'PI_AI_ERROR', status: 429,
      message: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~5 min.',
    })
    let view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['quotaError'])
    assert.equal(view.resumeAt, start + 5 * 60_000 + 5_000)

    let codexCalls = 0
    let otherCalls = 0
    const wrapped = guard.wrap({ provider: 'openai-codex' }, () => {
      codexCalls += 1
      return streamText('codex resumed')
    })
    const other = guard.wrap({ provider: 'deepseek' }, () => {
      otherCalls += 1
      return streamText('other')
    })
    const pending = wrapped[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(codexCalls, 0)
    assert.equal((await other[Symbol.asyncIterator]().next()).value.text, 'other')
    assert.equal(otherCalls, 1)

    t.mock.timers.tick(5 * 60_000 + 5_500)
    await flush()
    await flush()
    const first = await pending
    assert.equal(first.value.text, 'codex resumed')
    assert.equal(codexCalls, 1)
    view = guard.view()
    assert.equal(view.paused, false)
  } finally {
    guard.dispose()
  }
})


test('manual resume opens the gate until quota recovers and cancelWaiting ends held requests', async (t) => {
  const start = 2_200_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let quotaValue = quota(5, 80, start + 60_000, start + 3_600_000)
  const guard = new QuotaGuard(async () => quotaValue, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, true)
    assert.equal(guard.view().waiting, 0)
    let nextCalls = 0
    const wrapped = (options = { provider: 'openai-codex' }) => guard.wrap(options, () => {
      nextCalls += 1
      return streamText('ok')
    })
    const first = wrapped()[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(guard.view().waiting, 1)
    assert.equal(guard.cancelWaiting(), 1)
    const ended = await first
    assert.equal(ended.value.reason.kind, 'aborted')
    assert.equal(ended.value.reason.failure.code, 'ABORTED')
    assert.equal(nextCalls, 0)
    assert.equal(guard.view().waiting, 0)
    assert.equal(guard.view().paused, true)

    const second = wrapped()[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(guard.view().waiting, 1)
    guard.resumeNow()
    const resumed = await second
    assert.equal(resumed.value.text, 'ok')
    assert.equal(nextCalls, 1)
    assert.equal(guard.view().paused, false)
    assert.equal(guard.view().waiting, 0)
    // The quota is still low, but the manual override keeps the gate open.
    assert.equal((await wrapped()[Symbol.asyncIterator]().next()).value.text, 'ok')
    assert.equal(nextCalls, 2)
    assert.equal(guard.view().paused, false)

    // Recovery clears the override; a later drop below the threshold pauses again.
    quotaValue = quota(100, 80, start + 3_700_000, start + 3_600_000)
    await guard.refreshNow()
    assert.equal(guard.view().paused, false)
    quotaValue = quota(5, 80, start + 60_000, start + 3_600_000)
    await guard.refreshNow()
    assert.equal(guard.view().paused, true)

    // An aborted wait ends with an aborted finish without calling next().
    const controller = new AbortController()
    const aborted = wrapped({ provider: 'openai-codex', signal: controller.signal })[Symbol.asyncIterator]().next()
    await flush()
    controller.abort()
    const stop = await aborted
    assert.equal(stop.value.reason.kind, 'aborted')
    assert.equal(stop.value.reason.failure.code, 'ABORTED')
    assert.equal(nextCalls, 2)
  } finally {
    guard.dispose()
  }
})


test('a long pause re-checks quota hourly so an early reset resumes waiting requests', async (t) => {
  const start = 2_300_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let quotaValue = quota(5, 80, start + 5 * 3_600_000, start + 3 * 24 * 3_600_000)
  let reads = 0
  const guard = new QuotaGuard(async () => { reads += 1; return quotaValue }, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    assert.equal(reads, 1)
    assert.equal(guard.view().paused, true)
    assert.equal(guard.view().resumeAt, start + 5 * 3_600_000)
    const pending = guard.wrap({ provider: 'openai-codex' }, () => streamText('early reset resumed'))
      [Symbol.asyncIterator]().next()
    await flush()
    // The reported reset is five hours away, but the check must still run within an hour.
    t.mock.timers.tick(3_000_000)
    await flush()
    // Frequent status() polling (the conversation banner does this) must not postpone the check.
    guard.view()
    t.mock.timers.tick(599_999)
    await flush()
    assert.equal(reads, 1)
    // A reset card / plan change restores quota before the reported reset time.
    quotaValue = quota(100, 80, start + 2 * 3_600_000, start + 3 * 24 * 3_600_000)
    t.mock.timers.tick(2)
    await flush()
    await flush()
    assert.equal(reads, 2)
    assert.equal(guard.view().paused, false)
    const result = await pending
    assert.equal(result.value.text, 'early reset resumed')
  } finally {
    guard.dispose()
  }
})

test('a quota-exhaustion finish chunk pauses later Codex requests', async (t) => {
  const start = 2_100_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const guard = new QuotaGuard(async () => quota(50, 80, start + 3_600_000, start + 7_200_000), {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
  })
  try {
    await guard.refreshNow()
    const failing = guard.wrap({ provider: 'openai-codex' }, () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'PI_AI_ERROR', status: 429,
        message: 'You have hit your ChatGPT usage limit (plus plan).',
      } } }
    })())
    const result = await failing[Symbol.asyncIterator]().next()
    assert.equal(result.value.reason.kind, 'error')
    const view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['quotaError'])

    let nextCalls = 0
    const later = guard.wrap({ provider: 'openai-codex' }, () => {
      nextCalls += 1
      return streamText('later')
    })
    const pending = later[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(nextCalls, 0)
    guard.dispose()
    const released = await pending
    assert.equal(released.value.text, 'later')
    assert.equal(nextCalls, 1)
  } finally {
    guard.dispose()
  }
})

test('a pause without a reset time retries every minute even while status is polled', async (t) => {
  const start = 2_400_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let quotaValue = quota(5, 80, null, null)
  let reads = 0
  const guard = new QuotaGuard(async () => { reads += 1; return quotaValue }, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, true)
    assert.equal(guard.view().resumeAt, null)
    const pending = guard.wrap({ provider: 'openai-codex' }, () => streamText('retried'))
      [Symbol.asyncIterator]().next()
    await flush()
    t.mock.timers.tick(30_000)
    await flush()
    // Frequent status() polling must not postpone the one-minute retry.
    guard.view()
    t.mock.timers.tick(100)
    await flush()
    assert.equal(reads, 1)
    quotaValue = quota(100, 80, null, null)
    t.mock.timers.tick(29_901)
    await flush()
    await flush()
    assert.equal(reads, 2)
    assert.equal(guard.view().paused, false)
    assert.equal((await pending).value.text, 'retried')
  } finally {
    guard.dispose()
  }
})

test('manual resume dismisses an error pause without disabling later quota-error pauses', async (t) => {
  const start = 2_500_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const guard = new QuotaGuard(async () => quota(50, 80, start + 3_600_000, start + 7_200_000), {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
  })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, false)
    guard.noteFailure({ code: 'QUOTA', message: 'quota exhausted' })
    assert.equal(guard.view().paused, true)
    assert.deepEqual(guard.view().reasons, ['quotaError'])
    guard.resumeNow()
    assert.equal(guard.view().paused, false)
    guard.noteFailure({ code: 'QUOTA', message: 'quota exhausted' })
    const view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['quotaError'])
  } finally {
    guard.dispose()
  }
})

test('ending a paused iterator before its first next() does not wait or start the inner stream', async (t) => {
  const start = 2_600_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const guard = new QuotaGuard(async () => quota(5, 80, start + 3_600_000, start + 7_200_000), {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    let nextCalls = 0
    const wrapped = guard.wrap({ provider: 'openai-codex' }, () => {
      nextCalls += 1
      return streamText('never')
    })
    const iterator = wrapped[Symbol.asyncIterator]()
    const result = await iterator.return()
    assert.equal(result.done, true)
    assert.equal(nextCalls, 0)
    assert.equal(guard.view().waiting, 0)
  } finally {
    guard.dispose()
  }
})

test('a completed Codex stream refreshes a due quota snapshot', async (t) => {
  let clock = 2_700_000_000_000
  t.mock.method(Date, 'now', () => clock)
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(90, 80, clock + 3_600_000, clock + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    assert.equal(reads, 1)
    const consume = async (text) => {
      const iterator = guard.wrap({ provider: 'openai-codex' }, () => streamText(text))[Symbol.asyncIterator]()
      assert.equal((await iterator.next()).value.text, text)
      assert.equal((await iterator.next()).value.reason.kind, 'stop')
      assert.equal((await iterator.next()).done, true)
    }
    await consume('fresh')
    await flush()
    assert.equal(reads, 1)
    clock += 5 * 60_000 + 1
    await consume('due')
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('active Codex work near a threshold shortens the quota TTL', async (t) => {
  assert.equal(ACTIVITY_WINDOW_MS, ACTIVITY_WINDOW_EXPECTED_MS)
  const start = 2_800_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(30, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 25, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    assert.equal(reads, 1)
    assert.equal(guard.quotaTtlMs(), 5 * 60_000)
    const wrapped = guard.wrap({ provider: 'openai-codex' }, () => streamText('work'))
    const iterator = wrapped[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.text, 'work')
    assert.equal(guard.quotaTtlMs(), ACTIVE_TTL_MS)
    // The timer-driven refresh may only run once the call has completed.
    assert.equal((await iterator.next()).value.reason.kind, 'stop')
    assert.equal((await iterator.next()).done, true)
    t.mock.timers.tick(ACTIVE_TTL_MS - 1)
    await flush()
    assert.equal(reads, 1)
    t.mock.timers.tick(1)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('a due quota refresh is deferred while a Codex call runs and retried when it completes', async (t) => {
  const start = 3_500_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(90, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    assert.equal(reads, 1)
    const iterator = guard.wrap({ provider: 'openai-codex' }, () => streamText('working'))[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.text, 'working')
    // The snapshot goes past its active TTL while the call is still running;
    // the timer-driven refresh must not read quota mid-call.
    t.mock.timers.tick(5 * 60_000 + 1)
    await flush()
    await flush()
    assert.equal(reads, 1)
    // Completing the call is the moment the deferred refresh is retried.
    assert.equal((await iterator.next()).value.reason.kind, 'stop')
    assert.equal((await iterator.next()).done, true)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('a deferred refresh waits until every in-flight Codex call has completed', async (t) => {
  const start = 3_600_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(90, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    const first = guard.wrap({ provider: 'openai-codex' }, () => streamText('one'))[Symbol.asyncIterator]()
    const second = guard.wrap({ provider: 'openai-codex' }, () => streamText('two'))[Symbol.asyncIterator]()
    assert.equal((await first.next()).value.text, 'one')
    assert.equal((await second.next()).value.text, 'two')
    t.mock.timers.tick(5 * 60_000 + 1)
    await flush()
    await flush()
    assert.equal(reads, 1)
    // One call completed while the other still runs: still no upstream read.
    assert.equal((await first.next()).value.reason.kind, 'stop')
    assert.equal((await first.next()).done, true)
    await flush()
    await flush()
    assert.equal(reads, 1)
    // The last call completing retries the deferred refresh.
    assert.equal((await second.next()).value.reason.kind, 'stop')
    assert.equal((await second.next()).done, true)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('active Codex work away from thresholds still shortens the TTL', async (t) => {
  let clock = 2_900_000_000_000
  t.mock.method(Date, 'now', () => clock)
  const guard = new QuotaGuard(async () => quota(80, 90, clock + 3_600_000, clock + 7_200_000), {
    enabled: true, fiveHourThreshold: 25, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    guard.wrap({ provider: 'openai-codex' }, () => streamText('far'))
    // Active work refreshes sooner than idle even away from any threshold
    // (ACTIVE_REFRESH_MS); the shortened TTL still expires with the window.
    assert.equal(guard.quotaTtlMs(), 60_000)
    clock += ACTIVITY_WINDOW_MS + 1
    assert.equal(guard.quotaTtlMs(), 5 * 60_000)
  } finally {
    guard.dispose()
  }
})

test('an error against a healthy cache forces an immediate re-read and can close the gate', async (t) => {
  const start = 3_200_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    // The first read looks healthy; the read forced by the failed request
    // reveals the exhausted windows.
    return reads === 1
      ? quota(50, 80, start + 3_600_000, start + 7_200_000)
      : quota(0, 0, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0 })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, false)
    // A Codex stream ends with error wording the patterns do not recognize.
    const failing = guard.wrap({ provider: 'openai-codex' }, () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'BRAND_NEW_CODE', message: 'The account ran into a limit we have never seen',
      } } }
    })())
    const result = await failing[Symbol.asyncIterator]().next()
    assert.equal(result.value.reason.kind, 'error')
    await flush()
    await flush()
    // The failure forced a fresh read past the TTL, and its exhausted
    // snapshot closed the gate for later requests.
    assert.equal(reads, 2)
    const view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['fiveHour', 'sevenDay'])
    let nextCalls = 0
    guard.wrap({ provider: 'openai-codex' }, () => {
      nextCalls += 1
      return streamText('later')
    })[Symbol.asyncIterator]().next()
    await flush()
    assert.equal(nextCalls, 0)
    guard.dispose()
  } finally {
    guard.dispose()
  }
})

test('a recognized quota error forces a re-read even when the cache looks healthy', async (t) => {
  const start = 3_300_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let forced = 0
  const guard = new QuotaGuard(async (options) => {
    if (options?.force === true) forced += 1
    return quota(50, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0 })
  try {
    await guard.refreshNow()
    assert.equal(forced, 1)
    // The exact production error that previously passed through unpaused.
    guard.noteFailure({ code: 'PI_AI_ERROR', message: 'Codex error: The usage limit has been reached' })
    await flush()
    await flush()
    assert.equal(forced, 2)
    const view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['quotaError'])
    assert.equal(view.resumeAt, start + 60_000)
  } finally {
    guard.dispose()
  }
})

test('an unrecognized error while the cache already shows exhaustion does not force another read', async (t) => {
  const start = 3_400_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(0, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0 })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, true)
    const readsAfterPause = reads
    guard.noteFailure({ code: 'BRAND_NEW_CODE', message: 'some unknown wording' })
    await flush()
    await flush()
    // The snapshot already pauses the gate; an unknown error must not add
    // another upstream read on top of it.
    assert.equal(reads, readsAfterPause)
    assert.equal(guard.view().paused, true)
  } finally {
    guard.dispose()
  }
})

test('the shortened TTL expires after the activity window or when the guard is disabled', async (t) => {
  let clock = 2_950_000_000_000
  t.mock.method(Date, 'now', () => clock)
  const guard = new QuotaGuard(async () => quota(30, 80, clock + 3_600_000, clock + 7_200_000), {
    enabled: true, fiveHourThreshold: 25, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    guard.wrap({ provider: 'openai-codex' }, () => streamText('near'))
    assert.equal(guard.quotaTtlMs(), ACTIVE_TTL_MS)
    clock += ACTIVITY_WINDOW_MS + 1
    assert.equal(guard.quotaTtlMs(), 5 * 60_000)
    guard.wrap({ provider: 'openai-codex' }, () => streamText('near again'))
    assert.equal(guard.quotaTtlMs(), ACTIVE_TTL_MS)
    guard.configure({ enabled: false, fiveHourThreshold: 25, sevenDayThreshold: 10 })
    assert.equal(guard.quotaTtlMs(), 5 * 60_000)
  } finally {
    guard.dispose()
  }
})

test('refreshNow supersedes an in-flight refresh after sign-in', async () => {
  const start = Date.now()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  let calls = 0
  const guard = new QuotaGuard(() => {
    calls += 1
    return calls === 1 ? first.promise : second.promise
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    const initial = guard.refreshNow()
    assert.equal(calls, 1)
    const superseded = guard.refreshNow()
    assert.equal(calls, 2)
    first.resolve({ state: 'unavailable' })
    await initial
    second.resolve(quota(1, 80, Date.now() + 60_000, Date.now() + 3_600_000))
    await superseded
    assert.equal(guard.view().paused, true)
    assert.equal(guard.view().resumeAt > start, true)
  } finally {
    guard.dispose()
  }
})

test('a snapshot whose reset time already passed re-checks within a bounded delay', async (t) => {
  const start = 3_100_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(80, 80, start - 1_000, start + 3_600_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 5 })
  try {
    await guard.refreshNow()
    assert.equal(reads, 1)
    t.mock.timers.tick(9_999)
    await flush()
    assert.equal(reads, 1)
    t.mock.timers.tick(1)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('weekly exhaustion waits for the weekly reset even when the 5-hour window resets first', async (t) => {
  const start = 2_600_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const fiveHourReset = start + 3_600_000
  const weeklyReset = start + 3 * 24 * 3_600_000
  let quotaValue = quota(4, 0, fiveHourReset, weeklyReset)
  let reads = 0
  const guard = new QuotaGuard(async () => { reads += 1; return quotaValue }, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    let view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['fiveHour', 'sevenDay'])
    assert.equal(view.resumeAt, weeklyReset)
    let released = false
    const pending = guard.wrap({ provider: 'openai-codex' }, () => streamText('weekly reset resumed'))
      [Symbol.asyncIterator]().next().then((result) => { released = true; return result })
    await flush()
    // The 5-hour window resets and the refreshed quota shows it healthy while
    // the weekly window is still exhausted. The gate must stay closed.
    quotaValue = quota(100, 0, fiveHourReset + 5 * 3_600_000, weeklyReset)
    t.mock.timers.tick(3_600_500)
    await flush()
    await flush()
    assert.equal(released, false)
    assert.ok(reads >= 2)
    view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['sevenDay'])
    assert.equal(view.resumeAt, weeklyReset)
    assert.equal(view.waiting, 1)
    // Another 5-hour window passing still does not open the gate.
    quotaValue = quota(100, 0, fiveHourReset + 10 * 3_600_000, weeklyReset)
    t.mock.timers.tick(5 * 3_600_000)
    await flush()
    await flush()
    assert.equal(released, false)
    assert.equal(guard.view().paused, true)
    // Once the weekly quota recovers, the queued request resumes.
    quotaValue = quota(100, 100, weeklyReset, weeklyReset + 7 * 24 * 3_600_000)
    await guard.refreshNow()
    const result = await pending
    assert.equal(result.value.text, 'weekly reset resumed')
    assert.equal(guard.view().paused, false)
  } finally {
    guard.dispose()
  }
})

test('an exhausted weekly window holds Codex even with a healthy 5-hour window', async (t) => {
  const start = 2_700_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const weeklyReset = start + 48 * 3_600_000
  const guard = new QuotaGuard(async () => quota(100, 0, start + 3_600_000, weeklyReset), {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
  })
  try {
    await guard.refreshNow()
    const view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['sevenDay'])
    assert.equal(view.resumeAt, weeklyReset)
    let nextCalls = 0
    guard.wrap({ provider: 'openai-codex' }, () => {
      nextCalls += 1
      return streamText('should wait')
    })
    await flush()
    assert.equal(nextCalls, 0)
  } finally {
    guard.dispose()
  }
})

test('a later quota-error reset extends an active window pause', async (t) => {
  const start = 2_800_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const fiveHourReset = start + 3_600_000
  const weeklyReset = start + 72 * 3_600_000
  let quotaValue = quota(4, 80, fiveHourReset, start + 96 * 3_600_000)
  const guard = new QuotaGuard(async () => quotaValue, {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  try {
    await guard.refreshNow()
    assert.equal(guard.view().paused, true)
    assert.deepEqual(guard.view().reasons, ['fiveHour'])
    assert.equal(guard.view().resumeAt, fiveHourReset)
    let released = false
    const pending = guard.wrap({ provider: 'openai-codex' }, () => streamText('weekly error resumed'))
      [Symbol.asyncIterator]().next().then((result) => { released = true; return result })
    await flush()
    // The server names the weekly reset (2880 min), even though the cached
    // quota snapshot still only reflects the shorter 5-hour pause.
    guard.noteFailure({
      code: 'PI_AI_ERROR', status: 429,
      message: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~2880 min.',
    })
    let view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['fiveHour', 'quotaError'])
    assert.equal(view.resumeAt, start + 2880 * 60_000 + 5_000)
    // The 5-hour reset alone must not release the queued request.
    quotaValue = quota(100, 80, fiveHourReset + 5 * 3_600_000, start + 96 * 3_600_000)
    t.mock.timers.tick(3_600_500)
    await flush()
    await flush()
    assert.equal(released, false)
    view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['quotaError'])
    assert.equal(view.resumeAt, start + 2880 * 60_000 + 5_000)
    // Once the weekly limit is known to be exhausted, recovery waits for it.
    quotaValue = quota(100, 0, fiveHourReset + 10 * 3_600_000, weeklyReset)
    await guard.refreshNow()
    view = guard.view()
    assert.equal(view.paused, true)
    assert.deepEqual(view.reasons, ['sevenDay'])
    assert.equal(view.resumeAt, weeklyReset)
    quotaValue = quota(100, 100, weeklyReset, weeklyReset + 7 * 24 * 3_600_000)
    await guard.refreshNow()
    assert.equal((await pending).value.text, 'weekly error resumed')
    assert.equal(guard.view().paused, false)
  } finally {
    guard.dispose()
  }
})

test('waiting requests are reported and cancelled per session', async (t) => {
  const start = 2_700_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const guard = new QuotaGuard(async () => quota(4, 80, start + 3_600_000, start + 86_400_000), {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10,
  })
  t.after(() => guard.dispose())
  await guard.refreshNow()
  assert.equal(guard.view().paused, true)
  let innerCalls = 0
  const inner = () => {
    innerCalls += 1
    return streamText('ok')
  }
  const request = (sessionId) => guard.wrap({ provider: 'openai-codex', sessionId }, inner)[Symbol.asyncIterator]().next()
  const a1 = request('a')
  const a2 = request('a')
  const b1 = request('b')
  await flush()
  let view = guard.view()
  assert.equal(view.waiting, 3)
  assert.deepEqual(view.waitingBySession, { a: 2, b: 1 })
  assert.equal(guard.cancelWaiting('a'), 2)
  const [ra, rb] = await Promise.all([a1, a2])
  assert.equal(ra.value.type, 'finish')
  assert.equal(ra.value.reason.kind, 'aborted')
  assert.equal(rb.value.reason.kind, 'aborted')
  view = guard.view()
  assert.equal(view.waiting, 1)
  assert.deepEqual(view.waitingBySession, { b: 1 })
  assert.equal(guard.cancelWaiting('a'), 0)
  assert.equal(guard.cancelWaiting('unknown'), 0)
  assert.equal(guard.cancelWaiting('b'), 1)
  const rb2 = await b1
  assert.equal(rb2.value.reason.kind, 'aborted')
  view = guard.view()
  assert.equal(view.waiting, 0)
  assert.deepEqual(view.waitingBySession, {})
  assert.equal(innerCalls, 0)
})

test('an abandoned in-flight stream is reclaimed by the watchdog so refreshes resume', async (t) => {
  const start = 3_600_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(90, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    const iterator = guard.wrap({ provider: 'openai-codex' }, () => streamText('abandoned'))[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.text, 'abandoned')
    // The consumer abandons the iterator: no further next(), no return()/throw(),
    // no abort. A due refresh stays deferred while the stream is within its max
    // lifetime (the count is still a legitimate in-flight call).
    t.mock.timers.tick(5 * 60_000 + 1)
    await flush()
    await flush()
    assert.equal(reads, 1)
    // Past the max lifetime the watchdog force-settles the abandoned stream and
    // the deferred refresh finally runs, so the guard stops acting on a stale
    // snapshot.
    t.mock.timers.tick(IN_FLIGHT_MAX_MS + 1)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})

test('an aborted request settles its in-flight stream so refreshes are not deferred', async (t) => {
  const start = 3_600_000_000_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let reads = 0
  const guard = new QuotaGuard(async () => {
    reads += 1
    return quota(90, 80, start + 3_600_000, start + 7_200_000)
  }, { enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 10 })
  try {
    await guard.refreshNow()
    const controller = new AbortController()
    const iterator = guard.wrap({ provider: 'openai-codex', signal: controller.signal }, () => streamText('abortable'))[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.text, 'abortable')
    // The consumer abandons the iterator but aborts the request: the abort
    // listener settles the stream even though return()/throw() never run, so a
    // due refresh is not deferred forever.
    controller.abort()
    await flush()
    t.mock.timers.tick(5 * 60_000 + 1)
    await flush()
    await flush()
    assert.equal(reads, 2)
  } finally {
    guard.dispose()
  }
})
