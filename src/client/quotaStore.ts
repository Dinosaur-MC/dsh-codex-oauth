import { useSyncExternalStore } from 'react'
import type { CodexQuota } from '../wire.ts'

const REFRESH_MS = 5 * 60_000
const COLOR_KEY = 'dsh-codex-oauth.quotaColors'
const errors = {
  signedOut: 'quotaSignedOut', expired: 'quotaExpired', limited: 'quotaLimited', unavailable: 'quotaUnavailable',
} as const

interface Snapshot {
  quota?: CodexQuota
  busy: boolean
}

function readColors() {
  try { return window.localStorage.getItem(COLOR_KEY) === '1' } catch { return false }
}

/**
 * One request and one refresh timer for the settings page and all visible rings.
 * @param read - automatic reads from the host's shared source.
 * @param readFresh - explicit user refreshes (forced on the host).
 * @param readCache - the host's cached snapshot, or null/undefined when there is
 *   no cache or the host predates the cache endpoint.
 */
export function createQuotaStore(
  read: () => Promise<CodexQuota>,
  readFresh: () => Promise<CodexQuota> = read,
  readCache?: () => Promise<CodexQuota | null | undefined>,
) {
  const listeners = new Set<() => void>()
  let snapshot: Snapshot = { busy: false }
  let colors = readColors()
  let unsaved = false
  let view = { ...snapshot, colors, unsaved }
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight = false
  let queuedForce = false
  // Local observation time of the last ready snapshot: lets a status reply
  // generated before that snapshot avoid rolling the UI back to a non-ready state.
  let readyObservedAt = 0

  function publish(next: Snapshot) {
    snapshot = next
    view = { ...snapshot, colors, unsaved }
    listeners.forEach((notify) => notify())
  }

  function setColors(enabled: boolean) {
    colors = enabled
    unsaved = false
    try { window.localStorage.setItem(COLOR_KEY, enabled ? '1' : '0') } catch { unsaved = true }
    // Keep the request identity intact when a preference changes mid-refresh.
    publish(snapshot)
  }

  function schedule(quota: CodexQuota) {
    clearTimeout(timer)
    const now = Date.now()
    let delay = REFRESH_MS
    if (quota.state === 'ready') {
      // Count the TTL from the snapshot's own check time so a cached value
      // does not get a fresh five-minute window every time a view mounts.
      const age = Math.max(0, now - quota.checkedAt)
      delay = Math.min(delay, Math.max(0, REFRESH_MS - age))
      for (const { resetsAt } of quota.windows) {
        if (resetsAt !== null && resetsAt > now) delay = Math.min(delay, resetsAt - now + 500)
      }
    }
    timer = setTimeout(() => { void refresh() }, Math.max(500, delay))
  }

  async function refresh(force = false) {
    if (!listeners.size) return
    if (inFlight) {
      if (force) queuedForce = true
      return
    }
    if (force && queuedForce) queuedForce = false
    inFlight = true
    clearTimeout(timer)
    // Automatic refreshes keep existing values visible; only an explicit
    // refresh or a first load without a snapshot shows a loading state.
    const loading = force || snapshot.quota === undefined
    const pending = { quota: snapshot.quota, busy: loading }
    publish(pending)
    let quota: CodexQuota
    try {
      quota = await (force ? readFresh() : read()).catch(() => ({ state: 'unavailable' } as const))
    } finally {
      inFlight = false
    }
    // Signing out or removing the last view invalidates this request.
    if (snapshot !== pending || !listeners.size) {
      queuedForce = false
      return
    }
    if (quota.state === 'ready') readyObservedAt = Date.now()
    schedule(quota)
    publish({ quota, busy: false })
    if (queuedForce && listeners.size) {
      queuedForce = false
      void refresh(true)
    }
  }

  /** Whether an incoming snapshot should replace the one already displayed. */
  function isNewer(candidate: CodexQuota, current: CodexQuota | undefined): boolean {
    if (current === undefined) return true
    if (candidate.state === 'ready' && current.state === 'ready') return candidate.checkedAt > current.checkedAt
    // The fresh host cache read is authoritative for non-ready transitions.
    return true
  }

  async function start() {
    // Reuse the host's snapshot immediately; only a miss triggers a refresh.
    if (readCache) {
      let cached: CodexQuota | null | undefined
      try { cached = await readCache() } catch { cached = undefined }
      if (!listeners.size) return
      if (cached !== null && cached !== undefined) {
        const current = snapshot.quota
        const chosen = current !== undefined && !isNewer(cached, current) ? current : cached
        if (chosen.state === 'ready') readyObservedAt = Date.now()
        schedule(chosen)
        publish({ quota: chosen, busy: false })
        return
      }
    }
    if (!listeners.size) return
    if (snapshot.quota !== undefined) {
      void refresh()
      return
    }
    await refresh()
  }

  // Returning to the window re-syncs with the shared host source. The host
  // serves its cached snapshot when fresh, so this does not add upstream reads;
  // if the snapshot is due (TTL or reset), it refreshes quietly in the background.
  function wake() {
    if (!listeners.size || snapshot.busy) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void refresh()
  }

  function subscribe(notify: () => void) {
    listeners.add(notify)
    if (listeners.size === 1) {
      if (typeof window !== 'undefined') window.addEventListener('focus', wake)
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake)
      void start()
    }
    return () => {
      listeners.delete(notify)
      if (!listeners.size) {
        if (typeof window !== 'undefined') window.removeEventListener('focus', wake)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', wake)
        clearTimeout(timer)
        // Keep the last snapshot in memory for an instant remount, while
        // publishing a fresh object so an in-flight request cannot land on it.
        publish({ quota: snapshot.quota, busy: false })
      }
    }
  }

  /**
   * Adopt a newer snapshot carried by a status poll; never starts a request.
   * @param quota - snapshot carried by the status reply.
   * @param requestedAt - when that status request started; a non-ready reply
   *   older than the last locally observed ready snapshot is ignored.
   */
  function sync(quota: CodexQuota | null | undefined, requestedAt: number = Date.now()): void {
    if (quota === null || quota === undefined || snapshot.busy) return
    const current = snapshot.quota
    if (quota.state !== 'ready' && current?.state === 'ready' && readyObservedAt > requestedAt) return
    if (current !== undefined && current.state === quota.state) {
      if (current.state !== 'ready' || quota.state !== 'ready' || quota.checkedAt <= current.checkedAt) return
    }
    if (quota.state === 'ready') readyObservedAt = Date.now()
    if (listeners.size) schedule(quota)
    publish({ quota, busy: false })
  }

  function authChanged(signedIn: boolean) {
    clearTimeout(timer)
    readyObservedAt = 0
    queuedForce = false
    if (!signedIn) {
      publish({ quota: { state: 'signedOut' }, busy: false })
      return
    }
    publish({ busy: false })
    void refresh()
  }

  return { subscribe, getSnapshot: () => view, refresh, sync, authChanged, setColors }
}

export type QuotaStore = ReturnType<typeof createQuotaStore>

export function useQuota(store: QuotaStore) {
  const { quota, busy, colors, unsaved } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return {
    ready: quota?.state === 'ready' ? quota : null,
    error: quota && quota.state !== 'ready' ? errors[quota.state] : null,
    busy: busy || !quota,
    colors, unsaved, setColors: store.setColors,
    // The buttons pass their click event; never forward it as `force`.
    refresh: () => store.refresh(true),
  }
}
