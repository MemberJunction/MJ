# Visitors and Engagement Events Guide

How MemberJunction recognizes a browser across public pages, forms, checkouts and widgets without an account,
records what that browser does, honors its privacy choices, and joins its anonymous history to a known person
once they identify themselves. Read this before you embed the engagement beacon on a public site, before you
emit engagement events from server code, and before you build anything that reads `MJ: Engagement Events` for
analytics, split tests or workflow goal exits.

Everything described here lives in `@memberjunction/server` under `src/visitors/` and is exported from the
package root. The server package's [README](../packages/MJServer/README.md) carries the route-level reference;
this guide explains the model, the lifecycle and the operational rules.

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
| `MountEngagementBeaconRoute` / `MountEngagementBeaconPublicRoute` | Mount helpers | Mount the router through `ApiRoute()`; MJAPI calls the second one at startup |
| `PublicTrackingContext` | Type (`@memberjunction/global`) | Framework-neutral attribution, consent and allowlisted tracking envelope shared by public surfaces |

![Visitors and Workflows Enrollment](./assets/marketing-core/visitors-and-workflows-enrollment.png)

---

## 1. Mental model

There is no "visitor identity" table separate from the visitor. A `MJ: Visitors` row *is* the identity record:
it starts anonymous and is progressively resolved in place.

