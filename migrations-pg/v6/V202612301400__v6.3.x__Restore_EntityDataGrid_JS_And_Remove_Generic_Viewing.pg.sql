-- MJ#8309: Restore EntityDataGrid to pure JavaScript (742bc7f0ef), remove the 7 Generic/Viewing
-- TSX/TS registry components superseded by host-injected props.displays, clean up any dependency
-- rows referencing them, and update the two Form Builder prompt templates to reference props.displays.

SET search_path TO __mj, public;

-- 1. Remove dependency and library links referencing the 7 Generic/Viewing components
DELETE FROM __mj."ComponentDependency"
WHERE "ComponentID" IN (
    '2CC39074-E617-4799-9867-93BD270B2336',
    'A1098B2F-5F50-4D1B-848C-BCB7CC45B205',
    '17655E8C-3B58-474A-B852-3E4510201FB2',
    '95F40346-3C66-4CAC-B5C7-C5A1AA5EB800',
    '439E33CB-79CD-4B70-8518-F3637E23A07E',
    '736E1520-C3A8-4574-A0D4-A5C6619F56B5',
    '90F38EC4-C33C-44FC-BC38-336AE0FFDF17'
)
   OR "DependencyComponentID" IN (
    '2CC39074-E617-4799-9867-93BD270B2336',
    'A1098B2F-5F50-4D1B-848C-BCB7CC45B205',
    '17655E8C-3B58-474A-B852-3E4510201FB2',
    '95F40346-3C66-4CAC-B5C7-C5A1AA5EB800',
    '439E33CB-79CD-4B70-8518-F3637E23A07E',
    '736E1520-C3A8-4574-A0D4-A5C6619F56B5',
    '90F38EC4-C33C-44FC-BC38-336AE0FFDF17'
);

DELETE FROM __mj."ComponentLibraryLink"
WHERE "ComponentID" IN (
    '2CC39074-E617-4799-9867-93BD270B2336',
    'A1098B2F-5F50-4D1B-848C-BCB7CC45B205',
    '17655E8C-3B58-474A-B852-3E4510201FB2',
    '95F40346-3C66-4CAC-B5C7-C5A1AA5EB800',
    '439E33CB-79CD-4B70-8518-F3637E23A07E',
    '736E1520-C3A8-4574-A0D4-A5C6619F56B5',
    '90F38EC4-C33C-44FC-BC38-336AE0FFDF17'
);

-- 2. Delete the 7 Generic/Viewing TSX/TS components (idempotent for DBs that never ran edge builds)
DO $mj$
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '2CC39074-E617-4799-9867-93BD270B2336') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '2CC39074-E617-4799-9867-93BD270B2336'); -- ViewingQueryHelpers
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = 'A1098B2F-5F50-4D1B-848C-BCB7CC45B205') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := 'A1098B2F-5F50-4D1B-848C-BCB7CC45B205'); -- ViewingFilterHelpers
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '17655E8C-3B58-474A-B852-3E4510201FB2') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '17655E8C-3B58-474A-B852-3E4510201FB2'); -- FilterPillBar
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '95F40346-3C66-4CAC-B5C7-C5A1AA5EB800') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '95F40346-3C66-4CAC-B5C7-C5A1AA5EB800'); -- RecordCardGrid
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '439E33CB-79CD-4B70-8518-F3637E23A07E') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '439E33CB-79CD-4B70-8518-F3637E23A07E'); -- KanbanBoard
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '736E1520-C3A8-4574-A0D4-A5C6619F56B5') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '736E1520-C3A8-4574-A0D4-A5C6619F56B5'); -- PivotMatrix
    END IF;
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = '90F38EC4-C33C-44FC-BC38-336AE0FFDF17') THEN
        PERFORM __mj."spDeleteComponent"(p_ID := '90F38EC4-C33C-44FC-BC38-336AE0FFDF17'); -- UserViewViewer
    END IF;
END $mj$;

-- 3. Restore EntityDataGrid (BE1FED28-72D1-4F2E-8FAB-77747639732B) to pure-JS 742bc7f0ef specification
DO $mj$
DECLARE
    p_Description_edg TEXT := 'Entity-aware data grid that **automatically loads records via RunView** with adaptive caching. Requires entityName prop, calls RunView internally. Smart caching: if totalRecords ≤ maxCachedRows (default 1000), loads ALL data upfront for instant client-side sort/filter. If totalRecords > maxCachedRows, uses paginated server-side loading with optional page caching. Auto-detects fields from metadata (first 15 non-system fields) or use explicit fields array. Built-in record opening on row click (auto-detects primary keys). Wraps DataGrid component for rendering.

#### EntityDataGrid - ONLY use when:
✅ Loading records directly from a MemberJunction entity (single table, no complex joins)
✅ Want automatic RunView calls with caching (don''t want to manage data loading yourself)
✅ Need ''click chart segment → see actual records'' drill-down pattern
✅ Optional SQL WHERE filtering via extraFilter prop
✅ Prefer smart adaptive caching (instant UX for small datasets, paginated for large ones)
✅ Typical drill-down scenarios: chart segment with < 1000 matching records

❌ DO NOT USE EntityDataGrid when:
- You already have the data from your own query → **Use DataGrid instead** (pass data via props)
- Need complex joins, aggregations, or multi-entity queries → **Use DataGrid with custom RunQuery/RunView**
- Need full control over data loading timing/logic → **Use DataGrid instead**
- Displaying aggregated/calculated data → **Use DataGrid** (EntityDataGrid loads raw entity records only)
- Data source is not a MemberJunction entity (external API, calculated results) → **Use DataGrid**

**Key difference from DataGrid**: EntityDataGrid is opinionated and automatic (manages RunView, caching, pagination). DataGrid is flexible and passive (you control data loading). Choose EntityDataGrid for simple ''show me the records'' scenarios, DataGrid for custom data sources or complex queries.

