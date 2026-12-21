# Data Explorer Command Studio Guide

**Read this when using, configuring, extending, or automating the MemberJunction Data Explorer application.** Data Explorer is MemberJunction's unified four-tab **Command Studio** for discovering accessible record types, working with interactive entity views, running governed analytical SQL queries, and managing static or view-synced record lists.

> **Deep-dive companion:** For the underlying viewing substrate — `@memberjunction/viewing-core` (L0 runtime), Just Ask AI view modification (`PreviewSmartFilter`), all 10 pluggable ViewTypes (`Grid`, `Cards`, `Kanban`, `Chart`, `Pivot`, `Timeline`, `Map`, `Calendar`, `Cluster`, `TagCloud`), multi-tab color-matched drill-down, the form-section Record Inspector Drawer, View Studio sharing & notifications, and cross-stack `ComponentSpec` widgets for Skip — see **[`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)**.
>
> **Related guides:** [`HOME_APP_AND_DASHBOARDS_GUIDE.md`](HOME_APP_AND_DASHBOARDS_GUIDE.md) (Home App, Card Grid canvas, Golden Layout workbenches, and cross-app pluggable widgets), [`MJ_QUERY_LANGUAGE.md`](MJ_QUERY_LANGUAGE.md) (`{{query:"..."}}` SQL composition), [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md), [`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md), [`NAVIGATION_AND_ROUTING_GUIDE.md`](NAVIGATION_AND_ROUTING_GUIDE.md), and [`UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md).

---

## 1. Architecture & 4-Tab Command Studio Overview

Data Explorer ([`metadata/applications/.data-explorer-application.json`](../metadata/applications/.data-explorer-application.json)) unifies four complementary data surfaces under one top-level Explorer application, each backed by shared Command Studio chrome (`<mj-page-layout>`, `<mj-page-header>`, `<mj-page-body>`) and zero-browser-storage user preference persistence via `UserInfoEngine`:

| Tab | Resource Driver | Route | Purpose |
|---|---|---|---|
| **Data** *(default)* | `DataExplorerResource` (`DataExplorerDashboardComponent`) | `/app/data-explorer` or `/app/data-explorer/Data` | Persistent Entity & Schema Explorer rail + Command Studio Home overview + live `<mj-view-workspace>` |
| **Views** | `UserViewsLibraryResource` (`UserViewsLibraryResourceComponent`) | `/app/data-explorer/Views` | Cross-entity Saved Views Library with scope tabs, filterable dropdowns, gallery/table toggle, and preview drawer |
| **Queries** | `QueryBrowserResource` (`QueryBrowserResourceComponent`) | `/app/data-explorer/Queries` | Hierarchical SQL Query Browser with live execution, parameter inputs, metadata dry-run refresh, and `<mj-query-sql-viewer>` composition drill-ins |
| **Lists** | `ListsHubResource` (hosting `ListsBrowseResource`, `ListsSharedWithMeResource`, `ListsRefreshesResource`, `ListsOperationsResource`, `ListsCategoriesResource`) | `/app/data-explorer/Lists` *(optional `?section=`)* | Unified Lists Hub with resizable/collapsible Command Studio left rail consolidating all 5 Lists workflows (standalone `Lists` app deprecated) |

```mermaid
flowchart TB
    subgraph Shell["Data Explorer Application (MJExplorer Command Studio)"]
        direction LR
        T1["Data Tab\nDataExplorerResource"]
        T2["Views Tab\nUserViewsLibraryResource"]
        T3["Queries Tab\nQueryBrowserResource"]
        T4["Lists Tab\nListsHubResource"]
    end

    subgraph DataSurface["Data Command Studio"]
        RAIL["Persistent Left Rail\nNavigationPanelComponent\n(By App / Favs / A–Z · Filter · Pinned Views)"]
        HOME["Command Studio Home\n4 KPI Tiles · Jump Back In · Day-0 Onboarding\nWorkbench Activity (Recents & Favorites)"]
        WS["Live Entity Workspace\n<mj-view-workspace> (@memberjunction/ng-entity-viewer)\nJust Ask · 10 ViewTypes · Multi-Tab Drill-Down · Inspector"]
    end

    subgraph ListsSurface["Unified Lists Hub (ListsHubResource)"]
        LRAIL["Collapsible Split-Pane Rail\nAll Lists · Shared With Me · View Refreshes\nSet Operations · Categories (?section=)"]
        LSUB["5 Command Studio Surfaces\nListsBrowse · ListsSharedWithMe · ListsRefreshes\nListsOperations (Venn & Compose) · ListsCategories"]
    end

    subgraph Shared["Shared Viewing, Query & List Substrates"]
        VC["@memberjunction/viewing-core\nViewerQueryPlanner · GridEditSessionCore\nFilterPillAdapter · ViewTypeRegistryCore"]
        QV["@memberjunction/ng-query-viewer\nQueryViewer · QuerySqlViewer ({{query:...}})"]
        LM["@memberjunction/ng-list-management\nListRefreshService · ListSharingService\nListSetOperationsService"]
        UIP["UserInfoEngine (MJ: User Settings)\nLayout · Rail Mode · Pinned Views\nViews Library & ListsHub.Layout.v1 Prefs"]
    end

    subgraph Server["MJAPI & Metadata Engines"]
        UV["UserViewEngine & MJUserViewEntityServer\n(AIPromptRunner + SmartFilterPreviewRegistry)"]
        QE["QueryEngine & RunQuery\n(Composition Resolution + Role Gate)"]
        LE["@memberjunction/lists · MJ: Lists · MJ: List Details\nMJ: List Categories · MJ: List Shares"]
        SEC["RLS + Field-Level Security\nEntity Permissions & GetDeniedReadFields"]
    end

    T1 --> RAIL
    T1 --> HOME
    T1 --> WS
    T2 --> VC
    T3 --> QV
    T4 --> LRAIL
    LRAIL --> LSUB
    LSUB --> LM
    WS --> VC
    RAIL --> UIP
    T2 --> UIP
    LRAIL --> UIP
    VC --> UV
    QV --> QE
    LM --> LE
    UV --> SEC
    QE --> SEC
    LE --> SEC
```

---

## 2. Persistent Entity & Schema Explorer Rail

On the **Data** tab, `<mj-explorer-navigation-panel>` sits inside an accessible horizontal `<mj-split-pane>` (`DefaultSize: 280`, `MinSize: 180`, `MaxSize: 480`, `Collapsible: true`) so you can switch record types or jump to pinned views without ever leaving your current workspace:

- **Three Grouping Modes (`By App` / `Favs` / `A–Z`)**:
  - **By App (`apps`)**: Groups accessible entities under their MemberJunction applications (`Actions`, `Admin`, `AI`, `Component Studio`, `Integrations`, `Rubrics`, `Scheduling`, `Testing`, `Work Queue`, etc.) with expandable folders and entity counts, plus an expand/collapse-all folder toggle.
  - **Favs (`favs`)**: Surfaces only entities the user has starred in the rail for one-click access.
  - **A–Z (`flat`)**: Displays a flat, alphabetically sorted directory across all accessible record types.
- **Instant Filtering**: Typing in the top filter input (`Filter N record types or views...`) simultaneously narrows **Pinned Views** and **Record Types** across display name, entity name, application name, and schema name — auto-expanding matching application groups in `By App` mode.
- **Workspace Shortcuts & Pinned Views**:
  - **Overview** returns to Command Studio Home cleanly from any entity workspace.
  - **Pinned Views** and **Shared with Me** jump directly into the **Views** tab pre-filtered to the corresponding scope (with live badge counts).
  - Starred saved views appear inline under **Pinned Views** with their ViewType badge (`Grid`, `Pivot`, `Kanban`, `Chart`, etc.) for single-click relaunch.
- **Saved-View Count Badges & Inline Star Toggles**: Every entity row displays an inline favorite star toggle and a badge showing how many accessible saved views exist for that record type.
- **Zero-Browser-Storage Persistence (`UserInfoEngine`)**:
  - `DataExplorer.RailMode.v1` — persists `apps` | `favs` | `flat` (`ReadExplorerRailModeFromUserSettings` / `SaveExplorerRailModeToUserSettings`).
  - `DataExplorer.PinnedViews.v1` — persists the user's pinned/favorited saved view UUIDs shared between Command Studio Home, the left rail, and the Views Library.
  - `mj.dataExplorer.layout.v1` — persists rail width (`navigationPanelWidth`), collapsed state (`navigationPanelCollapsed`), and workspace split sizes via `ReadUserJsonSetting` / `WriteUserJsonSettingDebounced`.

---

## 3. Command Studio Home

When no entity is selected on the **Data** tab (`IsAtHomeLevel`), the right canvas renders the **Command Studio Home** overview — deliberately focused on orientation, jump-back-in productivity, and clean visual hierarchy (with zero AI spotlight omnibox clutter on Home; natural-language **Just Ask** lives inside each entity's `<mj-view-workspace>` where schema context is unambiguous):

![Data Explorer Command Studio Home showing the persistent left rail, four KPI stat tiles, Jump Back In saved view cards across Grid, Pivot, Cards, Kanban, and Chart modes, and Recent Records](images/data-explorer/command-studio-home.png)

### Key Sections on Command Studio Home

1. **Compact KPI Summary Strip (`studio-kpi-strip`)**: Four elevated `<mj-stat-tile>` metrics with semantic icons and sub-badges:
   - **Accessible Entities** (with active application or schema count badge)
   - **Saved Views** (with `N mine` badge)
   - **Shared Views** (with `N pinned` badge)
   - **Favorites & Recents** (with `N starred` badge)
2. **Jump Back In — Saved Views**: Highlights up to `COMMAND_STUDIO_HOME_VIEWS_LIMIT` (`8`) saved views sorted with pinned views first and most-recently-updated second:
   - Scope filter pills: **All**, **My Views**, **Shared**, and **Pinned**.
   - Each card renders a live mini-preview motif matching its ViewType (`Grid`, `Cards`, `Kanban`, `Chart`, `Pivot`), an entity + category subtitle, a `Smart Filter` / column count indicator, a relative updated timestamp, and a one-click favorite star pin button.
   - Clicking any card transitions directly into that entity's `<mj-view-workspace>` with the saved view loaded and URL query parameters synchronized.
3. **Day-0 Guided Onboarding**: When a new user has zero accessible saved views yet, the Jump Back In area automatically swaps in a three-step onboarding strip (*1. Open a Record Type*, *2. Reshape Data with Just Ask*, *3. Run Governed SQL Queries*) with one-click launch buttons.
4. **Workbench Activity Card (`studio-workbench-section`)**: Tabbed strip switching between **Recent Records**, **Recent Record Types**, and **Favorite Records** backed by `RecentAccessService` and `UserInfoEngine`, plus a slide-out **Recents & Favorites** quick-access drawer in the top-right header.

---

## 4. Entity Workspace (`<mj-view-workspace>`)

Clicking any record type in the persistent left rail — or any saved view card on Home or in the Views Library — mounts `<mj-view-workspace>` on the right canvas while keeping the persistent left rail immediately available on the left:

![Data Explorer Entity Workspace with MJ: AI Models highlighted in the persistent left rail alongside the live ViewWorkspace grid, quick filter strip, density toggles, Just Ask AI bar, and bulk toolbar actions](images/data-explorer/entity-workspace.png)

### Consolidated Context Strip & Workspace Capabilities

- **Consolidated Context Strip (`ws-context-strip`)**: Combines clickable breadcrumbs (`All > AI Models`), the entity icon and display title, a live total/filtered record count badge, and an instant client-side quick-filter input (`/` keyboard shortcut).
- **Full `<mj-view-workspace>` Parity**: Data Explorer hosts the exact same `<mj-view-workspace>` composite used by standalone `/resource/view/:viewId` tabs (`UserViewResource`), giving users:
  - **View Selector & Personal Auto-Save**: Switch saved views, toggle personal saved-view Auto-Save (`mj.view.autoSavePersonalViews`), or open the Unified View Studio (`<mj-view-config-panel>`) for columns, filters, sorting, Alternate Base Views, categories, and granular sharing (`<mj-view-sharing-panel>`).
  - **Just Ask AI View Modification (`<mj-ai-filter-bar>`)**: Natural-language filtering, sorting, column updates, and ViewType/grouping switching via `PreviewSmartFilter` with FLS-scrubbed validation, per-entity Prompt History (`UserInfoEngine`), and applied pills in `<mj-filter-pill-bar>`.
  - **10 Pluggable ViewTypes & Multi-Tab Color-Matched Drill-Down**: Switch seamlessly among `Grid`, `Cards`, `Kanban`, `Chart` (with Pie/Donut Top-N + `"Other"` rollup and right-side legend), `Pivot`, `Timeline`, `Map`, `Calendar`, `Cluster`, and `TagCloud`. Clicking Chart slices/legend items or Pivot cells opens color-matched drill-down grid tabs in a vertical `<mj-split-pane>`.
  - **Bulk Operations & Lists Integration**: Select grid rows to invoke bulk inline edits (`TransactionGroup`), Excel export, Recycle Bin inspection, or **Add to List** — feeding directly into the **Lists** tab.
  - **Form-Section Record Inspector Drawer**: Click any row to inspect or quick-edit fields, add field-level comments, review Record Changes history, or manage Tags without leaving the grid.
  - **L0 Runtime & Skip `ComponentSpec` Reuse**: Query planning (`ViewerQueryPlanner` with `WireFormat: 'columnar'` and `AfterKey` keyset promotion), filter pill adaptation (`FilterPillAdapter`), edit eligibility (`GridEditSessionCore`), and ViewType defaults (`ResolveSmartViewDefaults`) all live in `@memberjunction/viewing-core` and are shared directly with Skip's `MJ: Components` (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`).

