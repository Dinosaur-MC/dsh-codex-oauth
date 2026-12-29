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
/** How long a successful aggregation is reused before another upstream read. */
export declare const RESET_TTL_MS = 60000;
/** Minimum gap between two forced reads. */
export declare const RESET_MIN_FORCE_MS = 15000;
/** First retry delay when every source fails; doubles up to the ceiling. */
export declare const RESET_FAILURE_BACKOFF_MS = 30000;
export declare const RESET_MAX_BACKOFF_MS: number;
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
}
export interface ResetRadarReadOptions {
    readonly force?: boolean | undefined;
}
/** Host-side cached aggregator with single-flight, force interval and failure backoff. */
export declare class ResetRadarReader {
    private readonly fetchImpl;
    private readonly now;
    private pending;
    private value;
    private lastAttemptAt;
    private retryAt;
    private failures;
    constructor(options?: ResetRadarReaderOptions);
    /** Abort an in-flight refresh and drop the cached snapshot (dispose). */
    invalidate(): void;
    /** Latest snapshot without starting a read. */
    snapshot(): ResetRadar | undefined;
    /** Read the cached snapshot or refresh it under the shared TTL/backoff rules. */
    read(options?: ResetRadarReadOptions): Promise<ResetRadar>;
    private unavailable;
    private json;
    private html;
    private request;
}
export {};
