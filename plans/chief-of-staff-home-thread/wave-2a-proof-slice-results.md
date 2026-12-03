# Wave 2a — Native RLS Proof Slice Results (Master Plan §4.2)

This record captures the live empirical measurements and risk-table resolutions from **Wave 2a** (`cos-home-thread/2a-rls-proof-slice`, linked to `MJ#7139`), executed via `IT217 - Native RLS Proof Slice` (`native-rls-proof-slice`, checks `NRP1`–`NRP8`) against fresh migration-built **SQL Server 2022** and **PostgreSQL 16** instances using real non-bypass shared service logins, real `max: 2` connection pools, and real bypass roles.

- **Database Migrations in Wave 2a:** **0** (all proof-slice tables, views, routines, policies, logins, and roles are created inside an isolated run-scoped schema `rls_proof_<tag>` during `IT217` setup and dropped cleanly during teardown; verified 0 leftover objects on both engines).
- **Default State:** `GenericDatabaseProvider.EnableRLSSessionStamping = false` (switched **OFF** by default).

---

## Master Plan §4.2 Risk Table — Measured Resolution

| # | Risk / Question (§4.2) | What Wave 2a Proved Live | SQL Server 2022 Evidence | PostgreSQL 16 Evidence | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | **Shared non-bypass login & pooled connection reuse under concurrent multi-user load** | 40 interleaved concurrent queries across 5 distinct user personas over a forced `max: 2` connection pool (alternating view & direct base table reads) produce **0 cross-user bleed**. | `NRP1` PASS (54.9 ms; 40/40 exact matches; `EXEC sp_set_session_context @read_only = 0` overwrites all 8 keys in the same batch). | `NRP1` PASS (40.7 ms; 40/40 exact matches; `BEGIN` -> 1× 8-key `SELECT set_config(..., true)` -> query -> `COMMIT`). | **PROVEN** |
| 2 | **Unstamped / forgotten `contextUser` paths leaking prior borrower's identity** | Immediately executing an unstamped query after User A on the same `max: 2` pool returns **0 rows (fail-closed)** and invokes `OnUnstampedRLSStatement(callerLabel)` with the exact caller label. Ambient `AsyncLocalStorage` (`RLSSessionContext.RunWithUser`) catches internal calls that omit `contextUser`; `RunWithoutUser` masks outer context; System user does not escalate under non-bypass login. | `NRP2` PASS (7.4 ms; 0 rows unstamped, exact `NRP2_MISSED_PATH_PROBE` label captured). | `NRP2` PASS (5.9 ms; 0 rows unstamped, exact `NRP2_MISSED_PATH_PROBE` label captured; confirmed PG 16 `set_config(..., NULL, true)` resets to `''` -> handled via `NULLIF(current_setting(..., true), '')`). | **PROVEN** |
| 3 | **CRUD saves (`spCreate`/`spUpdate`) reading back through base view under simultaneous read + write policies** | Owner `spCreate` and `spUpdate` succeed and return the saved row via `vwProofItem`. Cross-user `INSERT`, cross-user `UPDATE`, cross-tenant owner reparenting (`UPDATE OwnerUserID`), and cross-user `DELETE` are all blocked by the DB engine. | `NRP3` PASS (99.6 ms; `FILTER PREDICATE` + 4 `BLOCK PREDICATE` clauses `AFTER INSERT`, `BEFORE/AFTER UPDATE`, `BEFORE DELETE` with `SCHEMABINDING`). | `NRP3` PASS (15.4 ms; `FOR SELECT/INSERT/UPDATE/DELETE` policies + `SECURITY INVOKER` routines + `security_invoker = true, security_barrier = true` view). | **PROVEN** |
| 4 | **Multi-persona App-vs-DB parity** | Pure-TS app evaluator matches live DB RLS row sets 100% across all 9 personas (User A, User B, multi-role OR Analyst, exempt role, magic-link scoped guests A & B, unscoped magic-link guest, impersonated User A, unstamped null) on both views and direct base tables. | `NRP4` PASS (44.3 ms; 18/18 view + base-table assertions exact). | `NRP4` PASS (22.9 ms; 18/18 view + base-table assertions exact). | **PROVEN** |
| 5 | **Caller-SQL identity-tampering attacks** | `ClientClauseScreen`, `IsReadOnlyQuery`, and `FindForbiddenFunctionCalls` refuse every session-mutating vector — including newly hardened SQL Server unseparated `REVERT`/`SETUSER` and PostgreSQL Unicode-escaped `U&"\0073et_config"` / `UESCAPE` smuggling — plus live pool containment confirms no carryover. | `NRP5` PASS (10.4 ms; 7/7 attack vectors refused + live overwrite verified). | `NRP5` PASS (4.6 ms; 8/8 attack vectors refused + `readOnlyTransaction` rollback verified). | **PROVEN** |
| 6 | **Bypass role for CodeGen/migrations & PostgreSQL table-owner gotcha** | Non-bypass MJAPI login enforces RLS even when it **owns** the table on PostgreSQL (`FORCE ROW LEVEL SECURITY` verified live via `pg_class.relforcerowsecurity`), while dedicated bypass login (`BYPASSRLS` on PG; bypass DB role on SQL Server) reads all rows with zero user stamp. Default `EnableRLSSessionStamping` remains `false`. | `NRP6` PASS (5.5 ms; `IS_ROLEMEMBER(bypass)=0` -> 3 rows; bypass login -> 6/6 rows). | `NRP6` PASS (3.7 ms; `owner = svcRole`, `relforcerowsecurity = true` -> 3 rows; `BYPASSRLS` login -> 6/6 rows). | **PROVEN** |
| 7 | **PostgreSQL & SQL Server per-statement and batched latency overhead** | Measured 50 single-statement reads and 20 5-query `ExecuteSQLBatch` runs (stamped vs. unstamped baseline on identical `max: 2` pools). Overhead is sub-2ms on both engines and amortizes cleanly across batches. | Single: `1.04 ms -> 2.02 ms` (`+0.98 ms` p50). 5-query batch: `2.29 ms -> 1.51 ms` (`<= 0.60 ms`, noise floor). | Single: `0.47 ms -> 1.97 ms` (`+1.50 ms` p50). 5-query batch: `1.10 ms -> 2.12 ms` (`+1.02 ms` total, `~0.20 ms`/query). | **WITHIN BUDGET** |
| 8 | **Known native RLS boundaries (non-`LEAKPROOF` / error side-channels)** | Confirmed live that PostgreSQL `security_barrier` + RLS prevents a divide-by-zero predicate from firing on hidden rows, while SQL Server's inline TVF predicate can allow an error side-channel (0 rows returned, error thrown). Confirms MJ's SQL parser screen remains mandatory in front of native RLS. | `NRP8` PASS (`ThrewError = true, RowCount = 0` — documented boundary). | `NRP8` PASS (`ThrewError = false, RowCount = 3` — barrier prevented pushdown). | **DOCUMENTED & VERIFIED** |

