---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/integration-test-suite": minor
---

Align ownership triggers, true conversation soft-delete, PostgreSQL helper ACL introspection, and RLS test gates (F1–F6):

- **F1:** Enable MJ Core true soft-delete (`DeleteType = 'Soft'`, `CascadeDeletes = false`, `AllowRecordMerge = true`, `__mj_DeletedAt`) on `MJ: Conversations` with a filtered covering index (`IDX_RLS_Conversation_UserID_CreatedAt_Active`), `NOW()` for PostgreSQL `TIMESTAMPTZ` soft-delete timestamps (`PostgreSQLCodeGenProvider`), and regenerated entity/GraphQL/form definitions so owner deletes preserve conversation children and `AIAgentRun` links intact for observability and owner restore while hiding soft-deleted conversations and their children across `vwConversations` and child RLS filters. Block writes to soft-deleted conversations (except owner restore) and child inserts/updates targeting soft-deleted conversations. Align `AIAgentRun.ConversationID` and `NotetakerSession.TranscriptID` triggers so caller-owned detach (`own X` → `NULL`) and caller-owned first-bind (`NULL` → `own active X`, checking both child and target parent ownership) succeed while direct `X` → `Y` reassignment and cross-owner bind/detach are rejected.
- **F2:** Explicitly reject primary-key `ID` modifications in all 18 ownership triggers across SQL Server and PostgreSQL, and restrict `__mj_DeletedAt` modifications on `Conversation` to the conversation owner (or bypass/System) across all conversations.
- **F3:** Gate all 18 ownership triggers via `fn_mj_rls_is_table_enforced` (`WITH EXECUTE AS OWNER` matching `sp_rls_*` on SQL Server; `pg_policy` matching `pol_rls_*` on PostgreSQL) after bypass/System short-circuiting so triggers remain inert when `rlsEnforcement.mode = 'off'` and evaluate policy state consistently across database principals.
- **F4:** Inspect `fn_rls_*_check` `EXECUTE` ACLs for all non-system DML-privileged roles (`r.rolname NOT LIKE 'pg\_%' ESCAPE '\'` in both driver DDL and introspection) and `PUBLIC`, ensuring idempotent `ReconcileRLSEnforcement` repairs stale grants automatically.
- **F5:** Harden RLS integration test assertions (`IT217`, `IT218`, `IT220`) to verify specific engine error codes, messages, and caller-SQL safety error types alongside rightful-user positive controls.
- **F6:** Calibrate `IT219` I/O ceilings from measured indexed runs on SQL Server and PostgreSQL with an explicit 2x headroom margin alongside plan scan-operator assertions.
