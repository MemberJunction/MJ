# Wave 3 (Phase 1b) — `sensitive` Database-Level RLS Enforcement Results

**Branch:** `cos-home-thread/3-phase-1b-sensitive-rls`  
**Related Master Plan PR:** `MemberJunction/MJ#7139` (Master Plan §§4.3, 4.4, 5.2, 9)  
**Rollout Default (W1 — Sponsor Ruled):** `rlsEnforcement.mode = 'off'` on existing-install upgrades (with documented opt-in step); `rlsEnforcement.mode = 'sensitive'` on new installs scaffolded by `@memberjunction/installer`.

---

## 1. Summary of Wave 3 Changes (Push 1 + Push 2 + Push 3)

1. **Migration Hygiene, Rollout Separation & Startup Parity (W1):**
   - `migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql` and `migrations-pg/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.pg.sql` ship **only** the safe database prerequisites:
     1. Provision the `mj_rls_bypass` database role (with PostgreSQL `EXCEPTION WHEN insufficient_privilege` fallback for managed hosts without `CREATEROLE`), plus SQL Server's least-privilege loginless `mj_rls_trigger_exec` user (granted `SELECT, UPDATE` on `ConversationDetail` only, member of `mj_rls_bypass`).
     2. Create all 13 composite and filtered/partial RLS indexes **before** any DML (plain DDL without existence guards on SQL Server; preventing PostgreSQL `SQLSTATE 55006` pending-trigger-event errors).
     3. Update SQL Server's `trgConversationDetail_AssignSequence` trigger with `WITH EXECUTE AS N'mj_rls_trigger_exec'`, `WITH (FORCESEEK)`, and `__mj_UpdatedAt = GETUTCDATE()`, and PostgreSQL's `trgConversationDetail_AssignSequence_func()` with `SECURITY DEFINER SET search_path = __mj, pg_temp` — ensuring `MAX(Sequence)` always spans all rows of the conversation and an Edit-sharee inserting a `UserID = NULL` agent reply never conflicts with `UI`'s `UPDATE` RLS block predicate.
     4. Ensure the built-in `System` role (`D372EE5D-E56D-472C-B2E7-3D26B81548C1`) exists and is assigned only to the built-in `System` user (`ECAFCCEC-6A37-EF11-86D4-000D3A4E707E`).
   - Database RLS policies (`sp_rls_*` / `pol_rls_*`) are **not** created unconditionally in the migration. Instead, they are reconciled by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode` in `mj.config.cjs`:
     - **Config/DB consistency:** `mj rls reconcile --mode <sensitive|all>` refuses to diverge from `mj.config.cjs` and prints the exact `rlsEnforcement: { mode: '...' }` line to update first. The sole exception is `mj rls reconcile --mode off`, which is permitted as an explicit recovery/rollback tool.
     - **No side-effect drops in CodeGen:** `mj codegen` runs reconciliation with `AllowDropPolicies: false` and stops with an explicit error if live RLS policies exist while `rlsEnforcement.mode` is `'off'`. Only explicit `mj rls reconcile --mode off` drops live protection.
   - New installs scaffolded by `@memberjunction/installer` (`ConfigurePhase.ts`) emit `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs`. Existing installations upgrading keep `mode: 'off'` until the operator opts in by updating `mj.config.cjs` to `rlsEnforcement: { mode: 'sensitive' }` and running `mj rls reconcile` using a `mj_rls_bypass` login (with a separate non-exempt MJAPI service login).
   - `GenericDatabaseProvider.VerifyRLSEnforcementRuntimeHealth` runs at MJAPI startup on both SQL Server and PostgreSQL, verifying config-vs-DB policy parity, live `@mj-rls-rule-hash:` parity, non-exempt MJAPI login status, and an unstamped read probe against populated enforced tables (reporting `UnstampedProbeStatus: 'inconclusive'` when all checked enforced tables are empty rather than `'passed'`). **`strictStartupCheck` defaults to `true` whenever `rlsEnforcement.mode !== 'off'`** (making an exempt MJAPI login, failed unstamped probe, or missing policies fatal at startup unless explicitly opted out via `strictStartupCheck: false`). `/healthcheck` remains `{ status: 'ok' }` when healthy and surfaces `{ status: 'degraded', rlsEnforcement: { status, mode } }` when drifted or misconfigured.

2. **Login Separation, Consolidated Catalog Introspection & `mj rls reconcile` (W2):**
   - Consolidated live RLS catalog & login-exemption introspection into ONE canonical provider method per dialect (`SQLServerDataProvider.IntrospectLiveRLSEnforcementState` / `IntrospectLiveRLSEnforcementStateWithRunner` and `PostgreSQLDataProvider.IntrospectLiveRLSEnforcementState` / `IntrospectLiveRLSEnforcementStateWithRunner`), called by `GenericDatabaseProvider.VerifyRLSEnforcementRuntimeHealth`, `CodeGenLib/reconcileRLSEnforcement.ts`, and `MJCLI/src/lib/rls-login-guard.ts`.
   - First-enable guard checks login exemption **before** creating any policies (even when 0 policies currently exist) so a non-exempt login cannot create policies that lock out subsequent `migrate`, `sync push`, and `codegen` runs. Failed catalog inspection fails the command rather than silently assuming empty state.
   - **SQL Server `dbo` note:** SQL Server does not permit adding the built-in `dbo` database user to a user-defined role (`ALTER ROLE [mj_rls_bypass] ADD MEMBER [dbo]` fails). Dedicated migration/CodeGen logins must be mapped to a named database user added to `mj_rls_bypass`, while MJAPI must connect using a separate non-exempt service login (not `db_owner`, not `sysadmin`, and not a member of `mj_rls_bypass`).

3. **Dedicated Support & Compliance Session Keys (W3):**
   - Added dedicated stamped session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`) across `MJCore` (`SupportAccessScope`, `RLS_SESSION_KEYS`, `BuildRLSSessionStamp`, RunView cache fingerprint), `SQLParser` (`RLS_STAMPED_TOKEN_MAP`), `SQLServerDataProvider`, `PostgreSQLDataProvider`, `GenericDatabaseProvider`, and `MJCoreEntitiesServer` (`ConversationReadSecurityHook`, `rowFilterValidation`).
   - Removed the previous reuse of `MagicLinkScope` / `APIKeyActingContext` and the `NIL_UUID` sentinel; verified by regression test that `MagicLinkScope` / `APIKeyActingContext` cannot satisfy Support & Compliance filters.

