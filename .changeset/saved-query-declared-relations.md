---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-actions": patch
"@memberjunction/ng-dashboards": patch
---

Approved saved queries that read a reporting view or a table function no longer fail for non-Owner users (#7624). The saved-query relation gate added in 6.3 refused every FROM/JOIN object that is not a registered entity, so `vwAIUsageFacts` (all AI Analytics queries), the System-category `flyway_schema_history` and `sys.columns` queries, and BizApps queries over `fnBusinessToday()` returned "does not exist or you do not have permission to run it".

A package that ships such a view or function now declares it, schema-qualified, with `RegisterDeclaredQueryRelation({ SchemaName, ObjectName, ReadsEntities })` from `@memberjunction/core`. The gate admits a declared object and treats it as reading the entities it lists; it still refuses an object that is not declared, an unqualified reference, a declaration that names an unknown entity, a declaration that reads an entity filtered by a server read hook (such as `MJ: Record Changes`), and a declaration that reads an entity whose base table row-level security protects. The gate cannot see whether the object applies that entity's RLS, so it fails closed: while RLS rollout enforces the AI run entities (the default `sensitive` mode), the AI Analytics queries still refuse non-Owner users, now with a visible reason. MJ declares `vwAIUsageFacts`, `flyway_schema_history` and `sys.columns`. Declarations apply to saved queries only; caller-written SQL, such as an agent's ad-hoc query, is checked exactly as before.

The AI Analytics dashboard now shows an error banner that names each query that failed and the server's message, instead of showing zeros. The agent data-policy guard now logs why a stored query's entity references could not be resolved instead of dropping the error.
