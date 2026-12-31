/**
 * Quota guard: pause OpenAI Codex LLM requests when the remaining quota reaches
 * the configured 5-hour or 7-day threshold, or when a request reports quota
 * exhaustion (the primary signal at 0% thresholds). Suspended requests wait at
 * the llm/stream waterfall and continue automatically once the quota resets.
 *
 * @module dsh-codex-oauth/guard
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PROVIDER_ID } from "./flow.js";
/** The file under DSH_HOME that stores the guard settings. */
export const GUARD_FILE = 'codex-oauth-guard.json';
/** Defaults: disabled, both thresholds 0% (error-driven mode). */
export const GUARD_DEFAULTS = Object.freeze({
    enabled: false,
    fiveHourThreshold: 0,
    sevenDayThreshold: 0,
});
const REFRESH_MS = 5 * 60_000;
/** Shortened quota TTL while Codex work is active and quota is near a threshold. */
export const ACTIVE_TTL_MS = 30_000;
/** Shortened quota TTL while Codex work is active away from every threshold. */
export const ACTIVE_REFRESH_MS = 60_000;
/** How long after the last Codex stream activity the agent still counts as active. */
export const ACTIVITY_WINDOW_MS = 10_000;
/** Remaining-percentage margin that counts as "near" a configured threshold. */
export const NEAR_THRESHOLD_MARGIN = 10;
const RETRY_MS = 60_000;
const ERROR_RETRY_MS = 60_000;
/** Paused requests re-check quota at least this often for early resets or plan changes. */
const MAX_CHECK_MS = 60 * 60_000;
const RESET_MARGIN_MS = 1_000;
/** Re-check soon after a reset time passes, without tight-looping a stale reset. */
const RESET_DUE_RETRY_MS = 10_000;
/** Safety-net interval for a refresh deferred while a Codex call is in flight. */
const IN_FLIGHT_RETRY_MS = 1_000;
/** Max lifetime of an in-flight stream before the watchdog force-settles it. */
export const IN_FLIGHT_MAX_MS = 10 * 60_000;
const FIVE_HOUR_SECONDS = 18_000;
const SEVEN_DAY_SECONDS = 604_800;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isThreshold(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}
/**
 * Validate one guard-config payload, as sent over Remote or read from disk.
 * @param value - the candidate object.
 * @returns a detached validated config, or null when it is not valid.
 */
export function parseGuardConfig(value) {
    if (!isRecord(value) || typeof value['enabled'] !== 'boolean')
        return null;
    const fiveHourThreshold = value['fiveHourThreshold'];
    const sevenDayThreshold = value['sevenDayThreshold'];
    if (!isThreshold(fiveHourThreshold) || !isThreshold(sevenDayThreshold))
        return null;
    return {
        enabled: value['enabled'],
        fiveHourThreshold: Math.round(fiveHourThreshold * 100) / 100,
        sevenDayThreshold: Math.round(sevenDayThreshold * 100) / 100,
    };
}
/** The DSH home directory used for the persisted guard settings. */
export function guardHome() {
    try {
        const env = process.env;
        if (env !== undefined && typeof env['DSH_HOME'] === 'string' && env['DSH_HOME'].length > 0) {
            return env['DSH_HOME'].replace(/[\\/]+$/, '');
        }
    }
    catch {
        // Fall through to the home-directory default.
    }
    return join(homedir(), '.dsh');
}
/**
 * Load persisted settings; a missing, corrupt or invalid file falls back to
 * the defaults rather than blocking the plugin.
 * @param home - DSH home directory.
 * @returns the effective config.
 */
export function loadGuardConfig(home = guardHome()) {
    try {
        const raw = JSON.parse(readFileSync(join(home, GUARD_FILE), 'utf8'));
        return parseGuardConfig(raw) ?? { ...GUARD_DEFAULTS };
    }
    catch {
        return { ...GUARD_DEFAULTS };
    }
}
/**
 * Persist validated settings under DSH_HOME.
 * @param config - validated config.
 * @param home - DSH home directory.
 */
