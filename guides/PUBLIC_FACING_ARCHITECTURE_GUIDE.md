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
| **Brand** | Immutable, pinnable brand snapshots compiled into CSS tokens | `BrandKitEngine` in [`@memberjunction/core-entities`](../packages/MJCoreEntities/readme.md) | [Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md) |

Two further pillars consume what the public surface produces: **Communications** (audience sends,
consent, delivery webhooks — see the [Communications Guide](./COMMUNICATIONS_GUIDE.md)) and
**Workflows** (audience enrollment and goal exits driven by engagement — see the
[Workflow & Task Graph Guide](./WORKFLOW_AND_TASK_GRAPH_GUIDE.md)).

![Live SSR Public Page rendered by PagesEdgeRouter with hydrated Form island](./assets/web-studio/web-studio-public-page-ssr.png)

*Authoring and observability for these pillars live in MJ Explorer's **Web Studio** application (`Pages`, `Brand Kits`, `Split Tests`, and `Visitors`).*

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
  page is `Published`; the engagement beacon checks for an `Active` `MJ: Public Endpoints` row; the
  Communications recipient routes (unsubscribe, preferences, double opt-in confirmation, open pixel,
  click redirect) check a per-message token or an HMAC signature; a delivery or inbound webhook checks
  the provider's signature or shared secret. Nothing falls through to the authenticated plane.
  Each route family has its own protection — see [§5.1](#51-which-protection-each-public-route-gets).
- **Not every public route runs on an isolated provider, and not every one runs `PublicEdgeGuard`.**
  The route families differ:
  - **MJ Pages** (`/pages/*`) creates a per-request isolated provider (`CreateIsolatedProvider`) for
    every page request and every well-formed page-beacon payload, and evaluates `PublicEdgeGuard`
    against an endpoint policy it builds from the page **after** it has loaded the page (and, for
    `POST /pages/_beacon`, after it has parsed the body).
  - **The engagement beacon** (`/engagement/*`) creates one isolated provider per request, shared by the
    guard's endpoint lookup and the `/consent` and `/forget` handlers, and evaluates `PublicEdgeGuard`
    **before** it parses the request body.
  - **Communications** (`/comms/*`) does **not** use `PublicEdgeGuard`. Its recipient routes default to
    the shared server provider (`CommunicationEngineBase.Instance.ProviderToUse`) as the system user,
    and its webhook and inbound routes use the shared server engines (and, for inbound, the global
    `Metadata.Provider`). The recipient and delivery-webhook route groups have their own per-IP rate
    limiters, on by default; the inbound route is rate-limited only when `rateLimiting.routes.comms` or
    `rateLimiting.routes.commsWebhooks` is configured.
- **The principal a request runs as is resolved per route**, and it is not automatically
  least-privilege:
  - **MJ Pages** resolves `MJ_PAGES_CONTEXT_USER` through the server principal ladder
    (`ResolveConfiguredPrincipal`): an active user whose `Name`, then `Email`, matches the setting;
    otherwise — including when the setting is unset, misspelled or names only inactive users — the
    **active system user**, then the **lowest-ID active Owner**. A setting that is **set** but matches
    no active user logs an error once and falls back; an **unset** setting falls back **silently**, with
    no log line at all. Only when every rung fails does Pages answer `503`.
  - **The engagement beacon** mounted by MJAPI runs as the system user (`ResolveContextUser` is the
    server's system-user lookup).
  - **Communications** recipient and webhook routes run as the system user
    (`UserCache.Instance.GetSystemUser()`).
  - **A verified public session token** narrows the request to a scoped principal holding an
    allowlisted public role, and never falls back to the system user.

  Verify the effective principal after deployment — do not rely on the log, which reports a fallback
  only when the setting was set and missed — and, for Pages, create a dedicated least-privilege user
  and name it explicitly.
- **Writes are narrow and typed.** A visitor can cause a `MJ: Visitors` row, an `MJ: Engagement Events`
  row, a split-test assignment, or a consent change. A visitor never supplies entity field values
  directly.
- **Privacy is decided before analytics persistence.** Consent mode, privacy signals, jurisdiction and
  bot classification are evaluated on the request, and they gate analytics data (visitor-linked
  events, sessions, attribution) rather than filtering it afterwards. Split-test assignment is the
  exception — see [§6.3](#63-consent).

```mermaid
flowchart LR
    subgraph Internet
        V["Anonymous visitor (browser)"]
        R["Email recipient (link or pixel)"]
        P["Messaging provider (webhook)"]
    end
    subgraph Staff
        S["Signed-in user (MJ Explorer)"]
    end
    subgraph MJAPI["MJAPI process"]
        subgraph Public["Public routes, mounted pre-auth"]
            PG["Pages edge: /pages"]
            EB["Engagement beacon: /engagement"]
            CR["Comms recipient routes: unsubscribe, preferences, confirm, open, click"]
            WH["Comms webhooks and inbound"]
        end
        GUARD["PublicEdgeGuard"]
        ISO["Per-request isolated provider"]
        SH["Shared server provider and engines, system user"]
        GQL["GraphQL (authenticated)"]
    end
    DB[("MJ database")]
    V --> PG
    V --> EB
    R --> CR
    P --> WH
    PG -- "isolated provider and Pages principal first" --> ISO
    PG -- "after page lookup; beacon after body parse" --> GUARD
    EB -- "before body parse" --> GUARD
    EB -- "isolated provider, system user" --> ISO
    CR -- "token or HMAC signature, route rate limit; no guard" --> SH
    WH -- "provider signature or secret; no guard" --> SH
    ISO --> DB
    SH --> DB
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
  into a sandboxed `<iframe sandbox="" [srcdoc]>`. The same function produces visitor HTML. The browser
  and the server each hold their **own** `BlockRegistry`, so a block plugin must be registered in both
  — in the Explorer bundle for the composer and preview, and in the MJAPI process (or the `Registry`
  passed to the edge) for visitor rendering. A plugin registered on only one side renders there, while the other side
  reports `BLOCK_TYPE_UNKNOWN` and sanitization drops the block.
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
| `POST /comms/webhooks/:provider` (and `/:provider/:credentialId`) | `CommsWebhookRouter` | Signed provider delivery events, queued onto `comms.activity` |
| `POST /comms/inbound/:providerKey/:credentialId` | `CreateCommsInboundHandler` | Authenticated inbound provider notifications, queued onto `comms.inbound` |
| `GET`/`POST /comms/unsubscribe[/:token]`, `/comms/preferences/:token`, `/comms/confirm/:token`; `GET /comms/open/:token.gif`, `/comms/click/:token` | `CreateCommsWebhookHandler` | Recipient unsubscribe, preference center, double opt-in confirmation, open pixel and click redirect, each authorized by a per-message token or an HMAC signature |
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
| Request context | `CreateIsolatedProvider()` plus `ResolveConfiguredPrincipal(MJ_PAGES_CONTEXT_USER, 'Pages')`, which falls back to the active system user and then the lowest-ID active Owner (§1). `503` only when no rung yields an active user. |
| Host resolution | `Host`, or `X-Forwarded-Host` only when `MJ_PAGES_TRUST_FORWARDED_HOST=true`. An explicit `/domain/:hostname` overrides both. An implicit host that matches no serving domain is **not** an error: the request falls back to domainless pages (`PageDomainID IS NULL`) matched by slug. |
| Redirects | `MatchDomainRedirect` on `Configuration.Redirects`. A `301` is cacheable for an hour; a `302` is `no-store`. |
| Published page | Only `Status = 'Published'` pages with a current Published `MJ: Page Versions` row render. A concurrent publish that moves the pointer mid-read triggers a bounded re-read. These lookups run on every request (no cache); a failed lookup answers `500`. |
| Spec | `ParseAndSanitizePageSpec` — unsafe content is stripped even if a bad spec was persisted. |
| Guard | `PublicEdgeGuard.EvaluateRequest` with the page's (or its domain's) `MJ: Public Endpoints` row, loaded directly per request, or `BuildDefaultPageEndpoint` when none exists (any origin may `GET`, framing denied, 120 requests per minute per client). Called with `SkipWriteBotChecks: true` and `AllowedMethods: ['GET', 'HEAD']`. |
| Consent | `EvaluatePageConsent` (see §6.3). |
| Visitor | Only for human `GET` traffic, and only when a split test runs or analytics is allowed. On a split-tested page this happens even when analytics is denied, and before the assigner runs (see §6.3 — only a consent-aware `VisitorResolver` can prevent it); a new `mj_vk` key is minted only when functional cookies are allowed. |
| Variant | `SplitTestEngine.Assign` with `Subject: { SubjectKind: 'Visitor', VisitorID }`, `CarryoverToken` from `?mj_stg=`, `RecordExposureImmediately: true`, `ExposureChannel: 'Web'`. Needs a visitor; without one the sticky `mj_stv` arm or control is served. |
| Brand | `DefaultPagesBrandResolver`: a pinned `PinnedBrandKitVersionID` renders only from that immutable snapshot. |
| Render | `RenderPageDocument` with a fresh 128-bit nonce; the response CSP comes from `BuildPageCspHeader` with the same nonce. |
| Telemetry | `Page View` is written after `res.send` with `BaseEntity.Save()`, tracked so `WhenIdle()` can drain it on shutdown. See §6.5: `MJ: Engagement Events` disallows API creates, so this write needs a supported writer. |

`HEAD` requests are strictly read-only: no visitor creation, no split-test assignment or exposure, no
session, no `Set-Cookie`, and no engagement event. A human `HEAD` reuses an existing `mj_stv` arm when
the cookie is present (otherwise control); bots always get control.

### 4.3 What the visitor receives

The document contains only the visitor's arm (no other variants and no `VariantOverrides`), a single
nonce-protected `<style>` with `--mj-page-*` brand tokens, nonce-protected JSON-LD, semantic block
markup with no inline `style` attributes, and `<mj-page-island data-island-lazy="intersection">`
placeholders. Two further elements have **independent** conditions:

- **`<mj-pages-beacon>`** is emitted only when the page sets `EnableBeacon`, analytics is allowed for
  this request, the request is not machine traffic, and the configured beacon URL passes URL
  sanitization.
- **The nonce-protected module bootstrapper** is emitted when the page has at least one island **or**
  the beacon element was emitted. A page with islands and no consent still gets the bootstrapper (to
  hydrate the islands) but no beacon, so it sends no client events.

Response headers on a rendered `200` page:

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'none'`; `script-src 'nonce-…' 'strict-dynamic'` plus validated island origins; `style-src 'nonce-…'`; `img-src 'self' https: data:`; `font-src 'self' https: data:`; `connect-src 'self'` plus island origins and the beacon origin; `frame-src` island origins (else `'none'`); `form-action 'self'` plus island origins; `frame-ancestors` from the endpoint (default `'none'`); `base-uri 'none'`; `object-src 'none'`; `manifest-src 'self'` |
| `X-Frame-Options` | `DENY` when `frame-ancestors 'none'`, otherwise removed so the CSP governs framing |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Cache-Control` | See §8 |
| `Vary` | `Cookie, Origin` on every rendered page (redirects and error pages do not carry it) |

Domain `ResponseHeaders` are applied first and pass through `SanitizeDomainResponseHeaders`; guard
headers and the security headers above are applied after them and win.

**Nonces and shared caches.** Every origin render generates a fresh 128-bit nonce. A page that is
cacheable (§8) is then replayed by the CDN with the nonce baked into that cached copy, so all
visitors served from one cache entry share it until the entry expires. Per-response nonce freshness
therefore holds only for origin responses; this is acceptable for cookie-invariant pages because
the HTML contains no visitor data and no injected markup, but it is one more reason to keep anything
personalized `private, no-store`. Because the nonce is embedded in the HTML and the CSP header, **no
two origin renders are byte-identical**, even for a cookie-invariant page: a content-hash `ETag`
differs on every render, so a conditional revalidation (`If-None-Match`) of a `no-cache` page, or of
an expired cached copy, receives a full `200` rather than `304`.

---

## 5. Perimeter defense

`PublicEdgeGuard` (`packages/MJServer/src/publicEdge/`) is the shared perimeter component. It is
policy-driven: an `MJ: Public Endpoints` row, addressed by its publishable `PublicKey`, declares the
allowed origins, frame domains, Turnstile requirement and a typed `Configuration`
(`RateLimit`, `CookieCaptureAllowlist`, `HiddenFieldAllowlist`, `MaxBodyBytes`, `Honeypot`,
`SessionTokenTTLSeconds`, `BlockKnownBots`, `ResponseHeaders`). **Not every public route uses it the
same way, and some do not use it at all** — know which protection each route actually has.

### 5.1 Which protection each public route gets

| Route | Policy source | Guard call | What is enforced |
|---|---|---|---|
| `GET /pages/*` (page HTML) | The page's or its domain's `MJ: Public Endpoints` row (`ResourceType = 'Page'`), loaded per request; else `BuildDefaultPageEndpoint(page)` | `SkipWriteBotChecks: true`, `AllowedMethods: ['GET', 'HEAD']` | Endpoint status, CORS, `frame-ancestors`, rate limit (default 120/min per client), optional supplied session token. No Turnstile or honeypot — page reads are not writes |
| `POST /pages/_beacon` | **Always** `BuildDefaultPageEndpoint(page)` — a page's own `MJ: Public Endpoints` row is **not** consulted | `SkipWriteBotChecks: true`, `AllowedMethods: ['POST']` — evaluated **after** the body is parsed and the page is loaded | Default CORS and rate limit only. No Turnstile, no honeypot, no `BlockKnownBots`. The route parses the body first (8 KB cap), answers `400` to a malformed payload and `404` to a page that is not `Published` **before** the guard runs — so those requests never reach the rate limiter — and then drops bot user agents and unconsented requests with `204` |
| `/engagement/*` (standard MJAPI mount) | `MJ: Public Endpoints` row addressed by publishable key, resolved through `PublicEndpointResolver` (30-second cache). The guard runs **before** the body is parsed, so on this mount the key must arrive in the `X-MJ-Public-Key` / `X-Public-Endpoint-Key` header or the `endpointKey` / `publicKey` query parameter; a key that appears only in the body is never seen, and the request gets `404 endpoint_not_found` | `SkipWriteBotChecks: true` on the pre-body pass, then `EvaluatePostBodyWriteBotChecks` once the body is parsed | Full policy: status, CORS (plus the header-keyed preflight allowlist), `Content-Length` against `MaxBodyBytes`, rate limit and any supplied `Authorization: Bearer` session token before parsing; then the body parser enforces the size limit and Turnstile and honeypot run. With no honeypot secret configured, only the trap field is checked (unsigned trap-only mode) |
| `POST /comms/webhooks/:provider[/:credentialId]` | None — `PublicEdgeGuard` is not used | — | Its own route rate limiter, a raw-body parser, and fail-closed provider signature verification (`401` on a missing or invalid signature) before anything is queued |
| `POST /comms/inbound/:providerKey/:credentialId` | None — `PublicEdgeGuard` is not used | — | A raw-body parser and fail-closed provider authentication (signature or shared secret; `401` otherwise) before anything is queued. A route rate limiter applies only when `rateLimiting.routes.comms` or `rateLimiting.routes.commsWebhooks` is configured |
| Comms recipient routes (`/comms/unsubscribe*`, `/comms/preferences/:token`, `/comms/confirm/:token`, `/comms/open/:token.gif`, `/comms/click/:token`) | None — `PublicEdgeGuard` is not used | — | A per-message token or HMAC signature, per-IP route rate limiters (`commsUnsubscribe`, `commsTracking`) and `Cache-Control: no-store`. Data access uses the shared server provider as the system user, not an isolated provider |
| Native form islands (`data-island-action`) | Whatever the **host** handler you point the form at enforces | — | Nothing from MJ Pages: the island `POST`s JSON to your URL. Protect that handler yourself — mount it behind `PublicEdgeGuard` (Turnstile, honeypot, rate limit, CORS) or an equivalent control, and validate the body server-side |

The page edge and the Pages beacon therefore share `BuildDefaultPageEndpoint`'s permissive defaults
unless you add an `MJ: Public Endpoints` row — and that row governs page HTML only. Put WAF or CDN
rate limits in front of `/pages/_beacon` if you need tighter control than the default policy.

### 5.2 Evaluation order

```mermaid
flowchart TD
    A["Request"] --> B{"Endpoint policy resolvable?"}
    B -- "lookup error" --> B1["503 endpoint_lookup_unavailable"]
    B -- "not found, OPTIONS requesting the key header" --> BP{"Origin in route PreflightAllowedOrigins?"}
    BP -- "yes" --> BP1["204 preflight handled"]
    BP -- "no" --> BP2["403 cors_origin_denied"]
    BP -- "no route allowlist" --> B2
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
    H -- "no" --> H1["429 rate_limited plus Retry-After"]
    H -- "yes" --> I{"Write route and RequireTurnstile?"}
    I -- "token fails" --> I1["403 turnstile_failed"]
    I -- "passes or not required" --> J{"Write route and Honeypot enabled?"}
    J -- "trap filled, too fast, replayed" --> J1["403 honeypot_failed"]
    J -- "passes or not configured" --> K{"Session token supplied or required?"}
    K -- "supplied but invalid, or required and missing" --> K1["403 session_invalid"]
    K -- "valid, or neither supplied nor required" --> L["200 allowed: identity, tracking context, scoped principal"]
```

The result (`PublicEdgeGuardResult`) carries the decision, the headers to emit, the resolved
`ResolvedPublicEndpoint`, `PublicClientIdentity`, `PublicTrackingContext`, rate-limit decision and —
when a session token was verified — the scoped principal. `CreateMiddleware()` wraps it as Express
middleware and attaches the result to `req.publicEdgeContext`. Turnstile and honeypot checks apply
only to write methods (`POST`, `PUT`, `PATCH`, `DELETE`) and are skipped when the caller passes
`SkipWriteBotChecks: true`; the known-bot block applies to writes when the endpoint sets
`BlockKnownBots`. The SSR edge passes `SkipWriteBotChecks: true` and
`AllowedMethods: ['GET', 'HEAD']`, because page reads are not writes; the engagement beacon also
passes `SkipWriteBotChecks: true` on its first pass — which runs **before** any body parsing, so
unknown keys, inactive endpoints, disallowed origins, oversized `Content-Length` and rate-limited
callers are rejected without reading the payload — and runs Turnstile and honeypot afterwards with
`EvaluatePostBodyWriteBotChecks`, once the body is parsed. On that pre-body pass the size check can
only compare the declared `Content-Length`; the body parser then enforces the same limit.

Two details the diagram compresses:

- **Header-keyed preflights.** A browser omits custom headers from an `OPTIONS` preflight, so when the
  endpoint key travels in `X-MJ-Public-Key` (or `X-Public-Endpoint-Key`) the guard cannot resolve the
  endpoint during the preflight. If the preflight asks for that header and the route configured
  `PreflightAllowedOrigins`, the guard answers it from that route-level allowlist (`204` for a listed
  origin, `403 cors_origin_denied` otherwise); with no route allowlist the preflight gets `404`.
- **Session tokens are verified whenever supplied**, not only when the route requires one. A request
  that carries a public session token (`Authorization: Bearer` or a `SessionToken` body field) with an
  invalid signature, wrong endpoint or wrong resource is rejected with `403 session_invalid` even on a
  route that would have admitted it without a token. Session verification happens only inside
  `EvaluateRequest`; `EvaluatePostBodyWriteBotChecks` does not repeat it. On the standard engagement
  beacon mount `EvaluateRequest` runs before the body is parsed, so **only the `Authorization: Bearer`
  header is verified there** — a `SessionToken` body field is never read, never verified and never
  yields a scoped principal.
- **Where the endpoint key may travel depends on when the guard runs.** The guard reads the key from
  the `X-MJ-Public-Key` / `X-Public-Endpoint-Key` header, then the `endpointKey` / `publicKey` query
  parameter, then an `EndpointKey` / `publicKey` field of an already-parsed body. The standard
  engagement beacon mount parses nothing before the guard, so only the header and query forms work
  there. `navigator.sendBeacon()` cannot set custom headers, so a `sendBeacon` client must put the
  key in the query string.

### 5.3 Components

| Component | Responsibility | Production notes |
|---|---|---|
| `PublicEndpointResolver` | Resolves `MJ: Public Endpoints` by `PublicKey` or `(ResourceType, Slug)` with a positive and negative cache | 30-second TTL (`DEFAULT_PUBLIC_ENDPOINT_CACHE_TTL_MS`) for routes that resolve their endpoint through it — the engagement beacon: pausing such an endpoint takes effect within that window on every node. The Pages edge does **not** use it; it reads the page's `MJ: Public Endpoints` row on every request, so a change applies immediately but each page request pays that lookup |
| `PublicClientIdentityResolver` | Resolves client IP and geography | Forwarded and geo headers are honored **only** when the immediate peer is in `TrustedProxyCIDRs` or within `TrustedProxyCount` hops. Recognized geo headers: `cf-ipcountry` (only with `TrustCloudflareHeaders`), `cloudfront-viewer-country` / `-country-region` / `-city`, `x-vercel-ip-country` / `-country-region` / `-city`, `x-geo-country` / `x-geo-region` / `x-geo-city`. IP headers: `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip` |
| `InMemoryPublicRateLimiter` | Sliding-window limiter with optional 1-second burst sub-window | The guard's default. Per process — N replicas admit N times the configured budget |
| `RedisPublicRateLimiter` | Atomic Lua sliding-window ZSET limiter (`SLIDING_WINDOW_ZSET_LUA_SCRIPT`, key prefix `mj:pub:rl`) | Pass it as `PublicEdgeGuardOptions.RateLimiter`. Falls back to an in-memory limiter when Redis is disconnected or errors, marks the decision `Degraded`, and probes again after `RecoveryCooldownMs` |
| `TurnstileVerifier` | Cloudflare Turnstile siteverify with hostname and `remoteip` binding | Secret from `MJ_TURNSTILE_SECRET_KEY`; enforced when the endpoint has `RequireTurnstile` |
| `HoneypotValidator` | Hidden trap field (`_mj_hp`) plus an HMAC-signed timestamp token: minimum fill time (1.5 s), maximum age (1 h), replay rejection | Secret from `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`. The default replay store is in-memory per process |
| `PublicSessionTokenService` | Mints and verifies short-lived (15 min default) RS256 public session JWTs bound to one endpoint and resource; resolves a scoped principal from an allowlisted public role (`DEFAULT_ALLOWED_PUBLIC_ROLE_NAMES`: `Public Guest`, `External Guest`, `Magic Link Baseline`, `Anonymous`, `Guest`) | Signs with the Magic Link key (`magicLink.rsaPrivateKey` / `MJ_MAGIC_LINK_PRIVATE_KEY`). Never falls back to the system user |
| `BuildFrameAncestorsCsp` | Builds `frame-ancestors` from sanitized `AllowedFrameDomains` | Empty list means `frame-ancestors 'none'` — framing is opt-in per endpoint |

Rate-limit buckets are keyed by the policy's `KeyStrategy`: `ip`, `ip_and_endpoint` (default),
`visitor`, or `custom_header` (a trusted header name; ignored from untrusted peers unless
`TrustUntrustedCustomRateLimitHeader` is set). Standard `RateLimit-Limit` / `-Remaining` / `-Reset`
headers are emitted unless the policy sets `IncludeHeaders: false`. `Retry-After` is separate: it is
set on every `429 rate_limited` denial, whatever `IncludeHeaders` says. On a Pages request the denial
is the HTML error page, still carrying the guard's headers.

### 5.4 Bot and machine traffic

Bots are never blocked from reading a page — search engines must see it — but they are kept out of
the data:

- The SSR edge classifies the `User-Agent` with `LooksLikeBot`. Machine traffic always gets the
  control arm, is never assigned or exposed, gets no visitor and no session, and its `Page View` is
  recorded with `IsMachineEvent = true` (subject to the write-path caveat in §6.5).
- The engagement beacon pipeline classifies every event with `BotEventClassifier`
  (`ClassifyEngagementEvent`): categories `Human`, `Crawler`, `LinkScanner`, `HeadlessBrowser`,
  `HttpClient`, `Prefetch`, `MissingUserAgent`, `ExplicitFlag`, using `User-Agent`, `Sec-Purpose` /
  `Purpose`, `X-Purpose`, `navigator.webdriver` and an explicit hint. The verdict is stamped on
  `EngagementEvent.IsMachineEvent`.
- Reporting excludes machine events by default (for example `Pages: Get Page Metrics` unless
  `IncludeMachineEvents` is true), and workflow goal exits ignore them.

### 5.5 Content Security Policy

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
| Engagement beacon | `mj_vid` (`VISITOR_COOKIE_NAME`), 365 days | 192-bit random | `GenerateVisitorKey`, called by `EngagementBeaconRouter` when it mints a key for a key-less human request; the row is created later by `CoreVisitorService.GetOrCreateVisitor` during ingestion |

The two keys are **independent identities**: a browser that visits a page and also calls the
engagement beacon holds two cookies and may resolve to two `MJ: Visitors` rows until an identity
promotion or merge joins them. Consent is independent too — the Pages edge reads the host-owned
`mj_consent` cookie, while the beacon reads and writes `Visitor.TrackingConsentState` through
`POST /engagement/consent`. A consent banner that must govern both has to set `mj_consent` on the page
host **and** call `/engagement/consent`; a right-to-forget request has to erase every visitor row the
browser maps to, not only the `mj_vid` one.

Other first-party cookies on the Pages edge: `mj_ps` (analytics session, consent-gated), `mj_stv`
(sticky split-test assignment, `<SplitTestID>:<VariantKey>`, 90 days, functional) and `mj_consent`
(the visitor's choice). The edge writes `mj_vk`, `mj_ps` and `mj_stv` itself, `HttpOnly; SameSite=Lax`,
plus `Secure` when Express reports the request as secure. **It only reads `mj_consent`** — your consent
banner (the host page) sets it, on the same host that serves the page.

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

On the Pages edge, `DNT: 1` or `Sec-GPC: 1` disables analytics in every mode. When analytics is not
allowed the `Page View` is still counted, fully anonymized (no visitor, session, attribution, URL or
cookies). Functional cookies (sticky assignment) are allowed unless `mj_consent=none`. Only cookie
names in `CookieCaptureAllowlist` are ever captured, and only when analytics is allowed.

**Split-tested pages are the exception.** When a page has a `SplitTestID`, a human `GET` still
resolves a visitor — reusing an existing `mj_vk`, or minting one when functional cookies are allowed —
and calls `SplitTestEngine.Assign` with `RecordExposureImmediately: true`, **even when analytics is
denied by consent mode, `DNT` or `Sec-GPC`**. That persists an `MJ: Visitors` row, an
`MJ: Split Test Assignments` row and an exposure attempt linked to that visitor. Only the `Page View`
is anonymized.

If your policy forbids any visitor-linked processing for such requests, a custom `SplitTestAssigner`
**cannot** enforce it. The edge resolves the visitor first — the default resolver looks up the
`mj_vk` key and creates an `MJ: Visitors` row for a key it has not seen — and only then calls the
assigner, and `AssignSubjectInput` carries no consent decision. Enforce the policy one step earlier:

- **Supply a consent-aware `VisitorResolver`** (a `PagesEdgeRouterOptions` option). The edge passes
  `IPagesVisitorResolver.ResolveVisitor` a `PageVisitorResolutionInput` that includes
  `AnalyticsAllowed`; return `{ VisitorID: null, VisitorKeyToSet: null }` **before any lookup or
  creation** when it is `false`. With no visitor the edge never calls the assigner: it serves the arm
  in an existing `mj_stv` cookie, else control, persists no assignment or exposure, and sets no
  `mj_vk`, `mj_stv` or `mj_ps` cookie. It does not delete cookies an earlier visit set.
- **Or do not run the split test for those requests** — detach the split test from pages that serve
  such traffic.

```typescript
import {
    DefaultPagesVisitorResolver,
    type IPagesVisitorResolver,
    type PageVisitorResolution,
    type PageVisitorResolutionInput,
} from '@memberjunction/server';

/** Refuses visitor identity, and every cookie that carries it, when analytics is denied. */
export class ConsentAwarePagesVisitorResolver implements IPagesVisitorResolver {
    private readonly inner: IPagesVisitorResolver = new DefaultPagesVisitorResolver();

    public async ResolveVisitor(input: PageVisitorResolutionInput): Promise<PageVisitorResolution> {
        if (!input.AnalyticsAllowed) {
            return { VisitorID: null, VisitorKeyToSet: null }; // no lookup, no MJ: Visitors row, no mj_vk
        }
        return this.inner.ResolveVisitor(input);
    }
}
```

The built-in `/pages` mount takes no options, so pass the resolver to a router you mount yourself
(`CreatePagesEdgeRouter({ VisitorResolver: new ConsentAwarePagesVisitorResolver(), ... })`, or a
retained `PagesEdgeRouter` as in [§11](#11-deployment-topology-2-kubernetes-ingress-with-waf-and-cdn))
on a path of your own, and route your page hostnames to it.

The engagement beacon applies the same idea through `EvaluateVisitorConsent`, and adds
`engagementBeacon.requireOptInWhenJurisdictionUnknown` (default `true`): with no trusted country
header, no `mj_vid` is minted and no event persists without an explicit grant. The beacon honors
`Sec-GPC: 1` but **does not read `DNT`**; a client that must stop beacon tracking on `DNT` has to
withhold the call or send an explicit denial to `POST /engagement/consent`.

> **Jurisdiction depends on trusted geography.** `jurisdiction_auto` can only detect an opt-in
> jurisdiction when `PublicClientIdentityResolver` trusts the peer that supplies the geo header. The
> Pages edge mounted by MJAPI's core routes constructs a default `PublicEdgeGuard`, whose identity
> resolver trusts no proxy; on that mount the country is unknown and `jurisdiction_auto` behaves like
> `opt_out`. Use `require_opt_in` for any page that may receive EU/EEA, UK or Swiss traffic unless your
> deployment mounts the edge with a guard configured for your proxy tier.

### 6.4 The tracking context

`PublicTrackingContext` (`@memberjunction/global`) is the framework-agnostic envelope of attribution
and consent that travels with a public interaction. **Every field is optional**, and the guard fills
only some of them.

| Populated by `PublicClientIdentityResolver.ExtractTrackingContext` | Declared on the envelope but not populated by the guard |
|---|---|
| `EndpointKey`, `VisitorKey` (from a `visitorKey` query/body value or an allowlisted `mj_visitor_key` cookie — not from `mj_vk` or `mj_vid`), `PageUrl` (a `pageUrl` value, else `Origin` plus path), `Referrer`, `UtmSource` / `UtmMedium` / `UtmCampaign` / `UtmTerm` / `UtmContent`, `ClickIds` (`gclid`, `fbclid`, `msclkid`, `li_fat_id`, `ttclid`, `wbraid`, `gbraid`), allowlisted `CapturedCookies` and `HiddenFields`, `UserAgent`, `Locale`, the resolved `ClientIdentity`, `CapturedAtIso` | `SessionId`, `Timezone`, `ConsentState`, `Custom` — set these yourself when a client or integration supplies them |

Cookies and hidden fields are filtered against the endpoint's allowlists. Page-view enrichers
(`IPageViewEnricher`) receive the guard's context alongside the consent decision and must respect
`Consent.AnalyticsAllowed`.

### 6.5 Write paths for engagement

`MJ: Engagement Events` ships with **`AllowCreateAPI: false`**. The database provider therefore rejects
an ordinary `BaseEntity.Save()` of a new row with `CREATE not allowed for entity MJ: Engagement Events`
— on the server as well as over GraphQL. Only a writer that bypasses the API-create check can persist
events.

```mermaid
flowchart LR
    subgraph Pages["Pages edge"]
        PV["Page View (server-recorded)"]
        PB["POST /pages/_beacon"]
    end
    subgraph Split["SplitTestEngine"]
        EXP["Split Test Expose"]
    end
    subgraph Beacon["Engagement beacon"]
        EV["POST /engagement/events or /beacon"]
        BUF["EngagementEventService buffer"]
        Q[("engagement.ingest WorkQueue")]
        W["EngagementIngestWorkHandler: consent and erasure checks"]
    end
    BLOCK["BaseEntity Save of a new row: CREATE not allowed"]
    EE[("MJ: Engagement Events")]
    PV -- "BaseEntity Save" --> BLOCK
    PB -- "BaseEntity Save" --> BLOCK
    EXP -- "BaseEntity Save" --> BLOCK
    EV --> BUF --> Q --> W
    W -- "validate, then parameterized ExecuteSQL insert" --> EE
```

| Writer | How it persists | With the shipped metadata |
|---|---|---|
| Engagement beacon → `EngagementIngestWorkHandler` | `EngagementEventService` validates the `BaseEntity`, then inserts with a parameterized `ExecuteSQL` when the entity disallows API creates and the provider supports direct SQL | **Persists** — this is the supported ingestion path |
| Pages `Page View` and `POST /pages/_beacon` | `PagesDataAccess.SaveEngagementEvent` → `BaseEntity.Save()` | **Rejected.** The page still renders and the beacon still answers `204`; the failure is logged |
| `SplitTestEngine` exposure (`RecordExposureImmediately`, or `RecordExposure` without `EmitEngagementEvent: false`) | `BaseEntity.Save()` of a `Split Test Expose` row, after the assignment's `ExposureCount` is saved | **Rejected, and the error propagates** out of `Assign`. On the Pages edge that means the assignment row may be saved but the page serves the sticky `mj_stv` arm or control, and the visitor gets no new `mj_stv` cookie |

Before you rely on page views, page beacons or split-test exposures in production, route them through
the supported ingestion path: server code enqueues an `IngestEngagementEventInput` with
`EngagementEventService.Instance.EnqueueEvent(...)` (or `EnqueueBatch`) and lets
`EngagementIngestWorkHandler` persist it, instead of calling `BaseEntity.Save()`. For split-tested
pages, supply a custom `SplitTestAssigner` that does three things in order:

1. Calls `SplitTestEngine.Assign` with `RecordExposureImmediately: false`, so the assignment no longer
   tries to write an exposure event itself.
2. Calls `SplitTestEngine.RecordExposure({ AssignmentID, EmitEngagementEvent: false, ... }, options)`.
   This is the step that increments the assignment's `ExposureCount` (and sets `FirstExposedAt` /
   `LastExposedAt`) without the refused event write. Do not skip it: snapshot denominators for
   non-holdout arms count only assignments with `ExposureCount > 0`, so an exposure that exists only
   as an event row leaves the subject out of every result.
3. Enqueues a `Split Test Expose` event through `EngagementEventService.Instance.EnqueueEvent` **only
   when** the returned `RecordExposureResult.Recorded` is `true`. A non-running test
   (`SkipReason: 'LifecycleNotRunning'`), a holdout arm (`'Holdout'`) or a machine hit
   (`'MachineEvent'`) records no exposure and must produce no event.

The [MJ Pages Guide](./MJ_PAGES_GUIDE.md#engagement-persistence-verify-before-relying-on-metrics) has
a complete assigner. The ingestion worker re-applies the visitor's consent and erasure state, so an
enqueued event can still be skipped. Verify persistence by reading the rows back; a green page
response is not evidence that the event was stored.

The general beacon never writes on the request path: events are validated, classified, have the raw
`mj_vid` hashed, and are buffered (flush every second, up to 250 per batch) onto the durable
`engagement.ingest` topic; the handler re-checks consent and erasure before persisting. `OccurredAt` is
bounded (24 hours in the past, 5 minutes in the future) so a client cannot backdate history.

---

## 7. Cross-pillar integration

```mermaid
flowchart LR
    V["Visitor request"] --> EDGE["PagesEdgeRouter"]
    EDGE -- "Assign before HTML" --> ST["SplitTestEngine"]
    EDGE -- "Resolve pinned version" --> BK["BrandKitEngine"]
    EDGE -- "Page View, page beacon: need a supported writer" --> EE[("MJ: Engagement Events")]
    ST -- "assignments; exposures need a supported writer" --> EE
    ING["Engagement ingestion with Principal fields"] --> EE
    EE -- "principal-bearing, non-machine goal event" --> GX["WorkflowEnrollmentService.HandleEngagementEvent (goal exit)"]
    GX -- "Exited Goal, cancel pending work" --> TG["Task graph journeys"]
    LST[("MJ: Lists")] -- "List Details delta" --> LDW["ListDeltaEnrollmentWatcher"]
    LDW -- "EnrollAudience" --> ENR["WorkflowEnrollmentService.EnrollAudience (enrollment)"]
    ENR -- "workflow.enroll chunks" --> TG
    LST -- "Source" --> STA["SendToAudience"]
    STA -- "consent and suppression gate" --> CE["CommunicationEngine"]
    CE --> PRV["Provider"]
    PRV -- "POST /comms/webhooks/:provider" --> CWR["CommsWebhookRouter"]
    CWR --> CA[("comms.activity WorkQueue")]
    SND["Your sender or adapter"] -- "explicitly adds an mj_stg link" --> CE
```

### 7.1 Experiments: flicker-free by construction

The variant is assigned on the server **before any HTML exists**, so there is no flash of the
original content and no client-side swap. `RenderPageDocument` receives the assigned `VariantKey`,
merges only that arm's `VariantOverrides` entry (`ApplyVariantOverrides`), and stamps the
**assigned** key on `<body data-variant-key>` and the beacon — so control-arm traffic is attributed
even when it has no override. The render result returns `AssignedVariantKey` (what was stamped) and,
separately, `AppliedVariantKey` (the override actually merged, `null` when the base layout rendered).

- **Stickiness:** `mj_stv` keeps a visitor on their arm; it is also the fallback when the engine
  errors (otherwise control is served).
- **Cross-channel carryover:** an email or ad link can carry `?mj_stg=<groupId>:<variantKey>:<sig>`
  (HMAC-signed; see `GenerateCarryoverToken` / `VerifyCarryoverToken` and
  `SPLIT_TEST_CARRYOVER_QUERY_PARAM` in the client package). The edge forwards it as
  `AssignSubjectInput.CarryoverToken`. Nothing adds the token for you: the sender or channel adapter
  must generate it and decorate the link. A token only seeds a **new** assignment — when the visitor
  already holds a sticky assignment on the test, the existing arm wins and the result reports
  `CarryoverTokenStatus: 'IgnoredSticky'`.
- **Exposure:** `RecordExposureImmediately` is set only on mutating `GET`s by humans that resolved a
  visitor. See §6.5 for the persistence caveat.
- **Staging:** on a page that is already live, `Pages: Clone Page As Split Variant` stages a new split
  test on the draft (`Configuration.Custom.PendingSplitTestID`) and `Pages: Publish Page` promotes it
  to `Page.SplitTestID`, so a live page never assigns arms it cannot render.

### 7.2 Brand: pinned tokens

Publishing pins an immutable `MJ: Brand Kit Versions` row onto the page version
(`PinnedBrandKitVersionID`). At render time `DefaultPagesBrandResolver` calls
`BrandKitEngine.ResolveBrandKit({ brandKitVersionId })`; if that pinned snapshot cannot be resolved,
the page renders with neutral default tokens and logs the failure — a failed pin never silently
follows the live, mutable kit. A page version with **no** pin (for example one published before
pinning, or with no kit at publish time) is different: when the page has a `BrandKitID` or `BrandID`,
the resolver follows that kit's current branding (`ResolveBrandKit({ brandKitId, brandId })`); with
neither, no brand tokens are emitted. `CompileBrandKitCssVariables` turns the palette, typography and `WebTokens` into
`--mj-page-*` custom properties and audits WCAG 2.1 contrast on the effective colors.

### 7.3 Communications

Audience sends (`SendToAudience`, also exposed as `CommunicationEngine.SendToAudience`) resolve
recipients from a List, View or filter, remove anyone in `ExcludeSources` (for example a split-test
holdout list) and route through the compliance gate when an `Envelope` is supplied. Sends do **not**
generate split-test carryover links automatically; to land a recipient on the arm the message
belongs to, your sender or provider adapter calls `GenerateCarryoverToken` per recipient and appends
it as `mj_stg` to the landing-page URL. Public consent
capture lives in the consent service functions — `InitiateDoubleOptIn`, `RecordPublicConsent`,
`BulkImportConsent` — and suppression lists are synchronized by `SuppressionListService`. Delivery
events return through `POST /comms/webhooks/:provider` (`CommsWebhookRouter`), which verifies the
provider and enqueues onto `comms.activity` for `CommsActivityWorker`. Mount the webhook routes
before any global body parser so signatures are verified over the raw body.

### 7.4 Workflows

`WorkflowEnrollmentService.EnrollAudience` enrolls an audience into a journey by publishing chunks
onto the `workflow.enroll` WorkQueue topic; `ListDeltaEnrollmentWatcher.RunOnce` enrolls members
whose `MJ: List Details` row became `Active` since a caller-persisted watermark (a keyset cursor over
`__mj_UpdatedAt`, so approvals of pending members are seen). Enrollment and goal exit are separate
entry points.

Goal exits close the loop: `WorkflowEnrollmentService.HandleEngagementEvent` receives an engagement
event, transitions matching enrollments to `Exited Goal` and cancels their pending task-graph work.
It acts only on events that carry **both** `PrincipalEntityID` and `PrincipalRecordID` (otherwise it
returns `SkippedReason: 'NoPrincipal'`) and that are not machine events. Two consequences:

- **Default Pages events never trigger goal exits.** The `Page View` and `POST /pages/_beacon` rows
  carry no principal (the beacon carries no visitor either). Goal events must come from a path that
  knows who the subject is — a signed-in action, a form or checkout handler that resolved the
  principal, or ingestion that stamps the `Principal*` fields.
- **The automatic trigger listens for `BaseEntity` create events.** `WorkflowEnrollmentGoalExitListener`
  reacts to `save`/`create` events of `MJ: Engagement Events` objects in the process. Events persisted
  by the ingestion handler's direct SQL insert raise no such event, so call
  `HandleEngagementEvent(event, provider, contextUser)` explicitly after persisting a goal event.

`GetStepFunnelCounts` reports per-step counts with a `GROUP BY` query rather than per-enrollment reads;
when the provider cannot run SQL or the grouped query fails, it falls back to a narrow `RunView`
projection grouped in memory, and the result's `Strategy` says which path ran.

---

## 8. HTTP caching semantics

A page response is cacheable by a shared cache only when **nothing about it depends on the
visitor**. `IsPersonalizedPageResponse` decides; the rule is deliberately conservative.

| Response | `Cache-Control` | Why |
|---|---|---|
| Personalized page | `private, no-store` | Any of: the page is not cookie-invariant, a split test is attached, a Pages cookie was read or written, the beacon is enabled, a session or visitor was resolved, or attribution parameters (UTM, click IDs) are present |
| Cookie-invariant page (`ConsentMode = 'functional_only'`, no split test, beacon off) with `CacheTTLSeconds > 0` | `public, max-age=<CacheTTLSeconds>` | The same content for every anonymous visitor. Not the same bytes: each origin render carries a fresh CSP nonce, so a cached copy replays one render's nonce until it expires (§4.3) |
| Cookie-invariant page without a TTL | `no-cache` | Revalidate every time. The fresh nonce changes the body, and so any content-hash `ETag`, on every render, so revalidation returns a full `200`, never `304` |
| Domain `301` redirect | `public, max-age=3600` | Stable |
| Domain `302` redirect, errors | `no-store` | Transient |

Every rendered page (`200`) carries `Vary: Cookie, Origin`, so even invariant HTML is never replayed
over a request whose cookies the origin would have processed differently. Redirects and error pages do
not carry `Vary`; they are either `no-store` or a stable `301`. The cookie set that makes a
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
- **Purge the CDN when you unpublish, republish or pause.** The origin stops serving a page the moment
  its status changes, but a CDN keeps replaying a cached invariant copy until `CacheTTLSeconds`
  expires. Issue a CDN purge for the page URL as part of unpublishing, publishing a new version or
  changing an endpoint, or keep `CacheTTLSeconds` short.

---

## 9. Configuration reference

| Setting | Where | Default | Effect |
|---|---|---|---|
| `MJAPI_BASE_PATH` | env | `/` | Prefix for every MJAPI route, public ones included. Set only when the proxy forwards a prefix without stripping it |
| `MJAPI_PUBLIC_URL` | env | `baseUrl:port` | Where the world reaches MJAPI; used for absolute URLs such as the Pages beacon (`ApiRoute('/pages/_beacon', { absolute: true })`) |
| `GRAPHQL_ROOT_PATH` | env | `/` | Where Apollo listens. Independent of the two above |
| `MJ_PAGES_CONTEXT_USER` | env | unset → active system user, else lowest-ID active Owner | `User.Name` / `User.Email` of the principal the Pages edge reads and writes as. A misspelled value, or one that matches only inactive users, falls back down the same ladder and logs an error once. An **unset** value falls back **silently** — nothing is logged — so name a dedicated least-privilege user and confirm it is the one in use |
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
- [ ] **Set `Page.Configuration.CanonicalURL` on every page served through a path rewrite.** The default
      canonical URL is built from the request protocol, the resolved hostname and the URL Express
      received — after a rewrite that is the internal `/pages/...` (or `/pages/domain/<host>/...`)
      path, not the public one.
- [ ] **Make sure the consent cookie reaches the page beacon.** The edge mounted by MJAPI points the
      beacon at `MJAPI_PUBLIC_URL` + `/pages/_beacon`, and the beacon re-evaluates consent from the
      cookies that request carries. When the page hostname differs from the `MJAPI_PUBLIC_URL`
      hostname, a host-only `mj_consent` set on the page host is not sent with the beacon, and on a
      different registrable domain no `SameSite=Lax` cookie is sent at all — so opt-in pages silently
      drop their client events. Keep the page hostname and `MJAPI_PUBLIC_URL` on the same registrable
      domain and have your consent banner set `mj_consent` with a `Domain` attribute covering both
      (or serve both from one host).
- [ ] Express proxy trust and MJ's client-identity trust are **separate settings**. `app.set('trust
      proxy', …)` governs `req.secure`, `req.protocol` and `req.ip`; `TrustedProxyCIDRs` /
      `TrustedProxyCount` on `PublicClientIdentityResolver` (and `engagementBeacon.trustProxyHeaders`
      for the beacon) govern which forwarded IP and geo headers MJ believes. Configure both for the
      same proxy hop.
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
- [ ] Set `MJ_PAGES_CONTEXT_USER` to a dedicated least-privilege user, not an administrator, and
      check the server log after the first page request for a `[Pages] Configured user ... falling
      back` error — a typo or a deactivated user becomes the system user or an Owner. The log is not
      proof of a correct setup: when the variable is **unset** (for example, missing from the
      container's environment), the edge falls back to the system user with no log line at all.
- [ ] Set explicit `MJ_TURNSTILE_SECRET_KEY`, `MJ_PUBLIC_EDGE_HONEYPOT_SECRET` and
      `MJ_MAGIC_LINK_PRIVATE_KEY` from your secret store.
- [ ] Probe `GET /healthcheck/live` for liveness and `GET /healthcheck` for readiness.

**Failure modes:** the in-memory rate limiter and honeypot replay store reset on restart (budgets
start fresh); a missing `trust proxy` hop silently drops `Secure` from cookies; and a proxy that
strips or rewrites `Host` breaks custom-domain resolution **without** failing every request. When the
host matches no serving `MJ: Page Domains` row on an implicit route (`/pages/` or `/pages/*path`), the
edge does not answer `404`: it falls back to domainless pages (`PageDomainID IS NULL`). The domain
root (`/pages/`) then answers `404` — there is no domain `DefaultPageID` — but a slug path serves any
published domainless page with that slug, which may not be the page the visitor's hostname should
show. Only the explicit `/pages/domain/:hostname` route answers `404` for an unknown host.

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
- [ ] Graceful shutdown: give pods a termination grace period long enough for background writes.
      `EngagementEventService.Shutdown()` flushes the beacon buffer. `PagesEdgeRouter.WhenIdle()` drains
      queued page-view writes, but only on an instance you hold: `CreatePagesEdgeRouter()` (which the
      built-in `/pages` mount uses) returns just the Express `Router` and keeps no reference to the
      instance. To drain on shutdown, construct and retain the router yourself:

      ```typescript
      import type { Application } from 'express';
      import { ApiRoute, PagesEdgeRouter, PAGES_BEACON_PATH } from '@memberjunction/server';

      export function MountDrainablePagesEdge(app: Application, mountPath: string): PagesEdgeRouter {
          const edge = new PagesEdgeRouter({
              BeaconURL: ApiRoute(`${mountPath}${PAGES_BEACON_PATH}`, { absolute: true }),
              ContextUserForLookup: process.env['MJ_PAGES_CONTEXT_USER'],
          });
          app.use(ApiRoute(mountPath), edge.CreateRouter());
          return edge;
      }

      // at shutdown, after the HTTP server stops accepting requests:
      // await edge.WhenIdle();
      ```

      The built-in mount owns `PAGES_MOUNT_PATH` (`/pages`), so mount a retained instance on a path of
      your own (and route your page hostnames to it), or accept that page-view writes in flight at
      termination may be lost.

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
- [ ] Engagement persistence is asynchronous (`engagement.ingest`), so the beacon never waits for the
      event write. It still reads the database to resolve its `MJ: Public Endpoints` row on a resolver
      cache miss (at most every 30 seconds per key per node); size the WorkQueue consumers per region.
- [ ] Every page request reads the database several times (domain, page, version, endpoint row) on the
      request path — there is no resolver cache on the Pages edge. Database distance adds directly to
      page latency, and a database failure answers `500` (not `503`).
- [ ] Endpoint policy changes for the engagement beacon propagate per node within the 30-second
      resolver TTL; page endpoint rows apply on the next request. Neither purges a CDN — plan incident
      response (pausing an endpoint) with both in mind.
- [ ] Key and secret rotation: rotate `MJ_TURNSTILE_SECRET_KEY`, `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`,
      the carryover HMAC secret (`SetCarryoverTokenSecret`, or the `CarryoverSecret` execution option
      when you pass it explicitly) and the RS256 session key in every region
      in one change window. A honeypot or carryover token minted under the old secret fails
      verification after rotation; session tokens live 15 minutes by default, so rotate during low
      traffic or accept a short burst of `session_invalid`.
- [ ] Geography: configure each region's identity resolver to trust that region's CDN egress so
      `CountryCode` is known and `jurisdiction_auto` works.
- [ ] Data residency: engagement and visitor rows land in the primary database. If residency rules
      apply, use `require_opt_in` and keep the database in the required jurisdiction.

**Failure modes:** a region that loses the database fails page requests closed (`500` with
`no-store`; `503` only when the Pages principal cannot be resolved), while the CDN keeps serving any cached invariant pages until their TTL expires; a region
that loses Redis keeps serving with per-pod rate limits; clock skew beyond 5 minutes causes beacon
`OccurredAt` clamping.

---

## 13. Failure modes and fallback behavior

| Failure | Behavior | Why |
|---|---|---|
| `MJ_PAGES_CONTEXT_USER` misspelled or matching only inactive users | Falls back to the active system user, then the lowest-ID active Owner; error logged once | Pages keeps serving, but as a broader principal than intended — verify the effective principal |
| `MJ_PAGES_CONTEXT_USER` unset | Falls back to the active system user, then the lowest-ID active Owner, **with no log line** | An unset setting is treated as "no preference", not a misconfiguration — so the log cannot tell you the edge is running as the system user |
| No Pages principal at all (no matching user, no active system user, no active Owner) | `503` on every page and on every well-formed `POST /pages/_beacon` payload. An error is logged only when the setting was set; with it unset, nothing is logged | Nothing to act as |
| Implicit host (`/pages/` or `/pages/*path`) that matches no serving domain | Domainless pages (`PageDomainID IS NULL`) are served by slug; the root `/pages/` answers `404` | A missing or rewritten `Host` can serve a domainless page rather than fail |
| Engagement beacon endpoint lookup errors | `503 endpoint_lookup_unavailable`, `frame-ancestors 'none'` | Fail closed |
| Pages domain, page, version or endpoint lookup errors | `500` HTML error page with the strict error CSP and `no-store` | Fail closed; the Pages edge does its own lookups rather than going through the guard's resolver |
| Unknown host on `/pages/domain/:hostname` | `404` | Explicit domain must exist and be serving |
| Page not `Published`, or no Published version | `404` | Drafts are never public |
| Split-test engine error | Sticky `mj_stv` arm if present, else control; error logged | The page still renders, without flicker |
| Pinned brand version unresolvable | Neutral default tokens; error logged | Never follow a mutable live kit |
| Brand resolution throws | Neutral default tokens | Rendering is not blocked by branding |
| Malformed nonce (for example from a custom `GenerateNonce`) | `RenderPageDocument` replaces it with a freshly generated nonce, and the edge builds the CSP from the nonce the renderer actually used, so the page still renders with a matching policy. `BuildPageCspHeader` itself throws on an invalid nonce, which only matters if you call it directly | Never emit a weak policy |
| Redis rate limiter unavailable | In-memory fallback, decision marked `Degraded`, re-probe after cooldown | Keep limiting rather than open the gate |
| Turnstile siteverify timeout | `403 turnstile_failed` | Fail closed on write routes |
| Island module fails to load | Island ends in `data-island-state="error"` with `role="alert"` and a **Try again** button | Never a silent blank region |
| Form island with no host handler or no 2xx | `data-form-state="error"` (`no-handler`, `timeout`, `rejected`, `http`, `network`), values kept, **Retry** offered | Never report a submission that was not received |
| Page-view write fails | Logged; the visitor already has the page | Telemetry never blocks rendering |
| Split-test exposure write fails inside `Assign` | The page serves the sticky `mj_stv` arm if present, else control; no new `mj_stv` is set; error logged | The page still renders, but the visitor may not see the arm the assignment row records |
| `DNT` or `Sec-GPC` present on a page request | Analytics off; anonymized `Page View` only. On a split-tested page the visitor is still resolved and assigned unless a consent-aware `VisitorResolver` returns no visitor (§6.3) | Privacy signals win over analytics configuration |
| `Sec-GPC` present on an engagement beacon request | Treated as an opt-out by the consent checks; `DNT` is not read on that route | The beacon implements GPC only |
| Engagement event written with `BaseEntity.Save()` (Pages page view, page beacon, split-test exposure) | `CREATE not allowed for entity MJ: Engagement Events`; logged (Pages) or thrown (exposure) | `AllowCreateAPI: false` — use the ingestion path in §6.5 |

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
- [Browser Extension Guide](./BROWSER_EXTENSION_GUIDE.md) — edge privacy modes and supervised client-side browser interactions
- [Native White-Label Release Guide](./NATIVE_WHITE_LABEL_RELEASE_GUIDE.md) — client version policy and mobile app distribution
- [`packages/MJAPI/CLAUDE.md`](../packages/MJAPI/CLAUDE.md) — `ApiRoute()` conventions for public and webhook routes
