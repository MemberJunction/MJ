# User Views & Data Explorer Architecture Guide

> **Looking for the Data Explorer Command Studio app guide (`Data`, `Views`, `Queries`, `Lists`, persistent left rail, Views Library, SQL composition browser, and Lists hub)?** Start with **[`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md)**, then return here for the deep-dive viewing stack internals.

**Read this when building on MemberJunction User Views, Data Explorer, `@memberjunction/viewing-core`, pluggable view types, FLS-safe Just Ask / Smart Filters, or cross-stack `ComponentSpec` viewing widgets.** This guide covers the full viewing stack end to end — from database persistence and field-level security up through the framework-agnostic L0 runtime, Angular Explorer workspace, pure-TS/TSX interactive components for Skip, and AI agent tools.

> **Companion guides:** [`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md) (4-tab Data Explorer Command Studio & Unified Lists Hub), [`HOME_APP_AND_DASHBOARDS_GUIDE.md`](HOME_APP_AND_DASHBOARDS_GUIDE.md) (embedding saved `MJ: User Views` and `MJ: Queries` on Home, Card Grid, and Golden Layout metadata dashboards with cross-filtering wires), [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) (entity alternate SQL views), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md) (role-based field permissions), [`FILTER_BUILDER_AND_EVALUATION.md`](FILTER_BUILDER_AND_EVALUATION.md) (`CompositeFilterDescriptor`), [`KEYSET_PAGINATION_GUIDE.md`](KEYSET_PAGINATION_GUIDE.md) (`AfterKey` pagination), [`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md) (`PermissionEngine` & `MJ: Resource Permissions`), and [`packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md).

---

## Architecture Overview

MemberJunction separates pure viewing state, query planning, filtering, editing, and projection math from UI framework bindings so Angular Explorer surfaces, Skip / `ComponentSpec` TSX widgets, and AI agents all share one consistent, security-enforced substrate:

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

    subgraph AgentUI["Cross-Stack ComponentSpec & React Bridge (Skip)"]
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

![Data Explorer workspace with decluttered toolbar, Just Ask AI bar, accessible split-pane navigation rail, density controls, and spreadsheet grid](images/user-views/workspace-grid.png)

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
- **Full View-Mutation Capabilities & Contextual Refinement**: Every request passes live contextual view state (`CurrentColumns`, `CurrentOrderBy`, `CurrentViewType`, `CurrentWhereClause`, and `CurrentSmartFilterPrompt`) to `PreviewSmartFilter`. Users can iteratively refine **filters** (`WhereClause`, `ClearFilter`, `SmartFilterPrompt`), **sorting** (`OrderBy`, e.g. *"sorted by newest"*), **columns** (`Columns`, `AddColumns`, `RemoveColumns`, e.g. *"add Description and hide ID"*), and **view presentation / grouping** (`ViewTypeName`, `GroupByField`, e.g. *"group as a kanban by Status"* or *"pie chart by Type"*). All returned columns, sort fields, view types, and group-by fields are validated deterministically on the server (`ValidateJustAskViewMutationResult`) against the user's FLS-readable fields before returning.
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
    UVS-->>RES: FLS-scrubbed prompt output (WhereClause, OrderBy, Columns, ViewTypeName, GroupByField)
    RES->>GATE: ValidateJustAskViewMutationResult + assertClientClauseUsesEntityBaseViews + ScanSQLForScreening + FieldSecuritySQLGate
    GATE-->>RES: Validated & registered in SmartFilterPreviewRegistry (15-min TTL)
    RES-->>UI: { Success, WhereClause, SmartFilterPrompt, ClearFilter, OrderBy, Columns, AddColumns, RemoveColumns, ViewTypeName, GroupByField, UserExplanation }
