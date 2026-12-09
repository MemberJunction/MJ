# Native DB RLS — Phase 2: `BaseEngine` Per-User Isolation Plan

**Status:** Planned (Follow-up to Phase 1 Default-On `'sensitive'` Native DB RLS)  
**Prerequisite:** Phase 1 shipped (`rlsEnforcement.mode = 'sensitive'` default, 57 sensitive entities enforced natively across SQL Server & PostgreSQL, `UserInfoEngine` notifications/settings/preferences & `UserRoutineEngine` refactored off process-global server cache).

---

## 1. Why These Entities Wait for Phase 2

`packages/GenericDatabaseProvider/src/__tests__/sensitiveEngineAudit.test.ts` enforces an airtight invariant: **no `BaseEngine` subclass may load a `SENSITIVE_RLS_ENTITY_NAMES` entity via `BaseEnginePropertyConfig`**, because `BaseEngine.Load()` executes under the process-global `System` principal on multi-user servers (`MJAPI`), caching every user's rows in shared RAM and bypassing per-user DB RLS boundaries on reads.

Phase 1 promoted and refactored the first six user-scoped engine entities (`MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`, `MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients`). Phase 2 covers the remaining user-scoped / secret-bearing / shared-resource entities that currently depend on process-global `BaseEngine` caches or specialized sharing semantics.

---

## 2. Phase 2 Entity & Engine Inventory

| Domain | Entities | Current `BaseEngine` / Cache Location | Backing Property | Refactor Strategy |
|---|---|---|---|---|
| **AI Memory & Few-Shot Examples** | `MJ: AI Agent Notes`, `MJ: AI Agent Examples` | `packages/AI/BaseAIEngine/src/BaseAIEngine.ts` | `_agentNotes`, `_agentExamples` | Split global/org-scoped notes & examples (`UserID IS NULL` / `Type = 'Global'`) from personal user-scoped rows (`UserID IS NOT NULL`), or move both to targeted `RunView` / user-keyed cache (`UserScopedCacheKey`) per `(AgentID, UserID)`. |
| **User Workspace & Favorites** | `MJ: User Favorites`, `MJ: Workspaces`, `MJ: Workspace Items` | `packages/MJCoreEntities/src/engines/UserInfoEngine.ts` | `_userFavorites`, `_workspaces` (`Workspace Items` queried on demand) | Follow the Phase 1 `UserInfoEngine` pattern: load per-user via batched `RunViews` on `Network` (client) providers with reactive `BaseEntity` event maintenance, keep server arrays empty, and expose `LoadWorkspacesForUser` / `LoadFavoritesForUser` async `RunView` methods. |
| **User Views & Categories** | `MJ: User Views`, `MJ: User View Categories` | `packages/MJCoreEntities/src/engines/UserViewEngine.ts` | `_views` | Keep shared/system views (`IsShared = 1` or `UserID IS NULL`) separate from private views (`UserID = '{{UserID}}'`); load via per-user `RunView` on server (or `UserScopedCacheKey` short-lived per-user cache) and client-only local array on `Network`. |
| **Dashboards & User State** | `MJ: Dashboards`, `MJ: Dashboard User Preferences`, `MJ: Dashboard User States` | `packages/MJCoreEntities/src/engines/dashboards.ts` (`DashboardEngine`, `@RegisterForStartup`) | `_dashboards`, `_dashboardUserPreferences`, `_dashboardUserStates` | Split `DashboardUserPreference` and `DashboardUserState` off `BaseEnginePropertyConfig` immediately (pure `UserID = '{{UserID}}'`, client-only `RunViews` + server async loaders). For `MJ: Dashboards`, evaluate `UserID = '{{UserID}}'` OR `IsShared` / `ResourcePermission` (`ResourceTypeID` for Dashboards) and move server reads to per-user `RunView`. |
| **Secrets & API Key Scopes** | `MJ: Credentials`, `MJ: API Key Scopes` | `packages/Credentials/Engine/src/CredentialEngine.ts`, `packages/APIKeys/Base/src/APIKeysEngineBase.ts` | `_credentials`, `_keyScopes` | **`MJ: Credentials`**: Strip `UI` to `0,0,0,0` (System/Developer/Integration-only; never exposed to browser clients) and replace process-global `BaseEngine` caching with explicit server-only `RunView` lookup by ID/Name under System user (encrypted values remain server-only). **`MJ: API Key Scopes`**: Scope `UI` to parent `APIKey.UserID = '{{UserID}}'` and load scopes on demand inside `APIKeyEngine` (cached by `APIKeyID` hash verification cache, not process-global `BaseEnginePropertyConfig`). |
| **Artifacts & Guest Sharing** | `MJ: Artifacts`, `MJ: Artifact Versions`, `MJ: Artifact Working States`, `MJ: Artifact Guest Share Links` | `ArtifactMetadataEngine` / `ArtifactSecurityHookHelpers` / `MJArtifactEntityServer` | Request/service-scoped reads + share-permission graphs | Audit all `ResourcePermission`, `ConversationArtifact`, `ArtifactWorkingState`, and anonymous `ArtifactGuestShareLink` access paths (including `Widget Guest` and `Magic Link Baseline`). Author dual-DB `Native/Native` predicates matching `ArtifactSecurityHookHelpers` rules (owner + approved `ResourcePermission` + active guest share link `ScopeResourceID`), set `AllowCaching = false`, and enroll in `SENSITIVE_RLS_ENTITY_NAMES`. |

