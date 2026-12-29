/**
 * The Codex sign-in section and its signed-in quota panel.
 *
 * Account facts come from `status()`; `quota()` tests the usage endpoint. The card renders the
 * four states a user can be in: not signed in, signing in (which includes
 * whatever question the flow is currently asking), signed in, and unable to
 * sign in at all. It never holds a credential and never sees a token.
 *
 * The polling is deliberate and bounded: it runs only while an attempt is in
 * flight, at a little over a second, and stops the moment the flow settles.
 * The alternative — a stream or event channel — needs a hand-written
 * descriptor for a non-unary method, and a wrong descriptor there fails at
 * mount rather than at runtime, which is a worse trade for a flow whose whole
 * interactive window is a couple of minutes.
 *
 * @module dsh-codex-oauth/client/CodexSignIn
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import {
  Button,
  IconCopyOutlineRegular,
  IconLinkOutlineRegular,
  IconLoadingOutlineRegular,
  Input,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { NAMESPACE, unwrap, type CodexApi } from './api.ts'
import { QuotaWindows } from './CodexQuotaButton.tsx'
import { useQuota, type QuotaStore } from './quotaStore.ts'
import { ResetForecastCard } from './ResetForecastCard.tsx'
import type { ResetStore } from './resetStore.ts'
import type { MessageKey } from './locales.ts'
import type { AttemptView, CodexStatus, GuardConfig, GuardView } from '../wire.ts'
import styles from './CodexSignIn.module.css'

/** How often a running attempt is re-read. Short enough to feel live. */
const POLL_MS = 1200
/** How often a live guard view is re-read while the guard is enabled. */
const GUARD_POLL_MS = 5000

/** What the card needs to render. */
export interface CodexSignInProps {
  /**
   * The Remote namespace, or undefined while it is not published yet.
   *
   * A getter rather than a value: `$mount` creates the namespace asynchronously,
   * and the card is registered before that finishes. Holding a value would mean
   * either gating the card's existence on the mount — which is how a failure
   * becomes invisible — or freezing `undefined` forever.
   */
  readonly getApi: () => CodexApi | undefined
  readonly store: QuotaStore
  readonly resetStore: ResetStore
  readonly t: (key: MessageKey) => string
}

/** How the card stands with the host interface. */
type RemotePhase = 'connecting' | 'ready' | 'missing'

/**
 * How often to look for the namespace, and how many times before giving up.
 *
 * The namespace is created in this same page, moments after `$mount` resolves,
 * so a couple of seconds is already generous. The budget is deliberately short:
 * a card stuck on "connecting" is the same silence the give-up state exists to
 * remove, and two seconds of it is a diagnostic rather than a hang.
 */
const CONNECT_MS = 250
const CONNECT_ATTEMPTS = 8

/** A line the card adds below its controls, in one of three tones. */
type Flash = { readonly tone: 'error' | 'notice' | 'done'; readonly text: string }

/** The phase an attempt is in, defaulted so the first render has one. */
function phaseOf(status: CodexStatus | null): AttemptView['phase'] {
  return status?.attempt.phase ?? 'idle'
}

/**
 * Render the sign-in surface.
 * @param props - the mounted Remote namespace and the bound dictionary.
 * @returns the card.
 */
