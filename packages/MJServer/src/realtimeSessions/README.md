# Realtime session events and identity verification

Server side of two related capabilities of a realtime agent session:

1. **Session events** — a typed, authorized channel from the server to the session's own client
   (`RealtimeSessionEvents` subscription). Apps publish with `RealtimeSessionEventService`.
2. **Mid-session identity verification** — a person (often an anonymous widget guest) proves they control
   an email address *without leaving the conversation*. The server emails a one-time link and a typed
   code, records the verification on the session, extends the session's limits, and publishes
   `identity.verified`.

The event contract (types, payload map, wire format) is framework-neutral and lives in
`@memberjunction/ai-core-plus` (`realtime-session-events.ts`). Everything here is server-only.

Verification **never creates an MJ user and never changes the session's principal** (decision D6): the
session stays owned by whoever started it; verification only attaches a verified identity and relaxes the
session's limits.

## Flow

```
client                     MJServer                                   inbox
  │  RequestRealtimeSessionVerification(sessionId, name, email)
  ├──────────────────────────▶ policy + limits → store HASHED pending on Session.Config
  │                            └─ email {link, code} ────────────────────▶ person
  │  (subscription open: RealtimeSessionEvents(sessionId))
  │                                       link opened (any device)  ◀──────┤
  │                            GET  /realtime/verify/:token  → confirm page (NO side effects)
  │                            POST /realtime/verify         → redeem (single use)
  │  — or, same device —
  ├─ SubmitRealtimeSessionVerificationCode(sessionId, code) ─▶ redeem (single use)
  │                            mark verified · extend deadline · audit · publish identity.verified
  ◀──────────────── event: identity.verified (only to the session's owner)
```

Event delivery has **no replay**. A client that was disconnected when the event fired recovers with
`RealtimeSessionVerificationStatus(sessionId)` (and by reading the session).

## Operations

| Operation | Kind | Auth | Notes |
|---|---|---|---|
| `RequestRealtimeSessionVerification(agentSessionId, name, email)` | mutation | session's own principal | `email` is `@NoLog`. Sends the email. |
| `SubmitRealtimeSessionVerificationCode(agentSessionId, code)` | mutation | session's own principal | `code` is `@NoLog`. Spaces/dashes ignored. |
| `RealtimeSessionVerificationStatus(agentSessionId)` | query | session's own principal | The durable backstop for a missed event. |
| `RealtimeSessionEvents(agentSessionId)` | subscription | session's own principal | See *Authorization*. |
| `GET /realtime/verify/:token` | HTTP, **public** | the token is the capability | Renders a one-button confirmation page. Never consumes the token. |
| `POST /realtime/verify` (form field `token`) | HTTP, **public** | the token is the capability | Redeems. Per-IP rate limited. |

Every verification result carries a machine-readable `ErrorCode` (`invalid_email`, `consumer_domain`,
`domain_blocked`, `rate_limited`, `send_limit_reached`, `invalid_code`, `attempts_exhausted`,
`code_expired`, `session_not_found`, `session_closed`, `verification_unavailable`, …).

The routes are only mounted, and the operations only act, when `realtime.identityVerification.enabled` is true
**and** at least one of `communicationProvider` (email) or `smsCommunicationProvider` (SMS) is configured
**and** an `hmacSecret` of at least 16 characters is set. Without the secret (or a provider for the requested
channel) operations fail closed with `verification_unavailable`.

The browser-side transport for the three operations and the subscription is `GraphQLRealtimeSessionClient` in
`@memberjunction/graphql-dataprovider`.

## Authorization

The principal comes from the **server-authenticated** context (`userPayload.userRecord`), never from an
argument. An id argument only selects *which of the caller's own sessions*.

A caller may use a session when `AIAgentSession.UserID` equals their user (`UUIDsEqual`). Widget guests all
share one Anonymous user, so for an anonymous/magic-link principal that is **not enough**: the session's
conversation `ExternalID` must equal the principal's scope identity (`ResolveSessionScopeIdentity`): the
signed `MagicLinkScope.ResourceID` when the token carries one, else the anonymous visitor's `mj_sid`.
`SessionManager` stamps that same value when it creates the conversation. An anonymous principal with
neither is refused outright. A *named* user with a resource scope must match too, which keeps one person's
different links apart; but it may also use its own session on a conversation that carries no stamp (one
started from the Conversations app) when its own row-level security let it read that conversation.

