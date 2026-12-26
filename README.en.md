# dsh-codex-oauth · Quota display (unofficial fork)

Based on [callqh/dsh-codex-oauth v0.1.1](https://github.com/callqh/dsh-codex-oauth/commit/3a6d3fe440f90b9de2b47fb283898d5310887d18) by Liuqh233, under the original [MIT license](LICENSE). Maintained independently by [zc1378273677-create](https://github.com/zc1378273677-create). Not endorsed by upstream, OpenAI or DeepSeek.

**Fork changes:** remaining quota beside the model picker, per-window reset countdowns, refresh controls and stale quota cleanup on sign-out. OAuth and KEYLESS routing are unchanged. See [Security](SECURITY.md) for the new host request. Quota tests use simulated responses; live account verification is pending. The original sign-in screenshot and integration results below are from upstream.

**Sign in to OpenAI Codex from DeepSeek Harness with your ChatGPT Plus/Pro subscription.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.2.0--rc.2-4B6EF5)](https://github.com/deepseek-ai/deepseek-harness)

English | [中文](README.md)

Harness already ships the Codex OAuth flow, the token refresh, the credential
store and the transport to `chatgpt.com/backend-api`. What it does not ship is
anything that starts the sign-in — the `openai-codex` flow is registered, and
nothing calls it.

This plugin starts sign-in and displays subscription quota in the composer.
It implements no OAuth, stores no token, and never refreshes a grant.

## Set it up with an AI agent

Paste this into your Harness agent:

```text
Install the DeepSeek Harness plugin at https://github.com/zc1378273677-create/dsh-codex-oauth
for the profile I am running, then verify it. INSTALL.md in that repository has
the exact steps.

Rules:
- Touch only my profile under ~/.dsh/profiles/, and back up any file before you
  edit it.
- The openai-codex route must stay KEYLESS: providers: { "openai-codex": {} }.
  Never add apiKeyEnv — it swaps the ChatGPT subscription auth for an API key.
- If my profile is `desktop`, the dsh CLI refuses to manage it; use the in-app
  plugin manager.
- Do not restart Harness yourself. Tell me when to.

Then report: the profile and version you found, what you changed, how you
installed, what I should see in Settings -> Codex sign-in, and anything that
failed, quoted verbatim.
```

Prefer to do it yourself, or want to check its work? **[INSTALL.en.md](INSTALL.en.md)**
is the same procedure written out.

## Install

**1. Declare a keyless route.** Add to
`~/.dsh/profiles/<profile>/cordis.patch.yml`:

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      openai-codex: {}
```

The empty value is the point: it keeps the provider's own authentication, which
for `openai-codex` is pi-ai's ChatGPT OAuth. An `apiKeyEnv` here would replace
that with an API key and the sign-in would stop working.

**2. Install the plugin.** On Desktop use the in-app plugin manager — the CLI
refuses to manage that profile. Elsewhere:

```sh
dsh plugin --profile web add github:zc1378273677-create/dsh-codex-oauth
```

**3. Restart.** A profile's bundle list is composed at process start.

## Use

Open **Settings → Codex sign-in**.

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

- `npm test` includes package installation, simulated quota responses and control interactions. No real account is queried.
- `npm run stage-verify -- --browser` — 26 checks in a throwaway profile built
  from a real profile's patch layer, including both sign-in branches driven
  against the real flow and the card rendered in a real browser.
- A real ChatGPT sign-in has been completed on this machine; the credential it
  leaves is read back by the card.

**Not yet exercised: a request to a Codex model.** If that is where it breaks
for you, please open an issue. Details: [VERIFICATION.md](VERIFICATION.md).

## Not working?

The card never goes blank. What it says, and what to do:

| Card | Meaning |
|---|---|
| "Connecting to Harness…" | The host interface has not been published yet; it gives up after ~2s |
| "Cannot reach the Harness sign-in service" | The bundle loaded but the host refused its Remote contribution |
| "The Codex route is not declared yet" | Step 1 is missing — the card prints the YAML to add |
| "ui-primitives module is missing …" | A host build that renamed a UI primitive |

The browser console carries the reason, under a `[dsh-codex-oauth]` prefix. The
last line it prints says how far it got.

If Harness will not start after installing, remove `"dsh-codex-oauth"` from
`dsh.profile.bundles` in the profile's `package.json` and restart — that is the
only place this plugin can break a boot, and [INSTALL.en.md](INSTALL.en.md) has the
rest.

## Development

```sh
pnpm install
npm run check     # typecheck (host + client) → build → preflight assertions
npm test
```

`src/` is TypeScript; `lib/` and `client/client.js` are build outputs and both
are committed, because a bundle that fails to import in a profile's
`dsh.profile.bundles` fails the whole application boot. Run `npm run check`
after changing anything under `src/`.

### Host dependencies and upgrades

The distribution has no runtime or peer dependencies and runs no install-time build.
`@deepseek-ai/*` packages are development dependencies only. At runtime, DSH's
module loader supplies the host's services, preventing old packages from shadowing
built-in authorization and account services ([Issue #3](https://github.com/callqh/dsh-codex-oauth/issues/3)).
Both `hoisted` and `isolated` layouts are supported; changing the profile layout is unnecessary.

This removes dependency shadowing, not the need to check compatibility when host APIs change.
After upgrading an old installation, reinstall the profile dependencies to prune unused old
packages from its lockfile. Preserve dependencies explicitly required by other plugins.
On Desktop, update through the in-app Plugin Manager, then restart manually.

## Security

Tokens stay on the host. The credential lives in one place — the harness
credential store, under `llm-pi-ai/openai-codex`, written by pi-ai in pi-ai's
format. The host uses the existing OAuth grant to query ChatGPT; only sanitized
sign-in facts and quota summaries reach the browser. [SECURITY.md](SECURITY.md) has the full boundary.

## License

[MIT](LICENSE)
