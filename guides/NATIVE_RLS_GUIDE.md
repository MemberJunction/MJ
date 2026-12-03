# Native Database Row-Level Security (RLS) Guide

MemberJunction supports a defense-in-depth Row-Level Security architecture that pushes row-visibility and row-mutation predicates directly into **SQL Server** (`CREATE SECURITY POLICY` + `SESSION_CONTEXT`) and **PostgreSQL** (`ENABLE / FORCE ROW LEVEL SECURITY` + `CREATE POLICY` + `set_config(..., true)`) while continuing to operate over MemberJunction's single shared database service login and connection pool.

> **Rollout Status (Wave 2a — Proof Slice):** Per-statement database session identity stamping (`GenericDatabaseProvider.EnableRLSSessionStamping`) and `AsyncLocalStorage`-backed request identity propagation (`RLSSessionContext`) ship **switched off by default** (`EnableRLSSessionStamping = false`). When disabled, SQL execution incurs zero extra statements, parameters, or round-trips.

---

## 1. Why Native Database RLS Matters

Application-layer `WHERE` injection protects `RunView`, `BaseEntity.Load`, and `RunQuery` paths that travel through `GenericDatabaseProvider`, but leaves structural exposure wherever SQL executes outside the entity view builder:

- Direct SQL statements against base tables (`__mj.Conversation`, custom app tables, ad-hoc reporting queries)
- Custom stored procedures, database functions, or server extensions that forget to pass `contextUser`
- Cross-entity joins inside views or stored queries where an inner table carries a row-level policy
- Accidental write-path bugs (cross-tenant `INSERT`, owner reparenting `UPDATE`, or cross-user `DELETE`)

Native database RLS closes those gaps at the storage engine boundary: **every** query, view, stored procedure, and DML statement executed by the shared non-bypass MJAPI service login is filtered and guarded by the database engine itself.

---

## 2. Architecture & Request Lifecycle

### End-to-End Request Identity Flow

```mermaid
sequenceDiagram
    participant Client as HTTP / WebSocket Client
    participant Server as MJServer (Auth Middleware / graphql-ws)
    participant ALS as RLSSessionContext (AsyncLocalStorage)
    participant GDP as GenericDatabaseProvider
    participant DB as SQL Server / PostgreSQL (Shared Non-Bypass Pool)

    Client->>Server: Authenticated request / subscription
    Server->>ALS: RLSSessionContext.Instance.RunWithUser(userPayload.userRecord, next)
    Server->>GDP: RunView / Save / ExecuteSQL / ExecuteSQLBatch(sql, params, options, contextUser?)
    GDP->>ALS: ResolveStampForExecution(explicitUser, options)
    ALS-->>GDP: Immutable RLSSessionStamp (8 mj.* keys or EMPTY fail-closed stamp)
    alt SQL Server (EnableRLSSessionStamping = true)
        GDP->>DB: Same batch: 8x EXEC sp_set_session_context (@read_only=0, NVARCHAR(4000)) + SQL
        DB->>DB: Evaluate SCHEMABINDING FILTER & BLOCK predicates via SESSION_CONTEXT()
    else PostgreSQL (EnableRLSSessionStamping = true)
        GDP->>DB: Checkout PoolClient -> BEGIN -> 1x SELECT set_config(8 keys, is_local=true)
        GDP->>DB: Execute statement (or all N statements in ExecuteSQLBatch)
        DB->>DB: Evaluate ENABLE + FORCE RLS policies via NULLIF(current_setting(), '')
        GDP->>DB: COMMIT (or ROLLBACK on error) -> settings auto-cleared -> release PoolClient
    end
    DB-->>GDP: Authorized rows (or RLS violation error on unauthorized write)
```

### Identity Resolution & Fail-Closed Decision Tree

