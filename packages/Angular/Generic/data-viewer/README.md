# @memberjunction/ng-data-viewer

> **Layer `L2A` (Source-Agnostic Angular Display Orchestrator)** — **One `<mj-data-viewer>` component powering BOTH `<mj-entity-viewer>` (`MJ: User Views`) AND `<mj-query-viewer>` (`MJ: Queries`) across all 13+ modalities, Master-Detail, Form Contributions, and Bidirectional View ↔ Query Drill-Downs.**

![People 360 — 3-Tier Relational Master-Detail rendered by @memberjunction/ng-data-viewer with stepped tree-branch rails and snug heights](../../../../guides/assets/viewing-and-queries/master-detail-3tier-snug-nesting.png)

---

## Architecture (`L2A` Single Source of Truth — Zero Split-Brain Between Views & Queries)

```mermaid
flowchart TB
    L0L1["@memberjunction/display-core (L0 + ./dom L1)\n13 Engines · 14 Vanilla DOM Controllers · WCAG 2.1 AA · Layer X-Ray"]
    VC["@memberjunction/viewing-core (L2)\nIMJDatasetSchema · Inbound FKs · Grain Analyzer · Interop Compiler"]

    subgraph DV["@memberjunction/ng-data-viewer (L2A — Source-Agnostic Angular)"]
        COMP["<mj-data-viewer>\nDynamic 13-Modality Switcher · FLS/FK Guard · Cancelable Before*/After* Events"]
        REND["13 PascalCase IDataRenderer Components\nGrid · Cards · Kanban · Chart · Pivot · Timeline · Gantt\nCalendar · Map · Cluster · TagCloud · Graph · Hierarchy"]
        COMP_MD["GridRowDetailComposer & FormContributionDetailHost\n3-Tier Nesting · Saved Views · Parameterized Queries · Form Contributions"]
        PROP["<mj-master-detail-prop-sheet>\nShared Schema-Driven Grain Pill · 1-Click Recommendations · Binding Mapper · Test on Row 1"]
    end

    L0L1 --> DV
    VC --> DV
    DV --> EV["L3A: @memberjunction/ng-entity-viewer\n(<mj-entity-viewer> · <mj-view-workspace>)"]
    DV --> QV["L3A: @memberjunction/ng-query-viewer\n(<mj-query-viewer>)"]
```

---

## Key Components & Exports

| Export | Selector / Type | Responsibility |
|---|---|---|
| `DataViewerComponent` | `<mj-data-viewer>` | Source-agnostic Angular host orchestrating all 13+ display modalities over `IMJDatasetSchema`, canonical `IDisplayConfiguration`, FLS/FK enforcement, and synchronous cancelable `Before*` / `After*` events |
| `MasterDetailPropSheetComponent` | `<mj-master-detail-prop-sheet>` | Unified schema-driven property sheet shared identically by Views and Queries: displays detected Row Grain (`G1a`/`G1b`/`G2`/`G3`), ranked 1-click recommendations, Visual Binding Pill Mapper, live dual-dialect `Test on Row 1` preview, and `DrilldownTargetMode` for Chart/Pivot/Map slices |
| `GridRowDetailComposerComponent` | `<mj-grid-row-detail-composer>` | Renders multi-tab or stacked Master-Detail panels (`record-overview`, `form-contribution`, `related-view`, `related-query`), passes `ParentQueryParameters`, enforces generalized cycle/depth guards, and auto-measures snug inner heights |
| `FormContributionDetailHostComponent` | `<mj-form-contribution-detail-host>` | Mounts compiled `BaseFormPanel` and metadata Form Contributions inside Grid rows (for both Views and `entityAnchor`-keyed Queries) via decoupled `BaseFormDetailContributionDriver` |
| `DataViewTypeRegistry` | Registry | Dynamic registry for all 13 built-in `IDataRenderer` components plus custom third-party renderers & legacy `IViewRenderer` bridging |

![Visual Binding Pill Mapper and Test on Row 1 inside <mj-master-detail-prop-sheet>](../../../../guides/assets/viewing-and-queries/query-drawer-binding-mapper-sql-test.png)

---

## Installation

```bash
pnpm add @memberjunction/ng-data-viewer @memberjunction/viewing-core @memberjunction/display-core
```

---

## Quick Start (Angular)

```html
<mj-data-viewer
  [Schema]="datasetSchema"
  [Data]="rows"
  [DisplayConfiguration]="displayConfig"
  [ShowToolbar]="true"
  [ShowViewSwitcher]="true"
  (BeforeViewTypeSwitch)="onBeforeSwitch($event)"
  (DisplayConfigurationChange)="onConfigChanged($event)"
  (DrilldownNavigateRequested)="onOpenFullTarget($event)"
  (ConfigureDrilldownRequested)="onOpenDrilldownDrawer($event)">
</mj-data-viewer>
```

---

## Related Guides & Packages

- **[User Views & Data Explorer Architecture Guide](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System & Master-Detail showcase
- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — Bidirectional View ↔ Query interoperability & `<mj-master-detail-prop-sheet>`
- [`@memberjunction/display-core`](../../../UI/display-core/README.md) — L0/L1 Pure Display Core
- [`@memberjunction/viewing-core`](../../../UI/viewing-core/README.md) — L2/L3 Viewing & Interop Runtime
- [`@memberjunction/ng-entity-viewer`](../entity-viewer/README.md) — L3A Entity View wrapper
- [`@memberjunction/ng-query-viewer`](../query-viewer/README.md) — L3A Stored Query wrapper
