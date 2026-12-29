import { useCallback, useSyncExternalStore } from 'react'
import type { ModelDirectoriesService, ModelDirectoryStore } from './types.ts'

/** Resolve the official picker's per-session directory store, when available. */
export function directoryStore(
  getModelDirectories: (() => ModelDirectoriesService | undefined) | undefined,
  sessionId: string,
): ModelDirectoryStore | undefined {
  if (getModelDirectories === undefined || sessionId === '') return undefined
  try {
    return getModelDirectories()?.directoryFor(sessionId)?.store
  } catch {
    return undefined
  }
}

export interface CodexSessionProps {
  readonly sessionId?: string
  readonly useProjection?: (key: 'modelSelection', select: (value?: { next?: { provider: string } | null }) => boolean) => boolean
  readonly getModelDirectories?: () => ModelDirectoriesService | undefined
}

/**
 * Whether this session's effective model is openai-codex. The picker directory
 * carries the catalog default and optimistic switch; the session projection is
 * the fallback while the directory is absent or still loading.
 */
export function useIsCodexSession({ sessionId, useProjection, getModelDirectories }: CodexSessionProps): boolean {
  const projected = useProjection?.('modelSelection', (value) => value?.next?.provider === 'openai-codex') ?? false
  const store = directoryStore(getModelDirectories, sessionId ?? '')
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? (() => {}), [store])
  const read = useCallback(() => store?.getSnapshot(), [store])
  const selection = useSyncExternalStore(subscribe, read, read)
  const chosen = selection?.pending ?? selection?.current ?? null
  return chosen !== null ? chosen.provider === 'openai-codex' : projected
}
