# Public-Facing Architecture Guide

How MemberJunction serves anonymous visitors — landing pages, embedded forms, checkouts, engagement
beacons and delivery webhooks — on the same MJAPI that serves signed-in staff, without giving the
internet a path into the authenticated data plane. Read this before you put a public page on a custom
domain, before you put MJAPI behind a CDN or reverse proxy, and before you write code that records,
reads or acts on anonymous visitor activity.

The public surface is built from five cooperating pillars. Each has its own guide; this guide is the
map of how they fit together at runtime and in production.

| Pillar | What it does | Where it lives | Deep dive |
|---|---|---|---|
| **MJ Pages** | Server-rendered pages from a typed block AST, custom domains, lazy islands | `@memberjunction/public-pages-core` (`packages/PublicPagesCore/`), `PagesEdgeRouter` (`packages/MJServer/src/pages/`), `@memberjunction/ng-pages` (`packages/Angular/Generic/pages/`) | [MJ Pages Guide](./MJ_PAGES_GUIDE.md) |
| **Public edge** | Fail-closed CORS, `frame-ancestors`, rate limiting, Turnstile, honeypot, scoped sessions | `PublicEdgeGuard` and friends in [`@memberjunction/server`](../packages/MJServer/README.md) (`packages/MJServer/src/publicEdge/`) | this guide, §5 |
| **Visitors & engagement** | Anonymous visitor identity, consent, `MJ: Engagement Events`, the public beacon | `CoreVisitorService`, `EngagementEventService`, `EngagementBeaconRouter` (`packages/MJServer/src/visitors/`) | [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md) |
| **Experimentation** | Flicker-free variant assignment before HTML exists, cross-channel carryover | [`@memberjunction/split-tests`](../packages/SplitTests/README.md), [`@memberjunction/split-tests-client`](../packages/SplitTestsClient/README.md) | [Split Tests Guide](./SPLIT_TESTS_GUIDE.md) |
| **Brand** | Immutable, pinnable brand snapshots compiled into CSS tokens | `BrandKitEngine` in [`@memberjunction/core-entities`](../packages/MJCoreEntities/README.md) | [Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md) |

Two further pillars consume what the public surface produces: **Communications** (audience sends,
consent, delivery webhooks — see the [Communications Guide](./COMMUNICATIONS_GUIDE.md)) and
**Workflows** (audience enrollment and goal exits driven by engagement — see the
[Workflow & Task Graph Guide](./WORKFLOW_AND_TASK_GRAPH_GUIDE.md)).

![Public-Facing SSR Page and Hydrated Islands](./assets/marketing-core/mj-pages-ssr-and-islands.png)

---

## Contents

