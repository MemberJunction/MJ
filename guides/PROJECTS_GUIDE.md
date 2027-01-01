# MemberJunction Cross-App Projects Guide

Cross-App Projects elevate `MJ: Projects` into MemberJunction's universal cross-application workspace primitive—unifying **Docs & Artifacts**, **AI Chats**, **Data Explorer Views & Queries**, **Unified Inbox threads**, **Meetings & Notetaker recaps**, and **any downstream Open App entity** (`bizapps-tasks`, `bizapps-planning`, CRM, Sales, Orders, custom entities) under one shared hierarchy, permission model, and AI scoping boundary.

---

## 1. Data Model & Schema

| Table / Column | Purpose |
| --- | --- |
| `__mj.Project.Instructions` (`NVARCHAR(MAX) NULL`) | Standing AI & team context injected automatically into Chief of Staff, Sage, and project-scoped chats. |
| `__mj.ProjectLinkType` | Curated lookup table (`metadata/project-link-types/`) defining typed relationships: **`Member`**, **`Deliverable`**, **`Reference`**, **`Source`**, and **`Output`**. |
| `__mj.ProjectRecordLink` | Universal polymorphic join linking any MJ or Open App record (`EntityID` + `RecordID`) into any `ProjectID` with `ProjectLinkTypeID`, `DisplayLabel`, `IsPinned`, `SortOrder`, `AddedByUserID`, and `Notes`. Enforces `UNIQUE (ProjectID, EntityID, RecordID)` and declares `EntityIDFieldName: 'EntityID'` in `metadata/entities/.polymorphic-fk-entity-fields.json`. |
| `__mj.AIAgentUserPolicy.ProjectScopeMode` | Per-user, per-agent project access control (`'All'` default \| `'Include'` \| `'Exclude'`). |
| `__mj.AIAgentUserPolicyProject` | Join rows listing the `ProjectID`s included or excluded by an `AIAgentUserPolicy` (`ON DELETE CASCADE` on both FKs, unique pair). |
| `MJ: Resource Types` (`88D0DF27-AF8F-43AC-9EC4-2AC314F49355`) | Renamed from `"Conversation Folders"` to **`"Projects"`** so Unified Resource Permissions govern every Cross-App Project consistently. |

All schema objects have full SQL Server 2022 and PostgreSQL 16 parity (`migrations/v6/V202701011345*`, `V202701011346*`, and matching `migrations-pg/v6/*.pg.sql` files).

---

## 2. Permissions, RLS & Zero-Privilege-Escalation

1. **Project Access (`MJ: Resource Permissions`):**
   - Project owners (`Project.OwnerUserID`) have `Owner` access; teammates and roles receive `View`, `Edit`, or `Owner` grants via `MJ: Resource Permissions` (`ResourceTypeID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355'`).
   - Database RLS filters (`metadata/row-level-security-filters/.cross-app-projects-rls-filters.json`) enforce Read/Edit access on `MJ: Project Record Links` and owner-only access on `MJ: AI Agent User Policy Projects` on both SQL Server and PostgreSQL.
2. **Server-Side Entity Guards (`@memberjunction/core-entities-server`):**
   - `MJProjectRecordLinkEntityServer` verifies **Edit or Owner** permission on the target Project AND **live Read access** to the target `(EntityID, RecordID)` record before saving—preventing privilege escalation via forged polymorphic links.
   - `MJProjectEntityServer` deletes orphaned `MJ: Project Record Links` in the same transaction when a Project is deleted.
   - `MJAIAgentUserPolicyProjectEntityServer` enforces owner-only writes and blocks executing AI agents from mutating their own project-scope policy rows.
3. **Runtime Hydration Filtering (`ProjectHubEngine`):**
   - `ProjectHubEngine.GetProjectContents()` aggregates BOTH direct `ProjectID` foreign keys (auto-discovered via `EntityInfo` where `RelatedEntity === 'MJ: Projects'`) AND `MJ: Project Record Links` rows, verifying live caller read permissions on every target record before surfacing it.

