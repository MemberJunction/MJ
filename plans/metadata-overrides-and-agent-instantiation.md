# Upgrade-Safe Install-Wide Metadata Overrides & Role-Based Agent Instantiation (`CanInstantiate`)

> **Status:** Proposed Architecture & Implementation Plan (Software-Factory Ready — Rev 2 addressing review feedback)  
> **Target Release:** MemberJunction Core `v6.4+` (`next`)  
> **Scope:** MemberJunction Core (`@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/ai-engine-base`, `@memberjunction/ai-agents`, `@memberjunction/conversations-runtime`, `@memberjunction/actions-core`, `@memberjunction/metadata-sync`, `@memberjunction/open-app-engine`, `@memberjunction/cli`, `@memberjunction/server`, `@memberjunction/ng-base-forms`, `@memberjunction/ng-conversations`, `@memberjunction/ng-agents`, `@memberjunction/ng-explorer-dashboards`, `migrations/v6`, `migrations-pg/v6`, `metadata/`)  
> **Anchors in `origin/next`:** `plans/agent-instances-and-inheritance.md`, `plans/unified-permissions-architecture.md`, `packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts`, `packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts`, `packages/MetadataSync/src/services/PushService.ts`, `packages/MJCoreEntitiesServer/src/custom/seededMetadataPush.ts`, `packages/OpenApp/Engine/src/install/install-orchestrator.ts`

---

## 1. Executive Summary & Problem Statement

Enterprise deployments and Open App distributions built on MemberJunction share two coupled architectural requirements that `origin/next` only partially addresses today:

1. **Multi-Level Agent Template Hierarchies & Role-Gated Instantiation (`CanInstantiate`):**  
   MemberJunction supports multi-hop `AIAgent.BaseAgentID` inheritance up to `MAX_AGENT_INHERITANCE_DEPTH = 5` (`packages/AI/CorePlus/src/agent-instantiation.ts:14`) and 2x2 RBAC on `MJ: AI Agent Permissions` (`CanView`, `CanRun`, `CanEdit`, `CanDelete`). However, downstream deployments commonly layer an **organization-level template tier** between a shipped core prototype and end-user personal instances:
   - **Level 1 (Core Root):** Shipped platform prototype (`BaseAgentID IS NULL`, e.g., *Core Chief of Staff Root*). End users must still hold `CanRun` on Level 1 because the **Ancestor `CanRun` Invariant** (`AIAgentPermissionHelper.ComputeEffectivePermissionsSync`) checks `CanRun` up all ancestors whenever a Level 3 personal instance executes.
   - **Level 2 (Enterprise Org Template):** Organization-tailored template (`BaseAgentID = L1.ID`, `InstantiationMode = 'Required'`) adding org-wide prompts, actions, guardrails, and sub-agents.
   - **Level 3 (User Instance):** User's personal derived agent (`BaseAgentID = L2.ID`, `InstantiationMode = 'None'`, `OwnerUserID = alice`).

   Two sets of issues block this clean three-tier pattern in `origin/next`:
   - **Concrete 3-Level Routing, Promotion & Onboarding Bugs (Independent of `CanInstantiate`, Ship First):**
     1. *Template-owner auto-promotion & primary routing collision (CRITICAL):* [`MJAIAgentEntityServer.Save`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L2225-L2236), [`findActiveSiblingsForOwnerAndRoot`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3117-L3133), and [`clearOtherPrimaryInstances`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3135-L3164) auto-promote `IsPrimaryInstance = true` on create without checking `(InstantiationMode ?? 'None') === 'None'`. When an admin creates a Level 2 template (`OwnerUserID = admin`), SQL persists `IsPrimaryInstance = true` on the template itself! `BaseAIEngine.ResolvePrimaryUserAgentInstance`, `AgentWakeTriggerService.resolvePrimaryUserAgentForTarget` DB fallback, and `DefaultAgentResolver.findUserPrimaryInstance` fail to exclude `(InstantiationMode ?? 'None') !== 'None'`, routing the template author directly to the shared Level 2 template instead of a personal Level 3 instance.
     2. *`BaseAgentID == null` assumptions & missing L2 fallback:* `BaseAIEngine.GetUserDerivedAgents` returns Level 2 templates inside personal derived lists; `MyAgentsSectionComponent.rebuildDisplayList` only marks `GetRootAgent` (L1) as covered and never suppresses L2 `Required` templates after L3 onboarding; `SelectableAgentsForGovernance` & `PartitionAgentRoster` assume templates are `!isDerived` and place admin-owned L2 templates under `MyAgents`; `BaseChiefOfStaffPage.OpenCreateInstanceModal` hardcodes fallback to `!a.BaseAgentID`; `ConversationAgentPickerComponent` buckets every non-null `BaseAgentID` agent into `MyEligibleAgents`; `SendInterAgentRequestAction`, `AgentChannelAction`, and `ListAvailableRhythmsAction` skip primary resolution whenever `BaseAgentID != null`; and when a user has no L3 instance yet, lookups targeting L1 fall back to raw L1 instead of the organization's L2 template.
   - **No Separation Between Running Through an Ancestor (`CanRun`) and Instantiating New Children (`CanInstantiate`):** `ManageMyAgentInstanceAction`, `BaseAIEngine.GetInstantiableAgents`, and `ValidateAgentInheritanceAndSandbox` only check `CanRun`. Granting `CanRun = 1` on Level 1 so Level 3 runs succeed also permits every user to bypass Level 2 and instantiate directly off Level 1.