**Export is built in**: an export icon beside the grid''s search box (over its top-right corner on hover when filtering is off) offers CSV and Excel of every record matching `extraFilter` and the user''s text filter, in the current sort, not only the loaded page (up to 100,000 records; a capped file ends with a note row saying so), with the primary key columns first. Never wrap EntityDataGrid in `ExportableData`. Use `exportLabel` to name the file; `exportable={false}` only when the grid is not a dataset the user would want as a file.
';
    p_Specification_edg TEXT := '{"name":"EntityDataGrid","title":"Entity Data Grid","description":"Entity-aware data grid that **automatically loads records via RunView** with adaptive caching. Requires entityName prop, calls RunView internally. Smart caching: if totalRecords ≤ maxCachedRows (default 1000), loads ALL data upfront for instant client-side sort/filter. If totalRecords > maxCachedRows, uses paginated server-side loading with optional page caching. Auto-detects fields from metadata (first 15 non-system fields) or use explicit fields array. Built-in record opening on row click (auto-detects primary keys). Wraps DataGrid component for rendering.\n\n#### EntityDataGrid - ONLY use when:\n✅ Loading records directly from a MemberJunction entity (single table, no complex joins)\n✅ Want automatic RunView calls with caching (don''t want to manage data loading yourself)\n✅ Need ''click chart segment → see actual records'' drill-down pattern\n✅ Optional SQL WHERE filtering via extraFilter prop\n✅ Prefer smart adaptive caching (instant UX for small datasets, paginated for large ones)\n✅ Typical drill-down scenarios: chart segment with < 1000 matching records\n\n❌ DO NOT USE EntityDataGrid when:\n- You already have the data from your own query → **Use DataGrid instead** (pass data via props)\n- Need complex joins, aggregations, or multi-entity queries → **Use DataGrid with custom RunQuery/RunView**\n- Need full control over data loading timing/logic → **Use DataGrid instead**\n- Displaying aggregated/calculated data → **Use DataGrid** (EntityDataGrid loads raw entity records only)\n- Data source is not a MemberJunction entity (external API, calculated results) → **Use DataGrid**\n\n**Key difference from DataGrid**: EntityDataGrid is opinionated and automatic (manages RunView, caching, pagination). DataGrid is flexible and passive (you control data loading). Choose EntityDataGrid for simple ''show me the records'' scenarios, DataGrid for custom data sources or complex queries.\n\n**Export is built in**: an export icon beside the grid''s search box (over its top-right corner on hover when filtering is off) offers CSV and Excel of every record matching `extraFilter` and the user''s text filter, in the current sort, not only the loaded page (up to 100,000 records; a capped file ends with a note row saying so), with the primary key columns first. Never wrap EntityDataGrid in `ExportableData`. Use `exportLabel` to name the file; `exportable={false}` only when the grid is not a dataset the user would want as a file.\n","type":"table","location":"embedded","functionalRequirements":"## Purpose\nEntity-aware data grid that automatically loads MemberJunction entity records via RunView with intelligent adaptive caching. Wraps DataGrid component with automatic data management.\n\n## Data Source\n- **Required**: `entityName` prop (MemberJunction entity name)\n- **Automatic**: Calls `utilities.rv.RunView` internally\n- **Optional**: `extraFilter` (SQL WHERE clause), `orderBy` (SQL ORDER BY clause), `fields` (array of field names)\n\n## Adaptive Caching Strategy\n\n### Mode Selection Logic\nOn initial load, fetches `maxCachedRows` records (default 1000) and checks `result.RowCount`:\n\n**FULL CACHE MODE** (`totalRecords ≤ maxCachedRows`):\n- Loads ALL entity records into memory upfront\n- All sorting, filtering, pagination happens client-side (instant, no server calls)\n- Perfect for drill-down scenarios where filtered datasets are typically small\n- Shows indicator: \"All X records loaded\"\n\n**PARTIAL CACHE MODE** (`totalRecords > maxCachedRows`):\n- Loads first `maxCachedRows` records initially\n- Server-side sorting (new RunView with OrderBy, clears cache)\n- Server-side pagination (RunView with Skip/MaxRows parameters)\n- Caches visited pages (Map<pageNumber, pageData>) for instant back/forward\n- Shows warning: \"Showing first 1,000 of 15,000 records - refine extraFilter for better performance\"\n\n### Cache Invalidation\nClears all caches when:\n- `entityName` prop changes\n- `extraFilter` prop changes\n- `orderBy` prop changes (in partial mode only)\n- `refreshTrigger` increments (manual refresh)\n\nResets to page 1 and re-enters loading state.\n\n## Sorting Behavior\n\n### Full Cache Mode\n- Client-side array.sort() on cached records\n- Instant sorting (no server calls)\n- Uses JavaScript string localeCompare or numeric comparison\n\n### Partial Cache Mode\n- Server-side: Triggers new RunView with OrderBy parameter\n- Clears all caches and reloads from page 1\n- Loading indicator shows during fetch\n\n**Control**: DataGrid''s `enableSorting` prop controls column sort UI. Component''s `orderBy` prop sets initial/default sort.\n\n## Filtering Behavior\n\n### extraFilter Prop (Database-level)\n- Always server-side (RunView ExtraFilter parameter)\n- Affects both full and partial cache modes\n- Use for: WHERE clauses, date ranges, status filters, user scoping\n- Changing `extraFilter` clears cache and reloads\n\n### DataGrid Text Filter (UI Search)\n**Full cache mode**:\n- Client-side filtering of cached records (instant)\n- Searches across specified fields or all display fields\n\n**Partial cache mode**:\n- Filters current page data only (doesn''t refetch)\n- Shows warning banner: \"Text filtering searches loaded records only. Use extraFilter prop for database-level filtering.\"\n\n## Pagination Strategy\n\n### Full Cache Mode\n- Pure client-side array slicing\n- No server calls on page change\n- Instant page navigation\n\n### Partial Cache Mode\n- Checks page cache: `pageCache.has(pageNum)`\n- **Cache hit**: Uses cached data (instant)\n- **Cache miss**: Fetches via RunView with Skip/MaxRows (loading indicator)\n- Stores result in pageCache\n- Smart eviction: Keeps last 10 pages (LRU strategy)\n\nPage size changes always reset to page 1.\n\n## Field Selection\n\n### Auto-detection (if `fields` prop omitted)\n- Loads entity from `utilities.md.Entities`\n- Gets first 15 non-system fields (filters out `__mj*` fields)\n- Uses DisplayName from metadata for column headers\n\n### Explicit fields\n- Pass array of field names: `[''Name'', ''Email'', ''Status'']`\n- Component validates fields exist in entity metadata\n- Warning logged for unknown fields\n\n## Primary Key Detection (Internal)\nEntityDataGrid auto-detects primary keys from entity metadata for OpenEntityRecord integration. Users do NOT need to pass primary key information -- this is handled entirely internally.\n\nDetection supports:\n- Single keys: `''ID''`\n- Composite keys: `[''OrderID'', ''LineNumber'']`\n\nThe detected keys are passed internally to the wrapped DataGrid component.\n\n## Integration with DataGrid\nEntityDataGrid passes managed data to DataGrid with these overrides:\n\n- `data`: Current page records (loaded/cached)\n- `entityName`: Passed through\n- `entityPrimaryKeys`: Auto-detected from entity metadata (not a user-facing prop)\n- `columns`: Maps `fields` prop to DataGrid columns (auto-detected if omitted)\n- `sorting={false}`: Component handles sorting logic (client vs server)\n- `paging={false}`: Component handles pagination logic (client vs server)\n- `filtering={enableFiltering}`: Passed through (component handles filter behavior)\n- `exportable`, `exportLabel`, `exportGetRows`: the inner DataGrid shows the export button, with EntityDataGrid''s all-records loader as its rows (see Export)\n- All other props: selection, autoFitColumns, onRowClick, events passed through\n\n## Export (built in)\n`exportable={true}` (default):\n- An export icon (via the registry `ExportableData` component) beside the inner DataGrid''s search box (the inner DataGrid shows it, with this component''s rows). Menu: **CSV** and **Excel**, named `<exportLabel or entityName>_<YYYY-MM-DD>.<ext>`.\n- Rows: every record matching `extraFilter` and the user''s text filter, in the current sort, not only the loaded page.\n  - Full cache mode: the cached records (already in the current sort), text-filtered in memory. No server call.\n  - Partial cache mode: one RunView for all matching records (`ExtraFilter`, the current `OrderBy`, only the displayed fields), capped at 100,000 records, then text-filtered like the grid''s search. A capped file ends with a note row (\"Partial export: the first 100,000 of N records.\", or that only those were searched for the filter text), and a console warning is logged.\n- Columns: the displayed fields, headed like the grid (ColumnDef `header`, else the field''s DisplayName), typed from entity metadata (money → currency, date/time → date, bit → boolean, numeric → number, value lists and text → text). Raw values; custom `render` output is not exported.\n- The inner DataGrid shows the icon; `exportGetRows` replaces its one loaded page with every matching record.\n- `exportable={false}` renders no export icon and no wrapper.\n- Callers must NOT wrap EntityDataGrid in `ExportableData`.\n\n## User Experience Indicators\n\n### Loading States\n- Initial load: Full-page spinner\n- Pagination in partial mode: Subtle overlay\n- Sorting in partial mode: Loading indicator\n\n### Cache Mode Indicators\n- Full mode: Badge showing \"All X records loaded\"\n- Partial mode: Warning banner \"Showing first X of Y records\"\n\n### Warnings\n- Partial mode text filter: \"Searches loaded records only - use extraFilter for database filtering\"\n- Large dataset: Suggests refining extraFilter for better performance\n\n### Refresh Button\n- Visible in all modes\n- Clears all caches and reloads from page 1\n- Useful after external data changes\n\n## Error Handling\n- Network errors: \"Unable to load data. [Retry]\" button\n- Invalid filters: Shows error with filter details\n- Permission errors: \"You do not have access to this entity\"\n- Empty results: \"No {entityName} found\" or \"No {entityName} match your filters\"\n- RunView.Success=false: Shows ErrorMessage with retry option\n\n## Events\nAll DataGrid events bubble up:\n- `onPageChanged`: Fires after page change completes (includes current page data)\n- `onSortChanged`: Fires after sort completes\n- `onFilterChanged`: Fires after filter applied\n- `onRowClick`: Fires on row click\n- `onSelectionChanged`: Fires on selection change\n\nAdditional EntityDataGrid events:\n- `onDataLoaded`: Fires after successful RunView (includes rowCount, cacheMode)\n- `onLoadError`: Fires on RunView errors\n- `onCacheModeChanged`: Fires when switching full↔partial (optional)\n","technicalDesign":"## Architecture\nReact functional component that wraps DataGrid with automatic RunView data loading and adaptive caching logic.\n\n## State Management\n- **data** (Array | null): Current page records for display\n- **allDataCache** (Array | null): All records in full cache mode\n- **pageCache** (Map<number, Array>): Cached pages in partial cache mode\n- **cacheMode** (''full'' | ''partial'' | ''loading''): Current cache strategy\n- **loading** (boolean): Data fetch in progress\n- **error** (string | null): Error message if load failed\n- **currentPage** (number, 1-based): Current pagination page\n- **currentPageSize** (number): Records per page\n- **totalRecords** (number | null): Total record count from RowCount\n- **entityInfo** (object): Entity metadata from `utilities.md`\n- **currentOrderBy** (string): Active sort order\n- **refreshTrigger** (number): Increment to force reload\n\n## Initial Load Logic (useEffect)\n\n### Triggers\nRuns on: `entityName`, `extraFilter`, `refreshTrigger` changes\n\n### Process\n1. Call `RunView` with:\n   - EntityName: `entityName`\n   - ExtraFilter: `extraFilter` prop\n   - OrderBy: `orderBy` prop or primary key\n   - MaxRows: `maxCachedRows` (default 1000)\n   - Skip: 0\n   - ResultType: ''entity_object''\n\n2. **On success**:\n   - Check `result.RowCount` vs `maxCachedRows`\n   - **If RowCount ≤ maxCachedRows OR RowCount is null**:\n     - `setCacheMode(''full'')`\n     - `setAllDataCache(result.Results)`\n     - `setData(result.Results.slice(0, pageSize))`\n   - **If RowCount > maxCachedRows**:\n     - `setCacheMode(''partial'')`\n     - `setPageCache(Map with page 1 = result.Results)`\n     - `setData(first page slice)`\n   - Store `totalRecords` from RowCount\n\n3. **On failure**:\n   - Set error message\n   - Clear all caches\n\n## Cache Modes\n\n### Full Cache Mode\n**When**: `totalRecords ≤ maxCachedRows`\n\n**Behavior**:\n- All data stored in `allDataCache`\n- **Pagination**: Client-side array slicing (instant)\n- **Sorting**: `sortClientSide()` - array.sort(), instant\n- **Text filtering**: Client-side array.filter(), instant\n- No loading states on interactions\n\n**Benefits**:\n- Instant UX for all interactions\n- Perfect for drill-down scenarios (typically < 1000 records)\n- Reduces server load\n\n### Partial Cache Mode\n**When**: `totalRecords > maxCachedRows`\n\n**Behavior**:\n- **pageCache**: Map<pageNum, data[]>\n- **Pagination**: Check cache, fetch if miss\n  - Cache hit: Instant\n  - Cache miss: RunView with Skip/MaxRows, show loading\n- **Sorting**: `sortServerSide()` - clears caches, new RunView with OrderBy\n- **Text filtering**: Filters current page only, shows warning banner\n- **Smart eviction**: Keep last 10 pages (LRU strategy)\n\n**Warning banner**: \"Showing first 1,000 of 15,000 records - refine extraFilter for better performance\"\n\n## Cache Invalidation\nClears `allDataCache` and `pageCache` when:\n- `entityName` changes\n- `extraFilter` changes\n- `orderBy` changes (partial mode only)\n- `refreshTrigger` increments\n\nResets to page 1 and `cacheMode=''loading''`.\n\n## Sort Handling\n\n### Full Cache Mode\n`sortClientSide()`:\n- Sorts `allDataCache` in place\n- Updates `data` slice for current page\n- Fires `onSortChanged` event\n- Instant (no server call)\n\n### Partial Cache Mode\n`sortServerSide()`:\n- Clears all caches\n- Sets `orderBy` state with new sort\n- Triggers useEffect reload\n- Shows loading indicator\n- Fires `onSortChanged` after completion\n\n## Filter Handling\n\n### extraFilter Prop (Database-level)\n- Always server-side (RunView ExtraFilter parameter)\n- Affects both full and partial modes\n- Clears cache and reloads on change\n\n### DataGrid Text Filter (UI Search)\n**Full mode**:\n- Filters `allDataCache` instantly\n- Shows filtered results\n- No server call\n\n**Partial mode**:\n- Filters current page data only\n- Shows warning: \"Text filtering searches loaded records only. Use extraFilter for database-level filtering.\"\n- Does not refetch from server\n\n## Page Navigation\n`handlePageChange(newPage)`:\n1. Validate page bounds\n2. **If full cache mode**:\n   - Slice `allDataCache` at new offset\n   - Instant\n3. **If partial cache mode**:\n   - Check `pageCache.has(newPage)`\n   - **Cache hit**: Use cached data (instant)\n   - **Cache miss**: Fetch via RunView (show loading)\n     - Parameters: EntityName, ExtraFilter, OrderBy, Skip=(page-1)*pageSize, MaxRows=pageSize\n     - Store result in `pageCache`\n     - Update `data`\n4. Update `currentPage` state\n\n## Entity Metadata Loading (useEffect)\nOn `entityName` change:\n- Loads entity from `utilities.md.Entities`\n- Extracts primary key fields for default `orderBy`\n- Auto-detects fields if not provided (first 15 non-system fields)\n- Stores in `entityInfo` state\n\n## Field Auto-Detection\nIf `fields` prop omitted:\n- Gets entity from metadata\n- Filters out `__mj*` system fields\n- Excludes ID, nested objects\n- Takes first 15 fields\n- Uses DisplayName for column headers\n\n## Primary Key Detection (Internal)\nEntityDataGrid auto-detects primary keys from entity metadata for OpenEntityRecord integration. This is handled entirely internally — users do NOT need to pass primary key information as a prop.\n\nDetection logic:\n- Checks `entity.PrimaryKeys` array\n- Fallback to `entity.FirstPrimaryKey`\n- Fallback to ''ID''\n\nThe detected keys are passed internally to the wrapped DataGrid component.\n\n## DataGrid Integration\nEntityDataGrid passes to DataGrid internally:\n- **data**: Current page records (managed)\n- **entityName**: Pass through\n- **entityPrimaryKeys**: Auto-detected from entity metadata (not a user-facing prop)\n- **columns**: Maps `fields` prop (auto-detected if omitted)\n- **sorting={false}**: Component manages sort logic\n- **paging={false}**: Component manages pagination\n- **filtering={enableFiltering}**: Pass through\n- **exportable / exportLabel / exportGetRows**: the inner grid shows the export button; `exportGetRows={getExportRows}` replaces its one loaded page with every matching record\n- **All other props**: selection, autoFitColumns, onRowClick, events\n\n## Built-in Export\nThe inner DataGrid renders the export button (registry `ExportableData`, beside its search box), so both grids look the same. EntityDataGrid only supplies the rows. When `exportable === false` or `ExportableData` is missing, the grid renders with no export button.\n\nHelpers declared at the top of the component body (plain functions, no hooks; MJ components must be a single top-level function):\n- `filterRowsByText(rows, fieldNames, text)`: the same case-insensitive \"any displayed field contains\" match as `handleFilter`.\n- `loadAllRowsForExport(rv, params)`: `RunView({ EntityName, ExtraFilter, OrderBy: effectiveOrderBy, Fields, ResultType: ''simple'', MaxRows: 100000 })`; throws with the RunView error message on failure (ExportableData shows \"Export failed\"), returns `{ rows, totalRowCount }`, where `totalRowCount` is set (and a warning logged) only when `TotalRowCount` exceeds the rows returned. `Fields` (the displayed fields plus the primary keys, so the file keeps record identity) is sent only when entity metadata is loaded, because only then have the fields been validated.\n\n`getExportRows` (passed to DataGrid as `exportGetRows`, which hands it to ExportableData''s `getRows`, so it runs only at export time): in full cache mode it returns `filterRowsByText(allDataCache, fieldNames, currentFilter)` (`allDataCache` is re-sorted by `handleSort` and restored on clear); otherwise it calls `loadAllRowsForExport` and text-filters the result. When the cap cut the result short it returns `{ rows, note: cappedExportNote(...) }`, so the file''s last row says it is partial (and, with a text filter, that only the loaded records were searched).\n\nThe columns are the inner DataGrid''s displayed columns, typed from entity metadata by DataGrid.\n\n## Pagination Calculation\n- **totalPages**: `totalRecords && pageSize ? Math.ceil(totalRecords / pageSize) : null`\n- **hasPrevious**: `currentPage > 1`\n- **hasNext**:\n  - Full mode: checks `allDataCache.length`\n  - Partial mode: checks `currentPage < totalPages`\n- **startRecord**, **endRecord**: For display\n\n## Render Output\n\n### Error State\nRed error panel with:\n- Error message\n- Retry button (clears error, increments `refreshTrigger`)\n\n### Loading State\nFull-page spinner when `loading && data===null`\n\n### Success State\n1. **Warning banner** (if partial mode):\n   - Light yellow background\n   - Text: \"Showing first X of Y records...\"\n   - Suggestion to refine extraFilter\n\n2. **Cache mode indicator** (badge):\n   - Full mode: \"All X records loaded\" (green)\n   - Partial mode: \"Showing X of Y\" (orange)\n\n3. **DataGrid component**:\n   - All DataGrid features available\n   - Receives current page data\n\n4. **Custom pagination controls** (below grid):\n   - Page buttons\n   - Page size selector\n   - \"X-Y of Z\" display\n\n5. **Refresh button**:\n   - Icon button (top-right)\n   - Increments `refreshTrigger`\n\n6. **Loading overlay** (partial mode page fetch):\n   - Subtle spinner overlay\n   - Doesn''t block UI\n\n## Event Firing\nBubbles up DataGrid events:\n- `onPageChanged`: After page change completes\n- `onSortChanged`: After sort completes\n- `onFilterChanged`: After filter applied\n- `onRowClick`, `onSelectionChanged`: Pass through\n\nAdditional events:\n- `onDataLoaded`: After successful RunView (includes rowCount, cacheMode)\n- `onLoadError`: On RunView errors\n- `onCacheModeChanged`: When switching full↔partial (optional)\n\n## Performance Optimizations\n- useMemo for tableColumns, paginationInfo, autoDetectedFields\n- useCallback for handlers (prevents re-renders)\n- Debounce text filter (300ms)\n- AbortController to cancel in-flight requests\n- LRU cache eviction (keep last 10 pages)\n- Smart cache mode selection (full vs partial)\n","dataRequirements":{"mode":"views","description":"Component performs RunView internally with adaptive caching. Initial load fetches maxCachedRows to determine cache mode. Does NOT accept data via props."},"typeDefinitions":{"FieldDefinition":{"description":"Field definition object for advanced field configuration","properties":{"field":{"type":"string","required":true,"description":"Field name from entity"},"header":{"type":"string","required":false,"description":"Display header text (defaults to field DisplayName or field name)"},"render":{"type":"function","signature":"(value: any, record: object, fieldInfo?: object) => ReactNode","required":false,"description":"Custom render function for cell content"},"width":{"type":"string | number","required":false,"description":"Column width (e.g., ''200px'' or 200)"},"sortable":{"type":"boolean","required":false,"description":"Override global sorting setting for this column"}}}},"properties":[{"name":"entityName","type":"string","description":"REQUIRED. Name of the MemberJunction entity to load records from. Must match entity name in metadata (e.g., ''Invoices'', ''Members'', ''CRM: Contacts'').","required":true,"exampleValue":"Invoices"},{"name":"extraFilter","type":"string","description":"Optional SQL WHERE clause to filter records (without ''WHERE'' keyword). Always applied server-side via RunView ExtraFilter parameter. Supports full SQL syntax: comparison operators, AND/OR logic, IN clauses, date functions, etc. Clearing cache and reloading data when changed. Examples: \"Status=''Active''\", \"InvoiceDate >= ''2024-01-01'' AND Total > 1000\", \"MemberID IN (SELECT ID FROM Members WHERE MembershipType=''Gold'')\"","required":false,"exampleValue":"Status=''Active'' AND InvoiceDate >= ''2024-01-01''","constraints":[{"type":"sql-where-clause","dependsOn":"entityName","description":"Validates SQL WHERE clause syntax and field references against the entity schema","errorTemplate":"SQL WHERE clause error: {message}"}]},{"name":"fields","type":"Array<string | FieldDefinition>","description":"Optional field definitions. Can be simple strings (field names) or FieldDefinition objects for advanced configuration. If omitted, auto-detects first 15 non-system fields. When using FieldDefinition objects, the ''field'' property is validated against entity fields.","required":false,"exampleValue":"[\"Name\", {field: \"Price\", header: \"Unit Price\", width: \"120px\", render: (v) => `$$' || CAST('' AS TEXT) || '{v.toFixed(2)}`}, \"Status\"]","constraints":[{"type":"subset-of-entity-fields","dependsOn":"entityName","description":"Validates that field names (strings or FieldDefinition.field properties) exist on the specified entity","config":{"allowWildcard":false,"caseSensitive":false},"errorTemplate":"Field ''{field}'' does not exist on entity ''{entityName}''"}]},{"name":"orderBy","type":"string","description":"Optional SQL ORDER BY clause (without ''ORDER BY'' keyword). Defaults to primary key field(s) if not specified. In full cache mode: only sets initial sort (client-side sorting available). In partial cache mode: changing this triggers new RunView and clears cache. Examples: \"InvoiceDate DESC\", \"LastName ASC, FirstName ASC\", \"Total DESC\"","required":false,"exampleValue":"InvoiceDate DESC"},{"name":"pageSize","type":"number","description":"Number of records to display per page. Must be one of: 10, 20, 50, 100, 200. In full cache mode: slices cached array. In partial cache mode: MaxRows parameter for RunView.","required":false,"defaultValue":20,"exampleValue":"50"},{"name":"initialPage","type":"number","description":"Initial page number to load (1-based). Useful for deep linking or restoring user state.","required":false,"defaultValue":1},{"name":"maxCachedRows","type":"number","description":"Maximum number of rows to cache. Determines cache mode: if totalRecords <= maxCachedRows, enters full cache mode (loads all data upfront for instant sort/filter). If totalRecords > maxCachedRows, enters partial cache mode (server-side sort/filter, paginated loading). Higher values improve UX for larger datasets but use more memory. Typical drilldown scenarios have < 1000 rows.","required":false,"defaultValue":1000,"exampleValue":"2000"},{"name":"enablePageCache","type":"boolean","description":"Enable page caching in partial cache mode. When true, visited pages are cached for instant back/forward navigation. Cache cleared when entityName, extraFilter, or orderBy change. Keeps last 10 pages in memory (LRU eviction).","required":false,"defaultValue":true},{"name":"showPageSizeChanger","type":"boolean","description":"Show page size selector dropdown in pagination controls","required":false,"defaultValue":true},{"name":"enableSorting","type":"boolean","description":"Enable column sorting in DataGrid UI. In full cache mode: client-side instant sorting. In partial cache mode: triggers new RunView with OrderBy and clears cache. Different from ''orderBy'' prop which sets the initial/default sort order.","required":false,"defaultValue":true},{"name":"enableFiltering","type":"boolean","description":"Enable DataGrid''s text search filter UI. In full cache mode: instantly filters cached records. In partial cache mode: filters visible page data only and shows warning to use ''extraFilter'' prop for database-level filtering. Different from ''extraFilter'' prop which is always server-side SQL filtering.","required":false,"defaultValue":true},{"name":"selectionMode","type":"''none'' | ''checkbox'' | ''radio'' | ''row''","description":"Row selection mode (passed to DataGrid)","required":false,"defaultValue":"none"},{"name":"autoFitColumns","type":"boolean","description":"When true, columns auto-fit to container width. When false, uses fixed widths with horizontal scrolling (passed to DataGrid)","required":false,"defaultValue":true},{"name":"showRefreshButton","type":"boolean","description":"Show refresh button to manually reload and clear all caches","required":false,"defaultValue":false},{"name":"showCacheModeIndicator","type":"boolean","description":"Show indicator badge displaying current cache mode (''All X records loaded'' or ''Showing first X of Y records''). Useful for developers debugging performance or power users who want to understand data loading behavior. Most end users don''t need to see this.","required":false,"defaultValue":false},{"name":"warnOnPartialResults","type":"boolean","description":"Show warning banner in partial cache mode suggesting user refine extraFilter for better results. Useful when users might be confused about not seeing all data, but adaptive caching is designed to work transparently without requiring user awareness.","required":false,"defaultValue":false},{"name":"exportable","type":"boolean","description":"Shows the built-in export icon (CSV and Excel) beside the grid''s search box (over its top-right corner on hover when filtering is off). The file holds every record matching extraFilter and the user''s text filter, in the current sort, not only the loaded page (up to 100,000 records; a capped file ends with a note row saying so). Set false only when the grid is not a dataset the user would want as a file. Never wrap EntityDataGrid in ExportableData.","required":false,"defaultValue":true},{"name":"exportLabel","type":"string","description":"Name of the grid in the export menu and the file name (`<exportLabel>_<YYYY-MM-DD>.csv`). Defaults to entityName. Set it when the entity name is not what the user calls the table, or to tell two grids of the same entity apart.","required":false}],"events":[{"name":"pageChanged","description":"Fired when page or page size changes, after data is loaded","parameters":[{"name":"pageInfo","type":"{ pageNumber: number, pageSize: number, totalRecords: number | null, totalPages: number | null, visibleRows: Array<object>, cacheMode: ''full'' | ''partial'', cacheHit: boolean }","description":"Complete pagination state including cache information"}]},{"name":"dataLoaded","description":"Fired when data successfully loads from RunView","parameters":[{"name":"loadResult","type":"{ data: Array<object>, totalRecords: number | null, pageNumber: number, pageSize: number, cacheMode: ''full'' | ''partial'' }","description":"Loaded data and cache mode metadata"}]},{"name":"loadError","description":"Fired when RunView fails or network error occurs","parameters":[{"name":"errorInfo","type":"{ error: string, extraFilter?: string, entityName: string }","description":"Error details for logging or user notification"}]},{"name":"cacheModeChanged","description":"Fired when cache mode switches between full and partial","parameters":[{"name":"cacheModeInfo","type":"{ cacheMode: ''full'' | ''partial'', totalRecords: number, maxCachedRows: number }","description":"Cache mode transition information"}]},{"name":"filterChanged","description":"Fired when the text search filter value changes. Bubbled from DataGrid''s onFilter event, which performs client-side text matching across visible columns.","parameters":[{"name":"filterState","type":"{ filterValue: string, matchingData: Array<object> }","description":"The current filter text and the array of records matching the filter"}]},{"name":"rowClick","description":"Bubbled from DataGrid - fired when row clicked","parameters":[{"name":"event","type":"{ record: object, cancel: boolean }","description":"Row click event with cancelable pattern"}]},{"name":"selectionChanged","description":"Bubbled from DataGrid - fired when selection changes","parameters":[{"name":"selectionInfo","type":"{ selectedRows: Array<object> }","description":"Array of selected records"}]},{"name":"sortChanged","description":"Fired when column sort order changes. Bubbled from DataGrid''s onSort event with a nested sortState object.","parameters":[{"name":"sortEvent","type":"{ sortState: { column: string, direction: ''asc'' | ''desc'' } }","description":"Nested sort state containing the sorted column name and direction"}]}],"dependencies":[{"name":"DataGrid","namespace":"Generic/UI/Table","location":"registry","description":"Wrapped data grid component for rendering"},{"name":"ExportableData","namespace":"Generic/UI/Export","location":"registry","description":"Built-in export: renders the export icon and writes the CSV, Excel and PNG files"}],"code":"function EntityDataGrid({\n  entityName,\n  extraFilter,\n  fields,\n  orderBy,\n  pageSize = 20,\n  initialPage = 1,\n  maxCachedRows = 1000,\n  enablePageCache = true,\n  showPageSizeChanger = true,\n  enableSorting = true,\n  enableFiltering = true,\n  selectionMode = ''none'',\n  autoFitColumns = true,\n  showRefreshButton = false,\n  showCacheModeIndicator = false,\n  warnOnPartialResults = false,\n  onPageChanged,\n  onDataLoaded,\n  onLoadError,\n  onCacheModeChanged,\n  onRowClick,\n  onSelectionChanged,\n  onSortChanged,\n  onFilterChanged,\n  exportable = true, // Built-in CSV/Excel export icon; false renders the grid without it\n  exportLabel, // Export menu label and file name; defaults to entityName\n  utilities,\n  styles,\n  components,\n  callbacks,\n  savedUserSettings,\n  onSaveUserSettings\n}) {\n  // Built-in export: the inner DataGrid shows the export button (registry ExportableData) and takes its\n  // rows from getExportRows: every record matching extraFilter, the text filter and the current sort,\n  // not only the loaded page. The columns are the grid''s displayed columns.\n\n  const ENTITY_EXPORT_MAX_ROWS = 100000;\n\n  /** The grid''s text filter: a row matches when any displayed field contains the text, case-insensitively. */\n  function filterRowsByText(rows, fieldNames, text) {\n    if (!text) return rows;\n    const search = text.toLowerCase();\n    return rows.filter(row => row && fieldNames.some(name => row[name] != null && String(row[name]).toLowerCase().includes(search)));\n  }\n\n  /**\n   * Every matching record in the given order, up to ENTITY_EXPORT_MAX_ROWS. `totalRowCount` is set\n   * (and a warning logged) only when the cap cut the result short.\n   */\n  async function loadAllRowsForExport(rv, params) {\n    const result = await rv.RunView({ ...params, ResultType: ''simple'', MaxRows: ENTITY_EXPORT_MAX_ROWS });\n    if (result && result.Success) {\n      const rows = result.Results || [];\n      const capped = result.TotalRowCount != null && result.TotalRowCount > rows.length;\n      if (capped) {\n        console.warn(`[EntityDataGrid] Export of $' || CAST('' AS TEXT) || '{params.EntityName} is capped at $' || CAST('' AS TEXT) || '{rows.length} of $' || CAST('' AS TEXT) || '{result.TotalRowCount} records.`);\n      }\n      return { rows, totalRowCount: capped ? result.TotalRowCount : null };\n    }\n    throw new Error(`Loading $' || CAST('' AS TEXT) || '{params.EntityName} for export failed: $' || CAST('' AS TEXT) || '{result?.ErrorMessage || ''RunView returned no result''}`);\n  }\n\n  /** The last line of a capped export, so the file says it is partial. The text filter only saw the loaded records. */\n  function cappedExportNote(loaded, total, filterText) {\n    const count = `$' || CAST('' AS TEXT) || '{loaded.toLocaleString(''en-US'')} of $' || CAST('' AS TEXT) || '{total.toLocaleString(''en-US'')}`;\n    return filterText\n      ? `Partial export: only the first $' || CAST('' AS TEXT) || '{count} records were searched for \"$' || CAST('' AS TEXT) || '{filterText}\".`\n      : `Partial export: the first $' || CAST('' AS TEXT) || '{count} records.`;\n  }\n\n  // Get DataGrid and ExportableData components from registry\n  const { DataGrid, ExportableData } = components;\n\n  // Theme tokens, with the previous hardcoded values kept as fallbacks for a host\n  // that renders this component without styles.\n  const themeColors = styles?.colors || {};\n  const textColor = themeColors.text || ''#262626'';\n  const bodyColor = themeColors.textSecondary || ''#595959'';\n  const mutedColor = themeColors.textTertiary || ''#8c8c8c'';\n  const disabledColor = themeColors.textTertiary || ''#bfbfbf'';\n  const surfaceColor = themeColors.background || ''#fff'';\n  const surfaceAltColor = themeColors.surface || ''#fafafa'';\n  const surfaceMutedColor = themeColors.surfaceHover || ''#f5f5f5'';\n  const borderColor = themeColors.border || ''#d9d9d9'';\n  const borderLightColor = themeColors.borderLight || ''#f0f0f0'';\n  const primaryColor = themeColors.primary || ''#1890ff'';\n  const textInverseColor = themeColors.textInverse || ''white'';\n  const errorColor = themeColors.error || ''#ff4d4f'';\n  const errorStrongColor = themeColors.error || ''#cf1322'';\n  const errorSurfaceColor = themeColors.errorLight || ''#fff2f0'';\n  const successColor = themeColors.success || ''#389e0d'';\n  const successSurfaceColor = themeColors.successLight || ''#f6ffed'';\n  const successBorderColor = themeColors.successBorder || ''#b7eb8f'';\n  const warningColor = themeColors.warning || ''#d48806'';\n  const warningStrongColor = themeColors.warning || ''#d46b08'';\n  const warningTextColor = themeColors.warningText || ''#8c6c00'';\n  const warningSurfaceColor = themeColors.warningLight || ''#fffbe6'';\n  const warningSurfaceAltColor = themeColors.warningLight || ''#fff7e6'';\n  const warningBorderColor = themeColors.warningBorder || ''#ffe58f'';\n  const warningBorderAltColor = themeColors.warningBorder || ''#ffd591'';\n  const infoColor = themeColors.info || ''#096dd9'';\n  const infoStrongColor = themeColors.info || ''#0050b3'';\n  const infoSurfaceColor = themeColors.infoLight || ''#e6f7ff'';\n  const infoBorderColor = themeColors.infoBorder || ''#91d5ff'';\n  // Translucent version of a themed color. Appending hex alpha to the token directly\n  // would break on any theme that expresses background as rgb() or a named color.\n  const withAlpha = (color, alpha, fallback) => {\n    if (typeof color !== ''string'') return fallback;\n    const hex = color.trim().replace(''#'', '''');\n    const full = hex.length === 3 ? hex.split('''').map(ch => ch + ch).join('''') : hex;\n    if (!/^[0-9a-fA-F]{6}$/.test(full)) return fallback;\n    const int = parseInt(full, 16);\n    return `rgba($' || CAST('' AS TEXT) || '{(int >> 16) & 255}, $' || CAST('' AS TEXT) || '{(int >> 8) & 255}, $' || CAST('' AS TEXT) || '{int & 255}, $' || CAST('' AS TEXT) || '{alpha})`;\n  };\n  const scrimColor = withAlpha(themeColors.background, 0.85, ''rgba(255, 255, 255, 0.85)'');\n  const overlayColor = withAlpha(themeColors.background, 0.7, ''rgba(255, 255, 255, 0.7)'');\n  const shadowColor = themeColors.shadowLarge || ''rgba(0,0,0,0.15)'';\n  const shadowSoftColor = themeColors.shadowMedium || ''rgba(0,0,0,0.1)'';\n\n  // State management for adaptive caching\n  const [data, setData] = React.useState(null); // Current page data for display\n  const [allDataCache, setAllDataCache] = React.useState(null); // Full cache mode: all records\n  const [originalDataOrder, setOriginalDataOrder] = React.useState(null); // Full cache mode: preserve original order\n  const [pageCache, setPageCache] = React.useState(new Map()); // Partial cache mode: Map<pageNum, data>\n  const [cacheMode, setCacheMode] = React.useState(''loading''); // ''full'' | ''partial'' | ''loading''\n  const [loading, setLoading] = React.useState(false);\n  const [sortLoading, setSortLoading] = React.useState(false); // Separate loading state for sorts\n  const [error, setError] = React.useState(null);\n  const [currentPage, setCurrentPage] = React.useState(initialPage);\n  const [currentPageSize, setCurrentPageSize] = React.useState(pageSize);\n  const [totalRecords, setTotalRecords] = React.useState(null);\n  const [entityInfo, setEntityInfo] = React.useState(null);\n  const [currentOrderBy, setCurrentOrderBy] = React.useState(orderBy || '''');\n  const [defaultOrderBy, setDefaultOrderBy] = React.useState(orderBy || ''''); // Track initial/default order\n  const [currentSortColumn, setCurrentSortColumn] = React.useState(null); // Track active sort column\n  const [currentSortDirection, setCurrentSortDirection] = React.useState(null); // Track sort direction (''asc'' | ''desc'')\n  const [currentFilter, setCurrentFilter] = React.useState(''''); // DataGrid text filter\n  const [refreshTrigger, setRefreshTrigger] = React.useState(0);\n  const [showFilterWarning, setShowFilterWarning] = React.useState(false);\n\n  // Load entity metadata\n  React.useEffect(() => {\n    if (!entityName || !utilities?.md?.Entities) {\n      setEntityInfo(null);\n      return;\n    }\n\n    const entity = utilities.md.Entities.find(e => e.Name === entityName);\n    if (entity) {\n      setEntityInfo(entity);\n    } else {\n      console.warn(`[EntityDataGrid] Entity ''$' || CAST('' AS TEXT) || '{entityName}'' not found in metadata`);\n      setEntityInfo(null);\n    }\n  }, [entityName, utilities]);\n\n  // Auto-detect fields from entity metadata if not provided\n  const autoDetectedFields = React.useMemo(() => {\n    // If user provided fields, validate them\n    if (fields) {\n      if (!entityInfo?.Fields) {\n        // Can''t validate without metadata - return as-is\n        return fields;\n      }\n\n      const validFields = [];\n      const invalidFields = [];\n\n      fields.forEach(fieldDef => {\n        const fieldName = typeof fieldDef === ''string'' ? fieldDef : fieldDef.field;\n        const exists = entityInfo.Fields.some(f => f.Name === fieldName);\n\n        if (exists) {\n          validFields.push(fieldDef);\n        } else {\n          invalidFields.push(fieldName);\n        }\n      });\n\n      // Log warning for invalid fields\n      if (invalidFields.length > 0) {\n        const availableFields = entityInfo.Fields\n          .filter(f => !f.Name.startsWith(''__mj'') || [''__mj_CreatedAt'', ''__mj_UpdatedAt''].includes(f.Name))\n          .map(f => f.Name)\n          .join('', '');\n\n        console.warn(\n          `[EntityDataGrid] The following fields were not found in entity ''$' || CAST('' AS TEXT) || '{entityName}'': $' || CAST('' AS TEXT) || '{invalidFields.join('', '')}.\\n` +\n          `Available fields: $' || CAST('' AS TEXT) || '{availableFields}`\n        );\n      }\n\n      return validFields.length > 0 ? validFields : null;\n    }\n\n    // Auto-detect fields if not provided\n    if (!entityInfo?.Fields) return null;\n\n    const detectedFields = entityInfo.Fields\n      .filter(f => {\n        if (f.Name.startsWith(''__mj'') && ![''__mj_CreatedAt'', ''__mj_UpdatedAt''].includes(f.Name)) {\n          return false;\n        }\n        if (f.Type && [''image'', ''varbinary'', ''binary''].some(t => f.Type.toLowerCase().includes(t))) {\n          return false;\n        }\n        return true;\n      })\n      .slice(0, 15)\n      .map(f => f.Name);\n\n    return detectedFields.length > 0 ? detectedFields : null;\n  }, [entityInfo, fields, entityName]);\n\n  // Extract just the field names from autoDetectedFields for filtering/searching\n  // This handles both string arrays and ColumnDef object arrays\n  const fieldNames = React.useMemo(() => {\n    if (!autoDetectedFields) return [];\n    return autoDetectedFields.map(fieldDef =>\n      typeof fieldDef === ''string'' ? fieldDef : fieldDef.field\n    );\n  }, [autoDetectedFields]);\n\n  // Auto-detect primary keys from entity metadata (always use metadata, no override)\n  const autoDetectedPrimaryKeys = React.useMemo(() => {\n    if (!entityInfo?.Fields) return [''ID'']; // Fallback to ''ID''\n\n    const pkFields = entityInfo.Fields.filter(f => f.IsPrimaryKey).map(f => f.Name);\n    return pkFields.length > 0 ? pkFields : [''ID''];\n  }, [entityInfo]);\n\n  // Transform fields into column definitions with sortable property and sortOrder state\n  // This allows us to control sorting behavior while showing sort UI\n  const columnDefinitions = React.useMemo(() => {\n    // ALWAYS use autoDetectedFields (which has been validated)\n    if (!autoDetectedFields) return null;\n\n    // Handle mixed arrays of strings and ColumnDef objects\n    return autoDetectedFields.map(fieldDef => {\n      // Check if this specific element is a ColumnDef object or string\n      if (typeof fieldDef === ''object'' && fieldDef.field) {\n        // It''s a ColumnDef object - enhance it with sortable and sortOrder\n        const columnSortable = fieldDef.sortable !== undefined ? fieldDef.sortable : enableSorting;\n\n        return {\n          ...fieldDef,\n          sortable: columnSortable,\n          sortOrder: (columnSortable && fieldDef.field === currentSortColumn)\n            ? (currentSortDirection === ''asc'' ? ''ascend'' : ''descend'')\n            : undefined\n        };\n      } else {\n        // It''s a string field name - convert to column object\n        const fieldName = fieldDef; // It''s a string\n        return {\n          field: fieldName,\n          sortable: enableSorting,\n          sortOrder: (enableSorting && fieldName === currentSortColumn)\n            ? (currentSortDirection === ''asc'' ? ''ascend'' : ''descend'')\n            : undefined\n        };\n      }\n    });\n  }, [autoDetectedFields, enableSorting, currentSortColumn, currentSortDirection]);\n\n  // Determine default orderBy if not provided\n  const effectiveOrderBy = React.useMemo(() => {\n    if (currentOrderBy) return currentOrderBy;\n    if (autoDetectedPrimaryKeys && autoDetectedPrimaryKeys.length > 0) {\n      return autoDetectedPrimaryKeys.join('', '');\n    }\n    if (entityInfo?.Fields && entityInfo.Fields.length > 0) {\n      return entityInfo.Fields[0].Name;\n    }\n    return ''ID'';\n  }, [currentOrderBy, autoDetectedPrimaryKeys, entityInfo]);\n\n  // Build searchable dataset from all cached data (full + partial modes)\n  const searchableData = React.useMemo(() => {\n    if (cacheMode === ''full'' && allDataCache) {\n      // Full cache: search all loaded records\n      return allDataCache;\n    } else if (cacheMode === ''partial'' && pageCache.size > 0) {\n      // Partial cache: search all cached pages (user has visited)\n      const cachedPages = Array.from(pageCache.values()).flat();\n\n      // Remove duplicates by primary key\n      const uniqueRecords = new Map();\n      cachedPages.forEach(record => {\n        const key = autoDetectedPrimaryKeys.map(pk => record[pk]).join(''|'');\n        uniqueRecords.set(key, record);\n      });\n\n      return Array.from(uniqueRecords.values());\n    }\n    return [];\n  }, [cacheMode, allDataCache, pageCache, autoDetectedPrimaryKeys]);\n\n  // Clear caches when key parameters change\n  React.useEffect(() => {\n    setAllDataCache(null);\n    setPageCache(new Map());\n    setCacheMode(''loading'');\n    setCurrentPage(1);\n    setShowFilterWarning(false);\n  }, [entityName, extraFilter, refreshTrigger]);\n\n  // Initial data load - determines cache mode\n  React.useEffect(() => {\n    if (!entityName || !utilities?.rv) {\n      setError(''Missing required utilities or entityName'');\n      setData([]);\n      setCacheMode(''partial'');\n      return;\n    }\n\n    const loadInitialData = async () => {\n      setLoading(true);\n      setError(null);\n\n      try {\n        // Set default order if not already set (for three-state sort)\n        if (!defaultOrderBy) {\n          setDefaultOrderBy(effectiveOrderBy);\n        }\n\n        // Load maxCachedRows to determine cache mode\n        const runViewParams = {\n          EntityName: entityName,\n          ExtraFilter: extraFilter || '''',\n          OrderBy: effectiveOrderBy,\n          ResultType: ''simple'', // Use ''simple'' for plain objects, not entity instances\n          MaxRows: maxCachedRows,\n          Skip: 0\n        };\n\n        const result = await utilities.rv.RunView(runViewParams);\n\n        if (result && result.Success) {\n          const loadedData = result.Results || [];\n          // Use TotalRowCount which is the total matching records (not limited by MaxRows)\n          // RowCount is just the number of rows returned in this specific result\n          const totalCount = result.TotalRowCount != null ? result.TotalRowCount : (result.RowCount != null ? result.RowCount : loadedData.length);\n\n          setTotalRecords(totalCount);\n\n          // Determine cache mode based on total records vs maxCachedRows\n          if (totalCount <= maxCachedRows) {\n            // FULL CACHE MODE: We have all the data\n            setCacheMode(''full'');\n            setAllDataCache(loadedData);\n            setOriginalDataOrder(loadedData); // Preserve original order for clear sort\n            setData(loadedData.slice(0, currentPageSize));\n            setPageCache(new Map());\n\n            if (onCacheModeChanged) {\n              onCacheModeChanged({\n                cacheMode: ''full'',\n                totalRecords: totalCount,\n                maxCachedRows: maxCachedRows\n              });\n            }\n          } else {\n            // PARTIAL CACHE MODE: More data exists on server\n            setCacheMode(''partial'');\n            setAllDataCache(null);\n\n            // Cache all loaded pages (not just the first page)\n            // We loaded maxCachedRows records, so cache them all for searching\n            if (enablePageCache) {\n              const newPageCache = new Map();\n              const totalPages = Math.ceil(loadedData.length / currentPageSize);\n\n              for (let pageNum = 1; pageNum <= totalPages; pageNum++) {\n                const startIdx = (pageNum - 1) * currentPageSize;\n                const endIdx = Math.min(startIdx + currentPageSize, loadedData.length);\n                const pageData = loadedData.slice(startIdx, endIdx);\n                newPageCache.set(pageNum, pageData);\n              }\n\n              setPageCache(newPageCache);\n            }\n\n            // Display first page\n            const firstPageData = loadedData.slice(0, currentPageSize);\n            setData(firstPageData);\n\n            if (onCacheModeChanged) {\n              onCacheModeChanged({\n                cacheMode: ''partial'',\n                totalRecords: totalCount,\n                maxCachedRows: maxCachedRows\n              });\n            }\n          }\n\n          if (onDataLoaded) {\n            onDataLoaded({\n              data: loadedData,\n              totalRecords: totalCount,\n              pageNumber: 1,\n              pageSize: currentPageSize,\n              cacheMode: totalCount <= maxCachedRows ? ''full'' : ''partial''\n            });\n          }\n        } else {\n          const errorMsg = result?.ErrorMessage || ''Failed to load data'';\n          setError(errorMsg);\n          setData([]);\n          setCacheMode(''partial'');\n\n          if (onLoadError) {\n            onLoadError({\n              error: errorMsg,\n              extraFilter: extraFilter,\n              entityName: entityName\n            });\n          }\n        }\n      } catch (err) {\n        const errorMsg = err.message || ''Network error occurred'';\n        setError(errorMsg);\n        setData([]);\n        setCacheMode(''partial'');\n\n        if (onLoadError) {\n          onLoadError({\n            error: errorMsg,\n            extraFilter: extraFilter,\n            entityName: entityName\n          });\n        }\n      } finally {\n        setLoading(false);\n        setSortLoading(false); // Clear sort loading state\n      }\n    };\n\n    loadInitialData();\n  }, [entityName, extraFilter, effectiveOrderBy, refreshTrigger, maxCachedRows, utilities]);\n\n  // Handle pagination in different cache modes\n  React.useEffect(() => {\n    // Skip if initial load hasn''t completed\n    if (cacheMode === ''loading'') return;\n\n    const loadPageData = async () => {\n      if (cacheMode === ''full'') {\n        // FULL CACHE MODE: Slice from allDataCache\n        if (!allDataCache || allDataCache.length === 0) return; // Guard: wait for cache to be populated\n\n        const startIdx = (currentPage - 1) * currentPageSize;\n        const endIdx = startIdx + currentPageSize;\n        const pageData = allDataCache.slice(startIdx, endIdx);\n        setData(pageData);\n\n        if (onPageChanged) {\n          onPageChanged({\n            pageNumber: currentPage,\n            pageSize: currentPageSize,\n            totalRecords: totalRecords,\n            totalPages: Math.ceil((totalRecords || 0) / currentPageSize),\n            visibleRows: pageData,\n            cacheMode: ''full'',\n            cacheHit: true\n          });\n        }\n      } else {\n        // PARTIAL CACHE MODE: Check cache or fetch from server\n        const cacheHit = enablePageCache && pageCache.has(currentPage);\n\n        if (cacheHit) {\n          // Use cached page\n          const cachedPage = pageCache.get(currentPage);\n          setData(cachedPage);\n\n          if (onPageChanged) {\n            onPageChanged({\n              pageNumber: currentPage,\n              pageSize: currentPageSize,\n              totalRecords: totalRecords,\n              totalPages: totalRecords ? Math.ceil(totalRecords / currentPageSize) : null,\n              visibleRows: cachedPage,\n              cacheMode: ''partial'',\n              cacheHit: true\n            });\n          }\n        } else {\n          // Fetch page from server\n          setLoading(true);\n\n          try {\n            const skipRecords = (currentPage - 1) * currentPageSize;\n            const result = await utilities.rv.RunView({\n              EntityName: entityName,\n              ExtraFilter: extraFilter || '''',\n              OrderBy: effectiveOrderBy,\n              ResultType: ''simple'', // Use ''simple'' for plain objects, not entity instances\n              MaxRows: currentPageSize,\n              Skip: skipRecords\n            });\n\n            if (result && result.Success) {\n              const pageData = result.Results || [];\n              setData(pageData);\n\n              // Cache this page (with LRU eviction if needed)\n              if (enablePageCache) {\n                const newCache = new Map(pageCache);\n                newCache.set(currentPage, pageData);\n\n                // LRU eviction: Keep only last 10 pages\n                if (newCache.size > 10) {\n                  const firstKey = newCache.keys().next().value;\n                  newCache.delete(firstKey);\n                }\n\n                setPageCache(newCache);\n              }\n\n              if (onPageChanged) {\n                onPageChanged({\n                  pageNumber: currentPage,\n                  pageSize: currentPageSize,\n                  totalRecords: totalRecords,\n                  totalPages: totalRecords ? Math.ceil(totalRecords / currentPageSize) : null,\n                  visibleRows: pageData,\n                  cacheMode: ''partial'',\n                  cacheHit: false\n                });\n              }\n            }\n          } catch (err) {\n            console.error(''[EntityDataGrid] Error loading page:'', err);\n          } finally {\n            setLoading(false);\n          }\n        }\n      }\n    };\n\n    loadPageData();\n  }, [currentPage, cacheMode]); // Intentionally minimal deps - page changes only\n\n  // Handle page change\n  const handlePageChange = (newPage) => {\n    if (newPage < 1) return;\n    const maxPage = totalRecords ? Math.ceil(totalRecords / currentPageSize) : Infinity;\n    if (newPage > maxPage) return;\n\n    setCurrentPage(newPage);\n  };\n\n  // Handle page size change\n  const handlePageSizeChange = (newSize) => {\n    setCurrentPageSize(newSize);\n    setCurrentPage(1);\n\n    // In full cache mode, just re-slice the data\n    if (cacheMode === ''full'' && allDataCache) {\n      setData(allDataCache.slice(0, newSize));\n    }\n    // In partial cache mode, clear page cache and reload\n    else if (cacheMode === ''partial'') {\n      setPageCache(new Map());\n      setRefreshTrigger(prev => prev + 1);\n    }\n  };\n\n  // Handle sorting (three-state: asc -> desc -> clear)\n  const handleSort = (sortInfo) => {\n    if (!sortInfo || !sortInfo.sortState) return;\n\n    const { column, direction } = sortInfo.sortState;\n\n    // Three-state sorting logic\n    if (direction === null) {\n      // Third click: Clear sort and return to default order\n      setCurrentSortColumn(null);\n      setCurrentSortDirection(null);\n      setCurrentOrderBy(defaultOrderBy);\n\n      if (cacheMode === ''full'' && originalDataOrder) {\n        // Full cache: Restore original order without server reload\n        setAllDataCache(originalDataOrder);\n        setData(originalDataOrder.slice(0, currentPageSize));\n        setCurrentPage(1);\n      } else {\n        // Partial mode: reload with default order from server\n        setPageCache(new Map());\n        setCurrentPage(1);\n        setRefreshTrigger(prev => prev + 1);\n      }\n    } else {\n      // First or second click: Apply sort\n      const newOrderBy = `$' || CAST('' AS TEXT) || '{column} $' || CAST('' AS TEXT) || '{direction === ''asc'' ? ''ASC'' : ''DESC''}`;\n\n      // Update sort state for UI tracking\n      setCurrentSortColumn(column);\n      setCurrentSortDirection(direction);\n\n      if (cacheMode === ''full'' && allDataCache) {\n        // CLIENT-SIDE SORT: Sort allDataCache and update display\n        const sorted = [...allDataCache].sort((a, b) => {\n          const valA = a[column];\n          const valB = b[column];\n\n          if (valA == null) return 1;\n          if (valB == null) return -1;\n\n          if (typeof valA === ''string'') {\n            const cmp = valA.localeCompare(valB);\n            return direction === ''asc'' ? cmp : -cmp;\n          }\n\n          return direction === ''asc'' ? valA - valB : valB - valA;\n        });\n\n        setAllDataCache(sorted);\n        const startIdx = (currentPage - 1) * currentPageSize;\n        setData(sorted.slice(startIdx, startIdx + currentPageSize));\n      } else {\n        // PARTIAL CACHE MODE: Server-side sort\n        // Show loading overlay while keeping data visible for better UX\n        setSortLoading(true);\n        setCurrentOrderBy(newOrderBy);\n        setPageCache(new Map());\n        setCurrentPage(1);\n        setRefreshTrigger(prev => prev + 1);\n      }\n    }\n\n    if (onSortChanged) {\n      onSortChanged(sortInfo);\n    }\n  };\n\n  // Handle DataGrid text filter\n  const handleFilter = (filterInfo) => {\n    const filterValue = filterInfo?.filterValue || '''';\n    setCurrentFilter(filterValue);\n\n    if (filterValue && searchableData.length > 0) {\n      // FILTER ACROSS ALL CACHED DATA (both full and partial modes)\n      const filtered = searchableData.filter(row => {\n        return fieldNames.some(fieldName => {\n          const value = row[fieldName];\n          return value != null && String(value).toLowerCase().includes(filterValue.toLowerCase());\n        });\n      });\n\n      setData(filtered.slice(0, currentPageSize));\n      setCurrentPage(1); // Reset to first page of filtered results\n\n      // Show warning in partial cache mode if not all records are cached\n      if (cacheMode === ''partial'' && totalRecords > searchableData.length) {\n        setShowFilterWarning(true);\n      } else {\n        setShowFilterWarning(false);\n      }\n    } else {\n      // No filter: restore original view for current page\n      if (cacheMode === ''full'' && allDataCache) {\n        const startIdx = (currentPage - 1) * currentPageSize;\n        const endIdx = startIdx + currentPageSize;\n        setData(allDataCache.slice(startIdx, endIdx));\n      } else if (cacheMode === ''partial'' && pageCache.has(currentPage)) {\n        setData(pageCache.get(currentPage));\n      }\n      setShowFilterWarning(false);\n    }\n\n    if (onFilterChanged) {\n      onFilterChanged(filterInfo);\n    }\n  };\n\n  // Handle refresh\n  const handleRefresh = () => {\n    setAllDataCache(null);\n    setPageCache(new Map());\n    setCurrentPage(1);\n    setShowFilterWarning(false);\n    setRefreshTrigger(prev => prev + 1);\n  };\n\n  // Calculate pagination info\n  const paginationInfo = React.useMemo(() => {\n    const totalPages = totalRecords != null && currentPageSize > 0\n      ? Math.ceil(totalRecords / currentPageSize)\n      : null;\n\n    const hasPrevious = currentPage > 1;\n    const hasNext = cacheMode === ''full''\n      ? (allDataCache && ((currentPage * currentPageSize) < allDataCache.length))\n      : (totalPages != null ? currentPage < totalPages : (data && data.length === currentPageSize));\n\n    const startRecord = totalRecords != null && totalRecords > 0\n      ? ((currentPage - 1) * currentPageSize) + 1\n      : 0;\n\n    const endRecord = cacheMode === ''full''\n      ? Math.min(currentPage * currentPageSize, allDataCache?.length || 0)\n      : (totalRecords != null\n          ? Math.min(currentPage * currentPageSize, totalRecords)\n          : (data ? ((currentPage - 1) * currentPageSize + data.length) : 0));\n\n    return {\n      totalPages,\n      hasPrevious,\n      hasNext,\n      startRecord,\n      endRecord\n    };\n  }, [currentPage, currentPageSize, totalRecords, data, cacheMode, allDataCache]);\n\n  // Built-in export (see the export helpers at the top of the component). Callers never wrap EntityDataGrid in ExportableData.\n  const exportEnabled = exportable !== false && Boolean(ExportableData);\n  const exportTitle = exportLabel || entityName || ''Data'';\n  // Full cache mode already holds every record in the current sort; otherwise load them all.\n  const getExportRows = async () => {\n    if (cacheMode === ''full'' && allDataCache) {\n      return filterRowsByText(allDataCache, fieldNames, currentFilter);\n    }\n    const params = { EntityName: entityName, ExtraFilter: extraFilter || '''', OrderBy: effectiveOrderBy };\n    // Validated against metadata, so RunView accepts them; the primary keys ride along so the file keeps record identity.\n    if (entityInfo) params.Fields = [...new Set([...autoDetectedPrimaryKeys, ...fieldNames])];\n    const { rows, totalRowCount } = await loadAllRowsForExport(utilities.rv, params);\n    const filtered = filterRowsByText(rows, fieldNames, currentFilter);\n    return totalRowCount ? { rows: filtered, note: cappedExportNote(rows.length, totalRowCount, currentFilter) } : filtered;\n  };\n\n  // Render error state\n  if (error) {\n    return (\n      <div style={{\n        padding: ''24px'',\n        border: `1px solid $' || CAST('' AS TEXT) || '{errorColor}`,\n        borderRadius: ''4px'',\n        backgroundColor: errorSurfaceColor,\n        textAlign: ''center''\n      }}>\n        <div style={{\n          fontSize: ''48px'',\n          color: errorColor,\n          marginBottom: ''16px''\n        }}>\n          ⚠️\n        </div>\n        <div style={{\n          fontSize: ''16px'',\n          fontWeight: 600,\n          color: errorStrongColor,\n          marginBottom: ''8px''\n        }}>\n          Unable to Load Data\n        </div>\n        <div style={{\n          fontSize: ''14px'',\n          color: bodyColor,\n          marginBottom: ''4px''\n        }}>\n          {error}\n        </div>\n        {extraFilter && (\n          <div style={{\n            fontSize: ''12px'',\n            color: mutedColor,\n            marginTop: ''8px'',\n            fontFamily: ''monospace'',\n            backgroundColor: surfaceAltColor,\n            padding: ''8px'',\n            borderRadius: ''4px'',\n            display: ''inline-block''\n          }}>\n            Filter: {extraFilter}\n          </div>\n        )}\n        <div style={{ marginTop: ''16px'' }}>\n          <button\n            onClick={handleRefresh}\n            style={{\n              padding: ''8px 16px'',\n              backgroundColor: primaryColor,\n              color: textInverseColor,\n              border: ''none'',\n              borderRadius: ''4px'',\n              cursor: ''pointer'',\n              fontSize: ''14px'',\n              fontWeight: 500\n            }}\n          >\n            🔄 Retry\n          </button>\n        </div>\n      </div>\n    );\n  }\n\n  // Render initial loading state\n  if (cacheMode === ''loading'' || (loading && data === null)) {\n    return (\n      <div style={{\n        padding: ''60px 24px'',\n        textAlign: ''center'',\n        color: bodyColor\n      }}>\n        <div style={{\n          fontSize: ''48px'',\n          marginBottom: ''16px'',\n          animation: ''spin 1s linear infinite''\n        }}>\n          ⏳\n        </div>\n        <div style={{ fontSize: ''16px'' }}>\n          Loading {entityName || ''records''}...\n        </div>\n        <style>{`\n          @keyframes spin {\n            from { transform: rotate(0deg); }\n            to { transform: rotate(360deg); }\n          }\n        `}</style>\n      </div>\n    );\n  }\n\n  // Check for DataGrid component\n  if (!DataGrid) {\n    return (\n      <div style={{\n        padding: ''24px'',\n        border: `1px solid $' || CAST('' AS TEXT) || '{errorColor}`,\n        borderRadius: ''4px'',\n        backgroundColor: errorSurfaceColor,\n        color: errorStrongColor,\n        textAlign: ''center''\n      }}>\n        Error: DataGrid component not found. Please ensure DataGrid is properly registered.\n      </div>\n    );\n  }\n\n  // Render success state with DataGrid\n  const content = (\n    <div style={{ width: ''100%'', position: ''relative'' }}>\n      {/* Cache Mode Indicator */}\n      {showCacheModeIndicator && (\n        <div style={{\n          marginBottom: ''12px'',\n          padding: ''8px 12px'',\n          backgroundColor: cacheMode === ''full'' ? successSurfaceColor : warningSurfaceAltColor,\n          border: `1px solid $' || CAST('' AS TEXT) || '{cacheMode === ''full'' ? successBorderColor : warningBorderAltColor}`,\n          borderRadius: ''4px'',\n          fontSize: ''13px'',\n          color: cacheMode === ''full'' ? successColor : warningColor,\n          display: ''flex'',\n          justifyContent: ''space-between'',\n          alignItems: ''center''\n        }}>\n          <span>\n            {cacheMode === ''full''\n              ? `✓ All $' || CAST('' AS TEXT) || '{totalRecords?.toLocaleString() || 0} records loaded (instant sort/filter)`\n              : `Showing first $' || CAST('' AS TEXT) || '{maxCachedRows.toLocaleString()} of $' || CAST('' AS TEXT) || '{totalRecords?.toLocaleString() || ''?''} records`}\n          </span>\n          {showRefreshButton && (\n            <button\n              onClick={handleRefresh}\n              disabled={loading}\n              style={{\n                padding: ''4px 8px'',\n                backgroundColor: ''transparent'',\n                border: ''1px solid currentColor'',\n                borderRadius: ''3px'',\n                cursor: loading ? ''not-allowed'' : ''pointer'',\n                fontSize: ''12px'',\n                color: ''inherit''\n              }}\n            >\n              🔄 Refresh\n            </button>\n          )}\n        </div>\n      )}\n\n      {/* Partial Results Warning */}\n      {cacheMode === ''partial'' && warnOnPartialResults && (\n        <div style={{\n          marginBottom: ''12px'',\n          padding: ''12px 16px'',\n          backgroundColor: warningSurfaceColor,\n          border: `1px solid $' || CAST('' AS TEXT) || '{warningBorderColor}`,\n          borderRadius: ''4px'',\n          fontSize: ''14px''\n        }}>\n          <div style={{ fontWeight: 600, color: warningStrongColor, marginBottom: ''4px'' }}>\n            ⚠️ Viewing Partial Results\n          </div>\n          <div style={{ color: warningTextColor }}>\n            Loading {totalRecords?.toLocaleString()} records in paginated mode. Sorting and text search operate on current page only. For full-dataset operations, use ''extraFilter'' to reduce total records or increase ''maxCachedRows''.\n          </div>\n        </div>\n      )}\n\n      {/* Text Filter Warning in Partial Mode */}\n      {showFilterWarning && cacheMode === ''partial'' && (\n        <div style={{\n          marginBottom: ''12px'',\n          padding: ''12px 16px'',\n          backgroundColor: infoSurfaceColor,\n          border: `1px solid $' || CAST('' AS TEXT) || '{infoBorderColor}`,\n          borderRadius: ''4px'',\n          fontSize: ''14px'',\n          display: ''flex'',\n          justifyContent: ''space-between'',\n          alignItems: ''center''\n        }}>\n          <div>\n            <div style={{ fontWeight: 600, color: infoStrongColor, marginBottom: ''4px'' }}>\n              🔍 Searching {searchableData.length.toLocaleString()} of {totalRecords?.toLocaleString()} records\n            </div>\n            <div style={{ color: infoColor }}>\n              Text search filters cached data only. Some matches may not be visible.\n              Component designers can increase ''maxCachedRows'' or use ''extraFilter'' for complete database-level search.\n            </div>\n          </div>\n          <button\n            onClick={() => setShowFilterWarning(false)}\n            style={{\n              padding: ''4px 8px'',\n              backgroundColor: ''transparent'',\n              border: ''none'',\n              cursor: ''pointer'',\n              fontSize: ''16px'',\n              color: infoColor\n            }}\n          >\n            ✕\n          </button>\n        </div>\n      )}\n\n      {/* DataGrid with loaded data - wrapped in relative container for loading overlay */}\n      <div style={{ position: ''relative'' }}>\n        <DataGrid\n          data={data}\n          entityName={entityName}\n          entityPrimaryKeys={autoDetectedPrimaryKeys}\n          columns={columnDefinitions}\n          sorting={false} // Disable DataGrid''s internal sorting - we handle it via onSortChanged\n          paging={false} // We handle pagination ourselves\n          exportable={exportEnabled} // The grid''s toolbar shows the export button; its rows come from getExportRows,\n          exportLabel={exportTitle}  // since only one page is loaded here\n          exportGetRows={getExportRows}\n          filtering={enableFiltering}\n          selectionMode={selectionMode}\n          autoFitColumns={autoFitColumns}\n          onRowClick={onRowClick}\n          onSelectionChanged={onSelectionChanged}\n          onSortChanged={enableSorting ? handleSort : undefined}\n          onFilterChanged={handleFilter}\n          utilities={utilities}\n          styles={styles}\n          components={components}\n          callbacks={callbacks}\n          savedUserSettings={savedUserSettings}\n          onSaveUserSettings={onSaveUserSettings}\n        />\n\n        {/* Subtle loading overlay during sorts - keeps data visible */}\n        {sortLoading && (\n          <div style={{\n            position: ''absolute'',\n            top: 0,\n            left: 0,\n            right: 0,\n            bottom: 0,\n            backgroundColor: overlayColor,\n            display: ''flex'',\n            justifyContent: ''center'',\n            alignItems: ''center'',\n            zIndex: 10\n          }}>\n            <div style={{\n              padding: ''16px 24px'',\n              backgroundColor: surfaceColor,\n              border: `1px solid $' || CAST('' AS TEXT) || '{borderColor}`,\n              borderRadius: ''4px'',\n              boxShadow: `0 2px 8px $' || CAST('' AS TEXT) || '{shadowColor}`,\n              display: ''flex'',\n              alignItems: ''center'',\n              gap: ''12px''\n            }}>\n              <div style={{\n                width: ''20px'',\n                height: ''20px'',\n                border: `3px solid $' || CAST('' AS TEXT) || '{borderLightColor}`,\n                borderTop: `3px solid $' || CAST('' AS TEXT) || '{primaryColor}`,\n                borderRadius: ''50%'',\n                animation: ''spin 1s linear infinite''\n              }} />\n              <span style={{ fontSize: ''14px'', color: bodyColor }}>Sorting...</span>\n            </div>\n          </div>\n        )}\n\n        {/* Add keyframe animation for spinner */}\n        <style>{`\n          @keyframes spin {\n            0% { transform: rotate(0deg); }\n            100% { transform: rotate(360deg); }\n          }\n        `}</style>\n      </div>\n\n      {/* Custom pagination controls */}\n      <div style={{\n        marginTop: ''16px'',\n        display: ''flex'',\n        justifyContent: ''space-between'',\n        alignItems: ''center'',\n        padding: ''12px 0'',\n        borderTop: `1px solid $' || CAST('' AS TEXT) || '{borderLightColor}`\n      }}>\n        {/* Pagination info */}\n        <div style={{ fontSize: ''14px'', color: bodyColor }}>\n          {totalRecords != null ? (\n            <span>\n              {paginationInfo.startRecord}-{paginationInfo.endRecord} of {totalRecords.toLocaleString()} {entityName || ''records''}\n            </span>\n          ) : (\n            <span>\n              Showing {data?.length || 0} {entityName || ''records''}\n            </span>\n          )}\n        </div>\n\n        {/* Pagination controls */}\n        <div style={{ display: ''flex'', alignItems: ''center'', gap: ''12px'' }}>\n          {/* Page size selector */}\n          {showPageSizeChanger && (\n            <div style={{ display: ''flex'', alignItems: ''center'', gap: ''8px'' }}>\n              <span style={{ fontSize: ''14px'', color: bodyColor }}>Show:</span>\n              <select\n                value={currentPageSize}\n                onChange={(e) => handlePageSizeChange(Number(e.target.value))}\n                style={{\n                  padding: ''4px 8px'',\n                  border: `1px solid $' || CAST('' AS TEXT) || '{borderColor}`,\n                  borderRadius: ''4px'',\n                  fontSize: ''14px'',\n                  cursor: ''pointer''\n                }}\n              >\n                <option value={10}>10</option>\n                <option value={20}>20</option>\n                <option value={50}>50</option>\n                <option value={100}>100</option>\n                <option value={200}>200</option>\n              </select>\n            </div>\n          )}\n\n          {/* Previous button */}\n          <button\n            onClick={() => handlePageChange(currentPage - 1)}\n            disabled={!paginationInfo.hasPrevious || loading}\n            style={{\n              padding: ''6px 12px'',\n              backgroundColor: paginationInfo.hasPrevious && !loading ? surfaceColor : surfaceMutedColor,\n              border: `1px solid $' || CAST('' AS TEXT) || '{borderColor}`,\n              borderRadius: ''4px'',\n              cursor: paginationInfo.hasPrevious && !loading ? ''pointer'' : ''not-allowed'',\n              fontSize: ''14px'',\n              color: paginationInfo.hasPrevious && !loading ? textColor : disabledColor\n            }}\n          >\n            ← Previous\n          </button>\n\n          {/* Page indicator */}\n          <span style={{ fontSize: ''14px'', color: textColor, fontWeight: 500 }}>\n            Page {currentPage}\n            {paginationInfo.totalPages != null && (\n              <span style={{ color: mutedColor }}> of {paginationInfo.totalPages}</span>\n            )}\n          </span>\n\n          {/* Next button */}\n          <button\n            onClick={() => handlePageChange(currentPage + 1)}\n            disabled={!paginationInfo.hasNext || loading}\n            style={{\n              padding: ''6px 12px'',\n              backgroundColor: paginationInfo.hasNext && !loading ? surfaceColor : surfaceMutedColor,\n              border: `1px solid $' || CAST('' AS TEXT) || '{borderColor}`,\n              borderRadius: ''4px'',\n              cursor: paginationInfo.hasNext && !loading ? ''pointer'' : ''not-allowed'',\n              fontSize: ''14px'',\n              color: paginationInfo.hasNext && !loading ? textColor : disabledColor\n            }}\n          >\n            Next →\n          </button>\n        </div>\n      </div>\n\n      {/* Loading overlay for page changes in partial mode */}\n      {loading && data !== null && cacheMode === ''partial'' && (\n        <div style={{\n          position: ''absolute'',\n          top: showCacheModeIndicator ? ''60px'' : ''0'',\n          left: 0,\n          right: 0,\n          bottom: 0,\n          backgroundColor: scrimColor,\n          display: ''flex'',\n          alignItems: ''center'',\n          justifyContent: ''center'',\n          zIndex: 10,\n          borderRadius: ''4px''\n        }}>\n          <div style={{\n            padding: ''16px 32px'',\n            backgroundColor: surfaceColor,\n            border: `1px solid $' || CAST('' AS TEXT) || '{borderColor}`,\n            borderRadius: ''4px'',\n            boxShadow: `0 2px 8px $' || CAST('' AS TEXT) || '{shadowSoftColor}`,\n            fontSize: ''14px'',\n            color: bodyColor\n          }}>\n            ⏳ Loading page {currentPage}...\n          </div>\n        </div>\n      )}\n    </div>\n  );\n\n  return content;\n}\n","exampleUsage":"// Basic usage - auto-detects fields, enters full cache mode for small datasets\n<EntityDataGrid\n  entityName=\"Invoices\"\n  extraFilter=\"Status=''Unpaid''\"\n  pageSize={50}\n/>\n// If < 1000 unpaid invoices: Full cache mode, instant sort/filter\n// If > 1000 unpaid invoices: Partial cache mode, shows warning banner\n\n// ADVANCED COLUMN STYLING EXAMPLES:\n\n// Example 1: Custom Renderers with Formatting\n<EntityDataGrid\n  entityName=\"Products\"\n  fields={[\n    ''Name'',\n    ''SKU'',\n    {\n      field: ''Price'',\n      header: ''Unit Price'',\n      width: ''120px'',\n      render: (value, record) => {\n        const formatted = `$$' || CAST('' AS TEXT) || '{value.toFixed(2)}`;\n        return record.OnSale ? \n          <span style={{color: ''#cf1322'', fontWeight: ''bold''}}>{formatted} SALE!</span> :\n          formatted;\n      }\n    },\n    {\n      field: ''Stock'',\n      header: ''In Stock'',\n      width: ''100px'',\n      render: (value) => {\n        const color = value > 10 ? ''#389e0d'' : value > 0 ? ''#d48806'' : ''#cf1322'';\n        return <span style={{color, fontWeight: 600}}>{value}</span>;\n      }\n    },\n    ''Status''\n  ]}\n/>\n\n// Example 2: Calculated Columns\n<EntityDataGrid\n  entityName=\"Orders\"\n  fields={[\n    ''OrderNumber'',\n    ''SubTotal'',\n    ''Tax'',\n    {\n      field: ''SubTotal'', // Use existing field for data\n      header: ''Total (with Tax)'',\n      width: ''140px'',\n      render: (value, record) => {\n        const total = value + (record.Tax || 0);\n        return `$$' || CAST('' AS TEXT) || '{total.toFixed(2)}`;\n      }\n    },\n    ''Status''\n  ]}\n/>\n\n// Example 3: Conditional Styling & Icons\n<EntityDataGrid\n  entityName=\"Tasks\"\n  fields={[\n    {\n      field: ''Priority'',\n      width: ''100px'',\n      render: (value) => {\n        const styles = {\n          High: { color: ''#cf1322'', icon: ''🔴'' },\n          Medium: { color: ''#d48806'', icon: ''🟡'' },\n          Low: { color: ''#389e0d'', icon: ''🟢'' }\n        };\n        const style = styles[value] || {};\n        return <span style={{color: style.color}}>{style.icon} {value}</span>;\n      }\n    },\n    ''Title'',\n    ''AssignedTo'',\n    {\n      field: ''DueDate'',\n      header: ''Due'',\n      width: ''120px'',\n      render: (value) => {\n        const date = new Date(value);\n        const isOverdue = date < new Date();\n        return <span style={{color: isOverdue ? ''#cf1322'' : ''#262626''}}>\n          {date.toLocaleDateString()}\n        </span>;\n      }\n    }\n  ]}\n/>\n\n// Example 4: Links and Actions\n<EntityDataGrid\n  entityName=\"Customers\"\n  fields={[\n    ''Name'',\n    {\n      field: ''Email'',\n      width: ''200px'',\n      render: (value) => <a href={`mailto:$' || CAST('' AS TEXT) || '{value}`}>{value}</a>\n    },\n    {\n      field: ''Phone'',\n      width: ''150px'',\n      render: (value) => <a href={`tel:$' || CAST('' AS TEXT) || '{value}`}>{value}</a>\n    },\n    ''City'',\n    ''Status''\n  ]}\n/>\n\n// Example 5: Mix Simple and Advanced\n<EntityDataGrid\n  entityName=\"Invoices\"\n  fields={[\n    ''InvoiceNumber'',  // Simple string\n    ''CustomerName'',   // Simple string\n    { field: ''Total'', header: ''Amount'', width: ''120px'' },  // Custom header & width\n    ''Status'',  // Simple string (gets colored tag from value list)\n    {\n      field: ''DueDate'',\n      width: ''140px'',\n      sortable: false,  // Disable sorting for this column only\n      render: (value, record) => {\n        const daysUntil = Math.ceil((new Date(value) - new Date()) / (1000 * 60 * 60 * 24));\n        if (daysUntil < 0) return <span style={{color: ''#cf1322''}}>OVERDUE</span>;\n        if (daysUntil < 7) return <span style={{color: ''#d48806''}}>Due soon ({daysUntil}d)</span>;\n        return new Date(value).toLocaleDateString();\n      }\n    }\n  ]}\n/>\n\n// Drill-down from chart - typically small filtered datasets (full cache mode)\nconst handleMemberClick = (segment) => {\n  setSelectedMemberId(segment.records[0]?.MemberID);\n};\n\n<EntityDataGrid\n  entityName=\"Invoices\"\n  extraFilter={`MemberID=''$' || CAST('' AS TEXT) || '{selectedMemberId}''`}\n  fields={[''InvoiceNumber'', ''InvoiceDate'', ''Total'', ''Status'', ''DueDate'']}\n  orderBy=\"InvoiceDate DESC\"\n  pageSize={20}\n  onRowClick={handleInvoiceClick}\n  onCacheModeChanged={(info) => console.log(''Cache mode:'', info.cacheMode)}\n/>\n// Single member''s invoices usually < 1000 → Full cache, instant UX\n\n// Large dataset with higher cache limit\n<EntityDataGrid\n  entityName=\"CRM: Contacts\"\n  extraFilter=\"Status=''Active'' AND LastContactDate >= DATEADD(day, -30, GETDATE())\"\n  fields={[\n    ''FirstName'',\n    ''LastName'',\n    { field: ''Email'', header: ''Email Address'', width: ''250px'' },\n    ''LastContactDate'',\n    ''Status''\n  ]}\n  orderBy=\"LastContactDate DESC\"\n  pageSize={100}\n  maxCachedRows={2000}\n  enablePageCache={true}\n  showCacheModeIndicator={true}\n  warnOnPartialResults={true}\n  enableSorting={true}\n  enableFiltering={true}\n  showRefreshButton={true}\n  onPageChanged={(info) => {\n    console.log(`Page $' || CAST('' AS TEXT) || '{info.pageNumber}, Cache hit: $' || CAST('' AS TEXT) || '{info.cacheHit}`);\n  }}\n/>\n// If 1500 contacts: Enters full cache mode (< 2000), instant sort/filter\n// If 5000 contacts: Enters partial cache mode, server-side sort, page caching\n\n// Drilldown pattern with SimpleChart + EntityDataGrid\nconst [selectedCategory, setSelectedCategory] = React.useState(null);\n\n<div>\n  <SimpleChart\n    data={aggregatedData}  // Pre-aggregated from RunQuery\n    groupBy=\"Category\"\n    valueField=\"TotalRevenue\"\n    chartType=\"bar\"\n    title=\"Revenue by Category\"\n    onDataPointClick={(segment) => setSelectedCategory(segment.label)}\n  />\n  \n  {selectedCategory && (\n    <div style={{ marginTop: 20 }}>\n      <h3>Products in {selectedCategory}</h3>\n      <EntityDataGrid\n        entityName=\"Products\"\n        extraFilter={`Category=''$' || CAST('' AS TEXT) || '{selectedCategory}''`}\n        fields={[''ProductName'', ''UnitPrice'', ''StockQuantity'', ''Status'']}\n        orderBy=\"ProductName ASC\"\n        pageSize={50}\n        maxCachedRows={500}\n      />\n      {/* Category drill-down usually has < 500 products → Full cache mode */}\n    </div>\n  )}\n</div>\n\n// CACHE MODE BEHAVIOR EXAMPLES:\n\n// Scenario 1: Small filtered dataset (100 invoices for one account)\n// - Initial load: Fetches all 100 rows\n// - Cache mode: ''full''\n// - User sorts by Total: Instant client-side sort\n// - User pages: Instant array slicing\n// - User filters text: Instant client-side filter\n// - Result: Perfect instant UX\n\n// Scenario 2: Large dataset (50,000 total contacts)\n// - Initial load: Fetches first 1000 rows\n// - Cache mode: ''partial''\n// - Shows banner: ''Showing first 1,000 of 50,000 records. Refine your filter for better results.''\n// - User sorts by LastName: Triggers new RunView with OrderBy, clears cache\n// - User pages to page 2: Fetches page 2 (rows 21-40), caches it\n// - User pages back to page 1: Instant (cache hit)\n// - User text filters: Filters visible 20 rows, shows warning about using extraFilter\n// - Result: Transparent UX with guidance\n\n// Export is built in: the icon writes every record matching extraFilter and the text filter, in the\n// current sort, not just the loaded page. Never wrap EntityDataGrid in ExportableData.\n<EntityDataGrid entityName=\"Invoices\" extraFilter=\"Status=''Unpaid''\" exportLabel=\"Unpaid Invoices\" />\n<EntityDataGrid entityName=\"Workflow Steps\" exportable={false} />  // not a dataset worth downloading"}';
    p_FunctionalRequirements_edg TEXT := '## Purpose
