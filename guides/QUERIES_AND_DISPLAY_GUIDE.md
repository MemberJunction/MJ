# Queries, Query Builder & Bidirectional View ↔ Query Display Guide

> **Turn SQL into living interactive applications — and connect every Query, User View, and Entity Form in both directions.**
>
> In MemberJunction, a saved Query is never trapped inside a flat table. Every `MJ: Queries` record renders across **all 13+ display modalities** (Grid, Chart, Pivot, Map, Timeline, Kanban, Cards, Calendar, Gantt, Cluster, Tag Cloud, Graph, and Hierarchy), composes cleanly from reusable building blocks (`{{query:"..."}}`), can be authored conversationally with **Query Builder** and **"Just Ask"**, and links **bidirectionally** to any `MJ: User View`, any parameterized child Query, and any **Form Contribution** — with zero database migrations and full Field-Level Security (FLS).

> **Companion Guides:** **[User Views & Data Explorer Architecture Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** (the complete `L0 → L5` Viewing System, 13+ modalities, Pivot conditional formatting, Master-Detail, and Layer X-Ray) · **[MJ Query Language v1](MJ_QUERY_LANGUAGE.md)** (SQL template syntax, Nunjucks holes, filters, `{{query:"..."}}` composition grammar, and save-time diagnostics) · **[Data Explorer Command Studio Guide](DATA_EXPLORER_GUIDE.md)** (the 4-tab `Data / Views / Queries / Lists` workspace) · **[Viewing Components & `ComponentSpec` API Guide](VIEWING_COMPONENTS_API_GUIDE.md)** (L0–L3 props, methods & TSX/JSX authoring) · **[Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md)** (Form Contributions & cross-framework `L0 → L5` Forms).

---

## Why Queries in MemberJunction Are Different

Most data platforms force an artificial wall between **operational views** (single-table grids with forms and drill-downs) and **analytical queries** (read-only SQL outputs stuck in a dead-end table or a disconnected BI tool). MemberJunction tears that wall down.

Because both `MJ: User Views` and `MJ: Queries` share the same **`L0 → L5` Display Architecture** (`@memberjunction/display-core` → `@memberjunction/viewing-core` → `@memberjunction/ng-data-viewer` / `@memberjunction/display-react`), they share **one unified visual runtime**:

| Capability | Traditional BI / SQL Tools | MemberJunction Queries (`MJ: Queries`) |
|---|---|---|
| **Display Modalities** | Flat table or single chart per tool | **All 13+ persisted display modalities** (`ViewTypeID` + `DisplayState`) — switch on the fly or save as the default |
| **SQL Reusability** | Copy-pasted CTEs that drift across reports | **First-class `{{query:"Category/Name"}}` composition** with clickable inline lineage inspection |
| **Natural-Language Authoring** | Manual SQL required for every question | **Query Builder** AI agent writes, validates, tests, and composes governed SQL; **"Just Ask"** filters views & queries in plain English |
| **Drill-Down into Operational Records** | Dead end — copy an ID and search another app | **Bidirectional View ↔ Query Interoperability**: expand any Query row into a live **Saved User View**, **Form Contribution**, or **parameterized child Query** — and expand any **User View** row into a **Query**! |
| **Multi-Entity Joins & Aggregations** | Breaks row keys or loses entity context | **Four-Grain Row Analyzer** separates sort-invariant Row Identity from multi-entity **Entity Anchors** and time-bucket ranges |
| **Dual-Dialect Safety & Governance** | Hand-interpolated SQL strings | **Server-validated `RunQuery` parameters** + dialect-quoted `PlatformSQL` (`sqlserver` + `postgresql`), `UserCanRun` permissions, Approved/Draft governance, and full FLS |

---

## Live Showcase: Every Modality Powered by Governed Queries (More Cheese)

All screenshots below are captured live against **More Cheese** — MemberJunction's realistic multi-app showcase (Membership, Orders, Events, Courses, Certifications, Tasks, and CRM running over `MJAPI` + `MJExplorer`).

### 1. Bidirectional View ↔ Query Drill-Down in One Click

From a **`People 360` User View**, expanding *Franek Abreu* opens **`Membership Status (Query)`** live right inside the grid row — complete with the `@PersonID` provenance pill, clean `0px`-aligned collapsible tree-branch rail, 7 entity/contribution/query tabs, an **`Open Query`** full-tab handoff button, and 6 sibling people visible right underneath:

![View to Query Drilldown — People 360 expanded to live Membership Status Query with @PersonID provenance pill, clean tree-branch rail, and 7 tab icons](assets/viewing-and-queries/master-detail-people360-query-tab.png)

Flip the direction! From **`Canonical Member Directory`** — a deduplicated multi-entity **SQL Query** — expanding *ICF-101736* renders BOTH a live **`MoreCheese Membership` Form Contribution** (resolved via `entityAnchor: MJ_BizApps_Common: People`) AND the member's live **`Order History (6)` Saved User View** with an active `BillToPersonID` provenance pill:

![Query to Form Contribution via Entity Anchor — Canonical Member Directory Query Grid expanded to live MoreCheese Membership Form Panel](assets/viewing-and-queries/query-to-form-contribution.png)

![Query to Saved User View — Canonical Member Directory Query Grid expanded to live Order History (6) with BillToPersonID provenance pill and Open Full View button](assets/viewing-and-queries/query-to-saved-view-orders.png)

### 2. Saved Non-Table Query Display States Across All 13+ Modalities

Every `MJ: Queries` record stores `ViewTypeID` and camelCase `DisplayState` — the exact same persisted schema as `MJ: User Views`. Open a query and it launches straight into its best visual modality:

#### Spatial Map Query — Active Members by Geography (`@memberjunction/geo-maps`)
![Saved Query rendered as Interactive Spatial Map — More Cheese Active Members](assets/viewing-and-queries/query-display-map-active-members.png)

#### Pivot Studio Query — Orders & Captured Payments Cross-Tab
![Saved Query rendered as Interactive Pivot Table — Orders and Captured Payments Summary](assets/viewing-and-queries/query-display-pivot-orders-payments.png)

#### Chart Query — Event Registration Rollup & Aggregated Click-Drilldown
![Saved Query rendered as Bar Chart — Event Registration Rollup](assets/viewing-and-queries/query-display-chart-event-rollup.png)

Clicking any bar on an aggregated Chart Query opens a color-matched drill-down tab below the chart — and if no detail target is wired yet, shows a zero-friction 1-click **`Connect a Detail View or Query →`** prompt right inside the tab header:

![Aggregated Chart Query Click-Drilldown — Course Enrollment Summary horizontal bar chart with color-matched tab and 1-click Connect a Detail View or Query CTA](assets/viewing-and-queries/query-chart-click-connect-cta.png)

#### Split Timeline Query — Centered Alternating Release & Version History
![Saved Query rendered as Centered Alternating Split Timeline — Server Installed Version History](assets/viewing-and-queries/timeline-split-centered.png)

#### Kanban, Cards & Tag Cloud Queries
![Saved Query rendered as Kanban Board — More Cheese Issues](assets/viewing-and-queries/query-display-kanban-issues.png)

![Saved Query rendered as Cards Gallery — Certified Members](assets/viewing-and-queries/query-display-cards-certified-members.png)

![Saved Query rendered as Interactive Tag Cloud — Entity Record Changes](assets/viewing-and-queries/query-display-tagcloud-entity-changes.png)

---

## Choosing Between User Views and Stored Queries

Use this decision matrix whenever you design a new surface, dashboard widget, or drill-down target:

| Dimension | `MJ: User Views` | `MJ: Queries` |
|---|---|---|
| **Primary Question** | *"Show me records of one Entity (`People`, `Order Headers`, `Tasks`) with filters, inline edits, and related drill-downs."* | *"Join multiple entities, roll up metrics across time buckets, run CTEs/window functions, or compose reusable analytical logic."* |
| **Row Grain** | Always `G1a` — `1:1` Primary Key of one Entity | Any of **four Row Grains**: `G1a` Single-Entity, `G1b` Multi-Entity Join, `G2` Dimension/Time-Bucket Aggregation, `G3` Computed Projection |
| **Inline Editing** | Full FLS/RLS inline editing & `TransactionGroup` bulk updates | Read-only result set — drill into any linked Entity Form or Saved View to edit! |
| **Display Modalities** | All 13+ modalities (`Grid` through `Hierarchy`) | All 13+ modalities (`Grid` through `Hierarchy`) |
| **Master-Detail & Drill-Downs** | Record Overview, Form Contributions, Inbound-FK Saved Views, **Parameterized Queries** | **Saved Views**, **Parameterized Child Queries** (with `parent-param` pass-through), **Form Contributions** (via `entityAnchor`), Record Overview |
| **Natural-Language AI** | **"Just Ask"** (`<mj-ai-filter-bar>`) modifies filters, sorting & view type in real time | **Query Builder** AI agent authors, composes (`{{query:"..."}}`), tests, and saves reusable SQL + display state |
| **Execution Transport** | `RunView` (`WireFormat: 'columnar'`, `AfterKey` keyset paging) | `RunQuery` (server-validated typed `Parameters`, caching, composition expansion) |

---

## Track 1 — For End Users & Analysts: Query Builder + "Just Ask" (Zero SQL)

You never need to write SQL by hand to harness MemberJunction's query engine.

### Authoring & Composing Governed Queries with Query Builder

The **Query Builder** (`Edit Query` drawer + the conversational **Query Builder AI Agent**) lets analysts and operators build reusable, parameterized queries visually or via natural language:

1. **Composable Building Blocks (`{{query:"..."}}`)**: Reference any approved Golden Query by category path — for example `{{query:"Golden-Queries/Membership/Canonical Person Map"}}` — instead of rewriting complex deduplication or join logic. The shared **`<mj-query-sql-viewer>`** highlights every composition token and turns it into a clickable breadcrumb inspector so anyone can trace data lineage in place.
2. **Typed Parameters & Safe Filters**: Define `{{ ParameterName | sqlString }}`, `{{ StatusList | sqlIn }}`, or `{{ StartDate | sqlDate }}` holes — the Query Viewer automatically renders a typed parameter form before execution.
3. **Reusable & Approval Governance**: Mark foundational queries as **Reusable** (`UsesTemplate`, `Reusable`) and submit them for **Approved** status so downstream analysts and AI agents build on vetted metrics.

![Query Builder — Edit Query drawer showing Reusable composition with live {{query:"Golden-Queries/Membership/Canonical Person Map"}} syntax highlighting](assets/viewing-and-queries/query-builder-composition.png)

### Natural-Language Exploration with "Just Ask"

On any entity view inside Data Explorer, type plain English into the **"Just Ask"** bar (`<mj-ai-filter-bar>`) to filter, sort, or switch display modalities instantly — with full Field-Level Security enforcement (denied columns are stripped before the LLM ever sees the schema):

- **`"people in CA"`** → filters `People` to 331 California records with transparent visual filter pills
- **`"orders over 500 sorted by total descending"`** → filters `Order Headers` to 393 high-value orders and applies descending sort
- **`"open tasks"`** → filters `Tasks` to 65 active items
- **`"organizations in the United States"`** → filters `Organizations` to 301 domestic organizations

![Just Ask on People — "people in CA" returning 331 records with live visual filter pills](assets/viewing-and-queries/just-ask-people-ca.png)

![Just Ask on Order Headers — "orders over 500 sorted by total descending" returning 393 records](assets/viewing-and-queries/just-ask-orders-over-500.png)

---

## Queries Workspace Studio, Favorites & Left-Rail `MJ: Queries` Form

The Queries Workspace (`QueryBrowserResourceComponent` + `<mj-query-viewer>`) and the `MJ: Queries` entity form deliver a cohesive, studio-grade authoring and exploration experience:

- **2-Tab `Display & Drill-Downs` Property Sheet (`<mj-display-config-prop-sheet>`)**: Combines modality-specific **Display** controls (Chart axes/series/grouping, Pivot rows/columns/formatting, Map layers, Grid options) and **Drill-Downs** wiring in one unified slide-in drawer.
- **Resizable Slide-In Drawers Persisted in `UserInfoEngine`**: Both the Display & Drill-Downs drawer and the SQL Edit drawer support mouse drag and accessible keyboard resizing (`ArrowLeft`/`ArrowRight`, `Shift` for 48px steps, clamped between `380px` and `85vw`), persisting per-user widths in `UserInfoEngine.Instance` (`MJ.Queries.DisplayDrawerWidthPx` and `MJ.Queries.EditDrawerWidthPx`) — never `localStorage`.
- **`MJ: User Favorites` Star & Collapsible Left-Rail Favorites**: Click the star on any query to persist via `SetRecordFavoriteStatus`. Starred queries sync reactively into the collapsible **Favorites** section at the top of the Queries left rail.
- **Strict Permission, RLS & Approval Gating**: Save, display-config persistence, and status transitions strictly honor entity `CanUpdate`, row-level security, and `UserCanApproveQueries(user, provider)` (`@memberjunction/core-entities`).

![Queries Workspace — Left-rail Favorites, live Combo Chart display, and 2-tab Display & Drill-Downs resizable property sheet](assets/viewing-and-queries/queries-workspace-prop-sheet-favorites.png)

### Redesigned Left-Rail `MJ: Queries` Entity Form Studio

Opening any `MJ: Queries` record launches the left-rail **Query Form Studio** composed of three dedicated `BaseFormPanel` studio panels (`QUERY_SECTION_KEYS`): **Hero Header** (`queries:hero` with quick run, status, category, and approval cues), **Preview Studio** (`queries:previewStudio` running live visualizations across all 13+ modalities), and **SQL Studio** (`queries:sqlStudio` with syntax highlighting and live parsed `{{query:"..."}}` composition lineage):

![Redesigned Left-Rail MJ: Queries Entity Form Studio (Dark) — Hero header, SQL Studio with composition references, and live Preview Studio](assets/viewing-and-queries/query-entity-form-studio-dark.png)

![Redesigned Left-Rail MJ: Queries Entity Form Studio (Light) — Full semantic design-token parity across left-rail nav and studio panels](assets/viewing-and-queries/query-entity-form-studio-light.png)

---

## Track 2 — For Admins & Analysts: 30-Second Visual Drill-Down Wiring

Every `<mj-query-viewer>` and `<mj-entity-viewer>` shares the exact same schema-driven **`Display & Drill-Downs`** drawer (`<mj-display-config-prop-sheet>` + `<mj-master-detail-prop-sheet>`). Wiring a cross-entity drill-down requires **zero code and zero migrations**.

### Step 1 — Inspect the Detected Row Grain & 1-Click Recommendations

Open **Configure Display & Drill-Downs** on any Query (or View). At the top of the drawer, the **Grain Pill** automatically classifies the query's output shape — for example **`Multi-Entity Join · 520 recommended drill-downs`** — and surfaces color-coded, 1-click recommendations grouped by type:

- **`[View · 1:N]` / `[View · Multi-FK]` / `[View · M:N]` / `[View · Polymorphic]`** — Inbound entity relationships and saved `MJ: User Views`
- **`[Query · Chart]` / `[Query · Grid]` / `[Query · Pivot]`** — Parameterized `MJ: Queries` whose parameters match your row keys, dimensions, or parent query parameters
- **`[Panel · BizApps Panel]` / `[Panel · Overview]`** — Live Form Contributions anchored to any exposed entity key (`entityAnchor`)

![Configure Display and Drill-Downs Drawer — Multi-Entity Join Row Grain Pill with 520 recommended drill-downs and color-coded 1-click chips](assets/viewing-and-queries/query-drawer-grain-recommendations.png)

### Step 2 — Map Visual Binding Pills & Verify Live with `Test on Row 1`

Click any recommendation (or **`+ Related View`**, **`+ Related Query`**, **`+ Form Panel`**, **`+ Record Overview`**) to open the **Visual Binding Pill Mapper**:

- Choose the **Entity Anchor** (e.g., `MJ_BizApps_Common: People (PersonID)`) when a join query spans multiple entities.
- Pick an optional **Saved View** and **Display Modality** (default **`Inherit`** respects the target's saved Chart/Pivot/Map/Grid display, or override to any of the 13 modalities!).
- Map binding pills (`Row Field`, `Parent Param`, or `Static Value` → target column or `@Parameter` with transforms like `Date Bucket Start`, `Date Bucket End Exclusive`, `As Array`).
- Click **`Test on Row 1`** to preview the exact compiled **`PlatformSQL` `ExtraFilter`** for **both SQL Server and PostgreSQL** (or exact resolved `RunQuery` parameters) against live Row 1 data before saving!

![Visual Binding Pill Mapper and Test on Row 1 — Entity Anchor selector, Filter Bindings pills, and live dual-dialect SQL Server plus PostgreSQL PlatformSQL preview](assets/viewing-and-queries/query-drawer-binding-mapper-sql-test.png)

### Step 3 — Governance: Approved vs. Draft Queries in Drill-Down Pickers

By default, drill-down discovery and pickers surface **Approved** queries (`Status === 'Approved'`) that pass `query.UserCanRun(contextUser)` so production users never accidentally link to unvetted drafts.

Admins and analysts iterating on new queries can opt in to draft/pending queries via the per-user preference persisted in `UserInfoEngine` (`MJ: User Settings`):

- **Setting Key:** `MJ.Drilldown.IncludeNonApprovedQueries` (`INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY`)
- **Helpers (`@memberjunction/viewing-core`):** `GetIncludeNonApprovedDrilldownQueries()` / `SetIncludeNonApprovedDrilldownQueries(include: boolean)`

---

## Track 3 — Architecture Deep Dive: The Interoperability Kernel (`L0 → L3`)

Why does View ↔ Query interoperability work cleanly across single-entity queries, `1:N` joins, `GROUP BY` aggregations, time buckets, and computed projections — without ever expanding the wrong row or emitting broken SQL?

Because MemberJunction models **User Views as a strict special case of Datasets** where row grain is `1:1` Entity Primary Key, while Queries span **four formal Row Grains**.

```mermaid
flowchart LR
    subgraph Source["Any Source Surface (View or Query · All 13 Modalities)"]
        S1["User View\n(G1a: 1:1 Entity PK)"]
        S2["Entity-Keyed / Join Query\n(G1a / G1b: 1..N Entity Anchors)"]
        S3["Aggregated / Time-Bucket Query\n(G2 / G3: Dimensions + Parent Params)"]
    end

    subgraph Kernel["L0 + L2 Interoperability Kernel (@memberjunction/display-core + viewing-core)"]
        GA["AnalyzeDatasetGrain\nRow Identity (pk vs qk:hash) != Entity Anchors"]
        DE["DiscoverDrilldownTargets\nRanked Views · Queries · Form Contributions"]
        BC["CompileQueryBindings & CompileViewFilterBindings\nExact · IS NULL · [Start,End) · Parent-Param · Cycle Guard"]
    end

    subgraph Target["Any Target Surface (Inherits Target ViewTypeID + DisplayState)"]
        T1["Entity / Saved User View\n(RunView + Dual-Dialect PlatformSQL)"]
        T2["Parameterized Saved Query\n(RunQuery + Typed Parameters)"]
        T3["Form Contribution\n(BaseFormPanel / Metadata Widget via Entity Anchor)"]
    end

    S1 --> GA
    S2 --> GA
    S3 --> GA
    GA --> DE
    DE --> BC
    BC --> T1
    BC --> T2
    BC --> T3
```

### 1. Separating Row Identity from Entity Anchors

A subtle flaw in naive grid drill-downs is conflating **AG Grid row identity** (which must be unique and sort-invariant across every row in the result set) with **Entity Anchors** (which identify *which entity records a row references*).

- On a `1:N` join query (e.g., *Committee Term Roster*), `PersonID` repeats across multiple rows — using `PersonID` as the row ID breaks row expansion and selection.
- On a `GROUP BY` query (e.g., *Monthly Revenue and Order Summary*), there is no primary key column at all — falling back to `row-${index}` breaks expansion the moment a user sorts a column!

`AnalyzeDatasetGrain()` (`@memberjunction/viewing-core`) solves both cleanly:
- **Row Identity Strategy (`DatasetGrainAnalysis.IdentityStrategy`, typed `RowIdentityStrategy`):**
  1. `entity-pk` — guaranteed unique primary key on `MJ: User Views`
  2. `query-unique-pk` — query PK column verified unique across the loaded sample
  3. `content-hash` — sort-invariant `qk:<fnv1a64(canonicalNonSummaryTuple)>` (with collision suffix `#<occ>` only when duplicate tuples exist)
- **Entity Anchors (`DatasetGrainAnalysis.Anchors`, typed `DatasetEntityAnchor[]`):** 0, 1, or many named anchors per row (`Kind: 'primary-key' | 'foreign-key' | 'polymorphic'`), allowing a single join query row to host tabs anchored to *different* entities simultaneously (e.g., `People`, `Order Headers`, and `Products`)!

### 2. The Four-Grain Row Taxonomy

> **The `G1a` to `G3` labels are this guide's shorthand, not values you will see in code.** `DatasetGrainAnalysis.Grain` (typed `DatasetRowGrain`) is one of `'single-entity'` (G1a), `'multi-entity-join'` (G1b), `'dimension-aggregation'` (G2), or `'computed-projection'` (G3).

| Grain | Formal Condition | More Cheese Examples | Unlocked Outbound Drill-Downs |
|---|---|---|---|
| **`G1a` — Canonical Single-Entity** | Any User View, OR any Query (even `GROUP BY`!) with one unique Entity PK column (`!IsSummary && !IsComputed`) | All `MJ: User Views`; `Canonical Member Directory`; `Course Enrollment Summary` (`GROUP BY c.ID`); `Event Registration Rollup` | **100% parity with User Views**: all inbound 1:N / Multi-FK / M:N / Polymorphic `related-view`s, all `form-contribution`s, `record-overview` + *Open Full Record*, and any parameterized `related-query` |
| **`G1b` — Multi-Entity Join** | Query exposes PK/FK columns referencing multiple entities `{E1, E2, ...}` (keys may repeat across rows) | `Order and Captured Payment Summary` (`OrderHeaderID` + `PersonID` + `PrimaryProductID`); `Member Engagement Score Summary`; `Committee Term Roster` | **Multi-Anchor**: every exposed PK/FK/polymorphic column is a selectable `DatasetEntityAnchor` — mount tabs from *multiple* entities inside one expanded row |
| **`G2` — Dimension / Time-Bucket Aggregation** | No entity PK exposed; non-summary columns carry `(SourceEntityID, SourceFieldName)` lineage or recognized time buckets (`YYYY`, `YYYY-Q#`, `YYYY-MM`, `YYYY-W##`, `YYYY-MM-DD`) | `Member Lifetime Value by Cohort Year`; `Monthly Revenue and Order Summary`; `Total Revenue by Product Category` | (1) **Query → Query** passing dimensions, expanded `[StartDate, EndExclusiveDate)` ranges, AND active **`parent-param`** pass-through values.<br>(2) **Query → View** compiling `=`, `IS NULL`, and half-open `[Start, End)` into dual-dialect `PlatformSQL` `ExtraFilter` |
| **`G3` — Computed / Opaque Projection** | Computed `CASE WHEN`, `UNION`, or un-annotated ad-hoc SQL columns (`SourceEntityID == null` or `IsComputed`) | Banded KPI queries (`RiskTier = 'High'`), ad-hoc SQL | (1) **Query → Query** via explicit `ParentColumn → @TargetParam`.<br>(2) **Query → View** via explicit operator binding with an amber provenance advisory |

### 3. The Binding Provenance Lattice

Every compiled binding carries an explicit provenance grade surfaced as a badge in the Property Sheet and detail panel header:

| Provenance Grade | Semantics | Null / Edge Handling |
|---|---|---|
| **`exact-key`** | Entity Anchor PK/FK → Target FK/PK or entity-typed Query parameter | `NULL` key renders a clean `missing-key` empty state (never emits broken `= NULL`) |
| **`exact-attribute`** | Non-computed `(SourceEntityID, SourceFieldName)` → Target column or Query param | `null` compiles to `[Col] IS NULL` / `"Col" IS NULL` so `GROUP BY` NULL buckets drill accurately |
| **`date-bucket-range`** | Time bucket (`2025-10`, `2025-Q4`, `2025`) → L0 `BuildDateBucketRange` half-open `[StartDate, EndExclusiveDate)` | Eliminates end-of-month / timestamp truncation bugs across both SQL Server & PostgreSQL |
| **`computed-explicit`** | Computed/opaque parent column → explicit Query param or View predicate | Shows an amber provenance advisory when targeting a View (warns if parent `WHERE`/`HAVING` could affect row counts) |

### 4. The 4-Direction Interoperability Matrix (+ `parent-param` & All-Modality `drilldownTarget`)

1. **Direction 1 — View → Query (`type: 'related-query'`):** Discovers accessible parameterized queries via `QueryEngine`, executes `RunQuery({ QueryID, Parameters, MaxRows, CacheLocal })`, and inherits the target Query's saved `ViewTypeID` + `DisplayState` (so expanding a `People` row can render a live Chart, Pivot, or Cards Query!).
2. **Direction 2 — Query → Query (`type: 'related-query'` + `source: 'parent-param'`):** Passes row dimensions, expanded date-bucket bounds, **and active parent query runtime parameters** (`@parent.Segment → @Segment`, `@parent.Region → @Region`) even when those filter parameters are not output columns!
3. **Direction 3 — Query → View (`type: 'related-view'`) & Query → Form Contribution (`entityAnchor`):** Unlocks the full 4-channel `DiscoverInboundRelationships` engine (`1:N`, `Multi-FK OR`, `M:N`, `Polymorphic`) + any Saved User View + live `BaseFormPanel` / metadata Form Contributions via authoritative `BaseEntity` hydration.
4. **Direction 4 — All-Modality `drilldownTarget` (Charts, Pivots, Maps, Kanban, TagCloud, Cluster, Graph):** Clicking any visual slice on an aggregated Query can execute a configured `related-view` or `related-query` target inside `MJDrilldownTabsPaneController` (with an **"Open Full View / Open Query"** handoff) — instead of showing a single redundant summary row!

### 5. End-to-End Execution Sequence & Generalized Cycle Guard

```mermaid
sequenceDiagram
    participant User
    participant Grid as "L1 DataGrid / L2A DataViewer"
    participant Composer as "GridRowDetailComposer (L2A)"
    participant Compiler as "target-binding.compiler (L2)"
    participant Engine as "RunView / RunQuery / FormDriver"

    User->>Grid: Expand row (or click Chart bar)
    Grid->>Composer: Emit RowData + RowKey + AncestorFrames + ParentQueryParameters
    Composer->>Compiler: Compile bindings for the target (row + parent query params)
    Compiler->>Compiler: Enforce FLS DeniedFieldNames & compile PlatformSQL / RunQuery Params
    alt Binding cannot compile
        Compiler-->>Composer: Ok: false, Reason = 'missing-key' | 'invalid-config' | 'fls-denied'
        Composer-->>User: Render blocked notice
    else Compiled
        Compiler-->>Composer: Compiled target + BindingFingerprint
        Composer->>Composer: Cycle Guard (TargetKind::TargetId::BindingFingerprint vs AncestorFrames)
        alt Cycle detected or Depth > maxDepth
            Composer-->>User: Render safe cycle/depth notice (DetailPanelBlockedReason = 'cycle' | 'max-depth')
        else Allowed
            Composer->>Engine: Execute RunView / RunQuery / Mount Form Contribution
            Engine-->>Composer: Live rows / Form instance + target ViewTypeID & DisplayState
            Composer-->>User: Render nested 13-modality viewer or Form Panel (snug auto-height)
        end
    end
```

- **Generalized Cycle Guard (`@memberjunction/display-core`):** Ancestor frames track **`${TargetKind}::${TargetId}::${BindingFingerprint}`**. This blocks infinite `Query A(x) → Query B → Query A(x)` loops (`BlockedReason: 'cycle'`) while allowing legitimate recursive drill-downs (`Query A(Parent='All') → Query A(Parent='Alpine')`) up to `maxDepth` (default `5`, hard cap `10`).

### 6. Security, FLS & SQL-Injection Guardrails

- **Views (`ExtraFilter`):** Strictly validated via `ValidateSqlFilterIdentifier`, dialect-quoted into **`PlatformSQL`** (`{ default, sqlserver, postgresql }`), literal-escaped via `EscapeSqlFilterLiteral`, and bounded by strict ISO `YYYY-MM-DD` date strings.
- **Queries (`Parameters`):** Executed exclusively through server-validated `RunQueryParams.Parameters` (`RUN_QUERY_SQL_FILTERS` + `SQLExpressionValidator`). Parameters marked `IsServerSet` are **never** discoverable or client-bindable.
- **FLS & Permissions:** `DiscoverDrilldownTargets` enforces `query.UserCanRun(user)` and `entity.CanRead`; binding compilers refuse to read any field in `DeniedFieldNames`; server-side FLS & RLS remain authoritative on every round-trip.

---

## Developer Quick-Start: Wiring Interoperability Programmatically

### Inspecting Row Grain & Discovering Ranked Drill-Downs (`@memberjunction/viewing-core`)

```typescript
import {
  QuerySchemaAdapter,
  AnalyzeDatasetGrain,
  DiscoverDrilldownTargets,
  CompileViewFilterBindings,
} from '@memberjunction/viewing-core';
import type { DisplayRecord } from '@memberjunction/display-core';
import type { IMetadataProvider } from '@memberjunction/core';

// `provider` is the IMetadataProvider your component or service was handed
// (for example the `Provider` input on an Angular component). Do not reach for the global one.
async function inspectDrilldowns(provider: IMetadataProvider, sampleRows: readonly DisplayRecord[]) {
  // 1. Build an IMJDatasetSchema from any QueryInfo
  const queryInfo = provider.Queries.find(q => q.Name === 'Canonical Member Directory');
  if (!queryInfo) return;
  const schema = QuerySchemaAdapter.FromQuery(queryInfo, { Provider: provider });

  // 2. Analyze row grain and extract Entity Anchors
  const grain = AnalyzeDatasetGrain(schema, sampleRows);
  console.log(grain.Grain, grain.IdentityStrategy, grain.Anchors);
  // e.g. 'single-entity', 'query-unique-pk', [{ EntityName: 'MJ_BizApps_Common: People', KeyField: 'PersonID', ... }]

  // 3. Discover ranked Views, Parameterized Queries, and Form Contributions
  //    Signature: (sourceSchema, provider, user?, options?)
  const discovery = await DiscoverDrilldownTargets(schema, provider, provider.CurrentUser, {
    SampleRows: sampleRows,
  });
  // discovery.RelatedViews, discovery.RelatedQueries, discovery.FormContributions (RelatedViews and RelatedQueries are ranked by Score)

  // 4. Compile a recommended view panel against a live row
  //    Signature: (panel, parentRow, options?)
  const target = discovery.RelatedViews[0];
  if (!target || sampleRows.length === 0) return;
  const compiled = CompileViewFilterBindings(target.SuggestedPanel, sampleRows[0], { SourceSchema: schema });
  if (compiled.Ok) {
    // compiled.Filter is a PlatformSQL: { default, sqlserver: "[BillToPersonID] = '...'", postgresql: '"BillToPersonID" = \'...\'' }
  } else {
    // compiled.Reason is 'missing-key' | 'invalid-config' | 'fls-denied'
  }
}
```

### Persisting a View → Query Drill-Down Inside `DisplayState`

```json
{
  "masterDetail": {
    "enabled": true,
    "layout": "tabs",
    "maxDepth": 5,
    "panels": [
      {
        "id": "membership-status-query",
        "type": "related-query",
        "title": "Membership Status (Query)",
        "queryId": "8f2a1d90-...",
        "viewType": "inherit",
        "showOpenFullButton": true,
        "parameterBindings": [
          {
            "parameterName": "PersonID",
            "source": "row-field",
            "parentField": "ID",
            "transform": "identity",
            "required": true
          }
        ]
      }
    ]
  }
}
```

### Mounting `<mj-query-viewer>` with Display Switching & Drill-Downs (Angular `L3A`)

```html
<mj-query-viewer
  [Provider]="Provider"
  [QueryId]="selectedQueryId"
  [AutoRun]="true"
  [ShowToolbar]="true"
  [ShowViewSwitcher]="true"
  [AllowViewSwitch]="true"
  (EntityLinkClick)="onOpenEntityRecord($event)"
  (DrilldownNavigateRequested)="onOpenFullViewOrQuery($event)"
  (OpenQueryRecord)="onOpenQueryRecord($event)">
</mj-query-viewer>
```

`DrilldownNavigateRequested` fires for both the **Open Full View** and **Open Query** handoffs from a nested detail panel or target-bound drill-down; `OpenQueryRecord` fires when the user asks to open the `MJ: Queries` record itself.

---

## Related Guides & Package References

- **[User Views & Data Explorer Architecture Guide](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System, all 13+ modalities, Pivot conditional formatting, Master-Detail, Just Ask, WCAG 2.1 AA, and Layer X-Ray
- **[MJ Query Language v1](MJ_QUERY_LANGUAGE.md)** — Complete syntax for `{{ }}` holes, SQL filters, `{{query:"..."}}` composition, branch variants, and `DefineTypedQuery`
- **[Data Explorer Command Studio Guide](DATA_EXPLORER_GUIDE.md)** — The 4-tab `Data / Views / Queries / Lists` Explorer application
- **[Viewing Components & `ComponentSpec` API Guide](VIEWING_COMPONENTS_API_GUIDE.md)** — Complete API reference across L0, L1, L2, and TSX/JSX `ComponentSpec`s
- **[Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md)** — Form Contributions, `BaseFormPanel`, and cross-framework `L0 → L5` Forms (Angular, React, Svelte)
- **[UI Layering Guide](UI_LAYERING_GUIDE.md)** — `L0 → L5` dependency boundaries and standards checks
- **[Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md)** — Server-enforced FLS across Views, Queries, and Actions
- [`packages/UI/display-core/README.md`](../packages/UI/display-core/README.md) — L0/L1 Pure Display Core & Vanilla DOM Controllers
- [`packages/UI/viewing-core/README.md`](../packages/UI/viewing-core/README.md) — L2/L3 Viewing Runtime & Interoperability Kernel
- [`packages/Angular/Generic/data-viewer/README.md`](../packages/Angular/Generic/data-viewer/README.md) — L2A `<mj-data-viewer>` & `<mj-master-detail-prop-sheet>`
- [`packages/Angular/Generic/query-viewer/README.md`](../packages/Angular/Generic/query-viewer/README.md) — L3A `<mj-query-viewer>` & `<mj-query-sql-viewer>`
- [`packages/Angular/Generic/entity-viewer/README.md`](../packages/Angular/Generic/entity-viewer/README.md) — L3A `<mj-entity-viewer>` & `<mj-view-workspace>`
