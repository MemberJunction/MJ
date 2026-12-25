# Built-In Views Architecture & Governance Guide

> **Three clean layers. Zero duplication. Instant out-of-the-box operational intelligence across every MemberJunction deployment.**

**Read this when authoring, governing, or customizing built-in `MJ: User Views` across MJ Core (`MemberJunction/MJ`), BizApp Open Apps (`MemberJunction/bizapps-*`), or domain/tenant applications (such as More Cheese or customer deployments).**

> **Companion guides:** **[`USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** (13+ display modalities, Master-Detail, Pivot conditional formatting, Map, Kanban, Gantt, Cluster, "Just Ask") · **[`QUERIES_AND_DISPLAY_GUIDE.md`](QUERIES_AND_DISPLAY_GUIDE.md)** (Saved Query display states & bidirectional View ↔ Query drill-downs) · **[`DATA_EXPLORER_GUIDE.md`](DATA_EXPLORER_GUIDE.md)** (Data Explorer Command Studio UX) · **[`UNIFIED_PERMISSIONS_GUIDE.md`](UNIFIED_PERMISSIONS_GUIDE.md)** (Resource Permissions & sharing architecture) · **[`RELEASE_METADATA_MIGRATIONS_GUIDE.md`](RELEASE_METADATA_MIGRATIONS_GUIDE.md)** (how declarative `metadata/*.json` ships at release time).

---

## 1. The 3-Layer Built-In Views Architecture

Built-in views follow the same strict composition hierarchy as MemberJunction schemas, entities, and Open Apps. Every view lives at the **lowest layer whose entities it depends on**, eliminating duplication across apps and ensuring every deployment inherits rich, domain-grounded views automatically:

```mermaid
flowchart TB
    L1["Layer 1 — MJ Core (MemberJunction/MJ)\nPlatform-universal views for MJ: * entities\n(Entities, AI Agents, AI Runs, Users, Queries, Actions, Jobs, Record Changes)\nmetadata/user-views/.builtin-core-views.json"]
    L2["Layer 2 — BizApp Open Apps (MemberJunction/bizapps-*)\nTenant-agnostic domain views for each BizApp's entities\n(Accounting, Orders, Sales, Tasks, Common, Contracts, Issues, Voting, ...)\nmetadata/user-views/.builtin-views.json + docs/BUILT_IN_VIEWS.md"]
    L3["Layer 3 — Domain & Tenant Applications (e.g. More Cheese, Customer Apps)\nTenant-specific & cross-BizApp showcase views\n(Custom domain entities, multi-app journeys, role dashboards)\nmetadata/user-views/ + config/user-views/"]

    L1 --> L2
    L2 --> L3
```

### Placement Rules (Zero Duplication)

| Layer | Repository Scope | What Belongs Here | What NEVER Belongs Here |
|---|---|---|---|
| **Layer 1 — MJ Core** | `MemberJunction/MJ` | Views over `MJ: *` core entities (`MJ: Entities`, `MJ: AI Agents`, `MJ: AI Agent Runs`, `MJ: AI Prompt Runs`, `MJ: Users`, `MJ: Queries`, `MJ: Query Categories`, `MJ: Actions`, `MJ: Action Execution Logs`, `MJ: Scheduled Jobs`, `MJ: Record Changes`, etc.) | References to any BizApp entity or tenant-specific data |
| **Layer 2 — BizApp Open Apps** | `MemberJunction/bizapps-*` | Tenant-agnostic flagship views (2–5 per app) grounded in that BizApp's domain workflows, Form Contributions, inbound FKs, and queries | Tenant/demo names (e.g., "MoreCheese", "ICF"), hardcoded demo date windows, or entities from optional sibling apps not declared in `mj-app.json` |
| **Layer 3 — Domain / Tenant Apps** | Customer apps, `MemberJunction/more-cheese` | Views over domain-specific entities (`MoreCheese: Member Profiles`, `Competition Entries`, `Course Enrollments`, etc.) and cross-BizApp executive/role views tuned to that organization's business vocabulary | Re-implementing standard single-BizApp operational views already shipped by Layer 2 |

> [!TIP]
> **How More Cheese (Layer 3) Composes Layer 1 + Layer 2:** Any deployment installing `more-cheese` automatically inherits all 12 MJ Core views (Layer 1) plus the domain views from every BizApp dependency declared in `more-cheese/mj-app.json` (Layer 2). Layer 3 (`more-cheese`) focuses on `MoreCheese: *` entities (Member Profiles, Renewal Signals, Competition Entries, Course Enrollments, Advocacy Actions) and cross-BizApp association views. Any generic single-BizApp view in `more-cheese` whose workflow is now covered out-of-the-box by its owning BizApp (for example, generic Deals Kanban in `bizapps-sales`, generic Tasks Kanban/Gantt in `bizapps-tasks`, generic Orders Combo/Pivot in `bizapps-orders`, generic People/Organizations Maps in `bizapps-common`, or generic Elections/Meetings Calendars in `bizapps-voting` and `bizapps-tasks`) can be retired or narrowed to association-specific filters once the Layer 2 BizApp releases land.

---

## 2. Ownership, Sharing, Stable Deep Links & Admin Governance

Every Layer 1 and Layer 2 built-in view uses one uniform ownership and access contract verified directly against `UserViewEngine` (`packages/MJCoreEntities/src/engines/UserViewEngine.ts`) and `MJUserViewEntityExtended` (`packages/MJCoreEntities/src/custom/MJUserViewEntityExtended.ts`):

| Field | Standard Value | Why |
|---|---|---|
| `UserID` | `@lookup:MJ: Users.Email=not.set@nowhere.com` | Owned by the platform `System` user (`ECAFCCEC-6A37-EF11-86D4-000D3A4E707E`), never tied to a human account that might leave or be deactivated |
| `IsShared` | `true` | Required by `UserViewEngine.GetAccessibleViewsForEntity()` and `GetSharedViewsForEntity()` so non-owner users can discover the view |
| `IsDefault` | `false` | Preserves every entity's fast, uncluttered `(Default)` grid — users opt into built-in views from the view selector or deep links |
| `ApprovalStatus` | `"Approved"` | Ships pre-approved and ready for Data Explorer, dashboards, and view-backed lists |
| `primaryKey.ID` | Deterministic uppercase UUID from CLI `uuidgen` | Guarantees identical view IDs and bookmarkable URLs (`/app/data-explorer/Data?entity=<Entity>&viewId=<ID>`) across every environment |
| Paired `MJ: Resource Permissions` | `ResourceTypeID = User Views`, `Type = Role`, `RoleID = UI`, `PermissionLevel = View`, `Status = Approved`, `SharedByUserID = System` | Required by `MJUserViewEntityExtended.UserCanView` (`ResourcePermissionEngine.GetUserResourcePermissionLevel`) so every standard logged-in user sees the view out of the box (read-only) |

### Three-Layer Security Always Applies

Sharing a built-in view with the `UI` role **never** bypasses entity or field security:

1. **View Visibility Gate**: `IsShared = true` AND matching `MJ: Resource Permissions` entry (`Role = UI`, `PermissionLevel = View`).
2. **Entity & Row-Level Security (RLS)**: The viewer must hold `CanRead` on the target entity, and every query applies the viewer's RLS policies. If a user lacks `CanRead` on `MJ: Audit Logs` or `MJ: Entity Permissions`, those Master-Detail tabs fail closed cleanly.
3. **Field-Level Security (FLS)**: `ViewerQueryPlanner` and every L0–L2 renderer enforce `GetDeniedReadFields(user)` for the active viewer.

### How Administrators Turn Off, Restrict, or Customize Built-In Views

Because `MJUserViewEntityExtended.UserCanEdit` and `UserCanDelete` grant `Owner`-type administrators (`User.Type = 'Owner'`) full management access over `System`-owned views, admins have four clean levers right inside MJ Explorer:

1. **Hide a Built-In View Globally (Instant Turn-Off):** Open the view in **Data Explorer → Configure View → Properties** (or edit the `MJ: User Views` record directly) and set **`IsShared = false`**. Because `UserViewEngine.GetAccessibleViewsForEntity()` filters on `UUIDsEqual(v.UserID, currentUserId) || v.IsShared`, the view disappears immediately for all non-owner users without deleting its record or breaking future metadata syncs.
2. **Restrict a Built-In View to Specific Roles:** Open **Configure View → Sharing** (`MJ: Resource Permissions`), revoke the `UI` role `View` grant, and grant `View` only to specific operational roles (for example, `Administrator`, `Developer`, or a BizApp-specific role such as `Accounting Manager`).
3. **Customize Without Losing Upgrades (Recommended):** Open the built-in view and click **Save As** to create a team-owned copy with your organization's columns, filters, or Master-Detail tabs, then unshare (`IsShared = false`) the original built-in view if you only want your custom version listed.
4. **Edit In Place (Admin Override):** Sysadmins (`Type = 'Owner'`) can modify a `System`-owned view directly in Unified View Studio (`Configure View`), though note that future release metadata-sync migrations may reset fields declared in shipped metadata JSON unless you save a separate copy.

---

## 3. MJ Core Built-In Views Catalog (Layer 1)

Shipped in `metadata/user-views/.builtin-core-views.json` with paired `UI`-role permissions in `metadata/resource-permissions/.builtin-core-views-permissions.json`:

| # | Entity | View Name | Modality | Interactive Features Enabled | Business / Platform Purpose | Stable View ID |
|---|---|---|---|---|---|---|
| 1 | `MJ: Entities` | **Entities — Schema Catalog & Field Explorer** | `Grid` | Tabbed Master-Detail (`Record Overview`, `MJ: Entity Fields`, `MJ: Entity Relationships`, `MJ: Entity Permissions`), sticky row-count totals, status badges | Inspect schema inventory, versioning/FLS posture, fields, relationships, and role permissions in one expandable grid | `9D16EA0E-F3F0-4178-B125-721A17A34695` |
| 2 | `MJ: AI Agents` | **AI Agents — Registry & Runtime Inspector** | `Grid` | Active filter, Tabbed Master-Detail with live `BaseFormPanel` Form Contributions (`Runs & Sessions`, `Governance`), bound Prompts & Actions, and 3-tier nested `Recent Runs → Execution Steps` | Manage active AI agents, inspect guardrails and runtime telemetry, and trace run steps inline | `C6DC5694-2C88-49B4-ACF5-7198BC06D8A9` |
| 3 | `MJ: AI Agent Runs` | **AI Agent Runs — Execution Tree & Cost Inspector** | `Grid` | Sticky cost & token totals, status badges, Tabbed Master-Detail with parameterized `GetAgentRunTree` query (`agentRunID` + `maxDepth`) and `MJ: AI Agent Run Steps` | Audit agent runs, inspect full recursive execution trees across sub-agents/task graphs, and track cost/tokens | `73F2C67A-B324-43F6-A2F5-3C31C6EB8263` |
| 4 | `MJ: AI Prompt Runs` | **AI Prompt Runs — Cost & Latency by Model** | `Pivot` | Multi-level `Vendor → Model × Status` Pivot with `warm-heat` heatmap shading, `dots` icons, subtotals, grand totals, and drill-down `GridState` | Compare LLM spend, average latency (ms), token consumption, and reliability across every vendor and model | `A981C4EF-EF6B-4A6C-82BF-0AF80AD248C6` |
| 5 | `MJ: AI Prompt Runs` | **AI Prompt Runs — Daily Spend & Token Volume** | `Chart` | Dual-axis `combo` Bar (Total Cost USD) + Line (Tokens Used) bucketed by day with click-to-drill-down `GridState` | Monitor daily AI spend trends alongside token throughput and drill directly into spike days | `FC6CEFB4-7A0D-452A-85CF-A2FB693ACE07` |
| 6 | `MJ: Users` | **Users — Directory & Access Governance** | `Grid` | Active filter, `Owner`/`User` type badges, Tabbed Master-Detail with live `User Overview` Form Contribution, `MJ: User Roles`, `MJ: Audit Logs`, and owned `MJ: User Views` | Review active user accounts, role memberships, audit trail, and user-created views from one surface | `846D64DA-556D-42FB-8EA1-E19B08DD93F6` |
| 7 | `MJ: Queries` | **Queries — Semantic Cluster Map** | `Cluster` | 2D K-Means semantic clustering (`k=5`) over vectorized `MJ: Queries` with convex hulls, semantic labels, outlier callouts, plus `Grid` Master-Detail (`Query Parameters`) | Discover thematic query families, spot duplicate analytics, and save clusters as MJ Lists | `43859321-C4CA-405E-B6DC-2A7F688E72DA` |
| 8 | `MJ: Query Categories` | **Query Categories — Taxonomy Tree** | `Hierarchy` | Left-to-right `Hierarchy` card tree (`ParentID`, search, depth=3) plus `Grid` Master-Detail with recursive `self-hierarchy` and child `MJ: Queries` | Browse and govern hierarchical query category taxonomies and drill into queries at any node | `2FB4833A-C5B3-424B-ABF3-712FB4897D18` |
| 9 | `MJ: Actions` | **Actions — Platform Action Catalog** | `Cards` | Category-grouped masonry Cards of active Actions (`Type` badges, driver class & approval metadata) plus `Grid` Master-Detail (`MJ: Action Params`, `MJ: Action Execution Logs`) | Browse available platform automations visually and inspect parameter contracts and execution logs | `2F1F7BFB-5577-4270-908A-B83A1FBC22B5` |
| 10 | `MJ: Action Execution Logs` | **Action Execution Logs — Reliability Matrix** | `Pivot` | `Action × ResultCode` Pivot with `databars`, `distinct-columns` color scale, `check-warn-x` icons, `% of Row` outcome share, and drill-down `GridState` | Pinpoint high-volume or failing Actions and drill directly into error logs | `B5AEB1E1-A0DE-4108-9709-DF9E95BF90EF` |
| 11 | `MJ: Scheduled Jobs` | **Scheduled Jobs — Operations & Run History** | `Grid` | Failure-count error badge (`FailureCount > 0`), sticky run/success/failure totals, Tabbed Master-Detail (`Schedule Summary`, `Run History` Grid, and `Run Timeline` feed) | Operate background cron jobs, surface failures at a glance, and inspect run execution history | `5D49A309-CF0C-4FB2-A2EF-10CC14BE9832` |
| 12 | `MJ: Record Changes` | **Record Changes — Platform Audit Feed** | `Timeline` | Vertical chronological `Timeline` feed (`ChangedAt`, color-coded by `Type`, segmented by day) plus curated audit `GridState` | Monitor creates, updates, deletes, snapshots, and restores across audited entities in real time | `42B99DD0-45D7-4E32-91F6-7D859031B3B8` |

### Stable Deep-Link Pattern

Link directly to any built-in view from dashboards, docs, notifications, or external runbooks using its deterministic View ID:

```text
/app/data-explorer/Data?entity=MJ%3A%20AI%20Agents&viewId=C6DC5694-2C88-49B4-ACF5-7198BC06D8A9
```

---

## 4. Entity-Bound Record Dashboards (Inline Side-by-Side Row Expansion)

Alongside standalone built-in views, MemberJunction supports **Entity-Bound Record Dashboards** (`UIConfigDetails.BoundEntityName` + `Properties` + 12-column `cardGrid` layouts of parameterized `View` parts) that mount directly inside **Grid Row Expansion (`type: 'dashboard'`)** via `GridDetailDashboardPanelConfig`. Expanding a single row renders side-by-side Charts, Pivot heatmaps, Timelines, and Grids scoped automatically to the expanded record's `CompositeKey` — or to an outbound foreign-key parent via `sourceForeignKeyField` — with a built-in **Open Full Dashboard** action.

### Layer 1 — MJ Core 360° Record Dashboards

Shipped in `metadata/dashboards/.record-dashboards.json` (paired with parameterized companion views in `metadata/user-views/.record-dashboard-views.json`):

| Record Dashboard | Bound Entity | Side-by-Side Panels | Stable Dashboard ID |
|---|---|---|---|
| **AI Agent 360 — Record Dashboard** | `MJ: AI Agents` | Run Duration & Status Trend (`Chart`), Cost & Token Breakdown (`Pivot`), Recent Runs (`Grid`), Bound Prompts & Actions | `1E56A5C1-802E-4AD8-80E5-6584BDCC05C8` |
| **Entity Architecture 360 — Record Dashboard** | `MJ: Entities` | Field Type & Governance Mix (`Chart` / `Pivot`), Fields Catalog (`Grid`), Relationships & Role Permissions | `1AD143F9-F310-4758-AEE9-904113FA91BC` |
| **User Activity 360 — Record Dashboard** | `MJ: Users` | Audit Activity Breakdown (`Chart`), Role Assignments & Owned Views (`Grid`), Audit Trail (`Timeline` / `Grid`) | `7362F8C8-A42D-4751-8B63-0A479C46CD4D` |

### Layer 2 — BizApp Open App 360° Record Dashboards Pattern

BizApp Open Apps extend the exact same Entity-Bound Record Dashboard contract in `metadata/dashboards/.record-dashboards.json` + `metadata/user-views/.record-dashboard-views.json` + `metadata/resource-permissions/.record-dashboards-permissions.json` (with `metadata/.mj-sync.json` `directoryOrder` placing **`user-views` → `dashboards` → `resource-permissions`**):

| BizApp | Record Dashboard | Bound Entity | Master-Detail Wiring | Stable Dashboard ID |
|---|---|---|---|---|
| `bizapps-common` | **Person 360 — Record Dashboard** | `MJ_BizApps_Common: People` | Direct `@ID` on `People — Directory & Party Inspector` | `5B3A4BD8-942E-40F9-B72E-59167B4265CD` |
| `bizapps-common` | **Organization 360 — Record Dashboard** | `MJ_BizApps_Common: Organizations` | Direct `@ID` on `Organizations — Hierarchy & Staff Console` | `23587A2C-685D-41F0-8FDA-E1500C8324F9` |
| `bizapps-orders` | **Order Fulfillment & Financial 360 — Record Dashboard** | `MJ_BizApps_Orders: Order Headers` | Direct `@ID` on `Orders — Order-to-Cash Master Console` | `F15BF70D-3F0D-496D-83FC-AE7D5D9FC19D` |
| `bizapps-orders` | **Customer Order Analytics — Record Dashboard** | `MJ_BizApps_Common: People` | Cross-entity `sourceForeignKeyField: "BillToPersonID"` on `Orders — Order-to-Cash Master Console` (also directly mountable on any `People` grid) | `85651D05-5CAD-4D34-9274-09DB548FF053` |
| `bizapps-sales` | **Deal Room 360 — Record Dashboard** | `MJ_BizApps_Sales: Deals` | Direct `@ID` on `Deals — Master-Detail Deal Console` | `8EF21485-1BBB-49DD-BF67-21DC00B7C5F5` |
| `bizapps-contracts` | **Contract Obligations & Renewal Watch — Record Dashboard** | `MJ_BizApps_Contracts: Contracts` | Direct `@ID` on `Contracts — Lifecycle & Redline Console` (incl. `ID = @ID OR ParentContractID = @ID` amendment rollups) | `3423295C-F08F-4742-A524-B3DF56F69B40` |

### Record Dashboard Schema & Security Checklist

1. **Dashboard Declaration (`MJ: Dashboards`):** Set `Type: "Config"`, `Scope: "Global"`, `EnvironmentID: "@lookup:MJ: Environments.Name=Default"`, `ApprovalStatus: "Approved"`, `UserID: "@lookup:MJ: Users.Email=not.set@nowhere.com"`, and native JSON `UIConfigDetails` with `BoundEntityName`, `layoutMode: "card-grid"`, `Properties: [{ Name: "ID", Type: "uuid", IsRequired: true }]`, and 12-column `cardGrid.globalLayout.placements[]`.
2. **Binding Companion Views:** Parameterize companion views via `Properties: [{ Name: "<Input>", Type: "uuid" | "string", Target: { Field: "<FKField>", Operator: "=" } }]` mapped by `inputMappings: [{ Input, Property: "ID" }]`, or use `extraFilter` with declared `@ID` tokens (e.g., `"FromPersonID = @ID OR ToPersonID = @ID"` or `"ID = @ID OR ParentContractID = @ID"`). `uuid` → `string` binding is type-compatible for polymorphic `RecordID` columns.
3. **Grid Row Expansion Panel (`GridDetailDashboardPanelConfig`):** Add a panel in `masterDetail.panels[]` with `type: "dashboard"`, `kind: "dashboard"`, `dashboardId`, `boundEntityName`, `showOpenFullButton: true`, and optional `sourceForeignKeyField` when pivoting through an outbound FK (such as `Order Headers.BillToPersonID` → `People`).
4. **Permissions & Sync Order:** Grant `Role = UI`, `PermissionLevel = View`, `Status = Approved` in `MJ: Resource Permissions` for **both** `ResourceType = Dashboards` (so `DashboardEngine.CanUserReadDashboard()` authorizes inline mounting) and every companion `ResourceType = User Views`. Order `metadata/.mj-sync.json` as `user-views` → `dashboards` → `resource-permissions`.

---

## 5. Layer 2: BizApp Open App Built-In Views

Every BizApp Open App in `MemberJunction/bizapps-*` follows this exact same convention:

- **Declarative Views:** `metadata/user-views/.builtin-views.json` (plus `metadata/user-views/.mj-sync.json`)
- **Paired Permissions:** `metadata/resource-permissions/.builtin-views-permissions.json` (plus `metadata/resource-permissions/.mj-sync.json`)
- **Sync Order:** `metadata/.mj-sync.json` lists `"user-views"` before `"resource-permissions"` (and after any `"queries"` referenced by `related-query` Master-Detail panels)
- **Domain Documentation:** `docs/BUILT_IN_VIEWS.md` linked from the BizApp's `README.md`, documenting each view's business question, modality, features, and stable View ID

When authoring BizApp views, match the viewing modality to the business domain:

- **Master-Detail Grids** for operational consoles (Orders → Line Items/Payments, Deals → Contact Roles/Stage Events, Committees → Memberships/Motions, GL Accounts → Journal Lines, Applications → Interviews/Reviews, Spaces → Members/Items)
- **Kanban Boards** for stage/status pipelines (Sales Deals, Tasks, Issues, ATS Applications, Contracts, Credentialing Applications, Referral Requests, Marketplace Listings, Campaign/Content Pipelines)
- **Pivot Tables with Heatmaps / Data Bars / Icons** for cross-tab analytics (Revenue × Period, Budget vs Actual, Journal Entries × Account Role, Issue Backlog × Priority, Engagement Scores × Band, SLA & Queue Analytics)
- **Combo / Bar / Area / Donut Charts with Drill-Down `GridState`** for executive trends and distribution analysis
- **Maps (Cluster, Heatmap, Choropleth)** where geo-coded entities exist (`MJ_BizApps_Common: People`, `Organizations`, `Addresses`)
- **Gantt & Calendar Views** for scheduled/dated workflows (Tasks, Meetings, Governance Elections, Strategic Plans, Events, Campaigns)
- **Hierarchy Views** for self-referencing trees (GL Accounts, Tax Jurisdictions, Form Categories, Job Categories, Tasks WBS, Spaces, Marketplace Categories, Practice Areas)
- **Cluster Views** where the app ships vectorized `MJ: Entity Documents`

---

## 6. Authoring & Governance Standard (How to Add New Built-In Views)

Follow this checklist whenever adding or updating a built-in view in any repo:

### Step 1 — Verify Schema Against Generated Entities (Never Guess)
- Confirm the exact entity name (including `MJ: `, `MJ_BizApps_*: `, `ATS: `, `Committees: `, or `Caliber: ` prefix) from the repo's generated ORM (`entity_subclasses.ts` or `entities/*.ts`).
- Verify every column referenced in `GridState.columnSettings`, `SortState`, `FilterState`, `DisplayState.viewTypeConfigs[].config`, and `masterDetail.panels[]` exists on that entity (or its base view virtual FK name fields).
- For `form-contribution` panels, verify the `BaseFormPanel` registration does **not** set `detailEligible: false`, and use its exact `contributionKey` / `registrationKey`.
- For `related-query` panels, verify the target query's deterministic `primaryKey.ID` and exact parameter names.

### Step 2 — Author Schema-Compliant Declarative JSON
- **Deterministic UUIDs:** Generate every `primaryKey.ID` (for both the view and its `ResourcePermissions` row) using CLI `uuidgen | tr '[:lower:]' '[:upper:]'`. Never hand-invent UUIDs and never include `sync`, `__mj_CreatedAt`, or `__mj_UpdatedAt`.
- **Native JSON Objects for Object Fields:** Author `DisplayState`, `GridState`, and `FilterState` as clean, readable native JSON objects — `mj sync push` resolves nested `@lookup:` references and serializes them automatically (see `metadata/CLAUDE.md` Rule 1c).
- **JSON Array String for `SortState`:** Because `MetadataSync` only auto-stringifies non-array objects (`!Array.isArray`), write `SortState` as a JSON array string (`"[{\"field\":\"Name\",\"direction\":\"asc\"}]"`) using `"direction"` (`MJUserViewEntity_ISortStateItem`) alongside `GridState.sortSettings` using `"dir"` (`MJUserViewEntity_IGridSortSetting`).
- **Cross-Dialect Filters (`FilterState` over Raw SQL):** Prefer structured `FilterState` with `"CustomWhereClause": false` and `"WhereClause": ""` so `CompositeFilterSQLCompiler` compiles identically for both SQL Server and PostgreSQL AND renders interactive filter pills in Data Explorer. Never use SQL Server-only syntax (`[brackets]`, `GETDATE()`, `TOP`) in `WhereClause`.
- **Always Provide Drill-Down `GridState`:** Even on `Chart`, `Pivot`, `Map`, `Cluster`, `Timeline`, `Kanban`, `Cards`, and `Hierarchy` views, include a curated `GridState.columnSettings` (omitting DB-specific `EntityField.ID` UUIDs; match by `Name`) so drill-down drawers and view-mode switches open clean, human-readable columns.
- **Exact `DisplayState` Keys:** Match the canonical camelCase `*ViewConfigSpec` interfaces in `@memberjunction/display-core` (`packages/UI/display-core/src/types/display-config.ts`). Keep `DisplayState.defaultMode` within `'grid' | 'cards' | 'timeline'` and let `ViewTypeID` (`@lookup:MJ: View Types.Name=<Modality>`) drive the active modality.
- **Keep `(Default)` Fast:** Always set `"IsDefault": false` unless an entity explicitly requires overriding the default grid.

### Step 3 — Pair Permissions, Sync Order, Docs & Changeset
1. Add one `MJ: Resource Permissions` record per view in `metadata/resource-permissions/` granting `Role = UI`, `PermissionLevel = View`, `Status = Approved`, `SharedByUserID = not.set@nowhere.com`.
2. Ensure `metadata/.mj-sync.json` orders `"user-views"` before `"resource-permissions"` (and after `"view-types"` in MJ Core and `"queries"` whenever `related-query` panels are used).
3. Update the catalog table in `guides/BUILT_IN_VIEWS_GUIDE.md` (Layer 1) or `docs/BUILT_IN_VIEWS.md` (Layer 2).
4. Add a `.changeset/<slug>.md` with `minor` bump (per `.claude/rules/changesets.md`, any branch touching `metadata/` carries `minor` on the Edge release train; do **not** hand-author per-PR `Metadata_Sync` SQL migrations).

### Step 4 — Validate Before Opening a PR
- In `MemberJunction/MJ`:
  ```bash
  npm run check:claude-md
  npm run check:changeset
  npm run check:guards
  ```
- When connected to a clean local database with migrations applied:
  ```bash
  pnpm mj sync validate --dir=metadata
  pnpm mj sync push --dir=metadata --include="user-views,resource-permissions" --dry-run
  ```
