/**
 * Reset forecast card: an opt-in switch, aggregated upcoming reset signals,
 * public reset history as a compact table, and source freshness. All data
 * comes from the host's `resetRadar` family; the component never calls an
 * external site itself.
 *
 * @module dsh-codex-oauth/client/ResetForecastCard
 */
import { useId, useState, type ReactElement } from 'react'
import {
  Button, IconLoadingOutlineRegular, StateDot, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useReset, type ResetStore } from './resetStore.ts'
import { confidenceLabel, formatDate, formatWhen, predictionBadge, predictionTiming, sourceLabel } from './resetFormat.ts'
import type { MessageKey } from './locales.ts'
import type { ResetEvent, ResetPrediction, ResetPredictionKind, ResetSourceView } from '../wire.ts'
import styles from './ResetForecastCard.module.css'

const INITIAL_HISTORY = 8

export interface ResetForecastCardProps {
  readonly store: ResetStore
  readonly t: (key: MessageKey) => string
}

function historyKind(event: ResetEvent, t: (key: MessageKey) => string): string {
  return t(event.kind === 'regular' ? 'resetKindRegular' : event.kind === 'banked' ? 'resetKindBanked' : 'resetKindOther')
}

function kindClass(kind: ResetPredictionKind): string {
  const value = kind === 'scheduled' ? styles.badgeScheduled : kind === 'watch' ? styles.badgeWatch : styles.badgeExpected
  return value ?? ''
}

function recordClass(event: ResetEvent): string {
  const value = event.kind === 'regular' ? styles.kindRegular : event.kind === 'banked' ? styles.kindBanked : styles.kindOther
  return value ?? ''
}

function countLabel(count: number, single: MessageKey, plural: MessageKey, t: (key: MessageKey) => string): string {
  return `${String(count)} ${t(count === 1 ? single : plural)}`
}

function sourceLine(source: ResetSourceView, t: (key: MessageKey) => string): string {
  if (!source.ok) {
    return source.problem === null ? t('resetSourceFailed') : `${t('resetSourceFailed')} · ${source.problem}`
  }
  const parts = [countLabel(source.eventCount ?? 0, 'resetSourceEventsOne', 'resetSourceEvents', t)]
  if (source.problem !== null) parts.push(source.problem)
  if (source.stale) parts.push(t('resetSourceStale'))
  return parts.join(' · ')
}

function PredictionMeta({ prediction, t, showBadge = true }: {
  prediction: ResetPrediction
  t: (key: MessageKey) => string
  showBadge?: boolean
}): ReactElement {
  const confidence = confidenceLabel(prediction.confidence, t)
  return (
    <div className={styles.predictionMeta}>
      {showBadge ? <span className={`${styles.badge} ${kindClass(prediction.kind)}`}>{predictionBadge(prediction.kind, t)}</span> : null}
      <span className={styles.sourceName}>{sourceLabel(prediction.source)}</span>
      {confidence === null ? null : <span className={styles.metaText}>{confidence}</span>}
      {prediction.probability === null ? null : (
        <span className={styles.metaText}>{`${t('resetProbability')} ${String(prediction.probability)}%`}</span>
      )}
    </div>
  )
}

function OriginalLink({ prediction, t }: { prediction: ResetPrediction; t: (key: MessageKey) => string }): ReactElement | null {
  if (prediction.sourceUrl === null) return null
  return (
    <a className={styles.originalLink} href={prediction.sourceUrl} target="_blank" rel="noreferrer">
      {t('resetViewOriginal')} <span aria-hidden="true">↗</span>
    </a>
  )
}