4. **Readable, Formatted, Commented Generated RLS SQL & Rule-Hash Drift Detection (W5 & Sponsor Readability Ruling):**
   - `SQLServerRLSEnforcementDriver` and `PostgreSQLRLSEnforcementDriver` emit multi-line indented SQL with inline role/filter comments (`/* Role: ... | Filter: ... */`, `/* Bypass role: ... */`, `/* Denied Role(s): ... */`) and deterministic `-- @mj-rls-rule-hash: <sha256>` headers (in SQL Server TVFs/views and PostgreSQL `COMMENT ON POLICY` / `COMMENT ON VIEW`).
   - `ReconcileRLSEnforcement` compares each entity's computed rule hash against live DB metadata (`LoadLiveRLSEnforcementState`) and skips unchanged entities on warm runs (ensuring zero warm-run CodeGen drift).
   - `GenericDatabaseProvider` tracks live runtime mutations to `MJ: Entity Permissions` and `MJ: Row Level Security Filters` (`MarkRLSEntityNeedsReconciliation` using strongly-typed entity properties), surfacing drifted entities in `VerifyRLSEnforcementRuntimeHealth` and `/healthcheck` until `mj rls reconcile` is run.

5. **Single-Source Filter Generator (W7) & Anchored-Thread Contract (W6):**
   - Added `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` as the single source of truth for all 23 sensitive filter definitions across SQL Server and PostgreSQL, enforced by unit test (`sensitiveRLSFilters.test.ts` running `--check`).
   - **W6 — Anchored-thread DB-superset / server-exact boundary:** Database-layer RLS enforces entity-level read permission (`EntityPermission.CanRead = 1`, no `Deny`) for anchored conversations (`AnchorType IS NOT NULL AND LinkedEntityID IS NOT NULL AND LinkedRecordID IS NOT NULL`), which is an intentional **superset** of the server's exact per-record check (`ConversationReadSecurityHook` verifying the caller can read the specific target `(LinkedEntityID, LinkedRecordID)` record). This invariant (`DB ⊇ Server`, `Server === exact`) is explicitly verified in `IT218`.
   - **W8 — Unresolved `{{Acting*}}` fail-closed change:** Unresolved `{{ActingOrganizationID}}`, `{{ActingPersonID}}`, `{{ActingScopeID}}`, `{{ActingCompanyIDs}}`, and `{{SupportScope*}}` tokens fail closed to `(1=0)` by default (`FailClosedOnUnresolvedTokens = true`), matching `.changeset/phase1b-sensitive-rls.md` and `rlsFilterClassifier.ts` and covered by unit tests.

