var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
/**
 * The sign-in surface for the `openai-codex` route.
 *
 * Everything this class does is translation. The protocol belongs to pi-ai,
 * the conversation belongs to `ctx.authorization`, the credential record
 * belongs to `ctx.credentials`, and the route belongs to `llm-pi-ai`. What is
 * missing upstream is a surface that calls `begin()` and renders what the flow
 * says, so that is the whole of what is here:
 *
 *   signIn()  → ctx.authorization.begin({ key, method, interaction })
 *   status()  → the seam's own bookkeeping + the stored grant + the route probe
 *   answer()  → the return value of the one prompt the flow is waiting on
 *   cancel()  → ctx.authorization.cancel(key)
 *   signOut() → ctx.credentials.deleteRecord(key)
 *   quota()   → read-only usage request with the existing OAuth grant
 *
 * Token writes and refresh remain exclusively with pi-ai. A quota lookup
 * cannot start a login, refresh a grant or change the inference route.
 *
 * @module dsh-codex-oauth/service
 */
import { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { FLOW_KEY, LOGIN_METHOD, grantFacts, maskAccountId } from "./flow.js";
import { loadGuardConfig, parseGuardConfig, QuotaGuard, saveGuardConfig } from "./guard.js";
import { QuotaReader } from "./quota.js";
import { clearResetCache } from "./reset-cache.js";
import { disabledResetRadar, ResetRadarReader } from "./reset-radar.js";
import { loadResetSettings, parseResetSettings, resetSettingsHome, saveResetSettings } from "./reset-settings.js";
import { RouteProbe } from "./route.js";
/** The Cordis service key, which is also the Remote wire namespace. */
const SERVICE_KEY = 'codexAuth';
/** One string member, with the empty string treated as absent. */
function textOf(value) {
    return typeof value === 'string' && value.length > 0 ? value : null;
}
/** Credential-shaped fields pi-ai may echo back inside an error message. */
const SECRET_JSON = /("(?:access_token|refresh_token|id_token|authorization_code|code_verifier|device_auth_id|user_code|api[_-]?key|token|secret|password|code)"\s*:\s*)"(?:\\.|[^"\\])*"/gi;
const SECRET_FORM = /\b(access_token|refresh_token|id_token|authorization_code|code_verifier|device_auth_id|user_code|api[_-]?key|token|secret|password|code)=([^&\s"']+)/gi;
const BEARER_VALUE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const JWT_VALUE = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
/**
 * Turn a caught error into a bounded message that is safe to show in the panel.
 *
 * pi-ai's Codex OAuth flow embeds upstream response bodies in some failures,
 * and a malformed token response can therefore contain an access or refresh
 * token. Those must not reach the browser or a session log, so
 * credential-shaped values are redacted and the result is truncated.
 * @param error - what the flow threw.
 * @returns a display-safe message.
 */
function safeErrorMessage(error) {
    let text = error instanceof Error ? error.message : String(error);
    text = text.replace(JWT_VALUE, '[redacted]');
    text = text.replace(SECRET_JSON, '$1"[redacted]"');
    text = text.replace(SECRET_FORM, '$1=[redacted]');
    text = text.replace(BEARER_VALUE, '$1[redacted]');
    text = text.replace(LONG_TOKEN, '[redacted]');
    return text.length > 280 ? `${text.slice(0, 280)}…` : text;
}
/** Wait for an attempt to settle, but never longer than `ms`. */
async function settleWithin(settled, ms) {
    let timer;
    try {
        await Promise.race([
            settled,
            new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
        ]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
    }
}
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
let CodexAuthService = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _status_decorators;
    let _signIn_decorators;
    let _answer_decorators;
    let _cancel_decorators;
    let _signOut_decorators;
    let _quota_decorators;
    let _cachedQuota_decorators;
    let _refreshQuota_decorators;
    let _setGuard_decorators;
    let _resumeGuard_decorators;
    let _cancelGuardWaiting_decorators;
    let _cancelGuardWaitingForSession_decorators;
    let _resetRadar_decorators;
    let _refreshResetRadar_decorators;
    let _setResetEnabled_decorators;
    return class CodexAuthService extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _status_decorators = [Remote];
            _signIn_decorators = [Remote];
            _answer_decorators = [Remote];
            _cancel_decorators = [Remote];
            _signOut_decorators = [Remote];
            _quota_decorators = [Remote];
            _cachedQuota_decorators = [Remote];
            _refreshQuota_decorators = [Remote];
            _setGuard_decorators = [Remote];
            _resumeGuard_decorators = [Remote];
            _cancelGuardWaiting_decorators = [Remote];
            _cancelGuardWaitingForSession_decorators = [Remote];
            _resetRadar_decorators = [Remote];
            _refreshResetRadar_decorators = [Remote];
            _setResetEnabled_decorators = [Remote];
            __esDecorate(this, null, _status_decorators, { kind: "method", name: "status", static: false, private: false, access: { has: obj => "status" in obj, get: obj => obj.status }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _signIn_decorators, { kind: "method", name: "signIn", static: false, private: false, access: { has: obj => "signIn" in obj, get: obj => obj.signIn }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _answer_decorators, { kind: "method", name: "answer", static: false, private: false, access: { has: obj => "answer" in obj, get: obj => obj.answer }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancel_decorators, { kind: "method", name: "cancel", static: false, private: false, access: { has: obj => "cancel" in obj, get: obj => obj.cancel }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _signOut_decorators, { kind: "method", name: "signOut", static: false, private: false, access: { has: obj => "signOut" in obj, get: obj => obj.signOut }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _quota_decorators, { kind: "method", name: "quota", static: false, private: false, access: { has: obj => "quota" in obj, get: obj => obj.quota }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cachedQuota_decorators, { kind: "method", name: "cachedQuota", static: false, private: false, access: { has: obj => "cachedQuota" in obj, get: obj => obj.cachedQuota }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _refreshQuota_decorators, { kind: "method", name: "refreshQuota", static: false, private: false, access: { has: obj => "refreshQuota" in obj, get: obj => obj.refreshQuota }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _setGuard_decorators, { kind: "method", name: "setGuard", static: false, private: false, access: { has: obj => "setGuard" in obj, get: obj => obj.setGuard }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _resumeGuard_decorators, { kind: "method", name: "resumeGuard", static: false, private: false, access: { has: obj => "resumeGuard" in obj, get: obj => obj.resumeGuard }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancelGuardWaiting_decorators, { kind: "method", name: "cancelGuardWaiting", static: false, private: false, access: { has: obj => "cancelGuardWaiting" in obj, get: obj => obj.cancelGuardWaiting }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancelGuardWaitingForSession_decorators, { kind: "method", name: "cancelGuardWaitingForSession", static: false, private: false, access: { has: obj => "cancelGuardWaitingForSession" in obj, get: obj => obj.cancelGuardWaitingForSession }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _resetRadar_decorators, { kind: "method", name: "resetRadar", static: false, private: false, access: { has: obj => "resetRadar" in obj, get: obj => obj.resetRadar }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _refreshResetRadar_decorators, { kind: "method", name: "refreshResetRadar", static: false, private: false, access: { has: obj => "refreshResetRadar" in obj, get: obj => obj.refreshResetRadar }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _setResetEnabled_decorators, { kind: "method", name: "setResetEnabled", static: false, private: false, access: { has: obj => "setResetEnabled" in obj, get: obj => obj.setResetEnabled }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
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
        seams = (__runInitializers(this, _instanceExtraInitializers), { authorization: undefined, credentials: undefined, settings: undefined });
        /** The memoized route read. Container semantics, for the reason above. */
        route;
        usage = new QuotaReader();
        radar = new ResetRadarReader({ cacheHome: resetSettingsHome() });
        /** Persisted opt-in switch; a container for the same proxy reason as `seams`. */
        resetSettings = { ...loadResetSettings() };
        guard;
        /** The one live attempt, if any. Container semantics, for the reason above. */
        state = { attempt: null };
        /**
         * @param ctx - the owning context, which this Service registers itself in.
         */
        constructor(ctx) {
            super(ctx, SERVICE_KEY);
            // A persisted cache belongs to the enabled feature; clear a stale one when off.
            if (!this.resetSettings.enabled)
                clearResetCache(resetSettingsHome());
            this.route = new RouteProbe(() => this.seams.settings);
            this.guard = new QuotaGuard(
            // The guard's forced reads (sign-in, config change, a failed request
            // against a healthy cache) must reach the source's force path, not just
            // its cache TTL.
            (options) => this.readQuota(options), loadGuardConfig());
            // Every committed read from the shared quota source is pushed to the
            // guard, so a UI/forced refresh updates the gate without another request.
            ctx.effect(() => this.usage.subscribe((quota) => {
                this.guard.observeQuota(quota);
            }), 'codex-oauth: quota updates');
            // Every seam arrives through a nested inject, so nothing here gates the
            // plugin's own activation. See the class note.
            ctx.inject(['authorization'], (scoped) => {
                this.seams.authorization = scoped.authorization;
            });
            ctx.inject(['credentials'], (scoped) => {
                this.seams.credentials = scoped.credentials;
                this.warmQuota();
            });
            ctx.inject(['settings'], (scoped) => {
                this.seams.settings = scoped.get('settings');
            });
            // A sign-in still waiting for its human must not outlive the plugin that
            // shows it: the pending question is withdrawn and the attempt cancelled
            // upstream, rather than left to time out against the device-code deadline.
            ctx.effect(() => () => {
                this.usage.invalidate();
                this.radar.invalidate();
                this.state.attempt?.prompt?.decline();
                this.state.attempt?.finish();
                this.state.attempt = null;
                this.seams.authorization?.cancel(FLOW_KEY);
            }, 'codex-oauth: withdraw a running sign-in');
            // Request-level gate: suspend Codex model calls while the quota guard is
            // paused, and observe terminal quota failures on the returned stream.
            ctx.effect(() => {
                const events = ctx;
                let disposeGate;
                if (typeof events.on === 'function') {
                    try {
                        disposeGate = events.on('llm/stream', (options, next) => this.guard.wrap(options, next), { global: true });
                    }
                    catch (error) {
                        console.warn('[dsh-codex-oauth] could not install the quota guard llm/stream gate', error);
                    }
                }
                else {
                    console.warn('[dsh-codex-oauth] ctx.on unavailable; quota guard llm/stream gate not installed');
                }
                return () => {
                    disposeGate?.();
                    this.guard.dispose();
                };
            }, 'codex-oauth: quota guard stream gate');
        }
        /**
         * How Codex sign-in stands: the stored grant, the route, and the attempt.
         *
         * Every field is safe for a browser. The account id is masked here rather
         * than in the panel, so the full one has no path to the wire at all.
         */
        async status() {
            const authorization = this.seams.authorization;
            const credentials = this.seams.credentials;
            const ready = authorization !== undefined && credentials !== undefined;
            let signedIn = false;
            let accountId = null;
            let planType = null;
            let expiresAt = null;
            if (credentials !== undefined) {
                try {
                    const facts = grantFacts(await credentials.readRecord(FLOW_KEY));
                    signedIn = facts.signedIn;
                    accountId = maskAccountId(facts.accountId);
                    planType = facts.planType;
                    expiresAt = facts.expiresAt;
                }
                catch {
                    // An unreadable store is "not signed in" for display purposes; the
                    // request path does its own read and reports its own error.
                }
            }
            const entry = authorization?.describe(FLOW_KEY);
            return {
                ready,
                signedIn,
                accountId,
                planType,
                expiresAt,
                routeConfigured: this.route.read(),
                flowAvailable: entry !== undefined,
                flowLabel: entry === undefined ? null : entry.label,
                attempt: this.attemptView(),
                guard: this.guard.view(),
                quota: this.usage.snapshot() ?? null,
            };
        }
        /**
         * Begin the sign-in, or report the one already running.
         *
         * Returns as soon as the attempt is under way: the flow itself takes minutes
         * (a human has to finish it in a browser), so {@link status} is how a caller
         * follows it.
         */
        async signIn() {
            const authorization = this.seams.authorization;
            if (authorization === undefined)
                throw new Error('Harness 的授权服务未就绪，无法发起登录');
            // One attempt per key is the seam's own rule, and a second `begin()` would
            // be refused with ALREADY_IN_FLIGHT. Reporting the live attempt is the
            // answer the caller actually wants, so the refusal never has to surface.
            if (this.state.attempt?.phase === 'running')
                return this.attemptView();
            let resolveSettled;
            const settled = new Promise((resolve) => { resolveSettled = resolve; });
            const attempt = {
                phase: 'running', notice: null, prompt: null, error: null,
                settled, finish: () => { resolveSettled(); },
            };
            this.state.attempt = attempt;
            const interaction = {
                notify: (notice) => {
                    // The seam's vocabulary: a device-code notice carries where to go and
                    // what to type there together, so the two can never drift apart.
                    attempt.notice = {
                        message: textOf(notice.message) ?? '',
                        url: textOf(notice.url),
                        code: textOf(notice.code),
                    };
                },
                prompt: (prompt) => new Promise((resolve, reject) => {
                    let settled = false;
                    let signal;
                    const onAbort = () => {
                        if (settled)
                            return;
                        settled = true;
                        detach();
                        withdraw();
                        // Not AuthorizationDeclinedError: a withdrawn prompt is a retired
                        // race branch, not the human declining the whole attempt.
                        reject(new Error('the authorization prompt was withdrawn'));
                    };
                    const withdraw = () => {
                        if (attempt.prompt === pending)
                            attempt.prompt = null;
                    };
                    const detach = () => {
                        if (signal !== undefined)
                            signal.removeEventListener('abort', onAbort);
                    };
                    const pending = {
                        view: promptView(prompt),
                        answer: (value) => {
                            if (settled)
                                return;
                            settled = true;
                            detach();
                            withdraw();
                            resolve(value);
                        },
                        decline: () => {
                            if (settled)
                                return;
                            settled = true;
                            detach();
                            withdraw();
                            reject(new AuthorizationDeclinedError('the user cancelled the sign-in'));
                        },
                    };
                    // A second question while one is open would strand the first, which is
                    // the seam's contract to prevent and this line's to survive.
                    attempt.prompt?.decline();
                    attempt.prompt = pending;
                    signal = prompt.signal;
                    if (signal !== undefined) {
                        if (signal.aborted)
                            onAbort();
                        else
                            signal.addEventListener('abort', onAbort, { once: true });
                    }
                }),
            };
            void authorization.begin({ key: FLOW_KEY, method: LOGIN_METHOD, interaction }).then((outcome) => {
                attempt.prompt?.decline();
                // The attempt is terminal now. Dropping the browser notice keeps a
                // finished sign-in from handing its stale authorize URL back to the
                // panel, which would reopen it on every settings visit.
                attempt.notice = null;
                attempt.phase = outcome.status === 'authorized' ? 'authorized' : 'cancelled';
                if (outcome.status === 'authorized') {
                    this.usage.invalidate();
                    this.warmQuota();
                }
                // A route the user has just added or removed is exactly the kind of
                // change that follows a sign-in, so the memo is dropped with it.
                this.route.invalidate();
                attempt.finish();
            }, (error) => {
                attempt.prompt?.decline();
                attempt.notice = null;
                attempt.phase = 'failed';
                attempt.error = safeErrorMessage(error);
                attempt.finish();
            });
            return this.attemptView();
        }
        /**
         * Answer the question the flow is blocked on.
         * @param value - typed text, or the chosen option's id.
         * @returns the attempt as it stands after the answer.
         */
        async answer(value) {
            const prompt = this.state.attempt?.prompt;
            if (prompt === null || prompt === undefined)
                throw new Error('当前没有等待回答的问题');
            prompt.answer(typeof value === 'string' ? value : '');
            return this.attemptView();
        }
        /**
         * Withdraw the attempt.
         *
         * The human saying no is an outcome, not a fault, so this reports the
         * attempt rather than throwing.
         */
        async cancel() {
            const attempt = this.state.attempt;
            if (attempt !== null && attempt.phase === 'running') {
                attempt.prompt?.decline();
                attempt.notice = null;
            }
            this.seams.authorization?.cancel(FLOW_KEY);
            // The terminal phase is the upstream outcome's to report. `cancel()` is a
            // no-op while a credential commit is in flight, and marking the attempt
            // cancelled here would lie until that commit lands (and would stop the
            // client's poll before it could see the real outcome).
            if (attempt !== null && attempt.phase === 'running')
                await settleWithin(attempt.settled, 500);
            return this.attemptView();
        }
        /**
         * Forget the credential.
         *
         * The record is the whole of the local session — there is no second copy
         * anywhere, here or in the browser — so deleting it is the entire sign-out.
         */
        async signOut() {
            const credentials = this.seams.credentials;
            if (credentials === undefined)
                throw new Error('Harness 的凭证服务未就绪，无法退出登录');
            this.state.attempt?.prompt?.decline();
            this.state.attempt?.finish();
            this.state.attempt = null;
            this.seams.authorization?.cancel(FLOW_KEY);
            await credentials.deleteRecord(FLOW_KEY);
            this.usage.invalidate();
            this.guard.onSignedOut();
            this.route.invalidate();
            return this.status();
        }
        /**
         * Read through the shared source with the guard's effective TTL. When the
         * Codex agent has been active near a threshold, that TTL is shorter than
         * the five-minute default; rate-limit/failure gates are unchanged.
         * @param options - force bypasses the TTL while keeping the rate gates.
         * @returns the latest snapshot.
         */
        readQuota(options = {}) {
            return this.usage.read(this.seams.credentials, {
                ...options,
                ttlMs: this.guard.quotaTtlMs(),
            });
        }
        /**
         * Fill the shared quota cache as early as possible, so the first composer
         * ring paints without waiting for an upstream round trip. Signed-out hosts
         * do not commit the prefetch (see QuotaReader); guard-enabled hosts keep
         * their refresh generation, and all TTL/single-flight/cooldown rules hold.
         */
        warmQuota() {
            if (this.seams.credentials === undefined)
                return;
            if (this.guard.getConfig().enabled) {
                void this.guard.refreshNow();
                return;
            }
            void this.readQuota({ prefetch: true }).catch(() => { });
        }
        async quota() {
            return this.readQuota();
        }
        /**
         * The shared host snapshot, or null when no quota read has completed yet.
         * Unlike quota() this never starts an upstream request; the UI uses it for
         * an instant first paint and refreshes only when there is no cache.
         */
        async cachedQuota() {
            return this.usage.snapshot() ?? null;
        }
        /**
         * Force a fresh quota read from the shared source. The source still enforces
         * its minimum manual-refresh interval and shared failure/rate-limit cooldowns.
         */
        async refreshQuota() {
            return this.readQuota({ force: true });
        }
        /**
         * Persist and apply the quota-guard settings.
         * @param payload - JSON with `enabled`, `fiveHourThreshold` and `sevenDayThreshold`.
         * @returns the refreshed status including the live guard view.
         */
        async setGuard(payload) {
            let parsed = null;
            try {
                const raw = JSON.parse(typeof payload === 'string' ? payload : '');
                parsed = parseGuardConfig(raw);
            }
            catch {
                parsed = null;
            }
            if (parsed === null)
                throw new Error('自动接续设置无效：需要布尔开关和 0–100 的阈值');
            try {
                saveGuardConfig(parsed);
            }
            catch (error) {
                console.warn('[dsh-codex-oauth] could not persist quota guard settings:', error instanceof Error ? error.message : String(error));
                throw new Error('自动接续设置保存失败，请检查 DSH 配置目录是否可写');
            }
            this.guard.configure(parsed);
            return this.status();
        }
        /** Release waiting Codex requests now; the gate stays open until quota recovers. */
        async resumeGuard() {
            this.guard.resumeNow();
            return this.status();
        }
        /** Cancel Codex requests currently waiting at the quota gate. */
        async cancelGuardWaiting() {
            this.guard.cancelWaiting();
            return this.status();
        }
        /** Cancel only the Codex requests held for one Session. */
        async cancelGuardWaitingForSession(sessionId) {
            if (typeof sessionId !== 'string' || sessionId.trim() === '')
                throw new Error('缺少会话标识');
            this.guard.cancelWaiting(sessionId);
            return this.status();
        }
        /**
         * Aggregated community reset history and next-reset predictions. While the
         * persisted switch is off this returns immediately without network I/O.
         */
        async resetRadar() {
            if (!this.resetSettings.enabled)
                return disabledResetRadar();
            return this.radar.read();
        }
        /** Force a refresh of the reset radar; manual refreshes are capped at 10 RPM per endpoint. */
        async refreshResetRadar() {
            if (!this.resetSettings.enabled)
                return disabledResetRadar();
            return this.radar.read({ force: true });
        }
        /**
         * Persist and apply the reset-radar switch. Disabling aborts an in-flight
         * refresh and removes both the in-memory snapshot and the persisted 30-day
         * cache, so no further community requests are made until the user turns the
         * feature back on.
         * @param payload - JSON with `enabled`.
         * @returns the enabled radar (fresh when switched on) or the disabled snapshot.
         */
        async setResetEnabled(payload) {
            let parsed = null;
            try {
                parsed = parseResetSettings(JSON.parse(typeof payload === 'string' ? payload : ''));
            }
            catch {
                parsed = null;
            }
            if (parsed === null)
                throw new Error('重置动态设置无效：需要布尔开关');
            try {
                saveResetSettings(parsed);
            }
            catch (error) {
                console.warn('[dsh-codex-oauth] could not persist reset radar settings:', error instanceof Error ? error.message : String(error));
                throw new Error('重置动态设置保存失败，请检查 DSH 配置目录是否可写');
            }
            const wasEnabled = this.resetSettings.enabled;
            this.resetSettings.enabled = parsed.enabled;
            if (!parsed.enabled) {
                this.radar.invalidate({ clearCache: true });
                return disabledResetRadar();
            }
            if (!wasEnabled)
                this.radar.invalidate();
            const snapshot = await this.radar.read({ force: true });
            // A concurrent disable may have landed while the read was in flight; do
            // not hand back an enabled-looking snapshot against the persisted switch.
            if (!this.resetSettings.enabled)
                return disabledResetRadar();
            return snapshot;
        }
        /** The wire view of the current attempt, defaulting to idle. */
        attemptView() {
            const attempt = this.state.attempt;
            if (attempt === null) {
                return { phase: 'idle', notice: null, prompt: null, error: null };
            }
            return {
                phase: attempt.phase,
                // A browser notice belongs to a live attempt only; anything terminal
                // must never carry an authorize URL the card would open again.
                notice: attempt.phase === 'running' ? attempt.notice : null,
                prompt: attempt.prompt === null ? null : attempt.prompt.view,
                error: attempt.error,
            };
        }
    };
})();
export { CodexAuthService };
/**
 * Narrow one seam prompt into the view a panel renders.
 *
 * An unrecognised `kind` becomes `text`: the seam's vocabulary is closed, so
 * the only way to reach the fallback is a version skew, and offering a text
 * field is a better answer to an unexpected question than rendering nothing.
 */
function promptView(prompt) {
    const kind = prompt.kind === 'select' || prompt.kind === 'secret' ? prompt.kind : 'text';
    const rawOptions = Array.isArray(prompt.options) ? prompt.options : null;
    return {
        kind,
        message: textOf(prompt.message) ?? '',
        placeholder: textOf(prompt.placeholder),
        options: rawOptions === null
            ? null
            : rawOptions.map((option) => ({
                id: textOf(option.id) ?? '',
                label: textOf(option.label) ?? '',
                description: textOf(option.description),
            })),
    };
}