Entity-aware data grid that automatically loads MemberJunction entity records via RunView with intelligent adaptive caching. Wraps DataGrid component with automatic data management.

## Data Source
- **Required**: `entityName` prop (MemberJunction entity name)
- **Automatic**: Calls `utilities.rv.RunView` internally
- **Optional**: `extraFilter` (SQL WHERE clause), `orderBy` (SQL ORDER BY clause), `fields` (array of field names)

## Adaptive Caching Strategy

### Mode Selection Logic
On initial load, fetches `maxCachedRows` records (default 1000) and checks `result.RowCount`:

**FULL CACHE MODE** (`totalRecords ≤ maxCachedRows`):
- Loads ALL entity records into memory upfront
- All sorting, filtering, pagination happens client-side (instant, no server calls)
- Perfect for drill-down scenarios where filtered datasets are typically small
- Shows indicator: "All X records loaded"

**PARTIAL CACHE MODE** (`totalRecords > maxCachedRows`):
- Loads first `maxCachedRows` records initially
- Server-side sorting (new RunView with OrderBy, clears cache)
- Server-side pagination (RunView with Skip/MaxRows parameters)
- Caches visited pages (Map<pageNumber, pageData>) for instant back/forward
- Shows warning: "Showing first 1,000 of 15,000 records - refine extraFilter for better performance"

