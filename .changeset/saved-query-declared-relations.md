---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/core-actions": minor
"@memberjunction/ng-dashboards": minor
---

Approved saved queries that read a reporting view or a table function no longer fail for non-Owner users (#7624). The saved-query relation gate added in 6.3 refused every FROM/JOIN object that is not a registered entity, so `vwAIUsageFacts` (all AI Analytics queries), the System-category `flyway_schema_history` and `sys.columns` queries, and BizApps queries over `fnBusinessToday()` returned "does not exist or you do not have permission to run it".

A package that ships such a view or function now declares it, schema-qualified, with `RegisterDeclaredQueryRelation({ SchemaName, ObjectName, ReadsEntities })` from `@memberjunction/core`. The gate admits a declared object and treats it as reading the entities it lists; it still refuses an object that is not declared, an unqualified reference, a declaration that names an unknown entity, and a declaration that reads an entity filtered by a server read hook (such as `MJ: Record Changes`). Declarations apply to saved queries only; caller-written SQL, such as an agent's ad-hoc query, is checked exactly as before.

A declaration that reads an entity whose base table row-level security protects is admitted only when the database catalog shows the object reads nothing but base views of the entities it declares. At startup the server reads each declared object's direct references (`sys.sql_expression_dependencies` on SQL Server, `pg_depend` on PostgreSQL). An object that reads a protected base table, another view or a function, or whose references the server cannot read, stays refused. On SQL Server the server login needs database `VIEW DEFINITION` and `SELECT` on `sys.sql_expression_dependencies` for this.

The new migration rewrites `vwAIUsageFacts` to read `vwAIPromptRuns`, `vwAIAgentRunSteps` and `vwAIAgentRuns` instead of their base tables, so AI Analytics works for non-Owner users under the default `sensitive` RLS rollout, with those entities' row-level and field-level security applied. Its columns are unchanged.

The AI Analytics dashboard now shows an error banner that names each query that failed and the server's message, instead of showing zeros. The agent data-policy guard now logs why a stored query's entity references could not be resolved instead of dropping the error.