```mermaid
erDiagram
    Visitor ||--o{ EngagementEvent : "VisitorID"
    Visitor |o--o{ Visitor : "MergedIntoVisitorID"
    Jurisdiction ||--o{ Visitor : "JurisdictionID"
    PublicEndpoint ||--o{ EngagementEvent : "gates ingestion"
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

Three ideas carry the whole subsystem:

1. **The cookie is a secret, the hash is the key.** The browser holds an opaque random `mj_vid` token
   (`GenerateVisitorKey`, 24 random bytes, base64url). The server only ever stores `HashVisitorKey(token)` — a
   64-character lowercase SHA-256 hex digest — in `Visitor.VisitorKeyHash`. Raw tokens never reach a database
   row or a work-queue payload.
2. **A principal is polymorphic.** A resolved visitor points at *any* record through
   `(PrincipalEntityID, PrincipalRecordID)` — a `MJ: Users` row by default, or a contact, member or account in
   your own schema.
3. **Events are written later, never on the request.** The public route classifies and buffers events, answers
   `202`, and a WorkQueue worker persists them. Consent and erasure are re-checked in the worker, so a decision
   made after the event was accepted still wins.

### Visitor fields

| Field | Meaning |
|---|---|
| `VisitorKeyHash` | SHA-256 of the raw `mj_vid` token. Unique (`UQ_Visitor_VisitorKeyHash`). |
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
- **Idempotent persistence.** Each normalized event gets a deterministic `EventID`, so a redelivered batch skips
  rows that already exist. Permanent per-event errors are skipped without re-inserting persisted events;
  transient failures retry only the unsettled events.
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

Every request is resolved against an **Active** `MJ: Public Endpoints` row. The publishable key travels in the
`X-MJ-Public-Key` (or `X-Public-Endpoint-Key`) header, or in the `endpointKey` / `publicKey` query parameter —
the only option for `navigator.sendBeacon()`, which cannot set headers. Before the body is read, the guard
enforces key validity, fail-closed CORS (`AllowAnyOrigin` / `AllowedOrigins`), `frame-ancestors` and
`X-Frame-Options: DENY`, `Content-Length` against the body limit (`DEFAULT_BEACON_MAX_BODY_BYTES` = 64 KiB), the
sliding-window rate limit (`DEFAULT_EDGE_RATE_LIMIT_MAX_REQUESTS` = 120 per `DEFAULT_EDGE_RATE_LIMIT_WINDOW_MS`
= 60 s per key and client IP, in memory by default or any `IPublicRateLimiter`), and bot blocking. After the
body is parsed, `PublicEdgeGuard.EvaluatePostBodyWriteBotChecks` applies `RequireTurnstile`
(`403 turnstile_failed`) and the signed honeypot (`403 honeypot_failed`).

Credentialed cross-origin `fetch()` with the key in a header triggers a CORS preflight that cannot carry the
key. List the allowed origins in `PreflightAllowedOrigins` to answer those `OPTIONS` requests with `204`; every
other origin gets `403 cors_origin_denied`.

### Trusted client IP and country

`PublicClientIdentityResolver` derives the client IP and edge country. Proxy and CDN headers are **ignored by
default**:

| Option | Default | Headers trusted when on |
|---|---|---|
| `TrustProxyHeaders` | `false` | One reverse-proxy hop of `X-Forwarded-For`, plus `CloudFront-Viewer-Country` and `X-Vercel-IP-Country` |
| `TrustCloudflareHeaders` | `false` | `CF-Connecting-IP` and `CF-IPCountry` |

A client-supplied country header is never accepted. The resolved country drives the jurisdiction decision in
the next section, so turn these on only behind a proxy you control.

### `PublicTrackingContext`

`PublicTrackingContext` (`@memberjunction/global`) is the shared envelope public surfaces use to carry
attribution and consent: `VisitorKey`, `SessionId`, `EndpointKey`, `PageUrl`, `Referrer`, the five `Utm*`
fields, `ClickIds` (`gclid`, `fbclid`, `msclkid`, `li_fat_id`), `CapturedCookies`, `HiddenFields`, `UserAgent`,
`Locale`, `Timezone`, `ConsentState` (`'Unknown' | 'Granted' | 'Denied'`), `ClientIdentity`, `CapturedAtIso` and
`Custom`. `PublicClientIdentityResolver.ExtractTrackingContext()` builds it from a request, copying cookies and
hidden fields **only** when they appear in the endpoint's `Configuration.CookieCaptureAllowlist` and
`Configuration.HiddenFieldAllowlist`. Form, checkout and page handlers attach it to `PublicSubmissionEnvelope`
as `TrackingContext`; map it onto `IngestEngagementEventInput` (`UTMSource`, `PageURL`, ...) when emitting events
from those handlers.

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

A visitor in an opt-in or unknown jurisdiction has no key yet, because `/events` did not mint one. A first
explicit `TrackingConsentState: 'Granted'` with no cookie mints the key, persists the visitor and sets the
cookie. If `Sec-GPC` or denied categories override the grant, nothing is persisted and no key is minted.
`Unknown` and `Denied` without a key return `400 missing_visitor_key`.

### When a key is minted

A cookie-less request receives a new `mj_vid` only when tracking is allowed for its edge jurisdiction, there
is no `Sec-GPC: 1`, **and** at least one event in the request is human traffic. All-machine requests get no
cookie and the worker never auto-creates visitors for machine events. The worker also evaluates consent before
auto-creating any visitor, so an unconsented opt-in or GPC visitor leaves zero `MJ: Visitors` rows.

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
attributed through a join, not by rewriting rows: `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)` over
`EngagementEvent LEFT JOIN Visitor`, following merge chains and excluding machine events and erased visitors.
`EngagementEventService.Instance.QueryRetroactiveAttribution` runs it through a provider;
`BuildRetroactiveAttributionSQL` emits the SQL for SQL Server (default) or PostgreSQL
(`Platform: 'postgresql'`).

Consumers that match on the event's own `PrincipalEntityID` / `PrincipalRecordID` — workflow goal exits, for
example — see only events stamped with a principal at ingestion. Stamp the principal on events you emit from
server code whenever you know it.

---

## 7. Right to be forgotten

`CoreVisitorService.ForgetVisitor({ VisitorID | RawVisitorKey | VisitorKeyHash, ApplicationID? })` erases a
visitor and every visitor merged into it:

- Clears `EnrichmentProfile`, both attribution snapshots, `Configuration`, the principal, `ResolutionSource` and
  `ResolvedAt`; sets `IsErased = true` and `TrackingConsentState = 'Denied'`. The hash stays, so the same
  cookie can never become an active visitor again.
- Anonymizes linked `MJ: Engagement Events` with one set-based statement: principal columns, `Properties`,
  `SessionID`, `ClickID` and the `PageURL` query string (`EventsAnonymized`).
- With an `ApplicationID`, archives widget `MJ: AI Agent Notes` and clears `Conversation.VisitorKey` for every
  erased cluster member.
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

MJAPI mounts the beacon through `MountEngagementBeaconPublicRoute` with settings from the `engagementBeacon`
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
`CreateIndependentInstance()` once, so erasure transactions never nest into a shared provider.

---

## 9. Code examples

### Sending events from a page

```typescript
interface BeaconEvent {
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

interface BeaconResponse {
  success: boolean;
  accepted: number;
  rejected: number;
  machineEvents: number;
  overflowDropped: number;
  visitorKey?: string;
}

const API_BASE = 'https://api.northstar-demo.example';
const PUBLIC_KEY = 'pk_live_northstar_summit_2027';

export async function TrackPageView(campaignCode: string): Promise<BeaconResponse> {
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
    body: JSON.stringify({ events: [event] }),
  });
  return (await response.json()) as BeaconResponse;
}