export function saveGuardConfig(config, home = guardHome()) {
    mkdirSync(home, { recursive: true });
    const target = join(home, GUARD_FILE);
    const temp = `${target}.${process.pid}.tmp`;
    const text = `${JSON.stringify({
        enabled: config.enabled,
        fiveHourThreshold: config.fiveHourThreshold,
        sevenDayThreshold: config.sevenDayThreshold,
    }, null, 2)}\n`;
    try {
        writeFileSync(temp, text, 'utf8');
        renameSync(temp, target);
    }
    catch (error) {
        try {
            unlinkSync(temp);
        }
        catch {
            // Best-effort cleanup; the original failure is what matters.
        }
        throw error;
    }
}
/**
 * Whether a quota window is the 5-hour or 7-day window. Duration identifies it
 * when present; the API's primary/secondary kinds are the fallback.
 * @param window - one quota window.
 * @param target - which threshold window to match.
 * @returns true when the window belongs to that target.
 */
export function windowMatches(window, target) {
    if (window.durationSeconds !== null) {
        return target === 'fiveHour'
            ? window.durationSeconds === FIVE_HOUR_SECONDS
            : window.durationSeconds === SEVEN_DAY_SECONDS;
    }
    return target === 'fiveHour' ? window.kind === 'primary' : window.kind === 'secondary';
}
function failureInfo(value) {
    if (value instanceof Error) {
        const code = value.code;
        return { message: value.message, code: typeof code === 'string' ? code : '' };
    }
    if (isRecord(value)) {
        return {
            message: typeof value['message'] === 'string' ? value['message'] : '',
            code: typeof value['code'] === 'string' ? value['code'] : '',
        };
    }
    return { message: typeof value === 'string' ? value : '', code: '' };
}
const QUOTA_FAILURE_CODE = /^(?:QUOTA|ACCOUNT_QUOTA|USAGE_LIMIT|USAGE_LIMIT_EXCEEDED|USAGE_LIMIT_REACHED|USAGE_LIMIT_EXHAUSTED|QUOTA_EXCEEDED|QUOTA_EXHAUSTED|INSUFFICIENT_QUOTA)$/i;
const QUOTA_MESSAGE_PATTERNS = [
    /\binsufficient[\s_-]+(?:quota|balance|credits?)\b/i,
    // Noun first. Fillers may sit between the noun and the verb ("usage limit
    // has been reached"), but a negation keeps the pattern from matching
    // ("quota has not been reached" is not an exhaustion report).
    /\b(?:quota|usage[\s_-]+limit)(?:(?![\s_-]*\b(?:not|no|never)\b)[\s_-]+\w+){0,4}[\s_-]+(?:exceeded|exhausted|reached)\b/i,
    // Verb first: "hit your usage limit", "reached your quota".
    /\b(?:hit|reached|ran)\b[^.\n]{0,32}?(?:your|the|our|any)?[\s_-]*(?:usage[\s_-]+limit|quota)\b/i,
    /\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b/i,
    /\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b/i,
    /\bout[\s_-]+of[\s_-]+(?:credits?|budget|quota)\b/i,
    /\bchatgpt[\s_-]+usage[\s_-]+limit\b/i,
    /\b(?:GoUsageLimitError|FreeUsageLimitError|usage_not_included)\b/,
];
/**
 * Recognize an LLM failure that means ChatGPT/Codex account quota is exhausted,
 * as opposed to a transient rate limit. Reads only error fields, never logs
 * the message.
 * @param failure - a DSH LlmFailure, a finish-chunk failure, or a thrown error.
 * @returns true when the failure names exhausted quota/usage limit.
 */
export function isQuotaExhaustionFailure(failure) {
    const { message, code } = failureInfo(failure);
    if (QUOTA_FAILURE_CODE.test(code))
        return true;
    const text = `${code} ${message}`;
    return QUOTA_MESSAGE_PATTERNS.some((pattern) => pattern.test(text));
}
/**
 * Read a reset delay out of a provider error such as Codex's
 * "Try again in ~12 min.".
 * @param message - the provider error text.
 * @returns minutes until the provider expects the window back, if stated.
 */
