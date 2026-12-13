---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/search-engine": patch
"@memberjunction/server": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/integration-test-suite": patch
---

Fix RLS view-qualifier binding against `BaseView`, IS-A ancestor persisted computed `*RecordUUID` synthetic-row projections, and local-daemon `ECONNREFUSED` handling in `ai-vendor-effort.AVE2`:

- **`@memberjunction/core`**: Stop duplicating raw `GetEffectiveRowFilterWhereClause` inside `ResolveVisibility`'s `ExtraFilter` (where base-table qualifiers such as `[Artifact].[DelegateRecordUUID]` failed to bind against `vwArtifacts` while `RunViews(..., principal)` already enforces the rewritten Read RLS predicate), and add `DatabaseProviderBase.RewriteRowFilterForTargetRelation` used by `BuildEntityRecordNameSQL`.
- **`@memberjunction/generic-database-provider`**: Implement `RewriteRowFilterForTargetRelation` on `GenericDatabaseProvider`, and include IS-A ancestor persisted computed columns (such as `Conversation.LinkedRecordUUID` on `MJ: Field Suggestions` -> `MJ: Comments` -> `MJ: Conversations`) in `BuildRLSSyntheticRowProjectionsParameterized`, `BuildRLSSyntheticRowProjections`, and `EvaluateSyntheticRowWhereClause` even when `EntityInfo.ParentEntityFieldNames` omits virtual/computed parent fields.
- **`@memberjunction/search-engine`**, **`@memberjunction/server`**, **`@memberjunction/core-entities-server`**: Route embedded Read/Delete RLS clauses targeting `BaseView` through `RewriteRowFilterForTargetRelation` for SQL Server and PostgreSQL parity.
- **`@memberjunction/integration-test-suite`**: Treat local-daemon (`LMStudioLLM` / `OllamaLLM`) and loopback `ECONNREFUSED` failures in `ai-vendor-effort` (`IT114`) as unavailable/skipped rather than driver failures.
