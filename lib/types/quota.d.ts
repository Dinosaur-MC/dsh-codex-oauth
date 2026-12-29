import type { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import type { CodexQuota } from './wire.ts';
/** How long a successful quota snapshot is reused before the next upstream read. */
export declare const QUOTA_TTL_MS: number;
/** Minimum gap between two user-forced upstream reads. */
export declare const MIN_FORCE_INTERVAL_MS = 10000;
/** Cooldowns for non-429 failures; all callers share them. */
export declare const FAILURE_BACKOFF_MS = 15000;
export declare const EXPIRED_BACKOFF_MS = 60000;
/** 429 without Retry-After starts at one minute and backs off exponentially. */
export declare const RATE_LIMIT_BASE_MS = 60000;
export declare const MAX_BACKOFF_MS: number;
export interface QuotaReadOptions {
    /** User-initiated refresh: bypass the TTL but keep the rate-limit gate. */
    readonly force?: boolean;
    /** Effective cache TTL for this read; defaults to QUOTA_TTL_MS. */
    readonly ttlMs?: number | undefined;
    /**
     * Warm the source before a view needs it. A signed-out result is returned
     * without being committed, so it cannot start a cooldown before sign-in.
     */
    readonly prefetch?: boolean;
}
/** Project the standard Codex limits, not code reviews or model-specific extras. */
export declare function parseQuota(data: unknown, checkedAt: number): CodexQuota;
/**
 * The single host-side quota source.
 *
 * It caches the latest snapshot, coalesces concurrent reads into one upstream
 * request, serves cache hits to every consumer (auto-resume gate, settings,
 * composer ring), and gates forced/user refreshes with a minimum interval plus
 * shared 429/expiry/failure cooldowns. No snapshot is persisted.
 */
export declare class QuotaReader {
    private pending;
    private value;
    private lastAttemptAt;
    private retryAt;
    private rateLimitCount;
    private readonly listeners;
    /** Abort any in-flight read and discard the cached snapshot (sign-out/sign-in/plugin disposal). */
    invalidate(): void;
    /** Latest snapshot observed by any consumer, or undefined before the first read. */
    snapshot(): CodexQuota | undefined;
    /** Observe every committed read result (cache hits do not notify again). */
    subscribe(listener: (quota: CodexQuota) => void): () => void;
    /**
     * Read the shared quota snapshot.
     * @param credentials - the mounted credential seam.
     * @param options - force bypasses the normal TTL but respects all rate gates.
     * @returns the latest quota, from cache or a fresh upstream request.
     */
    read(credentials: CredentialProvider | undefined, options?: QuotaReadOptions): Promise<CodexQuota>;
    private isFresh;
    private commit;
    private request;
}