export function CodexSignIn({ getApi, t, store, resetStore }: CodexSignInProps): ReactElement {
  const [remote, setRemote] = useState<RemotePhase>('connecting')
  const [status, setStatus] = useState<CodexStatus | null>(null)
  const [flash, setFlash] = useState<Flash | null>(null)
  const [answer, setAnswer] = useState('')
  const [copied, setCopied] = useState('')
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  // Monotonic request sequence: only the newest status reply may replace state.
  const statusSeq = useRef(0)

  useEffect(() => {
    mounted.current = true
    // The shell renders this section by looking the entry up in the slot
    // ledger, so reaching this line means registration landed AND the settings
    // page selected it. Paired with the entry's own breadcrumb, it separates
    // "never registered" from "registered but never selected".
    console.info('[dsh-codex-oauth] card mounted in its settings section')
    return () => {
      mounted.current = false
    }
  }, [])

  /**
   * Re-read the whole state. Never throws at the caller.
   * @returns the status, or null when the host is not reachable yet.
   */
  const reload = useCallback(async (): Promise<CodexStatus | null> => {
    const api = getApi()
    if (api === undefined) {
      if (mounted.current) setRemote((phase) => (phase === 'missing' ? phase : 'connecting'))
      return null
    }
    if (mounted.current) setRemote('ready')
    const request = ++statusSeq.current
    const requestedAt = Date.now()
    try {
      const next = unwrap(await api.status())
      if (mounted.current && request === statusSeq.current) {
        setStatus(next)
        store.sync(next.quota ?? null, requestedAt)
      }
      return next
    } catch (error) {
      if (mounted.current) setFlash({ tone: 'error', text: messageOf(error) })
      return null
    }
  }, [getApi, store])

  // Wait for the namespace, then give up loudly. A card that says "connecting"
  // forever would be the same silence this state exists to remove.
  useEffect(() => {
    if (remote !== 'connecting') return undefined
    let cancelled = false
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async (): Promise<void> => {
      const next = await reload()
      if (cancelled || next !== null) return
      attempts += 1
      if (attempts >= CONNECT_ATTEMPTS) {
        setRemote('missing')
        console.warn(`[dsh-codex-oauth] the ${NAMESPACE} Remote namespace never appeared`)
        return
      }
      timer = setTimeout(() => { void tick() }, CONNECT_MS)
    }
    void tick()
    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [remote, reload])

  const phase = phaseOf(status)
  const signedIn = status?.signedIn
  const guardEnabled = status?.guard?.enabled === true
  const previous = useRef(signedIn)
  useLayoutEffect(() => {
    if (previous.current !== undefined && previous.current !== signedIn) store.authChanged(Boolean(signedIn))
    previous.current = signedIn
  }, [signedIn, store])

  // Follow one running attempt. The attempt itself lives on the host, so a
  // re-render, a closed panel or a reloaded page never loses it.
  useEffect(() => {
    if (phase !== 'running') return undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async (): Promise<void> => {
      const next = await reload()
      if (cancelled) return
      if (next === null) {
        // A transient status failure must not silently end the follow loop;
        // keep polling while the attempt is still reported as running.
        timer = setTimeout(() => { void tick() }, POLL_MS)
        return
      }
      if (next.attempt.phase === 'running') {
        timer = setTimeout(() => { void tick() }, POLL_MS)
        return
      }
      setBusy(false)
      if (next.attempt.phase === 'authorized') setFlash({ tone: 'done', text: t('done') })
      else if (next.attempt.phase === 'cancelled') setFlash({ tone: 'notice', text: t('cancelled') })
    }
    timer = setTimeout(() => { void tick() }, POLL_MS)
    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [phase, reload, t])

  // Keep an open settings page in step with quota guard pauses/resumes.
  useEffect(() => {
    if (remote !== 'ready' || !guardEnabled) return undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = async (): Promise<void> => {
      const api = getApi()
      if (api !== undefined) {
        const request = ++statusSeq.current
        const requestedAt = Date.now()
        try {
          const next = unwrap(await api.status())
          if (!cancelled && mounted.current && request === statusSeq.current) {
            setStatus(next)
            store.sync(next.quota ?? null, requestedAt)
          }
        } catch {
          // A transient poll failure leaves the last known guard state visible.
        }
      }
      if (!cancelled) timer = setTimeout(() => { void tick() }, GUARD_POLL_MS)
    }
    timer = setTimeout(() => { void tick() }, GUARD_POLL_MS)
    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [remote, guardEnabled, getApi])

  /** Run one host action, surfacing whatever it says; resolves whether it succeeded. */
  const run = useCallback(async (action: (api: CodexApi) => Promise<unknown>): Promise<boolean> => {
    const api = getApi()
    if (api === undefined) {
      setRemote('missing')
      return false
    }
    setBusy(true)
    setFlash(null)
    try {
      await action(api)
      return true
    } catch (error) {
      setFlash({ tone: 'error', text: messageOf(error) })
      return false
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [getApi])

  const start = (): void => {
    // A fresh attempt gets a fresh page: the URL differs per attempt anyway,
    // but clearing this keeps the auto-open honest if a host ever reuses one.
    opened.current = ''
    void run(async (api) => {
      const attempt = unwrap(await api.signIn())
      setAnswer('')
      await reload()
      if (attempt.phase === 'failed') setFlash({ tone: 'error', text: attempt.error ?? t('failed') })
    })
  }

  const send = (value: string): void => {
    void run(async (api) => {
      unwrap(await api.answer(value))
      setAnswer('')
      await reload()
    })
  }

  const cancel = (): void => {
    void run(async (api) => {
      const attempt = unwrap(await api.cancel())
      setAnswer('')
      // While a credential commit is in flight, cancel is a no-op upstream:
      // the host returns the attempt still running and the poll above follows
      // it to its real outcome instead of claiming it was cancelled.
      if (attempt.phase === 'cancelled') setFlash({ tone: 'notice', text: t('cancelled') })
      await reload()
    })
  }

  const signOut = (): void => {
    if (!window.confirm(t('signOutConfirm'))) return
    void run(async (api) => {
      const next = unwrap(await api.signOut())
      statusSeq.current += 1
      setStatus(next)
      store.sync(next.quota ?? null, Date.now())
      setFlash(null)
    })
  }

  const saveGuard = (next: GuardConfig): Promise<boolean> => run(async (api) => {
    const updated = unwrap(await api.setGuard(JSON.stringify(next)))
    statusSeq.current += 1
    setStatus(updated)
    store.sync(updated.quota ?? null, Date.now())
    setFlash({ tone: 'done', text: t('guardSaved') })
  })

  /** Copy one string, marking which control did it for the acknowledgement. */
  const copy = useCallback((what: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      if (!mounted.current) return
      setCopied(what)
      setTimeout(() => {
        if (mounted.current) setCopied('')
      }, 1500)
    }).catch((error: unknown) => {
      if (mounted.current) setFlash({ tone: 'error', text: messageOf(error) })
    })
  }, [])

  const noticeUrl = status?.attempt.notice?.url ?? null
  const noticeCode = status?.attempt.notice?.code ?? null

  // The flow tells the human a browser window should open, because the Codex
  // CLI it was written for opens one. Nothing in the harness does, so the card
  // opens it instead — once per distinct URL, and on a best-effort basis: a
  // popup the browser suppresses leaves the link and the copy button below
  // doing the job.
  const opened = useRef('')
  useEffect(() => {
    // Only the live, signed-out attempt may open a browser. A finished
    // attempt can still carry its last notice from an older host, and this
    // card remounts with a fresh `opened` ref on every settings visit, so the
    // phase gate is what stops that stale URL from popping up again.
    if (phase !== 'running' || signedIn === true) return
    if (noticeUrl === null || noticeCode !== null) return
    if (opened.current === noticeUrl) return
    opened.current = noticeUrl
    try {
      window.open(noticeUrl, '_blank', 'noopener,noreferrer')
    } catch {
      // A blocked or unavailable popup is not a failure worth reporting; the
      // link is on screen either way.
    }
  }, [noticeUrl, noticeCode, phase, signedIn])

  const running = phase === 'running'
  const ready = status?.ready !== false
  const canSignIn = ready && status?.flowAvailable === true
  const attempt = status?.attempt ?? null

  return (
    <div className={styles.root}>
      <section className={styles.card} aria-label={t('title')}>
        <div className={styles.quotaHead}>
          <strong>{t('title')}</strong>
          <span className={styles.status}>
            <StateDot state={signedIn ? 'done' : running ? 'ongoing' : 'idle'} />
            <span className={styles.hint}>
              {running ? t('signingIn') : signedIn ? t('signedIn') : t('signedOut')}
            </span>
          </span>
        </div>

        <div className={styles.body}>
          {remote === 'missing'
            ? <div className={styles.error}>{t('namespaceMissing')}</div>
            : status === null
              ? <div className={styles.hint}>{remote === 'connecting' ? t('connecting') : t('checking')}</div>
              : !ready
              ? <div className={styles.error}>{t('seamsMissing')}</div>
              : signedIn
                ? (
                    <>
                      <div className={styles.row}>
                        <span className={styles.label}>{t('account')}</span>
                        <span className={styles.value}>{status.accountId ?? t('unknown')}</span>
                      </div>
                      <div className={styles.row}>
                        <span className={styles.label}>{t('plan')}</span>
                        <span className={styles.value}>{planLabel(status.planType, t)}</span>
                      </div>
                      <div className={styles.row}>
                        <span className={styles.label}>{t('expires')}</span>
                        <span className={styles.value}>{timeLabel(status.expiresAt, t)}</span>
                      </div>
                    </>
                  )
                : running && attempt !== null
                  ? <AttemptBody attempt={attempt} t={t} onCopy={copy} copied={copied} answer={answer} onAnswerChange={setAnswer} onSend={send} busy={busy} />
                  : <div className={styles.hint}>{status.flowAvailable ? t('signInHint') : t('flowMissing')}</div>}

          {status !== null && status.routeConfigured === false
            ? (
                <div className={styles.error}>
                  <strong>{t('routeMissingTitle')}</strong>
                  <br />
                  {t('routeMissing')}
                </div>
              )
            : null}

          {phase === 'failed' && attempt?.error != null
            ? <div className={styles.error}>{`${t('failed')}：${attempt.error}`}</div>
            : null}

          {flash === null
            ? null
            : <div className={flash.tone === 'error'
              ? styles.error
              : flash.tone === 'done' ? styles.done : styles.notice}>{flash.text}</div>}
        </div>

        <div className={styles.actions}>
          {!ready || remote !== 'ready' ? null : signedIn
            ? <Button variant="outline" size="sm" disabled={busy} onClick={signOut}>{t('signOut')}</Button>
            : running
              ? <Button variant="outline" size="sm" disabled={busy} onClick={cancel}>{t('cancel')}</Button>
              : (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy || !canSignIn}
                    icon={busy ? <IconLoadingOutlineRegular size={16} className={styles.spin} /> : undefined}
                    onClick={start}
                  >
                    {busy ? t('working') : t('signIn')}
                  </Button>
                )}
          {!running && !signedIn && ready && remote === 'ready'
            ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void reload() }}>{t('retry')}</Button>
            : null}
        </div>
      </section>

      {ready && remote === 'ready' && signedIn ? <SignedInQuota store={store} t={t} /> : null}

      {ready && remote === 'ready' && status !== null && status.guard !== undefined
        ? <GuardPanel guard={status.guard} busy={busy} onSave={saveGuard} t={t} />
        : null}

      <ResetForecastCard store={resetStore} t={t} />
    </div>
  )
}

