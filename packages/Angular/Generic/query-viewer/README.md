# @memberjunction/ng-query-viewer

> **Layer `L3A` (Angular Stored Query Viewer, 13-Modality Display Host & SQL Composition Explorer)** — **Zero Explorer routing dependencies. Renders any `MJ: Queries` record across all 13+ interactive display modalities with parameter forms, clickable `{{query:"..."}}` composition lineage, and Bidirectional View ↔ Query Drill-Downs.**

![Canonical Member Directory Query Grid expanded to live Order History Saved View with BillToPersonID provenance pill](../../../../guides/assets/viewing-and-queries/query-to-saved-view-orders.png)

---

## Architecture

```mermaid
flowchart TB
    QE["QueryEngine & RunQuery\n@memberjunction/core-entities"]
    VC["@memberjunction/viewing-core (L2/L3)\nQuerySchemaAdapter · SavedQueryDataSource\nAnalyzeDatasetGrain · DiscoverDrilldownTargets · Binding Compilers"]
    DV["@memberjunction/ng-data-viewer (L2A)\n<mj-data-viewer> (13+ Modalities) · <mj-master-detail-prop-sheet>"]

    subgraph QV["@memberjunction/ng-query-viewer (L3A)"]
        MAIN["<mj-query-viewer>\nSaved DisplayState · Configure Display & Drill-Downs Drawer · Full-Tab Handoffs"]
        PARAM["<mj-query-parameter-form>\nTyped Nunjucks Parameter Inputs"]
        SQL["<mj-query-sql-viewer>\nSyntax Highlighting & Clickable {{query:'...'}} Composition Drawer"]
        DIAG["<mj-query-info-panel> · <mj-query-diagnostics> · <mj-query-refresh-report>"]
    end

    QE --> VC --> DV --> QV
```

---

## Flagship Capabilities

- **All 13+ Saved Query Display Modalities (`ViewTypeID` + `DisplayState`):** Open any stored query straight into Grid, Chart, Pivot (with conditional formatting), Spatial Map (`@memberjunction/geo-maps`), Centered Split Timeline, Kanban, Cards, Calendar, Gantt, Cluster, Tag Cloud, Graph, or Hierarchy — and persist display settings directly back to `MJ: Queries`.
- **Built-In `Configure Display & Drill-Downs` Drawer (`<mj-master-detail-prop-sheet>`):** Automatically detects the query's **Row Grain** (`G1a` Canonical Single-Entity, `G1b` Multi-Entity Join, `G2` Dimension/Time-Bucket Aggregation, `G3` Computed Projection), suggests 1-click ranked drill-downs (Views, Parameterized Queries, and Form Contributions via `entityAnchor`), provides the **Visual Binding Pill Mapper**, and verifies live dual-dialect SQL Server & PostgreSQL `PlatformSQL` with **`Test on Row 1`**.
- **Bidirectional View ↔ Query Interoperability & Chart Click-Drilldown:** Expand Query rows into live Saved Views, child Queries (with `parent-param` pass-through), or BizApps Form Contributions — and click bars on aggregated Chart Queries to drill straight into detail records (or click **`Connect a Detail View or Query →`** to wire one in seconds).
- **Shared SQL Viewer (`<mj-query-sql-viewer>`):** Highlights and hyperlinks every `{{query:"Category/Name"}}` composition token for instant nested lineage inspection across Query Browser, Query Form, Info Panels, and Artifacts.
- **Excel Export & Query Diagnostics:** Built-in `open-in-excel` export, execution diagnostics, and query refresh reporting.

![Configure Display and Drill-Downs Drawer with Multi-Entity Join Grain Pill and 520 recommendations](../../../../guides/assets/viewing-and-queries/query-drawer-grain-recommendations.png)

![Aggregated Chart Query Click-Drilldown with color-matched tab and 1-click Connect a Detail View or Query CTA](../../../../guides/assets/viewing-and-queries/query-chart-click-connect-cta.png)

---

## Installation

```bash
pnpm add @memberjunction/ng-query-viewer
```

---

## Quick Start

### Module Import

```typescript
import { QueryViewerModule } from '@memberjunction/ng-query-viewer';

@NgModule({
  imports: [QueryViewerModule],
})
export class AnalyticsModule {}
```

### Template Usage

```html
<mj-query-viewer
  [QueryId]="selectedQueryId"
  [AutoRun]="true"
  [ShowToolbar]="true"
  [ShowParameterPanel]="true"
  (EntityLinkClick)="onOpenEntityRecord($event)"
  (OpenFullViewRequested)="onOpenFullView($event)"
  (OpenFullQueryRequested)="onOpenFullQuery($event)">
</mj-query-viewer>
```

### Standalone SQL Composition Viewer (`<mj-query-sql-viewer>`)

```html
<mj-query-sql-viewer
  [SQL]="query.SQL"
  [Query]="query"
  (CompositionQueryClick)="onInspectComposedQuery($event)">
</mj-query-sql-viewer>
```

---

## Components & Exported Utilities

| Export | Selector / Kind | Purpose |
|---|---|---|
| `QueryViewerComponent` | `<mj-query-viewer>` | Full query execution & 13-modality display host with parameter panel, `Configure Display & Drill-Downs` drawer, and entity/view/query navigation events |
| `QueryParameterFormComponent` | `<mj-query-parameter-form>` | Auto-generated typed parameter inputs from `MJ: Query Parameters` |
| `QuerySqlViewerComponent` | `<mj-query-sql-viewer>` | Syntax-highlighted SQL viewer with clickable `{{query:"..."}}` composition inspector |
| `QueryDataGridComponent` | `<mj-query-data-grid>` | Dedicated query results grid with entity-link detection & Excel export |
| `QueryRowDetailComponent` | `<mj-query-row-detail>` | Row detail inspector panel for query results |
| `QueryInfoPanelComponent` | `<mj-query-info-panel>` | Metadata, parameters, entities, and composition dependencies drawer |
| `QueryPivotComponent` | `<mj-query-pivot>` | Query pivot analysis component & compute helpers |
| `QueryDiagnosticsComponent` | `<mj-query-diagnostics>` | Timing, cache-hit, and row-count execution telemetry |
| `QueryRefreshReportComponent` & `QueryRefreshDialogComponent` | Components | Bulk query metadata/field refresh progress & diagnostics |
| `ResolveQueryByCompositionPath` | Helper | Resolves `{{query:"Category/Sub/Name"}}` composition paths via `QueryEngine` |

---

## Related Guides & Packages

- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — Complete visual guide to Saved Query modalities, Query Builder & Bidirectional Drill-Downs
- **[MJ Query Language v1](../../../../guides/MJ_QUERY_LANGUAGE.md)** — Complete Nunjucks SQL template & `{{query:"..."}}` composition specification
- **[User Views & Data Explorer Architecture Guide](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System showcase
- [`@memberjunction/ng-data-viewer`](../data-viewer/README.md) — L2A `<mj-data-viewer>` & `<mj-master-detail-prop-sheet>`
- [`@memberjunction/viewing-core`](../../../UI/viewing-core/README.md) — L2/L3 Grain Analyzer, Discovery Engine & Binding Compilers
- [`@memberjunction/ng-entity-viewer`](../entity-viewer/README.md) — L3A Entity View sibling package
