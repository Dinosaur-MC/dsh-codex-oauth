import type { CodexQuota, GuardConfig, GuardView, QuotaWindow } from './wire.ts';
/** The file under DSH_HOME that stores the guard settings. */
export declare const GUARD_FILE = "codex-oauth-guard.json";
/** Defaults: disabled, both thresholds 0% (error-driven mode). */
export declare const GUARD_DEFAULTS: GuardConfig;
/** Shortened quota TTL while Codex work is active and quota is near a threshold. */
export declare const ACTIVE_TTL_MS = 60000;
/** How long after the last Codex stream activity the agent still counts as active. */
export declare const ACTIVITY_WINDOW_MS = 10000;
/** Remaining-percentage margin that counts as "near" a configured threshold. */
export declare const NEAR_THRESHOLD_MARGIN = 10;
/**
 * Validate one guard-config payload, as sent over Remote or read from disk.
 * @param value - the candidate object.
 * @returns a detached validated config, or null when it is not valid.
 */
export declare function parseGuardConfig(value: unknown): GuardConfig | null;
/** The DSH home directory used for the persisted guard settings. */
export declare function guardHome(): string;
/**
 * Load persisted settings; a missing, corrupt or invalid file falls back to
 * the defaults rather than blocking the plugin.
 * @param home - DSH home directory.
 * @returns the effective config.
 */
export declare function loadGuardConfig(home?: string): GuardConfig;
/**
 * Persist validated settings under DSH_HOME.
 * @param config - validated config.
 * @param home - DSH home directory.
 */
export declare function saveGuardConfig(config: GuardConfig, home?: string): void;
/**
 * Whether a quota window is the 5-hour or 7-day window. Duration identifies it
 * when present; the API's primary/secondary kinds are the fallback.
 * @param window - one quota window.
 * @param target - which threshold window to match.
 * @returns true when the window belongs to that target.
 */
export declare function windowMatches(window: QuotaWindow, target: 'fiveHour' | 'sevenDay'): boolean;
/**
 * Recognize an LLM failure that means ChatGPT/Codex account quota is exhausted,
 * as opposed to a transient rate limit. Reads only error fields, never logs
 * the message.
 * @param failure - a DSH LlmFailure, a finish-chunk failure, or a thrown error.
 * @returns true when the failure names exhausted quota/usage limit.
 */
export declare function isQuotaExhaustionFailure(failure: unknown): boolean;
/**
 * Read a reset delay out of a provider error such as Codex's
 * "Try again in ~12 min.".
 * @param message - the provider error text.
 * @returns minutes until the provider expects the window back, if stated.
 */
export declare function resetMinutesFromMessage(message: string): number | undefined;
/**
 * Runtime gate for one plugin instance. It owns the cached quota snapshot, the
 * pause state, the timers that refresh/resume it, and the waiters suspended at
 * the llm/stream waterfall.
 */
export declare class QuotaGuard {
    private readonly readQuota;
    private config;
    private quota;
    private pause;
    private errorPauseUntil;
    private nextRefreshAt;
    /** Absolute deadline of the hourly paused re-check; polling status() must not postpone it. */
    private nextPauseCheckAt;
    private timer;
    private readonly waiters;
    private refreshing;
    private refreshToken;
    private disposed;
    private overridePause;
    /** Last observed Codex stream activity; drives the shorter near-threshold TTL. */
    private lastCodexActivityAt;
    /**
     * @param readQuota - reads the latest quota snapshot (the service's shared QuotaReader).
     * @param config - persisted settings; loaded from DSH_HOME when omitted.
     */
    constructor(readQuota: () => Promise<CodexQuota>, config?: GuardConfig);
    /** The persisted settings as currently applied. */
    getConfig(): GuardConfig;
    /**
     * Apply live settings and persist-compatible state transitions.
     * @param next - validated settings.
     */
    configure(next: GuardConfig): void;
    /**
     * The effective cache TTL for quota reads. It stays at the five-minute default
     * unless the guard is enabled, Codex work was seen recently, and the latest
     * ready snapshot is within NEAR_THRESHOLD_MARGIN percentage points of a
     * configured threshold; then it shrinks to ACTIVE_TTL_MS.
     * @param now - clock override for tests.
     * @returns the TTL in milliseconds.
     */
    quotaTtlMs(now?: number): number;
    /** The wire view of settings and current pause state. */
    view(): GuardView;
    /** Whether a request must wait right now. */
    paused(): boolean;
    /** Force a quota read now (after sign-in or a settings change). */
    refreshNow(): Promise<void>;
    /** Release the pause now and keep the gate open until quota recovers above thresholds. */
    resumeNow(): void;
    /**
     * Cancel requests currently waiting at the gate; returns how many were
     * cancelled. When sessionId is given, only that session's waiters are
     * cancelled; omitting it preserves the global cancel behavior.
     */
    cancelWaiting(sessionId?: string): number;
    /** Clear quota-driven state when the credential is removed. */
    onSignedOut(): void;
    /**
     * Notify the guard that a Codex model request failed. A quota-exhaustion
     * failure pauses new requests until the reset window/retry point.
     * @param failure - a finish-chunk failure, LlmFailure or thrown Error.
     */
    noteFailure(failure: unknown): void;
    /**
     * Wrap one llm/stream call. Non-Codex providers and a disabled guard pass
     * through untouched. While the gate is closed, the first iteration waits for
     * the gate to open (or the request signal to abort); after it opens, next()
     * is called exactly once. A terminal quota failure in the returned stream is
     * observed and recorded as a pause for subsequent requests.
     * @param options - GenerateOptions from the host waterfall.
     * @param next - the downstream stream factory.
     * @returns the downstream stream or a waiting wrapper.
     */
    wrap(options: unknown, next: () => AsyncIterable<unknown>): AsyncIterable<unknown>;
    /** Release timers and waiters; pending LLM requests fail open. */
    dispose(): void;
    private evaluate;
    /**
     * A completed Codex stream is a good moment to check an expired snapshot:
     * the shared host source serves its cache inside the adaptive TTL, so this
     * adds no upstream read until the TTL or a window reset has passed.
     */
    private refreshIfDue;
    /**
     * Record Codex stream activity. The first event of an active period shortens
     * the next refresh when the quota is near a threshold; per-chunk calls only
     * keep the activity window fresh without re-arming the timer each token.
     */
    private noteActivity;
    /** Next normal refresh point for a ready snapshot under the effective TTL. */
    private nextRefreshFor;
    private refresh;
    /**
     * Apply a snapshot committed by the shared host quota source. Every consumer
     * reads the same snapshot, so a UI refresh that observes recovery also
     * releases requests held here without waiting for the guard's own timer.
     * @param quota - the committed snapshot from the shared source.
     */
    observeQuota(quota: CodexQuota): void;
    private applyQuota;
    private schedule;
    private clearTimer;
    private tick;
    private cancelledStream;
    private waitForOpen;
    private wake;
}