- Refusals are uniform ("session not found") whether the session is missing or simply not yours, so ids
  cannot be probed.
- The subscription is authorized **twice**: when it opens, and again per event (each event carries an
  owner/scope snapshot of its session), so a replicated event from another instance is judged like a local one.
- State changes (`identityVerification`, `maxSessionDeadlineIso` on `AIAgentSession.Config`) are written by a
  **service principal** inside a trusted-write scope, and `MJAIAgentSessionEntityServer` refuses any other
  write to those keys — the session owner can update their own session row, so without that guard they
  could forge verification or move their own deadline.

## Policy knobs

Set per deployment in `mj.config.cjs` → `realtime.identityVerification.policy`, and per agent/channel in the
config cascade (`channels.config.IdentityVerification`, plus `session.unverifiedMaxSeconds` /
`session.verifiedMaxSeconds`). The cascade layer is **snapshotted onto the session at mint**, so the rules a
person is held to are fixed server-side and cannot be chosen later.

| Knob | Default | Meaning |
|---|---|---|
| `requireBusinessDomain` | `false` | Refuse consumer mailbox providers (`consumer_domain`). |
| `consumerDomains` | curated list (`DEFAULT_CONSUMER_EMAIL_DOMAINS`) | Overrides the curated list. An empty list is treated as absent. |
| `blockedDomains` | `[]` | Always refused (`domain_blocked`). Matches subdomains. |
| `linkTtlMinutes` | 30 (1–1440) | Lifetime of the link and code. |
| `maxSendsPerSession` | 3 (1–20) | Verification emails one session may trigger (persisted, exact). |
| `maxCodeAttempts` | 5 (1–10) | Wrong codes before the pending verification is voided. |
| `unverifiedMaxSeconds` | none | Absolute session cap until verified. Applies to **any** principal. |
| `verifiedMaxSeconds` | none | Cap after verification, measured from session start. Only ever *extends*. |

Server-wide limits (`realtime.identityVerification.rateLimits`, in memory, per instance):
- Send and code-attempt limits (`0` disables): `perIpSends`, `perEmailDomainSends`, `perEmailSends` over
  `sendWindowMs`; `perSessionCodeAttempts` over `codeAttemptWindowMs`.
- Public `/realtime/verify` route limiter (required positive integers; `0` is rejected at config load):
  `redeemPerIp` (minimum `1`, default `30`) over `redeemWindowMs` (`1`–`2_147_483_647` ms, default `60_000`).

Other settings: `communicationProvider`, `fromAddress`, `publicBaseUrl` (defaults like magic links),
`contextUserForVerification` (the service principal; falls back to the system user), and:

- `hmacSecret` (env `MJ_REALTIME_VERIFICATION_SECRET`): **required**. The server-only key the typed code is HMAC'd
  under before it is stored. Never sent to a client or written to a session. Rotating it voids pending verifications only.
- `deliveryMode`: `send` (default) delivers the email. `dry-run` builds and logs the message through the communication
  provider **without delivering it**, for rehearsal and integration environments — the integration bundle reads the
  link and code from the `MJ: Communication Logs` row. Never use it in production.

## Security properties

- **Hashed at rest, and the code hash is keyed.** The token and the code are never stored raw: a SHA-256 of the
  token (256 random bits) and an **HMAC-SHA-256 of the code under the server-only `hmacSecret`**, salted and bound to the
  session. The keying is what protects a six-digit code: the session's owner — the very person being verified — can
  read their own `Session.Config`, and an unkeyed hash of a six-digit code is reversible offline in about a million
  guesses, which would bypass the attempt cap and the inbox entirely. Verification compares digests with
  `timingSafeEqual`.
- **Single use, expiring.** Redemption clears the pending verification; an expired or used token is
  refused. A wrong code consumes an attempt; the cap voids the verification.
- **Scanner-safe link.** `GET` renders a confirmation button; only the human's `POST` consumes the token,
  so mail scanners and previewers cannot burn it.
- **Leak-free pages.** Every refusal (unknown, malformed, expired, used, voided) renders the same page with
  the same status. Responses are `no-store`, `no-referrer`, never framed, with a CSP that forbids all but
  the page's own inline style.
- **Uniform errors.** Missing and not-yours sessions are indistinguishable.
- **Bounded.** Per-IP, per-email-domain and per-address send limits; per-session code-attempt limit; a body
  size limit on the public POST; the in-memory limiters are size-bounded.
