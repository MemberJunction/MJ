# Wave 2a — Native RLS Proof Slice Results (Master Plan §4.2)

This record captures the live empirical measurements, unstamped-caller census, direct-pool audit, and risk-table resolutions from **Wave 2a** (`cos-home-thread/2a-rls-proof-slice`, linked to `MJ#7139`), executed via `IT217 - Native RLS Proof Slice` (`native-rls-proof-slice`, checks `NRP1`–`NRP10`) and a cold-boot full-workload server census against fresh migration-built **SQL Server 2022** and **PostgreSQL 16** instances using real non-bypass shared service logins, real `max: 2` / `max: 10` connection pools, and real bypass roles.

- **Database Migrations in Wave 2a:** **0** (all proof-slice tables, views, routines, policies, logins, and roles are created inside an isolated run-scoped schema `rls_proof_<tag>` during `IT217` setup and dropped cleanly during teardown; verified 0 leftover objects on both engines).
- **Default State:** `GenericDatabaseProvider.EnableRLSSessionStamping = false` (switched **OFF** by default).

---

## 1. Master Plan §4.2 Risk Table — Measured Resolution

| # | Risk / Question (§4.2) | What Wave 2a Proved Live | SQL Server 2022 Evidence | PostgreSQL 16 Evidence | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | **Shared non-bypass login & pooled connection reuse under concurrent multi-user load** | 40 interleaved concurrent queries across 5 distinct user personas over a forced `max: 2` connection pool (alternating view & direct base table reads) produce **0 cross-user bleed**. | `NRP1` PASS (77.5 ms; 40/40 exact matches; `EXEC sp_set_session_context @read_only = 0` overwrites all 8 keys in the same batch). | `NRP1` PASS (27.3 ms; 40/40 exact matches; folded 1-RTT `BEGIN; SELECT set_config(..., true);` -> query -> `COMMIT`). | **PROVEN** |
| 2 | **Unstamped / forgotten `contextUser` paths & internal skip-mode hygiene** | Unstamped query after User A on `max: 2` pool returns **0 rows (fail-closed)** and invokes `OnUnstampedRLSStatement(callerLabel)`. Removed public `skipRLSSessionStamp` in favor of internal Symbol `MarkInternalRLSSessionStampSkip`; SQL Server still clears all 8 `SESSION_CONTEXT` keys on non-DDL / `'clear-only'` skipped calls (verified live -> **0 rows** after User A). Ambient ALS (`RunWithUser`) catches helper calls; `RunWithoutUser` masks outer context; System user does not escalate on non-exempt tables. | `NRP2` PASS (20.3 ms; 0 rows unstamped, 0 rows on internal clear-only skipped read after User A, exact `NRP2_MISSED_PATH_PROBE` label captured). | `NRP2` PASS (7.7 ms; 0 rows unstamped, exact `NRP2_MISSED_PATH_PROBE` label captured; PG 16 `set_config(..., NULL, true)` resets to `''` -> handled via `NULLIF(current_setting(..., true), '')`). | **PROVEN** |
| 3 | **CRUD saves (`spCreate`/`spUpdate`) reading back through base view under simultaneous read + write policies** | Owner `spCreate` and `spUpdate` succeed and return the saved row via `vwProofItem`. Cross-user `INSERT`, cross-user `UPDATE`, cross-tenant owner reparenting (`UPDATE OwnerUserID`), and cross-user `DELETE` are all blocked by the DB engine. | `NRP3` PASS (54.8 ms; `FILTER PREDICATE` + 4 `BLOCK PREDICATE` clauses `AFTER INSERT`, `BEFORE/AFTER UPDATE`, `BEFORE DELETE` with `SCHEMABINDING`). | `NRP3` PASS (11.4 ms; `FOR SELECT/INSERT/UPDATE/DELETE` policies + `SECURITY INVOKER` routines + `security_invoker = true, security_barrier = true` view). | **PROVEN** |
| 4 | **Multi-persona App-vs-DB parity** | Pure-TS app evaluator matches live DB RLS row sets 100% across all 9 personas (User A, User B, multi-role OR Analyst, exempt role, magic-link scoped guests A & B, unscoped magic-link guest, impersonated User A, unstamped null) on both views and direct base tables. | `NRP4` PASS (26.6 ms; 18/18 view + base-table assertions exact). | `NRP4` PASS (17.4 ms; 18/18 view + base-table assertions exact). | **PROVEN** |
| 5 | **Caller-SQL identity-tampering attacks** | `ClientClauseScreen`, `IsReadOnlyQuery`, and `FindForbiddenFunctionCalls` refuse every session-mutating vector — including SQL Server unseparated `REVERT`/`SETUSER` and PostgreSQL Unicode-escaped `U&"\0073et_config"` / `UESCAPE` smuggling — plus live pool containment confirms no carryover. | `NRP5` PASS (12.6 ms; 7/7 attack vectors refused + live overwrite verified). | `NRP5` PASS (4.7 ms; 8/8 attack vectors refused + `readOnlyTransaction` rollback verified). | **PROVEN** |
| 6 | **Bypass role for CodeGen/migrations & PostgreSQL table-owner gotcha** | Non-bypass MJAPI login enforces RLS even when it **owns** the table on PostgreSQL (`FORCE ROW LEVEL SECURITY` verified live via `pg_class.relforcerowsecurity`), while dedicated bypass login (`BYPASSRLS` on PG; bypass DB role on SQL Server) reads all rows with zero user stamp. Default `EnableRLSSessionStamping` remains `false`. | `NRP6` PASS (6.4 ms; `IS_ROLEMEMBER(bypass)=0` -> 3 rows; bypass login -> 6/6 rows). | `NRP6` PASS (2.5 ms; `owner = svcRole`, `relforcerowsecurity = true` -> 3 rows; `BYPASSRLS` login -> 6/6 rows). | **PROVEN** |
| 7 | **PostgreSQL & SQL Server latency (loopback, `~2 ms` LAN RTT proxy, and warmed pool saturation)** | Folded PG `BEGIN` + `set_config` into **1 RTT** (4 -> 3 RTTs total for standalone PG pool queries). Measured 150 single + 50 5-query batches on loopback, 60 single + 25 5-query batches over an in-process `~2 ms` RTT TCP proxy, plus warmed 20-parallel-views on a `max: 10` pool. | Loopback: single `1.63 -> 1.81 ms` (`+0.18 ms`), batch `2.26 -> 1.66 ms`. `~2 ms` RTT proxy: single `7.34 -> 8.06 ms` (`+0.72 ms`, 0 extra RTTs), batch `7.92 -> 8.13 ms`; warmed saturation `19.67 -> 22.45 ms` (20/20, 0 timeouts). | Loopback: single `0.54 -> 1.34 ms` (`+0.80 ms`), batch `1.06 -> 1.86 ms` (`+0.80 ms`). `~2 ms` RTT proxy: single `3.21 -> 9.68 ms` (`+6.47 ms`, 3 vs 1 RTT), batch `6.49 -> 9.63 ms` (`+3.14 ms`, `~0.63 ms`/query); warmed saturation `7.58 -> 22.67 ms` (honest 3× RTT ratio, 20/20, 0 timeouts). | **WITHIN BUDGET** |
| 8 | **Known native RLS boundaries (non-`LEAKPROOF` / error side-channels)** | Confirmed live that PostgreSQL `security_barrier` + RLS prevents a divide-by-zero predicate from firing on hidden rows, while SQL Server's inline TVF predicate can allow an error side-channel (0 rows returned, error thrown). | `NRP8` PASS (`ThrewError = true, RowCount = 0` — documented boundary). | `NRP8` PASS (`ThrewError = false, RowCount = 3` — barrier prevented pushdown). | **DOCUMENTED & VERIFIED** |
| 9 | **Shared-cache poisoning prevention** | Real `BaseEngine` subclass (`Nrp9ProofSharedCacheEngine`) invoked via `Config(true, Alice, ServiceProvider)` inside Alice's active ambient request resolves System via `DatabaseWellKnownUserSource -> UserCache`, loads all 7 rows under System identity, and preserves Alice's outer 3-row scope. | `NRP9` PASS (8.9 ms; 7/7 cache rows loaded; Alice outer scope preserved at 3/3). | `NRP9` PASS (6.0 ms; 7/7 cache rows loaded; Alice outer scope preserved at 3/3). | **PROVEN** |
| 10 | **Real MJ server unstamped-caller census (cold boot through live workloads)** | Enabled `EnableRLSSessionStamping = true` **before** `provider.Config(...)` and exercised cold boot, `UserCache`, `ProviderBase.Refresh`, `ResourcePermissionEngine`, `AIEngine`, `RunView`, entity Save/Delete, `MJAIAgentRunEntity` create/save/delete, `ConfigureFromGlobalSync` per-request provider inheritance, `SchedulingEngine.ExecuteScheduledJobs`, and `RunAfterCommit`/`RunDetached` on both engines. | `NRP10` PASS (988.8 ms) + cold-boot census: **0 unstamped labels**. | `NRP10` PASS (525.6 ms) + cold-boot census: **0 unstamped labels**. | **PROVEN** |

