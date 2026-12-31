/**
 * Shared client store for the reset forecast card and the new-forecast toast.
 * One poll feeds both surfaces. A compact hash of the active predictions is
 * remembered locally; the first successful read only sets the baseline, so a
 * fresh install never alerts on an already-known prediction.
 *
 * @module dsh-codex-oauth/client/resetStore
 */
import { useSyncExternalStore } from 'react'
import type { ResetPrediction, ResetRadar } from '../wire.ts'

const POLL_MS = 30_000
const BACKGROUND_SETTLE_MS = 1_500
const RETRY_BASE_MS = 5_000
const RETRY_MAX_MS = 60_000
const NOTIFY_KEY = 'dsh-codex-oauth.resetNotify'
const SEEN_KEY = 'dsh-codex-oauth.resetForecastSeen'

export interface ResetNotice {
  readonly sequence: number
  readonly prediction: ResetPrediction
  readonly radar: ResetRadar
}

interface Snapshot {
  readonly radar: ResetRadar | null
  readonly busy: boolean
  readonly toggling: boolean
  readonly error: string | null
  readonly notifications: boolean
  readonly notice: ResetNotice | null
}

function readNotifications(): boolean {
  try { return window.localStorage.getItem(NOTIFY_KEY) !== '0' } catch { return true }
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : 'reset radar unavailable'
}

/**
 * Create the shared reset store.
 * @param read - automatic reads (the host serves these from its cache).
 * @param readFresh - explicit refreshes (forced on the host, still rate-limited).
 */
