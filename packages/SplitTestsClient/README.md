# `@memberjunction/split-tests-client`

Lightweight, zero-server-dependency TypeScript contracts, URL carryover helpers, and surface adapters for MemberJunction Split Tests.

Designed for browser applications, edge routers, client SDKs, and server adapters alike, this package carries **zero runtime dependencies** and **zero Node.js built-in imports**.

## Architecture

```mermaid
flowchart LR
    C["Surface Context<br/>(Page / Email / Prompt / Agent / Checkout / Tour)"] --> A["ISplitTestSurfaceAdapter"]
    A --> S["SplitTestSubjectRef<br/>&amp; ?mj_stg= Carryover Token"]
    S --> E["@memberjunction/split-tests<br/>SplitTestEngine"]
    E --> R["SplitTestAssignmentSummary"]
    R --> A
    A --> O["Surface-Native Applied Variant<br/>&amp; Exposure Metadata"]
```

## Surface Adapters

| Surface | Adapter Class | `SurfaceKind` | Key Capabilities |
|---|---|---|---|
| Pages | `PagesSurfaceAdapter` | `'Page'` | Extracts `?mj_stg=` from request URL/query, applies `PageVersionID` and block overrides |
| Communications | `CommsSurfaceAdapter` | `'Email'` | Applies `TemplateID`/`SubjectOverride`, decorates outbound links with `?mj_stg=`, suppresses sends for holdout arms |
| AI Prompts | `PromptsSurfaceAdapter` | `'Prompt'` | Applies `PromptID` and merged runtime prompt parameters |
| AI Agents | `AgentsSurfaceAdapter` | `'Agent'` | Applies `AgentID`, `ConfigurationID`, and agent runtime options |
| Checkout | `CheckoutSurfaceAdapter` | `'Checkout'` | Extracts `?mj_stg=` carryover tokens and applies pricing/offer overrides (`OfferCode`) |
| Guided Tours | `GuidedToursSurfaceAdapter` | `'Tour'` | Applies `TourID` and step overrides, suppresses tours for holdout arms, and builds `Tour Step` / `Tour Complete` engagement payloads |

## Usage

```typescript
import {
  CreateDefaultSurfaceAdapterRegistry,
  PagesSurfaceAdapter,
  AppendCarryoverTokenToURL,
  ExtractCarryoverTokenFromURL,
  FormatCanonicalSubjectKey,
} from '@memberjunction/split-tests-client';

const registry = CreateDefaultSurfaceAdapterRegistry();
const pagesAdapter = new PagesSurfaceAdapter();

const subject = pagesAdapter.ResolveSubject({
  PageID: 'page-pricing',
  VisitorID: 'visitor-123',
  RequestURL: 'https://example.com/pricing?mj_stg=launch:roi-angle:sig',
});

const subjectKey = FormatCanonicalSubjectKey(subject!); // "v:visitor-123"
const token = pagesAdapter.ExtractCarryoverToken({
  PageID: 'page-pricing',
  RequestURL: 'https://example.com/pricing?mj_stg=launch:roi-angle:sig',
});

const decorated = AppendCarryoverTokenToURL('https://example.com/checkout', token!);
const extracted = ExtractCarryoverTokenFromURL(decorated);
```

> **Canonical Keys, Carryover URL Safety & Lifecycle Metadata:** `FormatCanonicalSubjectKey` emits always-lowercase, collation-independent keys across both case-insensitive (SQL Server) and case-sensitive (PostgreSQL) databases: UUID-shaped `RecordID` segments are lowercased directly, pure-lowercase non-UUID keys stay readable, and mixed/upper-case (or `~`-containing) non-UUID keys receive a deterministic `~<16-hex>` exact-case suffix so case-differing primary keys never collide under CI unique indexes. `AppendCarryoverTokenToURL` and `ExtractCarryoverTokenFromURL` support HTTP(S), protocol-relative (`//host/...`), and relative (`./`, `../`, `/`, `?`) URLs while leaving non-HTTP schemes (`mailto:`, `tel:`, `sms:`, `javascript:`, `data:`), pure `#fragment` anchors, template placeholders (`{{...}}`), and unparseable strings unchanged without throwing. `SplitTestAssignmentSummary` also carries `SplitTestStatus`, `LifecycleOverridden`, and `PersistedVariantKey` so adapters and exposure telemetry can inspect lifecycle overrides while preserving holdout suppression on non-`Running` tests.
>
> **Security Note:** `ParseCarryoverTokenParts` performs structural parsing only. Always verify HMAC signatures server-side with `VerifyCarryoverToken` from `@memberjunction/split-tests` before honoring a carried-over variant.

## Building & Testing

```bash
pnpm --filter @memberjunction/split-tests-client build
pnpm --filter @memberjunction/split-tests-client test
```