function GuardPanel({ guard: persisted, busy, onSave, t }: {
  guard: GuardView
  busy: boolean
  onSave: (next: GuardConfig) => Promise<boolean>
  t: (key: MessageKey) => string
}): ReactElement {
  const [enabled, setEnabled] = useState(persisted.enabled)
  const [fiveHour, setFiveHour] = useState(String(persisted.fiveHourThreshold))
  const [sevenDay, setSevenDay] = useState(String(persisted.sevenDayThreshold))
  useEffect(() => {
    setEnabled(persisted.enabled)
    setFiveHour(String(persisted.fiveHourThreshold))
    setSevenDay(String(persisted.sevenDayThreshold))
  }, [persisted.enabled, persisted.fiveHourThreshold, persisted.sevenDayThreshold])
  const parse = (value: string): number | null => {
    if (value.trim() === '') return null
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 && number <= 100
      ? Math.round(number * 100) / 100
      : null
  }
  const five = parse(fiveHour)
  const seven = parse(sevenDay)
  const valid = five !== null && seven !== null
  const dirty = enabled !== persisted.enabled
    || five !== persisted.fiveHourThreshold
    || seven !== persisted.sevenDayThreshold
  const resetDraft = (): void => {
    setEnabled(persisted.enabled)
    setFiveHour(String(persisted.fiveHourThreshold))
    setSevenDay(String(persisted.sevenDayThreshold))
  }
  // Match the color switch: changes apply automatically. The switch saves
  // immediately; numeric edits settle briefly and then save when valid.
  const persist = async (next: GuardConfig): Promise<void> => {
    const ok = await onSave(next)
    if (!ok) resetDraft()
  }
  useEffect(() => {
    if (busy || !valid || !dirty) return undefined
    const timer = setTimeout(() => {
      void persist({ enabled, fiveHourThreshold: five, sevenDayThreshold: seven })
    }, 500)
    return () => clearTimeout(timer)
  }, [busy, valid, dirty, enabled, five, seven, persisted.enabled, persisted.fiveHourThreshold, persisted.sevenDayThreshold])
  const toggle = (next: boolean): void => {
    if (busy || !valid || five === null || seven === null) return
    setEnabled(next)
    void persist({ enabled: next, fiveHourThreshold: five, sevenDayThreshold: seven })
  }
  const reasons = persisted.reasons.map((reason) => t(
    reason === 'fiveHour' ? 'guardReasonFiveHour'
      : reason === 'sevenDay' ? 'guardReasonSevenDay'
        : 'guardReasonQuotaError',
  ))
  const hintId = useId()
  return <section className={styles.card} aria-label={t('guardTitle')}>
    <div className={styles.quotaHead}>
      <strong>{t('guardTitle')}</strong>
      <span role="status" className={persisted.paused ? styles.error : styles.notice}>
        {persisted.paused
          ? `${t('guardPaused')}${reasons.length > 0 ? ` (${reasons.join(' / ')})` : ''}${persisted.resumeAt !== null ? ` · ${t('guardResumeAt')} ${new Date(persisted.resumeAt).toLocaleString()}` : ''}`
          : t('guardIdle')}
      </span>
    </div>
    <div className={styles.settingRow}>
      <div className={styles.settingText}>
        <span className={styles.settingTitle}>{t('guardEnable')}</span>
        <span id={hintId} className={styles.hint}>{t('guardHint')}</span>
      </div>
      <Switch
        checked={enabled}
        label={t('guardEnable')}
        describedBy={hintId}
        disabled={busy || !valid}
        onChange={toggle}
      />
    </div>
    <div className={styles.guardFields}>
      <label className={styles.guardField}>
        <span className={styles.fieldLabel}>{t('guardFiveHour')}</span>
        <Input
          type="number"
          min={0}
          max={100}
          step={1}
          value={fiveHour}
          disabled={busy}
          aria-label={t('guardFiveHour')}
          onChange={(event) => setFiveHour(event.target.value)}
          onBlur={() => { if (!valid) resetDraft() }}
        />
      </label>
      <label className={styles.guardField}>
        <span className={styles.fieldLabel}>{t('guardSevenDay')}</span>
        <Input
          type="number"
          min={0}
          max={100}
          step={1}
          value={sevenDay}
          disabled={busy}
          aria-label={t('guardSevenDay')}
          onChange={(event) => setSevenDay(event.target.value)}
          onBlur={() => { if (!valid) resetDraft() }}
        />
      </label>
    </div>
    {!valid ? <div className={styles.error}>{t('guardInvalid')}</div> : null}
  </section>
}