```mermaid
flowchart TD
    A["SQL Statement Enters Provider"] --> B{"EnableRLSSessionStamping and not skipRLSSessionStamp?"}
    B -- No --> Z["Legacy Unstamped Execution (Zero Overhead)"]
    B -- Yes --> C{"Explicit contextUser with non-empty ID?"}
    C -- Yes --> D["BuildRLSSessionStamp(explicitUser, 'explicit')"]
    C -- No --> E{"Ambient AsyncLocalStorage User Bound?"}
    E -- Yes --> F["BuildRLSSessionStamp(ambientUser, 'ambient-request')"]
    E -- No --> G["EMPTY_RLS_SESSION_STAMP (All 8 Keys Cleared) + OnUnstampedRLSStatement"]
    D --> H["Stamp All 8 mj.* Keys on Connection"]
    F --> H
    G --> H
    H --> I["DB Engine Evaluates Native RLS Policy"]
    G -. "Guaranteed 0 Rows" .-> I
```

### Database Login & Role Isolation

```mermaid
flowchart LR
    subgraph AppTier["MJAPI / Worker Processes"]
        Svc["Shared Service Login (Non-Bypass)"]
    end
    subgraph OpsTier["Migrations & CodeGen"]
        Ops["Dedicated Maintenance Login (Bypass Role)"]
    end
    subgraph Database["SQL Server / PostgreSQL"]
        Pol["Native RLS Policy (PG FORCE RLS / MSSQL SECURITY POLICY)"]
        Table["Protected Base Tables & Views"]
    end

    Svc -->|"Every statement stamped with 8 mj.* keys"| Pol
    Pol -->|"Filtered / write-guarded"| Table
    Ops -->|"SQL Server bypass role / PG BYPASSRLS"| Table
```

---

## 3. Canonical 8-Key Session Contract (`RLS_SESSION_KEYS`)

Every stamped database execution writes **all 8 canonical keys** defined in `RLS_SESSION_KEYS` (`@memberjunction/core`), explicitly overwriting absent keys with `NULL` (SQL Server) or `''` (PostgreSQL) so a pooled connection can never inherit state from a previous borrower.

| Session Key | `RLSSessionStamp` Field | Source on `UserInfo` | Normalization & Fail-Closed Behavior |
| --- | --- | --- | --- |
| `mj.user_id` | `UserID` | `user.ID` | Lowercase normalized UUID (if valid UUID); `NULL` / `''` when unstamped -> **0 rows** |
| `mj.role_ids` | `RoleIDsCSV` | `user.UserRoles[].RoleID` | Deduplicated, normalized, comma-separated UUID list (`a,b,c`) |
| `mj.user_email` | `UserEmail` | `user.Email` | Trimmed, lowercased email address |
| `mj.scope_resource_id` | `ScopeResourceID` | `user.MagicLinkScope?.ResourceID` (or `user.AnonymousVisitorID` only when `user.IsMagicLinkAnonymous === true`) | Scopes passwordless magic-link and widget guests; never leaks `AnonymousVisitorID` for regular users |
| `mj.scope_resource_type` | `ScopeResourceType` | `user.MagicLinkScope?.ResourceType` | Resource type for scoped magic-link sessions (e.g. `'Conversation'`) |
| `mj.acting_organization_id` | `ActingOrganizationID` | `user.APIKeyActingContext?.ActingOrganizationID` | Organization scope for scoped API keys |
| `mj.acting_person_id` | `ActingPersonID` | `user.APIKeyActingContext?.ActingPersonID` | Person scope for scoped API keys |
| `mj.acting_scope_id` | `ActingScopeID` | `user.APIKeyActingContext?.ActingScopeID` | Additional scope identifier for scoped API keys |

### Critical Engine-Specific Quirks

1. **PostgreSQL `set_config` NULL Semantics (Verified Live on PG 16):**
   In PostgreSQL, `SELECT set_config('mj.user_id', NULL, true)` resets the custom GUC to the **empty string `''`**, **not** SQL `NULL`. Therefore:
   - `BuildPostgreSQLSessionStampQuery` explicitly passes `''` for absent keys.
   - **Every PostgreSQL RLS policy MUST read keys through `NULLIF(current_setting('mj.<key>', true), '')`** — never bare `current_setting(...) IS NULL`.
