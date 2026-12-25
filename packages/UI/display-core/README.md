# @memberjunction/display-core

> **Layer `L0` (Pure Headless Core) + Layer `L1` (`./dom` Vanilla DOM Controllers)** — **Zero MemberJunction runtime. Zero Angular. Zero React. Zero `dhtmlx-gantt`. Zero AG Grid Enterprise.**
>
> The universal display engine behind all **13+ MemberJunction data modalities**, powering Angular (`@memberjunction/ng-data-viewer`), React (`@memberjunction/display-react`), Vanilla JS/TS apps, and AI-authored `ComponentSpec`s from **one shared codebase**.

![Pivot Conditional Formatting — Dark Mode Column-Specific Data Bars and Medal Icons](../../../guides/assets/viewing-and-queries/pivot-dark-databars-icons.png)

---

## Architecture (`L0` Projection Math → `L1` Vanilla DOM → `L1A`/`L1R` Thin Wrappers)

```mermaid
flowchart TB
    L0["@memberjunction/display-core (L0 — Pure TS)\nIDatasetSchema · IDisplayConfiguration · SmartDefaults\n13 Projection & Layout Engines · PivotConditionalFormat · MasterDetail · CPM Gantt · KeyboardMap"]
    DOM["@memberjunction/display-core/dom (L1 — Vanilla DOM)\n14 Production Controllers + MJDrilldownTabsPaneController\n0px Tree-Branch Detail Rail · WCAG 2.1 AA · DEV Layer X-Ray (Ctrl+Shift+L)"]
    CSS["Design Tokens & Shared CSS\n./display-tokens.css · ./display-widgets.css · ./styles/*"]

    L0 --> DOM
    CSS --> DOM
    DOM --> NG["Angular L1A / L2A\n@memberjunction/ng-data-viewer"]
    DOM --> RE["React L1R\n@memberjunction/display-react"]
    DOM --> VA["Vanilla JS / Web Components / Svelte"]
```

---

## What Ships Inside

| Subpath | Layer | Contents |
|---|---|---|
| `@memberjunction/display-core` | `L0` | `IDatasetSchema`, `IDisplayConfiguration`, 13 modality config schemas, `ResolveSmartDisplayDefaults`, `EvaluateDisplayAvailability`, all 13 projection engines, `MasterDetailEngine`, `PivotConditionalFormatEngine`, `DrilldownTabsEngine`, `KeyboardMap` |
| `@memberjunction/display-core/dom` | `L1` | 14 production Vanilla DOM controllers (`MJDataGridController`, `MJCardGalleryController`, `MJKanbanController`, `MJChartController`, `MJPivotController`, `MJTimelineController`, `MJGanttController`, `MJCalendarController`, `MJMapController`, `MJClusterScatterController`, `MJWordCloudController`, `MJGraphController`, `MJHierarchyController`, `MJTreeController`) + `MJDrilldownTabsPaneController` + DEV `LayerXRay` (`Ctrl+Shift+L`) |
| `@memberjunction/display-core/events` | `L0` | Canonical `MJEventArgs` & `MJCancellableEventArgs` (re-exported from `@memberjunction/ui-primitives-core/core`) |
| `@memberjunction/display-core/display-tokens.css` | `L0` | Semantic `--mj-*` Light & Dark design tokens |
| `@memberjunction/display-core/display-widgets.css` | `L1` | Shared widget styles, WCAG 2.1 AA focus & contrast layer, `0px`-aligned tree-branch Master-Detail rail |

---

## Flagship Capabilities

