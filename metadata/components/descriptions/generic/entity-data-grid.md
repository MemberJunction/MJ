Entity-aware multi-mode data viewer (`language: "tsx"`) that **automatically loads records via `RunView` or saved `MJ: User Views` (`utilities.views.ExecuteView`)** with adaptive caching and switchable viewing layouts (`viewMode`: `'grid' | 'cards' | 'kanban' | 'pivot'`). Accepts `entityName` or a saved view (`viewId` / `viewName`), optional structured `compositeFilter` AST (with interactive `FilterPillBar` support via `showFilterPills`), and auto-detects fields from metadata or saved view `GridState.columnSettings`. Smart caching: when total records are within `maxCachedRows` (default 1000), loads all matching data upfront for instant client-side sort/filter; otherwise uses paginated server-side loading with optional page caching. Built-in record opening on click and CSV/Excel export.

#### EntityDataGrid - ONLY use when:
✅ Loading records directly from a MemberJunction entity (single table, no complex joins)
✅ Want automatic RunView calls with caching (don't want to manage data loading yourself)
✅ Need 'click chart segment → see actual records' drill-down pattern
✅ Optional SQL WHERE filtering via extraFilter prop
✅ Prefer smart adaptive caching (instant UX for small datasets, paginated for large ones)
✅ Typical drill-down scenarios: chart segment with < 1000 matching records

❌ DO NOT USE EntityDataGrid when:
- You already have the data from your own query → **Use DataGrid instead** (pass data via props)
- Need complex joins, aggregations, or multi-entity queries → **Use DataGrid with custom RunQuery/RunView**
- Need full control over data loading timing/logic → **Use DataGrid instead**
- Displaying aggregated/calculated data → **Use DataGrid** (EntityDataGrid loads raw entity records only)
- Data source is not a MemberJunction entity (external API, calculated results) → **Use DataGrid**

**Key difference from DataGrid**: EntityDataGrid is opinionated and automatic (manages RunView, caching, pagination). DataGrid is flexible and passive (you control data loading). Choose EntityDataGrid for simple 'show me the records' scenarios, DataGrid for custom data sources or complex queries.

**Export is built in**: an export icon beside the grid's search box (over its top-right corner on hover when filtering is off) offers CSV and Excel of every record matching `extraFilter` and the user's text filter, in the current sort, not only the loaded page (up to 100,000 records; a capped file ends with a note row saying so), with the primary key columns first. Never wrap EntityDataGrid in `ExportableData`. Use `exportLabel` to name the file; `exportable={false}` only when the grid is not a dataset the user would want as a file.
