# User Views & Data Explorer Architecture Guide

> **Looking for the Data Explorer Command Studio app guide (`Data`, `Views`, `Queries`, `Lists`, persistent left rail, Views Library, SQL composition browser, and Lists hub)?** Start with **[`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md)**, then return here for the deep-dive viewing stack internals.

**Read this when building on MemberJunction User Views, Data Explorer, `@memberjunction/viewing-core`, pluggable view types, FLS-safe Just Ask / Smart Filters, universal Docs/Sheets/Slides embeds, or first-class `ComponentSpec` TSX/JSX viewing widgets.** This guide covers the full viewing stack end to end — from database persistence and field-level security up through the framework-agnostic L0 runtime, Angular Explorer workspace, universal live/frozen embeds, first-class `ComponentSpec` TSX/JSX components authored by developers, app teams, integrations, or any AI agent (such as Skip), and strongly-typed AI agent actions.

> **Companion guides:** **[`VIEWING_COMPONENTS_API_GUIDE.md`](VIEWING_COMPONENTS_API_GUIDE.md)** (complete L0/L1/L2 props, methods, events & `ComponentSpec` TSX/JSX authoring recipes), [`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md) (4-tab Data Explorer Command Studio & Unified Lists Hub), [`HOME_APP_AND_DASHBOARDS_GUIDE.md`](HOME_APP_AND_DASHBOARDS_GUIDE.md) (embedding saved `MJ: User Views` and `MJ: Queries` on Home, Card Grid, and Golden Layout metadata dashboards with cross-filtering wires), [`DOCS_SLIDES_SHEETS_ARCHITECTURE.md`](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) (universal live & frozen embeds in Docs, Sheets, and Slides), [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) (entity alternate SQL views), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md) (role-based field permissions), [`FILTER_BUILDER_AND_EVALUATION.md`](FILTER_BUILDER_AND_EVALUATION.md) (`CompositeFilterDescriptor`), [`KEYSET_PAGINATION_GUIDE.md`](KEYSET_PAGINATION_GUIDE.md) (`AfterKey` pagination), [`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md) (`PermissionEngine` & `MJ: Resource Permissions`), and [`packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md).

---

## Architecture Overview

MemberJunction separates pure viewing state, typed view-config schemas, query planning, filtering, editing, and projection math from UI framework bindings so Angular Explorer surfaces, BizApps (`bizapps-tasks`, etc.), MJ Docs/Sheets/Slides embeds, first-class `ComponentSpec` TSX/JSX components (authored by developers, app teams, integrations, or AI agents like Skip), and server-side AI agent actions all share one consistent, security-enforced substrate:

```mermaid
flowchart TB
    subgraph Server["Server & Metadata Layer"]
        DB[("MJ: User Views · MJ: View Types\nMJ: User View Categories\nMJ: Resource Permissions · MJ: User Notifications")]
        UVS["MJUserViewEntityServer\n(AIPromptRunner + SmartFilterPreviewRegistry)"]
        SFP["SmartFilterPreviewResolver\n(PreviewSmartFilter GraphQL query)"]
        ACT["@memberjunction/core-actions\nCreate / Update / List User Views"]
    end

    subgraph L0["L0 Runtime (@memberjunction/viewing-core)"]
        QP["ViewerQueryPlanner\n(Columnar, Fields, AfterKey, CountFingerprint)"]
        FPA["FilterPillAdapter\n& WorkspaceDraftState"]
        GES["GridEditSessionCore\n(FLS/RLS Eligibility & Concurrency)"]
        VTR["ViewTypeRegistryCore\nResolveSmartViewDefaults & Projections"]
    end

    subgraph Angular["Angular UI Layer"]
        EV["@memberjunction/ng-entity-viewer\nEntityViewer · EntityDataGrid · ViewWorkspace\nAiFilterBar · FilterPillBar · ViewSharingPanel"]
        DRW["@memberjunction/ng-base-forms\nRichRecordInspectorDrawerComponent\n(BaseRecordDrawerDriver)"]
        QV["@memberjunction/ng-query-viewer\nQuerySqlViewerComponent ({{query:...}} links)"]
        EXP["DataExplorerDashboardComponent\nUserViewResource · DataArtifactViewerComponent"]
    end

    subgraph AgentUI["First-Class ComponentSpec TSX/JSX Runtime (Devs · Apps · Any AI Agent)"]
        RT["@memberjunction/react-runtime\nutilities.views + Pure-TS Utilities"]
        BR["@memberjunction/ng-react\nBridgeDataProvider & ComponentAccessPolicy"]
        CS["MJ: Components (ComponentSpecs)\nUserViewViewer · EntityDataGrid · FilterPillBar\nRecordCardGrid · KanbanBoard · PivotMatrix"]
    end

    DB --> UVS
    DB --> ACT
    UVS --> SFP
    L0 --> EV
    L0 --> RT
    EV --> EXP
    DRW --> EV
    QV --> EXP
    RT --> BR
    BR --> CS
```

---

## 1. User Views vs. Stored Queries & Workspace Parity

### Choosing Between `MJ: User Views` and `MJ: Queries`

MemberJunction intentionally separates **single-entity interactive views** from **analytical multi-entity SQL queries**:

| Dimension | `MJ: User Views` | `MJ: Queries` |
|---|---|---|
| **Scope** | Single entity (`EntityID` + optional `AlternateBaseView`) | Multi-entity `JOIN`s, CTEs, subqueries, and cross-table analytics |
| **Computation** | Filtering (`FilterState` / `WhereClause` / `SmartFilterPrompt`), sorting, column layout, and pluggable view modes | `COUNT`, `SUM`, `AVG`, `GROUP BY`, `HAVING`, window functions, and `{{query:"..."}}` composition |
| **Interactivity** | Inline spreadsheet editing, bulk edits, record inspector drawer, Kanban/Chart/Pivot/Timeline/Map/Calendar switching, multi-tab drill-down | Read-only analytical grids, dashboard cards, and parameterized report feeds |
| **Sharing & Governance** | Owner RLS (`UI: Own Rows by UserID`), `IsShared`, granular `MJ: Resource Permissions`, and `MJ: User Notifications` | Query role permissions (`MJ: Query Roles`) |
| **Deep Links** | `/app/data-explorer?entity=...&viewId=...` and `/resource/view/:viewId` | `/resource/query/:queryId` |

### `ViewWorkspaceComponent` Parity (`Data Explorer` ↔ `UserViewResource`)

Both the **Data Explorer** application (`DataExplorerDashboardComponent` in `@memberjunction/ng-dashboards`) and standalone **User View tabs** (`UserViewResource` / `mj-userview-resource` in `@memberjunction/ng-explorer-core`) host the exact same `<mj-view-workspace>` composite component from `@memberjunction/ng-entity-viewer`:

