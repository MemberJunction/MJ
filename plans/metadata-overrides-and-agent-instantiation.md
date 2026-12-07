# Upgrade-Safe Install-Wide Metadata Overrides & Role-Based Agent Instantiation (`CanInstantiate`)

> **Status:** Proposed Architecture & Implementation Plan (Software-Factory Ready)  
> **Target Release:** MemberJunction Core `v6.4+` (`next`)  
> **Scope:** MemberJunction Core (`@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/ai-engine-base`, `@memberjunction/ai-agents`, `@memberjunction/conversations-runtime`, `@memberjunction/actions-core`, `@memberjunction/metadata-sync`, `@memberjunction/cli`, `@memberjunction/server`, `@memberjunction/ng-base-forms`, `@memberjunction/ng-conversations`, `@memberjunction/ng-agents`, `@memberjunction/ng-explorer-dashboards`, `migrations/v6`, `migrations-pg/v6`, `metadata/`)  
> **Anchors in `origin/next`:** `plans/agent-instances-and-inheritance.md`, `plans/unified-permissions-architecture.md`, `packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts`, `packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts`, `packages/MetadataSync/src/services/PushService.ts`

---

## 1. Executive Summary & Problem Statement

Enterprise deployments and downstream Open App distributions built on MemberJunction share two coupled architectural needs that `origin/next` only partially solves today:

1. **Multi-Level Agent Template Hierarchies & Role-Gated Instantiation (`CanInstantiate`):**  
   MemberJunction already supports multi-hop `AIAgent.BaseAgentID` inheritance up to `MAX_AGENT_INHERITANCE_DEPTH = 5` (`packages/AI/CorePlus/src/agent-instantiation.ts`) and 2x2 RBAC on `MJ: AI Agent Permissions` (`CanView`, `CanRun`, `CanEdit`, `CanDelete`). However, downstream deployments frequently layer an **organization-level template tier** between a shipped core prototype and end-user personal instances:
   - **Level 1 (Core Root):** Shipped platform prototype (`BaseAgentID IS NULL`, e.g., *Core Chief of Staff Root*). Users must still hold `CanRun` on Level 1 because the **Ancestor `CanRun` Invariant** (`AIAgentPermissionHelper.ComputeEffectivePermissionsSync`) flows down all ancestors when executing a Level 3 personal instance.
   - **Level 2 (Enterprise Org Template):** Organization-tailored template (`BaseAgentID = L1.ID`, `InstantiationMode = 'Required'`) adding org-wide prompts, actions, guardrails, and sub-agents.
   - **Level 3 (User Instance):** User's personal derived agent (`BaseAgentID = L2.ID`, `InstantiationMode = 'None'`, `OwnerUserID = alice`).

   Today, two defects block this clean three-tier pattern:
   - **No separation between *running through an ancestor* (`CanRun`) and *spawning new instances from a template* (`CanInstantiate`):** `ManageMyAgentInstanceAction` (`packages/Actions/CoreActions/src/custom/ai/manage-my-agent-instance.action.ts:130`), `BaseAIEngine.GetInstantiableAgents` (`packages/AI/BaseAIEngine/src/BaseAIEngine.ts:3680`), and `ValidateAgentInheritanceAndSandbox` (`packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts:897-912`) only check `CanRun`. If an org grants `CanRun = 1` on Level 1 so Level 3 runs succeed, every user also retains permission to bypass Level 2 and instantiate directly off Level 1.
   - **Concrete 3-Level Bugs Uncovered in `origin/next`:** Inspection of `origin/next` reveals real bugs whenever Level 2 templates have `BaseAgentID != null`:
     1. *Template-owner auto-promotion & primary routing collision (CRITICAL):* `MJAIAgentEntityServer.Save` (`lines 2225-2236`) auto-promotes `this.IsPrimaryInstance = true` on create without checking `(this.InstantiationMode ?? 'None') === 'None'`. When an admin creates a Level 2 template (`OwnerUserID = admin`), SQL persists `IsPrimaryInstance = true` on the template itself! `BaseAIEngine.ResolvePrimaryUserAgentInstance` (`lines 3851-3870`), `AgentWakeTriggerService.resolvePrimaryUserAgentForTarget` DB fallback (`line 1207`), and `DefaultAgentResolver.findUserPrimaryInstance` (`lines 380-387`) do not filter `(InstantiationMode ?? 'None') === 'None'`, causing the template author (and potentially multi-hop callers) to resolve directly to the shared Level 2 template instead of a personal Level 3 instance.
     2. *Onboarding & picker `BaseAgentID == null` assumptions:* `BaseAIEngine.GetUserDerivedAgents` (`lines 3701-3732`) returns Level 2 templates inside personal derived lists; `MyAgentsSectionComponent.rebuildDisplayList` (`lines 212-262`) only marks `GetRootAgent` (Level 1) as covered and never suppresses a Level 2 `Required` template after Level 3 onboarding; `SelectableAgentsForGovernance` & `PartitionAgentRoster` (`chief-of-staff-agent-context.ts:249-366`) assume templates are `!isDerived` and place admin-owned Level 2 templates under `MyAgents`; `BaseChiefOfStaffPage.OpenCreateInstanceModal` (`line 446`) hardcodes fallback to `!a.BaseAgentID`; `ConversationAgentPickerComponent` (`lines 370-376`) buckets every non-null `BaseAgentID` agent into `MyEligibleAgents` regardless of `InstantiationMode` or ownership; and `SendInterAgentRequestAction` (`line 466, 510`), `AgentChannel` (`agent-channel.action.ts:477`), and `ListAvailableRhythmsAction` (`chief-of-staff-rhythms-suggestions.action.ts:95`) skip primary-instance resolution whenever `BaseAgentID != null`.