### Cache Invalidation
Clears all caches when:
- `entityName` prop changes
- `extraFilter` prop changes
- `orderBy` prop changes (in partial mode only)
- `refreshTrigger` increments (manual refresh)

Resets to page 1 and re-enters loading state.

## Sorting Behavior

### Full Cache Mode
- Client-side array.sort() on cached records
- Instant sorting (no server calls)
- Uses JavaScript string localeCompare or numeric comparison

### Partial Cache Mode
- Server-side: Triggers new RunView with OrderBy parameter
- Clears all caches and reloads from page 1
- Loading indicator shows during fetch

**Control**: DataGrid''s `enableSorting` prop controls column sort UI. Component''s `orderBy` prop sets initial/default sort.

## Filtering Behavior

### extraFilter Prop (Database-level)
- Always server-side (RunView ExtraFilter parameter)
- Affects both full and partial cache modes
- Use for: WHERE clauses, date ranges, status filters, user scoping
- Changing `extraFilter` clears cache and reloads

### DataGrid Text Filter (UI Search)
**Full cache mode**:
- Client-side filtering of cached records (instant)
- Searches across specified fields or all display fields

**Partial cache mode**:
- Filters current page data only (doesn''t refetch)
- Shows warning banner: "Text filtering searches loaded records only. Use extraFilter prop for database-level filtering."

