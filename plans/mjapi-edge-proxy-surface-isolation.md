# MJAPI Multi-Instance Edge-Proxy & Surface Isolation Architecture Plan

**Status:** Proposed Architecture Plan (Companion to [#8501](https://github.com/MemberJunction/MJ/pull/8501))  
**Target Branch:** `next`  
**Scope:** Multi-instance deployment topology, edge-to-core trust boundaries, surface isolation, and data-layer containment for Internet-facing MemberJunction deployments.

---

## 1. Executive Summary & Architectural Verdict

### 1.1 Why Token-Only Enforcement Inside a Single MJAPI Is Insufficient
In a default single-instance deployment, an Internet-facing `MJAPI` process serves **all** trust planes simultaneously: internal staff Explorer, AI agents, background workers, authenticated external portals, B2B API-key integrations, inbound third-party webhooks, and anonymous public surfaces (MJ Pages, engagement beacons, web widgets, magic links, guest meetings, and Open App public routes).

Application-layer authentication and role checks separate legitimate callers, **but they do not bound process-level blast radius**. A remote code execution (RCE), server-side request forgery (SSRF), memory exposure, authorization defect, or supply-chain compromise inside an Internet-facing `MJAPI` process inherits the ambient authority of that process: broad read/write database pools (plus schema-modification pools if `CODEGEN_DB_*` is configured), system-user credentials (`MJ_API_KEY`), encryption keys (`MJ_BASE_ENCRYPTION_KEY`), token-signing keys (`MJ_MAGIC_LINK_PRIVATE_KEY`), AI vendor keys, OAuth/webhook secrets, the full in-memory user directory (`UserCache`), and a shared Redis instance carrying serialized query rows and cluster Pub/Sub traffic.

### 1.2 Architectural Verdict

1. **Reject Option B (`MJServer` booting over `GraphQLDataProvider`) as a server boot mode.**
   - `MJServer` is deeply coupled to direct SQL database providers across its server bootstrap, per-request context creation, `UserCache`, isolated providers, single-record entity reads, and public write paths.
   - Running multi-tenant concurrent traffic through `GraphQLDataProvider` reintroduces client-singleton, credential-mutation, and process-global cache-isolation hazards while retaining the full `MJServer` dependency and supply-chain footprint on the Internet tier.
   - **What to salvage:** Retain only Option B's two clean upstream credential patterns — **mTLS-bound scoped service keys** (for anonymous edge requests) and **end-user JWT passthrough** (for authenticated portals) — inside a small, stateless `@memberjunction/core-edge-client` package.

2. **Demote Option A (restricted-DB-login `MJAPI`) to an Optional Transitional Bridge (Phase 1A).**
   - Stock `ProviderBase.GetAllMetadata()` hydrates **24 default metadata categories** (33 dataset items in `metadata/datasets/.datasets.json`) plus `UserCache`, so a stock-bootstrapped restricted database login still operates as a catalog-bearing application process.
   - On PostgreSQL 15+, generated views use `security_invoker = true`, requiring underlying table privileges for the invoking role rather than view-only ownership chaining.
   - Direct database connectivity from an Internet-exposed process leaves primary database connection pools exposed to noisy-neighbor exhaustion, and runtime profile flags alone do not remove unused server packages from the deployed container image.
   - Build the Core Policy Boundary first (Phase 1) rather than making Option A a mandatory intermediate stop.

3. **Adopt Amended Option D — Three-Layer Defense-in-Depth (Recommended Target):**
   - **Layer 1 — Edge Surface & Minimal Artifact Isolation:** Use standard L7 infrastructure (CDN, WAF, Envoy/ALB/Front Door) for host/path routing, nonce-free invariant static HTML delivery, pre-parse payload ceilings, raw webhook/OAuth forwarding, and portal GraphQL/WebSocket routing. Deploy an independently built, minimal Node renderer (`mj-public-edge`) **only** where dynamic SSR or custom cookie/response composition is needed — holding **zero** database, signing, decryption, AI, or webhook secrets and communicating upstream via `@memberjunction/core-edge-client`.
   - **Layer 2 — Core Policy Boundary (Build First in Phase 1):** Isolate external ingress into a dedicated listener/process (`mj-external-api`) classified by mTLS/workload identity; enforce a Core-owned **External Operation & Resource Policy Manifest** governing dynamic `RunView`/`ExecuteRemoteOperation` variables; and introduce **revocable per-redemption session grants** with split signing issuers.
   - **Layer 3 — Data-Layer & Credential Containment:** Converge with workload-tiered least-privilege database pools (`mj_app`, `mj_query`, `mj_infrastructure`, `mj_deployment`), native and mandatory tenant Row-Level Security (RLS), an isolated Credential Authority (`mj-credential-service` with `mj_credentials` + Cloud KMS), and physically/logically separate Redis instances per trust zone.

### 1.3 When *Not* to Split an Edge Tier
If a MemberJunction deployment enables **zero** anonymous or external surfaces and every user is internal staff accessing `MJAPI` strictly behind ZTNA/VPN, introducing an edge rendering tier adds operational complexity for minimal security gain. Execute **Phase 0** operational hardening, **revocable magic-link session grants & issuer separation**, and **Phase 3** (workload-tiered DB pools + mandatory RLS + Credential Authority) directly. The edge split pays for itself as soon as MJ Pages, engagement beacons, web widgets, magic links, guest meetings, inbound webhooks, or Open App external routes are exposed to the Internet.

---

## 2. Target Architecture & Request Flow Diagrams

### 2.1 Three-Layer Defense-in-Depth Topology (Amended Option D)

```mermaid
flowchart TB
    subgraph Internet["Untrusted Internet and External Callers"]
        Public["Public Visitors"]
        Portal["Authenticated External Users and B2B Keys"]
        Providers["Third-Party Webhook and OAuth Providers"]
        Staff["Internal Staff and Admins"]
    end

    subgraph Layer1["Layer 1: Edge Ingress and Minimal Artifacts (Zero Standing Core Secrets)"]
        WAF["CDN and WAF (Host/Path Routing, Pre-Parse Body Caps)"]
        Static["Published Invariant HTML and Assets (Nonce-Free CSP + SRI)"]
        ZTNA["Private Access / ZTNA"]
        Render["Optional mj-public-edge (Minimal SSR + core-edge-client)"]
        EdgeRedis[("Edge Redis (Rate Limits and Public Cache Only)")]
    end

    subgraph Layer2["Layer 2: Private Core Tier (Process and Workload-Identity Isolated)"]
        ExternalAPI["mj-external-api (mTLS Ingress Classification)"]
        Hooks["Isolated Webhook and OAuth Listeners (Raw-Byte Verification)"]
        Policy["Core External Operation and Resource Policy Manifest"]
        CoreAPI["mj-core (Internal Staff MJAPI)"]
        TokenSvc["Token and Revocable Session Grant Service"]
        Workers["mj-worker (Health/Metrics Only, No Interactive Routes)"]
        CoreRedis[("Core Redis (Rows, Pub/Sub, Metadata Snapshots)")]
    end

    subgraph Layer3["Layer 3: Data-Layer and Credential Containment"]
        CredAuth["mj-credential-service (Isolated Credential Authority)"]
        DB[("SQL Server / PostgreSQL (Workload-Tiered Pools + Native/Mandatory RLS)")]
        KMS["Cloud KMS / Key Vault (Non-Exportable Signing and Master Keys)"]
    end

    Public --> WAF
    Portal --> WAF
    Providers --> WAF
    Staff --> ZTNA

    WAF --> Static
    WAF --> Render
    WAF --> ExternalAPI
    WAF --> Hooks

    Render -- "mTLS + Scoped Edge Key" --> ExternalAPI
    Render --> EdgeRedis

    ExternalAPI --> Policy
    ZTNA --> CoreAPI
    Hooks --> Workers

    Policy --> CoreAPI
    Policy --> TokenSvc
    CoreAPI --> TokenSvc
    CoreAPI --> CoreRedis
    Workers --> CoreRedis
    CoreAPI --> DB
    Workers --> DB
    CoreAPI --> CredAuth
    Workers --> CredAuth
    CredAuth --> DB
    CredAuth --> KMS
    TokenSvc --> KMS
```

### 2.2 Surface Request & Identity Flows

```mermaid
sequenceDiagram
    autonumber
    participant Visitor as Public Visitor
    participant PortalUser as External Portal User
    participant Staff as Internal Staff
    participant WAF as CDN / WAF / L7 Proxy
    participant Render as mj-public-edge (Minimal Node)
    participant ExtAPI as mj-external-api (Core Policy Boundary)
    participant CoreDB as mj-core + Tiered DB / KMS / CA

    Note over Visitor,CoreDB: Flow 1 - Personalized MJ Page SSR (mTLS + Scoped Service Key + Raw Visitor Secrets)
    Visitor->>WAF: GET /pages/promo (Cookie mj_vk, challenge token)
    WAF->>Render: Forward (route allowlist, body cap, rate check)
    Render->>ExtAPI: POST Pages.ResolveRequest (mTLS + scoped mj_sk + raw mj_vk)
    ExtAPI->>ExtAPI: Verify mTLS channel + Policy Manifest + raw visitor secret
    ExtAPI->>CoreDB: Resolve page, split-test, honeypot token (mj_app + RLS)
    CoreDB-->>ExtAPI: Sanitized PageSpec + brand tokens + honeypot
    ExtAPI-->>Render: Structured JSON payload (zero DB or signing secrets)
    Render-->>Visitor: HTML + fresh per-response CSP nonce (Cache-Control: private, no-store)

    Note over PortalUser,CoreDB: Flow 2 - Authenticated External Portal (End-User JWT Passthrough via Standard L7)
    PortalUser->>WAF: POST /graphql (External Audience JWT + DPoP + Published Op ID + Variables)
    WAF->>ExtAPI: L7 Forward (no custom Node hop, pre-parse body cap)
    ExtAPI->>ExtAPI: Verify JWT + Revocable Session Grant + Channel Ceiling (no staff/System)
    ExtAPI->>ExtAPI: Enforce Policy Manifest (Entity, Typed Filters, Fields intersect FLS, Budgets)
    ExtAPI->>CoreDB: Execute bounded query (Tenant RLS stamped per transaction)
    CoreDB-->>ExtAPI: Projected rows
    ExtAPI-->>PortalUser: JSON response (zero shared edge user cache)

    Note over Staff,CoreDB: Flow 3 - Internal Staff Explorer (Zero Edge Traversal via ZTNA)
    Staff->>CoreDB: ZTNA Private Ingress (Staff Audience JWT -> Full Core Schema + Tiered Pools + CA RPC)
    CoreDB-->>Staff: Authorized Internal Response (never traverses public WAF or edge)
```

---

## 3. Architectural Comparison Matrix

### 3.1 Topology Options Compared

| Criterion | Baseline (Single MJAPI) | Option A (Restricted-DB MJAPI) | Option B1 (`MJServer` + `GraphQLDataProvider` + Scoped Key) | Option B2 (`MJServer` + `GraphQLDataProvider` + OBO User JWT) | Option C (Thin Edge Gateway / L7 + Minimal Renderer) | **Amended Option D (L7/Minimal Edge + Core Policy Boundary + Layer 3)** |
|---|---|---|---|---|---|---|
| **Verdict** | **Reject** for Internet-exposed public/external surfaces | **Optional Transitional Bridge** (Phase 1A, anonymous-only) | **Reject as `MJServer` boot mode**; salvage mTLS-bound scoped-key client pattern | **Reject as `MJServer` boot mode**; salvage OBO JWT passthrough pattern | **Adopt selectively** (standard L7 where possible; minimal Node only for SSR) | **Recommended Target Architecture** |
| **Standing DB credential on Internet tier** | Broad RW (+ `db_owner` if `CODEGEN_DB_*` set) | Narrow `mj_public_edge` (still requires 24-category metadata + PG table grants) | None | None | None | **None** |
| **Direct DB network path from Internet tier** | Yes | Yes (pool-exhaustion & noisy-neighbor risk) | No | No | No | **No** |
| **Standing `MJ_API_KEY`, Encryption, AI, OAuth, Webhook secrets on Edge** | Yes (all) | Stripped (must fail-closed at boot) | Stripped | Stripped | None | **None** |
| **Token-signing keys on Edge** | `MJ_MAGIC_LINK_PRIVATE_KEY` | Guest-only key (behind Core issuer ceiling) | None | None | None | **None** (Core/KMS Token Service only) |
| **Shares Core Redis** | Yes (rows + unsigned pub/sub) | **Must be separate** | **Must be separate** | **Must be separate** | Separate counters/cache only | **Strictly separate per trust zone** |
| **Code & supply-chain footprint on Internet** | Largest (full `MJServer`, generated resolvers, extensions, AI/Actions/Templates) | Large (full `MJAPI` image unless separately built; runtime-stripped only) | Largest (full `MJServer` + `GraphQLDataProvider`) | Largest | Smallest (separate minimal artifact / standard L7) | **Smallest** (separate minimal artifacts per tier) |
| **Core authorization boundary** | Full Core schema reachable | DB grants + RLS (bounded, catalog-bearing) | Core API ∩ key scopes ∩ service-user perms | Everything external users can reach | Allowlisted ops | **Core-enforced External Operation & Resource Policy Manifest + channel ceiling** |
| **Confused-deputy risk** | N/A (monolith) | Low | High if edge asserts identities or challenges | Medium (token replay, header injection) | Low–Medium | **Low** (raw secrets forwarded; Core verifies; workload identity binds channel) |
| **Added request overhead** | 0 | ≈ 0 | High on multi-call SSR/N+1; extra GraphQL hop | High + per-principal identity resolution | 1 coarse op hop (often faster overall via CDN) | **1 coarse hop for SSR; L7 passthrough for portals/webhooks; CDN for invariant HTML** |
| **Anonymous public surfaces** | Unacceptable | Viable (high grant & bootstrap maintenance) | Poor fit | N/A | Strong | **Best** |
| **Authenticated external portals** | Unacceptable | Dead end (broad data footprint forces broad DB grants) | Dead end | Viable only with Core channel ceiling | Good | **Best** |
| **Estimated engineering effort** | — | 6–12 eng-wk (optional bounded pilot) | 20–30+ eng-wk + permanent drift | 20–30+ eng-wk + permanent drift | 10–16 eng-wk | **40–75+ eng-wk** across Phases 0–3 |

### 3.2 Three-Layer Containment Responsibilities

| Defense Layer | Threats Contained | Residual Risk Handled Elsewhere |
|---|---|---|
| **Layer 1: Edge Surface & Minimal Artifact Isolation** | Process compromise, SSRF, memory exposure, and supply-chain compromise in Internet-facing parsers/renderers; static-asset and volumetric traffic bursts | Abuse of operations Core explicitly exposes to external channels; visitor-facing response tampering on a compromised renderer (mitigated via immutable short-lived instances, CDN static HTML, and SRI) |
| **Layer 2: Core Policy Boundary & Session Grants** | Confused deputies, unauthorized session minting or unrevoked sessions, arbitrary dynamic variable queries (`RunView`/`ExecuteRemoteOperation`), cross-channel privilege escalation | Defects inside published external operations; compromise of Core itself |
| **Layer 3: Tiered DB Pools, Mandatory RLS & Credential Authority** | Core process compromise or SQL-layer defects: blocks DDL, blocks plaintext integration credential extraction, enforces cross-tenant isolation at the database engine | Authorized-principal business-logic abuse (requires entity permissions, FLS, and IAM controls) |

---

## 4. Feasibility Findings: Why Option B Is Rejected & Option A Is Optional

### 4.1 Why `MJServer` Over `GraphQLDataProvider` (Option B) Is Not Viable as a Boot Mode

Although `GraphQLDataProvider`, `SQLServerDataProvider`, and `PostgreSQLDataProvider` share MJCore's provider interfaces, `MJServer` is coupled directly to SQL-backed database providers across more than 50 server source files:

- **Bootstrap & Connection Pools:** `packages/MJServer/src/index.ts` and `packages/MJServer/src/types.ts` initialize direct SQL Server or PostgreSQL pools with no `ProviderType.Network` boot path.
- **Per-Request Data Providers & Isolated Providers:** `packages/MJServer/src/context.ts` constructs engine-specific SQL/PG providers per request, and `packages/MJServer/src/isolatedProvider.ts` casts directly to `DatabaseProviderBase.CreateIndependentInstance()` (used by MJ Pages, Engagement Beacons, Magic Links, and Server Extensions).
- **Authentication Directory (`UserCache`):** `packages/GenericDatabaseProvider/src/UserCache.ts` loads `vwUsers` and `vwUserRoles` via direct `ExecuteSQL` and is referenced broadly across `MJServer`.
- **Direct SQL Reads & Public Writes:** `packages/MJServer/src/resolvers/EntityResolver.ts` builds parameterized SQL directly for single-record reads, while public write paths in `packages/MJServer/src/pages/pagesData.ts`, `packages/MJServer/src/visitors/CoreVisitorService.ts`, `packages/MJServer/src/visitors/EngagementEventService.ts`, and `packages/MJServer/src/auth/magicLink/MagicLinkService.ts` rely on direct SQL or stored procedures.
- **Multi-User `GraphQLDataProvider` Semantics:**
  - `contextUser` is evaluated locally in `packages/GraphQLDataProvider/src/graphQLDataProvider.ts` and is not transmitted on the wire for per-call delegation; `CreateNewGraphQLClient` binds one credential per client, and `SetDynamicHeader`/`RefreshToken` mutate shared client config state unless isolated per request.
  - `ProviderBase.clientCacheFingerprint` (`packages/MJCore/src/generic/providerBase.ts`) fingerprints client-visible RLS/FLS and query semantics, not server-only `TenantContext`, `APIKeyActingContext`, `APIKeyRowFilters`, or `PostRunView` hooks — making shared client caching unsafe on a multi-user edge.
  - Metadata shell adoption returns an empty `CurrentUser` on the adopted shell unless explicitly hydrated per principal, and `BaseEngineRegistry` (`packages/MJCore/src/generic/baseEngine.ts`) keys engines by connection + class rather than principal identity.
  - `GraphQLSystemUserClient` (`packages/GraphQLDataProvider/src/graphQLSystemUserClient.ts`) transmits superuser `x-mj-api-key` and must never be deployed to an edge tier.

> **Performance Note:** MJ supports columnar wire formats and serialized row payloads for `RunView` (`packages/MJServer/src/generic/RunViewResolver.ts`, `packages/GraphQLDataProvider/src/graphQLDataProvider.ts`), so exact per-hop serialization costs should be measured via the benchmark suite in Section 7.2 rather than extrapolated from naive per-field resolution counts. Structurally, however, collapsing multi-step SSR (domain, page, version, visitor, split-test, exposure, brand) into a single coarse Core operation — paired with CDN caching for invariant HTML and L7 passthrough for portals — avoids N+1 upstream round trips altogether.

**What to Salvage (`@memberjunction/core-edge-client`):**
Extract only the clean upstream client semantics into a tiny, stateless package:
- **Include:** Typed operation contracts, immutable per-call credential binding (mTLS-bound scoped `mj_sk_*` for anonymous flows; end-user JWT passthrough for portals), mTLS/workload-identity transport (`undici`), deadlines/cancellation, response-size caps, and structured error/trace propagation.
- **Exclude:** `IMetadataProvider`, global `Metadata.Provider` registration, entity catalog hydration, general `RunView`/SQL builders, `BaseEngine` singletons, and privileged credential fallbacks.

### 4.2 Why Restricted-DB `MJAPI` (Option A) Is an Optional Bridge Only
1. **Metadata Bootstrap Breadth:** `ProviderBase.GetAllMetadata()` (`packages/MJCore/src/generic/providerBase.ts`) and `GenericDatabaseProvider` hydrate 33 dataset items (24 default metadata categories in `metadata/datasets/.datasets.json`) covering entities, fields, permissions, RLS filters, roles, authorizations, and applications, plus `UserCache` (`vwUsers`/`vwUserRoles`). Without a custom subset bootstrap, a restricted DB login still runs a catalog-bearing application process.
2. **SQL Server vs. PostgreSQL Grant Asymmetry:** SQL Server supports view/stored-procedure ownership chaining (`packages/CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenProvider.ts`). On PostgreSQL 15+, CodeGen emits `security_invoker = true` views (`packages/CodeGenLib/src/Database/providers/postgresql/PostgreSQLCodeGenProvider.ts`), which evaluate table privileges as the invoking role — requiring underlying table `SELECT` grants paired with carefully audited PostgreSQL privileges and native RLS policies.
3. **Database Connection Pool Contention:** SQL Server pools default to 50 connections/replica (`packages/MJServer/src/orm.ts`) and PostgreSQL spans up to 120 connections/replica across its four pools (`packages/MJServer/src/postgresqlPoolSettings.ts`). Narrow SQL permissions do not prevent an Internet traffic burst from consuming primary DB connection slots or CPU.
4. **Runtime Flags vs. Container Supply Chain:** Running a profile flag on `docker/MJAPI/Dockerfile` still ships AI, Actions, CodeGen, template engines, and extension loaders in `packages/MJServer/package.json` on disk.

---

## 5. Surface-by-Surface Routing & Isolation Matrix

| # | Surface | Target Ingress & Runtime | Core / Data Boundary | Caching & Session Policy |
|---|---|---|---|---|
| **1** | **Static / Invariant Public MJ Pages** `/pages/*` | **CDN / Object Storage** directly behind WAF (zero Node origin execution on cache hit) | Core publishes pre-rendered, **nonce-free** HTML + immutable versioned assets with SRI; publishes signed invalidation events on publish/supersede/unpublish | Full CDN HTML caching with content-hash CSP + explicit purge + fallback TTL |
| **2** | **Personalized SSR MJ Pages** `/pages/*` | **WAF / L7** → **`mj-public-edge`** (minimal Node renderer using `public-pages-core` + `core-edge-client`) | Single coarse Core operation `Pages.ResolveRequest` over mTLS + scoped zero-role edge key; raw visitor cookies (`mj_vk`) and challenge tokens forwarded for Core verification; split-test, exposure, and honeypot minted on Core | Strictly `Cache-Control: private, no-store` with fresh per-response CSP nonce |
| **3** | **Public Forms & Public Booking** `/f/:slug`, `/book/*` | **CDN static host** (or `mj-public-edge` if SSR required) → **`mj-external-api`** | Declarative published Core operations (`Forms.ResolveRespondentPage`, `Forms.SaveResponse`, `Booking.GetAvailability`, `Booking.Hold`, `Booking.Confirm`) with Core-verified challenges and idempotency keys | Versioned form schemas & availability short TTL (5–30 s); submissions/holds/confirms never cached |
| **4** | **Engagement Beacons & Visitor Privacy** `/engagement/*`, `/pages/_beacon` | **WAF / L7** → dedicated bounded ingestion listener (raw `mj_vid` forwarded) | Dedicated `WorkQueue` REST topic (`AllowExternalPublish` + `workqueue:publish`) or `Engagement.IngestBatch` under a dedicated least-privilege principal; `/consent` and `/forget` require a visitor-held secret verified on Core | Never cached |
| **5** | **Web Widgets & Realtime Voice / SDP** `/widget/*` | **CDN** for widget static assets; **L7 direct forward** to trusted session/SDP service | Split guest issuer in Token Service; SDP and media coordination stay on Core; replace unrestricted System elevation in `widgetGuestElevation.ts` with a dedicated budgeted widget capability preserving `ElevatedFrom` provenance | Static assets immutable; session and SDP responses never cached |
| **6** | **Magic Links, Guest Shares & Guest Meetings** `/magic-link/*`, guest GraphQL ops | **CDN** for `/magic-link/jwks.json`; **L7 direct forward** for `/magic-link/redeem` and allowlisted guest-meeting ops with **16–64 KB pre-parse body cap** | Core invite consumption atomically creates a **revocable per-redemption session grant**; split issuers per token class | JWKS cached 5–15 min with overlapping key rotation; redemption and operations never cached |
| **7** | **Inbound Webhooks & OAuth Callbacks** `/comms/*`, `/esignature/webhook/*`, `/livekit/webhook`, `/oauth/*callback`, messaging/payment hooks | **Standard L7** (strict body caps, provider IP allowlists where applicable) forwarding raw bytes to **Isolated Webhook & OAuth Listeners** (telephony media over L4) | Verify provider HMAC/JWT signatures on **raw request bytes before JSON parsing**, then enqueue to durable `WorkQueue` with explicit least-privilege run-as principals | Never cached (`no-store`) |
| **8** | **Authenticated External Portals & WebSockets** (Members, Customers, B2B `mj_sk_*`) | **Standard L7** forwarding directly to **`mj-external-api`** (separate process & workload identity from staff Core) | End-user JWT (separate external IdP audience + DPoP) or scoped B2B `mj_sk_*` passthrough; enforced by **External Operation & Resource Policy Manifest** + channel ceiling; dedicated transport policies per WebSocket type | Zero shared edge user cache; browser cache + CDN public reference data only |
| **9** | **Internal Staff Explorer, AI Agents & Workers** | **ZTNA / Private Access** → **`mj-core`**; background/agent workloads on **`mj-worker`** (health/metrics only, no interactive routes) | Full schema on private staff ingress only; Layer 3 workload-tiered DB pools + mandatory tenant RLS; integration secrets accessed exclusively through `mj-credential-service` | Client cache + isolated Core Redis |

---

## 6. Key Architectural Invariants & Engineering Pre-Requisites

### 6.1 Separate Minimal Production Artifacts vs. Runtime Profile Flags
Runtime profile flags (`MJAPI_PROFILE`) are useful as a **defense-in-depth guard**, but production deployments MUST build and ship **separate minimal artifacts** with verified dependency closures, SBOMs, and fail-closed startup secret validation (refusing boot if a prohibited environment variable is present or if database login grants exceed profile bounds):

1. **`mj-public-edge`** — Minimal Node SSR renderer (`public-pages-core` + `@memberjunction/core-edge-client`; excludes `MJServer`, AI, Actions, CodeGen, template engines, and dynamic Open App loaders).
2. **`mj-external-api`** — Process- and workload-identity-isolated external operations listener enforcing the Core Policy Boundary.
3. **`mj-core`** — Internal staff API reachable strictly via ZTNA/private ingress.
4. **`mj-worker`** — Background job, queue, and agent execution runtime exposing health/metrics endpoints only.
5. **`mj-credential-service`** — Layer 3 isolated Credential Authority exposing scoped mTLS operations (`UseCredential`) without returning plaintext secrets to callers.

#### Secret & Environment Isolation Matrix
*Legend:* `Allow` = Permitted · `Forbid` = Startup must fail closed if present · `Scoped` = Explicitly gated and least-privilege

| Secret / Configuration | `mj-public-edge` | `mj-external-api` | `mj-core` | `mj-worker` | Token Service | Credential Authority |
|---|---|---|---|---|---|---|
| Primary RW DB pool (`DB_*` / `PG_*`) | `Forbid` *(Opt. 1A: `mj_public_edge` only)* | `Allow` (`mj_app`) | `Allow` (`mj_app`) | `Allow` (`mj_app` / `mj_infrastructure`) | Via TS pool | `Allow` (`mj_credentials` only) |
| Read-only DB pool (`DB_READ_ONLY_*`) | `Forbid` | `Allow` (`mj_query`) | `Allow` (`mj_query`) | `Allow` | `Forbid` | `Forbid` |
| `CODEGEN_DB_*` / RSU DDL credentials | `Forbid` | `Forbid` | `Scoped` (only if RSU explicitly enabled) | `Forbid` | `Forbid` | `Forbid` |
| `MJ_API_KEY` (System superuser) | `Forbid` | `Forbid` | `Scoped` (internal verify-only; migrate to workload identity) | `Scoped` | `Forbid` | `Forbid` |
| `MJ_BASE_ENCRYPTION_KEY` / KMS Decrypt | `Forbid` | `Forbid` | `Scoped` (field decrypt only) | `Scoped` | `Forbid` | `Allow` (KMS-backed) |
| `AI_VENDOR_API_KEY__*` | `Forbid` | `Forbid` *(dispatch via Core/Worker)* | `Allow` *(or AI egress proxy)* | `Allow` | `Forbid` | `Forbid` |
| `MJ_MAGIC_LINK_PRIVATE_KEY` (Named) | `Forbid` | `Forbid` | `Forbid` | `Forbid` | `Allow` (KMS non-exportable) | `Forbid` |
| Split Guest-Issuer Signing Key | `Forbid` *(public JWKS only)* | `Forbid` | `Forbid` | `Forbid` | `Allow` (KMS non-exportable) | `Forbid` |
| Challenge & Honeypot Secrets (`MJ_TURNSTILE_SECRET_KEY`, etc.) | `Forbid` *(public site key only)* | `Allow` (verified on Core) | `Allow` | `Forbid` | `Forbid` | `Forbid` |
| Webhook & OAuth Client Secrets | `Forbid` | `Forbid` *(isolated Webhook/OAuth listener)* | `Allow` | `Allow` (webhook workers) | `Forbid` | `Scoped` (OAuth token vault) |
| `REDIS_URL` (Core Redis) | `Forbid` | `Allow` *(isolated from Edge Redis)* | `Allow` | `Allow` | `Allow` (revocation channel) | `Forbid` |
| `EDGE_REDIS_URL` (Edge Redis) | `Allow` *(rate limits & public cache only)* | `Forbid` | `Forbid` | `Forbid` | `Forbid` | `Forbid` |
| Scoped Edge `mj_sk_*` (mTLS-bound, zero-role) | `Allow` | Verifies | — | — | — | — |
| Distinct Workload Identity / mTLS Cert | `Allow` | `Allow` | `Allow` | `Allow` | `Allow` | `Allow` |

#### Network Egress Boundaries

| Tier | Permitted Egress | Denied |
|---|---|---|
| **`mj-public-edge`** | `mj-external-api` (443/mTLS), `EDGE_REDIS_URL`, DNS, optional CDN purge API | Primary DB, Core Redis, Cloud IMDS (or role-less identity), general Internet |
| **`mj-external-api`** | DB (`mj_app`/`mj_query`), Core Redis, Token Service, IdP JWKS, challenge verification APIs | Arbitrary Internet egress, KMS decryption keys, `mj_credentials` |
| **Webhook / OAuth Listeners** | Durable `WorkQueue`, Token Service, provider JWKS/OAuth endpoints | General DB admin, AI vendors, staff APIs |
| **`mj-core` & `mj-worker`** | Tiered DB pools, Core Redis, Credential Authority, scoped KMS, allowlisted AI/integration egress proxy | Unlisted Internet destinations |
| **`mj-credential-service`** | KMS, `mj_credentials` DB scope, allowlisted target integration endpoints | Everything else |

### 6.2 Core External Operation & Resource Policy Manifest
Persisted GraphQL document hashes lock only the query AST, **not GraphQL variables**. In MemberJunction, `RunView` and `RunViews` (`packages/MJServer/src/generic/RunViewResolver.ts`) accept `EntityName`, `ExtraFilter`, `OrderBy`, `Fields`, and `Aggregates` in variables, and `ExecuteRemoteOperation` accepts `operationKey` and `inputJSON` in variables while `BaseRemotableOperation` (`packages/MJCore/src/generic/baseRemotableOperation.ts`) defaults to permissive authorization and server-write authority unless overridden.

Therefore, `mj-external-api` MUST evaluate a Core-owned **External Operation & Resource Policy Manifest** after decoding and before execution:
- **Affirmative Operation Publication:** Every external REST, GraphQL, or Remote Operation MUST be explicitly published with a versioned operation ID and pinned contract revision. Never expose the full Remote Operations registry through a single generic persisted document.
- **Ingress-Derived Principal & Audience Binding:** Permitted application, IdP audience, and principal class are derived exclusively from the trusted listener + mTLS/workload identity (never from caller-supplied headers).
- **Entity, View & Tenant Enforcement:** Allowlisted entity IDs and alternate base view revisions; tenant derived strictly from verified identity and membership (`packages/MJServer/src/multiTenancy/index.ts`).
- **Structured Input & Output Constraints:**
  - Structured, typed filter predicates using allowlisted fields and operators (disallowing arbitrary raw SQL filter strings from external callers).
  - Allowlisted sort fields and explicit output field projections intersected with Field-Level Security (FLS).
  - Hard ceilings on batch size, `MaxRows`, response byte length, and execution timeout.
  - Explicit write entities, permitted field transitions, and idempotency semantics.

### 6.3 The 12 Mandatory Request & Anti-Confused-Deputy Invariants
1. **Single Trusted Ingress Channel:** Classify ingress strictly by listener + mTLS/workload identity; strip any caller-supplied internal routing or identity headers at the boundary.
2. **Channel Principal & Audience Ceiling:** External channels unconditionally reject `x-mj-api-key`, `@RequireSystemUser`, impersonation, and privileged staff roles (`HARD_FORBIDDEN_ROLE_NAMES` in `packages/MJServer/src/publicEdge/PublicSessionTokenService.ts`). Staff tokens use a separate IdP audience and never traverse external ingress.
3. **Workload-Bound Service Keys:** Anonymous edge `mj_sk_*` keys are accepted *only* over the mTLS-authenticated edge channel, belong to a zero-role Edge Service principal, and never carry wildcard or `full_access` scopes.
4. **Forward Raw Secrets, Never Edge Assertions:** Forward raw visitor cookies (`mj_vk`/`mj_vid`), challenge tokens (e.g., Turnstile), DPoP proofs, and raw webhook bodies directly to Core/Webhook Ingress for verification.
5. **Append-Mostly, Budgeted Anonymous Operations:** Destructive or privacy-sensitive visitor operations (`/forget`, consent changes) require a visitor-held secret verified on Core.
6. **Core-Only Capability Elevation:** Nothing on the edge ever produces `isSystemUser`; widget dispatch retains `ElevatedFrom` provenance and transitions to a dedicated budgeted capability rather than unrestricted system elevation.
7. **Sender-Constrained External Tokens:** Extend existing RFC 7800 `cnf.jkt` DPoP binding (`packages/MJServer/src/auth/magicLink/types.ts`) from widget refresh flows to external portal sessions.
8. **Fail Closed:** Missing authoritative identity, session grant, tenant membership, or manifest entry rejects the request.
9. **Per-Item & Per-Event Authorization:** Every resolved entity, batch element, and subscription delivery is independently authorized.
10. **Explicit Cache Classification:** Every public response emits an explicit cache contract (Section 6.5).
11. **Telemetry & Health Endpoint Hygiene:** Disable `MJ_LOG_GRAPHQL_VARIABLES` on Internet-facing tiers; expose only `/healthcheck/live` publicly (keeping detailed diagnostics in `packages/MJServer/src/coreRoutes.ts` private).
12. **Independent Data-Layer Containment:** Every physical DB pool enforces a narrow maximum privilege ceiling even in the absence of application session context.

### 6.4 Revocable Per-Redemption Session Grants & Split Signing Issuers
Because single-use (and final multi-use) magic-link invites transition to `Status = 'Consumed'` upon redemption (`packages/MJServer/src/auth/magicLink/magicLinkCore.ts`), session validation cannot simply check for an `Active` invite row. Implement a dedicated **revocable per-redemption session grant** lifecycle:

- **Atomic Grant Creation:** Atomically persist a per-redemption session grant record (`GrantID`, `InviteID`, `UserID`, `Issuer`, `Audience`, `ApplicationID`, `TenantID`, `ApprovedRoles/Resources`, `IssuedAt`, `ExpiresAt`, `RevokedAt`, `AuthzRevision`) in the same transaction as invite consumption. Sign and return the session JWT only after the grant commits.
- **Cold & Warm `AuthCache` Enforcement:** Validate the session grant on **both** cold and warm `AuthCache` paths (`packages/MJServer/src/cache.ts`, `packages/MJServer/src/context.ts`). Cache cryptographic JWT signature checks separately from grant authorization state; bound grant-cache TTL by the maximum acceptable revocation window (never the full JWT TTL), coalesce concurrent lookups, and broadcast active invalidation across replicas (including terminating live WebSockets).
- **Effective Authority Intersection:** Evaluate effective authority as the intersection of `Grant Authority` ∩ `Current User Eligibility` ∩ `Current Role/Resource Authz` ∩ `Application Policy` ∩ `Channel Ceiling`, checking protected accounts by account type and effective privileges rather than role names alone.
- **Split Signing Issuers & Non-Exportable Keys:** Use mutually exclusive issuers, audiences, and signing keys for named invitations, widget guests, meeting guests, and public app sessions (RFC 8725 §3.12). Replace raw `MagicLinkKeyManager` exports in `packages/MJServer/src/index.ts` with a narrow `MintScopedGuestSession` service, and back signing keys with Cloud KMS / Key Vault non-exportable keys.

### 6.5 Nonce-Free CDN HTML Caching vs. Personalized SSR Nonces
Currently, `packages/MJServer/src/pages/PagesEdgeRouter.ts` emits a per-render CSP nonce even on `public, max-age=...` responses, which causes nonce reuse across CDN cache hits (as noted in `guides/PUBLIC_FACING_ARCHITECTURE_GUIDE.md`).

- **Published Invariant HTML (CDN-Cached):** Generate **nonce-free** HTML using content-hash CSP (`'sha256-...'`) and immutable versioned external assets with Subresource Integrity (SRI); cache full HTML and CSP headers at the CDN.
- **Personalized SSR (`mj-public-edge`):** Generate a fresh per-response cryptographic nonce and emit strictly `Cache-Control: private, no-store`.
- **Cross-Zone Public Cache Invalidation:** Because Core Redis and Edge Redis are strictly separated, Core publishes a narrow, signed/authenticated public-content invalidation event (`ContentID`, `Tenant/Domain`, `Revision`, `Action: publish | supersede | unpublish`) to trigger explicit CDN and edge purges, backed by short fallback TTLs and revision checks on refill.

### 6.6 Separate Redis Instances per Trust Zone
Core's Redis instance stores serialized `RunView` row payloads (`packages/RedisProvider/src/RedisLocalStorageProvider.ts`), publishes row payloads on `RunViewCache` events (`packages/MJServer/src/sharedCache.ts`), carries cluster Pub/Sub (`packages/MJServer/src/generic/RedisClusterPubSubEngine.ts`), serves metadata snapshots (`packages/MJCore/src/generic/providerBase.ts`), and stores OAuth state nonces and Yjs room relay state (`packages/MJServer/src/collaboration/YjsRoomRelay.ts`).

Because Redis database numbers do **not** isolate Pub/Sub channels and key prefixes do not isolate direct Redis clients:
- **Mandatory Rule:** Deploy physically or logically separate Redis instances per trust zone (`EDGE_REDIS_URL` for rate-limit counters and public caches only; `REDIS_URL` strictly private to the Core tier).
- **Layer 3 Hardening:** Add authenticated envelopes for Core cluster Pub/Sub and cryptographic integrity digests for metadata snapshots adopted from Core Redis.

### 6.7 Core Runtime & Transport Engineering Requirements
In addition to topology separation, implement the following runtime controls across `packages/MJServer`:
1. **Suppress Interactive Listeners in Worker Mode:** Resolve `MJ_SERVER_ROLE` before mounting Express routes, Apollo Server, or WebSocket listeners in `packages/MJServer/src/index.ts`, and wire `ShouldServeInteractiveTraffic` (`packages/MJServer/src/serverRoleConfigUnits.ts`) so `MJ_SERVER_ROLE=worker` exposes health and metrics endpoints only.
2. **Bound Anonymous GraphQL Pre-Parse Payload Ceilings:** Enforce a **16–64 KB** raw HTTP body ceiling on anonymous `POST /graphql` paths at the WAF/L7 boundary *and* before Express JSON body parsing (`packages/MJServer/src/context.ts`), complementing the AST/token bounds in `packages/MJServer/src/auth/publicGuestMeetingGate.ts`.
3. **Configure GraphQL Query Depth, Alias & Complexity Limits:** Add depth, alias, and complexity validation plugins to Apollo Server (`packages/MJServer/src/apolloServer/index.ts`), with stricter budgets on `mj-external-api`.
4. **Wire Distributed Rate Limiting:** Wire `RedisPublicRateLimiter` (`packages/MJServer/src/publicEdge/RedisPublicRateLimiter.ts`) into `PublicEdgeGuard` (`packages/MJServer/src/publicEdge/PublicEdgeGuard.ts`) and `PagesEdgeRouter` whenever `EDGE_REDIS_URL` is configured, preventing per-replica multiplier drift.
5. **Require Explicit Non-Fallback Service Principals:** Eliminate implicit fallback to System or active Owner principals when `MJ_PAGES_CONTEXT_USER` (`packages/MJServer/src/auth/principals.ts`) or Open App service principals are unconfigured; migrate `EngagementBeaconRouter` (`packages/MJServer/src/index.ts`) off `getSystemUser()` onto a dedicated least-privilege ingestion principal (matching the fail-closed pattern in `packages/TelephonyAdapters/src/telephony/runAsIdentity.ts`).
6. **Enforce Uniform API-Key Scope Verification:** Ensure `packages/MJServer/src/resolvers/EntityResolver.ts` enforces `AssertAPIKeyScopeForRequest` consistently with `RunViewResolver`, and remove wildcard/unrestricted scope exemptions on external channels (`packages/MJServer/src/auth/APIKeyRequestScope.ts`).
7. **Scope Extension Host Context & Proxy Trust:** Narrow the host context handed to `BaseServerExtension` (`packages/ServerExtensionsCore/src/ServerExtensionLoader.ts`) so extensions receive scoped capabilities rather than raw Express `app` and `GetSystemUser` handles; configure Express `trust proxy` explicitly (`packages/MJServer/src/middleware/BaseServerMiddleware.ts`) to match the verified L7 hop count.
8. **Separate WebSocket Transport Policies:** Define distinct upgrade, auth, budget, and backpressure policies for **GraphQL Subscriptions**, **Yjs Collaboration**, **Telephony Media**, and **LiveKit** rather than one generic proxy rule. Building on `packages/MJServer/src/graphqlWebSocketServer.ts`, enforce upgrade Origin/Host/subprotocol validation, short `connection_init` deadlines, manifest + variable authorization per subscription, continuous authorization on event delivery, cross-replica revocation closure, connection/message/buffer caps, slow-consumer backpressure, and graceful drain with jittered reconnects.
9. **Align Documentation with Implementation:** Reconcile `guides/PUBLIC_FACING_ARCHITECTURE_GUIDE.md` with the engagement write path in `packages/MJServer/src/pages/pagesData.ts` as engagement writes migrate to the dedicated ingestion boundary.

### 6.8 Capability-First Open App Publication Model
To avoid forcing every Open App into a disruptive two-package repository split — while strictly honoring `packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md` (additive schema changes only within a published major version) — separate **capabilities first** across three tiers:

1. **Pattern 1 — Declarative Public Feature (Default):** The Open App declares public routes, static assets, and versioned Core external operations via an `ExternalOperationManifest` — requiring **no custom edge server code**.
2. **Pattern 2 — Rendered Public Feature:** The Open App adds an optional pure presentation module rendered inside `mj-public-edge`; all data reads, identity checks, and writes remain Core policy operations.
3. **Pattern 3 — Specialized Edge Integration:** Reserved strictly for unusual protocol or media workloads needing an independently deployed edge adapter backed by Core policy operations.

Platform SDK deliverables: versioned `ExternalOperationManifest` schema, generated typed edge clients (`@memberjunction/core-edge-client`), install-time compatibility checks, local dev proxy, and atomic rollout/rollback across route and operation revisions.

### 6.9 Reference Cloud & Network Topologies

| Environment | Key Network & Identity Controls | Cloud-Specific Constraints to Honor |
|---|---|---|
| **Docker Compose (Dev / Reference)** | Separate Docker networks: `public`, `edge_net` (`internal: true`), `edge_core` (`internal: true`), `edge_cache` (`internal: true`), `staff` (`internal: true`), `data` (`internal: true`). | Multi-homed Core containers attached to multiple internal networks MUST bind separate listeners per interface/port and authenticate service-to-service calls via mTLS/workload identity rather than source IP alone. |
| **Azure Container Apps (ACA)** | Two separate ACA environments (`env-edge` fronted by Azure Front Door Premium + WAF via Private Link; `env-core` VNet-integrated); Azure SQL on Private Endpoint with Entra Managed Identities mapped to Layer 3 pools; **two separate Azure Cache for Redis instances**; Key Vault `sign` granted only to Core/Token Service; staff via Entra Private Access. | ACA application-level `internal` ingress is intra-environment only — cross-environment calls from `env-edge` to `env-core` require Private DNS + NSG port-443 restriction + client-cert/Entra workload token verification. Disable Front Door caching on WebSocket routes and enforce subscription limits at `mj-external-api`. |
| **Kubernetes** | Separate namespaces (`mj-edge`, `mj-core`, `mj-data`) with CNI-enforced default-deny ingress/egress `NetworkPolicy`; Istio/Linkerd SPIFFE mTLS (`AuthorizationPolicy` binding `sa/edge-gateway` strictly to `mj-external-api` port 4443 and `sa/ztna-connector` to `mj-core` port 4000); dedicated edge node pool, Pod Security `restricted`, `readOnlyRootFilesystem: true`, `automountServiceAccountToken: false`. | Mesh mTLS proves workload identity only; Core still enforces the External Operation & Resource Policy Manifest on every request. Verify signed minimal images and SBOMs at admission. |
| **AWS ECS (Fargate)** | CloudFront + AWS WAF → Public ALB → Edge tasks in private subnets (**no NAT route**) → Internal ALB (WebSockets & external API) or VPC Lattice (SigV4 HTTP ops) → Core tasks in isolated subnets → RDS + **separate ElastiCache clusters** (TLS + RBAC); staff via AWS Verified Access. | (1) RDS IAM DB auth supports PostgreSQL/MySQL, **not** RDS SQL Server (plan Secrets Manager rotation / Kerberos for SQL Server); (2) route portal WebSockets via Internal ALB rather than assuming VPC Lattice HTTP paths cover WS; (3) no-NAT edge tasks require explicit VPC endpoints for ECR (`api`/`dkr`), S3, and CloudWatch Logs. |

---

## 7. Phased Implementation Roadmap & Acceptance Gates

### 7.1 Phased Roadmap (Core Policy Boundary First)

| Phase | Scope & Deliverables | Estimated Effort | Exit Gate |
|---|---|---|---|
| **Phase 0: Immediate Containment & Ops Hygiene** | Separate public vs. staff hostnames and place staff ingress behind ZTNA; enforce **16–64 KB pre-parse body caps** at WAF/Express on anonymous `POST /graphql`; configure explicit least-privilege `MJ_PAGES_CONTEXT_USER` and Open App service principals; remove `CODEGEN_DB_*` from runtime MJAPI; disable `ENABLE_INTROSPECTION`, `MJ_DEV_AUTH_ENABLED`, and `MJ_LOG_GRAPHQL_VARIABLES` on Internet tiers; deploy separate Redis instances per trust zone; keep `MJ_SERVER_ROLE=worker` strictly private; inventory all `MJ_MAGIC_LINK_PRIVATE_KEY` consumers; enforce `AllowDecryptInAPI=false` defaults and uniform `EntityResolver` API-key scope verification. | **2–4 eng-wk** + ops | Documented bounded public route inventory; explicit non-fallback runtime identities; zero standing `CODEGEN_DB_*` or cross-zone shared Redis. |
| **Phase 1: Core Policy Boundary & First Minimal Vertical Slice** | Implement **revocable per-redemption magic-link session grants** (cold + warm `AuthCache` + active invalidation) and split signing issuers; implement mTLS/workload-identity ingress channel classification; ship the **External Operation & Resource Policy Manifest** (affirmative publication, entity/view allowlists, structured typed filters, field projection ∩ FLS, batch/row/byte/time budgets); fix `MJ_SERVER_ROLE=worker` interactive-route suppression; add `MJAPI_PROFILE` + startup secret-hygiene gate; wire `RedisPublicRateLimiter`; deliver first end-to-end vertical slice (MJ Pages or Public Forms) on minimal independently built `mj-public-edge` + `@memberjunction/core-edge-client` + nonce-free invariant CDN contract. | **8–14 eng-wk** | One complete public workflow runs end-to-end with zero DB credentials, Core Redis, or signing keys on `mj-public-edge`; revoked/expired/forged magic-link sessions fail closed across cold & warm cache paths. |
| **Optional Phase 1A: Restricted-DB MJAPI Transitional Bridge** *(Only if a legacy workload requires it)* | Subset metadata bootstrap (replacing 24-category full load), filtered `UserCache`, explicit startup-engine allowlist, verified SQL Server + PostgreSQL (`security_invoker`) grant manifests, physical pool identity verification, DB connection/statement budgets, and explicit retirement criteria. | **+6–12 eng-wk** (optional pilot) | Cold-start integration test passes strictly under `mj_public_edge` on both SQL Server and PostgreSQL with zero fallback to RW credentials. |
| **Phase 2: External App, Portal, WebSocket & Webhook Migration** | Complete MJ Pages migration + signed cross-zone public-content invalidation; ship Open App 3-pattern publication manifest + SDK typed client generator; deploy isolated Webhook & OAuth listeners with raw-byte verification into durable `WorkQueue`; migrate widget sessions & replace System elevation with dedicated budgeted widget capability; onboard authenticated external portals to `mj-external-api` with full WebSocket lifecycle controls and DPoP sender-constrained tokens. | **12–22 eng-wk** shared platform + **2–6 eng-wk** per major app | Every Internet-facing surface has a named owner, cold-start test, manifest contract, zero standing Core/DB/signing secrets on the edge, and independent rollback. |
| **Phase 3: Data-Layer & Credential Authority Convergence** | Roll out workload-tiered DB pools (`mj_app`, `mj_query`, `mj_infrastructure`, `mj_deployment`); prove effective grants and mandatory tenant RLS on SQL Server & PostgreSQL across transaction commit/error/cancellation/pool reuse; deploy isolated `mj-credential-service` (`mj_credentials` + KMS) and AI egress proxy; migrate signing to non-exportable KMS keys; add signed Core Redis Pub/Sub envelopes and integrity-verified metadata snapshots. | **18–35+ eng-wk** | Simulated Core compromise cannot execute DDL, extract plaintext integration credentials, or bypass tenant RLS across physical DB pools. |
| **Shared Platform Total (Phases 0–3)** | *(Excluding optional Phase 1A and per-Open-App migrations)* | **40–75+ eng-wk** | Full three-layer defense-in-depth operational across public, external, and internal surfaces. |

### 7.2 Production Release Acceptance & Benchmark Gates

| Verification Area | Required Evidence Before Production Sign-Off |
|---|---|
| **Artifact & Supply-Chain Isolation** | Verified SBOM and dependency closure for `mj-public-edge` confirming absence of `MJServer`, AI, Actions, CodeGen, and template engines; automated startup secret-hygiene tests and network egress policy checks. |
| **Route & Worker Isolation** | Automated snapshot tests proving the exact mounted routes, GraphQL resolvers, and subscriptions per artifact/profile, and confirming `mj-worker` exposes health/metrics endpoints only. |
| **Authentication & Revocation** | Integration tests covering named, anonymous, widget, expired, consumed-single-use, and revoked magic-link session grants on both cold and warm `AuthCache` paths plus active WebSocket closure across replicas. |
| **Core Policy Boundary** | Authorization test suite proving manifest enforcement across single-record reads, `RunView`/`RunViews` batches, `ExecuteRemoteOperation`, and subscriptions, including negative tests for disallowed entities, raw filter strings, out-of-projection fields, and staff tokens on external ingress. |
| **Redis & Cache Coherence** | Separate Redis network/ACL isolation tests plus end-to-end public-content publish/supersede/unpublish invalidation propagation tests. |
| **Database & Pool Hygiene** | Clean-room SQL Server and PostgreSQL effective-grant and mandatory tenant RLS tests under each physical pool identity across commit, rollback, cancellation, and pool reuse. |
| **CDN & CSP Integrity** | Automated verification that personalized SSR emits `Cache-Control: private, no-store` with unique nonces per response, while CDN-cached invariant pages emit nonce-free content-hash + SRI CSP headers. |
| **Performance & Resilience Benchmarks** | Measured p50/p95/p99 latency, Core CPU, heap allocation, DB concurrency, and upstream calls/op comparing Baseline vs. Amended Option D across: personalized SSR, invariant CDN hit/miss, 1k req/s beacon burst, 1k-row portal `RunView`, 1k-socket WebSocket load, and degraded-dependency load shedding. |
