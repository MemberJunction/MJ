---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/open-app-engine": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Implement Slice 1 of the MJ Core Cross-Entity Record Access & Hierarchy RLS Framework:

- Add the dual-DB core security substrate (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`), `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with active-filter fail-closed promotion triggers, `Entity.HasContainmentClosure`, `vwUserEffectivePrincipals` (8 branches excluding `SHARED_ANONYMOUS_USER_ID` across all branches), least-privilege database role grants, and `spDeleteEntityWithCoreDependencies` updates on both SQL Server and PostgreSQL.
- Register `vwUserEffectivePrincipals` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` / `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, enforce `EnforceRecordAccessModelInvariant`, exclude `RLS_HELPER_VIEW_SOURCE_ENTITIES` from user-row DB RLS across all rollout modes (`off` / `sensitive` / `all`), add typed `EntityRecordAccessModel` / `RecordAccessModel` / `HasContainmentClosure` metadata properties, and support `IEntityFieldHierarchyConfig` and `IEntityAccessPolicyConditionRule` JSON types.
- Extend `BuildEntityTeardownPlan` and `entity-delete-fk-policy.json` to purge `PrincipalGroupMember.SourceEntityID`, `RecordAccessGrant.SourceEntityID`, and `EntityAccessPolicy.SourceEntityID` before nullable reference unlinks on app removal or entity deletion.