---

## 3. Standard Per-User Isolation Pattern (Proven in Phase 1)

Every Phase 2 engine refactor must follow `.claude/rules/field-security.md` and the Phase 1 reference implementations (`UserInfoEngine` and `UserRoutineEngine`):

1. **Remove sensitive entities from `BaseEnginePropertyConfig`:** Never pass sensitive entities to `super.Load(configs)` so `BaseEngine.Load()` never loads cross-user rows under the `System` principal.
2. **Client (`ProviderType === 'Network'`) single-user cache + reactivity:**
   - Load readable entities in a single batched `RunView.FromMetadataProvider(md).RunViews(...)` scoped to the signed-in user.
   - Maintain backing arrays in place inside `HandleIndividualBaseEntityEvent(event)` (`save`, `delete`, `remote-invalidate`) and emit `this.emitPropertyChange(propName)` so Angular `ObserveProperty` streams remain reactive with zero polling.
   - Preserve `PermissionConstrainedError` semantics for restricted sessions (`Magic Link Baseline`, `Widget Guest`).
3. **Server (`ProviderType !== 'Network'`) zero shared user state:**
   - Leave user-scoped arrays empty during `Config()` on server providers.
   - Provide explicit `async Load*ForUser(..., contextUser, provider)` methods backed by `RunView.FromMetadataProvider(md)` with `contextUser` passed through so native DB RLS enforces row boundaries on every query.
   - If a hot server read requires caching, key it strictly with `UserScopedCacheKey` (`@memberjunction/global`) and treat a `null` key as non-cacheable.
4. **Dual-DB Native RLS Policy & Verification:**
   - Author SQL Server `FilterText` + verified PostgreSQL `PlatformVariants` classifying **`Native / Native`** across every granted operation (`Read`, `Create`, `Update`, `Delete`).
   - Grant `System` role `1,1,1,1` unfiltered; set `AllowCaching = false` on every enrolled entity.
   - Add immutable ownership triggers (`trg*_ImmutableOwnership`) on user-owned tables.
   - Ship the dual-DB policy migration (`migrations/v6/` + `migrations-pg/v6/` via `pg-migrate-v2`) and verify `sensitiveEngineAudit.test.ts` + full dual-DB integration suites under a non-exempt MJAPI service login.

---

## 4. Recommended Phase 2 Delivery Waves

1. **Wave 2A (Low Risk — Pure `UserID` Ownership):** `MJ: User Favorites`, `MJ: Workspaces`, `MJ: Workspace Items`, `MJ: Dashboard User Preferences`, `MJ: Dashboard User States`.
2. **Wave 2B (Server Security Stores):** `MJ: Credentials`, `MJ: API Key Scopes`.
3. **Wave 2C (Shared/Owner Hybrid Entities):** `MJ: User Views`, `MJ: User View Categories`, `MJ: Dashboards`, `MJ: AI Agent Notes`, `MJ: AI Agent Examples`.
4. **Wave 2D (Artifact Graph & Guest Shares):** `MJ: Artifacts`, `MJ: Artifact Versions`, `MJ: Artifact Working States`, `MJ: Artifact Guest Share Links`.
