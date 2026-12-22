---
"@memberjunction/codegen-lib": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server": minor
---

Add entity `RecordNameTemplate` support so entities without a single-column name field can define display-name templates (e.g. `{ApplicationID} · {RoleID}`) across CodeGen, runtime record-name lookup, field security, caching, and Predictive Studio. CodeGen compiles templates into virtual `RecordName`/`RecordName_Virtual` columns pinned as `IsNameField`, inlines same-schema templates into referencing views, syncs `VirtualEntities[].RecordNameTemplate`, and validates templates pre-flight. Runtime `GetEntityRecordNames` evaluates templates set-based behind per-relation row filters and field security, `GraphQLDataProvider` caches record names coherently with dependent invalidation and `FORBIDDEN` classification, and ten core junction entities plus the Predictive Studio grid adopt the feature.
