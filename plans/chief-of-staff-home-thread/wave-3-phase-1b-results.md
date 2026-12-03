# Wave 3 (Phase 1b) — `sensitive` Database-Level RLS Enforcement Results

**Branch:** `cos-home-thread/3-phase-1b-sensitive-rls`  
**Related Master Plan PR:** `MemberJunction/MJ#7139` (Master Plan §§4.3, 4.4, 5.2, 9)  
**Rollout Default:** `rlsEnforcement.mode = 'sensitive'` (flipped from `'off'` to `'sensitive'`)

---

## 1. Summary of Wave 3 Changes

1. **All 14 Master Plan §5.2 Sensitive Entities Enforced at the Database Layer (SQL Server + PostgreSQL):**
   - Shipped paired, idempotent dual-DB migrations structured with hand-written role bootstrap above 50 blank lines + the standard CodeGen banner + generated RLS policies and 10 genuinely missing non-duplicate composite RLS indexes (live `sys.indexes` / `pg_indexes` + `IDX_AUTO_MJ_FKEY_*` excluded, prefix-pruned, equality columns ordered before range columns, collision-free hashed PG index names):
     - `migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql`
     - `migrations-pg/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.pg.sql`
   - Provisioned `mj_rls_bypass` database role for CodeGen/migrations and built-in `System` role (`D372EE5D-E56D-472C-B2E7-3D26B81548C1`, assigned only to built-in `System` user `ECAFCCEC-6A37-EF11-86D4-000D3A4E707E`) so internal routines and scheduled jobs remain exempt through roles without granting any human role ambient access.
   - Added complete, self-contained dual-DB RLS filter definitions (`metadata/row-level-security-filters/.sensitive-entity-rls-filters.json`, `.agent-channel-rls-filters.json`) and explicit `EntityPermission` bindings (`metadata/entity-permissions/.sensitive-rls-permissions.json`, `.comment-and-suggestion-permissions.json`, `.conversation-branch-permissions.json`, `.chief-of-staff-permissions.json`, `.entity-permissions.json`) covering `Read`, `Create`, `Update`, and `Delete` across all 14 sensitive entities:
     - Owner access (non-anchored guard), active direct Conversation `ResourcePermission` shares with `StartSharingAt`/`EndSharingAt` windows, `AgentChannelParticipant` membership (strictly participant-only), top-level (`ParentID IS NULL`) public/owned/shared `Project` folder inheritance, record/field anchor readability, `Feedback Reviewer` rated conversations/details/ratings (aligned across both App `PreRunView`/`PostRunView` hooks and DB RLS), `Widget Guest` scope and prompt-run isolation, write-side child/rating isolation (`View`-only shares blocked from creating child messages/branches, cross-user `UserID` authorship forgery blocked, rating creation requires accessible parent conversation), and `Support & Compliance` audited single-statement session scope (`AttachServerSecuritySessionScope` with zero ambient access).
     - Bound `Developer` and `Integration` to own/participant RLS filters across `AI Agent Runs`, `AI Agent Run Steps`, `AI Prompt Runs`, `Agent Channels`, and `Agent Channel Participants`; `System` is the sole exempt role across all 14 sensitive entities.