---

## 2. Real MJ Server Unstamped-Caller Census (Before vs. After Binding)

Running with `EnableRLSSessionStamping = true` and `OnUnstampedRLSStatement` enabled from **true cold boot** (before `provider.Config(...)`) through live `UserCache`, metadata reload, `BaseEngine` loads, `RunView` reads, entity `Save`/`Delete`, `MJAIAgentRunEntity` lifecycle, `SchedulingEngine.ExecuteScheduledJobs`, and `RunAfterCommit`/`RunDetached` surfaced every previously unstamped server path:

| Caller / Code Path | Unstamped Before Fix? | Exact Fix Applied in Wave 2a | Unstamped After Fix (SQL Server & PG) |
| --- | --- | --- | --- |
| `DatabaseWellKnownUserSource.querySystemUser()` (cold-boot System user lookup) | **Yes** (passed no `contextUser`) | Stamps explicit bootstrap System `UserInfo` (`SystemUserID`) during initial query (`packages/GenericDatabaseProvider/src/DatabaseWellKnownUserSource.ts`). | **0** |
| `UserCache.LoadUsers()` & `UserCache.readDatabaseStamp()` | **Yes** (and risked inheriting end-user ALS on lazy refresh or lacking roles on cold boot) | Resolves System user (including real `UserRoles` via `WellKnownUserSource` on cold boot when stamping is active) and wraps in `RLSSessionContext.Instance.RunWithUser(systemUser, ...)` (`packages/GenericDatabaseProvider/src/UserCache.ts`). | **0** |
| `ProviderBase.ReadRemoteMetadataTimestamps()` (`GetDatasetStatusByName` SQL + batch) | **Yes** (2 cold-boot unstamped calls on both SQL Server and PG, plus staleness-oracle poisoning risk) | Added `resolveMetadataSystemUser()` and wrapped `GetDatasetStatusByName` in `RLSSessionContext.Instance.RunWithUser(metadataLoadUser, ...)` (`packages/MJCore/src/generic/providerBase.ts`). | **0** |
| `ProviderBase.GetAllMetadata()`, `reloadScopedMetadata()`, `GetAndCacheDatasetByName()` | **Yes** (on lazy refresh during restricted request, risked metadata poisoning; `GetAndCacheDatasetByName` dropped `contextUser` on status check) | Bound explicit System user via `RLSSessionContext.Instance.RunWithUser` on metadata loads and forwarded `contextUser`/`providerToUse` to `GetDatasetStatusByName` (`packages/MJCore/src/generic/providerBase.ts`). | **0** |
| `BaseEngine.Load()` & `BaseEngine.LoadSingleConfig()` (all server-side engines: `ResourcePermissionEngine`, `AIEngine`, `SchedulingEngineBase`, etc.) | **Yes** (lazy engine load inside end-user request inherited ambient user) | Wrapped `LoadConfigs`/`AdditionalLoading`/`LoadSingle*Config` in `RLSSessionContext.Instance.RunWithUser(effectiveUser, ...)` using resolved System user (`packages/MJCore/src/generic/baseEngine.ts`). | **0** |
| `DatabaseProviderBase.Save()` & `Delete()` + `GenericDatabaseProvider.RunAfterCommit()` / `ScheduleAfterCommit()` (`RunDetached`) | **Yes** (pre-auth webhook / background `Save`/`Delete` had no ambient ALS, and deferred post-commit callbacks lost caller ALS) | Bound `user` in `DatabaseProviderBase.Save`/`Delete` when no ambient user is active (`packages/MJCore/src/generic/databaseProviderBase.ts`) and captured `GetAmbientUser()` in `bindTaskToCurrentRLSIdentity()` (`packages/GenericDatabaseProvider/src/GenericDatabaseProvider.ts`). | **0** |
| Per-request GraphQL & Read-Only providers (`ConfigureFromGlobalSync`, `MJServer/src/context.ts`) | **Yes** (per-request providers did not inherit `EnableRLSSessionStamping`, risking stale SQL Server `SESSION_CONTEXT` inheritance on the shared pool) | Propagated `EnableRLSSessionStamping`, `LogUnstampedRLSStatements`, and `OnUnstampedRLSStatement` from `Metadata.Provider` in both `ConfigureFromGlobalSync` methods and `MJServer/src/context.ts` (`stampAndTrackMaterializedProvider`, `createPerRequestProviders`, `CreateReadOnlyProvider`). | **0** |
| `BaseAgent.Execute()` | **Yes** (background/programmatic agent runs outside HTTP middleware lacked ambient ALS) | Wrapped `BaseAgent.Execute` in `RLSSessionContext.Instance.RunWithUser(params.contextUser, ...)` (`packages/AI/Agents/src/base-agent.ts`). | **0** |
| `SchedulingEngine` `StartPolling()`, polling tick, `ExecuteScheduledJobs()`, & `ExecuteScheduledJob()` | **Yes** (background timer and single-job paths ran outside any ALS user scope) | Wrapped all four entry points in `RLSSessionContext.Instance.RunWithUser(contextUser, ...)` (`packages/Scheduling/engine/src/ScheduledJobEngine.ts`). | **0** |
| `MCPServer` tool invocations | **Yes** (tool callback ran outside `RLSSessionContext`) | Wrapped `registerTool` handler in `RLSSessionContext.Instance.RunWithUser(sessionContext.user ?? null, ...)` (`packages/AI/MCPServer/src/Server.ts`). | **0** |
| `A2AServer` authenticated requests & agent-card generation | **Yes** (A2A Express routes ran outside `RLSSessionContext`) | Wrapped `authenticateRequest` (`next()`) and `generateAgentCard` in `RLSSessionContext.Instance.RunWithUser(...)` (`packages/AI/A2AServer/src/Server.ts`). | **0** |
| `ComponentRegistryAPIServer` (`loadRegistry`, middleware, health & component endpoints) | **Yes** (`GetEntityObject`/`RunView` omitted `contextUser` and bound no `RLSSessionContext`) | Added `resolveContextUser()`, RLS middleware binding, and `contextUser` forwarding across `loadRegistry`, `getHealth`, `listComponents`, `searchComponents`, and `getComponent` (`packages/ComponentRegistry/src/Server.ts`). | **0** |
| `SQLServerDataProvider.ExecuteSQLWithPool` & `MJServer` PostgreSQL monkey-patch | **Yes** (bypassed RLS stamping on both SQL Server and PostgreSQL) | Inherited `EnableRLSSessionStamping` + `resolveRLSSessionStamp` in `SQLServerDataProvider.ExecuteSQLWithPool` and routed `MJServer`'s PG shim through `pgProvider.ExecuteSQL(..., contextUser)` when stamping is enabled. | **0** |

