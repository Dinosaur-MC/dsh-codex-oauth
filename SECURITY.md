# Security

## What this plugin can reach

It runs inside the Harness host process, so it can reach whatever the host can.
The question worth answering is what it *does* reach, and that is deliberately
small: three Cordis services, one fixed usage endpoint and three public
community reset feeds.

| Service | Used for | Not used for |
|---|---|---|
| `ctx.authorization` | starting, cancelling and observing the `openai-codex` flow | registering a flow of its own |
| `ctx.credentials` | reading one grant for status and quota; deleting it on sign-out | writing a second copy or rotating credentials |
| `ctx.settings` | one read-only `describe()` to see whether the route is declared | any write |

Sign-in traffic remains pi-ai's. For quota only, the host issues a GET to
`https://chatgpt.com/backend-api/wham/usage` with the OAuth access token as
Bearer and the ChatGPT account ID when available. There are no client-supplied
arguments, redirects, configurable destinations or API-key fallbacks. The query
has a 10-second network timeout. No direct filesystem, environment or subprocess access.

For the **Codex reset radar**, the feature is **off by default**; its persisted
switch is `DSH_HOME/codex-oauth-reset.json` containing only an `enabled`
boolean. While off, the host makes no requests, deletes the persisted cache and
serves an empty disabled snapshot. When the user enables it, the host issues
anonymous GET requests to fixed URLs: `https://tibo.cc/api/v1/status`,
`https://tibo.cc/api/v1/resets?limit=40`, `https://codex-resets.com/api/v1/status`,
`https://codex-resets.com/api/v1/resets?limit=40`, and
`https://airesetalert.com/en/`. No credential, account id, cookie or user
argument is sent to these endpoints. Public source payloads are persisted under
`DSH_HOME/codex-oauth-reset-cache.json` for at most 30 days and served cache-first
while a background refresh runs. Automatic refreshes run at most once per
endpoint every 5 minutes when no prediction is active (once per hour per
endpoint while one is active); manual refreshes are capped at 10 requests per rolling minute
per endpoint, and transient failures are retried at most twice (1s and 2s)
within a round. The AI Reset Alert HTML is
parsed as data only with a 1 MB cap; no page script is executed. History is
capped to 40 rows. Outbound links from source data are normalized to
credential-free HTTPS URLs on allow-listed hosts (X/Twitter for announcements,
and the publishing site's own domain); malformed or foreign URLs become null.
The radar result crossing to the browser contains public reset history, public
prediction text and source links only. The browser stores the alert toggle and a hash of the last seen
active-prediction set in local storage (no account or usage data). The feature
switch is host-wide and defaults off; toggling it off aborts an in-flight
refresh and deletes both the in-memory snapshot and the persisted cache. TIBO and
Codex Resets are community data (TIBO wraps Codex Resets); AI Reset Alert is an
independent community site. None is an official OpenAI source.

## Where the credential lives

One record, in the harness credential store, under the key
`llm-pi-ai/openai-codex`. Its payload is written by pi-ai. Each quota request
reads the current grant; an expired grant is not refreshed by this plugin.
The host keeps one in-memory quota snapshot shared by all consumers: normal
reads reuse it for five minutes or until a window reset, concurrent reads share
one in-flight request, and forced reads are limited to one per 10 seconds. A
429 response backs off by `Retry-After` (or exponentially from one minute,
capped at 15 minutes); expired grants cool down for 60 seconds and other
failures for 15 seconds. The snapshot is not persisted; sign-out and unload
cancel an in-flight request and clear it. When credentials are ready at startup
or a sign-in completes, the host warms the shared snapshot with one read so the
first ring paint does not wait for the network; a warm-up that finds no grant
is not committed (no cached state and no failure cooldown). While auto-resume is enabled, Codex
stream activity was seen in the last 10 seconds, the effective TTL shrinks to 60
seconds (`ACTIVE_REFRESH_MS`), and to 30 seconds (`ACTIVE_TTL_MS`) when the
latest ready snapshot is within 10 points of a configured threshold. Timer-driven
refreshes never fire while a Codex LLM call is still in flight: they defer until
every in-flight call has completed, so quota is only re-read between calls (a
short retry timer covers an abandoned iterator). A failed request that reports
quota exhaustion — or any failure while the cached snapshot still clears every
threshold — also forces one immediate re-read (the source's TTL is bypassed,
its 10-second minimum interval and cooldowns are not); the manual-refresh
interval and failure/429 cooldowns still apply.

There is no second copy. In particular this plugin does **not** write an API key,
does not use the `apiKeyEnv` route, and does not touch `~/.codex/auth.json`.

## What crosses to the browser

`status()` returns:

```
ready, signedIn, accountId (masked), planType, expiresAt,
routeConfigured, flowAvailable, flowLabel,
attempt: { phase, notice: { message, url, code }, prompt, error },
guard: { enabled, fiveHourThreshold, sevenDayThreshold, paused, reasons, pausedAt, resumeAt, waiting },
quota: CodexQuota | null
```

`accountId` is truncated **on the host** (`acct-012…cdef`); values of 16 characters
or fewer are omitted (`null`). `planType` is a tier name. The plugin does not
return the stored grant or its access and refresh tokens.

Treat the device code, authorization link and callback URL as sensitive. Do not
share them in screenshots or paste them into issues, chats or logs.

`quota()` returns the shared host snapshot (refreshing it when the effective
TTL — five minutes by default, 60 seconds while active away from thresholds,
30 seconds while active near one — or a window reset has expired), and `cachedQuota()` returns that snapshot or
null without starting a request so the UI can paint cached values first. The
payload contains only a state, the check time, and the kind, remaining
percentage, duration and reset time of each available standard window. `refreshQuota()` asks for a forced refresh of the same source
and is subject to the 10-second minimum interval and shared cooldowns. Neither
upstream error text nor raw responses cross the Remote boundary. The
`openai-codex` composer ring and the signed-in settings page read the same
snapshot, and every committed result is pushed to the auto-resume guard.
**Test connection** and the quota panel's refresh button call `refreshQuota()`
without a model request.
The color switch stores only its on/off state in browser local storage, not
account details or usage data. The reset-radar alert toggle and last-seen
forecast hash are stored locally for the same purpose.
Display conditions are not authorization boundaries. The usage endpoint can change independently
of OAuth, and quota failure does not block sign-in or model calls unless the optional
auto-resume-after-quota-reset gate is enabled.

The auto-resume gate intercepts the host's `llm/stream` waterfall locally for the
`openai-codex` provider. It may hold new requests when a quota threshold or a
quota-exhaustion error is observed, and resumes them after reset/recovery. Error text is
matched locally and is not logged or forwarded; no request content leaves the host through
this gate. Its settings file
`DSH_HOME/codex-oauth-guard.json` contains only the switch and two thresholds, never credentials.
Requests already in flight are not aborted. `resumeGuard()` and `cancelGuardWaiting()`
only act on the in-memory gate and return the same redacted status; neither exposes
request content or credentials.

## Display-only JWT decoding

`grantFacts()` base64-decodes the access token's middle segment to read
`https://api.openai.com/auth.chatgpt_plan_type` for the plan label. That decode
happens on the host, its result is a tier string, and **nothing in this plugin
makes a decision from it** — not refresh, not expiry, not validity. The decode is
wrapped so a token that is not a JWT yields `null` rather than an exception.

## Failure modes that are deliberately contained

- **An unavailable service is distinct from a missing module.** `authorization`
  and `credentials` arrive through nested injects. If a service is unavailable,
  `status().ready` is false. If a host module cannot be imported, the plugin
  cannot activate at all.
- **A settings service that throws is not a fault the user sees.** The route
  probe folds every failure into `null`, which the card renders as silence.
- **A crash while rendering stays in one row.** The card is wrapped in an error
  boundary, because an exception in a slot entry otherwise blanks the whole
  settings dialog.
- **A host missing a UI primitive disables the card instead of rendering it.**
  The primitives are reached through the page's module table, so a rename would
  hand the card an `undefined` component; the entry checks first.

## Third-party surface

The sign-in runs against the **official Codex CLI's** OAuth endpoints and its
`client_id`, including `https://auth.openai.com/api/accounts/deviceauth/*`, which
is not a published OAuth endpoint. Availability and terms are OpenAI's call, and
this plugin cannot mitigate a change on their side.

It also shares one OAuth session with any installed Codex CLI: whichever side
refreshes can invalidate the other's older refresh token. That is a consequence
of using the same client, not something this plugin can avoid.

## Reporting

Do not post credentials, OAuth codes, raw usage responses or network traces in public issues. Report fork-specific problems to the fork maintainer, not upstream. Revoke any exposed credentials immediately.