2. **All Five Wave 2b Carry-Overs Completed:**
   - **Apply-time compile check (`CodeGenLib`):** `ReconcileRLSEnforcement` executes each entity's DDL atomically inside a transaction (`applyEntityRLSDDLAtomically`), rolling back and downgrading bound `Native` or `View` filters to `Application` (recording the DB error in `EnforcementAnalysis`) before writing `_rls_enforcement.<Table>.sql` on disk if the database rejects the DDL.
   - **Zero core `__mj` `Application`-layer filters on both SQL Server and PostgreSQL:** Added `metadata/row-level-security-filters/.core-pg-rls-variants.json` providing verified PostgreSQL `PlatformVariants` for all 13 pre-existing core filters (`UI: Own Identity Claims`, `UI: Own or Shared Projects`, `UI: Own Rubric Evaluations`, `UI: Own Rubric Evaluation Scores`, `UI: Own AI Agent Runs`, `UI: Own AI Agent Run Steps`, `UI: Own AI Prompt Runs`, and the 6 `Widget Guest: Own *` filters).
   - **Feedback stored queries moved to registered entity base views:** Updated `list-conversation-detail-feedback*.sql` and `list-conversation-detail-feedback-stats*.sql` (4 files, SQL Server + PostgreSQL) to read `vwConversationDetails`, `vwConversations`, `vwUsers`, `vwAIAgents`, `vwUserRoles`, and `vwRoles` with zero direct base-table references.
   - **PostgreSQL N-hop mutual policy cycle detection, LOB index guard & cross-schema grants (`GenericDatabaseProvider` + `PostgreSQLDataProvider`):** Generalized `RequiresSelfReferenceHelper` in `CompileRLSEntityEnforcementRules` from 1-hop to N-hop cycles on PostgreSQL (breaking `Conversation <-> ConversationDetail <-> ConversationDetailRating` plan-time recursion with `SECURITY DEFINER` helpers owned by `mj_rls_bypass` while keeping non-cyclic cross-table policies inline), excluded unbounded LOB / `NVARCHAR(MAX)` / `TEXT` columns from `RequiredIndexes`, ensured collision-free hashed PG index names within 63 bytes, and granted `USAGE ON SCHEMA` + `SELECT ON ALL TABLES IN SCHEMA` to `mj_rls_bypass` across all referenced schemas.
   - **IS-A parent-field projection & parent-dirty tracking in synthetic-row write RLS (`GenericDatabaseProvider`):** Enabled `includeISAParentFields = true` and parent-dirty field collection across `ISAParent` in `CheckCreateRLS`, `CheckUpdateRLSPostImage`, and `EvaluateSyntheticRowWhereClause` so IS-A child entities (`MJ: Comments`, `MJ: Field Suggestions`, `MJ: Agent Channels`) evaluate inherited parent columns accurately.

3. **Default Rollout Switch Flipped to `'sensitive'` + Base-Class Rollout Helper:**
   - Added `GenericDatabaseProvider.ConfigureRLSEnforcementRollout(config, defaultMode)` and `SQLServerProviderConfigData.RLSEnforcementRolloutConfig` so both SQL Server and PostgreSQL configure rollout mode and session stamping cleanly before `StartupManager.Startup`.
   - Updated default `rlsEnforcement.mode` from `'off'` to `'sensitive'` in `packages/CodeGenLib/src/Config/config.ts`, `packages/MJServer/src/config.ts`, `packages/MJServer/src/index.ts`, `packages/TestingFramework/testing-integration/src/bootstrap.ts`, `packages/TestingFramework/testing-integration/src/IntegrationTestDriver.ts`, and `packages/TestingFramework/CLI/src/lib/mj-provider.ts`.

---

## 2. Enforcement Matrix Across All 14 §5.2 Sensitive Entities

| # | Entity Name | Base Table | SQL Server Layer (R/C/U/D) | PostgreSQL Layer (R/C/U/D) | PG Cycle Helper |
|---|-------------|------------|----------------------------|----------------------------|-----------------|
| 1 | `MJ: AI Agent Run Steps` | `AIAgentRunStep` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 2 | `MJ: AI Agent Runs` | `AIAgentRun` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 3 | `MJ: AI Prompt Runs` | `AIPromptRun` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 4 | `MJ: Agent Channel Participants` | `AgentChannelParticipant` | `View` Read/Create/Update + `Native` Delete | `Native` (`N/N/N/N`) | `SECURITY DEFINER` (1-hop self-ref) |
| 5 | `MJ: Agent Channels` | `AgentChannel` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline (IS-A `_isa_0` join) |
| 6 | `MJ: Comments` | `Comment` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline (IS-A `_isa_0` join) |
| 7 | `MJ: Conversation Artifacts` | `ConversationArtifact` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 8 | `MJ: Conversation Branches` | `ConversationBranch` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 9 | `MJ: Conversation Detail Artifacts` | `ConversationDetailArtifact` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 10 | `MJ: Conversation Detail Attachments` | `ConversationDetailAttachment` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline |
| 11 | `MJ: Conversation Detail Ratings` | `ConversationDetailRating` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | `SECURITY DEFINER` (2-hop cycle) |
| 12 | `MJ: Conversation Details` | `ConversationDetail` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | `SECURITY DEFINER` (2-hop cycle) |
| 13 | `MJ: Conversations` | `Conversation` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | `SECURITY DEFINER` (2-hop cycle) |
| 14 | `MJ: Field Suggestions` | `FieldSuggestion` | `Native` (`N/N/N/N`) | `Native` (`N/N/N/N`) | Inline (IS-A `_isa_0` join) |

