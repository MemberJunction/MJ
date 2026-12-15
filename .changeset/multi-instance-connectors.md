---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/schema-engine": minor
"@memberjunction/integration-schema-builder": minor
"@memberjunction/integration-engine": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
---

Add multi-instance connector support (`InstanceCode` and `StorageMode` on `CompanyIntegration`), allowing a single integration connector to run multiple isolated connections in one MemberJunction installation using either `Shared` storage mode (composite Soft PK `(natural_pk, __mj_integration_InstanceCode)`) or `Per Instance` storage mode (dedicated `<integration>_<instanceCode>` schema with distinct `SchemaInfo` entity-name prefixes).

Note: A fail-closed guard (`LEGACY_SHARED_TABLE_CONFLICT`) prevents a second active connection of the same integration from syncing into legacy single-PK tables in that integration's derived schema until those tables are migrated to a composite key or the second connection uses `'Per Instance'` storage mode.
