# dsh-codex-oauth · Quota display (unofficial fork)

Based on [callqh/dsh-codex-oauth v0.1.1](https://github.com/callqh/dsh-codex-oauth/commit/3a6d3fe440f90b9de2b47fb283898d5310887d18) by Liuqh233, under the original [MIT license](LICENSE). Maintained independently by [zc1378273677-create](https://github.com/zc1378273677-create). Not endorsed by upstream, OpenAI or DeepSeek.

**Fork changes:** adapts [zc1378273677-create's quota fork](https://github.com/zc1378273677-create/dsh-codex-oauth) to **DeepSeek Harness 0.4.0-rc.1**: the client Remote is named `remote:codexAuth`, UI primitives come from `/client`, `react-dom` is declared in the platform seed set, and the dev dependencies and regression tests target the 0.4 line. Remaining quota beside the model picker, per-window reset countdowns, refresh controls and stale quota cleanup on sign-out are retained, as are OAuth and KEYLESS routing. See [Security](SECURITY.md) for the host request. Quota tests use simulated responses; live account verification is pending. The sign-in screenshot was regenerated from an isolated, signed-out DSH 0.4.0-rc.1 instance.

**Sign in to OpenAI Codex from DeepSeek Harness with your ChatGPT Plus/Pro subscription.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DSH%20tested-0.4.0--rc.1-4B6EF5)](https://github.com/deepseek-ai/deepseek-harness)

English | [中文](README.md)

Harness already ships the Codex OAuth flow, the token refresh, the credential
store and the transport to `chatgpt.com/backend-api`. What it does not ship is
anything that starts the sign-in — the `openai-codex` flow is registered, and
nothing calls it.

This plugin starts sign-in and displays subscription quota in the composer.
It implements no OAuth, stores no token, and never refreshes a grant.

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

![Codex sign-in, not signed in](assets/screenshot-settings.png)

Press the button and pick a login method: **Browser login** (default — the page
opens in a new tab, the callback lands on `127.0.0.1:1455`) or **Device code**
for when the browser is on another machine.

Signed in, the card shows a masked account, your plan and the token's expiry,
and it flips there without a page refresh. Sign out deletes the credential.

### Remaining quota

![Desktop screenshot: the ring to the left of the model name shows 36% remaining](assets/codex-quota.webp)

Select `openai-codex` to see the **lowest remaining percentage** across the reported windows beside the model picker. This is not conversation context usage. Click the ring to see each window (for example, 5 hours and 7 days), its reset countdown, the last update time and a refresh button.

The control queries every five minutes and at reset; countdown ticks are local. Switching providers hides it and stops scheduled requests. It stays hidden until the session reports a provider. The host must supply `conversation.input.right`, `modelSelection.next` and `useDocumentPortal`.

`—` means unavailable, not zero. Click for details. If authorization expired, refresh the display after normal Codex use lets pi-ai renew the grant, or sign in again.

## Verified

This build was checked with DSH `0.4.0-rc.1` for packaged installs (`hoisted`/`isolated` × `autoInstallPeers`), local links and cold starts. An isolated instance also loaded the real browser bundle and exercised the settings sign-in card and the quota control beside the model picker. Automated tests use simulated accounts and quota responses; the isolated OAuth probe stops at the authorize URL or device-code prompt, without completing a live sign-in, quota request or model call. Versions below `0.4.0-rc.1` are outside this branch's support range. See [VERIFICATION.md](VERIFICATION.md) for the scope and historical upstream results.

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