```

- **Server Gate & Verified Preview Registry**: Enabled when `configInfo.viewingSystem.enableSmartFilters === true` and enforces `SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH` (`4096` characters), `@RefuseScopeLimitedPrincipals()`, API key scopes (`view:run` on the target entity and `prompt:execute`), entity `CanRead`, and `IsUsable` verification for any requested `AlternateBaseView`. Every approved SQL preview is recorded in `SmartFilterPreviewRegistry` (15-minute TTL) keyed by `(UserID, EntityID, AlternateBaseView, Prompt, WhereClause)` so saving a freshly previewed Just Ask view skips redundant LLM calls while preventing non-Owner callers from smuggling arbitrary SQL into `SmartFilterWhereClause`.
- **Fail-Closed SQL Screening**: Any generated `WhereClause` must pass `assertClientClauseUsesEntityBaseViews` (`LeaveUnparseableToProvider: false`), `ScanSQLForScreening` (blocking comments, DML/DDL keywords, semicolons, and `xp_` procedures), and `FieldSecuritySQLGate.FindViolation` before returning to the client.

### Visual Filter Pill Bar & Structured Filter Builder (`FilterPillAdapter`, `<mj-filter-pill-bar>`, `<mj-filter-builder-dialog>`)

Structured `CompositeFilterDescriptor` trees (`FilterState`) — including nested `AND`/`OR` groups, relative date operators, related-entity quantifiers (`any`/`none`), and `MJ: Lists` membership filters — are converted by `FilterPillAdapter.ToPills` (`@memberjunction/viewing-core`) into interactive chips inside `<mj-filter-pill-bar>` beneath the Just Ask bar:

- **FLS Pill Suppression**: Fields present in `entityInfo.GetDeniedReadFields(user)` are omitted from pill labels and descriptions so restricted metadata never leaks into the toolbar.
- **Draft State Lifecycle (`WorkspaceDraftState`)**: Removing a pill (`FilterPillAdapter.RemovePill`) or editing rules in `<mj-filter-builder-dialog>` (opened from View Studio **Filters** or by clicking a structured pill) updates the workspace's draft filter. For owned personal views with Auto-save enabled, edits persist automatically; otherwise an authorized user (`UserCanEdit`) clicks **Save**, **Save as New**, or **Discard**.

![Just Ask AI view modification bar with per-entity Prompt History popover, applied AI pill, and Alternate Base View switcher](images/user-views/filter-pills-and-ai.png)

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
| **Grid** | `GridViewType` | `<mj-entity-data-grid>` (AG Grid) | Always available; inline/bulk FLS editing and aggregates |
| **Cards** | `CardsViewType` | `<mj-entity-cards>` + `CardTemplateEngine` | Always available; responsive metadata-driven record cards |
| **Timeline** | `TimelineViewType` | `@memberjunction/ng-timeline` | Entity has at least one date/datetime field |
| **Map** | `MapViewType` | `<mj-entity-map>` | Entity has `SupportsGeoCoding` or coordinate fields |
| **Calendar** | `CalendarViewType` | `CalendarPlacement` | Entity has a date/datetime field |
| **Cluster** | `ClusterViewType` | `@memberjunction/ng-clustering` | Entity has active vectorized `MJ: Entity Documents` |
| **Tag Cloud** | `TagCloudViewType` | Tag/text frequency aggregation | Entity has taggable/text dimensions |
| **Kanban** | `KanbanViewType` | `KanbanGroupingEngine` + `@memberjunction/ng-kanban` | Smart default grouping via `ResolveSmartViewDefaults` + searchable `<mj-dropdown [Filterable]="true">` prop sheet; card moves persist via FLS-checked `SaveInlineCellEdit` with automatic rollback on denial |
| **Chart** | `ChartViewType` | `ChartSeriesEngine` + `@memberjunction/ng-charts` | Searchable `<mj-dropdown [Filterable]="true">` prop sheet, `ResolveSmartViewDefaults`, bar/line/area/pie/donut/scatter using `--mj-viz-*` tokens, Pie/Donut Top-N + `"Other"` rollup, tight right/bottom legend, full-height fill (`[Height]="'fill'"`), and color-matched multi-tab `<mj-entity-data-grid>` drill-down inside a vertical `<mj-split-pane>` |
| **Pivot** | `PivotViewType` | `PivotAggregatorEngine` | Searchable `<mj-dropdown [Filterable]="true">` prop sheet, smart default row/column/measure ranking, two-dimensional cross-tabulation with subtotals/grand totals, FLS field omission notices, and multi-tab `<mj-entity-data-grid>` drill-down inside a vertical `<mj-split-pane>` |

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

![Pluggable ViewType switcher and live Kanban board renderer grouped by smart default field](images/user-views/pluggable-view-types.png)

![Pluggable Chart ViewType renderer using semantic visualization tokens, Top-N rollup, and interactive drill-down](images/user-views/chart-view-type.png)

![Pluggable Pivot ViewType renderer displaying two-dimensional cross-tabulation and drill-down grid](images/user-views/pivot-view-type.png)

### Per-View-Type Persistence & Authoring Custom ViewTypes

- **Persistence**: `UserView.ViewTypeID` stores the active view type, while `UserView.DisplayState.viewTypeConfigs` (`Array<{ viewTypeId: string; config: Record<string, unknown> }>`) preserves each view type's configuration independently when users switch modes.
- **Creating a Custom Angular ViewType**:
  1. Implement `IViewRenderer<TConfig>` on your renderer component (optionally returning `GetRequiredFields(entity, config)` so `ViewerQueryPlanner` narrows the wire `Fields` list, and reading `SavedViewID` if you offer saved-view actions).
  2. Optionally implement `IViewPropSheet<TConfig>` for configuration controls using searchable `<mj-dropdown [Filterable]="true">` pickers.
  3. Extend `BaseViewTypeDescriptor` with `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')` (and call its tree-shaking loader during module startup, matching `LoadViewTypeDescriptors()`).
  4. Add the matching `MJ: View Types` record in `metadata/view-types/.view-types.json` and sync with `mj sync push`.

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