export function resetMinutesFromMessage(message) {
    const match = /(?:try again in|resets? in|reset in)\s*~?\s*(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ours?)?)/i.exec(message);
    if (match === null)
        return undefined;
    const amount = Number(match[1]);
    const unit = match[2] ?? '';
    if (!Number.isFinite(amount) || amount <= 0)
        return undefined;
    return /^h/i.test(unit) ? amount * 60 : amount;
}
function isAbortSignal(value) {
    return isRecord(value)
        && typeof value['aborted'] === 'boolean'
        && typeof value['addEventListener'] === 'function'
        && typeof value['removeEventListener'] === 'function';
}
/**
 * Runtime gate for one plugin instance. It owns the cached quota snapshot, the
 * pause state, the timers that refresh/resume it, the in-flight Codex stream
 * count that defers due refreshes until calls complete, and the waiters
 * suspended at the llm/stream waterfall.
 */
export class QuotaGuard {
    readQuota;
    config;
    quota = null;
    pause = null;
    errorPauseUntil = null;
    nextRefreshAt = 0;
    /** Absolute deadline of the hourly paused re-check; polling status() must not postpone it. */
    nextPauseCheckAt = 0;
    timer = null;
    waiters = new Set();
    refreshing = null;
    refreshToken = 0;
    disposed = false;
    overridePause = false;
    /** Last observed Codex stream activity; drives the shorter near-threshold TTL. */
    lastCodexActivityAt = 0;
    /** Wrapped Codex streams that started and have not reached a terminal outcome. */
    inFlightStreams = 0;
    /** Start times and settle handles of in-flight streams, for the max-lifetime watchdog. */
    inFlight = [];
    /**
     * @param readQuota - reads the latest quota snapshot (the service's shared QuotaReader);
     * a forced read bypasses the source TTL while keeping its rate gates.
     * @param config - persisted settings; loaded from DSH_HOME when omitted.
     */
    constructor(readQuota, config = loadGuardConfig()) {
        this.readQuota = readQuota;
        this.config = { ...config };
        if (this.config.enabled)
            this.schedule();
    }
    /** The persisted settings as currently applied. */
    getConfig() {
        return { ...this.config };
    }
    /**
     * Apply live settings and persist-compatible state transitions.
     * @param next - validated settings.
     */
    configure(next) {
        this.config = { ...next };
        this.overridePause = false;
        if (!this.config.enabled) {
            this.quota = null;
            this.errorPauseUntil = null;
            this.nextRefreshAt = 0;
            this.nextPauseCheckAt = 0;
            this.lastCodexActivityAt = 0;
            this.inFlightStreams = 0;
            this.inFlight.length = 0;
            this.refreshToken += 1;
            this.clearTimer();
            const hadPause = this.pause !== null;
            this.pause = null;
            if (hadPause)
                this.wake('open');
            return;
        }
        this.nextRefreshAt = 0;
        this.evaluate(Date.now());
        this.schedule();
        void this.refresh(true);
    }
    /**
     * The effective cache TTL for quota reads. It stays at the five-minute default
     * unless the guard is enabled and Codex work was seen recently; then it shrinks
     * to ACTIVE_REFRESH_MS, and to ACTIVE_TTL_MS when the latest ready snapshot is
     * within NEAR_THRESHOLD_MARGIN percentage points of a configured threshold.
     * @param now - clock override for tests.
     * @returns the TTL in milliseconds.
     */
    quotaTtlMs(now = Date.now()) {
        if (this.disposed || !this.config.enabled)
            return REFRESH_MS;
        if (now - this.lastCodexActivityAt > ACTIVITY_WINDOW_MS)
            return REFRESH_MS;
        const quota = this.quota;
        if (quota === null || quota.state !== 'ready')
            return REFRESH_MS;
        for (const target of ['fiveHour', 'sevenDay']) {
            const window = quota.windows.find((candidate) => windowMatches(candidate, target));
            if (window === undefined)
                continue;
            const threshold = target === 'fiveHour' ? this.config.fiveHourThreshold : this.config.sevenDayThreshold;
            if (window.remaining <= threshold + NEAR_THRESHOLD_MARGIN)
                return ACTIVE_TTL_MS;
        }
        return ACTIVE_REFRESH_MS;
    }
    /** The wire view of settings and current pause state. */
    view() {
        const now = Date.now();
        const pause = this.evaluate(now);
        this.schedule();
        const waitingBySession = {};
        for (const waiter of this.waiters) {
            if (waiter.sessionId === null)
                continue;
            waitingBySession[waiter.sessionId] = (waitingBySession[waiter.sessionId] ?? 0) + 1;
        }
        return {
            ...this.config,
            paused: pause !== null,
            reasons: pause === null ? [] : [...pause.reasons],
            pausedAt: pause === null ? null : pause.pausedAt,
            resumeAt: pause === null ? null : pause.resumeAt,
            waiting: this.waiters.size,
            waitingBySession,
        };
    }
    /** Whether a request must wait right now. */
    paused() {
        return this.evaluate(Date.now()) !== null;
    }
    /** Force a quota read now (after sign-in or a settings change). */
    refreshNow() {
        if (this.disposed || !this.config.enabled)
            return Promise.resolve();
        this.nextRefreshAt = 0;
        // Supersede any in-flight read: after sign-in the old reader was aborted
        // and its result must not win over the new credentials.
        return this.refresh(true);
    }
    /** Release the pause now and keep the gate open until quota recovers above thresholds. */
    resumeNow() {
        if (this.disposed || !this.config.enabled)
            return;
        // Dismiss the current error-triggered pause too; a later quota error pauses again.
        this.errorPauseUntil = null;
        this.overridePause = true;
        this.evaluate(Date.now());
        this.schedule();
    }
    /**
     * Cancel requests currently waiting at the gate; returns how many were
     * cancelled. When sessionId is given, only that session's waiters are
     * cancelled; omitting it preserves the global cancel behavior.
     */
    cancelWaiting(sessionId) {
        const pending = [...this.waiters].filter((waiter) => sessionId === undefined || waiter.sessionId === sessionId);
        if (pending.length === 0)
            return 0;
        for (const waiter of pending)
            this.waiters.delete(waiter);
        for (const waiter of pending) {
            try {
                waiter.release('cancelled');
            }
            catch {
                // A releasing waiter must never break cancellation of the rest.
            }
        }
        return pending.length;
    }
    /** Clear quota-driven state when the credential is removed. */
    onSignedOut() {
        this.quota = null;
        this.errorPauseUntil = null;
        this.lastCodexActivityAt = 0;
        this.inFlightStreams = 0;
        this.inFlight.length = 0;
        this.refreshToken += 1;
        this.cancelWaiting();
        this.evaluate(Date.now());
        this.schedule();
    }
    /**
     * Notify the guard that a Codex model request failed. A quota-exhaustion
     * failure pauses new requests until the reset window/retry point. A failure
     * the patterns do not recognize - or one that names an exhausted window the
     * cached snapshot has not caught up with - forces an immediate quota re-read,
     * so the gate reflects the account's real state before the next request.
     * @param failure - a finish-chunk failure, LlmFailure or thrown Error.
     */
    noteFailure(failure) {
        if (this.disposed || !this.config.enabled)
            return;
        const now = Date.now();
        const recognized = isQuotaExhaustionFailure(failure);
        if (recognized) {
            const { message } = failureInfo(failure);
            const minutes = resetMinutesFromMessage(message);
            const until = minutes === undefined
                ? now + ERROR_RETRY_MS
                : now + minutes * 60_000 + 5_000;
            // A quota failure can reveal a longer limit than the cached snapshot (for
            // example the weekly window is exhausted while the 5-hour window resets
            // first). Keep that later retry point instead of discarding it because an
            // earlier pause is already active.
            const paused = this.evaluate(now) !== null;
            if (!paused || this.pause?.resumeAt === null || until > (this.pause?.resumeAt ?? 0)) {
                this.errorPauseUntil = Math.max(this.errorPauseUntil ?? 0, until);
                this.evaluate(now);
                this.schedule();
            }
        }
        // The request failed while the cached snapshot still clears every
        // threshold: the snapshot is stale, or the error names something the
        // patterns do not recognize. Re-read now, forced past the TTL (the shared
        // reader still applies its minimum-force interval and cooldowns). A
        // snapshot that already shows exhaustion needs no extra read. This forced
        // read is deliberately NOT deferred by in-flight streams: the failure
        // usually arrives while its own stream is still counted in flight, and the
        // gate must reflect the real account state before the next request.
        if (recognized || this.cacheClearsThresholds(now))
            void this.refresh(true);
    }
    /**
     * Whether the cached snapshot, when ready, still sits above every configured
     * threshold for a window that has not reset yet. True means the gate is open
     * on cache data that a failed request has just contradicted.
     */
    cacheClearsThresholds(now) {
        const quota = this.quota;
        if (quota === null || quota.state !== 'ready')
            return false;
        for (const target of ['fiveHour', 'sevenDay']) {
            const window = quota.windows.find((candidate) => windowMatches(candidate, target));
            if (window === undefined)
                continue;
            const threshold = target === 'fiveHour' ? this.config.fiveHourThreshold : this.config.sevenDayThreshold;
            if (window.remaining <= threshold && (window.resetsAt === null || window.resetsAt > now))
                return false;
        }
        return true;
    }
    /**
     * Wrap one llm/stream call. Non-Codex providers and a disabled guard pass
     * through untouched. While the gate is closed, the first iteration waits for
     * the gate to open (or the request signal to abort); after it opens, next()
     * is called exactly once. A terminal quota failure in the returned stream is
     * observed and recorded as a pause for subsequent requests. The call counts
     * as in flight from the inner stream's creation until a terminal outcome;
     * due quota refreshes defer until every in-flight call has completed.
     * @param options - GenerateOptions from the host waterfall.
     * @param next - the downstream stream factory.
     * @returns the downstream stream or a waiting wrapper.
     */
    wrap(options, next) {
        if (this.disposed || !this.config.enabled)
            return next();
        if (!isRecord(options) || options['provider'] !== PROVIDER_ID)
            return next();
        this.noteActivity();
        const streamOptions = options;
        const signal = isAbortSignal(streamOptions.signal) ? streamOptions.signal : undefined;
        const sessionId = typeof streamOptions.sessionId === 'string' && streamOptions.sessionId.length > 0
            ? streamOptions.sessionId
            : null;
        let inner = null;
        // The call counts as in flight from the moment the inner stream exists
        // until it reaches a terminal outcome; due refreshes defer until then.
        let started = false;
        let settled = false;
        let inFlightEntry = null;
        const settle = () => {
            if (!started || settled)
                return;
            settled = true;
            if (signal !== undefined)
                signal.removeEventListener('abort', onAborted);
            if (inFlightEntry !== null) {
                const index = this.inFlight.indexOf(inFlightEntry);
                if (index !== -1)
                    this.inFlight.splice(index, 1);
                inFlightEntry = null;
            }
            this.inFlightStreams = Math.max(0, this.inFlightStreams - 1);
            if (this.inFlightStreams === 0)
                this.onStreamsSettled();
        };
        // An aborted request settles the stream even when the consumer abandons
        // its iterator without calling return()/throw().
        const onAborted = () => { settle(); };
        const getInner = () => {
            if (inner === null) {
                inner = this.waitForOpen(signal, sessionId).then((outcome) => {
                    if (outcome !== 'open')
                        return this.cancelledStream(outcome);
                    try {
                        const stream = next();
                        started = true;
                        this.inFlightStreams += 1;
                        const entry = { startedAt: Date.now(), settle };
                        inFlightEntry = entry;
                        this.inFlight.push(entry);
                        if (signal !== undefined) {
                            signal.addEventListener('abort', onAborted, { once: true });
                            // The signal may already be aborted between the wait and now.
                            if (signal.aborted === true)
                                onAborted();
                        }
                        return stream;
                    }
                    catch (error) {
                        this.noteFailure(error);
                        throw error;
                    }
                });
            }
            return inner;
        };
        const observe = (chunk) => {
            if (!isRecord(chunk) || chunk['type'] !== 'finish')
                return;
            const reason = chunk['reason'];
            if (!isRecord(reason) || reason['kind'] !== 'error')
                return;
            this.noteFailure(reason['failure']);
        };
        const makeIterator = () => {
            let iterator = null;
            const getIterator = async () => {
                const stream = await getInner();
                if (iterator === null)
                    iterator = stream[Symbol.asyncIterator]();
                return iterator;
            };
            return {
                next: async () => {
                    this.noteActivity();
                    try {
                        const it = await getIterator();
                        const result = await it.next();
                        // Refresh activity when a chunk actually arrives too, so a slow
                        // first token does not look idle for the whole generation.
                        this.noteActivity();
                        if (result.done !== true)
                            observe(result.value);
                        else
                            settle();
                        return result;
                    }
                    catch (error) {
                        this.noteFailure(error);
                        settle();
                        throw error;
                    }
                },
                return: async (value) => {
                    if (inner === null)
                        return { done: true, value };
                    try {
                        const it = await getIterator();
                        const returned = typeof it.return === 'function' ? await it.return(value) : { done: true, value };
                        settle();
                        return returned;
                    }
                    catch (error) {
                        this.noteFailure(error);
                        settle();
                        throw error;
                    }
                },
                throw: async (error) => {
                    if (inner === null)
                        throw error;
                    try {
                        const it = await getIterator();
                        if (typeof it.throw === 'function') {
                            const thrown = await it.throw(error);
                            settle();
                            return thrown;
                        }
                        throw error;
                    }
                    catch (caught) {
                        this.noteFailure(caught);
                        settle();
                        throw caught;
                    }
                },
            };
        };
        return {
            [Symbol.asyncIterator]: () => makeIterator(),
        };
    }
    /** Release timers and waiters; pending LLM requests fail open. */
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.clearTimer();
        this.quota = null;
        this.pause = null;
        this.errorPauseUntil = null;
        this.lastCodexActivityAt = 0;
        this.inFlightStreams = 0;
        this.inFlight.length = 0;
        this.refreshToken += 1;
        this.wake('open');
    }
    evaluate(now) {
        if (this.disposed || !this.config.enabled) {
            const hadPause = this.pause !== null;
            this.pause = null;
            this.errorPauseUntil = null;
            this.nextPauseCheckAt = 0;
            if (hadPause)
                this.wake('open');
            return null;
        }
        const reasons = [];
        let resumeAt = null;
        let unknownReset = false;
        if (this.errorPauseUntil !== null && this.errorPauseUntil <= now)
            this.errorPauseUntil = null;
        const quota = this.quota;
        if (quota !== null && quota.state === 'ready') {
            for (const target of ['fiveHour', 'sevenDay']) {
                const window = quota.windows.find((candidate) => windowMatches(candidate, target));
                const threshold = target === 'fiveHour' ? this.config.fiveHourThreshold : this.config.sevenDayThreshold;
                if (window === undefined || window.remaining > threshold)
                    continue;
                if (window.resetsAt !== null && window.resetsAt <= now)
                    continue;
                reasons.push(target);
                if (window.resetsAt !== null) {
                    resumeAt = resumeAt === null ? window.resetsAt : Math.max(resumeAt, window.resetsAt);
                }
                else {
                    unknownReset = true;
                }
            }
            // A window pause normally supersedes an error pause, unless the error
            // names a later retry point: never resume before the latest known reset.
            if (reasons.length > 0 && this.errorPauseUntil !== null) {
                if (resumeAt === null || this.errorPauseUntil > resumeAt) {
                    reasons.push('quotaError');
                    if (resumeAt !== null)
                        resumeAt = this.errorPauseUntil;
                }
                else {
                    this.errorPauseUntil = null;
                }
            }
        }
        if (reasons.length === 0 && this.errorPauseUntil !== null) {
            reasons.push('quotaError');
            resumeAt = this.errorPauseUntil;
        }
        if (reasons.length === 0)
            this.overridePause = false;
        let next = null;
        if (reasons.length > 0 && !this.overridePause) {
            const pausedAt = this.pause === null ? now : this.pause.pausedAt;
            next = { reasons, pausedAt, resumeAt: unknownReset ? null : resumeAt };
        }
        const hadPause = this.pause !== null;
        this.pause = next;
        if (next !== null && !hadPause) {
            this.nextPauseCheckAt = now + (next.resumeAt === null ? RETRY_MS : MAX_CHECK_MS);
        }
        if (next === null)
            this.nextPauseCheckAt = 0;
        if (hadPause && next === null)
            this.wake('open');
        return next;
    }
    /**
     * Every wrapped Codex call has ended: this is the moment to attempt any
     * refresh the timer deferred while a call was in flight. tick() re-checks
     * the due conditions, so nothing is read unless the TTL or a window reset
     * has actually passed.
     */
    onStreamsSettled() {
        if (this.disposed || !this.config.enabled)
            return;
        void this.tick();
    }
    /**
     * Record Codex stream activity. The first event of an active period shortens
     * the next refresh when the quota is near a threshold; per-chunk calls only
     * keep the activity window fresh without re-arming the timer each token.
     */
    noteActivity(now = Date.now()) {
        const wasActive = this.lastCodexActivityAt > 0 && now - this.lastCodexActivityAt <= ACTIVITY_WINDOW_MS;
        this.lastCodexActivityAt = now;
        if (wasActive || this.disposed || !this.config.enabled || this.pause !== null)
            return;
        const quota = this.quota;
        if (quota === null || quota.state !== 'ready')
            return;
        const next = this.nextRefreshFor(quota, now);
        if (this.nextRefreshAt === 0 || next < this.nextRefreshAt) {
            this.nextRefreshAt = next;
            this.schedule();
        }
    }
    /** Next normal refresh point for a ready snapshot under the effective TTL. */
    nextRefreshFor(quota, now) {
        if (quota.state !== 'ready')
            return now + RETRY_MS;
        let next = Math.max(now, quota.checkedAt + this.quotaTtlMs(now));
        for (const window of quota.windows) {
            if (window.resetsAt === null)
                continue;
            if (window.resetsAt <= now) {
                // The snapshot already sits at/past a reset: refresh soon, but keep a
                // floor so a provider returning a past reset timestamp cannot spin.
                next = Math.min(next, now + RESET_DUE_RETRY_MS);
            }
            else {
                next = Math.min(next, window.resetsAt + RESET_MARGIN_MS);
            }
        }
        return next;
    }
    refresh(fresh = false) {
        if (this.disposed || !this.config.enabled)
            return Promise.resolve();
        if (this.refreshing !== null && !fresh)
            return this.refreshing;
        const token = ++this.refreshToken;
        this.refreshing = (async () => {
            let quota;
            try {
                quota = await this.readQuota(fresh ? { force: true } : undefined);
            }
            catch {
                quota = { state: 'unavailable' };
            }
            if (this.disposed || !this.config.enabled || token !== this.refreshToken)
                return;
            this.applyQuota(quota, Date.now());
        })().finally(() => {
            if (token === this.refreshToken)
                this.refreshing = null;
        });
        return this.refreshing;
    }
    /**
     * Apply a snapshot committed by the shared host quota source. Every consumer
     * reads the same snapshot, so a UI refresh that observes recovery also
     * releases requests held here without waiting for the guard's own timer.
     * @param quota - the committed snapshot from the shared source.
     */
    observeQuota(quota) {
        if (this.disposed || !this.config.enabled)
            return;
        this.applyQuota(quota, Date.now());
    }
    applyQuota(quota, now) {
        if (quota.state === 'signedOut') {
            this.quota = null;
            this.errorPauseUntil = null;
            this.nextRefreshAt = now + REFRESH_MS;
        }
        else if (quota.state === 'ready') {
            this.quota = quota;
            // Anchor the next check to the snapshot's own check time and the
            // effective (possibly shortened) TTL so a reused cache entry does not
            // postpone the refresh by another full interval.
            this.nextRefreshAt = this.nextRefreshFor(quota, now);
        }
        else {
            this.nextRefreshAt = now + RETRY_MS;
        }
        this.evaluate(now);
        if (this.pause !== null) {
            // A failed/unavailable quota read retries sooner than the hourly steady
            // state; a ready snapshot is re-checked within the hour for early resets.
            this.nextPauseCheckAt = now + (quota.state === 'ready' && this.pause.resumeAt !== null ? MAX_CHECK_MS : RETRY_MS);
        }
        this.schedule();
    }
    schedule() {
        this.clearTimer();
        if (this.disposed || !this.config.enabled)
            return;
        const now = Date.now();
        let delay;
        if (this.pause !== null) {
            if (this.nextPauseCheckAt === 0)
                this.nextPauseCheckAt = now + MAX_CHECK_MS;
            const resumeDelay = this.pause.resumeAt === null
                ? RETRY_MS
                : Math.max(0, this.pause.resumeAt - now + 500);
            delay = Math.min(resumeDelay, Math.max(0, this.nextPauseCheckAt - now));
        }
        else {
            this.nextPauseCheckAt = 0;
            delay = this.nextRefreshAt === 0 ? 0 : Math.max(0, this.nextRefreshAt - now);
        }
        // Never rely only on the last reported reset time: it can move earlier
        // (reset cards, granted resets, plan changes), so re-check at least hourly.
        delay = Math.min(Math.max(delay, 250), MAX_CHECK_MS);
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.tick();
        }, delay);
        const handle = this.timer;
        handle.unref?.();
    }
    /**
     * Re-arm a short retry after a refresh was deferred while Codex calls were
     * in flight. The stream terminal handlers retry immediately when the last
     * call completes; this timer is a safety net that re-checks the due refresh
     * and lets reapStaleStreams reclaim a stream whose consumer abandoned its
     * iterator without settling it.
     */
    scheduleInFlightRetry() {
        this.clearTimer();
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.tick();
        }, IN_FLIGHT_RETRY_MS);
        const handle = this.timer;
        handle.unref?.();
    }
    /**
     * Force-settle in-flight streams that exceeded the max lifetime. A consumer
     * that abandons its iterator without calling return()/throw() and without
     * aborting would otherwise pin the in-flight count forever and defer every
     * TTL-driven refresh; the watchdog reclaims those streams so the guard stops
     * acting on a stale snapshot.
     */
    reapStaleStreams(now) {
        if (this.inFlight.length === 0)
            return;
        for (const entry of [...this.inFlight]) {
            if (now - entry.startedAt > IN_FLIGHT_MAX_MS)
                entry.settle();
        }
    }
    clearTimer() {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }
    async tick() {
        if (this.disposed)
            return;
        const now = Date.now();
        this.evaluate(now);
        this.reapStaleStreams(now);
        if (!this.config.enabled)
            return;
        const pause = this.pause;
        const pauseDue = pause !== null && (pause.resumeAt === null || pause.resumeAt <= now);
        const refreshDue = this.nextRefreshAt === 0 || this.nextRefreshAt <= now;
        if (pauseDue || refreshDue) {
            if (this.inFlightStreams > 0) {
                // Never read quota while a Codex call is still running: the result
                // cannot influence the call in flight. The terminal handler retries
                // when the last call completes; this safety net re-checks and lets
                // reapStaleStreams reclaim a stream whose consumer abandoned it.
                this.scheduleInFlightRetry();
                return;
            }
            await this.refresh();
        }
        else {
            this.schedule();
        }
    }
    async *cancelledStream(outcome) {
        yield {
            type: 'finish',
            reason: {
                kind: 'aborted',
                failure: {
                    code: 'ABORTED',
                    message: outcome === 'aborted'
                        ? '请求已中止'
                        : '已取消等待额度重置，稍后重新发送消息即可。',
                },
            },
        };
    }
    waitForOpen(signal, sessionId) {
        return new Promise((resolve) => {
            let finished = false;
            let waiter = null;
            const onAbort = () => { release('aborted'); };
            const release = (outcome) => {
                if (finished)
                    return;
                finished = true;
                if (waiter !== null)
                    this.waiters.delete(waiter);
                signal?.removeEventListener('abort', onAbort);
                resolve(outcome);
            };
            waiter = { sessionId, release };
            if (this.disposed || signal?.aborted === true || !this.paused()) {
                release('open');
                return;
            }
            this.waiters.add(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }
    wake(outcome) {
        const waiters = [...this.waiters];
        this.waiters.clear();
        for (const waiter of waiters) {
            try {
                waiter.release(outcome);
            }
            catch {
                // A releasing waiter must never break the state transition that woke it.
            }
        }
    }
}
