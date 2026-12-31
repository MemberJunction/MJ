# Editable Custom ERDs & Live Data-Bound Diagrams Guide

> **Authoritative architecture, security, and cross-framework guide** for MemberJunction's two v2 Library Diagram capabilities — **Feature A (Editable Custom ERDs)** and **Feature B (Live Data-Bound Entity & Org-Chart Diagrams)** — persisted as standard `MJ: Artifacts` (`application/vnd.mj.diagram+json`, `SchemaVersion = 2`) with **zero new database tables or schema migrations**.

Every visual example in this guide comes from a live MemberJunction deployment running the open-source **[International Cheese Federation (`more-cheese`)](https://github.com/MemberJunction/more-cheese)** reference OpenApp (`1440×900 @2x` HiDPI, real `MJExplorer` & React 19 `@memberjunction/diagram-react`).

---

## 1. Architecture & Strict Layering (`L0`–`L5` + React `L1R`/`L2R`)

All ERD layout, schema-drift diffing, live-data reconciliation, validation, and canvas rendering live inside framework-free `@memberjunction/diagram-core`, consumed identically by **React 19** (`@memberjunction/diagram-react`) and **Angular** (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-entity-relationship-diagram`).

| Layer | Package | Responsibility |
|---|---|---|
| **L0 (Pure Engine)** | `@memberjunction/diagram-core` | `DiagramDocument` v2 (`SchemaVersion: 2`, `Preset: 'erd'`), `ErdEntityBinding`, `LiveDiagramBinding`, `BuildErdDiagramDocumentFromCapture`, `ComputeIncrementalErdLayout` (zero-movement placement of existing cards), `DiffErdSchemaDrift`, `ApplyErdSchemaRefreshToDocument`, `ReconcileLiveDataBinding` (two-layer reconciliation preserving user pins/zones/sticky notes/dotted links), `BuildDiagramScene`, `ValidateDiagramDocumentV2` |
| **L1 (Vanilla DOM/SVG)** | `@memberjunction/diagram-core/dom` | `MJDiagramCanvasController`, ERD table stencil & crow's-foot edge markers (`1:1`, `1:N`, `0..1:N`, exterior self-loops), live entity record card stencils with `FLS` badges & restricted slot masks, `ExportDiagramPng`, semantic `--mj-*` tokens (Light & Dark) |
| **L1R / L2R (React 19)** | `@memberjunction/diagram-react` | `<MJDiagramCanvas />`, `<SchemaEntityPicker />`, `<LiveRecordPreviewCard />`, `<SchemaDriftBanner />`, `<MJDiagramStudio />`, `useLiveDiagramBindings`, `useErdSchemaDrift`, and semantic-token `styles.css` |
| **L2A (Generic Angular)** | `@memberjunction/ng-diagram-studio` & `@memberjunction/ng-entity-relationship-diagram` | Standalone `<mj-diagram-studio>` (zero `@angular/router` imports, cancelable `Before*`/`After*` events), `BuildAuthorizedErdCaptureScope` (FLS-scrubbed capture), and `<mj-erd-composite>` `Save as Editable Diagram` trigger & modal (**Primary action leftmost**) |
| **L3A (Artifact Plugin)** | `@memberjunction/ng-artifacts` | `DiagramArtifactViewerComponent` (`@RegisterClass(BaseArtifactViewerPluginComponent, 'DiagramArtifactViewerPlugin')`), `CreateEditableDiagramArtifactInLibrary`, GraphQL live binding & ERD metadata queries, `UserInfoEngine` viewport persistence, PNG/SVG/Draw.io/Mermaid/JSON export, `OpenEntityRecord` drill-down |
| **L4A (Explorer Hosts)** | `@memberjunction/ng-dashboards` & `@memberjunction/ng-core-entity-forms` | One-click `Save as Editable Diagram` wired in **Entity Admin**, **Database Designer** (Create & Modify previews), and **Entity Form ERD** |
| **L5 (Server & Security)** | `@memberjunction/server`, `@memberjunction/artifacts-core`, `@memberjunction/core-entities` | `DiagramLiveDataService` (`BaseSingleton`, per-provider user-scoped cache, strict RLS + FLS + anti-oracle filter/order/cluster guard), `DocumentCollaborationResolver` (`ResolveDiagramLiveBinding`, `ResolveDiagramErdMetadata`), Yjs CRDT smuggling guard in `ArtifactCollaborationServer` + `diagram-crdt-codec.ts`, and `DocumentLiveBlockEngine` HMAC-signed frozen snapshot projection |

---

## 2. Feature A — Editable Custom ERDs

Admins and architects can promote any live schema view into a **decoupled, editable Library Diagram** (`MJ: Artifacts`, `Type = Diagram`, `Preset = 'erd'`) without ever mutating SQL tables or foreign keys:

1. **Save / Open as Editable Diagram**: Click **Save as Editable Diagram** from **Entity Admin**, **Database Designer**, **Entity Form ERD**, or any `<mj-erd-composite>` host. `BuildAuthorizedErdCaptureScope` filters entities and fields through the viewer's `EntityPermission` (`CanRead`) and `FieldLevelSecurity` before calling `BuildErdDiagramDocumentFromCapture`.
2. **Add Schemas & Entities Incrementally (`+ Add from Schema / Entities`)**: Pull entire schemas or individual authorized entities into the canvas. `ComputeIncrementalErdLayout` places new cards into matching schema bands and expands zone boundaries while guaranteeing **0px movement of every existing authored card**. Authorized foreign keys auto-wire with crow's-foot cardinality markers (`1:1`, `1:N`, `0..1:N`, exterior self-loops).
3. **Non-Blocking Schema Drift Detection & Undoable Refresh**: Opening an editable ERD compares each entity's stored `ErdEntityBinding` (`FieldSignatureHash` + `Fields`) against live authorized metadata via `DiffErdSchemaDrift`. When columns or FKs drift, a non-blocking banner (`⚠ N schema changes detected — Refresh Schema`) lets authors review and apply `ApplyErdSchemaRefreshToDocument` as an explicit undoable transaction — preserving all custom aliases, hidden columns, callout notes, shaded zones, and manual edges.

### Live `MJExplorer` Walkthrough — ICF Core Domain Editable ERD

| Entity Admin ERD (`Save as Editable Diagram` Entry Point) | Confirmation Modal (**Primary Button Leftmost**) |
| :---: | :---: |
| ![Entity Admin ERD showing MoreCheese entities and Save as Editable Diagram action](./images/editable-erd-live-diagrams/02-admin-erd-save-flow-light.png) | ![Save as Editable Diagram confirmation modal with leftmost primary button](./images/editable-erd-live-diagrams/02b-admin-erd-save-modal-light.png) |

| ICF Core Domain Editable ERD — Light Mode (`MJExplorer`) | ICF Core Domain Editable ERD — Dark Mode (`MJExplorer`) |
| :---: | :---: |
| ![Editable ERD Studio in Light Mode with shaded schema zones, crow-foot FKs, and live schema drift banner](./images/editable-erd-live-diagrams/01-editable-erd-studio-light.png) | ![Editable ERD Studio in Dark Mode with semantic design tokens](./images/editable-erd-live-diagrams/01-editable-erd-studio-dark.png) |

---

## 3. Feature B — Live Data-Bound Entity & Org-Chart Diagrams

Live Data-Bound Diagrams unify live relational records with durable diagram artistry through a **two-layer model**:

- **Layer 1 (Transient Viewer-Scoped Data Frame — Never Persisted to CRDT or Artifact JSON)**: Resolved per viewer on open/refresh via GraphQL `ResolveDiagramLiveBinding` → `DiagramLiveDataService`. Supports both single-record `LiveEntityRecord` cards (e.g., a linked Sponsor Organization or Deal) and `DynamicDataGroup` collections (`RunView` or `Query`) with `SelfForeignKey` (e.g. `MJ_BizApps_Common: People.SupervisorPersonID`), `CrossEntityForeignKey`, or `GroupByCluster` rules across `org-tree`, `account-map`, `deal-tree`, `radial`, and `grid` layouts.
- **Layer 2 (Durable Authored Design Layer — Persisted in `DiagramDocument` v2)**: Sparse `BoundRecordHandle` entries keyed by canonical `BindingKey` (`"${EntityName}::${NormalizeUUID(RecordID)}"`) store user-pinned card coordinates (`LayoutPin: 'user'`), custom badges (`Standards Chair`, `Madison 2026 Jury`), shaded committee zones, sticky callout notes, and dotted-line informal relationships (`Origin: 'manual'`). When reporting lines change in the database, `ReconcileLiveDataBinding` updates live connectors while preserving 100% of authored design-layer work.

### Live `MJExplorer` Walkthrough — ICF Leadership & Standards Committee Org Chart

| Live Org Chart + FLS Guard Active — Light Mode (`MJExplorer`) | Live Org Chart + FLS Guard Active — Dark Mode (`MJExplorer`) |
| :---: | :---: |
| ![Live Data-Bound ICF Org Chart in Light Mode showing People.SupervisorPersonID hierarchy, cross-entity Sponsor card, dotted-line Jury Rubric Advisor, and FLS Phone Restricted badges](./images/editable-erd-live-diagrams/03-live-org-chart-fls-light.png) | ![Live Data-Bound ICF Org Chart in Dark Mode with FLS Guard Active](./images/editable-erd-live-diagrams/03-live-org-chart-fls-dark.png) |

---

## 4. Security Architecture (RLS, FLS, Anti-Oracle, CRDT & Frozen Snapshots)

> [!IMPORTANT]
> **Sharing a Diagram grants ZERO source entity permissions.** Every viewer resolves live data exclusively under their own `contextUser` identity.

1. **Viewer-Scoped RLS & FLS**: `DiagramLiveDataService.ResolveLiveBinding` validates `ArtifactPermissionEngine.Instance.ResolvePermissions` (when `ArtifactID` is supplied), verifies entity `CanRead`, runs `RunView` / `RunQuery` through `ProviderToUse` + `contextUser`, computes `GetDeniedReadFields(entity, user)`, and projects rows through `ProjectEntityValueRowsForUser` before emitting `DisplayCell` values (`{ Kind: 'value', Text }` or `{ Kind: 'restricted' }`). Restricted fields never leave the server — the canvas renders `FLS Guard Active` and amber `Restricted` masks.
2. **Anti-Oracle Filter / Order / Cluster Guard**: Filtering, sorting, or clustering a `DynamicDataGroup` by any FLS-denied field is rejected server-side so restricted values cannot be inferred via sort order or filter inclusion.
3. **User-Scoped Cache Isolation**: `DiagramLiveDataService` caches per-provider via `WeakMap` and keys entries with `UserScopedCacheKey(user.ID, ...)` so one viewer's authorized cells can never leak to another viewer.
4. **Yjs CRDT Live-Row Smuggling Guard**: Both `PopulateDiagramCrdt` / `ValidateDiagramCrdt` (`@memberjunction/artifacts-core`) and `ArtifactCollaborationServer` reject any client payload attempting to smuggle `LiveRecords`, `LiveFrame`, `ProjectedMembers`, `ResolvedRows`, `UserDecorationOverlay`, or `RawResults` into persisted Yjs state — and forbid Diagram CRDT maps inside non-Diagram collaboration rooms.
5. **Signed Frozen Snapshots (`DocumentLiveBlockEngine`)**: When a Diagram is frozen for distribution or embedded into an **MJ Doc** / **MJ Slide**, `ProjectDiagramJsonForFreeze` strips live/denied shells for the freezing viewer before `DocumentLiveBlockEngine` seals the snapshot with an HMAC integrity signature.

---

## 5. React 19 (`L1R`/`L2R`) & Angular (`L2A`–`L5A`) Parity

Because `@memberjunction/diagram-core` owns 100% of geometry, routing, schema drift, reconciliation, and DOM/SVG rendering, **React 19** (`@memberjunction/diagram-react`) and **Angular** (`@memberjunction/ng-diagram-studio`) render byte-equivalent canvas visuals from the same `DiagramDocument` v2 JSON:

```tsx
import '@memberjunction/diagram-core/standalone.css';
import '@memberjunction/diagram-react/styles.css';
import { MJDiagramStudio } from '@memberjunction/diagram-react';

export function ArchitectureStudio({ document, onSave, resolveLiveBinding, resolveErdMetadata }) {
    return (
        <MJDiagramStudio
            document={document}
            onDocumentChange={onSave}
            resolveLiveBinding={resolveLiveBinding}
            resolveErdMetadata={resolveErdMetadata}
        />
    );
}
```

| React 19 `@memberjunction/diagram-react` — Light Mode | React 19 `@memberjunction/diagram-react` — Dark Mode |
| :---: | :---: |
| ![React 19 MJDiagramStudio rendering the ICF Core Domain Editable ERD in Light Mode](./images/editable-erd-live-diagrams/04-react19-parity-light.png) | ![React 19 MJDiagramStudio rendering the ICF Core Domain Editable ERD in Dark Mode](./images/editable-erd-live-diagrams/04-react19-parity-dark.png) |

---

## 6. Cross-Pillar Showcase Powered by International Cheese Federation (`more-cheese`)

Together, MemberJunction's Library & Visual Studio pillars compose into one coherent association operating system inside **[`MemberJunction/more-cheese`](https://github.com/MemberJunction/more-cheese)**:

| Platform Pillar | Canonical Artifact / Engine | ICF (`more-cheese`) Reference Example |
|---|---|---|
| **MJ Media Studio** (Image, Video, Audio) | `MJ: Artifacts` + `MJ: Artifact Renditions` + `MJ: Files` | *ICF 2026 Madison Summit Hero Poster* (Image), *ICF Q4 Artisan Export Outlook* (Video), *ICF Weekly Market & Cooperative Briefing* (Audio) — see [MJ Media Studio Guide](MJ_MEDIA_STUDIO_GUIDE.md) |
| **MJ Diagrams & Flow Canvas** | `@memberjunction/diagram-core` (`L0`/`L1`) + `<mj-diagram-studio>` (`L2A`) + `<MJDiagramStudio />` (`L2R`) | Architecture diagrams, committee swimlanes, and cross-framework canvas rendering — see [Diagram Core Guide](DIAGRAM_CORE_GUIDE.md) |
| **Workflow-IS-A-Diagram** | `@memberjunction/ng-flow-editor` delegating routing/layout/history to `@memberjunction/diagram-core` | Six shipped ICF Flow workflows (`MC-1` Platinum Sponsor Renewal through `MC-6` At-Risk Member Renewal Rescue) |
| **Editable Custom ERDs** | `ErdEntityBinding`, `ComputeIncrementalErdLayout`, `DiffErdSchemaDrift`, `ApplyErdSchemaRefresh` | *ICF Core Domain Editable ERD* spanning `morecheese_events`, `morecheese_learning`, and `morecheese_members` (`ICF Architecture & Live Diagrams` collection) |
| **Live Data-Bound Diagrams** | `DynamicDataGroupBinding`, `LiveEntityRecordBinding`, `DiagramLiveDataService` (RLS+FLS), `ReconcileLiveDataBinding` | *ICF Leadership & Standards Committee (Live Org Chart)* bound to `MJ_BizApps_Common: People` (`SupervisorPersonID`) + *Fromagerie Saint-Clair* sponsor card with `FLS Guard Active` |

---

## 7. Verification & Testing Matrix

| Tier | Command | Coverage |
|---|---|---|
| **L0/L1 Core** | `cd packages/UI/diagram-core && pnpm test` | 84 tests: `ErdEntityBinding`, `ComputeIncrementalErdLayout` (0px existing drift), `DiffErdSchemaDrift`, `ApplyErdSchemaRefresh`, `ReconcileLiveDataBinding`, v2 validation, crow's-foot markers |
| **React 19 (`L1R`/`L2R`)** | `cd packages/UI/diagram-react && pnpm test && pnpm run test:types` | Canvas mount, `<SchemaEntityPicker />`, `<SchemaDriftBanner />`, `<MJDiagramStudio />`, live binding hook |
| **CRDT & Frozen Snapshots** | `cd packages/UI/artifacts-core && pnpm test` · `cd packages/MJCoreEntities && pnpm test` | Yjs live-row smuggling rejection, `ProjectDiagramJsonForFreeze`, HMAC frozen snapshot redaction |
| **Server RLS/FLS Security** | `cd packages/MJServer && pnpm test` | Restricted-user negative FLS/RLS tests, anti-oracle filter/order/cluster rejection, user-scoped cache isolation |
| **Angular (`L2A`–`L4A`)** | `ng-diagram-studio`, `ng-entity-relationship-diagram`, `ng-artifacts`, `ng-dashboards` | 120+ unit & jsdom DOM tests covering `BuildAuthorizedErdCaptureScope`, Save modal leftmost primary button, `DiagramArtifactViewerComponent`, Explorer hosts |
| **Dual-Platform Integration** | `node --test packages/IntegrationTests/checks/editable-erd-and-live-diagrams.test.mjs` | Deterministic SQL Server + PostgreSQL end-to-end checks for Feature A, Feature B, FLS/RLS negative tests, CRDT smuggling, and frozen snapshots |

---

## Related Guides

- [MJ Diagrams Guide](MJ_DIAGRAMS_GUIDE.md)
- [Diagram Core (`@memberjunction/diagram-core`) Guide](DIAGRAM_CORE_GUIDE.md)
- [MJ Media Studio Guide](MJ_MEDIA_STUDIO_GUIDE.md)
- [Docs, Slides, Sheets, Version Compare & Library Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md)
- [UI Layering Guide](UI_LAYERING_GUIDE.md)
- [Field-Level Security & Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md)
