/**
 * Conversation-level quota banner: tells the user when new Codex requests are
 * held and offers to cancel the current wait or resume immediately.
 *
 * @module dsh-codex-oauth/client/GuardBanner
 */
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { unwrap, type CodexApi } from './api.ts'
import type { MessageKey } from './locales.ts'
import type { CodexQuota, GuardView } from '../wire.ts'
import type { QuotaStore } from './quotaStore.ts'
import { useIsCodexSession, type CodexSessionProps } from './modelDirectory.ts'
import styles from './GuardBanner.module.css'

const POLL_ACTIVE_MS = 2000
const POLL_IDLE_MS = 5000

export interface GuardBannerProps extends CodexSessionProps {
  readonly getApi: () => CodexApi | undefined
  readonly t: (key: MessageKey) => string
  readonly store: QuotaStore
  readonly session?: { readonly running?: boolean }
}

export function GuardBanner({ getApi, t, store, sessionId, session, useProjection, getModelDirectories }: GuardBannerProps): ReactElement | null {
  const codex = useIsCodexSession({ sessionId, useProjection, getModelDirectories })
  const [guard, setGuard] = useState<GuardView | null>(null)
  const [busy, setBusy] = useState<'cancel' | 'resume' | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const seq = useRef(0)
  const acting = useRef(false)

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = false
    const poll = async (): Promise<void> => {
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
      if (!hidden && !acting.current) {
        const api = getApi()
        if (api !== undefined) {
          const request = ++seq.current
          const requestedAt = Date.now()
          try {
            const next = unwrap(await api.status())
            if (!disposed && request === seq.current && !acting.current) {
              store.sync((next as { quota?: CodexQuota | null }).quota, requestedAt)
              const nextGuard = (next as { guard?: GuardView }).guard ?? null
              setGuard(nextGuard)
              setFailure(null)
              active = nextGuard?.enabled === true
            }
          } catch {
            // Keep the last known state; a transient host failure must not hide the banner.
          }
        }
      }
      if (!disposed) timer = setTimeout(() => { void poll() }, active ? POLL_ACTIVE_MS : POLL_IDLE_MS)
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [getApi, store])

  const act = async (action: 'cancel' | 'resume'): Promise<void> => {
    const api = getApi()
    if (api === undefined || busy !== null || acting.current) return
    acting.current = true
    seq.current += 1
    setBusy(action)
    setFailure(null)
    try {
      const next = action === 'cancel'
        ? (typeof sessionId === 'string' && sessionId !== '' && typeof api.cancelGuardWaitingForSession === 'function'
          ? await api.cancelGuardWaitingForSession(sessionId)
          : await api.cancelGuardWaiting())
        : await api.resumeGuard()
      const value = unwrap(next)
      seq.current += 1
      store.sync((value as { quota?: CodexQuota | null }).quota, Date.now())
      setGuard((value as { guard?: GuardView }).guard ?? null)
    } catch (error) {
      setFailure(error instanceof Error && error.message !== '' ? error.message : t('guardActionFailed'))
    } finally {
      acting.current = false
      setBusy(null)
    }
  }

  if (guard === null || !guard.enabled) return null
  const waitingHere = typeof sessionId === 'string' && sessionId !== ''
    ? (guard.waitingBySession?.[sessionId] ?? 0)
    : 0
  const running = session?.running === true
  // Only the Session that is actively using openai-codex while the gate is
  // paused, or whose own requests are suspended, gets the banner.
  if (waitingHere === 0 && !(guard.paused && codex && running)) return null
  const reasons = guard.reasons.map((reason) => t(
    reason === 'fiveHour' ? 'guardReasonFiveHour'
      : reason === 'sevenDay' ? 'guardReasonSevenDay'
        : 'guardReasonQuotaError',
  ))
  const waiting = waitingHere > 0 ? `${t('dockWaiting')} ${String(waitingHere)}` : null
  const resumeAt = guard.resumeAt === null
    ? null
    : `${t('guardResumeAt')} ${new Date(guard.resumeAt).toLocaleTimeString()}`
  return <section className={styles.banner} aria-label={t('guardTitle')}>
    <div className={styles.body}>
      <div className={styles.head}>
        <strong>{t('guardTitle')}</strong>
        <span role="status" className={styles.status}>
          {t('dockPaused')}{reasons.length > 0 ? ` (${reasons.join(' / ')})` : ''}
        </span>
      </div>
      {waiting !== null || resumeAt !== null
        ? <div className={styles.meta}>
          {waiting !== null ? <span>{waiting}</span> : null}
          {resumeAt !== null ? <span>{resumeAt}</span> : null}
        </div>
        : null}
      {failure !== null ? <div className={styles.error} role="alert">{failure}</div> : null}
    </div>
    <div className={styles.actions}>
      <Button variant="outline" size="sm" disabled={busy !== null || waitingHere === 0} onClick={() => { void act('cancel') }}>
        {busy === 'cancel' ? t('working') : t('dockCancelWaiting')}
      </Button>
      <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => { void act('resume') }}>
        {busy === 'resume' ? t('working') : t('dockResumeNow')}
      </Button>
    </div>
  </section>
}