2. **SQL Server `sql_variant` 8,000-Byte Ceiling:**
   SQL Server's `sys.sp_set_session_context` stores values as `sql_variant` (maximum 8,000 bytes = 4,000 `NVARCHAR` UTF-16 code units). Passing `NVARCHAR(MAX)` throws a runtime type clash.
   - `ApplySQLServerSessionStamp` binds all 8 `@__mj_rls_*` parameters as fixed **`sql.NVarChar(4000)`**, which both respects the `sql_variant` limit and guarantees **100% SQL Server plan-cache reuse** across users (`sp_executesql` parameter signatures never vary by string length).
   - If a value (such as an extraordinarily large `mj.role_ids` list) exceeds `4000` characters, stamping throws a fail-closed error rather than silently truncating role membership.
3. **SQL Server Batch-First DDL & Reserved Parameter Prefix:**
   SQL Server forbids statements before `CREATE/ALTER VIEW | PROCEDURE | FUNCTION | TRIGGER | SCHEMA | SECURITY POLICY` and `SET SHOWPLAN_*`. `IsSQLServerBatchFirstDDL` strips leading whitespace, `--` comments, and nested `/* ... */` comments, and `ApplySQLServerSessionStamp` **fails closed (throws)** rather than silently running unstamped — maintenance/DDL callers must pass `{ skipRLSSessionStamp: true }` explicitly. Non-batch-first `SET` options (`SET NOEXEC`, `SET FMTONLY`) are always stamped normally, and any caller parameter colliding case-insensitively with the reserved `@__mj_rls_*` prefix is rejected.

---

## 4. Connection Pooling, Ambient Transactions & Batch Amortization

Neither `mssql` (Tedious) nor `pg-pool` automatically resets session-level variables (`SESSION_CONTEXT` / custom GUCs) when returning a connection to the pool. MemberJunction enforces strict pool hygiene on both engines:

- **SQL Server (`packages/SQLServerDataProvider/src/rlsSessionStamping.ts`):**
  - Prepends 8 semicolon-terminated `EXEC sys.sp_set_session_context @key = N'...', @value = @__mj_rls_..., @read_only = 0;` statements to the **same T-SQL batch** — **zero extra network round-trips**.
  - Semicolon termination ensures queries starting with `WITH cte AS (...) SELECT ...` compile cleanly.
  - Because `sp_set_session_context` emits no result sets, `result.recordset` and `result.recordsets` are unaffected.
  - Multi-statement batches (`ExecuteSQLBatch`, `ExecuteSQLBatchWithSharedParameters`) stamp **once** at the top of the batch for all statements.
- **PostgreSQL (`packages/PostgreSQLDataProvider/src/rlsSessionStamping.ts`):**
  - Outside an ambient transaction: checks out a `PoolClient`, executes `BEGIN`, executes **one** single-round-trip `SELECT set_config(...)` for all 8 keys with `is_local = true`, executes the statement, and runs `COMMIT` (or `ROLLBACK` on error, discarding the client if `ROLLBACK` itself fails). Because `is_local = true` has `SET LOCAL` semantics, PostgreSQL automatically clears every GUC when the transaction ends.
  - Inside an ambient transaction (`BeginEntityTransaction()`): runs the single 8-key `SELECT set_config(..., true)` on the active transaction client without opening a nested `BEGIN`.
  - Multi-statement batches (`ExecuteSQLBatch`): amortizes **one** `BEGIN` + **one** 8-key `SELECT set_config(..., true)` + all N statements + **one** `COMMIT` on one checked-out `PoolClient`.
  - `DescribeStatement` (`SELECT * FROM (<sql>) _q LIMIT 0`) also stamps the active identity inside its `BEGIN READ ONLY ... ROLLBACK` block when `EnableRLSSessionStamping` is enabled.

---

## 5. CRUD Saves Under Simultaneous Read + Write Policies

