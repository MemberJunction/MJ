---
"@memberjunction/display-core": patch
"@memberjunction/display-react": patch
"@memberjunction/react-runtime": patch
"@memberjunction/react-linter": patch
"@memberjunction/ng-react": patch
---

Add user-facing export support across the display layer:

- **`@memberjunction/display-core`**: Add zero-dependency L0 CSV and ECMA-376 OOXML `.xlsx` export engine (`ExportTabularToCsv`, `ExportTabularToXlsx`, `BuildExportFileName`, `NeutralizeSpreadsheetFormula`, `EXPORT_MAX_RECORDS = 100000`), lightweight `@memberjunction/display-core/export` subpath for browser download & SVG-to-PNG rasterization, `BaseDisplayController.GetExportSnapshot()` / `MountExportSlot()` / `ExportXlsx()` / `ExportPng()`, widget-specific snapshot overrides across grid/chart/cluster/pivot/gantt/tree/hierarchy/graph controllers, tokenized export menu styles, and catalog `Exportable` wrapper descriptor.
- **`@memberjunction/display-react`**: Add accessible `<DisplayExportMenu />` (portaled into all 14 L1R display widgets with `ShowExport?: boolean` and `ExportTitle?: string`) and `<Exportable />` wrapper component for custom tables and charts.
- **`@memberjunction/react-runtime`**: Add `FetchAllRowsForExport` with 100,000-row ceiling enforcement and limit notice, runtime `<Exportable />` and `<DataViewer>`/`<UserViewViewer>`/`<QueryViewer>` export orchestration (suppressing inner widget duplicate triggers while preserving visible column order and active sort).
- **`@memberjunction/react-linter`** & **`@memberjunction/ng-react`**: Expose `Exportable` and export props on `MJDisplayRegistry` / host registries with Gate G8 zero-drift contract parity.
