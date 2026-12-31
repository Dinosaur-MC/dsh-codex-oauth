import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { Context } from '@deepseek-ai/cordis';
import type { AttemptView, CodexQuota, CodexStatus, ResetRadar } from './wire.ts';
export type { AttemptPhase, AttemptView, CodexQuota, CodexStatus, GuardConfig, GuardReason, GuardView, NoticeView, PromptOptionView, PromptView, QuotaWindow, ResetEvent, ResetKind, ResetPrediction, ResetPredictionKind, ResetRadar, ResetSourceId, ResetSourceView, ResetStats, } from './wire.ts';
/**
 * The `codexAuth` Remote service.
 *
 * It mounts unconditionally and reports what it cannot do, rather than
 * declaring the seams as required dependencies. That is a boot-safety
 * decision, not a stylistic one: this package is composed into a profile's
 * `dsh.profile.bundles`, where an entry that never activates fails the whole
 * application boot rather than merely going quiet. A composition missing
 * `authorization` or `credentials` therefore has to produce a panel that says
 * so, and it does — `status().ready` is false and every action refuses.
 */
export declare class CodexAuthService extends TypertRemoteService {
    /**
     * The seams, filled in as the host mounts them.
     *
     * A readonly CONTAINER whose contents change, rather than a field that gets
     * reassigned, and deliberately not a `#private` field. Both are forced by how
     * Cordis hands a service to its caller: `ctx.get()` returns a traceable
     * PROXY, and a Remote call reaches the method through it. A `#private` member
     * is unreachable through a proxy — the brand check is on the proxy, not on
     * the target, so every method would throw "Cannot read private member" — and
     * a plain field assignment lands on the proxy rather than on the service.
     * Mutating the contents of a container read through the proxy is the shape
     * that works, and it is the shape the harness's own services use.
     */
    private readonly seams;
    /** The memoized route read. Container semantics, for the reason above. */
    private readonly route;
    private readonly usage;
    private readonly radar;
    /** Persisted opt-in switch; a container for the same proxy reason as `seams`. */
    private readonly resetSettings;
    private readonly guard;
    /** The one live attempt, if any. Container semantics, for the reason above. */
    private readonly state;
    /**
     * @param ctx - the owning context, which this Service registers itself in.
     */
    constructor(ctx: Context);
    /**
     * How Codex sign-in stands: the stored grant, the route, and the attempt.
     *
     * Every field is safe for a browser. The account id is masked here rather
     * than in the panel, so the full one has no path to the wire at all.
     */
    status(): Promise<CodexStatus>;
    /**
     * Begin the sign-in, or report the one already running.
     *
     * Returns as soon as the attempt is under way: the flow itself takes minutes
     * (a human has to finish it in a browser), so {@link status} is how a caller
     * follows it.
     */
    signIn(): Promise<AttemptView>;
    /**
     * Answer the question the flow is blocked on.
     * @param value - typed text, or the chosen option's id.
     * @returns the attempt as it stands after the answer.
     */
    answer(value: string): Promise<AttemptView>;
    /**
     * Withdraw the attempt.
     *
     * The human saying no is an outcome, not a fault, so this reports the
     * attempt rather than throwing.
     */
    cancel(): Promise<AttemptView>;
    /**
     * Forget the credential.
     *
     * The record is the whole of the local session — there is no second copy
     * anywhere, here or in the browser — so deleting it is the entire sign-out.
     */
    signOut(): Promise<CodexStatus>;
    /**
     * Read through the shared source with the guard's effective TTL. When the
     * Codex agent has been active near a threshold, that TTL is shorter than
     * the five-minute default; rate-limit/failure gates are unchanged.
     * @param options - force bypasses the TTL while keeping the rate gates.
     * @returns the latest snapshot.
     */
    private readQuota;
    /**
     * Fill the shared quota cache as early as possible, so the first composer
     * ring paints without waiting for an upstream round trip. Signed-out hosts
     * do not commit the prefetch (see QuotaReader); guard-enabled hosts keep
     * their refresh generation, and all TTL/single-flight/cooldown rules hold.
     */
    private warmQuota;
    quota(): Promise<CodexQuota>;
    /**
     * The shared host snapshot, or null when no quota read has completed yet.
     * Unlike quota() this never starts an upstream request; the UI uses it for
     * an instant first paint and refreshes only when there is no cache.
     */
    cachedQuota(): Promise<CodexQuota | null>;
    /**
     * Force a fresh quota read from the shared source. The source still enforces
     * its minimum manual-refresh interval and shared failure/rate-limit cooldowns.
     */
    refreshQuota(): Promise<CodexQuota>;
    /**
     * Persist and apply the quota-guard settings.
     * @param payload - JSON with `enabled`, `fiveHourThreshold` and `sevenDayThreshold`.
     * @returns the refreshed status including the live guard view.
     */
    setGuard(payload: string): Promise<CodexStatus>;
    /** Release waiting Codex requests now; the gate stays open until quota recovers. */
    resumeGuard(): Promise<CodexStatus>;
    /** Cancel Codex requests currently waiting at the quota gate. */
    cancelGuardWaiting(): Promise<CodexStatus>;
    /** Cancel only the Codex requests held for one Session. */
    cancelGuardWaitingForSession(sessionId: string): Promise<CodexStatus>;
    /**
     * Aggregated community reset history and next-reset predictions. While the
     * persisted switch is off this returns immediately without network I/O.
     */
    resetRadar(): Promise<ResetRadar>;
    /** Force a refresh of the reset radar; manual refreshes are capped at 10 RPM per endpoint. */
    refreshResetRadar(): Promise<ResetRadar>;
    /**
     * Persist and apply the reset-radar switch. Disabling aborts an in-flight
     * refresh and removes both the in-memory snapshot and the persisted 30-day
     * cache, so no further community requests are made until the user turns the
     * feature back on.
     * @param payload - JSON with `enabled`.
     * @returns the enabled radar (fresh when switched on) or the disabled snapshot.
     */
    setResetEnabled(payload: string): Promise<ResetRadar>;
    /** The wire view of the current attempt, defaulting to idle. */
    private attemptView;
}
