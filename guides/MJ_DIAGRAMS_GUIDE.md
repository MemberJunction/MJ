# MJ Diagrams Guide

**MJ Diagrams** is the 4th core collaborative pillar of MemberJunction's **Library** office suite (**MJ Docs · MJ Sheets · MJ Slides · MJ Diagrams**, alongside **Workflow Studio** and **MJ Media**). Built on the framework-agnostic **`@memberjunction/diagram-core`** L0/L1 engine, MJ Diagrams pairs Lucidchart/Visio-class visual authoring with sovereign **`MJ: Artifacts`** storage, real-time Yjs CRDT collaboration, viewer-scoped **Live Data-Bound Diagrams** (Editable ERDs and Live FLS-Enforced Org Charts), and two-way AI agent co-editing — with **zero database schema migrations** and byte-equivalent **Angular + React 19** parity.

---

## Table of Contents

1. [Sovereign Structured JSON + CRDT Storage inside `MJ: Artifacts`](#1-sovereign-structured-json--crdt-storage-inside-mj-artifacts)
2. [Authoring Studio: Distinct Stencils, Per-Document Canvas Grid & Review Modes](#2-authoring-studio-distinct-stencils-per-document-canvas-grid--review-modes)
3. [Live Data-Bound Diagrams: `+ Add Live Data`, Editable ERDs & Live FLS-Enforced Org Charts](#3-live-data-bound-diagrams--add-live-data-editable-erds--live-fls-enforced-org-charts)
4. [AI-Native Two-Way Diagramming & Multi-Format Interop](#4-ai-native-two-way-diagramming--multi-format-interop)
5. [L0/L1 Architecture (`@memberjunction/diagram-core`) & Angular + React 19 Parity](#5-l0l1-architecture-memberjunctiondiagram-core--angular--react-19-parity)
6. [Related Guides](#6-related-guides)

---

## 1. Sovereign Structured JSON + CRDT Storage inside `MJ: Artifacts`

Unlike opaque proprietary canvas SaaS tools, every MJ Diagram lives directly inside your MemberJunction database as a sovereign, versioned, auditable **`MJ: Artifacts`** record (`Artifact Type: Diagram`, `ContentType: application/vnd.mj.diagram+json`, `SchemaVersion: 2`) — requiring **zero extra database tables or schema migrations**:

```mermaid
flowchart LR
    Studio["MJ Diagram Studio<br/>Angular (&lt;mj-diagram-studio&gt;)<br/>React 19 (&lt;MJDiagramStudio /&gt;)"] <-->|"y-protocols/sync + awareness<br/>RoomKind: 'diagram'"| Collab["ArtifactCollaborationServer<br/>Keyed Y.Map CRDT + Locks<br/>Single-Writer Compaction"]
    Studio <-->|"ResolveDiagramLiveBinding<br/>ResolveDiagramErdMetadata"| LiveSvc["DiagramLiveDataService<br/>Viewer RLS + FLS + Anti-Oracle"]
    Agent["AI Agents<br/>DiagramToolLibrary<br/>(expectedRevisionHash)"] <-->|"WithArtifactLock"| Collab
    Collab --> Art["MJ: Artifacts &amp; Artifact Versions<br/>DiagramDocument JSON v2<br/>RBAC · Collection ACL · Record Changes"]
    Collab --> Work["MJ: Artifact Working States<br/>API-Locked CRDT State"]
    Art --> Freeze["DocumentLiveBlockEngine<br/>ProjectDiagramForFreeze<br/>HMAC-SHA256 Signed Embeds"]
```

- **Canonical `DiagramDocument` (`SchemaVersion: 2`)**: Structured JSON covering `Pages`, ordered/lockable `Layers`, `Nodes` (stencils, ports, badges, optional `ErdBinding`, `Card`, `BoundRecordHandle`), `Edges` (orthogonal/curved/straight routing, crow's-foot cardinality, waypoints), `Groups` (swimlanes, schema zones, dynamic live-bound containers), `Annotations` (sticky notes, callouts, labels), `Theme` (Brand Kit + Light/Dark/System appearance), and `SemanticModel`. Legacy v1 payloads upgrade automatically on read; unknown future versions fail closed.
- **Keyed `Y.Map` CRDT Collaboration (`RoomKind: 'diagram'`)**: `ArtifactCollaborationServer` persists live collaborative edits in API-locked **`MJ: Artifact Working States`** across isolated `Y.Map` roots (`diagramMeta`, `pages`, `layers`, `nodes`, `edges`, `groups`, `annotations`). `MaterializeDiagram` deterministically repairs concurrent deletes or parent cycles without client-side repair writes, scoped `Y.UndoManager` keeps per-user undo isolated (`local` origin), and a single-writer compaction lease flushes immutable checkpoints into **`MJ: Artifact Versions`**.
- **Enterprise Governance Inherited Automatically**:
  - **RBAC & Delegated ACL**: Evaluated via `ArtifactPermissionEngine` (`MJ: Artifact Permissions`, hierarchical `MJ: Collections.ParentID` inheritance, `DelegateEntityID`/`DelegateRecordID` for inline child artifacts, and `artifact:read` / `artifact:edit` / `artifact:comment` / `artifact:share` API scopes). Guest anonymous sharing stays closed for `Diagram` and `Workflow` leaves.
  - **FLS & RLS Enforcement**: Live entity records and query results are **never** written into `DiagramDocument` JSON or Yjs CRDT state. Both `ValidateDiagramCrdt` and `ArtifactCollaborationServer` actively reject client payloads attempting to smuggle live row fields into persisted CRDT maps.
  - **Record Changes & Compliance Audit**: Artifact versions, permissions, and metadata mutations participate in MJ's native **`MJ: Record Changes`** history and immutable **`MJ: Audit Logs`** (`Artifact.LogComplianceAudit`) for export, share, and freeze events.
  - **HMAC-Signed Frozen Embeds (`ProjectDiagramForFreeze`)**: When a diagram is embedded in **MJ Docs**, **MJ Slides**, **MJ Sheets**, or **MJ Whiteboard** and frozen, `DocumentLiveBlockEngine.FreezeBlock` projects it to a concrete standalone scene with live data cards masked as `"Restricted card"` before HMAC-SHA256 signing — guaranteeing zero cross-viewer leakage.

---

## 2. Authoring Studio: Distinct Stencils, Per-Document Canvas Grid & Review Modes

MJ Diagram Studio (`<mj-diagram-studio>` in **Library**, **Explorer Split Drawers**, and **Chat**) delivers precision vector diagramming styled strictly with `--mj-*` semantic design tokens for crisp Light and Dark mode legibility:

- **Distinct Geometric Stencils & Annotations**: Built-in shapes render with true domain geometry rather than generic boxes — `start-end` stadium pill, `process` rounded rectangle, `decision` diamond, `subprocess` double-bordered frame, `data` parallelogram, `database` cylinder, `document` wavy-bottom card, `actor`, `manual-operation`, `note`, `lifeline`, `table`, `swimlane`, `group`, `page-reference`, `card`, plus folded-corner `sticky` notes and `callout` annotations.
- **Obstacle-Avoiding Orthogonal Routing & Label-Aware Auto-Layout**: Powered by `ComputeOrthogonalRoute` (Manhattan A* over a Hanan visibility grid with rounded Bézier elbows and collision-free label placement) and `ComputeHierarchicalLayout` (`LR` and `TB` Dagre layout running off the main thread in a statically bundled module Web Worker with deterministic sync fallback).
- **Per-Document Canvas Grid Toggle**: Toggle the scalable dot grid directly from the toolbar **`Grid`** button or the right-hand **Inspector → Diagram Settings → `Canvas Grid`** (`Visible` / `Hidden`) control, persisting cleanly per document version alongside snap-to-grid and magnetic alignment guides (`ComputeAlignmentGuides`).
- **Edit / Suggest / Clean Preview Modes (`DiagramStudioViewMode`)**:
  - **Edit**: Full stencil palette, drag/resize/connect, multi-page tab bar (`Main Flow +`), `Layers`, `Outline`, and `Inspector`.
  - **Suggest**: Non-destructive proposal overlays and anchored comment threads (`Review` tab) for human and `@Agent` change review.
  - **Clean Preview**: Read-only presentation canvas with pending suggestion overlays and floating review cards hidden for crisp stakeholder walkthroughs and capture.
  - **Version Compare (`diff`)**: Git-style visual comparison across immutable `MJ: Artifact Versions` checkpoints.

### Distinct Geometric Stencils & Canvas Grid Visible (Dark Mode)

![Order Fulfillment Pipeline in MJ Diagram Studio Dark Mode showing distinct geometric stencils — start-end pill, process, decision diamond, subprocess double-border, database cylinder, wavy document, and amber sticky note — with Canvas Grid Visible, Edit/Suggest/Clean Preview modes, + Add Live Data, and Inspector panel](./images/mj-diagrams/01-order-fulfillment-stencils-grid-on-dark.webp)

### Per-Document Canvas Grid Toggled Off (`Canvas Grid: Hidden`)

![Order Fulfillment Pipeline in MJ Diagram Studio Dark Mode with Canvas Grid toggled to Hidden in the toolbar and Inspector panel, persisted as v2](./images/mj-diagrams/02-order-fulfillment-grid-off-dark.webp)

### Multi-Stage Swimlane Operations Flow & Linked Artifact Callouts (Light Mode)

![ICF World Cheese Cup 2026 End-to-End Operations and Judging Flow in Light Mode showing 4 horizontal swimlane stages, linked KPI and Ledger callout cards, Top-to-Bottom orthogonal routing, minimap, and offline collaboration sync safety banner](./images/mj-diagrams/03-icf-cheese-cup-studio-light.webp)

---

## 3. Live Data-Bound Diagrams: `+ Add Live Data`, Editable ERDs & Live FLS-Enforced Org Charts

MJ Diagrams bridges static architecture drawings and live governed enterprise data using two zero-migration capabilities built on `DiagramDocument` v2 (see the [Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md) for deep implementation details):

### 3.1 `+ Add Live Data` Binding Studio

Click **`+ Add Live Data`** in the Studio toolbar (both Angular `<mj-diagram-studio>` and React 19 `<MJDiagramStudio />`) to bind governed MJ data directly onto canvas cards or dynamic groups:

- **Reference-Only Data Cards (`DiagramCard`)**: Attach `EntityView`, `SavedQuery`, `Artifact`, or single-record `LiveEntityRecord` bindings without ever storing live rows in JSON or CRDT.
- **Dynamic Data Groups (`DynamicDataGroupBinding`)**: Bind a `RunView` or stored `Query` using `SelfForeignKey` (e.g., `SupervisorPersonID -> ID`), `CrossEntityForeignKey`, or `GroupByCluster` rules across `org-tree`, `account-map`, `deal-tree`, `radial`, and `grid` layouts.

### 3.2 Editable Custom ERDs (`Preset: 'erd'`)

Promote any live schema diagram from **Entity Admin**, **Database Designer**, or an **Entity Form Relationships ERD** into a decoupled, editable Library Diagram via **Save as Editable Diagram** — **never mutating SQL tables or foreign keys**:

- **Incremental Layout Protection (`+ Add from Schema / Entities`)**: Add individual authorized entities or entire schemas into the canvas. `ComputeIncrementalErdLayout` auto-wires authorized foreign keys with crow's-foot cardinality markers (`1:1`, `1:N`, `0..1:N`, exterior self-loops) and expands schema bands while guaranteeing **0px movement of existing user-pinned cards, zones, and notes**.
- **Non-Blocking Schema Drift Detection & Undoable Refresh**: `DiffErdSchemaDrift` compares each card's stored `ErdEntityBinding` against live authorized metadata and surfaces a non-blocking banner (e.g. *`76 new columns in MoreCheese: Membership Periods — Refresh Schema`*) that applies `ApplyErdSchemaRefreshToDocument` as an undoable transaction without disturbing custom notes, shaded zones, or manual layout.

![ICF Core Domain Editable ERD in Dark Mode showing + Add from Schema / Entities picker, Incremental Layout Protection, shaded schema zones for morecheese_events, morecheese_learning, and morecheese_members, crow-foot FK connectors, and non-blocking schema drift refresh banner](./images/mj-diagrams/04-icf-editable-erd-studio-dark.webp)

### 3.3 Live FLS-Enforced Org Charts (Two-Layer Binding Model)

Live Data-Bound Org Charts and Account Maps separate live relational state from durable diagram artistry:

- **Layer 1 — Live Data Layer (Transient, Viewer-Scoped)**: Resolved on open and **`Refresh Now`** via GraphQL `ResolveDiagramLiveBinding` → `DiagramLiveDataService`. Every viewer executes `RunView` / `RunQuery` strictly under their own `contextUser` with entity `CanRead`, Row-Level Security (**`Live Data · RLS Active`**), Field-Level Security (**`FLS Guard Active`** projecting denied fields such as `Phone` into server-masked `Restricted` badges before reaching the browser), anti-oracle filter/order/cluster rejection, and per-user cache isolation. Switch seamlessly between **`Live (RunView)`** and **`Frozen Snapshot`** modes.
- **Layer 2 — User Decoration Layer (Durable, Keyed by `EntityName::RecordID`)**: User-pinned cards (`LayoutPin: 'user'`), shaded zones, custom committee badges, callout sticky notes, and dotted-line informal relationships (`Jury Rubric Advisor`, `Platinum Pavilion Sponsor`) persist cleanly across database reorgs via `ReconcileLiveDataBinding`.

![ICF Leadership and Standards Committee Live Org Chart in Dark Mode showing Live Data RLS Active and FLS Guard Active badges, server-masked Phone Restricted fields, Two-Layer Binding and Decorations sidebar, Live RunView vs Frozen Snapshot toggle, pinned cards, shaded zones, and dotted-line cross-entity relationships](./images/mj-diagrams/05-icf-live-org-chart-fls-dark.webp)

---

## 4. AI-Native Two-Way Diagramming & Multi-Format Interop

### 4.1 Governed Agent Co-Editing (`DiagramToolLibrary`)

Registered via `@RegisterClass(BaseArtifactToolLibrary, 'DiagramToolLibrary')`, **`DiagramToolLibrary`** (`packages/AI/Agents/src/artifact-tools/DiagramToolLibrary.ts`) gives MJ AI agents structured, transactional two-way control over diagrams alongside human authors:

| Category | Tools | Governance & Concurrency |
|---|---|---|
| **Inspection (`Mutates: false`, `Permission: 'read'`)** | `get_full`, `get_diagram_summary`, `list_elements`, `get_element`, `validate_diagram`, `list_brand_kits` (plus inherited read-only `json_*` tools) | Validated reference-only JSON; returns `revisionHash` |
| **Atomic Authoring (`Mutates: true`, `Permission: 'edit'`)** | `add_node`, `update_node`, `delete_node`, `add_edge`, `update_edge`, `delete_edge`, `add_group`, `update_group`, `delete_group`, `add_annotation`, `update_annotation`, `delete_annotation`, `upsert_card`, `remove_card`, `add_page`, `update_page`, `delete_page`, `upsert_layer`, `delete_layer`, `auto_layout`, `align_nodes`, `distribute_nodes`, `apply_brand_kit`, `batch` | Serialized via `GovernedArtifactService.WithArtifactLock`; requires `expectedRevisionHash`; enforces `isEditor` and card access rules |
| **Collaborative Review** | `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`, `propose_suggestion`, `review_suggestion`, `list_suggestions` | Syncs live over Yjs `suggestions` map & anchored `MJ: Conversations`; pairs with `@Agent` comment execution (`InvokeAgentInCommentThread`) and spoof-proof server awareness presence |
| **Transfer** | `import_diagram` (`Permission: 'edit'`), `export_diagram` (`Permission: 'read'`) | Uses isolated `@memberjunction/diagram-core/formats` codecs (`PNG_BROWSER_ONLY` returned cleanly on server PNG requests) |

Realtime co-agents also drive diagrams bidirectionally through **`ArtifactWorkspace`** (`open`, `focus`, `navigate_to_anchor`, `set_view_mode`, `selection_changed`), and **Workflow Studio** (`Workflow`, `ParentID: Diagram`) inherits safe visual inspection/export tools projected via `ProjectWorkflowToDiagram({ SafeLabelsOnly: true })` while isolating workflow execution mutations strictly to authorized editors.

### 4.2 Multi-Format Codecs & Cross-Surface Synergy

- **Isolated Codecs (`@memberjunction/diagram-core/formats`)**: Streaming XXE-safe XML (`saxes`) and DoS-bounded ZIP archives (`CreateDiagramArchiveAdapter`) power import & export across **`.vsdx`**, **`.drawio`**, **`.lucid`**, **5 Mermaid dialects** (`flowchart`, `sequenceDiagram`, `erDiagram`, `classDiagram`, `stateDiagram`), standalone concrete-palette **SVG**, multi-page vector **PDF** (L0), browser `@2x` Canvas 2D **PNG** (L1), and native `SchemaVersion: 2` **JSON**.
- **Whiteboard & Knowledge Hub Synergy**: Embed live or HMAC-frozen `Diagram` / `Workflow` widgets natively inside **MJ Whiteboard**, or convert any filtered subgraph in **Knowledge Hub** with 1-click **"Send Subgraph to MJ Diagram"** (reauthorized under `ProviderToUse.CurrentUser`; see [Whiteboard & Knowledge Graph Synergy Guide](DIAGRAM_SYNERGY_GUIDE.md)).

---

## 5. L0/L1 Architecture (`@memberjunction/diagram-core`) & Angular + React 19 Parity

MJ Diagrams strictly follows [`guides/UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md): **100% of graph geometry, obstacle-avoiding A\* routing, Dagre auto-layout, schema drift diffing, live-data reconciliation, and DOM/SVG rendering live in framework-free L0/L1 packages** so Angular and React 19 render byte-equivalent canvases from the exact same `DiagramDocument` v2 JSON:

| Layer | Package | Runtime Dependencies | Role |
|---|---|---|---|
| **L0** | `@memberjunction/diagram-core` | `@dagrejs/dagre`, `@memberjunction/ui-primitives-core/core` | `DiagramDocument` v2, `DiagramOperation` algebra, `BuildDiagramScene`, A\* orthogonal router, Dagre layout, ERD drift & incremental layout, live-data reconciliation, vector SVG & PDF |
| **L0** | `@memberjunction/diagram-core/formats` | `saxes`, injected `DiagramArchivePort` | Isolated `.vsdx`, `.drawio`, `.lucid`, Mermaid (5 dialects), SVG, and JSON codecs |
| **L0** | `@memberjunction/artifacts-core` | `@memberjunction/diagram-core`, `yjs` | Keyed `Y.Map` CRDT codec (`PopulateDiagramCrdt`, `MaterializeDiagram`), live-row smuggling guard, `ProjectDiagramForFreeze`, Brand Kit contrast adaptation |
| **L1** | `@memberjunction/diagram-core/dom` | Pure DOM/SVG + `--mj-*` tokens | `MJDiagramCanvasController` (stencils, dot grid, pan/zoom, marquee, magnetic snap, minimap, WCAG 2.1 AA keyboard nav), browser `@2x` `ExportDiagramPng`, `DiagramLayoutWorkerClient` |
| **L1R / L2R** | `@memberjunction/diagram-react` | React 19 + `@memberjunction/diagram-core` | `<MJDiagramCanvas />`, `<MJDiagramStudio />`, `<SchemaEntityPicker />`, `<LiveRecordPreviewCard />`, `<SchemaDriftBanner />`, `useLiveDiagramBindings`, `useErdSchemaDrift` |
| **L2A** | `@memberjunction/ng-diagram-studio` | Angular + `@memberjunction/diagram-core` | Standalone `<mj-diagram-studio>` (zero `@angular/router`, zero MJ provider), toolbar (`Edit`/`Suggest`/`Clean Preview`, `Grid`, `+ Add Live Data`), inspector, layers, outline, review rail |
| **L3A** | `@memberjunction/ng-artifacts` | `@memberjunction/ng-diagram-studio`, `@memberjunction/artifacts-core` | `DiagramArtifactViewerPlugin`, Library 4-pillar integration, Yjs room + selective undo binding, GraphQL live binding & ERD metadata queries |
| **L5** | `@memberjunction/server` & `@memberjunction/ai-agents` | MJServer, MJCoreEntities | `ArtifactCollaborationServer` (`RoomKind: 'diagram'`), `DiagramLiveDataService` (RLS/FLS/anti-oracle), `DiagramTransferEngine`, `DiagramToolLibrary` |

### Angular (`<mj-diagram-studio>`)

```html
<mj-diagram-studio
    [Document]="diagramDocument"
    [ViewMode]="viewMode"
    [ReadOnly]="!canEdit"
    [Collaborators]="activeCollaborators"
    [Suggestions]="pendingVisualSuggestions"
    (ViewModeChanged)="OnViewModeChanged($event)"
    (OperationsRequested)="OnApplyOperations($event)"
    (ExportRequested)="OnExport($event)">
</mj-diagram-studio>
```

### React 19 (`<MJDiagramStudio />`)

```tsx
import '@memberjunction/diagram-core/standalone.css';
import '@memberjunction/diagram-react/styles.css';
import { MJDiagramStudio } from '@memberjunction/diagram-react';

export function DiagramWorkspace({ document, onSave, resolveLiveBinding, resolveErdMetadata }) {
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

---

## 6. Related Guides

- **[Docs, Sheets, Slides, Diagrams & Library Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md)** — Full 4-pillar (+ Media) collaborative office suite, Yjs collaboration rooms, live/frozen HMAC security, and Library transfer.
- **[Diagram Core (`@memberjunction/diagram-core`) Guide](DIAGRAM_CORE_GUIDE.md)** — Deep L0/L1 engine reference, scene/PDF/PNG pipeline, multi-format codecs, and ERD/Hierarchy estate adoption.
- **[Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md)** — Complete walkthrough of Feature A (Editable ERDs), Feature B (Live Org Charts & Data Groups), FLS/RLS security architecture, and React 19 parity.
- **[MJ Diagrams — Whiteboard & Knowledge Graph Synergy Guide](DIAGRAM_SYNERGY_GUIDE.md)** — Native Whiteboard `Diagram`/`Workflow` widgets and Knowledge Hub 1-click "Send Subgraph to MJ Diagram".
- **[Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md)** — Unified Workflow Studio authoring (`Workflow`, `ParentID: Diagram`) and visual quality standards.
- **[UI Layering Guide](UI_LAYERING_GUIDE.md)** — Strict L0 → L5 framework-suffix architecture shared across Angular and React.
