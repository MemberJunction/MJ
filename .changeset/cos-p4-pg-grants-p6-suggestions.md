---
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/sql-converter": minor
"@memberjunction/sqlglot-ts": minor
---

Defensive hardening and follow-up fixes (P4, P6, and validator/connected-account follow-ups):

- **P6:** Replaces process-wide in-flight field suggestion trackers in `ConversationAndCommentDrivers` with request-scoped `AsyncLocalStorage` contexts bound to the exact authorized entity IS-A chain (`RunWithSuggestionAcceptInFlight`, `RunWithSuggestionDispositionInFlight`, `RunWithSuggestionUndoInFlight`, `RunWithSuggestionSupersedeInFlight`), and enforces trusted auto-apply scope evaluation in `MJFieldSuggestionEntityServer.validateOutcomeTransition` whenever an agent is executing (including under `SystemUser`).
- **P4:** Adds forward migration `V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants` (SQL Server + deterministic PostgreSQL counterpart) aligning base-table, base-view, and CRUD routine privileges for `PUBLIC`, `cdp_UI`, `cdp_Developer`, and `cdp_Integration` across `SENSITIVE_RLS_ENTITY_NAMES` and adjacent owner-only/system-only tables with entity metadata `EntityPermission` definitions; updates `@memberjunction/sql-converter` so standalone hand-authored `REVOKE`/`GRANT` migrations transpile cleanly without being dropped as empty markers; adds cross-DB integration check `work-surfaces-security.WS4` (`CheckSensitiveEntityDatabasePrivileges`).
- **Binary CHECK-constraint validator generation (`ValidateDataLengthMatchesBytes`):** Adds AST pass `RewriteBinaryLengthAccess` in `@memberjunction/codegen-lib` (plus prompt guidance and automatic `TryBase64ToBytes` header import) so generated validators for `varbinary`/`BYTEA` fields check decoded byte length rather than base64 character length on both client and server; updates `MJNotetakerRecordingShardEntity.ValidateDataLengthMatchesBytes` and removes the redundant server-only override.
- **Transactional connected-account disconnect:** Routes `MJUserConnectedAccountEntityServer.Save()` (disconnect/revoke) and `.Delete()` through the canonical `DisconnectUserConnectedAccounts` pipeline inside `RunInEntityTransaction` so upstream revocation executes before the transaction and token/binding/work-surface purging plus final persistence commit or roll back atomically.
