# User Views & Data Explorer Architecture Guide

**Read this when building on MemberJunction User Views, Data Explorer, `@memberjunction/viewing-core`, pluggable view types, FLS-safe Smart Filters, or cross-stack `ComponentSpec` viewing widgets.** This guide covers the full viewing stack end to end — from database persistence and field-level security up through the framework-agnostic L0 runtime, Angular Explorer workspace, pure-TS/TSX interactive components, and AI agent tools.

> **Companion guides:** [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) (entity alternate SQL views), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md) (role-based field permissions), [`FILTER_BUILDER_AND_EVALUATION.md`](FILTER_BUILDER_AND_EVALUATION.md) (`CompositeFilterDescriptor`), [`KEYSET_PAGINATION_GUIDE.md`](KEYSET_PAGINATION_GUIDE.md) (`AfterKey` pagination), [`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md) (`PermissionEngine` & `MJ: Resource Permissions`), and [`packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md).

---

## Architecture Overview

MemberJunction separates pure viewing state, query planning, filtering, editing, and projection math from UI framework bindings so Angular Explorer surfaces, TSX `ComponentSpec` widgets, and AI agents all share one consistent, security-enforced substrate:

```mermaid
flowchart TB
    subgraph Server["Server & Metadata Layer"]
        DB[("MJ: User Views · MJ: View Types\nMJ: User View Categories\nMJ: Resource Permissions")]
        UVS["MJUserViewEntityServer\n(FLS-filtered Smart Filter prompts)"]
        SFP["SmartFilterPreviewResolver\n(PreviewSmartFilter GraphQL query)"]
        ACT["@memberjunction/core-actions\nCreate / Update / List User Views"]
    end

    subgraph L0["L0 Runtime (@memberjunction/viewing-core)"]
        QP["ViewerQueryPlanner\n(Columnar, Fields, AfterKey, CountFingerprint)"]
        FPA["FilterPillAdapter\n& WorkspaceDraftState"]
        GES["GridEditSessionCore\n(FLS/RLS Eligibility & Concurrency)"]
        VTR["ViewTypeRegistryCore\n& Multi-View Projections"]
    end

    subgraph Angular["Angular UI Layer"]
        EV["@memberjunction/ng-entity-viewer\nEntityViewer · EntityDataGrid · ViewWorkspace\nFilterPillBar · AiFilterBar · ViewSharingPanel"]
        DRW["@memberjunction/ng-base-forms\nRichRecordInspectorDrawerComponent\n(BaseRecordDrawerDriver)"]
        EXP["DataExplorerDashboardComponent\n& UserViewResource (/resource/view/:viewId)"]
    end

    subgraph AgentUI["Cross-Stack ComponentSpec & React Bridge"]
        RT["@memberjunction/react-runtime\nutilities.views + Pure-TS Utilities"]
        BR["@memberjunction/ng-react\nBridgeDataProvider & ComponentAccessPolicy"]
        CS["ComponentSpecs\nUserViewViewer · EntityDataGrid\nKanbanBoard · PivotMatrix · RecordCardGrid"]
    end

    DB --> UVS
    DB --> ACT
    UVS --> SFP
    L0 --> EV
    L0 --> RT
    EV --> EXP
    DRW --> EV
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
| **Interactivity** | Inline spreadsheet editing, bulk edits, record inspector drawer, Kanban/Chart/Pivot/Timeline/Map/Calendar switching | Read-only analytical grids, dashboard cards, and parameterized report feeds |
| **Sharing & Governance** | Owner RLS (`UI: Own Rows by UserID`), `IsShared`, and granular `MJ: Resource Permissions` | Query role permissions (`MJ: Query Roles`) |
| **Deep Links** | `/app/data-explorer?entity=...&viewId=...` and `/resource/view/:viewId` | `/resource/query/:queryId` |

### `ViewWorkspaceComponent` Parity (`Data Explorer` ↔ `UserViewResource`)

Both the **Data Explorer** application (`DataExplorerDashboardComponent` in `@memberjunction/ng-dashboards`) and standalone **User View tabs** (`UserViewResource` / `mj-userview-resource` in `@memberjunction/ng-explorer-core`) host the exact same `<mj-view-workspace>` composite component from `@memberjunction/ng-entity-viewer`:

- **Accessible Two-Pane Resizing (`<mj-split-pane>`)**: Both Data Explorer navigation and the workspace record inspector drawer use `<mj-split-pane>` from `@memberjunction/ng-ui-components`, enforcing WAI-ARIA `role="separator"` semantics (`aria-orientation`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, `aria-label`) with keyboard resizing (`Arrow` ±16px, `Shift+Arrow` ±48px, `Home`/`End`, `Enter`/`Space` collapse toggle, double-click reset to `DefaultSize`).
- **Zero-Browser-Storage Preference Persistence**: Workspace widths, collapse flags, and grid density (`compact` / `comfortable` / `spacious`) persist exclusively via `UserInfoEngine.Instance` (`MJ: User Settings`) under key `mj.dataExplorer.layout.v1` using `ReadDataExplorerLayoutPrefs` and `WriteDataExplorerLayoutPrefsDebounced` (or `ReadUserJsonSetting` / `WriteUserJsonSettingDebounced` from `@memberjunction/ng-shared`), never `localStorage` or `sessionStorage`.
- **Deep-Link Query-Param Round-Tripping**: Data Explorer synchronizes `entity`, `viewId`, `filter`, `abv` (alternate base view), and `record` query parameters in the URL via `BuildDeepLinkFromQueryParams` and `BuildQueryParamsFromExplorerState`, enabling browser back/forward navigation and shareable links. Consolidated Explorer application routes forward transparently through `MOVED_NAV_ITEMS` while preserving query parameters and fragments.
- **Agent Awareness**: Both `DataExplorerDashboardComponent` and `UserViewResource` publish live state via `NavigationService.SetAgentContext` and expose interactive tools via `SetAgentClientTools`.

![Data Explorer workspace with accessible split-pane navigation rail, density controls, and spreadsheet grid](images/user-views/workspace-grid.png)

![Direct UserViewResource tab with Pin to Home, Add to Dashboard, Save as List, and active filter pills](images/user-views/user-view-resource.png)

---

## 2. Spreadsheet-Grade Grid & FLS/RLS Inline Editing

`<mj-entity-data-grid>` wraps AG Grid with full MemberJunction metadata integration, cancelable `Before*`/`After*` events, and server-verified inline and bulk editing.

### Navigation, Menus & Aggregation

- **Keyboard Navigation**: Arrow keys move cell focus, `Enter` or `F2` enters edit mode on eligible cells, `Tab` advances across editable columns, and `Escape` cancels an active cell edit cleanly.
- **Context Menu (`<mj-grid-context-menu>`)**: Right-clicking a cell or column header opens a WAI-ARIA `menu` (`ArrowDown` / `ArrowUp` / `Escape`) offering cell quick-filter, exclude value, copy, FLS-gated inline edit, open record, column sort, pin left/right/unpin, auto-size, and hide column.
- **Foreign Key Cell Editor (`<mj-grid-fk-cell-editor>`)**: Provider-scoped `RunView` lookup dropdown (`MaxRows: 20`) supporting live filtering, keyboard selection (`ArrowDown` / `ArrowUp` / `Enter` / `Escape`), and nullable field clearing.
- **Aggregate Footers (`<mj-aggregate-panel>`)**: Computes summary cards and column totals via `ViewerQueryPlanner.BuildAggregateParams`, honoring active filter pills and ephemeral AI Smart Filter previews.

### `GridEditSessionCore` & Bulk Editing (`TransactionGroup`)

Cell editability is evaluated once per `(EntityInfo, UserInfo)` session by `GridEditSessionCore` (`@memberjunction/viewing-core`):

1. **Eligibility Precomputation (`BuildEntityFieldEditEligibilityCache`)**: Combines `EntityInfo` flags (`AllowUpdateAPI`, `ReadOnly`, primary key, encrypted, virtual, and auto-increment columns), entity-level `UserCanUpdate`, and role-based `entityInfo.GetDeniedReadFields(user)` / `entityInfo.GetDeniedUpdateFields(user)`.
2. **Inline Cell Saves (`SaveInlineCellEdit`)**: Hydrates a fresh `BaseEntity` via `LoadFromData` / `InnerLoad`, validates field eligibility, sets the value via `GetFieldByName`, and persists via `Save()`, surfacing optimistic concurrency conflicts (`ConcurrencyConflict`) with one-click row reload recovery.
3. **Bulk Action Bar & Atomic Bulk Edits (`<mj-grid-bulk-action-bar>`, `<mj-grid-bulk-edit-dialog>`)**: Selecting multiple rows displays a floating bulk action bar. `ExecuteBulkFieldEdit` commits updates atomically through `CreateTransactionGroup()` in chunks of at most `MAX_BULK_EDIT_RECORDS` (`100`) records per transaction group.

---

## 3. Filter Pill Bar, AI Smart Filter Preview & Alternate Base Views

### Visual Filter Pill Bar (`FilterPillAdapter` & `<mj-filter-pill-bar>`)

Structured `CompositeFilterDescriptor` trees (`FilterState`) — including nested `AND`/`OR` groups, relative date operators, related-entity quantifiers (`any`/`none`), and `MJ: Lists` membership filters — are converted by `FilterPillAdapter.ToPills` (`@memberjunction/viewing-core`) into interactive chips inside `<mj-filter-pill-bar>`:

- **FLS Pill Suppression**: Fields present in `entityInfo.GetDeniedReadFields(user)` are omitted from pill labels and descriptions so restricted metadata never leaks into the toolbar.
- **Draft State Lifecycle (`WorkspaceDraftState`)**: Removing a pill (`FilterPillAdapter.RemovePill`) or editing rules in `<mj-filter-builder-dialog>` updates the workspace's draft filter without mutating the saved view until an authorized user (`UserCanEdit`) clicks **Save** or **Save as New** (or **Discard** to revert).

![Filter Pill Bar showing removable structured filter chip, AI Smart Filter bar, and Alternate Base View switcher](images/user-views/filter-pills-and-ai.png)

![Structured Filter Builder Dialog editing AND/OR conditions and live filter expressions](images/user-views/filter-builder-dialog.png)

### FLS-Safe "Just Ask" View AI Bar & Prompt History

`<mj-ai-filter-bar>` ("Just Ask — filter, sort, columns, or view type...") lets any authorized reader query and reshape an entity view in natural language without creating or mutating a saved `MJ: User Views` record:

- **Beyond Filtering**: In addition to SQL `WhereClause` generation, `SmartFilterPreviewResolver` (`ParseJustAskViewMutations`) extracts FLS-validated view mutations — **sorting** (`OrderBy`, e.g. `"sorted by newest"`), **visible/ordered columns** (`Columns`, e.g. `"with columns Name, Status, Type"`), and **view-type / grouping switches** (`ViewTypeName` & `GroupByField`, e.g. `"group as a kanban by Status"`, `"chart by Category"`). Pure view-mutation requests resolve deterministically without waiting for an LLM `WHERE` round-trip, while combined requests run both safely.
- **Per-Entity `UserInfoEngine` Prompt History**: The last 20 submitted prompts per entity are persisted in `UserInfoEngine` (`mj.view.justAsk.history.<entityId>`, never `localStorage`) and surfaced in a custom floating **Prompt History Popover** with type-to-filter, keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`), individual delete (`×`), and entity-aware starter suggestions.
- **Translucent View-Updating Overlay**: While a Just Ask request is executing and re-rendering the active view canvas, `<mj-view-workspace>` subtly dims and blurs `.workspace-body` behind a centered `"Updating view..."` pill indicator.