---

## 3. Core Engine, AI Skill, Actions & Scoped Search

### `ProjectHubEngine` (`@memberjunction/core-entities`)
- `LoadAccessibleProjects(options, user, provider)` — loads accessible Projects with optional `IncludeArchived`, `Query`, `AgentIDs`, and `ExplicitScope`.
- `GetProjectContents(projectId, options, user, provider)` — returns `Project`, `EffectivePermission`, `Visibility`, `SubProjects`, `Items`, `ItemsBySection` (`overview`, `docs`, `chats`, `views-queries`, `inbox`, `meetings`, `members`, `other`), and `OtherByApplication` (auto-grouped by `MJ: Applications`).
- `GetProjectsForRecords(entityNameOrId, recordIds, user, provider)` — batched, case-insensitive `UUIDMap<ProjectRecordLinkSummary[]>` lookup used by Library, Data Explorer, Unified Inbox, and Meetings to render project pills without N+1 queries.
- `LinkRecordToProject(...)`, `UnlinkRecordFromProject(...)`, `CreateProject(...)`, `UpdateProjectInstructions(...)`.
- `ResolveEffectiveAgentProjectScope(agentIds, user, provider)` & `IntersectProjectPolicyScopes(a, b)` — computes the strictest lattice meet across an executing agent and all ancestor policies (`All` ⊓ X = X; `Include(A)` ⊓ `Include(B)` = `Include(A ∩ B)`; `Include(A)` ⊓ `Exclude(B)` = `Include(A \ B)`; `Exclude(A)` ⊓ `Exclude(B)` = `Exclude(A ∪ B)`).

### `Projects` AI Skill & 6 Core Actions
Declared in `metadata/actions/.project-actions.json`, `metadata/ai-skills/.projects-skill.json`, and `metadata/ai-agent-skills/.chief-of-staff-projects.json`:
- `List Projects`
- `Get Project Contents`
- `Create Project` (top-level or Sub-Project via `ParentID`)
- `Link Record to Project`
- `Unlink Record from Project`
- `Update Project Instructions`

Every action automatically inspects `AgentExecutionContext` / `AgentUserPolicyEngine` and enforces `AIAgentUserPolicy.ProjectScopeMode` (`PROJECT_SCOPE_DENIED` when out of scope). **Chief of Staff** attaches the `Projects` skill explicitly; **Sage** auto-discovers it via `AcceptsSkills: "All"` and the `Everyone` permission grant.

### Scoped Search (`SearchEngine`)
`SearchParams` accepts `ProjectID?: string` and `ProjectScope?: ProjectPolicyScope`. Whenever `AIAgentID` is active on a `SearchEngine.Search()` call (or `ProjectID` / `ProjectScope` is passed explicitly), `SearchEngine` resolves the agent's effective `AIAgentUserPolicy` project scope, fails closed on `Include` with zero projects, and filters `MJ: Projects` and linked/FK records strictly within the allowed project set.

### Unified Inbox Triage
- **Deterministic Rules (`MJ: Inbox Rules.ActionsJSON`):** Supports `LinkToProjectID` + optional `LinkToProjectTypeName` (default `'Reference'`) executed idempotently post-core.
- **AI Triage (`Inbox: Categorize & Prioritize Message`):** Receives a sanitized `<active_projects>` block and validates any returned `suggestedProjectId` strictly against the caller's active accessible projects before linking.
- **1-Click Axis 5 Action:** `LinkThreadToProjectMessageAction` (`Core.LinkThreadToProject`) plus a direct right-pane `"Link to Project"` pill and left-rail `Projects` filter inside Unified Inbox.

---

## 4. UI Architecture (Strict L0 → L3 Layering)