6. **All Five Wave 2b Carry-Overs & Core Alignment:**
   - Apply-time atomic DDL compile check in `CodeGenLib`; zero bound core `__mj` `Application`-layer filters on both SQL Server and PostgreSQL (restored `UI: Own AI Prompt Runs` to agent-run-step scope to preserve Canon D50 `W1B_V4`); feedback stored queries reading registered base views; N-hop mutual cycle detection on PostgreSQL; IS-A parent-field projection in synthetic-row write RLS.
   - **`SkipRelationAllowList` for `Approved` saved queries:** Only `Owner`-type users or holders of the audited `Queries: Approve` authorization (default seeded roles: `Developer` and `Integration` — **not** `UI`, enforced fail-closed by `UserCanApproveQueries()` in `@memberjunction/core-entities`) can set a saved query to `Status = 'Approved'`. Even when `SkipRelationAllowList: true` is set for `Approved` queries, `SafetyGate.AssertSafeToExecute` continues to enforce `IsReadOnlyQuery`, `FindForbiddenFunctionCalls`, and `FindForbiddenRLSObjectReferences` — refusing `*_Unfiltered` views, `fn_rls_*` functions, and RLS-protected base tables on both SQL Server and PostgreSQL (verified by unit test in `rlsEnforcementDriver.test.ts`).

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

## 3. W4 Dual-DB Predicate Cost Benchmark (100k Conversations, 500k Details, 500k Prompt Runs, 1,000 Users)

Measured on isolated Docker containers (**SQL Server 2022** and **PostgreSQL 16**) using a non-exempt service login with stamped session identity for a regular `UI` user owning 100 conversations out of 100,000, after `UPDATE STATISTICS` / `ANALYZE`.

### Optimizations Driven Directly by W4 Benchmarking
1. **SQL Server `insertDetail` (19,024 ms → 27.04 ms, 704× speedup):** Under live DB RLS, `trgConversationDetail_AssignSequence`'s `UPDATE cd ... FROM ConversationDetail cd JOIN batch` chose a full 500,000-row scan before joining to `inserted`, then cascaded into `trgUpdateConversationDetail` (a second 500,000-row scan). Adding `WITH (FORCESEEK)` and `cd.[__mj_UpdatedAt] = GETUTCDATE()` in `trgConversationDetail_AssignSequence` eliminated both scans with zero security relaxation.
2. **SQL Server `fn_rls_*` sargability (`listFirstPage` 2,742 ms → 816 ms, `openConversation` 91.66 ms → 16.71 ms):** Removed the `CASE WHEN (...) THEN 1 ELSE 0 END = 1` wrapper around `WHERE` predicates and replaced per-row `EXISTS (SELECT 1 FROM STRING_SPLIT(...))` TVF calls with pure scalar `CHARINDEX(N',<role>,', ...)` checks.
3. **PostgreSQL `openConversation` (1,885 ms → 15.33 ms, 123× speedup; EXPLAIN actual 4.23 ms / 174 buffers vs 21,788 buffers) & `insertDetail` (362 ms → 4.42 ms, 82× speedup):** Rewrote child-table filters in `generate-sensitive-rls-filters.mjs` from uncorrelated `ConversationID IN (SELECT c.ID FROM Conversation c WHERE ...)` to correlated `EXISTS (SELECT 1 FROM Conversation c WHERE c.ID = ConversationID AND (...))`, letting PostgreSQL seek `PK_Conversation_ID` directly instead of scanning all 100,000 conversations per detail row.
4. **Targeted Indexes:** Added `IDX_RLS_Conversation_UserID_CreatedAt`, filtered/partial `IDX_RLS_ConversationDetail_Rated_ConversationID` (`WHERE UserRating IS NOT NULL`), and `IDX_RLS_ResourcePermission_Type_Status_RecordID` (expression index on `LOWER("ResourceRecordID")` for PG).