export function ResetForecastCard({ store, t }: ResetForecastCardProps): ReactElement {
  const { radar, busy, toggling, error, notifications, refresh, setEnabled, setNotifications } = useReset(store)
  const [showAll, setShowAll] = useState(false)
  const hintId = useId()
  const alertHintId = useId()
  const historyId = useId()
  const enabled = radar?.enabled === true
  const primary = radar?.predictions[0] ?? null
  const secondary = radar?.predictions.slice(1) ?? []
  const history = radar?.history ?? []
  const shownHistory = showAll ? history : history.slice(0, INITIAL_HISTORY)
  const stats = radar?.stats ?? null
  const errorText = error === null ? null
    : error.includes('重置动态设置无效') ? t('resetSettingInvalid')
      : error.includes('重置动态设置保存失败') ? t('resetSettingSaveFailed')
        : error === 'reset radar API unavailable' ? t('resetUnavailable')
          : `${t('resetUnavailable')} ${error}`
  return (
    <section className={styles.card} aria-label={t('resetTitle')}>
      <div className={styles.head}>
        <div className={styles.heading}>
          <div className={styles.titleLine}>
            <span className={styles.mark} aria-hidden="true">↻</span>
            <strong>{t('resetTitle')}</strong>
          </div>
          <span id={hintId} className={styles.subtitle}>
            {enabled ? t('resetSubtitle') : t('resetDisabledHint')}
          </span>
        </div>
        <Switch
          checked={enabled}
          label={t('resetEnable')}
          describedBy={hintId}
          disabled={toggling || (radar === null && error === null)}
          onChange={(next) => { void setEnabled(next) }}
        />
      </div>

      {errorText !== null ? (
        <div className={styles.errorRow}>
          <span className={styles.error} role="alert">{errorText}</span>
          {radar === null ? (
            <Button variant="ghost" size="sm" disabled={busy || toggling} onClick={() => { void refresh() }}>
              {t('retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {radar === null && busy ? <div className={styles.hint}>{t('resetLoading')}</div> : null}

      {enabled && radar !== null ? (
        <>
          <div className={styles.toolbar}>
            <span className={styles.updated}>{`${t('resetUpdated')} ${formatWhen(radar.fetchedAt)}`}</span>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              icon={busy ? <IconLoadingOutlineRegular size={14} className={styles.spin} /> : undefined}
              onClick={() => { void refresh() }}
            >
              {busy ? t('resetRefreshing') : t('resetRefresh')}
            </Button>
          </div>
          {radar.stale ? <div className={styles.notice}>{t('resetStale')}</div> : null}

          {radar.state === 'ready' ? (
            <>
              {primary === null
                ? <div className={styles.empty}>{t('resetNoPrediction')}</div>
                : (
                    <div className={styles.hero}>
                      <div className={styles.heroTop}>
                        <span className={styles.eyebrow}>{t('resetPredictionTitle')}</span>
                        <span className={`${styles.badge} ${kindClass(primary.kind)}`}>
                          {predictionBadge(primary.kind, t)}
                        </span>
                      </div>
                      <div className={styles.heroTime}>{predictionTiming(primary, t)}</div>
                      <p className={styles.quote}>{primary.translation ?? primary.text}</p>
                      {primary.translation !== null && primary.text !== primary.translation
                        ? <p className={styles.originalText}>{primary.text}</p>
                        : null}
                      <div className={styles.heroFooter}>
                        <PredictionMeta prediction={primary} t={t} showBadge={false} />
                        <OriginalLink prediction={primary} t={t} />
                      </div>
                    </div>
                  )}

              {secondary.length > 0 ? (
                <div className={styles.secondary}>
                  <div className={styles.sectionLabel}>{t('resetOtherForecasts')}</div>
                  {secondary.map((prediction) => (
                    <div className={styles.secondaryItem} key={`${prediction.source}:${prediction.kind}:${prediction.id}`}>
                      <div className={styles.secondaryHead}>
                        <span className={styles.secondaryTiming}>{predictionTiming(prediction, t)}</span>
                        <OriginalLink prediction={prediction} t={t} />
                      </div>
                      <PredictionMeta prediction={prediction} t={t} />
                      <p className={styles.secondaryText}>{prediction.translation ?? prediction.text}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className={styles.section}>
                <div className={styles.sectionHead}>
                  <span className={styles.sectionLabel}>{t('resetHistoryTitle')}</span>
                  <span className={styles.count}>{countLabel(stats?.total ?? history.length, 'resetHistoryTotalOne', 'resetHistoryTotal', t)}</span>
                </div>
                {stats !== null && stats.lastResetAt !== null ? (
                  <div className={styles.statsLine}>
                    <span>{`${t('resetStatsLast')} ${String(stats.daysSinceLast ?? 0)} ${t(stats.daysSinceLast === 1 ? 'resetStatsDaysOne' : 'resetStatsDays')}`}</span>
                    {stats.avgIntervalDays === null ? null : (
                      <span>{`${t('resetStatsAverage')} ${String(stats.avgIntervalDays)} ${t('resetStatsDays')}`}</span>
                    )}
                  </div>
                ) : null}
                {history.length === 0 ? <div className={styles.hint}>{t('resetNoHistory')}</div> : (
                  <table className={styles.historyTable} id={historyId}>
                    <thead>
                      <tr>
                        <th>{t('resetHistoryDate')}</th>
                        <th>{t('resetHistoryType')}</th>
                        <th className={styles.right}>{t('resetHistorySource')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownHistory.map((event) => (
                        <tr key={event.id}>
                          <td>
                            <time dateTime={new Date(event.announcedAt).toISOString()}>{formatDate(event.announcedAt)}</time>
                          </td>
                          <td>
                            <span className={`${styles.kindMark} ${recordClass(event)}`}>
                              <i aria-hidden="true" />{historyKind(event, t)}
                            </span>
                          </td>
                          <td className={styles.right}>
                            {event.sourceUrl === null
                              ? <span className={styles.muted}>—</span>
                              : (
                                  <a
                                    className={styles.rowLink}
                                    href={event.sourceUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={`${t('resetViewOriginal')} · ${formatDate(event.announcedAt)}`}
                                  >
                                    ↗
                                  </a>
                                )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {history.length > INITIAL_HISTORY ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={showAll}
                    aria-controls={historyId}
                    onClick={() => { setShowAll((value) => !value) }}
                  >
                    {showAll ? t('resetShowLess') : t('resetShowMore')}
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <div className={styles.empty} role="alert">{t('resetUnavailable')}</div>
          )}

          {radar.sources.length > 0 ? (
            <div className={styles.section}>
              <span className={styles.sectionLabel}>{t('resetSourcesTitle')}</span>
              <div className={styles.sourceGrid}>
                {radar.sources.map((source) => (
                  <div className={styles.sourceCard} key={source.id}>
                    <div className={styles.sourceHead}>
                      <StateDot state={source.ok ? (source.stale ? 'warning' : 'done') : 'error'} />
                      <a className={styles.sourceLink} href={source.url} target="_blank" rel="noreferrer">{source.name}</a>
                    </div>
                    <span className={styles.sourceMeta}>{sourceLine(source, t)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className={styles.alertRow}>
            <div className={styles.settingText}>
              <span className={styles.settingTitle}>{t('resetToggleTitle')}</span>
              <span id={alertHintId} className={styles.hint}>{t('resetToggleHint')}</span>
            </div>
            <Switch
              checked={notifications}
              label={t('resetToggleTitle')}
              describedBy={alertHintId}
              onChange={setNotifications}
            />
          </div>
          <div className={styles.disclaimer}>{t('resetDisclaimer')}</div>
        </>
      ) : null}
    </section>
  )
}
