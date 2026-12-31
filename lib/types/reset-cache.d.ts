/** The file under DSH_HOME that caches public reset-radar source payloads. */
export declare const RESET_CACHE_FILE = "codex-oauth-reset-cache.json";
/** Cached source payloads are kept for 30 days. */
export declare const RESET_CACHE_TTL_MS: number;
/** The five independently fetched upstream payloads. */
export declare const RESET_ENDPOINT_KEYS: readonly ["tiboStatus", "tiboHistory", "codexStatus", "codexHistory", "ai"];
export type ResetEndpointKey = (typeof RESET_ENDPOINT_KEYS)[number];
export interface CachedResetEndpoint {
    readonly fetchedAt: number;
    readonly value: unknown;
}
export interface ResetCacheSnapshot {
    readonly endpoints: Partial<Record<ResetEndpointKey, CachedResetEndpoint>>;
}
/** Validate a cached snapshot, dropping malformed or expired entries. */
export declare function parseResetCache(raw: unknown, now: number, ttlMs?: number): ResetCacheSnapshot | null;
/** Load the persisted cache; a missing, oversized or corrupt file is ignored. */
export declare function loadResetCache(home: string, now: number): ResetCacheSnapshot | null;
/** Persist validated source payloads atomically under DSH_HOME. */
export declare function saveResetCache(snapshot: ResetCacheSnapshot, home: string): void;
/** Remove the persisted cache; missing or unwritable files are ignored. */
export declare function clearResetCache(home: string): void;