CodeGen-generated `spCreate*` and `spUpdate*` routines insert or update the base table and immediately read the saved row back through the entity's base view (`vw*`) in the same call. Native RLS supports this cleanly on both engines when read and write policies are aligned:

- **SQL Server:** Attach `ADD FILTER PREDICATE` for reads plus four `ADD BLOCK PREDICATE` clauses (`AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE`) on the base table with `WITH (STATE = ON, SCHEMABINDING = ON)`.
  - `AFTER INSERT` blocks inserting rows owned by another user.
  - `BEFORE UPDATE` blocks mutating another user's rows.
  - `AFTER UPDATE` blocks reparenting a row's owner column to another user/tenant.
  - `BEFORE DELETE` blocks deleting another user's rows.
- **PostgreSQL:** Enable both `ENABLE ROW LEVEL SECURITY` and **`FORCE ROW LEVEL SECURITY`** on the base table, create `FOR SELECT`, `FOR INSERT WITH CHECK`, `FOR UPDATE USING (...) WITH CHECK (...)`, and `FOR DELETE USING (...)` policies, define base views with `WITH (security_invoker = true, security_barrier = true)`, and keep CRUD functions `SECURITY INVOKER` (the default).
  - **`FORCE ROW LEVEL SECURITY` is mandatory on PostgreSQL** because table owners silently bypass `ENABLE ROW LEVEL SECURITY` unless `FORCE` is set.

---

## 6. Caller-SQL Identity-Tampering Defense

Because native RLS relies on the database session variables stamped by MJAPI, untrusted caller-supplied SQL (RunView `ExtraFilter`/`OrderBy`, ad-hoc queries, saved query templates) must never be able to alter session identity or execute arbitrary dynamic SQL.

MemberJunction enforces layered defenses across `@memberjunction/sql-dialect`, `@memberjunction/sql-parser`, and `@memberjunction/generic-database-provider`:

| Engine | Attack Vector | Blocking Layer |
| --- | --- | --- |
| **SQL Server** | `EXEC` / `EXECUTE sys.sp_set_session_context`, `EXECUTE AS USER/LOGIN` | `IsReadOnlyQuery`, `SqlDocument.HasStackedStatements()`, `SQL_SERVER_GRAMMAR.WriteStatementKeywords` (including unseparated T-SQL) |
| **SQL Server** | `SET CONTEXT_INFO`, `SETUSER`, `REVERT` (standalone, stacked, or unseparated T-SQL) | `IsReadOnlyQuery`, `SQL_SERVER_GRAMMAR.UnseparatedStatementKeywords` |
| **SQL Server** | `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE`, `OPENXML` | `SQL_SERVER_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **PostgreSQL** | `set_config(...)`, `pg_catalog.set_config(...)`, `"set_config"(...)`, `set_session_authorization(...)` | `POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **PostgreSQL** | Unicode-escaped identifier smuggling (`U&"\0073et_config"(...)`, `U&"\+000073et_config"(...)`, `U&"!0073et_config" UESCAPE '!' (...)`) | `FindForbiddenFunctionCalls` Unicode escape decoder (`@memberjunction/sql-parser`) |
| **PostgreSQL** | `SET ROLE`, `SET LOCAL mj.user_id`, `SET SESSION AUTHORIZATION`, `RESET`, CTE smuggling | `IsReadOnlyQuery`, `SqlDocument.HasStackedStatements()`, `ClientClauseScreen` |
| **PostgreSQL** | `query_to_xml*`, `dblink*`, `ts_stat`, `ts_rewrite`, `pg_read_file`, `lo_*` | `POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **PostgreSQL** | Defense-in-depth containment for caller SQL (`readOnlyTransaction: true`) | `BEGIN READ ONLY ... ROLLBACK` + `pg_advisory_unlock_all()` + unconditional next-statement stamp |

### Known Native RLS Boundary: Non-`LEAKPROOF` / Error Side-Channels

Live verification in `IT217` (`NRP8`) confirms an important engine difference when an untrusted predicate evaluates a leaky expression (such as `1 / CASE WHEN SecretPayload = '...' THEN 0 ELSE 1 END`) against hidden rows:

- **PostgreSQL:** Enforces RLS policies and `security_barrier = true` views **before** non-`LEAKPROOF` operators (including division `/`), so hidden rows are never evaluated by the leaky expression (`ThrewError = false`, exact authorized row count returned).
- **SQL Server:** Inline TVF filter predicates do not provide a `LEAKPROOF` barrier against arbitrary error-raising expressions (`ThrewError = true`, `RowCount = 0`). Rows are never returned, but an error side-channel can reveal existence if arbitrary user SQL is allowed.

**Operational Rule:** Native database RLS is a **defense-in-depth floor**, never a license to weaken MJ's SQL parser gates. Always keep `ClientClauseScreen`, `IsReadOnlyQuery`, `FindForbiddenFunctionCalls`, and Field-Level Security enabled in front of native RLS.

---

## 7. Live Proof-Slice Verification & Latency Benchmarks (`IT217`)

Wave 2a validates every invariant end-to-end in `IT217 - Native RLS Proof Slice` (`native-rls-proof-slice`, checks `NRP1`–`NRP8`) on both SQL Server 2022 and PostgreSQL 16 using an isolated temporary schema, a real non-bypass shared service login on a `max: 2` connection pool, and a real bypass login:

| Check | Invariant Verified | SQL Server 2022 | PostgreSQL 16 |
| --- | --- | --- | --- |
| `NRP1` | Shared non-bypass login + `max: 2` pool + 40 interleaved concurrent users + direct base-table reads | **PASS** (0 cross-user bleed) | **PASS** (0 cross-user bleed) |
| `NRP2` | Unstamped fail-closed (`0` rows after prior user on same pool) + `OnUnstampedRLSStatement` caller label + ALS fallback + `RunWithoutUser` masking | **PASS** | **PASS** |
| `NRP3` | `spCreate` / `spUpdate` view readback under read+write RLS + cross-user INSERT / UPDATE / reparent / DELETE blocked | **PASS** | **PASS** |
| `NRP4` | 6-persona + unstamped App-vs-DB parity (owner, multi-role OR, exempt role, magic-link guests A/B/unscoped, impersonation) across view & base table | **PASS** (100% parity) | **PASS** (100% parity) |
| `NRP5` | Adversarial caller-SQL identity-tampering matrix + live pool containment | **PASS** | **PASS** |
| `NRP6` | Bypass-role isolation + PG table-owner `FORCE ROW LEVEL SECURITY` + default-off `EnableRLSSessionStamping === false` | **PASS** | **PASS** |
| `NRP7` | Live stamped vs. unstamped latency benchmark (50 single statements + 20 5-query batches) | **PASS** | **PASS** |
| `NRP8` | Known native boundary / non-`LEAKPROOF` error side-channel probe | **PASS** (`ThrewError=true, Rows=0`) | **PASS** (`ThrewError=false, Rows=3`) |

### Measured Local Latency Overhead (`NRP7`, 127.0.0.1 Docker Containers)

| Engine | Workload | Unstamped p50 | Stamped p50 | p50 Delta | Stamped p95 | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **SQL Server 2022** | Single statement (50 runs) | 1.04 ms | 2.02 ms | **+0.98 ms** | 2.78 ms | Same-batch `sp_set_session_context`, 0 extra round-trips |
| **SQL Server 2022** | 5-query `ExecuteSQLBatch` (20 runs) | 2.29 ms | 1.51 ms | **<= 0.60 ms** (noise floor) | 2.12 ms | 1 prefix amortized across all 5 statements |
| **PostgreSQL 16** | Single statement (50 runs) | 0.47 ms | 1.97 ms | **+1.50 ms** | 2.65 ms | `BEGIN` + 1× 8-key `set_config(..., true)` + `COMMIT` |
| **PostgreSQL 16** | 5-query `ExecuteSQLBatch` (20 runs) | 1.10 ms | 2.12 ms | **+1.02 ms** (~0.20 ms/query) | 2.63 ms | 1× `BEGIN` + 1× `set_config` amortized across all 5 statements |

---

## 8. Developer & Operator Checklist

### When Writing Server Code
1. **Always pass `contextUser`** into `RunView`, `RunViews`, `GetEntityObject`, `ExecuteSQL`, and `ExecuteSQLBatch`.
2. **Bind `RLSSessionContext.Instance.RunWithUser(user, fn)`** at every custom entry point (HTTP extensions, webhooks, queue consumers, scheduled jobs) so internal helper calls inherit ambient identity via `AsyncLocalStorage`.
3. **Never assume unstamped calls fall back to System.** Background jobs that legitimately run as System must explicitly pass or bind the System user (or use the dedicated bypass login for schema/migration work).
4. **Use `RLSSessionContext.Instance.RunWithoutUser(fn)`** whenever a nested block must explicitly mask an outer user context.
5. **Enable `LogUnstampedRLSStatements = true` (or attach `OnUnstampedRLSStatement`)** during staging/pre-rollout testing to surface any missed caller path by exact label before enabling enforcement.

### When Authoring Native RLS Policies (Wave 2b+)
1. **SQL Server:** Always use inline table-valued functions with `WITH SCHEMABINDING`, exact comma-delimited role matching (`CHARINDEX(',' + LOWER(...) + ',', ',' + LOWER(...) + ',') > 0`), and all four write `BLOCK PREDICATE` clauses (`AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE`).
2. **PostgreSQL:** Always enable **both** `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, wrap every `current_setting('mj.*', true)` in `NULLIF(..., '')`, and declare entity base views `WITH (security_invoker = true, security_barrier = true)`.
3. **Verify zero bypass on MJAPI login:** Confirm the runtime MJAPI login is NOT `sysadmin`/`db_owner`/member of the bypass role on SQL Server, and has `NOSUPERUSER NOBYPASSRLS` on PostgreSQL.

