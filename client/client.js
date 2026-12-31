window.__ModuleLoader__.load({
	id: "dsh-codex-oauth",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		//#region \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		//#endregion
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives_client = require("@deepseek-ai/dsh-client-ui-primitives/client");
		_deepseek_ai_dsh_client_ui_primitives_client = __toESM(_deepseek_ai_dsh_client_ui_primitives_client, 1);
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/api.ts
		/** The Remote namespace, which is the host Service key. */
		const NAMESPACE = "codexAuth";
		/** The package name this contribution is attributed to in diagnostics. */
		const PACKAGE = "dsh-codex-oauth";
		/** The only parameter type this plugin sends: a string the human typed or chose. */
		const TEXT_SCHEMA = Object.freeze({ "~standard": Object.freeze({
			version: 1,
			vendor: "dsh-codex-oauth",
			validate: (value) => typeof value === "string" ? { value } : { issues: [{ message: "expected a string" }] }
		}) });
		/** The parameter codec for one endpoint's field, named the generated way. */
		function strictTextCodec(method, field) {
			return {
				mode: "strict",
				typeSymbol: `${PACKAGE}#${NAMESPACE}/${method}:${field}`,
				create: () => TEXT_SCHEMA
			};
		}
		/** The result codec every method here uses. See {@link SrcJsonCodec}. */
		const SRC_JSON_RESULT = Object.freeze({ mode: "src-json" });
		/**
		* Declare one unary method.
		* @param method - the host method name, and the endpoint's last segment.
		* @param parameters - its parameters, in signature order.
		* @returns the descriptor.
		*/
		function unary(method, parameters = []) {
			return {
				id: `${PACKAGE}#${NAMESPACE}/${method}`,
				service: NAMESPACE,
				namespace: NAMESPACE,
				method,
				invocation: { kind: "direct" },
				parameters: parameters.map((name) => ({
					name,
					wire: name,
					source: "json",
					codec: strictTextCodec(method, name)
				})),
				result: SRC_JSON_RESULT
			};
		}
		/** The methods the host Service exports, in declaration order. */
		const CONTRIBUTION = Object.freeze({
			package: PACKAGE,
			descriptors: [
				unary("status"),
				unary("signIn"),
				unary("answer", ["value"]),
				unary("cancel"),
				unary("signOut"),
				unary("quota"),
				unary("cachedQuota"),
				unary("refreshQuota"),
				unary("setGuard", ["payload"]),
				unary("resumeGuard"),
				unary("cancelGuardWaiting"),
				unary("cancelGuardWaitingForSession", ["sessionId"]),
				unary("resetRadar"),
				unary("refreshResetRadar"),
				unary("setResetEnabled", ["payload"])
			]
		});
		/**
		* Unwrap a Remote answer, or throw the host's own message.
		* @param response - what a method of {@link CodexApi} returned.
		* @returns the host's value.
		* @throws {Error} carrying the host's message when the call failed.
		*/
		function unwrap(response) {
			if (response.ok) return response.value;
			const message = response.error?.message;
			throw new Error(typeof message === "string" && message.length > 0 ? message : "与 Harness 主进程通信失败");
		}
		//#endregion
		//#region src/client/quotaStore.ts
		const REFRESH_MS = 3e5;
		const COLOR_KEY = "dsh-codex-oauth.quotaColors";
		const errors = {
			signedOut: "quotaSignedOut",
			expired: "quotaExpired",
			limited: "quotaLimited",
			unavailable: "quotaUnavailable"
		};
		function readColors() {
			try {
				return window.localStorage.getItem(COLOR_KEY) === "1";
			} catch {
				return false;
			}
		}
		/**
		* One request and one refresh timer for the settings page and all visible rings.
		* @param read - automatic reads from the host's shared source.
		* @param readFresh - explicit user refreshes (forced on the host).
		* @param readCache - the host's cached snapshot, or null/undefined when there is
		*   no cache or the host predates the cache endpoint.
		*/
		function createQuotaStore(read, readFresh = read, readCache) {
			const listeners = /* @__PURE__ */ new Set();
			let snapshot = { busy: false };
			let colors = readColors();
			let unsaved = false;
			let view = {
				...snapshot,
				colors,
				unsaved
			};
			let timer;
			let inFlight = false;
			let queuedForce = false;
			let readyObservedAt = 0;
			function publish(next) {
				snapshot = next;
				view = {
					...snapshot,
					colors,
					unsaved
				};
				listeners.forEach((notify) => notify());
			}
			function setColors(enabled) {
				colors = enabled;
				unsaved = false;
				try {
					window.localStorage.setItem(COLOR_KEY, enabled ? "1" : "0");
				} catch {
					unsaved = true;
				}
				publish(snapshot);
			}
			function schedule(quota) {
				clearTimeout(timer);
				const now = Date.now();
				let delay = REFRESH_MS;
				if (quota.state === "ready") {
					const age = Math.max(0, now - quota.checkedAt);
					delay = Math.min(delay, Math.max(0, REFRESH_MS - age));
					for (const { resetsAt } of quota.windows) if (resetsAt !== null && resetsAt > now) delay = Math.min(delay, resetsAt - now + 500);
				}
				timer = setTimeout(() => {
					refresh();
				}, Math.max(500, delay));
			}
			async function refresh(force = false) {
				if (!listeners.size) return;
				if (inFlight) {
					if (force) queuedForce = true;
					return;
				}
				if (force && queuedForce) queuedForce = false;
				inFlight = true;
				clearTimeout(timer);
				const loading = force || snapshot.quota === void 0;
				const pending = {
					quota: snapshot.quota,
					busy: loading
				};
				publish(pending);
				let quota;
				try {
					quota = await (force ? readFresh() : read()).catch(() => ({ state: "unavailable" }));
				} finally {
					inFlight = false;
				}
				if (snapshot !== pending || !listeners.size) {
					queuedForce = false;
					return;
				}
				if (quota.state === "ready") readyObservedAt = Date.now();
				schedule(quota);
				publish({
					quota,
					busy: false
				});
				if (queuedForce && listeners.size) {
					queuedForce = false;
					refresh(true);
				}
			}
			/** Whether an incoming snapshot should replace the one already displayed. */
			function isNewer(candidate, current) {
				if (current === void 0) return true;
				if (candidate.state === "ready" && current.state === "ready") return candidate.checkedAt > current.checkedAt;
				return true;
			}
			async function start() {
				if (readCache) {
					let cached;
					try {
						cached = await readCache();
					} catch {
						cached = void 0;
					}
					if (!listeners.size) return;
					if (cached !== null && cached !== void 0) {
						const current = snapshot.quota;
						const chosen = current !== void 0 && !isNewer(cached, current) ? current : cached;
						if (chosen.state === "ready") readyObservedAt = Date.now();
						schedule(chosen);
						publish({
							quota: chosen,
							busy: false
						});
						return;
					}
				}
				if (!listeners.size) return;
				if (snapshot.quota !== void 0) {
					refresh();
					return;
				}
				await refresh();
			}
			function wake() {
				if (!listeners.size || snapshot.busy) return;
				if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
				refresh();
			}
			function subscribe(notify) {
				listeners.add(notify);
				if (listeners.size === 1) {
					if (typeof window !== "undefined") window.addEventListener("focus", wake);
					if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);
					start();
				}
				return () => {
					listeners.delete(notify);
					if (!listeners.size) {
						if (typeof window !== "undefined") window.removeEventListener("focus", wake);
						if (typeof document !== "undefined") document.removeEventListener("visibilitychange", wake);
						clearTimeout(timer);
						publish({
							quota: snapshot.quota,
							busy: false
						});
					}
				};
			}
			/**
			* Adopt a newer snapshot carried by a status poll; never starts a request.
			* @param quota - snapshot carried by the status reply.
			* @param requestedAt - when that status request started; a non-ready reply
			*   older than the last locally observed ready snapshot is ignored.
			*/
			function sync(quota, requestedAt = Date.now()) {
				if (quota === null || quota === void 0 || snapshot.busy) return;
				const current = snapshot.quota;
				if (quota.state !== "ready" && current?.state === "ready" && readyObservedAt > requestedAt) return;
				if (current !== void 0 && current.state === quota.state) {
					if (current.state !== "ready" || quota.state !== "ready" || quota.checkedAt <= current.checkedAt) return;
				}
				if (quota.state === "ready") readyObservedAt = Date.now();
				if (listeners.size) schedule(quota);
				publish({
					quota,
					busy: false
				});
			}
			function authChanged(signedIn) {
				clearTimeout(timer);
				readyObservedAt = 0;
				queuedForce = false;
				if (!signedIn) {
					publish({
						quota: { state: "signedOut" },
						busy: false
					});
					return;
				}
				publish({ busy: false });
				refresh();
			}
			return {
				subscribe,
				getSnapshot: () => view,
				refresh,
				sync,
				authChanged,
				setColors
			};
		}
		function useQuota(store) {
			const { quota, busy, colors, unsaved } = (0, react.useSyncExternalStore)(store.subscribe, store.getSnapshot);
			return {
				ready: quota?.state === "ready" ? quota : null,
				error: quota && quota.state !== "ready" ? errors[quota.state] : null,
				busy: busy || !quota,
				colors,
				unsaved,
				setColors: store.setColors,
				refresh: () => store.refresh(true)
			};
		}
		//#endregion
		//#region src/client/modelDirectory.ts
		/** Resolve the official picker's per-session directory store, when available. */
		function directoryStore(getModelDirectories, sessionId) {
			if (getModelDirectories === void 0 || sessionId === "") return void 0;
			try {
				return getModelDirectories()?.directoryFor(sessionId)?.store;
			} catch {
				return;
			}
		}
		/**
		* Whether this session's effective model is openai-codex. The picker directory
		* carries the catalog default and optimistic switch; the session projection is
		* the fallback while the directory is absent or still loading.
		*/
		function useIsCodexSession({ sessionId, useProjection, getModelDirectories }) {
			const projected = useProjection?.("modelSelection", (value) => value?.next?.provider === "openai-codex") ?? false;
			const store = directoryStore(getModelDirectories, sessionId ?? "");
			const subscribe = (0, react.useCallback)((listener) => store?.subscribe(listener) ?? (() => {}), [store]);
			const read = (0, react.useCallback)(() => store?.getSnapshot(), [store]);
			const selection = (0, react.useSyncExternalStore)(subscribe, read, read);
			const chosen = selection?.pending ?? selection?.current ?? null;
			return chosen !== null ? chosen.provider === "openai-codex" : projected;
		}
		//#endregion
		//#region \0codex-css:src/client/CodexQuotaButton.module.css.mjs
		const css$4 = ".QuZLvW_trigger,.QuZLvW_refresh{height:28px;color:var(--dsw-alias-label-secondary);font:inherit;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;background:0 0;border:0;border-radius:8px;align-items:center;gap:5px;padding:0 6px;font-size:12px;display:inline-flex}.QuZLvW_trigger:hover,.QuZLvW_trigger[aria-expanded=true],.QuZLvW_refresh:hover{background:var(--dsw-alias-bg-layer-2)}.QuZLvW_refresh:hover{color:var(--dsw-alias-label-primary)}.QuZLvW_trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}.QuZLvW_refresh:focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}.QuZLvW_refresh{color:var(--dsw-alias-brand-primary)}.QuZLvW_refresh[aria-disabled=true]{cursor:progress;color:var(--dsw-alias-label-secondary)}.QuZLvW_trigger,.QuZLvW_window{--quota-color:var(--dsw-alias-label-primary)}.QuZLvW_trigger[data-tone=high],.QuZLvW_window[data-tone=high]{--quota-color:var(--dsw-alias-state-success-primary)}.QuZLvW_trigger[data-tone=medium],.QuZLvW_window[data-tone=medium]{--quota-color:var(--dsw-alias-state-warn-primary)}.QuZLvW_trigger[data-tone=low],.QuZLvW_window[data-tone=low]{--quota-color:var(--dsw-alias-state-error-primary)}.QuZLvW_window strong{color:var(--quota-color)}.QuZLvW_trigger[data-tone]>svg>circle{stroke:var(--quota-color)!important}.QuZLvW_trigger[data-tone]>span{color:var(--quota-color)!important;-webkit-text-fill-color:var(--quota-color)!important}.QuZLvW_panel{z-index:1000;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);width:min(264px,100vw - 16px);max-height:calc(100vh - 16px);box-shadow:0 6px 20px var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;border-radius:14px;outline:none;gap:12px;padding:12px 16px 14px;font-size:13px;line-height:1.5;display:grid;position:fixed;overflow:auto}.QuZLvW_row{justify-content:space-between;align-items:center;gap:8px;display:flex}.QuZLvW_window{gap:5px;display:grid}.QuZLvW_track{background:var(--dsw-alias-border-l1);border-radius:5px;overflow:hidden}.QuZLvW_track>div{background:var(--quota-color);height:5px}.QuZLvW_note{color:var(--dsw-alias-label-secondary);font-size:12px}.QuZLvW_note progress{width:100%;accent-color:var(--dsw-alias-brand-primary)}";
		const tagId$4 = "dsh-codex-oauth/CodexQuotaButton.module.css";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$4) + "]");
			const tag = existing ?? document.createElement("style");
			if (tag.textContent !== css$4) tag.textContent = css$4;
			if (!existing) {
				tag.dataset.plugin = "dsh-codex-oauth";
				tag.dataset.pluginCss = tagId$4;
				document.head.appendChild(tag);
			}
		}
		var CodexQuotaButton_module_css_default = {
			"note": "QuZLvW_note",
			"panel": "QuZLvW_panel",
			"refresh": "QuZLvW_refresh",
			"row": "QuZLvW_row",
			"track": "QuZLvW_track",
			"trigger": "QuZLvW_trigger",
			"window": "QuZLvW_window"
		};
		//#endregion
		//#region src/client/CodexQuotaButton.tsx
		/**
		* `next` accounts for a change that has not yet produced a model request, but
		* a fresh session has no `next` at all: the picker's effective model is the
		* catalog default, and an in-flight switch is optimistic in the directory.
		* Read the picker's directory first and keep the projection as the fallback.
		*/
		function CodexQuotaButton({ sessionId, useProjection, useDocumentPortal, getModelDirectories, ...props }) {
			const codex = useIsCodexSession({
				sessionId,
				useProjection,
				getModelDirectories
			});
			const DocumentPortal = useDocumentPortal?.();
			return codex && DocumentPortal ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Quota, {
				...props,
				Portal: DocumentPortal
			}, sessionId) : null;
		}
		function windowLabel(window, t) {
			const seconds = window.durationSeconds;
			if (!seconds) return t(window.kind);
			for (const [size, unit] of [
				[86400, "day"],
				[3600, "hour"],
				[60, "minute"]
			]) if (seconds % size === 0) return `${seconds / size}${t(unit)}`;
			return `${seconds}${t("second")}`;
		}
		function countdown(at, now, t) {
			if (at === null) return t("noReset");
			const seconds = Math.ceil((at - now) / 1e3);
			if (seconds <= 0) return t("resetDue");
			const days = Math.floor(seconds / 86400);
			const clock = [
				Math.floor(seconds / 3600) % 24,
				Math.floor(seconds / 60) % 60,
				seconds % 60
			].map((part) => String(part).padStart(2, "0")).join(":");
			return `${t("resetsIn")} ${days ? `${days}${t("day")} ` : ""}${clock}`;
		}
		function quotaTone(remaining, colors) {
			if (!colors || remaining === null) return "neutral";
			return remaining <= 20 ? "low" : remaining <= 50 ? "medium" : "high";
		}
		function QuotaWindows({ windows, t, colors }) {
			const [now, setNow] = (0, react.useState)(Date.now);
			(0, react.useEffect)(() => {
				const timer = setInterval(() => setNow(Date.now()), 1e3);
				return () => clearInterval(timer);
			}, []);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: windows.map((w) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexQuotaButton_module_css_default.window,
				"data-tone": quotaTone(w.remaining, colors),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexQuotaButton_module_css_default.row,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: windowLabel(w, t) }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("strong", { children: [
							t("remaining"),
							" ",
							w.remaining,
							"%"
						] })]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexQuotaButton_module_css_default.track,
						"aria-hidden": "true",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { style: { width: `${w.remaining}%` } })
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexQuotaButton_module_css_default.note,
						children: countdown(w.resetsAt, now, t)
					})
				]
			}, w.kind)) });
		}
		function Quota(props) {
			const { t, Portal } = props;
			const { ready, error, busy, refresh, colors } = useQuota(props.store);
			const [open, setOpen] = (0, react.useState)(false);
			const trigger = (0, react.useRef)(null);
			const [card, setCard] = (0, react.useState)(null);
			const displayed = ready?.windows.find((w) => w.durationSeconds === 18e3) ?? ready?.windows.reduce((a, b) => a.remaining <= b.remaining ? a : b);
			const left = displayed?.remaining ?? null;
			const label = left !== null ? `${left}%` : busy ? "…" : "—";
			const status = busy ? t("refreshing") : error ? t(error) : "";
			const detail = displayed ? `${windowLabel(displayed, t)} ${label}` : status;
			const title = `${t("quota")} · ${detail}`;
			(0, react.useLayoutEffect)(() => {
				const button = trigger.current;
				if (!open || !button || !card) return;
				const doc = button.ownerDocument;
				const win = doc.defaultView;
				const position = () => {
					const rect = button.getBoundingClientRect();
					const x = rect.left + (rect.width - card.offsetWidth) / 2;
					const y = rect.top - card.offsetHeight - 8;
					card.style.left = `${Math.max(8, Math.min(x, win.innerWidth - card.offsetWidth - 8))}px`;
					card.style.top = `${Math.max(8, y >= 8 ? y : Math.min(rect.bottom + 8, win.innerHeight - card.offsetHeight - 8))}px`;
				};
				const dismiss = (event) => {
					if (!event.composedPath().includes(button) && !event.composedPath().includes(card)) setOpen(false);
				};
				position();
				card.focus({ preventScroll: true });
				const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
				observer?.observe(card);
				win.addEventListener("resize", position);
				doc.addEventListener("scroll", position, true);
				doc.addEventListener("pointerdown", dismiss, true);
				doc.addEventListener("focusin", dismiss, true);
				return () => {
					observer?.disconnect();
					win.removeEventListener("resize", position);
					doc.removeEventListener("scroll", position, true);
					doc.removeEventListener("pointerdown", dismiss, true);
					doc.removeEventListener("focusin", dismiss, true);
				};
			}, [open, card]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				ref: trigger,
				className: CodexQuotaButton_module_css_default.trigger,
				"data-tone": quotaTone(left, colors),
				title,
				"aria-label": title,
				"aria-expanded": open,
				"aria-haspopup": "dialog",
				onClick: () => setOpen(!open),
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
					width: "15",
					height: "15",
					viewBox: "0 0 16 16",
					fill: "none",
					strokeWidth: "2",
					"aria-hidden": "true",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "8",
						cy: "8",
						r: "6",
						opacity: ".22"
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "8",
						cy: "8",
						r: "6",
						pathLength: "100",
						strokeDasharray: `${left ?? 0} 100`,
						transform: "rotate(-90 8 8)"
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label })]
			}), open && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Portal, {
				onKeyDownCapture: (event) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					setOpen(false);
					trigger.current?.focus();
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					ref: setCard,
					className: CodexQuotaButton_module_css_default.panel,
					role: "dialog",
					"aria-label": t("quota"),
					tabIndex: -1,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: CodexQuotaButton_module_css_default.row,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("quota") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								className: CodexQuotaButton_module_css_default.refresh,
								type: "button",
								"aria-disabled": busy,
								onClick: busy ? void 0 : refresh,
								children: t(busy ? "refreshing" : "refresh")
							})]
						}),
						ready && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuotaWindows, {
							windows: ready.windows,
							t,
							colors
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: CodexQuotaButton_module_css_default.note,
							role: "status",
							children: busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("progress", { "aria-label": t("refreshing") }) : ready ? `${t("refreshed")} ${new Date(ready.checkedAt).toLocaleTimeString()}` : status
						})
					]
				})
			})] });
		}
		//#endregion
		//#region src/client/resetStore.ts
		/**
		* Shared client store for the reset forecast card and the new-forecast toast.
		* One poll feeds both surfaces. A compact hash of the active predictions is
		* remembered locally; the first successful read only sets the baseline, so a
		* fresh install never alerts on an already-known prediction.
		*
		* @module dsh-codex-oauth/client/resetStore
		*/
		const POLL_MS$1 = 3e4;
		const BACKGROUND_SETTLE_MS = 1500;
		const RETRY_BASE_MS = 5e3;
		const RETRY_MAX_MS = 6e4;
		const NOTIFY_KEY = "dsh-codex-oauth.resetNotify";
		const SEEN_KEY = "dsh-codex-oauth.resetForecastSeen";
		function readNotifications() {
			try {
				return window.localStorage.getItem(NOTIFY_KEY) !== "0";
			} catch {
				return true;
			}
		}
		function messageOf$1(error) {
			return error instanceof Error && error.message !== "" ? error.message : "reset radar unavailable";
		}
		/**
		* Create the shared reset store.
		* @param read - automatic reads (the host serves these from its cache).
		* @param readFresh - explicit refreshes (forced on the host, still rate-limited).
		*/
		function createResetStore(read, readFresh = read, writeEnabled = async () => {
			throw new Error("reset radar settings unavailable");
		}) {
			const listeners = /* @__PURE__ */ new Set();
			let snapshot = {
				radar: null,
				busy: false,
				toggling: false,
				error: null,
				notifications: readNotifications(),
				notice: null
			};
			let timer;
			let inFlight = false;
			let queuedForce = false;
			let generation = 0;
			let noticeSequence = 0;
			let retryFailures = 0;
			let seen;
			function publish(next) {
				snapshot = next;
				for (const notify of [...listeners]) try {
					notify();
				} catch {}
			}
			function loadSeen() {
				if (seen === void 0) try {
					seen = window.localStorage.getItem(SEEN_KEY);
				} catch {
					seen = null;
				}
				return seen;
			}
			function storeSeen(signature) {
				seen = signature;
				try {
					window.localStorage.setItem(SEEN_KEY, signature);
				} catch {}
			}
			function considerForecast(radar) {
				if (!radar.enabled) return null;
				const signature = radar.forecastSignature;
				const previous = loadSeen();
				if (signature === "") {
					if (previous !== "") storeSeen("");
					return null;
				}
				if (previous === null) {
					storeSeen(signature);
					return null;
				}
				if (previous === signature) return null;
				storeSeen(signature);
				if (!snapshot.notifications) return null;
				const prediction = radar.predictions[0];
				if (prediction === void 0) return null;
				noticeSequence += 1;
				return {
					sequence: noticeSequence,
					prediction,
					radar
				};
			}
			function schedule() {
				clearTimeout(timer);
				timer = void 0;
				if (!listeners.size) return;
				if (snapshot.radar === null) {
					const delay = snapshot.error === null ? POLL_MS$1 : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(retryFailures, 4));
					timer = setTimeout(() => {
						refresh();
					}, delay);
					return;
				}
				if (snapshot.radar.enabled !== true) return;
				const delay = snapshot.radar.refreshing === true ? BACKGROUND_SETTLE_MS : POLL_MS$1;
				timer = setTimeout(() => {
					refresh();
				}, delay);
			}
			async function refresh(force = false) {
				if (!listeners.size) return;
				if (snapshot.radar !== null && !snapshot.radar.enabled) return;
				if (inFlight) {
					if (force) queuedForce = true;
					return;
				}
				inFlight = true;
				const token = generation;
				clearTimeout(timer);
				const loading = force || snapshot.radar === null;
				if (loading || snapshot.error !== null) publish({
					...snapshot,
					busy: loading,
					error: null
				});
				let radar = null;
				let error = null;
				try {
					radar = await (force ? readFresh() : read());
				} catch (caught) {
					error = messageOf$1(caught);
				} finally {
					inFlight = false;
				}
				if (!listeners.size || token !== generation) {
					queuedForce = false;
					return;
				}
				if (radar === null) {
					queuedForce = false;
					retryFailures = Math.min(retryFailures + 1, 5);
					publish({
						...snapshot,
						busy: false,
						error
					});
					schedule();
					return;
				}
				retryFailures = 0;
				let notice = null;
				if (!radar.enabled) notice = null;
				else if (snapshot.radar !== null && !snapshot.radar.enabled) {
					storeSeen(radar.forecastSignature);
					notice = null;
				} else notice = considerForecast(radar);
				publish({
					...snapshot,
					radar,
					busy: false,
					error: null,
					notice: radar.enabled ? notice ?? snapshot.notice : null
				});
				schedule();
				if (queuedForce) {
					queuedForce = false;
					refresh(true);
				}
			}
			function wake() {
				if (!listeners.size || inFlight) return;
				if (snapshot.radar !== null && !snapshot.radar.enabled) return;
				if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
				refresh();
			}
			function subscribe(notify) {
				listeners.add(notify);
				if (listeners.size === 1) {
					if (typeof window !== "undefined") window.addEventListener("focus", wake);
					if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);
					refresh();
				}
				return () => {
					listeners.delete(notify);
					if (listeners.size === 0) {
						if (typeof window !== "undefined") window.removeEventListener("focus", wake);
						if (typeof document !== "undefined") document.removeEventListener("visibilitychange", wake);
						clearTimeout(timer);
						timer = void 0;
					}
				};
			}
			async function setEnabled(enabled) {
				if (!listeners.size) return;
				const token = ++generation;
				clearTimeout(timer);
				timer = void 0;
				queuedForce = false;
				publish({
					...snapshot,
					toggling: true,
					error: null
				});
				let radar = null;
				let error = null;
				try {
					radar = await writeEnabled(enabled);
				} catch (caught) {
					error = messageOf$1(caught);
				}
				if (!listeners.size || token !== generation) return;
				if (radar === null) {
					publish({
						...snapshot,
						toggling: false,
						error
					});
					schedule();
					return;
				}
				retryFailures = 0;
				if (radar.enabled) storeSeen(radar.forecastSignature);
				publish({
					...snapshot,
					radar,
					busy: false,
					toggling: false,
					error,
					notice: null
				});
				schedule();
			}
			function setNotifications(enabled) {
				try {
					window.localStorage.setItem(NOTIFY_KEY, enabled ? "1" : "0");
				} catch {}
				publish({
					...snapshot,
					notifications: enabled,
					notice: enabled ? snapshot.notice : null
				});
			}
			function dismissNotice() {
				if (snapshot.notice === null) return;
				publish({
					...snapshot,
					notice: null
				});
			}
			return {
				subscribe,
				getSnapshot: () => snapshot,
				refresh,
				setEnabled,
				setNotifications,
				dismissNotice
			};
		}
		function useReset(store) {
			const { radar, busy, toggling, error, notifications, notice } = (0, react.useSyncExternalStore)(store.subscribe, store.getSnapshot);
			return {
				radar,
				busy,
				toggling,
				error,
				notifications,
				notice,
				refresh: () => store.refresh(true),
				setEnabled: store.setEnabled,
				setNotifications: store.setNotifications,
				dismissNotice: store.dismissNotice
			};
		}
		//#endregion
		//#region src/client/resetFormat.ts
		function pad(value) {
			return String(value).padStart(2, "0");
		}
		/** Date only, in a language-neutral local format (YYYY-MM-DD). */
		function formatDate(ms) {
			const date = new Date(ms);
			return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
		}
		/** Local date and time (YYYY-MM-DD HH:mm), independent of browser locale. */
		function formatWhen(ms) {
			const date = new Date(ms);
			return `${formatDate(ms)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
		}
		function sourceLabel(id) {
			return id === "tibo" ? "TIBO" : id === "codex-resets" ? "Codex Resets" : "AI Reset Alert";
		}
		function predictionBadge(kind, t) {
			return t(kind === "scheduled" ? "resetKindScheduled" : kind === "watch" ? "resetKindWatch" : "resetKindExpected");
		}
		/** Localized time sentence for one prediction; never invents a time. */
		function predictionTiming(prediction, t) {
			if (prediction.scheduledFor !== null) return `${t(prediction.source === "airesetalert" ? "resetExpectedBefore" : "resetReferenceDeadline")} ${formatWhen(prediction.scheduledFor)}`;
			if (prediction.windowStart !== null && prediction.windowEnd !== null && prediction.windowEnd > prediction.windowStart) return `${t("resetWindow")} ${formatWhen(prediction.windowStart)} – ${formatWhen(prediction.windowEnd)}`;
			if (prediction.windowEnd !== null) return `${t("resetExpectedBy")} ${formatWhen(prediction.windowEnd)}`;
			if (prediction.windowStart !== null) return `${t("resetExpectedAfter")} ${formatWhen(prediction.windowStart)}`;
			return t("resetTimeUnknown");
		}
		function confidenceLabel(confidence, t) {
			if (confidence === null) return null;
			const normalized = confidence.toLowerCase();
			if (normalized === "low") return t("resetConfidenceLow");
			if (normalized === "medium") return t("resetConfidenceMedium");
			if (normalized === "high") return t("resetConfidenceHigh");
			return null;
		}
		function toastText(prediction, t) {
			return `${t("resetToastPrefix")} · ${predictionBadge(prediction.kind, t)} · ${predictionTiming(prediction, t)}`;
		}
		//#endregion
		//#region \0codex-css:src/client/ResetForecastCard.module.css.mjs
		const css$3 = ".l2C8TW_card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);min-width:0;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;gap:12px;padding:16px 18px;font-size:13px;line-height:1.5;display:grid}.l2C8TW_head{justify-content:space-between;align-items:flex-start;gap:16px;min-width:0;display:flex}.l2C8TW_heading{gap:4px;min-width:0;display:grid}.l2C8TW_titleLine{align-items:center;gap:8px;min-width:0;display:flex}.l2C8TW_titleLine strong{letter-spacing:.01em;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:600;line-height:22px}.l2C8TW_mark{background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));width:24px;height:24px;color:var(--dsw-alias-brand-primary);border-radius:8px;flex:none;place-items:center;font-size:16px;line-height:1;display:grid}.l2C8TW_subtitle{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.l2C8TW_head>button{flex:none;margin-top:1px}.l2C8TW_hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.l2C8TW_notice{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}.l2C8TW_errorRow{justify-content:space-between;align-items:center;gap:10px;min-width:0;display:flex}.l2C8TW_errorRow>button{flex:none}.l2C8TW_error{color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;font-size:12px;line-height:18px}.l2C8TW_empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-secondary);padding:12px 14px}.l2C8TW_toolbar{border-top:1px solid var(--dsw-alias-border-l1);justify-content:space-between;align-items:center;gap:8px;min-width:0;padding-top:10px;display:flex}.l2C8TW_updated{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.l2C8TW_hero{border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2,transparent);gap:8px;min-width:0;padding:14px 16px 12px;display:grid}.l2C8TW_heroTop{flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 10px;display:flex}.l2C8TW_eyebrow{color:var(--dsw-alias-label-tertiary);letter-spacing:.08em;text-transform:uppercase;font-size:11px;font-weight:600;line-height:18px}.l2C8TW_badge{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);white-space:nowrap;border-radius:999px;align-items:center;padding:0 8px;font-size:11px;font-weight:500;line-height:20px;display:inline-flex}.l2C8TW_badgeScheduled{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}.l2C8TW_badgeWatch{color:var(--dsw-alias-state-warn-label)}.l2C8TW_badgeExpected{color:var(--dsw-alias-label-secondary)}.l2C8TW_heroTime{letter-spacing:-.01em;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;font-size:19px;font-weight:650;line-height:1.35}.l2C8TW_quote{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;margin:0;font-size:13px;line-height:1.55}.l2C8TW_originalText{color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;margin:0;font-size:12px;line-height:1.45}.l2C8TW_heroFooter{border-top:1px dashed var(--dsw-alias-border-l1);flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 10px;padding-top:6px;display:flex}.l2C8TW_predictionMeta{flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0;display:flex}.l2C8TW_sourceName{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}.l2C8TW_metaText{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px}.l2C8TW_originalLink{color:var(--dsw-alias-brand-primary);white-space:nowrap;font-size:12px;line-height:18px;text-decoration:none}.l2C8TW_originalLink:hover{text-decoration:underline}.l2C8TW_secondary{min-width:0;display:grid}.l2C8TW_secondary>.l2C8TW_sectionLabel{padding-bottom:6px}.l2C8TW_secondaryItem{border-top:1px solid var(--dsw-alias-border-l1);gap:4px;min-width:0;padding:10px 0;display:grid}.l2C8TW_secondaryHead{justify-content:space-between;align-items:center;gap:10px;min-width:0;display:flex}.l2C8TW_secondaryTiming{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;font-size:13px;font-weight:600;line-height:1.4}.l2C8TW_secondaryText{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;margin:0;font-size:12px;line-height:1.5}.l2C8TW_section{border-top:1px solid var(--dsw-alias-border-l1);gap:8px;min-width:0;padding-top:12px;display:grid}.l2C8TW_sectionHead{flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:4px 8px;display:flex}.l2C8TW_sectionLabel{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px}.l2C8TW_count{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.l2C8TW_statsLine{color:var(--dsw-alias-label-tertiary);flex-wrap:wrap;gap:4px 14px;font-size:11px;line-height:18px;display:flex}.l2C8TW_historyTable{border-collapse:collapse;table-layout:fixed;width:100%;font-size:12px}.l2C8TW_historyTable th{border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);text-align:left;padding:0 8px 6px 0;font-size:11px;font-weight:500}.l2C8TW_historyTable td{border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);vertical-align:middle;padding:8px 8px 8px 0}.l2C8TW_historyTable tbody tr:last-child td{border-bottom:0}.l2C8TW_historyTable th:first-child,.l2C8TW_historyTable td:first-child{width:46%}.l2C8TW_historyTable th:nth-child(2),.l2C8TW_historyTable td:nth-child(2){width:36%}.l2C8TW_historyTable th:last-child,.l2C8TW_historyTable td:last-child{width:18%;padding-right:0}.l2C8TW_right,.l2C8TW_historyTable th.l2C8TW_right{text-align:right}.l2C8TW_kindMark{white-space:nowrap;color:var(--dsw-alias-label-secondary);align-items:center;gap:6px;display:inline-flex}.l2C8TW_kindMark i{background:var(--dsw-alias-label-tertiary);border-radius:50%;flex:none;width:6px;height:6px}.l2C8TW_kindRegular i{background:var(--dsw-alias-state-success-primary)}.l2C8TW_kindBanked i{background:var(--dsw-alias-state-warn-label)}.l2C8TW_kindOther i{background:var(--dsw-alias-label-tertiary)}.l2C8TW_rowLink{width:24px;height:24px;color:var(--dsw-alias-brand-primary);border-radius:6px;justify-content:center;align-items:center;font-size:14px;line-height:1;text-decoration:none;display:inline-flex}.l2C8TW_rowLink:hover{background:var(--dsw-alias-bg-layer-2)}.l2C8TW_muted{color:var(--dsw-alias-label-tertiary)}.l2C8TW_sourceGrid{grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;display:grid}.l2C8TW_sourceCard{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2,transparent);gap:4px;min-width:0;padding:9px 10px;display:grid}.l2C8TW_sourceHead{align-items:center;gap:6px;min-width:0;display:flex}.l2C8TW_sourceLink{color:var(--dsw-alias-label-primary);white-space:nowrap;text-overflow:ellipsis;font-size:12px;font-weight:600;line-height:18px;text-decoration:none;overflow:hidden}.l2C8TW_sourceLink:hover{text-decoration:underline}.l2C8TW_sourceMeta{color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;font-size:11px;line-height:16px}.l2C8TW_alertRow{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2,transparent);justify-content:space-between;align-items:center;gap:16px;min-width:0;padding:10px 12px;display:flex}.l2C8TW_alertRow>button{flex:none}.l2C8TW_settingText{gap:2px;min-width:0;display:grid}.l2C8TW_settingTitle{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:18px}.l2C8TW_disclaimer{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}.l2C8TW_spin{flex:none;animation:1s linear infinite l2C8TW_spin}@keyframes l2C8TW_spin{to{transform:rotate(360deg)}}";
		const tagId$3 = "dsh-codex-oauth/ResetForecastCard.module.css";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$3) + "]");
			const tag = existing ?? document.createElement("style");
			if (tag.textContent !== css$3) tag.textContent = css$3;
			if (!existing) {
				tag.dataset.plugin = "dsh-codex-oauth";
				tag.dataset.pluginCss = tagId$3;
				document.head.appendChild(tag);
			}
		}
		var ResetForecastCard_module_css_default = {
			"alertRow": "l2C8TW_alertRow",
			"badge": "l2C8TW_badge",
			"badgeExpected": "l2C8TW_badgeExpected",
			"badgeScheduled": "l2C8TW_badgeScheduled",
			"badgeWatch": "l2C8TW_badgeWatch",
			"card": "l2C8TW_card",
			"count": "l2C8TW_count",
			"disclaimer": "l2C8TW_disclaimer",
			"empty": "l2C8TW_empty",
			"error": "l2C8TW_error",
			"errorRow": "l2C8TW_errorRow",
			"eyebrow": "l2C8TW_eyebrow",
			"head": "l2C8TW_head",
			"heading": "l2C8TW_heading",
			"hero": "l2C8TW_hero",
			"heroFooter": "l2C8TW_heroFooter",
			"heroTime": "l2C8TW_heroTime",
			"heroTop": "l2C8TW_heroTop",
			"hint": "l2C8TW_hint",
			"historyTable": "l2C8TW_historyTable",
			"kindBanked": "l2C8TW_kindBanked",
			"kindMark": "l2C8TW_kindMark",
			"kindOther": "l2C8TW_kindOther",
			"kindRegular": "l2C8TW_kindRegular",
			"mark": "l2C8TW_mark",
			"metaText": "l2C8TW_metaText",
			"muted": "l2C8TW_muted",
			"notice": "l2C8TW_notice",
			"originalLink": "l2C8TW_originalLink",
			"originalText": "l2C8TW_originalText",
			"predictionMeta": "l2C8TW_predictionMeta",
			"quote": "l2C8TW_quote",
			"right": "l2C8TW_right",
			"rowLink": "l2C8TW_rowLink",
			"secondary": "l2C8TW_secondary",
			"secondaryHead": "l2C8TW_secondaryHead",
			"secondaryItem": "l2C8TW_secondaryItem",
			"secondaryText": "l2C8TW_secondaryText",
			"secondaryTiming": "l2C8TW_secondaryTiming",
			"section": "l2C8TW_section",
			"sectionHead": "l2C8TW_sectionHead",
			"sectionLabel": "l2C8TW_sectionLabel",
			"settingText": "l2C8TW_settingText",
			"settingTitle": "l2C8TW_settingTitle",
			"sourceCard": "l2C8TW_sourceCard",
			"sourceGrid": "l2C8TW_sourceGrid",
			"sourceHead": "l2C8TW_sourceHead",
			"sourceLink": "l2C8TW_sourceLink",
			"sourceMeta": "l2C8TW_sourceMeta",
			"sourceName": "l2C8TW_sourceName",
			"spin": "l2C8TW_spin",
			"statsLine": "l2C8TW_statsLine",
			"subtitle": "l2C8TW_subtitle",
			"titleLine": "l2C8TW_titleLine",
			"toolbar": "l2C8TW_toolbar",
			"updated": "l2C8TW_updated"
		};
		//#endregion
		//#region src/client/ResetForecastCard.tsx
		/**
		* Reset forecast card: an opt-in switch, aggregated upcoming reset signals,
		* public reset history as a compact table, and source freshness. All data
		* comes from the host's `resetRadar` family; the component never calls an
		* external site itself.
		*
		* @module dsh-codex-oauth/client/ResetForecastCard
		*/
		const INITIAL_HISTORY = 8;
		function historyKind(event, t) {
			return t(event.kind === "regular" ? "resetKindRegular" : event.kind === "banked" ? "resetKindBanked" : "resetKindOther");
		}
		function kindClass(kind) {
			return (kind === "scheduled" ? ResetForecastCard_module_css_default.badgeScheduled : kind === "watch" ? ResetForecastCard_module_css_default.badgeWatch : ResetForecastCard_module_css_default.badgeExpected) ?? "";
		}
		function recordClass(event) {
			return (event.kind === "regular" ? ResetForecastCard_module_css_default.kindRegular : event.kind === "banked" ? ResetForecastCard_module_css_default.kindBanked : ResetForecastCard_module_css_default.kindOther) ?? "";
		}
		function countLabel(count, single, plural, t) {
			return `${String(count)} ${t(count === 1 ? single : plural)}`;
		}
		function sourceLine(source, t) {
			if (!source.ok) return source.problem === null ? t("resetSourceFailed") : `${t("resetSourceFailed")} · ${source.problem}`;
			const parts = [countLabel(source.eventCount ?? 0, "resetSourceEventsOne", "resetSourceEvents", t)];
			if (source.problem !== null) parts.push(source.problem);
			if (source.stale) parts.push(t("resetSourceStale"));
			return parts.join(" · ");
		}
		function PredictionMeta({ prediction, t, showBadge = true }) {
			const confidence = confidenceLabel(prediction.confidence, t);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: ResetForecastCard_module_css_default.predictionMeta,
				children: [
					showBadge ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: `${ResetForecastCard_module_css_default.badge} ${kindClass(prediction.kind)}`,
						children: predictionBadge(prediction.kind, t)
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: ResetForecastCard_module_css_default.sourceName,
						children: sourceLabel(prediction.source)
					}),
					confidence === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: ResetForecastCard_module_css_default.metaText,
						children: confidence
					}),
					prediction.probability === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: ResetForecastCard_module_css_default.metaText,
						children: `${t("resetProbability")} ${String(prediction.probability)}%`
					})
				]
			});
		}
		function OriginalLink({ prediction, t }) {
			if (prediction.sourceUrl === null) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("a", {
				className: ResetForecastCard_module_css_default.originalLink,
				href: prediction.sourceUrl,
				target: "_blank",
				rel: "noreferrer",
				children: [
					t("resetViewOriginal"),
					" ",
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						"aria-hidden": "true",
						children: "↗"
					})
				]
			});
		}
		function ResetForecastCard({ store, t }) {
			const { radar, busy, toggling, error, notifications, refresh, setEnabled, setNotifications } = useReset(store);
			const [showAll, setShowAll] = (0, react.useState)(false);
			const hintId = (0, react.useId)();
			const alertHintId = (0, react.useId)();
			const historyId = (0, react.useId)();
			const enabled = radar?.enabled === true;
			const primary = radar?.predictions[0] ?? null;
			const secondary = radar?.predictions.slice(1) ?? [];
			const history = radar?.history ?? [];
			const shownHistory = showAll ? history : history.slice(0, INITIAL_HISTORY);
			const stats = radar?.stats ?? null;
			const errorText = error === null ? null : error.includes("重置动态设置无效") ? t("resetSettingInvalid") : error.includes("重置动态设置保存失败") ? t("resetSettingSaveFailed") : error === "reset radar API unavailable" ? t("resetUnavailable") : `${t("resetUnavailable")} ${error}`;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: ResetForecastCard_module_css_default.card,
				"aria-label": t("resetTitle"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ResetForecastCard_module_css_default.head,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ResetForecastCard_module_css_default.heading,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ResetForecastCard_module_css_default.titleLine,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ResetForecastCard_module_css_default.mark,
									"aria-hidden": "true",
									children: "↻"
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("resetTitle") })]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								id: hintId,
								className: ResetForecastCard_module_css_default.subtitle,
								children: enabled ? t("resetSubtitle") : t("resetDisabledHint")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Switch, {
							checked: enabled,
							label: t("resetEnable"),
							describedBy: hintId,
							disabled: toggling || radar === null && error === null,
							onChange: (next) => {
								setEnabled(next);
							}
						})]
					}),
					errorText !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ResetForecastCard_module_css_default.errorRow,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ResetForecastCard_module_css_default.error,
							role: "alert",
							children: errorText
						}), radar === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "ghost",
							size: "sm",
							disabled: busy || toggling,
							onClick: () => {
								refresh();
							},
							children: t("retry")
						}) : null]
					}) : null,
					radar === null && busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: ResetForecastCard_module_css_default.hint,
						children: t("resetLoading")
					}) : null,
					enabled && radar !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ResetForecastCard_module_css_default.toolbar,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ResetForecastCard_module_css_default.updated,
								children: `${t("resetUpdated")} ${formatWhen(radar.fetchedAt)}`
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
								variant: "ghost",
								size: "sm",
								disabled: busy,
								icon: busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconLoadingOutlineRegular, {
									size: 14,
									className: ResetForecastCard_module_css_default.spin
								}) : void 0,
								onClick: () => {
									refresh();
								},
								children: busy ? t("resetRefreshing") : t("resetRefresh")
							})]
						}),
						radar.stale ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: ResetForecastCard_module_css_default.notice,
							children: t("resetStale")
						}) : null,
						radar.state === "ready" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
							primary === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: ResetForecastCard_module_css_default.empty,
								children: t("resetNoPrediction")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ResetForecastCard_module_css_default.hero,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ResetForecastCard_module_css_default.heroTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: ResetForecastCard_module_css_default.eyebrow,
											children: t("resetPredictionTitle")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: `${ResetForecastCard_module_css_default.badge} ${kindClass(primary.kind)}`,
											children: predictionBadge(primary.kind, t)
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: ResetForecastCard_module_css_default.heroTime,
										children: predictionTiming(primary, t)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: ResetForecastCard_module_css_default.quote,
										children: primary.translation ?? primary.text
									}),
									primary.translation !== null && primary.text !== primary.translation ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: ResetForecastCard_module_css_default.originalText,
										children: primary.text
									}) : null,
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ResetForecastCard_module_css_default.heroFooter,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PredictionMeta, {
											prediction: primary,
											t,
											showBadge: false
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(OriginalLink, {
											prediction: primary,
											t
										})]
									})
								]
							}),
							secondary.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ResetForecastCard_module_css_default.secondary,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: ResetForecastCard_module_css_default.sectionLabel,
									children: t("resetOtherForecasts")
								}), secondary.map((prediction) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: ResetForecastCard_module_css_default.secondaryItem,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: ResetForecastCard_module_css_default.secondaryHead,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: ResetForecastCard_module_css_default.secondaryTiming,
												children: predictionTiming(prediction, t)
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(OriginalLink, {
												prediction,
												t
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PredictionMeta, {
											prediction,
											t
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											className: ResetForecastCard_module_css_default.secondaryText,
											children: prediction.translation ?? prediction.text
										})
									]
								}, `${prediction.source}:${prediction.kind}:${prediction.id}`))]
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ResetForecastCard_module_css_default.section,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ResetForecastCard_module_css_default.sectionHead,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: ResetForecastCard_module_css_default.sectionLabel,
											children: t("resetHistoryTitle")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: ResetForecastCard_module_css_default.count,
											children: countLabel(stats?.total ?? history.length, "resetHistoryTotalOne", "resetHistoryTotal", t)
										})]
									}),
									stats !== null && stats.lastResetAt !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ResetForecastCard_module_css_default.statsLine,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: `${t("resetStatsLast")} ${String(stats.daysSinceLast ?? 0)} ${t(stats.daysSinceLast === 1 ? "resetStatsDaysOne" : "resetStatsDays")}` }), stats.avgIntervalDays === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: `${t("resetStatsAverage")} ${String(stats.avgIntervalDays)} ${t("resetStatsDays")}` })]
									}) : null,
									history.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: ResetForecastCard_module_css_default.hint,
										children: t("resetNoHistory")
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("table", {
										className: ResetForecastCard_module_css_default.historyTable,
										id: historyId,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tr", { children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("resetHistoryDate") }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("resetHistoryType") }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", {
												className: ResetForecastCard_module_css_default.right,
												children: t("resetHistorySource")
											})
										] }) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("tbody", { children: shownHistory.map((event) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tr", { children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", {
												dateTime: new Date(event.announcedAt).toISOString(),
												children: formatDate(event.announcedAt)
											}) }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												className: `${ResetForecastCard_module_css_default.kindMark} ${recordClass(event)}`,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { "aria-hidden": "true" }), historyKind(event, t)]
											}) }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", {
												className: ResetForecastCard_module_css_default.right,
												children: event.sourceUrl === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: ResetForecastCard_module_css_default.muted,
													children: "—"
												}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
													className: ResetForecastCard_module_css_default.rowLink,
													href: event.sourceUrl,
													target: "_blank",
													rel: "noreferrer",
													"aria-label": `${t("resetViewOriginal")} · ${formatDate(event.announcedAt)}`,
													children: "↗"
												})
											})
										] }, event.id)) })]
									}),
									history.length > INITIAL_HISTORY ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
										variant: "ghost",
										size: "sm",
										"aria-expanded": showAll,
										"aria-controls": historyId,
										onClick: () => {
											setShowAll((value) => !value);
										},
										children: showAll ? t("resetShowLess") : t("resetShowMore")
									}) : null
								]
							})
						] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: ResetForecastCard_module_css_default.empty,
							role: "alert",
							children: t("resetUnavailable")
						}),
						radar.sources.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ResetForecastCard_module_css_default.section,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ResetForecastCard_module_css_default.sectionLabel,
								children: t("resetSourcesTitle")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: ResetForecastCard_module_css_default.sourceGrid,
								children: radar.sources.map((source) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: ResetForecastCard_module_css_default.sourceCard,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ResetForecastCard_module_css_default.sourceHead,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.StateDot, { state: source.ok ? source.stale ? "warning" : "done" : "error" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
											className: ResetForecastCard_module_css_default.sourceLink,
											href: source.url,
											target: "_blank",
											rel: "noreferrer",
											children: source.name
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: ResetForecastCard_module_css_default.sourceMeta,
										children: sourceLine(source, t)
									})]
								}, source.id))
							})]
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ResetForecastCard_module_css_default.alertRow,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ResetForecastCard_module_css_default.settingText,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ResetForecastCard_module_css_default.settingTitle,
									children: t("resetToggleTitle")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									id: alertHintId,
									className: ResetForecastCard_module_css_default.hint,
									children: t("resetToggleHint")
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Switch, {
								checked: notifications,
								label: t("resetToggleTitle"),
								describedBy: alertHintId,
								onChange: setNotifications
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: ResetForecastCard_module_css_default.disclaimer,
							children: t("resetDisclaimer")
						})
					] }) : null
				]
			});
		}
		//#endregion
		//#region \0codex-css:src/client/CodexSignIn.module.css.mjs
		const css$2 = ".NEjy1a_root{flex-direction:column;gap:12px;width:min(100%,640px);min-width:0;display:flex}.NEjy1a_card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);min-width:0;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;gap:12px;padding:14px 16px;font-size:13px;line-height:1.5;display:grid}.NEjy1a_quotaHead{flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 12px;min-width:0;display:flex}.NEjy1a_quotaHead strong{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:22px}.NEjy1a_status{align-items:center;gap:6px;min-width:0;display:inline-flex}.NEjy1a_headMeta{flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:8px;min-width:0;display:flex}.NEjy1a_body{flex-direction:column;gap:6px;display:flex}.NEjy1a_row{align-items:baseline;gap:8px;font-size:13px;line-height:22px;display:flex}.NEjy1a_label{color:var(--dsw-alias-label-tertiary);flex:none;min-width:56px}.NEjy1a_value{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;min-width:0}.NEjy1a_hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.NEjy1a_error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}.NEjy1a_notice{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}.NEjy1a_done{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-secondary));font-size:12px;line-height:18px}.NEjy1a_actions{flex-wrap:wrap;align-items:center;gap:8px;display:flex}.NEjy1a_card progress{width:100%;height:5px;accent-color:var(--dsw-alias-brand-primary)}.NEjy1a_windows{grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:14px 24px;display:grid}.NEjy1a_settingRow{border-top:1px solid var(--dsw-alias-border-l1);justify-content:space-between;align-items:center;gap:16px;min-width:0;padding-top:12px;display:flex}.NEjy1a_settingText{gap:2px;min-width:0;display:grid}.NEjy1a_settingTitle{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}.NEjy1a_settingRow button{flex:none}.NEjy1a_guardFields{flex-wrap:wrap;align-items:flex-start;gap:12px;display:flex}.NEjy1a_guardField{flex:140px;gap:4px;min-width:0;max-width:180px;display:grid}.NEjy1a_guardField input{width:100%}.NEjy1a_fieldLabel{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}.NEjy1a_device{flex-direction:column;gap:6px;display:flex}.NEjy1a_code{background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary);letter-spacing:3px;align-self:flex-start;padding:6px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:20px;font-weight:600}.NEjy1a_link{color:var(--dsw-alias-brand-primary);overflow-wrap:anywhere;font-size:12px;text-decoration:none}.NEjy1a_link:hover{text-decoration:underline}.NEjy1a_choices{flex-direction:column;gap:6px;display:flex}.NEjy1a_choice{text-align:left;flex-direction:column;align-items:flex-start;gap:1px;display:flex}.NEjy1a_choiceHint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.NEjy1a_answerRow{flex-wrap:wrap;align-items:center;gap:8px;display:flex}.NEjy1a_answerRow>:first-child{flex:1;min-width:180px}.NEjy1a_spin{flex:none;animation:1s linear infinite NEjy1a_spin}@keyframes NEjy1a_spin{to{transform:rotate(360deg)}}";
		const tagId$2 = "dsh-codex-oauth/CodexSignIn.module.css";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]");
			const tag = existing ?? document.createElement("style");
			if (tag.textContent !== css$2) tag.textContent = css$2;
			if (!existing) {
				tag.dataset.plugin = "dsh-codex-oauth";
				tag.dataset.pluginCss = tagId$2;
				document.head.appendChild(tag);
			}
		}
		var CodexSignIn_module_css_default = {
			"actions": "NEjy1a_actions",
			"answerRow": "NEjy1a_answerRow",
			"body": "NEjy1a_body",
			"card": "NEjy1a_card",
			"choice": "NEjy1a_choice",
			"choiceHint": "NEjy1a_choiceHint",
			"choices": "NEjy1a_choices",
			"code": "NEjy1a_code",
			"device": "NEjy1a_device",
			"done": "NEjy1a_done",
			"error": "NEjy1a_error",
			"fieldLabel": "NEjy1a_fieldLabel",
			"guardField": "NEjy1a_guardField",
			"guardFields": "NEjy1a_guardFields",
			"headMeta": "NEjy1a_headMeta",
			"hint": "NEjy1a_hint",
			"label": "NEjy1a_label",
			"link": "NEjy1a_link",
			"notice": "NEjy1a_notice",
			"quotaHead": "NEjy1a_quotaHead",
			"root": "NEjy1a_root",
			"row": "NEjy1a_row",
			"settingRow": "NEjy1a_settingRow",
			"settingText": "NEjy1a_settingText",
			"settingTitle": "NEjy1a_settingTitle",
			"spin": "NEjy1a_spin",
			"status": "NEjy1a_status",
			"value": "NEjy1a_value",
			"windows": "NEjy1a_windows"
		};
		//#endregion
		//#region src/client/CodexSignIn.tsx
		/**
		* The Codex sign-in section and its signed-in quota panel.
		*
		* Account facts come from `status()`; `quota()` tests the usage endpoint. The card renders the
		* four states a user can be in: not signed in, signing in (which includes
		* whatever question the flow is currently asking), signed in, and unable to
		* sign in at all. It never holds a credential and never sees a token.
		*
		* The polling is deliberate and bounded: it runs only while an attempt is in
		* flight, at a little over a second, and stops the moment the flow settles.
		* The alternative — a stream or event channel — needs a hand-written
		* descriptor for a non-unary method, and a wrong descriptor there fails at
		* mount rather than at runtime, which is a worse trade for a flow whose whole
		* interactive window is a couple of minutes.
		*
		* @module dsh-codex-oauth/client/CodexSignIn
		*/
		/** How often a running attempt is re-read. Short enough to feel live. */
		const POLL_MS = 1200;
		/** How often a live guard view is re-read while the guard is enabled. */
		const GUARD_POLL_MS = 5e3;
		/**
		* How often to look for the namespace, and how many times before giving up.
		*
		* The namespace is created in this same page, moments after `$mount` resolves,
		* so a couple of seconds is already generous. The budget is deliberately short:
		* a card stuck on "connecting" is the same silence the give-up state exists to
		* remove, and two seconds of it is a diagnostic rather than a hang.
		*/
		const CONNECT_MS = 250;
		const CONNECT_ATTEMPTS = 8;
		/** The phase an attempt is in, defaulted so the first render has one. */
		function phaseOf(status) {
			return status?.attempt.phase ?? "idle";
		}
		/**
		* Render the sign-in surface.
		* @param props - the mounted Remote namespace and the bound dictionary.
		* @returns the card.
		*/
		function CodexSignIn({ getApi, t, store, resetStore }) {
			const [remote, setRemote] = (0, react.useState)("connecting");
			const [status, setStatus] = (0, react.useState)(null);
			const [flash, setFlash] = (0, react.useState)(null);
			const [answer, setAnswer] = (0, react.useState)("");
			const [copied, setCopied] = (0, react.useState)("");
			const [busy, setBusy] = (0, react.useState)(false);
			const mounted = (0, react.useRef)(true);
			const statusSeq = (0, react.useRef)(0);
			(0, react.useEffect)(() => {
				mounted.current = true;
				console.info("[dsh-codex-oauth] card mounted in its settings section");
				return () => {
					mounted.current = false;
				};
			}, []);
			/**
			* Re-read the whole state. Never throws at the caller.
			* @returns the status, or null when the host is not reachable yet.
			*/
			const reload = (0, react.useCallback)(async () => {
				const api = getApi();
				if (api === void 0) {
					if (mounted.current) setRemote((phase) => phase === "missing" ? phase : "connecting");
					return null;
				}
				if (mounted.current) setRemote("ready");
				const request = ++statusSeq.current;
				const requestedAt = Date.now();
				try {
					const next = unwrap(await api.status());
					if (mounted.current && request === statusSeq.current) {
						setStatus(next);
						store.sync(next.quota ?? null, requestedAt);
					}
					return next;
				} catch (error) {
					if (mounted.current) setFlash({
						tone: "error",
						text: messageOf(error)
					});
					return null;
				}
			}, [getApi, store]);
			(0, react.useEffect)(() => {
				if (remote !== "connecting") return void 0;
				let cancelled = false;
				let attempts = 0;
				let timer = null;
				const tick = async () => {
					const next = await reload();
					if (cancelled || next !== null) return;
					attempts += 1;
					if (attempts >= CONNECT_ATTEMPTS) {
						setRemote("missing");
						console.warn(`[dsh-codex-oauth] the ${NAMESPACE} Remote namespace never appeared`);
						return;
					}
					timer = setTimeout(() => {
						tick();
					}, CONNECT_MS);
				};
				tick();
				return () => {
					cancelled = true;
					if (timer !== null) clearTimeout(timer);
				};
			}, [remote, reload]);
			const phase = phaseOf(status);
			const signedIn = status?.signedIn;
			const guardEnabled = status?.guard?.enabled === true;
			const previous = (0, react.useRef)(signedIn);
			(0, react.useLayoutEffect)(() => {
				if (previous.current !== void 0 && previous.current !== signedIn) store.authChanged(Boolean(signedIn));
				previous.current = signedIn;
			}, [signedIn, store]);
			(0, react.useEffect)(() => {
				if (phase !== "running") return void 0;
				let cancelled = false;
				let timer = null;
				const tick = async () => {
					const next = await reload();
					if (cancelled) return;
					if (next === null) {
						timer = setTimeout(() => {
							tick();
						}, POLL_MS);
						return;
					}
					if (next.attempt.phase === "running") {
						timer = setTimeout(() => {
							tick();
						}, POLL_MS);
						return;
					}
					setBusy(false);
					if (next.attempt.phase === "authorized") setFlash({
						tone: "done",
						text: t("done")
					});
					else if (next.attempt.phase === "cancelled") setFlash({
						tone: "notice",
						text: t("cancelled")
					});
				};
				timer = setTimeout(() => {
					tick();
				}, POLL_MS);
				return () => {
					cancelled = true;
					if (timer !== null) clearTimeout(timer);
				};
			}, [
				phase,
				reload,
				t
			]);
			(0, react.useEffect)(() => {
				if (remote !== "ready" || !guardEnabled) return void 0;
				let cancelled = false;
				let timer = null;
				const tick = async () => {
					const api = getApi();
					if (api !== void 0) {
						const request = ++statusSeq.current;
						const requestedAt = Date.now();
						try {
							const next = unwrap(await api.status());
							if (!cancelled && mounted.current && request === statusSeq.current) {
								setStatus(next);
								store.sync(next.quota ?? null, requestedAt);
							}
						} catch {}
					}
					if (!cancelled) timer = setTimeout(() => {
						tick();
					}, GUARD_POLL_MS);
				};
				timer = setTimeout(() => {
					tick();
				}, GUARD_POLL_MS);
				return () => {
					cancelled = true;
					if (timer !== null) clearTimeout(timer);
				};
			}, [
				remote,
				guardEnabled,
				getApi
			]);
			/** Run one host action, surfacing whatever it says; resolves whether it succeeded. */
			const run = (0, react.useCallback)(async (action) => {
				const api = getApi();
				if (api === void 0) {
					setRemote("missing");
					return false;
				}
				setBusy(true);
				setFlash(null);
				try {
					await action(api);
					return true;
				} catch (error) {
					setFlash({
						tone: "error",
						text: messageOf(error)
					});
					return false;
				} finally {
					if (mounted.current) setBusy(false);
				}
			}, [getApi]);
			const start = () => {
				opened.current = "";
				run(async (api) => {
					const attempt = unwrap(await api.signIn());
					setAnswer("");
					await reload();
					if (attempt.phase === "failed") setFlash({
						tone: "error",
						text: attempt.error ?? t("failed")
					});
				});
			};
			const send = (value) => {
				run(async (api) => {
					unwrap(await api.answer(value));
					setAnswer("");
					await reload();
				});
			};
			const cancel = () => {
				run(async (api) => {
					const attempt = unwrap(await api.cancel());
					setAnswer("");
					if (attempt.phase === "cancelled") setFlash({
						tone: "notice",
						text: t("cancelled")
					});
					await reload();
				});
			};
			const signOut = () => {
				if (!window.confirm(t("signOutConfirm"))) return;
				run(async (api) => {
					const next = unwrap(await api.signOut());
					statusSeq.current += 1;
					setStatus(next);
					store.sync(next.quota ?? null, Date.now());
					setFlash(null);
				});
			};
			const saveGuard = (next) => run(async (api) => {
				const updated = unwrap(await api.setGuard(JSON.stringify(next)));
				statusSeq.current += 1;
				setStatus(updated);
				store.sync(updated.quota ?? null, Date.now());
				setFlash({
					tone: "done",
					text: t("guardSaved")
				});
			});
			/** Copy one string, marking which control did it for the acknowledgement. */
			const copy = (0, react.useCallback)((what, value) => {
				navigator.clipboard?.writeText(value).then(() => {
					if (!mounted.current) return;
					setCopied(what);
					setTimeout(() => {
						if (mounted.current) setCopied("");
					}, 1500);
				}).catch((error) => {
					if (mounted.current) setFlash({
						tone: "error",
						text: messageOf(error)
					});
				});
			}, []);
			const noticeUrl = status?.attempt.notice?.url ?? null;
			const noticeCode = status?.attempt.notice?.code ?? null;
			const opened = (0, react.useRef)("");
			(0, react.useEffect)(() => {
				if (phase !== "running" || signedIn === true) return;
				if (noticeUrl === null || noticeCode !== null) return;
				if (opened.current === noticeUrl) return;
				opened.current = noticeUrl;
				try {
					window.open(noticeUrl, "_blank", "noopener,noreferrer");
				} catch {}
			}, [
				noticeUrl,
				noticeCode,
				phase,
				signedIn
			]);
			const running = phase === "running";
			const ready = status?.ready !== false;
			const canSignIn = ready && status?.flowAvailable === true;
			const attempt = status?.attempt ?? null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexSignIn_module_css_default.root,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: CodexSignIn_module_css_default.card,
						"aria-label": t("title"),
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: CodexSignIn_module_css_default.quotaHead,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("title") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: CodexSignIn_module_css_default.status,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.StateDot, { state: signedIn ? "done" : running ? "ongoing" : "idle" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: CodexSignIn_module_css_default.hint,
										children: running ? t("signingIn") : signedIn ? t("signedIn") : t("signedOut")
									})]
								})]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: CodexSignIn_module_css_default.body,
								children: [
									remote === "missing" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: CodexSignIn_module_css_default.error,
										children: t("namespaceMissing")
									}) : status === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: CodexSignIn_module_css_default.hint,
										children: remote === "connecting" ? t("connecting") : t("checking")
									}) : !ready ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: CodexSignIn_module_css_default.error,
										children: t("seamsMissing")
									}) : signedIn ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: CodexSignIn_module_css_default.row,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.label,
												children: t("account")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.value,
												children: status.accountId ?? t("unknown")
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: CodexSignIn_module_css_default.row,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.label,
												children: t("plan")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.value,
												children: planLabel(status.planType, t)
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: CodexSignIn_module_css_default.row,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.label,
												children: t("expires")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: CodexSignIn_module_css_default.value,
												children: timeLabel(status.expiresAt, t)
											})]
										})
									] }) : running && attempt !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AttemptBody, {
										attempt,
										t,
										onCopy: copy,
										copied,
										answer,
										onAnswerChange: setAnswer,
										onSend: send,
										busy
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: CodexSignIn_module_css_default.hint,
										children: status.flowAvailable ? t("signInHint") : t("flowMissing")
									}),
									status !== null && status.routeConfigured === false ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: CodexSignIn_module_css_default.error,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("routeMissingTitle") }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("br", {}),
											t("routeMissing")
										]
									}) : null,
									phase === "failed" && attempt?.error != null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: CodexSignIn_module_css_default.error,
										children: `${t("failed")}：${attempt.error}`
									}) : null,
									flash === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: flash.tone === "error" ? CodexSignIn_module_css_default.error : flash.tone === "done" ? CodexSignIn_module_css_default.done : CodexSignIn_module_css_default.notice,
										children: flash.text
									})
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: CodexSignIn_module_css_default.actions,
								children: [!ready || remote !== "ready" ? null : signedIn ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
									variant: "outline",
									size: "sm",
									disabled: busy,
									onClick: signOut,
									children: t("signOut")
								}) : running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
									variant: "outline",
									size: "sm",
									disabled: busy,
									onClick: cancel,
									children: t("cancel")
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
									variant: "primary",
									size: "sm",
									disabled: busy || !canSignIn,
									icon: busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconLoadingOutlineRegular, {
										size: 16,
										className: CodexSignIn_module_css_default.spin
									}) : void 0,
									onClick: start,
									children: busy ? t("working") : t("signIn")
								}), !running && !signedIn && ready && remote === "ready" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
									variant: "ghost",
									size: "sm",
									disabled: busy,
									onClick: () => {
										reload();
									},
									children: t("retry")
								}) : null]
							})
						]
					}),
					ready && remote === "ready" && signedIn ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SignedInQuota, {
						store,
						t
					}) : null,
					ready && remote === "ready" && status !== null && status.guard !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GuardPanel, {
						guard: status.guard,
						busy,
						onSave: saveGuard,
						t
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ResetForecastCard, {
						store: resetStore,
						t
					})
				]
			});
		}
		function GuardPanel({ guard: persisted, busy, onSave, t }) {
			const [enabled, setEnabled] = (0, react.useState)(persisted.enabled);
			const [fiveHour, setFiveHour] = (0, react.useState)(String(persisted.fiveHourThreshold));
			const [sevenDay, setSevenDay] = (0, react.useState)(String(persisted.sevenDayThreshold));
			(0, react.useEffect)(() => {
				setEnabled(persisted.enabled);
				setFiveHour(String(persisted.fiveHourThreshold));
				setSevenDay(String(persisted.sevenDayThreshold));
			}, [
				persisted.enabled,
				persisted.fiveHourThreshold,
				persisted.sevenDayThreshold
			]);
			const parse = (value) => {
				if (value.trim() === "") return null;
				const number = Number(value);
				return Number.isFinite(number) && number >= 0 && number <= 100 ? Math.round(number * 100) / 100 : null;
			};
			const five = parse(fiveHour);
			const seven = parse(sevenDay);
			const valid = five !== null && seven !== null;
			const dirty = enabled !== persisted.enabled || five !== persisted.fiveHourThreshold || seven !== persisted.sevenDayThreshold;
			const resetDraft = () => {
				setEnabled(persisted.enabled);
				setFiveHour(String(persisted.fiveHourThreshold));
				setSevenDay(String(persisted.sevenDayThreshold));
			};
			const persist = async (next) => {
				if (!await onSave(next)) resetDraft();
			};
			(0, react.useEffect)(() => {
				if (busy || !valid || !dirty) return void 0;
				const timer = setTimeout(() => {
					persist({
						enabled,
						fiveHourThreshold: five,
						sevenDayThreshold: seven
					});
				}, 500);
				return () => clearTimeout(timer);
			}, [
				busy,
				valid,
				dirty,
				enabled,
				five,
				seven,
				persisted.enabled,
				persisted.fiveHourThreshold,
				persisted.sevenDayThreshold
			]);
			const toggle = (next) => {
				if (busy || !valid || five === null || seven === null) return;
				setEnabled(next);
				persist({
					enabled: next,
					fiveHourThreshold: five,
					sevenDayThreshold: seven
				});
			};
			const reasons = persisted.reasons.map((reason) => t(reason === "fiveHour" ? "guardReasonFiveHour" : reason === "sevenDay" ? "guardReasonSevenDay" : "guardReasonQuotaError"));
			const hintId = (0, react.useId)();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: CodexSignIn_module_css_default.card,
				"aria-label": t("guardTitle"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.quotaHead,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("guardTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							role: "status",
							className: persisted.paused ? CodexSignIn_module_css_default.error : CodexSignIn_module_css_default.notice,
							children: persisted.paused ? `${t("guardPaused")}${reasons.length > 0 ? ` (${reasons.join(" / ")})` : ""}${persisted.resumeAt !== null ? ` · ${t("guardResumeAt")} ${new Date(persisted.resumeAt).toLocaleString()}` : ""}` : t("guardIdle")
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.settingRow,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: CodexSignIn_module_css_default.settingText,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: CodexSignIn_module_css_default.settingTitle,
								children: t("guardEnable")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								id: hintId,
								className: CodexSignIn_module_css_default.hint,
								children: t("guardHint")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Switch, {
							checked: enabled,
							label: t("guardEnable"),
							describedBy: hintId,
							disabled: busy || !valid,
							onChange: toggle
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.guardFields,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: CodexSignIn_module_css_default.guardField,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: CodexSignIn_module_css_default.fieldLabel,
								children: t("guardFiveHour")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Input, {
								type: "number",
								min: 0,
								max: 100,
								step: 1,
								value: fiveHour,
								disabled: busy,
								"aria-label": t("guardFiveHour"),
								onChange: (event) => setFiveHour(event.target.value),
								onBlur: () => {
									if (!valid) resetDraft();
								}
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: CodexSignIn_module_css_default.guardField,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: CodexSignIn_module_css_default.fieldLabel,
								children: t("guardSevenDay")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Input, {
								type: "number",
								min: 0,
								max: 100,
								step: 1,
								value: sevenDay,
								disabled: busy,
								"aria-label": t("guardSevenDay"),
								onChange: (event) => setSevenDay(event.target.value),
								onBlur: () => {
									if (!valid) resetDraft();
								}
							})]
						})]
					}),
					!valid ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.error,
						children: t("guardInvalid")
					}) : null
				]
			});
		}
		function SignedInQuota({ store, t }) {
			const { ready, error, busy, refresh, colors, unsaved, setColors } = useQuota(store);
			const colorHint = (0, react.useId)();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: CodexSignIn_module_css_default.card,
				"aria-label": t("quota"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.quotaHead,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("quota") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: CodexSignIn_module_css_default.headMeta,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								role: "status",
								className: busy ? CodexSignIn_module_css_default.notice : error ? CodexSignIn_module_css_default.error : CodexSignIn_module_css_default.done,
								children: busy ? t("testing") : error ? t(error) : ready && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [t("quotaConnected"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: CodexSignIn_module_css_default.notice,
									children: [
										" · ",
										t("refreshed"),
										" ",
										new Date(ready.checkedAt).toLocaleTimeString()
									]
								})] })
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
								variant: "ghost",
								size: "sm",
								disabled: busy,
								icon: busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconLoadingOutlineRegular, {
									size: 14,
									className: CodexSignIn_module_css_default.spin
								}) : void 0,
								onClick: refresh,
								children: busy ? t("refreshing") : t("refresh")
							})]
						})]
					}),
					busy && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("progress", { "aria-label": t("testing") }),
					ready && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.windows,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuotaWindows, {
							windows: ready.windows,
							t,
							colors
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.settingRow,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: CodexSignIn_module_css_default.settingText,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: CodexSignIn_module_css_default.settingTitle,
								children: t("quotaColors")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								id: colorHint,
								className: CodexSignIn_module_css_default.hint,
								children: t("quotaColorsHint")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Switch, {
							checked: colors,
							label: t("quotaColors"),
							describedBy: colorHint,
							onChange: (next) => setColors(next)
						})]
					}),
					unsaved && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						role: "status",
						className: CodexSignIn_module_css_default.notice,
						children: t("colorUnsaved")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: CodexSignIn_module_css_default.actions,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "outline",
							size: "sm",
							disabled: busy,
							onClick: refresh,
							children: t("testConnection")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: CodexSignIn_module_css_default.hint,
							children: t("testHint")
						})]
					})
				]
			});
		}
		/** The body of a running attempt: what the flow last said, and what it asks. */
		function AttemptBody(props) {
			const { attempt, t, answer, busy, copied, onCopy, onAnswerChange, onSend } = props;
			const notice = attempt.notice;
			const prompt = attempt.prompt;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [notice?.code != null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexSignIn_module_css_default.device,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.hint,
						children: notice.message.length > 0 ? notice.message : t("stepInBrowser")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", {
						className: CodexSignIn_module_css_default.code,
						children: notice.code
					}),
					notice.url === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
						className: CodexSignIn_module_css_default.link,
						href: notice.url,
						target: "_blank",
						rel: "noreferrer",
						children: notice.url
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.actions,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "outline",
							size: "sm",
							icon: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconCopyOutlineRegular, { size: 16 }),
							onClick: () => onCopy("code", notice.code ?? ""),
							children: copied === "code" ? t("copied") : t("copyCode")
						})
					})
				]
			}) : notice?.url != null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexSignIn_module_css_default.device,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: CodexSignIn_module_css_default.hint,
					children: t("browserOpening")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: CodexSignIn_module_css_default.actions,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
						className: CodexSignIn_module_css_default.link,
						href: notice.url,
						target: "_blank",
						rel: "noreferrer",
						children: t("openPage")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
						variant: "outline",
						size: "sm",
						icon: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconLinkOutlineRegular, { size: 16 }),
						onClick: () => onCopy("link", notice.url ?? ""),
						children: copied === "link" ? t("copied") : t("copyLink")
					})]
				})]
			}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: CodexSignIn_module_css_default.hint,
				children: notice?.message != null && notice.message.length > 0 ? notice.message : t("signingIn")
			}), prompt === null ? null : prompt.kind === "select" && prompt.options !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexSignIn_module_css_default.choices,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: CodexSignIn_module_css_default.hint,
					children: prompt.message
				}), prompt.options.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
					variant: "outline",
					size: "sm",
					disabled: busy,
					className: CodexSignIn_module_css_default.choice,
					onClick: () => onSend(option.id),
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: option.label }), option.description === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: CodexSignIn_module_css_default.choiceHint,
						children: option.description
					})]
				}, option.id))]
			}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: CodexSignIn_module_css_default.choices,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: CodexSignIn_module_css_default.hint,
					children: prompt.message
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
					className: CodexSignIn_module_css_default.answerRow,
					onSubmit: (event) => {
						event.preventDefault();
						onSend(answer);
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Input, {
						type: prompt.kind === "secret" ? "password" : "text",
						value: answer,
						placeholder: prompt.placeholder ?? "",
						"aria-label": prompt.message,
						onChange: (event) => onAnswerChange(event.target.value)
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
						type: "submit",
						variant: "outline",
						size: "sm",
						disabled: busy,
						children: t("submit")
					})]
				})]
			})] });
		}
		/**
		* The two tiers the subscription copy names, so they read as products.
		*
		* Everything else is deliberately not translated: those values are the
		* vendor's own tier identifiers, and putting a localised product name on one
		* would be inventing a plan that may not exist.
		*/
		const PLAN_MESSAGE = {
			plus: "planPlus",
			pro: "planPro"
		};
		/**
		* The plan tier, as something a person can read.
		*
		* The claim is an internal identifier — `self_serve_business_prolite` is a real
		* one — and printing it verbatim makes a working card look broken. Known tiers
		* get their product name; the rest are formatted from the identifier itself
		* (separators to spaces, words capitalised), which is presentation, not a claim
		* about what the plan is called.
		*/
		function planLabel(planType, t) {
			if (planType === null) return t("unknown");
			const message = PLAN_MESSAGE[planType];
			if (message !== void 0) return t(message);
			return planType.split(/[_-]+/).filter((word) => word.length > 0).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
		}
		/** An absolute expiry, or "unknown" when the grant carried none. */
		function timeLabel(expiresAt, t) {
			if (expiresAt === null || expiresAt <= 0) return t("unknown");
			return new Date(expiresAt).toLocaleString();
		}
		/** The message of a caught value, whatever it turned out to be. */
		function messageOf(error) {
			return error instanceof Error ? error.message : String(error);
		}
		/**
		* The host module's members this card renders.
		*
		* They arrive through the page's platform seed table rather than through a
		* package this bundle can check at build time, so a host that renamed or
		* dropped one would hand the card an `undefined` component and the throw would
		* blank the whole settings dialog. The entry checks this list first and skips
		* registration instead — the card going missing is a smaller failure than the
		* page going missing.
		*/
		const REQUIRED_PRIMITIVES = [
			"Button",
			"Input",
			"StateDot",
			"IconCopyOutlineRegular",
			"IconLinkOutlineRegular",
			"IconLoadingOutlineRegular",
			"Switch"
		];
		//#endregion
		//#region \0codex-css:src/client/GuardBanner.module.css.mjs
		const css$1 = ".ooY2Yq_banner{box-sizing:border-box;width:min(calc(100% - var(--dsh-composer-side-clearance,16px) - var(--dsh-composer-side-clearance,16px)), var(--dsh-composer-card-max-width,760px));border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);min-width:0;max-width:100%;color:var(--dsw-alias-label-primary);flex-wrap:wrap;flex:none;justify-content:space-between;align-items:center;gap:10px 16px;margin:0 auto;padding:10px 14px;font-size:13px;line-height:1.5;display:flex}.ooY2Yq_body{flex:260px;gap:4px;min-width:0;display:grid}.ooY2Yq_head{flex-wrap:wrap;align-items:baseline;gap:8px;min-width:0;display:flex}.ooY2Yq_status{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.ooY2Yq_meta{color:var(--dsw-alias-label-tertiary);flex-wrap:wrap;gap:4px 14px;font-size:12px;display:flex}.ooY2Yq_error{color:var(--dsw-alias-state-error-primary);font-size:12px}.ooY2Yq_actions{flex-wrap:wrap;flex:none;align-items:center;gap:8px;display:flex}";
		const tagId$1 = "dsh-codex-oauth/GuardBanner.module.css";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]");
			const tag = existing ?? document.createElement("style");
			if (tag.textContent !== css$1) tag.textContent = css$1;
			if (!existing) {
				tag.dataset.plugin = "dsh-codex-oauth";
				tag.dataset.pluginCss = tagId$1;
				document.head.appendChild(tag);
			}
		}
		var GuardBanner_module_css_default = {
			"actions": "ooY2Yq_actions",
			"banner": "ooY2Yq_banner",
			"body": "ooY2Yq_body",
			"error": "ooY2Yq_error",
			"head": "ooY2Yq_head",
			"meta": "ooY2Yq_meta",
			"status": "ooY2Yq_status"
		};
		//#endregion
		//#region src/client/GuardBanner.tsx
		/**
		* Conversation-level quota banner: tells the user when new Codex requests are
		* held and offers to cancel the current wait or resume immediately.
		*
		* @module dsh-codex-oauth/client/GuardBanner
		*/
		const POLL_ACTIVE_MS = 2e3;
		const POLL_IDLE_MS = 5e3;
		function GuardBanner({ getApi, t, store, sessionId, session, useProjection, getModelDirectories }) {
			const codex = useIsCodexSession({
				sessionId,
				useProjection,
				getModelDirectories
			});
			const [guard, setGuard] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(null);
			const [failure, setFailure] = (0, react.useState)(null);
			const seq = (0, react.useRef)(0);
			const acting = (0, react.useRef)(false);
			(0, react.useEffect)(() => {
				let disposed = false;
				let timer;
				let active = false;
				const poll = async () => {
					if (!(typeof document !== "undefined" && document.visibilityState === "hidden") && !acting.current) {
						const api = getApi();
						if (api !== void 0) {
							const request = ++seq.current;
							const requestedAt = Date.now();
							try {
								const next = unwrap(await api.status());
								if (!disposed && request === seq.current && !acting.current) {
									store.sync(next.quota, requestedAt);
									const nextGuard = next.guard ?? null;
									setGuard(nextGuard);
									setFailure(null);
									active = nextGuard?.enabled === true;
								}
							} catch {}
						}
					}
					if (!disposed) timer = setTimeout(() => {
						poll();
					}, active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
				};
				poll();
				return () => {
					disposed = true;
					clearTimeout(timer);
				};
			}, [getApi, store]);
			const act = async (action) => {
				const api = getApi();
				if (api === void 0 || busy !== null || acting.current) return;
				acting.current = true;
				seq.current += 1;
				setBusy(action);
				setFailure(null);
				try {
					const value = unwrap(action === "cancel" ? typeof sessionId === "string" && sessionId !== "" && typeof api.cancelGuardWaitingForSession === "function" ? await api.cancelGuardWaitingForSession(sessionId) : await api.cancelGuardWaiting() : await api.resumeGuard());
					seq.current += 1;
					store.sync(value.quota, Date.now());
					setGuard(value.guard ?? null);
				} catch (error) {
					setFailure(error instanceof Error && error.message !== "" ? error.message : t("guardActionFailed"));
				} finally {
					acting.current = false;
					setBusy(null);
				}
			};
			if (guard === null || !guard.enabled) return null;
			const waitingHere = typeof sessionId === "string" && sessionId !== "" ? guard.waitingBySession?.[sessionId] ?? 0 : 0;
			const running = session?.running === true;
			if (waitingHere === 0 && !(guard.paused && codex && running)) return null;
			const reasons = guard.reasons.map((reason) => t(reason === "fiveHour" ? "guardReasonFiveHour" : reason === "sevenDay" ? "guardReasonSevenDay" : "guardReasonQuotaError"));
			const waiting = waitingHere > 0 ? `${t("dockWaiting")} ${String(waitingHere)}` : null;
			const resumeAt = guard.resumeAt === null ? null : `${t("guardResumeAt")} ${new Date(guard.resumeAt).toLocaleTimeString()}`;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: GuardBanner_module_css_default.banner,
				"aria-label": t("guardTitle"),
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: GuardBanner_module_css_default.body,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: GuardBanner_module_css_default.head,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("guardTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								role: "status",
								className: GuardBanner_module_css_default.status,
								children: [t("dockPaused"), reasons.length > 0 ? ` (${reasons.join(" / ")})` : ""]
							})]
						}),
						waiting !== null || resumeAt !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: GuardBanner_module_css_default.meta,
							children: [waiting !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: waiting }) : null, resumeAt !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: resumeAt }) : null]
						}) : null,
						failure !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: GuardBanner_module_css_default.error,
							role: "alert",
							children: failure
						}) : null
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: GuardBanner_module_css_default.actions,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
						variant: "outline",
						size: "sm",
						disabled: busy !== null || waitingHere === 0,
						onClick: () => {
							act("cancel");
						},
						children: busy === "cancel" ? t("working") : t("dockCancelWaiting")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Button, {
						variant: "primary",
						size: "sm",
						disabled: busy !== null,
						onClick: () => {
							act("resume");
						},
						children: busy === "resume" ? t("working") : t("dockResumeNow")
					})]
				})]
			});
		}
		//#endregion
		//#region \0codex-css:src/client/ResetToast.module.css.mjs
		const css = "._2CAs2G_toast{z-index:1100;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-toast-bg);width:max-content;max-width:min(640px,100vw - 48px);color:var(--dsw-alias-toast-label);box-shadow:var(--dsw-shadow-lv3);pointer-events:none;align-items:center;gap:10px;padding:12px 16px;font-size:14px;line-height:22px;animation:.16s ease-out _2CAs2G_reset-toast-in,1s 7s forwards _2CAs2G_reset-toast-out;display:flex;position:fixed;top:40px;left:50%;transform:translate(-50%)}._2CAs2G_text{overflow-wrap:anywhere;min-width:0}@keyframes _2CAs2G_reset-toast-in{0%{opacity:0;transform:translate(-50%,-6px)}to{opacity:1;transform:translate(-50%)}}@keyframes _2CAs2G_reset-toast-out{to{opacity:0;visibility:hidden}}@media (prefers-reduced-motion:reduce){._2CAs2G_toast{animation:1s 7s forwards _2CAs2G_reset-toast-out}}";
		const tagId = "dsh-codex-oauth/ResetToast.module.css";
		if (typeof document !== "undefined") {
			const existing = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]");
			const tag = existing ?? document.createElement("style");
			if (tag.textContent !== css) tag.textContent = css;
			if (!existing) {
				tag.dataset.plugin = "dsh-codex-oauth";
				tag.dataset.pluginCss = tagId;
				document.head.appendChild(tag);
			}
		}
		var ResetToast_module_css_default = {
			"reset-toast-in": "_2CAs2G_reset-toast-in",
			"reset-toast-out": "_2CAs2G_reset-toast-out",
			"text": "_2CAs2G_text",
			"toast": "_2CAs2G_toast"
		};
		//#endregion
		//#region src/client/ResetToast.tsx
		/**
		* New-forecast toast, registered in the shell overlay. It renders inside the
		* host's overlay slot (no body portal) and auto-dismisses after its hold time.
		*
		* @module dsh-codex-oauth/client/ResetToast
		*/
		const HOLD_MS = 8e3;
		function ResetToast({ store, t }) {
			const { notice, dismissNotice } = useReset(store);
			const sequence = notice?.sequence ?? null;
			(0, react.useEffect)(() => {
				if (sequence === null) return void 0;
				const timer = setTimeout(dismissNotice, HOLD_MS);
				return () => {
					clearTimeout(timer);
				};
			}, [sequence, dismissNotice]);
			if (notice === null) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: ResetToast_module_css_default.toast,
				role: "alert",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: ResetToast_module_css_default.text,
					children: toastText(notice.prediction, t)
				})
			}, notice.sequence);
		}
		//#endregion
		//#region src/client/ErrorBoundary.tsx
		/**
		* Keep one throwing card from taking the settings dialog with it.
		*
		* A slot entry's component is rendered by the host's own tree, so an exception
		* during render propagates into the dialog that owns the slot and the user
		* loses the whole page — not just this card. The boundary is deliberately the
		* smallest thing that can work: it renders the failure in place, in the
		* card's own words, and offers nothing it cannot deliver.
		*
		* @module dsh-codex-oauth/client/ErrorBoundary
		*/
		/**
		* Render `children`, or the failure that replaced them.
		*
		* React only routes render-time throws to the nearest boundary in the same
		* tree; this is that boundary for one card, and it is per-entry so a broken
		* Codex card cannot affect any other provider's row.
		*/
		var CardErrorBoundary = class extends react.Component {
			state = { message: null };
			/**
			* @param error - what the subtree threw.
			* @returns the state that replaces the subtree.
			*/
			static getDerivedStateFromError(error) {
				return { message: error instanceof Error ? error.message : String(error) };
			}
			/**
			* Report the failure where a developer can see it.
			* @param error - what the subtree threw.
			* @param info - React's component stack.
			*/
			componentDidCatch(error, info) {
				console.warn("[dsh-codex-oauth] the Codex sign-in card failed to render", error, info.componentStack);
			}
			/**
			* @returns the card, or its failure notice.
			*/
			render() {
				const { labels, children } = this.props;
				const { message } = this.state;
				if (message === null) return children;
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: CodexSignIn_module_css_default.root,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.error,
						children: `${labels.title}：${message}`
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: CodexSignIn_module_css_default.actions,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: CodexSignIn_module_css_default.hint,
							onClick: () => this.setState({ message: null }),
							children: labels.retry
						})
					})]
				});
			}
		};
		//#endregion
		//#region src/client/locales.ts
		/**
		* The card's two dictionaries.
		*
		* Written to one rule: every line has to answer "so what?". A state says what
		* is true, a failure says what happened and what to do about it, and anything
		* a user cannot act on does not appear at all. The one exception is the
		* advanced note about the profile route, which is only rendered when the host
		* actually reports the route missing — a state the user can fix.
		*
		* @module dsh-codex-oauth/client/locales
		*/
		/** The locale namespace this plugin registers its dictionaries under. */
		const NS = "codex-oauth";
		const zh = {
			nav: "Codex 登录",
			quota: "Codex 剩余额度",
			quotaColors: "颜色随用量变化",
			quotaColorsHint: "剩余超过 50% 为绿色，降至 50% 变橙，降至 20% 变红。",
			colorUnsaved: "无法保存颜色设置，本次选择仅在当前页面生效。",
			testConnection: "测试连接",
			testHint: "测试仅查询额度，不发送模型请求。",
			testing: "正在测试连接…",
			quotaConnected: "额度接口连接成功",
			guardTitle: "额度重置后自动接续",
			guardEnable: "额度不足时暂停新的 Codex 请求，重置后自动接续",
			guardFiveHour: "5 小时阈值（剩余 %）",
			guardSevenDay: "7 天阈值（剩余 %）",
			guardHint: "剩余额度达到或低于阈值时暂停新的 Codex 请求；额度重置或恢复到阈值以上后自动接续。暂停期间至少每小时重新检查一次额度，因此重置提前时会更早接续。已经在进行的请求不会被中断。阈值设为 0% 时，根据模型请求返回的额度耗尽错误识别。",
			guardSaved: "自动接续设置已保存。",
			guardPaused: "已暂停，等待额度重置",
			guardIdle: "未暂停",
			guardResumeAt: "预计恢复",
			guardReasonFiveHour: "5 小时额度达到阈值",
			guardReasonSevenDay: "7 天额度达到阈值",
			guardReasonQuotaError: "模型请求返回额度耗尽",
			guardInvalid: "阈值需为 0 到 100 的数字。",
			dockPaused: "额度不足，新的 Codex 请求已暂停",
			dockWaiting: "等待接续的请求",
			dockCancelWaiting: "取消等待",
			dockResumeNow: "立即接续",
			guardActionFailed: "操作未完成，请重试。",
			remaining: "剩余",
			primary: "主要额度",
			secondary: "次要额度",
			day: "天",
			hour: "小时",
			minute: "分钟",
			second: "秒",
			resetsIn: "距重置",
			resetDue: "等待额度更新",
			noReset: "暂未提供重置时间",
			refreshed: "更新于",
			refresh: "刷新额度",
			refreshing: "正在刷新…",
			quotaSignedOut: "请在「账号菜单 → 设置 → Codex 登录」中登录。",
			quotaExpired: "授权已过期。使用 Codex 后刷新额度，或重新登录。",
			quotaLimited: "查询过于频繁，请稍后刷新。",
			quotaUnavailable: "暂时无法读取额度，请稍后刷新。",
			title: "OpenAI Codex",
			subtitle: "ChatGPT Plus / Pro 订阅",
			signedIn: "已登录",
			signedOut: "未登录",
			account: "账号",
			plan: "套餐",
			expires: "登录有效期至",
			unknown: "未知",
			planPlus: "Plus",
			planPro: "Pro",
			signIn: "使用 ChatGPT 账号登录",
			signInHint: "用已有的 ChatGPT 订阅登录，不需要 API Key。",
			signingIn: "等待浏览器完成登录…",
			stepInBrowser: "在浏览器里打开下面的地址，输入设备代码：",
			openPage: "打开授权页面",
			copyCode: "复制代码",
			copyLink: "复制链接",
			copied: "已复制",
			browserOpening: "授权页面会在新标签页打开。如果没有自动打开，点下面的链接，或复制后手动打开。",
			submit: "提交",
			cancel: "取消登录",
			signOut: "退出登录",
			signOutConfirm: "退出后需要重新登录才能继续使用 Codex 模型。确定退出吗？",
			checking: "正在读取登录状态…",
			connecting: "正在连接 Harness…",
			namespaceMissing: "连不上 Harness 的登录服务（codexAuth）。插件已加载，但主进程没有把接口挂上——请把控制台里 [dsh-codex-oauth] 开头的日志发出来。",
			working: "处理中…",
			done: "登录成功。",
			cancelled: "已取消登录，没有产生任何凭证。",
			failed: "登录没有完成",
			seamsMissing: "Harness 的授权或凭证服务没有挂载，这台机器上无法完成登录。",
			flowMissing: "当前的 Harness 版本没有为 Codex 注册登录入口，无法发起登录。这通常意味着 llm-pi-ai 未挂载，或它的目录里没有 openai-codex。",
			routeMissingTitle: "Codex 路由尚未在配置里声明",
			routeMissing: "登录本身可以完成，但 Harness 还不会把请求发给 Codex——profile 里缺少 llm-pi-ai 的 providers[\"openai-codex\"]。在「模型」设置里添加该供应商（留空即用订阅登录，不需要 API Key），然后回到这里。",
			retry: "重试",
			resetTitle: "Codex 重置动态",
			resetEnable: "Codex 重置动态",
			resetSubtitle: "公开社区预报与发放历史，仅供参考",
			resetDisabledHint: "默认关闭；开启后才会读取公开信源，并在新预测出现时提醒。",
			resetSettingInvalid: "重置动态设置无效。",
			resetSettingSaveFailed: "重置动态设置保存失败，请检查 DSH 配置目录是否可写。",
			resetRefresh: "刷新动态",
			resetRefreshing: "正在刷新…",
			resetUpdated: "更新于",
			resetStale: "当前显示最近一次保存的快照，部分来源可能尚未更新。",
			resetUnavailable: "暂时读不到重置动态，稍后再试。",
			resetLoading: "正在读取公开重置信源…",
			resetNoPrediction: "目前没有待执行公告或新预测，等待新消息。",
			resetPredictionTitle: "下一次重置",
			resetKindScheduled: "待执行公告",
			resetKindWatch: "社区观察",
			resetKindExpected: "独立站点预测",
			resetReferenceDeadline: "参考截止时间",
			resetExpectedBefore: "预计不晚于",
			resetWindow: "观察窗口",
			resetExpectedBy: "预计在这个时段前",
			resetExpectedAfter: "预计从此时段起",
			resetTimeUnknown: "来源没有给出可换算的时间",
			resetOtherForecasts: "其他来源的预报",
			resetProbability: "来源预测概率",
			resetConfidenceLow: "时间研判：低",
			resetConfidenceMedium: "时间研判：中",
			resetConfidenceHigh: "时间研判：高",
			resetViewOriginal: "查看原文",
			resetHistoryTitle: "发放历史",
			resetHistoryDate: "日期",
			resetHistoryType: "类型",
			resetHistorySource: "原文",
			resetHistoryTotal: "条记录",
			resetHistoryTotalOne: "条记录",
			resetShowMore: "展开更多",
			resetShowLess: "收起",
			resetKindRegular: "常规重置",
			resetKindBanked: "备用额度",
			resetKindOther: "其他记录",
			resetNoHistory: "还没有可显示的历史记录。",
			resetStatsAverage: "近期平均间隔",
			resetStatsLast: "距上次重置",
			resetStatsDays: "天",
			resetStatsDaysOne: "天",
			resetSourcesTitle: "信源状态",
			resetSourceEvents: "条可见历史",
			resetSourceEventsOne: "条可见历史",
			resetSourceStale: "缓存较旧",
			resetSourceFailed: "不可用",
			resetToggleTitle: "新预测提醒",
			resetToggleHint: "收到新的待执行公告或预测时，在页面顶部弹出提醒。首次读取只建立基线，不会补弹旧预报。",
			resetToastPrefix: "Codex 重置新预测",
			resetDisclaimer: "公开社区数据与预测，不代表 OpenAI 官方承诺，也不代表个人额度到账时间。"
		};
		const en = {
			nav: "Codex sign-in",
			quota: "Codex remaining quota",
			quotaColors: "Color by usage",
			quotaColorsHint: "Green above 50% remaining, orange at 50%, red at 20% or less.",
			colorUnsaved: "Could not save this setting. It applies only to the current page.",
			testConnection: "Test connection",
			testHint: "The test checks quota without sending a model request.",
			testing: "Testing connection…",
			quotaConnected: "Quota service connected",
			guardTitle: "Auto-resume after quota reset",
			guardEnable: "Hold new Codex requests when quota is low and resume after reset",
			guardFiveHour: "5-hour threshold (remaining %)",
			guardSevenDay: "7-day threshold (remaining %)",
			guardHint: "New Codex requests pause when remaining quota reaches or falls below a threshold, and resume automatically after the quota resets or recovers above it. While paused, quota is re-checked at least hourly so an earlier reset resumes sooner. In-flight requests are not interrupted. At 0%, quota-exhaustion errors returned by model requests are the trigger.",
			guardSaved: "Auto-resume settings saved.",
			guardPaused: "Paused until quota resets",
			guardIdle: "Not paused",
			guardResumeAt: "Expected resume",
			guardReasonFiveHour: "5-hour quota reached threshold",
			guardReasonSevenDay: "7-day quota reached threshold",
			guardReasonQuotaError: "Model request reported quota exhaustion",
			guardInvalid: "Thresholds must be numbers from 0 to 100.",
			dockPaused: "Quota is low — new Codex requests are paused",
			dockWaiting: "Requests waiting",
			dockCancelWaiting: "Cancel waiting",
			dockResumeNow: "Resume now",
			guardActionFailed: "Action failed. Try again.",
			remaining: "Remaining",
			primary: "Primary limit",
			secondary: "Secondary limit",
			day: "d",
			hour: "h",
			minute: "m",
			second: "s",
			resetsIn: "Resets in",
			resetDue: "Awaiting updated quota",
			noReset: "Reset time unavailable",
			refreshed: "Updated",
			refresh: "Refresh quota",
			refreshing: "Refreshing…",
			quotaSignedOut: "Sign in under Account menu → Settings → Codex sign-in.",
			quotaExpired: "Authorization expired. Refresh after using Codex or sign in again.",
			quotaLimited: "Too many requests. Refresh later.",
			quotaUnavailable: "Quota unavailable. Refresh later.",
			title: "OpenAI Codex",
			subtitle: "ChatGPT Plus / Pro subscription",
			signedIn: "Signed in",
			signedOut: "Not signed in",
			account: "Account",
			plan: "Plan",
			expires: "Sign-in valid until",
			unknown: "Unknown",
			planPlus: "Plus",
			planPro: "Pro",
			signIn: "Sign in with ChatGPT",
			signInHint: "Uses the ChatGPT subscription you already have. No API key needed.",
			signingIn: "Waiting for the browser to finish…",
			stepInBrowser: "Open this address in your browser and enter the device code:",
			openPage: "Open authorization page",
			copyCode: "Copy code",
			copyLink: "Copy link",
			copied: "Copied",
			browserOpening: "The authorization page opens in a new tab. If it did not, use the link below or copy it.",
			submit: "Submit",
			cancel: "Cancel sign-in",
			signOut: "Sign out",
			signOutConfirm: "After signing out you will need to sign in again to use Codex models. Sign out?",
			checking: "Reading sign-in state…",
			connecting: "Connecting to Harness…",
			namespaceMissing: "Cannot reach the Harness sign-in service (codexAuth). The plugin loaded, but the host did not publish the interface — please share the console lines starting with [dsh-codex-oauth].",
			working: "Working…",
			done: "Signed in successfully.",
			cancelled: "Sign-in cancelled. Nothing was stored.",
			failed: "Sign-in did not finish",
			seamsMissing: "This Harness has no authorization or credential service mounted, so signing in is not possible here.",
			flowMissing: "This Harness build registered no sign-in flow for Codex, so one cannot be started. That usually means llm-pi-ai is not mounted, or its catalog ships no openai-codex.",
			routeMissingTitle: "The Codex route is not declared yet",
			routeMissing: "Signing in will work, but Harness still will not route requests to Codex: the profile declares no providers[\"openai-codex\"] for llm-pi-ai. Add that provider in Models settings (leave it empty — the subscription sign-in needs no API key), then come back.",
			retry: "Retry",
			resetTitle: "Codex reset radar",
			resetEnable: "Codex reset radar",
			resetSubtitle: "Public community forecasts and reset history, for reference only",
			resetDisabledHint: "Off by default. Turn on to read public sources and get alerts for new forecasts.",
			resetSettingInvalid: "The reset radar setting is invalid.",
			resetSettingSaveFailed: "Could not save the reset radar setting. Check that the DSH config directory is writable.",
			resetRefresh: "Refresh",
			resetRefreshing: "Refreshing…",
			resetUpdated: "Updated",
			resetStale: "Showing the latest saved snapshot; some sources may be behind.",
			resetUnavailable: "Reset updates are unavailable right now. Try again shortly.",
			resetLoading: "Reading public reset sources…",
			resetNoPrediction: "No upcoming announcement or forecast right now. Waiting for news.",
			resetPredictionTitle: "Next reset",
			resetKindScheduled: "Announced reset",
			resetKindWatch: "Community watch",
			resetKindExpected: "Independent forecast",
			resetReferenceDeadline: "Reference deadline",
			resetExpectedBefore: "Expected before",
			resetWindow: "Watch window",
			resetExpectedBy: "Expected by",
			resetExpectedAfter: "Expected after",
			resetTimeUnknown: "The source gave no machine-readable time",
			resetOtherForecasts: "Other forecasts",
			resetProbability: "Source probability",
			resetConfidenceLow: "Time assessment: low",
			resetConfidenceMedium: "Time assessment: medium",
			resetConfidenceHigh: "Time assessment: high",
			resetViewOriginal: "View original",
			resetHistoryTitle: "Reset history",
			resetHistoryDate: "Date",
			resetHistoryType: "Type",
			resetHistorySource: "Post",
			resetHistoryTotal: "records",
			resetHistoryTotalOne: "record",
			resetShowMore: "Show more",
			resetShowLess: "Show less",
			resetKindRegular: "Usage reset",
			resetKindBanked: "Banked reset",
			resetKindOther: "Other record",
			resetNoHistory: "No reset history available yet.",
			resetStatsAverage: "Recent average interval",
			resetStatsLast: "Since last reset",
			resetStatsDays: "days",
			resetStatsDaysOne: "day",
			resetSourcesTitle: "Sources",
			resetSourceEvents: "visible records",
			resetSourceEventsOne: "visible record",
			resetSourceStale: "stale",
			resetSourceFailed: "unavailable",
			resetToggleTitle: "New forecast alerts",
			resetToggleHint: "Shows a banner at the top of the page when a new announcement or forecast arrives. The first read only sets a baseline; existing forecasts are not re-announced.",
			resetToastPrefix: "New Codex reset forecast",
			resetDisclaimer: "Public community data and predictions; not an OpenAI commitment and not your account delivery time."
		};
		/**
		* Bind one dictionary lookup to a locale service.
		*
		* The service's own `bind` returns a function typed against an open string
		* key; this narrows it so a typo in a key is caught at build time instead.
		* @param bind - the dictionary lookup the locale service returned.
		* @returns a lookup restricted to {@link MessageKey}.
		*/
		function bindMessages(bind) {
			return (key) => bind(key);
		}
		//#endregion
		//#region src/client/index.ts
		/**
		* dsh-codex-oauth — browser entry.
		*
		* ## The seat
		*
		* The card is its own `settings.section`, so it appears in the settings sidebar
		* as **Codex sign-in**.
		*
		* It was first written into `settings.models.provider-card`, the keyed slot the
		* Models page renders inside each provider row. That seat is contextually right
		* and was rejected on contact with a user: those rows are the API-key editor,
		* and a subscription sign-in sitting inside one reads as part of that editor —
		* as if the ChatGPT login were an alternative way to fill in the same field. It
		* is not; it is a different thing that happens to configure the same route.
		*
		* The section seat also drops a whole class of silent failure. The provider-card
		* seat is keyed by the row's `settingsNs` (`llm-pi-ai`, derived from the loader
		* entry id), so a profile that renames that row loses the card with no error
		* anywhere; and the row itself only exists once the route is declared. A
		* section is declared by the shell and keyed by nothing.
		*
		* One host-contract fact this file still depends on:
		*
		* - The page's module table — not a package this bundle could depend on — is
		*   where `@deepseek-ai/dsh-client-ui-primitives/client` comes from (it is one of the
		*   platform seed words). The gate below turns a host that renamed one of the
		*   primitives into a missing card instead of a blank settings dialog.
		*
		* ## Why registration does not wait for the Remote namespace
		*
		* The first version nested the slot registration inside
		* `ctx.inject(['remote:codexAuth'], …)`, so nothing was registered until
		* `$mount` had resolved and the namespace service existed. That is one async
		* step too many in front of the only thing the user can see: if the mount fails
		* — for any reason, including one this plugin has not anticipated — the plugin
		* produces no card, no entry and no explanation. Silence is indistinguishable
		* from "not installed", and it is the worst available outcome.
		*
		* Registration now depends only on `slots` and `locale`, both declared in
		* `inject` above. The card resolves the namespace lazily through `ctx.get` and
		* says what it is waiting for while it does, so every failure has a visible
		* shape. The breadcrumbs below exist for the same reason: they make the console
		* answer "did this bundle even run".
		*
		* @module dsh-codex-oauth/client
		*/
		/** This plugin's own name. Also the prefix of every line this file logs. */
		const name = "codex-oauth";
		/** Prefix for the breadcrumbs; grepping the console for it finds all of them. */
		const TAG = "[dsh-codex-oauth]";
		const inject = [
			"slots",
			"locale",
			"remote"
		];
		/** The slot: one page in the settings sidebar. */
		const SLOT = "settings.section";
		const TOOLBAR = "conversation.input.right";
		const DOCK = "conversation.input.dock";
		/** This section's id, and the order it takes among the built-in sections. */
		const SECTION_ID = "codex-oauth";
		const SECTION_ORDER = 14;
		/**
		* Register the card.
		* @param ctx - the client context carrying the slots, locale and remote seams.
		*/
		function apply(ctx) {
			console.info(`${TAG} client apply`);
			const missing = missingPrimitives(_deepseek_ai_dsh_client_ui_primitives_client);
			if (missing.length > 0) {
				console.warn(`${TAG} this host's ui-primitives module is missing ${missing.join(", ")}; the Codex sign-in card is disabled rather than allowed to blank the settings dialog`);
				return;
			}
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "codex-oauth: dictionaries");
			const lookup = ctx.locale.bind(NS);
			const t = bindMessages(lookup);
			const remoteName = `remote:${NAMESPACE}`;
			const getApi = () => ctx.get(remoteName);
			const getModelDirectories = () => ctx.get("modelDirectories");
			const store = createQuotaStore(async () => {
				const api = getApi();
				return api ? unwrap(await api.quota()) : { state: "unavailable" };
			}, async () => {
				const api = getApi();
				if (!api) return { state: "unavailable" };
				return unwrap(typeof api.refreshQuota === "function" ? await api.refreshQuota() : await api.quota());
			}, async () => {
				const api = getApi();
				if (!api || typeof api.cachedQuota !== "function") return null;
				return unwrap(await api.cachedQuota());
			});
			const resetStore = createResetStore(async () => {
				const api = getApi();
				if (!api || typeof api.resetRadar !== "function") throw new Error("reset radar API unavailable");
				return unwrap(await api.resetRadar());
			}, async () => {
				const api = getApi();
				if (!api || typeof api.refreshResetRadar !== "function") throw new Error("reset radar API unavailable");
				return unwrap(await api.refreshResetRadar());
			}, async (enabled) => {
				const api = getApi();
				if (!api || typeof api.setResetEnabled !== "function") throw new Error("reset radar API unavailable");
				return unwrap(await api.setResetEnabled(JSON.stringify({ enabled })));
			});
			ctx.effect(() => {
				let dispose;
				let unloaded = false;
				ctx.remote.$mount(CONTRIBUTION).then((off) => {
					console.info(`${TAG} Remote namespace ${JSON.stringify(NAMESPACE)} mounted`);
					if (unloaded) off();
					else dispose = off;
				}).catch((error) => {
					console.warn(`${TAG} could not mount the ${NAMESPACE} Remote namespace`, error);
				});
				return async () => {
					unloaded = true;
					await dispose?.();
				};
			}, "codex-oauth: Remote contribution");
			ctx.slots.inject(SLOT, () => {
				console.info(`${TAG} slot ${JSON.stringify(SLOT)} is declared; adding the ${SECTION_ID} section`);
				return ctx.slots.register({
					name: SLOT,
					id: SECTION_ID,
					order: SECTION_ORDER,
					label: () => lookup("nav"),
					locale: NS,
					inject: () => ({ t: lookup })
				}, () => (0, react.createElement)(CardErrorBoundary, { labels: {
					title: t("failed"),
					retry: t("retry")
				} }, (0, react.createElement)(CodexSignIn, {
					getApi,
					t,
					store,
					resetStore
				})));
			});
			ctx.inject([remoteName], (scoped) => {
				scoped.slots.inject(TOOLBAR, () => scoped.slots.register({
					name: TOOLBAR,
					id: "codex-quota",
					order: 90,
					locale: NS,
					label: () => t("quota")
				}, (props) => (0, react.createElement)(CodexQuotaButton, {
					...props,
					store,
					t,
					getModelDirectories
				})));
				scoped.slots.inject(DOCK, () => scoped.slots.register({
					name: DOCK,
					id: "codex-oauth-resume",
					order: 30,
					locale: NS,
					label: () => t("guardTitle")
				}, (props) => (0, react.createElement)(GuardBanner, {
					...props,
					getApi,
					t,
					store,
					getModelDirectories
				})));
				scoped.slots.inject("shell.overlay", () => scoped.slots.register({
					name: "shell.overlay",
					id: "codex-oauth-reset-toast",
					order: 40,
					locale: NS,
					label: () => t("resetToastPrefix")
				}, () => (0, react.createElement)(ResetToast, {
					store: resetStore,
					t
				})));
			});
		}
		/**
		* Which primitives this bundle renders that the host module does not export.
		* @param mod - the host's ui-primitives module.
		* @returns the missing member names, empty when the host is compatible.
		*/
		function missingPrimitives(mod, required = REQUIRED_PRIMITIVES) {
			return required.filter((member) => mod[member] === void 0);
		}
		//#endregion
		exports.REQUIRED_PRIMITIVES = REQUIRED_PRIMITIVES;
		exports.apply = apply;
		exports.inject = inject;
		exports.missingPrimitives = missingPrimitives;
		exports.name = name;
		return module.exports;
	}
});
