---
"@memberjunction/core": minor
"@memberjunction/ng-pages": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-dashboard-viewer": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-core": minor
---

Web Studio Home widgets, responsive split-test charts and persisted layout preferences.

- `@memberjunction/ng-dashboard-viewer`: `ComponentConfigPanelComponent` now implements `OnInit` to invoke `loadComponents()` when adding a new part with `config === null` (previously `BaseConfigPanel.set config` skipped `initFromConfig` when `null === null`, leaving the Component picker empty until edited).

- `@memberjunction/ng-pages`: `BuildLineChart` / `BuildIntervalChart` accept optional `LineChartOptions` / `IntervalChartOptions` (measured `Width`, `Height`/`RowHeight`, `MaxHeight`) and keep chart height bounded at any width; `<mj-split-test-analytics>` measures its chart containers with `ResizeObserver` and renders SVGs 1:1 with CSS pixels, so the charts no longer balloon on wide and ultrawide screens. It also adds a `ChartLayout` (`split` / `stacked`) toggle, collapsible `CollapsedPanels`, and tighter variants-table container queries. `<mj-brand-kit-overview>` gains collapsible `CollapsedSections`; `PagesWorkspaceComponent` gains a resizable/collapsible page rail and a resizable/collapsible composer-preview split, persisted via `UserInfoEngine`.
- `@memberjunction/ng-dashboards`: four compiled `BaseDashboardPart` widgets (`WebStudioPagesWidget`, `WebStudioBrandKitsWidget`, `WebStudioSplitTestsWidget`, `WebStudioVisitorsWidget`), plus `LoadWebStudioDashboardsWidgets()`. Brand Kits, Split Tests and Visitors persist per-user preferences (last selection, collapsed sections and panels, chart layout, inspector width and collapse, pause state, filters) via `MJ: User Settings`, and Visitors gains a keyboard-accessible inspector splitter.
- Metadata: four `MJ: Components` rows (`ExecutionMode: Compiled`, `Category: Web Studio`) in `metadata/applications/.web-studio-application.json`.
