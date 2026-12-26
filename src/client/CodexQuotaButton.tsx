import { useEffect, useLayoutEffect, useRef, useState, type FC, type ReactNode } from 'react'
import type { CodexQuota, QuotaWindow } from '../wire.ts'
import type { MessageKey } from './locales.ts'
import styles from './CodexQuotaButton.module.css'

type Translate = (key: MessageKey) => string
type Selection = { next: { provider: string } | null }
type Portal = FC<{ children: ReactNode; onKeyDownCapture: (event: KeyboardEvent) => void }>

export interface ComposerProps {
  sessionId: string
  useProjection?: (key: 'modelSelection', select: (value?: Selection) => boolean) => boolean
  useDocumentPortal?: () => Portal
}

interface Props {
  read: () => Promise<CodexQuota>
  changes: Set<() => void>
  t: Translate
}

/** `next` accounts for a change that has not yet produced a model request. */
export function CodexQuotaButton({ sessionId, useProjection, useDocumentPortal, ...props }: ComposerProps & Props) {
  const codex = useProjection?.('modelSelection', (value) => value?.next?.provider === 'openai-codex')
  const DocumentPortal = useDocumentPortal?.()
  return codex && DocumentPortal ? <Quota key={sessionId} {...props} Portal={DocumentPortal} /> : null
}

const REFRESH_MS = 5 * 60_000

function useQuota({ read, changes }: Props) {
  const [quota, setQuota] = useState<CodexQuota>()
  const [busy, setBusy] = useState(true)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const reload = async () => {
      setBusy(true)
      const result = await read().catch(() => ({ state: 'unavailable' } as const))
      if (disposed) return
      setQuota(result)
      setBusy(false)
      // A past reset from an upstream cache must not trigger a tight retry loop.
      const now = Date.now()
      let delay = REFRESH_MS
      if (result.state === 'ready') {
        for (const { resetsAt } of result.windows) {
          if (resetsAt && resetsAt > now) delay = Math.min(delay, resetsAt - now + 500)
        }
      }
      timer = setTimeout(reload, delay)
    }
    const invalidate = () => {
      setQuota(undefined)
      setRevision((n) => n + 1)
    }
    changes.add(invalidate)
    void reload()
    return () => {
      disposed = true
      changes.delete(invalidate)
      clearTimeout(timer)
    }
  }, [read, changes, revision])
  return { quota, busy, refresh: () => setRevision((n) => n + 1) }
}

function windowLabel(window: QuotaWindow, t: Translate) {
  const seconds = window.durationSeconds
  if (!seconds) return t(window.kind)
  for (const [size, unit] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']] as const) {
    if (seconds % size === 0) return `${seconds / size}${t(unit)}`
  }
  return `${seconds}${t('second')}`
}

function countdown(at: number | null, now: number, t: Translate) {
  if (at === null) return t('noReset')
  const seconds = Math.ceil((at - now) / 1000)
  if (seconds <= 0) return t('resetDue')
  const days = Math.floor(seconds / 86400)
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':')
  return `${t('resetsIn')} ${days ? `${days}${t('day')} ` : ''}${clock}`
}

function Windows({ windows, t }: { windows: readonly QuotaWindow[]; t: Translate }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <>{windows.map((w) => <div key={w.kind} className={styles.window}>
    <div className={styles.row}>
      <span>{windowLabel(w, t)}</span>
      <strong>{t('remaining')} {w.remaining}%</strong>
    </div>
    <div className={styles.track} aria-hidden="true">
      <div data-low={w.remaining <= 10} style={{ width: `${w.remaining}%` }} />
    </div>
    <div className={styles.note}>{countdown(w.resetsAt, now, t)}</div>
  </div>)}</>
}

const errors = {
  signedOut: 'quotaSignedOut', expired: 'quotaExpired', limited: 'quotaLimited', unavailable: 'quotaUnavailable',
} as const

function Quota(props: Props & { Portal: Portal }) {
  const { t, Portal } = props
  const { quota, busy, refresh } = useQuota(props)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // The host portal may attach its children in a later commit than the trigger.
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const ready = quota?.state === 'ready' ? quota : null
  const limiting = ready?.windows.reduce((a, b) => a.remaining <= b.remaining ? a : b)
  const left = limiting?.remaining ?? null
  const label = left !== null ? `${left}%` : busy ? '…' : '—'
  const status = busy ? t('refreshing') : quota && quota.state !== 'ready' ? t(errors[quota.state]) : ''
  const detail = ready && limiting
    ? `${ready.windows.length > 1 ? t('lowest') : ''}${windowLabel(limiting, t)} ${label}`
    : status
  const title = `${t('quota')} · ${detail}`

  useLayoutEffect(() => {
    const button = trigger.current
    if (!open || !button || !card) return
    const doc = button.ownerDocument
    const win = doc.defaultView!
    const position = () => {
      const rect = button.getBoundingClientRect()
      const x = rect.left + (rect.width - card.offsetWidth) / 2
      const y = rect.top - card.offsetHeight - 8
      card.style.left = `${Math.max(8, Math.min(x, win.innerWidth - card.offsetWidth - 8))}px`
      card.style.top = `${Math.max(8, y >= 8 ? y : Math.min(rect.bottom + 8, win.innerHeight - card.offsetHeight - 8))}px`
    }
    const dismiss = (event: Event) => {
      if (!event.composedPath().includes(button) && !event.composedPath().includes(card)) setOpen(false)
    }
    position()
    card.focus({ preventScroll: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    observer?.observe(card)
    win.addEventListener('resize', position)
    doc.addEventListener('scroll', position, true)
    doc.addEventListener('pointerdown', dismiss, true)
    doc.addEventListener('focusin', dismiss, true)
    return () => {
      observer?.disconnect()
      win.removeEventListener('resize', position)
      doc.removeEventListener('scroll', position, true)
      doc.removeEventListener('pointerdown', dismiss, true)
      doc.removeEventListener('focusin', dismiss, true)
    }
  }, [open, card])

  return <>
    <button type="button" ref={trigger} className={styles.trigger} data-low={left !== null && left <= 10}
      title={title} aria-label={title} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="8" cy="8" r="6" opacity=".22" />
        <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${left ?? 0} 100`} transform="rotate(-90 8 8)" />
      </svg>
      {label}
    </button>
    {open && <Portal onKeyDownCapture={(event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }}>
      <div ref={setCard} className={styles.panel} role="dialog" aria-label={t('quota')} tabIndex={-1}>
        <div className={styles.row}>
          <strong>{t('quota')}</strong>
          <button className={styles.refresh} type="button" aria-disabled={busy} onClick={busy ? undefined : refresh}>
            {t(busy ? 'refreshing' : 'refresh')}
          </button>
        </div>
        {ready && <Windows windows={ready.windows} t={t} />}
        <div className={styles.note} role="status">
          {busy ? <progress aria-label={t('refreshing')} /> : quota?.state === 'ready'
            ? `${t('refreshed')} ${new Date(quota.checkedAt).toLocaleTimeString()}`
            : status}
        </div>
      </div>
    </Portal>}
  </>
}