2. **Upgrade-Safe Install-Wide Metadata Overrides (`MJ: Metadata Overrides`):**  
   Installations routinely tune shipped MJ Core and Open App metadata (e.g., adjusting a shipped agent's `InstantiationMode`, changing an `ApplicationSetting` or `InstanceConfiguration`, or tuning an `AIAgentPrompt` model/temperature). Without a first-class override mechanism:
   - Upgrades (`mj migrate`, `mj app install` / `mj app upgrade`, `mj sync push`) overwrite local customizations back to upstream values, silently resetting behavior or forcing teams to freeze upgrades.
   - Conversely, an unguarded override table risks security bypass (overriding permissions, RLS filters, credentials, or action code), validation bypass (violating entity invariants), approval-fingerprint bypass under D55, or cache/transaction inconsistency across MJAPI replicas.

This plan delivers both capabilities cleanly in generic MemberJunction Core with two-layer fail-closed entity/field security, full target entity validation (`Invalid` state), D55-compliant audit attribution, Open App integration, and a sequenced 6-slice Software Factory plan.

---

## 2. Design Decision Matrix (Approaches Considered & Trade-Offs)

### 2.1 Materialized DB Overrides vs. In-Memory Runtime Overlays

| Dimension | Option A: In-Memory Runtime Overlay Only | Option B: Materialized Effective DB Values + `MJ: Metadata Overrides` Registry (**Chosen**) |
|---|---|---|
| **Query & View Semantics (`RunView`, SQL views, GraphQL, REST)** | Every `RunView`, SQL query, GraphQL resolver, and sproc ignores overrides or must join/merge overlays dynamically. | Zero read-path divergence. Effective values live directly on target tables (`AIAgent`, `ApplicationSetting`, `AIPrompt`, etc.). SQL, `RunView`, CodeGen, APIs, and `BaseEngine`s see identical state. |
| **Multi-Replica & Browser Cache Consistency** | Every engine (`AIEngine`, `ApplicationSettingEngine`, `InstanceConfigEngine`, `SearchEngineBase`, browser cache) needs custom merge hooks. | Applying overrides via `BaseEntity.Save()` triggers `BaseEntityEvent` -> `LocalCacheManager` -> Redis `WireEntityInvalidationFanOut` -> peer `BaseEngine` refresh & `X-MJ-Cache-Seq` headers automatically. |
| **Upgrade Drift & Validation Safety** | No materialized row against which entity `ValidateAsync()` / CHECK constraints can verify cross-field invariants after upstream edits. | `StoredCoreValue` captures upstream baseline in DB; full entity validation verifies target state at save-time and apply-time, surfacing `'CoreChanged'` or `'Invalid'` rows cleanly to admins. |
| **Audit & Approval Compliance (`RecordChanges` + D55)** | Hard to audit effective historical values. | Target saves execute outside `RunAsMetadataPush` as standard audited system mutations with override `UpdatedByUserID` / `Reason`, preserving D55 approval fingerprints and `RecordChanges` logs. |

### 2.2 Allow-List + Hardcoded Security Backstop vs. Denylist Only

A denylist alone is **fail-open**: every new entity introduced in MemberJunction Core or an Open App becomes overridable until someone remembers to add it to a denylist. Even mature denylists easily miss authorization-sensitive tables (such as `MJ: AI Agent Permissions`, `MJ: Entity Form Overrides`, `MJ: Query Permissions`, `MJ: Resource Permissions`, or `MJ: Scheduled Jobs`) and dangerous fields (`Action.Code`, `AIAgent.DriverClass`). Therefore, `MJ: Metadata Overrides` uses a **two-layer fail-closed gate**:
1. **Default-OFF Schema Allow-List (`Entity.AllowMetadataOverrides BIT NOT NULL DEFAULT 0`):** Explicit opt-in only on reviewed behavioral/configuration entities. Every new entity defaults to `0`.
2. **Hardcoded Server-Side Backstop (`METADATA_OVERRIDE_DENYLISTED_ENTITIES` + `METADATA_OVERRIDE_EXCLUDED_FIELDS`):** Compiled code in `@memberjunction/core-entities-server` that **always wins** over `Entity.AllowMetadataOverrides = 1` (and covers `'MJ: Entities'` itself so `AllowMetadataOverrides` cannot be self-overridden).

### 2.3 Why `CanInstantiate` Is Still Required Alongside `MJ: Metadata Overrides`

`MJ: Metadata Overrides` solves **install-wide** configuration customization. It cannot express **per-role or per-user authorization**:
- Administrators must be able to create/customize Level 2 org templates from Level 1 roots while blocking general users from instantiating directly off Level 1 (forcing onboarding onto Level 2).
- Meanwhile, general users must still hold `CanRun = 1` on Level 1 so the Ancestor `CanRun` Invariant permits running their Level 3 instances. That capability distinction belongs exclusively on `MJ: AI Agent Permissions.CanInstantiate`.

### 2.4 Why `MJ: Metadata Overrides` MUST Stay Strictly Install-Wide

`MJ: Metadata Overrides` MUST NEVER add `RoleID` or `UserID` scoping:
1. Target table columns hold **one** materialized value per row; per-role/per-user differences cannot be materialized on shared rows without breaking foreign keys, uniqueness, and single-copy `BaseEngine` caches.
2. Per-role / per-user customization belongs in MJ's existing dedicated tables: `MJ: Entity Field Permissions`, `MJ: Row Level Security Filters`, `MJ: AI Agent Permissions`, `MJ: AI Agent User Policies`, `MJ: Entity Form Overrides` (`Scope`), and `MJ: User Settings`.

### 2.5 Sync Strategy (`Hook B Only` vs. `Hook A + Hook B`) — **Explicit Decision Pending (Open Decision 6)**

Two clean mechanisms exist for preserving overrides during `mj sync push`:
- **Option A (`Dual-Hook: Hook A + Hook B`):** `PushService` consults the override state machine during field application, skipping core overwrites when `Status IN ('Active', 'CoreChanged')` and updating `StoredCoreValue` -> `'CoreChanged'` in place (`0 ms` live core leak window, `0` extra `RecordChanges`, `MSQ7`-clean). Hook B covers SQL migrations and server startup.
- **Option B (`Hook B Only + PullService Protection`):** Leave `PushService` (`SyncEngine`) write logic completely unchanged so upstream pushes and SQL migrations run stock code; run Hook B (`MetadataOverrideApplierService`) at the tail of `mj sync push`, `mj migrate`, `mj app install` / `mj app upgrade`, and inside `MJServer.Serve()` pre-listen startup, while keeping `PullService` reading `StoredCoreValue` so customizations never leak back into JSON.
This trade-off is surfaced explicitly for sponsor sign-off in **Open Decision 6**, with **one shared decision engine (`EvaluateMetadataOverrideState`)** guaranteeing zero drift if Option A is enabled.

---

## 3. Pillar 1 — Role-Based Agent Instantiation (`CanInstantiate`) & Multi-Level Template Onboarding

### 3.1 Architecture Overview (3-Level Template Hierarchy & Permission Flow)

```mermaid
flowchart TD
    L1["L1 Core Root Agent<br/>BaseAgentID = NULL<br/>InstantiationMode = 'Optional' or 'Required'<br/>ACL: Admins=Edit/Instantiate, UI Role=View+Run, CanInstantiate=0"]
    L2["L2 Org Template Agent<br/>BaseAgentID = L1.ID<br/>InstantiationMode = 'Required'<br/>OwnerUserID = Admin (IsPrimaryInstance = false)<br/>ACL: Org Role=View+Run+Instantiate"]
    L3["L3 User Personal Instance<br/>BaseAgentID = L2.ID<br/>InstantiationMode = 'None'<br/>OwnerUserID = Alice (IsPrimaryInstance = true)<br/>ACL: 0 rows (Private to Alice)"]

    L1 -->|"Admin creates L2<br/>(isAdmin or CanRun+CanInstantiate on L1)"| L2
    L2 -->|"Alice onboards L3<br/>Direct parent L2 has CanRun=1 AND CanInstantiate=1<br/>Ancestor chain L2->L1 has CanRun=1"| L3

    L1 -.->|"Blocked for Alice<br/>L1 CanInstantiate = 0"| X["Instantiate Directly from L1 Denied"]
    L3 -->|"Runtime Execution & Wakes<br/>Ancestor CanRun verified: L3->L2->L1<br/>Config/Prompts/Skills inherited L1->L2->L3"| RT["AgentRunner / Wake / DefaultResolver<br/>1) Resolves Alice's L3 Primary Instance<br/>2) No L3 yet? Falls back/prompts L2, never raw L1"]
```

### 3.2 Schema Changes & Backwards-Compatible Migration

#### Database DDL (`AIAgentPermission`)
Add `CanInstantiate` to `__mj.AIAgentPermission`:

- **SQL Server (`migrations/v6/`):**
  - `ALTER TABLE [${flyway:defaultSchema}].[AIAgentPermission] ADD [CanInstantiate] BIT NOT NULL CONSTRAINT [DF_AIAgentPermission_CanInstantiate] DEFAULT ((0));`
  - Extended property `MS_Description`: documents that `CanInstantiate` grants permission to spawn derived child instances (`BaseAgentID = AgentID`) when the agent's `InstantiationMode` permits instantiation (`Required` or `Optional`).
  - **Backwards-compatible backfill (same migration):**
    ```sql
    UPDATE [${flyway:defaultSchema}].[AIAgentPermission]
    SET [CanInstantiate] = [CanRun];
    ```
    Preserves exact pre-upgrade behavior for all existing ACL grants (`CanRun = 1` continues to allow instantiation until an admin explicitly clears `CanInstantiate = 0` on a specific template), while newly inserted permission rows default `CanInstantiate` to `0` (`false`) unless explicitly granted.
- **PostgreSQL (`migrations-pg/v6/`):**
  - Generated and proven via `pg-migrate-v2` (`mj migrate convert --split --bake-codegen` + fresh PostgreSQL apply & parity check), adding `"CanInstantiate" BOOLEAN NOT NULL DEFAULT FALSE` and executing `UPDATE __mj."AIAgentPermission" SET "CanInstantiate" = "CanRun";`.
- **RLS Filter ([`.agent-instance-rls-filters.json`](../metadata/row-level-security-filters/.agent-instance-rls-filters.json#L5-L7)):**
  - Update `UserAccessibleAIAgents` SQL Server + PostgreSQL `PlatformVariants.FilterText` to include `[ap].[CanInstantiate] = 1` / `ap."CanInstantiate" = TRUE` in the explicit-grant `EXISTS` clause so granting `CanInstantiate` never gets hidden by SQL row-level security.

### 3.3 Exact Enforcement Rules & Public-Root Lockdown Recipe

#### Effective Permission Semantics (`EffectiveDirectAIPermissions` & `EffectiveAgentPermissions`)
Update [`AIAccessHelpers.ts`](../packages/MJCoreEntities/src/graph/policies/AIAccessHelpers.ts#L154-L278) and [`AIAgentPermissionHelper.ts`](../packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts#L15-L282):

1. **Add `canInstantiate: boolean`** to `EffectiveDirectAIPermissions` and `EffectiveAgentPermissions`.
2. **Row Aggregation (`aggregateHierarchyPermissions`):**
   - `canDelete = hasDelete`
   - `canEdit = hasDelete || hasEdit`
   - `canRun = hasDelete || hasEdit || hasRun`
   - `canView = hasDelete || hasEdit || hasRun || hasView || hasInstantiate`
   - `canInstantiate = hasDelete || hasEdit || hasInstantiate`
3. **Zero-ACL Matrix Rules (`ComputeDirectAIAgentPermissions`):**
   - **Root agent (`BaseAgentID == null`) + 0 ACL rows (public root):**  
     `isOwner`: all `true`; non-owner: `{ canView: true, canRun: true, canEdit: false, canDelete: false, canInstantiate: true, isOwner: false }`.
   - **Derived agent (`BaseAgentID != null`) + 0 ACL rows (private instance / unshared L2 draft):**  
     `isOwner`: all `true`; non-owner: all `false`.
   - **Any agent + >=1 ACL rows (RBAC-scoped):**  
     `isOwner`: all `true`; non-owner: aggregated via `aggregateHierarchyPermissions`.
4. **Multi-Level Ancestor Rule (`ComputeEffectivePermissionsSync`):**
   - **`canRun` flows down ALL ancestors** along `BaseAgentID` up to `MAX_AGENT_INHERITANCE_DEPTH = 5` ([`AIAgentPermissionHelper.ts:77-109`](../packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts#L77-L109)).
   - **`canInstantiate` applies ONLY to the direct `baseAgent` being instantiated from, gated by `direct.canRun && direct.canInstantiate`:**
     - `direct.canInstantiate = direct.canInstantiate && direct.canRun` fails closed if any ancestor revokes `CanRun`, while allowing an admin to grant `CanRun = 1, CanInstantiate = 0` on Level 1 and `CanRun = 1, CanInstantiate = 1` on Level 2!
5. **Server-Side Guard Projections & Save Enforcement ([`MJAIAgentEntityServer.server.ts:895-913`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L895-L913)):**
   - Add `'CanInstantiate'` to `PERMISSION_GUARD_FIELDS` in `loadGuardMetadataBatch()` ([`MJAIAgentEntityServer.server.ts:3197-3199`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3197-L3199)), `readAclRowsInBatches` ([`AIAccessHelpers.ts:275`](../packages/MJCoreEntities/src/graph/policies/AIAccessHelpers.ts#L275)), and [`AIAgentPermissionProvider.ts`](../packages/MJCoreEntities/src/custom/PermissionProviders/AIAgentPermissionProvider.ts#L100) so fail-closed explicit-`Fields` projections never drop `CanInstantiate`.
   - In `ValidateAgentInheritanceAndSandbox` (`!isAdmin && User` branch), enforce `basePerms.canRun && basePerms.canInstantiate` on direct `baseAgent` whenever creating a derived agent or changing `BaseAgentID`. Admins (`isAdmin`) continue to create Level 2 org templates under Level 1 freely.
   - **Template `IsPrimaryInstance` Guard (Open Decision 2):** Enforce server-side that any agent with `InstantiationMode === 'Required' || InstantiationMode === 'Optional'` cannot hold `IsPrimaryInstance = true` (paired with one-time cleanup migration `UPDATE __mj.AIAgent SET IsPrimaryInstance = 0 WHERE InstantiationMode IN ('Required', 'Optional') AND IsPrimaryInstance = 1`).
6. **CRITICAL Operational Caveat & Recipe — Locking Down a Public Root (`BaseAgentID IS NULL`):**
   > **[!WARNING]**  
   > Under the 2x2 RBAC matrix ([`AIAgentPermissionHelper.ts:34-35`](../packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts#L34-L35) & `UserAccessibleAIAgents` RLS), a root catalog agent (`BaseAgentID IS NULL`) grants public `CanView + CanRun + CanInstantiate` **only while it has zero `AIAgentPermission` rows**. Adding **even one** ACL row (for instance, an Admin-only grant) immediately flips that root to **RBAC-scoped** — revoking `CanView` and `CanRun` from every user not covered by an ACL row, which by the Ancestor `CanRun` Invariant also **breaks all Level 2 templates and Level 3 user instances underneath it!**

   **Exact Recipe to Disable Direct L1 Instantiation Safely:**
   1. Ensure the baseline general-user role (e.g., seeded role `'UI'`, `SQLName = cdp_UI`, [`V202407171600__v2.0.x.sql:29244`](../migrations/v2/V202407171600__v2.0.x.sql#L29244)) receives an explicit row on `L1 Core Root`: `CanView = 1, CanRun = 1, CanInstantiate = 0, CanEdit = 0, CanDelete = 0`.
   2. Add explicit Admin / Template-Author rows on `L1 Core Root` (e.g., Role `'Administrator'`: `CanView = 1, CanRun = 1, CanInstantiate = 1, CanEdit = 1`).
   3. Grant target users/roles `CanView = 1, CanRun = 1, CanInstantiate = 1` on `L2 Org Template`.
   4. **UI Safeguard (`AgentPermissionsPanelComponent`):** When an administrator adds the **first** `AIAgentPermission` row to a `BaseAgentID IS NULL` agent that currently has zero ACL rows (especially one with active derived descendants), display an inline confirmation prompt offering to pre-populate a `UI` baseline row (`CanView + CanRun`, optionally `CanInstantiate = 0`) so admins cannot accidentally lock out their entire organization.

### 3.4 Multi-Level Template Routing, Fallback & Onboarding Fixes (Verified Code Gaps)

All locations below were verified in `origin/next` and ship in **Slice 1** (routing + primary guard) and **Slice 2** (`CanInstantiate` enforcement):

| Layer | Exact Location in `origin/next` | Verified Bug / Assumption | Required Fix |
|---|---|---|---|
| **ORM Save / Primary Auto-Promotion** | [MJAIAgentEntityServer.server.ts](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L2225-L2236) & [`findActiveSiblingsForOwnerAndRoot` / `clearOtherPrimaryInstances`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3117-L3164) | On create, `IsPrimaryInstance` auto-sets `true` for ANY derived agent with `existingSiblings.length === 0`, even when `InstantiationMode` is `'Required'` or `'Optional'`. An admin creating L2 gets `L2.IsPrimaryInstance = true`! | Guard auto-promotion with `(this.InstantiationMode ?? 'None') === 'None'`. Filter `(a.InstantiationMode ?? 'None') === 'None'` inside `findActiveSiblingsForOwnerAndRoot` and `clearOtherPrimaryInstances`. Never allow `IsPrimaryInstance = true` when `(this.InstantiationMode ?? 'None') !== 'None'`. |
| **AIEngine Cache & Fallback Resolution** | [`BaseAIEngine.GetInstantiableAgents`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3680-L3692), [`GetUserDerivedAgents`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3701-L3743), [`ResolvePrimaryUserAgentInstance`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3838-L3870) | 1. `GetInstantiableAgents` only checks `canUserRunAgentSync`.<br/>2. `GetUserDerivedAgents` returns L2 templates (`InstantiationMode !== 'None'`) as personal derived agents and only checks `BaseAgentID` or `GetRootAgent`.<br/>3. `ResolvePrimaryUserAgentInstance` fails to exclude `InstantiationMode !== 'None'`, routing the L2 author to L2, and only checks 1st/root hop. | 1. Add `CanUserInstantiateAgentSync` (`canRun && canInstantiate`) and use it in `GetInstantiableAgents`.<br/>2. In `GetUserDerivedAgents`, exclude instantiable templates (`(a.InstantiationMode ?? 'None') === 'None'`) by default (optional `{ includeTemplates?: boolean }`), and match ANY ancestor in `GetAgentInheritanceChain(a.ID)`.<br/>3. In `ResolvePrimaryUserAgentInstance`, require `(a.InstantiationMode ?? 'None') === 'None'` and match ANY ancestor in `GetAgentInheritanceChain(a.ID)`. Add helper `ResolveNearestTemplateFallback(targetId, user)` to find the most specific runnable descendant template (L2) when no L3 personal instance exists yet. |
| **Wake Trigger Routing (Cache + DB Fallback)** | [`AgentWakeTriggerService.resolvePrimaryUserAgentForTarget`](../packages/AI/Agents/src/AgentWakeTriggerService.ts#L1179-L1226) | Cold-cache SQL fallback (`line 1207`) omits `InstantiationMode = 'None'`, fails intermediate hops beyond depth 3 (`L2` != `RootBaseAgentID` and != direct `BaseAgentID`), and falls back directly to raw `target` (L1) when user has no L3 yet (skipping L2!). | Warm `AIEngine.Instance.Config(false, contextUser)` or add `AND (InstantiationMode IS NULL OR InstantiationMode = 'None')` and chain traversal up to depth 5. When no L3 personal instance exists for `userId` under L1, check `ResolveNearestTemplateFallback(target, user)`: route to runnable `'Optional'` L2 template rather than raw L1, or if `'Required'` with no L3 yet, fail closed with clear `"User has not onboarded required template '<L2.Name>'"` (configurable if org policy explicitly permits L2 template pre-onboarding run). |
| **Default Chat Agent Resolver** | [`DefaultAgentResolver.findUserPrimaryInstance` & `ResolveWithDetails`](../packages/ConversationsRuntime/src/default-agent/DefaultAgentResolver.ts#L248-L262,L366-L412) | Scans `GetUserDerivedAgents` / `GetRootAgent` without checking `(a.InstantiationMode ?? 'None') === 'None'` or intermediate hops; when user has no L3 yet under an L1 `orgDefault`, returns raw L1 instead of L2. | Require `(a.InstantiationMode ?? 'None') === 'None'` and full `GetAgentInheritanceChain` check in `findUserPrimaryInstance`. When user has no L3 yet under `orgDefault` (L1), fall back to nearest runnable descendant L2 template (`Optional` directly; `Required` tagged so UI prompts onboarding against L2 instead of raw L1!). |
| **Core Actions (Inter-Agent / Channel / Rhythms / Manage Instance)** | [`SendInterAgentRequestAction.resolveRecipientAgent`](../packages/Actions/CoreActions/src/custom/ai/send-inter-agent-request.action.ts#L465-L516), [`agent-channel.action.ts`](../packages/Actions/CoreActions/src/custom/ai/agent-channel.action.ts#L476-L487), [`chief-of-staff-rhythms-suggestions.action.ts`](../packages/Actions/CoreActions/src/custom/ai/chief-of-staff-rhythms-suggestions.action.ts#L93-L101), [`ManageMyAgentInstanceAction`](../packages/Actions/CoreActions/src/custom/ai/manage-my-agent-instance.action.ts#L130-L137,L606-L639) | 1. Routing actions guard on `!candidate.BaseAgentID` — treating L2 templates as leaf instances instead of redirecting to user's L3 or falling back to L2.<br/>2. `ManageMyAgentInstanceAction` line 610 prefers `!a.BaseAgentID` even if L1 lacks `CanInstantiate` and L2 is instantiable; line 629 jumps straight to `GetRootAgent`; line 130 only checks `CanRun`. | 1. Redirect any agent where `!agent.BaseAgentID || (agent.InstantiationMode ?? 'None') !== 'None'` via `ResolvePrimaryUserAgentInstance` -> `ResolveNearestTemplateFallback`.<br/>2. Check `CanUserInstantiateAgent` (`canRun && canInstantiate`) in `ManageMyAgentInstanceAction.handleCreate`.<br/>3. In `resolveBaseAgentForCreate`, prefer instantiable templates the user has `canInstantiate` on (most specific level first; walk `executing`'s `BaseAgentID` upward to nearest instantiable ancestor before `GetRootAgent`). |
| **My Agents Sidebar Onboarding** | [`MyAgentsSectionComponent.rebuildDisplayList`](../packages/Angular/Generic/conversations/src/lib/components/sidebar/my-agents-section.component.ts#L204-L263) | `rootsWithInstance` only adds `root.ID` (L1), so L2 `Required` templates remain in `UnonboardedRequiredTemplates` forever after L3 creation. | Collect **every ancestor ID** along `engine.GetAgentInheritanceChain(agent.ID)` into `coveredTemplateIds`. Gate `UnonboardedRequiredTemplates` on `GetInstantiableAgents` (`canRun && canInstantiate`), excluding templates in `coveredTemplateIds` or superseded by a descendant instantiable template. |
| **Chief of Staff App Context & Onboarding CTA** | [`chief-of-staff-agent-context.ts`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-agent-context.ts#L249-L366), [`chief-of-staff-page-base.ts`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-page-base.ts#L442-L455) | 1. `PartitionAgentRoster` omits `InstantiationMode === 'None'` check.<br/>2. `SelectableAgentsForGovernance` gates `suppressRequiredTemplate` and `isCosTemplate` on `!isDerived` and tracks only L1 roots.<br/>3. `OpenCreateInstanceModal` hardcodes fallback to `!a.BaseAgentID`. | 1. Require `InstantiationMode === 'None'` in `MyAgents` partition.<br/>2. Walk full ancestor chains for `ancestorsWithActiveDerived` and remove `!isDerived` restriction from `suppressRequiredTemplate` + `isCosTemplate`.<br/>3. Select the highest-priority instantiable CoS template from `GetInstantiableAgents(user)` (preferring L2 org template over L1). |
| **Chat Conversation Agent Picker** | [`ConversationAgentPickerComponent`](../packages/Angular/Generic/conversations/src/lib/components/conversation/conversation-agent-picker.component.ts#L370-L403) | `MyEligibleAgents` filters `Boolean(a.BaseAgentID)` blindly, putting shared peer agents and L2 `Optional` templates under "My Agents". | Gate `MyEligibleAgents` on `Boolean(a.BaseAgentID) && (a.InstantiationMode ?? 'None') === 'None' && UUIDsEqual(a.OwnerUserID, currentUserId)`, routing shared agents and L2 templates to `CatalogEligibleAgents` / Shared. |
| **Agent Permissions UI** | [`AgentPermissionsPanelComponent`](../packages/Angular/Generic/agents/src/lib/components/agent-permissions-panel.component.ts#L60-L71), `agent-permissions.service.ts`, [`ChiefOfStaffGovernanceComponent`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-governance.component.ts#L717-L746) | UI only binds `CanView`, `CanRun`, `CanEdit`, `CanDelete`. | Add `FormCanInstantiate` toggle (auto-enabling `CanView` + `CanRun` when checked; implied true by `Edit`/`Delete`) + warn when locking down a previously zero-ACL public root. |
| **Sub-Agent Payload Config Check** | [`AgentSubAgentExecutionHelper.ComputeUpstreamDownstreamPaths`](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L497-L508) | Parses raw `Configuration` JSON validation only when `!subAgentEntity.BaseAgentID`. | Audit derived template sub-agents so L2 overrides to downstream/upstream payload paths validate and resolve identically across multi-level chains. |

### 3.5 Complete 3-Level Verification Matrix

Every scenario below MUST pass in automated Vitest / integration tests (`L1 Core Root -> L2 Org Template -> L3 User Instance`):

| Scenario | Setup | Expected Outcome |
|---|---|---|
| **1. Direct L1 Instantiate Denial** | Alice holds `L1`: `UI` grant (`CanView=1, CanRun=1, CanInstantiate=0`); `L2`: (`CanView=1, CanRun=1, CanInstantiate=1`). | `GetInstantiableAgents(alice)` returns `[L2]` (NOT `L1`). `ManageMyAgentInstanceAction` (`BaseAgentID = L1.ID`) and `MJAIAgentEntity.Save` fail validation (`PERMISSION_DENIED`). |
| **2. L2 -> L3 Onboarding & Run Success** | Same ACLs as #1. Alice creates `L3` (`BaseAgentID = L2.ID`). | Save succeeds; `RootBaseAgentID = L1.ID`, `IsPrimaryInstance = true`. `CanUserRunAgent(L3)` verifies `L3 -> L2 -> L1` and succeeds. |
| **3. Admin Revokes `CanRun` on L1** | Same setup; org later revokes Alice's `CanRun` on `L1`. | `ComputeEffectivePermissionsSync` fails closed on `L3` (`canRun = false`, `canInstantiate = false`). Both L3 execution and new L2 instantiation deny cleanly. |
| **4. Template-Owner Routing Isolation** | Admin Bob creates `L2` (`OwnerUserID = bob`, `InstantiationMode = 'Required'`). Bob initially has no L3 instance; later Bob creates `L3_Bob` (`BaseAgentID = L2`). | Saving `L2` leaves `L2.IsPrimaryInstance = false` (never auto-promoted). Before `L3_Bob`, `ResolvePrimaryUserAgentInstance(L2, bob)` returns `undefined` (never `L2`!). After `L3_Bob`, routing resolves `L3_Bob` without touching `L2`. |
| **5. Addressing L1 vs L2 & No-Instance L2 Fallback** | **5a)** Alice owns `L3` under `L2` under `L1`. **5b)** Carol has no L3 yet; org configured `L2` (`Optional` and `Required` variants) under `L1`. Test `AgentWakeTriggerService`, `InboundCommsWakeRouter`, `UserRoutineDispatcherDriver`, `SendInterAgentRequestAction`, `AgentChannel`, `DefaultAgentResolver`. | **5a)** Addressing `L1.ID` or `L2.ID` deterministically resolves `L3` across hot cache and cold DB fallback while explicit leaf addressing (`L3_Secondary`) stays pinned.<br/>**5b)** When Carol has no L3 yet and target is `L1`: never bypasses `L2` to execute raw `L1` — resolves `Optional` `L2` directly or surfaces/diagnoses `Required` `L2` onboarding. |
| **6. Multi-Level UI Onboarding & Suppression** | Alice sees `L2` (`Required`) before onboarding, then creates `L3`. | Before onboarding: My Agents & CoS offer `L2` (not `L1`). After onboarding: `L3` renders in My Agents; both `L1` and `L2` disappear from `UnonboardedRequiredTemplates` and CoS unonboarded items. Admin's owned `L2` appears under Shared/Catalog, not My Agents. |
| **7. Locking Down a Public Root (`UI` ACL Conversion)** | Stock `L1` initially has 0 ACL rows (public). **7a)** Admin adds `Admin=Edit/Instantiate` ONLY without `UI` baseline row. **7b)** Admin adds `UI: View+Run, CanInstantiate=0` alongside `Admin`. | **7a)** Non-admin Alice loses `CanView`/`CanRun` on `L1`, `L2`, and `L3` (Ancestor `CanRun` fail-closed verified; UI warns admin before flipping public root).<br/>**7b)** Alice retains `CanView+CanRun` through `L3 -> L2 -> L1` while `L1` instantiation remains blocked. |

---

## 4. Pillar 2 — Upgrade-Safe Install-Wide Metadata Overrides (`MJ: Metadata Overrides`)

### 4.1 Precedents in `origin/next` & Architectural Positioning

Only one override entity exists in `origin/next` today:
- **`MJ: Entity Form Overrides`** ([`MJEntityFormOverrideEntityServer`](../packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts#L39-L97), `FormScopeGuard.ts`): scopes entire custom component/form layout replacements (`Global | Role | User`, guarded by `Manage Form Defaults`). It does not customize arbitrary metadata columns or survive core schema/sync upgrades generically. *(No separate Guided Tour override entity exists in `metadata/` or `migrations/`.)*

`MJ: Metadata Overrides` supplies the install-wide, column-granular override registry for approved Core and Open App metadata tables.

```mermaid
flowchart LR
    subgraph CLI_Upgrade["Upgrade / CLI / Server Boot Entrypoints"]
        UPG["mj migrate / mj sync push /<br/>mj app install / mj app upgrade"]
        OPT_A["Option A (Open Decision 6):<br/>Override-Aware PushService"]
        GATE["MJServer StartupGate (HTTP 503)<br/>& BeginServerWakeStartupGuard"]
        LOCK["Dedicated Pinned Advisory Lock<br/>SQL Server: sp_getapplock (Session)<br/>PG: pg_advisory_lock"]
        APPLIER["MetadataOverrideApplierService<br/>Shared EvaluateMetadataOverrideState()<br/>Scope: MetadataOverride.Apply (D55-safe!)<br/>Per-Record RunInEntityTransaction()"]
    end

    subgraph Guard["Two-Layer Fail-Closed Gate + Full Validation"]
        ALLOW["Layer 1: Entity.AllowMetadataOverrides = 1<br/>(Default 0 on all Core & Open App tables)"]
        DENY["Layer 2: Hardcoded Server Backstop<br/>METADATA_OVERRIDE_DENYLISTED_ENTITIES +<br/>METADATA_OVERRIDE_EXCLUDED_FIELDS"]
        VAL["Save-Time & Apply-Time Validation<br/>Apply all row overrides to clone -> target.ValidateAsync()<br/>Failure -> Status='Invalid' + Admin Notification"]
    end

    subgraph Data["DB & Post-Commit Fleet Sync"]
        OVR[("__mj.MetadataOverride")]
        TARGET[("Allowlisted Target Tables<br/>AIAgent, AIPrompt, ApplicationSetting,<br/>Open App Entities, etc.")]
        RCHG[("__mj.RecordChange + D55 Fingerprints")]
        CACHE["Post-Commit BaseEntityEvent -> LocalCacheManager<br/>-> Redis EntityInvalidation Fan-Out<br/>-> BaseEngines + X-MJ-Cache-Seq"]
    end

    ADMIN["Admin UI / Form Badge"] --> Guard --> OVR
    UPG --> LOCK --> APPLIER
    UPG -.->|"If Open Decision 6 = Option A"| OPT_A --> APPLIER
    GATE --> LOCK
    OVR --> APPLIER
    ALLOW --> Guard
    DENY --> Guard
    VAL --> Guard
    APPLIER --> VAL
    APPLIER --> TARGET
    TARGET --> RCHG
    TARGET --> CACHE
```

### 4.2 Entity Schema & Migration Design (`__mj.MetadataOverride` & `__mj.Entity.AllowMetadataOverrides`)

#### 1. Opt-In Entity Allow-List Flag (`__mj.Entity`)
Add `AllowMetadataOverrides BIT NOT NULL CONSTRAINT DF_Entity_AllowMetadataOverrides DEFAULT ((0))` to `__mj.Entity` (SQL Server `migrations/v6/` + `migrations-pg/v6/` twin via `pg-migrate-v2`):
- **Default `0` (`false`):** Every existing and newly created entity (Core or Open App) is non-overridable unless explicitly reviewed and enabled.
- **Curated Initial Allow-List (`UPDATE` in the seed migration):** Enable `AllowMetadataOverrides = 1` strictly for non-security configuration/behavioral entities:
  - AI Configuration: `MJ: AI Agents`, `MJ: AI Prompts`, `MJ: AI Prompt Models`, `MJ: AI Models`, `MJ: AI Model Vendors`, `MJ: AI Configurations`, `MJ: AI Configuration Params`, `MJ: AI Agent Rhythm Templates`, `MJ: AI Agent Learning Cycles`
  - App & Instance Config: `MJ: Application Settings`, `MJ: Instance Configurations`, `MJ: Applications`, `MJ: Dashboards`, `MJ: Templates`, `MJ: Template Contents`, `MJ: Actions`, `MJ: User Notification Types`
  - Future Open Apps opt in per-entity via their own reviewed migrations (while still bounded by the hardcoded code denylist).

#### 2. `__mj.MetadataOverride` Table Schema

| Column | SQL Server Type | Nullable | Constraints / Purpose |
|---|---|---|---|
| `ID` | `UNIQUEIDENTIFIER` | `NOT NULL` | `PRIMARY KEY DEFAULT NEWSEQUENTIALID()` |
| `EntityID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.Entity(ID)`. **Nullable intentionally** so if an entity is retired via `spDeleteEntityWithCoreDependencies`, the override row survives with `EntityID = NULL`, `Status = 'Orphaned'` for admin triage. |
| `EntityName` | `NVARCHAR(255)` | `NOT NULL` | Human-readable entity name automatically kept in sync by `MJMetadataOverrideEntityServer.Save()`. Preserves triage context if `EntityID` becomes `NULL`. |
| `RecordID` | `NVARCHAR(450)` | `NOT NULL` | Canonical primary key encoded with [`CompositeKey.ToRecordID()`](../packages/MJCore/src/generic/compositeKey.ts#L576-L652) (`ID\|uuid` or `Field1\|Val1\|\|Field2\|Val2` matching `RecordChange.RecordID`). |
| `FieldName` | `NVARCHAR(255)` | `NOT NULL` | Canonical target `EntityField.Name`. |
| `OverrideValue` | `NVARCHAR(MAX)` | `NULL` | Serialized effective override value (`NULL` represents SQL `NULL`; typed scalars and JSON encoded via canonical codec). |
| `StoredCoreValue` | `NVARCHAR(MAX)` | `NULL` | Last known upstream/core value captured when override was created, baseline-accepted, or detected during upgrade (`NULL` represents SQL `NULL`). |
| `Status` | `NVARCHAR(20)` | `NOT NULL` | `DEFAULT 'Active'` with `CHECK (Status IN ('Active', 'CoreChanged', 'Orphaned', 'Disabled', 'Invalid'))` + matching `EntityFieldValue` rows so CodeGen emits `MJMetadataOverrideEntity['Status']`. |
| `ValidationErrorMessage` | `NVARCHAR(MAX)` | `NULL` | Structured validation failure reason populated when `Status = 'Invalid'` or `Status = 'Orphaned'` (cleared automatically when resolved to `'Active'`). |
| `Reason` | `NVARCHAR(1000)` | `NULL` | Admin justification surfaced in inline form badges, admin dashboard, and drift alerts. |
| `CreatedByUserID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.[User](ID)` — stamped server-side from `ContextCurrentUser.ID` on create. |
| `UpdatedByUserID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.[User](ID)` — stamped server-side from `ContextCurrentUser.ID` on update (never spoofable by callers). |
| `LastAppliedAt` | `DATETIMEOFFSET` | `NULL` | Timestamp when `OverrideValue` was last verified/applied to the target record. |
| `LastCoreChangeDetectedAt` | `DATETIMEOFFSET` | `NULL` | Timestamp when an upgrade (`CoreChanged`) or schema/validation drift (`Orphaned`/`Invalid`) was detected. |
| `LastCoreChangeNotifiedAt` | `DATETIMEOFFSET` | `NULL` | Deduplication timestamp preventing repeat notifications for the same drift/error event. |
| `__mj_CreatedAt` / `__mj_UpdatedAt` | `DATETIMEOFFSET` | `NOT NULL` | Standard MJ system columns owned by CodeGen. |

#### Indexes, Polymorphic FK, Delete Policy & EntityPermissions
- **Filtered Unique Index:** `CREATE UNIQUE INDEX [UX_MetadataOverride_Target] ON [${flyway:defaultSchema}].[MetadataOverride] ([EntityID], [RecordID], [FieldName]) WHERE [EntityID] IS NOT NULL;`
- **Lookup Index:** `IX_MetadataOverride_Status` on `(Status, EntityID)`.
- **Polymorphic FK Standard (`Rule 2e`):** `RecordID` matches `POLYMORPHIC_RECORD_FIELD_PATTERN` ([`polymorphic-fk.ts:58`](../packages/Standards/src/checks/polymorphic-fk.ts#L58)); register `{ "EntityName": "MJ: Metadata Overrides", "FieldName": "RecordID", "EntityIDFieldName": "EntityID" }` in `metadata/entities/.polymorphic-fk-entity-fields.json`.
- **Entity Delete FK Policy ([`entity-delete-fk-policy.json`](../packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json)):** Register `MetadataOverride.EntityID` as `nullable: true, action: "null"` and update `spDeleteEntityWithCoreDependencies` (SQL Server & PG) to set `EntityID = NULL, Status = 'Orphaned', ValidationErrorMessage = 'Target entity was retired.'`.
- **Entity Permissions & Authorization:**
  - `Administrator` / `Owner`: full CRUD, additionally gated in `MJMetadataOverrideEntityServer` by authorization **`Manage Metadata Overrides`** (mirroring `Manage Form Defaults`).
  - `Developer`: `CanRead = 1` only.
  - `UI` (standard users): **0 permissions (`CanRead = 0`)**. UI form-field badge rendering gates queries on `entityInfo.UserPermissions.CanRead`.
  - Seed a new `MJ: User Notification Types` row: **`'Metadata Override Alert'`**.

### 4.3 Shared Comparison & Decision Engine + Sync Integration (Open Decision 6)

#### Canonical Decision Routine (`EvaluateMetadataOverrideState` in `MetadataOverrideApplierService`)
To guarantee zero behavioral drift between Hook A (if enabled) and Hook B, **both hooks delegate every comparison and state transition to one shared decision engine** (`EvaluateMetadataOverrideState` in `@memberjunction/core-entities-server`):
- Inputs: `{ targetEntityInfo, targetFieldInfo, targetEntity, overrideRow, incomingCoreValue?: unknown, mode: 'push-sync' | 'post-apply' }`.
- Uses one canonical codec (`SerializeOverrideFieldValue` / `DeserializeOverrideFieldValue` / `AreOverrideFieldValuesEqual` respecting `UUIDsEqual` and structural JSON equality).
- Returns an explicit union verdict:
  - `'no-op'` (DB already matches `OverrideValue`, and if `incomingCoreValue` supplied, equals `StoredCoreValue`)
  - `'apply-override'` (DB does not match `OverrideValue`, core unchanged — needs write of `OverrideValue`)
  - `'core-changed'` (`incomingCore` or externally modified DB column differs from `StoredCoreValue`; keep `OverrideValue`, update `StoredCoreValue` + `Status = 'CoreChanged'`, alert admins)
  - `'mark-orphaned'` (entity retired, field removed/excluded, or target record missing)
  - `'mark-invalid'` (`target.ValidateAsync()` or security gate failed for the effective override state)

#### Hook A vs. Hook B Scope on `mj sync push` & `mj sync pull` ([`PushService.ts`](../packages/MetadataSync/src/services/PushService.ts#L1512-L2283), [`PullService.ts`](../packages/MetadataSync/src/services/PullService.ts#L350-L455))
- **`mj sync pull` (`PullService.ts`) — Active under BOTH Options in Open Decision 6:**
  - `PullService` MUST NEVER silently export install-wide `OverrideValue` back into core/template JSON metadata files.
  - Consults the override map (`Status IN ('Active', 'CoreChanged', 'Invalid')`): by default substitutes decoded `StoredCoreValue` when serializing JSON and emits a clear warning (`⚠️ Pull kept StoredCoreValue for overridden field X[key].Y`). Explicit `--include-overrides` flag permits intentional flattened export.
- **If Open Decision 6 selects Option (A) — Dual-Hook (Override-Aware `PushService` + Hook B):**
  - Load active/core-changed/disabled override map once per `PushService.push()`.
  - Bypass `--incremental` checksum skip (`PushService.ts:1575`) *only* for records present in the override map.
  - Route defaults (`lines 1701-1710`), scalar `record.fields` (`lines 1725-1783`), and composition `embeds` / `collections` / `extension` (`applyCompositionAxes`, `line 3409`) through `EvaluateMetadataOverrideState`: unchanged core skips `entity.Set` (`0 ms` leak window, zero `RecordChange` churn, `MSQ7` untouched); changed core updates `StoredCoreValue` -> `'CoreChanged'` without overwriting the target DB row; `alwaysPush: true` never overwrites active/core-changed overrides; Phase 2 deletions mark matching overrides `'Orphaned'`.
- **If Open Decision 6 selects Option (B) — Hook B Only (Post-Sync + Post-Migrate + Pre-Listen Startup):**
  - `PushService` (`SyncEngine`) writes remain completely unmodified; `SyncPush.Execute()` ([`packages/MJCLI/src/commands/sync/push.ts:80`](../packages/MJCLI/src/commands/sync/push.ts#L80)) invokes `MetadataOverrideApplierService.ApplyPendingOverrides` immediately after `super.Execute()` whenever writes occurred and **before** `clearSharedCache()`, trading a sub-second window and 2 `RecordChange` entries per changed overridden row for zero `SyncEngine` write-path complexity.

### 4.4 `MetadataOverrideApplierService`: Execution Frame, Full Validation, Locking, Post-Commit Events, RLS & Open Apps

#### 1. Dedicated Execution & Audit Scope — **NEVER** Inside `RunAsMetadataPush` (D55 Compliance)
[`packages/MJCoreEntitiesServer/src/custom/seededMetadataPush.ts`](../packages/MJCoreEntitiesServer/src/custom/seededMetadataPush.ts#L15-L28) defines `METADATA_PUSH_OPERATION_KEY = 'MetadataSync.Push'` strictly for seeded content (`IsMetadataPushInProgress()` skips D55 pre-edit fingerprint recording in [`approvalStamp.ts:119`](../packages/MJCoreEntitiesServer/src/custom/approvalStamp.ts#L119)), and [`seededMetadataPush.test.ts:26-31,80-100`](../packages/MJCoreEntitiesServer/src/__tests__/seededMetadataPush.test.ts#L26-L31) fails CI if ANY other file references `RunAsMetadataPush`.

Moreover, an override is a **local admin customization**, NOT upstream seeded metadata:
- `MetadataOverrideApplierService` MUST **NEVER** call `RunAsMetadataPush`.
- Instead, it opens a dedicated operation frame (e.g., `METADATA_OVERRIDE_APPLY_OPERATION_KEY = 'MetadataOverride.Apply'` via `ServerOperationScopeManager.Instance.RunWithAuthority`) acting as `SystemUser`, attributing `override.UpdatedByUserID` / `Reason` cleanly in audit metadata while keeping `IsMetadataPushInProgress() === false`. Thus, any `Approved` query/template/component modified by an override records its D55 pre-edit fingerprint and evaluates `Stale` normally.
- Furthermore, target-entity form save hooks (Open Decision 3) recognize `MetadataOverride.Apply` so applier writes never re-trigger direct-edit override sync loops.

#### 2. Full Target Entity Validation (Save-Time & Apply-Time -> `'Invalid'`)
An override MUST NOT create an invalid entity state that the target entity's server class would reject (e.g., `AIAgent.InstantiationMode` vs `IsPrimaryInstance`, `ValidateAgentInheritanceAndSandbox`, or `CompactionTargetPercent >= CompactionTriggerPercent` checked in [`MJAIAgentEntityServer.ValidateAsync`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L2310-L2385)):
- **Save-Time (`MJMetadataOverrideEntityServer.ValidateAsync` & `Save`):** Load target `BaseEntity` as `SystemUser`, clone/hydrate it, apply **all** active/pending override rows for `(EntityID, RecordID)` including the candidate row, and run `await target.ValidateAsync()`. If validation fails, refuse saving the override with the target's exact `ValidationResult` error messages!
- **Apply-Time (`MetadataOverrideApplierService`):** Group active/core-changed overrides per `(EntityID, RecordID)`. Apply them onto the loaded target `BaseEntity` and run `await target.ValidateAsync()` + `await target.Save()`. If an upstream upgrade altered another column/ancestor so the combination now violates validation or a `Save()` rule, **never half-apply**: roll back the per-record transaction, transition the offending override(s) to `Status = 'Invalid'` with `ValidationErrorMessage` populated, and emit `'Metadata Override Alert'` notifications.

#### 3. Distributed Lock + Per-Record `RunInEntityTransaction` + Post-Commit Cache Events
Reading [`GenericDatabaseProvider.ts:12438-12496`](../packages/GenericDatabaseProvider/src/GenericDatabaseProvider.ts#L12438-L12496) and [`entityTransactionScope.ts:68-120`](../packages/MJCore/src/generic/entityTransactionScope.ts#L68-L120) reveals two key behaviors:
- Wrapping an entire batch of 50 overrides in one giant transaction would either roll back 49 valid overrides if #50 fails validation, OR require holding connection affinity across unrelated entities.
- Furthermore, `BaseEntityEvent` / `LocalCacheManager` / Redis `PublishEntityInvalidationToPeers` MUST only reflect committed database rows!
- **Design:**
  1. **Cross-Process Mutual Exclusion:** Acquire a **session-scoped advisory lock on a dedicated pinned connection** (SQL Server `sp_getapplock @Resource = 'MJ_MetadataOverrideApply', @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = 30000` released via `sp_releaseapplock` in `finally`; PostgreSQL `pg_advisory_lock(hashtextextended('MJ_MetadataOverrideApply', 0))` released via `pg_advisory_unlock` in `finally`), OR a Redis `TryAcquireLease` paired with the DB lock.
  2. **Per-Record Atomic Unit of Work (`RunInEntityTransaction`):** Inside the lock, process each target `(EntityID, RecordID)` group inside its own `RunInEntityTransaction(provider, async () => { ... })` (`DatabaseProviderBase.BeginEntityTransaction`, which cleanly batches `LocalCacheManager.BeginEntityEventBatch` until commit and discards on rollback). After commit succeeds (never on rollback!), peer replicas receive invalidation via `WireEntityInvalidationFanOut` cleanly.

#### 4. Integration Entrypoints (Core, Open Apps & Pre-Listen Startup)
Hook B runs automatically at every upgrade/boot boundary:
1. **`mj migrate`** ([`packages/MJCLI/src/commands/migrate/index.ts:345-350`](../packages/MJCLI/src/commands/migrate/index.ts#L345-L350)) — immediately after migrations & Open App metadata refresh, **before** `clearSharedCache()`.
2. **`mj app install` & `mj app upgrade`** ([`packages/OpenApp/Engine/src/install/install-orchestrator.ts`](../packages/OpenApp/Engine/src/install/install-orchestrator.ts#L490-L505,L1106-L1131)) — immediately after `HandleMigrations` (`migration-runner.ts`) and after app post-install/post-upgrade metadata push hooks (`lines 580, 1275`), covering Open App metadata overrides identically to core overrides!
3. **`mj sync push`** (`SyncPush` if Open Decision 6 selects Option B; or `CoreChanged` notification pass after Option A).
4. **`MJServer.Serve()` Pre-Listen Startup Gate** ([`packages/MJServer/src/index.ts:563-2220`](../packages/MJServer/src/index.ts#L563-L2220)) — behind `CreateStartupGate` (`503`) and `BeginServerWakeStartupGuard` (`line 566`), after DB provider, `UserCache`, `WireSharedCacheEvents`, and `WireEntityInvalidationFanOut` initialize, and **before** `ScheduledJobsService` starts (`lines 2178-2188`) and `startup.MarkReady()` (`line 2215`) flips HTTP readiness to `200`.

#### 5. Native RLS Compatibility & Notifications (`CoreChanged` / `Invalid` / `Orphaned`)
- **Native RLS (`rlsEnforcement.mode = 'full'` / `'sensitive'`):** `MetadataOverrideApplierService` executes via `SystemUser` in `MJServer` and RLS-exempt login (`mj_rls_bypass`) in CLI commands, ensuring session-stamping census checks pass and RLS-filtered allowlisted entities (such as `MJ: AI Agents` under `UserAccessibleAIAgents`) update cleanly on both SQL Server and PostgreSQL.
- **Exact Alert Recipients & Channels:**
  - **Recipients:** Active users holding the **`Manage Metadata Overrides`** authorization (resolved via `Authorization` / `AuthorizationRole` / `UserRole`), with fallback to active `User.Type = 'Owner'` users when no role assignment exists.
  - **Channels:**
    1. Persistent `MJ: User Notifications` (`NotificationEngine.Instance.SendNotification` with type `'Metadata Override Alert'`, deep-linking to the Metadata Overrides admin dashboard, deduplicated per drift via `LastCoreChangeNotifiedAt`).
    2. Structured `MJServer` startup log summary (`[MetadataOverrides] Applied X active; Y CoreChanged, Z Invalid, W Orphaned require admin review`).
    3. CLI summary block printed at the end of `mj migrate`, `mj sync push`, `mj app install`, and `mj app upgrade`.

### 4.5 Two-Layer Security Gate & Validation (`MJMetadataOverrideEntityServer`)

Following the 3-entrypoint guard pattern verified in [`MJEntityFormOverrideEntityServer.server.ts:39-64`](../packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts#L39-L64) (`Validate`/`ValidateAsync`, `Save` guarding `options?.ReplayOnly`, and `Delete`), implement `MJMetadataOverrideEntityServer`:

1. **Layer 1 — Opt-In Schema Flag (`Entity.AllowMetadataOverrides === true`):** Rejects any entity where `AllowMetadataOverrides !== true`.
2. **Layer 2 — Hardcoded Server-Side Security Denylist (`METADATA_OVERRIDE_DENYLISTED_ENTITIES`, ALWAYS Wins Over Layer 1):** Anchored alongside [`EntityFieldInfo.unrestrictableEntityNames`](../packages/MJCore/src/generic/entityInfo.ts#L1904-L1912) and [`SENSITIVE_RLS_ENTITY_NAMES`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L50-L77):
   - **Self- & Schema-Protection:** `'MJ: Metadata Overrides'`, `'MJ: Entities'`, `'MJ: Entity Fields'`, `'MJ: Entity Permissions'`, `'MJ: Entity Field Permissions'`, `'MJ: Row Level Security Filters'`
   - **Unified & Resource Permission Domains:** `'MJ: Permission Domains'`, `'MJ: AI Agent Permissions'`, `'MJ: AI Skill Permissions'`, `'MJ: Query Permissions'`, `'MJ: Resource Permissions'`, `'MJ: Artifact Permissions'`, `'MJ: Collection Permissions'`, `'MJ: Conversation Artifact Permissions'`, `'MJ: Dashboard Permissions'`, `'MJ: Dashboard Category Permissions'`, `'MJ: File Storage Account Permissions'`, `'MJ: MCP Server Connection Permissions'`, `'MJ: Search Scope Permissions'`, `'MJ: Graph Permissions'`, `'MJ: Access Control Rules'`, `'MJ: Entity Form Overrides'`, `'MJ: Action Authorizations'`, `'MJ: Action Filters'`, `'MJ: Entity Action Filters'`
   - **Identity, RBAC & Authorization:** `'MJ: Users'`, `'MJ: User Roles'`, `'MJ: Roles'`, `'MJ: Authorizations'`, `'MJ: Authorization Roles'`, `'MJ: Application Roles'`
   - **Keys, Credentials, Tokens & Encryption:** `'MJ: API Keys'`, `'MJ: API Key Scopes'`, `'MJ: API Key Applications'`, `'MJ: API Key Usage Logs'`, `'MJ: Credentials'`, `'MJ: Credential Categories'`, `'MJ: Credential Types'`, `'MJ: AI Agent Credentials'`, `'MJ: AI Credential Bindings'`, `'MJ: Encryption Keys'`, `'MJ: Encryption Key Sources'`, `'MJ: Encryption Algorithms'`, `'MJ: User Connected Accounts'`, `'MJ: User Connected Account Tokens'`, `'MJ: O Auth Authorization States'`
   - **Schedulers, Audit & Ledgers:** `'MJ: Scheduled Jobs'`, `'MJ: Scheduled Job Runs'`, `'MJ: Scheduled Job Types'`, `'MJ: Audit Logs'`, `'MJ: Record Changes'`, `'MJ: Record Change Replay Runs'`, `'MJ: Communication Consent Audit Logs'`
   - **User/Tenant-Private Sensitive RLS Tables:** Every entity in `SENSITIVE_RLS_ENTITY_NAMES` (conversations, messages, agent/prompt runs, transcripts, user connected accounts, work activities, etc.).
3. **Layer 3 — Field-Level Exclusions (`METADATA_OVERRIDE_EXCLUDED_FIELDS`):**
   - Universal exclusions: Primary keys (`IsPrimaryKey || IsSoftPrimaryKey`), `__mj_*` system columns, `IsVirtual`, `AutoIncrement`, computed columns, `!AllowUpdateAPI`.
   - Sensitive capability/code columns on otherwise allowlisted entities:
     - `MJ: Actions`: `Code`, `DriverClass`, `CodeApprovalStatus`, `CodeApprovedByUserID`, `CodeApprovedAt`, `CodeLocked`, `ForceCodeGeneration`
     - `MJ: AI Agents`: `DriverClass`, `OwnerUserID`

### 4.6 Cache & Read-Path Consistency Audit

Applying overrides via `BaseEntity.Save()` triggers `BaseEntityEvent` -> `LocalCacheManager` -> `WireEntityInvalidationFanOut` ([`sharedCache.ts:385-482`](../packages/MJServer/src/sharedCache.ts#L385-L482)):

| Engine / Subsystem | Key Metadata Entities Cached | How It Observes DB-Applied Overrides | Notes / Special Handling |
|---|---|---|---|
| **`AIEngineBase` / `AIEngine`** | `MJ: AI Agents`, `MJ: AI Prompts`, `MJ: AI Models`, `MJ: AI Configurations`, etc. (`CacheLocal: true`) | `BaseEntityEvent` + Redis `HandleRemoteInvalidateEvent` -> `AdditionalLoading()` rebuilds all O(1) indexes. | Hook B completes BEFORE `ScheduledJobsService` & HTTP readiness (`index.ts:2178-2216`). |
| **`ActionEngineBase`** | `MJ: Actions`, `MJ: Action Params`, etc. | `BaseEntityEvent` + Redis fan-out. | Action `Code` & `DriverClass` excluded from overrides via Layer 3. |
| **`ApplicationSettingEngine` / `InstanceConfigEngine`** | `MJ: Application Settings`, `MJ: Instance Configurations` | `BaseEntityEvent` (`ApplicationSettings$` RxJS stream emits) + Redis fan-out. | Global + app-scoped settings reflect overrides immediately. |
| **`UserInfoEngine`** | `MJ: User Notification Types` (global ref); user prefs are per-user | `BaseEntityEvent` + Redis fan-out. | Only global reference tables (`MJ: User Notification Types`) can opt in; user-specific tables stay excluded. |
| **`SearchEngineBase` / `TemplateEngineBase` / `DashboardEngine`** | `MJ: Search Scopes`, `MJ: Templates`, `MJ: Dashboards` | All extend `BaseEngine` -> auto-refresh on `BaseEntityEvent` + Redis fan-out. | `MJ: Search Scope Permissions` stays denylisted. |
| **CLI -> Live Fleet Invalidations** | Warm `MJAPI` replicas | Today CLI clears shared Redis via [`ClearSharedCacheCategories`](../packages/RedisProvider/src/SharedCacheClear.ts) without publishing `ENTITY_INVALIDATION_FANOUT_CHANNEL`. | Open Decision 5 recommends also publishing `ENTITY_INVALIDATION_FANOUT_CHANNEL` notices for mutated entities when `REDIS_URL` is configured. |

### 4.7 Admin UI & Entity Form Integration Design

1. **Inline Field Override Badge ([`form-field.component.html#L14-L23`](../packages/Angular/Generic/base-forms/src/lib/field/form-field.component.html#L14-L23) & [`#L182-L197`](../packages/Angular/Generic/base-forms/src/lib/field/form-field.component.html#L182-L197)):**
   - Gated on `MJ: Metadata Overrides` `CanRead` permission: displays subtle Override badge (`Active`, warning badge for `CoreChanged`, error badge for `Invalid`) with popover showing live `OverrideValue`, `StoredCoreValue`, `Reason`, `UpdatedByUser`, and **Edit Override** / **Accept New Core** / **Revert to Core** actions.
   - Follows all design tokens and `mjButton` gates (`npm run check:ui`).
   - Direct-edit guard on forms (Open Decision 3): warns clearly if an admin modifies an overridden field on a standard form (*"This field is managed by a Metadata Override — update the override with this value or remove the override?"*).
2. **Dedicated Metadata Overrides Admin View (`packages/Angular/Explorer/dashboards/src/Admin/` & `metadata/applications/.admin-application.json`):**
   - Tabs: `Needs Attention` (`CoreChanged` + `Invalid` + `Orphaned` badge count), `Active`, `Disabled`, `All`.
   - Side-by-side Core vs Override diff viewer (with JSON diff for `JSONType` columns + validation error diagnostics on `Invalid` rows) and one-click resolution actions.

---

## 5. Software Factory Slice Breakdown & Acceptance Contracts

Each slice is independently shippable and verified on **both SQL Server and PostgreSQL** (`pg-migrate-v2`):

| Slice | Deliverables & Packages | Migrations & Metadata | Acceptance Contract & Verification Gate |
|---|---|---|---|
| **Slice 1: 3-Level Routing, Template-Owner Primary Guard & UI Onboarding Fixes** *(Ships First — Zero Schema Risk!)* | `MJAIAgentEntityServer.server.ts` (exclude `InstantiationMode !== 'None'` from primary auto-promotion & sibling demotion), `BaseAIEngine.ts` (`GetUserDerivedAgents`, `ResolvePrimaryUserAgentInstance`, `ResolveNearestTemplateFallback`), `AgentWakeTriggerService.ts`, `DefaultAgentResolver.ts`, `SendInterAgentRequestAction`, `AgentChannelAction`, `ListAvailableRhythmsAction`, `ManageMyAgentInstanceAction`, `MyAgentsSectionComponent`, `chief-of-staff-agent-context.ts`, `chief-of-staff-page-base.ts`, `ConversationAgentPickerComponent`, `AgentSubAgentExecutionHelper.ts` | `V...__Cleanup_Template_IsPrimaryInstance.sql` (`migrations/v6/` + `migrations-pg/v6/` twin): `UPDATE AIAgent SET IsPrimaryInstance = 0 WHERE InstantiationMode IN ('Required', 'Optional') AND IsPrimaryInstance = 1` | Full 3-level routing/onboarding test matrix (Section 3.5 Scenarios 4, 5, 6), template-owner isolation tests, L2 fallback when user lacks L3, UI DOM tests (`my-agents-section`, `conversation-agent-picker`, `chief-of-staff-agent-context`). |
| **Slice 2: `CanInstantiate` Schema, RBAC, Guard & Public-Root Lockdown UX** | `AIAccessHelpers.ts`, `AIAgentPermissionHelper.ts`, `AIAgentPermissionProvider.ts`, `MJAIAgentEntityServer.server.ts` (`PERMISSION_GUARD_FIELDS`, `ValidateAgentInheritanceAndSandbox`), `BaseAIEngine.ts` (`CanUserInstantiateAgentSync`, `GetInstantiableAgents`), `ManageMyAgentInstanceAction` (`handleCreate`), `AgentPermissionsPanelComponent` (+ public-root ACL conversion safeguard), `ChiefOfStaffGovernanceComponent` | `V...__AIAgentPermission_CanInstantiate.sql` (`migrations/v6/` + `migrations-pg/v6/` parity via `pg-migrate-v2`), `UPDATE AIAgentPermission SET CanInstantiate = CanRun`, updated `UserAccessibleAIAgents` RLS filter + CodeGen entities | Section 3.5 Scenarios 1, 2, 3, and **7** (UI/public-root ACL recipe + missing-baseline failure test), dual-DB RLS tests, `check:guards`, `check:codegen-tail`. |
| **Slice 3: `Entity.AllowMetadataOverrides`, `MJ: Metadata Overrides` Schema, 2-Layer Gate & Save-Time Validation** | `Entity.AllowMetadataOverrides`, `MetadataOverride` entity + CodeGen ORM + `MJMetadataOverrideEntityServer.server.ts` (3-entrypoint guard, `METADATA_OVERRIDE_DENYLISTED_ENTITIES` backstop + `METADATA_OVERRIDE_EXCLUDED_FIELDS`, full cloned-target `ValidateAsync()` on save, `CreatedBy`/`UpdatedBy` stamping) | `V...__MetadataOverride_Schema.sql` (`migrations/v6/` + `migrations-pg/v6/` parity via `pg-migrate-v2`), `.polymorphic-fk-entity-fields.json`, `entity-delete-fk-policy.json` + `spDeleteEntityWithCoreDependencies` update, curated `AllowMetadataOverrides = 1` opt-ins, `Manage Metadata Overrides` Authorization, `'Metadata Override Alert'` NotificationType | Dual-DB CodeGen & standards gates; adversarial tests hitting non-allowlisted entities, hardcoded denylist backstop (even with `AllowMetadataOverrides = 1` forced in SQL), `Action.Code` / `AIAgent.DriverClass` field exclusions, `ReplayOnly` bypasses, invalid cross-field combinations (`CompactionTargetPercent >= CompactionTriggerPercent`, `InstantiationMode` + `IsPrimaryInstance`), and entity retirement (`Status = 'Orphaned'`). |
| **Slice 4: `MetadataOverrideApplierService`, Advisory Locking, D55 Scope, Pre-Listen & Open App Hooks** | `EvaluateMetadataOverrideState` + `MetadataOverrideApplierService` (`@memberjunction/core-entities-server`), `MetadataOverride.Apply` operation key (never `RunAsMetadataPush`), dedicated pinned advisory lock + per-record `RunInEntityTransaction`, `MJCLI` (`mj migrate`, `mj sync push` if Option B), `OpenApp/Engine` (`install-orchestrator.ts` for `mj app install`/`upgrade`), `MJServer.Serve()` pre-listen gate, `'Metadata Override Alert'` notifications & summaries | None | Dual-DB concurrency tests (`sp_getapplock` / `pg_advisory_lock`); rollback-isolation & post-commit Redis fan-out test; `rlsEnforcement.mode = 'full'` SQL Server + PG test confirming stamping census + `UserAccessibleAIAgents`; Open App upgrade test targeting an allowlisted Open App record; D55 approval fingerprint preservation test (`seededMetadataPush.test.ts` clean + `Approved` row evaluates `Stale` after override); upgrade breakage transitioning row cleanly to `Status = 'Invalid'`. |
| **Slice 5: Sync Strategy Implementation (`SyncEngine` Option A or Hook-B Tail Option B + `PullService`)** | `packages/MetadataSync/` (`PullService.ts` `StoredCoreValue` preservation + `--include-overrides` under both options; plus `PushService.ts` integration invoking `EvaluateMetadataOverrideState` if Open Decision 6 selects Option A, or Hook-B tail wiring if Option B) | None | `SyncEngine` integration tests (`pull` preserves `StoredCoreValue` & warns; under Option A: `MSQ7`-style zero-churn `unchanged` idempotency, `CoreChanged` with 0 ms overwrite window, `alwaysPush` & `--incremental` safety, `applyCompositionAxes`; under Option B: end-of-push restore verification). |
| **Slice 6: Admin UI & Inline Form Override Badge** | `packages/Angular/Generic/base-forms/` (`form-field.component.*` + direct-edit prompt), `packages/Angular/Explorer/dashboards/src/Admin/` (`Metadata Overrides` dashboard), `metadata/applications/.admin-application.json` | Admin app metadata sync | `npm run check:ui`, Angular DOM tests for permission gating, `Invalid` / `CoreChanged` diff triage, **Keep Override**, **Accept New Core**, **Revert to Core**, direct-edit prompt (`Option B`), and Playwright E2E test. |

---

## 6. Open Decisions for Review

| # | Decision | Options | Recommended Default | Rationale |
|---|---|---|---|---|
| **1** | **Unified `PermissionDomain` vocabulary for `CanInstantiate`** | **(A)** Extend core [`PermissionAction`](../packages/MJCore/src/generic/permissionInterfaces.ts#L11) (`'Read' \| ... \| 'Admin'`) with `'Instantiate'` and map `AIAgentPermissionProvider`; **(B)** Keep `PermissionAction` untouched and expose `CanInstantiate` via `AIAgentPermissionHelper` + agent permission panels. | **Option (B)** for Slice 2 (cleanly extensible to **(A)** later). | Avoids cross-domain breaking changes to all 12 unified permission providers while giving identical enforcement in `AIAgentPermissionHelper`, `ValidateAgentInheritanceAndSandbox`, and agent UI. |
| **2** | **`IsPrimaryInstance` constraint on templates (`InstantiationMode !== 'None'`)** | **(A)** Hard validation error refusing `IsPrimaryInstance = true` whenever `InstantiationMode !== 'None'`; **(B)** Normalize `IsPrimaryInstance = false` on save + cleanup migration (`UPDATE AIAgent SET IsPrimaryInstance = 0 WHERE InstantiationMode IN ('Required', 'Optional')`). | **Option (B)** + hard exclusion in all routing queries. | Existing databases may carry templates accidentally auto-promoted by the current bug; backfill cleanup + save-time validation/normalization fixes both historical and new rows cleanly. |
| **3** | **Direct Explorer form edits on an overridden field** | **(A)** Silently update `OverrideValue` when an admin saves that dirty field in a regular form (with anti-loop scope check so `MetadataOverride.Apply` never triggers itself); **(B)** Detect active override in the form and prompt explicitly (*"Update override with this value, or remove the override?"*). | **Option (B)** *(with anti-loop `MetadataOverride.Apply` guard mandatory either way)*. | Prevents accidental override mutations or confusion about whether a change applies globally across upgrades vs as an override. |
| **4** | **`MetadataOverride.EntityID` nullability on entity retirement** | **(A)** `EntityID NULL` + `EntityName NOT NULL` + filtered unique index (`WHERE EntityID IS NOT NULL`) + `entity-delete-fk-policy` `action: "null"`; **(B)** `EntityID NOT NULL` + `action: "delete"`. | **Option (A)**. | Preserves admin visibility (`Status = 'Orphaned'`) when an upgrade retires an entity rather than silently deleting override history. |
| **5** | **CLI `mj sync push` / `mj migrate` peer fan-out (`REDIS_URL`)** | **(A)** Publish `ENTITY_INVALIDATION_FANOUT_CHANNEL` events for mutated entity names directly from CLI alongside `ClearSharedCacheAfterWrite`; **(B)** Rely on Redis cache clear + periodic sweep. | **Option (A)**. | Eliminates up-to-300s stale windows on warm `MJAPI` replicas whose `BaseEngine` caches hold `TrustServerCacheCompletely = true` metadata. |
| **6** | **Sync overwrite prevention: `Hook A + Hook B` vs. `Hook B Only`** *(Needs Sponsor Ruling)* | **(A) Dual-Hook (`Hook A + Hook B`):** Override-aware `PushService` skips overwriting overridden fields and updates `StoredCoreValue` -> `'CoreChanged'` in place (`0 ms` core leak window, `0` extra `RecordChanges`, `MSQ7`-clean); **(B) Hook B Only:** Leave `PushService` (`SyncEngine`) writes completely unchanged; run `MetadataOverrideApplierService` after `mj sync push`, `mj migrate`, `mj app install`/`upgrade`, and pre-listen `MJServer.Serve()` (with `PullService` keeping `StoredCoreValue` under both). | **Needs Amith's ruling** *(Option B minimizes `MetadataSync` blast radius and honors Dec 6 preference for untouched sync writes; Option A eliminates any push-window core exposure and `RecordChange` churn)*. | Presenting both cleanly with one shared `EvaluateMetadataOverrideState` decision engine keeps implementation clean regardless of choice. |

---

## Appendix A — Core Readiness Audit: Space/Room-Scoped Agent Delivery Principal Invariants

Audit of `origin/next` for multi-participant / room-scoped agent runs (`ExecuteAgentParams.Audience`, `SupportsAudience`, `AudienceReaders`, `contextUser`) across search, Canon memory/graph retrieval, vector search, preloading, and approval-gated communication drafts:

### Verified Guarantees Enforced Today in `origin/next`

1. **Audience Hydration & Fail-Closed Run Scope (`AgentRunScopeAndAudienceHelper`, `AgentRunSetupHelper`, `AgentLoopBodyExecutor`):**  
   `ctx.Hooks.AudienceReadersFor(params)` resolves `ExecuteAgentParams.Audience` (`Mode: 'Caller' | 'Intersection' | 'ScopeCommonReach'`) and fails closed on resolution errors or unscoped `ScopeCommonReach` ([`AgentRunScopeAndAudienceHelper.ts:51-105`](../packages/AI/Agents/src/helpers/actions/AgentRunScopeAndAudienceHelper.ts#L51-L105)).
2. **Personal Instructions, Persona & Memory Isolation (`AgentPromptContextAndDiscoveryHelper`, `CanonContextFormatting`, `AgentContextInjector`, `AIEngine.FindSimilarAgentNotes`, `MemoryToolManager`):**
   - `IsPersonalInstanceAllowedForRun` ([`CanonContextFormatting.ts:757-777`](../packages/AI/Agents/src/canon/CanonContextFormatting.ts#L757-L777)) suppresses personal instructions and persona whenever `AudienceReaders` includes any user other than `OwnerUserID`.
   - `AgentContextInjector` (`lines 473, 561`) and `MemoryToolManager` (`line 188`) enforce `SharedOnly` (`entity.UserID == null` only) across both `FindSimilarAgentNotes` semantic vector search and in-memory cache paths — even the caller's own personal notes are excluded from shared-room output.
   - `CanonContextResolver` and `CanonD46GoverningPolicyHook` intersect graph/policy visibility across `AudienceReaders`.
3. **Preloaded Data, Memory Writes, Feedback & Realtime Refusals:**
   - `AgentRunInitializationHelper.PreloadAgentData` (`lines 48-56`) skips data preloading under `RunAudienceAddsReader(params)`.
   - `AgentTurnToolsAndFinishIfHelper.MemoryWriteSkip` (`line 273`), `AgentMessagingHelper.RaiseFeedbackRequest` (`line 898`), `AgentStoppedRunContinuationHelper` (`line 112`), and `AgentRealtimeHelper` (`line 146`) block autonomous memory writes, feedback interrupts, stopped-run continuation, and realtime voice sessions in multi-reader runs.
4. **Universal Scoped Search (`ScopedSearchAction`, [`scoped-search.action.ts:154,217-228`](../packages/Actions/CoreActions/src/custom/search/scoped-search.action.ts#L154)):** Enforces user + audience reader permissions via `ResolveEffectivePermission`, binds `AISkillID` to `Context.ActiveSkillIDs` and `PrimaryScopeRecordID` to `RunScope`, and strips pre-filter `SourceCounts`.
5. **Approval-Gated External Comms & Named-Person Requests:** [`AudienceNamedPersonAgentRequestService`](../packages/MJCoreEntitiesServer/src/custom/AudienceNamedPersonAgentRequestService.ts#L69-L160) and [`BaseUserScopedCommunicationAction`](../packages/Actions/CoreActions/src/custom/ai/user-scoped-communication.action.ts#L80-L120) pin personal mailbox operations to `ContextUser.Email`, reject `FORBIDDEN_CREDENTIAL_OVERRIDE_PARAM_NAMES`, and enforce `VerifyApprovedAgentRequest`.

### Enforced Core Invariant Needed for Multi-Reader Conversations & Shared Threads (Tracked Follow-Up)

Reviewing [`RunAIAgentResolver.RunAIAgentFromConversationDetail`](../packages/MJServer/src/resolvers/RunAIAgentResolver.ts#L1197-L1437) and [`.sensitive-entity-rls-filters.json`](../metadata/row-level-security-filters/.sensitive-entity-rls-filters.json#L51) shows that shared/multi-reader conversations in MJ Core already have explicit schema signals across four mechanisms (`ResourcePermission` grants on the Conversation or inherited `Project`, `AgentChannelParticipant` entries, `AnchorType != null` record-linked threads, and multi-participant rooms/meetings), **but today relying on host adapters to remember `ExecuteAgentParams.Audience` is a convention rather than an enforced server gate**.

**Recommended Enforced Guard & Acceptance Test (Follow-Up Security Slice):**
1. **Fail-Closed Multi-Reader Conversation Guard (`AgentRunner.RunAgentInConversation` / `AgentRunSetupHelper`):** Whenever a run is bound to a `conversationId` that is readable by more than `contextUser.ID` (active `ResourcePermission` grants beyond owner/self, `AgentChannelParticipant` count > 1 or non-self reader, shared `Project` inheritance, anchored thread, or host-declared room participants) and `params.Audience` is unset or `Mode === 'Caller'`, **refuse the run fail-closed** (never silently execute single-caller retrieval in a multi-reader thread).
2. **Multi-Reader Client/Guest Isolation Integration Test:** An internal employee prompts an agent inside a conversation thread shared with external/restricted readers -> verify `ExecuteAgentParams.Audience` intersection (or `ScopeCommonReach`) is enforced, and confirm that neither the employee's private memory notes, unshared RAG documents, nor unshared workspace records leak into the response or cited artifacts.
3. **Action Opt-In Audit (`SupportsAudience`):** Continue enforcing/testing that actions invoked in shared threads explicitly declare and honor `SupportsAudience`.
