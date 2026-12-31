# VERIFICATION

## DSH 0.4.0-rc.1 migration — `0.2.0-quota.0` (local branch `dsh-0.4.0-rc.1`, unreleased)

Checked on **2026-12-27**, then revised and re-verified on **2026-12-28** and **2026-12-29** after two
independent review rounds, merging origin/main's `0.1.2-quota.3` settings-quota
and `0.1.2-quota.5` optional-quota-colors features, and adding auto-resume after
quota reset (settings card, conversation banner and manual cancel/resume),
against the installed, packaged DSH **0.4.0-rc.1** (asar;
Node and embedded runtime **v24.22.3**, pnpm **12.4.2**) on Windows. This branch is
based on the zc quota fork and declares `engines.dsh: ^0.4.0-rc.1` and optional
host peers at the same version. It has **not been pushed or tagged**, and the live
desktop profile was not modified. Earlier sections in this file are historical
records for DSH 0.2/0.3 and do not describe this build.

**Changes needed for 0.4**

- Client Remote names now use the 0.4 spelling `remote:codexAuth` for both
  `ctx.inject` and `ctx.get`; UI primitives are imported from
  `@deepseek-ai/dsh-client-ui-primitives/client`.
- `tsdown.config.ts` and `scripts/preflight.mjs` declare the 0.4 platform seed
  modules (`react-dom`, `react-dom/client`, primitives `/client`); the bundle
  keeps React, react-dom and primitives external and inlines its own code/CSS.
- Development dependencies are on `0.4.0-rc.1`, Cordis 4.3.0, React/react-dom
  19.3.1 and zod 4.6.6. The descriptor test loads the 0.4 registry's **browser**
  export (`exports['./client'].browser`) and supplies its `zod` external, so
  the real browser bundle still validates our contribution.
- Windows `.cmd` shims are invoked through `cmd.exe /d /s /c` with quoted and
  escaped arguments (`scripts/win-command.mjs`) instead of `shell: true`;
  tests and `stage-verify` use this helper, so TEMP or checkout paths with
  spaces are not split into separate arguments. The packaging test skips
  cleanly when npm or pnpm is absent from PATH.
- Review follow-ups also moved the quota signed-out message to the 0.4
  account-menu settings path (`账号菜单 → 设置 → Codex 登录` /
  `Account menu → Settings → Codex sign-in`), refreshed the 0.4 platform
  seed list, removed an unused release-age exemption, and noted in README/INSTALL
  that the GitHub install ref resolves only after this branch is pushed.
- A full-code follow-up review fixed the repeated browser popup after sign-in
  and hardened the sign-in state machine: terminal attempts drop their notice
  and non-running views normalize it to null, while the card auto-opens the
  browser only for a live signed-out attempt; upstream error text is redacted
  (no echoed access/refresh tokens) and bounded; cancel waits for the upstream
  outcome instead of claiming cancellation during a credential commit; a
  failed status poll keeps polling; a prompt's own abort signal withdraws it
  without cancelling the attempt; and the route probe also recognizes
  standalone `llm-pi-ai-provider` rows. Preflight now catches drive-letter
  build paths and both quote styles, stage-verify checks port 1455 is free
  before the browser probe, and the packaged files include the README
  easter-egg image plus the build/test configuration.
- Ported origin/main's `0.1.2-quota.3` feature set onto the 0.4 line: a shared
  quota store between the settings page and the composer ring, the signed-in
  settings quota panel with **Test connection**, 5-hour window preference when
  present (lowest remaining otherwise), CSS style-tag refresh on reload, and
  the associated tests, screenshot and documentation. The DSH 0.4
  `remote:codexAuth` / `/client` wiring and the OAuth popup and state-machine
  fixes above are retained.
- Merged origin/main's `0.1.2-quota.5` optional quota colors feature onto the
  0.4 line: the local-storage **Color by usage** switch, green/orange/red tones
  for the ring, percentage and bars, and the associated styles, tests and
  screenshots. The branch version remains `0.2.0-quota.0`.
- Added auto-resume after quota reset, inspired by `dsh-save-money`'s
  `llm/stream` gate: a settings switch plus independent 5-hour and 7-day
  remaining-percentage thresholds. While paused, new `openai-codex` LLM requests wait at the
  `llm/stream` waterfall and continue after the quota window resets or the
  remaining quota recovers; in-flight requests are not aborted. At 0%
  thresholds, quota-exhaustion errors returned by model requests (`QUOTA` /
  `ACCOUNT_QUOTA` codes or ChatGPT usage-limit wording) are the primary
  trigger. Settings persist in `DSH_HOME/codex-oauth-guard.json`. Tests cover
  threshold pause/resume, error-driven pause, provider-only gating, the real
  Cordis waterfall, hourly re-check after an early reset, settings persistence
  and the UI form; stage-verify checks
  `setGuard` round-trip/validation/persistence, `resumeGuard` and
  `cancelGuardWaiting`, and the settings switch control. A conversation
  `conversation.input.dock` banner shows the pause, waiting count and actions;
  `tests/render.test.mjs` covers its controls and the guard tests cover manual
  resume/cancel waits, polling-resistant hourly/minute re-checks, manual resume
  after an error pause, settings persistence failure and iterator cleanup.
