/**
 * Public Codex reset radar: aggregates community reset history and upcoming
 * reset signals from three sources without treating any of them as an official
 * OpenAI feed.
 *
 * - TIBO (tibo.cc): documented public API, includes Codex Resets history with
 *   Chinese translations, a scheduled announcement, active watch and time
 *   assessment.
 * - Codex Resets (codex-resets.com): the upstream community tracker, used as
 *   the primary fallback when TIBO's cache is unavailable.
 * - AI Reset Alert (airesetalert.com): an independent tracker whose rendered
 *   hero is parsed conservatively for a second, corroborating forecast.
 *
 * @module dsh-codex-oauth/reset-radar
 */
import type { ResetEvent, ResetPrediction, ResetSourceId, ResetRadar } from './wire.ts';
export { RESET_CACHE_FILE, RESET_CACHE_TTL_MS } from './reset-cache.ts';
/** Automatic refresh interval when there is no active reset prediction. */
export declare const RESET_TTL_MS: number;
/** Automatic refresh while a prediction exists and may still change: once per hour per endpoint. */
export declare const RESET_ACTIVE_TTL_MS: number;
/** Minimum gap between two manual refreshes (10 per minute per endpoint). */
export declare const RESET_MIN_FORCE_MS = 6000;
/** Hard per-endpoint cap over a rolling minute, including retries. */
export declare const RESET_ENDPOINT_RPM = 10;
export declare const RESET_RATE_WINDOW_MS = 60000;
/** Automatic retries of one failed endpoint within a refresh round. */
export declare const RESET_MAX_RETRIES = 2;
export declare const RESET_RETRY_BASE_MS = 1000;
/** Per-request deadline. */
export declare const RESET_REQUEST_TIMEOUT_MS = 8000;
/** Maximum history rows kept in one snapshot. */
export declare const RESET_HISTORY_LIMIT = 40;
interface ParsedStatus {
    readonly latest: ResetEvent | null;
    readonly scheduled: ResetPrediction | null;
    readonly watch: ResetPrediction | null;
    readonly total: number | null;
}
/** Normalize the shared status envelope used by TIBO and Codex Resets. */
export declare function parseStatusPayload(payload: unknown, source: ResetSourceId): ParsedStatus | null;
/** Parse the one date shape AI Reset Alert renders: "before Dec 30, 08:00 UTC". */
export declare function parseAiDeadline(value: string, announcedAt: number | null, now: number): number | null;
/** One independently rendered AI Reset Alert hero and the visible history rows. */
export interface AiResetAlertView {
    readonly prediction: ResetPrediction | null;
    readonly eventCount: number;
    readonly latestAt: number | null;
}
/** Parse the independent site's static HTML without executing any page code. */
export declare function parseAiResetAlert(html: string, now: number): AiResetAlertView | null;
/** Everything one refresh collected, with failures represented as source problems. */
export interface RadarInput {
    readonly now: number;
    readonly enabled?: boolean | undefined;
    readonly tiboStatus: unknown;
    readonly tiboHistory: unknown;
    readonly codexStatus: unknown;
    readonly codexHistory: unknown;
    readonly aiHtml: string | null;
    readonly problems?: Partial<Record<ResetSourceId, string>> | undefined;
    readonly fetchedAt?: Partial<Record<ResetSourceId, number | null>> | undefined;
}
/** Pure aggregation: no network, no clock reads beyond the supplied `now`. */
export declare function buildResetRadar(input: RadarInput): ResetRadar;
/** The immediate snapshot served while the feature is switched off. */
export declare function disabledResetRadar(now?: number): ResetRadar;
export interface ResetRadarReaderOptions {
    readonly fetchImpl?: typeof fetch | undefined;
    readonly now?: (() => number) | undefined;
    /** Directory of the persisted 30-day cache; omitted disables persistence. */
    readonly cacheHome?: string | undefined;
    /** Base retry delay after a transient failure; doubles per attempt. */
    readonly retryDelayMs?: number | undefined;
    readonly sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
}
export interface ResetRadarReadOptions {
    readonly force?: boolean | undefined;
}
/**
 * Host-side cached aggregator: cache-first reads with background refresh,
 * a 30-day persisted payload cache, per-endpoint rate limiting, bounded
 * retries and a single flight per refresh.
 */
export declare class ResetRadarReader {
    private readonly fetchImpl;
    private readonly now;
    private readonly cacheHome;
    private readonly retryDelayMs;
    private readonly sleepImpl;
    private readonly endpoints;
    private readonly endpointProblems;
    private readonly requestTimes;
    private pending;
    private value;
    private cacheLoaded;
    private lastAttemptAt;
    private lastManualAt;
    private generation;
    constructor(options?: ResetRadarReaderOptions);
    /**
     * Abort an in-flight refresh and drop in-memory state. The persisted cache
     * is kept on plugin shutdown and removed only when the user disables the feature.
     */
    invalidate(options?: {
        readonly clearCache?: boolean;
    }): void;
    /** Latest snapshot built in this process without starting a read. */
    snapshot(): ResetRadar | undefined;
    /**
     * Cache-first read. A cached snapshot is returned immediately; when due, a
     * background refresh updates the cache for the next read. A cold cache (no
     * entries yet) also returns the empty snapshot immediately and refreshes in
     * the background, so the first settings-card open never blocks on a full
     * round of endpoint timeouts. A forced manual read waits for fresh data
     * unless the manual interval rejects it, in which case the cached snapshot
     * is returned.
     */
    read(options?: ResetRadarReadOptions): Promise<ResetRadar>;
    private ensureCacheLoaded;
    private pruneExpired;
    private autoRefreshDue;
    private startRefresh;
    private refreshRound;
    private persist;
    private allowRequest;
    private fetchWithRetry;
    private json;
    private html;
    private sourceFetchedAt;
    private sourceProblems;
    private snapshotNow;
}
