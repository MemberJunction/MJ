# @memberjunction/ng-data-viewer

**Layer:** `L2A` (Angular MJ Generic Display — source-agnostic, zero `@angular/router`, zero `ng-shared`, zero `ng-explorer*`, zero zero-arg `new RunView()` / `new Metadata()`).

`<mj-data-viewer>` orchestrates all **13 built-in PascalCase `IDataRenderer` components** over pure `L1A` widgets:

1. `Grid` (`<mj-data-grid>`, MIT `ag-grid-community` — zero AG Grid Enterprise)
2. `Cards` (`<mj-card-gallery>`)
3. `Kanban` (`<mj-kanban-board>`)
4. `Chart` (`<mj-bar-chart>`, `<mj-area-chart>`, `<mj-donut-chart>`, `<mj-combo-chart>`, `<mj-scatter-chart>`)
5. `Pivot` (`<mj-pivot>`)
6. `Timeline` (`<mj-timeline>`; saved views with `layoutMode: 'gantt'` delegate cleanly to `Gantt`)
7. `Gantt` (`<mj-gantt-chart>`, 100% MJ-owned pure L0/L1 engine — zero `dhtmlx-gantt`)
8. `Calendar` (`<mj-calendar>`)
9. `Map` (`<mj-map>`)
10. `Cluster` (`<mj-cluster-scatter-canvas>`)
11. `TagCloud` (`<mj-word-cloud>`)
12. `Graph` (`<mj-graph-view>`)
13. `Hierarchy` (`<mj-hierarchy-canvas>`)

## Key Capabilities

- **Source-Agnostic Binding:** Accepts any `IViewingDataSource` (`EntityViewDataSource`, `SavedQueryDataSource`, `RuntimeDataSource`) OR raw `Data` + `Schema` (`IMJDatasetSchema` / `IDatasetSchema`) + canonical `IDisplayConfiguration`.
- **Universal Settings Persistence:** `universalSettings` (`searchText`, `clientFilter`, `sort`, `fieldOverrides`, `conditionalFormatRules`) survives every view switch while per-view-type configs stay isolated in `viewTypeConfigs[]`.
- **Cancelable Event Propagation:** Propagates synchronous `MJCancellableEventArgs` (`Before*` / `After*`) from `L1A` widgets up to `L3A`/host callers with MJ FLS/FK enforcement.
- **Legacy `IViewRenderer` Bridge:** `BindLegacyRendererToDataRenderer` and `ResolveLegacyViewTypeDelegation` adapt camelCase `IViewRenderer` hosts onto strict PascalCase `IDataRenderer` without coupling `L2A` to `L3A`.
- **WCAG 2.1 AA:** Keyboard tab switcher (`ArrowLeft`/`ArrowRight`/`Home`/`End`), toolbar & tabpanel ARIA roles, `aria-live="polite"` announcements, semantic `--mj-*` design tokens, and `prefers-reduced-motion`.
