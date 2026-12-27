# Home App & Metadata Dashboards Guide

**The authoritative architecture, authoring, and training guide for MemberJunction's Home App, Card Grid widget canvas, Golden Layout multi-pane workbenches, Dashboards App, and cross-app pluggable widgets.** Includes six end-to-end role blueprints grounded in the **MoreCheese Association (International Cheese Federation)** reference OpenApp and a modular **MJ Academy** curriculum map.

> **Companion guides:** [`DASHBOARD_BEST_PRACTICES.md`](DASHBOARD_BEST_PRACTICES.md) (code-authored Angular `BaseResourceComponent` / `BaseDashboard` patterns and `BaseDashboardPart` registration), [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) (`MJ: User Views`, all 10 pluggable ViewTypes, FLS-safe Just Ask, and `ComponentSpec` viewing widgets), [`MJ_QUERY_LANGUAGE.md`](MJ_QUERY_LANGUAGE.md) (governed `MJ: Queries` and `{{query:"..."}}` composition), [`CHIEF_OF_STAFF_GUIDE.md`](CHIEF_OF_STAFF_GUIDE.md) & [`CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md`](CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md) (Primary Thread and Work Surfaces), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md), [`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md), and [`LAZY_LOADING_GUIDE.md`](LAZY_LOADING_GUIDE.md).

---

## Table of Contents

1. [Overview & Mental Model](#1-overview--mental-model)
2. [How the Home App Works (and Reusing the Canvas in Any App)](#2-how-the-home-app-works-and-reusing-the-canvas-in-any-app)
3. [Building Metadata Dashboards & Complete Part Type Reference](#3-building-metadata-dashboards--complete-part-type-reference)
4. [Six Real-World Persona Setups (MoreCheese Association Showcase)](#4-six-real-world-persona-setups-morecheese-association-showcase)
5. [Shipping Dashboards & Cross-App Widgets as Declarative Metadata](#5-shipping-dashboards--cross-app-widgets-as-declarative-metadata)
6. [MJ Academy Training Curriculum Mapping](#6-mj-academy-training-curriculum-mapping)

---

## 1. Overview & Mental Model

MemberJunction unifies **four complementary dashboard capabilities** under one metadata-driven substrate (`MJ: Dashboards`, `MJ: Dashboard Part Types`, `MJ: Components`, and `MJ: Dashboard User States`) so end users, administrators, analysts, and developers never maintain parallel silos:

| Capability | Primary Surface | Layout Engine | Best For | Authoring Model |
|---|---|---|---|---|
| **1. Home App & Card Grid Widget Canvas** | Home app (`HomeDashboardComponent`) **and any app that embeds `<mj-dashboard-viewer>`** | `layoutMode: 'card-grid'` (12-column responsive micro-grid) | Executive briefings, daily launchpads, role-based start pages, Bento-style overviews | 3-tier layered metadata (**Org Default → Role Layout → Personal Overlay**) + one-click **Pin to Home** |
| **2. Golden Layout Multi-Pane Dashboards** | Dashboards app (`DashboardEditorComponent`) & Home pinned dashboard viewer | `layoutMode: 'golden-layout'` (dockable tab stacks & splitters) | Dense analytical workbenches, side-by-side SQL/View/Artifact comparison, master-detail cross-filtering | Visual drag/dock layout stored losslessly in `MJ: Dashboards.UIConfigDetails` |
| **3. Dashboards App (`DashboardBrowser` + `DashboardEditor`)** | Top-level `Dashboards` application (`Library` & `Categories`) | Supports **both** `card-grid` and `golden-layout` | No-code dashboard authoring, category organization, favorites, sharing, cloning, AI-assisted layout editing | Self-service UI with `MJ: Dashboard Permissions` (`View` / `Edit` / `Owner`) |
| **4. Code-Authored `BaseResourceComponent` / `BaseDashboard`** | Dedicated app tabs (e.g., Data Explorer, Predictive Studio, AI Operations) | Custom Angular templates using CSS Flexbox/Grid + `<mj-page-layout>` | Specialized interactive workflows, bespoke editors, or state machines beyond composable parts | Angular TypeScript — see [`DASHBOARD_BEST_PRACTICES.md`](DASHBOARD_BEST_PRACTICES.md) |

### One Platform, Two Canvas Renderers, Five Part Types

Every metadata-driven dashboard (`MJ: Dashboards.Type = 'Config'`) and the Core Home Card Grid run through the **exact same** generic viewer (`<mj-dashboard-viewer>` in `@memberjunction/ng-dashboard-viewer`), the **exact same** Unified Part Gallery (`DiscoverPluggableWidgets`), the **exact same** Part Configuration Dialog (`<mj-dashboard-part-dialog>`), and the **exact same** Properties & Event Wires Engine (`DashboardPropertyResolver`).

```mermaid
flowchart TB
    subgraph Metadata["Metadata & Governance Substrate"]
        DASH["MJ: Dashboards\n(Type: Config | Code, Scope, UIConfigDetails)"]
        PT["MJ: Dashboard Part Types\n(View, Query, Artifact, WebURL, Component)"]
        COMP["MJ: Components Part Registry\n(Type = Widget, Published + Approved\nCompiled Angular & Runtime JSX/TSX)"]
        STATE["MJ: Dashboard User States\n(Personal Overlays, 20 Saved Versions, Thumbnails)"]
        SEC["Unified Security Layer\n(Entity RLS, Field-Level Security, Query Roles,\nMJ: Dashboard Permissions, UserInfoEngine)"]
    end

    subgraph Viewer["Unified Rendering Engine (@memberjunction/ng-dashboard-viewer)"]
        DV["mj-dashboard-viewer\n(Zero Router Coupling)"]
        CG["Card Grid Canvas\n(layoutMode: card-grid\n12-Col Micro-Grid + 3-Tier Layering)"]
        GL["Golden Layout Canvas\n(layoutMode: golden-layout\nDockable Tab Stacks & Splitters)"]
        WIRES["DashboardPropertyResolver\n(Properties, InputMappings, Event Wires)"]
    end

    subgraph Parts["5 Built-In Part Renderers (ClassFactory + Lazy Chunks)"]
        PV["ViewPanelRenderer\n(mj-entity-viewer: 10 ViewTypes)"]
        PQ["QueryPanelRenderer\n(mj-query-viewer: SQL + Params)"]
        PC["ComponentPanelRenderer\n(Compiled Angular OR Runtime ComponentSpec)"]
        PA["ArtifactPanelRenderer\n(mj-artifact-viewer-panel + Analyze)"]
        PW["WebURLPanelRenderer\n(Sandboxed iframe + URL Placeholders)"]
    end

    subgraph Surfaces["Explorer & Custom Application Surfaces"]
        HOME["Home App\n(Quiet View Mode, Customize, Pinned Shortcuts)"]
        DAPP["Dashboards App\n(DashboardBrowser + DashboardEditor)"]
        BIZ["Any Custom App / BizApp\n(Embeds mj-dashboard-viewer or mj-dashboard-editor)"]
    end

    DASH --> DV
    PT --> DV
    COMP --> DV
    STATE --> CG
    SEC -.->|Enforced on every read & write| Parts
    DV --> CG
    DV --> GL
    WIRES <--> Parts
    CG --> Parts
    GL --> Parts
    Parts --> PV
    Parts --> PQ
    Parts --> PC
    Parts --> PA
    Parts --> PW
    DV --> HOME
    DV --> DAPP
    DV --> BIZ
```

### When to Choose a Metadata Dashboard vs. Code-Authored `BaseDashboard`

| Question | Use Metadata Dashboard (`Type = 'Config'`) | Use Code-Authored `BaseResourceComponent` / `BaseDashboard` |
|---|---|---|
| Are you combining saved Views, Queries, AI Artifacts, Web embeds, or existing App Widgets? | **Yes — always start here.** Zero deployment required; admins and power users can evolve layouts live. | No — don't rebuild a View or Query grid in custom Angular. |
| Do different roles need tailored layouts or personal drag/resize customization? | **Yes — Card Grid 3-tier layering** handles Org Default, Role Layouts, `locked` cards, and Personal Overlays out of the box. | Only if you embed `<mj-dashboard-viewer>` inside your custom page. |
| Do you need cross-panel master-detail filtering without writing code? | **Yes — Dashboard Properties & Event Wires** connect `RecordSelected` / `RowSelected` / component events to target inputs automatically. | Only for complex multi-step transactional state machines. |
| Do you need a reusable visual widget that can live on **Home**, **Dashboards**, **and** your own App? | Build a **`BaseDashboardPart`** (Compiled Angular) or **`ComponentSpec`** (Runtime TSX/JSX) registered in `MJ: Components` — then place it on any metadata dashboard. | Pair with a dedicated app tab only for full-screen operational studios (e.g., form designers, workflow debuggers). |

---

## 2. How the Home App Works (and Reusing the Canvas in Any App)

The **Home** application (`metadata/applications/.home-application.json`, `ClassName: "HomeApplication"`) is every user's default landing surface in MJ Explorer (`DefaultForNewUser: true`, `DefaultSequence: -1`). It is intentionally **quiet in View Mode** and **deeply composable in Customize Mode**.

![Home App in Quiet View Mode showing personalized greeting, an embedded User View Chart part, My Applications launcher, Notifications summary, and the top-right Customize indicator](images/home-dashboards/home-app-canvas.png)

### 2.1 Core Home Capabilities

1. **Quiet View Mode & Single-Gear Home Menu (`mj-home-dashboard-switcher`)**:
   - In normal View Mode, `HomeDashboardComponent` renders the personalized greeting header (`Good morning, <Name>`) and the active Card Grid or Golden Layout canvas with zero editing clutter.
   - A single whisper-quiet gear icon (`⚙`) in the top-right header opens the compact Home menu (`.home-card-grid-gear-menu`), showing a subtle customization count badge when viewing Default Home with personal overrides:
     - **`Switch Dashboard <count> ▸`**: Opens the **Visual Icon-Tile Switcher** — a wide `540px` 2-column flyout gallery on desktop (`Default Home`, **`PINNED`**, and **`ALL DASHBOARDS`** the signed-in user has permission to view, complete with live search, layout-mode badges, and cleanly wrapped 2-line titles). Below `COMPACT_SUBMENU_BREAKPOINT_PX` (`760px`), it transitions automatically into an **inline mobile drill-in panel** with a `← Back` header, search input, and touch-friendly single-column tiles with zero horizontal overflow.
     - **`Customize Home`** (when on Default Home) or **`Edit Dashboard`** (when viewing any editable `Config` dashboard in-place): Enters edit mode directly beneath the Home greeting without leaving the Home App — exposing **`+ Add Part`**, **`Properties`**, **`Cancel`**, **`✓ Save`**, and 2D card drag/resize controls in-place.
     - **`Open in Dashboards`** (when viewing a selected dashboard): Opens the active dashboard in a full Dashboards-app tab for sharing, cloning, or layer administration.
     - **`+ New dashboard`** and **`Manage pins`**: Instant creation and pin organization without crowding the quiet header.
   - **Persistent In-Place Switching (`HomeApp.ActiveDashboardID`)**: Picking any `card-grid` or `golden-layout` dashboard switches the canvas right underneath the Home greeting with zero Dashboards-app chrome and persists the selection to `MJ: User Settings` (`HomeApp.ActiveDashboardID`) via `UserInfoEngine.Instance` so it stays active across reloads.

![Home App quiet gear menu open on desktop with Switch Dashboard, Edit Dashboard, Open in Dashboards, + New dashboard, and Manage pins alongside the 2-column Visual Icon-Tile gallery showing Default Home, Pinned dashboards, and All Dashboards](images/home-dashboards/home-gear-switcher-desktop.png)

![Mobile 390px Home App Switch Dashboard inline drill-in panel with Back button, search input, and cleanly wrapped icon-tile cards with zero overflow](images/home-dashboards/home-gear-switcher-mobile.png)

![In-place Edit Dashboard directly inside the Home App on CEO — Executive Association Pulse showing + Add Part, Properties, Cancel, Save, and card drag/resize controls right beneath the Home greeting](images/home-dashboards/home-inplace-edit.png)
2. **Three Built-In Compiled Home Widgets (`metadata/applications/.home-application.json`)**:
   - **`HomePinnedShortcutsWidget`** (`Pinned`, `fa-solid fa-thumbtack`) — *(shown in default Home layout)* renders the user's pinned shortcuts grouped by optional folder/group name, including dashboards, views, queries, records, app pages, and one-click **Action Pins** (`action-pin-config-dialog` / `action-pin-runner-dialog`).
   - **`HomeQuickAccessWidget`** (`My applications`, `fa-solid fa-table-cells-large`) — *(shown in default Home layout)* launches every application the user has access to (`UserInfoEngine.UserHasApplicationAccess`), with configurable `maxApps` and `showRecents` props.
   - **`HomeNotificationsSummaryWidget`** (`Notifications & Activity`, `fa-solid fa-bell`) — *(opt-in via Customize → + Add Part)* surfaces unread notifications (`All` / `Unread` filter, inline mark-read, `View all →`). Not placed on the default Home screen out of the box to keep first-load Home clean; users can add it from the Part Gallery anytime.
3. **One-Click Pin to Home (`HomeAppPinService`)**:
   - Users can pin **any page, view, query, dashboard, record, report, or Action** to Home from the **user avatar menu** (shell-wide *Pin current page to Home*), from any **tab context menu** (*Pin to Home*), or from **Dashboard / View actions**.
   - `HomeAppPinService` (`@memberjunction/ng-shared`) persists pins in `MJ: User Settings` under `HomeApp.PinnedItems` via `UserInfoEngine.Instance` (debounced, zero `localStorage`), with automatic duplicate detection, grouping, drag reordering, and lightweight SVG-`foreignObject` thumbnail capture (`html-to-image`, guarded by a 3,000-node DOM budget and 4-second timeout so heavy grids never jank the UI).
   - Supported pin `ResourceType` values (`ResolvePinResourceType`): `'Dashboards'`, `'User Views'`, `'Queries'`, `'Reports'`, `'Records'`, `'Custom'`, and `'Actions'`.
   - **Pinned & Accessible Dashboards Switcher**: Every pinned `Config` dashboard (`CanShowInHome`) plus every other accessible `Config` dashboard (`BuildOtherAccessibleDashboards`) appears in Home's `Switch Dashboard ▸` visual tile gallery, letting executives and operators switch, persist (`HomeApp.ActiveDashboardID`), and even edit editable dashboards directly inside Home without leaving their landing surface.
4. **Relationship to Chief of Staff Work Surfaces & Primary Thread**:
   - While the **Home App** is a user's visual workspace launchpad (cards, views, queries, pinned shortcuts, and notifications), **Chief of Staff** provides the complementary conversational & proactive layer — a durable private **Primary Thread** (`MJ: Conversations`, linked on `MJ: AI Agent User Policies.HomeConversationID`) fed by opt-in, summary-only **Work Surfaces** (Microsoft Mail/Calendar, Gmail/Google Calendar, Slack, Teams) and governed `MJ: Field Suggestions`. Users can pin their Chief of Staff thread or open the Chat drawer right alongside their Home canvas. See [`CHIEF_OF_STAFF_GUIDE.md`](CHIEF_OF_STAFF_GUIDE.md) and [`CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md`](CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md).

### 2.2 Three-Tier Layered Card Grid Architecture

Both **Home** and any **Card Grid metadata dashboard** resolve layouts deterministically through `ResolveLayeredCardGridLayout` (`packages/Angular/Generic/dashboard-viewer/src/lib/models/card-grid-layout.ts`) and Gate G11 validation (`ValidateCardGridLayout`):

```mermaid
flowchart LR
    L1["Layer 1: Org Default\ncardGrid.globalLayout\n(MJ: Dashboards.UIConfigDetails)"] --> WIN{"Winning Base Layer\nHighest-Priority\nMatching Role?"}
    L2["Layer 2: Role Layouts\ncardGrid.roleLayouts[]\n(Single Highest-Priority Role Wins;\nNever Merged Across Roles)"] --> WIN
    WIN --> BASE["Resolved Base Placements\n(locked: true cards are immutable\non the personal layer)"]
    L3["Layer 3: Personal Overlay\nMJ: Dashboard User States\n(placements overrides, addedPlacements,\nlayoutWidth, personal Properties/Wires)"] --> MERGE["Apply Unlocked Overrides\n+ Append User-Added Parts\n+ Sort by order, placementId"]
    BASE --> MERGE
    MERGE --> RENDER["Fluid 12-Column Micro-Grid\n(3..12 cols, 48px row steps,\nAuto or explicit heightPx)"]
```

Key architectural guarantees:
- **Single Winning Role Base**: If a user holds multiple roles with custom layouts, the layout with the **highest numeric `priority`** wins exclusively (ties break deterministically by normalized `roleId`). Layouts are **never merged across roles**, preventing unpredictable duplicate widgets.
- **Governance Locking (`locked: true`)**: Admins editing the **Org Default** or **Role Layout** layer can lock mandatory cards (such as compliance notices, executive KPI headers, or required approval queues). Personal overlays **cannot move, resize, hide, or reconfigure** a locked placement (`IgnoredLockedOverrides` tracks any stale attempts safely).
- **Fluid 12-Column Micro-Grid**: Cards span `3..12` columns (unlocking `3+9`, `4+8`, `5+7`, `6+6`, `4+4+4`, `3+3+3+3`, or full `12`), snap vertically in **`48px` micro-row steps** (`Auto` intrinsic height or explicit `heightPx`; double-click the bottom handle to snap back to `Auto`), support **2D drag-reorder with adaptive row rebalancing** (`startNewRow` + `ComputeRowRebalanceColSpans`), and toggle between **`Standard`** (centered max-width) and **`Full Width`** (edge-to-edge).
- **Governed Personal Persistence & Version History (`MJ: Dashboard User States`)**: Every personal customization persists to `MJ: Dashboard User States` (`UserState.cardGridLayout`) via `dashboard-user-state-storage.ts` — **zero `localStorage`**. Users can save and restore up to **20 named or auto-saved layout versions** (`MAX_SAVED_CARD_GRID_VERSIONS = 20`), and confirming **Reset...** automatically captures a restore snapshot before clearing personal overrides.

![Home App in Customize Mode showing the Layer Status Bar, override summary chips, Versions menu, Standard/Full Width toggle, hidden-card restore strip, card drag/resize controls, and floating Customize dock](images/home-dashboards/home-customize-canvas.png)

### 2.3 Dropping Widgets from ANY App — Unified Part Gallery

Clicking **`+ Add Part`** opens the **Unified Part Gallery**, powered by `DiscoverPluggableWidgets(provider, surface)` (`packages/Angular/Generic/dashboard-viewer/src/lib/models/widget-discovery.ts`):

- **Zero Silos**: Queries `MJ: Components` (`Status = 'Published' AND ApprovalStatus = 'Approved' AND Type = 'Widget'`) for **both** `ExecutionMode = 'Compiled'` (Angular widgets lazy-loaded on demand via `ClassFactory.GetRegistrationAsync`) and `ExecutionMode = 'Runtime'` (JSX/TSX `ComponentSpec` widgets), combined with the four built-in **`Data & Views`** part types (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`).
- **Application-Access Scoped**: Widgets owned by an application (`ApplicationID != null`) appear **only if the signed-in user has access to that application** (`UserInfoEngine.Instance.UserHasApplicationAccess` and `Application.Status === 'Active'`). Global widgets (`ApplicationID == null`) appear under **Custom**.
- **Dynamic Category Pills**: Automatically renders **`All` · `Data & Views` · App pills** (e.g., `Actions`, `Admin`, `AI`, `Data Explorer`, `Home`, `Scheduling`, plus any installed BizApps/OpenApps like `Orders`, `Accounting`, `MoreCheese`) · **`Custom`**, keeping the `Compiled | Runtime` filter tucked cleanly behind the sliders Advanced toggle.