### Final Measured Latencies (Median ms, 10 warm iterations)

| Operation (Scale: 100k Convs / 500k Details / 500k Prompt Runs) | SQL Server 2022 (RLS Off) | SQL Server 2022 (RLS On — Pre-Opt) | SQL Server 2022 (RLS On — Final) | PostgreSQL 16 (RLS Off) | PostgreSQL 16 (RLS On — Pre-Opt) | PostgreSQL 16 (RLS On — Final) |
|---|---:|---:|---:|---:|---:|---:|
| **List first page (`WHERE UserID = @uid`, 25 rows — Explorer sidebar)** | 2.10 ms | — | **27.96 ms** | 3.67 ms | 14.48 ms | **14.75 ms** |
| **List first page (unfiltered across all 100k rows, 25 rows)** | 1.54 ms | 2,742.20 ms | **816.06 ms** | 3.98 ms | 4,938.33 ms | **4,535.16 ms** *(see note)* |
| **Open conversation (`vwConversationDetails` by `ConversationID`, 5 rows)** | 2.24 ms | 91.66 ms | **16.71 ms** | 2.18 ms | 1,885.18 ms | **15.33 ms** *(EXPLAIN: 4.23 ms, 174 bufs)* |
| **Insert `ConversationDetail` (rolled back per iter)** | 3.04 ms | 19,024.13 ms | **27.04 ms** | 1.71 ms | 362.24 ms | **4.42 ms** |
| **Insert `AIPromptRun` (rolled back per iter)** | 2.36 ms | 23.61 ms | **16.80 ms** | 1.84 ms | 1.75 ms | **2.16 ms** |

### Real Application `RunView` Benchmarks (Full Server Stack: `ConversationReadSecurityHook` + `ResourcePermissionEngine` + Active DB RLS, `UI` User + 10 Role-Based Shares, 100k Convs / 500k Details / 1,000 Users, 11 warm iterations)

During Review 2 verification, measuring real `RunView` through `PostgreSQLDataProvider` surfaced a **13,040 ms** planner collapse caused by two ANDed multi-branch `OR` subquery trees (`ReadRLSFilter` + `ServerSecurityPredicate` with inline `AgentChannelParticipant`/`Project` subqueries) preventing PostgreSQL `BitmapOr` index pushdown across `vwConversations`. Fixing both at the root — pre-resolving `AgentChannelParticipant` and accessible `Project` IDs into flat `IN (...)` lists (omitting empty branches) in `ConversationSqlPredicateBuilder`, and opting `ConversationReadSecurityHook`'s exact predicate into skipping the redundant app-layer role filter under verified DB RLS — reduced PostgreSQL Explorer first-page `RunView` from **13,040 ms → 145.62 ms (90× faster)**.

> **Explicit Security Trade-off:** When database enforcement is verified, the app-layer role filter is not applied to conversation reads. This skip requires positive proof on every read: a non-null `healthy` `RLSEnforcementHealthReport`, non-exempt login, `UnstampedProbeStatus === 'passed'`, the entity in neither `MissingEntities` nor `DriftedEntities` nor runtime `GetRLSEntitiesNeedingReconciliation()`, an explicit `SubsumesRoleFilter: true` opt-in set only by `ConversationReadSecurityHook`'s exact predicate, and every active `ReadRLSFilter` on the caller belonging to the built-in conversation filter allow-list. In every other case — null report, exempt login, drifted/missing entity, custom role with a narrower filter, API-key row filter, or any non-conversation hook — the app-layer role filter stays active (slower and correct).

| Real `RunView` Path (`UI` User + 10 Role-Based Edit Shares) | SQL Server 2022 Median (p95) | PostgreSQL 16 Median (p95) |
|---|---:|---:|
| **Explorer unfiltered Entity Data Grid** (`MJ: Conversations`, `MaxRows=50`, `OrderBy=__mj_CreatedAt DESC`) | **136.74 ms** (208.61 ms) | **145.62 ms** (176.83 ms) *(down from 13,040 ms)* |
| **Explorer unfiltered `count_only`** (`MJ: Conversations`, `ResultType=count_only`) | **47.26 ms** (73.04 ms) | **65.18 ms** (81.22 ms) |
| **`ConversationEngine` workspace load** (`MJ: Conversations`, own+shared filter, `MaxRows=100`, `OrderBy=IsPinned DESC, __mj_UpdatedAt DESC`) | **107.42 ms** (164.15 ms) | **89.07 ms** (111.18 ms) |
| **Role-sharee opening shared conversation** (`MJ: Conversation Details`, `ExtraFilter=ConversationID=...`, `OrderBy=Sequence ASC`) | **45.88 ms** (74.75 ms) | **89.90 ms** (143.85 ms) |

