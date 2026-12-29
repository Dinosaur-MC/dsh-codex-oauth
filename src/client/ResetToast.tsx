/**
 * New-forecast toast, registered in the shell overlay. It renders inside the
 * host's overlay slot (no body portal) and auto-dismisses after its hold time.
 *
 * @module dsh-codex-oauth/client/ResetToast
 */
import { useEffect } from 'react'
import { useReset, type ResetStore } from './resetStore.ts'
import { toastText } from './resetFormat.ts'
import type { MessageKey } from './locales.ts'
import styles from './ResetToast.module.css'

const HOLD_MS = 8000

export interface ResetToastProps {
  readonly store: ResetStore
  readonly t: (key: MessageKey) => string
}

export function ResetToast({ store, t }: ResetToastProps) {
  const { notice, dismissNotice } = useReset(store)
  const sequence = notice?.sequence ?? null
  useEffect(() => {
    if (sequence === null) return undefined
    const timer = setTimeout(dismissNotice, HOLD_MS)
    return () => { clearTimeout(timer) }
  }, [sequence, dismissNotice])
  if (notice === null) return null
  return (
    <div className={styles.toast} role="alert" key={notice.sequence}>
      <span className={styles.text}>{toastText(notice.prediction, t)}</span>
    </div>
  )
}
