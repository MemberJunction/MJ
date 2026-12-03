# Wave 3 (Phase 1b) — `sensitive` Database-Level RLS Enforcement Results

**Branch:** `cos-home-thread/3-phase-1b-sensitive-rls`  
**Related Master Plan PR:** `MemberJunction/MJ#7139` (Master Plan §§4.3, 4.4, 5.2, 9)  
**Rollout Default (W1 — Sponsor Ruled):** `rlsEnforcement.mode = 'off'` on existing-install upgrades (with documented opt-in step); `rlsEnforcement.mode = 'sensitive'` on new installs scaffolded by `@memberjunction/installer`.

---

## 1. Summary of Wave 3 Changes (Push 1 + Push 2)

1. **Migration Hygiene, Rollout Separation & Startup Parity (W1):**
   - `migrations/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.sql` and `migrations-pg/v6/V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.pg.sql` ship **only** the safe database prerequisites:
     1. Provision the `mj_rls_bypass` database role (with PostgreSQL `EXCEPTION WHEN insufficient_privilege` fallback for managed hosts without `CREATEROLE`).
     2. Create all 13 composite and filtered/partial RLS indexes **before** any DML (preventing PostgreSQL `SQLSTATE 55006` pending-trigger-event errors).
     3. Update SQL Server's `trgConversationDetail_AssignSequence` trigger with `WITH (FORCESEEK)` and `__mj_UpdatedAt = GETUTCDATE()` (eliminating a 19-second full-table scan cascade under active DB RLS; see Section 5).
     4. Ensure the built-in `System` role (`D372EE5D-E56D-472C-B2E7-3D26B81548C1`) exists and is assigned only to the built-in `System` user (`ECAFCCEC-6A37-EF11-86D4-000D3A4E707E`).
   - Database RLS policies (`sp_rls_*` / `pol_rls_*`) are **not** created unconditionally in the migration. Instead, they are reconciled (created, updated on rule-hash drift, or dropped cleanly via `GenerateDropEnforcement`) by `mj rls reconcile` / `mj codegen` according to `rlsEnforcement.mode`.
   - New installs scaffolded by `@memberjunction/installer` (`ConfigurePhase.ts`) emit `rlsEnforcement: { mode: 'sensitive' }` in `mj.config.cjs`. Existing installations upgrading keep `mode: 'off'` until the operator opts in (`rlsEnforcement: { mode: 'sensitive' }` + `mj rls reconcile --mode sensitive` using a `mj_rls_bypass` login + non-exempt MJAPI service login).
   - `GenericDatabaseProvider.VerifyRLSEnforcementRuntimeHealth` runs at MJAPI startup on both SQL Server and PostgreSQL, verifying config-vs-DB policy parity, live `@mj-rls-rule-hash:` parity, non-exempt MJAPI login status, and an unstamped read probe against an enforced table. `/healthcheck` remains `{ status: 'ok' }` when healthy and surfaces `{ status: 'degraded', rlsEnforcement: { status, mode } }` when drifted or misconfigured; `rlsEnforcement.strictStartupCheck: true` fails fast on misconfiguration.

2. **Login Separation, CLI Guards & `mj rls reconcile` (W2):**
   - Added login-exemption preflight checks (`packages/MJCLI/src/lib/rls-login-guard.ts` & `packages/CodeGenLib/src/Database/reconcileRLSEnforcement.ts`) to `mj migrate`, `mj sync push`, `mj codegen`, and the new `mj rls reconcile [--mode off|sensitive|all]` command so DDL/metadata tools refuse to run against active DB RLS policies with a non-bypass login.
   - **SQL Server `dbo` note:** SQL Server does not permit adding the built-in `dbo` database user to a user-defined role (`ALTER ROLE [mj_rls_bypass] ADD MEMBER [dbo]` fails). Dedicated migration/CodeGen logins must be mapped to a named database user added to `mj_rls_bypass`, while MJAPI must connect using a separate non-exempt service login (not `db_owner`, not `sysadmin`, and not a member of `mj_rls_bypass`).

3. **Dedicated Support & Compliance Session Keys (W3):**
   - Added dedicated stamped session keys `mj.support_scope_user_id` (`{{SupportScopeUserID}}`) and `mj.support_scope_conversation_id` (`{{SupportScopeConversationID}}`) across `MJCore` (`SupportAccessScope`, `RLS_SESSION_KEYS`, `BuildRLSSessionStamp`, RunView cache fingerprint), `SQLParser` (`RLS_STAMPED_TOKEN_MAP`), `SQLServerDataProvider`, `PostgreSQLDataProvider`, `GenericDatabaseProvider`, and `MJCoreEntitiesServer` (`ConversationReadSecurityHook`, `rowFilterValidation`).
   - Removed the previous reuse of `MagicLinkScope` / `APIKeyActingContext` and the `NIL_UUID` sentinel; verified by regression test that `MagicLinkScope` / `APIKeyActingContext` cannot satisfy Support & Compliance filters.