1. [Two audiences, one server](#1-two-audiences-one-server)
2. [Layering: L0 to L3 for public and Explorer surfaces](#2-layering-l0-to-l3-for-public-and-explorer-surfaces)
3. [The public address space](#3-the-public-address-space)
4. [End-to-end page request lifecycle](#4-end-to-end-page-request-lifecycle)
5. [Perimeter defense](#5-perimeter-defense)
6. [Identity and behavioral telemetry](#6-identity-and-behavioral-telemetry)
7. [Cross-pillar integration](#7-cross-pillar-integration)
8. [HTTP caching semantics](#8-http-caching-semantics)
9. [Configuration reference](#9-configuration-reference)
10. [Deployment topology 1: single host or Docker Compose behind a reverse proxy](#10-deployment-topology-1-single-host-or-docker-compose-behind-a-reverse-proxy)
11. [Deployment topology 2: Kubernetes ingress with WAF and CDN](#11-deployment-topology-2-kubernetes-ingress-with-waf-and-cdn)
12. [Deployment topology 3: multi-region](#12-deployment-topology-3-multi-region)
13. [Failure modes and fallback behavior](#13-failure-modes-and-fallback-behavior)
14. [Related guides](#14-related-guides)

---

## 1. Two audiences, one server

Signed-in staff reach MJAPI through GraphQL with a bearer token; every call runs as that user, with
entity permissions, row-level security and field-level security applied. Anonymous visitors have no
token, so the public surface follows a different contract:

- **Public routes are mounted pre-auth and verify their own capability.** A page route checks that a
  page is `Published`; the engagement beacon checks for an `Active` `MJ: Public Endpoints` row; a
  delivery webhook checks the provider's signature. Nothing falls through to the authenticated plane.
- **Every public request runs on a per-request isolated provider** (`CreateIsolatedProvider`) and a
  configured, least-privilege principal — never the process-global provider and never the system user.
- **Writes are narrow and typed.** A visitor can cause a `MJ: Visitors` row, an `MJ: Engagement Events`
  row, a split-test assignment, or a consent change. A visitor never supplies entity field values
  directly.
- **Privacy is decided before persistence.** Consent mode, `DNT`/`Sec-GPC`, jurisdiction and bot
  classification are evaluated on the request, and they gate what is stored rather than filtering it
  afterwards.

```mermaid
flowchart LR
    subgraph Internet
        V["Anonymous visitor (browser)"]
        P["Delivery provider (webhook)"]
    end
    subgraph Staff
        S["Signed-in user (MJ Explorer)"]
    end
    subgraph MJAPI["MJAPI process"]
        PUB["Public routes (pre-auth, self-verifying)"]
        GQL["GraphQL (authenticated)"]
        GUARD["PublicEdgeGuard"]
        ISO["Per-request isolated provider + configured principal"]
    end
    DB[("MJ database")]
    V --> PUB
    P --> PUB
    PUB --> GUARD --> ISO --> DB
    S --> GQL --> DB
```

---

## 2. Layering: L0 to L3 for public and Explorer surfaces

MJ's [UI Layering Guide](./UI_LAYERING_GUIDE.md) defines four layers: **L0** pure TypeScript domain
runtime, **L1** presentational widgets, **L2** composite widgets that may read data through
`ProviderToUse`, and **L3** Explorer surfaces that own navigation. The public surface follows the same
model and adds one rule: **the code that renders a page for a visitor and the code that previews it
for an editor is the same L0 code.** The composer's preview and the SSR edge can never disagree about
sanitization, variant merging or brand tokens, because neither has its own copy.

| Layer | Public side (visitor) | Explorer side (staff) |
|---|---|---|
| **L0 runtime** | `@memberjunction/public-pages-core` — `IPageSpec`, `ValidatePageSpec`, `SanitizePageSpec`, `BlockRegistry`, `CompileBrandKitCssVariables`, `RenderPageDocument`, `BuildPageCspHeader`. Zero runtime dependencies, no Angular. Also `@memberjunction/split-tests` (`SplitTestEngine`) and `BrandKitEngine`. | The same packages. |
| **L1 widget** | None — SSR output is plain HTML. Interactivity arrives as lazy `<mj-page-island>` web-component islands hydrated by a small nonce-protected bootstrapper. | `PageBlockEditorComponent` (`<mj-page-block-editor>`) in `@memberjunction/ng-pages`: props in, `SpecChange` / `DiagnosticsChange` out. |
| **L2 composite** | — | `PagesWorkspaceComponent` (`<mj-pages-workspace>`) and `PageDomainsPanelComponent` (`<mj-page-domains-panel>`): read and write through `ProviderToUse`, emit cancelable `BeforePagePublish` / `PagePublished`, never navigate. |
| **L3 surface / shell** | **Server:** `PagesEdgeRouter` on MJAPI is the visitor-facing shell — it resolves data, calls L0 to render, and owns HTTP concerns (cookies, headers, status codes). **Browser:** [`@memberjunction/ng-public-host`](../packages/Angular/Explorer/public-host/README.md) renders Open App public pages at `/p/<slug>` without starting Explorer, auth or GraphQL, using the same L0 path helpers (`IsPublicPagePath`, `ParsePublicPagePath`). | `PagesResourceComponent` (`mj-pages-resource`, registered as `PagesResource`) in `@memberjunction/ng-dashboards`: page chrome, the `?page=&panel=&variant=` query-param round trip, and running the `Pages: Publish Page` action when the workspace emits `PagePublished`. |

```mermaid
flowchart TD
    subgraph L0["L0 runtime (pure TypeScript)"]
        PPC["public-pages-core: spec, registry, renderer, CSP, brand CSS"]
        STE["split-tests: SplitTestEngine"]
        BKE["core-entities: BrandKitEngine"]
    end
    subgraph Widgets["L1 and L2 widgets (ng-pages)"]
        ED["PageBlockEditorComponent (L1)"]
        WS["PagesWorkspaceComponent (L2)"]
        DOM["PageDomainsPanelComponent (L2)"]
    end
    subgraph Shells["L3 shells"]
        EDGE["PagesEdgeRouter (MJAPI, visitor-facing)"]
        HOST["ng-public-host (/p/ slug pages)"]
        RES["PagesResourceComponent (Explorer)"]
    end
    ED --> PPC
    WS --> PPC
    WS --> ED
    WS --> DOM
    RES --> WS
    EDGE --> PPC
    EDGE --> STE
    EDGE --> BKE
    HOST --> PPC
```

Two practical consequences:

- **Sanitization is not a UI concern.** The composer preview renders `RenderPageDocument(...)` output
  into a sandboxed `<iframe sandbox="" [srcdoc]>`. The same function, with the same `BlockRegistry`,
  produces visitor HTML. A block plugin registered once is honored by both.
- **Nothing visitor-facing depends on Angular.** An SSR page is complete HTML. Angular appears on the
  visitor side only for Open App pages hosted by `@memberjunction/ng-public-host`.

---

## 3. The public address space

All server routes are composed through `ApiRoute()`, so they move together when `MJAPI_BASE_PATH` is
set (see [`packages/MJAPI/CLAUDE.md`](../packages/MJAPI/CLAUDE.md)). Paths below are relative to that
base.

| Route | Handler | Purpose |
|---|---|---|
| `GET /pages/` and `GET /pages/*path` | `PagesEdgeRouter` | SSR for the page whose slug matches, on the domain resolved from `Host` (or `X-Forwarded-Host` when trusted) |
| `GET /pages/domain/:hostname` and `GET /pages/domain/:hostname/*path` | `PagesEdgeRouter` | SSR for an explicit hostname (404 when the hostname is not a serving `MJ: Page Domains` row) |
| `POST /pages/_beacon` | `PagesEdgeRouter.HandleBeacon` | Consented client events from a rendered page (`Page CTA`, `Form Start`, `Form View`, `Form Submit`, `Checkout Start`, `Widget Open`, `Video Play`) |
| `POST /engagement/events`, `POST /engagement/beacon` | `EngagementBeaconRouter` | General-purpose public engagement ingestion (single event or `{ events: [...] }` batch); `/beacon` accepts `navigator.sendBeacon()` bodies |
| `POST /engagement/consent` | `EngagementBeaconRouter` | Update `Visitor.TrackingConsentState` and jurisdiction |
| `POST /engagement/forget` | `EngagementBeaconRouter` | Right-to-forget via `CoreVisitorService.ForgetVisitor`; clears the `mj_vid` cookie |
| `POST /comms/webhooks/:provider` | `CommsWebhookRouter` | Signed provider delivery events, queued onto `comms.activity` |
| `GET /healthcheck`, `GET /healthcheck/live` | core routes | Readiness payload and a bare liveness probe — no auth, no database write |

Open App public pages are a separate, browser-side address space: Explorer's host serves `/p/<slug>`
(`PUBLIC_PAGE_PATH_PREFIX`), and `@memberjunction/ng-public-host` loads only that page's chunk. MJ Pages
records (`MJ: Pages`) are served by MJAPI under `/pages`, typically behind a custom domain whose root
is rewritten by the proxy or CDN to MJAPI.

---

## 4. End-to-end page request lifecycle

### 4.1 Custom domains and DNS

A page can be served from a hostname you own (for example `summit.northstar-demo.example`). The
hostname is an `MJ: Page Domains` row:

| Field | Meaning |
|---|---|
| `Hostname` | Bare lower-case hostname, normalized by `NormalizePageHostname` (port and trailing dot removed) |
| `Status` | `Pending`, `Verified`, `Active` or `Disabled`. Only `Active` and `Verified` serve (`SERVING_DOMAIN_STATUSES`) |
| `SSLMode` | `Platform Managed` or `Reverse Proxy` — who terminates TLS |
| `VerificationToken` | `mj-pages-verify=<hex>`, published as a DNS TXT record at `_mj-pages.<hostname>` |
| `DefaultPageID` | The page served at the domain root |
| `Configuration` | `IPageDomainConfiguration`: `Redirects` (exact-path 301/302), `ResponseHeaders`, `FaviconURL`, `ProviderHostnameID` |

The domains panel in the composer generates the TXT value and shows the record to publish. Moving a
domain to `Verified` / `Active` is an administrative status change on the row; run your DNS check
before you make it. Point the hostname (CNAME or A/AAAA) at whatever terminates TLS for you — your
reverse proxy, ingress or CDN — and have that tier forward the request to MJAPI's `/pages` mount.

### 4.2 The request, step by step

`PagesEdgeRouter.HandlePage` never throws and always answers. For a `GET` it runs these steps in
order:

```mermaid
sequenceDiagram
    autonumber
    participant B as Visitor browser
    participant X as Proxy or CDN
    participant E as PagesEdgeRouter
    participant G as PublicEdgeGuard
    participant D as Isolated provider and DB
    participant S as SplitTestEngine
    participant K as BrandKitEngine
    participant R as public-pages-core
    B->>X: GET https://summit.northstar-demo.example/
    X->>E: GET /pages/ with Host header
    E->>D: Create isolated provider and configured principal
    E->>D: Find serving MJ Page Domains row for the host
    E->>E: Apply domain redirect if one matches
    E->>D: Load Published page and its current Published version
    E->>R: ParseAndSanitizePageSpec on SpecJSON
    E->>G: EvaluateRequest with page endpoint policy
    G-->>E: Allowed, headers, client identity, tracking context
    E->>E: EvaluatePageConsent from mode, cookies, DNT or GPC, country
    E->>D: Resolve or mint anonymous visitor when needed
    E->>S: Assign variant before any HTML exists
    S-->>E: VariantKey and VariantID
    E->>K: Resolve pinned Brand Kit version
    K-->>E: Palette, typography, web tokens
    E->>R: RenderPageDocument with nonce, variant, brand, beacon
    R-->>E: HTML and matching strict CSP
    E-->>X: 200 HTML with CSP, Cache-Control, Vary, Set-Cookie
    X-->>B: HTML response
    E->>D: Record Page View engagement event after the response
```

| Step | Detail |
|---|---|
| Request context | `CreateIsolatedProvider()` plus `ResolveConfiguredPrincipal(MJ_PAGES_CONTEXT_USER, 'Pages')`. No principal means `503`. |
| Host resolution | `Host`, or `X-Forwarded-Host` only when `MJ_PAGES_TRUST_FORWARDED_HOST=true`. An explicit `/domain/:hostname` overrides both. |
| Redirects | `MatchDomainRedirect` on `Configuration.Redirects`. A `301` is cacheable for an hour; a `302` is `no-store`. |
| Published page | Only `Status = 'Published'` pages with a current Published `MJ: Page Versions` row render. A concurrent publish that moves the pointer mid-read triggers a bounded re-read. |
| Spec | `ParseAndSanitizePageSpec` — unsafe content is stripped even if a bad spec was persisted. |
| Guard | `PublicEdgeGuard.EvaluateRequest` with the page's `MJ: Public Endpoints` policy, or `BuildDefaultPageEndpoint` (any origin may `GET`, framing denied, 120 requests per minute per client). |
| Consent | `EvaluatePageConsent` (see §6.3). |
| Visitor | Only for human traffic, and only when a split test runs or analytics is allowed. |
| Variant | `SplitTestEngine.Assign` with `Subject: { SubjectKind: 'Visitor', VisitorID }`, `CarryoverToken` from `?mj_stg=`, `ExposureChannel: 'Web'`. |
| Brand | `DefaultPagesBrandResolver`: a pinned `PinnedBrandKitVersionID` renders only from that immutable snapshot. |
| Render | `RenderPageDocument` with a fresh 128-bit nonce; the response CSP comes from `BuildPageCspHeader` with the same nonce. |
| Telemetry | `Page View` is written after `res.send`, tracked so `WhenIdle()` can drain it on shutdown. |

`HEAD` requests are strictly read-only: no visitor creation, no split-test assignment or exposure, no
session, no `Set-Cookie`, and no engagement event.

### 4.3 What the visitor receives

The document contains only the visitor's arm (no other variants and no `VariantOverrides`), a single
nonce-protected `<style>` with `--mj-page-*` brand tokens, nonce-protected JSON-LD, semantic block
markup with no inline `style` attributes, `<mj-page-island data-island-lazy="intersection">`
placeholders, and — only when islands or a consented beacon are present — one nonce-protected module
bootstrapper and an `<mj-pages-beacon>` element. Response headers:

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'none'`, `script-src 'nonce-…' 'strict-dynamic'` plus validated island origins, `style-src 'nonce-…'`, `frame-ancestors` from the endpoint (default `'none'`), `base-uri 'none'`, `object-src 'none'` |
| `X-Frame-Options` | `DENY` when `frame-ancestors 'none'`, otherwise removed so the CSP governs framing |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Cache-Control` | See §8 |
| `Vary` | `Cookie, Origin` — always |

Domain `ResponseHeaders` are applied first and pass through `SanitizeDomainResponseHeaders`; guard
headers and the security headers above are applied after them and win.

---

## 5. Perimeter defense

Every public route funnels through `PublicEdgeGuard` (`packages/MJServer/src/publicEdge/`). It is
policy-driven: an `MJ: Public Endpoints` row, addressed by its publishable `PublicKey`, declares the
allowed origins, frame domains, Turnstile requirement and a typed `Configuration`
(`RateLimit`, `CookieCaptureAllowlist`, `HiddenFieldAllowlist`, `MaxBodyBytes`, `Honeypot`,
`SessionTokenTTLSeconds`, `BlockKnownBots`, `ResponseHeaders`).

### 5.1 Evaluation order

```mermaid
flowchart TD
    A["Request"] --> B{"Endpoint policy resolvable?"}
    B -- "lookup error" --> B1["503 endpoint_lookup_unavailable"]
    B -- "not found" --> B2["404 endpoint_not_found"]
    B -- "found" --> C["Emit CSP frame-ancestors (even on rejection)"]
    C --> D{"Endpoint Active?"}
    D -- "no" --> D1["403 endpoint_inactive"]
    D -- "yes" --> E{"Origin allowed by CORS policy?"}
    E -- "no" --> E1["403 cors_origin_denied"]
    E -- "OPTIONS preflight" --> E2["204 preflight handled"]
    E -- "yes" --> F{"Body within MaxBodyBytes?"}
    F -- "no" --> F1["413 payload_too_large"]
    F -- "yes" --> G{"Write route, BlockKnownBots, known bot?"}
    G -- "yes" --> G1["403 bot_rejected"]
    G -- "no" --> H{"Rate limit admits?"}
    H -- "no" --> H1["429 rate_limited plus RateLimit headers"]
    H -- "yes" --> I{"Write route and RequireTurnstile?"}
    I -- "token fails" --> I1["403 turnstile_failed"]
    I -- "passes or not required" --> J{"Write route and Honeypot enabled?"}
    J -- "trap filled, too fast, replayed" --> J1["403 honeypot_failed"]
    J -- "passes or not configured" --> K{"Session token required?"}
    K -- "invalid or wrong scope" --> K1["403 session_invalid"]
    K -- "valid or not required" --> L["200 allowed: identity, tracking context, scoped principal"]
```

The result (`PublicEdgeGuardResult`) carries the decision, the headers to emit, the resolved
`ResolvedPublicEndpoint`, `PublicClientIdentity`, `PublicTrackingContext`, rate-limit decision and —
when a session token was verified — the scoped principal. `CreateMiddleware()` wraps it as Express
middleware and attaches the result to `req.publicEdgeContext`. Turnstile and honeypot checks apply
only to write methods (`POST`, `PUT`, `PATCH`, `DELETE`) and are skipped when the caller passes
`SkipWriteBotChecks: true`; the known-bot block applies to writes when the endpoint sets
`BlockKnownBots`. The SSR edge passes `SkipWriteBotChecks: true` and
`AllowedMethods: ['GET', 'HEAD']`, because page reads are not writes.

### 5.2 Components

| Component | Responsibility | Production notes |
|---|---|---|
| `PublicEndpointResolver` | Resolves `MJ: Public Endpoints` by `PublicKey` or `(ResourceType, Slug)` with a positive and negative cache | 30-second TTL (`DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS`): pausing an endpoint takes effect within that window on every node |
| `PublicClientIdentityResolver` | Resolves client IP and geography | Forwarded and geo headers are honored **only** when the immediate peer is in `TrustedProxyCIDRs` or within `TrustedProxyCount` hops. Recognized geo headers: `cf-ipcountry` (only with `TrustCloudflareHeaders`), `cloudfront-viewer-country` / `-country-region` / `-city`, `x-vercel-ip-country` / `-country-region` / `-city`, `x-geo-country` / `x-geo-region` / `x-geo-city`. IP headers: `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip` |
| `InMemoryPublicRateLimiter` | Sliding-window limiter with optional 1-second burst sub-window | The guard's default. Per process — N replicas admit N times the configured budget |
| `RedisPublicRateLimiter` | Atomic Lua sliding-window ZSET limiter (`SLIDING_WINDOW_ZSET_LUA_SCRIPT`, key prefix `mj:pub:rl`) | Pass it as `PublicEdgeGuardOptions.RateLimiter`. Falls back to an in-memory limiter when Redis is disconnected or errors, marks the decision `Degraded`, and probes again after `RecoveryCooldownMs` |
| `TurnstileVerifier` | Cloudflare Turnstile siteverify with hostname and `remoteip` binding | Secret from `MJ_TURNSTILE_SECRET_KEY`; enforced when the endpoint has `RequireTurnstile` |
| `HoneypotValidator` | Hidden trap field (`_mj_hp`) plus an HMAC-signed timestamp token: minimum fill time (1.5 s), maximum age (1 h), replay rejection | Secret from `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`. The default replay store is in-memory per process |
| `PublicSessionTokenService` | Mints and verifies short-lived (15 min default) RS256 public session JWTs bound to one endpoint and resource; resolves a scoped principal from an allowlisted public role (`Public Guest`, `External Guest`, `Magic Link Baseline`, `Anonymous`) | Signs with the Magic Link key (`magicLink.rsaPrivateKey` / `MJ_MAGIC_LINK_PRIVATE_KEY`). Never falls back to the system user |
| `BuildFrameAncestorsCsp` | Builds `frame-ancestors` from sanitized `AllowedFrameDomains` | Empty list means `frame-ancestors 'none'` — framing is opt-in per endpoint |

Rate-limit buckets are keyed by the policy's `KeyStrategy`: `ip`, `ip_and_endpoint` (default),
`visitor`, or `custom_header` (a trusted header name; ignored from untrusted peers unless
`TrustUntrustedCustomRateLimitHeader` is set). Standard `RateLimit-*` and `Retry-After` headers are
emitted unless the policy sets `IncludeHeaders: false`.

### 5.3 Bot and machine traffic

Bots are never blocked from reading a page — search engines must see it — but they are kept out of
the data:

- The SSR edge classifies the `User-Agent` with `LooksLikeBot`. Machine traffic always gets the
  control arm, is never assigned or exposed, gets no visitor and no session, and its `Page View` is
  stored with `IsMachineEvent = true`.
- The engagement beacon pipeline classifies every event with `BotEventClassifier`
  (`ClassifyEngagementEvent`): categories `Human`, `Crawler`, `LinkScanner`, `HeadlessBrowser`,
  `HttpClient`, `Prefetch`, `MissingUserAgent`, `ExplicitFlag`, using `User-Agent`, `Sec-Purpose` /
  `Purpose`, `X-Purpose`, `navigator.webdriver` and an explicit hint. The verdict is stamped on
  `EngagementEvent.IsMachineEvent`.
- Reporting excludes machine events by default (for example `Pages: Get Page Metrics` unless
  `IncludeMachineEvents` is true), and workflow goal exits ignore them.

### 5.4 Content Security Policy

Page CSP is built per response by `BuildPageCspHeader`, which **throws** rather than emitting a weak
policy when the nonce is malformed. Island module origins (`AllowedIslandOrigins` from the edge
options and from each version's `Configuration`) are normalized by `NormalizeCspOrigins` before they
are appended to `script-src`, `connect-src`, `frame-src` and `form-action`. The beacon origin is
added to `connect-src`. Error pages get `default-src 'none'; frame-ancestors 'none'; base-uri 'none'`
and `Cache-Control: no-store`.

---

## 6. Identity and behavioral telemetry

### 6.1 Visitors

An anonymous visitor is an `MJ: Visitors` row keyed by the **SHA-256 hash** of a random first-party
key (`VisitorKeyHash`). The raw key lives only in an `HttpOnly` cookie; the database never stores it.

| Surface | Cookie | Key | Created by |
|---|---|---|---|
| MJ Pages SSR | `mj_vk` (`PAGES_VISITOR_COOKIE`), 365 days | 256-bit random | `DefaultPagesVisitorResolver` (replaceable through `CreatePagesEdgeRouter({ VisitorResolver })`) |
| Engagement beacon | `mj_vid` (`VISITOR_COOKIE_NAME`), 365 days | 192-bit random | `CoreVisitorService.GetOrCreateVisitor` |

Other first-party cookies on the Pages edge: `mj_ps` (analytics session, consent-gated), `mj_stv`
(sticky split-test assignment, `<SplitTestID>:<VariantKey>`, 90 days, functional) and `mj_consent`
(the visitor's choice). All are written `HttpOnly; SameSite=Lax`, plus `Secure` when Express reports
the request as secure.

### 6.2 Identity promotion

A visitor starts `IdentityConfidence = 'Anonymous'` and is promoted as evidence arrives. The
principal is a polymorphic pointer (`PrincipalEntityID`, `PrincipalRecordID`) on the visitor itself;
merged visitors point at their survivor through `MergedIntoVisitorID`.

```mermaid
stateDiagram-v2
    [*] --> Anonymous: first consented visit
    Anonymous --> EnrichmentInferred: RecordEnrichment
    Anonymous --> SelfAsserted: RecordSelfAssertedIdentity
    EnrichmentInferred --> SelfAsserted: RecordSelfAssertedIdentity
    Anonymous --> Verified: PromoteVerifiedIdentity
    EnrichmentInferred --> Verified: PromoteVerifiedIdentity
    SelfAsserted --> Verified: PromoteVerifiedIdentity
    Verified --> Merged: MergeVisitorIdentity
    SelfAsserted --> Merged: MergeVisitorIdentity
    Anonymous --> Erased: ForgetVisitor
    Verified --> Erased: ForgetVisitor
    Merged --> [*]
    Erased --> [*]
```

`EnrichmentInferred`, `SelfAsserted` and `Verified` correspond to the `IdentityConfidence` values
`Enrichment Inferred`, `Self Asserted` and `Verified`; `ResolutionSource` records how
(`Form Submit`, `Checkout`, `Login`, `Magic Link`, `Widget Upgrade`, `Enrichment Webhook`, `Other`).
Because engagement rows reference the visitor, pre-signup activity attributes automatically once a
visitor resolves: retroactive attribution joins on `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)`.
`SplitTestEngine.PromoteVisitorAssignments` carries a visitor's arm over to the known principal so the
experience does not change at sign-up; when the principal already holds a different arm on the same
test, the principal's arm wins and the visitor's historical exposures stay intact for auditing.

### 6.3 Consent

The SSR edge evaluates `Page.Configuration.ConsentMode` with `EvaluatePageConsent`:

| Mode | Analytics (visitor-linked views, attribution, session, beacon) |
|---|---|
| `jurisdiction_auto` (default) | Opt-in required when the trusted country code is in the EU/EEA, UK or Switzerland; otherwise allowed unless the visitor opted out |
| `require_opt_in` | Only after `mj_consent=all` or `mj_consent=analytics` |
| `opt_out` | Allowed unless `mj_consent=functional` or `mj_consent=none` |
| `functional_only` | Never |

`DNT: 1` or `Sec-GPC: 1` disables analytics in every mode. When analytics is not allowed the
`Page View` is still counted, fully anonymized (no visitor, session, attribution, URL or cookies).
Functional cookies (sticky assignment) are allowed unless `mj_consent=none`. Only cookie names in
`CookieCaptureAllowlist` are ever captured, and only when analytics is allowed.

The engagement beacon applies the same idea through `EvaluateVisitorConsent`, and adds
`engagementBeacon.requireOptInWhenJurisdictionUnknown` (default `true`): with no trusted country
header, no `mj_vid` is minted and no event persists without an explicit grant.

> **Jurisdiction depends on trusted geography.** `jurisdiction_auto` can only detect an opt-in
> jurisdiction when `PublicClientIdentityResolver` trusts the peer that supplies the geo header. The
> Pages edge mounted by MJAPI's core routes constructs a default `PublicEdgeGuard`, whose identity
> resolver trusts no proxy; on that mount the country is unknown and `jurisdiction_auto` behaves like
> `opt_out`. Use `require_opt_in` for any page that may receive EU/EEA, UK or Swiss traffic unless your
> deployment mounts the edge with a guard configured for your proxy tier.

### 6.4 The tracking context

`PublicTrackingContext` (`@memberjunction/global`) is the framework-agnostic envelope of attribution
and consent that travels with a public interaction: `VisitorKey`, `SessionId`, `EndpointKey`,
`PageUrl`, `Referrer`, UTM parameters, `ClickIds` (`gclid`, `fbclid`, `msclkid`, `li_fat_id`,
`ttclid`, `wbraid`, `gbraid`), allowlisted `CapturedCookies` and `HiddenFields`, `UserAgent`,
`Locale`, `Timezone`, `ConsentState`, the resolved `ClientIdentity`, and `CapturedAtIso`. The guard
builds it with `PublicClientIdentityResolver.ExtractTrackingContext`, filtering cookies and fields
against the endpoint's allowlists. Page-view enrichers (`IPageViewEnricher`) receive it alongside the
consent decision and must respect `Consent.AnalyticsAllowed`.

### 6.5 Two write paths for engagement

```mermaid
flowchart LR
    subgraph Pages["Pages edge"]
        PV["Page View (server-recorded)"]
        PB["POST /pages/_beacon"]
    end
    subgraph Beacon["Engagement beacon"]
        EV["POST /engagement/events or /beacon"]
        BUF["EngagementEventService buffer"]
        Q[("engagement.ingest WorkQueue")]
        W["Ingest work handler: consent and erasure checks"]
    end
    EE[("MJ: Engagement Events")]
    PV -- "after response, BaseEntity Save" --> EE
    PB -- "consented, non-bot, BaseEntity Save" --> EE
    EV --> BUF --> Q --> W --> EE
```

The Pages edge writes one row per view after the response is sent. The general beacon never writes on
the request path: events are validated, classified, have the raw `mj_vid` hashed, and are buffered
(flush every second, up to 250 per batch) onto the durable `engagement.ingest` topic; the handler
re-checks consent and erasure before persisting. `OccurredAt` is bounded (24 hours in the past,
5 minutes in the future) so a client cannot backdate history.

---

## 7. Cross-pillar integration

```mermaid
flowchart LR
    V["Visitor request"] --> EDGE["PagesEdgeRouter"]
    EDGE -- "Assign before HTML" --> ST["SplitTestEngine"]
    EDGE -- "Resolve pinned version" --> BK["BrandKitEngine"]
    EDGE -- "Page View, beacon events" --> EE[("MJ: Engagement Events")]
    ST -- "Split Test Expose, assignments" --> EE
    EE -- "goal events" --> WF["WorkflowEnrollmentService.HandleEngagementEvent"]
    WF -- "Exited Goal, cancel graph" --> TG["Task graph journeys"]
    LST[("MJ: Lists")] -- "List Details delta" --> LDW["ListDeltaEnrollmentWatcher"]
    LDW -- "EnrollAudience" --> WF
    LST -- "Source" --> STA["SendToAudience"]
    STA -- "consent and suppression gate" --> CE["CommunicationEngine"]
    CE --> PRV["Provider"]
    PRV -- "POST /comms/webhooks/:provider" --> CWR["CommsWebhookRouter"]
    CWR --> CA[("comms.activity WorkQueue")]
    CE -- "carryover URL with mj_stg" --> V
```

### 7.1 Experiments: flicker-free by construction

The variant is assigned on the server **before any HTML exists**, so there is no flash of the
original content and no client-side swap. `RenderPageDocument` receives the assigned `VariantKey`,
merges only that arm's `VariantOverrides` entry (`ApplyVariantOverrides`), stamps
`<body data-variant-key>` and the beacon, and reports both `AssignedVariantKey` and
`AppliedVariantKey` so control-arm traffic is attributed even when it has no override.

- **Stickiness:** `mj_stv` keeps a visitor on their arm; it is also the fallback when the engine
  errors (otherwise control is served).
- **Cross-channel carryover:** an email or ad link can carry `?mj_stg=<groupId>:<variantKey>:<sig>`
  (HMAC-signed; see `GenerateCarryoverToken` / `VerifyCarryoverToken` and
  `SPLIT_TEST_CARRYOVER_QUERY_PARAM` in the client package). The edge forwards it as
  `AssignSubjectInput.CarryoverToken` so the landing page matches the message.
- **Exposure:** `RecordExposureImmediately` is set only on mutating `GET`s by humans.
- **Staging:** on a page that is already live, `Pages: Clone Page As Split Variant` stages a new split
  test on the draft (`Configuration.Custom.PendingSplitTestID`) and `Pages: Publish Page` promotes it
  to `Page.SplitTestID`, so a live page never assigns arms it cannot render.

### 7.2 Brand: pinned tokens

Publishing pins an immutable `MJ: Brand Kit Versions` row onto the page version
(`PinnedBrandKitVersionID`). At render time `DefaultPagesBrandResolver` calls
`BrandKitEngine.ResolveBrandKit({ brandKitVersionId })`; if the snapshot cannot be resolved, the page
renders with neutral default tokens and logs the failure — it never silently follows the live,
mutable kit. `CompileBrandKitCssVariables` turns the palette, typography and `WebTokens` into
`--mj-page-*` custom properties and audits WCAG 2.1 contrast on the effective colors.

### 7.3 Communications

Audience sends (`SendToAudience`, also exposed as `CommunicationEngine.SendToAudience`) resolve
recipients from a List, View or filter, remove anyone in `ExcludeSources` (for example a split-test
holdout list) and route through the compliance gate when an `Envelope` is supplied. Public consent
capture lives in the consent service functions — `InitiateDoubleOptIn`, `RecordPublicConsent`,
`BulkImportConsent` — and suppression lists are synchronized by `SuppressionListService`. Delivery
events return through `POST /comms/webhooks/:provider` (`CommsWebhookRouter`), which verifies the
provider and enqueues onto `comms.activity` for `CommsActivityWorker`. Mount the webhook routes
before any global body parser so signatures are verified over the raw body.

### 7.4 Workflows

`WorkflowEnrollmentService.EnrollAudience` enrolls an audience into a journey by publishing chunks
onto the `workflow.enroll` WorkQueue topic; `ListDeltaEnrollmentWatcher.RunOnce` enrolls members
whose `MJ: List Details` row became `Active` since a caller-persisted watermark (a keyset cursor over
`__mj_UpdatedAt`, so approvals of pending members are seen). Goal exits close the loop:
`WorkflowEnrollmentService.HandleEngagementEvent` receives an engagement event (machine events
ignored), transitions matching enrollments to `Exited Goal` and cancels their pending task-graph
work. `GetStepFunnelCounts` reports per-step counts with a grouped query rather than per-enrollment
reads.

---

## 8. HTTP caching semantics

A page response is cacheable by a shared cache only when **nothing about it depends on the
visitor**. `IsPersonalizedPageResponse` decides; the rule is deliberately conservative.

| Response | `Cache-Control` | Why |
|---|---|---|
| Personalized page | `private, no-store` | Any of: the page is not cookie-invariant, a split test is attached, a Pages cookie was read or written, the beacon is enabled, a session or visitor was resolved, or attribution parameters (UTM, click IDs) are present |
| Cookie-invariant page (`ConsentMode = 'functional_only'`, no split test, beacon off) with `CacheTTLSeconds > 0` | `public, max-age=<CacheTTLSeconds>` | Identical bytes for every anonymous visitor |
| Cookie-invariant page without a TTL | `no-cache` | Revalidate every time |
| Domain `301` redirect | `public, max-age=3600` | Stable |
| Domain `302` redirect, errors | `no-store` | Transient |

Every page response carries `Vary: Cookie, Origin`, so even invariant HTML is never replayed over a
request whose cookies the origin would have processed differently. The cookie set that makes a
request personal is `PAGES_STATE_COOKIES`: `mj_vk`, `mj_ps`, `mj_stv`, `mj_consent`.

CDN rules that follow from this:

- **Honor origin `Cache-Control`.** Do not apply a blanket TTL to `/pages/*` — you would cache
  `Set-Cookie` and one visitor's arm for everyone.
- **Never cache `POST /pages/_beacon`, `/engagement/*` or `/comms/webhooks/*`.**
- **If your CDN cannot vary on `Cookie`, bypass the cache for any request carrying `mj_vk`, `mj_ps`,
  `mj_stv` or `mj_consent`**, and for any URL carrying `utm_*`, a click ID or `mj_stg`.
- **Static assets (island modules, images, fonts) are where long, immutable caching belongs** — serve
  them with content-hashed names from an origin listed in `AllowedIslandOrigins`.
- **Forward `Host` (or a trusted `X-Forwarded-Host`) unchanged** — the host selects the domain and page.

---

## 9. Configuration reference

| Setting | Where | Default | Effect |
|---|---|---|---|
| `MJAPI_BASE_PATH` | env | `/` | Prefix for every MJAPI route, public ones included. Set only when the proxy forwards a prefix without stripping it |
| `MJAPI_PUBLIC_URL` | env | `baseUrl:port` | Where the world reaches MJAPI; used for absolute URLs such as the Pages beacon (`ApiRoute('/pages/_beacon', { absolute: true })`) |
| `GRAPHQL_ROOT_PATH` | env | `/` | Where Apollo listens. Independent of the two above |
| `MJ_PAGES_CONTEXT_USER` | env | server principal ladder | `User.Name` / `User.Email` of the least-privilege principal the Pages edge reads and writes as |
| `MJ_PAGES_TRUST_FORWARDED_HOST` | env | `false` | Honor `X-Forwarded-Host` for domain resolution. Enable only behind a proxy that overwrites it |
| `MJ_ENGAGEMENT_BEACON_ENABLED` | env | on | Mount `/engagement/*` (`engagementBeacon.enabled` in `mj.config.cjs` wins when set) |
| `engagementBeacon.requireOptInWhenJurisdictionUnknown` | `mj.config.cjs` | `true` | Unknown jurisdiction treated as opt-in |
| `engagementBeacon.cookieSameSite` / `secureCookies` / `cookieDomain` | `mj.config.cjs` | `Lax` / `true` / unset | `mj_vid` cookie attributes (`None` forces `Secure`) |
| `engagementBeacon.trustProxyHeaders` / `trustCloudflareHeaders` | `mj.config.cjs` | `false` / `false` | Trust one upstream proxy hop / Cloudflare headers for client IP and country |
| `engagementBeacon.preflightAllowedOrigins` | `mj.config.cjs` | unset | Origin allowlist for header-keyed cross-origin preflights |
| `engagementBeacon.returnVisitorKeyInResponse` | `mj.config.cjs` | `false` | Echo a new `mj_vid` to script (cross-site deployments only) |
| `MJ_TURNSTILE_SECRET_KEY` | env | unset | Turnstile siteverify secret |
| `MJ_PUBLIC_EDGE_HONEYPOT_SECRET` | env | unset | HMAC secret for honeypot timestamp tokens |
| `magicLink.rsaPrivateKey` / `MJ_MAGIC_LINK_PRIVATE_KEY` | `mj.config.cjs` / env | ephemeral | RS256 key that signs public session tokens. Must be explicit and shared when more than one process serves traffic |
| `REDIS_URL` | env | unset | Shared cache and pub/sub; also the Redis connection a `RedisPublicRateLimiter` can use |

---

## 10. Deployment topology 1: single host or Docker Compose behind a reverse proxy

The simplest production shape: one MJAPI container, one reverse proxy (nginx, Caddy, Traefik)
terminating TLS for both the staff hostname and one or more page hostnames.

```mermaid
flowchart LR
    V["Visitor"] -- "HTTPS summit.northstar-demo.example" --> RP["Reverse proxy (TLS)"]
    S["Staff"] -- "HTTPS app.northstar-demo.example" --> RP
    RP -- "root and paths to /pages" --> API["MJAPI container"]
    RP -- "/api to MJAPI, the rest to Explorer static files" --> API
    API --> DB[("Database")]
    API -. "optional" .-> R[("Redis")]
```

**Checklist**

- [ ] Route the page hostname's paths to MJAPI's `/pages` mount (for example rewrite `/` and `/*` on
      `summit.northstar-demo.example` to `/pages/` and `/pages/*` on MJAPI, or to
      `/pages/domain/summit.northstar-demo.example/*`).
- [ ] If the proxy forwards a path prefix without stripping it, set `MJAPI_BASE_PATH` to that prefix,
      and set `MJAPI_PUBLIC_URL` to the externally visible URL including the prefix. Never derive one
      from the other.
- [ ] Pass `Host` through unchanged. If the proxy must rewrite `Host`, have it overwrite
      `X-Forwarded-Host` and set `MJ_PAGES_TRUST_FORWARDED_HOST=true`.
- [ ] The proxy must **overwrite** (not append to) `X-Forwarded-For`, `X-Forwarded-Host` and any geo
      header it sets; a client must never be able to supply them.
- [ ] `Secure` on page cookies and the protocol in default canonical URLs come from Express's view of
      the request (`req.secure`, `req.protocol`). Behind a TLS-terminating proxy Express sees plain HTTP
      unless `trust proxy` is configured, so either configure it for your proxy hop or set
      `Page.Configuration.CanonicalURL` explicitly and verify the `Set-Cookie` attributes on a live
      response.
- [ ] Engagement beacon cookie: keep `cookieSameSite: 'Lax'` when pages and MJAPI share a site; use
      `'None'` (forces `Secure`) only for cross-site embeds, and set `cookieDomain` when several
      subdomains must share `mj_vid`.
- [ ] Set `MJ_PAGES_CONTEXT_USER` to a dedicated least-privilege user, not an administrator.
- [ ] Set explicit `MJ_TURNSTILE_SECRET_KEY`, `MJ_PUBLIC_EDGE_HONEYPOT_SECRET` and
      `MJ_MAGIC_LINK_PRIVATE_KEY` from your secret store.
- [ ] Probe `GET /healthcheck/live` for liveness and `GET /healthcheck` for readiness.

**Failure modes:** the in-memory rate limiter and honeypot replay store reset on restart (budgets
start fresh); a proxy that strips `Host` makes every page 404; a missing `trust proxy` hop silently
drops `Secure` from cookies.

---

## 11. Deployment topology 2: Kubernetes ingress with WAF and CDN

Horizontally scaled, stateless MJAPI pods behind an ingress controller, with a CDN and WAF in front
and Redis for shared state.

```mermaid
flowchart LR
    V["Visitor"] --> CDN["CDN edge with WAF"]
    CDN -- "cache miss or bypass" --> ING["Ingress controller (TLS)"]
    ING --> SVC["MJAPI Service"]
    SVC --> P1["MJAPI pod 1"]
    SVC --> P2["MJAPI pod 2"]
    SVC --> P3["MJAPI pod N"]
    P1 --> DB[("Database")]
    P2 --> DB
    P3 --> DB
    P1 --> R[("Redis: cache, pub/sub, rate limit")]
    P2 --> R
    P3 --> R
    WQ[("WorkQueue: engagement.ingest, workflow.enroll, comms.activity")] --- P1
    WQ --- P2
    WQ --- P3
```

**Checklist**

- [ ] Keep pods stateless: no sticky sessions are required. Visitor, assignment and consent state
      live in cookies and the database.
- [ ] Set `REDIS_URL` on every pod so caches and pub/sub stay coherent (see the
      [Caching & Pub/Sub Guide](./CACHING_AND_PUBSUB_GUIDE.md) and
      [Server Scaling & Broadcast Architecture](./SERVER_SCALING_AND_BROADCAST_ARCHITECTURE.md)).
- [ ] **Rate limits are per process unless you inject Redis.** `PublicEdgeGuard` defaults to
      `InMemoryPublicRateLimiter`. To enforce one budget across pods, construct the guard with
      `RateLimiter: new RedisPublicRateLimiter({ RedisProvider })` where you mount public routes, and
      alert on its `OnFallback` callback.
- [ ] Configure the identity resolver for the real proxy chain: `TrustedProxyCIDRs` for the ingress
      and CDN egress ranges, or `TrustedProxyCount` for a fixed hop count. Without it every request's
      `ClientIp` is the ingress pod, so all visitors share one rate-limit bucket and geography is
      unknown.
- [ ] Share one explicit RS256 key (`MJ_MAGIC_LINK_PRIVATE_KEY`) across pods; an ephemeral per-pod key
      makes a session minted on pod 1 fail on pod 2.
- [ ] Share `MJ_PUBLIC_EDGE_HONEYPOT_SECRET` across pods. The default honeypot replay store is per
      pod, so a replay is caught only on the pod that saw the first use; supply a shared
      `HoneypotReplayStore` if replay protection must be global.
- [ ] CDN: honor origin `Cache-Control`; vary on (or bypass for) `Cookie` and `Origin`; never cache
      `POST` routes; bypass on `utm_*`, click IDs and `mj_stg` (§8).
- [ ] WAF: allow `POST /pages/_beacon` (8 KB body cap at origin), `/engagement/*` and
      `/comms/webhooks/*` without challenge pages — a JavaScript challenge breaks `sendBeacon` and
      provider callbacks. Rely on origin Turnstile and honeypot for form abuse.
- [ ] Health probes: `livenessProbe` on `/healthcheck/live`, `readinessProbe` on `/healthcheck`; neither
      writes data, so probes never create visitors or events.
- [ ] Graceful shutdown: give pods a termination grace period long enough for background writes;
      `PagesEdgeRouter.WhenIdle()` drains queued page-view writes and `EngagementEventService.Shutdown()`
      flushes the beacon buffer.

**Failure modes:** Redis down means the Redis limiter degrades to per-pod enforcement (decisions
report `Degraded`) and probes again after the cooldown; a CDN that caches personalized HTML leaks one
visitor's arm and `Set-Cookie` to others — the origin's `private, no-store` exists to prevent exactly
that, so never override it.

---

## 12. Deployment topology 3: multi-region

Regional MJAPI deployments behind a global CDN, with one writable primary database (or a
replication topology you already operate) and regional Redis.

```mermaid
flowchart TD
    V["Visitors worldwide"] --> GCDN["Global CDN"]
    GCDN -- "invariant pages: edge cache" --> EDGEC["Regional edge cache"]
    GCDN -- "personalized, split test, consent-gated: origin" --> GLB["Geo load balancer"]
    GLB --> RA["Region A: MJAPI pods + Redis"]
    GLB --> RB["Region B: MJAPI pods + Redis"]
    RA --> PDB[("Primary database")]
    RB --> PDB
    RA -. "read replica (optional)" .-> RDA[("Replica A")]
    RB -. "read replica (optional)" .-> RDB[("Replica B")]
```

**What can be cached at the edge, and what must reach origin**

| Content | Where it is served |
|---|---|
| Cookie-invariant pages (`functional_only`, no split test, no beacon) with `CacheTTLSeconds` | Regional edge cache, per origin `Cache-Control` |
| Island modules, images, fonts | Edge cache with long immutable TTLs |
| Pages with a split test | Origin — assignment and exposure are writes and must be consistent per visitor |
| Consent-gated pages (`jurisdiction_auto`, `require_opt_in`, `opt_out`) | Origin — the decision depends on cookies, privacy signals and geography |
| Any request with UTM, click IDs or `mj_stg` | Origin — the visit must be attributed |
| Beacons, consent, forget, webhooks | Origin, never cached |

**Checklist**

- [ ] Decide each page's cacheability deliberately: only `functional_only` pages without a split test
      or beacon can be edge-cached. Everything else is origin traffic and should be sized for it.
- [ ] Write latency: a personalized `GET` may create a visitor, an assignment and an exposure, and the
      `Page View` is written after the response. Place the primary database close to the region with
      the most traffic, or accept the added latency on first visits; repeat visits reuse cookies and
      do no visitor write.
- [ ] Engagement ingestion is asynchronous (`engagement.ingest`), so beacon latency does not depend on
      database distance; size the WorkQueue consumers per region.
- [ ] Endpoint policy changes propagate per node within the 30-second resolver TTL; plan incident
      response (pausing an endpoint) with that window in mind.
- [ ] Key and secret rotation: rotate `MJ_TURNSTILE_SECRET_KEY`, `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`,
      the carryover HMAC secret (`SetCarryoverTokenSecret`) and the RS256 session key in every region
      in one change window. A honeypot or carryover token minted under the old secret fails
      verification after rotation; session tokens live 15 minutes by default, so rotate during low
      traffic or accept a short burst of `session_invalid`.
- [ ] Geography: configure each region's identity resolver to trust that region's CDN egress so
      `CountryCode` is known and `jurisdiction_auto` works.
- [ ] Data residency: engagement and visitor rows land in the primary database. If residency rules
      apply, use `require_opt_in` and keep the database in the required jurisdiction.

**Failure modes:** a region that loses the database fails page requests closed (`503`/`500` with
`no-store`), while the CDN keeps serving any cached invariant pages until their TTL expires; a region
that loses Redis keeps serving with per-pod rate limits; clock skew beyond 5 minutes causes beacon
`OccurredAt` clamping.

---

## 13. Failure modes and fallback behavior

| Failure | Behavior | Why |
|---|---|---|
| No Pages principal (`MJ_PAGES_CONTEXT_USER` unresolved) | `503` on every page | Never fall back to an implicit or system user |
| Endpoint policy lookup errors | `503 endpoint_lookup_unavailable`, `frame-ancestors 'none'` | Fail closed |
| Unknown host on `/pages/domain/:hostname` | `404` | Explicit domain must exist and be serving |
| Page not `Published`, or no Published version | `404` | Drafts are never public |
| Split-test engine error | Sticky `mj_stv` arm if present, else control; error logged | The page still renders, without flicker |
| Pinned brand version unresolvable | Neutral default tokens; error logged | Never follow a mutable live kit |
| Brand resolution throws | Neutral default tokens | Rendering is not blocked by branding |
| Malformed nonce | `RenderPageDocument` substitutes a freshly generated nonce; `BuildPageCspHeader` throws rather than emit a policy for an invalid one (the edge then answers `500` with a strict error CSP) | Never emit a weak policy |
| Redis rate limiter unavailable | In-memory fallback, decision marked `Degraded`, re-probe after cooldown | Keep limiting rather than open the gate |
| Turnstile siteverify timeout | `403 turnstile_failed` | Fail closed on write routes |
| Island module fails to load | Island ends in `data-island-state="error"` with `role="alert"` and a **Try again** button | Never a silent blank region |
| Form island with no host handler or no 2xx | `data-form-state="error"` (`no-handler`, `timeout`, `rejected`, `http`, `network`), values kept, **Retry** offered | Never report a submission that was not received |
| Page-view write fails | Logged; the visitor already has the page | Telemetry never blocks rendering |
| `DNT` or `Sec-GPC` present | Analytics off; anonymized `Page View` only | Privacy signals win over configuration |

---

## 14. Related guides

- [MJ Pages Guide](./MJ_PAGES_GUIDE.md) — the page AST, block registry, renderer, composer and actions
- [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md) — visitor identity, consent and right-to-forget
- [Split Tests Guide](./SPLIT_TESTS_GUIDE.md) — assignment, statistics, bandits and carryover
- [Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md) — brand snapshots, pinning and web tokens
- [Communications Guide](./COMMUNICATIONS_GUIDE.md) — compliance-gated sends, consent and delivery events
- [Workflow & Task Graph Guide](./WORKFLOW_AND_TASK_GRAPH_GUIDE.md) — journeys, enrollment and goal exits
- [UI Layering Guide](./UI_LAYERING_GUIDE.md) — the L0 to L3 model
- [Caching & Pub/Sub Guide](./CACHING_AND_PUBSUB_GUIDE.md) and [Server Scaling & Broadcast Architecture](./SERVER_SCALING_AND_BROADCAST_ARCHITECTURE.md) — multi-node MJAPI
- [Server Extensions Guide](./SERVER_EXTENSIONS_GUIDE.md) — where new public routes belong
- [Field-Level Security Guide](./FIELD_LEVEL_SECURITY_GUIDE.md) — what may leave the server, and to whom