![Unified Part Gallery modal displaying live search, dynamic Data & Views and App category pills, hidden section restore chip, and clickable part cards](images/home-dashboards/home-part-gallery.png)

### 2.4 Reusing the Exact Same Widget Canvas Inside ANY App or BizApp

The Card Grid widget canvas and Golden Layout engine are **not restricted to the Home app**. Both `<mj-dashboard-viewer>` (L2 generic, zero `@angular/router` coupling) and `<mj-dashboard-editor>` (Explorer wrapper with header, Layer Bar, Part Gallery, Part Dialog, and Properties Dialog) can be dropped into **any** MemberJunction application or OpenApp tab.

#### Option A: Drop-In Managed Experience (`<mj-dashboard-editor>`)

Use `<mj-dashboard-editor>` from `@memberjunction/ng-dashboards` when your app wants the full View/Edit/Customize experience — including the Layer Switcher Bar (Personal / Org Default / Role), Unified Part Gallery, Part Configuration Dialog, Properties & Event Wires Dialog, and `MJ: Dashboard User States` persistence — wired to a `MJ: Dashboards` record shipped in your app's metadata:

```html
<!-- Inside any custom app or BizApp resource component -->
<mj-dashboard-editor
  [DashboardId]="AppOverviewDashboardID"
  [ShowFavorite]="true"
  [ShowOpenInDashboards]="true"
  BodyStyle="fill"
  (NavigationRequested)="OnDashboardNavRequested($event)">
</mj-dashboard-editor>
```

#### Option B: Direct Generic Embedding (`<mj-dashboard-viewer>`)

Use `<mj-dashboard-viewer>` from `@memberjunction/ng-dashboard-viewer` inside a custom workspace, record detail tab, or standalone Angular app where you control the toolbar and inject live context `Properties` (such as the currently selected `OrganizationID` or `FiscalYear`):

```html
<!-- Generic L2 embedding with host-supplied Dashboard Properties -->
<mj-dashboard-viewer
  [Provider]="Provider"
  [Dashboard]="ActiveDashboard"
  [IsEditing]="IsCustomizing"
  [CanEdit]="CanEditDashboard"
  [WidgetSurface]="'dashboard'"
  [UserRoleIds]="CurrentUserRoleIDs"
  [Properties]="{ OrganizationID: SelectedOrganizationID, FiscalYear: SelectedFiscalYear }"
  [ShowCardGridPropertiesButton]="true"
  (CardGridPlacementReordered)="OnPlacementReordered($event)"
  (CardGridPlacementResized)="OnPlacementResized($event)"
  (CardGridAddWidgetRequested)="OpenPartGallery()"
  (NavigationRequested)="OnDashboardNavRequested($event)">
</mj-dashboard-viewer>
```

> [!TIP]
> **Host-Injected Context Without Custom Wiring:** When you pass `[Properties]="{ OrganizationID: record.ID }"` to `<mj-dashboard-viewer>`, every `View`, `Query`, `Component`, and `WebURL` part mapped to `OrganizationID` refreshes automatically — with zero bespoke Angular glue code.

