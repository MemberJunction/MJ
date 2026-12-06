---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/integration-test-suite": minor
---

Align ownership triggers, conversation soft-delete, PostgreSQL helper ACL introspection, and RLS test gates (F1–F6):

- **F1:** Enable MJ Core soft-delete (`DeleteType = 'Soft'`, `__mj_DeletedAt`) on `MJ: Conversations` with a filtered covering index (`IDX_RLS_Conversation_UserID_CreatedAt_Active`) and regenerated entity/GraphQL/form definitions so owner deletes retain the soft-deleted conversation shell and detach surviving `AIAgentRun` records (`ConversationID = NULL`) while `CascadeDeletes` continues to clean up child conversation rows. Update `SQLServerCodeGenProvider` so cascading `spDelete*` procedures run inside an atomic `SET XACT_ABORT ON` transaction (`BEGIN TRY`/`CATCH` rollback on error, including fail-closed rollback when invoked inside an ambient transaction) with `CURSOR LOCAL FOR` cascade cursors, matching PostgreSQL's atomic function execution semantics. Align the `AIAgentRun.ConversationID` and `NotetakerSession.TranscriptID` ownership triggers on both SQL Server and PostgreSQL to allow caller-owned detach (`X` → `NULL`) and caller-owned initial bind (`NULL` → active `X`) while rejecting direct `X` → `Y` reassignment and cross-owner detach/bind.
- **F2:** Explicitly reject primary-key `ID` modifications in all 18 ownership triggers across SQL Server and PostgreSQL, and restrict `__mj_DeletedAt` modifications on `Conversation` to the conversation owner (or bypass/System) across all conversations.
- **F3:** Gate all 18 ownership triggers via `fn_mj_rls_is_table_enforced` (`WITH EXECUTE AS OWNER` matching `sp_rls_*` on SQL Server; `pg_policy` matching `pol_rls_*` on PostgreSQL) after bypass/System short-circuiting so triggers remain inert when no native RLS policy is enabled on the table and evaluate policy state consistently across database principals.
- **F4:** Extend `PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner` to inspect `fn_rls_*_check` `EXECUTE` ACLs for all roles holding table DML privileges and `PUBLIC`, ensuring subsequent idempotent `ReconcileRLSEnforcement` runs repair stale helper grants automatically.
- **F5:** Harden RLS integration test assertions (`IT217`, `IT218`, `IT220`) to verify specific engine error codes and caller-SQL safety error types alongside rightful-user positive controls.
- **F6:** Calibrate `IT219` I/O ceilings from measured indexed runs on SQL Server and PostgreSQL with an explicit 2x headroom margin alongside plan scan-operator assertions.