| Package | Layer | Responsibility |
| --- | --- | --- |
| `@memberjunction/projects-core` (`.` & `./dom`) | `L0` / `L1` | Pure TypeScript models, semantic color/icon palette, cycle-safe hierarchy & breadcrumb builders, item grouping, scope lattice helpers, plus zero-framework vanilla DOM `MJProjectPillController` (with Hover Card) and `MJProjectCardController` (`pill`, `rich`, `mini-hub`). Styles bundled into Explorer under 100% `--mj-*` semantic tokens. |
| `@memberjunction/ng-projects` | `L3A` | Router-free, Explorer-free Angular wrappers: `<mj-project-pill>`, `<mj-project-card>`, `<mj-link-to-project-dialog>`, `<mj-project-hub-view>`, `<mj-project-item-card>`, and the `BaseProjectItemCard` custom card plugin seam. |
| `@memberjunction/ng-core-entity-forms` | `L4A` | `MJProjectFormComponentExtended` (`MJ: Projects` full-width left-nav custom MJ Form) + `MJProjectFormPolicy`. |

### Extending `MJ: Projects` from an Open App (Form Contributions & Custom Item Cards)

1. **Add a First-Class Tab to `MJ: Projects` (e.g., `Tasks` in `bizapps-tasks`, `Milestones` in `bizapps-planning`):**
   `MJProjectFormComponentExtended` uses `<mj-record-form-container>`, `<mj-form-panel-slot Entity="MJ: Projects" Slot="after-fields" | "after-related">`, and `<mj-form-contributions>`. Register a `BaseFormPanel` subclass with `@RegisterClassEx`:
   ```ts
   @RegisterClassEx(BaseFormPanel, {
     key: 'BizAppsTasks.ProjectTasksPanel',
     metadata: {
       entity: 'MJ: Projects',
       slot: 'after-related',
       contributionKey: 'bizapps-tasks',
       label: 'Tasks',
       icon: 'fa-solid fa-list-check',
     },
   })
   export class ProjectTasksFormPanel extends BaseFormPanel { ... }
   ```
   The tab automatically appears in the `MJ: Projects` left section rail with zero changes to core MemberJunction.

2. **Register a Custom Item Card inside a Project Hub:**
   Subclass `BaseProjectItemCard` from `@memberjunction/ng-projects` and decorate with `@RegisterClass(BaseProjectItemCard, '<EntityName>')`. `<mj-project-item-card>` resolves and mounts it dynamically via `MJGlobal.Instance.ClassFactory`.

---

## 5. Core Explorer App Integrations

- **Library / MJ Docs:** Left rail hosts `Projects` (`All Projects`, `My Projects`, `Shared with Me`, `Archived`, **`Pinned Projects`** persisted in `UserInfoEngine`) above `Docs & Artifacts`, paired with a **Hierarchical Breadcrumb** top bar (`Library › Projects › Q1 Board Prep › Sub-Project`) and lightweight inline filter.
- **Data Explorer:** Both **`MJ: User Views`** (`UserViewsLibraryResource`) and **`MJ: Queries`** (`QueryBrowserResource`) support filtering by Project, rendering `<mj-project-pill>` badges, and 1-click `"Link to Project"`.
- **Unified Inbox:** Left-rail `Projects` filter, subtle thread-row Project chips, right-pane linked Project pills + `"Link to Project"` CTA, Attach-to-Record `'MJ: Projects'` search, plus deterministic & AI triage auto-linking.
- **Meetings & Notetaker:** `<mj-project-pill>` chips and `"Save recap & action items to Project"` CTA in both `NotetakerStudioComponent` and `MJMeetingReplayComponent` (auto-linking published recap/whiteboard artifacts as `Output`).
- **My Agents (`MJ: AI Agent User Policies`):** Generalized **Project Access** (`All Projects (default)` \| `Only Selected Projects (Include)` \| `Exclude Selected Projects`) multi-select editor available for **any** selected agent on the Governance Policy tab.