### Audit of Shipped `MJ: Conversations` Callers (Unfiltered First-Page Scan Analysis)

Every shipped application path that queries `MJ: Conversations` routes through `RunView` and therefore through `ConversationReadSecurityHook` (`BuildConversationReadableSqlPredicate`), which attaches the pre-resolved index-seekable `ServerSecurityPredicate` before SQL execution:

| Shipped Caller | Path | ExtraFilter / Scoping | Can Trigger Bare Unfiltered 100k DB Scan? |
|---|---|---|---|
| **MJ Explorer Entity Data Grid, Search, Counts, Exports** | `GenericDatabaseProvider.RunView` | Unfiltered caller → `ConversationReadSecurityHook` attaches pre-resolved `UserID = ... OR ID IN (...)` (`BitmapOr` / Index Seek) | **No** (136.7 ms SS / 145.6 ms PG) |
| **Explorer Conversations Workspace (`ConversationEngine`)** | `packages/MJCoreEntities/src/engines/conversations.ts` | Explicit `EnvironmentID` + `UserID` + shared IDs + `ServerSecurityPredicate` | **No** (107.4 ms SS / 89.1 ms PG) |
| **MobileApp Conversations List & Thread View** | `packages/MobileApp/src/data/services/conversations.ts` | Explicit `(UserID='...' OR UserID IS NULL)` + `ServerSecurityPredicate` | **No** |
| **Component Studio / Form Builder / Dashboard / LiveKit / Realtime Transcripts** | `packages/Angular/Explorer/**` | Explicit `UserID=...`, `ID=...`, or `Type='Meeting Room'` + `ServerSecurityPredicate` | **No** |
| **Artifact Anchored Comments (Markdown / Spreadsheet / Slide Deck)** | `packages/Angular/Generic/artifacts/**` | Explicit `LinkedEntityID=... AND LinkedRecordID=... AND AnchorType=...` + `ServerSecurityPredicate` | **No** |
| **Direct raw SQL / Saved Queries bypassing `RunView`** | Custom SQL against `vwConversations` without `WHERE` | Protected by native DB RLS; raw unfiltered scans cost 816 ms SS / 4.5 s PG at 100k rows | **Only custom raw SQL** (no shipped UI/API path) |

---

## 4. Core MJ Classifier Audit (Post-Wave 3)

Running `@memberjunction/sql-parser`'s `ClassifyRLSFilterRecord` across every bound core `__mj` `MJ: Row Level Security Filters` record:

| Platform | `Native` | `View` | `Application` (Bound Core) | Unbound (`Unverified`) |
|----------|----------|--------|----------------------------|------------------------|
| SQL Server | 54 | 4 | **0** | 3 |
| PostgreSQL | 57 | 1 | **0** | 3 |

---

## 5. Dual-DB Live Verification Results (`IT216` + `IT217` + `IT218` + `W1B_V4`)

Verified live against BOTH isolated migration-built databases (**SQL Server 2022** and **PostgreSQL 16**):
- `IT218` (`phase1b-sensitive-rls`, `PS1`–`PS6`): Setup reconciles all 14 sensitive policies live and Teardown drops them cleanly via `GenerateDropEnforcement` (W1); covers all 14 entities × 9 read paths (`PS1`), unstamped=0 & pool interleaving (`PS2`), SP write isolation & regressions (`PS3`), 126/126 real App-vs-DB parity cells (`PS4`), W3 SupportScope anti-spoof & W6 anchored-thread DB-superset / server-exact invariant (`PS5`), W2 `VerifyRLSEnforcementRuntimeHealth` on both non-exempt and bypass logins + System exemption (`PS6`).
- `IT216` (`conversation-read-hardening`), `IT217` (`native-rls-proof-slice`), `W1B_V4` (Canon D50 prompt-run scoping), and `video-data-snapshot` (`VDS1`): all verified green.