**Post-fix live census result (cold boot + UserCache + metadata + shared engines + GraphQL-style RunView/Save/Delete + `MJAIAgentRunEntity` lifecycle + `SchedulingEngine.ExecuteScheduledJobs` + `RunAfterCommit`):**
- **SQL Server 2022 (`127.0.0.1:1439`):** **`0` unstamped labels** (`{}`)
- **PostgreSQL 16 (`127.0.0.1:5441`):** **`0` unstamped labels** (`{}`)

---

## 3. PostgreSQL Non-Transactional DDL & Direct-Pool Audit

- **PostgreSQL Non-Transactional DDL Guard (`IsPostgreSQLNonTransactionalDDL`):** Detects `VACUUM`, `CREATE/DROP INDEX CONCURRENTLY`, `REINDEX ... CONCURRENTLY`, `CREATE/DROP DATABASE`, `ALTER SYSTEM`, `DISCARD`, and `CREATE/DROP TABLESPACE` (after stripping leading comments) and fails fast with an actionable message rather than failing inside a `BEGIN ... COMMIT` block. **Repo-wide audit:** **0** runtime callers in `MJ` execute these through `PostgreSQLDataProvider.ExecuteSQL` (`MJInstaller/PostgresAdapter` uses its own standalone `pg.Client`; `DBAutoDoc` only generates migration text).
- **Direct Pool Callers Audit:**
  - `packages/MJServer/src/index.ts` (`SQLServerDataProvider.ExecuteSQLWithPool` PG shim) — **wired through `PostgreSQLDataProvider.ExecuteSQL` when stamping is on**.
  - `packages/MJServer/src/index.ts` (startup `SELECT 1` connectivity probes) — no entity tables touched.
  - `packages/MJServer/src/pgCompatPool.ts` (`createMSSQLCompatPool`) — legacy pool health/compat shim; entity access runs through `PostgreSQLDataProvider`.
  - `packages/AI/Vectors/Database-PGVector/src/PgVectorDatabase.ts` — external/colocated pgvector store client, outside `__mj` entity tables (documented in `guides/NATIVE_RLS_GUIDE.md` for colocated-DB deployments).
