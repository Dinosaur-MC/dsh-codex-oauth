/**
 * Persisted switch for the Codex reset radar. The feature is off by default,
 * and while it is off the host makes no community-source requests.
 *
 * @module dsh-codex-oauth/reset-settings
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The file under DSH_HOME that stores the reset-radar switch. */
export const RESET_SETTINGS_FILE = 'codex-oauth-reset.json'

export interface ResetSettings {
  readonly enabled: boolean
}

/** The feature is opt-in. */
export const RESET_SETTINGS_DEFAULTS: ResetSettings = Object.freeze({ enabled: false })

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Validate one payload, as sent over Remote or read from disk. */
export function parseResetSettings(value: unknown): ResetSettings | null {
  if (!record(value) || typeof value['enabled'] !== 'boolean') return null
  return { enabled: value['enabled'] }
}

/** The DSH home directory used for the persisted reset-radar switch. */
export function resetSettingsHome(): string {
  try {
    const env = process.env
    if (env !== undefined && typeof env['DSH_HOME'] === 'string' && env['DSH_HOME'].length > 0) {
      return env['DSH_HOME'].replace(/[\\/]+$/, '')
    }
  } catch {
    // Fall through to the home-directory default.
  }
  return join(homedir(), '.dsh')
}

/** Load persisted settings; a missing or corrupt file falls back to off. */
export function loadResetSettings(home: string = resetSettingsHome()): ResetSettings {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(home, RESET_SETTINGS_FILE), 'utf8'))
    return parseResetSettings(raw) ?? { ...RESET_SETTINGS_DEFAULTS }
  } catch {
    return { ...RESET_SETTINGS_DEFAULTS }
  }
}

/** Persist validated settings atomically under DSH_HOME. */
export function saveResetSettings(settings: ResetSettings, home: string = resetSettingsHome()): void {
  mkdirSync(home, { recursive: true })
  const target = join(home, RESET_SETTINGS_FILE)
  const temp = `${target}.${process.pid}.tmp`
  const text = `${JSON.stringify({ enabled: settings.enabled }, null, 2)}\n`
  try {
    writeFileSync(temp, text, 'utf8')
    renameSync(temp, target)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* best-effort cleanup */ }
    throw error
  }
}
