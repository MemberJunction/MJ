# MJ Diagrams & Diagram Core (`@memberjunction/diagram-core`) — L0–L3 Architecture Guide

Framework-agnostic diagramming engine (`L0`), interactive Vanilla DOM/SVG canvas controller (`L1`), standalone Angular studio (`L2A` `@memberjunction/ng-diagram-studio`), and collaborative Library/Workflow artifact integration (`L3A` `@memberjunction/ng-artifacts`, `@memberjunction/ng-workflow-studio`).

---

## 1. Layering & Package Architecture

Follows [`guides/UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md) strictly — zero MJ runtime below `L2`, zero Angular Router below `L4`, and zero XML/ZIP parser dependencies in the root canvas bundle:

| Layer | Package / Entry Point | Runtime Dependencies | Purpose |
|---|---|---|---|
| **L0** | `@memberjunction/diagram-core` | `@dagrejs/dagre`, `@memberjunction/ui-primitives-core/core` (zero DOM, zero framework, zero MJ runtime) | Schema-version-2 `DiagramDocument` (`Pages`, `Layers`, `Nodes`, `Edges`, `Groups`, `Annotations`, `Card` specs, `Theme`, `SemanticModel`), typed `DiagramOperation` algebra, A* obstacle-avoiding orthogonal/curved/straight routing + `DiagramRouteCache`, label-aware hierarchical layout, shared immutable `BuildDiagramScene` + concrete palette resolver (`ResolveDiagramExportTheme`), deterministic SVG & multi-page vector PDF writers, declarative compatibility renderer, and cancellable layout job DTOs |
| **L0** | `@memberjunction/diagram-core/formats` | `saxes` (strict streaming XML, XXE/DOCTYPE disabled), injected `DiagramArchivePort` | Isolated multi-format import/export registry (`ImportDiagram`, `ExportDiagram`) for **`.vsdx`**, **`.drawio`**, **`.lucid`** (Standard Import), **5 Mermaid dialects** (`flowchart`, `sequenceDiagram`, `erDiagram`, `classDiagram`, `stateDiagram`), reconstructed **SVG**, and native **JSON** with bounded DoS/ZIP-bomb limits |
| **L1** | `@memberjunction/diagram-core/dom` + `@memberjunction/diagram-core/diagram-canvas.css` | Pure DOM/SVG + semantic `--mj-*` design tokens | `MJDiagramCanvasController` (full stencil library, pan/zoom, marquee/multiselect, snap guides, minimap, keyboard a11y), browser Canvas 2D `@2x` `ExportDiagramPng`, and `DiagramLayoutWorkerClient` (module Web Worker runner with revision supersession & deterministic sync fallback) |
| **L0** | `@memberjunction/workflow-studio-core` + `./diagram` | `@memberjunction/diagram-core` | Lifted Workflow visual overlay roots (`VisualNodesByID`, `VisualEdgesByID`, `VisualGroupsByID`, `VisualAnnotationsByID`, `VisualSettings`), single geometry writer (`ApplyWorkflowNodeGeometry`), TB/LR projection (`ProjectWorkflowToDiagram`), concise capped edge pill formatting (`MAX_WORKFLOW_EDGE_PILL_CHARS`), and unbound flowchart import |
| **L0** | `@memberjunction/artifacts-core` | `@memberjunction/diagram-core`, `@memberjunction/workflow-studio-core`, `yjs` | `CreateDiagramArchiveAdapter` (opt-in strict ZIP duplicate/OPC checking), keyed `Y.Map` Diagram CRDT codec (`PopulateDiagramCrdt`, `MaterializeDiagram`, `ApplyDiagramOperationsToCrdt`), pure frozen FLS projection (`ProjectDiagramForFreeze`), leaf capability descriptors, and Brand Kit contrast adaptation |
| **L2A** | `@memberjunction/ng-diagram-studio` | `@memberjunction/diagram-core`, `./dom`, `@memberjunction/ng-ui-components` | Standalone `<mj-diagram-studio>` component (zero Foblex, zero Router, zero MJ provider) hosting controlled canvas editing, page strip, layers, inspector, review overlay, and card slots |
| **L3A** | `@memberjunction/ng-artifacts` & `@memberjunction/ng-workflow-studio` | `@memberjunction/ng-diagram-studio`, `@memberjunction/artifacts-core` | `DiagramArtifactViewerPlugin` (registered on `BaseArtifactViewerPluginComponent`), Library 4-pillar integration, Yjs room + selective undo binding, and unified Workflow Studio authoring |

---

## 2. L0 Document Model, Scene & Operations (`@memberjunction/diagram-core`)

### Schema Version 2 Document Contract

- **`DiagramDocument` (`SchemaVersion: 2`)**: Supports multi-page (`Pages`), ordered/lockable layers (`Layers`), typed placement (`PageID`, `LayerID`, `ZIndex`), rich stencil kinds (`start-end`, `process`, `decision`, `subprocess`, `data`, `database`, `document`, `actor`, `manual-operation`, `sticky`, `callout`, `lifeline`, `table`, `page-reference`, `card`), non-functional annotations (`DiagramAnnotation`), Brand Kit theme bindings (`DiagramThemeBinding`), and dialect semantic models (`DiagramSemanticModel`).
- **Legacy Upgrade & Future Guard**: Legacy documents (`SchemaVersion: 1` or omitted) automatically synthesize a collision-free default page and layer on read; unknown future schema versions fail closed before field reconstruction.
- **Canonical IDs**: `CanonicalDiagramKey(id)` / `DiagramIdsEqual(a, b)` / `DiagramIdMap` / `DiagramIdSet` lowercase RFC-4122 UUIDs and UUID-prefixed port IDs while preserving exact case on opaque identifiers.

### Single Scene & Decisive Renderers

- **`BuildDiagramScene(document, page, resolvedTheme)`**: Computes clipped paths, obstacle-avoiding routes, ports, markers, wrapped glyph runs, badges, and page bounds **once** so DOM, SVG, vector PDF, and browser PNG match identically.
- **`ResolveDiagramExportTheme`**: Resolves sanitized Brand Kit tokens and light/dark appearance into concrete literal colors and font stacks before standalone serialization — rejecting unresolved `var(...)`, `currentColor`, or remote CSS URLs.
- **Vector SVG & Multi-Page Vector PDF (L0)**: Deterministic Node-compatible outputs with explicit WinAnsi glyph checking (never silently emitting broken text or hidden bitmap fallbacks).
- **Browser-Only PNG (`L1`)**: `ExportDiagramPng` renders via browser Canvas 2D at `@2x` scale. Server `export_diagram` calls requesting `format: 'png'` return `success: false` with code `PNG_BROWSER_ONLY` directing callers to browser Studio.

### Edge Routing, Layout & Web Worker

- **`ComputeOrthogonalRoute` / `ComputeDiagramRoutes` / `DiagramRouteCache`**: Manhattan A* router over a Hanan visibility grid with obstacle verification (`Degraded` diagnostics), rounded Bézier elbows, and multi-candidate label placement avoiding obstacle cards and `OccupiedLabelRects`.
- **`ComputeHierarchicalLayout` / `AutoLayoutDiagramDocument` / `AlignDiagramNodes` / `DistributeDiagramNodes`**: Label-aware Dagre TB/LR placement, group auto-sizing, and locked-node preservation.
- **Browser Module Worker**: `MJExplorer` registers a statically bundled layout worker (`diagram-worker-bootstrap.ts`) via `DiagramLayoutWorkerClient` with revision supersession, cancellation, idle teardown, and bounded deterministic synchronous fallback.

---

## 3. Isolated Multi-Format Codecs (`@memberjunction/diagram-core/formats`)

All external XML/ZIP parsing is isolated under `@memberjunction/diagram-core/formats` using `SaxesParser({ xmlns: true })` (rejecting `DOCTYPE`, entity declarations, external references, and active HTML/SVG payloads) and `CreateDiagramArchiveAdapter()` (enforcing strict duplicate-name and OPC alias rejection plus compressed/inflated DoS caps):

| Format | Import | Export | Fidelity & Notes |
|---|---|---|---|
| **`.vsdx`** | Yes | Yes | Full OPC relationships, master inheritance, local overrides, page Y inversion at 96 px/in, glued connectors |
| **`.drawio`** | Yes | Yes | Raw `mxGraphModel` and multi-page `mxfile` (plain and compressed Base64 + bounded raw DEFLATE + URI decode) |
| **`.lucid`** | Yes | Yes | Standard Import v1 JSON and ZIP (`document.json`) with pages, shapes, groups, layers, and safe text styles |
| **Mermaid** | Yes | Yes | All 5 dialects (`flowchart`, `sequenceDiagram`, `erDiagram`, `classDiagram`, `stateDiagram`) with zero runtime eval |
| **SVG** | Yes | Yes | Allowlisted geometry/text import; standalone scene-generated SVG export |
| **JSON** | Yes | Yes | Native `SchemaVersion: 2` round-trip with reference-only data cards (zero cached live results) |
| **PDF / PNG** | No | PDF (L0) / PNG (L1) | Multi-page vector PDF in L0; `@2x` Canvas 2D PNG in browser L1 (`PNG_BROWSER_ONLY` on server) |

---

## 4. Collaboration, Agent Tools & Frozen FLS Security

- **Leaf Collaboration Room (`RoomKind: 'diagram'`)**: Keyed `Y.Map` roots (`diagramMeta`, `pages`, `layers`, `nodes`, `edges`, `groups`, `annotations`) in `ArtifactCollaborationServer`, server-owned `meta` and `suggestions` maps, bounded Awareness payloads (`<= 16 KiB`), pure deterministic `MaterializeDiagram` convergence (suppressing orphan edges, lifting children of deleted groups, breaking parent cycles at greatest canonical key), and scoped selective undo (`local` origin).
- **`DiagramToolLibrary` & Opt-In Parent Inheritance**: Every `ArtifactToolDefinition` requires typed `Mutates: boolean` and `Permission`. `Diagram` (`ParentID: JSON`) inherits only `JSON`'s four read-only `json_*` inspection tools; `Workflow` (`ParentID: Diagram`) inherits only read-only visual inspection/export tools projected via `ProjectWorkflowToDiagram({ SafeLabelsOnly: true })` and restricts all draft/visual mutations to authenticated `Agent Manager` (`isEditor: true`).
- **Frozen Embed Masking (`ProjectDiagramForFreeze`)**: Live `EntityView` / `SavedQuery` / `Artifact` cards enforce viewer-scoped RLS + FLS at render time and are **always** masked as `"Restricted card"` inside signed frozen snapshots — zero live KPI values, card source IDs, or Workflow prompts/conditions/mappings ever enter shared frozen bytes.

---

## 5. L1 Vanilla DOM & L2A Angular Usage

### Vanilla DOM / React / Svelte (`@memberjunction/diagram-core/dom`)

```typescript
import '@memberjunction/diagram-core/standalone.css';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import { MJDiagramCanvasController } from '@memberjunction/diagram-core/dom';

const documentModel: DiagramDocument = {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: 'icf-judging-flow',
    Title: 'ICF Artisan Cup Judging',
    Direction: 'vertical',
    DefaultRouting: 'orthogonal',
    Pages: [{ ID: 'page-1', Name: 'Judging', Order: 0 }],
    Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
    Groups: [
        { ID: 'phase-1', Kind: 'group', Label: '1. Flight Intake', Position: { X: 40, Y: 40 }, Size: { Width: 360, Height: 220 }, PageID: 'page-1', LayerID: 'layer-1' },
    ],
    Nodes: [
        { ID: 'start', Kind: 'start-end', Label: 'Receive Flight', Position: { X: 100, Y: 104 }, Size: { Width: 240, Height: 84 }, GroupID: 'phase-1', PageID: 'page-1', LayerID: 'layer-1', Ports: [{ ID: 'start:out', Direction: 'output', Side: 'bottom' }] },
        { ID: 'check', Kind: 'decision', Label: 'Complete Dossier?', Position: { X: 100, Y: 332 }, Size: { Width: 240, Height: 100 }, PageID: 'page-1', LayerID: 'layer-1', Ports: [{ ID: 'check:in', Direction: 'input', Side: 'top' }, { ID: 'check:out', Direction: 'output', Side: 'bottom' }] },
    ],
    Edges: [
        { ID: 'e1', SourceNodeID: 'start', TargetNodeID: 'check', Label: 'Verify Entries', PageID: 'page-1', LayerID: 'layer-1' },
    ],
};

const controller = new MJDiagramCanvasController(hostElement, {
    Document: documentModel,
    ShowToolbar: true,
    ShowPalette: true,
    ShowMinimap: true,
    ShowGrid: true,
});
```

### Angular Standalone Studio (`@memberjunction/ng-diagram-studio`)

```html
<mj-diagram-studio
    [Document]="diagramDocument"
    [ReadOnly]="!canEdit"
    [Collaborators]="activeCollaborators"
    [Suggestions]="pendingVisualSuggestions"
    (OperationsRequested)="OnApplyOperations($event)"
    (ExportRequested)="OnExport($event)">
</mj-diagram-studio>
```

---

## 6. Live Showcase Gallery (`@2x`)

### Light Mode — Obstacle-Avoiding Orthogonal Routing, Swimlanes & Stencils

![Diagram Core light mode canvas with swimlanes, decision diamond, database cylinders, rounded orthogonal elbows, palette, and minimap](images/diagram-core/01-diagram-core-light-orthogonal.png)

### Dark Mode — Semantic `--mj-*` Token Fidelity

![Diagram Core dark mode canvas with semantic dark tokens, obstacle-avoiding orthogonal connectors, and collision-free labels](images/diagram-core/02-diagram-core-dark-orthogonal.png)

### Vertical Top-to-Bottom (`TB`) Hierarchical Auto-Layout

![Diagram Core vertical TB hierarchical auto-layout with Dagre label-aware rank gutters and database cylinder](images/diagram-core/03-diagram-core-vertical-tb-layout.png)

### Angular Integration — `<mj-flow-editor>` Inside Workflow Studio

![Angular mj-flow-editor inside Workflow Studio powered by diagram-core obstacle-avoiding orthogonal routing](images/diagram-core/04-angular-flow-editor-integration.png)

---

## 7. Estate Adoption: ERD & Hierarchy Canvas

### Entity Relationship Diagram (`@memberjunction/ng-entity-relationship-diagram`)

`<mj-erd-diagram>`, `<mj-entity-erd>`, and `<mj-erd-composite>` (hosting Entity Admin, Database Designer Preview, and the Entity form Relationships tab) preserve rich Angular/SVG table-field cards (PK/FK badges, column types, expand/collapse, FLS-filtered field rows) and crow's-foot cardinality markers while delegating:

- **Corridor-indexed A\* orthogonal FK routing**: `DiagramObstacleSpatialIndex`, `BuildGroupHeaderObstacleRects`, row-pinned Hanan visibility axes, terminal marker clearance, and incremental `DiagramRouteCache` invalidation keep degraded rates at or below 2% even on 1,000-table / 10-schema / 1,500-link grids.
- **Shaded SQL Schema groups, minimap, alignment & magnetic snap**: SQL `schemaName` bands map to `DiagramGroup` containers; interactive drag snapping (`ComputeAlignmentGuides`), alignment/distribution (`AlignDiagramNodes` / `DistributeDiagramNodes`), and viewport fit/zoom delegate to `@memberjunction/diagram-core`.
- **Multi-format authorized exports**: `.vsdx`, `.drawio`, Mermaid `erDiagram`, standalone concrete-palette SVG, browser Canvas 2D PNG, and native JSON project strictly through authorized visible fields.

### Hierarchy Canvas (`@memberjunction/display-core` & `@memberjunction/ng-hierarchy-canvas`)

`HierarchyLayoutEngine` (`L0`), `MJHierarchyController` (`L1`), `<mj-hierarchy-canvas>` (`L1A`), `<mj-hierarchy-tree>` (`L3A`), `<mj-hierarchy-data-renderer>` (`L2A`), and the 15 registered `HIERARCHY_FORM_PANELS` (`L4A`) delegate TB/LR placement, orthogonal connector routing, viewport fit/zoom, explicit Department/Division group sizing, and exports to `@memberjunction/diagram-core`:

- **TB/LR placement & orthogonal routing**: `ComputeDiagramHierarchyPlacement` delegates `'top-to-bottom'` and `'left-to-right'` layouts to `ComputeHierarchicalLayout` and routes parent-to-child links via `ComputeDiagramRoutes`, while keeping radial ring placement, multi-root forests, cycle breaking, subtree focus, and path-search ancestor expansion intact.
- **Explicit Department/Division groups**: Pass host-supplied `HierarchyGroupDescriptor[]` via `[Groups]` (never inferred from node label text). `ProjectHierarchyGroups` sizes nested Division/Department containers bottom-up via `AutoSizeDiagramGroups` and preserves selected/focused node identity across relayouts.
- **Concrete SVG & browser PNG export**: `ExportHierarchyAsSvg` and `ExportHierarchyAsPng` (plus `<mj-hierarchy-canvas>` `ExportAsSVG()` / `ExportAsPNG()` and cancelable `(ExportRequested)` toolbar actions) render from `BuildDiagramScene` with resolved semantic design tokens and zero unresolved `var(--*)` references.

---

## 8. Whiteboard & Knowledge Graph Synergy

For **MJ Whiteboard** native `Diagram` / `Workflow` embedded widgets (`WhiteboardArtifactItem`, `WhiteboardWidgetBroker` native factories, slot-bound signed frozen fallbacks, shared orthogonal obstacle-avoiding card connectors, and magnetic alignment snap guides) and **Knowledge Hub** 1-click **"Send Subgraph to MJ Diagram"** (accessible keyboard/pointer multiselect, scope preview, allowlisted DTO conversion, creation-time reauthorization, single-flight double-click guard, and Library deep-link retry), see the **[MJ Diagrams — Whiteboard & Knowledge Graph Synergy Guide](DIAGRAM_SYNERGY_GUIDE.md)**.

---

## 9. Related Guides

- **[MJ Diagrams Guide](MJ_DIAGRAMS_GUIDE.md)** — Flagship end-to-end guide to MJ Diagrams inside Library: sovereign `MJ: Artifacts` JSON + CRDT storage, geometric stencils, Canvas Grid toggle, Edit/Suggest/Clean Preview modes, Live Data-Bound ERDs & FLS Org Charts, AI two-way diagramming, and Angular + React 19 parity.
- **[Docs, Sheets, Slides, Diagrams & Library Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md)** — Full 4-pillar (+ Media) collaborative office suite, Yjs collaboration rooms, `DiagramToolLibrary`, frozen FLS embeds, and Library transfer.
- **[Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md)** — Unified Workflow Studio authoring, decorative annotation palette, and the permanent Shipped Workflow Visual Quality SOP.
- **[Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md)** — Editable custom ERDs, live data-bound entity/org-chart diagrams, React parity, and ICF examples.
- **[MJ Diagrams — Whiteboard & Knowledge Graph Synergy Guide](DIAGRAM_SYNERGY_GUIDE.md)** — Native Whiteboard Diagram/Workflow widgets, shared orthogonal connectors, snap guides, and 1-click Knowledge Hub "Send Subgraph to MJ Diagram".