4. **Readable, Formatted, Commented Generated RLS SQL & Rule-Hash Drift Detection (W5 & Sponsor Readability Ruling):**
   - `SQLServerRLSEnforcementDriver` and `PostgreSQLRLSEnforcementDriver` emit multi-line indented SQL with inline role/filter comments (`/* Role: ... | Filter: ... */`, `/* Bypass role: ... */`, `/* Denied Role(s): ... */`) and deterministic `-- @mj-rls-rule-hash: <sha256>` headers (in SQL Server TVFs/views and PostgreSQL `COMMENT ON POLICY` / `COMMENT ON VIEW`).
   - `ReconcileRLSEnforcement` compares each entity's computed rule hash against live DB metadata (`LoadLiveRLSEnforcementState`) and skips unchanged entities on warm runs (ensuring zero warm-run CodeGen drift).
   - `GenericDatabaseProvider` tracks live runtime mutations to `MJ: Entity Permissions` and `MJ: Row Level Security Filters` (`MarkRLSEntityNeedsReconciliation`), surfacing drifted entities in `VerifyRLSEnforcementRuntimeHealth` and `/healthcheck` until `mj rls reconcile` is run.

5. **Single-Source Filter Generator (W7) & Anchored-Thread Contract (W6):**
   - Added `metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs` as the single source of truth for all 23 sensitive filter definitions across SQL Server and PostgreSQL, enforced by unit test (`sensitiveRLSFilters.test.ts` running `--check`).
   - **W6 — Anchored-thread DB-superset / server-exact boundary:** Database-layer RLS enforces entity-level read permission (`EntityPermission.CanRead = 1`, no `Deny`) for anchored conversations (`AnchorType IS NOT NULL AND LinkedEntityID IS NOT NULL AND LinkedRecordID IS NOT NULL`), which is an intentional **superset** of the server's exact per-record check (`ConversationReadSecurityHook` verifying the caller can read the specific target `(LinkedEntityID, LinkedRecordID)` record). This invariant (`DB ⊇ Server`, `Server === exact`) is explicitly verified in `IT218`.
   - **W8 — Unresolved `{{Acting*}}` fail-closed change:** Unresolved `{{ActingUserID}}` / `{{ActingRoleIDs}}` / `{{SupportScope*}}` tokens fail closed to `(1=0)` by default (`FailClosedOnUnresolvedTokens = true`), documented in `.changeset/phase1b-sensitive-rls.md` and covered by unit tests.

6. **All Five Wave 2b Carry-Overs & Core Alignment:**
   - Apply-time atomic DDL compile check in `CodeGenLib`; zero bound core `__mj` `Application`-layer filters on both SQL Server and PostgreSQL (restored `UI: Own AI Prompt Runs` to agent-run-step scope to preserve Canon D50 `W1B_V4`); feedback stored queries reading registered base views; N-hop mutual cycle detection on PostgreSQL; IS-A parent-field projection in synthetic-row write RLS; `SkipRelationAllowList` for approved saved queries and System-user SQL while keeping full relation allow-listing and forbidden RLS object refusal on non-system caller SQL.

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

> **Query plan note (unfiltered `listFirstPage` on PostgreSQL):** Because `Conversation` and `ConversationDetail` form a 2-hop RLS cycle (`Feedback Reviewer` reads `ConversationDetail` from `Conversation`'s policy while `ConversationDetail` reads `Conversation`), PostgreSQL enforces `Conversation`'s `SELECT` policy through `SECURITY DEFINER` function `fn_rls_conversation_select_check`. When a caller omits `WHERE "UserID" = $1` on 100k rows, PostgreSQL cannot push `UserID` into an index scan across the `SECURITY DEFINER` barrier and scans `Conversation` (~4.5s at 100k rows; SQL Server scans in ~816ms). Callers listing a user's conversations should pass an indexed filter (`WHERE UserID = ...`, which runs in **14.75 ms** on PG and **27.96 ms** on SQL Server). Eliminating the cross-tenant scan for unfiltered shared+owned views is tracked for Wave 4 alongside conversation membership indexing.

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