---

## 3. Core MJ Classifier Audit (Post-Wave 3)

Running `@memberjunction/sql-parser`'s `ClassifyRLSFilterRecord` across every bound core `__mj` `MJ: Row Level Security Filters` record after Wave 3 metadata sync:

| Platform | `Native` | `View` | `Application` (Bound Core) | Unbound (`Unverified`) |
|----------|----------|--------|----------------------------|------------------------|
| SQL Server | 54 | 4 | **0** | 3 |
| PostgreSQL | 57 | 1 | **0** | 3 |

*(Zero bound core `__mj` RLS filters remain at `Application` on either database platform.)*

---

## 4. Dual-DB Live Verification Results (`IT216` + `IT217` + `IT218`)

All three integration bundles were verified live under Wave 3 (`mode: 'sensitive'`) against BOTH isolated migration-built databases (**SQL Server 2022** and **PostgreSQL 16**):

| Suite | Checks | SQL Server 2022 | PostgreSQL 16 | Notes |
|-------|--------|-----------------|---------------|-------|
| `IT218` (`phase1b-sensitive-rls`, `PS1`–`PS6`) | 6 | **6 passed, 0 failed** | **6 passed, 0 failed** | All 14 entities × 9 read paths (`PS1`), unstamped=0 & pool interleaving (`PS2`), SP write isolation, rating/View-only-share/authorship/WidgetGuest write regressions & readback (`PS3`), **126/126 real App-vs-DB parity cells** across 14 entities × 9 personas via dedicated `mj_rls_bypass` provider (`PS4`), 0 core `Application` filters & base-view feedback queries (`PS5`), `System` role exemption & forbidden RLS object refusal (`PS6`) |
| `IT216` (`conversation-read-hardening`, `CRH1`–`CRH12`) | 12 | **12 passed, 0 failed** | **12 passed, 0 failed** | Zero regressions under active DB RLS including audited single-statement Support & Compliance scoping (`CRH11`) (Master Plan §9 Frozen Test 7) |
| `IT217` (`native-rls-proof-slice`, `NRP1`–`NRP11`) | 11 | **11 passed, 0 failed** | **11 passed, 0 failed** | Zero regressions including `NRP6` (`Mode === 'sensitive'` + stamping enabled) and `NRP11` S3b cross-table non-cyclic inline intersection |
| **Combined Total** | **29** | **29 passed, 0 failed** | **29 passed, 0 failed** | **100% dual-DB parity** |

---

## 5. Open Follow-Up Work (Tracked for Subsequent Waves)

- **Open App PostgreSQL RLS filter variants (Wave 6 — `bizapps-tasks` & `bizapps-software-factory`):** The 9 pre-existing Tasks/Software Factory Open App RLS filters identified in Wave 2b (`wave-2b-enforcement-results.md`) live outside the core `MJ` repository and will receive PostgreSQL `PlatformVariants` in Wave 6 alongside the Tasks workstream.
- **Wave 4 follow-ups:** `TotalRowCountIsLowerBound` transport survival over GraphQL/REST and `"N+"` UI indicator in conversation list; typed namespace keys for `GetServerRequestCache`.