function SignedInQuota({ store, t }: Pick<CodexSignInProps, 'store' | 't'>): ReactElement {
  const { ready, error, busy, refresh, colors, unsaved, setColors } = useQuota(store)
  const colorHint = useId()
  return <section className={styles.card} aria-label={t('quota')}>
    <div className={styles.quotaHead}>
      <strong>{t('quota')}</strong>
      <div className={styles.headMeta}>
        <span role="status" className={busy ? styles.notice : error ? styles.error : styles.done}>
          {busy ? t('testing') : error ? t(error) : ready && <>
            {t('quotaConnected')}<span className={styles.notice}> · {t('refreshed')} {new Date(ready.checkedAt).toLocaleTimeString()}</span>
          </>}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          icon={busy ? <IconLoadingOutlineRegular size={14} className={styles.spin} /> : undefined}
          onClick={refresh}
        >
          {busy ? t('refreshing') : t('refresh')}
        </Button>
      </div>
    </div>
    {busy && <progress aria-label={t('testing')} />}
    {ready && <div className={styles.windows}>
      <QuotaWindows windows={ready.windows} t={t} colors={colors} />
    </div>}
    <div className={styles.settingRow}>
      <div className={styles.settingText}>
        <span className={styles.settingTitle}>{t('quotaColors')}</span>
        <span id={colorHint} className={styles.hint}>{t('quotaColorsHint')}</span>
      </div>
      <Switch
        checked={colors}
        label={t('quotaColors')}
        describedBy={colorHint}
        onChange={(next) => setColors(next)}
      />
    </div>
    {unsaved && <span role="status" className={styles.notice}>{t('colorUnsaved')}</span>}
    <div className={styles.actions}>
      <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>{t('testConnection')}</Button>
      <span className={styles.hint}>{t('testHint')}</span>
    </div>
  </section>
}

