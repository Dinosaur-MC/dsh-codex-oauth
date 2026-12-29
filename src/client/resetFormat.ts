import type { ResetPrediction, ResetPredictionKind, ResetSourceId } from '../wire.ts'
import type { MessageKey } from './locales.ts'

type Translate = (key: MessageKey) => string

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Date only, in a language-neutral local format (YYYY-MM-DD). */
export function formatDate(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Local date and time (YYYY-MM-DD HH:mm), independent of browser locale. */
export function formatWhen(ms: number): string {
  const date = new Date(ms)
  return `${formatDate(ms)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function sourceLabel(id: ResetSourceId): string {
  return id === 'tibo' ? 'TIBO' : id === 'codex-resets' ? 'Codex Resets' : 'AI Reset Alert'
}

export function predictionBadge(kind: ResetPredictionKind, t: Translate): string {
  return t(kind === 'scheduled' ? 'resetKindScheduled' : kind === 'watch' ? 'resetKindWatch' : 'resetKindExpected')
}

/** Localized time sentence for one prediction; never invents a time. */
export function predictionTiming(prediction: ResetPrediction, t: Translate): string {
  if (prediction.scheduledFor !== null) {
    const prefix = prediction.source === 'airesetalert' ? 'resetExpectedBefore' : 'resetReferenceDeadline'
    return `${t(prefix)} ${formatWhen(prediction.scheduledFor)}`
  }
  if (prediction.windowStart !== null && prediction.windowEnd !== null
    && prediction.windowEnd > prediction.windowStart) {
    return `${t('resetWindow')} ${formatWhen(prediction.windowStart)} – ${formatWhen(prediction.windowEnd)}`
  }
  if (prediction.windowEnd !== null) return `${t('resetExpectedBy')} ${formatWhen(prediction.windowEnd)}`
  if (prediction.windowStart !== null) return `${t('resetExpectedAfter')} ${formatWhen(prediction.windowStart)}`
  return t('resetTimeUnknown')
}

export function confidenceLabel(confidence: string | null, t: Translate): string | null {
  if (confidence === null) return null
  const normalized = confidence.toLowerCase()
  if (normalized === 'low') return t('resetConfidenceLow')
  if (normalized === 'medium') return t('resetConfidenceMedium')
  if (normalized === 'high') return t('resetConfidenceHigh')
  // `unknown` means the source did not assess timing confidence; showing
  // "unknown" would read as a reliability claim it never made.
  return null
}

export function toastText(prediction: ResetPrediction, t: Translate): string {
  return `${t('resetToastPrefix')} · ${predictionBadge(prediction.kind, t)} · ${predictionTiming(prediction, t)}`
}