```mermaid
sequenceDiagram
    participant UI as "AiFilterBarComponent"
    participant DP as "GraphQLDataProvider"
    participant RES as "SmartFilterPreviewResolver"
    participant UVS as "MJUserViewEntityServer"
    participant GATE as "FieldSecuritySQLGate"

    UI->>DP: PreviewSmartFilter({ EntityName, Prompt, AlternateBaseView })
    DP->>RES: Query PreviewSmartFilter
    RES->>RES: Verify @RefuseScopeLimitedPrincipals, viewingSystem.enableSmartFilters, API scopes (view:run + prompt:execute), Entity CanRead
    RES->>UVS: BuildTemplateData (unsaved view + ContextCurrentUser)
    UVS-->>RES: FLS-scrubbed fieldsDescription & readable FK/List metadata
    RES->>RES: Run Smart Filter LLM prompt
    RES->>GATE: Screen SQL (assertClientClauseUsesEntityBaseViews + ScanSQLForScreening + FieldSecuritySQLGate)
    GATE-->>RES: Validated or rejected
    RES-->>UI: { Success, WhereClause, UserExplanation }
```

- **Server Gate Configuration**: Enabled when `configInfo.viewingSystem.enableSmartFilters === true` (default `true` in standard configs) and enforces `SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH` (`4096` characters), `@RefuseScopeLimitedPrincipals()`, API key scopes (`view:run` on the target entity and `prompt:execute`), entity `CanRead`, and `IsUsable` verification for any requested `AlternateBaseView`.
- **Fail-Closed SQL Screening**: Any generated `WhereClause` must pass `assertClientClauseUsesEntityBaseViews` (`LeaveUnparseableToProvider: false`), `ScanSQLForScreening` (blocking comments, DML/DDL keywords, semicolons, and `xp_` procedures), and `FieldSecuritySQLGate.FindViolation` before returning to the client.