- Unified the quota source: the host `QuotaReader` keeps one in-memory
  snapshot shared by the settings page, composer ring and auto-resume guard.
  Normal reads reuse it for up to five minutes or until a window reset;
  concurrent and forced reads share one in-flight request; forced refreshes
  are limited to one per 10 seconds. Rate limiting and failures are gated
  host-side (429 with `Retry-After` or exponential backoff from one minute,
  capped at 15 minutes; expired grants 60 seconds; other failures 15 seconds).
  `quota()` serves the cached snapshot and the new `refreshQuota()` forces a
  read; committed results are pushed to the guard so UI/manual refreshes
  re-evaluate and release held requests immediately. The client's automatic
  timer still calls `quota()` and falls back to it on older hosts without
  `refreshQuota`; the explicit Test connection and quota-refresh buttons call
  `refreshQuota()`.
- Made the settings page reuse the shared snapshot on first paint: the new
  `cachedQuota()` Remote returns the host cache (or null) without starting a
  request, automatic refreshes keep existing values visible instead of showing
  a loading state, and only a cache miss waits for `quota()`. The settings page
  now uses one card/header/switch style across the account, quota and
  auto-resume sections; the color and guard switches both use the host
  `Switch`, and guard settings save automatically (the switch immediately,
  threshold inputs after a short valid-edit debounce) instead of a separate
  save button. The quota card also exposes an explicit **Refresh quota** button
  in its header (kept values stay visible while it runs), the client store
  re-syncs with the shared host source on window focus/visibility return, the
  auto-resume guard anchors its next refresh to `checkedAt` and checks an
  expired snapshot when a Codex stream completes, and all of these remain
  behind the 10-second manual gate, TTL/reset rules and failure/429 cooldowns.
- Added a two-tier adaptive quota TTL: while the guard is enabled and Codex
  stream activity was seen in the last 10 seconds (`ACTIVITY_WINDOW_MS`,
  refreshed on every streamed chunk), the effective TTL shrinks from five
  minutes to 60 seconds (`ACTIVE_REFRESH_MS`), and further to 30 seconds
  (`ACTIVE_TTL_MS`) when the latest ready snapshot is within 10 percentage
  points of a configured threshold (`NEAR_THRESHOLD_MARGIN`). The host
  `QuotaReader.read()` accepts a caller TTL, the service passes the guard's
  effective TTL to quota/guard reads, and the guard anchors its next refresh
  to the same TTL and reschedules earlier when activity starts. Timer-driven
  refreshes never fire while a wrapped Codex call is still in flight: they
  defer until every in-flight call has completed (the stream's terminal
  handler retries immediately, and a one-second safety-net timer covers an
  abandoned iterator), so quota is only re-read between calls. Idle periods
  beyond the activity window and a disabled guard keep the five-minute TTL;
  manual gates and exhaustion/failure cooldowns are unchanged.
- Strengthened quota-exhaustion recognition: the error-code list now also
  covers `USAGE_LIMIT*`, `QUOTA_EXCEEDED` and `INSUFFICIENT_QUOTA` codes; the
  noun-first pattern tolerates up to four filler words between "quota/usage
  limit" and "exceeded/exhausted/reached" (e.g. "The usage limit has been
  reached" — the production Codex error the strict pattern used to miss), a
  verb-first pattern covers "hit/reached your usage limit/quota", and "out of
  quota" joined the list. A negation guard keeps "quota has not been reached"
  from reading as exhaustion, and transient rate limits stay open.
- A failed request now forces an immediate quota re-read: recognized
  exhaustion keeps pausing and re-reading as before, and an unrecognized
  failure while the cached snapshot still clears every threshold also forces
  one re-read (the source TTL is bypassed; its 10-second minimum interval and
  cooldowns are kept), so the 0% error-driven gate closes even when the
  snapshot is stale. The guard's `readQuota` callback now passes `force`
  through to the service's shared reader.
- Made the composer ring follow the live model directory: a fresh session
  normally has `modelSelection.next === null` (its effective model is the
  catalog default held by the official model picker's `modelDirectories`
  service), and an in-flight provider switch is optimistic in that directory
  before the session projection echoes it. The ring now reads
  `modelDirectories.directoryFor(sessionId).store` (falling back to the
  `modelSelection` projection when that optional service is missing), so a
  Codex default shows the ring on a fresh session and switching to Codex shows
  it immediately. The host also warms the shared quota snapshot once when
  credentials become ready and after a completed sign-in; a signed-out warm-up
  is not committed, so it cannot create a failure cooldown before sign-in.
  `scripts/stage-verify.mjs` gained `--default-model <provider>/<model>` and
  scopes the settings nav lookup to the open dialog (the composer ring's
  accessible name also mentions Codex sign-in).
- Verified weekly-limit auto-resume ordering: the guard computes the resume
  point as the latest reset among all triggered windows, so an exhausted
  7-day window keeps Codex requests paused across an earlier 5-hour reset
  (including at 0% thresholds). A quota-exhaustion error naming a later retry
  point now extends an already-active window pause instead of being dropped.
  Regression tests cover both windows exhausted with the 5-hour reset first,
  an exhausted weekly window beside a healthy 5-hour window, and a later
  quota-error reset extending an active pause.
