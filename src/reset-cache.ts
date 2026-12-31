/**
 * Persisted 30-day cache for the public reset radar sources. It stores only
 * the public payloads fetched from the fixed community endpoints; no
 * credential or user data. Entries are validated and expire individually.
 *
 * @module dsh-codex-oauth/reset-cache
 */
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The file under DSH_HOME that caches public reset-radar source payloads. */
export const RESET_CACHE_FILE = 'codex-oauth-reset-cache.json'
/** Cached source payloads are kept for 30 days. */
export const RESET_CACHE_TTL_MS = 30 * 86_400_000

/** The five independently fetched upstream payloads. */
export const RESET_ENDPOINT_KEYS = ['tiboStatus', 'tiboHistory', 'codexStatus', 'codexHistory', 'ai'] as const
export type ResetEndpointKey = (typeof RESET_ENDPOINT_KEYS)[number]

export interface CachedResetEndpoint {
  readonly fetchedAt: number
  readonly value: unknown
}

export interface ResetCacheSnapshot {
  readonly endpoints: Partial<Record<ResetEndpointKey, CachedResetEndpoint>>
}

const VERSION = 1
const MAX_CACHE_FILE_BYTES = 4_000_000
const MAX_HTML_CHARS = 1_000_000

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isEndpointValue(key: ResetEndpointKey, value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (key === 'ai') return typeof value === 'string' && value.length <= MAX_HTML_CHARS
  if (!record(value)) return false
  if (key === 'tiboStatus' || key === 'codexStatus') return record(value['data'])
  return Array.isArray(value['data'])
}

/** Validate a cached snapshot, dropping malformed or expired entries. */
export function parseResetCache(
  raw: unknown,
  now: number,
  ttlMs: number = RESET_CACHE_TTL_MS,
): ResetCacheSnapshot | null {
  if (!record(raw) || raw['version'] !== VERSION || !record(raw['endpoints'])) return null
  const endpoints: Partial<Record<ResetEndpointKey, CachedResetEndpoint>> = {}
  let count = 0
  for (const key of RESET_ENDPOINT_KEYS) {
    const entry = raw['endpoints'][key]
    if (!record(entry)) continue
    const fetchedAt = entry['fetchedAt']
    if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt) || fetchedAt <= 0) continue
    if (now - fetchedAt > ttlMs) continue
    const value = entry['value']
    if (!isEndpointValue(key, value)) continue
    // Guard against a future timestamp making an entry look fresh forever.
    endpoints[key] = { fetchedAt: Math.min(fetchedAt, now), value }
    count += 1
  }
  return count > 0 ? { endpoints } : null
}

/** Load the persisted cache; a missing, oversized or corrupt file is ignored. */
export function loadResetCache(home: string, now: number): ResetCacheSnapshot | null {
  try {
    const path = join(home, RESET_CACHE_FILE)
    if (statSync(path).size > MAX_CACHE_FILE_BYTES) return null
    return parseResetCache(JSON.parse(readFileSync(path, 'utf8')) as unknown, now)
  } catch {
    return null
  }
}

/** Persist validated source payloads atomically under DSH_HOME. */
export function saveResetCache(snapshot: ResetCacheSnapshot, home: string): void {
  mkdirSync(home, { recursive: true })
  const target = join(home, RESET_CACHE_FILE)
  const temp = `${target}.${process.pid}.tmp`
  const text = `${JSON.stringify({ version: VERSION, endpoints: snapshot.endpoints })}\n`
  try {
    writeFileSync(temp, text, 'utf8')
    renameSync(temp, target)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* best-effort cleanup */ }
    throw error
  }
}

/** Remove the persisted cache; missing or unwritable files are ignored. */
export function clearResetCache(home: string): void {
  try { unlinkSync(join(home, RESET_CACHE_FILE)) } catch { /* absent or unwritable */ }
}

