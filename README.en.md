> **Thank you to the original author, [Liuqh233 (@callqh)](https://github.com/callqh),** for open-sourcing [dsh-codex-oauth](https://github.com/callqh/dsh-codex-oauth) and bringing Codex sign-in to DeepSeek Harness. This fork builds on that work with quota monitoring and a connection test.

# dsh-codex-oauth · Codex sign-in and quota monitoring for DeepSeek Harness

Sign in to OpenAI Codex with your ChatGPT Plus or Pro subscription, without an API key. This unofficial fork keeps the original OAuth flow, adds the features below, and adapts [zc1378273677-create's quota fork](https://github.com/zc1378273677-create/dsh-codex-oauth) to **DeepSeek Harness 0.4.0-rc.1** (`remote:codexAuth`, `/client` UI primitives, React 19 and `react-dom` platform modules, 0.4 dev dependencies and regression tests) while keeping OAuth and KEYLESS routing.

- **5-hour and 7-day quota:** The ring beside the model picker prioritizes the 5-hour window. Click it to see remaining percentages and reset countdowns for each window.
- **Color by usage:** Optionally color the ring, percentages and bars by remaining quota. Off by default.
- **Connection test:** Check the quota endpoint in **Account menu → Settings → Codex sign-in** without sending a model request.
- **One host quota source:** Settings, the composer ring and the auto-resume guard read one host snapshot. Concurrent reads coalesce, manual refreshes and rate-limit/failure cooldowns are enforced, and sign-out clears cached quota data.
- **Auto-resume after quota reset:** switch on holding new Codex LLM requests at configurable 5-hour and 7-day remaining thresholds; held requests continue after the quota resets, and a conversation banner offers Cancel waiting or Resume now. At 0%, the quota-exhaustion error returned by model requests is the trigger.
- **Reset radar and forecast alerts:** off by default; turn it on with the card switch. It aggregates public reset records and upcoming forecasts from TIBO, Codex Resets and AI Reset Alert, showing a compact history table, the next reset forecast and source freshness in settings. A new forecast pops a top-of-page banner; the first read only sets a baseline.

Based on [upstream v0.1.1](https://github.com/callqh/dsh-codex-oauth/commit/3a6d3fe440f90b9de2b47fb283898d5310887d18), this fork is maintained independently by [zc1378273677-create](https://github.com/zc1378273677-create) under the original [MIT license](LICENSE). It is not endorsed by upstream, OpenAI or DeepSeek. The signed-out screenshot and earlier integration results come from upstream. See [Security](SECURITY.md) for details on quota requests.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DSH%20tested-0.4.0--rc.1-4B6EF5)](https://github.com/deepseek-ai/deepseek-harness)

English | [中文](README.md)

Harness and pi-ai handle OAuth, credential storage and token refresh. The plugin starts sign-in and displays quota without storing a second copy of your token.

## Install the Desktop test build

In **Plugins → Add plugin**, enter this GitHub spec, confirm the source and enable it:

```text
github:zc1378273677-create/dsh-codex-oauth#dsh-0.4.0-rc.1
```

This branch is version `0.2.0-quota.0` and declares compatibility only with DSH `^0.4.0-rc.1`. Environments still using DSH 0.2/0.3 should keep the older `v0.1.2-quota.2` build; do not mix them.

> **Before installing:** until this branch is pushed, the GitHub spec above cannot be resolved. Push the branch first (see [VERIFICATION.md](VERIFICATION.md)), or install a local tarball/link instead.

Upstream and this fork share a package name. If an older copy is installed, check its source before removing it in Plugin Manager and installing this build. **Do not sign out to upgrade**: signing out deletes the stored grant.

In **Account menu → Settings → Models**, check for `openai-codex`. Add it only if missing and leave the API key blank for subscription sign-in. Fully quit and reopen Harness once to verify startup. For other installation methods and troubleshooting, see [INSTALL.en.md](INSTALL.en.md).

## Use

Open **Account menu → Settings → Codex sign-in**.

![Codex sign-in, not signed in (including auto-resume settings and the default-off Codex reset radar)](assets/screenshot-settings.png)

Press the button and pick a login method: **Browser login** (default — the page
opens in a new tab, the callback lands on `127.0.0.1:1455`) or **Device code**
for when the browser is on another machine.

After sign-in, the page shows your masked account, plan, sign-in expiry and remaining quota for each window. The quota card header has a **Refresh quota** button for a manual refresh at any time; **Test connection** asks for the same forced refresh and shows the result and update time. Within 10 seconds of the host's previous quota read, or while the endpoint is cooling down after a failure or rate limit, the host serves its cached snapshot instead. It checks the quota endpoint only, not model inference. **Sign out** deletes the credential.

### Remaining quota

Turn on **Color by usage** at the bottom of the quota card in **Settings → Codex sign-in**. By default the ring and bars use the theme's text color. When enabled, each window is green above 50% remaining, orange above 20% through 50%, and red at 20% or less. The switch setting is saved locally.

![Color by usage enabled in Codex settings with 99% of the 7-day quota remaining. Account details are redacted.](assets/settings-quota.webp)

When the model picker's effective model is `openai-codex` — including a fresh session's catalog default and an optimistic switch that has not yet been echoed by the server — the ring appears beside the picker immediately, and hides immediately when another provider is selected. It shows the **5-hour quota remaining** first. If the 5-hour window is missing, the ring shows the lowest remaining percentage across the available windows. Click the ring to see each window (for example, 5 hours and 7 days), its reset countdown, the last update time and a refresh button.

![The ring, 99% label and progress bar in the open quota panel all appear in green.](assets/codex-quota.webp)

Settings, the ring and the auto-resume guard share one host snapshot. The host warms that cache as soon as credentials are ready or sign-in completes (a signed-out warm-up commits nothing and starts no cooldown), so the first ring paint normally needs no online fetch. Opening the settings page or ring paints the host's cached snapshot immediately instead of waiting for a refresh; only a cache miss waits for the first read, and a due background refresh keeps the existing values visible. Normal reads happen every five minutes or at a window reset, and concurrent reads coalesce into one request; when auto-resume is enabled, Codex request activity was seen within the last 10 seconds (each streamed chunk refreshes the activity time in real time), and any window is within 10 percentage points of its threshold, the host TTL shortens to 60 seconds to catch a threshold crossing sooner (the 10-second manual gate and 429/failure cooldowns are unchanged), then returns to five minutes once activity has been silent for 10 seconds; automatic refreshes read the host snapshot (the host requests upstream only when the effective TTL — five minutes by default, or 60 seconds while active near a threshold — or a window reset has expired); returning focus to the window or foregrounding the page syncs the shared host snapshot immediately, a completed Codex stream checks an expired snapshot right away (inside the TTL the cache is still reused, so no extra upstream request is made), and status polls from the settings page and conversation banner feed the newest host snapshot to the UI, while manual refreshes force a query at most once every 10 seconds. A 429 response backs off by `Retry-After` (or from one minute exponentially, capped at 15 minutes); an expired grant cools down for 60 seconds and other failures for 15 seconds, with no upstream request during a cooldown. Countdown ticks are local. Switching providers hides the ring immediately. Scheduled checks stop when neither view is mounted. The ring prefers the model picker's `modelDirectories` directory state (catalog default plus optimistic selection), falls back to `modelSelection.next` when that service is absent, and requires `conversation.input.right` and `useDocumentPortal`.

`—` means unavailable, not zero. Click for details. If authorization expired, refresh the display after normal Codex use lets pi-ai renew the grant, or sign in again.

### Auto-resume after quota reset

In the **Auto-resume after quota reset** section of the settings page, turn on the switch and set independent **5-hour** and **7-day** thresholds (remaining percentage, 0–100); changes save and apply automatically, with no separate save button. When remaining quota reaches or falls below either threshold, new `openai-codex` requests wait at the `llm/stream` gate; a request that is already in flight is not interrupted. If the 7-day (weekly) quota is exhausted or below its threshold, requests stay paused even when the 5-hour window resets first — only the weekly reset opens the gate; when multiple windows trigger, the latest reset wins, and a quota-exhaustion error naming a still later retry time is kept as well. When the quota window resets or the remaining quota recovers above the threshold, waiting requests continue automatically. While paused, quota is re-checked at least hourly, so an earlier reset (reset card, granted reset or plan change) is detected and resumes requests within the hour.

At **0%**, a reported remaining quota of 0 also pauses new requests, and a quota-exhaustion error returned by a model request (for example ChatGPT usage limit) triggers an additional pause; requests continue after the estimated reset time or when the quota recovers. Any refresh that commits a new host snapshot re-evaluates the guard immediately instead of waiting for its own timer. Settings live in `~/.dsh/codex-oauth-guard.json` (or `$DSH_HOME/codex-oauth-guard.json`) and contain only the switch and thresholds, never credentials.

While paused, a banner appears above the composer only for a session that is actively running an `openai-codex` model or that has its own held requests. It matches the composer card width and is centered. It shows the pause reasons, this session's waiting count and the expected resume time. **Cancel waiting** ends only this session's held requests so you can send again later; **Resume now** releases all held requests immediately and keeps the gate open until quota recovers above the thresholds.

### Reset radar and forecast alerts

The sign-in section ends with a **Codex reset radar** card, **off by default**. The switch in its header controls the whole feature: while off, the host makes no community-source requests, schedules no poll and shows no alert. Once enabled, the host reads three public community sources and the card shows:

- **Next reset forecast:** source-labelled pending announcements come first, followed by independent forecasts or community watches. Every entry keeps its source, original link, reference time or watch window, and source confidence; a forecast is never presented as an official commitment.
- **Reset history:** a compact table with only the local date (`YYYY-MM-DD`), type (usage reset / banked reset) and a link to the original post — no clock time or per-record details. The latest 8 rows show by default and can expand to the latest 40 returned by the host. Interval statistics describe recorded history only and do not determine the next reset.
- **Source status:** TIBO, Codex Resets and AI Reset Alert each show availability, cache staleness, visible record count and failure reason; one failed source does not hide the others.
- **New forecast alerts:** on by default once the feature is enabled. The client reads from the host every 30 seconds; the host serves its local cache first and refreshes in the background, then the client re-reads soon after new data arrives. Cached payloads persist in `$DSH_HOME/codex-oauth-reset-cache.json` for up to 30 days. Automatic refreshes run at most once per endpoint every 5 minutes without an active forecast, or once per hour per endpoint while one exists. Manual refresh is capped at 10 requests per rolling minute per endpoint (6-second minimum spacing), and transient failures retry at most twice (1s and 2s backoff) before the next automatic cycle. When the forecast signature changes after the initial baseline, an 8-second banner appears at the top of the page. Turning the feature on only sets the current baseline, and disabling alerts still advances the seen signature, so existing forecasts are not replayed.

![Enabled Codex reset radar: primary forecast, other sources, compact history table, source cards and the new-forecast alert switch](assets/screenshot-settings-reset.png)

Sources are [TIBO](https://tibo.cc/), [Codex Resets](https://codex-resets.com/) and [AI Reset Alert](https://airesetalert.com/en/). TIBO uses its documented read-only public API and adds Chinese translations, time assessment and forecast scoring; Codex Resets is the upstream data source used as the primary fallback; AI Reset Alert is an independent site whose static rendered hero is parsed conservatively for cross-checking, without executing page scripts. Original links are restricted to credential-free HTTPS URLs on allow-listed hosts. All three are community-curated, not official OpenAI feeds, and do not represent delivery to a personal account. The feature switch lives in `~/.dsh/codex-oauth-reset.json` (or `$DSH_HOME/codex-oauth-reset.json`) and contains only the `enabled` boolean; turning the feature off aborts an in-flight refresh and deletes both the in-memory snapshot and the persisted cache. Public source payloads are cached in `$DSH_HOME/codex-oauth-reset-cache.json` for at most 30 days; the alert toggle and last seen forecast signature live in browser local storage and contain no account or credential data.

## Verified

This build was checked with DSH `0.4.0-rc.1` for packaged installs (`hoisted`/`isolated` × `autoInstallPeers`), local links and cold starts. An isolated instance also loaded the real browser bundle and exercised the settings sign-in card, the auto-resume controls and the quota control beside the model picker. Automated tests use simulated accounts and quota responses; the isolated OAuth probe stops at the authorize URL or device-code prompt, without completing a live sign-in, quota request or model call. Versions below `0.4.0-rc.1` are outside this branch's support range. See [VERIFICATION.md](VERIFICATION.md) for the scope and historical upstream results.

## Not working?

Include the DSH and plugin versions, install method and redacted errors in reports. Never share sign-in links, codes or credentials.

| Card | Meaning |
|---|---|
| "Connecting to Harness…" | The host interface has not been published yet; it gives up after ~2s |
| "Cannot reach the Harness sign-in service" | The bundle loaded but the host refused its Remote contribution |
| "The Codex route is not declared yet" | Add `openai-codex` in Models without an API key |
| "ui-primitives module is missing …" | A host build that renamed a UI primitive |

The browser console carries the reason, under a `[dsh-codex-oauth]` prefix. The
last line it prints says how far it got.

For `ERR_MODULE_NOT_FOUND` at startup, check the installed version and source first. See [Troubleshooting](INSTALL.en.md#troubleshooting).

## Development

```sh
pnpm install
npm run check     # typecheck (host + client) → build → preflight assertions
npm test
```

After changing TypeScript under `src/`, run `npm run check`. Commit `lib/` and `client/client.js` alongside the source so installation requires no build.

### Host dependencies and upgrades

The distribution runs no install-time build. Authorization, credentials and the Typert
protocol are optional peers: DSH resolves them from the host for linked checkouts,
and pnpm does not auto-install copies that could shadow the
built-in authorization and account services ([Issue #3](https://github.com/callqh/dsh-codex-oauth/issues/3)).
Both `hoisted` and `isolated` layouts are supported; changing the profile layout is unnecessary.

Future host API changes may affect compatibility. Use Plugin Manager to upgrade and leave other plugins' dependencies intact.

## Security

Tokens stay on the host. The credential lives in one place — the harness
credential store, under `llm-pi-ai/openai-codex`, written by pi-ai in pi-ai's
format. The host uses the existing OAuth grant to query ChatGPT; only sanitized
sign-in facts and quota summaries reach the browser. [SECURITY.md](SECURITY.md) has the full boundary.

## License

[MIT](LICENSE)