For the full architectural reference on every workspace capability above, read **[`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)**.

---

## 5. Cross-Entity Saved Views Library (`Views` Tab)

The **Views** tab (`UserViewsLibraryResourceComponent`) gives power users and analysts a dedicated cross-entity catalog to discover, filter, preview, favorite, duplicate, share, and launch saved `MJ: User Views` across every entity they have permission to read:

![Data Explorer Saved Views Library displaying the Command Studio header, inline search and scope pills, searchable Entity/Category/View-Type dropdowns, 3-column gallery cards across multiple entities and ViewTypes, and the open right-side Preview Drawer](images/data-explorer/views-library.png)

### Key Capabilities

- **Command Studio Header & Inline Toolbar**:
  - Header meta shows a live `<mj-stat-badge>` (`X of Y views`), `<mj-refresh-button>`, and **`+ New View`** (opens a `<mj-dialog>` searchable entity picker that launches Data Explorer on the chosen entity ready to configure and save a new view).
  - Scope filter pills: **All**, **My Views**, **Shared With Me**, and **Favorites** (synced with `DataExplorer.PinnedViews.v1`).
  - Searchable `<mj-dropdown [Filterable]="true">` selectors for **Entity**, **Category** (`MJ: User View Categories`), **View Type** (`Grid`, `Cards`, `Kanban`, `Chart`, `Pivot`, `Timeline`, `Map`), and **Sort** (`Recently Updated`, `Name A–Z`, `Entity`), plus a one-click **Reset** button when filters are active.
  - Layout toggle (`<mj-view-toggle>`) between **Gallery Cards** (3-column responsive grid) and **Compact Table**, persisted in `UserInfoEngine` under `DataExplorer.ViewsLibrary.Prefs.v1`.
- **Right-Side Preview Drawer (`views-preview-drawer`)**:
  - Selecting any card or table row opens a non-modal right-side drawer showing the view's entity, description, ViewType badge, category, owner, visibility (`Personal view` vs `Shared view`), visible column summary, and **Smart Filter Prompt** callout when AI Smart Filter is enabled.
  - Action buttons: **Open in Data Explorer** (switches to `Data` tab with `?entity=...&viewId=...`), **Open Standalone Tab** (`/resource/view/:viewId`), **Duplicate** (`DuplicateSavedView` creating an editable copy owned by the current user), **Share & Configure** (opens the `MJ: User Views` record when `UserCanEdit`), and permission-gated **Delete View** (with `<mj-confirm>` confirmation).
- **Read-Only Agent Tool Boundary**: By design, `UserViewsLibraryResourceComponent` exposes only read-only discovery and navigation tools to AI agents (`SearchSavedViews`, `FilterSavedViewsByScope`, `SelectSavedView`, `OpenSavedViewInExplorer`, `RefreshSavedViews`) — never destructive or write mutations (`Delete`, `Duplicate`, `Create`, `Share`).

---

## 6. Queries Command Studio (`Queries` Tab)

The **Queries** tab (`QueryBrowserResourceComponent`) brings MemberJunction's governed multi-entity analytical SQL catalog directly into Data Explorer with aligned Command Studio chrome:

![Data Explorer Queries tab showing the aligned Command Studio header, hierarchical category tree with Approved status chip, live execution results for User Activity Summary, and the Query Information drawer rendering clickable {{query:"..."}} SQL composition tokens](images/data-explorer/queries-browser.png)

### Key Capabilities

- **Aligned Command Studio Header**: Displays `<mj-page-header Title="Queries">` with `<mj-stat-badge>` (`filtered of total queries`), **Dry-Run Refresh All** (for authorized query maintainers to preview metadata updates before saving), **Refresh**, and **`+ New Query`** (opens the slide-out SQL authoring drawer with live `<mj-code-editor>` diagnostics).
- **Hierarchical Category Tree & Status Filters**:
  - Browse `MJ: Queries` organized by `MJ: Query Categories` with persisted expand/collapse state (`QueryBrowser/expandedCategories`), resizable panel width (`QueryBrowser/panelWidth`), instant search, and status filter chips (`Approved`, `Pending`, `Rejected`, `Expired`, persisted in `QueryBrowser/statusFilters`).
- **Live Parameterized Execution (`<mj-query-viewer>`)**:
  - Selecting an approved query automatically executes it (or prompts for required Nunjucks parameters first), rendering a paginated AG Grid with total row count, execution timing in milliseconds, Excel export, and clickable entity-link navigation when query fields map to MJ entities.
- **Shared SQL Viewer (`<mj-query-sql-viewer>`) & Clickable `{{query:"..."}}` Composition**:
  - Opening the **Info** drawer displays query overview metadata, output field definitions with entity-field links, parameter definitions, and the full SQL rendered by `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`).
  - Every `{{query:"Category/Path/Name(Param=Value)"}}` composition token is syntax-highlighted and clickable: clicking a token resolves the referenced query via `QueryEngine` (`ResolveQueryByCompositionPath`) and opens a nested breadcrumb inspection drawer so you can trace multi-level query lineage without losing your place. See [`MJ_QUERY_LANGUAGE.md`](MJ_QUERY_LANGUAGE.md) for the complete composition and templating grammar.

---

## 7. Unified Lists Hub (`Lists` Tab)

The **Lists** tab (`ListsHubResource`) consolidates MemberJunction's entire record-cohort experience (`MJ: Lists`, `MJ: List Details`, `MJ: List Categories`, `MJ: List Shares`) into a single Command Studio hub directly inside Data Explorer — retiring the separate standalone `Lists` top-level application:

![Data Explorer Unified Lists Hub showing the resizable Command Studio left rail with all five sections and live counts alongside populated multi-entity lists and a self-updating view-synced list badge](images/data-explorer/lists-hub.png)

### Command Studio Left Rail & Persistence

- **Resizable & Collapsible `<mj-split-pane>` Rail**: Mirrors the Data tab's Command Studio rail (`DefaultSize: 248`, `MinSize: 188`, `MaxSize: 380`, `Collapsible: true`), grouping all five Lists surfaces under **Collections** (*All Lists*, *Shared With Me*), **Automation & Analysis** (*View Refreshes*, *Set Operations*), and **Organization** (*Categories*) with live badge counts (including a semantic warning badge on **View Refreshes** when self-updating lists need attention).
- **Collapsed Compact Strip**: Collapsing the rail swaps in a slim top pill bar with one-click expand and section tabs so power users can maximize canvas width on narrow screens.
- **Zero-Browser-Storage Persistence & Deep Links**:
  - Rail width, collapsed state, and last-visited active section persist automatically via `UserInfoEngine.Instance` under `DataExplorer.ListsHub.Layout.v1` (`NormalizeListsHubLayoutPrefs` in [`lists-hub.helper.ts`](../packages/Angular/Explorer/dashboards/src/Lists/lists-hub.helper.ts)).
  - Explicit `?section=` URL query parameters (`browse`, `shared`, `refreshes`, `operations`, `categories`) round-trip bidirectionally so sharing links and browser back/forward navigation jump straight to the target section.

### All Five Unified Lists Surfaces

Every Lists sub-component was upgraded to Command Studio semantic `--mj-*` design tokens, `mjButton`, searchable `<mj-dropdown [Filterable]="true">` selectors, and `<mj-page-header-interior>` (suppressing duplicate outer page chrome when hosted inside `ListsHubResource` via `[EmbeddedInHub]="true"`):

1. **All Lists (`ListsBrowseResource`, `?section=browse`)**:
   - Browse all lists you own or have shared access to with live search, a consolidated **Filters** popover (`<mj-filter-popover>` for Owner, Entity, Favorites, Refresh Status, and Tags), sort controls, and three view modes (`Table`, `Card`, and Category-grouped `Hierarchy`).
   - Create lists directly via **`+ New List`** or select rows inside any entity grid on the **Data** tab and click **Add to List** to populate an existing or brand-new list in bulk. Clicking any list opens its full member-record detail workspace.
2. **Shared With Me (`ListsSharedWithMeResource`, `?section=shared`)**:
   - Dedicated view of lists shared directly with you by teammates via `GraphQLListsClient.ListsSharedWithMe()` with role/permission badges (`View`, `Edit`, `Owner`) and one-click list launch.
3. **View Refreshes (`ListsRefreshesResource`, `?section=refreshes`)**:
   - Manage dynamic `SourceViewID`- and `SourceQueryID`-backed **Self-updating** lists (`ListRefreshService`) with deterministic refresh/rehydration (`RefreshMode: 'Sync' | 'Append'`), snapshot tracking (`SourceFilterSnapshot`, `SourceFingerprint`), optional scheduled refresh (`RefreshRoutineID`), and top attention banners with one-click review links.
4. **Set Operations (`ListsOperationsResource`, `?section=operations`)**:
   - Combine any mix of **Lists** and **User Views** (`OperandKind = 'list' | 'view'`) targeting the same entity across five set operations — **Union** (`union`), **Intersection** (`intersection`), **Difference** (`difference`), **Symmetric Difference** (`symmetric_difference`), and **Complement** (`complement`) — with an interactive semantic-token Venn diagram (`<mj-venn-diagram>`), clickable region previews, and the full-width **Compose into a Target List** panel:

![Data Explorer Unified Lists Hub on the Set Operations section showing the Command Studio left rail, selected operands, interactive Venn diagram, Quick Operations, Results panel, and Compose into a Target List workflow](images/data-explorer/lists-operations.png)

5. **Categories (`ListsCategoriesResource`, `?section=categories`)**:
   - Organize lists into hierarchical `MJ: List Categories` folders with Command Studio headers, inline counts, and category CRUD.

### Retirement of the Standalone `Lists` Application

To eliminate redundant top-level app sprawl, [`metadata/applications/.lists-application.json`](../metadata/applications/.lists-application.json) is cleanly retired with `Status: "Deprecated"`, `DefaultForNewUser: false`, and `DefaultNavItems: null`. Keeping the application record in `Deprecated` state preserves all existing `MJ: Lists`, `MJ: List Details`, `MJ: List Categories`, `MJ: List Shares`, foreign keys, and user settings seamlessly while routing all day-to-day Lists workflows through Data Explorer's **Lists** tab.

---

## 8. Deep-Linking, Agent Integration, Security & Testing

### URL Deep-Linking & Query-Param Round-Trip

Data Explorer synchronizes active workspace state into the browser URL so reloading, bookmarking, sharing links, and browser back/forward navigation work seamlessly:

| Route / Query Param | Surface & Behavior |
|---|---|
| `/app/data-explorer` | Opens Data Explorer Command Studio Home (Data tab) |
| `/app/data-explorer?entity=MJ%3A%20AI%20Models` | Opens `MJ: AI Models` directly in `<mj-view-workspace>` with persistent left rail |
| `/app/data-explorer?entity=MJ%3A%20AI%20Models&viewId=<UUID>` | Opens the specified saved `MJ: User Views` record inside Data Explorer |
| `/app/data-explorer?entity=...&abv=<AlternateBaseViewName>` | Opens the entity using the specified usable Alternate Base View |
| `/app/data-explorer?entity=...&record=<RecordKey>` | Opens the entity workspace and hydrates the Record Inspector Drawer on that exact record |
| `/app/data-explorer/Views` *(optional `?scope=`, `?entity=`, `?viewId=`)* | Opens the cross-entity Saved Views Library (optionally pre-filtered or with Preview Drawer open) |
| `/app/data-explorer/Queries` | Opens the Queries Command Studio |
| `/app/data-explorer/Lists` *(optional `?section=browse\|shared\|refreshes\|operations\|categories`)* | Opens the Unified Lists Hub (optionally jumping directly to a specific left-rail section) |
| `/resource/view/:viewId` | Opens a standalone `UserViewResource` tab hosting the same `<mj-view-workspace>` |

URL parsing and serialization are centralized in `BuildDeepLinkFromQueryParams` and `BuildQueryParamsFromExplorerState` ([`data-explorer-navigation.helper.ts`](../packages/Angular/Explorer/dashboards/src/DataExplorer/data-explorer-navigation.helper.ts)).

### Live Agent Context & Client Tools

Every Command Studio tab publishes structured, token-bounded live context via `NavigationService.SetAgentContext` and registers scoped client tools via `NavigationService.SetAgentClientTools`:

- **Data Tab (`BuildDashboardAgentContextFromLiveState` / `BuildDataExplorerAgentTools`)**: Publishes active entity, selected view, available view modes, filter state, selection, and pagination; exposes tools for entity/view navigation, sorting, filtering, pagination (`NextPage`, `PreviousPage`, `GoToPage`, `SetPageSize`), opening records, exporting, and live spreadsheet extraction.
- **Views Tab (`UserViewsLibraryResourceComponent`)**: Publishes filtered view counts, active scope/filters, and bounded visible view names (`VIEWS_LIBRARY_AGENT_NAME_CAP = 25`); exposes read-only tools (`SearchSavedViews`, `FilterSavedViewsByScope`, `SelectSavedView`, `OpenSavedViewInExplorer`, `RefreshSavedViews`).
- **Queries Tab (`QueryBrowserResourceComponent`)**: Publishes selected query metadata and row count (never raw SQL or result rows in the always-on snapshot) and exposes bounded query execution and paging tools.
- **Lists Tab (`ListsHubResource` + `BuildListsHubAgentContext` / `buildListBrowseAgentContext`)**: Publishes active hub section, rail layout state, and live section counts, exposing read-only navigational tools (`SwitchListsSection`, `ToggleListsRail`, `RefreshListsHubCounts`) while keeping destructive mutations human-driven in the UI.

### Security Model (RLS + FLS + Resource Permissions)

All four tabs enforce MemberJunction's defense-in-depth authorization model on the server:

1. **Entity & Row-Level Security (RLS)**: Left rail entity lists, Views Library entries, and Lists items only surface entities where `Entity.IncludeInAPI && CanRead` holds for `ContextUser`. Every `RunView` applies the target entity's RLS `WhereClause`, and `MJ: User Views` enforces owner RLS (`UI: Own Rows by UserID`) plus explicit `MJ: Resource Permissions` shares.
2. **Field-Level Security (FLS)**: `ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `PreviewSmartFilter` (`FieldSecuritySQLGate`), and all ViewType engines strip `entityInfo.GetDeniedReadFields(user)` and enforce `GetDeniedUpdateFields(user)` using the viewer's identity — never the view author's.
3. **Query Role Governance**: `QueryBrowserResource` and `RunQuery` enforce `MJ: Query Roles` permissions and `Status = 'Approved'` execution gates, with composition references validated recursively.

### Automated Verification Coverage

Data Explorer Command Studio is covered across unit, live server integration, and Playwright Computer-Use browser regression tiers:

| Tier | Coverage | Location |
|---|---|---|
| **Angular Unit / DOM Tests** | Command Studio Home, Persistent Rail (`By App` / `Favs` / `A–Z`), `UserViewsLibraryResource` & helpers, `QueryBrowserResource` chrome, Unified `ListsHubResource` & helpers (`lists-hub.helper.test.ts`, `lists-hub-resource.component.dom.test.ts`), Lists refresh/set-ops | `packages/Angular/Explorer/dashboards/src/DataExplorer/**/*.test.ts`, `QueryBrowser/*.test.ts`, `Lists/**/*.test.ts` |
| **Server Integration Suites** | `IT237` (User Views, Data Explorer & Viewing Core platform seams — `UVP1`–`UVP6`) and `IT238` (Data Explorer Command Studio Views Library, Lists, Queries & Preferences seams) | `metadata-optional/integration-test/tests/integration/` |
| **Browser Regression Suite** | `T162` (Filter Pills & Record Inspector), `T163` (Pluggable ViewTypes & Library), `T164` (Sharing Notifications, Just Ask & Drill-Down), `T165` (Command Studio Home & Persistent Rail), `T166` (Views Library), `T167` (Queries Command Studio & SQL Composition), `T168` (Lists CRUD, Operations & View Rehydration), `T169` (End-to-End Cross-Surface Flow) | `metadata-optional/regression-test/tests/regression/.T162-*.json` – `.T169-*.json` |

### Reproducible High-DPI Screenshot Capture & Live E2E Script

All screenshots in `guides/images/data-explorer/*.png` are captured at `1440×900` (`deviceScaleFactor: 2`) against a local dev-auth Explorer session (`MJ_DEV_AUTH_ENABLED=true`, non-PII demo user) with zero console, page, or HTTP errors via [`scripts/capture-data-explorer-screenshots.mjs`](../scripts/capture-data-explorer-screenshots.mjs):

```bash
node scripts/capture-data-explorer-screenshots.mjs \
  --url http://localhost:4202 \
  --api-url http://localhost:4012 \
  --dev-user da-robot-tester@bluecypress.io
```

---

## Related Guides & Package References

- [User Views and Data Explorer Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) — Saved views, view modes, and sharing inside Data Explorer
- [Viewing Components API Guide](VIEWING_COMPONENTS_API_GUIDE.md) — Typed view-type configuration and AI smart-filter previews
- [Home App and Dashboards Guide](HOME_APP_AND_DASHBOARDS_GUIDE.md) — Hosting Data Explorer panels alongside dashboards
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — Deep links and query-param round-trips for entity lists
- [`packages/Angular/Generic/entity-viewer/README.md`](../packages/Angular/Generic/entity-viewer/README.md) — Core grid, card, and multi-mode entity viewer
- [`packages/Angular/Generic/data-context/README.md`](../packages/Angular/Generic/data-context/README.md) — Shared data-context primitives