---

## Exact Raw Benchmark Captures (`NRP7`)

### SQL Server 2022 (`127.0.0.1:1439`, `MJ_SF_COS`)
```json
{
  "engine": "SQL Server",
  "singleIterations": 50,
  "singleUnstamped": { "P50Ms": 1.04, "P95Ms": 1.57, "MeanMs": 1.09 },
  "singleStamped": { "P50Ms": 2.02, "P95Ms": 2.78, "MeanMs": 2.1 },
  "singleP50DeltaMs": 0.98,
  "batchIterations": 20,
  "batchSize": 5,
  "batchUnstamped": { "P50Ms": 2.29, "P95Ms": 5.13, "MeanMs": 3.23 },
  "batchStamped": { "P50Ms": 1.51, "P95Ms": 2.12, "MeanMs": 2.19 },
  "batchP50DeltaMs": -0.78
}
```

### PostgreSQL 16 (`127.0.0.1:5441`, `mj_sf_cos`)
```json
{
  "engine": "PostgreSQL",
  "singleIterations": 50,
  "singleUnstamped": { "P50Ms": 0.47, "P95Ms": 0.68, "MeanMs": 0.59 },
  "singleStamped": { "P50Ms": 1.97, "P95Ms": 2.65, "MeanMs": 2.03 },
  "singleP50DeltaMs": 1.5,
  "batchIterations": 20,
  "batchSize": 5,
  "batchUnstamped": { "P50Ms": 1.1, "P95Ms": 1.4, "MeanMs": 1.13 },
  "batchStamped": { "P50Ms": 2.12, "P95Ms": 2.63, "MeanMs": 2.14 },
  "batchP50DeltaMs": 1.02
}
```

---

## Go / No-Go Recommendation for Wave 2b

**GO.** Every §4.2 risk item is empirically proven on both SQL Server 2022 and PostgreSQL 16 with zero unresolved blockers, negligible batched latency overhead (`~0.20 ms`/query amortized on PostgreSQL; single-batch zero-round-trip prefix on SQL Server), and 100% multi-persona parity. Wave 2b may proceed (after explicit sign-off on Wave 2a) to introduce the `MJ: Row Level Security Filters` classification columns (`EnforcementAnalysis`, `EnforcementLayer`, `EnforcementAnalyzedAt`), `@memberjunction/sql-parser` filter classifier, `IRowLevelSecurityEnforcementDriver` drivers, UI badges, and workspace-wide filter classification audit.