---

## 3. Building Metadata Dashboards & Complete Part Type Reference

The **Dashboards** application (`DashboardBrowserResourceComponent` + `DashboardEditorComponent`) gives non-technical users, analysts, and administrators a complete no-code studio for building, organizing, sharing, and governing metadata dashboards.

![Dashboards App Library showing the left navigation rail (All dashboards, My dashboards, Shared with me, Favorites, Recently opened, Categories), search bar, view mode toggles, and New dashboard entry point](images/home-dashboards/dashboards-browser.png)

### 3.1 Dashboards App Workflow (Step-by-Step)

1. **Create & Choose Canvas Mode**: Click **`+ New`** in the Dashboards Library, give the dashboard a clear name and description, assign an optional Category (`MJ: Dashboard Categories`), and pick your canvas:
   - **Card Grid (`card-grid`)** for responsive 12-column Bento dashboards with 3-tier Org/Role/Personal layering.
   - **Golden Layout (`golden-layout`)** for dense, dockable, multi-tab analytical workbenches.
2. **Add Parts via the Unified Part Gallery**:
   - Click **`+ Add Part`**. Choose any built-in **`Data & Views`** part (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`) to open `<mj-dashboard-part-dialog Mode="add">` pre-selected to that part type, or click **`+ Add`** on any App or Custom widget (`MJ: Components`) to place it straight onto the canvas (opening `<mj-dashboard-part-dialog>` automatically if required properties lack defaults).
3. **Configure Parts & Map Inputs (`<mj-dashboard-part-dialog>` + `PartInputsEditor`)**:
   - Click the sliders icon (`fa-sliders`) on any Card Grid card or Golden Layout tab stack to edit its title, Font Awesome icon, data source (`viewId`, `queryId`, `artifactId`, `url`, `componentName` / `compiledWidgetClassName`), static props, and `inputMappings`.
4. **Add Dashboard Properties & Cross-Filtering Event Wires (`<mj-dashboard-properties-dialog>`)**:
   - Click **`Properties`** in Edit/Customize mode to declare typed dashboard-level properties (`string`, `number`, `boolean`, `date`, `uuid`) with fixed defaults or context tokens.
   - Map each part's inputs (a View's `Properties`, a Query's `Parameters`, a Component's `props`, or a WebURL's `{Placeholder}` tokens) onto a dashboard property.
   - Wire any part's emitted selection event (`RecordSelected` on Views, `RowSelected` on Queries, or any declared `ComponentSpec.events[]` / compiled widget event) to set a dashboard property. `DashboardPropertyResolver` enforces **loop-free propagation** (`ValuesFor(panel)` automatically excludes values set by that panel's own events so a part never reloads from its own click!).
5. **Govern Layers, Share & Pin**:
   - On Card Grid dashboards, authorized editors (`CanEdit`) can use the **Layer Bar** (`<mj-dashboard-layer-bar>`) to switch between **Personal**, **Org Default**, and any **Role Layout** (with numeric `priority` and per-card **Lock/Unlock**).
   - Click **Share** to grant user-level access via `MJ: Dashboard Permissions` (`View` = `CanRead`, `Edit` = `CanRead + CanEdit`, `Owner` = `CanRead + CanEdit + CanDelete + CanShare`) through `DashboardShareAdapter` + `GenericShareDialogComponent`, integrated with the unified [`PermissionEngine`](UNIFIED_PERMISSIONS_GUIDE.md).
   - Click **Pin to Home** (or use the user avatar menu) to surface the dashboard directly on your Home App switcher.
   - **AI Studio Co-Authoring**: When a dashboard tab is open, `DashboardResource` exposes live client tools (`GetDashboardState`, `GetDashboardScreenshot`, `SearchSources`, `AddPanel`, `RemovePanel`, `MovePanel`, `ResizePanel`, `UpdatePanelSettings`, `RequestSaveDashboard`, `RequestPinToHome`) so MJ AI Agents can help assemble or refine layouts interactively while requiring explicit human confirmation before saving or pinning.

---

### 3.2 Complete Built-In `MJ: Dashboard Part Types` Reference

Every metadata dashboard part resolves its `DriverClass` from `metadata/dashboard-part-types/.dashboard-part-types.json` via `ClassFactory.GetRegistrationAsync(BaseDashboardPart, driverClass)` — rendering identically across **both** Card Grid and Golden Layout canvases.

| Part Type (`Name`) | Metadata `ID` | `DriverClass` | Primary Config Keys | Declared Inputs & Events | Live Capabilities & Security |
|---|---|---|---|---|---|
| **`View`** | `6C975185-297C-420D-BD59-F5402AF35399` | `ViewPanelRenderer` (`ViewPartComponent`) | `type: "View"`, `viewId` (saved `MJ: User Views.ID`) **or** `entityName` (dynamic all-records view), `inputMappings` | **Inputs:** `MJ: User Views.Properties` (excluding `AllowOverride: false`)<br>**Events:** `RecordSelected` (all non-binary entity fields) | Renders `<mj-entity-viewer>` supporting all **10 pluggable ViewTypes** (Grid, Cards, Kanban, Chart with Top-N Pie & drill-down, Pivot, Timeline, Calendar, Map, Cluster, TagCloud), inline/FK drill-through (`OpenEntityRecord`), Clear Selection bar, automatic **Entity RLS + Field-Level Security (FLS)**, and Alternate Base Views. |
| **`Query`** | `0EBDB415-EE18-46D4-B12E-03F3770921BA` | `QueryPanelRenderer` (`QueryPartComponent`) | `type: "Query"`, `queryId` **or** `queryName`, `showParameterControls` (default `true`), `autoRefreshSeconds` (default `0`), `inputMappings` | **Inputs:** `MJ: Query Parameters` (excluding `IsServerSet: true`; unmapped params stay user-fillable)<br>**Events:** `RowSelected` (all `MJ: Query Fields` columns) | Renders `<mj-query-viewer>` with parameter bar, persisted user params, `MappedParameters` override (read-only when driven by a dashboard property), optional auto-refresh timer, clickable entity record links, `{{query:"..."}}` composition, **Query Role** + rendered-SQL **FLS** enforcement. |
| **`Artifact`** | `7191FBEE-C686-4D5F-94BA-1B4C6BF700C5` | `ArtifactPanelRenderer` (`ArtifactPartComponent`) | `type: "Artifact"`, `artifactId`, `versionNumber`, `showHeader` (default `false`), `showTabs` (default `true`) | **Inputs:** none<br>**Events:** none (emits record & nav requests) | Renders `<mj-artifact-viewer-panel>` for saved reports, charts, Skip interactive dashboards, Docs/Sheets/Slides, and Data artifacts; includes one-click **Analyze** (`DataSnapshot` → Chat conversation) and entity record drill-through; enforces artifact permissions. |
| **`WebURL`** | `549188C0-01B3-453C-9985-D6B5AF8F789C` | `WebURLPanelRenderer` (`WebURLPartComponent`) | `type: "WebURL"`, `url`, `sandboxMode` (`'standard' \| 'strict' \| 'permissive'`), `allowFullscreen` (default `true`), `inputMappings` | **Inputs:** One required `'any'` input per `{Name}` placeholder in `url` (URL-encoded automatically)<br>**Events:** none | Embeds `http://` or `https://` pages in a sandboxed `<iframe>` (strictly refuses `javascript:` / non-HTTP schemes to prevent XSS in shared dashboards), with 3-second blocked-embed fallback link (*Open in new window*). |
| **`Component`** | `D853C60E-B179-4B80-BFF3-B3BAF7A6559F` | `ComponentPanelRenderer` (`ComponentPartComponent`) | **Runtime JSX/TSX (incl. `@Skip`-generated):** `type: "Component"`, `componentName`, `componentNamespace`, `componentVersion`, `props`, `inputMappings`<br>**Compiled Angular:** `type: "Component"`, `compiledWidgetClassName` (or `driverClass`), `props`, `inputMappings` | **Inputs:** `ComponentSpec.properties` (or compiled `WidgetDiscoveryMetadata.Properties` / DB `Specification.properties`)<br>**Events:** `ComponentSpec.events` (or compiled `Events`) | Unified P13 renderer for **both**: (1) **Self-contained Runtime `MJ: Components`** — including live **`@Skip`-generated interactive components** persisted as `ApprovalStatus = 'Approved'` rows in `MJ: Components` and rendered via `<mj-react-component>` with `ComponentSpecCacheService`, transitive approval enforcement (+ optional `AllowAuthorPreview`), `utilities.views` / `utilities.rq`, and `WidgetHostProps` — embedded directly alongside native `View` and `Query` cards; and (2) **Compiled Angular `BaseDashboardPart` widgets** resolved lazily across app chunks via `ClassFactory.GetRegistrationAsync` + `LAZY_FEATURE_CONFIG`. Both receive governed per-placement `UserStateScope` persisted via `UserInfoEngine`. |

### 3.3 Built-In Cross-App Compiled Widgets Shipped in MJ Core

Out of the box, MemberJunction ships eight compiled `BaseDashboardPart` widgets registered in `MJ: Components` under `metadata/applications/`. Every one appears automatically in the Unified Part Gallery under its owning application pill (subject to the user's application access):

| Widget (`DriverClass`) | Owning App | Title | Category | Supported Surfaces | What It Delivers |
|---|---|---|---|---|---|
| `HomePinnedShortcutsWidget` | `Home` | Pinned | Workspace | `home, dashboard` | User's pinned dashboards, views, queries, records, pages, and one-click Action Pins |
| `HomeQuickAccessWidget` | `Home` | Quick Access | Workspace | `home, dashboard` | Accessible application tiles and optional recent-item jumps (`maxApps`, `showRecents`) |
| `HomeNotificationsSummaryWidget` | `Home` | Notifications & Activity | Activity | `home, dashboard` | Unread notification counter, `All`/`Unread` filter, and recent workspace updates |
| `DataExplorerEntitiesWidget` | `Data Explorer` | Data Explorer Entities | Data | `home, dashboard` | Quick launcher for accessible entities and schemas in Data Explorer |
| `AIAgentActivityWidget` | `AI` | AI Agent Activity | AI Operations | `home, dashboard, companion` | Live summary of recent AI agent runs, completion rate, active agents, and token volume |
| `ActionsSummaryWidget` | `Actions` | Actions Summary | Automation | `home, dashboard, desktop-widget` | Overview of active actions, execution success rate, and recently updated actions |
| `SchedulingHealthWidget` | `Scheduling` | Scheduling Health | Operations | `home, dashboard, tray` | Live scheduled job health, recent run outcomes, and failure indicators |
| `SystemHealthWidget` | `Admin` | System Health & Diagnostics | Diagnostics | `home, dashboard, tray` | Platform diagnostics, runtime health signals, and admin operational checks |

Installed OpenApps and BizApps (such as `bizapps-orders`, `bizapps-accounting`, `bizapps-tasks`, `bizapps-committees`, or your own domain OpenApp) publish additional compiled and `@Skip`-generated runtime widgets into the exact same `MJ: Components` catalog — see [Section 5.2](#52-registering-a-cross-app-widget-from-an-openapp). Every compiled widget registers with a **string literal key** in `@RegisterClass(BaseDashboardPart, '<WidgetName>')` so `mj codegen manifest --lazy-config` emits its `BaseDashboardPart::<WidgetName>` chunk entry into `LAZY_FEATURE_CONFIG` and loads cross-app chunks on demand whenever placed on Home or any dashboard.

### 3.4 Decision Matrix: Card Grid vs. Golden Layout vs. Hybrid

| Criterion | Card Grid (`'card-grid'`) | Golden Layout (`'golden-layout'`) | Hybrid Pattern |
|---|---|---|---|
| **Visual Metaphor** | Clean 12-column Bento grid with airy spacing and `Standard` / `Full Width` modes | IDE-style dockable split panes with multi-tab stacks and drag-to-split gutters | **Card Grid Home** as daily entry + **Pinned Golden Layout Dashboards** for deep dives |
| **Role & Personal Layering** | Built-in **3-tier layering** (Org Default → Highest-Priority Role → Personal Overlay + `locked: true` + 20 Saved Versions) | Single saved layout per dashboard (users clone or save personal copies) | Org/Role-governed Home Card Grid linking to role-shared Golden Layout workbenches |
| **Mobile & Narrow Screens** | Automatically collapses to a clean single-column touch layout below `768px` | Optimized for desktop / wide monitors | Responsive executive launchpad + desktop analyst workbenches |
| **Multi-Tab Panel Density** | Best with 3–8 scannable cards per screen | Excels at 6–15+ panels organized into stacked tabs with maximize/restore | Pin 2–3 high-signal KPI/View cards on Home; dock 6+ deep-dive tabs in Dashboards |
| **Properties & Event Wires** | Full support (`<mj-dashboard-properties-dialog>`) | Full support (`<mj-dashboard-properties-dialog>`) | Identical engine across both canvases |

---

## 4. Six Real-World Persona Setups (MoreCheese Association Showcase)

To illustrate how MemberJunction's Home App and Metadata Dashboards work together across an entire organization — and to give **MJ Academy** instructors realistic, ready-to-teach lab scenarios — the six blueprints below are modeled on the **MoreCheese Association — International Cheese Federation (ICF)** reference OpenApp (`MemberJunction/more-cheese`).

> [!NOTE]
> **Why MoreCheese?** MoreCheese is MemberJunction's open-source downstream association reference implementation. Rather than forking MJ Core, it composes upstream BizApps (`MJ_BizApps_Common`, `MJ_BizApps_Orders`, `MJ_BizApps_Accounting`, `MJ_Committees`, `MJ_BizApps_Tasks`, `MJ_BizApps_Issues`, `MJ_BizApps_Forms`, `MJ_BizApps_Sonar`, `MJ_BizApps_Collaboration`, `MJ_BizApps_Community`, and `Skip Client`) with custom `morecheese_*` schemas (`MoreCheese: Member Profiles`, `MoreCheese: Organization Profiles`, `MoreCheese: Competition Entries`, `MoreCheese: Member Certifications`, `MoreCheese: Course Enrollments`, `MoreCheese: Courses`, `MoreCheese: Advocacy Actions`) and **Predictive Studio** member renewal-risk models. All queries, user views, and dashboards referenced below mirror real artifacts in the MoreCheese domain.

### Persona Matrix at a Glance

| # | Persona | Primary Surface & Layout Style | Core Part Mix | Key Governance Pattern |
|---|---|---|---|---|
| 1 | **CEO / Executive Director** | Home (`card-grid`, Role Layer) + Pinned Skip Board Pack | 1 `Artifact` + 2 `Query` + 2 `Component` (Runtime + Compiled) | Locked Executive KPI header; read-only Board Pack sharing |
| 2 | **CFO / Finance & Accounting Director** | Hybrid: Locked Role Home (`card-grid`) + Close Workbench (`golden-layout`) | 3 `Query` + 2 `View` + 1 `Artifact` + `FiscalYear` Property & Wire | Finance-only `MJ: Query Roles` + FLS on billing/GL fields |
| 3 | **VP of Membership & Events** | Role Home & Operations Dashboard (`card-grid`) | 3 `View` (Map, Chart, Grid) + 2 `Query` + 1 Runtime `ComponentSpec` | Regional/program RLS + Predictive Studio risk score surfacing |
| 4 | **IT / Platform Administrator** | Admin Command Center (`card-grid`, Full Width) | 4 Compiled Core Widgets + 2 Governance `View`s + 1 `Query` | Admin app-access gating (`DiscoverPluggableWidgets`) + FLS audit |
| 5 | **Data & AI Analyst** | Analytical Lab Workbench (`golden-layout`, 2×2 Tab Stacks) | 2 `Query` + 2 `View` + 1 Runtime `ComponentSpec` + 1 Skip `Artifact` | Live `DashboardProperty` + `RowSelected`/`RecordSelected` Event Wires |
| 6 | **Power User / Member Services Coordinator** | Personal Home (`card-grid`, 20 Saved Versions) | `HomePinnedShortcutsWidget` (w/ Action Pins) + `DataExplorerEntitiesWidget` + 2 `View`s (Kanban + Grid) | Unlocked personal overlay + `UI: Own Rows by UserID` views |

---

### Persona 1: CEO / Executive Director — *Strategic Pulse & Board Readiness*

- **Role & Daily Goals:** Needs a calm, 60-second morning briefing across ICF membership health, annual revenue trajectory, World Cheese Cup & advocacy momentum, and quick one-click jumps to the four pinned Board dashboards (`Membership Analytics`, `Revenue and Finance`, `Events and Learning`, `Member Engagement`) — without touching SQL or grid filters.
- **Layout Style:** **Card Grid (`layoutMode: 'card-grid'`, `layoutWidth: 'standard'`)** delivered as a high-priority **`Executive`** Role Layer on the Home App, pairing a live **`@Skip`-generated `ExecutiveMembershipRevenuePulse`** runtime component right above native MoreCheese `View` (Pie Chart) and `Query` (Revenue by Product Category) cards.

![CEO — Executive Association Pulse running live inside Home with @Skip-generated Executive Membership & Revenue Pulse KPIs and charts above native Members by Segment Pie Chart and Total Revenue by Product Category query](images/home-dashboards/persona-ceo-morecheese.png)

```text
+------------------------------------------------------------------------------+
|  [12 cols · locked]  Pinned Board Dashboards & Quick Shortcuts (HomePinned)  |
+---------------------------------------+--------------------------------------+
|  [6 cols · locked · 384px]            |  [6 cols · 384px]                    |
|  Annual Revenue Breakdown             |  Membership Growth (5 Years)         |
|  By Product Category (Query)          |  (Skip Artifact / Interactive Chart) |
+---------------------------------------+--------------------------------------+
|  [4 cols · 336px]         |  [8 cols · 336px]                                |
|  My Applications          |  Advocacy — Testimony & Coalition Meetings       |
|  (HomeQuickAccess)        |  on Raw Milk (User View · Cards/Timeline)        |
+---------------------------+--------------------------------------------------+
|  [12 cols · Auto]  Notifications & Executive Approvals (HomeNotifications)   |
+------------------------------------------------------------------------------+
```

#### Widget & Part Mix

| Placement | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `exec-pinned-board-pack` | `Component` (Compiled) | `HomePinnedShortcutsWidget` | One-click access to pinned `Membership Analytics`, `Revenue and Finance`, `Events and Learning`, and `Member Engagement` dashboards. |
| `exec-revenue-by-category` | `Query` | `Annual Revenue Breakdown By Product Category` | Governed fiscal-year revenue mix across Dues, Events, Certifications, and Sponsorships with `autoRefreshSeconds: 900`. |
| `exec-membership-growth` | `Artifact` | `Membership Growth (5 Years)` (Skip Artifact) | Board-ready 5-year membership curve with one-click **Analyze** to open a live Chat thread with the underlying `DataSnapshot`. |
| `exec-quick-apps` | `Component` (Compiled) | `HomeQuickAccessWidget` | Fast navigation to Chat (Chief of Staff), Library (Board Decks), and Dashboards. |
| `exec-advocacy-pulse` | `View` | `Advocacy — Testimony & Coalition Meetings on Raw Milk` (`MoreCheese: Advocacy Actions`) | Live view of high-impact legislative campaigns; clicking any row opens the full record. |
| `exec-notifications` | `Component` (Compiled) | `HomeNotificationsSummaryWidget` | Surfaces pending board sign-offs, Chief of Staff briefs, and shared-dashboard alerts. |

#### Concrete `UIConfigDetails` Blueprint (`CardGridRoleLayout` on Home)

```json
{
  "layout": null,
  "layoutMode": "card-grid",
  "cardGrid": {
    "columns": 12,
    "gapPx": 24,
    "layoutWidth": "standard",
    "surface": "home",
    "roleLayouts": [
      {
        "roleId": "A1111111-1111-4111-8111-111111111111",
        "roleName": "Executive",
        "priority": 200,
        "placements": [
          {
            "placementId": "exec-pinned-board-pack",
            "widgetRef": { "compiledWidgetClassName": "HomePinnedShortcutsWidget" },
            "title": "Board Pack & Pinned Shortcuts",
            "icon": "fa-solid fa-thumbtack",
            "colSpan": 12,
            "rowSpan": 1,
            "order": 1,
            "locked": true,
            "selfHeaded": true,
            "surface": "home"
          },
          {
            "placementId": "exec-revenue-by-category",
            "widgetRef": { "partTypeName": "Query" },
            "title": "Annual Revenue by Product Category",
            "icon": "fa-solid fa-chart-pie",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 384,
            "order": 2,
            "locked": true,
            "config": {
              "type": "Query",
              "queryName": "Annual Revenue Breakdown By Product Category",
              "showParameterControls": false,
              "autoRefreshSeconds": 900
            }
          },
          {
            "placementId": "exec-membership-growth",
            "widgetRef": { "partTypeName": "Artifact" },
            "title": "Membership Growth (5 Years)",
            "icon": "fa-solid fa-chart-line",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 384,
            "order": 3,
            "locked": false,
            "config": {
              "type": "Artifact",
              "artifactId": "796C1596-D4C8-4FBF-B89E-4E694819214E",
              "versionNumber": 1,
              "showHeader": false,
              "showTabs": false
            }
          },
          {
            "placementId": "exec-quick-apps",
            "widgetRef": { "compiledWidgetClassName": "HomeQuickAccessWidget" },
            "title": "My Applications",
            "icon": "fa-solid fa-table-cells-large",
            "colSpan": 4,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 4,
            "locked": false,
            "selfHeaded": true,
            "config": { "props": { "maxApps": 8, "showRecents": true } }
          },
          {
            "placementId": "exec-advocacy-pulse",
            "widgetRef": { "partTypeName": "View" },
            "title": "Raw-Milk Legislative Advocacy",
            "icon": "fa-solid fa-landmark",
            "colSpan": 8,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 5,
            "locked": false,
            "config": {
              "type": "View",
              "viewId": "00000000-0000-4000-8000-000000000101"
            }
          }
        ]
      }
    ]
  },
  "settings": {
    "theme": "light",
    "showHeaders": true,
    "enablePopout": false,
    "enableMaximize": false,
    "enableDragDrop": true,
    "enableResize": true
  }
}
```

- **Security & Governance Notes:** Priority `200` ensures the `Executive` Role Layout wins cleanly over general staff roles without merging. Locking `exec-pinned-board-pack` and `exec-revenue-by-category` guarantees board metrics stay standardized, while unlocked cards let the CEO resize or hide secondary items in `MJ: Dashboard User States`. Every query honors `MJ: Query Roles` and rendered-SQL FLS; Board artifacts carry read-only `MJ: Resource Permissions`.

---

### Persona 2: CFO / Finance & Accounting Director — *Revenue, Dues, AR Aging & Close Workbench*

- **Role & Daily Goals:** Monitors monthly dues collections vs. invoiced totals, works down overdue accounts receivable (`Balance > $500`), inspects order-line GL breakdowns by product category, and compares year-over-year cash realization during month-end close.
- **Layout Style:** **Hybrid** — a **`Finance`** Role Card Grid on Home featuring a live **`@Skip`-generated `CFOReceivablesRevenueBreakdown`** runtime component (with period filters, AR aging KPIs, and revenue-vs-cash chart) directly above native **Orders by Status & Type (Pivot)** and **Total Revenue by Product Category** cards, paired with a **Golden Layout (`layoutMode: 'golden-layout'`) Close Workbench** using a shared `FiscalYear` property and `RowSelected` cross-filter wire.

![CFO — Revenue & Orders Workbench running live inside Home with @Skip-generated CFO Receivables & Revenue Breakdown component above native Orders by Status & Type Pivot and Total Revenue by Product Category query](images/home-dashboards/persona-cfo-morecheese.png)

```text
+-----------------------------------+------------------------------------------+
| Left Column (45% width)           | Right Column (55% width)                 |
| +-------------------------------+ | +--------------------------------------+ |
| | Tab 1: Monthly Revenue &      | | | Tab 1: Orders — Overdue Balances     | |
| |        Collections (Query)    | | |        (User View · Grid w/ Totals)  | |
| | Tab 2: Monthly Revenue &      | | | Tab 2: Smart: Big Unpaid Orders      | |
| |        Invoice Count (Query)  | | |        (User View · Smart Filter)    | |
| +-------------------------------+ | +--------------------------------------+ |
| +-------------------------------+ | +--------------------------------------+ |
| | Total Outstanding Balance     | | | Revenue by Product Category          | |
| | By Customer (Query)           | | | (Skip Artifact · Interactive Chart)  | |
| |  ── RowSelected(CustomerID) ──┼─┼─▶ Filters selected customer's orders   |
| +-------------------------------+ | +--------------------------------------+ |
+-----------------------------------+------------------------------------------+
```

#### Widget & Part Mix

| Panel | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `fin-monthly-collections` | `Query` | `Monthly Revenue and Collections by Year` | Tracks gross confirmed revenue, cash collections, and open balance by calendar month (driven by `FiscalYear` property). |
| `fin-monthly-invoices` | `Query` | `Monthly Revenue and Invoice Count By Year` | Stacked tab beside collections for invoice-volume close reconciliation. |
| `fin-ar-by-customer` | `Query` | `Total Outstanding Balance By Customer` | Ranks top overdue member/creamery debtors; emits `RowSelected` (`CustomerID`) via a Dashboard Wire. |
| `fin-overdue-orders` | `View` | `Orders — Overdue Balances` (`MJ_BizApps_Orders: Order Headers`) | Interactive collections worklist sorted oldest due date first; supports inline status/notes editing under FLS/RLS and aggregate footers. |
| `fin-big-unpaid` | `View` | `Smart: Big Unpaid Orders` (`MJ_BizApps_Orders: Order Headers`) | Focused high-value AR queue (`Confirmed`, overdue, `> $500` open). |
| `fin-category-artifact` | `Artifact` | `Revenue by Product Category` (Skip Artifact) | Executive-ready treemap/pie visualization for variance review. |

#### Concrete `UIConfigDetails` Blueprint (Golden Layout + `Properties` & `Wires`)

```json
{
  "layoutMode": "golden-layout",
  "Properties": [
    {
      "Name": "FiscalYear",
      "Type": "number",
      "Description": "Active accounting fiscal year for close queries",
      "Default": { "Kind": "Fixed", "Value": 2026 }
    },
    {
      "Name": "SelectedCustomerID",
      "Type": "uuid",
      "Description": "Set when clicking a debtor row in Outstanding Balance By Customer"
    }
  ],
  "Wires": [
    {
      "Panel": "fin-ar-by-customer",
      "Event": "RowSelected",
      "Value": "CustomerID",
      "Property": "SelectedCustomerID"
    }
  ],
  "layout": {
    "resolved": true,
    "root": {
      "type": "row",
      "content": [
        {
          "type": "column",
          "size": 45,
          "sizeUnit": "%",
          "content": [
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Monthly Revenue & Collections",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "fin-monthly-collections",
                    "title": "Monthly Revenue & Collections",
                    "icon": "fa-solid fa-sack-dollar",
                    "partTypeId": "0EBDB415-EE18-46D4-B12E-03F3770921BA",
                    "config": {
                      "type": "Query",
                      "queryName": "Monthly Revenue and Collections by Year",
                      "showParameterControls": true,
                      "inputMappings": [
                        { "Input": "Year", "Property": "FiscalYear" }
                      ]
                    }
                  }
                }
              ]
            },
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Outstanding Balance By Customer",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "fin-ar-by-customer",
                    "title": "Outstanding Balance By Customer",
                    "icon": "fa-solid fa-file-invoice-dollar",
                    "partTypeId": "0EBDB415-EE18-46D4-B12E-03F3770921BA",
                    "config": {
                      "type": "Query",
                      "queryName": "Total Outstanding Balance By Customer",
                      "showParameterControls": true
                    }
                  }
                }
              ]
            }
          ]
        },
        {
          "type": "column",
          "size": 55,
          "sizeUnit": "%",
          "content": [
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Orders — Overdue Balances",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "fin-overdue-orders",
                    "title": "Orders — Overdue Balances",
                    "icon": "fa-solid fa-table",
                    "partTypeId": "6C975185-297C-420D-BD59-F5402AF35399",
                    "config": {
                      "type": "View",
                      "viewId": "00000000-0000-4000-8000-000000000201",
                      "inputMappings": [
                        { "Input": "BillToPersonID", "Property": "SelectedCustomerID" }
                      ]
                    }
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  },
  "settings": {
    "theme": "light",
    "showHeaders": true,
    "enablePopout": false,
    "enableMaximize": true,
    "enableDragDrop": true,
    "enableResize": true
  }
}
```

- **Security & Governance Notes:** Financial queries (`Total Outstanding Balance By Customer`, `Monthly Revenue and Collections by Year`) are restricted via `MJ: Query Roles` to `Finance` and `Executive` roles. Field-Level Security (`MJ: Entity Field Permissions`) on `MJ_BizApps_Orders: Order Headers` ensures non-Finance roles cannot view sensitive credit/tax columns even if they browse shared views, while `ViewPartComponent` automatically strips FLS-denied fields from `RecordSelected` payloads and grid columns.

---

### Persona 3: VP of Membership & Events — *Growth, Renewals, Event Registrations & Chapter Health*

- **Role & Daily Goals:** Tracks global member footprint, World Cheese Cup competition medalists, Predictive Studio renewal-risk cohorts, expiring certifications, event registration velocity, and chapter/committee participation so regional directors can intervene before members lapse.
- **Layout Style:** **Card Grid (`layoutMode: 'card-grid'`, `layoutWidth: 'full'`)** shared to the **`Membership Leadership`** role, blending a live **`@Skip`-generated `MemberGrowthEventsOverview`** runtime component (2019–2026 acquisition/enrollment trends and World Cheese Cup medal distribution) with rich native **User View** modes (`Bar Chart`, `Pie Chart`, `Map`, `Grid`) and governed **Queries**.

![VP Membership & Events — Growth Hub running live inside Home with @Skip-generated Member Growth & Events Overview component above native Competition Entries Bar Chart and Members by Segment Pie Chart views](images/home-dashboards/persona-vp-membership-events.png)

```text
+------------------------------------------------------------------------------+
|  [8 cols · 432px]                            |  [4 cols · 432px]             |
|  ICF Members — World Map                     |  Renewal Risk Watchlist       |
|  (User View · Map ViewType)                  |  (Runtime ComponentSpec TSX)  |
+----------------------------------------------+-------------------------------+
|  [6 cols · 384px]                            |  [6 cols · 384px]             |
|  Certified Members Without Recent            |  Member Counts By Committee   |
|  Event Attendance (Query)                    |  (Query · Chapter Health)     |
+----------------------------------------------+-------------------------------+
|  [6 cols · 384px]                            |  [6 cols · 384px]             |
|  Certifications Expiring — Next 12 Months    |  Competition Medalists — Blue |
|  (User View · Chart/Grid w/ Drill-Down)      |  & Washed Rind, 2022+ (View)  |
+----------------------------------------------+-------------------------------+
```

#### Widget & Part Mix

| Placement | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `mem-world-map` | `View` | `ICF Members — World Map` (`MJ_BizApps_Common: People`) | Interactive geocoded member map using the built-in `Map` ViewType plugin; clicking a pin opens the member record. |
| `mem-renewal-risk` | `Component` (Runtime TSX) | `MoreCheese/RenewalRiskWatchlist` (`MJ: Components`) | Approved runtime `ComponentSpec` consuming Predictive Studio renewal scores via `utilities.views`, emitting `MemberSelected` and opening records via `WidgetHostProps.onOpenRecord`. |
| `mem-certified-no-events` | `Query` | `Certified Members Without Recent Event Attendance` | Cross-entity retention target list identifying recently certified cheesemakers who have not attended an ICF event in 12 months. |
| `mem-committee-counts` | `Query` | `Member Counts By Committee` | Active vs. historical seat counts across regional chapters and working committees. |
| `mem-expiring-certs` | `View` | `Certifications Expiring — Next 12 Months` (`MoreCheese: Member Certifications`) | Recertification outreach queue with Chart/Grid view switching and instant filter pills. |
| `mem-medalists` | `View` | `Competition Medalists — Blue & Washed Rind, 2022+` (`MoreCheese: Competition Entries`) | Showcase roster for conference speaker recruitment and sponsor spotlights. |

#### Concrete `UIConfigDetails` Blueprint (Card Grid Mixing View, Query & Runtime `ComponentSpec`)

```json
{
  "layout": null,
  "layoutMode": "card-grid",
  "cardGrid": {
    "columns": 12,
    "gapPx": 16,
    "layoutWidth": "full",
    "surface": "dashboard",
    "globalLayout": {
      "placements": [
        {
          "placementId": "mem-world-map",
          "widgetRef": { "partTypeName": "View" },
          "title": "ICF Global Member Footprint",
          "icon": "fa-solid fa-earth-americas",
          "colSpan": 8,
          "rowSpan": 1,
          "heightPx": 432,
          "order": 1,
          "locked": false,
          "config": {
            "type": "View",
            "viewId": "00000000-0000-4000-8000-000000000301"
          }
        },
        {
          "placementId": "mem-renewal-risk",
          "widgetRef": {
            "componentName": "RenewalRiskWatchlist",
            "componentNamespace": "MoreCheese",
            "componentVersion": "1.0.0"
          },
          "title": "Renewal Risk Watchlist",
          "icon": "fa-solid fa-heart-pulse",
          "colSpan": 4,
          "rowSpan": 1,
          "heightPx": 432,
          "order": 2,
          "locked": false,
          "config": {
            "type": "Component",
            "componentName": "RenewalRiskWatchlist",
            "componentNamespace": "MoreCheese",
            "componentVersion": "1.0.0",
            "props": { "minChurnProbability": 0.65, "maxRows": 12 }
          }
        },
        {
          "placementId": "mem-certified-no-events",
          "widgetRef": { "partTypeName": "Query" },
          "title": "Certified Members Missing Events",
          "icon": "fa-solid fa-calendar-xmark",
          "colSpan": 6,
          "rowSpan": 1,
          "heightPx": 384,
          "order": 3,
          "locked": false,
          "config": {
            "type": "Query",
            "queryName": "Certified Members Without Recent Event Attendance",
            "showParameterControls": true
          }
        },
        {
          "placementId": "mem-committee-counts",
          "widgetRef": { "partTypeName": "Query" },
          "title": "Chapter & Committee Participation",
          "icon": "fa-solid fa-people-group",
          "colSpan": 6,
          "rowSpan": 1,
          "heightPx": 384,
          "order": 4,
          "locked": false,
          "config": {
            "type": "Query",
            "queryName": "Member Counts By Committee",
            "showParameterControls": false
          }
        }
      ]
    }
  },
  "settings": {
    "theme": "light",
    "showHeaders": true,
    "enablePopout": false,
    "enableMaximize": true,
    "enableDragDrop": true,
    "enableResize": true
  }
}
```

- **Security & Governance Notes:** `ComponentPanelRenderer` enforces transitive `ApprovalStatus = 'Approved'` across `MoreCheese/RenewalRiskWatchlist` and all its sub-components before mounting `<mj-react-component>`. Inside the TSX component, `utilities.views` passes through `ComponentAccessPolicy` (default-deny `dataRequirements.views`) and server-side FLS/RLS, so regional chapter leads see only members within their permitted chapter scope.

---

### Persona 4: IT / Platform Administrator — *System Health, Permissions/RLS Governance, Jobs & AI Spend*

- **Role & Daily Goals:** Keeps the MJ + MoreCheese platform healthy, verifies scheduled jobs (Loom/sync/email/predictive scoring), tracks AI agent run completion rates and token/cost budgets, resolves duplicate-suspect person records, and audits entity/user permissions.
- **Layout Style:** **Card Grid (`layoutMode: 'card-grid'`, `layoutWidth: 'full'`)** built almost entirely from **shipped MJ Core compiled cross-app widgets** (lazy-loaded on demand from `Admin`, `Scheduling`, `AI`, and `Actions` feature chunks via `LAZY_FEATURE_CONFIG`) paired with live governance views (**AI Models Catalog** and **Platform Users Directory**) — zero custom dashboard code required!

![IT & AI Platform Admin — Operations Cockpit running live inside Home with all 6 cards active: System Health & Diagnostics, Scheduling Health, AI Agent Activity, Actions Summary, AI Models Catalog, and Platform Users Directory](images/home-dashboards/persona-it-admin-cockpit.png)

```text
+--------------------------------------+---------------------------------------+
|  [6 cols · locked · 336px]           |  [6 cols · locked · 336px]            |
|  System Health & Diagnostics         |  Scheduling Health                    |
|  (SystemHealthWidget · Admin)        |  (SchedulingHealthWidget · Scheduling)|
+--------------------------------------+---------------------------------------+
|  [6 cols · 336px]                    |  [6 cols · 336px]                     |
|  AI Agent Activity                   |  Actions Summary                      |
|  (AIAgentActivityWidget · AI)        |  (ActionsSummaryWidget · Actions)     |
+--------------------------------------+---------------------------------------+
|  [6 cols · 384px]                    |  [6 cols · 384px]                     |
|  Duplicate-Suspect People            |  Recent Audit & Error Logs            |
|  (User View · MJ_BizApps_Common)     |  (User View · MJ: Audit Logs)         |
+--------------------------------------+---------------------------------------+
```

#### Widget & Part Mix

| Placement | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `ops-system-health` | `Component` (Compiled) | `SystemHealthWidget` (`Admin` app) | Live platform health, runtime diagnostics, and cache/connection signals. |
| `ops-scheduling-health` | `Component` (Compiled) | `SchedulingHealthWidget` (`Scheduling` app) | Monitors nightly Sonar scoring, duplicate detection, and communications jobs. |
| `ops-ai-activity` | `Component` (Compiled) | `AIAgentActivityWidget` (`AI` app) | Real-time AI agent run volume, success rate, and token throughput. |
| `ops-actions-summary` | `Component` (Compiled) | `ActionsSummaryWidget` (`Actions` app) | Tracks action execution reliability and recently updated automation drivers. |
| `ops-duplicate-people` | `View` | `Duplicate-Suspect People` (`MJ_BizApps_Common: People`) | Data-hygiene worklist joining to data-quality labels for merge review. |
| `ops-audit-logs` | `View` | `MJ: Audit Logs` (Dynamic or saved Entity View) | Live security audit trail (impersonation sessions, permission grants, failed logins). |

#### Concrete `UIConfigDetails` Blueprint (Admin Command Center)

```json
{
  "layout": null,
  "layoutMode": "card-grid",
  "cardGrid": {
    "columns": 12,
    "gapPx": 16,
    "layoutWidth": "full",
    "surface": "dashboard",
    "roleLayouts": [
      {
        "roleId": "E0AFCCEC-6A37-EF11-86D4-000D3A4E707E",
        "roleName": "Administrator",
        "priority": 300,
        "placements": [
          {
            "placementId": "ops-system-health",
            "widgetRef": { "compiledWidgetClassName": "SystemHealthWidget" },
            "title": "System Health & Diagnostics",
            "icon": "fa-solid fa-heart-circle-check",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 1,
            "locked": true
          },
          {
            "placementId": "ops-scheduling-health",
            "widgetRef": { "compiledWidgetClassName": "SchedulingHealthWidget" },
            "title": "Scheduling Health",
            "icon": "fa-solid fa-clock",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 2,
            "locked": true
          },
          {
            "placementId": "ops-ai-activity",
            "widgetRef": { "compiledWidgetClassName": "AIAgentActivityWidget" },
            "title": "AI Agent Activity",
            "icon": "fa-solid fa-robot",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 3,
            "locked": false
          },
          {
            "placementId": "ops-actions-summary",
            "widgetRef": { "compiledWidgetClassName": "ActionsSummaryWidget" },
            "title": "Actions Summary",
            "icon": "fa-solid fa-bolt",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 336,
            "order": 4,
            "locked": false
          },
          {
            "placementId": "ops-duplicate-people",
            "widgetRef": { "partTypeName": "View" },
            "title": "Duplicate-Suspect People",
            "icon": "fa-solid fa-clone",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 384,
            "order": 5,
            "locked": false,
            "config": {
              "type": "View",
              "viewId": "00000000-0000-4000-8000-000000000401"
            }
          },
          {
            "placementId": "ops-audit-logs",
            "widgetRef": { "partTypeName": "View" },
            "title": "Security Audit Logs",
            "icon": "fa-solid fa-shield-halved",
            "colSpan": 6,
            "rowSpan": 1,
            "heightPx": 384,
            "order": 6,
            "locked": false,
            "config": {
              "type": "View",
              "entityName": "MJ: Audit Logs"
            }
          }
        ]
      }
    ]
  },
  "settings": {
    "theme": "light",
    "showHeaders": true,
    "enablePopout": false,
    "enableMaximize": true,
    "enableDragDrop": true,
    "enableResize": true
  }
}
```

- **Security & Governance Notes:** `DiscoverPluggableWidgets` automatically filters out `SystemHealthWidget`, `SchedulingHealthWidget`, `AIAgentActivityWidget`, and `ActionsSummaryWidget` for any user who lacks access to the `Admin`, `Scheduling`, `AI`, or `Actions` applications (`UserHasApplicationAccess`), and adds blocked compiled classes to `BlockedCompiledClasses` so they cannot even leak via local `ClassFactory` fallback.

---

### Persona 5: Data & AI Analyst — *Golden-Layout Multi-Pane SQL, Views & Skip `ComponentSpec` Lab*

- **Role & Daily Goals:** Investigates cohort lifetime value (`Member Lifetime Value by Cohort Year`), course completion drop-offs (`Course Performance Summary` & `Course Dropouts — Affinage & Sensory Tracks`), and cross-filters live SQL results against entity grids and Skip-generated interactive visualizations — maximizing individual panes on demand.
- **Layout Style:** **Golden Layout (`layoutMode: 'golden-layout'`)** analytical workbench using **2×2 dockable tab stacks** (running seamlessly in-place right beneath Home's quiet header or in the Dashboards app), shared **`CohortYear`** and **`SelectedCourseID`** `DashboardProperty` declarations, and live **`RowSelected` → `DashboardWire`** master-detail cross-filtering.

![Data & AI Analyst — Multi-Pane Workbench rendering a live 2x2 8-tab Golden Layout directly beneath the quiet Home header combining governed SQL Queries with live Pie Chart and Pivot Views](images/home-dashboards/persona-analyst-golden-layout.png)

```text
+--------------------------------------+---------------------------------------+
| Top-Left Stack (Master Query)        | Top-Right Stack (Detail View + Chart) |
| [Tab 1] Member Lifetime Value by     | [Tab 1] Member Transaction Ledger     |
|         Cohort Year (Query)          |         by Cohort (Query, wired!)     |
| [Tab 2] Course Performance Summary   | [Tab 2] Course Dropouts — Affinage    |
|         (Query)                      |         & Sensory Tracks (View)       |
+--------------------------------------+---------------------------------------+
| Bottom-Left Stack (Skip Artifact)    | Bottom-Right Stack (Interactive Lab)  |
| [Tab 1] Member Journey Flow (Sankey) | [Tab 1] CohortRevenueExplorer         |
|         (Skip Artifact w/ Analyze)   |         (Runtime ComponentSpec TSX)   |
| [Tab 2] Quarterly Course Completion  | [Tab 2] WebURL — External Docs /      |
|         Rates (Query)                |         Data Dictionary ({CohortYear})|
+--------------------------------------+---------------------------------------+
```

#### Widget & Part Mix

| Panel | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `an-ltv-cohort` | `Query` | `Member Lifetime Value by Cohort Year` | Master cohort table; clicking any join-year row emits `RowSelected` (`CohortYear`) via a wire. |
| `an-ledger-cohort` | `Query` | `Member Transaction Ledger by Cohort` | Automatically re-runs with `MappedParameters: { CohortYear }` whenever the analyst selects a cohort on the left. |
| `an-course-perf` | `Query` | `Course Performance Summary` | Tabbed alongside LTV for learning-program cohort analysis. |
| `an-course-dropouts` | `View` | `Course Dropouts — Affinage & Sensory Tracks` (`MoreCheese: Course Enrollments`) | Live entity view where analysts can switch to Pivot or Chart ViewType or inspect student records in place. |
| `an-sankey-artifact` | `Artifact` | `Member Journey Flow (Sankey)` (Skip Artifact) | Visual conversion flow with one-click **Analyze** to hand the live `DataSnapshot` directly to Skip/Sage. |
| `an-cohort-spec` | `Component` (Runtime TSX) | `MoreCheese/CohortRevenueExplorer` (`MJ: Components`) | Custom Skip-authored interactive `ComponentSpec` mapped to `CohortYear` via `inputMappings`. |

#### Concrete `UIConfigDetails` Blueprint (Cross-Filtered Golden Layout Lab)

```json
{
  "layoutMode": "golden-layout",
  "Properties": [
    {
      "Name": "CohortYear",
      "Type": "number",
      "Description": "Active member join cohort year driving ledger, ComponentSpec, and docs panels",
      "Default": { "Kind": "Fixed", "Value": 2024 }
    }
  ],
  "Wires": [
    {
      "Panel": "an-ltv-cohort",
      "Event": "RowSelected",
      "Value": "CohortYear",
      "Property": "CohortYear"
    }
  ],
  "layout": {
    "resolved": true,
    "root": {
      "type": "column",
      "content": [
        {
          "type": "row",
          "content": [
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Member LTV by Cohort Year",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "an-ltv-cohort",
                    "title": "Member LTV by Cohort Year",
                    "icon": "fa-solid fa-coins",
                    "partTypeId": "0EBDB415-EE18-46D4-B12E-03F3770921BA",
                    "config": {
                      "type": "Query",
                      "queryName": "Member Lifetime Value by Cohort Year",
                      "showParameterControls": true
                    }
                  }
                }
              ]
            },
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Transaction Ledger (Wired to Cohort)",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "an-ledger-cohort",
                    "title": "Transaction Ledger (Wired to Cohort)",
                    "icon": "fa-solid fa-list-ol",
                    "partTypeId": "0EBDB415-EE18-46D4-B12E-03F3770921BA",
                    "config": {
                      "type": "Query",
                      "queryName": "Member Transaction Ledger by Cohort",
                      "showParameterControls": true,
                      "inputMappings": [
                        { "Input": "CohortYear", "Property": "CohortYear" }
                      ]
                    }
                  }
                }
              ]
            }
          ]
        },
        {
          "type": "row",
          "content": [
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Member Journey Flow (Sankey)",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "an-sankey-artifact",
                    "title": "Member Journey Flow (Sankey)",
                    "icon": "fa-solid fa-diagram-project",
                    "partTypeId": "7191FBEE-C686-4D5F-94BA-1B4C6BF700C5",
                    "config": {
                      "type": "Artifact",
                      "artifactId": "5117E7AB-B26E-4134-9939-E4E0DBFEC681",
                      "versionNumber": 1,
                      "showHeader": false,
                      "showTabs": true
                    }
                  }
                }
              ]
            },
            {
              "type": "stack",
              "content": [
                {
                  "type": "component",
                  "title": "Cohort Revenue Explorer (TSX)",
                  "componentType": "dashboard-panel",
                  "componentState": {
                    "id": "an-cohort-spec",
                    "title": "Cohort Revenue Explorer (TSX)",
                    "icon": "fa-solid fa-cubes",
                    "partTypeId": "D853C60E-B179-4B80-BFF3-B3BAF7A6559F",
                    "config": {
                      "type": "Component",
                      "componentName": "CohortRevenueExplorer",
                      "componentNamespace": "MoreCheese",
                      "componentVersion": "1.0.0",
                      "inputMappings": [
                        { "Input": "cohortYear", "Property": "CohortYear" }
                      ]
                    }
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  },
  "settings": {
    "theme": "light",
    "showHeaders": true,
    "enablePopout": false,
    "enableMaximize": true,
    "enableDragDrop": true,
    "enableResize": true
  }
}
```

- **Security & Governance Notes:** `DashboardPropertyResolver` guarantees loop-free event propagation (`an-ltv-cohort` is excluded from seeing the `CohortYear` value its own `RowSelected` event set). Analysts developing a brand-new `ComponentSpec` can preview their own unapproved component via `AllowAuthorPreview` (showing the amber *Author Preview* banner), while teammates cannot render it until an admin sets `ApprovalStatus = 'Approved'`.

---

### Persona 6: Power User / Member Services Coordinator — *Daily Kanban Tasks, Quick Entity Launcher & Pinned Shortcuts*

- **Role & Daily Goals:** Handles incoming member onboarding (especially non-English new members), clears daily support tasks and open quotes on a Kanban board, runs one-click Action Pins (e.g., *Send Welcome Kit* or *Refresh Member Roster*), and jumps straight into `People`, `Organizations`, `Order Headers`, and `Member Profiles` in Data Explorer — with two saved personal layout snapshots (*Daily Triage* vs. *Conference Week*).
- **Layout Style:** **Personal Card Grid Overlay (`MJ: Dashboard User States`)** layered cleanly on top of the Org Default Home layout, taking advantage of **Pinned Shortcuts**, live **Order Pipeline (Kanban)** views, lazy-loaded **`DataExplorerEntitiesWidget`**, **Non-English Onboarding** queues, and **Saved Layout Versions**.

![Power User — Daily Member Services Home rendering Pinned Shortcuts, live Order Pipeline Kanban board, lazy-loaded Data Explorer Entities quick launcher, and Non-English Member Onboarding directly inside Home](images/home-dashboards/persona-power-user-home.png)

```text
+------------------------------------------------------------------------------+
|  [12 cols · Auto]  Pinned Shortcuts & One-Click Action Pins (HomePinned)     |
+---------------------------------------+--------------------------------------+
|  [8 cols · 432px]                     |  [4 cols · 432px]                    |
|  Orders — Open Quotes & Drafts        |  Data Explorer Entities              |
|  (User View · Kanban by Status)       |  (DataExplorerEntitiesWidget)        |
+---------------------------------------+--------------------------------------+
|  [7 cols · 384px]                     |  [5 cols · 384px]                    |
|  New Members — Last 12 Months,        |  Notifications & Activity            |
|  Non-English Speakers (User View)     |  (HomeNotificationsSummaryWidget)    |
+---------------------------------------+--------------------------------------+
```

#### Widget & Part Mix

| Placement | Part Type | Source / Driver | Role in Workflow |
|---|---|---|---|
| `home-pinned-shortcuts` | `Component` (Compiled) | `HomePinnedShortcutsWidget` | Grouped pins for *Daily Queue* (saved views + one-click Action Pins configured with `action-pin-config-dialog`). |
| `coord-open-quotes` | `View` | `Orders — Open Quotes & Drafts, Summer 2026` (`MJ_BizApps_Orders: Order Headers`) | Rendered in **Kanban** ViewType right on Home; drag cards between stages or click to open the slide-in inspector. |
| `coord-entity-launcher` | `Component` (Compiled) | `DataExplorerEntitiesWidget` (`Data Explorer` app) | One-click search & launch into `MoreCheese: Member Profiles`, `MJ_BizApps_Common: People`, `Organizations`, and `Tasks`. |
| `coord-new-non-english` | `View` | `New Members — Last 12 Months, Non-English Speakers` (`MoreCheese: Member Profiles`) | Drives the translated-onboarding outreach list with inline spreadsheet editing. |
| `user-widget-notifications-summary` | `Component` (Compiled) | `HomeNotificationsSummaryWidget` | Opt-in Notifications & Activity card added from the Part Gallery for unread mentions, task assignments, and anchored record-comment alerts. |

#### Concrete Personal Overlay Blueprint (`MJ: Dashboard User States.UserState.cardGridLayout`)

```json
{
  "cardGridLayout": {
    "overlay": {
      "layoutWidth": "full",
      "placements": {
        "home-quick-access": {
          "placementId": "home-quick-access",
          "hidden": true
        }
      },
      "addedPlacements": [
        {
          "placementId": "user-part-view-open-quotes",
          "widgetRef": { "partTypeName": "View" },
          "title": "Open Quotes & Drafts (Kanban)",
          "icon": "fa-solid fa-table-columns",
          "colSpan": 8,
          "rowSpan": 1,
          "heightPx": 432,
          "order": 2,
          "locked": false,
          "surface": "home",
          "config": {
            "type": "View",
            "viewId": "00000000-0000-4000-8000-000000000601"
          }
        },
        {
          "placementId": "user-widget-data-explorer-entities",
          "widgetRef": { "compiledWidgetClassName": "DataExplorerEntitiesWidget" },
          "title": "Data Explorer Entities",
          "icon": "fa-solid fa-compass",
          "colSpan": 4,
          "rowSpan": 1,
          "heightPx": 432,
          "order": 3,
          "locked": false,
          "surface": "home"
        },
        {
          "placementId": "user-part-view-non-english-onboarding",
          "widgetRef": { "partTypeName": "View" },
          "title": "New Non-English Members (12m)",
          "icon": "fa-solid fa-language",
          "colSpan": 7,
          "rowSpan": 1,
          "heightPx": 384,
          "order": 4,
          "locked": false,
          "surface": "home",
          "config": {
            "type": "View",
            "viewId": "00000000-0000-4000-8000-000000000602"
          }
        },
        {
          "placementId": "user-widget-notifications-summary",
          "widgetRef": { "compiledWidgetClassName": "HomeNotificationsSummaryWidget" },
          "title": "Notifications & Activity",
          "icon": "fa-solid fa-bell",
          "colSpan": 5,
          "rowSpan": 1,
          "heightPx": 384,
          "order": 5,
          "locked": false,
          "surface": "home"
        }
      ]
    },
    "versions": [
      {
        "id": "ver-daily-triage",
        "name": "Daily Triage",
        "createdAt": "2026-12-01T14:00:00.000Z",
        "autoSaved": false,
        "summary": "4 added, 1 hidden",
        "overlay": { "placements": {} }
      }
    ],
    "activeVersionId": "ver-daily-triage",
    "updatedAt": "2026-12-11T12:00:00.000Z"
  }
}
```

- **Security & Governance Notes:** Personal overlays never mutate the shared Org Default or Role `MJ: Dashboards` row. Because `home-quick-access` is unlocked on Org Default, the coordinator can hide it (`hidden: true`) and restore it anytime from the *Hidden from your view* strip or via **Reset...** (which automatically snapshots their current layout first). Inline edits inside embedded `View` parts respect `GridEditSessionCore` (entity `CanUpdate` + FLS `GetDeniedUpdateFields` + optimistic concurrency).

---

## 5. Shipping Dashboards & Cross-App Widgets as Declarative Metadata

Teams ship dashboards, role defaults, and pluggable widgets as version-controlled JSON metadata synced via **`mj sync push`** — keeping Git as the source of truth while the release process generates the net metadata migration (see [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) and [`RELEASE_METADATA_MIGRATIONS_GUIDE.md`](RELEASE_METADATA_MIGRATIONS_GUIDE.md)).

### 5.1 Authoring a Metadata Dashboard (`metadata/dashboards/`)

Every record needs a deterministic UUID `primaryKey` (from `uuidgen`) and `@lookup:` / `@parent:` references so IDs stay portable across databases:

```json
[
  {
    "primaryKey": {
      "ID": "5A7C9E21-4D6B-4F83-B2E7-9C1D3F5A7B60"
    },
    "fields": {
      "Name": "Membership Leadership Overview",
      "Description": "Card Grid overview of global member footprint, renewal risk, and chapter engagement.",
      "UserID": "@lookup:MJ: Users.Name=System",
      "CategoryID": "@lookup:MJ: Dashboard Categories.Name=More Cheese",
      "Type": "Config",
      "Scope": "Global",
      "EnvironmentID": "@lookup:MJ: Environments.Name=Default",
      "UIConfigDetails": "@file:./configs/membership-leadership-overview.json"
    },
    "relatedEntities": {
      "MJ: Dashboard User Preferences": [
        {
          "primaryKey": {
            "ID": "8D1F4B2A-9C3E-47F1-92A4-0E5B6C7D8E9F"
          },
          "fields": {
            "DashboardID": "@parent:ID",
            "UserID": null,
            "Scope": "Global",
            "DisplayOrder": 1
          }
        }
      ]
    }
  }
]
```

Push locally during development:

```bash
npx mj sync push --dir ./metadata/dashboards
```

> [!TIP]
> **Training & Demo Onboarding with Template Users:** When shipping a training environment or OpenApp demo (like MoreCheese's `demo.user@morecheese.org`), declare `"templateUser"` in `mj-app.json` and clone the curated pins, Home overlay, and dashboards cleanly onto each student's account via:
> ```bash
> mj user clone --from demo.user@morecheese.org --email student@example.com --first Maya --last Patel
> ```

### 5.2 Registering a Cross-App Widget from an OpenApp

To surface your app's own widget inside **every** user's Unified Part Gallery (under your app's pill, filtered by application access, and lazy-loaded on demand):

1. **Implement a `BaseDashboardPart` subclass** (for Compiled Angular) and register it with a **string literal key** — `@RegisterClass(BaseDashboardPart, 'MoreCheeseRenewalSummaryWidget')` (never a variable/const, so the static AST manifest scanner extracts the key cleanly!) — inside a lazy-loadable Angular subpath export (see [`LAZY_LOADING_GUIDE.md`](LAZY_LOADING_GUIDE.md) and [`DASHBOARD_BEST_PRACTICES.md`](DASHBOARD_BEST_PRACTICES.md#publishing-an-app-dashboard-part-via-metadataapplications)).
2. **Or author a runtime TSX/JSX `ComponentSpec`** using `WidgetHostProps` (`onOpenRecord`, `onInvokeAction`, `onNotify`, `onSaveUserSettings`) and `utilities.views` (see [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)).
3. **Declare the `MJ: Components` row** inside your app's `metadata/applications/.<app>-application.json` under `relatedEntities["MJ: Components"]`:

```json
{
  "fields": { "Name": "MoreCheese" },
  "relatedEntities": {
    "MJ: Components": [
      {
        "primaryKey": {
          "ID": "7B2E9A41-6C8D-4F12-A3E5-19D8C7B6A5F4"
        },
        "fields": {
          "ApplicationID": "@parent:ID",
          "Name": "MoreCheeseRenewalSummaryWidget",
          "Namespace": "MoreCheese",
          "Version": "1.0.0",
          "Title": "Renewal Pulse",
          "Description": "Active member renewals, 30-day expirations, and Predictive Studio churn alerts.",
          "Type": "Widget",
          "Status": "Published",
          "ApprovalStatus": "Approved",
          "ExecutionMode": "Compiled",
          "DriverClass": "MoreCheeseRenewalSummaryWidget",
          "Icon": "fa-solid fa-cheese",
          "Category": "Membership",
          "SupportedSurfaces": "home,dashboard",
          "Specification": {
            "name": "MoreCheeseRenewalSummaryWidget",
            "namespace": "MoreCheese",
            "version": "1.0.0",
            "title": "Renewal Pulse",
            "type": "widget",
            "driverClass": "MoreCheeseRenewalSummaryWidget",
            "defaultColSpan": 6,
            "supportedSurfaces": ["home", "dashboard"],
            "selfHeaded": true,
            "properties": [
              {
                "name": "lookaheadDays",
                "type": "number",
                "description": "Days ahead to inspect upcoming renewals",
                "required": false,
                "defaultValue": 30
              }
            ]
          }
        }
      }
    ]
  }
}
```

4. **Regenerate the lazy-loading manifest** (`mj codegen manifest --lazy-config`) and push metadata (`mj sync push`). The widget immediately appears in the Unified Part Gallery under the **MoreCheese** pill on Home, Dashboards, and any app hosting `<mj-dashboard-viewer>`.

---

## 6. MJ Academy Training Curriculum Mapping

This modular curriculum maps hands-on **MJ Academy** courses and certification labs across MemberJunction's Home App, Metadata Dashboards, Golden Layout Workbenches, and Data Explorer viewing stack — using the **MoreCheese Association (ICF)** dataset so every learner practices on authentic association workflows.

```mermaid
flowchart LR
    T1["Track 1: Home App &\nPersonal Workspace\n(60 min · All Users)"] --> T2["Track 2: No-Code Metadata\nDashboards & Parts\n(90 min · Power Users & Analysts)"]
    T2 --> T3["Track 3: Golden Layout,\nProperties & Event Wires\n(90 min · Analysts & Builders)"]
    T1 --> T4["Track 4: Data Explorer,\nUser Views, Queries & Lists\n(120 min · All Builders)"]
    T4 --> T2
    T3 --> T5["Track 5: Governance, Role Layers\n& Cross-App Widget Authoring\n(120 min · Admins & Developers)"]
```

### Modular Course & Lab Blueprint

| Track | Target Audience | Duration | Core MJ Capabilities Covered | Hands-On MoreCheese Lab Exercise | Verification Checkpoint | Primary Reference Docs |
|---|---|---|---|---|---|---|
| **Track 1: Home App & Personal Workspace Mastery** | All business users, coordinators, executives | 60 min | Quiet View Mode vs. Customize Mode; 12-col drag & 48px height resize; `Standard` vs. `Full Width`; Pin to Home (user avatar menu, tab context menu, Action Pins); Saved Layout Versions & Reset snapshots | **Lab 1 (Persona 6):** Customize Home for a Member Services Coordinator — hide Quick Access, add `DataExplorerEntitiesWidget` + `Orders — Open Quotes & Drafts` (Kanban), pin an Action shortcut, save a *"Daily Triage"* version, test Reset + Restore. | Learner demonstrates two switchable layout versions stored in `MJ: Dashboard User States` and an active Action Pin on Home. | This guide ([§2](#2-how-the-home-app-works-and-reusing-the-canvas-in-any-app)) |
| **Track 2: No-Code Metadata Dashboards & Part Composition** | Power users, department leads, analysts | 90 min | Dashboards Library & Categories; Card Grid creation; Unified Part Gallery (`Data & Views`, App pills, `Custom`); configuring `View`, `Query`, `Artifact`, `WebURL`, and `Component` parts; sharing via `MJ: Dashboard Permissions` (`View` / `Edit` / `Owner`) | **Lab 2 (Persona 3):** Build the *Membership & Events Operations* Card Grid dashboard combining `ICF Members — World Map` (`View`), `Certified Members Without Recent Event Attendance` (`Query`), `Member Counts By Committee` (`Query`), and a Skip `Artifact`, then share read-only with a peer. | Dashboard renders live across all 4 parts with zero errors; peer confirms read-only enforcement. | This guide ([§3](#3-building-metadata-dashboards--complete-part-type-reference)) |
| **Track 3: Golden Layout Workbenches, Properties & Cross-Filtering Wires** | Data analysts, finance leads, solution architects | 90 min | `layoutMode: 'golden-layout'` splitters & tab stacks; declaring typed `DashboardProperty` defaults; mapping `inputMappings` on Queries, Views, Components, and WebURL `{Placeholders}`; wiring `RowSelected` / `RecordSelected` events without loops; AI Studio co-authoring | **Lab 3 (Personas 2 & 5):** Build the *Cohort & Close Workbench* in Golden Layout — wire `Member Lifetime Value by Cohort Year` (`RowSelected` → `CohortYear`) into `Member Transaction Ledger by Cohort` and `CohortRevenueExplorer` (`ComponentSpec`), and use `Analyze` on a Skip Sankey artifact. | Clicking any cohort year updates both wired downstream panes immediately without reloading the master pane. | This guide ([§3.1–3.2](#3-building-metadata-dashboards--complete-part-type-reference), [§4](#persona-5-data--ai-analyst--golden-layout-multi-pane-sql-views--skip-componentspec-lab)) |
| **Track 4: Data Explorer, User Views, Stored Queries & Lists** | Analysts, power users, app builders | 120 min | `MJ: User Views` vs. `MJ: Queries`; all 10 pluggable ViewTypes (Grid, Cards, Kanban, Chart w/ Top-N Pie & drill-down, Pivot, Timeline, Map, Calendar, Cluster, TagCloud); Just Ask AI view mutations; structured `CompositeFilterDescriptor` pills; Alternate Base Views; `MJ: Lists` membership filters; `{{query:"..."}}` composition | **Lab 4 (MoreCheese Data Mastery):** Use Just Ask to build *"Competition Medalists — Blue & Washed Rind, 2022+"*, switch to Top-N Pie Chart + Pivot drill-down, save as a shared `MJ: User View`, author a parameterized `MJ: Query` with `{{query:"..."}}` reuse, and embed both on a dashboard. | Saved view and parameterized query run cleanly in both Data Explorer and embedded dashboard parts under FLS. | [`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md), [`MJ_QUERY_LANGUAGE.md`](MJ_QUERY_LANGUAGE.md), [`ALTERNATE_BASE_VIEWS_GUIDE.md`](ALTERNATE_BASE_VIEWS_GUIDE.md) |
| **Track 5: Governance, Layered Role Rollout & Cross-App Widget Authoring** | Platform administrators, OpenApp developers | 120 min | 3-tier Card Grid admin editing (Org Default vs. Role Layouts + `priority` + `locked: true`); FLS + RLS + `MJ: Query Roles` + `ApprovalStatus = 'Approved'` verification; embedding `<mj-dashboard-viewer>` / `<mj-dashboard-editor>` in custom apps; publishing compiled `BaseDashboardPart` or runtime `ComponentSpec` widgets in `MJ: Components`; `mj sync push` & `mj user clone` | **Lab 5 (Personas 1 & 4 + OpenApp Dev):** Configure an `Executive` Role Layer (`priority: 200`, locked KPI cards) and an `Administrator` Command Center (`SystemHealthWidget` + `SchedulingHealthWidget` + `AIAgentActivityWidget`), verify non-admin users cannot discover admin widgets, and package a custom widget via `metadata/applications/`. | Locked placements resist personal overrides; non-admin test user sees zero admin widgets in the Part Gallery; metadata syncs cleanly via `mj sync push`. | This guide ([§2.4](#24-reusing-the-exact-same-widget-canvas-inside-any-app-or-bizapp), [§5](#5-shipping-dashboards--cross-app-widgets-as-declarative-metadata)), [`DASHBOARD_BEST_PRACTICES.md`](DASHBOARD_BEST_PRACTICES.md), [`FIELD_LEVEL_SECURITY_GUIDE.md`](FIELD_LEVEL_SECURITY_GUIDE.md), [`LAZY_LOADING_GUIDE.md`](LAZY_LOADING_GUIDE.md) |

### Recommended Instructor Environment Setup

1. Provision a clean MoreCheese demo database (`MemberJunction/more-cheese`) with `MJ: Dashboards`, `MJ: User Views`, `MJ: Queries`, and `MJ: Components` synced.
2. Create one non-admin student account per learner using `mj user clone --from demo.user@morecheese.org --email <student> ...` plus role-test accounts (`Executive`, `Finance`, `Membership Leadership`, `Administrator`, `UI`) — or enable [**User Impersonation**](USER_IMPERSONATION_GUIDE.md) for instructors to demonstrate live 3-tier Role Layer switching and FLS/RLS scoping in front of the class without logging out.

---

## Related Guides & Package References

- [Dashboard Best Practices](DASHBOARD_BEST_PRACTICES.md) — Chrome, design tokens, `NotifyLoadComplete`, and widget authoring
- [Data Explorer Guide](DATA_EXPLORER_GUIDE.md) — Interactive browsing surface paired with dashboards
- [User Views and Data Explorer Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) — Saved views powering dashboard data grids
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — Deep-linking dashboard tabs and query params
- [AI Usage and Cost Analytics Guide](AI_USAGE_AND_COST_ANALYTICS_GUIDE.md) — Rules for cost/spend widgets and analytics dashboards
- [`packages/Angular/Explorer/dashboards/CLAUDE.md`](../packages/Angular/Explorer/dashboards/CLAUDE.md) — Explorer dashboard package conventions
- [`packages/Angular/Explorer/dashboards/README.md`](../packages/Angular/Explorer/dashboards/README.md) — Dashboard catalog and module overview
- [`packages/Angular/Explorer/explorer-core/README.md`](../packages/Angular/Explorer/explorer-core/README.md) — Explorer shell and resource registration