- **Audited.** A successful verification writes an `MJ: Audit Logs` row of type
  *Realtime Identity Verified* (seeded by `metadata/audit-log-types`). If that type has not been seeded the
  entry is written to the server log instead of being dropped silently.
- **No principal change.** No user is created or switched.

## Limitations to know about

- **A rehearsal logs the email body.** A delivered verification email is sent with `ContainsSecrets`, so its
  `MJ: Communication Logs` row keeps the addresses and subject but not the link or code. In `deliveryMode: 'dry-run'`
  the row keeps the full body, because that is how a rehearsal reads the email. A principal who can read that row can
  redeem a verification for an address they do not control, which is why `dry-run` must never be used in production.
  Keep read access to that entity restricted to administrators.

- Rate limiters are per process. Across replicas the in-memory limits are best-effort; per-session send and
  attempt counts are persisted and exact. Behind a reverse proxy or load balancer, configure Express
  `trust proxy` appropriately (see `guides/PUBLIC_FACING_ARCHITECTURE_GUIDE.md`) so per-IP limiters key on
  the client address rather than the proxy's address.
- Single-use redemption is serialised per session in one process. Across replicas it is best-effort (there
  is no compare-and-swap on a JSON column without a schema change).
- The session janitor enforces `maxSessionDeadlineIso`; it closes with its normal `Janitor` reason (there
  is no dedicated close reason, which would need a schema change).
- Events have no replay (see *Flow*).

## Publishing an event from an app

```ts
import { RealtimeSessionEventService } from '@memberjunction/server/realtime-sessions';

const result = await RealtimeSessionEventService.Instance.Publish({
    AgentSessionID, Type: 'identity.verified', Payload, ContextUser, Provider,
});
if (!result.Success) { /* result.ErrorMessage — Publish never throws */ }
```

Add new event types by extending `RealtimeSessionEventPayloadMap` (declaration merging) in
`@memberjunction/ai-core-plus`; clients must ignore types they do not know.

## Mounting a custom verify-link router from an app

Server extensions and Open Apps that need a dedicated verify-link mount can import `CreateVerifyLinkRouter`
and `EscapeHtml` from `@memberjunction/server/realtime-sessions` (config-free) and mount the router **before**
authentication middleware (place `cors()` ahead of it if `OPTIONS` preflight should be answered by CORS).
Derive both the Express mount path and `ActionPath` from `context.config.RootPath` so the form action always
matches the deployed mount prefix:

```ts
import { CreateVerifyLinkRouter, EscapeHtml } from '@memberjunction/server/realtime-sessions';

// Inside a server extension's Initialize(context) hook:
const verifyPath = `${context.config.RootPath}/verify`;
context.app.use(
    verifyPath,
    CreateVerifyLinkRouter({
        ActionPath: verifyPath,
        RedeemLink: (token, clientIp) => myVerifier.RedeemLink(token, clientIp),
        Pages: {
            BuildConfirmHtml: (token, actionPath) =>
                `<form method="POST" action="${EscapeHtml(actionPath)}"><input type="hidden" name="token" value="${EscapeHtml(token)}"><button type="submit">Confirm</button></form>`,
        },
    }),
);
```

## Host Wiring: Store-Backed & SMS Verification

Applications that need **SMS verification**, **multi-replica atomic compare-and-swap**, **persistent cross-channel
lockout**, or **session-optional (e.g. phone/IVR) verification** configure a {@link VerificationChallengeStore}
and mandatory `AuthorizeScope` callback on the single process-wide `RealtimeSessionVerificationService.Instance`
once at server startup (before accepting traffic):

```ts
import { RealtimeSessionVerificationService } from '@memberjunction/server';

RealtimeSessionVerificationService.Instance.ConfigureChallengeStore({
    ChallengeStore: myDurableSqlChallengeStore,
    AuthorizeScope: async (scopeKey, caller) => myAppCanAccessScope(scopeKey, caller.ContextUser),
});
```

