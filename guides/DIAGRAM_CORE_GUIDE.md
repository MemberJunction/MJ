# Diagram Core (`@memberjunction/diagram-core`) — L0/L1 Diagramming Engine & Canvas Guide

Framework-agnostic Lucidchart/Visio-caliber diagramming engine (`L0`) and interactive Vanilla DOM/SVG canvas controller (`L1`), with thin Angular L2 wrappers (`<mj-diagram-canvas>` mounting the L1 controller directly, and `<mj-flow-editor>` delegating all routing, layout, viewport, port normalization, and history math to L0 while retaining its Foblex interactive card shell for existing Workflows/Agent consumers).

---

## 1. Layering & Entry Points

| Layer | Package / Entry Point | Runtime Dependencies | Purpose |
|---|---|---|---|
| **L0** | `@memberjunction/diagram-core` | `@dagrejs/dagre`, `@memberjunction/ui-primitives-core/core` (zero DOM, zero framework, zero MJ runtime) | Typed graph model (`DiagramDocument`, `DiagramNode`, `DiagramEdge`, `DiagramGroup`), A* obstacle-avoiding orthogonal / curved / straight edge routing + `DiagramRouteCache`, label-aware hierarchical auto-layout, align/distribute/snap/group auto-sizing, viewport/marquee math, deep-cloning undo/redo `DiagramHistoryStack` + `DiagramDocumentStore`, versioned JSON/SVG/Mermaid export |
| **L1** | `@memberjunction/diagram-core/dom` + `@memberjunction/diagram-core/diagram-canvas.css` | Pure DOM/SVG + semantic `--mj-*` design tokens (zero Angular/React/Svelte, zero MJ runtime) | `MJDiagramCanvasController`: interactive zoom/pan/wheel-zoom-at-cursor, scalable dot grid, built-in stencil shapes (`process`, `decision`, `start-end`, `database`, `note`, `swimlane`, `group`, `custom`), interactive port drawing, marquee selection, alignment snap guides, minimap, optional toolbar/palette/status bar, WCAG 2.1 AA keyboard shortcuts + live announcements, `Before*`/`After*` cancelable events |
| **L2A / L3A** | `@memberjunction/ng-flow-editor` | Angular wrapper (`<mj-diagram-canvas>` standalone + exported in `FlowEditorModule`; `<mj-flow-editor>` delegating all routing/layout/viewport/history to `@memberjunction/diagram-core`) | Generic `<mj-diagram-canvas>` for any Angular screen; `<mj-flow-editor>`, `<mj-flow-agent-editor>`, Workflow Studio, Task Graph Editor, and Workflows Dashboard consume the same L0 engine |

---

## 2. L0 Headless API (`@memberjunction/diagram-core`)

### Graph Model & Canonical IDs

- **`DiagramDocument`**: `{ SchemaVersion, ID, Title, Direction, DefaultRouting, GridSize, Nodes, Edges, Groups, Metadata }`.
- **`CanonicalDiagramKey(id)` / `DiagramIdsEqual(a, b)` / `DiagramIdMap` / `DiagramIdSet`**: lowercases RFC-4122 UUIDs (and leading UUID prefixes on derived port IDs such as `<uuid>-output`) while preserving exact case for opaque non-UUID strings (`StepA` !== `stepa`).

### Edge Routing Engine

- **`ComputeOrthogonalRoute(request)`**: Visio/Lucidchart Manhattan A* router powered by a binary min-heap (`RoutingMinHeap`) over a Hanan visibility grid:
  - Prevents 180-degree port-stub reversals and shortens exit stubs against both tight facing gaps and real adjacent sibling cards so wires never penetrate sibling rectangles.
  - Builds quadratic Bézier rounded elbows (`BuildRoundedOrthogonalPath`), supports fan-out bus routing, validates final geometry against real obstacles (`Degraded: boolean`), and places edge labels via multi-candidate scoring (`SelectDiagramLabelAnchor`) aware of both obstacle cards and `OccupiedLabelRects`.