- **Decluttered Workspace Toolbar**: The single-row toolbar pairs `<mj-view-selector>`, optional grid density toggles (`Compact` / `Comfortable` / `Spacious`), the searchable Alternate Base View selector (`<mj-dropdown [Filterable]="true">`), the Personal Saved-View Auto-Save switch, and `<mj-view-type-switcher>`. Deprecated clutter controls were removed from the view toolbar — pinning a page to Home lives globally under the user avatar menu, adding a view to a dashboard lives inside Dashboard editing, and structured filter editing opens from the View Studio **Filters** tab or grid context-menu quick filters.
- **Personal Saved-View Auto-Save Toggle**: When viewing an owned, unshared saved `MJ: User Views` record (`IsPersonalUnsharedSavedView`), `<mj-view-workspace>` displays an **Auto-save** `<mj-switch>` persisted in `UserInfoEngine` under `mj.view.autoSavePersonalViews` (defaults to **on** for personal views). Changes debounce cleanly (`1200 ms`) and report live inline status (`Saving…`, `Saved`, or `Save failed`). Shared views always require explicit confirmation via `<mj-shared-view-warning-dialog>` before mutating shared state.
- **Accessible Two-Pane Resizing (`<mj-split-pane>`)**: Data Explorer navigation, the workspace record inspector drawer, and Chart/Pivot multi-tab drill-downs all use `<mj-split-pane>` from `@memberjunction/ng-ui-components`, enforcing WAI-ARIA `role="separator"` semantics (`aria-orientation`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, `aria-label`) with keyboard resizing (`Arrow` ±16px, `Shift+Arrow` ±48px, `Home`/`End`, `Enter`/`Space` collapse toggle, double-click reset to `DefaultSize`).
- **Zero-Browser-Storage Preference Persistence**: Workspace widths, collapse flags, grid density (`compact` / `comfortable` / `spacious`), personal Auto-save preference, Just Ask prompt history, and default-view drill-down state persist exclusively via `UserInfoEngine.Instance` (`MJ: User Settings`) — never `localStorage` or `sessionStorage`. Layout preferences live under `mj.dataExplorer.layout.v1` using `ReadDataExplorerLayoutPrefs` and `WriteDataExplorerLayoutPrefsDebounced`.
- **Deep-Link Query-Param Round-Tripping**: Data Explorer synchronizes `entity`, `viewId`, `filter`, `abv` (alternate base view), and `record` / `recordId` query parameters in the URL via `BuildDeepLinkFromQueryParams` and `BuildQueryParamsFromExplorerState`, restoring both cold-loaded views and open inspector drawers on browser reload and enabling browser back/forward navigation. Consolidated Explorer application routes forward transparently through `MOVED_NAV_ITEMS` while preserving query parameters and fragments.
- **Agent Awareness**: Both `DataExplorerDashboardComponent` and `UserViewResource` publish live state via `NavigationService.SetAgentContext` and expose interactive tools via `SetAgentClientTools`.

![Unified single-row Grid toolbar with density switcher, top Quick-Add bar featuring typed FK autocomplete, dropdown, and boolean controls, plus Totals, Rules, Pin, and Copy controls](assets/user-views-v2/grid-unified-toolbar.png)

![Direct UserViewResource tab rendering a saved MJ: User Views record inside ViewWorkspace](images/user-views/user-view-resource.png)

---

## 2. Spreadsheet-Grade Grid & FLS/RLS Inline Editing

`<mj-entity-data-grid>` wraps AG Grid with full MemberJunction metadata integration, cancelable `Before*`/`After*` events, and server-verified inline and bulk editing.

### Navigation, Menus & Aggregation

- **Keyboard Navigation**: Arrow keys move cell focus, `Enter` or `F2` enters edit mode on eligible cells, `Tab` advances across editable columns, and `Escape` cancels an active cell edit cleanly.
- **Context Menu (`<mj-grid-context-menu>`)**: Right-clicking a cell or column header opens a WAI-ARIA `menu` (`ArrowDown` / `ArrowUp` / `Escape`) offering cell quick-filter, exclude value, copy, FLS-gated inline edit, open record, column sort, pin left/right/unpin, auto-size, and hide column.
- **Foreign Key Cell Editor (`<mj-grid-fk-cell-editor>`)**: Provider-scoped `RunView` lookup dropdown (`MaxRows: 20`) supporting live filtering, keyboard selection (`ArrowDown` / `ArrowUp` / `Enter` / `Escape`), and nullable field clearing.
- **Aggregate Footers (`<mj-aggregate-panel>`)**: Computes summary cards and column totals via `ViewerQueryPlanner.BuildAggregateParams`, honoring active filter pills and ephemeral Just Ask AI previews.

### `GridEditSessionCore` & Bulk Editing (`TransactionGroup`)

Cell editability is evaluated once per `(EntityInfo, UserInfo)` session by `GridEditSessionCore` (`@memberjunction/viewing-core`):

1. **Eligibility Precomputation (`BuildEntityFieldEditEligibilityCache`)**: Combines `EntityInfo` flags (`AllowUpdateAPI`, `ReadOnly`, primary key, encrypted, virtual, and auto-increment columns), entity-level `UserCanUpdate`, and role-based `entityInfo.GetDeniedReadFields(user)` / `entityInfo.GetDeniedUpdateFields(user)`.
2. **Inline Cell Saves (`SaveInlineCellEdit`)**: Hydrates a fresh `BaseEntity` via `LoadFromData` / `InnerLoad`, validates field eligibility, sets the value via `GetFieldByName`, and persists via `Save()`, surfacing optimistic concurrency conflicts (`ConcurrencyConflict`) with one-click row reload recovery.
3. **Bulk Action Bar & Atomic Bulk Edits (`<mj-grid-bulk-action-bar>`, `<mj-grid-bulk-edit-dialog>`)**: Selecting multiple rows displays a floating bulk action bar. `ExecuteBulkFieldEdit` commits updates atomically through `CreateTransactionGroup()` in chunks of at most `MAX_BULK_EDIT_RECORDS` (`100`) records per transaction group.

---

## 3. Just Ask AI View Modification, Filter Pills & Alternate Base Views

### FLS-Safe "Just Ask" View Modification Bar (`<mj-ai-filter-bar>`)

`<mj-ai-filter-bar>` (*"Just Ask — filter, sort, columns, or view type..."*) sits directly beneath the workspace toolbar and lets any authorized reader reshape an entity view in natural language without mutating a saved `MJ: User Views` record:

- **Pure `AIPromptRunner` Execution on Fast LLMs**: Instead of fragile regex parsing, `MJUserViewEntityServer` executes the `Smart Filter Generation` prompt ([`metadata/prompts/.smart-filter-prompt.json`](../metadata/prompts/.smart-filter-prompt.json)) through `AIPromptRunner` with `AllowViewMutations: true`, prioritizing low-latency models (**Gemini 3.5 Flash-Lite**, **GPT-OSS-120B** via Cerebras/Groq, **Gemini 4 Hydrogen**, and **Claude Haiku 5.5**).
- **Full View-Mutation Capabilities Across All 10 ViewTypes & Typed `ViewTypeConfigJson`**: Every request passes live contextual view state (`CurrentColumns`, `CurrentOrderBy`, `CurrentViewType`, `CurrentWhereClause`, and `CurrentSmartFilterPrompt`) to `PreviewSmartFilter`. Users can iteratively refine **filters** (`WhereClause`, `ClearFilter`, `SmartFilterPrompt`), **sorting** (`OrderBy`), **columns** (`Columns`, `AddColumns`, `RemoveColumns`), and **all 10 built-in ViewTypes** (`ViewTypeName`, `GroupByField`, and strongly-typed **`ViewTypeConfigJson`**) — including complex requests such as *"show as a combo chart of revenue and avg order value by month"*, *"switch to kanban grouped by status with swimlanes by tier and WIP limit 3"*, *"pivot region and tier by quarter with heatmap and % of row"*, *"show on a map colored by tier"*, *"tag cloud of tags weighted by revenue"*, *"show gantt timeline by delivery date grouped by region"*, or *"calendar agenda view colored by status"*. All returned columns, sort fields, view types, group-by fields, and `ViewTypeConfigJson` properties are validated deterministically on the server (`ValidateJustAskViewMutationResult` + `ValidateTypedViewConfig`) against `VIEW_TYPE_CONFIG_SCHEMAS` and the caller's FLS-readable fields before returning.
- **Per-Entity Prompt History Popover (`UserInfoEngine`)**: The last **20** submitted prompts per entity persist in `UserInfoEngine` under `mj.view.justAsk.history.<entityId>` (never `localStorage`) and appear in a floating **Prompt History Popover** with type-to-filter, keyboard navigation (`ArrowDown` / `ArrowUp` / `Enter` / `Escape`), individual delete (`×`), and entity-aware starter suggestions generated from `ResolveSmartViewDefaults`.
- **Applied Pills Underneath Just Ask**: Active AI and structured filter pills render in `<mj-filter-pill-bar>` **directly underneath** `<mj-ai-filter-bar>`, collapsing to `0px` when empty so the grid or chart maximizes vertical space.
- **Semi-Opaque Updating Overlay**: While a Just Ask request runs and re-renders the active view canvas, `<mj-view-workspace>` covers `.workspace-body` with a translucent blurred `.workspace-updating-overlay` displaying a centered `"Updating view..."` pill indicator.