- **One workflow, one lock map, one `/realtime/verify` mount:** Once configured, the shipped `/realtime/verify`
  router handles both session-bound email links (`mj_rv_<32hex>_<64hex>`) and store-backed opaque links
  (`mj_rv_<64hex>`, rendered with channel-neutral confirmation/error copy), and bound-session updates share the
  same per-session lock as the built-in email flow. Calling `ConfigureChallengeStore` a second time with a
  non-null config throws rather than swapping stores underneath live challenges.
  - **Multi-replica retry semantics:** On a bound-session recovery retry after a fault between `Config` persistence
    and `MarkChallengeSessionApplied`, event publishing is at-least-once and `MJ: Audit Logs` deduplication holds
    **per process** (two replicas handling the same retry concurrently can each write an audit row).
  - **In-flight superseding:** A completion already under way for a challenge that is superseded mid-flight still
    verifies the session, since the caller already presented a valid code/link for that challenge.
  - **Caller-supplied `MaxCodeAttempts`:** `SubmitChallengeCode` reads optional `MaxCodeAttempts` from the caller
    (clamped to the policy bounds `[1, 20]`, defaulting to the resolved policy's `maxCodeAttempts`).
- **SMS configuration:** Set `realtime.identityVerification.smsCommunicationProvider` (e.g. `'Twilio'`) and
  optionally `smsFromNumber`. `RuntimeVerificationPorts.SendSms` calls
  `CommunicationEngine.SendSingleMessage(smsCommunicationProvider, 'SMS', message)`, so the configured provider
  **must** have a message type named exactly `'SMS'`. SMS-only deployments do not need `communicationProvider`;
  any email operation on an SMS-only server (and any SMS operation on an email-only server) fails closed with
  `verification_unavailable` before reserving or consuming quota.
- **What SMS verification proves — and does not prove:**
  - SMS verification proves possession of the phone number at the moment of verification only. It **never** proves
    or confirms an email address (`VerifiedEmail` is always `''` on SMS events and records).
  - `VerifiedPhoneLast4` (`***1234`) is a display mask only and is **not** an identity key — never use last-four
    digits to match or link a caller to a person/contact record.
  - Because the SMS transport sends to the E.164 phone number through `CommunicationEngine`, the full phone number
    is written to the `To` column of `MJ: Communication Logs` (with `ContainsSecrets: true` in `send` mode keeping
    the code and link out of the logged body). Restrict read access on `MJ: Communication Logs` accordingly.
- **Auditing session-less verifications:** When `AgentSessionID` is supplied on `RequestChallengeVerification`,
  completion writes the `MJ: Audit Logs` entry and publishes `identity.verified` on that session. When
  `AgentSessionID` is omitted (session-less), the workflow logs a server status line and the calling application
  owns its own audit record.
- **Store conformance testing:** `@memberjunction/server/realtime-sessions` exports both
  `InMemoryVerificationChallengeStore` and the runner-neutral `RunVerificationChallengeStoreConformanceSuite`
  helper so host applications can verify custom SQL Server / PostgreSQL stores against every contract invariant.

## Where things are

| File | Role |
|---|---|
| `sessionAccess.ts`, `subscriptionAuthorization.ts` | The authorization decision and its subscription/event gates (pure, decorator-free). |
| `RealtimeSessionEventService.ts` | Publisher + cross-instance fan-out hook. |
| `verificationPolicy.ts`, `verificationCore.ts` | Policy resolution (`ParseEmailAddress`, `ParsePhoneDestination`, `ValidatePublicBaseUrl`, `ValidateVerifyLinkPath`); token/code/state/HMAC-destination/expiry/redaction logic (pure). |
| `verificationChallengeStore.ts` | Tenant-neutral, time-window-bounded pluggable challenge & lockout storage port (`VerificationChallengeStore`). |
| `inMemoryChallengeStore.ts` | Exported reference `InMemoryVerificationChallengeStore` and runner-neutral `RunVerificationChallengeStoreConformanceSuite`. |
| `verificationWorkflow.ts` | Email + SMS verification orchestration against injected ports (`SessionConfig` default or pluggable `ChallengeStore`). |
| `SessionVerificationPortsBase.ts` | Config-free production ports (session IO, trusted writes, publish, audit). |
| `RealtimeSessionVerificationService.ts` | Binds the ports to server configuration; process singleton with `ConfigureChallengeStore`. |
| `verifyLinkRouter.ts`, `RealtimeVerifyRouter.ts`, `verificationPages.ts` | The config-free verify-link router factory, its `/realtime/verify` wrapper, and the leak-free HTML pages. |
| `sessionConfigStamps.ts` | What session start stamps (policy snapshot, unverified cap, inherited identity). |
| `core.ts` | The configuration-free surface, published as `@memberjunction/server/realtime-sessions`. |

The GraphQL resolvers are `../resolvers/RealtimeSessionVerificationResolver.ts` and
`../resolvers/RealtimeSessionEventsResolver.ts`.
