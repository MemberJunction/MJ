# @memberjunction/display-react

> **Layer `L1R` (Pure React / Next.js Display Widget Library)** — **Zero `@angular/*`. Zero `@memberjunction/core*`. Zero `dhtmlx-gantt`. Zero AG Grid Enterprise.**
>
> All **13+ production data display modalities** (+ `RecordCard`, `TreeView`, and `DrilldownTabsPane`) as thin, idiomatic React components over `@memberjunction/display-core/dom` — giving React & Next.js apps 100% visual, Master-Detail, Pivot conditional formatting, WCAG 2.1 AA, and Layer X-Ray parity with Angular MJExplorer.

![React Display Showcase — Live MJAPI DataGrid inheriting exact L1 0px-aligned tree-branch Master-Detail rail](../../../guides/assets/viewing-and-queries/react-showcase-master-detail-gutter.png)

---

## Architecture (Pure Containment Over `L1` DOM Controllers)

```mermaid
flowchart LR
    DC["@memberjunction/display-core (L0 + ./dom L1)\n14 Vanilla Controllers · WCAG 2.1 AA · Layer X-Ray"]
    HOOK["useL1Controller Hook\nLifecycle · Prop Diffing · Imperative Ref Handle · Event Bridge"]
    WIDGETS["@memberjunction/display-react (L1R)\n<DataGrid/> · <PivotTable/> · <ChartDisplay/> · <KanbanBoard/>\n<GanttChart/> · <MapDisplay/> · <TimelineFeed/> · <CalendarDisplay/>\n<CardGallery/> · <ClusterScatter/> · <WordCloud/> · <GraphDisplay/>\n<HierarchyTree/> · <TreeView/> · <DrilldownTabsPane/>"]

    DC --> HOOK --> WIDGETS
```

Because every React widget delegates rendering, keyboard navigation, `0px`-aligned Master-Detail gutters, Pivot conditional formatting, and Layer X-Ray to `@memberjunction/display-core/dom`, **fixes and polish land in React and Angular simultaneously**.

![10px Nested Layer X-Ray on React Display Showcase — L5 to L1R to L1 frames with Legend HUD](../../../guides/assets/viewing-and-queries/xray-react-showcase.png)

---

## Shipped React Components

| Component | Backing L1 Controller | Key Features |
|---|---|---|
| `<DataGrid />` | `MJDataGridController` | Virtualized table, clean headers, inline editing, **`0px`-aligned collapsible Master-Detail** (`renderRowDetail` slot), sticky totals |
| `<CardGallery />` & `<RecordCard />` | `MJCardGalleryController` | Magazine, Masonry, and Compact card layouts with cover/metric/badge roles |
| `<KanbanBoard />` | `MJKanbanController` | Swimlanes, WIP warning bands, numeric KPIs, drag-and-drop with cancelable `onBeforeCardMove` |
| `<ChartDisplay />` | `MJChartController` | 9 chart types (Bar, Stacked, H-Bar, Line, Area, Donut, Pie, Dual-Axis Combo, Scatter w/ OLS trendline) + `drilldownTarget` |
| `<PivotTable />` | `MJPivotController` | Field wells, subtotals, `% of Row/Col/Total`, **declarative color scales, per-column data bars, value ranges & medal icons** |
| `<TimelineFeed />` | `MJTimelineController` | Centered alternating Split Timeline & compact vertical feed |
| `<GanttChart />` | `MJGanttController` | 100% Pure MJ Gantt with CPM critical path, WBS rollups, drag-to-reschedule/resize |
| `<CalendarDisplay />` | `MJCalendarController` | Month, Week, Day, and Agenda views with multi-day spanning bars |
| `<MapDisplay />` | `MJMapController` | GeoJSON Regions Choropleth, Canvas Heatmap, Points & Clusters |
| `<ClusterScatter />` | `MJClusterScatterController` | K-Means/DBSCAN semantic scatter with 2D convex hulls |
| `<WordCloud />` | `MJWordCloudController` | Weighted categorical tag cloud with click drill-down |
| `<GraphDisplay />` | `MJGraphController` | Interactive force/radial node-link relationship explorer |
| `<HierarchyTree />` & `<TreeView />` | `MJHierarchyController`, `MJTreeController` | Org-chart/WBS visual hierarchies and keyboard-accessible tree lists |
| `<DrilldownTabsPane />` | `MJDrilldownTabsPaneController` | Color-matched multi-tab drill-down dock below Charts, Pivots, Maps, and Tag Clouds |

---

## Installation

```bash
pnpm add @memberjunction/display-react @memberjunction/display-core
```

---

## Quick Start (React / Next.js)

```tsx
import '@memberjunction/display-core/display-tokens.css';
import '@memberjunction/display-core/display-widgets.css';
import type { IDatasetSchema, DisplayRecord } from '@memberjunction/display-core';
import { DataGrid, PivotTable, ChartDisplay } from '@memberjunction/display-react';

export function OrdersDashboard({
  schema,
  rows,
}: {
  schema: IDatasetSchema;
  rows: DisplayRecord[];
}) {
  return (
    <DataGrid
      schema={schema}
      data={rows}
      config={{
        masterDetail: {
          enabled: true,
          layout: 'tabs',
          panels: [{ id: 'overview', type: 'record-overview', title: 'Order Summary' }],
        },
      }}
      onBeforeRowSelect={(args) => {
        console.log('Selecting row:', args.RowKey);
      }}
      renderRowDetail={({ row, rowKey }) => (
        <div className="order-detail-slot">Custom React detail for {String(row['OrderNumber'] ?? rowKey)}</div>
      )}
    />
  );
}
```

---

## Related Guides & Packages

- **[User Views & Data Explorer Architecture Guide](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System showcase
- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — Saved Query modalities & drill-downs
- [`@memberjunction/display-core`](../display-core/README.md) — L0/L1 underlying engines & Vanilla DOM controllers
- [`@memberjunction/forms-react`](../forms-react/README.md) — L2R zero-CodeGen React Entity Forms
- [`packages/React/display-showcase`](../../React/display-showcase/README.md) — Live L5R React Display + Forms Showcase app