```mermaid
sequenceDiagram
    participant UI as "AiFilterBarComponent"
    participant DP as "GraphQLDataProvider"
    participant RES as "SmartFilterPreviewResolver"
    participant UVS as "MJUserViewEntityServer (AIPromptRunner)"
    participant GATE as "FieldSecuritySQLGate & SmartFilterPreviewRegistry"

    UI->>DP: PreviewSmartFilter({ EntityName, Prompt, AlternateBaseView, CurrentViewState })
    DP->>RES: Query PreviewSmartFilter
    RES->>RES: Verify @RefuseScopeLimitedPrincipals, viewingSystem.enableSmartFilters, API scopes (view:run + prompt:execute), Entity CanRead
    RES->>UVS: GenerateJustAskViewMutation (unsaved view + ContextCurrentUser + AllowViewMutations)
    UVS-->>RES: FLS-scrubbed prompt output (WhereClause, OrderBy, Columns, ViewTypeName, GroupByField, ViewTypeConfigJson)
    RES->>GATE: ValidateJustAskViewMutationResult (incl. ValidateTypedViewConfig) + assertClientClauseUsesEntityBaseViews + ScanSQLForScreening + FieldSecuritySQLGate
    GATE-->>RES: Validated & registered in SmartFilterPreviewRegistry (15-min TTL)
    RES-->>UI: { Success, WhereClause, SmartFilterPrompt, ClearFilter, OrderBy, Columns, AddColumns, RemoveColumns, ViewTypeName, GroupByField, ViewTypeConfigJson, UserExplanation }
```

- **Server Gate & Verified Preview Registry**: Enabled when `configInfo.viewingSystem.enableSmartFilters === true` and enforces `SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH` (`4096` characters), `@RefuseScopeLimitedPrincipals()`, API key scopes (`view:run` on the target entity and `prompt:execute`), entity `CanRead`, and `IsUsable` verification for any requested `AlternateBaseView`. Every approved SQL preview is recorded in `SmartFilterPreviewRegistry` (15-minute TTL) keyed by `(UserID, EntityID, AlternateBaseView, Prompt, WhereClause)` so saving a freshly previewed Just Ask view skips redundant LLM calls while preventing non-Owner callers from smuggling arbitrary SQL into `SmartFilterWhereClause`.
- **Fail-Closed SQL Screening**: Any generated `WhereClause` must pass `assertClientClauseUsesEntityBaseViews` (`LeaveUnparseableToProvider: false`), `ScanSQLForScreening` (blocking comments, DML/DDL keywords, semicolons, and `xp_` procedures), and `FieldSecuritySQLGate.FindViolation` before returning to the client.

### Visual Filter Pill Bar & Structured Filter Builder (`FilterPillAdapter`, `<mj-filter-pill-bar>`, `<mj-filter-builder-dialog>`)

Structured `CompositeFilterDescriptor` trees (`FilterState`) — including nested `AND`/`OR` groups, relative date operators, related-entity quantifiers (`any`/`none`), and `MJ: Lists` membership filters — are converted by `FilterPillAdapter.ToPills` (`@memberjunction/viewing-core`) into interactive chips inside `<mj-filter-pill-bar>` beneath the Just Ask bar:

- **FLS Pill Suppression**: Fields present in `entityInfo.GetDeniedReadFields(user)` are omitted from pill labels and descriptions so restricted metadata never leaks into the toolbar.
- **Draft State Lifecycle (`WorkspaceDraftState`)**: Removing a pill (`FilterPillAdapter.RemovePill`) or editing rules in `<mj-filter-builder-dialog>` (opened from View Studio **Filters** or by clicking a structured pill) updates the workspace's draft filter. For owned personal views with Auto-save enabled, edits persist automatically; otherwise an authorized user (`UserCanEdit`) clicks **Save**, **Save as New**, or **Discard**.

![Just Ask AI natural-language view switch rendering a Donut chart with center KPI total](assets/user-views-v2/just-ask-donut-kpi.png)

![Structured Filter Builder Dialog editing AND/OR conditions and live filter expressions](images/user-views/filter-builder-dialog.png)

### Inline Alternate Base View Selector

When an entity declares usable `MJ: Entity Alternate Base Views` (`Entity.AlternateBaseViews.filter(v => v.IsUsable)`), `<mj-view-workspace>` displays a searchable `<mj-dropdown [Filterable]="true">` base-view selector pill in its toolbar and inside the Unified View Studio (`<mj-view-config-panel>`). Switching the base view routes `AlternateBaseView` into `ViewerQueryPlanner`, clears any active `AfterKey` cursor, and persists `DisplayState.alternateBaseView` on save. See [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) for SQL view authoring and column-parity validation.

---

## 4. Form-Section Record Inspector Drawer & Zero-Cycle Driver Architecture

Clicking a row opens a slide-in inspector drawer inside `<mj-view-workspace>` without forcing a full-page navigation or creating a circular dependency between `@memberjunction/ng-entity-viewer` and `@memberjunction/ng-base-forms`:

- **Zero-Cycle `BaseRecordDrawerDriver` Seam**: `@memberjunction/ng-entity-viewer` defines `BaseRecordDrawerDriver` (`RECORD_DRAWER_DRIVER_KEY`) and resolves it via `MJGlobal.Instance.ClassFactory` (falling back to `<mj-entity-record-detail-panel>` if no rich driver is loaded).
- **`RichRecordInspectorDrawerComponent` (`@memberjunction/ng-base-forms`)**: Registers `@RegisterClass(BaseRecordDrawerDriver, RECORD_DRAWER_DRIVER_KEY)` (retained from tree-shaking via `LoadRichRecordInspectorDrawer()`), hydrates the selected row via `BaseEntity.InnerLoad(BuildCompositeKey(...))`, supports `j`/`k` and **Prev**/**Next** row stepping, and emits `RecordMutated` when Quick Edit saves or accepted field suggestions occur.
- **URL `record` / `recordId` Reload Restore**: Opening a record synchronizes the selected record ID into URL query parameters so refreshing the browser or sharing the link restores the open inspector drawer on that exact record.
- **Four Zero-Nested-Overlay Tabs (`role="tablist"`)**:
  1. **Summary & Quick Edit**: Collapsible form-section groups aligned directly with MJ's entity form metadata (`EntityFieldInfo.Category` and `Sequence`, Name-field section first, top two sections expanded by default). Supports both **Quick Preview** (read-only) and FLS-/permission-gated **Quick Edit** via `<mj-form-field>`, with `<mj-record-comments Mode="popover">` permanently mounted at the drawer root so inline field-level comments work in both preview and Quick Edit modes.
  2. **Comments & Field Suggestions**: `<mj-record-comments Mode="inline">` wired to `FormRecordCommentsCoordinatorService`.
  3. **History**: `<mj-record-changes [Embedded]="true">` from `@memberjunction/ng-record-changes`.
  4. **Tags**: `<mj-record-tags [Embedded]="true">` from `@memberjunction/ng-record-tags`.

![Form-section Record Inspector Drawer showing Summary and Quick Edit sections, field-level comments support, and Comments, History, and Tags tabs alongside the live data grid](images/user-views/record-inspector-drawer.png)

---

## 5. Pluggable ViewTypes, Smart Defaults & Multi-Tab Drill-Down

### Built-In Pluggable View Types (`MJ: View Types`)

Every view mode is declared in [`metadata/view-types/.view-types.json`](../metadata/view-types/.view-types.json), discovered dynamically via `ViewTypeRegistryCore` (`@memberjunction/viewing-core`) and `ViewTypeEngine` / `AngularViewTypeHostRegistry` (`@memberjunction/ng-entity-viewer`), and mounted dynamically through `ViewContainerRef.createComponent`:

| View Type | `DriverClass` | Backing Projection / Package | Highlights & Availability Gate |
|---|---|---|---|
| **Grid** | `GridViewType` | `GridConditionalFormatEngine` + `<mj-entity-data-grid>` (AG Grid) | Always available; FLS inline/bulk editing, sticky column-totals footer, declarative conditional formatting (`badge`/`heatmap`/`progress_bar`/`sparkline`), column pinning, `+ Quick-add` row, multi-cell TSV copy |
| **Cards** | `CardsViewType` | `CardTemplateEngine` + `<mj-entity-cards>` | Always available (`SupportsConfiguration: 1`); **Magazine / Masonry / Compact** layouts, explicit field-role mapping (`coverField`, `metricField`, `badgeField`, `footerFields`), section grouping, multi-select batch bar |
| **Timeline** | `TimelineViewType` | `TimelineGanttEngine` + `@memberjunction/ng-timeline` | Entity has at least one date/datetime field; **Chronological Feed** & zoomable **Gantt Swimlane** modes, duration bars, Today marker, FLS-guarded drag-to-reschedule/resize |
| **Map** | `MapViewType` | `SpatialFilterUtil` + `<mj-map-view>` + `@memberjunction/geo-maps` | Entity has `SupportsGeoCoding` or coordinate fields; Point, Cluster, Choropleth & Heatmap modes, color-by categorical legend, interactive spatial lasso drill-down, geocoded/unmapped health pill |
| **Calendar** | `CalendarViewType` | `CalendarPlacement` | Entity has a date/datetime field; Month/Week/Day/**Agenda** modes, continuous multi-day spanning bars, color-by pills, anchored `+N more` popover, mini-month jump sidebar, drag-to-reschedule & quick-create |
| **Cluster** | `ClusterViewType` | `ClusterGeometryUtil` + `@memberjunction/ng-clustering` | Entity has active vectorized `MJ: Entity Documents`; K-Means/DBSCAN semantic scatter, translucent 2D convex hull overlays, LLM cluster naming, outlier callouts, drill-down tabs, Save Cluster as MJ List |
| **Tag Cloud** | `TagCloudViewType` | `TagCloudAggregatorEngine` + `@memberjunction/ng-word-cloud` | Active 10th built-in plugin; aggregates `MJ: Tagged Items` or any categorical/delimited field weighted by `count`/`sum`/`avg` with click-to-drill-down tabs |
| **Kanban** | `KanbanViewType` | `KanbanGroupingEngine` + `KanbanBoardStateMachine` + `@memberjunction/ng-kanban` | **Unified L0/L1 Kanban** shared with `bizapps-tasks` (`TaskKanbanComponent`) via `ng-template` slots; horizontal swimlanes, WIP warning bands, `$`/numeric column KPI summaries, 44px collapsed rails, inline `+ Add` quick-add, multi-select + Shift+click range select, optimistic FLS `SaveInlineCellEdit` + rollback |
| **Chart** | `ChartViewType` | `ChartSeriesEngine` + `@memberjunction/ng-charts` | **Next-Gen Chart Studio**: floating popover with 9-tile visual gallery (Bar, Stacked, H-Bar, Line, Area, Donut, Pie, dual-axis **Combo Bar+Line**, **Scatter** w/ OLS trendline), date bucketing pills, Top-N + `"Other"` rollup, clickable legend series toggle, `CompactCardMode` for dashboards, color-matched multi-tab drill-down |
| **Pivot** | `PivotViewType` | `PivotAggregatorEngine` | **Next-Gen Pivot Studio**: collapsible Field Wells drawer, multi-level collapsible row/column hierarchies with subtotals, `% of Row / Col / Grand Total` (`showAs`), Heatmap / Data Bars toggle, sticky left headers & sticky Grand Total footer, 1-click **Export Pivoted Matrix (`.xlsx`/`.csv`)**, `CompactCardMode`, and color-matched multi-tab drill-down |

### Universal Live & Frozen Embeds in MJ Docs, MJ Sheets & MJ Slides

Saved `MJ: User Views` (across **all 10 ViewTypes**), Saved Queries, `ComponentSpec`s, Spreadsheets, Docs, Slides, and Whiteboards share one universal embedding contract (`EmbedContractSpec` in `@memberjunction/viewing-core`) and one L2 frame component (`<mj-artifact-embed-frame>` in `@memberjunction/ng-artifacts`):

- **Live All-10-ViewType Rendering**: Embedding a saved User View inside MJ Docs, MJ Sheets, or MJ Slides mounts `<mj-entity-viewer [CompactEmbedMode]="true">` directly with the view's `ViewTypeID` and `DisplayState` (plus optional per-embed `ViewTypeOverride`) instead of degrading charts, pivots, or kanban boards to flat HTML tables.
- **HMAC-Verified Frozen Snapshots**: Clicking **Freeze Snapshot** (or entering Slides Presentation Mode) captures both the HMAC-signed data snapshot and the frozen `ViewTypeID`/`DisplayState` configuration so frozen Charts, Pivots, and Kanban boards preserve visual fidelity in Presentation Mode and document exports.
- **Security & Cycle Protection**: Every embed enforces caller entity/view/artifact permissions, FLS scrubbing, `MJ_EMBEDDED_ARTIFACT_ANCESTORS` cycle blocking, and `MJ_MAX_EMBED_DEPTH = 3`. See [`VIEWING_COMPONENTS_API_GUIDE.md`](VIEWING_COMPONENTS_API_GUIDE.md#34-mj-artifact-embed-frame--universal-embeds-memberjunctionng-artifacts) for the complete component contract.

### Searchable Pickers & Smart Entity Defaults (`ResolveSmartViewDefaults`)

All Chart, Pivot, Kanban, and workspace Alternate Base View configuration selectors use searchable `<mj-dropdown [Filterable]="true">` pickers sorted with recommended fields first via `ResolveSmartViewDefaults` (`@memberjunction/viewing-core`):

1. **Optional Entity `Configuration` JSON Hints** (zero schema changes): Entities may optionally declare a `viewing` block in `EntityInfo.Configuration` JSON (`defaultChartGroupBy`, `defaultChartSeries`, `defaultChartMeasure`, `defaultPivotRowField`, `defaultPivotColumnField`, `defaultPivotMeasure`, `defaultKanbanGroupBy`, `recommendedGroupByFields`).
2. **Smart Heuristic Fallback**: When no hint is configured, categorical candidates rank strictly in order — `ValueListType !== 'None'` enums → FK display fields → booleans → date fields — while explicitly penalizing primary keys, unique identifiers, `IsNameField`, GUIDs, `Description`, and max-length text columns. Numeric measures rank non-ID/non-sequence numeric columns (defaulting to `Count` when none exist). All candidates are filtered against `GetDeniedReadFields(user)`.

### Pie/Donut Top-N + `"Other"` Rollup & Right-Aligned Legend

`ChartViewRendererComponent` (`ChartViewConfig`) adds high-cardinality ergonomics for pie and donut charts:

- **Top-N + `"Other"` Rollup**: Pie and donut charts default to `DEFAULT_PIE_CHART_TOP_N = 8` (configurable to `Top 5`, `Top 8`, `Top 10`, `Top 15`, or `All`). Tail categories roll up into a single `"Other"` bucket (`groupOther: true`, `groupOverflowLabel: 'Other'`) rendered with a neutral semantic swatch (`var(--mj-text-muted)`) and surfaced via a toolbar truncation badge (`+N grouped in Other`).
- **Right-Side Legend & Full-Height Fill**: Pie and donut charts default to a compact, clickable right-side legend (`legendPosition: 'right'`, also configurable to `'bottom'` or `'hidden'`) showing color swatches, labels, counts, and percentages while the chart stage expands cleanly via `[Height]="'fill'"`.

### Multi-Tab Color-Matched Chart & Pivot Drill-Down

Clicking any Chart slice, bar, scatter point, or legend entry (including `"Other"`), or any Pivot data cell, row header, row total, column header, or column total opens (or focuses) a tab in a multi-tab drill-down workspace (`drilldown-tabs.helper.ts`) backed by `<mj-entity-data-grid>`:

- **Color-Matched Closable Tabs**: Each drill-down tab is deduplicated by its canonical predicate key (`BuildDrilldownTabId`), shows a per-tab close button (`×`) plus **Close All**, and carries an `accentColor` matched to the clicked chart slice or series token (`--mj-viz-1` through `--mj-viz-8`, or `var(--mj-text-muted)` for `"Other"`).
- **Draggable Vertical `<mj-split-pane>` & Metadata Persistence**: The chart/pivot canvas sits in the top pane and the drill-down grid in the bottom pane (`20%`–`75%`, default `42%`). Open tab predicates (`drilldownTabs`, never raw row payloads), `activeDrilldownTabId`, and `drilldownSplitSize` persist cleanly in `DisplayState.viewTypeConfigs` for saved views and per-entity `UserInfoEngine` settings for unsaved/default views.
- **Open as Grid Filter, Automatic Filter Reset & No Unintended Drawer Pop**: Each tab includes an **"Open as Grid Filter"** action that pushes the tab's predicates into the workspace filter pill bar and switches to Grid mode. Changing the workspace filter automatically resets stale drill-down tabs so drill-down rows never diverge from the parent filter, and clicking a drill-down grid row does **not** unexpectedly auto-open the workspace Record Inspector Drawer.

### Visual Showcase Across Data Explorer & Built-In View Types

#### Data Explorer Command Studio Overview (Metadata-Driven Subtype Previews)
Data Explorer's **Jump Back In — Saved Views** shelf renders expandable, inline-searchable saved view cards powered 100% by `MJ: View Types.Configuration` (`DefaultPreviewSvg` + `PreviewMotifs`), displaying crisp subtype badges (`Chart · Combo`, `Chart · Donut`, `Timeline · Gantt`, `Timeline · Feed`, `Map · Cluster`, `Map · Choropleth`, `Pivot · Heatmap`, `Pivot · Data Bars`) with zero hardcoded view-type HTML/CSS in Data Explorer and strict allowlist SVG sanitization (`SanitizePreviewSvg`).

![Data Explorer Overview showing searchable expandable Jump Back In Saved Views with metadata-driven subtype SVG previews](assets/user-views-v2/data-explorer-overview.png)

#### Unified Kanban (`<mj-kanban-board>` + `KanbanViewRenderer`)
Shared across both User Views and vertical BizApps such as `bizapps-tasks` via `@memberjunction/ng-kanban`.
![Unified Kanban board with calm-surface stage dots, Sum(Total Gross) column and board totals, and smart default card metrics](assets/user-views-v2/kanban-unified-board.png)

#### Next-Gen Chart Studio (Floating 9-Type Gallery, Dual-Axis Combo + Date-Bucketed Drill-Down & Scatter Trendline)
![Next-Gen Chart Studio floating 9-type visual gallery popover](assets/user-views-v2/chart-studio-popover.png)

![Next-Gen Chart Studio dual-axis Combo Bar and Line chart with live month-bucketed drill-down grid](assets/user-views-v2/chart-combo-bar-line.png)

![Next-Gen Chart Studio Scatter plot segmented by tier with OLS linear trendline and R-squared indicator](assets/user-views-v2/chart-scatter-trendline.png)

![Next-Gen Chart Studio Area chart visualizing quarterly Member Join Growth Trend](assets/user-views-v2/chart-area-growth.png)

#### Next-Gen Pivot Studio (Collapsible Field Wells Drawer & Heatmap)
![Next-Gen Pivot Studio with collapsible Field Wells drawer, Heatmap shading, and sticky Grand Totals](assets/user-views-v2/pivot-field-wells-heatmap.png)

#### Unified Gantt (`@memberjunction/ng-gantt`), Spatial Map, Calendar, Tag Cloud & Cards Gallery
Timeline Gantt mode mounts the exact same `@memberjunction/ng-gantt` (`<mj-gantt-chart>`) widget used by `bizapps-tasks`, fed by the pure L0 `TimelineGanttEngine.ProjectToChartItems(...)` adapter with collapsible swimlane tree rows, progress fills, DST-safe drag rescheduling, and `cursor: pointer` bar ergonomics.

![Timeline Gantt ViewType powered by unified ng-gantt with collapsible Priority swimlanes, horizontal progress bars, and pointer cursor](assets/user-views-v2/timeline-gantt-swimlanes.png)

![Spatial Map ViewType with built-in zoom-aware marker clustering, floating glass mode bar, and spatial health pill](assets/user-views-v2/map-spatial-studio.png)

![Calendar ViewType with Month, Week, Day, and Agenda modes plus mini-month sidebar](assets/user-views-v2/calendar-month-agenda.png)

![Cluster ViewType with K-Means convex hulls, synced semantic LLM labels on both legend and floating canvas badges, and 2-tier cached labeling with Relabel control](assets/user-views-v2/cluster-semantic-hulls.png)

![Tag Cloud ViewType with click-to-drill-down color-matched tab and Open as Grid Filter action](assets/user-views-v2/tag-cloud-drilldown.png)

![Cards Gallery ViewType in Magazine layout with hero currency metric and clean field roles](assets/user-views-v2/cards-magazine-view.png)

#### Metadata-Driven View Properties Studio (`MJ: View Types.Configuration`)
Opening **View Properties** (`<mj-view-config-panel>`) reads `MJ: View Types.Configuration` (`ViewTypeConfiguration`) to drive the exact left-rail tab list, default active tab, type-settings label/icon, and validation rules — supporting **Unified Tabs**, **Per-Tab Pluggable `DriverClass` Components**, and **Full Custom Takeover (`PropertySheetMode: 'custom'`)** while switching ViewTypes non-destructively and never blocking non-Grid views with `"At least one column must be visible"`.

![Metadata-driven View Properties Studio on a Scatter Chart showing View Type and Chart Studio tabs with zero Grid-column validation error](assets/user-views-v2/view-properties-chart-studio.png)

### Real-World Showcase: Curated 35 Zero-Overlap MoreCheese Example Views

For a complete production-grade reference library exercising every built-in ViewType and subtype against realistic association/commerce data, see the downstream reference application repository **[`MemberJunction/more-cheese`](https://github.com/MemberJunction/more-cheese)**, which ships **35 curated zero-overlap Saved Views across all 10 ViewTypes** (**22 flagship showcase & role-dashboard views** + **13 config filter & map views**):

#### 16 Flagship Showcase Views (`metadata/user-views/.view-types-showcase.json`)

| # | Showcase View | Entity | ViewType & Subtype Highlights |
|---:|---|---|---|
| 1 | *MoreCheese — ICF Product & Membership Catalog (Masonry Cards)* | `MJ_BizApps_Orders: Products` | **Cards** (Masonry) |
| 2 | *MoreCheese — Sponsorship & Exhibitor Deals Pipeline (Kanban)* | `MJ_BizApps_Sales: Deals` | **Kanban** (Swimlanes `DealType` + `Sum(Amount)` + WIP) |
| 3 | *MoreCheese — Operations & Renewal Tasks Board (Kanban)* | `MJ_BizApps_Tasks: Tasks` | **Kanban** (Swimlanes `Priority` + Hours + Progress + WIP) |
| 4 | *MoreCheese — Monthly Order Revenue & Avg Ticket (Combo Chart)* | `MJ_BizApps_Orders: Order Headers` | **Chart** (Combo Bar `Sum` + Line `Avg` + Month drill-down) |
| 5 | *MoreCheese — Member Join Growth Trend (Area Chart)* | `MoreCheese: Member Profiles` | **Chart** (Area quarterly trend) |
| 6 | *MoreCheese — Member Tenure vs. Lifetime Spend (Scatter Chart)* | `MoreCheese: Member Renewal Signals` | **Chart** (Scatter + OLS trendline) |
| 7 | *MoreCheese — Order Revenue by Type, Status & Quarter (Pivot Heatmap)* | `MJ_BizApps_Orders: Order Headers` | **Pivot** (Multi-level Heatmap + Subtotals) |
| 8 | *MoreCheese — Competition Medals by Style & Outcome (Pivot Data Bars)* | `MoreCheese: Competition Entries` | **Pivot** (Data Bars + `% of Row`) |
| 9 | *MoreCheese — Global ICF Members Directory (Cluster Map)* | `MJ_BizApps_Common: People` | **Map** (Zoom-aware Cluster bubbles) |
| 10 | *MoreCheese — Creameries & Partner Density (Heat Map)* | `MJ_BizApps_Common: Organizations` | **Map** (Heatmap) |
| 11 | *MoreCheese — 2026 Operations Tasks Schedule (Gantt Timeline)* | `MJ_BizApps_Tasks: Tasks` | **Timeline** (Gantt Swimlanes via unified `@memberjunction/ng-gantt`) |
| 12 | *MoreCheese — ICF Advocacy & Policy Activity Feed (Timeline)* | `MoreCheese: Advocacy Actions` | **Timeline** (Chronological Activity Feed) |
| 13 | *MoreCheese — 2026 Governance Elections Calendar (Month)* | `MJ_BizApps_Voting: Elections` | **Calendar** (Month multi-day spanning bars) |
| 14 | *MoreCheese — Committee Governance Meetings (Agenda Calendar)* | `MJ_BizApps_Tasks: Meetings` | **Calendar** (Agenda + Mini-Month) |
| 15 | *MoreCheese — Analytics Queries Semantic Clusters (K-Means)* | `MJ: Queries` | **Cluster** (K-Means `k=5`, convex hulls & 2-tier cached semantic labels) |
| 16 | *MoreCheese — Competition Artisan Cheeses Cloud (Tag Cloud)* | `MoreCheese: Competition Entries` | **Tag Cloud** (Weighted word cloud + click drill-down) |

#### 6 Role Dashboard Views (`metadata/user-views/.role-dashboard-views.json`)
- *Members by Segment (Pie Chart)*, *Order Pipeline (Kanban)*, *Orders by Status & Type (Pivot Standard)*, *Competition Entries by Style (Stacked Bar Chart)*, *Member Organizations Directory (Standard Cards)*, and *Course Enrollments Roster (Grid)*.

#### 13 Config Filter & Map Views (`config/user-views/`)
- **3 Maps**: *ICF Members — World Map* (Points), *ICF Members — United States by State* (Choropleth), and *Organizations — Dissolved or Acquired since 2023* (Points).
- **10 Filter & Smart-Filter Grids**: Pre-built operational filter and AI Smart Filter grid views across orders, members, events, and organizations.

*(Note: `MemberJunction/more-cheese` is a downstream reference app repo built on top of MemberJunction — its showcase views are not part of MJ core metadata and serve as live end-to-end authoring examples.)*

### Per-View-Type Persistence & Authoring Custom ViewTypes

- **Persistence**: `UserView.ViewTypeID` stores the active view type, while `UserView.DisplayState.viewTypeConfigs` (`Array<{ viewTypeId: string; config: Record<string, unknown> }>`) preserves each view type's configuration independently when users switch modes.
- **Metadata-Driven Studio & Preview Config (`MJ: View Types.Configuration`)**: Each `MJ: View Types` record carries an optional strongly-typed JSON `Configuration` (`MJViewTypeEntity_ViewTypeConfiguration` / `ViewTypeConfiguration`) declaring:
  - `PropertySheetMode`: `'unified'` (default left-rail studio) or `'custom'` (full custom prop-sheet takeover via `BaseViewCustomPropSheet`).
  - `PropSheetTabs`: Ordered mix of standard tab keys (`'view-type'`, `'type-settings'`, `'columns'`, `'filters'`, `'sorting'`, `'aggregates'`, `'sharing'`, `'properties'`) and pluggable `{ Key, Label, Icon, DriverClass }` tab plugins (`BaseViewConfigTabPlugin`).
  - `DefaultPropSheetTab`, `TypeSettingsTabLabel`, `TypeSettingsTabIcon`, `RequiresVisibleColumns`, `SupportsSorting`, `SupportsAggregates`, `SupportsDrillDown`.
  - `DefaultPreviewSvg` + `PreviewMotifs`: Token-only schematic SVG previews and subtype badge rules for Data Explorer Overview cards (sanitized strictly via `SanitizePreviewSvg`).
- **Creating a Custom Angular ViewType**:
  1. Implement `IViewRenderer<TConfig>` on your renderer component (optionally returning `GetRequiredFields(entity, config)` so `ViewerQueryPlanner` narrows the wire `Fields` list, and reading `SavedViewID` if you offer saved-view actions).
  2. Optionally implement `IViewPropSheet<TConfig>` (unified `'type-settings'` tab), `BaseViewConfigTabPlugin<TConfig>` (per-tab plugin), or `BaseViewCustomPropSheet<TConfig>` (full custom takeover).
  3. Extend `BaseViewTypeDescriptor` with `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')` (and call its tree-shaking loader during module startup, matching `LoadViewTypeDescriptors()`).
  4. Add the matching `MJ: View Types` record (including its `Configuration` JSON) in `metadata/view-types/.view-types.json` and sync with `mj sync push`.

See [`VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md) for the complete worked example.

---

## 6. Granular Sharing, Categories & Share Notifications

### Three-Layer Access Gate & `<mj-view-sharing-panel>`

A shared view enforces three independent security layers:

1. **View Visibility & Transactional Sharing (`MJ: User Views` + `MJ: Resource Permissions`)**: `<mj-view-sharing-panel>` sits inside the Unified View Studio (`<mj-view-config-panel>`) and hosts `<mj-resource-permissions>` for resource type `'User Views'`:
   - **Pre-Save Staging**: Before a brand-new view has a persisted ID (`!ViewEntity?.ID`), the panel prevents `<mj-resource-permissions>` from mounting with an empty ID and stages grants in memory (`StagedViewPermissionGrant` → `ApplyStagedGrants()`).
   - **Post-Save Transactional Persistence**: Pending edits inside `<mj-resource-permissions>` execute via `ViewSaveEvent.PersistSharingChanges()` strictly **after** cancelable `BeforeViewSave` passes and `view.Save()` succeeds — preventing orphan permission grants when a save is vetoed or fails.
   - **Automatic `IsShared` Sync & UI Role Shortcut**: Whenever at least one `Approved` permission grant exists, the panel automatically synchronizes `IsShared = true` so database RLS permits recipient reads, and provides a one-click **Share with UI Role** shortcut.
2. **Entity & Row-Level Security**: The recipient must hold `CanRead` on the view's target entity, and `RunView` applies the target entity's RLS `WhereClause`.
3. **Field-Level Security**: `ViewerQueryPlanner`, `FilterPillAdapter`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, and `ChartSeriesEngine` enforce `GetDeniedReadFields(user)` for the viewer, never the view author.

### Share Notifications & User View Categories

- **In-App Share Notifications (`MJ: User Notifications`)**: Granting a `'User Views'` share via `MJ: Resource Permissions` dispatches automatically through the unified `CreateShareNotification` pipeline (`MJResourcePermissionEntityExtended` + `@memberjunction/notifications` `shareNotificationHandler`), creating an in-app `MJ: User Notifications` record (`type: 'user-view'`, `viewId`) that links recipients directly to `/resource/view/:viewId`.
- **User View Categories**: `<mj-view-selector>` groups saved views under `MJ: User View Categories`, and the Unified View Studio (`<mj-view-config-panel>`) lets authors assign or clear `CategoryID`.
- **Home Pinning & Dashboards**: Pinning any Explorer page or view to Home is handled globally from the user avatar menu (`PinUserViewToHome` / `HomeAppPinService`), while embedding a saved User View as a `'View'` dashboard part lives inside Dashboard editing (`AddUserViewToDashboard`).

![Unified View Studio with Sharing tab, granular Resource Permissions, Share with UI Role, and User View Category selector](images/user-views/sharing-and-categories.png)

---

## 7. First-Class Cross-Stack `ComponentSpec` (TSX / JSX) Platform

```mermaid
flowchart LR
    VC["@memberjunction/viewing-core\n(Pure TS · L0 Runtime)"]
    IC["@memberjunction/interactive-component-types\n(SimpleViewingUtilities · ComponentViewDataRequirement)"]
    RL["@memberjunction/react-linter\n(.d.ts Synthesis · TS Utility & TSX Checks)"]
    RR["@memberjunction/react-runtime\n(Babel TSX/TS Compiler · CreateViewingUtilities)"]
    NR["@memberjunction/ng-react\n(BridgeDataProvider · ComponentAccessPolicy · ComponentFrameHost)"]
    MC["MJ: Components (ComponentSpecs)\nAuthored by Developers · App Teams · Integrations · Any AI Agent\nUserViewViewer · EntityDataGrid · FilterPillBar · RecordCardGrid · KanbanBoard · PivotMatrix"]

    VC --> RR
    IC --> RL
    IC --> RR
    RL --> RR
    RR --> NR
    NR --> MC
```

### L0 Core (`@memberjunction/viewing-core`) & Reusable `MJ: Components` (`ComponentSpec` TSX / JSX)

`ComponentSpec` TSX/JSX components are a **general-purpose MJ platform capability** available to human developers, BizApp teams, custom integrations, and any AI agent (with Skip as one example consumer). All of them share the exact same L0 runtime (`@memberjunction/viewing-core`) and shipped `MJ: Components` catalog:

- **Pure-TS Utility Parts (`language: 'ts'`, `type: 'utility'`)**: `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime` (`ComponentCompiler`), and `@memberjunction/react-linter` (`TypeCheckTsxComponentSpec`, `GenerateComponentSpecDeclarations`) compile and type-check non-UI TypeScript utility modules under `strict: true` and `erasableSyntaxOnly: true`. Utilities export typed `MJUtil_<Name>` ambient namespaces directly to dependent TSX components without React wrapper overhead.
- **Shipped Viewing `MJ: Components` (`metadata/components/.components.json`)**:
  - **UI Components (`tsx`)**: `UserViewViewer`, `EntityDataGrid` (strict TSX), `FilterPillBar`, `RecordCardGrid`, `KanbanBoard`, and `PivotMatrix` — ready for any developer, app team, or AI agent to compose inside dashboards, Docs/Sheets/Slides embeds, and interactive artifacts.
  - **Pure-TS Utilities (`ts`)**: `ViewingQueryHelpers` and `ViewingFilterHelpers`.
- **Full Props, Methods, Events & TSX Composition Recipes**: See **[`VIEWING_COMPONENTS_API_GUIDE.md`](VIEWING_COMPONENTS_API_GUIDE.md#4-authoring-first-class-componentspec-tsx--jsx-components)** for working multi-view TSX examples, cross-filtering, synchronized record selection, and drill-down wiring.

### Default-Deny `dataRequirements.views` Allowlist & Host-Side FLS Enforcement

Inside `<mj-react-component>` (`[SandboxMode]="'in-realm'"` or `'iframe-opaque'` via `ComponentFrameHost`), `utilities.views` enforces fail-closed security on every call:

- **Default-Deny Allowlist (`ComponentAccessPolicy`)**: A `ComponentSpec` can only invoke `utilities.views.GetView`, `ListViewsForEntity`, or `ExecuteView` for entities or view IDs/names explicitly declared in `spec.dataRequirements.views` (`ComponentViewDataRequirement`). Undeclared entity or view requests are rejected on the host.
- **Host-Side FLS Scrubbing (`BridgeDataProvider`)**: Before any entity metadata, view DTO, or `RunView` row crosses into the React runtime (or across `MessagePort` in `iframe-opaque` mode), the host strips `entityInfo.GetDeniedReadFields(user)` from `EntityMetadata`, `Columns`, `FilterState`, `WhereClause`, and row payloads, and deserializes simple-mode date strings consistently into `Date` instances.
- **Navigation Callback**: `callbacks.OpenUserView(options: OpenUserViewOptions)` emits `MJReactComponent.OpenUserView` on the Angular host so any `ComponentSpec` component can open full `UserViewResource` tabs cleanly in Explorer.

---

## 8. AI Agent Integration (`Query Builder`, Shared SQL Viewer & Live Explorer Tools)

### Query Builder User View Actions & Inline `Data` Artifacts

`@memberjunction/core-actions` provides four strongly-typed server-side actions under `src/custom/views/` (registered in [`metadata/actions/.user-views-actions.json`](../metadata/actions/.user-views-actions.json) and wired to the **Query Builder** agent and **Query Strategist** sub-agent in [`metadata/agents/.query-builder-agent.json`](../metadata/agents/.query-builder-agent.json)):

| Action | Purpose | Key Outputs |
|---|---|---|
| `Create User View` | Create a validated `MJ: User Views` record for a single entity across all 10 ViewTypes with optional strongly-typed `ViewTypeConfigJson` | `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl`, `DirectViewUrl`, `OpenResourceCommand` (or `DraftViewSpec`) |
| `Update User View` | Update an owned `MJ: User Views` record (partial updates & shallow-merged `ViewTypeConfigJson` supported) | Same outputs as `Create User View` |
| `List User Views` | Discover existing personal and shared views for an entity | FLS-scrubbed `Views` array with deep links, `TotalCount` |
| `Get View Type Schema` | Inspect exact `VIEW_TYPE_CONFIG_SCHEMAS` property schemas for 1 or all 10 ViewTypes plus FLS-safe entity `RecommendedDefaults` | `ViewTypeNames`, `Schemas`, `RecommendedDefaults` |

**Mandatory Security & Validation Pipeline (`BaseUserViewAction`)**:
1. Requires an authenticated `ContextUser` and threads `params.Provider` when present.
2. Enforces `MJ: User Views` `CanCreate`/`CanUpdate`/`CanRead`, target entity `CanRead`, and `UI: Own Rows by UserID` ownership (`UUIDsEqual(view.UserID, ContextUser.ID)`).
3. Restricts raw `CustomWhereClause` and SQL `WhereClause` overrides to `Owner`-type users (`Query Builder` defaults to structured `FilterStateJson` or `SmartFilterPrompt`).
4. Validates `ViewTypeConfigJson` and `DisplayStateJson.viewTypeConfigs` strictly against `VIEW_TYPE_CONFIG_SCHEMAS` via `ValidateTypedViewConfig()` (enforcing enums, numeric bounds, and entity field existence across all 10 ViewTypes) AND blocks/scrubs `GetDeniedReadFields(ContextUser)` + active agent policy `deniedFieldPatterns` across `Columns`, `SortBy`, `FilterStateJson`, `ViewTypeConfigJson`, `DisplayStateJson`, and `WhereClause`.
5. Executes a mandatory dry-run `RunView` (`MaxRows: 1`) against the compiled filter, sort, and alternate base view before persisting (`ResultCode: 'INVALID_FILTER'` on failure).
6. Under read-only agent policies (`ToolPolicy: 'read-only'`), refuses `.Save()` with `ResultCode: 'POLICY_DENIED'` and emits a sanitized `DraftViewSpec` so the user or UI can preview or save manually.

Query Builder pairs these actions with standard **`Data`** artifacts carrying:

```json
{
  "source": "view",
  "userViewId": "<ViewID>",
  "userViewEntityName": "<EntityName>",
  "userViewExtraFilter": "<optional additive SQL filter>"
}
```

`DataArtifactViewerComponent` renders live views inline via `<mj-entity-viewer [ExtraFilter]="InlineViewExtraFilter">` — applying `userViewExtraFilter` additively without mutating the saved `MJ: User Views` record — alongside a **Refresh** control and an **"Open in Data Explorer"** button (no new artifact type required).

![Query Builder creating a saved MJ: User View and rendering the live view inline inside DataArtifactViewerComponent in Chat](images/user-views/query-builder-view-artifact.png)

### Shared SQL Viewer (`<mj-query-sql-viewer>`) with `{{query:"..."}}` Composition Links

For composite SQL queries containing `{{query:"..."}}` references (including category paths and parameterized calls such as `Name(Term=a)`), the shared `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) highlights and hyperlinks every composition token uniformly across **Query Browser**, **Query Form**, **Query Info Panels**, and **Data / Query Artifacts**:

- Clicking any `{{query:"..."}}` token resolves the referenced `MJ: Queries` record via `QueryEngine` (`ResolveQueryByCompositionPath`), opens an inline nested breadcrumb inspection drawer so users can drill through multi-level query chains in place, and offers a one-click action to open the full `MJ: Queries` record.

### Live Data Explorer Agent Context & Client Tools

`DataExplorerDashboardComponent` and `UserViewResource` publish live selection, entity, active view, and pagination state through `NavigationService.SetAgentContext` and register client tools (`BuildDataExplorerAgentTools`) covering entity navigation, view switching, filter updates, record selection, opening records, sorting, pagination (`NextPage`, `PreviousPage`, `GoToPage`, `SetPageSize`), export, and live spreadsheet extraction.

---

## 9. Performance Architecture (`WireFormat: 'columnar'` & `AfterKey`)

`ViewerQueryPlanner` (`@memberjunction/viewing-core`, wrapped by `PlanEntityViewerQuery` in `@memberjunction/ng-entity-viewer`) optimizes every viewer fetch across four axes:

```mermaid
flowchart LR
    IN["Viewer State\nEntityInfo + ViewEntity + ActiveRenderer\nSortState + Page + EndKey + LastCountFingerprint"] --> PLAN["ViewerQueryPlanner.Plan"]
    PLAN --> F["1. Field Narrowing\nIViewRenderer.GetRequiredFields\n+ ComputeFieldsList - DeniedReadFields"]
    PLAN --> W["2. Columnar Wire\nWireFormat: 'columnar'\n(schema once + tuple rows)"]
    PLAN --> K{"3. Pagination Strategy\nSingle PK & PK-only OrderBy & AfterKey?"}
    K -->|Yes| SEEK["AfterKey Keyset Seek\nO(log N) stable paging"]
    K -->|No| OFF["StartRow OFFSET Fallback\n(composite PK / non-PK sort / page jump)"]
    PLAN --> C{"4. Count Memoization\nCountFingerprint unchanged?"}
    C -->|Yes| SKIP["SkipTotalRowCount: true"]
    C -->|No| COUNT["Count data on page load"]
```

1. **Columnar Wire Format (`WireFormat: 'columnar'`)**: Eliminates repeated field-name keys per row over GraphQL for large result pages.
2. **Renderer-Scoped Field Narrowing (`IViewRenderer.GetRequiredFields`)**: Requests only the fields needed by the active view renderer (for example, Grid visible columns, Kanban group/title/subtitle fields, or Chart dimension/metric fields) plus primary-key fields (`ComputeFieldsList`), excluding FLS-denied fields.
3. **Keyset Pagination Promotion (`AfterKey`)**: Sequential forward paging promotes automatically to `AfterKey` when `EntityInfo` has a single-column primary key (`IsKeysetPaginationOrderableType`), `OrderBy` is empty or sorts solely by that PK column, and the previous page's tail `CompositeKey` is known; otherwise it falls back cleanly to `StartRow`.
4. **Count-Fingerprint Memoization**: Computes a deterministic `CountFingerprint` over `(EntityName, AlternateBaseView, ViewID, Filter, UserSearchString)`. Sequential page turns with an unchanged fingerprint set `SkipTotalRowCount: true`, avoiding redundant `count_only` database round trips.

---

## Visual Verification & Screenshot Capture

Target screenshot assets and capture instructions live in [`guides/images/user-views/README.md`](images/user-views/README.md), driven by the Playwright high-DPI (`deviceScaleFactor: 2`) capture script [`scripts/capture-user-views-screenshots.mjs`](../scripts/capture-user-views-screenshots.mjs):

```bash
node scripts/capture-user-views-screenshots.mjs --url http://localhost:4201 --storage-state /path/to/auth-state.json
```

---

## Related Guides & Package References

- [Data Explorer Guide](DATA_EXPLORER_GUIDE.md) — Operational UX and visual tour of Data Explorer
- [Viewing Components API Guide](VIEWING_COMPONENTS_API_GUIDE.md) — `ViewTypeConfigJson` and `EntityViewerComponent.SelectViewTypeByName`
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — Persisting active view IDs and filters in Explorer URLs
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — How column projections and filters respect caller FLS
- [`packages/Angular/Generic/entity-viewer/README.md`](../packages/Angular/Generic/entity-viewer/README.md) — Generic entity viewer and view-workspace components
- [`packages/Angular/Explorer/explorer-core/README.md`](../packages/Angular/Explorer/explorer-core/README.md) — Explorer resource wrappers for views