- Added the **Codex reset radar** and new-forecast alert: the host
  `ResetRadarReader` concurrently reads TIBO's documented public API
  (`/api/v1/status`, `/api/v1/resets`), Codex Resets' public API as the
  upstream fallback, and AI Reset Alert's static English page (parsed as data,
  no script execution). It merges TIBO's scheduled announcement, active watch
  and AI Reset Alert's independent forecast with provenance, keeps the latest
  40 records with translations, computes recent interval statistics, and
  returns a stable active-prediction signature. Reads are cache-first: public
  source payloads persist in `DSH_HOME/codex-oauth-reset-cache.json` for at most
  30 days and are served immediately while a background refresh runs.
  Automatic refreshes run at most once per endpoint every 5 minutes without an
  active forecast, or once per hour per endpoint while one exists; manual refreshes are
  capped at 10 requests per rolling minute per endpoint (6-second minimum
  spacing). Transient failures retry at most twice (1s and 2s backoff) within a
  round; JSON body timeouts are classified as `timeout` rather than invalid
  JSON; the client re-reads shortly after a cache-first snapshot flagged as
  `refreshing` so new data appears without waiting for the 30-second poll. The
  feature is **opt-in and off by default**: its host-wide switch persists in
  `DSH_HOME/codex-oauth-reset.json` as an `enabled` boolean; while off, the host
  makes no community request, aborts any in-flight refresh and deletes the
  in-memory snapshot plus the persisted cache. Turning it on starts at a fresh baseline so an existing prediction is
  not announced immediately. The redesigned settings card shows a removable
  header switch, the primary forecast, other sources, a compact history table
  with only date/type/original link (no record details), source cards, and the
  alert switch; the shell overlay renders an 8-second top banner when the
  signature changes after the baseline. The alert toggle and seen signature
  live in browser local storage and never include credentials.
  Unit tests cover normalization, dedupe, expiry, source fallback, cache-first
  background refresh, the 5-minute idle vs 1-hour active intervals, the
  per-endpoint 10 RPM manual cap, bounded transient retries, timeout-vs-JSON
  body classification, 30-day cache persistence/expiry/validation, AI page
  parsing and year rollover, the disabled snapshot and reset-settings
  validation/default-off/atomic persistence; host tests cover default-off (no
  fetch), enabling, invalid values, persistence across instances, cache reuse
  by a fresh service instance and disabling wiping the persisted cache; render tests cover the default-off card, the host
  switch, compact table without detail text, history expansion, forced refresh,
  baseline behaviour, a disabled alert switch and the overlay toast. Render tests
  also use the built client bundle, so the committed artifact is exercised.
  Two independent read-only subagent reviews (host/state and UI) followed; their
  confirmed findings were fixed: malformed AI hero links are contained to that
  source; original links require credential-free HTTPS on allow-listed hosts;
  failed history subrequests surface as a partial source problem; history is
  capped to 40 rows; initial RPC failures auto-retry with backoff and expose a
  retry button; disabled snapshots preserve the local baseline and clear live
  notices; alert disable clears a visible toast; history shows date only
  (`YYYY-MM-DD`), enforces three cells, right-aligns the header and exposes
  `aria-expanded`/`aria-controls`; source icons use warning/error states; host
  setting errors are localized; English plurals and key parity are enforced by
  type; screenshots cover default-off settings and the full enabled card.
- Fixed the auto-resume banner's width and scope after a user report: its CSS
  now matches the composer card width (`--dsh-composer-card-max-width` and
  `--dsh-composer-side-clearance`) and centers itself; the guard tracks
  `waitingBySession`, exposes `waitingBySession` in the guard view, and adds
  `cancelGuardWaitingForSession`. The banner mounts only when this session is
  running with `openai-codex` while the gate is paused, or when this session
  owns held requests; its waiting count and Cancel waiting action are scoped to
  that session. The model check reuses the model-directory/projection helper
  shared with the composer ring, and tests cover the CSS width rule, all
  visibility cases and per-session waiter/cancel behavior.
- Review follow-ups on `ee8c42d`: settings and conversation-banner status
  replies use a monotonic request sequence; a stale non-ready status reply
  cannot overwrite a newer ready quota; a forced client refresh during a
  background refresh is queued; guard refreshes carry a generation token so
  sign-in/configure supersede in-flight reads; credential reads share the
  10-second request deadline; a passed reset timestamp re-checks with a
  10-second floor; invalid threshold drafts reset on blur; the guard switch
  links its hint via `aria-describedby`; docs now describe the effective TTL
  and host-read gate accurately.

**Results**

- `pnpm run check` passed: host/client typecheck, build, and all preflight
  assertions (module loader, platform seed words, inlined CSS, no build paths).