- **13+ Display Modalities from One Engine:** Grid, Cards, Kanban, Chart (9 chart types including Dual-Axis Combo & Scatter w/ OLS trendline), Pivot, Centered Split Timeline, **Pure MJ Gantt** (deterministic Critical Path Method & WBS rollups), Calendar, Map (Choropleth, Canvas Heatmap, Points), Cluster, Word Cloud, Graph, Hierarchy, and TreeView.
- **Declarative Pivot Conditional Formatting (`PivotConditionalFormatEngine`):** Color scales, column-specific data bars, explicit value ranges, and semantic medal/status icon sets in both Light & Dark modes.
- **`0px`-Aligned Collapsible Master-Detail Rail (`MJDataGridController`):** Clean resting-dot tree-branch gutter rail with click-anywhere collapse, snug auto-measured nested detail heights, and generalized `${TargetKind}::${TargetId}::${BindingFingerprint}` cycle & depth guarding.
- **WCAG 2.1 AA Built In:** Every L1 controller implements `KeyboardMap`, roving tabindex, `aria-live` announcements via singleton `LiveAnnouncer`, and high-contrast focus rings.
- **DEV-Only 10px Nested Layer X-Ray (`Ctrl+Shift+L`):** Visualizes `L5 → L3A/L2R → L2A → L1A/L1R → L1` architectural boundaries live with zero layout drift when toggled off.

![10px Nested Layer X-Ray on Angular MJExplorer — L3A to L2A to L1A to L1 frames with Legend HUD](../../../guides/assets/viewing-and-queries/xray-angular-explorer.png)

---

## Installation

```bash
pnpm add @memberjunction/display-core
```

---

## Quick Start (Pure Vanilla TypeScript — Zero Framework!)

```typescript
import '@memberjunction/display-core/display-tokens.css';
import '@memberjunction/display-core/display-widgets.css';
import {
  type IDatasetSchema,
  ResolveSmartDisplayDefaults,
} from '@memberjunction/display-core';
import { MJDataGridController, MJPivotController } from '@memberjunction/display-core/dom';

const schema: IDatasetSchema = {
  Name: 'Orders',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', Type: 'string', IsPrimaryKey: true },
    { Name: 'OrderNumber', DisplayName: 'Order #', Type: 'string' },
    { Name: 'Region', DisplayName: 'Region', Type: 'string' },
    { Name: 'TotalGross', DisplayName: 'Total', Type: 'number', Format: 'currency' },
  ],
};

// 1. Auto-resolve smart defaults for any modality
const defaults = ResolveSmartDisplayDefaults(schema);

// 2. Mount an L1 Vanilla DOM DataGrid with cancelable Before* events
const grid = new MJDataGridController(document.getElementById('grid-host')!, {
  Schema: schema,
  Data: rows,
  Config: defaults.Grid,
});

grid.On('BeforeRowSelect', (args) => {
  if (args.Row['Locked']) args.Cancel = true;
});

// 3. Or mount a Pivot Table with declarative data bars & medal icons
const pivot = new MJPivotController(document.getElementById('pivot-host')!, {
  Schema: schema,
  Data: rows,
  Config: {
    rowFields: ['Region'],
    valueFields: [{ field: 'TotalGross', aggregation: 'sum' }],
  },
});
```

---

## Related Guides & Packages

- **[User Views & Data Explorer Architecture Guide](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Complete `L0 → L5` Viewing System showcase & architecture
- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — All 13+ saved Query modalities & bidirectional drill-downs
- **[Viewing Components & `ComponentSpec` API Guide](../../../guides/VIEWING_COMPONENTS_API_GUIDE.md)** — Full L0–L3 props, methods & TSX/JSX recipes
- **[UI Layering Guide](../../../guides/UI_LAYERING_GUIDE.md)** — `L0 → L5` layer rules & dependency boundaries
- [`@memberjunction/display-react`](../display-react/README.md) — L1R React wrappers over `@memberjunction/display-core/dom`
- [`@memberjunction/viewing-core`](../viewing-core/README.md) — L2/L3 MJ-aware viewing & interoperability runtime
- [`@memberjunction/ng-data-viewer`](../../Angular/Generic/data-viewer/README.md) — L2A Angular `<mj-data-viewer>` host