## 7. Cross-Stack Architecture (`L0` → `Angular` → `MJ: Components` for Skip)

```mermaid
flowchart LR
    VC["@memberjunction/viewing-core\n(Pure TS · L0 Runtime)"]
    IC["@memberjunction/interactive-component-types\n(SimpleViewingUtilities · ComponentViewDataRequirement)"]
    RL["@memberjunction/react-linter\n(.d.ts Synthesis · TS Utility & TSX Checks)"]
    RR["@memberjunction/react-runtime\n(Babel TSX/TS Compiler · CreateViewingUtilities)"]
    NR["@memberjunction/ng-react\n(BridgeDataProvider · ComponentAccessPolicy · ComponentFrameHost)"]
    MC["MJ: Components (metadata/components/)\nUserViewViewer · EntityDataGrid · FilterPillBar\nRecordCardGrid · KanbanBoard · PivotMatrix\nViewingQueryHelpers · ViewingFilterHelpers"]

    VC --> RR
    IC --> RL
    IC --> RR
    RL --> RR
    RR --> NR
    NR --> MC
```

### L0 Core (`@memberjunction/viewing-core`) & Reusable `MJ: Components` for Skip / `ComponentSpec`

Dynamically generated TSX/JSX `ComponentSpec` artifacts authored by **Skip** (or custom apps) and Angular Explorer surfaces share the same L0 runtime (`@memberjunction/viewing-core`) and shipped `MJ: Components` catalog:

- **Pure-TS Utility Parts (`language: 'ts'`, `type: 'utility'`)**: `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime` (`ComponentCompiler`), and `@memberjunction/react-linter` (`TypeCheckTsxComponentSpec`, `GenerateComponentSpecDeclarations`) compile and type-check non-UI TypeScript utility modules under `strict: true` and `erasableSyntaxOnly: true`. Utilities export typed `MJUtil_<Name>` ambient namespaces directly to dependent TSX components without React wrapper overhead.
- **Shipped Viewing `MJ: Components` (`metadata/components/.components.json`)**:
  - **UI Components (`tsx`)**: `UserViewViewer`, `EntityDataGrid` (strict TSX), `FilterPillBar`, `RecordCardGrid`, `KanbanBoard`, and `PivotMatrix` — ready for Skip to compose inside generated dashboards and interactive artifacts.
  - **Pure-TS Utilities (`ts`)**: `ViewingQueryHelpers` and `ViewingFilterHelpers`.

### Default-Deny `dataRequirements.views` Allowlist & Host-Side FLS Enforcement

Inside `<mj-react-component>` (`[SandboxMode]="'in-realm'"` or `'iframe-opaque'` via `ComponentFrameHost`), `utilities.views` enforces fail-closed security on every call:

- **Default-Deny Allowlist (`ComponentAccessPolicy`)**: A `ComponentSpec` can only invoke `utilities.views.GetView`, `ListViewsForEntity`, or `ExecuteView` for entities or view IDs/names explicitly declared in `spec.dataRequirements.views` (`ComponentViewDataRequirement`). Undeclared entity or view requests are rejected on the host.
- **Host-Side FLS Scrubbing (`BridgeDataProvider`)**: Before any entity metadata, view DTO, or `RunView` row crosses into the React runtime (or across `MessagePort` in `iframe-opaque` mode), the host strips `entityInfo.GetDeniedReadFields(user)` from `EntityMetadata`, `Columns`, `FilterState`, `WhereClause`, and row payloads, and deserializes simple-mode date strings consistently into `Date` instances.
- **Navigation Callback**: `callbacks.OpenUserView(options: OpenUserViewOptions)` emits `MJReactComponent.OpenUserView` on the Angular host so generated Skip / `ComponentSpec` artifacts can open full `UserViewResource` tabs cleanly in Explorer.

---

## 8. AI Agent Integration (`Query Builder`, Shared SQL Viewer & Live Explorer Tools)

### Query Builder User View Actions & Inline `Data` Artifacts

`@memberjunction/core-actions` provides three server-side actions under `src/custom/views/` (registered in [`metadata/actions/.user-views-actions.json`](../metadata/actions/.user-views-actions.json) and wired to the **Query Builder** agent in [`metadata/agents/.query-builder-agent.json`](../metadata/agents/.query-builder-agent.json)):

| Action | Purpose | Key Outputs |
|---|---|---|
| `Create User View` | Create a validated `MJ: User Views` record for a single entity | `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl`, `DirectViewUrl`, `OpenResourceCommand` (or `DraftViewSpec`) |
| `Update User View` | Update an owned `MJ: User Views` record (partial updates supported) | Same outputs as `Create User View` |
| `List User Views` | Discover existing personal and shared views for an entity | FLS-scrubbed `Views` array with deep links, `TotalCount` |

**Mandatory Security & Validation Pipeline (`BaseUserViewAction`)**:
1. Requires an authenticated `ContextUser` and threads `params.Provider` when present.
2. Enforces `MJ: User Views` `CanCreate`/`CanUpdate`/`CanRead`, target entity `CanRead`, and `UI: Own Rows by UserID` ownership (`UUIDsEqual(view.UserID, ContextUser.ID)`).
3. Restricts raw `CustomWhereClause` and SQL `WhereClause` overrides to `Owner`-type users (`Query Builder` defaults to structured `FilterStateJson` or `SmartFilterPrompt`).
4. Blocks/scrubs `GetDeniedReadFields(ContextUser)` (including active agent policy `deniedFieldPatterns`) across `Columns`, `SortBy`, `FilterStateJson`, `DisplayStateJson`, and `WhereClause`.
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