- `pnpm test`: **175/175 passed** (including the Windows `.cmd` quoting test,
  the follow-up review regression tests, origin/main's settings-quota,
  shared-store, five-hour preference, style-refresh and optional quota-color
  tests, the quota auto-resume gate's threshold/error/gate/persistence/UI
  tests, the unified host quota source's cache, forced-refresh interval,
  reset/TTL expiry, 429 `Retry-After`/exponential backoff, expiry/failure
  cooldowns, subscriber isolation and guard wake-on-refresh tests, plus the
  cache-first paint, no-cache wait, quiet background refresh, unified switch,
  auto-save guard UI, quota-card manual refresh, focus re-sync,
  completed-stream due-refresh, caller-TTL, two-tier adaptive guard TTL, in-flight refresh deferral,
  strengthened recognition and error-driven forced re-read host integration tests, status-poll snapshot sync into
  the shared UI store, and the post-review regression tests for stale status
  ordering, guard poll/save races, failed-save revert, queued forced refresh,
  invalid threshold blur reset, refresh generations, passed-reset retries,
  invalidate without commit and invalid TTL fallback, the model-directory
  default/optimistic ring tests, the startup/sign-in quota warm-up tests, the
  weekly-limit resume-ordering tests, the reset-radar normalization, fallback,
  expiry, cache-first/background refresh, 5-minute/1-hour intervals, 10 RPM
  per-endpoint manual cap, bounded retries, timeout classification, 30-day
  persisted cache and AI HTML parsing tests, the disabled snapshot and
  reset-settings tests, the service aggregation/default-off/persistence/cache
  reuse/cache clearing and write-failure tests, the malformed-URL/allowlist/negative-badge/40-row-cap/
  history-failure regressions, the retry/baseline/notice tests, the
  reset-card switch/table/toast render tests, the cache-first refreshing
  quick re-read test, the guard-banner width rule, and
  the per-session waiter/visibility/cancel tests).
  `tests/packaging.test.mjs` ran the real
  DSH 0.4.0-rc.1 resolver for four packed cold starts (`hoisted`/`isolated` ×
  `autoInstallPeers` false/true) plus two linked-checkout cold starts, all
  without host packages or build scripts in the staging plugin.
- The full suite also passed with `TEMP`/`TMP` set to a directory containing
  a space, exercising the quoting fix end to end.
- Live probe against the real public sources on 2026-12-31: a cold cache-first
  read took 1.24s and a warm process re-read from the persisted cache took 6ms
  (183 KB cache file, all three sources `ok`, 40 history rows and 2
  predictions), with the background refresh still marked `refreshing`.
- Isolated `scripts/stage-verify.mjs` with `--browser --screenshot` passed all
  **45 checks** on 2026-12-31: 19 staging install/host checks, 11 OAuth-probe
  checks, and 15 real-browser checks (bundle execution, `remote:codexAuth`
  mount, `settings.section` registration, the Codex sign-in nav entry and
  signed-out card with auto-resume controls, the reset radar card mounting with
  its switch off by default, enabling it through the real host switch and seeing
  the public source strip plus the new-forecast switch, verifying the persisted
  `enabled=true` file in the isolated DSH_HOME, turning it off again and checking
  that the sources/alert control disappear and `enabled=false` is persisted, and
  the quota button beside the model picker after explicitly selecting an
  `openai-codex` model option). The screenshot step now restores the dialog's
  temporary overflow styles after capturing the taller card, so the following
  off-toggle click stays reachable. A second isolated run with
  `--default-model openai-codex/gpt-5.6-luna` passed **46/46**, adding the
  fresh-session Codex-default ring check without any model selection. Re-verified on 2026-12-31
  after the 30-day cache, cache-first background refresh, 5-minute/1-hour
  intervals, 10 RPM manual cap and bounded retries, using a fresh DSH_HOME with
  the switch toggled on and off during the browser check. Earlier run on 2026-12-29
  after the cache-first UI, unified settings cards and `cachedQuota` checks,
  with a fresh, non-existent source DSH_HOME, the built-in `--source empty`
  profile, and a spaced TEMP directory.
  Command used, with the bundled Node as `$DSH_NODE_EXECUTABLE`:

  ```sh
  ELECTRON_RUN_AS_NODE=1 DSH_HOME=<isolated-home> \
    "$DSH_NODE_EXECUTABLE" --expose-internals scripts/stage-verify.mjs \
    --dsh "$DSH_INSTALL_DIR/lib/bin.js" --source empty --browser \
    --screenshot assets/screenshot-settings.png --timeout 120000
  ```

  Add `--default-model openai-codex/gpt-5.6-luna` to override the staging
  profile's `agent-default-model` and run the fresh-session default-ring check.
  It first installs the packed `0.2.0-quota.0` tarball into a fresh staging
  profile. The OAuth probe stops at the relayed authorize URL / device-code
  prompt and cancels; no token exchange or network request to ChatGPT is made.
  Add `--screenshot assets/screenshot-settings.png` to regenerate the tracked
  default-off settings image from the signed-out, credential-free staging
  instance, and the full enabled reset card at the sibling `-reset.png` path
  (`assets/screenshot-settings-reset.png`); it overwrites those paths and fails
  the run if the settings dialog is not open; `--source empty` needs no
  pre-created profile files, and staging is created only after the source
  configuration has been validated.
- The 0.4 Settings UI lives under the account menu; the verifier dismisses the
  first-run onboarding dialog, opens the account menu, checks the nav and card
  (including the auto-resume controls), then targets an `openai-codex` option
  (`data-provider-id`), asserts it is selected, and asserts the quota toolbar
  appears. The staging home is kept only on a failed run or with `--keep`.