---

## 9. Troubleshooting

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| Valid user suddenly sees 0 rows when `EnableRLSSessionStamping = true` | Caller omitted `contextUser` outside an `RLSSessionContext.RunWithUser` scope (fail-closed) | Enable `LogUnstampedRLSStatements = true` or hook `OnUnstampedRLSStatement` to identify the exact caller label and pass `contextUser` / wrap in `RunWithUser`. |
| PostgreSQL policy returns rows for unstamped sessions | Policy checked `current_setting('mj.user_id', true) IS NULL` instead of `NULLIF(..., '')` | Always wrap in `NULLIF(current_setting('mj.<key>', true), '')`. |
| PostgreSQL service login sees all rows despite `ENABLE ROW LEVEL SECURITY` | Service login owns the table and `FORCE ROW LEVEL SECURITY` was omitted, OR role has `BYPASSRLS`/`SUPERUSER` | Run `ALTER TABLE ... FORCE ROW LEVEL SECURITY` and verify `rolsuper = false AND rolbypassrls = false` in `pg_roles`. |
| SQL Server throws `Operand type clash: nvarchar(max) is incompatible with sql_variant` | Custom code bound `sp_set_session_context` value as `NVARCHAR(MAX)` | Always use `ApplySQLServerSessionStamp` (fixed `NVARCHAR(4000)`). |
| SQL Server throws `Cannot apply native RLS session stamping to a SQL Server batch-first DDL or SHOWPLAN statement` | Batch-first DDL (`CREATE VIEW`, `ALTER PROCEDURE`, `CREATE SECURITY POLICY`, etc.) was executed with stamping enabled | Pass `{ skipRLSSessionStamp: true }` explicitly on maintenance/DDL statements. |
| CRUD `spCreate` / `spUpdate` returns 0 rows after succeeding | Write policy allowed the row, but read policy does not permit the caller to read back what they wrote | Align read and write predicates so any row a caller is allowed to create/update satisfies the read policy. |
