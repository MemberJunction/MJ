# Native Database Row-Level Security (RLS) Guide

MemberJunction supports a defense-in-depth Row-Level Security architecture that pushes row-visibility and row-mutation predicates directly into **SQL Server** (`CREATE SECURITY POLICY` + `SESSION_CONTEXT`) and **PostgreSQL** (`ENABLE / FORCE ROW LEVEL SECURITY` + `CREATE POLICY` + `set_config(..., true)`) while continuing to operate over MemberJunction's single shared database service login and connection pool.

**Companion Guides:** [MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) · [Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) · [Agent Instances, Multi-Level Prototype Inheritance & Permissions Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md).

> **Default Configuration (`rlsEnforcement.mode`):** The native database RLS enforcement layer — deterministic SQL-parser classification (`Native` / `View` / `Application`), `IRowLevelSecurityEnforcementDriver` for SQL Server and PostgreSQL, CodeGen reconciliation, save-hook re-classification, UI enforcement badges, immutable ownership triggers, dual-DB parity harness (`IT217` `NRP1`–`NRP11`), and the `MJ_RLS_STAMPING_CENSUS=1` CI gate — supports `'sensitive'` (**default**, enforcing all 71 core sensitive entities in `SENSITIVE_RLS_ENTITY_NAMES`), `'all'`, and `'off'` (explicit opt-out; if policies exist in the DB, drop them with `mj rls reconcile --mode off` because MJAPI refuses to boot regardless of `strictStartupCheck` whenever active policies are visible while stamping is off — ensure `MJ_Connect` holds `VIEW DEFINITION` so policies are not hidden from inspection). When `mode = 'off'` (with no `entityOverrides` set to `'on'`, so `GenericDatabaseProvider.EnableRLSSessionStamping = false`) and no active policies exist, SQL execution incurs zero extra statements, parameters, or round-trips.
>
> **Breaking Upgrade Notice (`db_owner` / `sysadmin` / `SUPERUSER` / Table-Owner & `VIEW DEFINITION` Startup Checks):** Starting MJAPI under strict RLS startup checks (`strictStartupCheck`, enabled by default whenever RLS session stamping is active) now **refuses startup** whenever its runtime login holds SQL Server `db_owner` / `sysadmin` (which can alter or disable native policies) or PostgreSQL `SUPERUSER` / ownership of any table that row security protects (`HasElevatedDDLPrivilege`), **or** when SQL Server `VIEW DEFINITION` is missing on `__mj` or any custom schema hosting RLS-enforced entities (`CatalogWarning`). Only an explicit `strictStartupCheck: false` makes MJAPI log a critical warning instead of aborting startup. That includes `mode = 'off'` with an unreadable catalog, where MJAPI refuses by default because it cannot confirm that no policies remain; with RLS off it checks every schema that holds entities, since a leftover policy can sit in any of them. Existing deployments that previously placed `MJ_Connect` in `db_owner` (per older `DEPLOYMENT.md` setup instructions) **will fail to start** until `MJ_Connect` is transitioned to least-privilege grants plus the **required upgrade step** `GRANT VIEW DEFINITION ON SCHEMA::[__mj] TO [MJ_Connect];` (and `GRANT VIEW DEFINITION ON SCHEMA::[<custom_schema>] TO [MJ_Connect];` for any custom schema with enforced entities) — or `strictStartupCheck: false` is set explicitly for non-production development.
>
> **SQL Server Cross-User `RunQuery` Cache Sharing (`VIEW DEFINITION` on Database):** On SQL Server, `sys.security_policies` only lists policies in schemas where the runtime login holds `VIEW DEFINITION` (regardless of the target table's schema). To avoid missing custom policies in separate schemas (such as `Security`), `RunQuery` cache sharing fails closed to per-user keys whenever any user schema in the database lacks `VIEW DEFINITION` and logs a notice naming the unreadable schemas. Grant `GRANT VIEW DEFINITION ON DATABASE::<db> TO [<runtime-login>];` (or `VIEW DEFINITION` on every user schema) to enable cross-user `RunQuery` cache slot sharing on SQL Server.

---

## 1. Why Native Database RLS Matters

Application-layer `WHERE` injection protects `RunView` and `BaseEntity.Load` paths that travel through `GenericDatabaseProvider` (while saved `RunQuery` runs are gated by role/relation/draft authorization, optional `RowFilterBroad` materialization, and per-caller cache segmentation rather than general filter `WHERE` rewriting), leaving structural exposure wherever SQL executes outside the entity view builder:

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
    participant Client as HTTP / WebSocket / MCP / A2A Client
    participant Server as MJServer / MCPServer / A2AServer / SchedulingEngine
    participant ALS as RLSSessionContext (AsyncLocalStorage)
    participant GDP as GenericDatabaseProvider
    participant DB as SQL Server / PostgreSQL (Shared Non-Bypass Pool)

    Client->>Server: Authenticated request / subscription / tool / job tick
    Server->>ALS: RLSSessionContext.Instance.RunWithUser(user, next)
    Server->>GDP: RunView / Save / ExecuteSQL / ExecuteSQLBatch(sql, params, options, contextUser?)
    GDP->>ALS: ResolveStampForExecution(explicitUser, options)
    ALS-->>GDP: Immutable RLSSessionStamp (11 mj.* keys or EMPTY fail-closed stamp)
    alt SQL Server (EnableRLSSessionStamping = true)
        GDP->>DB: Same batch: 11x EXEC sp_set_session_context (@read_only=0, NVARCHAR(4000)) + SQL
        DB->>DB: Evaluate SCHEMABINDING FILTER & BLOCK predicates via SESSION_CONTEXT()
    else PostgreSQL (EnableRLSSessionStamping = true)
        GDP->>DB: Checkout PoolClient -> Folded 1-RTT: BEGIN + SELECT set_config(11 keys, true)
        GDP->>DB: Execute statement (or all N statements in ExecuteSQLBatch)
        DB->>DB: Evaluate ENABLE + FORCE RLS policies via NULLIF(current_setting(), '')
        GDP->>DB: COMMIT (or ROLLBACK on error) -> settings auto-cleared -> release PoolClient
    end
    DB-->>GDP: Authorized rows (or RLS violation error on unauthorized write)
```

### Identity Resolution & Fail-Closed Decision Tree

```mermaid
flowchart TD
    A["SQL Statement Enters Provider"] --> B{"EnableRLSSessionStamping = true?"}
    B -- No --> Z["Legacy Unstamped Execution (Zero Overhead)"]
    B -- Yes --> S{"Internal Symbol Skip Mode Set?"}
    S -- "tx-control or batch-first DDL" --> SK["Skip Prefix (No User Data Read)"]
    S -- "clear-only or non-DDL" --> CL["SQL Server: Wipe All 11 Keys via EMPTY_RLS_SESSION_STAMP"]
    S -- None --> C{"Explicit contextUser with non-empty ID?"}
    C -- Yes --> D["BuildRLSSessionStamp(explicitUser, 'explicit')"]
    C -- No --> E{"Ambient AsyncLocalStorage User Bound?"}
    E -- Yes --> F["BuildRLSSessionStamp(ambientUser, 'ambient-request')"]
    E -- No --> G["EMPTY_RLS_SESSION_STAMP (All 11 Keys Cleared) + OnUnstampedRLSStatement"]
    D --> H["Stamp All 11 mj.* Keys on Connection"]
    F --> H
    G --> H
    CL --> H
    H --> I["DB Engine Evaluates Native RLS Policy"]
    G -. "Guaranteed 0 Rows" .-> I
    CL -. "Guaranteed 0 Rows" .-> I
```

### Database Login & Role Isolation

```mermaid
flowchart LR
    subgraph AppTier["MJAPI / MCP / A2A / Worker Processes"]
        Svc["Shared Service Login (Non-Bypass)"]
    end
    subgraph OpsTier["Migrations & CodeGen"]
        Ops["Dedicated Maintenance Login (Bypass Role)"]
    end
    subgraph Database["SQL Server / PostgreSQL"]
        Pol["Native RLS Policy (PG FORCE RLS / MSSQL SECURITY POLICY)"]
        Table["Protected Base Tables & Views"]
    end

    Svc -->|"Every statement stamped with 11 mj.* keys"| Pol
    Pol -->|"Filtered / write-guarded"| Table
    Ops -->|"SQL Server mj_rls_bypass / PG mj_rls_bypass or BYPASSRLS"| Table
```

---

## 3. Canonical 11-Key Session Contract (`RLS_SESSION_KEYS`)

Every stamped database execution writes **all 11 canonical keys** defined in `RLS_SESSION_KEYS` (`@memberjunction/core`), explicitly overwriting absent keys with `NULL` (SQL Server) or `''` (PostgreSQL) so a pooled connection can never inherit state from a previous borrower.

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
| `mj.support_scope_user_id` | `SupportScopeUserID` | `user.SupportAccessScope?.UserID` | Audited target user UUID for time-bounded Support & Compliance read grants |
| `mj.support_scope_conversation_id` | `SupportScopeConversationID` | `user.SupportAccessScope?.ConversationID` | Optional audited target conversation UUID scoping a Support & Compliance grant |
| `mj.is_anonymous` | `IsAnonymous` | `user.IsMagicLinkAnonymous \|\| user.WidgetGuestContext != null` | Encoded as `'1'` / `'0'` (`NULL` / `''` when unstamped); fails closed for non-guest sessions |

### System User Exemption Rule (Role-Based, Never a Magic Flag)

`RLSSessionStamp.IsSystemUser` is **diagnostic metadata only** — it is **never** stamped into the database session and **never** inspected by native RLS policies.

- **How background / system services read protected rows:** System and background workloads (metadata refresh, `UserCache`, `BaseEngine` shared caches, scheduled jobs) run under the explicit System `UserInfo` (`WellKnownUserSource.Instance.GetSystemUser(...)`). That System user holds the deployment's privileged role(s) (such as `Administrator` / `Developer`), whose `RoleID`s appear in `mj.role_ids`. Entities that exempt those roles via `MJ: Entity Permissions` / `MJ: Row Level Security Filters` grant the System user visibility through the **exact same role-check predicate** as any other role-exempt user.
- **No silent escalation on non-exempt tables:** If an entity's policy does **not** exempt the System user's roles, stamping the System user under the non-bypass MJAPI service login does **not** bypass RLS (verified live in `NRP2`). True schema/migration operations that require full table access regardless of row-level policies MUST connect with the dedicated maintenance **bypass login** (`BYPASSRLS` on PostgreSQL; bypass DB role on SQL Server).

### Shared-Cache Poisoning Rule

Process-global shared caches (`ProviderBase.GetAllMetadata`, `ProviderBase.ReadRemoteMetadataTimestamps`, `ProviderBase.reloadScopedMetadata`, `UserCache.LoadUsers`/`readDatabaseStamp`, `DatabaseWellKnownUserSource.querySystemUser`, and `BaseEngine.Load`/`LoadSingleConfig`) **MUST NEVER inherit an active end-user's ambient `RLSSessionContext`**.

- If a lazy refresh triggers mid-request while Alice is bound in `AsyncLocalStorage`, inheriting Alice's identity would cause the shared cache to load only Alice's visible rows and serve that truncated set to every subsequent user (or compute skewed staleness counts).
- All process-global metadata, user-cache, and `BaseEngine` loads therefore explicitly resolve the System user and execute inside `RLSSessionContext.Instance.RunWithUser(systemUser, ...)`, restoring Alice's outer `AsyncLocalStorage` context immediately when the cache load completes (verified live in `NRP9`).

### Internal-Only Stamp Skip (`MarkInternalRLSSessionStampSkip`)

There is **no public `skipRLSSessionStamp` flag** on `ExecuteSQLOptions` or `ExecuteSQLBatchOptions`. Application code cannot bypass session stamping via an option property.

- Internal provider plumbing (savepoint/rollback transaction control, batch-first DDL maintenance calls) marks an options object with a Symbol-keyed helper `MarkInternalRLSSessionStampSkip(options, mode)` where `mode: InternalRLSSkipMode` is `'tx-control' | 'ddl-or-non-tx' | 'clear-only'`.
- **SQL Server clear-on-skip guarantee (`ApplySQLServerSessionStampForSkipMode`):** Because SQL Server `SESSION_CONTEXT` persists on a pooled connection until overwritten, SQL Server skips prepending ONLY when:
  1. `mode === 'tx-control'` AND `IsSQLServerTransactionControlSQL(sql)` matches strict `SAVE TRANSACTION` / `ROLLBACK TRANSACTION` syntax, OR
  2. `mode === 'ddl-or-non-tx'` AND `IsSQLServerBatchFirstDDL(sql)` confirms the batch genuinely starts with batch-first DDL (`CREATE/ALTER VIEW|PROCEDURE|FUNCTION|TRIGGER|SCHEMA|SECURITY POLICY` or `SET SHOWPLAN_*`).
- For **any other** skipped statement (including `'clear-only'` or any non-DDL `SELECT`/DML), SQL Server **still prepends an explicit 11-key wipe (`EMPTY_RLS_SESSION_STAMP`)** so a pooled connection can never inherit the previous borrower's `SESSION_CONTEXT` (verified live in `NRP2`).

### Critical Engine-Specific Quirks

1. **PostgreSQL `set_config` NULL Semantics (Verified Live on PG 16):**
   In PostgreSQL, `SELECT set_config('mj.user_id', NULL, true)` resets the custom GUC to the **empty string `''`**, **not** SQL `NULL`. Therefore:
   - `BuildPostgreSQLSessionStampQuery` and `BuildFoldedPostgreSQLBeginAndStampSQL` explicitly pass `''` for absent keys.
   - **Every PostgreSQL RLS policy MUST read keys through `NULLIF(current_setting('mj.<key>', true), '')`** — never bare `current_setting(...) IS NULL`.
2. **SQL Server `sql_variant` 8,000-Byte / ~108-Role Ceiling:**
   SQL Server's `sys.sp_set_session_context` stores values as `sql_variant` (maximum 8,000 bytes = **4,000** `NVARCHAR` UTF-16 code units, `MAX_SQLSERVER_SESSION_CONTEXT_CHARS = 4000`). Passing `NVARCHAR(MAX)` throws a runtime type clash.
   - `ApplySQLServerSessionStamp` binds all 11 `@__mj_rls_*` parameters as fixed **`sql.NVarChar(4000)`**, which both respects the `sql_variant` limit and guarantees **100% SQL Server plan-cache reuse** across users (`sp_executesql` parameter signatures never vary by string length).
   - **Role-count cap:** Each lowercase UUID is 36 characters plus 1 comma separator = 37 characters (`floor(4000 / 37) = 108` roles; 108 UUIDs = 3,995 characters, 109 UUIDs = 4,032 characters). If a user exceeds `4000` characters on `mj.role_ids` (more than ~108 assigned roles), `ApplySQLServerSessionStamp` **fails closed** with an actionable error naming the exact user (`userId`, `email`), key, character length, and ceiling — never silently truncating role membership.
3. **SQL Server Batch-First DDL & Reserved Parameter Prefix:**
   SQL Server forbids statements before `CREATE/ALTER VIEW | PROCEDURE | FUNCTION | TRIGGER | SCHEMA | SECURITY POLICY` and `SET SHOWPLAN_*`. `IsSQLServerBatchFirstDDL` strips leading whitespace, `--` comments, and nested `/* ... */` comments, and `ApplySQLServerSessionStamp` **fails closed (throws)** rather than silently running unstamped. Non-batch-first `SET` options (`SET NOEXEC`, `SET FMTONLY`) are always stamped normally, and any caller parameter colliding case-insensitively with the reserved `@__mj_rls_*` prefix is rejected.
4. **PostgreSQL Non-Transactional DDL (`IsPostgreSQLNonTransactionalDDL`):**
   Because PostgreSQL stamping wraps standalone queries in `BEGIN ... COMMIT` (required for `is_local = true` transaction-local GUCs), PostgreSQL rejects statements that cannot run inside a transaction block:
   - `VACUUM`
   - `CREATE INDEX CONCURRENTLY` / `DROP INDEX CONCURRENTLY`
   - `REINDEX ... CONCURRENTLY`
   - `CREATE DATABASE` / `DROP DATABASE`
   - `ALTER SYSTEM`
   - `DISCARD`
   - `CREATE TABLESPACE` / `DROP TABLESPACE`
   `PostgreSQLDataProvider.ExecuteSQL` detects these via `IsPostgreSQLNonTransactionalDDL` (stripping leading SQL comments via `StripLeadingPostgreSQLTrivia`) and throws an explicit actionable error directing operators to run maintenance DDL over the dedicated maintenance connection or with `MarkInternalRLSSessionStampSkip(options, 'ddl-or-non-tx')`. **Repo audit:** 0 runtime callers in `MJ` send any of these statements through `PostgreSQLDataProvider.ExecuteSQL` (`MJInstaller/PostgresAdapter` uses its own standalone `pg.Client`; `DBAutoDoc` only generates migration text).

---

## 4. Connection Pooling, Ambient Transactions & Batch Amortization

Neither `mssql` (Tedious) nor `pg-pool` automatically resets session-level variables (`SESSION_CONTEXT` / custom GUCs) when returning a connection to the pool. MemberJunction enforces strict pool hygiene on both engines:

- **SQL Server (`packages/SQLServerDataProvider/src/rlsSessionStamping.ts`):**
  - Prepends 11 semicolon-terminated `EXEC sys.sp_set_session_context @key = N'...', @value = @__mj_rls_..., @read_only = 0;` statements to the **same T-SQL batch** — **0 extra network round-trips**.
  - On any mid-batch failure or cancellation after stamping on a pooled connection, `executeSQLCore` pins the physical connection and explicitly wipes all 11 `mj.*` keys back to `NULL` before returning it to the pool (or evicts the connection via `hasError = true` on cleanup failure / timeout cancellation).
  - Semicolon termination ensures queries starting with `WITH cte AS (...) SELECT ...` compile cleanly.
  - Because `sp_set_session_context` emits no result sets, `result.recordset` and `result.recordsets` are unaffected.
  - Multi-statement batches (`ExecuteSQLBatch`, `ExecuteSQLBatchWithSharedParameters`, `ExecuteSQLBatchStatic`) stamp **once** at the top of the batch for all statements.
- **PostgreSQL (`packages/PostgreSQLDataProvider/src/rlsSessionStamping.ts`):**
  - **Folded 1-RTT `BEGIN` + 11-key `set_config` (`BuildFoldedPostgreSQLBeginAndStampSQL` / `BeginAndApplyPostgreSQLSessionStamp`):** Outside an ambient transaction, PostgreSQL checks out a `PoolClient`, sends `BEGIN [READ ONLY]; [SET LOCAL statement_timeout = ...;] SELECT set_config(...11 keys..., true);` in **one simple-protocol multi-statement round-trip** (using `client.escapeLiteral` with automatic fallback to sequential parameterized `set_config`), runs the caller query (or all N statements in `ExecuteSQLBatch`), and executes `COMMIT` (or `ROLLBACK` on error, discarding the client if `ROLLBACK` fails). That reduces a stamped standalone pool query from **4 RTTs to 3 RTTs** (cutting loopback stamping overhead in half) and amortizes `ExecuteSQLBatch` to `2 + N` RTTs (1 folded `BEGIN; set_config` + N statements + 1 `COMMIT`). Because `is_local = true` has `SET LOCAL` semantics, PostgreSQL automatically clears every GUC when the transaction ends.
  - Inside an ambient transaction (`BeginEntityTransaction()`): runs the single parameterized 11-key `SELECT set_config(..., true)` on the active transaction client without opening a nested `BEGIN`.
  - `DescribeStatement` (`SELECT * FROM (<sql>) _q LIMIT 0`) uses the same folded `BEGIN READ ONLY; SELECT set_config(...);` path when `EnableRLSSessionStamping` is enabled.

### Async Entry Points & Post-Commit Context Propagation

Every server entry point binds its resolved user into `RLSSessionContext.Instance.RunWithUser(...)`:

- **MJServer HTTP & GraphQL (`packages/MJServer/src/auth/unifiedAuthMiddleware.ts` & `packages/MJServer/src/context.ts`):** Binds `userPayload.userRecord` across the entire Express / Apollo GraphQL request lifecycle and propagates `EnableRLSSessionStamping`, `LogUnstampedRLSStatements`, and `OnUnstampedRLSStatement` onto all per-request and read-only providers (both `ConfigureFromGlobalSync` and async factories).
- **MJServer WebSockets / Subscriptions (`packages/MJServer/src/index.ts`):** Binds the authenticated user on `graphql-ws` `onConnect` and per-operation `context` callbacks.
- **Database `Save`/`Delete` & Post-Commit Tasks (`packages/MJCore/src/generic/databaseProviderBase.ts` & `packages/GenericDatabaseProvider/src/GenericDatabaseProvider.ts`):** `DatabaseProviderBase.Save`/`Delete` bind `user` into `RLSSessionContext` when invoked outside an ambient request scope (pre-auth webhooks, background workers), and `RunAfterCommit`/`ScheduleAfterCommit` capture `RLSSessionContext.Instance.GetAmbientUser()` at registration time so `RunDetached` callbacks never lose caller identity.
- **AI Agents (`packages/AI/Agents/src/base-agent.ts`):** Wraps `BaseAgent.Execute` inside `RLSSessionContext.Instance.RunWithUser(params.contextUser, ...)` whenever `params.contextUser` is provided.
- **Scheduled Jobs (`packages/Scheduling/engine/src/ScheduledJobEngine.ts`):** Wraps `StartPolling`, polling ticks, `ExecuteScheduledJobs`, and `ExecuteScheduledJob` inside `RLSSessionContext.Instance.RunWithUser(contextUser, ...)`.
- **MCP Server (`packages/AI/MCPServer/src/Server.ts`):** Wraps every `registerTool` handler in `RLSSessionContext.Instance.RunWithUser(sessionContext.user ?? null, ...)`.
- **A2A Server (`packages/AI/A2AServer/src/Server.ts`):** Wraps `authenticateRequest` (`next()`) and `generateAgentCard` inside `RLSSessionContext.Instance.RunWithUser(...)`.
- **Component Registry Server (`packages/ComponentRegistry/src/Server.ts`):** Binds Express middleware, `loadRegistry`, and all `/api/v1/health` and `/api/v1/components` handlers to the active ambient user (or explicit System user).

### Direct Database Pool Callers Audit

| Location | Usage | RLS Impact & Disposition |
| --- | --- | --- |
| `packages/SQLServerDataProvider/src/SQLServerDataProvider.ts` (`ExecuteSQLWithPool`) | Legacy static pool execution helper on SQL Server | Inherits `EnableRLSSessionStamping` and `resolveRLSSessionStamp` from `Metadata.Provider` when active so static callers stamp `contextUser` (or clear all 11 keys fail-closed). Direct `pool.request()` / `new sql.Request()` calls outside core/allowlisted harnesses are blocked by CI (`RawSqlPoolCompliance`). |
| `packages/MJServer/src/index.ts` (`SQLServerDataProvider.ExecuteSQLWithPool` PG shim) | Compatibility monkey-patch for legacy pool callers under PostgreSQL | When `EnableRLSSessionStamping` is enabled on the active `PostgreSQLDataProvider`, routes through `pgProvider.ExecuteSQL(..., contextUser)` so every statement is stamped. |
| `packages/MJServer/src/index.ts` (startup connectivity probes) | `SELECT 1` health check on pool creation | Reads no entity tables; no RLS exposure. |
| `packages/MJServer/src/pgCompatPool.ts` (`createMSSQLCompatPool`) | Legacy SQL-Server-shaped pool wrapper for PostgreSQL | Only wraps startup/health/legacy compatibility; entity reads/writes flow through `PostgreSQLDataProvider`. |
| `packages/AI/Vectors/Database-PGVector/src/PgVectorDatabase.ts` | Standalone pgvector database client | Connects to external/dedicated vector store (not `__mj` entity tables); if colocated in the same DB in a future deployment, must use a separate login or respect tenant filtering. |
| `packages/MJInstaller/src/adapters/PostgresAdapter.ts` | CLI installer bootstrap (`CREATE DATABASE`, schema migrations) | Maintenance/bootstrap CLI running under operator/bypass credentials, outside MJAPI runtime. |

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
| **SQL Server** | `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE`, `OPENXML`, `fn_rls_*` | `SQL_SERVER_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **PostgreSQL** | `set_config(...)`, `pg_catalog.set_config(...)`, `"set_config"(...)`, `set_session_authorization(...)`, `fn_rls_*` | `POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **PostgreSQL** | Unicode-escaped identifier smuggling (`U&"\0073et_config"(...)`, `U&"\+000073et_config"(...)`, `U&"!0073et_config" UESCAPE '!' (...)`) | `FindForbiddenFunctionCalls` Unicode escape decoder (`@memberjunction/sql-parser`) |
| **PostgreSQL** | `SET ROLE`, `SET LOCAL mj.user_id`, `SET SESSION AUTHORIZATION`, `RESET`, CTE smuggling | `IsReadOnlyQuery`, `SqlDocument.HasStackedStatements()`, `ClientClauseScreen` |
| **PostgreSQL** | `query_to_xml*`, `dblink*`, `ts_stat`, `ts_rewrite`, `pg_read_file`, `lo_*` | `POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions` (`FindForbiddenFunctionCalls`) |
| **Both Engines** | Caller SQL targeting `*_Unfiltered` backing views, base tables of enforced entities, unknown/unparsed relations, or trailing-space delimited names (`[Conversation ]`) | Hardened `FindForbiddenRLSObjectReferences` (`@memberjunction/sql-parser`) + parser allow-list screen `ClientClauseScreen.AssertStatementRelationsAllowListed` (refuses any relation that is not a registered entity `BaseView`, an in-scope CTE, a safe argument-only TVF, or an explicit allow-list entry when RLS enforcement is active) wired into `SafetyGate`, `RenderPipeline`, `ClientClauseScreen`, `ResolverBase`, and `ViewOperationsHandler` |
| **Both Engines** | Dynamic SQL (`EXEC (...)`, `EXEC sp_executesql ...`, PostgreSQL `EXECUTE ...`) | `IsReadOnlyQuery` (`@memberjunction/sql-parser`) inside `SafetyGate.AssertSafeToExecute` and `ClientClauseScreen.readOnlyStatementReads` (refuses any non-`SELECT`/`WITH` or stacked statement before execution) |
| **PostgreSQL** | Defense-in-depth containment for caller SQL (`readOnlyTransaction: true`) | `BEGIN READ ONLY; SELECT set_config(...); ... ROLLBACK` + `pg_advisory_unlock_all()` + unconditional next-statement stamp |

### Known Native RLS Boundary: Non-`LEAKPROOF` / Error Side-Channels

Live verification in `IT217` (`NRP8`) confirms an important engine difference when an untrusted predicate evaluates a leaky expression (such as `1 / CASE WHEN SecretPayload = '...' THEN 0 ELSE 1 END`) against hidden rows:

- **PostgreSQL:** Enforces RLS policies and `security_barrier = true` views **before** non-`LEAKPROOF` operators (including division `/`), so hidden rows are never evaluated by the leaky expression (`ThrewError = false`, exact authorized row count returned).
- **SQL Server:** Inline TVF filter predicates do not provide a `LEAKPROOF` barrier against arbitrary error-raising expressions (`ThrewError = true`, `RowCount = 0`). Rows are never returned, but an error side-channel can reveal existence if arbitrary user SQL is allowed.

**Operational Rule:** Native database RLS is a **defense-in-depth floor**, never a license to weaken MJ's SQL parser gates. Always keep `ClientClauseScreen`, `IsReadOnlyQuery`, `FindForbiddenFunctionCalls`, and Field-Level Security enabled in front of native RLS.

---

## 7. Live Verification & Latency Benchmarks (`IT217`)

Every invariant is validated end-to-end in `IT217 - Native RLS Proof Slice` (`native-rls-proof-slice`, checks `NRP1`–`NRP11`) on both SQL Server 2022 and PostgreSQL 16 using an isolated temporary schema, a real non-bypass shared service login on a `max: 2` connection pool, and a real bypass login:

| Check | Invariant Verified | SQL Server 2022 | PostgreSQL 16 |
| --- | --- | --- | --- |
| `NRP1` | Shared non-bypass login + `max: 2` pool + 40 interleaved concurrent users + direct base-table reads | **PASS** (0 cross-user bleed) | **PASS** (0 cross-user bleed) |
| `NRP2` | Unstamped fail-closed (`0` rows after prior user on same pool) + internal skipped-read key wiping + `OnUnstampedRLSStatement` caller label + ALS fallback + `RunWithoutUser` masking | **PASS** | **PASS** |
| `NRP3` | `spCreate` / `spUpdate` view readback under read+write RLS + cross-user INSERT / UPDATE / reparent / DELETE blocked | **PASS** | **PASS** |
| `NRP4` | 6-persona + unstamped App-vs-DB parity (owner, multi-role OR, exempt role, magic-link guests A/B/unscoped, impersonation) across view & base table | **PASS** (100% parity) | **PASS** (100% parity) |
| `NRP5` | Adversarial caller-SQL identity-tampering matrix + live pool containment | **PASS** | **PASS** |
| `NRP6` | Bypass-role isolation + PG table-owner `FORCE ROW LEVEL SECURITY` + unconfigured raw `EnableRLSSessionStamping === false`, default `'sensitive'` rollout, and explicit `'off'` opt-out | **PASS** | **PASS** |
| `NRP7` | Live latency benchmark (150 single + 50 5-query batch loopback, `~2 ms` RTT TCP proxy, and 20-parallel-on-pool-10 saturation) | **PASS** | **PASS** |
| `NRP8` | Known native boundary / non-`LEAKPROOF` error side-channel probe | **PASS** (`ThrewError=true, Rows=0`) | **PASS** (`ThrewError=false, Rows=3`) |
| `NRP9` | Shared-cache poisoning prevention (lazy cache load inside Alice's ambient request loads all 7 rows without losing Alice's outer 3-row scope) | **PASS** | **PASS** |
| `NRP10` | Real MJ server unstamped-caller census (`UserCache`, `ProviderBase.Refresh`, `ResourcePermissionEngine`, `AIEngine`, `RunView`, Save/Delete, `RunAfterCommit`, `SchedulingEngine`) | **PASS** (0 unstamped) | **PASS** (0 unstamped) |
| `NRP11` | Live driver DDL dual-DB parity (`SQLServerRLSEnforcementDriver` / `PostgreSQLRLSEnforcementDriver`: Native + Deny subtraction + per-op write parity + 3VL NULL-owner write block + View wrapper `vwX_Unfiltered`/`vwX` + per-op native retention + caller-SQL refusal + PG dependent joining view `pg_depend` `security_invoker` + PG `SECURITY DEFINER` non-bypass owner + S3 cross-table enforced policy composition + missing indexes) | **PASS** (100% parity) | **PASS** (100% parity) |

### Measured Latency Overhead (`NRP7` — Loopback & `~2 ms` LAN RTT TCP Proxy, Warmed Pool)

| Engine | Network Path | Workload | Unstamped p50 | Stamped p50 | p50 Delta | Stamped p95 | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **SQL Server 2022** | Loopback | Single (150 runs) | 1.63 ms | 1.81 ms | **+0.18 ms** | 2.66 ms | Same-batch `sp_set_session_context`, 0 extra RTTs |
| **SQL Server 2022** | Loopback | 5-query batch (50 runs) | 2.26 ms | 1.66 ms | **<= 0.50 ms** (noise floor) | 2.44 ms | 1 prefix amortized across 5 statements |
| **SQL Server 2022** | Loopback | 20-parallel on pool-10 | 6.26 ms (wall) | 7.49 ms (wall) | **+1.23 ms (0 timeouts)** | — | Warmed pool; 20/20 passed |
| **SQL Server 2022** | `~2 ms` RTT proxy | Single (60 runs) | 7.34 ms | 8.06 ms | **+0.72 ms** | 9.14 ms | Confirms **0 extra RTTs** over real network latency |
| **SQL Server 2022** | `~2 ms` RTT proxy | 5-query batch (25 runs) | 7.92 ms | 8.13 ms | **+0.21 ms** | 8.63 ms | 0 extra RTTs |
| **SQL Server 2022** | `~2 ms` RTT proxy | 20-parallel on pool-10 | 19.67 ms (wall) | 22.45 ms (wall) | **+2.78 ms (0 timeouts)** | — | Warmed pool; 20/20 passed |
| **PostgreSQL 16** | Loopback | Single (150 runs) | 0.54 ms | 1.34 ms | **+0.80 ms** | 1.70 ms | Folded 3-RTT (`BEGIN; set_config` + query + `COMMIT`) |
| **PostgreSQL 16** | Loopback | 5-query batch (50 runs) | 1.06 ms | 1.86 ms | **+0.80 ms** (~0.16 ms/query) | 2.26 ms | 1 folded `BEGIN; set_config` + 1 `COMMIT` amortized |
| **PostgreSQL 16** | Loopback | 20-parallel on pool-10 | 1.74 ms (wall) | 3.94 ms (wall) | **+2.20 ms (0 timeouts)** | — | Warmed pool; 20/20 passed |
| **PostgreSQL 16** | `~2 ms` RTT proxy | Single (60 runs) | 3.21 ms | 9.68 ms | **+6.47 ms** | 10.23 ms | Honest 3 RTT vs 1 RTT over ~2 ms LAN RTT |
| **PostgreSQL 16** | `~2 ms` RTT proxy | 5-query batch (25 runs) | 6.49 ms | 9.63 ms | **+3.14 ms** (~0.63 ms/query) | 10.38 ms | Batching amortizes the 2 extra RTTs across all 5 queries |
| **PostgreSQL 16** | `~2 ms` RTT proxy | 20-parallel on pool-10 | 7.58 ms (wall) | 22.67 ms (wall) | **+15.09 ms (0 timeouts)** | — | Warmed pool; honest 3× RTT ratio under full saturation, 20/20 passed |

> **PostgreSQL Latency & Deployment Guidance:** On PostgreSQL, transaction-local stamping (`BEGIN; set_config(...)` + query + `COMMIT`) adds 2 network round-trips per standalone statement — measured at **+6.47 ms p50** on single queries, **+0.63 ms/query** on 5-query batches, and **~3× wall time** under 20-parallel single-statement saturation across a `~2 ms` LAN RTT. The cost of evaluating database-enforced predicates on every query is accepted, measured, and optimized — never traded away for weaker security:
> 1. **Co-locate MJAPI and PostgreSQL in the same availability zone / low-RTT network** so per-RTT latency stays sub-millisecond (`<= 1 ms`). Avoid cross-region or high-latency links between MJAPI and PostgreSQL when native RLS is enabled.
> 2. **Batch multi-entity reads with `RunViews` / `ExecuteSQLBatch`:** `ExecuteSQLBatch` wraps all *N* statements inside a single folded `BEGIN; set_config(...) ... COMMIT`, amortizing the 2 extra RTTs across the entire batch (`~0.63 ms`/query at 2 ms RTT).
> 3. **Keep predicate columns indexed:** CodeGen extracts `RequiredIndexes` from every parsed RLS filter and emits missing non-clustered / B-tree indexes automatically when enforcement is enabled for an entity.

---

## 7b. Deterministic Classification, Enforcement Layers & Rollout Switch

Turning on RLS means the rule is enforced by the **database** where it can be (`Native`), by a **filtered view wrapper** where native base-table policies cannot hold (`View`), and explicitly flagged as a warning when it can only run in MJ's application server (`Application`):

| Enforcement Layer | Meaning | Database Mechanism | UI Badge |
| --- | --- | --- | --- |
| **`Native`** | Every column exists on the base table (or an IS-A parent table); every referenced object is a known entity base table, a verified schema-bound helper view (such as `__mj.vwUserHeldAuthorizations`), a safe built-in function, or a `vw*` base view deterministically rewritable to its base table; all `{{Token}}` placeholders map to the 11 canonical `RLS_SESSION_KEYS` with compatible column types. | **SQL Server:** `WITH SCHEMABINDING` inline TVFs + `CREATE SECURITY POLICY` (`FILTER` + 4 `BLOCK` predicates with 3VL-safe `CASE WHEN`). **PostgreSQL:** `ENABLE` + `FORCE ROW LEVEL SECURITY`, per-command `CREATE POLICY`, optional `SECURITY DEFINER` helper owned by `mj_rls_bypass` for self-references, and `security_invoker = true, security_barrier = true` on the entity's own view and every dependent joining view (`pg_depend`). | Green badge (`Native DB RLS`) |
| **`View`** | Filter reads view-only / virtual columns, references an unverified view or non-built-in function, or self-references the protected table on SQL Server (error 33503). | CodeGen emits `vwX_Unfiltered` plus filtered public `vwX` (`WITH (security_barrier = true)` on PostgreSQL) reading `vwX_Unfiltered`. **Per-operation native retention:** any operation (`Create`, `Update`, `Delete`) whose own filters classify `Native` still receives native base-table write policies! Operations without native write policies remain **application-layer enforced** (noted plainly in the UI badge panel). Caller-SQL screens (`FindForbiddenRLSObjectReferences`) refuse `*_Unfiltered` and enforced base tables on both dialects. | Blue info badge (`Filtered View Wrapper`) + plain write-scope note |
| **`Application`** | Filter is unbound (unverified), cannot be parsed cleanly on the active platform (e.g., missing PostgreSQL `PlatformVariants` on T-SQL bracket syntax), uses unmapped tokens (e.g. `{{ActingCompanyIDs}}`), compares a token to an incompatible column type, or invokes forbidden functions. | Enforced by MJ's server only; **never** silently called database RLS. Enabling `entityOverrides: { '<Entity>': 'on' }` for an `Application`-layer entity logs a startup warning via `ValidateRLSRolloutAtStartup` as well as in CodeGen. | Amber warning badge + alert banner (`Application-Only (Warning)`) |

### Key Enforcement Semantics & Engine Rules

1. **Deny Rows Always Subtract (`EntityPermissionInfo.IsDeny`):** `CompileRLSEntityEnforcementRules` partitions `Allow` and `Deny` permission rows strictly. A `Deny` row (with or without an RLS filter) **never** adds a role to `ExemptRoleIDs` or `FilteredRoles`; instead its `RoleID` is added to `DeniedRoleIDs` and compiled into a top-level `NOT hasAnyRole(DeniedRoleIDs)` guard in `BuildRLSAllowedExpression`, mirroring `EntityInfo.GetUserPermisions` and `UserExemptFromRowLevelSecurity`.
2. **Unified Empty-Identity `NULL` Semantics:** Both MJ's application layer (`RowLevelSecurityFilterInfo.MarkupFilterText` / `MarkupFilterParameterized`) and the native database layer (`NULLIF(..., '')`) evaluate empty or absent `User*`, `ScopeResourceID`, and `ScopeResourceType` identity attributes as SQL **`NULL`** (never empty string `''`) in whole-literal token placements. Consequently, negative predicates like `Email <> '{{UserEmail}}'` evaluate to SQL `UNKNOWN` (fail-closed, 0 rows) on both layers when `UserEmail` is empty. (For API-key `Acting*` tokens, an absent acting context leaves the token unresolved, which `unresolvedBehavior: 'match-nothing'` collapses to `(1=0)` fail-closed in the app layer and `NULLIF(..., '')` evaluates as SQL `NULL` natively.)
3. **PostgreSQL Self-Reference Helper Ownership & Caller-SQL Refusal:** When a PostgreSQL policy self-references its own protected table, `PostgreSQLRLSEnforcementDriver` generates `fn_rls_<table>_<op>_check(...)` with `SECURITY DEFINER SET search_path = pg_catalog, "<schema>", pg_temp` and runs `ALTER FUNCTION ... OWNER TO "<bypassRole>"` (`mj_rls_bypass`). Because the helper executes as `mj_rls_bypass` (a plain `NOLOGIN` role with no `BYPASSRLS` attribute; human maintenance logins receive `GRANT "mj_rls_bypass" TO <login>` and/or `BYPASSRLS`), `pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')` is true inside the helper, immediately short-circuiting the outer `FORCE ROW LEVEL SECURITY` policy with **zero infinite recursion** — even when the base table is owned by the non-bypass service login (`NRP11`). Both `SQL_SERVER_GRAMMAR` and `POSTGRESQL_GRAMMAR` forbid calling `fn_rls_*` from caller SQL so untrusted queries cannot invoke generated helpers with arbitrary arguments.
4. **PostgreSQL Dependent Joining Views (`pg_depend`):** Enabling RLS on a PostgreSQL base table sets `security_invoker = true, security_barrier = true` on the entity's own base view, its usable alternate base views, every joining entity view discovered from metadata (`FindDependentViewsForEntity`), **and** dynamically propagates `security_invoker = true, security_barrier = true` to every dependent view in `pg_depend` / `pg_rewrite` (recursive CTE `DO $$` block) so cross-entity views owned by the migration login cannot bypass table RLS (`NRP11`).
5. **Write-Path Identity Requirements:** When write policies are enabled on an entity, any operation (`Create`, `Update`, `Delete`) with no matching `Allow` grant permits **only** the bypass role. Every server path that writes to an enforced table — CRUD saves, cascade procedures, triggers, record-change/audit loggers, and post-commit jobs — must carry an identity whose roles hold the corresponding operation grant (or run under the dedicated maintenance bypass connection for schema/migration operations).
6. **Cross-Table Enforced Policy Composition (Policy A Reading Enforced Table B):**
   - **Rule 1 (Self-contained filters — REQUIRED):** Every RLS filter MUST express its own complete predicate against referenced tables (e.g., `ParentBID IN (SELECT b.ID FROM TableB b WHERE b.OwnerUserID = '{{UserID}}')`) and MUST NEVER rely on another table's RLS policy to implicitly filter a subquery. Neither MJ's application layer (`RunView`) nor SQL Server's `SECURITY POLICY` predicate TVFs evaluate Table B's RLS policy inside Policy A.
   - **Rule 2 (Consistent parent-child policies — 100% Parity):** When Filter A is self-contained and Table B is also enforced with an equivalent or broader policy for the same principal, **Application layer, SQL Server Native, and PostgreSQL Native return identical rows** (verified live in `NRP11` S3a).
   - **Rule 3 (Asymmetric stricter Policy B — Known Engine Difference):** If Table B's policy is stricter than Filter A's subquery (or the caller has no read grant on Table B), SQL Server ignores Table B's policy inside `fn_rls_A` (matching App layer), whereas PostgreSQL's inline `CREATE POLICY` evaluates **both** Filter A and Table B's policy (fail-closed intersection, verified live in `NRP11` S3b). Avoid designing filters that require a user to authorize through a table they are forbidden from reading on PostgreSQL, or assign `View`/`Application` enforcement for that entity.
7. **Generic Orchestration vs. Platform Drivers:**
   - **Generic layer (`@memberjunction/sql-parser` & `@memberjunction/generic-database-provider`):** Owns deterministic AST classification (`ClassifyRowLevelSecurityFilter`), platform profile capabilities (`RLS_PLATFORM_PROFILES`), view/token rewriting (`RewriteFilterForNativeEnforcement`), caller-SQL object screening (`FindForbiddenRLSObjectReferences`), runtime session stamping orchestration (`PrepareSameBatchRLSStampForProvider` / `ExecuteWithTransactionLocalRLSStampForProvider` with fail-closed empty-SQL guards), rollout mode evaluation + startup warnings (`EvaluateRLSEntityRollout`, `ValidateRLSRolloutAtStartup`), the bootstrap-entity lockout guard (`AssertEntityEligibleForRLSEnforcement` protecting `MJ: Users` and `MJ: User Roles`), multi-role permission compilation with Deny subtraction (`CompileRLSEntityEnforcementRules`), and unified predicate expression assembly (`BuildRLSAllowedExpression`).
   - **Concrete platform drivers (`SQLServerRLSEnforcementDriver`, `PostgreSQLRLSEnforcementDriver`):** Implement `IRowLevelSecurityEnforcementDriver` solely to supply dialect expression primitives (`RLSDialectPrimitives`), report `Capabilities`, and emit platform-specific DDL (`GenerateNativeEnforcement`, `GenerateViewWrapper`, `GenerateRequiredIndexes`).

### Behavioral Change Note (Release Notes): Empty-Identity Whole-Literal Tokens

> **Applies to all installations (even with `rlsEnforcement.mode = 'off'`):** To guarantee identical fail-closed semantics between MJ's application-layer RLS (`RowLevelSecurityFilterInfo.MarkupFilterText` / `MarkupFilterParameterized`) and database-native RLS (`NULLIF(..., '')`), whole-literal identity tokens whose value is empty or absent (`'{{UserEmail}}'`, `'{{ScopeResourceID}}'`, `'{{ScopeResourceType}}'`) now substitute SQL **`NULL`** instead of empty string `''`.
>
> - **Why:** Under the previous `''` substitution, a negation filter such as `Email <> '{{UserEmail}}'` evaluated to `Email <> ''` (matching every non-empty row!) when `UserEmail` was empty, whereas native RLS evaluated `Email <> NULL` (`UNKNOWN` -> 0 rows).
> - **Migration note for custom filters:** Zero shipped MJ or Open App filters are affected. If a custom filter previously checked for an absent magic-link scope using `'{{ScopeResourceID}}' = '' OR ...`, that expression now evaluates to `NULL = ''` (`UNKNOWN`, returning no rows for that branch) and should be updated to `'{{ScopeResourceID}}' IS NULL OR ...`.

### Sensitive Entity Set (`SENSITIVE_RLS_ENTITY_NAMES`) & Immutable Ownership Triggers

When `rlsEnforcement.mode = 'sensitive'` (the default), native database RLS is enforced across all **71 core sensitive entities** defined in `SENSITIVE_RLS_ENTITY_NAMES` (`packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts`):

| Domain | Entities Enrolled (`SENSITIVE_RLS_ENTITY_NAMES`) |
| --- | --- |
| **Conversations & Suggestions** | `MJ: Conversations`, `MJ: Conversation Details`, `MJ: Conversation Detail Attachments`, `MJ: Conversation Detail Artifacts`, `MJ: Conversation Detail Ratings`, `MJ: Conversation Artifacts`, `MJ: Conversation Branches`, `MJ: Comments`, `MJ: Field Suggestions`, `MJ: Agent Channels`, `MJ: Agent Channel Participants` |
| **AI Runs, Prompts & Sessions** | `MJ: AI Prompt Runs`, `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, `MJ: AI Agent Requests`, `MJ: AI Agent Suggestions`, `MJ: AI Agent User Policies`, `MJ: AI Agent User Policy Communication Channels`, `MJ: AI Agent Sessions`, `MJ: AI Agent Session Channels`, `MJ: AI Agent Session Bridge Participants`, `MJ: Projects`, `MJ: Identity Claims` |
| **Transcripts & Notetaker** | `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`, `MJ: Notetaker Templates`, `MJ: Notetaker Sessions`, `MJ: Notetaker Session Participants`, `MJ: Notetaker Recording Shards`, `MJ: Notetaker Notes` |
| **Connected Accounts & Work Surfaces** | `MJ: User Connected Accounts`, `MJ: User Connected Account Bindings`, `MJ: User Connected Account Tokens`, `MJ: User Work Surface Preferences`, `MJ: Work Activities` |
| **User Notifications, Settings & Routines** | `MJ: User Notifications`, `MJ: User Notification Preferences`, `MJ: User Settings`, `MJ: User Routines`, `MJ: User Routine Runs`, `MJ: User Routine Recipients` |
| **Operational Logs, Comms, Auth & Diagnostics** | `MJ: Action Execution Logs`, `MJ: Communication Runs`, `MJ: Communication Logs`, `MJ: Communication Subscriptions`, `MJ: Diagnostic Sessions`, `MJ: Diagnostic Bundles`, `MJ: Magic Link Invites`, `MJ: O Auth Authorization States`, `MJ: Audit Logs`, `MJ: MCP Tool Execution Logs`, `MJ: Search Execution Logs`, `MJ: User Record Logs`, `MJ: User View Runs`, `MJ: User View Run Details`, `MJ: API Keys` |
| **Containers, Artifacts & Files** | `MJ: Collections`, `MJ: Collection Permissions`, `MJ: Collection Artifacts`, `MJ: Artifacts`, `MJ: Artifact Versions`, `MJ: Artifact Version Attributes`, `MJ: Artifact Permissions`, `MJ: Record Artifacts`, `MJ: File Entity Record Links`, `MJ: Files` |
| **Meetings & Waiting Room** | `MJ: Meetings`, `MJ: Meeting Participants`, `MJ: Meeting Waiting Room Entries`, `MJ: Meeting Recording Segments` |

Additional database-level hardening on the sensitive set:

- **Immutable ownership triggers (`trg*_ImmutableOwnership`):** Both SQL Server and PostgreSQL install `BEFORE`/`AFTER` triggers on sensitive user-owned tables forbidding mutation of primary-key `ID`, ownership, or parent-binding columns (`UserID`, `OwnerUserID`, `ConversationID`, `TranscriptID`, `NotetakerSessionID`, `UserConnectedAccountID`, `WorkSurfaceTypeID`, `ExternalItemKey`, `RequestForUserID`, `AgentSessionID`, `AgentUserPolicyID`, `CreatedByUserID`, `ClaimedByUserID`, `RoutineID`), blocking writes to soft-deleted `Conversation` rows (and child inserts/updates targeting soft-deleted conversations, while permitting in-flight `AIAgentRun` rows in `Running`/`Paused`/`AwaitingFeedback` status to save their finalization state), and restricting `Conversation.__mj_DeletedAt` (soft-delete and restore) to the conversation owner except under the `mj_rls_bypass` maintenance role, `db_owner`, or the `System` role. **Mode & scope notes:**
  - Because all ownership triggers gate via `fn_mj_rls_is_table_enforced`, write-blocking on soft-deleted conversations and immutable-ownership checks are enforced while native RLS is active (`rlsEnforcement.mode = 'sensitive'` [default] or `'all'`) and inert under explicit `rlsEnforcement.mode = 'off'`.
  - **Soft-delete read invisibility:** `vwConversations` filters `__mj_DeletedAt IS NULL` for all callers (including `System`), and all Conversation child RLS filters (UI, Feedback Reviewer, Support Compliance, Widget Guest, Agent Channels, Agent Channel Participants) require `c.__mj_DeletedAt IS NULL`. `UI: Accessible Conversations` omits `__mj_DeletedAt IS NULL` intentionally so owners can restore soft-deleted rows on SQL Server (where a table `FILTER PREDICATE` also gates `UPDATE`). IS-A subtypes `MJ: Comments` and `MJ: Field Suggestions` read through their own CodeGen-generated views (`vwComments`, `vwFieldSuggestions`), which do not yet automatically inherit a parent entity's `DeleteType = 'Soft'` filter when soft-deleted through `MJ: Conversations`.
  - **Administrators:** an administrator who is neither `System` nor `db_owner` / `mj_rls_bypass` cannot delete or restore another user's conversation.
  - **`AllowRecordMerge` on `MJ: Conversations`:** MJ metadata validation requires `AllowRecordMerge = true` for `DeleteType = 'Soft'` entities with API deletes enabled. Record merge requires an authenticated non-scope-limited caller (and `entity:merge` API key scope), refuses IS-A subtypes, and executes under active RLS and ownership triggers — because child triggers forbid changing `ConversationID` for non-`System` callers, merging two conversations that already have child rows requires `System` / bypass execution.
- **Zero unfiltered developer/integration grants on private stores:** Strictly owner-only stores (`MJ: User Connected Accounts`, `MJ: User Connected Account Tokens`, `MJ: User Work Surface Preferences`, `MJ: Work Activities`) revoke unfiltered `cdp_Developer` / `cdp_Integration` view and CRUD routine grants so there is no ambient administrator read path.
- **No process-global caching (`AuditBaseEngineConfigsForSensitiveEntities`):** Process-global server `BaseEngine` caches must never load entities from `SENSITIVE_RLS_ENTITY_NAMES`.
- **PostgreSQL view `security_invoker` preservation:** CodeGen emits PostgreSQL base views with `security_invoker = true` (and `security_barrier = true` on RLS-enforced entities) so view reads always evaluate policies as the invoking non-bypass service login.
- **Entity delete FK coverage:** Any new core table referencing `__mj.Entity(ID)` must register its deletion/nullification policy in `packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json` and update `spDeleteEntityWithCoreDependencies` on both SQL Server and PostgreSQL (guarded by `delete-entity-fk-coverage.test.ts`).

### Rollout Configuration (`mj.config.cjs` → `rlsEnforcement`)

```javascript
rlsEnforcement: {
  mode: 'sensitive',         // 'sensitive' (default) | 'all' | 'off' (explicit opt-out)
  entityOverrides: {},       // optional per-entity { 'MJ: Conversations': 'on' | 'off' }
  allowBootstrapEntities: false, // MUST stay false unless cold-boot UserCache reads are explicitly covered
  bypassRoleName: 'mj_rls_bypass',
  classifyFilters: true,     // re-classify every MJ: Row Level Security Filters row on CodeGen runs
}
```

### CI Unstamped-Caller Census Gate (`MJ_RLS_STAMPING_CENSUS=1`)

Setting `MJ_RLS_STAMPING_CENSUS=1` on server integration runs arms `EnableRLSSessionStamping = true` and fails any bundle where `OnUnstampedRLSStatement` observes a single unstamped SQL caller label. Both the SQL Server and PostgreSQL CI lanes in `.github/workflows/integration.yml` run this census gate on every PR so new unstamped server code paths cannot slip in before rollout.

---

## 8. Developer & Operator Checklist

### When Writing Server Code
1. **Always pass `contextUser`** into `RunView`, `RunViews`, `GetEntityObject`, `ExecuteSQL`, and `ExecuteSQLBatch`.
2. **Bind `RLSSessionContext.Instance.RunWithUser(user, fn)`** at every custom entry point (HTTP extensions, webhooks, queue consumers, scheduled jobs) so internal helper calls inherit ambient identity via `AsyncLocalStorage`.
3. **Protect process-global shared caches:** Any singleton cache load that can be triggered lazily during an end-user request MUST wrap its database reads in `RLSSessionContext.Instance.RunWithUser(systemUser, ...)` so it never inherits the caller's restricted identity.
4. **Never assume unstamped calls fall back to System.** Background jobs that legitimately run as System must explicitly pass or bind the System user (or use the dedicated bypass login for schema/migration work).
5. **Use `RLSSessionContext.Instance.RunWithoutUser(fn)`** whenever a nested block must explicitly mask an outer user context.
6. **Enable `LogUnstampedRLSStatements = true` (or attach `OnUnstampedRLSStatement`)** during staging/pre-rollout testing to surface any missed caller path by exact label before enabling enforcement.

### Who May Change Filters
Creating, changing or deleting a `MJ: Row Level Security Filters` record — or the entity permission that assigns it — is Owner-only, because a filter's text decides which rows every role it is assigned to can read or change. See the [Unified Permissions Guide §5.3](UNIFIED_PERMISSIONS_GUIDE.md#53-who-may-change-access-records--owners-only).

### When Authoring Native RLS Policies & Operating CLI Tools
1. **SQL Server:** Always use inline table-valued functions with `WITH SCHEMABINDING`, exact comma-delimited role matching (`CHARINDEX(',' + LOWER(...) + ',', ',' + LOWER(...) + ',') > 0`), and all four write `BLOCK PREDICATE` clauses (`AFTER INSERT`, `BEFORE UPDATE`, `AFTER UPDATE`, `BEFORE DELETE`).
2. **PostgreSQL:** Always enable **both** `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, wrap every `current_setting('mj.*', true)` in `NULLIF(..., '')`, and declare entity base views `WITH (security_invoker = true, security_barrier = true)`.
3. **Verify zero bypass on MJAPI login & SQL Server `VIEW DEFINITION` grant:** Confirm the runtime MJAPI login (`MJ_Connect`) is NOT `sysadmin`/`db_owner`/member of `mj_rls_bypass` on SQL Server and holds `VIEW DEFINITION` on `[__mj]` **plus every custom schema hosting RLS-enforced entities** (e.g., `GRANT VIEW DEFINITION ON SCHEMA::[acme] TO [MJ_Connect];` after running `mj rls reconcile` for custom schemas). For saved queries over declared views (for example AI Analytics' `vwAIUsageFacts`), the login also needs **database-level** `VIEW DEFINITION` and `SELECT` on `sys.sql_expression_dependencies` (`GRANT VIEW DEFINITION TO [MJ_Connect]; GRANT SELECT ON sys.sql_expression_dependencies TO [MJ_Connect];`): without them the server cannot read what such a view reads, and refuses it for non-Owners. On PostgreSQL the login has `NOSUPERUSER NOBYPASSRLS`, no `mj_rls_bypass` membership, and does not own any table that has row security enabled or an MJ `pol_rls_*` policy (owning unrelated tables is fine). Without `VIEW DEFINITION` on a schema, SQL Server hides `sys.security_policies` in that schema and MJAPI refuses startup under strict checks (`strictStartupCheck`, enabled by default when session stamping is on; warns only if `strictStartupCheck: false` is set explicitly; with `mode: 'off'` an unreadable catalog on any schema holding entities also refuses by default). To opt out cleanly (`mode: 'off'`), always run `mj rls reconcile --mode off` with a bypass login before restarting MJAPI (`MJAPI` refuses startup regardless of `strictStartupCheck` whenever visible DB policies remain while session stamping is disabled).
4. **Point `mj sync push` at your CodeGen (bypass) login:** On a two-login install where `.env` sets `DB_USERNAME=MJ_Connect` for MJAPI and `CODEGEN_DB_USERNAME=MJ_CodeGen` for migrations/CodeGen, `mj sync push` connects with `DB_USERNAME` / `DB_PASSWORD` (MetadataSync config, not `CODEGEN_DB_USERNAME`), so its RLS preflight refuses running as `MJ_Connect` (and fails closed if `VIEW DEFINITION` is missing). Run sync pushes with your bypass login inline — `DB_USERNAME="$CODEGEN_DB_USERNAME" DB_PASSWORD="$CODEGEN_DB_PASSWORD" mj sync push --dir ./metadata` (or set `MJ_CONFIG_FILE`) — and **never** add `MJ_Connect` to `mj_rls_bypass`.
5. **Check before you start MJAPI:** `mj migrate` compiles missing and changed policies after the migrations. Then run `mj rls check` with the MJAPI login: it runs the same check as MJAPI startup, changes nothing, and exits non-zero when MJAPI would refuse to start. If `mj migrate` warned that its login is not exempt, add the login to `mj_rls_bypass` and run `mj migrate` again or `mj rls reconcile`.
6. **Policy digests on PostgreSQL:** each `pol_rls_*` comment holds an `@mj-rls-expr-md5:` digest of the live policy. PostgreSQL leaves out the name of a schema that `search_path` contains, so the digest is always calculated with `search_path` set to `public`. A migration that stamps a digest must do the same.

---

## 9. Troubleshooting

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| Valid user suddenly sees 0 rows when `EnableRLSSessionStamping = true` | Caller omitted `contextUser` outside an `RLSSessionContext.RunWithUser` scope (fail-closed) | Enable `LogUnstampedRLSStatements = true` or hook `OnUnstampedRLSStatement` to identify the exact caller label and pass `contextUser` / wrap in `RunWithUser`. |
| Shared cache returns partial rows after an end-user request | Lazy cache reload inherited ambient request user instead of binding System user | Wrap the shared cache load in `RLSSessionContext.Instance.RunWithUser(systemUser, ...)`. |
| PostgreSQL policy returns rows for unstamped sessions | Policy checked `current_setting('mj.user_id', true) IS NULL` instead of `NULLIF(..., '')` | Always wrap in `NULLIF(current_setting('mj.<key>', true), '')`. |
| PostgreSQL service login sees all rows despite `ENABLE ROW LEVEL SECURITY` | Service login owns the table and `FORCE ROW LEVEL SECURITY` was omitted, OR role has `BYPASSRLS`/`SUPERUSER` | Run `ALTER TABLE ... FORCE ROW LEVEL SECURITY` and verify `rolsuper = false AND rolbypassrls = false` in `pg_roles`. |
| SQL Server throws `RLS session context value for key 'mj.role_ids' (userId=..., email=...) exceeds SQL Server sql_variant limit (... > 4000 characters, ~108 UUID roles). Refusing to truncate.` | User is assigned more than ~108 roles (each UUID + comma = 37 chars) | Consolidate user role assignments below the ~108-role ceiling (the error names the exact `userId` and `email` so operators can inspect the account). |
| SQL Server throws `Operand type clash: nvarchar(max) is incompatible with sql_variant` | Custom code bound `sp_set_session_context` value as `NVARCHAR(MAX)` | Always use `ApplySQLServerSessionStamp` (fixed `NVARCHAR(4000)`). |
| SQL Server throws `Cannot apply native RLS session stamping to a SQL Server batch-first DDL or SHOWPLAN statement` | Batch-first DDL (`CREATE VIEW`, `ALTER PROCEDURE`, `CREATE SECURITY POLICY`, etc.) was executed with stamping enabled | Execute DDL over the dedicated maintenance connection or via internal `MarkInternalRLSSessionStampSkip(options, 'ddl-or-non-tx')`. |
| PostgreSQL throws `Cannot wrap a PostgreSQL non-transactional DDL statement (VACUUM, CREATE/DROP INDEX CONCURRENTLY, CREATE/DROP DATABASE, ALTER SYSTEM, DISCARD) in a native RLS stamping transaction.` | `VACUUM`, `CREATE/DROP INDEX CONCURRENTLY`, `CREATE/DROP DATABASE`, `ALTER SYSTEM`, `DISCARD`, or `TABLESPACE` DDL ran under stamping | Execute maintenance DDL over a dedicated non-RLS maintenance connection or via internal `MarkInternalRLSSessionStampSkip(options, 'ddl-or-non-tx')`. |
| MJAPI refuses to start with `RLS enforcement misconfiguration` after an upgrade | An entity in the sensitive set has no policy, or a live policy differs from its digest | Run `mj rls reconcile` with the CodeGen login, then `mj rls check` with the MJAPI login. |
| CRUD `spCreate` / `spUpdate` returns 0 rows after succeeding | Write policy allowed the row, but read policy does not permit the caller to read back what they wrote | Align read and write predicates so any row a caller is allowed to create/update satisfies the read policy. |

---

## Related Guides & Package References

- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md) — Application-layer RLS and `AuthorizationEvaluator`
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Column-level controls paired with row-level security
- [Filter Builder and Evaluation](FILTER_BUILDER_AND_EVALUATION.md) — How filter predicates compose with security rules
- [`packages/PostgreSQLDataProvider/README.md`](../packages/PostgreSQLDataProvider/README.md) — PostgreSQL session context and RLS support
- [`packages/SQLServerDataProvider/README.md`](../packages/SQLServerDataProvider/README.md) — SQL Server session context and RLS support
