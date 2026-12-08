---
"@memberjunction/core": minor
"@memberjunction/communication-engine": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/livekit-room-server": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/server": minor
"@memberjunction/sql-dialect": minor
---

Clear all 47 PostgreSQL deterministic integration KnownFailures to zero:

- Add PG-only metadata and view parity migration (`V202612081030__v6.3.x__PG_Metadata_And_View_Parity.pg-only.sql`) restoring the 12 recursive hierarchy views/fields, 7 missing virtual fields (including `vwIdentityClaims` with `security_invoker`/`security_barrier`), `MJ: AI Personas.Name` length parity, removing the stale v5 `MJ: System Events` metadata row, and matching SQL Server's `trgUpdateCommunicationLog` `__mj_UpdatedAt` guard.
- Add the 10 missing PostgreSQL `.pg.sql` query variants for Predictive Studio (`metadata/queries/SQL/predictive-studio-*.pg.sql`) and add `SHARE` to `PostgreSQLQuotingKeywords` in `@memberjunction/sql-dialect` so `FOR SHARE` row locks are not auto-quoted.
- Default `-c jit=off` in `PGConnectionManager` and `MJServer.ToPGPoolConfig` (`BuildPGStartupOptions`) to avoid PostgreSQL 16 LLVM JIT compilation timeouts on complex multi-view RLS queries such as `GetAgentRunTree`.
- Add PostgreSQL branches to `V2SendService.tryAtomicClaimLog` and `claimDueDeferredLogs`, and serialize per-provider concurrent `HandoffOfferRegistry.ResolveForUser` calls so savepoints never interleave non-LIFO or leave PostgreSQL transactions aborted.
- Port dual-dialect integration checks (`predictive-shadow-drift`, `ps-prediction-serving`, `scope-enforcement`, `comms-v2-send`, `fls-*`, `materialized-entity-read`, `materialized-read`, `rubrics`), allowlist genuinely SQL-Server-only T-SQL/RxJS skips (`NT9`, `EF16`–`EF19`), and clear `.github/integration-known-failures/postgresql.json` to `{}`.