### Inline Alternate Base View Selector

When an entity declares usable `MJ: Entity Alternate Base Views` (`Entity.AlternateBaseViews.filter(v => v.IsUsable)`), `<mj-view-workspace>` displays an inline base-view selector pill in its toolbar and inside the Unified View Studio (`<mj-view-config-panel>`). Switching the base view routes `AlternateBaseView` into `ViewerQueryPlanner`, clears any active `AfterKey` cursor, and persists `DisplayState.alternateBaseView` on save. See [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) for SQL view authoring and column-parity validation.

---

## 4. Tabbed Record Inspector Drawer & Zero-Cycle Driver Architecture

Clicking a row opens an inline inspector drawer inside `<mj-view-workspace>` without forcing a full-page navigation or creating a circular dependency between `@memberjunction/ng-entity-viewer` and `@memberjunction/ng-base-forms`:

- **Zero-Cycle `BaseRecordDrawerDriver` Seam**: `@memberjunction/ng-entity-viewer` defines `BaseRecordDrawerDriver` (`RECORD_DRAWER_DRIVER_KEY`) and resolves it via `MJGlobal.Instance.ClassFactory` (falling back to `<mj-entity-record-detail-panel>` if no rich driver is loaded).
- **`RichRecordInspectorDrawerComponent` (`@memberjunction/ng-base-forms`)**: Registers `@RegisterClass(BaseRecordDrawerDriver, RECORD_DRAWER_DRIVER_KEY)` (retained from tree-shaking via `LoadRichRecordInspectorDrawer()`), hydrates the selected row via `BaseEntity.InnerLoad(BuildCompositeKey(...))`, supports `j`/`k` and **Prev**/**Next** row stepping, and emits `RecordMutated` when inline saves or accepted suggestions occur.
- **Four Zero-Nested-Overlay Tabs (`role="tablist"`)**:
  1. **Summary & Quick Edit**: Collapsible Form-Section-aligned field groups derived from `EntityFieldInfo.Category` and `Sequence` (Name-field section first), with FLS- and permission-gated `<mj-form-field>` controls and an always-mounted `<mj-record-comments Mode="popover">` host so inline field comments work in both read-only and Quick Edit modes. URL query-parameter restoration (`record` / `recordId`) automatically re-opens the drawer on browser refresh.
  2. **Comments & Field Suggestions**: `<mj-record-comments Mode="inline">` wired to `FormRecordCommentsCoordinatorService`.
  3. **History**: `<mj-record-changes [Embedded]="true">` from `@memberjunction/ng-record-changes`.
  4. **Tags**: `<mj-record-tags [Embedded]="true">` from `@memberjunction/ng-record-tags`.

![Tabbed Record Inspector Drawer showing Summary, Comments, History, and Tags tabs alongside the live data grid](images/user-views/record-inspector-drawer.png)

---

## 5. Pluggable ViewTypes & Custom ViewType Authoring

### Built-In Pluggable View Types (`MJ: View Types`)

Every view mode is declared in [`metadata/view-types/.view-types.json`](../metadata/view-types/.view-types.json), discovered dynamically via `ViewTypeRegistryCore` (`@memberjunction/viewing-core`) and `ViewTypeEngine` / `AngularViewTypeHostRegistry` (`@memberjunction/ng-entity-viewer`), and mounted dynamically through `ViewContainerRef.createComponent`:

| View Type | `DriverClass` | Backing Projection / Package | Availability Gate |
|---|---|---|---|
| **Grid** | `GridViewType` | `<mj-entity-data-grid>` (AG Grid) | Always available |
| **Cards** | `CardsViewType` | `<mj-entity-cards>` + `CardTemplateEngine` | Always available |
| **Timeline** | `TimelineViewType` | `@memberjunction/ng-timeline` | Entity has at least one date/datetime field |
| **Map** | `MapViewType` | `<mj-entity-map>` | Entity has `SupportsGeoCoding` or coordinate fields |
| **Calendar** | `CalendarViewType` | `CalendarPlacement` | Entity has a date/datetime field |
| **Cluster** | `ClusterViewType` | `@memberjunction/ng-clustering` | Entity has active vectorized `MJ: Entity Documents` |
| **Tag Cloud** | `TagCloudViewType` | Tag/text frequency aggregation | Entity has taggable/text dimensions |
| **Kanban** | `KanbanViewType` | `KanbanGroupingEngine` + `@memberjunction/ng-kanban` | Smart default grouping via `ResolveSmartViewDefaults` + searchable `<mj-dropdown [Filterable]="true">` prop sheet; card moves persist via FLS-checked `SaveInlineCellEdit` with automatic rollback on denial |
| **Chart** | `ChartViewType` | `ChartSeriesEngine` + `@memberjunction/ng-charts` | Smart default low-cardinality category/measure ranking (`ResolveSmartViewDefaults`), bar/line/area/pie/donut/scatter using semantic `--mj-viz-*` tokens, and interactive `<mj-entity-data-grid>` drill-down with **"Open as Grid Filter"** and persisted drill-down state |
| **Pivot** | `PivotViewType` | `PivotAggregatorEngine` | Smart default row/column/measure ranking, two-dimensional cross-tabulation with subtotals/grand totals, FLS field omission notices, and cell/row/column header `<mj-entity-data-grid>` drill-down with **"Open as Grid Filter"** and persisted state |

### Smart Default Columns & Optional Entity `Configuration` Hints

`@memberjunction/viewing-core` exports `ResolveSmartViewDefaults` (used by Chart, Pivot, and Kanban renderers and to sort recommended fields first inside every searchable `<mj-dropdown [Filterable]="true">` property sheet):

1. **Optional Entity `Configuration` JSON Hints** (zero schema changes): Entities may optionally declare a `viewing` block in `EntityInfo.Configuration` JSON (`defaultChartGroupBy`, `defaultChartSeries`, `defaultChartMeasure`, `defaultPivotRowField`, `defaultPivotColumnField`, `defaultPivotMeasure`, `defaultKanbanGroupBy`, `recommendedGroupByFields`).
2. **Smart Heuristic Fallback**: When no hint is configured, categorical candidates are ranked strictly in order — `ValueListType !== 'None'` enums → FK display fields → booleans → date fields — while explicitly penalizing primary keys, unique identifiers, `IsNameField`, GUIDs, `Description`, and max-length text columns. Numeric measures rank non-ID/non-sequence numeric columns (defaulting to `Count` when none exist). All candidates are filtered against `GetDeniedReadFields(user)`.

### Interactive Chart & Pivot Drill-Down

Clicking any Chart bar/slice/point or any Pivot data cell, row header, row total, column header, or column total opens a drill-down panel powered by `<mj-entity-data-grid>` filtered to that exact slice/cell, complete with breadcrumb chips, row count, row-click Record Inspector Drawer selection, and an **"Open as Grid Filter"** action that applies the structured filter pills and switches the workspace to Grid mode. Active drill-down state persists cleanly in view config and per-entity `UserInfoEngine` settings.

![Pluggable Kanban ViewType renderer with live field grouping and card counts](images/user-views/pluggable-view-types.png)

![Pluggable Chart ViewType renderer using semantic visualization tokens](images/user-views/chart-view-type.png)

![Pluggable Pivot ViewType renderer displaying two-dimensional cross-tabulation](images/user-views/pivot-view-type.png)

### Per-View-Type Persistence & Authoring Custom ViewTypes

- **Persistence**: `UserView.ViewTypeID` stores the active view type, while `UserView.DisplayState.viewTypeConfigs` (`Array<{ viewTypeId: string; config: Record<string, unknown> }>`) preserves each view type's configuration independently when users switch modes.
- **Creating a Custom Angular ViewType**:
  1. Implement `IViewRenderer<TConfig>` on your renderer component (optionally returning `GetRequiredFields(entity, config)` so `ViewerQueryPlanner` narrows the wire `Fields` list, and reading `SavedViewID` if you offer saved-view actions).
  2. Optionally implement `IViewPropSheet<TConfig>` for configuration controls.
  3. Extend `BaseViewTypeDescriptor` with `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')` (and call its tree-shaking loader during module startup, matching `LoadViewTypeDescriptors()`).
  4. Add the matching `MJ: View Types` record in `metadata/view-types/.view-types.json` and sync with `mj sync push`.

See [`VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md) for the complete worked example.

---

## 6. Granular Sharing, Categories, Pin to Home & Add to Dashboard

### Three-Layer Access Gate & `<mj-view-sharing-panel>`

A shared view enforces three independent security layers:
1. **View Visibility & Sharing (`MJ: User Views` + `MJ: Resource Permissions`)**: `<mj-view-sharing-panel>` hosts `<mj-resource-permissions>` for resource type `'User Views'`. Before a new view is saved (`!ViewEntity?.ID`), the panel blocks `<mj-resource-permissions>` from mounting with an empty ID and stages grants in memory (`StagedViewPermissionGrant` -> `ApplyStagedGrants()` on save). Whenever at least one `Approved` permission grant exists, the panel automatically synchronizes `IsShared = true` so database RLS permits recipient reads, and offers a one-click **Share with UI Role** shortcut.
2. **Entity & Row-Level Security**: The recipient must hold `CanRead` on the view's target entity, and `RunView` applies the target entity's RLS `WhereClause`.
3. **Field-Level Security**: `ViewerQueryPlanner`, `FilterPillAdapter`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, and `ChartSeriesEngine` enforce `GetDeniedReadFields(user)` for the viewer, never the view author.

### Categories, Pin to Home & Add to Dashboard

- **User View Sharing Notifications (`MJ: User Notifications`)**: Granting a `User Views` share via `MJ: Resource Permissions` automatically dispatches through the unified `CreateShareNotification` pipeline (`MJResourcePermissionEntityExtended` + `@memberjunction/notifications` `shareNotificationHandler`), creating an in-app `MJ: User Notifications` row (`type: 'user-view'`, `viewId`) and linking directly to `/resource/view/:viewId`.
- **User View Categories**: `<mj-view-selector>` groups views under `MJ: User View Categories`, and `<mj-view-config-panel>` lets authors assign or clear `CategoryID`.
- **Pin to Home**: `PinUserViewToHome` / `IsUserViewPinnedToHome` (`view-pin-and-dashboard.helper.ts` in `@memberjunction/ng-dashboards`) pin active `MJ: User Views` records to Home (`ResourceType: 'User Views'`, `{ viewId }`).
- **Add to Dashboard**: `AddViewToDashboardDialogComponent` (`<mj-add-view-to-dashboard-dialog>`) invokes `AddUserViewToDashboard` to insert a `'View'` dashboard part into base dashboard layouts or personal `MJ: Dashboard User States` overrides.

![Unified View Studio Sharing tab with granular Resource Permissions, Share with UI Role, and User View Category selector](images/user-views/sharing-and-categories.png)

---

## 7. Cross-Stack Architecture (`L0` → `Angular` → `ComponentSpec`)

```mermaid
flowchart LR
    VC["@memberjunction/viewing-core\n(Pure TS · L0 Runtime)"]
    IC["@memberjunction/interactive-component-types\n(SimpleViewingUtilities · ComponentViewDataRequirement)"]
    RL["@memberjunction/react-linter\n(.d.ts Synthesis · TS Utility & TSX Checks)"]
    RR["@memberjunction/react-runtime\n(Babel TSX/TS Compiler · CreateViewingUtilities)"]
    NR["@memberjunction/ng-react\n(BridgeDataProvider · ComponentAccessPolicy · ComponentFrameHost)"]
    MC["metadata/components/\nUserViewViewer · EntityDataGrid · FilterPillBar\nKanbanBoard · PivotMatrix · RecordCardGrid\nViewingQueryHelpers · ViewingFilterHelpers"]

    VC --> RR
    IC --> RL
    IC --> RR
    RL --> RR
    RR --> NR
    NR --> MC
```

### Pure-TS Utility Parts & Reusable Viewing `ComponentSpec`s

- **Pure-TS Utility Modules (`language: 'ts'`, `type: 'utility'`)**: `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime` (`ComponentCompiler`), and `@memberjunction/react-linter` (`TypeCheckTsxComponentSpec`, `GenerateComponentSpecDeclarations`) support compiling and type-checking non-UI TypeScript utility modules under `strict: true` and `erasableSyntaxOnly: true`. Utilities return their CommonJS exports directly without wrapping in React containers and expose typed `MJUtil_<Name>` ambient namespaces to dependent TSX components.
- **Shipped Viewing Components (`metadata/components/.components.json`)**:
  - **UI Components (`tsx`)**: `UserViewViewer`, `EntityDataGrid` (upgraded from legacy JS to strict TSX), `FilterPillBar`, `RecordCardGrid`, `KanbanBoard`, and `PivotMatrix`.
  - **Pure-TS Utilities (`ts`)**: `ViewingQueryHelpers` and `ViewingFilterHelpers`.

### Default-Deny `dataRequirements.views` Allowlist & Host FLS Bridge

Inside `<mj-react-component>` (`[SandboxMode]="'in-realm'"` or `'iframe-opaque'` via `ComponentFrameHost`), host viewing APIs enforce fail-closed security:

- **Default-Deny Allowlist (`ComponentAccessPolicy`)**: A component can only call `utilities.views.GetView`, `ListViewsForEntity`, or `ExecuteView` for entities or view IDs/names declared in `spec.dataRequirements.views` (`ComponentViewDataRequirement`). Undeclared requests are rejected on the host.
- **Host-Side FLS Scrubbing (`BridgeDataProvider`)**: Before any entity metadata, view DTO, or `RunView` row crosses into the React runtime (or over `MessagePort` in `iframe-opaque` mode), the host strips `entityInfo.GetDeniedReadFields(user)` from `EntityMetadata`, `Columns`, `FilterState`, `WhereClause`, and row payloads, and deserializes simple-mode date strings consistently into `Date` instances.
- **Navigation Callback**: `callbacks.OpenUserView(options: OpenUserViewOptions)` emits `MJReactComponent.OpenUserView` on the Angular host so interactive components can navigate cleanly into Explorer's `UserViewResource` tab.

---

## 8. AI Agent Integration (`Query Builder` & Live Explorer Tools)

### Query Builder User View Actions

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

Query Builder agents pair these actions with standard **`Data`** artifacts carrying `{ "source": "view", "userViewId": "<ViewID>", "userViewEntityName": "<EntityName>" }` (rendered live inline by `DataArtifactViewerComponent` via `<mj-entity-viewer>` with an **"Open in Data Explorer"** button — no new artifact type required), alongside `OpenResourceCommand` + `DeepLinkUrl`. For composite SQL queries containing `{{query:"..."}}` references (including parameterized calls), the unified `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) provides clickable inline nested inspection and one-click navigation to `MJ: Queries` across Data/Query Artifact SQL tabs, Query Info Panels, Query Browser, and Query Forms.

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

Target screenshot assets and capture instructions live in [`guides/images/user-views/README.md`](images/user-views/README.md), driven by the Playwright high-DPI capture script [`scripts/capture-user-views-screenshots.mjs`](../scripts/capture-user-views-screenshots.mjs):

```bash
node scripts/capture-user-views-screenshots.mjs --url http://localhost:4201 --storage-state /path/to/auth-state.json
```