2. **Upgrade-Safe Install-Wide Metadata Overrides (`MJ: Metadata Overrides`):**  
   Downstream deployments routinely tune shipped MJ metadata (for example, adjusting a shipped agent's `InstantiationMode`, changing an `ApplicationSetting`, customizing an `AIAgentPrompt` temperature or model priority, or updating `EntityField.DisplayName` / `DefaultInView`). Today:
   - Running `mj sync push` or `mj migrate` during an upgrade **overwrites** customized columns back to upstream JSON/SQL values, leaving custom installs either silently broken or forced to freeze upgrades.
   - Re-applying overrides manually after `mj sync push` introduces an unacceptable **live leak window** during which upgraded stock settings take effect before overrides are restored, and generates noisy `RecordChange` churn on every push.

This plan introduces both capabilities cleanly in generic MemberJunction Core with zero downstream-specific product coupling.

---

## 2. Design Decision Matrix (Approaches Considered & Trade-Offs)

### 2.1 Materialized DB Overrides vs. In-Memory Runtime Overlays

| Dimension | Option A: In-Memory Runtime Overlay Only | Option B: Materialized Effective DB Values + `MJ: Metadata Overrides` Registry (**Chosen**) |
|---|---|---|
| **Query & View Semantics (`RunView`, SQL views, GraphQL, REST)** | Every `RunView`, custom SQL query, GraphQL resolver, and `sp*` sproc either ignores overrides or must join/merge an overlay map dynamically. | Zero read-path divergence. Effective values live directly on target tables (`AIAgent`, `EntityField`, `ApplicationSetting`, etc.). SQL views, `RunView`, CodeGen, APIs, and `BaseEngine`s see identical data. |
| **Multi-Replica & Browser Cache Consistency** | Requires every engine (`AIEngine`, `ApplicationSettingEngine`, `InstanceConfigEngine`, `SearchEngineBase`, `Metadata`, Explorer browser cache) to implement custom merge hooks. | Applying overrides via `BaseEntity.Save()` triggers standard `BaseEntityEvent` -> `LocalCacheManager` -> Redis `WireEntityInvalidationFanOut` -> peer `BaseEngine` refresh & `X-MJ-Cache-Seq` client invalidation automatically. |
| **Upgrade Conflict Visibility** | Diffs must be computed dynamically against upstream files not present in production DBs. | `StoredCoreValue` captures the last known upstream baseline in DB; upgrades detect `incomingCore != StoredCoreValue` automatically, flag `Status = 'CoreChanged'`, preserve `OverrideValue`, and alert admins. |
| **Audit & Compliance (`RecordChanges`)** | Hard to reconstruct what effective value a run saw at timestamp *T*. | Every effective mutation on target records goes through `BaseEntity.Save()` (`RecordChanges`), and every override edit has its own `RecordChanges` history. |

### 2.2 Why `CanInstantiate` Is Still Required Alongside `MJ: Metadata Overrides`

`MJ: Metadata Overrides` solves **install-wide** configuration drift (e.g., setting `InstantiationMode = 'None'` or adjusting `Temperature` across an installation). It does **not** express **per-role or per-user authorization**:
- An enterprise needs **Admins** to create or customize Level 2 org templates from Level 1 core roots while preventing **standard users (`UI`)** from spawning personal Level 3 instances directly off Level 1 (forcing onboarding through Level 2).
- Simultaneously, standard users **must retain `CanRun = 1` on Level 1** so the Ancestor `CanRun` Invariant permits them to execute their Level 3 instances.
- Per-role / per-user capability gates belong strictly on `MJ: AI Agent Permissions`, evaluated identically in DB validation (`MJAIAgentEntityServer`), runtime helpers (`AIAgentPermissionHelper`), and onboarding UIs.

### 2.3 Why `MJ: Metadata Overrides` MUST Stay Strictly Install-Wide

`MJ: Metadata Overrides` MUST NEVER add `RoleID` or `UserID` scoping:
1. Materializing a value into a single database row (`__mj.AIAgent.Description`, `__mj.EntityField.DisplayName`, `__mj.ApplicationSetting.Value`) has **one** install-wide effective value. Per-role or per-user overrides on shared rows cannot be materialized without breaking foreign keys, unique constraints, and process-shared `BaseEngine` caches (`TrustServerCacheCompletely = true`, single copy per process).
2. MemberJunction already provides dedicated, purpose-built subsystems for user- and role-scoped variation:
   - **Field-level read/edit rules by role:** `MJ: Entity Field Permissions`
   - **Row visibility by user/role:** `MJ: Row Level Security Filters`
   - **Agent permissions & personal instructions:** `MJ: AI Agent Permissions`, `MJ: AI Agent User Policies`, and derived `AIAgent` instances
   - **Per-user/role form layouts:** `MJ: Entity Form Overrides` (`Scope` = `Global | Role | User`, see `FormScopeGuard.ts`)
   - **Per-user preferences:** `MJ: User Settings` via `UserInfoEngine`

### 2.4 Dual-Hook Zero-Churn Apply vs. Post-Push Re-Apply

| Aspect | Post-Push Re-Apply Script Only | Dual-Hook: Override-Aware `SyncEngine` + Post-Migrate/Startup Applier (**Chosen**) |
|---|---|---|
| **Live Leak Window During Upgrade** | `mj sync push` temporarily overwrites overridden column with upstream JSON until re-apply finishes. In-flight requests/wakes during push observe core defaults. | **0 ms leak window.** `PushService` skips overwriting overridden columns whenever `Status IN ('Active', 'CoreChanged')`. |
| **Audit Log & `MSQ7` Idempotency** | Every `mj sync push` emits two useless `RecordChange` writes (Core overwrite -> Override restore), breaking idempotency checks like `MSQ7`. | Zero DB writes and zero `RecordChange` entries on idempotent pushes; `entity.Dirty` remains `false`. |
| **SQL Migration Coverage** | Covered if post-migrate runs script, still suffers leak window between `mj migrate` and script. | Hook B runs at end of `mj migrate` **and** inside `MJServer.Serve()` **before** `ScheduledJobsService` starts and `startup.MarkReady()` clears the 503 gate. |

---

## 3. Pillar 1 — Role-Based Agent Instantiation (`CanInstantiate`) & Multi-Level Template Onboarding

### 3.1 Architecture Overview (3-Level Template Hierarchy & Permission Flow)

```mermaid
flowchart TD
    L1["L1 Core Root Agent<br/>BaseAgentID = NULL<br/>InstantiationMode = 'Optional' or 'Required'<br/>ACL: Admins=Edit/Instantiate, Users=View+Run, CanInstantiate=0"]
    L2["L2 Org Template Agent<br/>BaseAgentID = L1.ID<br/>InstantiationMode = 'Required'<br/>OwnerUserID = Admin (IsPrimaryInstance = false!)<br/>ACL: Org Role=View+Run+Instantiate"]
    L3["L3 User Personal Instance<br/>BaseAgentID = L2.ID<br/>InstantiationMode = 'None'<br/>OwnerUserID = Alice (IsPrimaryInstance = true)<br/>ACL: 0 rows (Private to Alice)"]

    L1 -->|"Admin creates L2<br/>(isAdmin or CanRun+CanInstantiate on L1)"| L2
    L2 -->|"Alice onboards L3<br/>Direct parent L2 has CanRun=1 AND CanInstantiate=1<br/>Ancestor chain L2->L1 has CanRun=1"| L3

    L1 -.->|"Blocked for Alice<br/>L1 CanInstantiate = 0"| X["Instantiate Directly from L1 Denied"]
    L3 -->|"Runtime Execution & Wakes<br/>Ancestor CanRun verified: L3->L2->L1<br/>Config/Prompts/Skills inherited L1->L2->L3"| RT["AgentRunner / Wake / DefaultResolver<br/>Resolves Alice's L3 Primary Instance"]
```

### 3.2 Schema Changes & Backwards-Compatible Migration

#### Database DDL (`AIAgentPermission`)
Add `CanInstantiate` to `__mj.AIAgentPermission`:

- **SQL Server (`migrations/v6/`):**
  - `ALTER TABLE [${flyway:defaultSchema}].[AIAgentPermission] ADD [CanInstantiate] BIT NOT NULL CONSTRAINT [DF_AIAgentPermission_CanInstantiate] DEFAULT ((0));`
  - Extended property `MS_Description`: documents that `CanInstantiate` grants permission to spawn derived child instances (`BaseAgentID = AgentID`) when the agent's `InstantiationMode` permits instantiation (`Required` or `Optional`).
  - **Backwards-compatible backfill (runs in the same migration):**
    ```sql
    UPDATE [${flyway:defaultSchema}].[AIAgentPermission]
    SET [CanInstantiate] = [CanRun];
    ```
    Preserves exact pre-upgrade behavior for every existing deployment: any existing role/user that already had `CanRun = 1` continues to be able to instantiate until an administrator explicitly disables `CanInstantiate` on a specific root/template. New `AIAgentPermission` rows inserted after migration default `CanInstantiate` to `0` (`false`) unless explicitly granted.
- **PostgreSQL (`migrations-pg/v6/`):**
  - Generated and verified via `pg-migrate-v2` (`mj migrate convert --split --bake-codegen` + clean PostgreSQL apply & parity check), adding `"CanInstantiate" BOOLEAN NOT NULL DEFAULT FALSE` and executing the matching `UPDATE __mj."AIAgentPermission" SET "CanInstantiate" = "CanRun";`.
- **RLS Filter (`metadata/row-level-security-filters/.agent-instance-rls-filters.json`):**
  - Update `UserAccessibleAIAgents` SQL Server + PostgreSQL `PlatformVariants.FilterText` to include `[ap].[CanInstantiate] = 1` / `ap."CanInstantiate" = TRUE` in the explicit-grant `EXISTS` clause so granting `CanInstantiate` without explicitly toggling `CanView` never gets hidden at the SQL RLS layer (defense-in-depth alongside UI implication).

### 3.3 Exact Enforcement Rules (`AIAgentPermissionHelper`, `AIAccessHelpers`, `MJAIAgentEntityServer`, `PermissionEngine`)

#### Effective Permission Semantics (`EffectiveDirectAIPermissions` & `EffectiveAgentPermissions`)
Update `packages/MJCoreEntities/src/graph/policies/AIAccessHelpers.ts` (`ComputeDirectAIAgentPermissions`, `aggregateHierarchyPermissions`, `FilterViewableAIAgentIds` field select list) and `packages/AI/BaseAIEngine/src/AIAgentPermissionHelper.ts`:

1. **Add `canInstantiate: boolean`** to `EffectiveDirectAIPermissions` and `EffectiveAgentPermissions`.
2. **Hierarchy & Capability Aggregation for a single row (`aggregateHierarchyPermissions`):**
   - `canDelete = hasDelete`
   - `canEdit = hasDelete || hasEdit`
   - `canRun = hasDelete || hasEdit || hasRun`
   - `canView = hasDelete || hasEdit || hasRun || hasView || hasInstantiate` *(so explicit `CanInstantiate` never hides the agent in view lists)*
   - `canInstantiate = hasDelete || hasEdit || hasInstantiate` *(Owners, editors, and deletors can always instantiate; users with only `CanRun` get `canInstantiate = true` ONLY if a matching ACL row grants `CanInstantiate = 1`, and existing rows receive `CanInstantiate = CanRun` during migration backfill)*
3. **Zero-ACL Matrix Rules (`ComputeDirectAIAgentPermissions`):**
   - **Root agent (`BaseAgentID == null`) + 0 ACL rows (public root):**  
     `isOwner`: `{ canView: true, canRun: true, canEdit: true, canDelete: true, canInstantiate: true, isOwner: true }`  
     non-owner: `{ canView: true, canRun: true, canEdit: false, canDelete: false, canInstantiate: true, isOwner: false }`
   - **Derived agent (`BaseAgentID != null`) + 0 ACL rows (private instance / unshared L2 draft):**  
     `isOwner`: `{ canView: true, canRun: true, canEdit: true, canDelete: true, canInstantiate: true, isOwner: true }`  
     non-owner: all `false`
   - **Any agent + >=1 ACL rows (RBAC-scoped):**  
     `isOwner`: all `true`; non-owner: aggregated via `aggregateHierarchyPermissions`.
4. **Multi-Level Ancestor Rule (`ComputeEffectivePermissionsSync`):**
   - **`canRun` flows down ALL ancestors** along `BaseAgentID` up to `MAX_INHERITANCE_DEPTH = 5` (already implemented at `AIAgentPermissionHelper.ts:77-109` — must remain untouched so running L3 continues to require `CanRun` on L3 → L2 → L1).
   - **`canInstantiate` is evaluated ONLY on the direct `baseAgent` being instantiated from, gated by `direct.canRun && direct.canInstantiate`:**
     - Setting `direct.canInstantiate = direct.canInstantiate && direct.canRun` inside `ComputeEffectivePermissionsSync` guarantees fail-closed semantics: a user can **never** instantiate a parent template whose ancestor chain denies them `CanRun`, **and** disabling `CanInstantiate` on L1 does **not** block instantiating L3 from L2!
5. **Unified Permission Provider (`packages/MJCoreEntities/src/custom/PermissionProviders/AIAgentPermissionProvider.ts`):**
   - Inspect `PermissionAction` in `@memberjunction/core` and `metadata/permission-domains/.permission-domains.json` (`MJAIAgentPermissionProvider`). Either extend `SupportedActions` with `'Instantiate'` (if `PermissionAction` includes domain capability extensions) OR expose `CanInstantiate` in `AIAgentPermissionHelper.HasPermission(agentId, user, 'view' | 'run' | 'edit' | 'delete' | 'instantiate')` and `GetAccessibleAgents(..., 'instantiate')` while `AIAgentPermissionProvider` maps `CanInstantiate` cleanly in Sharing Center readouts (see **Section 6 Open Decisions**).
6. **Server-Side Save Enforcement (`ValidateAgentInheritanceAndSandbox` in `MJAIAgentEntityServer.server.ts:895-913` & `loadGuardMetadataBatch` field list):**
   - Add `'CanInstantiate'` to `PERMISSION_GUARD_FIELDS` in `loadGuardMetadataBatch()` ([`MJAIAgentEntityServer.server.ts:3197-3199`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3197-L3199)) as well as `readAclRowsInBatches` ([`AIAccessHelpers.ts:275`](../packages/MJCoreEntities/src/graph/policies/AIAccessHelpers.ts#L275)) and `AIAgentPermissionProvider` ([`AIAgentPermissionProvider.ts:100,134,162`](../packages/MJCoreEntities/src/custom/PermissionProviders/AIAgentPermissionProvider.ts#L100)) so fail-closed explicit-`Fields` projections never drop `CanInstantiate`.
   - In `ValidateAgentInheritanceAndSandbox` (`!isAdmin && User` branch at `line 896`), enforce:
     - `basePerms.canRun` on `baseAgent` (existing error on `'BaseAgentID'`)
     - **AND** when `!Target.IsSaved || Target.DirtyFields?.has('BaseAgentID')`: enforce `basePerms.canInstantiate` on `baseAgent` (returning `ValidationErrorInfo('BaseAgentID', "You do not have permission to create an instance from base agent '...'.", ...)`).
     - Note: Admins (`Owner` or admin roles checked by `isAdmin`) continue to bypass `!isAdmin` checks so org administrators can author Level 2 templates under Level 1 even when `L1` restricts `CanInstantiate` for regular users!
   - Also validate **server-side**: an agent with `InstantiationMode === 'Required' || InstantiationMode === 'Optional'` CANNOT have `IsPrimaryInstance === true` (templates are never personal primary instances). Reject or clear `IsPrimaryInstance` cleanly on save.

### 3.4 Multi-Level Template Routing, Onboarding & Picker Fixes (All Verified Code Gaps)

Every file below was verified in `origin/next` and must be updated together so 3-level (`L1 Core Root -> L2 Org Template -> L3 User Instance`) and deeper chains (`<= 5` hops) work end-to-end:

| Layer | Exact Location in `origin/next` | Verified Bug / Assumption | Required Fix |
|---|---|---|---|
| **ORM Save / Primary Auto-Promotion** | [MJAIAgentEntityServer.server.ts](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L2225-L2236) & [`findActiveSiblingsForOwnerAndRoot` / `clearOtherPrimaryInstances`](../packages/MJCoreEntitiesServer/src/custom/MJAIAgentEntityServer.server.ts#L3117-L3164) | On create, `IsPrimaryInstance` auto-sets `true` for ANY derived agent with `existingSiblings.length === 0`, even when `InstantiationMode` is `'Required'` or `'Optional'`. Thus an admin creating L2 gets `L2.IsPrimaryInstance = true` and counts as their own sibling! | Guard auto-promotion with `(this.InstantiationMode ?? 'None') === 'None'`. Filter `(a.InstantiationMode ?? 'None') === 'None'` inside `findActiveSiblingsForOwnerAndRoot` and `clearOtherPrimaryInstances`. Never allow `IsPrimaryInstance = true` when `(this.InstantiationMode ?? 'None') !== 'None'`. |
| **AIEngine Cache Resolution** | [`BaseAIEngine.GetInstantiableAgents`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3680-L3692), [`GetUserDerivedAgents`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3701-L3743), [`ResolvePrimaryUserAgentInstance`](../packages/AI/BaseAIEngine/src/BaseAIEngine.ts#L3838-L3870) | 1. `GetInstantiableAgents` only checks `canUserRunAgentSync`.<br/>2. `GetUserDerivedAgents` returns L2 templates (`InstantiationMode !== 'None'`) as personal derived agents and only checks `a.BaseAgentID` or `GetRootAgent` (skipping middle hops at depth 4+).<br/>3. `ResolvePrimaryUserAgentInstance` fails to exclude `InstantiationMode !== 'None'`, routing the L2 author back to L2, and only checks `BaseAgentID` or `GetRootAgent`. | 1. Add `CanUserInstantiateAgentSync` (`canRun && canInstantiate`) and use it in `GetInstantiableAgents`.<br/>2. In `GetUserDerivedAgents`, exclude instantiable templates (`(a.InstantiationMode ?? 'None') === 'None'`) by default (optional `{ includeTemplates?: boolean }`), and match ANY ancestor in `GetAgentInheritanceChain(a.ID)` against `rootOrBaseAgentId`.<br/>3. In `ResolvePrimaryUserAgentInstance`, require `(a.InstantiationMode ?? 'None') === 'None'` and match ANY ancestor in `GetAgentInheritanceChain(a.ID)` against `targetRootId`. |
| **Wake Trigger Routing (Cache + DB Fallback)** | [`AgentWakeTriggerService.resolvePrimaryUserAgentForTarget`](../packages/AI/Agents/src/AgentWakeTriggerService.ts#L1179-L1226) | Fast path delegates to `ResolvePrimaryUserAgentInstance` (which hits the bug above). Cold-cache SQL fallback at line 1207 runs `ExtraFilter: OwnerUserID='...' AND Status='Active' AND BaseAgentID IS NOT NULL AND (RootBaseAgentID='...' OR BaseAgentID='...')` with NO `InstantiationMode` filter and fails at depth 4+ intermediate templates (`L2` != `RootBaseAgentID` and != direct `BaseAgentID`). | Warm `AIEngine.Instance.Config(false, contextUser)` or add `AND (InstantiationMode IS NULL OR InstantiationMode = 'None')` to the DB fallback query; when `RootBaseAgentID != safeRoot` and `BaseAgentID != safeRoot`, walk candidate chains up to depth 5 cleanly before returning. |
| **Default Chat Agent Resolver** | [`DefaultAgentResolver.findUserPrimaryInstance` & `getUserDerivedAgentsForTemplate`](../packages/ConversationsRuntime/src/default-agent/DefaultAgentResolver.ts#L366-L412) | Calls `GetUserDerivedAgents` or falls back to scanning `!a.BaseAgentID` / `GetRootAgent` without checking `(a.InstantiationMode ?? 'None') === 'None'` or multi-hop intermediate ancestors. | Require `(a.InstantiationMode ?? 'None') === 'None'` and check full `GetAgentInheritanceChain` when resolving `templateAgent.ID`. |
| **Core Actions (Inter-Agent / Channel / Rhythms / Manage Instance)** | [`SendInterAgentRequestAction.resolveRecipientAgent`](../packages/Actions/CoreActions/src/custom/ai/send-inter-agent-request.action.ts#L465-L516), [`agent-channel.action.ts`](../packages/Actions/CoreActions/src/custom/ai/agent-channel.action.ts#L476-L487), [`chief-of-staff-rhythms-suggestions.action.ts`](../packages/Actions/CoreActions/src/custom/ai/chief-of-staff-rhythms-suggestions.action.ts#L93-L101), [`ManageMyAgentInstanceAction`](../packages/Actions/CoreActions/src/custom/ai/manage-my-agent-instance.action.ts#L130-L137,L606-L639) | 1. All three routing actions check `!candidate.BaseAgentID` before resolving primary user instance — L2 templates are treated as leaf instances instead of redirecting to the user's L3.<br/>2. `SendInterAgentRequestAction` line 509 & `ManageMyAgentInstanceAction` line 610 prefer `!a.BaseAgentID` unconditionally even if L2 is the active instantiable template or L1 has `CanInstantiate = 0`.<br/>3. `ManageMyAgentInstanceAction` line 629 jumps straight to `GetRootAgent` instead of nearest instantiable `BaseAgentID` ancestor, and line 130 only checks `CanUserRunAgent`. | 1. Redirect any agent where `!agent.BaseAgentID || (agent.InstantiationMode ?? 'None') !== 'None'` via `ResolvePrimaryUserAgentInstance`.<br/>2. Check `CanUserInstantiateAgent` (`canRun && canInstantiate`) in `ManageMyAgentInstanceAction.handleCreate`.<br/>3. In `resolveBaseAgentForCreate`, prefer active instantiable templates the user can instantiate (most specific template first when name matches multiple levels; walk `executing` agent's `BaseAgentID` chain upward to the nearest instantiable ancestor before `GetRootAgent`). |
| **My Agents Sidebar Onboarding** | [`MyAgentsSectionComponent.rebuildDisplayList`](../packages/Angular/Generic/conversations/src/lib/components/sidebar/my-agents-section.component.ts#L204-L263) | 1. `rootsWithInstance` only adds `root.ID` (L1), so L2 `Required` templates stay in `UnonboardedRequiredTemplates` forever after L3 creation.<br/>2. `derived` currently includes L2 templates if owned/viewable. | Collect **every ancestor ID** along `engine.GetAgentInheritanceChain(agent.ID)` into `coveredTemplateIds`. Also filter `UnonboardedRequiredTemplates` to templates the user can actually instantiate (`GetInstantiableAgents` already gates `canInstantiate`), suppressing any ancestor template covered by `coveredTemplateIds` or superseded by a descendant instantiable template the user holds `CanInstantiate` on. |
| **Chief of Staff App Context & Onboarding CTA** | [`chief-of-staff-agent-context.ts`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-agent-context.ts#L249-L366), [`chief-of-staff-page-base.ts`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-page-base.ts#L442-L455) | 1. `PartitionAgentRoster` checks `IsDerivedInstance && IsOwnedByCurrentUser` without excluding `InstantiationMode !== 'None'`, misclassifying admin's L2 template as a personal instance.<br/>2. `SelectableAgentsForGovernance` restricts `suppressRequiredTemplate` and `isCosTemplate` to `!isDerived` and only populates `rootsWithActiveDerived` with L1 root IDs.<br/>3. `OpenCreateInstanceModal` falls back to `!a.BaseAgentID && a.Name === 'chief of staff'`, pointing users to an un-instantiable L1 root. | 1. Add `InstantiationMode` to `SelectableGovernanceAgent` / `PartitionAgentRoster` so `MyAgents` excludes templates (`(InstantiationMode ?? 'None') === 'None'`).<br/>2. Walk all ancestors for `ancestorsWithActiveDerived` and remove `!isDerived` from `suppressRequiredTemplate` + `isCosTemplate` checks.<br/>3. `OpenCreateInstanceModal` selects the highest-priority instantiable CoS template from `GetInstantiableAgents(user)` (preferring L2 org template descending from CoS over L1 root). |
| **Chat Conversation Agent Picker** | [`ConversationAgentPickerComponent`](../packages/Angular/Generic/conversations/src/lib/components/conversation/conversation-agent-picker.component.ts#L370-L403) | `MyEligibleAgents` filters `Boolean(a.BaseAgentID)` blindly; `CatalogEligibleAgents` filters `!a.BaseAgentID`. Shared derived agents (`BaseAgentID != null`, owned by admin/peer, or L2 `Optional` templates) incorrectly render under "My Agents". `BaseAgentNameFor` only looks 1 hop up. | Gate `MyEligibleAgents` on `Boolean(a.BaseAgentID) && (a.InstantiationMode ?? 'None') === 'None' && UUIDsEqual(a.OwnerUserID, currentUserId)`, moving shared derived agents and `Optional` L2 templates into `CatalogEligibleAgents` (or a Shared section). Optionally show root-to-parent breadcrumb in `BaseAgentNameFor`. |
| **Agent Permissions UI** | [`AgentPermissionsPanelComponent`](../packages/Angular/Generic/agents/src/lib/components/agent-permissions-panel.component.ts#L60-L71), `agent-permissions.service.ts`, [`ChiefOfStaffGovernanceComponent`](../packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-governance.component.ts#L717-L746) | UI only binds `CanView`, `CanRun`, `CanEdit`, `CanDelete`. | Add `FormCanInstantiate` column/toggle (auto-enabling `CanView` + `CanRun` when checked; disabled/implied-true when `CanEdit` or `CanDelete` is checked). |
| **Sub-Agent Payload Config Check** | [`AgentSubAgentExecutionHelper.ComputeUpstreamDownstreamPaths`](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L497-L508) | Parses `Configuration` JSON only when `!subAgentEntity.BaseAgentID`. Verify whether derived sub-agents setting custom `payload` JSON also need validation or rely solely on `SafeResolveEffectiveAgentProperties`. | Audit & ensure derived template sub-agents resolve cascaded payload paths cleanly across 3+ levels without silently ignoring invalid JSON when overridden on L2. |

### 3.5 Complete 3-Level Verification Matrix

Every scenario below MUST be verified in automated Vitest / integration tests (`L1 Core Root -> L2 Org Template -> L3 User Instance`):

| Scenario | Setup | Expected Outcome |
|---|---|---|
| **1. Direct L1 Instantiate Denial** | Alice has `L1`: `CanView=1, CanRun=1, CanInstantiate=0`; `L2`: `CanView=1, CanRun=1, CanInstantiate=1`. | `GetInstantiableAgents(alice)` returns `[L2]` (NOT `L1`). Attempting `ManageMyAgentInstanceAction` (`BaseAgentID = L1.ID`) or `MJAIAgentEntity.Save` fails validation with `PERMISSION_DENIED`. |
| **2. L2 -> L3 Onboarding & Run Success** | Same ACLs as #1. Alice instantiates `L3` (`BaseAgentID = L2.ID`). | Save succeeds; `RootBaseAgentID = L1.ID`, `IsPrimaryInstance = true`. `CanUserRunAgent(L3)` walks `L3 -> L2 -> L1` (`CanRun` true everywhere) and succeeds. |
| **3. Admin Revokes `CanRun` on L1** | Same setup, later org removes Alice's `CanRun` on `L1`. | `AIAgentPermissionHelper.ComputeEffectivePermissionsSync` fails closed on `L3`: `canRun = false`, `canInstantiate = false`. Execution & `L2` re-instantiation are both denied. |
| **4. Template-Owner Routing Isolation** | Admin Bob creates `L2` (`OwnerUserID = bob`, `InstantiationMode = 'Required'`). Bob initially has **no** L3 instance; later Bob creates `L3_Bob` (`BaseAgentID = L2`). | Upon saving `L2`, `L2.IsPrimaryInstance` stays `false` (never auto-promoted!). When Bob has no `L3`, `ResolvePrimaryUserAgentInstance(L2, bob)` returns `undefined` (never returns `L2`!). After creating `L3_Bob`, routing resolves `L3_Bob` and `clearOtherPrimaryInstances` never modifies `L2`. |
| **5. Addressing L1 vs L2 in Wakes / Inbound Email / Routines / Inter-Agent / Channels** | Alice owns `L3` under `L2` under `L1`. Target specified as either `L1.ID` or `L2.ID` across `AgentWakeTriggerService`, `InboundCommsWakeRouter`, `UserRoutineDispatcherDriver`, `SendInterAgentRequestAction`, `AgentChannel`, `DefaultAgentResolver`. | All 6 paths deterministically resolve `L3` (both hot cache and cold DB fallback), while explicit addressing of a leaf instance `L3_Secondary` (`InstantiationMode = 'None'`) stays pinned to `L3_Secondary`. |
| **6. Multi-Level UI Onboarding & Suppression** | Alice sees `L2` (`InstantiationMode = 'Required'`) before onboarding, then creates `L3`. | Before onboarding: `"My Agents"` sidebar & CoS app offer `L2` (NOT `L1`). After onboarding: `L3` appears under `"My Agents"`; **both** `L1` and `L2` disappear from `UnonboardedRequiredTemplates` and CoS roster. Admin's owned `L2` appears under Shared/Catalog, not `"My Agents"`. |

---

## 4. Pillar 2 — Upgrade-Safe Install-Wide Metadata Overrides (`MJ: Metadata Overrides`)

### 4.1 Precedents in `origin/next` & Architectural Positioning

Inspection of `origin/next` confirms one existing override mechanism and no conflicting tour/generic override entity:
- **`MJ: Entity Form Overrides`** (`EntityFormOverride`, server subclass [`MJEntityFormOverrideEntityServer`](../packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts), guard `FormScopeGuard.ts`): scopes entire custom Angular/component form replacements per `Global | Role | User` (`Manage Form Defaults` authorization). It applies only to form layout rendering, not arbitrary metadata entity column customization.
- *(Note: No separate Guided Tour override entity exists in `metadata/` or `migrations/` in `origin/next`.)*

`MJ: Metadata Overrides` provides the missing **install-wide, column-granular, upgrade-safe override registry** for all non-security metadata entities.

```mermaid
flowchart LR
    subgraph CLI_Upgrade["Upgrade / Sync Path (Hook A & Hook B)"]
        JSON["Upstream metadata JSON<br/>(mj sync push)"]
        SQLM["Versioned SQL Migration<br/>(mj migrate)"]
        LOCK["DB Distributed Lock<br/>SQL Server: sp_getapplock<br/>PG: pg_advisory_xact_lock / pg_advisory_lock"]
        PUSH["Override-Aware PushService<br/>(SyncEngine)"]
        APPLIER["MetadataOverrideApplierService"]
    end

    subgraph DB["Core & Override Storage"]
        OVR[("__mj.MetadataOverride<br/>EntityID, RecordID, FieldName<br/>OverrideValue, StoredCoreValue, Status")]
        TARGET[("Target Core Tables<br/>AIAgent, EntityField,<br/>ApplicationSetting, etc.")]
        RCHG[("__mj.RecordChange<br/>Full Audit Trail")]
    end

    subgraph Fleet["MJAPI Fleet Startup & Runtime"]
        GATE["MJServer StartupGate (HTTP 503)<br/>& BeginServerWakeStartupGuard"]
        GUARD["MJMetadataOverrideEntityServer<br/>Hardcoded Security Denylist<br/>Validate / Save(ReplayOnly) / Delete"]
        CACHE["BaseEntityEvent -> LocalCacheManager<br/>-> Redis EntityInvalidation Fan-Out<br/>-> BaseEngines + X-MJ-Cache-Seq"]
        READY["Start Schedulers + markReady() (HTTP 200)"]
    end

    JSON --> PUSH
    OVR -->|"Load Active / CoreChanged map"| PUSH
    PUSH -->|"Core == StoredCoreValue:<br/>Skip Set() -> 0ms overwrite, 0 churn"| TARGET
    PUSH -->|"Core != StoredCoreValue:<br/>Update StoredCoreValue, Status='CoreChanged'<br/>Keep OverrideValue in DB + Alert Admin"| OVR

    SQLM --> LOCK --> APPLIER
    GATE --> LOCK
    OVR --> APPLIER
    APPLIER -->|"Apply via BaseEntity.Save()<br/>(RunAsMetadataPush + SystemUser)"| TARGET
    TARGET --> RCHG
    TARGET --> CACHE --> READY

    ADMIN["Admin UI / Form Field Badge"] --> GUARD --> OVR
```

### 4.2 Entity Schema & Migration Design (`__mj.MetadataOverride`)

#### Table Schema (`migrations/v6/` + `migrations-pg/v6/`)

| Column | SQL Server Type | Nullable | Constraints / Purpose |
|---|---|---|---|
| `ID` | `UNIQUEIDENTIFIER` | `NOT NULL` | `PRIMARY KEY DEFAULT NEWSEQUENTIALID()` |
| `EntityID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.Entity(ID)`. **Nullable intentionally** so if an entity is retired via `spDeleteEntityWithCoreDependencies`, the override row survives with `EntityID = NULL`, `Status = 'Orphaned'` for admin triage rather than silently vanishing. |
| `EntityName` | `NVARCHAR(255)` | `NOT NULL` | Human-readable entity name automatically kept in sync by `MJMetadataOverrideEntityServer.Save()`. Preserves triage context if `EntityID` becomes `NULL` on entity retirement. |
| `RecordID` | `NVARCHAR(450)` | `NOT NULL` | Canonical primary key encoded with [`CompositeKey.ToRecordID()`](../packages/MJCore/src/generic/compositeKey.ts#L576-L652) (`ID\|uuid` for single PK, `Field1\|Val1\|\|Field2\|Val2` for composite PKs — matching `RecordChange.RecordID`). |
| `FieldName` | `NVARCHAR(255)` | `NOT NULL` | Target `EntityField.Name` (case-insensitive matched, canonicalized to exact metadata `EntityField.Name` on save). |
| `OverrideValue` | `NVARCHAR(MAX)` | `NULL` | Serialized effective override value (`NULL` represents an explicit SQL `NULL` override on a nullable target column; objects/JSON stored as canonical JSON strings; typed scalars serialized via shared canonical codec). |
| `StoredCoreValue` | `NVARCHAR(MAX)` | `NULL` | Last known upstream/core value captured when override was created, baseline-accepted, or detected during upgrade (`NULL` represents SQL `NULL`). |
| `Status` | `NVARCHAR(20)` | `NOT NULL` | `DEFAULT 'Active'` with `CHECK (Status IN ('Active', 'CoreChanged', 'Orphaned', 'Disabled'))` (paired with `EntityFieldValue` entries so CodeGen generates a strict union `MJMetadataOverrideEntity['Status']`). |
| `Reason` | `NVARCHAR(1000)` | `NULL` | Admin justification displayed in form tooltips, override dashboard, and upgrade diff reviews. |
| `CreatedByUserID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.[User](ID)` — stamped server-side from `ContextCurrentUser.ID` on create. |
| `UpdatedByUserID` | `UNIQUEIDENTIFIER` | `NULL` | `FOREIGN KEY REFERENCES __mj.[User](ID)` — stamped server-side from `ContextCurrentUser.ID` on every create/update. |
| `LastAppliedAt` | `DATETIMEOFFSET` | `NULL` | Timestamp when `OverrideValue` was last verified/applied to the target record. |
| `LastCoreChangeDetectedAt` | `DATETIMEOFFSET` | `NULL` | Timestamp when an upgrade (`SyncEngine` or `MetadataOverrideApplierService`) first detected `incomingCore != StoredCoreValue`. |
| `LastCoreChangeNotifiedAt` | `DATETIMEOFFSET` | `NULL` | Deduplication timestamp preventing repeated notifications for the same core drift. |
| `__mj_CreatedAt` / `__mj_UpdatedAt` | `DATETIMEOFFSET` | `NOT NULL` | Standard MJ system columns owned by CodeGen (`migrations/CLAUDE.md` — never manually create `__mj_*` triggers or SPs). |

#### Indexes & Uniqueness
- **Filtered Unique Index:**
  ```sql
  CREATE UNIQUE INDEX [UX_MetadataOverride_Target]
      ON [${flyway:defaultSchema}].[MetadataOverride] ([EntityID], [RecordID], [FieldName])
      WHERE [EntityID] IS NOT NULL;
  ```
  (Valid in both SQL Server and PostgreSQL; keeps active/disabled overrides strictly 1-per-`(EntityID, RecordID, FieldName)` while permitting multiple retired/nulled `Orphaned` rows without index collisions. `450 + 16 + 510` fits comfortably inside SQL Server's nonclustered index key limit.)
- **Lookup Index:** `IX_MetadataOverride_Status` on `(Status, EntityID)` for O(1) loading of `Active` and `CoreChanged` overrides at startup and during sync.

#### Standards, Polymorphic FK, Delete Policy & EntityPermissions
1. **Polymorphic FK Standard (`Rule 2e`):** Naming the column `RecordID` matches `POLYMORPHIC_RECORD_FIELD_PATTERN` in [`packages/Standards/src/checks/polymorphic-fk.ts`](../packages/Standards/src/checks/polymorphic-fk.ts#L58). Add `{ "EntityName": "MJ: Metadata Overrides", "FieldName": "RecordID", "EntityIDFieldName": "EntityID" }` to `metadata/entities/.polymorphic-fk-entity-fields.json` (verified by `npm run check:standards`). This enables automatic polymorphic deep links and icon resolution in MJ grids and forms.
2. **Entity Delete FK Policy (`packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json` + `spDeleteEntityWithCoreDependencies`):**  
   Register:
   ```json
   {
     "table": "MetadataOverride",
     "column": "EntityID",
     "nullable": true,
     "action": "null",
     "reason": "Nullable reference retained as EntityName + Status='Orphaned' when an entity is retired so admins can triage affected overrides."
   }
   ```
   When `spDeleteEntityWithCoreDependencies` (SQL Server & PG) nulls `MetadataOverride.EntityID`, it also sets `Status = 'Orphaned'`.
3. **Entity Permissions (`MJ: Entity Permissions` + `Authorization`):**
   - `Administrator` / `Owner`: `CanCreate = 1, CanRead = 1, CanUpdate = 1, CanDelete = 1` (plus authorization check `Manage Metadata Overrides` on `MJMetadataOverrideEntityServer`, following the `Manage Form Defaults` precedent in `FormScopeGuard.ts`).
   - `Developer`: `CanRead = 1, CanCreate = 0, CanUpdate = 0, CanDelete = 0` (useful for troubleshooting upgrades without write rights).
   - `UI` (standard end users): **0 permissions (`CanRead = 0`)**. Overrides are an install-wide administrative surface containing upstream diffs and admin notes; end users see effective database values directly and do not query `MJ: Metadata Overrides`. UI badge rendering checks `entityInfo.UserPermissions.CanRead` before loading overrides, causing zero failed requests for standard users.
   - `Entity.TrustServerCacheCompletely = false`: ensures server cache sweeps detect direct DB modifications if any occurred, while `Entity.TrackRecordChanges = true` records full override edit history.

### 4.3 Hook A — Override-Aware `SyncEngine` & `PushService` (`packages/MetadataSync/`)

Grounded in [`PushService.processFlattenedRecord`](../packages/MetadataSync/src/services/PushService.ts#L1512-L2283), [`applyCompositionAxes`](../packages/MetadataSync/src/services/PushService.ts#L3409-L3520), and [`PullService`](../packages/MetadataSync/src/services/PullService.ts#L350-L455):

1. **Run-Scoped Override Index (`MetadataOverridePushGuard`):**
   - At the start of a push run (`PushService`), load all `MJ: Metadata Overrides` rows where `Status IN ('Active', 'CoreChanged', 'Disabled')` once as the privileged CLI/system user into an in-memory map keyed by `${NormalizedEntityName}::${RecordID}::${FieldName.toLowerCase()}` plus a fast set of `${NormalizedEntityName}::${RecordID}` keys.
   - Zero overhead for non-overridden records (O(1) hash lookup; no extra DB round-trips per record).
2. **`--incremental` Checksum Shortcut Interaction ([`PushService.ts:1575-1596`](../packages/MetadataSync/src/services/PushService.ts#L1575-L1596)):**
   - Currently, `--incremental` skips loading the DB entity altogether when `currentChecksum === record.sync.checksum`.
   - **Rule:** If `(entityName, recordKey)` is present in the loaded override index, **do not take the checksum shortcut** (evaluate against the DB row). Note: because the override index typically holds 0–100 rows compared to thousands of metadata rows, `--incremental` remains virtually identical in speed while ensuring drifted or newly added overrides are always enforced and verified.
3. **Field-Level Merge Logic inside `processFlattenedRecord` & `applyCompositionAxes` (`OverrideAwareFieldSetter`):**
   Before calling `entity.Set(fieldName, valueToSet)` (including defaults at lines 1701-1710, scalar `record.fields` at lines 1725-1783, and composition `embeds` / `collections` / `extension` children via `applyCompositionAxes` at line 3469):
   - Compute `canonicalKey = CompositeKey.FromEntity(entity).ToRecordID()`.
   - Look up `override = overrideGuard.Find(entity.EntityInfo.Name, canonicalKey, fieldName)`.
   - **If `!override` or `override.Status === 'Disabled'` or `'Orphaned'`:**  
     Proceed with normal `PushService` logic (`entity.Set(...)`). *(Disabled overrides do not block core JSON updates — and if `Status === 'Disabled'`, updating `StoredCoreValue` optionally keeps the baseline current if the core value changed while disabled.)*
   - **If `override.Status IN ('Active', 'CoreChanged')`:**
     1. Compute normalized incoming core string (`incomingNormalized`) using the canonical field codec (respecting `UUIDsEqual` case-insensitivity for UUID fields and parsed JSON canonicalization for text JSON / `JSONType` columns).
     2. Compare `incomingNormalized` against `override.StoredCoreValue` using canonical equality (`AreOverrideFieldValuesEqual(fieldInfo, incomingVal, override.StoredCoreValue)`):
        - **Subcase A — Core Unchanged (`incoming == StoredCoreValue`):**
          - **Skip `entity.Set(fieldName, valueToSet)`** when DB's current value already matches `override.OverrideValue`. Result: `entity.Dirty` stays `false`, zero `Save()`, zero `RecordChanges`, **0 ms live overwrite window**, preserving `MSQ7`-style idempotency checks ([`metadata-sync-queries.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/metadata-sync-queries.checks.ts)).
          - If DB's current value somehow drifted away from `override.OverrideValue` (e.g., manual DB edit), set `entity.Set(fieldName, coercedOverrideValue)` (NOT `valueToSet`) and update `override.LastAppliedAt`.
        - **Subcase B — Core Changed (`incoming != StoredCoreValue`):**
          - **Skip `entity.Set(fieldName, valueToSet)`!** Do NOT overwrite the target column with upstream JSON.
          - Ensure target DB holds `coercedOverrideValue` (if DB had core or drifted, set `OverrideValue`).
          - Update the `MJ: Metadata Overrides` row (`RunAsMetadataPush`):
            - `StoredCoreValue = serializedIncomingCore`
            - `Status = 'CoreChanged'`
            - `LastCoreChangeDetectedAt = new Date()`
          - Emit structured warning via `callbacks?.onWarn` + enqueue admin notification/audit log (once per change via `LastCoreChangeNotifiedAt`).
   - **`alwaysPush: true` Protection (`PushService.ts:1884`):** Even when `.mj-sync.json` sets `push.alwaysPush = true`, active/core-changed overridden fields MUST NOT be overwritten with incoming core JSON. `alwaysPush` forces `IgnoreDirtyState` only for non-overridden fields.
   - **Deletion Handling (`Phase 2 deletions`):** Before deleting a record in `SyncEngine` / `PushService` Phase 2, any matching `MetadataOverride` row for `(EntityID, RecordID)` transitions to `Status = 'Orphaned'` with a clear log warning so admins know their override target was removed upstream.
4. **Reverse-Sync Behavior (`mj sync pull` in `PullService.ts`):**
   - `mj sync pull` MUST **never** silently export an install-wide `OverrideValue` back into core/template JSON metadata files (which would leak local production customizations into upstream git diffs).
   - Consult the override index during `PullService` field serialization:
     - **Default behavior:** For any `(EntityName, RecordID, FieldName)` with `Status IN ('Active', 'CoreChanged')`, write `StoredCoreValue` (decoded to native JSON type) into the pulled JSON file instead of DB's `OverrideValue`, and emit an explicit warning:  
       `⚠️ Pull preserved StoredCoreValue for overridden field ${entityName}[${recordKey}].${fieldName} (install override stays active in DB).`
     - **Opt-in flag (`--include-overrides`):** Explicit override-aware export flag for downstream forks intentionally flattening overrides into custom metadata repos.

### 4.4 Hook B — `MetadataOverrideApplierService`, Distributed Lock & `MJServer` Startup Sequence

Even with an override-aware `SyncEngine`, versioned SQL migrations (`migrations/v6/*.sql`, `migrations-pg/v6/*.sql`) frequently update shipped rows via `UPDATE` statements outside `SyncEngine`, or deployments execute `mj migrate` independently before starting new `MJAPI` containers.

#### Hook B Integration Points
1. **`mj migrate` Post-Migration Hook ([`packages/MJCLI/src/commands/migrate/index.ts:345-350`](../packages/MJCLI/src/commands/migrate/index.ts#L345-L350)):**
   - Right after `skyway.Migrate()` succeeds and `refreshMetadataAfterOpenAppMigrate()` completes (whenever `result.MigrationsApplied > 0`, unless `--skip-overrides` is passed), invoke `MetadataOverrideApplierService.Instance.ApplyPendingOverrides(provider, systemUser, { source: 'cli-migrate' })`.
   - Crucially, run this **BEFORE** `clearSharedCache()` (`line 348`) so Redis cache invalidation reflects the newly reconciled DB state.
2. **`MJServer.Serve()` Pre-Listen Startup Gate ([`packages/MJServer/src/index.ts:563-2220`](../packages/MJServer/src/index.ts#L563-L2220)):**
   - Inside `Serve()`, `BeginServerWakeStartupGuard('MJServer.Serve')` (`line 566`) holds agent wakes and `CreateStartupGate(...)` serves HTTP `503` until `startup.MarkReady()` (`line 2215`).
   - Run `MetadataOverrideApplierService.Instance.ApplyPendingOverrides(provider, systemUser, { source: 'server-startup' })`:
     - **AFTER** database provider initialization, `UserCache`, `ProviderBase.Config()`, `WireSharedCacheEvents`, and `WireEntityInvalidationFanOut` are initialized,
     - **BEFORE** `BaseEngineRegistry` pre-loads `AIEngine` / `ApplicationSettingEngine` / `InstanceConfigEngine` (or trigger engine refresh via `BaseEntity.Save()`), `ScheduledJobsService` starts (`lines 2178-2188`), and `startup.MarkReady()` (`line 2215`) clears the 503 gate.
   - Result: zero HTTP requests and zero scheduled agent routines can ever execute against un-reapplied core values after a rolling container deploy.

#### Cross-Replica & Cross-Process Distributed Lock (`sp_getapplock` / `pg_advisory_lock`)
Mirroring [`acquireSqlBucketLock` in `MJUserRoutineEntityServer.server.ts:281-319`](../packages/MJCoreEntitiesServer/src/custom/MJUserRoutineEntityServer.server.ts#L281-L319):
- **Resource Name:** `'MJ_MetadataOverrideApply'` (under `sys` / advisory lock namespace).
- **Important Transaction / Connection Pinning Constraint:**  
  Because `BaseEntity.Save()` acquires pooled connections per operation unless wrapped inside an active database transaction (`BeginTransaction()` / `CommitTransaction()`), holding a `Session`-scoped lock on one pooled connection while calling `BaseEntity.Save()` on another pooled connection would fail to release or isolate properly unless connection-pinned. Therefore, `MetadataOverrideApplierService` MUST execute its apply pass inside a single provider transaction (`provider.BeginTransaction()` ... `provider.CommitTransaction()`, with transaction-scoped `sp_getapplock @Resource = 'MJ_MetadataOverrideApply', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000` on SQL Server and `SELECT pg_advisory_xact_lock(hashtextextended('MJ_MetadataOverrideApply', 0))` on PostgreSQL) **OR** acquire a Redis `TryAcquireLease` (`packages/MJServer/src/sharedCache.ts` / `ILocalStorageProvider`) backed by the DB transaction lock as the canonical database-level mutual exclusion barrier.
- **Re-check Under Lock:** Once lock is granted, reload candidate `MetadataOverride` rows (`Status IN ('Active', 'CoreChanged')`) inside the locked context so Replica B arriving after Replica A finishes sees `LastAppliedAt` already updated and target DB columns already equal to `OverrideValue`, making Replica B an instant zero-write no-op.

#### Hook B Core-Drift Detection & Apply Algorithm
For each `MetadataOverride` row with `Status IN ('Active', 'CoreChanged')`:
1. Resolve target `EntityInfo` from `provider.Entities` by `EntityID` (falling back to orphan transition if `EntityID == null` or entity no longer exists).
2. Validate `FieldName` still exists on `EntityInfo`, is non-PK, non-`__mj_*`, updatable, and entity is NOT on the hardcoded security denylist. If invalid -> transition override row to `Status = 'Orphaned'`, record reason, continue.
3. Load target `BaseEntity` via `provider.GetEntityObject(entityInfo.Name, systemUser)` + `InnerLoad(CompositeKey.FromRecordID(entityInfo, override.RecordID))`:
   - If target record no longer exists (hard deleted or soft deleted) -> set `override.Status = 'Orphaned'`, save `override`, continue.
4. Compare current DB field value (`currentVal`) against coerced `override.OverrideValue`:
   - **If `currentVal == OverrideValue`:** No change needed; zero target `Save()`! (Optional: if `LastAppliedAt` is null, stamp it cleanly.)
   - **If `currentVal != OverrideValue`:**
     - **Did an external SQL migration change core?** Compare `currentVal` against `override.StoredCoreValue`:
       - If `currentVal != StoredCoreValue`: update `override.StoredCoreValue = Serialize(currentVal)`, set `override.Status = 'CoreChanged'`, set `override.LastCoreChangeDetectedAt = NOW()`, emit admin notification (`CoreChanged` detected outside `SyncEngine`, e.g., via SQL migration!).
     - Regardless of whether it drifted from `StoredCoreValue` or an older SQL script reset it, **apply `target.Set(override.FieldName, coercedOverrideValue)`** and save via **`RunAsMetadataPush(() => target.Save())`** (with system user).
     - Update `override.LastAppliedAt = NOW()` and persist `override`.

### 4.5 Hardcoded Non-Overridable Security Denylist & Validation (`MJMetadataOverrideEntityServer`)

Following the 3-entrypoint pattern verified in [`MJEntityFormOverrideEntityServer.server.ts:39-64`](../packages/MJCoreEntitiesServer/src/custom/MJEntityFormOverrideEntityServer.server.ts#L39-L64) (`Validate`/`ValidateAsync` for normal saves, `Save` guarding `options?.ReplayOnly` bypasses, and `Delete` which never calls `Validate`), implement `MJMetadataOverrideEntityServer` (`@RegisterClass(BaseEntity, 'MJ: Metadata Overrides')`):

#### 1. Hardcoded Server-Side Security Denylist (Compiled in Code — Cannot Be Overridden via Metadata!)
Shared constant `METADATA_OVERRIDE_DENYLISTED_ENTITIES` anchored alongside [`EntityFieldInfo.unrestrictableEntityNames`](../packages/MJCore/src/generic/entityInfo.ts#L1904-L1912) and [`SENSITIVE_RLS_ENTITY_NAMES`](../packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts#L50-L77):

- **Self-Protection:** `'MJ: Metadata Overrides'`
- **Schema & Security Metadata (`EntityFieldInfo.unrestrictableEntityNames` + RLS/Permissions):**
  - `'MJ: Entities'`, `'MJ: Entity Fields'`, `'MJ: Entity Permissions'`, `'MJ: Entity Field Permissions'`
  - `'MJ: Row Level Security Filters'`
- **Identity, RBAC & Authorization:**
  - `'MJ: Users'`, `'MJ: User Roles'`, `'MJ: Roles'`
  - `'MJ: Authorizations'`, `'MJ: Authorization Roles'`, `'MJ: Action Authorizations'`
  - `'MJ: Permission Domains'`
- **Keys, Credentials, Tokens & Encryption:**
  - `'MJ: API Keys'`, `'MJ: API Key Scopes'`, `'MJ: API Key Applications'`, `'MJ: API Key Usage Logs'`
  - `'MJ: Credentials'`, `'MJ: Credential Categories'`, `'MJ: Credential Types'`, `'MJ: AI Agent Credentials'`, `'MJ: AI Credential Bindings'`
  - `'MJ: Encryption Keys'`, `'MJ: Encryption Key Sources'`, `'MJ: Encryption Algorithms'`
  - `'MJ: User Connected Accounts'`, `'MJ: User Connected Account Tokens'`, `'MJ: O Auth Authorization States'`
- **Audit & Immutable Ledger Tables:**
  - `'MJ: Audit Logs'`, `'MJ: Record Changes'`, `'MJ: Record Change Replay Runs'`, `'MJ: Communication Consent Audit Logs'`
- **User/Tenant-Private Sensitive RLS Entities:**
  - All entities in `SENSITIVE_RLS_ENTITY_NAMES` (e.g., `'MJ: Conversations'`, `'MJ: Conversation Details'`, `'MJ: AI Agent Runs'`, `'MJ: AI Prompt Runs'`, `'MJ: Transcripts'`, `'MJ: Work Activities'`, etc.) and any entity carrying active `SENSITIVE_RLS` / per-user token bindings — install-wide overrides must never touch user-private or RLS-partitioned operational records!
- *(Extension Note: `Entity` metadata may optionally add a future `AllowMetadataOverrides BIT` / `IsSecurityCritical` opt-out, while this hardcoded TypeScript set ALWAYS takes precedence fail-closed so no DB migration or override can weaken it.)*

#### 2. Field-Level Validation & Target Verification (Save-Time + Apply-Time)
1. **Authorization Gate:** Caller MUST be `Owner`/Admin (and hold `Manage Metadata Overrides` authorization if enabled) for all `Create`/`Update`/`Delete` operations (including `ReplayOnly`). Stamp `CreatedByUserID` / `UpdatedByUserID` server-side from `ContextCurrentUser.ID` (preventing spoofing).
2. **Forbidden Fields:** Reject any `FieldName` that is:
   - Primary key or soft primary key (`field.IsPrimaryKey || field.IsSoftPrimaryKey`),
   - `__mj_*` system column (`field.Name.startsWith('__mj_')`),
   - `IsVirtual`, `AutoIncrement`, computed, or `ReadOnly` (`!field.AllowUpdateAPI` when updating an existing row).
3. **Target Existence & Type Coercion:**
   - Parse `RecordID` cleanly via `CompositeKey.FromRecordID(targetEntity, this.RecordID)`; verify all PK columns are populated.
   - Verify target record actually exists in DB (on Create/Reactivate) and capture initial `StoredCoreValue` automatically if omitted on create.
   - Validate `OverrideValue` against `EntityFieldInfo` data type (`uniqueidentifier`/`uuid`, boolean, integer/decimal bounds, ISO date, `ValueListType === 'List'` valid enum members, non-null constraint when `AllowsNull === false`, and valid JSON syntax when column maps to `JSONType` or JSON string).
   - Enforce direct-edit guard on overridden targets or clearly document Explorer behavior (when an admin edits a target entity directly through `BaseEntity.Save()` while an `Active` override exists, see Open Decision #3).

### 4.6 Cache & Read-Path Consistency Audit

Applying an override via `BaseEntity.Save()` inside `MetadataOverrideApplierService` integrates cleanly with MemberJunction's three-tier cache and invalidation pipeline ([`packages/MJServer/src/sharedCache.ts`](../packages/MJServer/src/sharedCache.ts#L385-L482), [`packages/MJCore/src/generic/baseEngine.ts`](../packages/MJCore/src/generic/baseEngine.ts), [`packages/MJCore/src/generic/providerBase.ts`](../packages/MJCore/src/generic/providerBase.ts)):

1. **In-Process (`BaseEntity.Save()`):** Fires `BaseEntityEvent` (`'save'`), immediately updating `LocalCacheManager` and triggering `HandleIndividualBaseEntityEvent` on every subscribed `BaseEngine` in that process.
2. **Cross-Replica (`MJServer` Fleet via Redis `REDIS_URL`):** `PublishEntityInvalidationToPeers` -> `ENTITY_INVALIDATION_FANOUT_CHANNEL` -> peer `WireEntityInvalidationFanOut` -> `CACHE_INVALIDATION_TOPIC` -> peer `BaseEngine.HandleRemoteInvalidateEvent` + `X-MJ-Cache-Seq` headers notifying Explorer browsers.
3. **CLI-to-Running-Fleet Nuance (`mj migrate` / `mj sync push`):** Today, `ClearSharedCacheAfterWrite` in `@memberjunction/cli` clears Redis shared cache (`RunViewCache` / `Default`) via [`ClearSharedCacheCategories`](../packages/RedisProvider/src/SharedCacheClear.ts), while running `MJServer` replicas relying on `TrustServerCacheCompletely = true` entities only reload immediately when they receive an event on `ENTITY_INVALIDATION_FANOUT_CHANNEL` (otherwise waiting for `engineSweepIntervalSeconds` — which only sweeps `TrustServerCacheCompletely === false` entities!). **Recommendation in Hook A/B:** When CLI `mj sync push` or `mj migrate` modifies DB rows while `REDIS_URL` is set, also publish `ENTITY_INVALIDATION_FANOUT_CHANNEL` notices for mutated entity names so already-warm `MJAPI` replicas refresh their `BaseEngine`s immediately without restart.

| Engine / Subsystem | Package | Key Metadata Entities Cached | How It Observes DB-Applied Overrides | Notes / Special Handling |
|---|---|---|---|---|
| **Metadata / `ProviderBase`** | `@memberjunction/core` | `MJ: Entities`, `MJ: Entity Fields`, `MJ: Entity Relationships`, `MJ: Entity Permissions`, etc. | `Metadata.Provider.Refresh()` + `HandlePeerMetadataNotice` / `StartMetadataSweep` (for `TrustServerCacheCompletely = false`). | `MJ: Entities`, `Entity Fields`, and security tables are **denylisted** from `MetadataOverride`; display customizations on non-security entities refresh via standard metadata refresh on next startup or peer notice. |
| **`AIEngineBase` / `AIEngine`** | `@memberjunction/ai-engine-base` / `@memberjunction/aiengine` | `MJ: AI Agents`, `MJ: AI Agent Permissions`, `MJ: AI Prompts`, `MJ: AI Models`, `MJ: AI Agent Actions`, `MJ: AI Agent Steps`, etc. (`CacheLocal: true`) | `BaseEntityEvent` (in-proc) + `HandleRemoteInvalidateEvent` (cross-replica). Calls `AdditionalLoading()` to rebuild `_agentsByID`, `_agentsByName`, `_agentInheritanceChainCache`, `_userRunnableAgentDirectoryCache`. | `BaseEntity.Save()` via `MetadataOverrideApplierService` rebuilds all `AIEngine` derived indexes immediately. Ensure Hook B completes before `ScheduledJobsService` and HTTP traffic start. |
| **`ActionEngineBase`** | `@memberjunction/actions-base` | `MJ: Actions`, `MJ: Action Params`, `MJ: Action Result Codes` | `BaseEntity` event + `HandleRemoteInvalidateEvent`. | Rebuilds action registries cleanly on save/invalidation. |
| **`ApplicationSettingEngine`** | `@memberjunction/core-entities` | `MJ: Application Settings` (`CacheLocal: true`) | `BaseEntity` event (`ApplicationSettings$` RxJS observable re-emits automatically) + Redis fan-out. | Global + app-scoped settings update immediately. |
| **`InstanceConfigEngine`** | `@memberjunction/core-entities` | `MJ: Instance Configurations` (`CacheLocal: true`) | `BaseEntity` event + Redis fan-out. | Feature flags (`FeatureKey`) reflect overrides on read. |
| **`UserInfoEngine`** | `@memberjunction/core-entities` | `MJ: User Notification Types`, `MJ: Application Roles` (global); user-scoped notifications/settings/workspaces | `BaseEntity` event + Redis fan-out (`DebounceTime: 200` on user apps; standard 1500ms otherwise). | Only global reference tables (`MJ: User Notification Types`, `MJ: Application Roles`) are valid override targets; user-specific tables belong to per-user prefs, not install overrides. |
| **`SearchEngineBase`** | `@memberjunction/core-entities` | `MJ: Search Scopes`, `MJ: Search Providers`, `MJ: AI Agent Search Scopes`, etc. | Overrides `HandleIndividualBaseEntityEvent` to clear `agentScopeSummaryCache`. | Overridden `MJ: Search Scopes` or `MJ: AI Agent Search Scopes` immediately clear derived scope bundles. |
| **`InteractiveFormsEngine`** | `@memberjunction/core-entities` | `MJ: Entity Form Overrides`, `MJ: Entity Form Contributions` | `BaseEntity` event + Redis fan-out. | Overridden form contribution configs re-evaluate cleanly. |
| **`TemplateEngineBase` / `CommunicationEngineBase` / `SchedulingEngineBase`** | `@memberjunction/templates-base-types`, `communication-types`, `scheduling-engine-base` | `MJ: Templates`, `MJ: Template Contents`, `MJ: Communication Providers`, `MJ: Scheduled Jobs`, etc. | All extend `BaseEngine` -> auto-refresh on `BaseEntityEvent` + Redis fan-out. | Because Hook B runs BEFORE `ScheduledJobsService` initializes (`packages/MJServer/src/index.ts:2178-2188`), `ScheduledJobs` overrides take effect before the first cron tick! |
| **Explorer Browser Client** | `@memberjunction/ng-*` | `LocalCacheManager` + client `BaseEngine`s | `X-MJ-Cache-Seq` response header + GraphQL subscriptions / local `Save` events. | Hook B runs before HTTP 200 readiness, so browsers booting after deploy fetch fresh overrides directly. |

### 4.7 Admin UI & Entity Form Integration Design

1. **Inline Field Override Badge ([`form-field.component.html#L14-L23`](../packages/Angular/Generic/base-forms/src/lib/field/form-field.component.html#L14-L23) & [`#L182-L197`](../packages/Angular/Generic/base-forms/src/lib/field/form-field.component.html#L182-L197)):**
   - Right alongside the existing `HasTimeTravelDiff` badge in `mj-forms-field-label-row`, render a subtle **Override Badge** (`fa-solid fa-sliders` or `fa-solid fa-layer-group`) whenever the user holds `CanRead` on `MJ: Metadata Overrides` and the rendered `(EntityID, RecordID, FieldName)` has an override row (`Status = 'Active'` or `'CoreChanged'` / warning accent for `'CoreChanged'`):
     - **Hover / Popover Details:** Shows `OverrideValue` (live), `StoredCoreValue` underneath, `Status`, `Reason`, `UpdatedByUser`, and `LastAppliedAt`.
     - **Quick Actions (if user holds `CanUpdate`/`CanDelete` on `MJ: Metadata Overrides`):**
       - **Edit Override / Reason** (opens concise dialog / inline edit)
       - **Revert to Core** (sets target field back to `StoredCoreValue` via `BaseEntity.Save()` and either disables or deletes the override row with confirmation)
       - **Accept New Core as Baseline** *(shown when `Status === 'CoreChanged'`)* — keeps `OverrideValue`, updates `Status -> 'Active'`, clears drift warning.
   - Follow all MJ design tokens (`--mj-status-info`, `--mj-status-warning`, never hardcoded hex colors — passes `npm run check:ui`) and `mjButton` directive rules.
2. **Dedicated Metadata Overrides Admin View (`packages/Angular/Explorer/dashboards/src/Admin/` & `metadata/applications/.admin-application.json`):**
   - Register a new section **`Metadata Overrides`** in `AdminDataSchemaComponent` (`DriverClass` / resource component inside `packages/Angular/Explorer/dashboards/src/Admin/`, or dedicated `AdminMetadataOverridesComponent` registered via `@RegisterClass(BaseResourceComponent, ...)`) — visible in Admin app (`metadata/applications/.admin-application.json`).
   - **Tabs & Counts:** `Core Changed` (badge count — default landing tab when drift exists!), `Active`, `Orphaned`, `Disabled`, `All`.
   - **Side-by-Side Diff & Triage Drawer:** Entity + polymorphic clickable `RecordID` deep link (`mjRecordLink`), `FieldName`, formatted `StoredCoreValue` vs `OverrideValue` diff (with JSON pretty diff for `JSONType` columns like `AIAgent.Configuration`), `Reason`, `UpdatedByUser`, timestamps, link to `RecordChanges` audit log, and one-click **Keep Override (Mark Active)**, **Revert to Core**, **Enable/Disable**, and **Clean Up Orphaned**.

---

## 5. Software Factory Slice Breakdown & Acceptance Contracts

Each slice is independently reviewable, shippable, and CI-verified on **both SQL Server and PostgreSQL** (via `pg-migrate-v2`):

| Slice | Deliverables & Packages | Migrations & Metadata | Acceptance Contract & Verification Gate |
|---|---|---|---|
| **Slice 1: `CanInstantiate` Schema, Core RBAC & Server Guard** | `AIAccessHelpers.ts`, `AIAgentPermissionHelper.ts`, `AIAgentPermissionProvider.ts`, `MJAIAgentEntityServer.server.ts`, `BaseAIEngine.ts` (`CanUserInstantiateAgentSync`, `GetInstantiableAgents`), `AgentPermissionsPanelComponent`, `ChiefOfStaffGovernanceComponent` | `V...__AIAgentPermission_CanInstantiate.sql` (`migrations/v6/` + `migrations-pg/v6/` parity via `pg-migrate-v2`), `UPDATE AIAgentPermission SET CanInstantiate = CanRun`, updated `UserAccessibleAIAgents` RLS filter + `metadata/entities/` + CodeGen entities | Unit tests in `MJCoreEntities`, `BaseAIEngine`, `MJCoreEntitiesServer`; RLS SQL test verifying `CanInstantiate=1` grants visibility; adversarial tests proving `!isAdmin` cannot create under `CanInstantiate=0` root while owning/running L3 via L2 works, and L1 `CanRun=0` fails closed across L3->L2->L1. |
| **Slice 2: 3-Level Routing, Onboarding & UI Picker Fixes** | `MJAIAgentEntityServer.server.ts` (exclude `InstantiationMode !== 'None'` from primary auto-promotion & sibling demotion), `BaseAIEngine.ts` (`GetUserDerivedAgents`, `ResolvePrimaryUserAgentInstance`), `AgentWakeTriggerService.ts`, `DefaultAgentResolver.ts`, `SendInterAgentRequestAction`, `AgentChannelAction`, `ListAvailableRhythmsAction`, `ManageMyAgentInstanceAction`, `MyAgentsSectionComponent`, `chief-of-staff-agent-context.ts`, `chief-of-staff-page-base.ts`, `ConversationAgentPickerComponent`, `AgentSubAgentExecutionHelper.ts` | None | Full 6-scenario 3-level test matrix (Section 3.5) + UI DOM tests (`my-agents-section`, `conversation-agent-picker`, `chief-of-staff-agent-context`) + regression verifying template-owner without L3 never resolves to L2. |
| **Slice 3: `MJ: Metadata Overrides` Schema, Entity Server & Security Denylist** | Schema DDL + CodeGen ORM + `MJMetadataOverrideEntityServer.server.ts` (3-entrypoint guard, hardcoded `METADATA_OVERRIDE_DENYLISTED_ENTITIES`, field/JSON/type validation, `EntityName` sync, `CreatedBy`/`UpdatedBy` server stamping) | `V...__MetadataOverride_Table.sql` (`migrations/v6/` + `migrations-pg/v6/` parity via `pg-migrate-v2`), `.polymorphic-fk-entity-fields.json`, `entity-delete-fk-policy.json` + `spDeleteEntityWithCoreDependencies` update, `EntityPermissions`, `Authorization` (`Manage Metadata Overrides`), `check:codegen-tail`, `check:guards`, `check:standards` | Dual-DB schema & CodeGen parity; adversarial unit + integration tests attempting overrides against every denylisted entity category (including via `ReplayOnly` save & direct validation), PK/`__mj_*`/virtual columns, invalid JSON, non-admin caller, and entity retirement (`spDeleteEntityWithCoreDependencies` -> `EntityID = NULL, Status = 'Orphaned'`). |
| **Slice 4: `MetadataOverrideApplierService`, Advisory Locks & Boot/Migrate Hooks** | `MetadataOverrideApplierService` (`@memberjunction/core-entities-server`), `packages/MJCLI/src/commands/migrate/index.ts`, `packages/MJServer/src/index.ts` (pre-listen StartupGate integration), Redis fan-out from CLI when configured | None | Dual-DB concurrency tests verifying `sp_getapplock` / `pg_advisory_xact_lock` serialization across competing processes; boot-order test proving `MJServer` applies drifted overrides BEFORE `ScheduledJobsService` ticks or `startup.MarkReady()` clears 503; SQL migration simulation verifying `CoreChanged` detection + zero-overwrite apply + `RecordChanges` audit + peer replica Redis invalidation. |
| **Slice 5: Override-Aware `SyncEngine`, `PushService` & `PullService`** | `packages/MetadataSync/` (`MetadataOverridePushGuard`, `PushService.ts` scalar + defaults + `applyCompositionAxes`, `--incremental` & `alwaysPush` rules, Phase 2 orphan handling, `PullService.ts` `StoredCoreValue` preservation + `--include-overrides`) | None | `SyncEngine` integration tests (`MSQ7`-style snapshot parity verifying 0 `RecordChanges` and `unchanged` status when core matches `StoredCoreValue`; 0 ms live DB leak when core drifts to `CoreChanged`; `alwaysPush` non-overwrite; `--incremental` still enforces overridden records; `pull` preserves `StoredCoreValue` & warns cleanly). |
| **Slice 6: Admin UI & Inline Form Override Badge** | `packages/Angular/Generic/base-forms/` (`form-field.component.*`), `packages/Angular/Explorer/dashboards/src/Admin/` (Metadata Overrides workspace), `metadata/applications/.admin-application.json` | Admin app metadata sync (`NavItems` / section entry) | `npm run check:ui` (design tokens + `mjButton`), Angular DOM tests covering read/edit permission gating, `CoreChanged` diff review, **Keep Override**, **Revert to Core**, **Orphaned** triage, and Playwright E2E regression test (`author-regression-test`). |

---

## 6. Open Decisions for Review

| # | Decision | Options | Recommended Default | Rationale |
|---|---|---|---|---|
| **1** | **Unified `PermissionDomain` vocabulary for `CanInstantiate`** | **(A)** Extend core `PermissionAction` union with `'Instantiate'` and map `AIAgentPermissionProvider` directly; **(B)** Keep `PermissionAction` untouched (`Read \| Execute \| Update \| Delete`) and surface `CanInstantiate` via `AIAgentPermissionHelper` + agent-specific UI (`AgentPermissionsPanelComponent`, `ChiefOfStaffGovernanceComponent`) while documenting in `AIAgentPermissionProvider`. | **Option (A)** if Sharing Center should manage template instantiation grants generically; **Option (B)** if core `PermissionAction` enum churn should be avoided in initial slice. | Both keep server/runtime authorization identical in `AIAgentPermissionHelper` and `ValidateAgentInheritanceAndSandbox`; Option (B) minimizes cross-domain blast radius in Slice 1 and can promote to (A) anytime. |
| **2** | **`IsPrimaryInstance` constraint on templates (`InstantiationMode !== 'None'`)** | **(A)** Hard server-side validation error refusing `IsPrimaryInstance = true` whenever `InstantiationMode !== 'None'`; **(B)** Silently normalize `IsPrimaryInstance = false` on save + enforce in resolution queries. | **Option (B)** during migration/save + strict exclusion in all query/resolution layers, OR **Option (A)** once any legacy DB rows are cleaned up via migration `UPDATE`. | Existing dev/prod databases may contain accidentally auto-promoted templates from the current `MJAIAgentEntityServer` bug; migrating `UPDATE AIAgent SET IsPrimaryInstance = 0 WHERE InstantiationMode IN ('Required', 'Optional')` plus refusing/normalizing on Save cleans historical data cleanly. |
| **3** | **Direct Explorer Form Save on a Field with an Active `MetadataOverride`** | **(A)** Automatically synchronize `OverrideValue` + `LastAppliedAt` inside an `Active` override when an authorized Admin edits that field on the target entity form (with badge indication); **(B)** Warn / require explicit choice ("Update Override" vs "Override will re-apply on next upgrade"). | **Option (A)** in UI/entity save hook (update `OverrideValue` for Admins when explicitly saving that dirty overridden field) + **(B)** confirmation banner in the form UI. | Prevents "silent confusion" where an admin edits an overridden prompt in the Agent Form and loses their edit on next `mjapi` boot, while keeping non-dirty fields untouched. |
| **4** | **`MetadataOverride` `EntityID` nullability on entity retirement** | **(A)** `EntityID NULL` + `EntityName NOT NULL` + filtered unique index (`WHERE EntityID IS NOT NULL`) + `entity-delete-fk-policy` `action: "null"`; **(B)** `EntityID NOT NULL` + `action: "delete"` (matching `EntityFormOverride`). | **Option (A)**. | Preserves visibility into broken customizations (`Status = 'Orphaned'`) if a core upgrade drops/replaces an entity instead of silently deleting admin configuration history. |
| **5** | **CLI `mj sync push` / `mj migrate` peer invalidation when `REDIS_URL` is configured** | **(A)** Publish `ENTITY_INVALIDATION_FANOUT_CHANNEL` events for mutated entity names directly from CLI alongside `ClearSharedCacheAfterWrite`; **(B)** Rely on `ClearSharedCacheAfterWrite` + `TrustServerCacheCompletely = false` periodic sweeps. | **Option (A)**. | Eliminates the up-to-`engineSweepIntervalSeconds` (300s) stale window on warm `MJAPI` replicas after a live CLI push/migrate. |

---

## Appendix A — Core Readiness Audit: Space/Room-Scoped Agent Delivery Principal Invariants

During architectural review, we audited how `origin/next` enforces **multi-participant / room-scoped agent runs** (`ExecuteAgentParams.Audience`, `SupportsAudience`, `AudienceReaders`, `contextUser`) across search, Canon memory/graph retrieval, vector search, action preloading, and approval-gated communication drafts:

### Verified Guarantees Already Enforced in `origin/next`

1. **Audience Hydration & Fail-Closed Run Scope (`AgentRunScopeAndAudienceHelper`, `AgentRunSetupHelper`, `AgentLoopBodyExecutor`):**  
   `ctx.Hooks.AudienceReadersFor(params)` resolves `ExecuteAgentParams.Audience` (`Mode: 'Caller' | 'Intersection'`, hydrated once and cached per `AudienceSource`) and fails closed if any reader resolution errors (`AgentIterationHelper` / `AgentRunSetupHelper`).
2. **Personal Instructions, Persona & Memory Isolation (`AgentPromptContextAndDiscoveryHelper`, `CanonContextFormatting`, `AgentContextInjector`, `AIEngine.FindSimilarAgentNotes`, `MemoryToolManager`):**
   - `IsPersonalInstanceAllowedForRun` ([`CanonContextFormatting.ts:753-774`](../packages/AI/Agents/src/canon/CanonContextFormatting.ts#L753-L774)) suppresses personal instance instructions and persona whenever `AudienceReaders` contains any reader other than `OwnerUserID`.
   - `AgentRunSetupHelper.ts:480` initializes `MemoryToolManager` and `AgentContextInjector` with `SharedOnly: ctx.Hooks.RunAudienceAddsReader(params)`.
   - `AgentContextInjector.buildScopePreFilter` (`line 473`) and `filterNotesByScoping` (`line 561`) **strip all user-scoped notes (`UserID != null`)** on both semantic vector search (`AIEngine.Instance.FindSimilarAgentNotes`) and cache paths whenever `SharedOnly` is true — even the caller's own personal notes are withheld from room output.
   - `CanonContextResolver` (`lines 183, 195, 547, 595`) and `CanonD46GoverningPolicyHook` (`line 254`) pass `AudienceReaders` through graph traversal and policy injection so every returned Canon concept/node/edge passes intersection checks for all readers.
3. **Preloaded Data, Memory Writes, Feedback & Realtime Refusals:**
   - `AgentRunInitializationHelper.PreloadAgentData` (`lines 48-56`): skips preloading completely when `RunAudienceAddsReader(params)` is true (because preloaded data runs under the caller's rights alone).
   - `AgentTurnToolsAndFinishIfHelper.MemoryWriteSkip` (`line 273`): blocks autonomous `memoryWrites` in shared conversations.
   - `AgentMessagingHelper.RaiseFeedbackRequest` (`line 898`) & `AgentStoppedRunContinuationHelper` (`line 112`): suppress feedback requests and stopped-run continuation when an audience adds readers.
   - `AgentRealtimeHelper` (`line 146`) & `SessionAudienceRefusal`: reject realtime bridge voice sessions when `RunAudienceAddsReader` is active.
4. **Universal Scoped Search (`ScopedSearchAction`, `__Scoped_Search`):**
   - Declares `SupportsAudience = true` ([`scoped-search.action.ts:154`](../packages/Actions/CoreActions/src/custom/search/scoped-search.action.ts#L154)), enforces `enforceUserPermission` + `enforceAudiencePermission` across every audience reader (`lines 217-220`), binds `AISkillID` to `Context.ActiveSkillIDs` and `PrimaryScopeRecordID` to `RunScope` so models cannot widen search scope, and omits pre-filter `SourceCounts` when `underAudience` is true (`line 228`).
5. **Approval-Gated External Comms & Named-Person Requests (`AudienceNamedPersonAgentRequestService`, `BaseUserScopedCommunicationAction`):**
   - `AudienceNamedPersonAgentRequestService` (`lines 69-160`) enforces `AssertAllowsNamedPersonAgentRequests(payload.AudienceContract)`, tenant parity, active target user validation, and target agent authorization.
   - `BaseUserScopedCommunicationAction` ([`user-scoped-communication.action.ts:80-120`](../packages/Actions/CoreActions/src/custom/ai/user-scoped-communication.action.ts#L80-L120)) hard-pins mailbox operations to `ContextUser.Email`, rejects `FORBIDDEN_CREDENTIAL_OVERRIDE_PARAM_NAMES` (including `accesstoken`, `targetmailbox`, `from`, `credentials`), and verifies `VerifyApprovedAgentRequest` for approval-gated sends.

### Small Residual Gaps to Track Separately (Non-Blocking for This Plan)

1. **Host Caller Responsibility on Room/Space Wakes (`AgentWakeTriggerService` / Room Adapters):** `BaseAgent` enforces audience intersection **iff** the caller populates `ExecuteAgentParams.Audience` (e.g., `Mode: 'Intersection', UserIDs: [...roomMemberIds]`). Any downstream room/channel adapter dispatching a wake or chat turn via `AgentRunner` must populate `ExecuteAgentParams.Audience` before invoking the runner (recommended integration test invariant for any room-triggered flow).
2. **Action Opt-In Audit (`SupportsAudience`):** Actions that do not override `SupportsAudience` are blocked or constrained by `AgentActionExecutionHelper` + `ActionEngine` policy, which should remain covered by CI tests whenever new workspace/CRM/read actions are marked room-safe.
