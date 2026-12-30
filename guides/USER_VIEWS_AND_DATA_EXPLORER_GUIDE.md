# User Views & Data Explorer Architecture Guide

> **One metadata-driven viewing engine. 13+ interactive display modalities. Angular, React, Svelte, Vanilla DOM, and AI-authored `ComponentSpec`s — all wired bidirectionally to every Entity Form and Stored Query.**
>
> **Looking for the Data Explorer Command Studio app walkthrough (`Data`, `Views`, `Queries`, `Lists`)?** Start with **[`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md)**. **Looking for SQL Queries, Query Builder, Saved Query Display States, and Bidirectional View ↔ Query Drill-Downs?** Jump straight to **[`QUERIES_AND_DISPLAY_GUIDE.md`](QUERIES_AND_DISPLAY_GUIDE.md)**.

**Read this when building on MemberJunction User Views, Data Explorer, `@memberjunction/display-core`, `@memberjunction/viewing-core`, `@memberjunction/ng-data-viewer`, `@memberjunction/display-react`, declarative Grid Master-Detail, Pivot conditional formatting, FLS-safe "Just Ask" Smart Filters, universal Docs/Sheets/Slides embeds, or first-class `ComponentSpec` TSX/JSX viewing widgets.**

> **Companion guides:** **[`BUILT_IN_VIEWS_GUIDE.md`](BUILT_IN_VIEWS_GUIDE.md)** (3-Layer Built-In Views architecture, 12 MJ Core built-in views catalog, Admin turn-off & authoring standard) · **[`QUERIES_AND_DISPLAY_GUIDE.md`](QUERIES_AND_DISPLAY_GUIDE.md)** (Saved Query display modalities, Query Builder, Four-Grain Row Analyzer, and Bidirectional View ↔ Query Interoperability) · **[`VIEWING_COMPONENTS_API_GUIDE.md`](VIEWING_COMPONENTS_API_GUIDE.md)** (complete L0/L1/L2 props, methods, events & `ComponentSpec` TSX/JSX recipes) · **[`FORMS_ARCHITECTURE_GUIDE.md`](FORMS_ARCHITECTURE_GUIDE.md)** (Form Contributions & cross-framework `L0 → L5` Forms for Angular, React & Svelte) · **[`UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md)** (`L0 → L5` strict layer boundaries) · **[`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md)** · **[`HOME_APP_AND_DASHBOARDS_GUIDE.md`](HOME_APP_AND_DASHBOARDS_GUIDE.md)** · **[`DOCS_SLIDES_SHEETS_ARCHITECTURE.md`](DOCS_SLIDES_SHEETS_ARCHITECTURE.md)** · **[`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md)** · **[`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md)** · **[`FILTER_BUILDER_AND_EVALUATION.md`](FILTER_BUILDER_AND_EVALUATION.md)** · **[`KEYSET_PAGINATION_GUIDE.md`](KEYSET_PAGINATION_GUIDE.md)** · **[`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md)** · [`packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md).

---

## Built for Every Persona

| Persona | What You Unlock Out of the Box |
|---|---|
| **End Users & Operators** | Switch any dataset across **13+ visual modalities** in one click, ask plain-English questions via **"Just Ask"**, expand any row in place to inspect **3-tier related orders, charts, queries, and Form Contributions**, and edit inline with spreadsheet speed. |
| **Admins & App Builders** | Configure rich **Pivot conditional formatting** (data bars, color scales, medal icons), **Choropleth & Heatmap Maps**, and **declarative Master-Detail** (1:N, Multi-FK, M:N, Polymorphic, Saved Views, Queries, and BizApps Form Panels) with **zero code and zero migrations**. |
| **Developers & AI Agents** | Consume pure MJ-free **L0/L1** engines (`@memberjunction/display-core`, `@memberjunction/display-react`), MJ-aware **L2/L3** runtimes (`@memberjunction/viewing-core`, `@memberjunction/ng-data-viewer`), zero-CodeGen **React & Svelte Forms**, accessibility built to a **WCAG 2.1 AA** target (see [§8](#8-wcag-21-aa-accessibility--canonical-keyboard-map) for what is and is not verified), and DEV-only **`L0 → L5` Layer X-Ray (`Ctrl+Shift+L`)**. |

---

## Architecture Overview (`L0 → L5` Unified Display & Viewing Stack)

MemberJunction cleanly separates pure, MJ-free projection math and vanilla DOM controllers (**L0 / L1**) from MJ metadata/security/interoperability adapters (**L2 / L3**) and host applications (**L4 / L5**). Every framework — Angular Explorer, React/Next.js apps, Svelte apps, Vanilla DOM hosts, MJ Docs/Sheets/Slides embeds, and AI-authored `ComponentSpec`s — runs on **one shared kernel** with zero split-brain duplication:

```mermaid
flowchart TB
    subgraph Server["Server & Metadata Layer"]
        DB[("MJ: User Views · MJ: Queries · MJ: View Types\nMJ: User View Categories · MJ: Resource Permissions")]
        UVS["MJUserViewEntityServer & SmartFilterPreviewResolver\n(FLS-Safe 'Just Ask' AI View Modification)"]
        ACT["@memberjunction/core-actions\nCreate / Update / List User Views & Query Builder"]
    end

    subgraph L0L1["L0 / L1 — Pure MJ-Free Display & Primitives"]
        PC["@memberjunction/ui-primitives-core (L0)\nMJEventArgs · MJCancellableEventArgs · AnnounceLive · Tokens"]
        DC["@memberjunction/display-core (L0 + ./dom L1)\n13+ Projection Engines · 14 Vanilla DOM Controllers · A11y Helpers · Layer X-Ray"]
        DR["@memberjunction/display-react (L1R)\n15 Pure React Containment Widgets over display-core/dom"]
        FC["@memberjunction/forms-core (L0)\nIFormLayoutSchema · Form Events · Declarative Contributions"]
    end

    subgraph L2L3["L2 / L3 — MJ-Aware Viewing & Forms Runtimes"]
        VC["@memberjunction/viewing-core (L2 + ./datasources L3)\nIMJDatasetSchema · 4-Channel Inbound FKs · Grain Analyzer · Interop Compiler"]
        EFC["@memberjunction/entity-forms-core (L2)\nMJFormController · MJFieldController · Zero-CodeGen MJFormSchemaAdapter"]
        DV["@memberjunction/ng-data-viewer (L2A)\n<mj-data-viewer> · GridRowDetailComposer · <mj-master-detail-prop-sheet>"]
        EV["@memberjunction/ng-entity-viewer & ng-query-viewer (L3A)\n<mj-view-workspace> · <mj-query-viewer> · <mj-ai-filter-bar>"]
        BF["@memberjunction/ng-base-forms (L3A) · forms-react (L2R) · forms-svelte (L2S)\n562+ Entity Forms · BaseFormDetailContributionDriver · React/Svelte Forms"]
    end

    subgraph L4L5["L4 / L5 — Explorer, React Showcase & ComponentSpec Hosts"]
        EXP["MJExplorer (L4A/L5A)\nData Explorer · UserViewResource · QueryBrowser · Docs/Sheets/Slides Embeds"]
        SHW["React Display Showcase (L5R)\nLive MJAPI 13-Modality Stage + Zero-CodeGen <EntityFormDrawer/>"]
        CS["ComponentSpec TSX/JSX Runtime\n@memberjunction/react-runtime + ng-react FLS Sandbox Bridge"]
    end

    DB --> UVS
    DB --> ACT
    PC --> DC
    DC --> DR
    DC --> VC
    FC --> EFC
    VC --> DV
    VC --> CS
    DV --> EV
    EFC --> BF
    BF --> DV
    EV --> EXP
    DR --> SHW
    EFC --> SHW
    EXP --> CS
```

---

## 1. User Views vs. Stored Queries & Workspace Parity

### Choosing Between `MJ: User Views` and `MJ: Queries`

MemberJunction treats **User Views** and **Stored Queries** as first-class siblings sharing the same 13+ display modalities and **bidirectional drill-down engine** (see **[`QUERIES_AND_DISPLAY_GUIDE.md`](QUERIES_AND_DISPLAY_GUIDE.md)** for the full deep dive):

| Concern | `MJ: User Views` | `MJ: Queries` |
|---|---|---|
| **Scope** | Single entity (plus joined base-view / Alternate Base View columns) | Arbitrary multi-entity joins, CTEs, aggregations, window functions, `{{query:"..."}}` composition |
| **Editing** | Full FLS/RLS inline editing & `TransactionGroup` bulk updates | Read-only result set — expand any row into a live Entity Form Contribution or Saved View to edit! |
| **Display Modalities** | All **13+ modalities** (`ViewTypeID` + `DisplayState`) | All **13+ modalities** (`ViewTypeID` + `DisplayState`) |
| **Master-Detail & Drill-Downs** | Record Overview, Form Contributions, Inbound-FK Saved Views, **and Parameterized Queries** | **Saved Views**, **Parameterized Child Queries** (`parent-param` pass-through), **Form Contributions** (`entityAnchor`), Record Overview |
| **AI Authoring** | **"Just Ask"** natural-language filtering, sorting & view-type switching | **Query Builder** AI agent writes, composes, validates & saves parameterized SQL |

### `ViewWorkspaceComponent` Parity (`Data Explorer` ↔ `UserViewResource`)

Both **Data Explorer** (`DataExplorerDashboardComponent`) and standalone opened-view tabs (`UserViewResource`) wrap `<mj-view-workspace>` (`@memberjunction/ng-entity-viewer`) so every capability — view selector, "Just Ask" bar, filter pills, Alternate Base View picker, View Type switcher, Master-Detail expansion, Unified View Studio, sharing, and the tabbed Record Inspector Drawer — behaves identically everywhere:

- Persistent split layout via `<mj-split-pane>` saved in `UserInfoEngine` (`mj.dataExplorer.layout.v1`, never `localStorage`).
- Full URL query-param round-trip (`viewId`, `viewType`, `filter`, `recordId`) via `NavigationService`.

---

## 2. Spreadsheet-Grade Grid, Clean Headers & FLS/RLS Inline Editing

### Clean Default Grid Chrome & Navigation

By default, grids open with **clean, uncluttered column headers** (per-column client filter rows are OFF by default so data breathes; power users can toggle column filtering on demand in the Grid Property Sheet) and a subtle **pulsing discovery dot** on **Configure View** when a dataset has unconfigured Master-Detail relationships ready to unlock:

![Clean Grid Headers — Per-column client filters OFF by default with clean typography and pulsing discovery indicator on Configure View](assets/viewing-and-queries/grid-clean-headers.png)

- **Spreadsheet Navigation & Menus**: Full keyboard arrow/Tab/Enter navigation, multi-cell range selection, TSV copy/paste, column pinning/auto-sizing, sticky column-totals footer, `+ Quick-add` row, and rich context menus (`GridContextMenuComponent`).
- **Inline FK Picker**: Foreign-key cells open `<mj-grid-fk-cell-editor>` / `<mj-grid-fk-picker>` with live search and instant entity linking.

### `GridEditSessionCore`, Explicit `Select` Mode & `Entity.BulkUpdateField` (RO-3)

`GridEditSessionCore` (`@memberjunction/viewing-core`) validates edit eligibility per field against `EntityInfo.CanUpdate` and `GetDeniedUpdateFields(user)` (FLS) and tracks dirty cells with optimistic UI and concurrency checks.

- **Clean `Select` / `Done` Multi-Select Toggle (`allowMultiSelect`)**: Row selection checkboxes remain **hidden at rest** so grids stay uncluttered. Clicking **Select** in the toolbar reveals multi-row checkboxes and selection controls; clicking **Done** exits selection mode cleanly. `GridViewConfigSpec.allowMultiSelect` defaults to `true` on top-level grids (`Depth === 0`) and `false` on nested Master-Detail sub-grids (`Depth > 0`).
- **Server-Side `Entity.BulkUpdateField` Remote Operation (RO-3)**: Multi-row bulk edits (`<mj-grid-bulk-action-bar>` + `<mj-grid-bulk-edit-dialog>`) invoke the typed `Entity.BulkUpdateField` Remote Operation (`@memberjunction/viewing-core` + `@memberjunction/server`, `RequiredScope = 'entity:update'`). On the server, `EntityBulkUpdateFieldServerOperation` enforces entity permissions, FLS (`GetDeniedReadFields` / `GetDeniedUpdateFields`), RLS via `BaseEntity.InnerLoad(CompositeKey)`, chunked `TransactionGroup` commits (up to `MAX_REMOTE_BULK_UPDATE_RECORDS = 5000`), built-in `RecordChange` history, and live RO-3 progress updates.
- **In-Place Page Reload (`PreservePage: true`)**: After bulk edit completes, `EntityViewerComponent.Refresh({ PreservePage: true })` reloads the active page in place without bouncing the user back to page 1.

![Clean Grid with Select/Done multi-select toggle and 3-row Bulk Edit powered by Entity.BulkUpdateField (RO-3)](assets/viewing-and-queries/grid-select-toggle-and-bulk-edit.png)

---

## 3. Declarative Grid Master-Detail Superpowers (Zero Code, Zero Migrations)

Any Grid — on a **User View** *or* a **Stored Query** — can expand rows inline into rich, multi-tab or stacked detail panels with **zero custom components and zero database migrations**.

### Pixel-Aligned Tree-Branch Rail & Snug Auto-Height Nesting

The L1 `MJGridController` (`@memberjunction/display-core/dom`) renders a **`0px`-aligned collapsible tree-branch gutter rail** directly under the parent row's expand chevron (`▼`) with a clean resting dot (no noisy `L1`/`L2` text pills), click-anywhere-on-rail collapse, and dressed-up entity/contribution/query tab icons. Every nested detail panel observes its unconstrained inner height so sibling rows stay visible immediately underneath:

![People 360 — Tabbed Master-Detail with 0px-aligned dot tree-branch rail, 7 dressed-up tab icons, live Membership Status Query tab, and 6 sibling people right underneath](assets/viewing-and-queries/master-detail-people360-query-tab.png)

### Live 3-Tier Relational Nesting & Stacked Order Cards

Nest grids inside grids to arbitrary depth (guarded by the L0 generalized cycle & depth guard, default `maxDepth: 5`, hard cap `10`). Watch **`People → Order History → Order Line Items`** step cleanly across two nested tree rails while keeping 3 sibling orders visible right underneath:

![3-Tier Relational Nesting — People to Order History to Order Line Items with stepped tree-branch rails and snug auto-measured heights](assets/viewing-and-queries/master-detail-3tier-snug-nesting.png)

Or switch the detail layout from **`tabs`** to **`stacked`** for instant card-plus-grid overviews like **Orders & Line Items**:

![Orders and Line Items — Stacked Order Summary Card plus Inline Order Line Items Grid](assets/viewing-and-queries/master-detail-orders-line-items.png)

### 3-Level Recursive `ParentID` Self-Hierarchy

Self-referencing entities (such as `MJ: Query Categories`, organizational trees, or WBS tasks) expand recursively down `ParentID` with stepped tree-branch rails at every level:

![Recursive ParentID Self-Hierarchy — 3-level nested expansion with stepped tree-branch rails and folder icons](assets/viewing-and-queries/master-detail-recursive-hierarchy.png)

### Entity-Bound Record Dashboards Inside Grid Row Expansion (`kind: 'dashboard'`)

Any Grid row — on a **User View** or a **Stored Query** — can expand inline into a full **Entity-Bound Record Dashboard** (`GridDetailDashboardPanelConfig`, `type: 'dashboard'` / `kind: 'dashboard'`), rendering side-by-side **Combo Charts, Pivot Tables, Related Grids, and Form Contributions** inside the expanded row with zero custom code:

- **Direct PK & Outbound FK Binding**: Omit `sourceForeignKeyField` to bind the expanded row's own `CompositeKey` (single or composite PK, e.g., *Member 360* on `People` or *Organization 360* on `Organizations`). Set `sourceForeignKeyField` (e.g., `'BillToPersonID'` on `Order Headers`) to bind a related entity's Record Dashboard — `ViewerQueryPlanner` automatically projects hidden FK columns so FK-bound dashboards resolve even when the FK column is hidden from the visible grid.
- **Zero-Cycle Host & Recursion Guard**: `DashboardDetailHostComponent` mounts `<mj-dashboard-viewer>` lazily through the decoupled `MJ_GRID_DASHBOARD_DETAIL_RENDERER` / `BaseGridDashboardDetailDriver` contract (zero circular dependency between `ng-data-viewer` and `ng-dashboard-viewer`). `visitedDashboardIds` (`UUIDSet`) and `maxDepth` prevent recursive dashboard-in-grid loops.
- **Draggable Bottom Splitter & Zero-Animation Tabs**: Users can drag (or keyboard-nudge / double-click reset) the bottom resize splitter of any expanded row; preferred row height persists per entity in `UserInfoEngine.Instance` (never `localStorage`), and tab switching renders instantaneously without layout-jank transitions.

![Member 360 Record Dashboard inside Grid Row Expansion (Dark) — Side-by-side Combo Chart, Medals Pivot, Course Enrollments, and 8 tabs including MoreCheese Membership](assets/viewing-and-queries/row-expansion-member360-dashboard-dark.png)

![Member 360 Record Dashboard inside Grid Row Expansion (Light) — Full semantic design-token parity across embedded ViewParts, charts, pivots, and form panels](assets/viewing-and-queries/row-expansion-member360-dashboard-light.png)

![Organization 360 Insights Record Dashboard inside Grid Row Expansion — Direct PK binding on Organizations](assets/viewing-and-queries/row-expansion-org360-dashboard.png)

![Order Headers FK-Bound Customer 360 Insights inside Grid Row Expansion — Automatic BillToPersonID outbound FK projection](assets/viewing-and-queries/row-expansion-order-customer360-fk.png)

> **See [`DASHBOARD_BEST_PRACTICES.md`](DASHBOARD_BEST_PRACTICES.md#entity-bound-record-dashboards) for authoring `BoundEntityName` Record Dashboards, the `Record dashboards` gallery tab, Generic Entity Record Picker, and `Scope = 'Global'` read-only sharing.**

### Live Form Contributions Inside Grid Rows (`BaseFormDetailContributionDriver`)

MemberJunction already ships **~100 compiled `BaseFormPanel` Form Contributions** across MJ Core, BizApps, and domain apps (such as More Cheese's `PersonMembershipPanel`) plus DB-driven metadata widgets. Via the decoupled **`BaseFormDetailContributionDriver`** contract (eliminating any circular dependency between `@memberjunction/ng-data-viewer` and `@memberjunction/ng-base-forms`), **any Form Contribution can now mount directly inside an expanded Grid row**:

![Live BizApps Form Contribution Inside a Grid Row — Franek Abreu expanded to MoreCheese Membership Form Panel with AI Renewal Probability](assets/viewing-and-queries/master-detail-form-contribution.png)

### 4-Channel Inbound-FK Discovery & Any Saved View Across All 13 Modalities

`DiscoverInboundRelationships(entity, provider)` (`@memberjunction/viewing-core`) automatically discovers **every** inbound relationship across four channels:

1. **1:N & M:N Related Entities** (`EntityInfo.RelatedEntities`, regardless of `DisplayInForm`)
2. **Physical Inbound FKs** across `provider.Entities` (`field.RelatedEntityID === entity.ID`)
3. **Multi-FK OR Groups** (e.g., `Order Headers` exposing `BillToPersonID`, `ShipToPersonID`, AND combined **`Any (BillTo OR ShipTo)`**)
4. **Polymorphic Inbound FKs** (`field.EntityIDFieldName` — e.g., `MJ: Tagged Items`, `MJ: File Entity Record Links`, `MJ: Record Changes`)

Pair any discovered relationship with **any accessible Saved `MJ: User View`** (`savedViewId`) and inherit its saved display modality — or override it to **any of the 13 modalities**! Below, *Franek Abreu*'s expanded row renders a **Multi-FK Saved Combo Chart** (`Order Revenue (Saved Chart)`) inline:

![Multi-FK Saved Combo Chart Inside a Grid Row — Order Revenue Saved Chart rendering Franek Abreu's 5-month TotalGross and Avg Order Value Combo Chart inline](assets/viewing-and-queries/master-detail-saved-combo-chart.png)

### Zero-Code Configuration in the Property Sheet + Discovery Spotlight

In the Grid Property Sheet (**Row Expansion**), click **`+ Form Contribution`**, **`+ Related Entity View`** (badged `1:N`, `M:N`, `Multi-FK`, `Polymorphic`), **`+ Related Query`**, or **`+ Record Overview`**, pick an optional Saved View and Display Modality, and save. First-time users are guided by a one-time `UserInfoEngine`-persisted **Discovery Spotlight**:

![Grid Property Sheet Row Expansion — Form Contribution picker, Related Entity View badges, Saved View dropdown, and Display As across all 13 modalities](assets/viewing-and-queries/master-detail-propsheet-config.png)

![One-Time UserInfoEngine Master-Detail Discovery Spotlight inside the Grid Property Sheet](assets/viewing-and-queries/master-detail-discovery-banner.png)

---

## 4. "Just Ask" AI View Modification, Filter Pills & Alternate Base Views

### FLS-Safe "Just Ask" View Modification Bar (`<mj-ai-filter-bar>`)

Type plain English in the **"Just Ask"** bar on any entity view — MJ's `SmartFilterPreviewResolver` (`PreviewSmartFilter`) runs server-side with **caller FLS stripping** (fields in `GetDeniedReadFields(user)` are removed before the prompt ever reaches the LLM) and updates filters, sorting, and view-type configuration live with zero SQL required:

![Just Ask on People — "people in CA" returning 331 records](assets/viewing-and-queries/just-ask-people-ca.png)

![Just Ask on Order Headers — "orders over 500 sorted by total descending" returning 393 records](assets/viewing-and-queries/just-ask-orders-over-500.png)

![Just Ask on Tasks — "open tasks" returning 65 records](assets/viewing-and-queries/just-ask-tasks-open.png)

![Just Ask on Organizations — "organizations in the United States" returning 301 records](assets/viewing-and-queries/just-ask-orgs-us.png)

### Visual Filter Pill Bar & Structured Filter Builder (`FilterPillAdapter`, `<mj-filter-pill-bar>`, `<mj-filter-builder-dialog>`)

Every active filter — whether authored via "Just Ask", the visual `<mj-filter-builder-dialog>`, or a saved view — renders as interactive, removable pills via `FilterPillAdapter` (`@memberjunction/viewing-core`). Click any pill to edit its operator/value or click **Clear all** to reset cleanly.

### Inline Alternate Base View Selector

Entities declaring `MJ: Entity Alternate Base Views` (see [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md)) expose an inline Alternate Base View selector directly in the workspace toolbar, letting views switch cleanly between optimized read projections while preserving FLS and keyset pagination.

---

## 5. Form-Section Record Inspector Drawer & Zero-Cycle Driver Architecture

Clicking any record in Data Explorer (or any embedded modality) opens the slide-in **`RichRecordInspectorDrawerComponent`** — a tabbed inspector showing live entity form sections, related counts, comments, and quick-edit controls without leaving your view.

To keep `@memberjunction/ng-entity-viewer` and `@memberjunction/ng-data-viewer` completely free of circular dependencies on `@memberjunction/ng-base-forms`, both the **Record Inspector Drawer** (`BaseRecordDrawerDriver`) and **Grid Master-Detail Form Contributions** (`BaseFormDetailContributionDriver`) register via MJ's `@RegisterClass` runtime driver seam.

---

## 6. Pluggable ViewTypes (13+ Modalities), Pivot Formatting, Geo-Maps & Multi-Tab Drill-Down

### All 13+ Built-In Display Modalities (`@memberjunction/display-core` + `MJ: View Types`)

Every display modality shares **one L0 projection engine** and **one L1 vanilla DOM controller** (`@memberjunction/display-core/dom`) wrapped identically by Angular (`L1A` / `L2A`) and React (`L1R`), persisted in `UserView.ViewTypeID` / `Query.ViewTypeID` + `DisplayState`:

| # | Modality | L0 Projection Engine | L1 Vanilla Controller | Highlights & Availability Gate |
|---|---|---|---|---|
| 1 | **Grid** | `GridFormattingEngine`, `master-detail.engine` | `MJGridController` | Always available; clean headers (per-col filters OFF by default), FLS inline/bulk editing, sticky totals, **0px-aligned Master-Detail** (Form Contributions, Saved Views, Queries, 3-tier & recursive nesting) |
| 2 | **Cards** | `CardTemplateEngine` | `MJCardGalleryController` | Always available; Magazine / Masonry / Compact layouts, cover/metric/badge field roles, grouping, batch bar |
| 3 | **Kanban** | `KanbanGroupingEngine`, `KanbanBoardStateMachine` | `MJKanbanController` | Shared with `bizapps-tasks`; horizontal swimlanes, WIP bands, numeric column KPIs, collapsed rails, inline `+ Add`, optimistic FLS drag-and-drop |
| 4 | **Chart** | `ChartSeriesEngine`, `drilldown-tabs.engine` | `MJChartController` | 9 chart types (Bar, Stacked, H-Bar, Line, Area, Donut, Pie, **Dual-Axis Combo**, **Scatter w/ OLS trendline**), date bucketing, Top-N + `"Other"`, **full-height layout + color-matched multi-tab drill-down below** |
| 5 | **Pivot** | `PivotAggregatorEngine`, **`pivot-conditional-format.engine`** | `MJPivotController` | Collapsible Field Wells, multi-level subtotals, `% of Row/Col/Grand Total`, **L0–L5 Declarative Conditional Formatting** (color scales, per-column data bars, value ranges, medal/status icon sets), `.xlsx`/`.csv` matrix export |
| 6 | **Timeline** | `TimelineProjectionEngine` | `MJTimelineController` | Date field present; **Centered Alternating Split Timeline** default (with connector ticks) + compact vertical feed, honoring `titleField` / `subtitleField` / `descriptionField` |
| 7 | **Gantt** | `gantt-calendar.engine`, `GanttCpmEngine`, `GanttWbsEngine` | `MJGanttController` | **100% Pure MJ Gantt** (zero third-party `dhtmlx-gantt`!): deterministic Critical Path Method (CPM), WBS rollups, dependency links, drag-to-reschedule/resize, fit-all ticks |
| 8 | **Calendar** | `CalendarPlacementEngine` | `MJCalendarController` | Date field present; Month / Week / Day / **Agenda**, continuous multi-day spanning bars, anchored `+N more` popover, mini-month sidebar, drag-to-reschedule |
| 9 | **Map** | `SpatialFilterEngine` + **`@memberjunction/geo-maps`** | `MJMapController` | Geo/country/state/coordinate fields; **Real GeoJSON Regions Choropleth**, **Canvas Heatmap**, **Points & Zoom-Aware Clusters**, spatial lasso drill-down |
| 10 | **Cluster** | `ClusterGeometryEngine` | `MJClusterScatterController` | Vectorized `MJ: Entity Documents`; K-Means/DBSCAN semantic scatter, 2D convex hulls, LLM cluster labels, Save Cluster as MJ List |
| 11 | **Tag Cloud** | `TagCloudEngine` | `MJWordCloudController` | Weights `MJ: Tagged Items` or any categorical/delimited column by `count`/`sum`/`avg` with click-to-drill-down tabs |
| 12 | **Graph** | `GraphLayoutEngine` | `MJGraphController` | Interactive force/radial node-link relationship exploration with zoom/pan, node focus, and edge filtering |
| 13 | **Hierarchy** | `HierarchyLayoutEngine` | `MJHierarchyController` | Self-referencing org-charts & WBS tree layouts with orthogonal connectors, zoom, and collapse/expand |
| + | **TreeView** | `HierarchyLayoutEngine` | `MJTreeController` | Accessible keyboard-navigable hierarchical tree primitive (`@memberjunction/ng-trees` / `<TreeView />`) |

> **Reading the engine column:** PascalCase names (`ChartSeriesEngine`) are exported classes. Lowercase dotted names (`master-detail.engine`, `drilldown-tabs.engine`, `pivot-conditional-format.engine`, `gantt-calendar.engine`) are modules under `packages/UI/display-core/src/engines/` that export plain functions and constants, so there is no class of that name to import.

### Visual Showcase Across More Cheese Modalities

#### Next-Gen Pivot Studio — Declarative L0–L5 Conditional Formatting (Light & Dark!)

Pivot tables support full declarative formatting persisted in `DisplayState`: **continuous color scales**, **column-specific data bars**, **explicit value-range buckets**, and **semantic icon sets** (medals, arrows, traffic lights, ratings) — all rendered via semantic `--mj-*` design tokens in both Light and Dark themes:

![Pivot Conditional Formatting — Dark Mode Column-Specific Data Bars and Medal Icons](assets/viewing-and-queries/pivot-dark-databars-icons.png)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/viewing-and-queries/pivot-dark-heatmap-icons.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/viewing-and-queries/pivot-light-heatmap-icons.png">
  <img alt="Pivot Conditional Formatting — Value-Range Heatmap and Medal Icons (adapts automatically to Light and Dark themes)" src="assets/viewing-and-queries/pivot-light-heatmap-icons.png">
</picture>

![Pivot Conditional Formatting Property Sheet — Configuring color scales, data bars, ranges, and icon sets](assets/viewing-and-queries/pivot-formatting-propsheet.png)

#### Spatial Map Studio — `@memberjunction/geo-maps` Choropleth, Canvas Heatmap & Points

Powered by `@memberjunction/geo-maps` with real GeoJSON country & US state boundaries, zero unmatched sea-dot artifacts, and smooth canvas heatmap rendering:

![Map Regions Choropleth — 28 Real GeoJSON Country Polygons on More Cheese Members](assets/viewing-and-queries/map-regions-choropleth.png)

![Map Canvas Heatmap — Member and Organization Spatial Density](assets/viewing-and-queries/map-canvas-heatmap.png)

#### Combo Chart + Full-Height Layout & Color-Matched Multi-Tab Drill-Down

Clicking any bar, pie slice, or pivot cell opens a **color-matched drill-down tab** right below the visualization inside `MJDrilldownTabsPaneController` (supporting multiple pinned comparison tabs, SQL date-bucket drill-down, and clean full-height restoration on **Clear All**):

![Combo Chart — Full Height plus Multi-Tab Color-Matched Drilldown Pane Below Chart](assets/viewing-and-queries/chart-combo-multitab-drilldown.png)

#### Split Timeline, Unified Kanban, Cards, Calendar, Gantt, Cluster & Tag Cloud

![Centered Alternating Split Timeline — Saved Query Version History with Connector Ticks](assets/viewing-and-queries/timeline-split-centered.png)

![Unified Kanban Board — Shared L0/L1 Kanban with Swimlanes, KPIs, and Optimistic Drag-and-Drop](assets/user-views-v2/kanban-unified-board.png)

![Cards Magazine View — Cover, Metric, Badge, and Footer Field Roles](assets/user-views-v2/cards-magazine-view.png)

![Unified Pure MJ Gantt — CPM Critical Path, WBS Swimlanes, and Drag-to-Reschedule](assets/user-views-v2/timeline-gantt-swimlanes.png)

![Calendar Month and Agenda View — Multi-Day Spanning Bars and Mini-Month Sidebar](assets/user-views-v2/calendar-month-agenda.png)

![Semantic Cluster View — Matching deterministic geometric shape legend (5 distinct marker shapes), top-layered non-overlapping semantic badge pills, and click-to-inspect record selection](assets/viewing-and-queries/cluster-view-shape-legend-badges.png)

![Weighted Tag Cloud — Interactive Click-to-Drill-Down](assets/user-views-v2/tag-cloud-drilldown.png)

### Universal Live & Frozen Embeds in MJ Docs, MJ Sheets & MJ Slides

Saved `MJ: User Views` (across **all 13+ modalities**), Saved Queries, `ComponentSpec`s, Spreadsheets, Docs, Slides, and Whiteboards share one universal embedding contract (`EmbedContractSpec` in `@memberjunction/viewing-core`) and one L2 frame component (`<mj-artifact-embed-frame>` in `@memberjunction/ng-artifacts`):

- **Live Rendering**: Mounts `<mj-entity-viewer>` directly with a compact `Config` (`CompactEntityViewerConfig` on `ArtifactEmbedFrameComponent`) plus the view's `ViewTypeID` and `DisplayState` (plus optional per-embed `ViewTypeOverride`).
- **HMAC-Verified Frozen Snapshots**: Clicking **Freeze Snapshot** (or entering Slides Presentation Mode) captures both the HMAC-signed data snapshot and frozen visual configuration.

![ICF Brand Kit Slide Deck with Live Embedded Stacked-Bar Chart View — Full interactive visualization inside MJ Slides](assets/viewing-and-queries/icf-brand-kit-slide-deck-live-embed.png)

![ICF Research Document with Live Embedded Pie Chart View — Live MJ User View rendered inline inside MJ Docs](assets/viewing-and-queries/icf-doc-live-embedded-view.png)

### Per-View-Type Persistence & Authoring Custom ViewTypes

- **Persistence**: `UserView.ViewTypeID` stores the active modality, while `UserView.DisplayState.viewTypeConfigs` preserves each modality's configuration independently when switching views.
- **Metadata-Driven Studio (`MJ: View Types.Configuration`)**: Each `MJ: View Types` record declares `PropertySheetMode` (`'unified'` | `'custom'`), `PropSheetTabs`, `DefaultPreviewSvg`, and `PreviewMotifs`.
- **Creating a Custom ViewType**: Implement `IDataRenderer` / `IViewRenderer<TConfig>`, optionally provide `IViewPropSheet<TConfig>`, register via `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')`, and sync `metadata/view-types/.view-types.json`. See [`VIEW_TYPE_PLUGINS.md`](../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md).

---

## 7. Bidirectional View ↔ Query Interoperability

User Views and Stored Queries now connect seamlessly in **every direction** — backed by `@memberjunction/viewing-core`'s Four-Grain Row Analyzer (`G1a` / `G1b` / `G2` / `G3`), `DiscoverDrilldownTargets`, and dual-dialect `PlatformSQL` / `RunQuery` Binding Compilers:

- **View → Query:** Expand any `People` row into a live parameterized Query (`Membership Status (Query)`, inheriting its saved Chart/Pivot/Grid display).
- **Query → Saved View:** Expand any row in `Canonical Member Directory` into `Order History (6)` with live `PlatformSQL` filter binding (`=`, `IS NULL`, half-open `[Start, End)` date buckets).
- **Query → Form Contribution:** Mount any BizApps/Core `BaseFormPanel` inside a Query row via `entityAnchor`.
- **Query → Child Query:** Pass row fields, date ranges, AND active **`parent-param`** runtime filters down multi-level analytical chains.
- **All-Modality `drilldownTarget`:** Click any Chart bar or Pivot cell on an aggregated Query to jump directly into a connected View or child Query (or click **`Connect a Detail View or Query →`** to wire one in seconds).

> **Read the complete visual guide, Query Builder walkthrough, and Binding Algebra reference in [`QUERIES_AND_DISPLAY_GUIDE.md`](QUERIES_AND_DISPLAY_GUIDE.md).**

---

## 8. WCAG 2.1 AA Accessibility & Canonical Keyboard Map

The **14 L1 vanilla DOM display controllers** in `@memberjunction/display-core/dom` are built to a **WCAG 2.1 AA** target. Automated checks cover part of that target and the rest needs manual verification, so read this section as a description of what is built and what is tested. It is not a conformance statement.

### What is built

- **Shared live announcer** (`AnnounceLive` / `EnsureLiveAnnouncerRegion` in `@memberjunction/ui-primitives-core`, reached from widgets through `AnnounceViaSharedRegion` in `display-core/dom`): controllers announce state changes such as sorts, row expansion, Kanban card moves, and Gantt reschedules through two document-level regions, one `polite` (`role="status"`) and one `assertive` (`role="alert"`), instead of one region per widget. They are two separate nodes on purpose: switching `aria-live` on a single node at runtime is not announced reliably across screen readers.
- **Canonical keyboard map** (`WIDGET_KEYBOARD_MAP` in `@memberjunction/display-core`): one `WidgetKeyboardSpec` per widget (Grid, Cards, Kanban, Chart, Pivot, Timeline, Gantt, Calendar, Map, Cluster, Tag Cloud, Graph, Hierarchy, Tree) declaring its ARIA roles and key bindings. Bindings are defined per widget, not as one uniform set, so read the map (or render it with `FormatWidgetKeyboardMarkdown()`) for the exact keys a widget supports.
- **Roving tabindex and focus helpers** (`SetRovingTabIndex`, `MoveRovingFocus`, `FocusElementWithClearance` in `dom/dom-a11y.ts`), with `:focus-visible` rings defined per widget in `packages/UI/display-core/styles/widgets/*.css`.
- **Accessible data tables** (`BuildAccessibleDataTable` in `dom/dom-a11y.ts`): a screen-reader table that backs visual-only canvas/SVG output. The Map, Cluster, Hierarchy, and Gantt controllers call it directly. Chart, Graph, and Tag Cloud get theirs through `BaseDisplayController.RenderVisualA11yHost()`, which wraps the same helper (Cluster uses both paths).

### What is verified automatically

- **`src/dom/__tests__/a11y-all-widgets.test.ts`** runs `axe-core` in jsdom against all 14 controllers as part of the package's `vitest` suite (`pnpm test` in `packages/UI/display-core`). The Grid is mounted with `UseSemanticTable: true`, so this run checks the semantic-table rendering, not the default AG Grid path.
- **`tests/playwright/display-a11y.spec.ts`** runs `@axe-core/playwright` in a real browser, in both Light and Dark themes, against 13 of the 14 controllers: Map has a mount case in the spec but is missing from its widget list, and the Grid is again mounted with `UseSemanticTable: true`. The same spec has narrower checks for a subset of widgets: 320px reflow (7 widgets), WCAG 1.4.12 text spacing (5), `prefers-reduced-motion` (Graph), and `forced-colors` (Cards). It runs through `pnpm run test:e2e` in `packages/UI/display-core` and is not part of PR CI today.

### What is not verified automatically

- **Color contrast.** Both axe runs disable the `color-contrast` rule, so text contrast (WCAG 1.4.3) and non-text contrast (1.4.11) have to be checked by hand in each theme.
- **Page-level rules in jsdom.** The jsdom run also disables `region`, `landmark-one-main`, `page-has-heading-one`, and `bypass`, because a widget mounted alone has no page around it. The host application owns those.
- **Everything automated rules cannot see.** axe detects only a subset of WCAG 2.1 AA failures. Screen reader output, focus order, reflow, and zoom inside a real host page, and whether an announcement is actually useful all need manual testing with assistive technology.

---

## 9. Cross-Framework `L0 → L5` Forms & DEV-Only Layer X-Ray (`Ctrl+Shift+L`)

### Zero-CodeGen Cross-Framework Forms (Angular, React & Svelte)

The exact same `L0 → L5` layering philosophy powers MemberJunction's next-generation Forms stack (`@memberjunction/forms-core` [L0] → `@memberjunction/entity-forms-core` [L2] → `@memberjunction/ng-base-forms` [L3A] / `@memberjunction/forms-react` [L2R] / `@memberjunction/forms-svelte` [L2S]):

- All **562+ generated Angular forms**, **174 custom `*Extended` forms**, and **~100 `BaseFormPanel` Form Contributions** continue running with zero breaking changes.
- **React and Svelte apps get all 562+ entity forms on Day 1** with zero per-entity generated files via metadata-driven `MJFormSchemaAdapter` — complete with Left-Nav chrome, live related-entity counts, clickable FK pills, validation, and save/delete orchestration:

![Zero-CodeGen Live React EntityForm on More Cheese Order Headers — Left-Nav rail, live related-entity counts, clickable FK pill, and Edit/Delete toolbar](assets/viewing-and-queries/react-entity-form-morecheese-orders.png)

> **See [`FORMS_ARCHITECTURE_GUIDE.md`](FORMS_ARCHITECTURE_GUIDE.md) for the complete Forms architecture, React & Svelte usage, and Form Contributions guide.**

### DEV-Only 10px Nested `L0 → L5` Layer X-Ray (`Ctrl+Shift+L`)

Press **`Ctrl+Shift+L`** (in DEV mode) on **either** Angular MJExplorer *or* any React host using `@memberjunction/display-core/dom` to toggle live **10px nested architectural X-Ray frames** with color-coded inside top-strip labels (`L5` → `L3A`/`L2R` → `L2A` → `L1A`/`L1R` → `L1`) and an interactive Legend HUD — then press `Ctrl+Shift+L` again for pixel-identical zero-padding snap-back!

![Angular MJExplorer 10px Nested Layer X-Ray — L3A to L2A to L1A to L1 frames with Legend HUD](assets/viewing-and-queries/xray-angular-explorer.png)

![React Display Showcase (L5R) — Live MJAPI DataGrid, all 13+ modalities, and zero-CodeGen EntityFormDrawer in pure React + Vite](assets/viewing-and-queries/react-display-showcase-live.png)

![React Display Showcase 10px Nested Layer X-Ray (Ctrl+Shift+L) — Live L5 to L2R to L1R to L1 architectural boundaries over EntityFormDrawer and DataGrid](assets/viewing-and-queries/react-display-showcase-layer-xray.png)

![React Display Showcase — Live MJAPI DataGrid automatically inheriting the exact same L1 0px-aligned tree-branch Master-Detail rail](assets/viewing-and-queries/react-showcase-master-detail-gutter.png)

---

## 10. Granular Sharing, Categories & Share Notifications

### Three-Layer Access Gate & `<mj-view-sharing-panel>`

A shared view enforces three independent security layers:

1. **View-Level Sharing (`MJ: Resource Permissions`)**: `<mj-view-sharing-panel>` embeds `<mj-resource-permissions>` (`@memberjunction/ng-shared-generic`) with post-save transactional persistence (`ViewSaveEvent.PersistSharingChanges()` runs strictly after cancelable `BeforeViewSave` passes and `view.Save()` succeeds), automatic `IsShared = true` sync, and a one-click **Share with UI Role** shortcut.
2. **Entity & Row-Level Security**: The recipient must hold `CanRead` on the target entity, and `RunView` applies the entity's RLS `WhereClause`.
3. **Field-Level Security**: `ViewerQueryPlanner`, `FilterPillAdapter`, and all 13 projection engines enforce `GetDeniedReadFields(user)` for the viewer, never the author.

### Share Notifications & User View Categories

- **In-App Share Notifications (`MJ: User Notifications`)**: Granting a `'User Views'` share dispatches through `CreateShareNotification` (`@memberjunction/notifications`), linking recipients directly to `/resource/view/:viewId`.
- **User View Categories**: `<mj-view-selector>` groups saved views under `MJ: User View Categories`, editable inside Unified View Studio (`<mj-view-config-panel>`).

![Unified View Studio with Sharing tab, granular Resource Permissions, Share with UI Role, and User View Category selector](images/user-views/sharing-and-categories.png)

---

## 11. First-Class Cross-Stack `ComponentSpec` (TSX / JSX) Platform

```mermaid
flowchart LR
    VC["@memberjunction/viewing-core\n(L2 Runtime)"]
    IC["@memberjunction/interactive-component-types\n(SimpleViewingUtilities & DataRequirements)"]
    RL["@memberjunction/react-linter\n(.d.ts Synthesis & Strict TSX Checks)"]
    RR["@memberjunction/react-runtime\n(Babel TSX/TS Compiler & CreateViewingUtilities)"]
    NR["@memberjunction/ng-react\n(BridgeDataProvider & ComponentAccessPolicy)"]
    MC["Host props.displays & MJ: Components\nDataViewer · UserViewViewer · QueryViewer\nDataGrid · CardGallery · KanbanBoard · PivotTable · EntityDataGrid"]

    VC --> RR
    IC --> RL
    IC --> RR
    RL --> RR
    RR --> NR
    NR --> MC
```

- **Pure-TS Utility Parts (`language: 'ts'`, `type: 'utility'`)**: Compiled and type-checked under `strict: true` and `erasableSyntaxOnly: true` for reusable non-UI TypeScript helper parts.
- **Default-Deny `dataRequirements.views` Allowlist & Host-Side FLS**: Inside `<mj-react-component>`, `utilities.views` enforces fail-closed allowlists and strips caller-denied FLS columns on every fetch.
- **Full TSX/JSX Authoring Recipes**: See **[`VIEWING_COMPONENTS_API_GUIDE.md`](VIEWING_COMPONENTS_API_GUIDE.md#4-authoring-first-class-componentspec-tsx--jsx-components)**.

---

## 12. AI Agent Integration (`Query Builder`, Shared SQL Viewer & Live Explorer Tools)

- **Query Builder Actions (`@memberjunction/core-actions`)**: `Create User View`, `Update User View`, `List User Views`, and `Get View Type Schema` let AI agents create and refine saved views across all 13+ modalities and render live inline `Data` artifacts in Chat.
- **Shared SQL Viewer (`<mj-query-sql-viewer>`)**: Highlights and hyperlinks every `{{query:"..."}}` composition token with clickable inline breadcrumb inspection across Query Browser, Query Form, Info Panels, and Artifacts.
- **Live Data Explorer Agent Context & Client Tools**: `DataExplorerDashboardComponent` and `UserViewResource` publish live selection/view/pagination context via `NavigationService.SetAgentContext` and register client tools (`BuildDataExplorerAgentTools`).

---

## 13. Performance Architecture (`WireFormat: 'columnar'` & `AfterKey`)

`ViewerQueryPlanner` (`@memberjunction/viewing-core`) optimizes every viewer fetch across four axes:

```mermaid
flowchart LR
    IN["Viewer State\nEntityInfo + ViewEntity + ActiveRenderer\nSortState + Page + EndKey + CountFingerprint"] --> PLAN["ViewerQueryPlanner.Plan"]
    PLAN --> F["1. Field Narrowing\nGetRequiredFields + ComputeFieldsList\nminus DeniedReadFields"]
    PLAN --> W["2. Columnar Wire\nWireFormat: 'columnar'\n(schema once + tuple rows)"]
    PLAN --> K{"3. Pagination Strategy\nSingle PK & PK-only OrderBy & AfterKey?"}
    K -->|Yes| SEEK["AfterKey Keyset Seek\nO(log N) stable paging"]
    K -->|No| OFF["StartRow OFFSET Fallback\n(composite PK / non-PK sort)"]
    PLAN --> C{"4. Count Memoization\nCountFingerprint unchanged?"}
    C -->|Yes| SKIP["SkipTotalRowCount: true"]
    C -->|No| COUNT["Count rows on page load"]
```

1. **Columnar Wire Format (`WireFormat: 'columnar'`)**: Sends column names once plus compact tuple rows over GraphQL.
2. **Renderer-Scoped Field Narrowing**: Fetches only the fields needed by the active modality plus primary keys, excluding FLS-denied fields.
3. **Keyset Pagination (`AfterKey`)**: Promotes forward paging automatically to `O(log N)` keyset seek when single-PK ordered.
4. **Count-Fingerprint Memoization**: Sets `SkipTotalRowCount: true` on sequential page turns when filter/view fingerprint is unchanged.

---

## Related Guides & Package References

- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](QUERIES_AND_DISPLAY_GUIDE.md)** — Saved Query display modalities, Query Builder, Four-Grain Row Analyzer & Bidirectional Drill-Downs
- **[Data Explorer Command Studio Guide](DATA_EXPLORER_GUIDE.md)** — Operational UX and visual tour of Data Explorer
- **[Viewing Components & `ComponentSpec` API Guide](VIEWING_COMPONENTS_API_GUIDE.md)** — Complete L0–L3 API reference & TSX/JSX authoring recipes
- **[Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md)** — Form Contributions, `BaseFormPanel`, and cross-framework `L0 → L5` Forms
- **[UI Layering Guide](UI_LAYERING_GUIDE.md)** — `L0 → L5` architecture rules & `mj standards check`
- **[Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md)** — Persisting active view IDs and filters in Explorer URLs
- **[Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md)** — How column projections and filters respect caller FLS
- [`packages/UI/display-core/README.md`](../packages/UI/display-core/README.md) — L0/L1 Display Core & 14 Vanilla DOM Controllers
- [`packages/UI/viewing-core/README.md`](../packages/UI/viewing-core/README.md) — L2/L3 Viewing Runtime, Inbound FK Discovery & Interop Kernel
- [`packages/UI/display-react/README.md`](../packages/UI/display-react/README.md) — L1R React Display Widget Library
- [`packages/Angular/Generic/data-viewer/README.md`](../packages/Angular/Generic/data-viewer/README.md) — L2A `<mj-data-viewer>` & `<mj-master-detail-prop-sheet>`
- [`packages/Angular/Generic/entity-viewer/README.md`](../packages/Angular/Generic/entity-viewer/README.md) — L3A `<mj-entity-viewer>` & `<mj-view-workspace>`
- [`packages/Angular/Generic/query-viewer/README.md`](../packages/Angular/Generic/query-viewer/README.md) — L3A `<mj-query-viewer>` & `<mj-query-sql-viewer>`
- [`packages/React/display-showcase/README.md`](../packages/React/display-showcase/README.md) — L5R Live MJAPI React Display + Forms Showcase
