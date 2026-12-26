# Security

## What this plugin can reach

It runs inside the Harness host process, so it can reach whatever the host can.
The question worth answering is what it *does* reach, and that is deliberately
small: three Cordis services and one fixed usage endpoint.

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

## Where the credential lives

One record, in the harness credential store, under the key
`llm-pi-ai/openai-codex`. Its payload is written by pi-ai. Each quota request
reads the current grant; an expired grant is not refreshed by this plugin.
Concurrent reads share only the in-flight request. Sign-out and unload cancel it.

There is no second copy. In particular this plugin does **not** write an API key,
does not use the `apiKeyEnv` route, and does not touch `~/.codex/auth.json`.

## What crosses to the browser

`status()` returns:

```
ready, signedIn, accountId (masked), planType, expiresAt,
routeConfigured, flowAvailable, flowLabel,
attempt: { phase, notice: { message, url, code }, prompt, error }
```

`accountId` is truncated **on the host** (`acct-012…cdef`), so the full value has
no path to the wire. `planType` is a tier name. No token, no refresh token, no
signing material, and no unredacted record is ever returned.

The `notice.code` field is the device-code the human has to type — it is shown on
screen by design, not a secret.

`quota()` returns only a state, the check time, and the kind, remaining
percentage, duration and reset time of each available standard window.
Neither upstream error text nor raw responses cross the Remote boundary.
The composer requests this only for `openai-codex`; the display condition
is not an authorization boundary. The usage endpoint can change independently
of OAuth, and quota failure does not block sign-in or model calls.

## Display-only JWT decoding

`grantFacts()` base64-decodes the access token's middle segment to read
`https://api.openai.com/auth.chatgpt_plan_type` for the plan label. That decode
happens on the host, its result is a tier string, and **nothing in this plugin
makes a decision from it** — not refresh, not expiry, not validity. The decode is
wrapped so a token that is not a JWT yields `null` rather than an exception.

## Failure modes that are deliberately contained

- **A missing seam does not fail the boot.** `authorization` and `credentials`
  arrive through nested injects rather than a `static inject`. On a profile
  bundle an entry that never activates fails the whole application start, so the
  plugin always activates and reports what it cannot do (`status().ready`).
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