- **SQL Server 4,000-Char `mj.role_ids` Cap:** `ApplySQLServerSessionStamp` binds all 8 parameters as fixed `NVARCHAR(4000)` (`MAX_SQLSERVER_SESSION_CONTEXT_CHARS = 4000`, accommodating up to **~108 UUID roles** per user at 37 chars/role). Exceeding the ceiling fails closed with an error naming the exact `userId` and `email`.
- **System User Exemption Rule:** `RLSSessionStamp.IsSystemUser` is diagnostic-only and never stamped into the database; background/system reads rely on the System user's assigned roles in `mj.role_ids`, while schema/migration work uses the dedicated maintenance bypass login.

---

## 4. Exact Raw Benchmark Captures (`NRP7` — Loopback, `~2 ms` RTT Proxy & Warmed Pool Saturation)

### SQL Server 2022 (`127.0.0.1:1439`, `MJ_SF_COS`)
```json
{
  "engine": "SQL Server",
  "loopback": {
    "singleIterations": 150,
    "batchIterations": 50,
    "batchSize": 5,
    "saturationParallel": 20,
    "saturationPoolMax": 10,
    "SingleUnstamped": { "P50Ms": 1.63, "P95Ms": 2.19, "MeanMs": 1.59 },
    "SingleStamped": { "P50Ms": 1.81, "P95Ms": 2.66, "MeanMs": 1.82 },
    "BatchUnstamped": { "P50Ms": 2.26, "P95Ms": 3.18, "MeanMs": 2.64 },
    "BatchStamped": { "P50Ms": 1.66, "P95Ms": 2.44, "MeanMs": 1.99 },
    "SatUnstampedWallMs": 6.26,
    "SatStampedWallMs": 7.49
  },
  "proxy2msRtt": {
    "oneWayDelayMs": 1,
    "singleIterations": 60,
    "batchIterations": 25,
    "batchSize": 5,
    "saturationParallel": 20,
    "saturationPoolMax": 10,
    "SingleUnstamped": { "P50Ms": 7.34, "P95Ms": 8.08, "MeanMs": 7.37 },
    "SingleStamped": { "P50Ms": 8.06, "P95Ms": 9.14, "MeanMs": 8.27 },
    "BatchUnstamped": { "P50Ms": 7.92, "P95Ms": 8.35, "MeanMs": 7.91 },
    "BatchStamped": { "P50Ms": 8.13, "P95Ms": 8.63, "MeanMs": 8.14 },
    "SatUnstampedWallMs": 19.67,
    "SatStampedWallMs": 22.45
  }
}
```