- **`ComputeCurvedRoute(request)`** and **`ComputeStraightRoute(request)`**: tangent-aligned smooth cubic Bézier and direct/waypoint routers.
- **`ComputeDiagramEdgeRoute(request)`**: dispatches `'orthogonal' | 'curved' | 'straight'`.
- **`ComputeDiagramRoutes(doc, options)`** & **`DiagramRouteCache`**: single authoritative batch pass plus spatial AABB invalidation cache so dragging a node on a dense 100+ node diagram reroutes only incident and intersected edges.

### Layout, Alignment, Snap & Groups

- **`ComputeHierarchicalLayout(nodes, edges, options)`** & **`EstimateDiagramEdgeLabelSize(label)`**: Dagre LR/TB layout followed by label-aware rank-gutter expansion so condition pills sit in open whitespace.
- **`AlignDiagramNodes(nodes, alignment)`** (`'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom'`) & **`DistributeDiagramNodes(nodes, axis)`** (`'horizontal' | 'vertical'`), skipping locked nodes.
- **`SnapPointToGrid(point, gridSize)`** & **`ComputeAlignmentGuides(movingRect, siblingRects, threshold)`** for magnetic dragging guides.
- **`ComputeGroupBoundsForChildren`**, **`AutoSizeDiagramGroups`**, and **`AutoLayoutDiagramDocument`** (cycle-safe container auto-sizing).

### Viewport, History & Export

- **`ComputeDocumentBounds`**, **`ComputeFitViewport`** (capped at `0.95` so small diagrams stay crisp), **`ScreenToCanvasPoint`**, **`CanvasToScreenPoint`**, **`ZoomViewportAtPoint`**, and **`ComputeMarqueeSelection`**.
- **`DiagramHistoryStack<T>`** (deep-cloning undo/redo stack) and **`DiagramDocumentStore`** (gesture transactions via `BeginTransaction`/`CommitTransaction`, copy/paste with remapped IDs & internal edge preservation, structural invariants).
- **`ValidateDiagramDocument`**, **`ExportDiagramToJson`** / **`ImportDiagramFromJson`** (versioned `SchemaVersion: 1`), **`ExportDiagramToSvg`** (standalone XML-escaped SVG), and **`ExportDiagramToMermaid`** (`flowchart LR`/`TD` with subgraphs and shape delimiters).

---

## 3. L1 Vanilla DOM / React / Svelte Usage (`@memberjunction/diagram-core/dom`)

Import the standalone stylesheet once in vanilla/React/Svelte hosts (`@memberjunction/diagram-core/standalone.css`, which bundles `@memberjunction/ui-primitives-core/styles/tokens.css` + `diagram-canvas.css`), or import `@memberjunction/diagram-core/diagram-canvas.css` directly in hosts that already load MemberJunction's semantic design tokens:

```typescript
// Standalone host (bundles MJ --mj-* semantic design tokens + diagram styles):
import '@memberjunction/diagram-core/standalone.css';
// Or in hosts that already import @memberjunction/ui-primitives-core/styles/tokens.css:
// import '@memberjunction/diagram-core/diagram-canvas.css';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { MJDiagramCanvasController } from '@memberjunction/diagram-core/dom';

const documentModel: DiagramDocument = {
    ID: 'order-architecture',
    Title: 'Order Fulfillment Architecture',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    Groups: [
        { ID: 'lane-api', Kind: 'swimlane', Label: 'API Layer', Position: { X: 20, Y: 20 }, Size: { Width: 560, Height: 220 } },
    ],
    Nodes: [
        { ID: 'start', Kind: 'start-end', Label: 'Order Webhook', Position: { X: 60, Y: 90 }, Size: { Width: 170, Height: 64 }, GroupID: 'lane-api', Ports: [{ ID: 'start-out', Direction: 'output', Side: 'right' }] },
        { ID: 'check', Kind: 'decision', Label: 'In Stock?', Position: { X: 340, Y: 72 }, Size: { Width: 180, Height: 104 }, GroupID: 'lane-api', Ports: [{ ID: 'check-in', Direction: 'input', Side: 'left' }, { ID: 'check-out', Direction: 'output', Side: 'right' }] },
        { ID: 'db', Kind: 'database', Label: 'Orders DB', Subtitle: 'PostgreSQL', Position: { X: 680, Y: 72 }, Size: { Width: 184, Height: 108 }, Ports: [{ ID: 'db-in', Direction: 'input', Side: 'left' }] },
    ],
    Edges: [
        { ID: 'e1', SourceNodeID: 'start', TargetNodeID: 'check', Label: 'Validate' },
        { ID: 'e2', SourceNodeID: 'check', TargetNodeID: 'db', Label: 'Reserve inventory' },
    ],
};

const controller = new MJDiagramCanvasController(hostElement, {
    Document: documentModel,
    ShowToolbar: true,
    ShowPalette: true,
    ShowMinimap: true,
    ShowGrid: true,
});

const unsubscribe = controller.On('BeforeDelete', (args) => {
    if (args.Selection.NodeIDs.includes('db')) {
        args.Cancel = true;
        args.CancelReason = 'Primary database node is protected.';
    }
});

// Clean teardown
unsubscribe();
controller.Destroy();
```

### Keyboard & Accessibility Contract (WCAG 2.1 AA)

- Native `<button type="button">` toolbar/palette controls, semantic `role="application"` canvas with polite `aria-live` status announcements, and `:focus-visible` rings backed by `--mj-focus-ring-color`.
- Shortcuts (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+C`, `Ctrl/Cmd+V`, `Ctrl/Cmd+A`, `Delete`/`Backspace`, Arrow nudge / `Shift+Arrow`, `Space` temporary pan, `+`/`-`/`0`, `Escape`) are automatically suppressed whenever focus is inside an `<input>`, `<textarea>`, `<select>`, or `contentEditable` element.
- Keyboard-only connection creation: focus a source node, press **`C`**, move focus to the target node, and press **`Enter`** (or **`Escape`** to cancel).

---

## 4. Angular Usage (`<mj-diagram-canvas>` & `<mj-flow-editor>`)

`MJExplorer` imports `@memberjunction/diagram-core/diagram-canvas.css` globally in `packages/MJExplorer/src/styles.scss`. Any Angular component or dashboard can embed the standalone `<mj-diagram-canvas>` component (also exported from `FlowEditorModule` in `@memberjunction/ng-flow-editor`):

```html
<mj-diagram-canvas
    [Document]="architectureDiagram"
    [RoutingStyle]="'orthogonal'"
    [ShowPalette]="true"
    [ShowMinimap]="true"
    (BeforeDelete)="OnBeforeDelete($event)"
    (DocumentChanged)="OnDiagramChanged($event)">
</mj-diagram-canvas>
```

`<mj-flow-editor>`, `<mj-flow-agent-editor>`, Workflow Studio, Task Graph Editor, and the Workflows Dashboard retain Foblex card rendering for backward compatibility while delegating obstacle-avoiding orthogonal routing (`ObstacleAvoidingOrthogonalConnectionBuilder` + `ComputeDiagramRoutes`), label-aware Dagre layout (`FlowLayoutService` / `ComputeLabelAwareFlowLayout`), directional port normalization (`NormalizeNodePortsForDirection`), viewport fit and click-placement math (`ComputeCappedFitViewport` / `ComputeCanvasClickPlacement`), and deep-cloning undo/redo history (`FlowStateService`) directly to `@memberjunction/diagram-core`.

---

## 5. Estate Adoption: ERD & Hierarchy Canvas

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