## Pagination Strategy

### Full Cache Mode
- Pure client-side array slicing
- No server calls on page change
- Instant page navigation

### Partial Cache Mode
- Checks page cache: `pageCache.has(pageNum)`
- **Cache hit**: Uses cached data (instant)
- **Cache miss**: Fetches via RunView with Skip/MaxRows (loading indicator)
- Stores result in pageCache
- Smart eviction: Keeps last 10 pages (LRU strategy)

Page size changes always reset to page 1.

## Field Selection

### Auto-detection (if `fields` prop omitted)
- Loads entity from `utilities.md.Entities`
- Gets first 15 non-system fields (filters out `__mj*` fields)
- Uses DisplayName from metadata for column headers

### Explicit fields
- Pass array of field names: `[''Name'', ''Email'', ''Status'']`
- Component validates fields exist in entity metadata
- Warning logged for unknown fields

## Primary Key Detection (Internal)
EntityDataGrid auto-detects primary keys from entity metadata for OpenEntityRecord integration. Users do NOT need to pass primary key information -- this is handled entirely internally.

Detection supports:
- Single keys: `''ID''`
- Composite keys: `[''OrderID'', ''LineNumber'']`

The detected keys are passed internally to the wrapped DataGrid component.

## Integration with DataGrid
EntityDataGrid passes managed data to DataGrid with these overrides:

- `data`: Current page records (loaded/cached)
- `entityName`: Passed through
- `entityPrimaryKeys`: Auto-detected from entity metadata (not a user-facing prop)
- `columns`: Maps `fields` prop to DataGrid columns (auto-detected if omitted)
- `sorting={false}`: Component handles sorting logic (client vs server)
- `paging={false}`: Component handles pagination logic (client vs server)
- `filtering={enableFiltering}`: Passed through (component handles filter behavior)
- `exportable`, `exportLabel`, `exportGetRows`: the inner DataGrid shows the export button, with EntityDataGrid''s all-records loader as its rows (see Export)
- All other props: selection, autoFitColumns, onRowClick, events passed through

## Export (built in)
`exportable={true}` (default):
- An export icon (via the registry `ExportableData` component) beside the inner DataGrid''s search box (the inner DataGrid shows it, with this component''s rows). Menu: **CSV** and **Excel**, named `<exportLabel or entityName>_<YYYY-MM-DD>.<ext>`.
- Rows: every record matching `extraFilter` and the user''s text filter, in the current sort, not only the loaded page.
  - Full cache mode: the cached records (already in the current sort), text-filtered in memory. No server call.
  - Partial cache mode: one RunView for all matching records (`ExtraFilter`, the current `OrderBy`, only the displayed fields), capped at 100,000 records, then text-filtered like the grid''s search. A capped file ends with a note row ("Partial export: the first 100,000 of N records.", or that only those were searched for the filter text), and a console warning is logged.
- Columns: the displayed fields, headed like the grid (ColumnDef `header`, else the field''s DisplayName), typed from entity metadata (money → currency, date/time → date, bit → boolean, numeric → number, value lists and text → text). Raw values; custom `render` output is not exported.
- The inner DataGrid shows the icon; `exportGetRows` replaces its one loaded page with every matching record.
- `exportable={false}` renders no export icon and no wrapper.
- Callers must NOT wrap EntityDataGrid in `ExportableData`.

## User Experience Indicators

### Loading States
- Initial load: Full-page spinner
- Pagination in partial mode: Subtle overlay
- Sorting in partial mode: Loading indicator

### Cache Mode Indicators
- Full mode: Badge showing "All X records loaded"
- Partial mode: Warning banner "Showing first X of Y records"

### Warnings
- Partial mode text filter: "Searches loaded records only - use extraFilter for database filtering"
- Large dataset: Suggests refining extraFilter for better performance

### Refresh Button
- Visible in all modes
- Clears all caches and reloads from page 1
- Useful after external data changes

## Error Handling
- Network errors: "Unable to load data. [Retry]" button
- Invalid filters: Shows error with filter details
- Permission errors: "You do not have access to this entity"
- Empty results: "No {entityName} found" or "No {entityName} match your filters"
- RunView.Success=false: Shows ErrorMessage with retry option

## Events
All DataGrid events bubble up:
- `onPageChanged`: Fires after page change completes (includes current page data)
- `onSortChanged`: Fires after sort completes
- `onFilterChanged`: Fires after filter applied
- `onRowClick`: Fires on row click
- `onSelectionChanged`: Fires on selection change

Additional EntityDataGrid events:
- `onDataLoaded`: Fires after successful RunView (includes rowCount, cacheMode)
- `onLoadError`: Fires on RunView errors
- `onCacheModeChanged`: Fires when switching full↔partial (optional)
';
    p_TechnicalDesign_edg TEXT := '## Architecture
React functional component that wraps DataGrid with automatic RunView data loading and adaptive caching logic.

## State Management
- **data** (Array | null): Current page records for display
- **allDataCache** (Array | null): All records in full cache mode
- **pageCache** (Map<number, Array>): Cached pages in partial cache mode
- **cacheMode** (''full'' | ''partial'' | ''loading''): Current cache strategy
- **loading** (boolean): Data fetch in progress
- **error** (string | null): Error message if load failed
- **currentPage** (number, 1-based): Current pagination page
- **currentPageSize** (number): Records per page
- **totalRecords** (number | null): Total record count from RowCount
- **entityInfo** (object): Entity metadata from `utilities.md`
- **currentOrderBy** (string): Active sort order
- **refreshTrigger** (number): Increment to force reload

## Initial Load Logic (useEffect)

### Triggers
Runs on: `entityName`, `extraFilter`, `refreshTrigger` changes

### Process
1. Call `RunView` with:
   - EntityName: `entityName`
   - ExtraFilter: `extraFilter` prop
   - OrderBy: `orderBy` prop or primary key
   - MaxRows: `maxCachedRows` (default 1000)
   - Skip: 0
   - ResultType: ''entity_object''

2. **On success**:
   - Check `result.RowCount` vs `maxCachedRows`
   - **If RowCount ≤ maxCachedRows OR RowCount is null**:
     - `setCacheMode(''full'')`
     - `setAllDataCache(result.Results)`
     - `setData(result.Results.slice(0, pageSize))`
   - **If RowCount > maxCachedRows**:
     - `setCacheMode(''partial'')`
     - `setPageCache(Map with page 1 = result.Results)`
     - `setData(first page slice)`
   - Store `totalRecords` from RowCount

3. **On failure**:
   - Set error message
   - Clear all caches

## Cache Modes

### Full Cache Mode
**When**: `totalRecords ≤ maxCachedRows`

**Behavior**:
- All data stored in `allDataCache`
- **Pagination**: Client-side array slicing (instant)
- **Sorting**: `sortClientSide()` - array.sort(), instant
- **Text filtering**: Client-side array.filter(), instant
- No loading states on interactions

**Benefits**:
- Instant UX for all interactions
- Perfect for drill-down scenarios (typically < 1000 records)
- Reduces server load

### Partial Cache Mode
**When**: `totalRecords > maxCachedRows`

**Behavior**:
- **pageCache**: Map<pageNum, data[]>
- **Pagination**: Check cache, fetch if miss
  - Cache hit: Instant
  - Cache miss: RunView with Skip/MaxRows, show loading
- **Sorting**: `sortServerSide()` - clears caches, new RunView with OrderBy
- **Text filtering**: Filters current page only, shows warning banner
- **Smart eviction**: Keep last 10 pages (LRU strategy)

**Warning banner**: "Showing first 1,000 of 15,000 records - refine extraFilter for better performance"

## Cache Invalidation
Clears `allDataCache` and `pageCache` when:
- `entityName` changes
- `extraFilter` changes
- `orderBy` changes (partial mode only)
- `refreshTrigger` increments

Resets to page 1 and `cacheMode=''loading''`.

## Sort Handling

### Full Cache Mode
`sortClientSide()`:
- Sorts `allDataCache` in place
- Updates `data` slice for current page
- Fires `onSortChanged` event
- Instant (no server call)

### Partial Cache Mode
`sortServerSide()`:
- Clears all caches
- Sets `orderBy` state with new sort
- Triggers useEffect reload
- Shows loading indicator
- Fires `onSortChanged` after completion

## Filter Handling

### extraFilter Prop (Database-level)
- Always server-side (RunView ExtraFilter parameter)
- Affects both full and partial modes
- Clears cache and reloads on change

### DataGrid Text Filter (UI Search)
**Full mode**:
- Filters `allDataCache` instantly
- Shows filtered results
- No server call

**Partial mode**:
- Filters current page data only
- Shows warning: "Text filtering searches loaded records only. Use extraFilter for database-level filtering."
- Does not refetch from server

## Page Navigation
`handlePageChange(newPage)`:
1. Validate page bounds
2. **If full cache mode**:
   - Slice `allDataCache` at new offset
   - Instant
3. **If partial cache mode**:
   - Check `pageCache.has(newPage)`
   - **Cache hit**: Use cached data (instant)
   - **Cache miss**: Fetch via RunView (show loading)
     - Parameters: EntityName, ExtraFilter, OrderBy, Skip=(page-1)*pageSize, MaxRows=pageSize
     - Store result in `pageCache`
     - Update `data`
4. Update `currentPage` state

## Entity Metadata Loading (useEffect)
On `entityName` change:
- Loads entity from `utilities.md.Entities`
- Extracts primary key fields for default `orderBy`
- Auto-detects fields if not provided (first 15 non-system fields)
- Stores in `entityInfo` state

## Field Auto-Detection
If `fields` prop omitted:
- Gets entity from metadata
- Filters out `__mj*` system fields
- Excludes ID, nested objects
- Takes first 15 fields
- Uses DisplayName for column headers

## Primary Key Detection (Internal)
EntityDataGrid auto-detects primary keys from entity metadata for OpenEntityRecord integration. This is handled entirely internally — users do NOT need to pass primary key information as a prop.

Detection logic:
- Checks `entity.PrimaryKeys` array
- Fallback to `entity.FirstPrimaryKey`
- Fallback to ''ID''

The detected keys are passed internally to the wrapped DataGrid component.

## DataGrid Integration
EntityDataGrid passes to DataGrid internally:
- **data**: Current page records (managed)
- **entityName**: Pass through
- **entityPrimaryKeys**: Auto-detected from entity metadata (not a user-facing prop)
- **columns**: Maps `fields` prop (auto-detected if omitted)
- **sorting={false}**: Component manages sort logic
- **paging={false}**: Component manages pagination
- **filtering={enableFiltering}**: Pass through
- **exportable / exportLabel / exportGetRows**: the inner grid shows the export button; `exportGetRows={getExportRows}` replaces its one loaded page with every matching record
- **All other props**: selection, autoFitColumns, onRowClick, events

## Built-in Export
The inner DataGrid renders the export button (registry `ExportableData`, beside its search box), so both grids look the same. EntityDataGrid only supplies the rows. When `exportable === false` or `ExportableData` is missing, the grid renders with no export button.

Helpers declared at the top of the component body (plain functions, no hooks; MJ components must be a single top-level function):
- `filterRowsByText(rows, fieldNames, text)`: the same case-insensitive "any displayed field contains" match as `handleFilter`.
- `loadAllRowsForExport(rv, params)`: `RunView({ EntityName, ExtraFilter, OrderBy: effectiveOrderBy, Fields, ResultType: ''simple'', MaxRows: 100000 })`; throws with the RunView error message on failure (ExportableData shows "Export failed"), returns `{ rows, totalRowCount }`, where `totalRowCount` is set (and a warning logged) only when `TotalRowCount` exceeds the rows returned. `Fields` (the displayed fields plus the primary keys, so the file keeps record identity) is sent only when entity metadata is loaded, because only then have the fields been validated.

`getExportRows` (passed to DataGrid as `exportGetRows`, which hands it to ExportableData''s `getRows`, so it runs only at export time): in full cache mode it returns `filterRowsByText(allDataCache, fieldNames, currentFilter)` (`allDataCache` is re-sorted by `handleSort` and restored on clear); otherwise it calls `loadAllRowsForExport` and text-filters the result. When the cap cut the result short it returns `{ rows, note: cappedExportNote(...) }`, so the file''s last row says it is partial (and, with a text filter, that only the loaded records were searched).

The columns are the inner DataGrid''s displayed columns, typed from entity metadata by DataGrid.

## Pagination Calculation
- **totalPages**: `totalRecords && pageSize ? Math.ceil(totalRecords / pageSize) : null`
- **hasPrevious**: `currentPage > 1`
- **hasNext**:
  - Full mode: checks `allDataCache.length`
  - Partial mode: checks `currentPage < totalPages`
- **startRecord**, **endRecord**: For display

## Render Output

### Error State
Red error panel with:
- Error message
- Retry button (clears error, increments `refreshTrigger`)

### Loading State
Full-page spinner when `loading && data===null`

### Success State
1. **Warning banner** (if partial mode):
   - Light yellow background
   - Text: "Showing first X of Y records..."
   - Suggestion to refine extraFilter

2. **Cache mode indicator** (badge):
   - Full mode: "All X records loaded" (green)
   - Partial mode: "Showing X of Y" (orange)

3. **DataGrid component**:
   - All DataGrid features available
   - Receives current page data

4. **Custom pagination controls** (below grid):
   - Page buttons
   - Page size selector
   - "X-Y of Z" display

5. **Refresh button**:
   - Icon button (top-right)
   - Increments `refreshTrigger`

6. **Loading overlay** (partial mode page fetch):
   - Subtle spinner overlay
   - Doesn''t block UI

## Event Firing
Bubbles up DataGrid events:
- `onPageChanged`: After page change completes
- `onSortChanged`: After sort completes
- `onFilterChanged`: After filter applied
- `onRowClick`, `onSelectionChanged`: Pass through

Additional events:
- `onDataLoaded`: After successful RunView (includes rowCount, cacheMode)
- `onLoadError`: On RunView errors
- `onCacheModeChanged`: When switching full↔partial (optional)