### PostgreSQL 16 (`127.0.0.1:5441`, `mj_sf_cos`)
```json
{
  "engine": "PostgreSQL",
  "loopback": {
    "singleIterations": 150,
    "batchIterations": 50,
    "batchSize": 5,
    "saturationParallel": 20,
    "saturationPoolMax": 10,
    "SingleUnstamped": { "P50Ms": 0.54, "P95Ms": 0.72, "MeanMs": 0.55 },
    "SingleStamped": { "P50Ms": 1.34, "P95Ms": 1.7, "MeanMs": 1.37 },
    "BatchUnstamped": { "P50Ms": 1.06, "P95Ms": 1.44, "MeanMs": 1.09 },
    "BatchStamped": { "P50Ms": 1.86, "P95Ms": 2.26, "MeanMs": 1.89 },
    "SatUnstampedWallMs": 1.74,
    "SatStampedWallMs": 3.94
  },
  "proxy2msRtt": {
    "oneWayDelayMs": 1,
    "singleIterations": 60,
    "batchIterations": 25,
    "batchSize": 5,
    "saturationParallel": 20,
    "saturationPoolMax": 10,
    "SingleUnstamped": { "P50Ms": 3.21, "P95Ms": 3.49, "MeanMs": 3.31 },
    "SingleStamped": { "P50Ms": 9.68, "P95Ms": 10.23, "MeanMs": 9.69 },
    "BatchUnstamped": { "P50Ms": 6.49, "P95Ms": 6.91, "MeanMs": 6.47 },
    "BatchStamped": { "P50Ms": 9.63, "P95Ms": 10.38, "MeanMs": 9.71 },
    "SatUnstampedWallMs": 7.58,
    "SatStampedWallMs": 22.67
  }
}
```

---

## 5. Go / No-Go Recommendation for Wave 2b

**GO.** Every §4.2 risk item plus all Push-1 review gates (cold-boot & live workload unstamped-caller census at 0/0, shared-cache poisoning prevention, internal Symbol skip + SQL Server clear-on-skip guarantee, folded 3-RTT PostgreSQL stamping with `~2 ms` LAN RTT & pool-saturation benchmarks, PG non-transactional DDL guard, direct-pool audit, System user role-based exemption rule, and SQL Server ~108-role user-identifying error) are empirically proven on both SQL Server 2022 and PostgreSQL 16. Wave 2b may proceed (after explicit sign-off on Wave 2a) to introduce the `MJ: Row Level Security Filters` classification columns (`EnforcementAnalysis`, `EnforcementLayer`, `EnforcementAnalyzedAt`), `@memberjunction/sql-parser` filter classifier, `IRowLevelSecurityEnforcementDriver` drivers, UI badges, and workspace-wide filter classification audit.