- Auto-resume behavior (including manual resume and cancelling held requests,
  plus the conversation banner's cancel/resume actions) was checked with simulated quota values/error messages
  and a real Cordis `llm/stream` waterfall in the host tests; the isolated
  verifier exercised the real `setGuard` round-trip/persistence and the
  settings controls. No live quota exhaustion or real model request was
  exercised, so end-to-end pause at a real 5-hour/7-day limit remains to be
  observed against a live account.
- No live ChatGPT sign-in, live quota fetch, or model inference was exercised.
  Desktop profile upgrades, publishing this branch or creating a tag remain
  unperformed; the GitHub install ref in the READMEs points at this branch and
  only works after the branch is pushed.

## Optional quota colors - 0.1.2-quota.5

`tests/render.test.mjs` checks the default neutral state, the 50% and 20%
thresholds, switching during a refresh, persistence and unavailable storage.
The 99% weekly-only case checks that the bundled CSS targets the ring strokes
and number directly with the popover open and closed. This checks CSS rules,
not visual contrast in the running desktop app. The user-provided screenshots
show the enabled switch and matching green ring, percentage and bar at 99%.

## Settings quota and connection test - 0.1.2-quota.3

Historical origin/main record from the DSH 0.2/0.3 line; this feature set is
ported to the DSH 0.4 branch documented above.

The settings page and composer share one quota request and refresh timer. The ring
prefers the five-hour window by duration, falling back to the lowest remaining
percentage if that window is missing. The connection test queries usage only.

`tests/render.test.mjs` checks both views, stale styles on reload, retry after
errors, sign-out during a request, and reauthentication. All automated account
and quota responses are simulated. The redacted settings image is user-provided,
not evidence of a model request.


## Linked checkout cold start - 0.1.2-quota.2

DSH **0.3.0-rc.4** resolves an external link's host imports through its declared peers.
Without them, removing development dependencies caused `ERR_MODULE_NOT_FOUND` on startup.
The three host imports are now optional peers to avoid installing private service copies.
This supersedes the no-peer declaration described in the historical checks below.

- `tests/packaging.test.mjs` installs the actual tarball offline (`hoisted` and `isolated`,
  with auto-installation of peers on and off) and tests two local links with and without
  development dependencies. Each case starts `tests/boot-profile.mjs` in a fresh process.
- The real DSH resolver imports the declared entry. Checks cover all three host modules,
  the Typert class identity, Remote method registration, `status()` and signed-out `quota()`.
  Authorization, settings and the credential store are simulated; no personal profile is used.
- Run `node --test tests/packaging.test.mjs` with npm and pnpm on PATH, `DSH_INSTALL_DIR`
  pointing to the host CLI package and `DSH_NODE_EXECUTABLE` to its runtime. Without
  `DSH_INSTALL_DIR` the six integration checks skip.
- `npm run check` and all 62 tests passed on the Desktop runtime (Node 24.21.0, pnpm 11.7.0).
  No real OAuth exchange, quota request or model call was made.

## Issue #3 regression — 2026-11-10

The distribution now has no runtime, optional, or peer dependencies and no
install/pack lifecycle builds. DSH packages are pinned development tools only;
the installed plugin imports the running host's service modules through DSH's resolver.
This prevents dependency shadowing across upgrades; it is not a promise that
future breaking host API changes will be compatible.

- `npm run check` passed; the existing 44 tests plus the new packaging test passed.
- The packaging test installs the actual tarball into four fresh profiles:
  `hoisted`/`isolated` × `autoInstallPeers` false/true. No DSH packages are installed,
  and both committed entry points are present with build scripts disabled.
- Actual host test: extracted Desktop **0.2.2-rc.1**, bundled Node **24.21.0**,
  pnpm **11.28.5**, disposable Web profiles outside the checkout and runtime trees.
  Both layouts pass `settings/describe`, `account/getState`, and `codexAuth/status`
  (`ready`, `routeConfigured`, `flowAvailable` true; `signedIn` false), without
  authorization incompatibility warnings or pending account services.
- Before the fix, the same host with hoisted dependencies disabled authorization
  **0.2.0-rc.2**, left account services pending, and returned
  `gateway/service-unavailable` from `account/getState`.
- Development unit tests use the pinned **0.2.0-rc.2** API packages; this is not a
  second full Desktop boot test. No Desktop UI, real OAuth, or model request was
  exercised for this fix. Existing personal profiles were not changed.
- `stage-verify` now installs an archive rather than `link:` and checks the built-in
  account RPC, so development dependencies cannot hide this regression. Its
  `--startup-only` run passed 11 checks on the same host (pnpm 12.4.2), including
  client bundle discovery and Models route visibility, without starting OAuth.
  Run `node scripts/stage-verify.mjs --dsh <extracted-cli> --startup-only` with
  the host's Node runtime to repeat this check.

The sections below retain the earlier **0.2.0-rc.2** verification record. Their
historical outputs and setup do not supersede the regression results above.

The list is split by who can do it. Everything in part 1 was run and is
reproducible. Part 2 needs a human and a real ChatGPT account, and is the only
thing standing between this build and "done".

---

## 1. Done, on this machine

Reproduce everything below with:

```bash
cd <this checkout>
npm run check && npm test
node scripts/stage-verify.mjs --dsh /tmp/dsh-asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js
```

### 1.1 Build and static checks — `npm run check`

```
ok   dsh.bundle.patch names the patch file
ok   dsh.client.platform is web
ok   exports["./client"] points at the bundle
ok   exports["."] default points at lib/index.js
ok   main points at lib/index.js
ok   peer @deepseek-ai/cordis admits the pinned ^4.0.4
ok   peer @deepseek-ai/dsh-authorization admits the pinned 0.2.0-rc.2
ok   peer @deepseek-ai/dsh-credentials admits the pinned 0.2.0-rc.2
ok   peer @deepseek-ai/dsh-typert-protocol admits the pinned 0.2.0-rc.2
ok   the patch inserts exactly one row
ok   the patch row id is codex-oauth
ok   the patch row names a relative built entry
ok   lib/index.js exists
ok   the host entry default-exports a class
ok   the host entry declares no static inject
ok   runtime dependency @deepseek-ai/dsh-authorization resolves
ok   runtime dependency @deepseek-ai/dsh-credentials resolves
ok   runtime dependency @deepseek-ai/dsh-typert-protocol resolves
ok   client/client.js exists
ok   the bundle registers itself through the page module loader
ok   the factory returns a CommonJS face
ok   the bundle exports apply/inject/name
ok   every client require is a platform seed word
ok   the stylesheet is inlined into the bundle
preflight: all checks passed
```

The original setup installed private runtime dependencies to satisfy imports.
That packaging caused Issue #3 and is superseded by host-owned module resolution
as described above. The output block is historical.

### 1.2 Tests — `npm test` (44 cases, five lanes)

- `tests/flow.test.mjs` — the grant projection: an absent record, an api-key
  record, a grant with no access token, a real pi-ai grant, a missing plan claim,
  a non-JWT access token, a non-numeric expiry, and account masking.
- `tests/host.test.mjs` — the service against stand-in seams in a real Cordis
  context: the five Remote markers, **every method driven through the traceable
  proxy `ctx.get()` returns**, seam readiness, an unmounted seam, the route probe
  (declared / missing / unreadable), notice and prompt relay, the second-sign-in
  case, answering with nothing pending, cancel, a flow failure, sign-out, and
  unload withdrawing a running attempt.
- `tests/client.test.mjs` — the built bundle loaded through a stand-in
  `window.__ModuleLoader__`: the five descriptors and their wire names, the keyed
  slot registration (`settings.models.provider-card`, key `llm-pi-ai`), the Codex
  row filter, and the missing-primitive gate.
- `tests/descriptors.test.mjs` — the Remote descriptors against the **real**
  `@deepseek-ai/dsh-typert-registry` browser bundle, mounted on a real Cordis
  context, so `ctx.typert.remotes.register` is the exact function the page calls.
  This lane exists because of a real failure: the first version declared every
  codec as `{ mode: 'strict' }`, which satisfies the gateway and is what the
  gateway's own docs describe, and which the reflection registry additionally
  requires to carry a `typeSymbol` and a `create()` factory. The throw happened
  inside `$mount`, the plugin caught it and logged a warning, and the user got a
  plugin that loaded, activated, claimed its seat correctly — and showed nothing.
  The lane does not restate the rules; it runs them.
- `tests/render.test.mjs` — the card **actually rendered**: jsdom, real React,
  real `react-dom`, and the real committed bundle. Twelve states and
  interactions —
  signed out, device code with copy, the browser-login notice (which must open
  the page and must NOT repeat upstream's false claim), the clipboard, the
  login-method choice, a typed answer reaching the host, signed in, an unmounted
  seam, a missing route (which must not disable sign-in), a failed flow, a
  throwing host call, and a non-Codex row rendering nothing.

  The host's atoms are stubbed with plain elements here, deliberately: the
  published primitives package statically pulls in shiki, katex and CSS Modules,
  which only resolve inside the page's bundler. What is under test is this
  plugin's component, and the gate around a host missing an atom is covered in
  the previous lane.

  Three real defects were found by this lane and fixed:
  - a `text`/`secret` prompt rendered a bare input with the question carried only
    on `aria-label`, so a sighted user saw a field with no idea what to type;
  - a device-code notice rendered its address only as a link's `href`. Device
    code is what the flow offers when the browser is somewhere else, so the
    address has to be readable text;
  - the browser-login notice repeated pi-ai's line *"A browser window should
    open. Complete login to finish."* Nothing in the harness opens one — that
    text is written for the Codex CLI, which does. The card opens the tab itself
    (once per URL, best effort), offers a copy-link beside the link, and says
    what to do if the tab did not open. The substitute is deliberate and is
    commented at the call site.

  It also cost two harness lessons worth keeping: React must be imported *after*
  the jsdom globals exist (a copy loaded earlier renders but never wires its
  event system, so `onChange`/`onSubmit` silently never fire), and jsdom
  implements no default action for a submit button, so the form has to be
  submitted directly.

### 1.3 Staging boot — `scripts/stage-verify.mjs` (26 checks)

A throwaway profile is built from the **real `desktop` profile's patch layer**,
given this bundle, and booted:

```
stage-verify: mirroring profile "desktop" from <DSH_HOME>
stage-verify: staging in /var/folders/…/dsh-stage-verify-XXXXXX
stage-verify: booting "codex-staging" on port 53262
  ok   the profile boots with this bundle in it
  ok   no entry failed to activate
  ok   the client bundle is in the page module graph
  ok   codexAuth/status answers
  ok   the one host call reports ready
  ok   the llm-pi-ai flow is registered for openai-codex
  ok   the profile declares the codex route
  ok   codexAuth/answer reaches the host method with its argument
  ok   codexAuth/signIn starts a real attempt
  ok   the flow's first question is relayed as a select
  ok   the login-method choices survive the relay
  ok   withdrawing the probe attempt settles it as cancelled
  ok   answering the login-method question is accepted
  ok   the authorize URL is relayed as a notice with no code
  ok   the follow-up question arrives as a text prompt
  ok   the loopback callback server is listening
  ok   the browser-branch attempt is withdrawn
  ok   cancelling releases the callback port
  ok   the browser bundle ran
  ok   its Remote namespace mounted
  ok   its settings section registered
  ok   the section appears in the settings nav
  ok   the card renders its signed-out state
  ok   the card offers a sign-in control
stage-verify: card screenshot written to <repo>/assets/screenshot-settings.png

stage-verify: this build installs and activates cleanly
```

### 1.4 The card in a real browser — `--browser`

The six checks in that last group are the only ones that exercise the **client**
half against a real platform: the module loader, the platform seed table, the
reflection registry, the slot ledger and React, in the browser they run in. Run
it with `--browser`, or `--screenshot <path>` to regenerate the README image.

This lane exists because of a failure nothing else could see. The first version
declared every Remote codec as `{ mode: 'strict' }`; the gateway accepts that,
and the reflection registry additionally requires a `typeSymbol` and a
`create()` factory. The throw happened inside `$mount`, the plugin caught it and
logged a warning, and the result was a plugin that loaded, activated, claimed
its seat correctly, and then rendered nothing at all — indistinguishable from
"not installed". Every host-side check passed throughout.

It also caught a defect the host cannot see: the plan row printed the JWT's raw
tier identifier — an underscore-joined enum like `self_serve_business_prolite` —
which makes a working card look broken. Unrecognised tiers are now formatted
from the identifier itself.

The staging home is isolated, so the committed screenshot is always taken with
no credential in reach — signed out, no account data, which is also the state a
new user sees.

### 1.5 A real sign-in, on this machine

The authorization has been completed once against OpenAI through this plugin.
What it left behind is objective:

```
~/.dsh/.credentials.yaml   contains a record at key  llm-pi-ai/openai-codex
                           kind: grant, payload of the pi-ai oauth shape
```

and reading that record back through the card — in a real browser — produces:

```
OpenAI Codex                          Signed in
Account              <8 chars>…<4 chars>        truncated on the host
Plan                 <tier>                    formatted from the claim
Sign-in valid until  2026-10-10T09:04:32Z
```

The account and tier are redacted here rather than reproduced; the shape is
what the card produced, and the truncation happens on the host, so the full
account id never crosses to the browser in the first place.

That is INTENT criteria 1, 2 and 6 satisfied end to end in the real application,
with the real flow, for a real account.

**Still outstanding: a request to a Codex model.** No session log on this machine
shows the provider being used, so it has not been exercised.

It boots with its **own `DSH_HOME`**, a fresh temporary directory, and mirrors
the profile it is told to mirror from the real one read-only. Before that split
the tool booted against the real home: it cleaned up the profile directory but
still wrote a session, a storage document and (on a signed-in run) a credential
there. The central promise — *it never touches your profile* — was true and
incomplete at the same time. A failed run now keeps its home and prints the path,
because the state that produced the failure is the evidence.

The last ten checks drive a **real** sign-in against the **real** flow, both
branches of it, and withdraw each one. That is safe by construction: everything
before the human acts is local. `openaiCodexOAuth.login()` asks which login
method you want before it does anything else; `createAuthorizationFlow()` builds
the authorize URL from locally generated PKCE and a locally generated state; and
the browser branch's callback server binds `127.0.0.1:1455`. **No request leaves
the machine** on either branch, and the device-code branch — the one that would
make a real request to `auth.openai.com` — is deliberately not driven.

What the probes buy is the whole interaction up to the point a human has to click
something:

- the first question reaches the wire as `kind: 'select'`, with the option ids
  `browser` and `device_code` intact — the shape the previous implementation
  rendered as a free-text field;
- answering it is accepted, and the browser branch then relays its authorize URL
  as a `url` notice with no `code`;
- the follow-up question arrives as a `kind: 'text'` prompt — the second of the
  two prompt shapes the card has to render, and otherwise untouched until a real
  login reaches it;
- the loopback callback server is genuinely listening, proven by its own
  `State mismatch` answer rather than by the port merely being open;
- cancelling settles the attempt as `cancelled` **and releases the port**. A
  listener leaked per attempt would be invisible from the UI and would break the
  second sign-in in the same session.

`codexAuth/status` answered, verbatim:

```json
{"ready":true,"signedIn":false,"accountId":null,"planType":null,"expiresAt":null,
 "routeConfigured":true,"flowAvailable":true,"flowLabel":"OpenAI Codex",
 "attempt":{"phase":"idle","notice":null,"prompt":null,"error":null}}
```

`flowLabel: "OpenAI Codex"` is read out of the flow `llm-pi-ai` registered — it is
not a string this plugin contains. Its presence is the proof that the plugin and
the built-in flow are talking about the same key.

The composed tree resolves the patch row to a real URL, which is what the
`./lib/index.js` spelling exists for:

```
# == dsh-codex-oauth
- id: codex-oauth
  name: >-
    file://<DSH_HOME>/profiles/<profile>/node_modules/dsh-codex-oauth/lib/index.js
```

### 1.4 Installed into `desktop`

- `~/.dsh/profiles/<profile>/package.json` — `dsh.profile.bundles` gained
  `dsh-codex-oauth`; the `link:` dependency was repointed at this directory.
- `~/.dsh/profiles/<profile>/cordis.patch.yml` — gained the `llm-pi-ai` row with a
  **keyless** `providers: { openai-codex: {} }`.
- Both files were backed up beside themselves as `*.bak-<epoch-ms>` before the
  edit.

**The application has not been restarted**, so this edit is not yet live. A
profile's `bundles` is composed at process start.

---

## 2. Needs a human

### 2.0 Restart, then look

- [ ] Quit and reopen DeepSeek Harness (a profile edit is not hot-reloadable).
- [ ] It starts normally — no "application failed to start" dialog. If it does
      not start, see §3.
- [ ] Settings → **Models** → the `openai-codex` row now carries the Codex card.

### 2.1 The card (INTENT criteria 1, 2, 6)

- [ ] The card shows **Not signed in**.
- [ ] It does **not** show the red "route is not declared" notice.
- [ ] Clicking **Sign in with ChatGPT** immediately shows the flow's first
      question — *Select OpenAI Codex login method* — as two buttons. No page
      refresh is needed.
- [ ] Choosing **Browser login** opens a browser and shows the authorization
      page; choosing **Device code login** shows a `XXXX-XXXX` code with a copy
      button and the verification URL.
- [ ] Completing the browser step flips the card to **Signed in** within about a
      second, showing a masked account, a plan tier, and an expiry — with no page
      refresh.
- [ ] DevTools → Network: the `/api` responses contain no `access`, `refresh`, or
      full account id. DevTools → Application: no token in storage.
- [ ] Cancelling mid-flow returns the card to Not signed in.

### 2.2 A real request (INTENT criterion 3 — the deciding one)

This is the only acceptance criterion still open. Everything else has been
exercised, most of it automatically.

- [ ] In the model picker, choose a Codex model (provider `openai-codex`).
- [ ] Send a message and **get a normal reply** — not 401/403, not "route is not
      authenticated".
- [ ] Send a second one, to rule out a one-off.

Installation succeeding, the card rendering, and `status()` answering are all
necessary conditions. **This is the one that decides.**

### 2.3 Refresh and sign-out (INTENT criteria 4, 5)

- [ ] After a Harness restart, a Codex request still succeeds (proxy evidence for
      refresh; a real wait for expiry is too slow to be practical, and must be
      labelled as proxy evidence if used).
- [ ] **Sign out** on the card returns it to Not signed in.
- [ ] A Codex request afterwards fails as unauthenticated rather than succeeding.
- [ ] The `llm-pi-ai/openai-codex` credential record is gone (check via the
      credentials surface — do not print token material).

### 2.4 Regression

- [ ] No other profile is touched: it has no codex rows.
- [ ] `~/.dsh/profiles/<profile>/cordis.patch.yml` differs from the backup only by
      the `llm-pi-ai` row; `package.json` only by the bundle line and the link.
- [ ] Light and dark themes both render the card legibly.
- [ ] No `slot entry crashed` in the browser console.

---

## 3. Rollback

If the application will not start after the restart, the bundle is the cause —
an unimportable bundle in `dsh.profile.bundles` fails the whole boot.

**From the dialog.** The failure dialog offers "disable third-party plugins,
back up the profile patch and restart". That restores the default bundles.

⚠️ That recovery rewrites `cordis.patch.yml` from the entries the running
instance had loaded, so rows that never loaded are lost. It writes a
`cordis.patch.yml.bak-<epoch-ms>` first — merge by id (backup as the base, keep
the newer UI values from the current file) rather than overwriting.

**By hand, which is surgical.** Edit `~/.dsh/profiles/<profile>/package.json` and
drop `"dsh-codex-oauth"` from `dsh.profile.bundles`. Leave the `link:`
dependency (harmless). Restart. Also available:

```
~/.dsh/profiles/<profile>/package.json.bak-<epoch-ms>
~/.dsh/profiles/<profile>/cordis.patch.yml.bak-<epoch-ms>
```

---

## 4. Known limits and open assumptions

1. **Upstream identifiers.** The flow key `llm-pi-ai/openai-codex`, the `oauth`
   method id, and pi-ai's grant shape are not public contracts. A change affects
   sign-in only; an already signed-in record keeps working, because the request
   path reads the payload through pi-ai.
2. **The card's seat is keyed.** It registers under `llm-pi-ai`, the loader entry
   id the bundled base composition declares, because that is the key the Models
   page passes down. A profile that renames that row loses the card.
3. **The device-code endpoints and `client_id`** belong to the official Codex CLI.
   Availability is upstream's.
4. **Shared OAuth session with the Codex CLI**, as above.
5. **The client descriptors are hand-written.** The Typert compiler is not
   present in this deployment, so `remote.$mount` is given descriptors and the
   host reflects the real contract from the Service signatures. The client gate
   only asserts `mode: 'strict'` markers on parameters; a future release that
   genuinely validates schemas would need generated descriptors instead. The
   symptom would be the card disappearing, and `scripts/stage-verify.mjs` is what
   catches it.
6. **Cordis hands a service to its caller through a traceable Proxy.** A
   `#private` field is unreachable through it and a plain field assignment lands
   on the proxy, not the service. This build uses readonly containers whose
   contents are mutated; `tests/host.test.mjs` drives every Remote method through
   `ctx.get()` so a regression here fails in CI rather than at boot.
7. **An attempt does not survive a reload.** Refreshing the page drops a sign-in
   in flight — a limitation of driving a request/response surface.
8. **The browser bundle must find own properties on the host module table.**
   tsdown wraps each external in `__toESM`, which copies own enumerable keys into
   a fresh namespace object. A stand-in that answers lazily — a `Proxy` with only
   a `get` trap — therefore hands the card `undefined`, because `ownKeys`
   forwards to an empty target. Test stand-ins must materialise the names, which
   is why both client lanes read the list the bundle publishes instead of
   restating it.