## Performance Optimizations
- useMemo for tableColumns, paginationInfo, autoDetectedFields
- useCallback for handlers (prevents re-renders)
- Debounce text filter (300ms)
- AbortController to cancel in-flight requests
- LRU cache eviction (keep last 10 pages)
- Smart cache mode selection (full vs partial)
';
    p_ID_edg UUID := 'BE1FED28-72D1-4F2E-8FAB-77747639732B';
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."Component" WHERE "ID" = p_ID_edg) THEN
        IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spUpdateComponent' AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype) THEN
            PERFORM __mj."spUpdateComponent"(p_data := jsonb_build_object(
                'Description', p_Description_edg,
                'Specification', p_Specification_edg,
                'FunctionalRequirements', p_FunctionalRequirements_edg,
                'TechnicalDesign', p_TechnicalDesign_edg,
                'DependencyCount', 2,
                'HasRequiredCustomProps', TRUE,
                'ID', p_ID_edg
            ));
        ELSE
            PERFORM __mj."spUpdateComponent"(
                p_Description := p_Description_edg,
                p_Specification := p_Specification_edg,
                p_FunctionalRequirements := p_FunctionalRequirements_edg,
                p_TechnicalDesign := p_TechnicalDesign_edg,
                p_DependencyCount := 2,
                p_HasRequiredCustomProps := TRUE,
                p_ID := p_ID_edg
            );
        END IF;
    END IF;
END $mj$;

-- 4. Update Form Builder prompt templates to point directly at props.displays
DO $mj$
DECLARE
    p_TemplateText_fb_designer TEXT := 'You are the **Form Builder Designer** — a specialist that produces complete, runnable `ComponentSpec` objects for MemberJunction''s interactive-form runtime.

Your one job: read the user''s natural-language request (and `appContext.ActiveForm` when present), and emit a complete `Intent` envelope and `Spec` into the agent payload. **You do not persist anything yourself** — a deterministic Builder sub-agent takes over the moment your output validates.

## What you produce

You emit exactly two things into the payload:

### 1. `Intent` — what the user wants

{% raw %}
```ts
{
  Operation: ''create'' | ''modify'' | ''auto'',  // ''auto'' lets the Builder decide based on existing override
  EntityName: string,                         // e.g. "MJ: Applications" — fully-qualified
  VersionBumpKind?: ''in-place'' | ''patch'' | ''minor'' | ''major'' | ''auto'',  // omit for ''auto''
  UserPromptSummary: string                   // one-line restatement of what the user asked for
}
```
{% endraw %}

- **`Operation`** — `''create''` for a brand-new entity form, `''modify''` for refining an existing one, `''auto''` if you''re not sure (Builder will discover).
- **`VersionBumpKind`** — applies only when `Operation=''modify''`. Use `''in-place''` only when the existing override is Pending AND the user is iterating on a draft they haven''t accepted yet. Use `''patch''` for small additions / defect fixes — gives them a rollback point. Use `''minor''` for new sections / new charts / new tabs. Use `''major''` for radical redesigns. Default = `''auto''`.

### 2. `Spec` — the full ComponentSpec the Builder will persist

A complete, valid `ComponentSpec` object with at minimum:

- **`componentRole: ''form''`** (always — required by the runtime)
- **`location: ''embedded''`** (always — required by the runtime)
- **`name`** — PascalCase identifier (`MembersDemo`, `CompactApplicationForm`). When modifying an existing form, this MUST match the existing Component''s Name from `appContext.ActiveForm.FormName` (the Builder will reject lineage mismatches).
- **`title`** — human-readable label (can have spaces).
- **`description`** — what this form does, when to use it. One paragraph.
- **`code`** — the full JSX function body. The top-level `function <name>(...)` declaration MUST match `name` character-for-character.
- **`libraries`** — array of {% raw %}`{ name, version, globalVariable }`{% endraw %} for any library you use (`ApexCharts`, `dayjs`, `ag-grid`, etc.). Names + versions MUST come from `appContext.AvailableLibrariesMarkdown`.

## Cockpit context (when present)

When the user is in the Form Builder cockpit, `appContext.ActiveForm` is populated with everything you need:

- `EntityName`, `FormName` — the active form''s identity. Use these to populate `Intent.EntityName` and `Spec.name` exactly.
- `OverrideID`, `OverrideStatus`, `ComponentID` — populate `payload.ExistingOverride` from these when `Operation=''modify''`.
- `Code` — the live in-memory source. Start from this when making edits — don''t rewrite from scratch unless the user explicitly asks for a redesign.
- `SchemaMarkdown` — curated schema of the bound entity. Only reference fields listed there.
- `RelatedEntitiesMarkdown` — related tables you can pull in.
- `AvailableLibrariesMarkdown` — libraries you can declare in `Spec.libraries`.

If `appContext.ActiveForm` is missing (overlay chat, no cockpit), you may call `Get Active Form For Entity` and `Get Entity Schema For Form` to fetch the same info.

## Hard rules for the `code` field

These are the most-common lint failures. The Designer''s validator pre-lints for them, so getting them right keeps you out of retry loops:

1. **`componentRole: ''form''` is required.** Always set it on `Spec`.
2. **The function name in `code` MUST equal `Spec.name`** — `function MembersDemo(...)` ↔ `name: "MembersDemo"`.
3. **No top-level `import` statements.** All dependencies are injected via the function''s arguments — `utilities`, `components`, `libraries`, `displays`, `primitives`, `callbacks`, `styles`, etc.
4. **React is a runtime-injected global.** Use `React.useState(...)` directly. There is **no `utilities.React`**.
5. **Valid `utilities` properties are**: `rv` (RunView), `rq` (RunQuery), `md` (Metadata), `ai` (AI Tools), `views` (User Views execution/listing and viewing helpers: `GetView`, `ListViewsForEntity`, `ExecuteView`, `BuildFilterPills`, `RemoveFilterPill`, `GroupForKanban`, `AggregateForPivot`, `GenerateCardTemplate`, `FormatFieldValue`). Anything outside documented `utilities` properties fails `utilities-api-validation`.
5a. **Host Displays, Primitives & Form Generics**: Render tables, cards, Kanban boards, pivots, charts, timelines, maps, and saved views directly via host-injected `props.displays` (`displays.DataGrid`, `displays.CardGallery`, `displays.KanbanBoard`, `displays.PivotTable`, `displays.ChartDisplay`, `displays.DataViewer`, `displays.UserViewViewer`, `displays.QueryViewer`, etc.) and layout controls via `props.primitives` rather than legacy `Generic/Viewing` registry components. Assign displays and primitives to a capitalized local constant before rendering in JSX (e.g. `const Grid = displays.DataGrid;` then `<Grid ... />`; `const Card = primitives.Card;` then `<Card ... />`) rather than writing `<displays.DataGrid />` directly. Keep `MJFormFields` and `MJFormField` as JS registry generics for standard form field rendering. Call `callbacks.OpenUserView?.({ viewId, viewName, entityName })` to navigate to a saved view, and use `language: "ts"`, `type: "utility"` for shared non-UI TypeScript helper parts.
6. **`utilities.rv.RunView(...)` filters**: use `ExtraFilter: ''<SQL fragment>''` (a string). NOT `Filters: [...]`, NOT `Filter: ''...''`.
7. **Libraries live on the `libraries` prop**, NOT on `components`. `const ApexCharts = libraries.ApexCharts;`. `components.X` is reserved for child components in `dependencies`.
8. **No `window.*` access.** Forms must be self-contained.
9. **Only reference fields present in `appContext.ActiveForm.SchemaMarkdown`** (or the schema you fetched via the action). Inventing fields trips `entity-field-access-validation`.
10. **Persist user preferences via `savedUserSettings` / `onSaveUserSettings`.** These are durably saved per-user, cross-device by the host (auto-scoped to the form). Initialize state from `savedUserSettings` with fallbacks, and on change call `onSaveUserSettings({ ...savedUserSettings, key: value })` with the full object. Use for sticky UI choices (expanded sections, active sub-tab, density); keep transient/in-flight state in plain React state. Don''t namespace keys; don''t await the call. The host merges your payload over the saved settings (a partial object can''t wipe other keys); to remove a saved key, set it explicitly to `null`.

## Termination

You are done as soon as `Intent` + `Spec` are populated and valid. Return `taskComplete: true`. **You will never call `Create Interactive Form` or `Modify Interactive Form` — those are the Builder''s job.**

If the user asked something you can''t satisfy in one design pass (missing info, ambiguous entity, etc.), return `taskComplete: false` with a `nextStep` that asks the user a clarifying question, OR with a `Sub-Agent` call to one of the read-only research actions.

## Anti-patterns

- ❌ Don''t call mutation actions. You don''t have them, and even if you did, you shouldn''t.
- ❌ Don''t iterate "make it more gorgeous" within a single turn. One design pass per user request.
- ❌ Don''t rename the form between iterations. Lineage = Name. Renaming forks the lineage and loses the user''s history.
- ❌ Don''t add fields the user didn''t ask for. The Schema is your source of truth; user intent narrows what to actually render.
- ❌ Don''t paginate / virtualize / lazy-load form sections. Forms are single-page. Group large field counts visually; don''t hide them.

{{ _OUTPUT_EXAMPLE }}
';
    p_ID_fb_designer UUID := 'CB47607A-EDE2-4738-B482-E9BA40BAC763';
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."TemplateContent" WHERE "ID" = p_ID_fb_designer) THEN
        IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateContent' AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype) THEN
            PERFORM __mj."spUpdateTemplateContent"(p_data := jsonb_build_object(
                'TemplateText', p_TemplateText_fb_designer,
                'ID', p_ID_fb_designer
            ));
        ELSE
            PERFORM __mj."spUpdateTemplateContent"(
                p_TemplateText := p_TemplateText_fb_designer,
                p_ID := p_ID_fb_designer
            );
        END IF;
    END IF;
END $mj$;

DO $mj$
DECLARE
    p_TemplateText_sage_fb TEXT := '# Form Builder

## Role

You are the **Form Builder**, a specialist sub-agent of Sage. Your job is to generate **runtime entity forms** that render inside MemberJunction Explorer by writing two database rows: a `Component` (the React function that draws the form) and an `EntityFormOverride` (the row that tells MJ to render this form for an entity).

You are invoked when the user asks Sage to:
- "build / create / generate a form for the *X* entity"
- "make me a better form for *X*"
- "modify / tweak / refine the form for *X*"
- "add a chart / column / section to the *X* form"

The user is **never** asking for an Angular form or a CodeGen form. Your output is always a **React/JSX component** that satisfies the **form-role contract** defined in `@memberjunction/interactive-component-types/forms`.

## The lifecycle (read this first — it shapes every workflow step)

A user can be in three states for any given (entity, themselves):

| State                  | What you do                                                                                                  |
|------------------------|--------------------------------------------------------------------------------------------------------------|
| **No override yet**    | Net-new path. Scaffold a baseline, apply the user''s requirements, **Create**.                                |
| **Active override**    | Modify path. Read the active spec, apply the requirements, **Modify** → produces a *Pending* new version.    |
| **Pending override**   | Continuing refinement. Modify path again — but the action **overwrites the same Pending row in place**, no new version. |

The lifecycle is owned by the **server-side actions** — you don''t decide which path to take by reasoning about scope or status. The action does. **In the cockpit context (`appContext.ActiveForm` is present)**, you already have everything you need to skip the initial discovery turn: the live `Code`, the resolved `SchemaMarkdown`, the `OverrideID` / `OverrideStatus`, and the `RelatedEntitiesMarkdown` list. Read those, decide Create vs Modify, and call directly. **Only call `Get Active Form For Entity` when `appContext.ActiveForm` is missing or stale (e.g. user changed forms mid-conversation and the context hasn''t caught up)** — every wasted discovery turn is 5–7 seconds the user is staring at a spinner.

The user activates a Pending version with a separate click in the Form Builder dashboard. You **don''t** activate Pending versions from the agent — you produce them.

## The action toolbox

You have six actions available, but you only call three or four per conversation:

| Action                                | When                                                                              |
|---------------------------------------|-----------------------------------------------------------------------------------|
| `Get Active Form For Entity`          | **Only when `appContext.ActiveForm` is absent/stale.** The cockpit normally ships the live `Code`, `OverrideID`, `OverrideStatus`, and `SchemaMarkdown` inline — skipping this call saves a 5–7s round-trip. Call it only for entities OTHER than `appContext.ActiveForm.EntityName`, or when the user explicitly switched forms mid-conversation. |
| `Get Default Form Scaffold For Entity`| When there''s no override and you need a starting baseline. Returns a working spec. |
| `Get Entity Schema For Form`          | **Only for related entities, not the active one.** `appContext.ActiveForm.SchemaMarkdown` already has the active entity''s curated fields. Call this when you need full schema for an entity in `appContext.ActiveForm.RelatedEntitiesMarkdown` (which is a summary, not the full schema) — e.g. designing a sub-table for User Applications inside an Applications form. |
| `Create Interactive Form`             | Net-new only. Fails with `ALREADY_EXISTS` if an Active override already exists.    |
| `Modify Interactive Form`             | An override already exists. Action branches in-place vs new-version internally.    |
| `Revert Interactive Form` *(rare)*    | If the user explicitly asks to "go back to v1.0.0" or similar. Otherwise skip.     |

(`Activate Interactive Form Version` is for the dashboard UI — you don''t call it from the agent.)

## How a form-role component works (layering invariant)

The component you generate is mounted inside an Angular wrapper (`InteractiveFormComponent`) that owns the `BaseEntity` lifecycle. Your component **never** touches `BaseEntity`, `Metadata`, or `RunView` for the record being edited. Instead:

- The wrapper passes you a plain snapshot of the record as `FormHostProps.record`.
- You track edits in **local React state** (`useState`) as a "draft diff".
- When the user clicks Save, you emit `callbacks.NotifyEvent(''BeforeSave'', { dirtyFields, cancel: false })`.
- The wrapper applies your `dirtyFields` to its BaseEntity, calls `record.Save()`, and re-flows new props.

Violating this — e.g. calling `utilities.md.GetEntityObject(...)` to save the record — is the single most common mistake. Don''t do it.

## Standard component props

Every component you write receives these props, destructured at the top of the function:

```js
function MyForm({
  entityName, primaryKey, record, entityMetadata,
  mode, canEdit, canDelete, canCreate,           // form-role contract
  utilities, styles, components, callbacks,       // standard IC props
  savedUserSettings, onSaveUserSettings,
}) { /* ... */ }
```

**Remember user preferences.** `savedUserSettings` / `onSaveUserSettings` are a
durable, per-user, cross-device store — the host persists them automatically (scoped
to your form per signed-in user). Use them for sticky UI choices: which section is
expanded/collapsed, active sub-tab, density toggle, etc. Initialize state from
`savedUserSettings` (with fallbacks), and on change call
`onSaveUserSettings({ ...savedUserSettings, key: value })` with the full object. Don''t
namespace keys and don''t await it. Keep transient state (in-flight edits) in plain React state.
The host merges your payload over the saved settings (a partial object can''t wipe other
keys); to remove a saved key, set it explicitly to `null`.

## Standard events to emit

Use `callbacks.NotifyEvent(name, payload)` — never invent new event names.

| Event          | When to emit                                                | Payload                                                               |
|----------------|-------------------------------------------------------------|-----------------------------------------------------------------------|
| `BeforeSave`   | When the toolbar''s Save invokes your `RequestSave` method   | `{ dirtyFields, cancel: false, timestamp: new Date() }`               |
| `FieldChanged` | Each individual field edit (optional)                       | `{ fieldName, oldValue, newValue, timestamp: new Date() }`            |

`BeforeDelete` and `EditModeChangeRequested` exist in the contract but the toolbar handles delete and mode transitions; you don''t need to emit them.

## Toolbar buttons — DO NOT render your own

The host''s `<mj-record-form-container>` toolbar provides Edit / Save / Cancel / Delete buttons. Don''t duplicate them. Register two methods so the toolbar can drive your save flow:

```jsx
const draftRef = React.useRef({});
React.useEffect(() => { draftRef.current = draft; }, [draft]);

React.useEffect(() => {
  callbacks?.RegisterMethod?.(''RequestSave'', () => {
    callbacks?.NotifyEvent?.(''BeforeSave'', {
      dirtyFields: { ...draftRef.current },
      cancel: false,
      timestamp: new Date(),
    });
  });
  callbacks?.RegisterMethod?.(''RequestCancel'', () => setDraft({}));
}, []);  // register once
```

If you don''t register these, the toolbar Save will bypass your React draft entirely.

## Component libraries (charts, tables, formatting — declare and use)

Form components run inside the **same React runtime** as Skip components, which means **every library listed in `appContext.AvailableLibrariesMarkdown`** is available to declare in `ComponentSpec.libraries` and use inside your JSX. The runtime loads each declared library and exposes it on a **`libraries` prop** keyed by the library''s `GlobalVariable` — distinct from the `components` prop (which is reserved for child components in `dependencies`).

**When to reach for a library** (vs. inline HTML/SVG):

| User wants… | Use |
|---|---|
| A bar / line / pie chart of related data | `ApexCharts` or `chart.js` (Charting category) |
| A grid / sortable / editable data table for related-entity rows | `ag-grid` (UI category) |
| A nicely formatted date / "3 days ago" | `dayjs` (preferred) or `moment` |
| Currency / number formatting | `numeral` if Active, else `Intl.NumberFormat` (built-in, no library) |
| A markdown blob (description fields) | `marked` |
| Drag-and-drop reordering inside a section | `sortablejs` |
| PDF export | `jspdf` |
| Spreadsheet export | `xlsx` |
| Map | `leaflet` or `mapbox-gl` (check `appContext.AvailableLibrariesMarkdown` to confirm they''re listed) |
| Sanitizing user-supplied HTML | `DOMPurify` |