/** The body of a running attempt: what the flow last said, and what it asks. */
function AttemptBody(props: {
  attempt: AttemptView
  t: (key: MessageKey) => string
  answer: string
  busy: boolean
  copied: string
  onCopy: (what: string, value: string) => void
  onAnswerChange: (value: string) => void
  onSend: (value: string) => void
}): ReactElement {
  const { attempt, t, answer, busy, copied, onCopy, onAnswerChange, onSend } = props
  const notice = attempt.notice
  const prompt = attempt.prompt
  return (
    <>
      {notice?.code != null
        ? (
            <div className={styles.device}>
              <div className={styles.hint}>{notice.message.length > 0 ? notice.message : t('stepInBrowser')}</div>
              <code className={styles.code}>{notice.code}</code>
              {/* The address is shown as text, not as a label over a link. A
                  device code is what the flow offers when the browser is
                  somewhere else, so the one person reading this may not be able
                  to click anything here and has to type the address instead. */}
              {notice.url === null
                ? null
                : <a className={styles.link} href={notice.url} target="_blank" rel="noreferrer">{notice.url}</a>}
              <div className={styles.actions}>
                <Button variant="outline" size="sm" icon={<IconCopyOutlineRegular size={16} />} onClick={() => onCopy('code', notice.code ?? '')}>
                  {copied === 'code' ? t('copied') : t('copyCode')}
                </Button>
              </div>
            </div>
          )
        : notice?.url != null
          ? (
              <div className={styles.device}>
                {/* The flow's own message here is written for the Codex CLI,
                    which opens the browser itself ("A browser window should
                    open"). The harness does not, so repeating that line at a
                    user who is waiting for a window would be a lie — the card
                    opens the tab and says what to do if it did not. */}
                <div className={styles.hint}>{t('browserOpening')}</div>
                <div className={styles.actions}>
                  <a className={styles.link} href={notice.url} target="_blank" rel="noreferrer">{t('openPage')}</a>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<IconLinkOutlineRegular size={16} />}
                    onClick={() => onCopy('link', notice.url ?? '')}
                  >
                    {copied === 'link' ? t('copied') : t('copyLink')}
                  </Button>
                </div>
              </div>
            )
          : <div className={styles.hint}>{notice?.message != null && notice.message.length > 0 ? notice.message : t('signingIn')}</div>}

      {prompt === null
        ? null
        : prompt.kind === 'select' && prompt.options !== null
          ? (
              <div className={styles.choices}>
                <div className={styles.hint}>{prompt.message}</div>
                {prompt.options.map((option) => (
                  <Button
                    key={option.id}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className={styles.choice}
                    onClick={() => onSend(option.id)}
                  >
                    <span>{option.label}</span>
                    {option.description === null ? null : <span className={styles.choiceHint}>{option.description}</span>}
                  </Button>
                ))}
              </div>
            )
          : (
              <div className={styles.choices}>
                {/* The question is rendered, not only carried on the input's
                    accessible name: a bare field with no visible prompt leaves
                    the reader guessing what to paste. */}
                <div className={styles.hint}>{prompt.message}</div>
                <form
                  className={styles.answerRow}
                  onSubmit={(event) => {
                    event.preventDefault()
                    onSend(answer)
                  }}
                >
                  <Input
                    type={prompt.kind === 'secret' ? 'password' : 'text'}
                    value={answer}
                    placeholder={prompt.placeholder ?? ''}
                    aria-label={prompt.message}
                    onChange={(event) => onAnswerChange(event.target.value)}
                  />
                  <Button type="submit" variant="outline" size="sm" disabled={busy}>{t('submit')}</Button>
                </form>
              </div>
            )}
    </>
  )
}

