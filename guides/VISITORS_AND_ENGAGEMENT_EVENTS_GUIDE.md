# Visitors and Engagement Events Guide

> **Video walkthrough:** Watch the live 5-minute Web Studio demo — jump to **`03:03` (Visitors & Engagement Stream)** in the [MJ Pages Guide](./MJ_PAGES_GUIDE.md#live-video-walkthrough-504-1080p) ([direct MP4](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.mp4)).


How MemberJunction recognizes a browser across public pages, forms, checkouts and widgets without an account,
records what that browser does, honors its privacy choices, and joins its anonymous history to a known person
once they identify themselves. Read this before you embed the engagement beacon on a public site, before you
emit engagement events from server code, and before you build anything that reads `MJ: Engagement Events` for
analytics, split tests or workflow goal exits.

Everything described here lives in `@memberjunction/server` under `src/visitors/` and is exported from the
package root. The server package's [README](../packages/MJServer/README.md) carries the route-level reference;
this guide explains the model, the lifecycle and the operational rules.

MJ Pages runs a **separate** identity and consent path (its own `mj_vk` cookie and the host-owned
`mj_consent` cookie) that writes to the same `MJ: Visitors` table. A site that uses both must coordinate
consent and erasure across the two — see [Coordinating with MJ Pages](#coordinating-with-mj-pages).

| Piece | Kind | Role |
|---|---|---|
| `MJ: Visitors` | Entity | One anonymous or resolved browser, keyed by the SHA-256 hash of its first-party cookie |
| `MJ: Engagement Events` | Entity | One behavioral event (page view, form submit, split-test exposure, ...) |
| `MJ: Jurisdictions` | Entity | Active jurisdictions used to decide whether tracking needs explicit opt-in |
| `MJ: Public Endpoints` | Entity | The publishable key (`pk_live_...`) and edge policy every beacon request is checked against |
| `CoreVisitorService` | Singleton | Visitor identity: hashing, lookup, consent, enrichment, promotion, merge, erasure |
| `EngagementEventService` | Singleton | Buffered, non-blocking event ingestion and retroactive attribution queries |
| `EngagementIngestWorkHandler` | WorkQueue handler | Persists buffered batches from the `engagement.ingest` topic |
| `BotEventClassifier` / `ClassifyEngagementEvent` | Classifier | Stamps `IsMachineEvent` on crawler, scanner, headless and prefetch traffic |
| `EngagementBeaconRouter` / `CreateEngagementBeaconRouter` | Express router | Public `/engagement/*` routes behind `PublicEdgeGuard` |
| `MountEngagementBeaconRoute` | Mount helper | Mounts the router through `ApiRoute()` for hosts that build their own Express app; MJAPI mounts the beacon itself at startup |
| `PublicTrackingContext` | Type (`@memberjunction/global`) | Framework-neutral attribution, consent and allowlisted tracking envelope shared by public surfaces |

![Web Studio Visitors view: server-paged MJ: Engagement Events stream showing 1–50 of 27,554 events with Previous/Next controls, count_only KPI cards, draggable inspector splitter, identity confidence, human and machine classification, and Visitor profile & consent inspector](./assets/web-studio-home-widgets/05-visitors-server-paged.png)

*MJ Explorer **Web Studio → Visitors** (`VisitorsResource`) showing the server-paged `MJ: Engagement Events`
stream (50 rows per page with `Previous` / `Next` controls and coalesced `count_only` KPI and breakdown cards),
a draggable, collapsible `Visitor profile & consent` splitter persisted via `UserInfoEngine` (hydrating only the
selected visitor), identity confidence (`Verified`, `Self Asserted`, `Enrichment Inferred`, `Anonymous`), and
`IsMachineEvent` bot classification. Workflow audience enrollment and goal exits are managed separately in the
**Workflows** application (see [Workflows and Task Graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md)).*

![Home Dashboard Add a part Component picker listing all four compiled Web Studio widgets](./assets/web-studio-home-widgets/04-home-dashboard-web-studio-picker.png)

*All four Web Studio sections (`WebStudioPagesWidget`, `WebStudioBrandKitsWidget`, `WebStudioSplitTestsWidget`,
and `WebStudioVisitorsWidget`) are registered as compiled `BaseDashboardPart` components in `MJ: Components` and
available directly from the Home Dashboard **Add a part → Component** picker.*

---

## 1. Mental model

There is no "visitor identity" table separate from the visitor. A `MJ: Visitors` row *is* the identity record:
it starts anonymous and is progressively resolved in place.

```mermaid
erDiagram
    Visitor |o--o{ EngagementEvent : "VisitorID (optional)"
    Visitor |o--o{ Visitor : "MergedIntoVisitorID"
    Jurisdiction |o--o{ Visitor : "JurisdictionID (optional)"
    Visitor {
        uuid ID
        string VisitorKeyHash "SHA-256 of the mj_vid cookie"
        string IdentityConfidence "Anonymous to Verified"
        uuid PrincipalEntityID "polymorphic principal"
        string PrincipalRecordID
        string TrackingConsentState "Unknown, Granted, Denied"
        bool IsErased
    }
    EngagementEvent {
        uuid ID
        string EventType
        string Channel
        uuid PrincipalEntityID
        string PrincipalRecordID
        uuid SplitTestID
        bool IsMachineEvent
        datetime OccurredAt
    }
```

Both links are nullable. An event can have no visitor — a server-emitted event that carries only a principal,
or a machine event, which never auto-creates a visitor but still persists when the applicable consent rules
allow it. A visitor can have no jurisdiction. `MJ: Public Endpoints` is not a foreign key of either table: the
endpoint is the edge policy a request must pass before anything is buffered.

Three ideas carry the whole subsystem:

1. **The cookie is a secret, the hash is the key.** The browser holds an opaque random `mj_vid` token
   (`GenerateVisitorKey`, 24 random bytes, base64url). The server only ever stores `HashVisitorKey(token)` — a
   64-character lowercase SHA-256 hex digest — in `Visitor.VisitorKeyHash`. Raw tokens never reach a database
   row or a work-queue payload. (MJ Pages mints a different cookie, `mj_vk`, hashed the same way into its own
   `MJ: Visitors` row; the two keys never resolve to each other automatically.)
2. **A principal is polymorphic.** A resolved visitor points at *any* record through
   `(PrincipalEntityID, PrincipalRecordID)` — a `MJ: Users` row by default, or a contact, member or account in
   your own schema.
3. **Events are written later, never on the request.** The public route classifies and buffers events, answers
   `202`, and a WorkQueue worker persists them. Consent and erasure are re-checked in the worker, so a decision
   made after the event was accepted still wins.

> **`MJ: Engagement Events` has `AllowCreateAPI: false`.** A plain `BaseEntity.Save()` of a new event — from
> GraphQL, from Data Explorer, or from server code — fails with `CREATE not allowed for entity MJ: Engagement
> Events`. Write events through `EngagementEventService` (`EnqueueEvent` / `EnqueueBatch`). Its worker
> validates each entity object and then inserts the row with parameterized `ExecuteSQL`. On a provider without
> `ExecuteSQL` the worker falls back to `Save()`, which the flag rejects, so run ingestion on a SQL-capable
> server provider. Because that insert is not a `BaseEntity` save, it raises no entity save event — see
> [Retroactive attribution](#retroactive-attribution) for what that means for workflow goal exits.

### Visitor fields

| Field | Meaning |
|---|---|
| `VisitorKeyHash` | SHA-256 of the raw `mj_vid` token (of the `mj_vk` token for visitors MJ Pages creates). Unique (`UQ_Visitor_VisitorKeyHash`). |
| `MergedIntoVisitorID` | Set when this visitor was merged into another; lookups can follow the chain (`FollowMergeChain`, at most `MAX_VISITOR_MERGE_CHAIN_HOPS` = 16 hops). |
| `PrincipalEntityID`, `PrincipalRecordID` | The known person or record, once resolved. |
| `IdentityConfidence` | `Anonymous`, `Enrichment Inferred`, `Self Asserted`, `Verified` — only ever increases. |
| `ResolutionSource` | `Form Submit`, `Magic Link`, `Login`, `Widget Upgrade`, `Checkout`, `Enrichment Webhook`, `Other`. |
| `EnrichmentProfile` | Isolated third-party enrichment JSON. Never sets the principal. |
| `TrackingConsentState` | `Unknown`, `Granted`, `Denied`. |
| `JurisdictionID` | Active `MJ: Jurisdictions` row, when known. |
| `FirstTouchAttribution`, `LastTouchAttribution` | Attribution snapshots, updated chronologically by the worker. |
| `Configuration` | `ConsentCategories`, `GlobalPrivacyControl`, `Locale`, `Timezone`, `Traits`, `Custom`. |
| `IsErased` | Right-to-be-forgotten tombstone flag. |

### Engagement event fields

`EventType` is one of `Page View`, `Page CTA`, `Form View`, `Form Start`, `Form Submit`, `Checkout Start`,
`Checkout Complete`, `Split Test Expose`, `Split Test Goal`, `Tour Step`, `Tour Complete`, `Video Play`,
`Widget Open`, `Custom`. `Channel` is one of `Web` (the default), `Email`, `SMS`, `Social`, `Ad`, `Video`,
`Product`, `Agent`, `Other`. The remaining columns carry the source record (`SourceEntityID`, `SourceRecordID`),
split-test linkage (`SplitTestID`, `SplitTestVariantID`), campaign attribution (`CampaignCode`, `UTMSource`,
`UTMMedium`, `UTMCampaign`, `UTMTerm`, `UTMContent`, `ClickID`, `ReferrerHost`), `PageURL` (http/https or relative only,
with credentials and fragment removed by `SanitizePageURL`), `SessionID`, `Properties` (JSON), `IsMachineEvent` and `OccurredAt`.

---

## 2. Request lifecycle

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as PublicEdgeGuard
    participant R as EngagementBeaconRouter
    participant S as EngagementEventService
    participant Q as WorkQueue engagement.ingest
    participant W as EngagementIngestWorkHandler
    participant DB as Database
    B->>G: POST /engagement/events with X-MJ-Public-Key
    G->>G: key lookup, CORS, body size, rate limit, bot block
    G->>R: edge context with ClientIP, CountryCode, Sec-GPC
    R->>R: parse body, Turnstile and honeypot checks
    R->>R: classify each event with BotEventClassifier
    R->>R: mint mj_vid only if tracking allowed and a human event exists
    R->>S: EnqueueBatch(events)
    S-->>R: AcceptedCount, MachineEventCount
    R-->>B: 202 Accepted plus optional Set-Cookie mj_vid
    S->>Q: flush every 1s or at 250 events
    Q->>W: deliver batch
    W->>DB: resolve visitors, re-evaluate consent and erasure
    W->>DB: insert MJ Engagement Events, update touch attribution
```

Key properties:

- **No synchronous writes on the hot path.** `EnqueueEvent` / `EnqueueBatch` validate, normalize, classify and
  buffer in memory. The buffer flushes every `DEFAULT_ENGAGEMENT_FLUSH_INTERVAL_MS` (1,000 ms) or at
  `DEFAULT_ENGAGEMENT_MAX_BATCH_SIZE` (250) events. When `DEFAULT_ENGAGEMENT_MAX_BUFFERED_EVENTS` (50,000) is
  reached, new events are refused with `DroppedReason: 'buffer_overflow'` and counted in `OverflowDroppedCount`.
- **Idempotent redelivery, not client deduplication.** `EnqueueEvent` assigns each event a random
  `EventID` (`randomUUID()`) when it is buffered, and that ID travels in the queued payload. A redelivered
  WorkQueue batch therefore reuses the same IDs and skips rows that already exist; permanent per-event errors
  are skipped without re-inserting persisted events, and transient failures retry only the unsettled events.
  The boundary is the enqueue: a client that resends the same request (a retried `fetch()`, a page reload)
  produces new events with new IDs. Deduplicate those in your own reporting if it matters. Events in the
  in-process buffer are not yet durable, and a batch whose WorkQueue publish fails is logged
  (`WorkQueue publish failed`) and dropped, not retried — alert on that log line.
- **Clock bounds.** A client `OccurredAt` outside `[now - 24h, now + 5min]` (`DEFAULT_OCCURRED_AT_MAX_PAST_MS`,
  `DEFAULT_OCCURRED_AT_MAX_FUTURE_MS`) falls back to the server receipt time (`BoundEventOccurredAt`).
- **UUID hygiene.** `VisitorID`, `SplitTestID`, `SplitTestVariantID`, `SourceEntityID` and `PrincipalEntityID`
  must be canonical UUIDs (`NormalizeUuidOrNull`); anything else becomes `null`.
- **Graceful shutdown drains the buffer.** `EngagementEventService` registers with `ShutdownRegistry`.
- **Out-of-order arrival is safe.** First-touch and last-touch attribution are applied chronologically
  (`ApplyVisitorTouchAttribution`), so the result does not depend on delivery order.

> **The WorkQueue must be enabled.** MJAPI calls `ConfigureEngagementWorkQueue(Boolean(workQueue.enabled))`.
> With the WorkQueue disabled, an explicit no-op publisher is installed: the beacon still answers `202`, but
> buffered events are drained without being published, so nothing is persisted.

---

## 3. Public beacon routes

The router is mounted at `ApiRoute('/engagement')` (so it honors `MJAPI_BASE_PATH`), before authentication.
`/engagement` is a reserved server-extension root, and the global CORS middleware skips it so that
`PublicEdgeGuard` alone decides CORS for these routes.

| Route | Body | Response |
|---|---|---|
| `POST /engagement/events` | One event object, or `{ events: [...] }` (at most `DEFAULT_ENGAGEMENT_MAX_EVENTS_PER_REQUEST` = 50) | `202` `{ success, accepted, rejected, machineEvents, overflowDropped }`, plus `visitorKey` only when a key was minted and `ReturnVisitorKeyInResponse` is on |
| `POST /engagement/beacon` | Same as `/events`; accepts `text/plain` bodies from `navigator.sendBeacon()` | Same as `/events` |
| `POST /engagement/consent` | `{ TrackingConsentState, ConsentCategories?, JurisdictionID?, JurisdictionCode?, VisitorKey? }` | `200` `{ success, trackingConsentState, trackingAllowed, enrichmentAllowed }` |
| `POST /engagement/forget` | `{ ApplicationID?, VisitorKey? }` | `200` `{ success, visitorsErased, eventsAnonymized, notesArchived, conversationsCleared }` and a clearing `Set-Cookie`; `500` `forget_failed` otherwise |

Event objects accept PascalCase or camelCase fields (`EventType` / `eventType`, `PageURL` / `pageUrl`, and so on).
Clients can never supply `VisitorID` or a pre-hashed `VisitorKeyHash`; identity comes only from the `mj_vid`
cookie, or from a `VisitorKey` value when no cookie is present.

### Edge checks (`PublicEdgeGuard`)

Every request on all four routes is resolved against an `MJ: Public Endpoints` row. The publishable key
travels in the `X-MJ-Public-Key` (or `X-Public-Endpoint-Key`) header, or in the `endpointKey` / `publicKey`
query parameter — the only option for `navigator.sendBeacon()`, which cannot set headers. Before the body is
read, the guard checks, in order:

| Check | Failure |
|---|---|
| Endpoint lookup | `503 endpoint_lookup_unavailable` when the lookup itself fails; `404 endpoint_not_found` for a missing, malformed or unknown key |
| Endpoint status | `403 endpoint_inactive` unless the row is `Active` |
| Fail-closed CORS (`AllowAnyOrigin` / `AllowedOrigins`) | `403 cors_origin_denied` |
| Declared `Content-Length`, when the endpoint sets `Configuration.MaxBodyBytes` | `413 payload_too_large` |
| `Configuration.BlockKnownBots` on writes | `403 bot_rejected` |
| Sliding-window rate limit — by default per key and client IP; the endpoint's `RateLimit` settings (window, maximum, key strategy) override `DEFAULT_EDGE_RATE_LIMIT_MAX_REQUESTS` = 120 per `DEFAULT_EDGE_RATE_LIMIT_WINDOW_MS` = 60 s; in memory by default or any `IPublicRateLimiter` | `429 rate_limited` with a `Retry-After` header |

The body itself is then read with a hard limit — the endpoint's `MaxBodyBytes` when it is a positive number,
otherwise `DEFAULT_BEACON_MAX_BODY_BYTES` (64 KiB) — so an undeclared or understated length still fails with
`413 payload_too_large`.

Every response carries `Content-Security-Policy: frame-ancestors ...` built from `AllowedFrameDomains`;
`X-Frame-Options: DENY` is added only when that resolves to `frame-ancestors 'none'`.

After the body is parsed, `PublicEdgeGuard.EvaluatePostBodyWriteBotChecks` runs the two optional write checks.
Both are **per endpoint** and are skipped unless the endpoint turns them on:

- **Turnstile** — only when the endpoint has `RequireTurnstile`. The token is read from the
  `X-Turnstile-Token` or `CF-Turnstile-Response` header, or the `cf-turnstile-response` / `TurnstileToken`
  body field; failure is `403 turnstile_failed`. Turnstile tokens are single-use, so every request to such an
  endpoint needs a fresh token.
- **Honeypot** — only when `Configuration.Honeypot.Enabled`. A populated trap (`_mj_hp`, the configured
  `FieldName`, or `Honeypot.Value`) always fails with `403 honeypot_failed`. What else is checked depends on
  whether a secret is configured (`HoneypotSecret` router option or `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`):
  - **Secret set** — the request must also carry a signed timestamp token (`Honeypot.TimestampToken`,
    `_mj_hp_ts`, or the `X-MJ-Honeypot-Token` header) minted by `CreateHoneypotChallenge({ Secret,
    EndpointKey })` and bound to this endpoint's publishable key. It must be older than the minimum fill time
    (`Honeypot.MinFillDurationMs`, default 1.5 s), younger than its maximum age (1 hour), and unused — each
    token is consumed once.
  - **No secret** — the beacon runs trap-only: populated traps are rejected and no token is required.

Because Turnstile tokens and signed honeypot tokens are single-use, a page that sends many beacon calls is
usually served by an endpoint with neither check, while form endpoints (one submission per rendered
challenge) enable them.

**Preflight.** Credentialed cross-origin `fetch()` with the key in a header triggers a CORS preflight that
cannot carry the key. When the preflight asks for `X-MJ-Public-Key` / `X-Public-Endpoint-Key`, the origins in
`PreflightAllowedOrigins` get `204` and any other origin gets `403 cors_origin_denied`. With no
`PreflightAllowedOrigins` configured — or for a key-less preflight that does not request the key header — the
guard cannot resolve an endpoint and answers `404 endpoint_not_found`. A preflight for a query-keyed request
is evaluated against that endpoint's own CORS policy.

### Trusted client IP and country

`PublicClientIdentityResolver` derives the client IP and edge country. Proxy and CDN headers are **ignored by
default**, and they are read only when the immediate socket peer is a **trusted proxy**:

| Option | Default | Effect |
|---|---|---|
| `TrustProxyHeaders` | `false` | Trusts one reverse-proxy hop (`TrustedProxyCount = 1`): the peer is treated as a proxy, and `X-Forwarded-For`, `CloudFront-Viewer-Country` and `X-Vercel-IP-Country` are honored |
| `TrustedProxyCIDRs` / `TrustedProxyCount` | unset / `0` | Router options for hosts that mount the beacon themselves: trust peers inside listed CIDRs or IPs, or an explicit hop count. When CIDRs are listed, only matching peers are trusted |
| `TrustCloudflareHeaders` | `false` | Additionally honors `CF-Connecting-IP` and `CF-IPCountry` — **but only from a peer that is already trusted** by one of the options above |

`TrustCloudflareHeaders` on its own trusts nothing: with neither `TrustProxyHeaders` nor a CIDR or hop
configuration, no peer is a trusted proxy and the Cloudflare headers are ignored. MJAPI's `engagementBeacon`
config exposes `trustProxyHeaders` and `trustCloudflareHeaders` only; a deployment that must pin trust to
Cloudflare's published address ranges mounts the router itself with `TrustedProxyCIDRs`. In every case:

- MJAPI must not be reachable around the proxy, or any caller can claim to be it.
- The proxy must append the real client address to `X-Forwarded-For`; the resolver reads that header right to
  left, skipping only the trusted hops.
- With `TrustCloudflareHeaders` on, `CF-Connecting-IP` is preferred over `X-Forwarded-For`. Any trusted proxy
  that is **not** Cloudflare must therefore remove or replace client-supplied `CF-Connecting-IP` and
  `CF-IPCountry` (and the other geo headers it does not set itself) before forwarding.

A client-supplied country header is never accepted from an untrusted peer. The resolved country drives the
jurisdiction decision in the next section, so turn these on only behind a proxy you control.

### `PublicTrackingContext`

`PublicTrackingContext` (`@memberjunction/global`) is the shared, all-optional envelope public surfaces can use
to carry attribution and consent. Its fields are `VisitorKey`, `SessionId`, `EndpointKey`, `PageUrl`,
`Referrer`, the five `Utm*` fields, `ClickIds`, `CapturedCookies`, `HiddenFields`, `UserAgent`, `Locale`,
`Timezone`, `ConsentState` (`'Unknown' | 'Granted' | 'Denied'`), `ClientIdentity`, `CapturedAtIso` and `Custom`.

`PublicClientIdentityResolver.ExtractTrackingContext()` builds one from a request, and fills only part of it:

| Populated by extraction | Source |
|---|---|
| `EndpointKey` | The resolved endpoint's publishable key |
| `VisitorKey` | A `visitorKey` query or body value, or an allowlisted `mj_visitor_key` cookie — **not** the beacon's `mj_vid` cookie |
| `PageUrl`, `Referrer` | `pageUrl` value, else the request `Origin` plus path; `Referer` header or `referrer` value |
| `UtmSource` ... `UtmContent`, `ClickIds` | `utm_*` and click-ID (`gclid`, `fbclid`, `msclkid`, `li_fat_id`, `ttclid`, `wbraid`, `gbraid`) query or body values |
| `CapturedCookies`, `HiddenFields` | Only names listed in the endpoint's `Configuration.CookieCaptureAllowlist` and `Configuration.HiddenFieldAllowlist` |
| `UserAgent`, `Locale`, `ClientIdentity`, `CapturedAtIso` | The resolved client identity and capture time |

`SessionId`, `Timezone`, `ConsentState` and `Custom` are never set by extraction; your handler supplies them if
it needs them.

`PublicSubmissionEnvelope.TrackingContext` is an **optional integration point**, not an automatic pipeline:
nothing in the beacon reads an envelope, and nothing persists a tracking context on its own. A form, checkout or
page handler that wants engagement events maps the fields onto `IngestEngagementEventInput` (`UTMSource`,
`PageURL`, ...) explicitly and calls `EngagementEventService`, as in
[Emitting an event from server code](#emitting-an-event-from-server-code).

---

## 4. Consent

### The decision

`EvaluateVisitorConsent` (also `CoreVisitorService.Instance.EvaluateConsent`) is a pure function. Every path —
the beacon, the ingest worker, enrichment, `/consent` — calls it, so there is one answer everywhere.

```mermaid
flowchart TD
    A["EvaluateVisitorConsent(input)"] --> B{"IsErased?"}
    B -- yes --> X1["blocked: visitor_erased"]
    B -- no --> C{"TrackingConsentState = Denied?"}
    C -- yes --> X2["blocked: consent_denied"]
    C -- no --> D{"Sec-GPC: 1?"}
    D -- yes --> X3["blocked: global_privacy_control"]
    D -- no --> E{"Opt-in jurisdiction or RequireOptIn?"}
    E -- "yes and not Granted" --> X4["blocked: opt_in_jurisdiction_requires_consent"]
    E -- "no, or Granted" --> F{"ConsentCategories analytics / enrichment"}
    F -- "both not true" --> X5["blocked: category_denied"]
    F -- "one not true" --> P["partial: category_denied"]
    F -- "none defined or all true" --> OK["allowed"]
```

| Input | Effect |
|---|---|
| `TrackingConsentState` | `Denied` blocks everything. `Granted` satisfies opt-in jurisdictions. `Unknown` is allowed only outside opt-in jurisdictions. |
| `JurisdictionCode` | Opt-in when in `OPT_IN_TRACKING_JURISDICTION_CODES`: `EU`, `EEA`, `GB`, `UK`, `CH`, `BR` and every EU/EEA member state code. |
| `RequireOptIn` | Forces opt-in treatment regardless of code (used when the edge country is unknown). |
| `GlobalPrivacyControl` | `Sec-GPC: 1` blocks tracking and enrichment. |
| `ConsentCategories` | Any **defined** `analytics` or `enrichment` value that is not strict boolean `true` denies that category; a malformed container denies both. Omitted categories defer to `TrackingConsentState`. |
| `IsErased` | Always blocks. |

The result is `{ TrackingAllowed, EnrichmentAllowed, Reason }`. The beacon honors `Sec-GPC`; it does not read
the legacy `DNT` header. If your policy treats `DNT: 1` as an opt-out, record it as `TrackingConsentState:
'Denied'` through `/consent` (or `UpdateConsentState`) from your consent banner.

### Unknown edge country

With `RequireOptInWhenJurisdictionUnknown` (default `true`), a request whose edge supplies no trusted country
is treated as opt-in: no `mj_vid` is minted on `/events` or `/beacon`, the worker persists events only for a
visitor with an explicit `Granted` state, and `/consent` reports `trackingAllowed: true` only for `Granted`. A
body-supplied `JurisdictionCode` / `JurisdictionID` or a previously persisted jurisdiction cannot relax this.
Set it to `false` only when every request is guaranteed to come from a non-opt-in region.

### Recording a choice

`POST /engagement/consent` validates the body first — `JurisdictionID` must be a UUID
(`400 invalid_jurisdiction_id`), `ConsentCategories` must be a plain object of booleans with no prototype keys
(`400 invalid_consent_categories`) — and then calls `CoreVisitorService.UpdateConsentState`. The edge country
wins over body jurisdiction fields unless the body names a *stricter* opt-in jurisdiction. Stricter choices
always survive a concurrent write (`PreserveConcurrentOptOut`).

A visitor in an opt-in or unknown jurisdiction has no key yet, because `/events` did not mint one. What
`/consent` does then depends on the request:

| Request without a key | Result |
|---|---|
| `Granted`, and the requested decision allows tracking | Mints the key, persists the visitor, sets the cookie, answers `200` |
| `Granted`, but `Sec-GPC` or `analytics: false` overrides it (including an enrichment-only grant) | Answers `200` with `trackingAllowed: false`; **nothing is persisted and no key is minted**. The `enrichmentAllowed` value describes the request, not a stored choice — no visitor exists to enrich |
| `Unknown` or `Denied` | `400 missing_visitor_key` — there is no visitor to record a refusal against |

A banner must therefore keep its own record of a refusal or an analytics-free choice made before any key
exists (see [Recording a consent banner choice](#recording-a-consent-banner-choice)) and must not send beacon
events until a response reports `trackingAllowed: true`.

### When a key is minted

A cookie-less request receives a new `mj_vid` only when tracking is allowed for its edge jurisdiction, there
is no `Sec-GPC: 1`, **and** at least one event in the request is human traffic. All-machine requests get no
cookie and the worker never auto-creates visitors for machine events. The worker also evaluates consent before
auto-creating any visitor, so an unconsented opt-in or GPC visitor leaves zero `MJ: Visitors` rows.

### Coordinating with MJ Pages

Pages served by MJ Pages do not use the beacon's identity or consent state. They keep their own:

| | Engagement beacon (`/engagement/*`) | MJ Pages (slug routes and verified domains) |
|---|---|---|
| Identity cookie | `mj_vid` (minted by the beacon router) | `mj_vk` (minted by `DefaultPagesVisitorResolver`) |
| Visitor row | `MJ: Visitors` keyed by `HashVisitorKey(mj_vid)` | A **separate** `MJ: Visitors` row keyed by the hash of `mj_vk` |
| Consent input | `TrackingConsentState` and `ConsentCategories` persisted on the visitor, plus `Sec-GPC` | The `mj_consent` cookie (`all`, `analytics`, `functional`, `none`), the page's `ConsentMode`, and `DNT: 1` or `Sec-GPC: 1` |
| Who sets consent | `POST /engagement/consent` | **Your site** — Pages reads `mj_consent` but never sets it |
| Erasure | `POST /engagement/forget` or `ForgetVisitor` | No route; the default resolver does not check `IsErased` or the persisted consent state |

On a site that uses both:

- Write every banner choice to **both** places: post it to `/engagement/consent` and set the first-party
  `mj_consent` cookie on the host that serves the pages. The banner example below does both.
- Erase **both** visitors. `/engagement/forget` erases only the `mj_vid` visitor. Erase the Pages visitor
  server-side with `ForgetVisitor({ RawVisitorKey })` using the `mj_vk` cookie value (it is `HttpOnly`, so
  read it in a server handler), then expire `mj_vk` and `mj_consent`. Until both are erased, the two histories
  are independent: a promotion or merge of one does not reach the other.
- To make Pages share the beacon's identity, consent and erasure rules, pass your own
  `IPagesVisitorResolver` to `CreatePagesEdgeRouter({ VisitorResolver })` and resolve through
  `CoreVisitorService`.

See the [MJ Pages Guide](./MJ_PAGES_GUIDE.md) for how Pages records its own page views and beacon events.

---

## 5. Bot and machine traffic (`IsMachineEvent`)

`ClassifyEngagementEvent(signals)` (`BotEventClassifier.Classify` wraps it) returns
`{ IsMachineEvent, Category, MatchedRule, Confidence }`. Signals are checked in this order: the explicit
hint, `navigator.webdriver`, prefetch headers, a missing user agent, then the user-agent patterns (headless,
link scanner, crawler, HTTP client). The first match wins.

| Category | Signal | Confidence |
|---|---|---|
| `ExplicitFlag` | Caller hint `HintIsMachineEvent` (from `IsMachineEvent: true` on the input) | 1.0 |
| `HeadlessBrowser` | `navigator.webdriver` (`IsWebDriver`), or a `HeadlessChrome` / `Playwright` / `Puppeteer` / `Selenium` / ... user agent | 1.0 / 0.98 |
| `Prefetch` | `Sec-Purpose`, `Purpose` or `X-Purpose` of `prefetch`, `preview` or `prerender` | 0.9 |
| `MissingUserAgent` | No `User-Agent` | 0.85 |
| `LinkScanner` | Mail security gateways and link unfurlers (SafeLinks, Proofpoint, Mimecast, Slackbot, ...) | 0.97 |
| `Crawler` | Search and AI crawlers (Googlebot, Bingbot, GPTBot, ...) | 0.98 |
| `HttpClient` | `curl`, `wget`, `python-requests`, `axios`, ... | 0.95 |
| `Human` | Nothing matched | - |

Machine events are still stored, with `IsMachineEvent = true`, so they stay visible for audit. They never
overwrite a human visitor's attribution snapshots, never mint a cookie, and are excluded by default from
retroactive attribution (`ExcludeMachineEvents`), from split-test statistics and bandit updates, and from
workflow goal exits. Any query you write for analytics should filter `IsMachineEvent = 0` the same way.

---

## 6. Identity: anonymous to known

```mermaid
stateDiagram-v2
    [*] --> Anonymous: first human event or consent grant
    Anonymous --> EnrichmentInferred: RecordEnrichment
    Anonymous --> SelfAsserted: RecordSelfAssertedIdentity
    EnrichmentInferred --> SelfAsserted: RecordSelfAssertedIdentity
    Anonymous --> Verified: PromoteVerifiedIdentity
    EnrichmentInferred --> Verified: PromoteVerifiedIdentity
    SelfAsserted --> Verified: PromoteVerifiedIdentity
    Verified --> Verified: merge another device into this principal
    Anonymous --> Erased: ForgetVisitor
    SelfAsserted --> Erased: ForgetVisitor
    Verified --> Erased: ForgetVisitor
    Erased --> [*]
```

| Method | Confidence after | What it does |
|---|---|---|
| `RecordEnrichment` | `Enrichment Inferred` | Writes `EnrichmentProfile` only when `EnrichmentAllowed`. Never sets the principal. Conditional updates mean an in-flight enrichment can never revive an erased visitor or override a concurrent opt-out. |
| `RecordSelfAssertedIdentity` | `Self Asserted` | For an unverified form submission. Sets the principal only if none is set yet. Default `ResolutionSource` is `Form Submit`. |
| `PromoteVerifiedIdentity` | `Verified` | For a login, magic link or confirmed checkout. If another visitor already holds that principal, merges this one into it. |
| `MergeVisitorIdentity` | Highest of the two | Sets `MergedIntoVisitorID` on the source; keeps earliest first touch, latest last touch, highest confidence, and the stricter privacy state (`Denied` and GPC win). Saves run in one entity transaction. |
| `MergeWidgetVisitorIdentity` | As requested | Joins a Realtime Widget conversation trail to a principal; widget identity delegates to `CoreVisitorService`. |

Promotion is conservative. Principals are compared with `UUIDsEqual` on `EntityID` and exact string equality on
`RecordID` (case-sensitive non-UUID keys stay distinct even under case-insensitive collations). A visitor
already `Verified` to a different principal fails with `Reason: 'conflicting_verified_principal'` instead of
being overwritten. `ResolveIdentityByEmail` maps a verified email to a principal, against `MJ: Users.Email` by
default or any entity and email field you configure (`VisitorIdentityResolutionTarget`).

### Retroactive attribution

Events recorded while a visitor was anonymous carry no principal. Once the visitor resolves, they are
attributed at read time, not by rewriting rows: the effective principal is the event's own principal when it
has one, else its visitor's. Two APIs implement this differently:

| API | How it works | Use it for |
|---|---|---|
| `EngagementEventService.Instance.QueryRetroactiveAttribution(params, contextUser, provider)` | Enumerates the principal's non-erased visitors (following merge chains) with `FindVisitorsForPrincipal`, runs one `RunView` over `MJ: Engagement Events` for events stamped with the principal **or** linked to those visitors, then matches in memory — exact `RecordID` equality, and a visitor-linked event stamped with a *different* principal is never surfaced | Per-person journeys through the normal permission and field-security path |
| `BuildRetroactiveAttributionSQL(options)` | Emits one `EngagementEvent LEFT JOIN Visitor` statement with `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)`, filtering machine events and erased visitors by default; SQL Server syntax by default, PostgreSQL with `Platform: 'postgresql'` | Reporting and warehouse queries you run yourself. It joins only the event's direct visitor, does not walk merge chains, and compares `RecordID` with the database collation |

`QueryRetroactiveAttribution` returns an empty array — after logging — when its event query fails, so an empty
result is not proof that no events exist.

**Goal exits need a stamped principal and a trigger.** Consumers that match on the event's own
`PrincipalEntityID` / `PrincipalRecordID` — workflow goal exits, for example — see only events stamped with a
principal at ingestion, so stamp it on events you emit from server code whenever you know it. Stamping alone
is not enough: the workflow goal-exit listener (`WorkflowEnrollmentGoalExitListener`) reacts to `BaseEntity`
create saves of `MJ: Engagement Events`, and the ingest worker's `ExecuteSQL` insert raises no such save
event. A deployment that relies on goal exits for ingested events must call
`WorkflowEnrollmentService.Instance.HandleEngagementEvent(event, provider, contextUser)` explicitly after each
event is persisted — for example from an ingest work handler that calls
`EngagementEventService.Instance.ProcessIngestBatch`, loads the rows in its `PersistedEventIDs`, and hands each
one to the goal-exit service. The call takes
the persisted row's `ID`, `EventType`, principal, source, `VisitorID` and `IsMachineEvent`, and skips
(`SkippedReason`) machine events, principal-less events and any event whose visitor's consent it cannot
verify. See [Workflows and Task Graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md).

---

## 7. Right to be forgotten

`CoreVisitorService.ForgetVisitor({ VisitorID | RawVisitorKey | VisitorKeyHash, ApplicationID? })` erases a
visitor and every visitor merged into it:

- Clears `EnrichmentProfile`, both attribution snapshots, `Configuration`, the principal, `ResolutionSource` and
  `ResolvedAt`; sets `IsErased = true` and `TrackingConsentState = 'Denied'`. The hash stays, so the same
  cookie can never become an active visitor again.
- Anonymizes `MJ: Engagement Events` **linked to the erased visitors by `VisitorID`** with set-based
  statements: principal columns, `Properties`, `SessionID`, `ClickID` and the `PageURL` query string
  (`EventsAnonymized`). Events that carry the principal but are not linked to an erased visitor are not
  reached. That covers events with no `VisitorID` (typically emitted from server code) and events linked to an
  anonymous visitor whose own row never carried the principal. Find them by the exact principal, whatever
  their `VisitorID`, and anonymize them yourself with `CoreVisitorService.AnonymizeEngagementEventIDs(ids,
  contextUser, provider, { ClearVisitorLink: true })` (see the
  [erasure example](#erasing-everything-for-a-person-data-subject-request)).
- With an `ApplicationID`, archives widget `MJ: AI Agent Notes` and clears `Conversation.VisitorKey` for every
  erased cluster member. It takes one application per call; call it once per widget application that may hold
  the person's conversations. The first call already clears the principal on the cluster, so a later lookup
  by principal no longer finds those visitors. Capture the visitor IDs before the first call and resume from
  them.
- Returns the erased IDs in `ErasedVisitorIDs`. Repeating a call for the same cluster erases it again, so
  deduplicate those IDs rather than summing `VisitorsErased` across calls.
- Runs inside `RunInEntityTransaction` where the provider supports it. `Success` is `true` only when every step
  persisted; otherwise the transaction rolls back and `Errors` explains why.

**Tombstones.** An event can be accepted and still be buffered, queued or on another replica when erasure
runs. When no visitor row exists for the supplied key, `ForgetVisitor` writes an erased tombstone row for that
hash inside the erasure transaction. Later worker deliveries for the key resolve to the tombstone and are
dropped; a racing insert loses on `UQ_Visitor_VisitorKeyHash` and adopts it.

`POST /engagement/forget` clears the `mj_vid` cookie (`Max-Age=0`) only after `Success === true`; on failure it
returns `500 forget_failed` and keeps the cookie so the client can retry. Clients that stored a fallback key
(see `ReturnVisitorKeyInResponse` below) must delete it themselves.

---

## 8. Configuration

MJAPI mounts the beacon automatically at startup, with settings from the `engagementBeacon`
section of `mj.config.cjs` (schema `EngagementBeaconSchema` in `src/engagementBeaconConfigUnits.ts`). Every
request still needs an Active `MJ: Public Endpoints` row.

```js
module.exports = {
  engagementBeacon: {
    enabled: true,                              // default from MJ_ENGAGEMENT_BEACON_ENABLED; false skips mounting
    requireOptInWhenJurisdictionUnknown: true,
    cookieSameSite: 'Lax',                      // 'Lax' | 'Strict' | 'None' ('None' forces Secure)
    secureCookies: true,
    cookieDomain: undefined,                    // e.g. '.northstar-demo.example'
    returnVisitorKeyInResponse: false,
    trustProxyHeaders: false,
    trustCloudflareHeaders: false,
    preflightAllowedOrigins: undefined,         // e.g. ['https://www.northstar-demo.example']
  },
};
```

| Setting | Default | Notes |
|---|---|---|
| `enabled` | `true` | `MJ_ENGAGEMENT_BEACON_ENABLED=false` (or `0`, `no`, `off`) turns it off; blank counts as unset. An explicit config value wins. |
| `cookieSameSite` | `'Lax'` | Use `'None'` only for cross-site embeds; it always forces `Secure`. |
| `cookieDomain` | unset | Share `mj_vid` across subdomains. |
| `returnVisitorKeyInResponse` | `false` | Echoes a newly minted key as `visitorKey` in JSON. The cookie is `HttpOnly`; this exposes the same secret to script, so enable it only for cross-site embeds whose browsers block the cookie. Those clients must use `fetch()` (not `sendBeacon()`) for the request that mints the key, resend it as `VisitorKey`, and delete it after `/forget`. |
| `requireOptInWhenJurisdictionUnknown`, `trustProxyHeaders`, `trustCloudflareHeaders`, `preflightAllowedOrigins` | see sections 3 and 4 | |

Hosts that mount the router themselves use `MountEngagementBeaconRoute(app, options)` with
`EngagementBeaconRouterOptions`. `ResolveProvider` is called at most once per request and the result is shared
by the endpoint lookup and the handler. Set `ProviderAlreadyIsolated: true` when it already returns a fresh
per-request provider (MJAPI passes `() => CreateIsolatedProvider()`); otherwise `/consent` and `/forget` call
`CreateIndependentInstance()` once, so erasure transactions never nest into a shared provider. Self-mounting
hosts also get the options `mj.config.cjs` does not expose: `TrustedProxyCIDRs` / `TrustedProxyCount`,
`HoneypotSecret`, `TurnstileVerifier`, `ExpectedTurnstileHostnames` and a shared `RateLimiter`. Under MJAPI the
signed-honeypot secret comes from `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`; without it, honeypot-enabled endpoints run
trap-only.

---

## 9. Code examples

### Sending events from a page

A small browser module, `beacon-client.ts`, that the consent example below also imports:

```typescript
export const API_BASE = 'https://api.northstar-demo.example';
export const PUBLIC_KEY = 'pk_live_northstar_summit_2027';

export interface BeaconEvent {
  EventType: 'Page View' | 'Page CTA' | 'Form View' | 'Form Submit' | 'Split Test Expose' | 'Custom';
  Channel?: 'Web';
  PageURL?: string;
  CampaignCode?: string;
  UTMSource?: string;
  UTMCampaign?: string;
  SplitTestID?: string;
  SplitTestVariantID?: string;
  OccurredAt?: string;
  IsWebDriver?: boolean;
}

export interface BeaconResponse {
  success: true;
  accepted: number;
  rejected: number;
  machineEvents: number;
  overflowDropped: number;
  visitorKey?: string;
}

/**
 * Anti-abuse inputs. Send them only when the endpoint enables the matching check (see "Edge checks");
 * both tokens are single-use, so obtain a fresh one for every request.
 */
export interface BeaconProtection {
  /** Cloudflare Turnstile token, required when the endpoint has `RequireTurnstile`. */
  TurnstileToken?: string;
  /** Signed token the page was rendered with (`CreateHoneypotChallenge`), required when the endpoint enables
   *  `Honeypot` and a honeypot secret is configured. */
  HoneypotTimestampToken?: string;
}

interface ProtectionFields {
  TurnstileToken?: string;
  Honeypot?: { TimestampToken: string };
}

export function BuildProtectionFields(protection: BeaconProtection): ProtectionFields {
  const fields: ProtectionFields = {};
  if (protection.TurnstileToken) fields.TurnstileToken = protection.TurnstileToken;
  if (protection.HoneypotTimestampToken) fields.Honeypot = { TimestampToken: protection.HoneypotTimestampToken };
  return fields;
}

export async function TrackPageView(campaignCode: string, protection: BeaconProtection = {}): Promise<BeaconResponse> {
  const event: BeaconEvent = {
    EventType: 'Page View',
    PageURL: window.location.href,
    CampaignCode: campaignCode,
    OccurredAt: new Date().toISOString(),
    IsWebDriver: navigator.webdriver === true,
  };
  const response = await fetch(`${API_BASE}/engagement/events`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-MJ-Public-Key': PUBLIC_KEY },
    body: JSON.stringify({ events: [event], ...BuildProtectionFields(protection) }),
  });
  if (!response.ok) {
    // 4xx/5xx bodies are { success: false, errorCode, error }, never a BeaconResponse.
    throw new Error(`Engagement beacon rejected the request (HTTP ${response.status})`);
  }
  return (await response.json()) as BeaconResponse;
}

/** Fire-and-forget on page hide. sendBeacon cannot set headers, so the key goes in the query string. */
export function TrackCtaOnUnload(protection: BeaconProtection = {}): boolean {
  const event: BeaconEvent = { EventType: 'Page CTA', PageURL: window.location.href };
  return navigator.sendBeacon(
    `${API_BASE}/engagement/beacon?endpointKey=${encodeURIComponent(PUBLIC_KEY)}`,
    new Blob([JSON.stringify({ events: [event], ...BuildProtectionFields(protection) })], { type: 'text/plain' }),
  );
}
```

The protection fields sit beside `events`, at the top level of the body, which is where the guard looks for
them. A signed honeypot token must be minted server-side when the page is rendered, bound to the endpoint's
publishable key — `CreateHoneypotChallenge({ Secret, EndpointKey: PUBLIC_KEY })` — and the page needs a new one
for each protected request.

### Recording a consent banner choice

The banner records every choice in two places: the host-owned `mj_consent` cookie that MJ Pages reads, and
`/engagement/consent`. The two directions are handled differently, so a failed request can never leave
analytics on:

- **A refusal takes effect at once.** Any choice without analytics writes `mj_consent=functional` before the
  request is sent, so it holds even if the request fails or the page closes.
- **A grant waits for confirmation.** `analytics` / `all` is written only after the response is `res.ok`
  **and** the body reports `success: true` with `trackingAllowed: true`. A failed grant leaves the previous
  cookie, including any earlier refusal, unchanged.

The cookie doubles as the banner's local record of a refusal made before any key exists
(`400 missing_visitor_key`), which server code checks before emitting telemetry (see
[Emitting an event from server code](#emitting-an-event-from-server-code)).

```typescript
import { API_BASE, PUBLIC_KEY, BuildProtectionFields, type BeaconProtection } from './beacon-client';

type ConsentState = 'Unknown' | 'Granted' | 'Denied';
type PagesConsentChoice = 'all' | 'analytics' | 'functional' | 'none';

interface ConsentDecisionBody {
  success: true;
  trackingConsentState: ConsentState;
  trackingAllowed: boolean;
  enrichmentAllowed: boolean;
  visitorKey?: string;
}

interface ConsentErrorBody {
  success: false;
  errorCode: string;
  error: string;
}

export type ConsentOutcome =
  /** The server answered with a decision. Send beacon events only when `TrackingAllowed` is true. */
  | { Status: 'applied'; TrackingAllowed: boolean; EnrichmentAllowed: boolean }
  /** A refusal before any key exists: there is no visitor to update, so only the local record holds it. */
  | { Status: 'local_only' }
  | { Status: 'failed'; HttpStatus: number; ErrorCode: string };

/** One year, so the banner asks again annually. */
const CONSENT_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

function isDecisionBody(value: unknown): value is ConsentDecisionBody {
  if (typeof value !== 'object' || value === null) return false;
  const body = value as Partial<ConsentDecisionBody>;
  return body.success === true && typeof body.trackingAllowed === 'boolean' && typeof body.enrichmentAllowed === 'boolean';
}

function isErrorBody(value: unknown): value is ConsentErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const body = value as Partial<ConsentErrorBody>;
  return body.success === false && typeof body.errorCode === 'string';
}

function toPagesChoice(analytics: boolean, enrichment: boolean): PagesConsentChoice {
  if (analytics) return enrichment ? 'all' : 'analytics';
  return 'functional'; // strictly necessary cookies (sticky split-test arms) only
}

/** MJ Pages reads `mj_consent` on its own requests but never sets it; the site owns this cookie. */
function writePagesConsentCookie(choice: PagesConsentChoice): void {
  document.cookie = `mj_consent=${choice}; Path=/; Max-Age=${CONSENT_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax; Secure`;
}

export async function SaveConsent(
  analytics: boolean,
  enrichment: boolean,
  protection: BeaconProtection = {},
): Promise<ConsentOutcome> {
  // Denials apply locally first: they must hold even when the request below fails.
  if (!analytics) writePagesConsentCookie('functional');

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/engagement/consent`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-MJ-Public-Key': PUBLIC_KEY },
      body: JSON.stringify({
        TrackingConsentState: analytics || enrichment ? 'Granted' : 'Denied',
        ConsentCategories: { analytics, enrichment },
        ...BuildProtectionFields(protection),
      }),
    });
  } catch {
    return { Status: 'failed', HttpStatus: 0, ErrorCode: 'network_error' };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && isDecisionBody(body)) {
    // Affirmative Pages consent only after the server confirmed it; an overridden grant (GPC) stays a refusal.
    writePagesConsentCookie(
      body.trackingAllowed ? toPagesChoice(true, enrichment && body.enrichmentAllowed) : 'functional',
    );
    return { Status: 'applied', TrackingAllowed: body.trackingAllowed, EnrichmentAllowed: body.enrichmentAllowed };
  }
  const errorCode = isErrorBody(body) ? body.errorCode : 'invalid_response';
  if (response.status === 400 && errorCode === 'missing_visitor_key') {
    return { Status: 'local_only' }; // a refusal; the cookie written above is the only record of it
  }
  return { Status: 'failed', HttpStatus: response.status, ErrorCode: errorCode };
}
```

Two cases deserve care. An analytics-free grant made before any key exists (enrichment only) comes back
`applied` with `TrackingAllowed: false`, but nothing was persisted and no key was minted, so treat
`EnrichmentAllowed` as advisory — enrichment is enforced server-side by `RecordEnrichment` against the stored
visitor. And on `failed`, keep telemetry off until a later call succeeds: a refusal is already in the
`mj_consent` cookie, and a grant has not been written, so MJ Pages keeps applying the previous choice. When
there is no previous cookie, Pages falls back to the page's `ConsentMode` and the visitor's jurisdiction.

### Emitting an event from server code

Server code uses the same buffer as the beacon. Stamp the principal when you know it, and pass the edge
signals so consent and bot rules apply.

The ingest worker enforces the consent **stored on a visitor**. It cannot see a refusal that exists only in
the banner's local record: when the request has no `mj_vid`, or the key matches no visitor, the worker
evaluates the event as `Unknown` consent for its jurisdiction. In a region that does not require opt-in, it
then persists the event, principal included. So check the host-side decision first — the person's local
choice, the edge jurisdiction and `Sec-GPC` — and enqueue nothing when it denies tracking.

```typescript
import type { Request } from 'express';
import { LogError } from '@memberjunction/core';
import {
  CoreVisitorService,
  EngagementEventService,
  ExtractVisitorKeyFromCookieHeader,
  type ResolvedVisitorPrincipal,
  type VisitorTrackingConsentState,
} from '@memberjunction/server';

/** The banner's local record (see "Recording a consent banner choice"). */
const LOCAL_CONSENT_COOKIE = 'mj_consent';

/** Maps the banner's local record to a consent state; no record means the person has not chosen. */
function localConsentState(cookieHeader: string | undefined): VisitorTrackingConsentState {
  // The helper reads any named cookie; it is not limited to mj_vid.
  const choice = ExtractVisitorKeyFromCookieHeader(cookieHeader, LOCAL_CONSENT_COOKIE)?.toLowerCase();
  if (choice === 'all' || choice === 'analytics') return 'Granted';
  if (choice === 'functional' || choice === 'none') return 'Denied';
  return 'Unknown';
}

export function RecordSummitRegistration(
  req: Request,
  principal: ResolvedVisitorPrincipal,
  registrationEntityID: string,
  registrationID: string,
  edgeCountryCode: string | null,
): void {
  const globalPrivacyControl = req.get('sec-gpc') === '1';
  const hostDecision = CoreVisitorService.Instance.EvaluateConsent({
    TrackingConsentState: localConsentState(req.headers.cookie),
    JurisdictionCode: edgeCountryCode,
    RequireOptIn: edgeCountryCode === null,
    GlobalPrivacyControl: globalPrivacyControl,
  });
  if (!hostDecision.TrackingAllowed) return; // the person refused, or has not opted in where that is required

  const result = EngagementEventService.Instance.EnqueueEvent({
    EventType: 'Form Submit',
    Channel: 'Web',
    RawVisitorKey: ExtractVisitorKeyFromCookieHeader(req.headers.cookie) ?? null,
    PrincipalEntityID: principal.EntityID,
    PrincipalRecordID: principal.RecordID,
    SourceEntityID: registrationEntityID,
    SourceRecordID: registrationID,
    CampaignCode: 'summit-2027',
    JurisdictionCode: edgeCountryCode,
    RequireOptIn: edgeCountryCode === null,
    GlobalPrivacyControl: globalPrivacyControl,
    BotSignals: { UserAgent: req.get('user-agent') ?? null },
  });
  if (!result.Accepted) {
    LogError(`Summit 2027 registration event dropped: ${result.DroppedReason ?? 'unknown'}`);
  }
}
```

The host-side check adds to the worker's checks; it does not replace them. A visitor whose stored state is
`Denied` or erased is still dropped by the worker. The handler must be able to read the same local record
the banner writes. If the API runs on a different host from the banner, the `mj_consent` cookie is not sent
to it, so pass the choice in the request or keep the record on the server.

### Promoting a visitor after a verified sign-in

```typescript
import type { Request } from 'express';
import { LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  CoreVisitorService,
  ExtractVisitorKeyFromCookieHeader,
  type PromoteVerifiedIdentityResult,
} from '@memberjunction/server';

export async function PromoteAfterSignIn(
  req: Request,
  verifiedEmail: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<PromoteVerifiedIdentityResult | null> {
  const rawVisitorKey = ExtractVisitorKeyFromCookieHeader(req.headers.cookie);
  if (!rawVisitorKey) return null; // no anonymous trail on this browser

  const visitors = CoreVisitorService.Instance;
  const principal = await visitors.ResolveIdentityByEmail(verifiedEmail, contextUser, provider);
  if (!principal) return null;

  const result = await visitors.PromoteVerifiedIdentity(
    { RawVisitorKey: rawVisitorKey, Principal: principal, ResolutionSource: 'Login' },
    contextUser,
    provider,
  );
  if (!result.Success) {
    LogError(`Visitor promotion refused: ${result.Reason ?? 'unknown'}`);
    return result;
  }
  const merged = result.MergedSourceVisitorID !== undefined
    && result.CanonicalVisitor !== null
    && !UUIDsEqual(result.MergedSourceVisitorID, result.CanonicalVisitor.ID);
  if (merged) {
    // This browser's history now rolls up to the principal's existing visitor.
    LogStatus(`Visitor ${result.MergedSourceVisitorID} merged into ${result.CanonicalVisitor?.ID}`);
  }
  return result;
}
```

### Reading a principal's journey

```typescript
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  EngagementEventService,
  type ResolvedVisitorPrincipal,
  type RetroactiveAttributedEvent,
} from '@memberjunction/server';

export async function LoadSummitJourney(
  principal: ResolvedVisitorPrincipal,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RetroactiveAttributedEvent[]> {
  const events = await EngagementEventService.Instance.QueryRetroactiveAttribution(
    { Principal: principal, ExcludeMachineEvents: true, Since: new Date('2027-01-01T00:00:00Z') },
    contextUser,
    provider,
  );
  return events.filter((e) => e.CampaignCode === 'summit-2027');
}
```

For plain listing, query the entity with machine traffic filtered out. Validate the ID before it goes into
the filter:

```typescript
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJEngagementEventEntity } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';

export async function LoadHumanEvents(
  visitorID: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<MJEngagementEventEntity[]> {
  if (!IsValidUUID(visitorID)) throw new Error('visitorID must be a UUID');
  const result = await RunView.FromMetadataProvider(provider).RunView<MJEngagementEventEntity>(
    {
      EntityName: 'MJ: Engagement Events',
      ExtraFilter: `VisitorID='${visitorID}' AND IsMachineEvent=0`,
      OrderBy: 'OccurredAt DESC',
      ResultType: 'entity_object',
    },
    contextUser,
  );
  if (!result.Success) throw new Error(result.ErrorMessage ?? 'Engagement event query failed');
  return result.Results;
}
```

### Erasing everything for a person (data subject request)

A server-side erasure must not report success after a failed lookup, must not double-count a merge cluster,
must survive a partial failure, and must reach every place the person's data lives: each of their visitors
(and the visitors merged into them), the widget data of every application that hosts the Realtime Widget,
and every event that carries the principal but is not linked to one of those visitors.

**Capture a worklist before you erase anything.** The first `ForgetVisitor` call for a visitor clears
`PrincipalEntityID` / `PrincipalRecordID` on every member of its merge cluster. Suppose the call for the first
widget application succeeds and the call for the second fails. Rerunning the whole request would then
enumerate visitors by principal again, find none, and leave the second application's widget conversations
and notes in place for good. So enumerate once, save the visitor IDs and application IDs to a durable
worklist **before the first mutation**, and resume incomplete items from that worklist. `ForgetVisitor` by
`VisitorID` still finds an erased visitor and its merge cluster, and erasure keeps each `VisitorKeyHash`, so a
resumed pass for a later application still reaches that cluster's widget data.

MJ has no erasure-worklist entity, so the host implements `ErasureWorklistStore` — for example, as a table in
the host application's schema. The worklist links a person to their visitor IDs, so it is personal data in
its own right. Restrict it to the people and service account that run erasure, and delete it when the request
is closed (keep only a completion record without the visitor IDs if you need one for your records).

```typescript
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { CoreVisitorService, type ResolvedVisitorPrincipal } from '@memberjunction/server';

/** One ForgetVisitor call. `ApplicationID: null` is the single pass made when there is no widget application. */
export interface ErasureWorkItem {
  VisitorID: string;
  ApplicationID: string | null;
  Done: boolean;
}

/** Captured before any mutation and saved after every step. */
export interface ErasureWorklist {
  RequestID: string;
  Principal: ResolvedVisitorPrincipal;
  ApplicationIDs: string[];
  Items: ErasureWorkItem[];
  ErasedVisitorIDs: string[];
  EventsAnonymized: number;
  NotesArchived: number;
  ConversationsCleared: number;
  ResidualEventsAnonymized: number;
  /** Visitors outside the erased clusters whose events carried the principal; those links are now cleared. */
  UnlinkedVisitorIDs: string[];
  ResidualEventsDone: boolean;
}

/** Host-implemented, access-controlled durable store. Both methods throw on failure. */
export interface ErasureWorklistStore {
  Load(requestID: string): Promise<ErasureWorklist | null>;
  Save(worklist: ErasureWorklist): Promise<void>;
}

interface VisitorPrincipalRow {
  ID: string;
  PrincipalRecordID: string | null;
}

interface EventPrincipalRow extends VisitorPrincipalRow {
  VisitorID: string | null;
}

function principalFilter(principal: ResolvedVisitorPrincipal): string {
  return `PrincipalEntityID='${principal.EntityID}' AND PrincipalRecordID='${EscapeSQLString(principal.RecordID)}'`;
}

/** Checked read: a failed query throws instead of looking like "nothing to erase". */
async function loadPrincipalRows<T extends VisitorPrincipalRow>(
  entityName: 'MJ: Visitors' | 'MJ: Engagement Events',
  fields: string[],
  principal: ResolvedVisitorPrincipal,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<T[]> {
  const result = await RunView.FromMetadataProvider(provider).RunView<T>(
    { EntityName: entityName, ExtraFilter: principalFilter(principal), Fields: fields, ResultType: 'simple', BypassCache: true },
    contextUser,
  );
  if (!result.Success) throw new Error(`${entityName} lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
  // Exact match: a case-insensitive collation must not pull in a different non-UUID record key.
  return result.Results.filter((row) => row.PrincipalRecordID === principal.RecordID);
}

function sameApplication(a: string | null, b: string | null): boolean {
  return a === null || b === null ? a === b : UUIDsEqual(a, b);
}

/** Returns the saved worklist for the request, or enumerates once and saves it before anything is erased. */
async function captureWorklist(
  requestID: string,
  principal: ResolvedVisitorPrincipal,
  widgetApplicationIDs: readonly string[],
  store: ErasureWorklistStore,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<ErasureWorklist> {
  const existing = await store.Load(requestID);
  if (existing) {
    const samePrincipal = UUIDsEqual(existing.Principal.EntityID, principal.EntityID)
      && existing.Principal.RecordID === principal.RecordID;
    if (!samePrincipal) throw new Error(`Erasure request ${requestID} belongs to a different principal`);
    return existing; // never re-enumerate: erased visitors no longer carry the principal
  }
  const visitors = await loadPrincipalRows<VisitorPrincipalRow>(
    'MJ: Visitors', ['ID', 'PrincipalRecordID'], principal, contextUser, provider,
  );
  const passes: Array<string | null> = widgetApplicationIDs.length > 0 ? [...widgetApplicationIDs] : [null];
  const worklist: ErasureWorklist = {
    RequestID: requestID,
    Principal: { EntityID: principal.EntityID, RecordID: principal.RecordID },
    ApplicationIDs: [...widgetApplicationIDs],
    Items: visitors.flatMap((visitor) =>
      passes.map((applicationID) => ({ VisitorID: visitor.ID, ApplicationID: applicationID, Done: false })),
    ),
    ErasedVisitorIDs: [],
    EventsAnonymized: 0,
    NotesArchived: 0,
    ConversationsCleared: 0,
    ResidualEventsAnonymized: 0,
    UnlinkedVisitorIDs: [],
    ResidualEventsDone: false,
  };
  await store.Save(worklist);
  return worklist;
}

/** Runs every pending item; ForgetVisitor takes one ApplicationID per call and erases the whole merge cluster. */
async function forgetPendingItems(
  worklist: ErasureWorklist,
  store: ErasureWorklistStore,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  const firstPass = worklist.ApplicationIDs[0] ?? null;
  for (const item of worklist.Items) {
    if (item.Done) continue;
    const result = await CoreVisitorService.Instance.ForgetVisitor(
      { VisitorID: item.VisitorID, ApplicationID: item.ApplicationID ?? undefined },
      contextUser,
      provider,
    );
    if (!result.Success) throw new Error(`Erasure failed for visitor ${item.VisitorID}: ${result.Errors.join('; ')}`);
    // Later application passes re-touch the same event rows, so count events on the first pass only.
    if (sameApplication(item.ApplicationID, firstPass)) worklist.EventsAnonymized += result.EventsAnonymized;
    worklist.NotesArchived += result.NotesArchived;
    worklist.ConversationsCleared += result.ConversationsCleared;
    worklist.ErasedVisitorIDs = Array.from(new UUIDSet([...worklist.ErasedVisitorIDs, ...result.ErasedVisitorIDs]));
    // This call covered every cluster member for this application, so their pending items are done too.
    const cluster = new UUIDSet(result.ErasedVisitorIDs);
    for (const other of worklist.Items) {
      if (other === item || (sameApplication(other.ApplicationID, item.ApplicationID) && cluster.Has(other.VisitorID))) {
        other.Done = true;
      }
    }
    await store.Save(worklist);
  }
}

/**
 * ForgetVisitor reaches events only through the erased visitors' IDs. An event can carry the principal with no
 * visitor, or with an anonymous visitor whose own row never carried the principal; this finds both by the
 * exact principal, whatever their VisitorID, anonymizes them, and clears their visitor link. It is driven by the
 * principal still on the events, so calling it again is safe (for example, after the ingest queue drains).
 */
export async function AnonymizeResidualPrincipalEvents(
  worklist: ErasureWorklist,
  store: ErasureWorklistStore,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  const events = await loadPrincipalRows<EventPrincipalRow>(
    'MJ: Engagement Events', ['ID', 'PrincipalRecordID', 'VisitorID'], worklist.Principal, contextUser, provider,
  );
  const erased = new UUIDSet(worklist.ErasedVisitorIDs);
  const unlinked = new UUIDSet(worklist.UnlinkedVisitorIDs);
  for (const event of events) {
    if (event.VisitorID && !erased.Has(event.VisitorID)) unlinked.Add(event.VisitorID);
  }
  worklist.UnlinkedVisitorIDs = Array.from(unlinked);
  await store.Save(worklist); // record the links before the update below clears them
  worklist.ResidualEventsAnonymized += await CoreVisitorService.Instance.AnonymizeEngagementEventIDs(
    events.map((event) => event.ID),
    contextUser,
    provider,
    { ClearVisitorLink: true },
  );
  worklist.ResidualEventsDone = true;
  await store.Save(worklist);
}

/**
 * Runs or resumes one erasure request. On a thrown error, fix the cause and call it again with the same
 * `requestID`: it continues from the saved worklist and never re-enumerates by principal.
 * `provider` should be an isolated instance: ForgetVisitor opens its own entity transaction.
 * `widgetApplicationIDs` lists every application whose Realtime Widget may hold this person's conversations.
 */
export async function ErasePrincipalData(
  requestID: string,
  principal: ResolvedVisitorPrincipal,
  widgetApplicationIDs: readonly string[],
  store: ErasureWorklistStore,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<ErasureWorklist> {
  if (!IsValidUUID(principal.EntityID) || !principal.RecordID) throw new Error('Invalid principal');
  if (!widgetApplicationIDs.every((id) => IsValidUUID(id))) throw new Error('Widget application IDs must be UUIDs');

  const worklist = await captureWorklist(requestID, principal, widgetApplicationIDs, store, contextUser, provider);
  await forgetPendingItems(worklist, store, contextUser, provider);
  if (!worklist.ResidualEventsDone) await AnonymizeResidualPrincipalEvents(worklist, store, contextUser, provider);
  return worklist;
}
```

Three things the example leaves to you:

- **Events still in flight.** An event stamped with the principal can still be buffered or queued when the
  request runs. Call `AnonymizeResidualPrincipalEvents` again once the `engagement.ingest` queue has drained.
- **Unlinked anonymous visitors.** `UnlinkedVisitorIDs` lists visitors whose own rows never carried the
  principal but whose events did, such as a browser that registered without signing in. Anonymization leaves
  an event's `EventType`, `SourceEntityID` and `SourceRecordID` in place, so the example clears the event's
  `VisitorID` too. That stops the anonymized event from tying the anonymous trail back to the person. The
  visitors themselves and their other events are untouched. If your policy treats them as the person's
  browsers, append `{ VisitorID, ApplicationID, Done: false }` items for them (one per pass), save the
  worklist, and call `ErasePrincipalData` again.
- **Counts.** A crash between a successful step and its `Save` repeats that step on resume, so a count can
  include the same rows twice. The proof of completion is that every item is `Done` and
  `ResidualEventsDone` is `true`, not the counts.

Erasing visitor data does not touch communication records. Pair it with
`CommsActivityWorker.EraseEndpointPII` for the person's email or phone endpoints — see the
[Communications Guide](COMMUNICATIONS_GUIDE.md).

---

## 10. How other subsystems use engagement events

| Consumer | Uses |
|---|---|
| Split tests | `Split Test Expose` and `Split Test Goal` events with `SplitTestID` / `SplitTestVariantID`; statistics and bandit updates exclude `IsMachineEvent`. See the [Split Tests Guide](./SPLIT_TESTS_GUIDE.md). |
| Workflow enrollment | Goal-exit rules match new `MJ: Engagement Events` rows by `EventType` and source record against the event's **own** principal; machine events, principal-less events, erased visitors, GPC, `analytics = false` and unverifiable visitors never trigger an exit. The automatic listener fires only on `BaseEntity` create saves, so events persisted by the ingest worker need an explicit `HandleEngagementEvent` call (see [Retroactive attribution](#retroactive-attribution)). See [Workflows and Task Graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md). |
| Communications | `Email` / `SMS` channel events and the visitor's consent sit beside, not inside, the communication consent model (`MJ: Communication Principal Preferences`). See the [Communications Guide](COMMUNICATIONS_GUIDE.md). |
| Pages and public hosting | Page views, CTAs and form events from rendered pages, recorded under MJ Pages' own `mj_vk` identity and `mj_consent` rules (see [Coordinating with MJ Pages](#coordinating-with-mj-pages)). Pages' default data access writes events with `BaseEntity.Save()`, which `AllowCreateAPI: false` rejects, so confirm page events actually persist in your deployment and route them through `EngagementEventService` when they do not. See the [MJ Pages Guide](./MJ_PAGES_GUIDE.md) and [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md). |

---

## 11. Production security and privacy checklist

**Edge and transport**

- [ ] Every site that calls the beacon has its own Active `MJ: Public Endpoints` row with an explicit
      `AllowedOrigins` list. `AllowAnyOrigin` is off.
- [ ] `trustProxyHeaders` / `trustCloudflareHeaders` are on **only** when MJAPI sits behind that proxy and
      cannot be reached around it. Otherwise geo and IP headers are spoofable and rate limits are bypassable.
      `trustCloudflareHeaders` is paired with `trustProxyHeaders` (or `TrustedProxyCIDRs`), and any
      non-Cloudflare proxy strips client-supplied `CF-*` headers.
- [ ] Multi-instance deployments use a shared rate limiter (`IPublicRateLimiter`, for example the Redis
      limiter), not the per-process in-memory default.
- [ ] Form and other low-volume endpoints exposed to abuse set `RequireTurnstile` and `Honeypot.Enabled`, and
      `MJ_PUBLIC_EDGE_HONEYPOT_SECRET` is set so the honeypot verifies signed timestamp tokens instead of running
      trap-only. The pages that post to them supply a fresh Turnstile token and a fresh
      `CreateHoneypotChallenge` token, bound to the endpoint key, per request.
- [ ] `secureCookies` is `true`. `cookieSameSite: 'None'` is used only for genuine cross-site embeds.
- [ ] `returnVisitorKeyInResponse` stays `false` unless a cross-site embed requires it, and those clients delete
      the stored key after `/forget`.

**Consent (GDPR / UK GDPR / LGPD / CCPA-CPRA)**

- [ ] `requireOptInWhenJurisdictionUnknown` stays `true` unless every request provably comes from a
      non-opt-in region.
- [ ] Your consent banner posts every choice to `/engagement/consent` with explicit `ConsentCategories`, so the
      stored state matches what the person saw, checks the response status, and keeps its own record of
      refusals made before a key exists (`400 missing_visitor_key`).
- [ ] The banner applies a refusal locally at once, but writes an affirmative `mj_consent` value only after a
      `res.ok` response whose body reports `success: true`.
- [ ] Server code that emits events checks the host-side decision first, including the locally recorded
      refusal, the edge jurisdiction and `Sec-GPC`. The worker cannot see a refusal that was never stored on
      a visitor.
- [ ] If the site also serves MJ Pages, the banner sets the `mj_consent` cookie on the pages' host too; Pages
      reads only that cookie, the page's `ConsentMode`, and `DNT` / `Sec-GPC`.
- [ ] `Sec-GPC: 1` is treated as an opt-out of sale/sharing for CCPA purposes; the beacon already blocks
      tracking and enrichment for it. Decide how you treat legacy `DNT` and record it as `Denied` if needed.
- [ ] Third-party enrichment runs only through `RecordEnrichment`, which enforces `EnrichmentAllowed`.
- [ ] `MJ: Jurisdictions` rows exist and are `Active` for the regions you serve.

**Data minimization and retention**

- [ ] Event `Properties` never carry raw email addresses, names or payment data; reference records through
      `SourceEntityID` / `SourceRecordID` instead.
- [ ] Personal data never appears in page URLs. `PageURL` keeps its query string (only credentials and the
      fragment are removed); erasure strips it, normal retention does not.
- [ ] Endpoint `CookieCaptureAllowlist` and `HiddenFieldAllowlist` list only the values you need.
- [ ] A retention job archives or deletes old `MJ: Engagement Events` according to your policy.

**Right to be forgotten**

- [ ] `/engagement/forget` is reachable from your privacy page, and support staff have a server-side path
      for requests made by email: a checked enumeration of the principal's visitors, saved to an
      access-controlled worklist of visitor IDs and application IDs **before** anything is erased;
      `ForgetVisitor` per visitor and per widget application, resumed from that worklist after a failure (never
      by enumerating the principal again); and `AnonymizeEngagementEventIDs` with `ClearVisitorLink: true` for
      every remaining event that carries the exact principal, whatever its `VisitorID`.
- [ ] Sites that also serve MJ Pages erase the `mj_vk` visitor as well, and expire `mj_vk` and `mj_consent`.
- [ ] Erasure of a person also covers communication endpoints (`CommsActivityWorker.EraseEndpointPII`) and any
      application tables that hold their data.
- [ ] Erasure runs with an isolated provider so its transaction cannot nest into shared work.

**Operations**

- [ ] The WorkQueue is enabled on hosts that receive beacon traffic; otherwise accepted events are discarded.
- [ ] Dashboards and exports filter `IsMachineEvent = 0`.
- [ ] Alerts watch `OverflowDroppedCount`, `WorkQueue publish failed` log lines (those batches are dropped)
      and dead-lettered `engagement.ingest` batches.
- [ ] If workflows use goal exits, ingested events are handed to `HandleEngagementEvent` after persistence.

---

## 12. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `404 endpoint_not_found` on every request | The key is missing, malformed or unknown. |
| `403 endpoint_inactive` / `403 cors_origin_denied` | The endpoint row is not `Active`, or the origin is not in `AllowedOrigins`. |
| `404 endpoint_not_found` on `OPTIONS` | The key is in a header and `preflightAllowedOrigins` is not configured. |
| `403 cors_origin_denied` on `OPTIONS` | The key is in a header and the origin is not in `preflightAllowedOrigins`. |
| `403 turnstile_failed` / `403 honeypot_failed` | The endpoint enables that check and the request lacked a fresh, valid token (or a trap field was filled). |
| `413 payload_too_large` | The body exceeds the endpoint's `MaxBodyBytes` (64 KiB by default). |
| `202` but no rows appear | WorkQueue disabled or the batch publish failed; or the visitor is in an opt-in or unknown jurisdiction without `Granted`; or GPC; or the ingest provider lacks `ExecuteSQL`, so the fallback `Save()` is rejected by `AllowCreateAPI: false`. Machine events with no visitor still persist (with no `VisitorID`) when consent rules allow. |
| No `mj_vid` cookie is set | Same consent reasons, or all events in the request were machine events (headless test browsers included). |
| Events attributed to no one after sign-in | The visitor was not promoted; call `PromoteVerifiedIdentity` (or `RecordSelfAssertedIdentity`) from your sign-in or form handler. |
| `/forget` returns `500` | A step of the erasure failed and was rolled back; the cookie is kept so the client can retry. Check `Errors` in the server log. |

---

## Related reading

- [`@memberjunction/server` README](../packages/MJServer/README.md) — route reference, router options, config
- [`@memberjunction/global` README](../packages/MJGlobal/README.md) — public DTOs including `PublicTrackingContext`
- [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — edge, hosting and deployment topologies
- [Split Tests Guide](./SPLIT_TESTS_GUIDE.md) · [MJ Pages Guide](./MJ_PAGES_GUIDE.md) · [Brand Kits and Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md)
- [Communications Guide](COMMUNICATIONS_GUIDE.md) — consent, suppression and erasure for messages
- [Workflows and Task Graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md) — enrollment and goal exits
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — before exposing visitor or event data onward
- [UUID Comparison Guide](UUID_COMPARISON_GUIDE.md) — why principal IDs are compared with `UUIDsEqual`
- [`packages/MJAPI/CLAUDE.md`](../packages/MJAPI/CLAUDE.md) — `ApiRoute()` rules for public beacon and `/forget` endpoints
