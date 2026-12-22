# `@memberjunction/display-react` (`L1R`)

Pure React / Next.js display widget library implementing all **13 built-in display modalities** (plus `RecordCard` and `TreeView`), powered directly by `@memberjunction/display-core` (`L0`).

## Guarantees

- **100% MJ-free (`mjUILayer: "L1R"`)**: Zero `@angular/*`, zero `@memberjunction/core*`, zero `@memberjunction/core-entities`, zero `dhtmlx-gantt`, zero AG Grid Enterprise.
- **Strict PascalCase public API**: Every prop, callback, imperative method, and event argument class follows MJ PascalCase naming with zero `any`.
- **Synchronous `MJCancellableEventArgs`**: Every `OnBefore*` callback receives a mutable `MJCancellableEventArgs` subclass; setting `args.Cancel = true` synchronously halts the pending operation (including drag/resize/move/link/expand/reparent).
- **Unified `forwardRef` Imperative Handle (`DisplayWidgetHandle`)**: All widgets expose `Refresh`, `FitToView`, `ZoomIn`, `ZoomOut`, `SelectItems`, `ClearSelection`, `ExpandAll`, `CollapseAll`, `Export`, `GetState`, and `ApplyState`.
- **WCAG 2.1 AA Accessibility**: Full keyboard equivalents for interactive drag/resize/move/link/expand/reparent operations, screen-reader `<table>` alternatives for visual modalities, ARIA roles/attributes, live-region announcements, focus-visible rings, semantic `--mj-display-*` tokens, and `prefers-reduced-motion` support.

## Widgets

| Modality | Component(s) |
| --- | --- |
| Grid | `DataGrid` (with master-detail expansion slot `RowExpandable`, `RenderDetailRow`, `OnBeforeRowExpand`/`OnAfterRowExpand`) |
| Cards | `CardGallery`, `RecordCard` |
| Kanban | `KanbanBoard` |
| Chart (9 types) | `ChartDisplay` (`bar`, stacked `bar`, horizontal `bar`, `line`, `area`, `pie`, `donut`, `combo`, `scatter`) |
| Pivot | `PivotTable` |
| Timeline | `TimelineFeed` |
| Gantt | `GanttChart` (100% MJ-owned pure L0 CPM/auto-schedule/WBS/baselines/milestones/Bezier links/keyboard editing) |
| Calendar | `CalendarDisplay` |
| Map | `MapDisplay` |
| Cluster | `ClusterScatter` |
| TagCloud | `WordCloud` |
| Graph | `GraphDisplay` |
| Hierarchy | `HierarchyTree`, `TreeView` |
