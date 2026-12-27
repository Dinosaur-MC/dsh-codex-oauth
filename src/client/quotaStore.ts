import { useSyncExternalStore } from 'react'
import type { CodexQuota } from '../wire.ts'

const REFRESH_MS = 5 * 60_000
const errors = {
  signedOut: 'quotaSignedOut', expired: 'quotaExpired', limited: 'quotaLimited', unavailable: 'quotaUnavailable',
} as const

interface Snapshot {
  quota?: CodexQuota
  busy: boolean
}

/** One request and one refresh timer for the settings page and all visible rings. */
export function createQuotaStore(read: () => Promise<CodexQuota>) {
  const listeners = new Set<() => void>()
  let snapshot: Snapshot = { busy: false }
  let timer: ReturnType<typeof setTimeout> | undefined

  function publish(next: Snapshot) {
    snapshot = next
    listeners.forEach((notify) => notify())
  }

  async function refresh() {
    if (snapshot.busy || !listeners.size) return
    clearTimeout(timer)
    const pending = { quota: snapshot.quota, busy: true }
    publish(pending)
    const quota = await read().catch(() => ({ state: 'unavailable' } as const))
    // Signing out or removing the last view invalidates this request.
    if (snapshot !== pending) return
    const now = Date.now()
    let delay = REFRESH_MS
    if (quota.state === 'ready') {
      for (const { resetsAt } of quota.windows) {
        if (resetsAt && resetsAt > now) delay = Math.min(delay, resetsAt - now + 500)
      }
    }
    timer = setTimeout(refresh, delay)
    publish({ quota, busy: false })
  }

  function subscribe(notify: () => void) {
    listeners.add(notify)
    if (listeners.size === 1) void refresh()
    return () => {
      listeners.delete(notify)
      if (!listeners.size) {
        clearTimeout(timer)
        snapshot = { busy: false }
      }
    }
  }

  function authChanged(signedIn: boolean) {
    clearTimeout(timer)
    if (!signedIn) {
      publish({ quota: { state: 'signedOut' }, busy: false })
      return
    }
    snapshot = { busy: false }
    void refresh()
  }

  return { subscribe, getSnapshot: () => snapshot, refresh, authChanged }
}

export type QuotaStore = ReturnType<typeof createQuotaStore>

export function useQuota(store: QuotaStore) {
  const { quota, busy } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return {
    ready: quota?.state === 'ready' ? quota : null,
    error: quota && quota.state !== 'ready' ? errors[quota.state] : null,
    busy: busy || !quota,
    refresh: store.refresh,
  }
}