export function createResetStore(
  read: () => Promise<ResetRadar>,
  readFresh: () => Promise<ResetRadar> = read,
  writeEnabled: (enabled: boolean) => Promise<ResetRadar> = async () => {
    throw new Error('reset radar settings unavailable')
  },
) {
  const listeners = new Set<() => void>()
  let snapshot: Snapshot = {
    radar: null, busy: false, toggling: false, error: null, notifications: readNotifications(), notice: null,
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight = false
  let queuedForce = false
  // Bumped when the feature switch changes, so an older read cannot land after it.
  let generation = 0
  let noticeSequence = 0
  let retryFailures = 0
  // `undefined` means localStorage has not been consulted yet; `null` means
  // this browser has never stored a baseline.
  let seen: string | null | undefined

  function publish(next: Snapshot): void {
    snapshot = next
    for (const notify of [...listeners]) {
      try { notify() } catch { /* a view failure must not break the others */ }
    }
  }

  function loadSeen(): string | null {
    if (seen === undefined) {
      try { seen = window.localStorage.getItem(SEEN_KEY) } catch { seen = null }
    }
    return seen
  }

  function storeSeen(signature: string): void {
    seen = signature
    try { window.localStorage.setItem(SEEN_KEY, signature) } catch { /* memory baseline still holds */ }
  }

  function considerForecast(radar: ResetRadar): ResetNotice | null {
    if (!radar.enabled) return null
    const signature = radar.forecastSignature
    const previous = loadSeen()
    // No active prediction: remember that state, but never alert on a clear.
    if (signature === '') {
      if (previous !== '') storeSeen('')
      return null
    }
    // First successful read on this browser: baseline only.
    if (previous === null) {
      storeSeen(signature)
      return null
    }
    if (previous === signature) return null
    storeSeen(signature)
    if (!snapshot.notifications) return null
    const prediction = radar.predictions[0]
    if (prediction === undefined) return null
    noticeSequence += 1
    return { sequence: noticeSequence, prediction, radar }
  }

  function schedule(): void {
    clearTimeout(timer)
    timer = undefined
    if (!listeners.size) return
    // While the initial read is failing, retry with backoff instead of leaving
    // the card stuck until the next focus/visibility event.
    if (snapshot.radar === null) {
      const delay = snapshot.error === null
        ? POLL_MS
        : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(retryFailures, 4))
      timer = setTimeout(() => { void refresh() }, delay)
      return
    }
    if (snapshot.radar.enabled !== true) return
    // The host returned cache while refreshing behind it; look again soon so
    // the new data shows up without waiting for the regular poll interval.
    const delay = snapshot.radar.refreshing === true ? BACKGROUND_SETTLE_MS : POLL_MS
    timer = setTimeout(() => { void refresh() }, delay)
  }

  async function refresh(force = false): Promise<void> {
    if (!listeners.size) return
    if (snapshot.radar !== null && !snapshot.radar.enabled) return
    if (inFlight) {
      if (force) queuedForce = true
      return
    }
    inFlight = true
    const token = generation
    clearTimeout(timer)
    const loading = force || snapshot.radar === null
    if (loading || snapshot.error !== null) {
      publish({ ...snapshot, busy: loading, error: null })
    }
    let radar: ResetRadar | null = null
    let error: string | null = null
    try {
      radar = await (force ? readFresh() : read())
    } catch (caught) {
      error = messageOf(caught)
    } finally {
      inFlight = false
    }
    if (!listeners.size || token !== generation) {
      queuedForce = false
      return
    }
    if (radar === null) {
      queuedForce = false
      retryFailures = Math.min(retryFailures + 1, 5)
      publish({ ...snapshot, busy: false, error })
      schedule()
      return
    }
    retryFailures = 0
    let notice: ResetNotice | null = null
    if (!radar.enabled) {
      // A disabled snapshot from another window must not erase the local
      // baseline or leave an old alert on screen.
      notice = null
    } else if (snapshot.radar !== null && !snapshot.radar.enabled) {
      // Another window enabled the feature: establish today's baseline quietly.
      storeSeen(radar.forecastSignature)
      notice = null
    } else {
      notice = considerForecast(radar)
    }
    publish({
      ...snapshot, radar, busy: false, error: null,
      notice: radar.enabled ? (notice ?? snapshot.notice) : null,
    })
    schedule()
    if (queuedForce) {
      queuedForce = false
      void refresh(true)
    }
  }

  function wake(): void {
    if (!listeners.size || inFlight) return
    if (snapshot.radar !== null && !snapshot.radar.enabled) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void refresh()
  }

  function subscribe(notify: () => void): () => void {
    listeners.add(notify)
    if (listeners.size === 1) {
      if (typeof window !== 'undefined') window.addEventListener('focus', wake)
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake)
      void refresh()
    }
    return () => {
      listeners.delete(notify)
      if (listeners.size === 0) {
        if (typeof window !== 'undefined') window.removeEventListener('focus', wake)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', wake)
        clearTimeout(timer)
        timer = undefined
      }
    }
  }

  async function setEnabled(enabled: boolean): Promise<void> {
    if (!listeners.size) return
    const token = ++generation
    clearTimeout(timer)
    timer = undefined
    queuedForce = false
    publish({ ...snapshot, toggling: true, error: null })
    let radar: ResetRadar | null = null
    let error: string | null = null
    try {
      radar = await writeEnabled(enabled)
    } catch (caught) {
      error = messageOf(caught)
    }
    if (!listeners.size || token !== generation) return
    if (radar === null) {
      // Keep the prior switch state and resume its poll if it was on.
      publish({ ...snapshot, toggling: false, error })
      schedule()
      return
    }
    // Enabling is a fresh baseline: the forecast already current at the moment
    // the user turns the feature on must not pop an alert by itself.
    retryFailures = 0
    if (radar.enabled) storeSeen(radar.forecastSignature)
    publish({ ...snapshot, radar, busy: false, toggling: false, error, notice: null })
    schedule()
  }

  function setNotifications(enabled: boolean): void {
    try { window.localStorage.setItem(NOTIFY_KEY, enabled ? '1' : '0') } catch { /* current page only */ }
    publish({ ...snapshot, notifications: enabled, notice: enabled ? snapshot.notice : null })
  }

  function dismissNotice(): void {
    if (snapshot.notice === null) return
    publish({ ...snapshot, notice: null })
  }

  return {
    subscribe,
    getSnapshot: () => snapshot,
    refresh,
    setEnabled,
    setNotifications,
    dismissNotice,
  }
}

export type ResetStore = ReturnType<typeof createResetStore>

export function useReset(store: ResetStore) {
  const { radar, busy, toggling, error, notifications, notice } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return {
    radar, busy, toggling, error, notifications, notice,
    refresh: () => store.refresh(true),
    setEnabled: store.setEnabled,
    setNotifications: store.setNotifications,
    dismissNotice: store.dismissNotice,
  }
}