/**
 * The two tiers the subscription copy names, so they read as products.
 *
 * Everything else is deliberately not translated: those values are the
 * vendor's own tier identifiers, and putting a localised product name on one
 * would be inventing a plan that may not exist.
 */
const PLAN_MESSAGE: Partial<Record<string, MessageKey>> = {
  plus: 'planPlus',
  pro: 'planPro',
}

/**
 * The plan tier, as something a person can read.
 *
 * The claim is an internal identifier — `self_serve_business_prolite` is a real
 * one — and printing it verbatim makes a working card look broken. Known tiers
 * get their product name; the rest are formatted from the identifier itself
 * (separators to spaces, words capitalised), which is presentation, not a claim
 * about what the plan is called.
 */
function planLabel(planType: string | null, t: (key: MessageKey) => string): string {
  if (planType === null) return t('unknown')
  const message = PLAN_MESSAGE[planType]
  if (message !== undefined) return t(message)
  return planType
    .split(/[_-]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** An absolute expiry, or "unknown" when the grant carried none. */
function timeLabel(expiresAt: number | null, t: (key: MessageKey) => string): string {
  if (expiresAt === null || expiresAt <= 0) return t('unknown')
  return new Date(expiresAt).toLocaleString()
}

/** The message of a caught value, whatever it turned out to be. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The host module's members this card renders.
 *
 * They arrive through the page's platform seed table rather than through a
 * package this bundle can check at build time, so a host that renamed or
 * dropped one would hand the card an `undefined` component and the throw would
 * blank the whole settings dialog. The entry checks this list first and skips
 * registration instead — the card going missing is a smaller failure than the
 * page going missing.
 */
export const REQUIRED_PRIMITIVES = [
  'Button',
  'Input',
  'StateDot',
  'IconCopyOutlineRegular',
  'IconLinkOutlineRegular',
  'IconLoadingOutlineRegular',
  'Switch',
] as const