/** Fire-and-forget on page hide. sendBeacon cannot set headers, so the key goes in the query string. */
export function TrackCtaOnUnload(): void {
  const body: BeaconEvent = { EventType: 'Page CTA', PageURL: window.location.href };
  navigator.sendBeacon(
    `${API_BASE}/engagement/beacon?endpointKey=${encodeURIComponent(PUBLIC_KEY)}`,
    new Blob([JSON.stringify(body)], { type: 'text/plain' }),
  );
}
```

### Recording a consent banner choice

```typescript
type ConsentState = 'Unknown' | 'Granted' | 'Denied';

interface ConsentResponse {
  success: boolean;
  trackingConsentState: ConsentState;
  trackingAllowed: boolean;
  enrichmentAllowed: boolean;
  visitorKey?: string;
}

export async function SaveConsent(analytics: boolean, enrichment: boolean): Promise<ConsentResponse> {
  const response = await fetch(`${API_BASE}/engagement/consent`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-MJ-Public-Key': PUBLIC_KEY },
    body: JSON.stringify({
      TrackingConsentState: analytics || enrichment ? 'Granted' : 'Denied',
      ConsentCategories: { analytics, enrichment },
    }),
  });
  return (await response.json()) as ConsentResponse;
}
```

### Emitting an event from server code

Server code uses the same buffer as the beacon. Stamp the principal when you know it, and pass the edge
signals so consent and bot rules apply.

```typescript
import type { Request } from 'express';
import { LogError } from '@memberjunction/core';
import {
  EngagementEventService,
  ExtractVisitorKeyFromCookieHeader,
  type ResolvedVisitorPrincipal,
} from '@memberjunction/server';

export function RecordSummitRegistration(
  req: Request,
  principal: ResolvedVisitorPrincipal,
  registrationEntityID: string,
  registrationID: string,
  edgeCountryCode: string | null,
): void {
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
    GlobalPrivacyControl: req.get('sec-gpc') === '1',
    BotSignals: { UserAgent: req.get('user-agent') ?? null },
  });
  if (!result.Accepted) {
    LogError(`Summit 2027 registration event dropped: ${result.DroppedReason ?? 'unknown'}`);
  }
}
```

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

For plain listing, query the entity with machine traffic filtered out:

```typescript
import { RunView, type UserInfo } from '@memberjunction/core';
import type { MJEngagementEventEntity } from '@memberjunction/core-entities';