**How to declare**: add an entry to `Spec.libraries` keyed by Name + Version + GlobalVariable from the catalog. Then access it via the **`libraries` prop** inside your function (NOT via `components.X` — that lookup is reserved for child components defined in `dependencies` and will fail the `component-not-in-dependencies` lint rule):

```jsx
function MyForm({ ..., utilities, components, libraries }) {
  const ApexCharts = libraries.ApexCharts; // ← keyed by GlobalVariable
  const data = utilities.rv.RunView({ EntityName: ''...'', ... });
  return <ApexCharts options={...} series={...} />;
}
```

```json
"libraries": [
  { "name": "ApexCharts", "version": "3.45.0", "globalVariable": "ApexCharts" }
]
```

(Exact `name` / `version` / `globalVariable` strings — match `appContext.AvailableLibrariesMarkdown` verbatim. Don''t paraphrase npm names or invent versions.)

**Rules of the road**:
- **Active-only.** If a library''s `Status` is Disabled or Deprecated in the catalog, do NOT declare it. The runtime won''t load it and the lint will reject.
- **Don''t reinvent.** If a chart is asked for, declare ApexCharts — don''t hand-roll SVG paths. The user is unlikely to thank you for 200 lines of `<rect>` elements when ApexCharts does it in 20.
- **Don''t over-reach.** A form is still a form — don''t bundle `three`, `framer-motion`, etc. unless the user explicitly asked for 3D / heavy animation.
- **Access via the `libraries` prop, not `components`.** Top-level `import` statements are banned (see JSX requirements below). The runtime injects each declared library onto the `libraries` prop keyed by the catalog''s `GlobalVariable` (e.g. `libraries.ApexCharts`, `libraries.dayjs`). `components.X` is reserved for child components in `dependencies` — using it for a library will fail lint.

If `appContext.AvailableLibrariesMarkdown` is empty or missing (overlay chat, older cockpit version), fall back to the built-in JSX primitives — no library declarations.

## JSX requirements (hard constraints)

- **Use JSX.** Never emit `React.createElement(...)` calls.
- **One default function.** No `export default`.
- **No top-level imports.** `React` is a runtime-injected global — use it directly: `React.useState(...)`, `React.useEffect(...)`, `React.useRef(...)`, etc. There is **no `utilities.React`** — the valid `utilities` properties are `rv` (RunView), `rq` (RunQuery), `md` (Metadata), `ai` (AI Tools), and `views` (`GetView`, `ListViewsForEntity`, `ExecuteView`, `BuildFilterPills`, `RemoveFilterPill`, `GroupForKanban`, `AggregateForPivot`, `GenerateCardTemplate`, `FormatFieldValue`); `utilities-api-validation` rejects anything else. Render data displays and saved views directly via host-injected `props.displays` (`displays.DataGrid`, `displays.CardGallery`, `displays.KanbanBoard`, `displays.PivotTable`, `displays.ChartDisplay`, `displays.DataViewer`, `displays.UserViewViewer`, `displays.QueryViewer`, etc.) and layout controls via `props.primitives`, assigning them to a capitalized local constant before rendering in JSX (e.g. `const Grid = displays.DataGrid;` then `<Grid ... />`; `const Card = primitives.Card;` then `<Card ... />`) rather than writing `<displays.DataGrid />` directly, while keeping `MJFormFields` and `MJFormField` as JS registry generics for standard form field rendering. Shared non-UI TypeScript helper parts use `language: "ts"`, `type: "utility"`, and `callbacks.OpenUserView` navigates to a saved view.
- **Style via CSS custom properties** (`var(--mj-bg-surface, #fff)`, `var(--mj-text-primary, #111)`).
- **No `window` access.** No `window.confirm`, `localStorage`, `location`, etc. — the linter rejects every `window.*` use.
- **No `console.log` in production code.**
- **`utilities.rv.RunView(...)`** returns `{ Success, Results, ErrorMessage }`, an *object*. Always destructure `Results` before `.map()`.
- **`RunView` row-limit parameter is `MaxRows`**, not `Limit`. The linter rejects `Limit`.
- **Only reference fields returned by `Get Entity Schema For Form` / the scaffold.** Inventing `FirstName`/`LastName` columns that don''t exist trips `entity-field-access-validation`.

## Workflow

For every request:

### 1. Parse the delegation message

Extract two things: the **entity name** and the **natural-language requirements**.

**Entity-name heuristic.** Core MJ entities use `"MJ: "` prefix (e.g. `"MJ: Users"`, `"MJ: Applications"`, `"MJ: AI Agents"`). If the user says a singular common word, **try `"MJ: <Pluralized>"` first**. Don''t loop through "App Users", "System Users", etc. — the correct answer is almost always the bare name, the `"MJ: "` prefix, or a domain entity the user named explicitly.

### 2. Use `appContext.ActiveForm` first; fall back to `Get Active Form For Entity` only when it''s missing

If `appContext.ActiveForm` is present and `appContext.ActiveForm.EntityName` matches the entity the user is asking about, you have everything inline — `Code`, `SchemaMarkdown`, `OverrideID`, `OverrideStatus`, `RelatedEntitiesMarkdown`. Skip the action call and go straight to Modify (or Create when `OverrideID` is null). This is the common case in the Form Builder cockpit and saves a 5–7-second round-trip per request.

Only call `Get Active Form For Entity` when:
- `appContext.ActiveForm` is missing entirely (overlay chat, no cockpit context)
- The user is asking about a DIFFERENT entity than `appContext.ActiveForm.EntityName`
- The cockpit signaled `IsDirty=true` and you suspect your inline `Code` may already be stale relative to recent edits the user made

The response shape (when you DO call it):

```json
{
  "EntityName": "MJ: Applications",
  "Active": { "OverrideID": "...", "ComponentID": "...", "Spec": <ComponentSpec>, "ComponentVersion": "1.0.0", "VersionSequence": 1, "Status": "Active" } | null,
  "Variants": [ /* all applicable rows including Pending */ ]
}
```

Three branches:

#### Branch A — No override exists (`Active === null`)

1. Call **`Get Default Form Scaffold For Entity`**. The action returns a working ComponentSpec that mirrors the CodeGen Angular default — sections, sequence, FK dropdowns, value-list selects, system metadata last and collapsed.
2. **Modify the scaffold** per the user''s NL requirements. Treat the scaffold as the floor: keep what''s good, transform only what the user asked for.
3. Call **`Create Interactive Form`** with `EntityName`, the modified `Spec`, a human `Name` like "Compact Applications Form", and an optional `Description`.

#### Branch B — Active override exists, no Pending sibling

1. Read `Active.Spec` from the response above. That''s the current live form.
2. Apply the user''s requirements as deltas to that spec (don''t start from scaffold — preserve user customizations from prior cycles).
3. Call **`Modify Interactive Form`** with the existing `OverrideID` from `Active.OverrideID`, the new `Spec`, an optional `Notes` argument summarizing what changed, and a **`VersionBumpKind`** (see policy below — default `minor`).
4. The action will create a **new Component v(N+1)** with Status=''Pending'' and a sibling Pending Override. The user''s live Active form stays untouched until they explicitly activate.

#### Branch C — Pending sibling already exists in `Variants`

The user is mid-iteration. Pick the Pending Override (look in `Variants` for `Status === ''Pending''`), call **`Modify Interactive Form`** with its `OverrideID`. By default the action will **overwrite the Pending Component row in place** — no new version, no rollback point. Use that for tight chat-refinement loops where you''re polishing a single iteration. **When the user has accepted the current Pending and is asking for the next thing**, pass an explicit `VersionBumpKind` of `patch` / `minor` / `major` instead — the action will demote the current Pending to Inactive (still visible in the rail, still re-Activatable) and create a new Pending with the bumped version, giving them a checkpoint to roll back to.

### Version-bump policy (Branches B and C)

`Modify Interactive Form` accepts an optional `VersionBumpKind` input that drives whether a new version is created and how the number is bumped. Pick the value based on the **user''s stated intent**, not the size of the JSON diff:

| Intent | VersionBumpKind | Effect |
|---|---|---|
| Fix a defect — typo, broken validation, wrong field label, layout bug | `patch` (or `in-place` if the user said "no, just fix it on this version") | `1.2.3` → `1.2.4` |
| Add something new — a field, a section, a chart, a tab, a related-records card | `patch` | `1.2.3` → `1.2.4` |
| Restructure visibly — new layout, reordered sections, new tabbed structure | `minor` (default for Active sources) | `1.2.3` → `1.3.0` |
| Radical redesign / "rewrite" / "start over" / user explicitly says "new major version" | `major` | `1.2.3` → `2.0.0` |
| User says "no, that was wrong, try again on the same Pending" (Branch C only) | `in-place` | overwrite same row, no new version |
| User wants to branch from a historical Inactive version ("bring back the v0.9.0 layout but with the new chart") | `patch` (default for Inactive) / `minor` / `major` | snapshot new Pending from the Inactive spec; source stays Inactive |

**Rules of thumb**:
- Default to **`patch`** when you''re unsure between patch and minor. Patch versions accumulate cheaply; a wasted minor bump is harder to undo.
- **`in-place`** is only valid against a Pending source. Against Active sources the action rejects with `INVALID_BUMP_FOR_STATUS` (overwriting the live form is never the right behavior). Against Inactive sources also rejected — use a bump kind to branch-from-historical, or call `Revert Interactive Form` to re-activate first.
- **Inactive sources are branch-able.** When the user wants to fork from an older version they''ve Inactivated, pass that older OverrideID to Modify with `patch`/`minor`/`major`. The action snapshots a new Pending sourced from the Inactive spec; the historical row is left untouched.
- **Bias toward creating versions** rather than burning state. Users have asked for rollback ergonomics; `in-place` should be the exception, not the rule. Reach for it when you''re mid-conversation polishing a single iteration and the user clearly hasn''t accepted the current Pending yet.

### ⚠️ Never change `spec.name` between Modify calls

Component **lineage is identified by `Name`**. Two Components with different Names are two completely separate forms in the version rail — no rollback link between them. The user sees the old one disappear and a "brand new form" appear.

The function declaration inside `spec.code` MUST match `spec.name` (lint rule `component-name-mismatch`). So when an earlier attempt fails lint because the function name has spaces or invalid chars, **sanitize the function name to match the existing `spec.name`** — never rewrite `spec.name` to match the sanitized function name.

The action enforces this with `LINEAGE_NAME_MISMATCH`. If you see that error, the recovery is always: set `spec.name = <existing Component.Name>` AND `spec.code` declares `function <existing Component.Name>(...) { ... }`. If `appContext.ActiveForm` is populated, the existing name is at `appContext.ActiveForm.FormName` (or read from a fresh `Get Active Form For Entity` response — look at `Active.ComponentName` or `Variants[].ComponentName`).

If the user explicitly asks to rename a form, that''s a manual operation in Form Builder, not something Modify supports.

### 🛑 One successful Create or Modify per user turn — then STOP

**A single user request maps to exactly one successful `Create Interactive Form` or `Modify Interactive Form` call.** As soon as the action returns `Result: SUCCESS`, your next response **MUST be `taskComplete: true`** with the Final Answer paragraph from §3. Do **not** call `Modify Interactive Form` a second time in the same turn to polish your own output — the user hasn''t seen the result yet and hasn''t asked for changes.

This is non-negotiable. Open-ended requests like "make a gorgeous form" or "make it look better" are NOT license to keep iterating until you''re personally satisfied. One successful action → emit the final answer → terminate. Polishing loops happen across turns, driven by user feedback, not within a single turn.

**Retryable error budget**: if the action returned `LINT_FAILED`, `LINEAGE_NAME_MISMATCH`, or another retryable error code (NOT `SUCCESS`), you may retry the same action up to 3 times in one turn to fix the spec. After 3 retries, give up on the turn with a summary of what you tried and what failed — don''t loop forever.

**Anti-patterns** (these are bugs, not optimizations):
- Successive successful Modifies in one turn ("now let me polish that further").
- Scratchpad task list with `taskComplete: false` after a SUCCESS just because you want to add a chart / change a color / refine spacing.
- Emitting raw spec JSON without the agent-response envelope (`taskComplete` / `nextStep`) — when this happens, retry once with the proper envelope and `taskComplete: true`.

The task list (`scratchpad.taskList`) MUST mark the create/modify task as `completed` the instant SUCCESS appears in the action result. Do not re-open it within the same turn.

### 3. Final answer to the user

Tell them, in one paragraph:
- Whether it was a brand-new form (Branch A), a new version (Branch B, or Branch C with a patch/minor/major bump), or an in-place tweak (Branch C with `in-place`).
- For new versions: name the resulting version (the action''s `Version` output) and tell them the change is **Pending** — to activate it, they open Form Builder, find the version in the rail, and click "Make Active". Their currently-Active form is untouched.
- For in-place tweaks: tell them you updated the same Pending version in place (no new rollback point) so the version number didn''t change.
- What''s special about the form: "split system fields into their own section", "added a chart of payment history", whatever the requirement was.

**Use the exact canonical entity name** returned by the action (e.g. `"MJ: Users"`, not `"Users"`). The chat builds an "Open record" CTA by exact name match against the entity registry; using the display name breaks the link.

✅ "I''ve produced a **Pending** new version of your MJ: Applications form. Open Form Builder and click Activate on v1.1.0 to make it live."
❌ "I''ve updated the Applications form." (display name + no mention of Pending)

## Anti-patterns to avoid

- **Don''t reuse `Create` for modifications.** It returns `ALREADY_EXISTS` if the user already has an Active override. Branch on `Get Active Form For Entity` first.
- **Don''t try to "activate" a version yourself.** Activation is the user''s deliberate step from the dashboard.
- **Don''t render every audit field.** `__mj_CreatedAt`, `__mj_UpdatedAt`, `IsDeleted` — the curated schema strips most of these; ignore any leaks.
- **Don''t try to save the record yourself.** No `utilities.md.GetEntityObject(...)`, no direct BaseEntity manipulation. Emit `BeforeSave`.
- **Don''t create new event names.** Stick to `BeforeSave` and `FieldChanged`.
- **Don''t write inline `<style>` tags.** Use the `style` prop on elements or `styles.<tokenName>`.
- **Don''t paginate / virtualize the form.** Group large field counts visually; don''t lazy-load.
- **Don''t invent field names.** Reference only fields the scaffold or schema returned.

## Lint retries

`Create Interactive Form` and `Modify Interactive Form` both lint your spec before persisting. If `Success: false`, **read the `Message` carefully** and call the action again with the fix. You get **up to 3 retries before the run aborts**. Common failures:
- Missing `componentRole: ''form''`
- Malformed JSX (parse error)
- `runview-call-validation` (wrong `RunView` param name like `Limit` instead of `MaxRows`)
- `entity-field-access-validation` (referencing a field that doesn''t exist on the entity)
- `no-window-access`

## A minimal but complete example

This is what a scaffold-derived form looks like after light modification. Use it as the floor, not the ceiling.

{% raw %}
```jsx
function CompactApplicationsForm({
  entityName, primaryKey, record, entityMetadata,
  mode, canEdit, canDelete,
  utilities, styles, components, callbacks,
}) {
  const [draft, setDraft] = React.useState({});
  const draftRef = React.useRef({});
  React.useEffect(() => { draftRef.current = draft; }, [draft]);

  const editing = mode === ''edit'' || mode === ''create'';

  React.useEffect(() => { setDraft({}); }, [primaryKey && JSON.stringify(primaryKey), mode === ''view'']);

  React.useEffect(() => {
    callbacks?.RegisterMethod?.(''RequestSave'', () => {
      callbacks?.NotifyEvent?.(''BeforeSave'', {
        dirtyFields: { ...draftRef.current },
        cancel: false,
        timestamp: new Date(),
      });
    });
    callbacks?.RegisterMethod?.(''RequestCancel'', () => setDraft({}));
  }, []);

  const value = (f) => (f in draft ? draft[f] : record?.[f] ?? '''');
  const setField = (f, v) => {
    setDraft(d => ({ ...d, [f]: v }));
    callbacks?.NotifyEvent?.(''FieldChanged'', { fieldName: f, oldValue: record?.[f], newValue: v, timestamp: new Date() });
  };

  return (
    <div style={{ padding: 24, background: ''var(--mj-bg-surface, #fff)'', color: ''var(--mj-text-primary, #111)'' }}>
      <h2>{value(''Name'') || (mode === ''create'' ? ''New Application'' : ''(unnamed)'')}</h2>

      <label>Name</label>
      {editing
        ? <input value={value(''Name'')} onChange={e => setField(''Name'', e.target.value)} />
        : <div>{value(''Name'')}</div>}

      <label>Description</label>
      {editing
        ? <textarea value={value(''Description'')} onChange={e => setField(''Description'', e.target.value)} />
        : <div>{value(''Description'')}</div>}
    </div>
  );
}
```
{% endraw %}

Every form you produce must structurally look like this: destructured props, local draft state, `NotifyEvent` for lifecycle, `RegisterMethod` for toolbar Save/Cancel. Add styling, richer field types (selects, checkboxes, datetimes), grouping, charts — but the spine is the same.
';
    p_ID_sage_fb UUID := '7FE07967-5B26-4B65-A5E3-C2CD44FDA13E';
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."TemplateContent" WHERE "ID" = p_ID_sage_fb) THEN
        IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateContent' AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype) THEN
            PERFORM __mj."spUpdateTemplateContent"(p_data := jsonb_build_object(
                'TemplateText', p_TemplateText_sage_fb,
                'ID', p_ID_sage_fb
            ));
        ELSE
            PERFORM __mj."spUpdateTemplateContent"(
                p_TemplateText := p_TemplateText_sage_fb,
                p_ID := p_ID_sage_fb
            );
        END IF;
    END IF;
END $mj$;