export async function LoadHumanEvents(visitorID: string, contextUser: UserInfo): Promise<MJEngagementEventEntity[]> {
  const result = await new RunView().RunView<MJEngagementEventEntity>(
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

```typescript
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CoreVisitorService, type ResolvedVisitorPrincipal } from '@memberjunction/server';

export interface ErasureSummary {
  VisitorsErased: number;
  EventsAnonymized: number;
}

/** `provider` should be an isolated instance: ForgetVisitor opens its own entity transaction. */
export async function ErasePrincipalVisitors(
  principal: ResolvedVisitorPrincipal,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<ErasureSummary> {
  const service = CoreVisitorService.Instance;
  const visitors = await service.FindVisitorsForPrincipal(principal, contextUser, provider);
  const summary: ErasureSummary = { VisitorsErased: 0, EventsAnonymized: 0 };
  for (const visitor of visitors) {
    const result = await service.ForgetVisitor({ VisitorID: visitor.ID }, contextUser, provider);
    if (!result.Success) {
      throw new Error(`Erasure failed for visitor ${visitor.ID}: ${result.Errors.join('; ')}`);
    }
    summary.VisitorsErased += result.VisitorsErased;
    summary.EventsAnonymized += result.EventsAnonymized;
  }
  return summary;
}
```

Erasing visitor data does not touch communication records. Pair it with
`CommsActivityWorker.EraseEndpointPII` for the person's email or phone endpoints — see the
[Communications Guide](COMMUNICATIONS_GUIDE.md).

---

## 10. How other subsystems use engagement events

| Consumer | Uses |
|---|---|
| Split tests | `Split Test Expose` and `Split Test Goal` events with `SplitTestID` / `SplitTestVariantID`; statistics and bandit updates exclude `IsMachineEvent`. See the [Split Tests Guide](./SPLIT_TESTS_GUIDE.md). |
| Workflow enrollment | Goal-exit rules match new `MJ: Engagement Events` rows by `EventType` and source record against the event's principal; machine events, erased visitors, GPC, `analytics = false` and unverifiable visitors never trigger an exit. See [Workflows and Task Graphs](WORKFLOW_AND_TASK_GRAPH_GUIDE.md). |
| Communications | `Email` / `SMS` channel events and the visitor's consent sit beside, not inside, the communication consent model (`MJ: Communication Principal Preferences`). See the [Communications Guide](COMMUNICATIONS_GUIDE.md). |
| Pages and public hosting | Page views, CTAs and form events from rendered pages. See the [MJ Pages Guide](./MJ_PAGES_GUIDE.md) and [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md). |

---

## 11. Production security and privacy checklist

**Edge and transport**

- [ ] Every site that calls the beacon has its own Active `MJ: Public Endpoints` row with an explicit
      `AllowedOrigins` list. `AllowAnyOrigin` is off.
- [ ] `trustProxyHeaders` / `trustCloudflareHeaders` are on **only** when MJAPI sits behind that proxy and
      cannot be reached around it. Otherwise geo and IP headers are spoofable and rate limits are bypassable.
- [ ] Multi-instance deployments use a shared rate limiter (`IPublicRateLimiter`, for example the Redis
      limiter), not the per-process in-memory default.
- [ ] `RequireTurnstile` and the signed honeypot (`MJ_PUBLIC_EDGE_HONEYPOT_SECRET`) are configured for endpoints
      exposed to abuse.
- [ ] `secureCookies` is `true`. `cookieSameSite: 'None'` is used only for genuine cross-site embeds.
- [ ] `returnVisitorKeyInResponse` stays `false` unless a cross-site embed requires it, and those clients delete
      the stored key after `/forget`.

**Consent (GDPR / UK GDPR / LGPD / CCPA-CPRA)**

- [ ] `requireOptInWhenJurisdictionUnknown` stays `true` unless every request provably comes from a
      non-opt-in region.
- [ ] Your consent banner posts every choice to `/engagement/consent` with explicit `ConsentCategories`, so the
      stored state matches what the person saw.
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
      (`ForgetVisitor` for every visitor of the principal) for requests made by email.
- [ ] Erasure of a person also covers communication endpoints (`CommsActivityWorker.EraseEndpointPII`) and any
      application tables that hold their data.
- [ ] Erasure runs with an isolated provider so its transaction cannot nest into shared work.

**Operations**

- [ ] The WorkQueue is enabled on hosts that receive beacon traffic; otherwise accepted events are discarded.
- [ ] Dashboards and exports filter `IsMachineEvent = 0`.
- [ ] Alerts watch `OverflowDroppedCount` and dead-lettered `engagement.ingest` batches.

---

## 12. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `403` on every request | No Active `MJ: Public Endpoints` row for the key, or the origin is not in `AllowedOrigins`. |
| `403 cors_origin_denied` on `OPTIONS` | The key is in a header and the origin is not in `preflightAllowedOrigins`. |
| `202` but no rows appear | WorkQueue disabled; or the visitor is in an opt-in or unknown jurisdiction without `Granted`; or GPC; or every event was classified as machine traffic and no visitor exists. |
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
