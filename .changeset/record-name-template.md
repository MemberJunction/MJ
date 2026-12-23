---
"@memberjunction/actions-base": minor
"@memberjunction/ai-vector-dupe": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/communication-engine": minor
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/data-context": minor
"@memberjunction/entity-communications-server": minor
"@memberjunction/entity-documents": minor
"@memberjunction/excel-addin-server": minor
"@memberjunction/feature-pipelines-engine": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/mobile-app": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-clustering": minor
"@memberjunction/ng-link-directives": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-react": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/react-runtime": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/task-graph": minor
"@memberjunction/viewing-core": minor
---

Add entity `RecordNameTemplate` support so entities without a single-column name field can define display-name templates (e.g. `{ApplicationID} · {RoleID}`) across CodeGen, runtime record-name lookup, field security, caching, and Predictive Studio. CodeGen compiles templates into virtual `RecordName`/`RecordName_Virtual` columns pinned as `IsNameField`, inlines same-schema templates into referencing views, syncs `VirtualEntities[].RecordNameTemplate`, and validates templates pre-flight. Runtime `GetEntityRecordNames` evaluates templates set-based behind per-relation row filters and field security, `GraphQLDataProvider` caches record names coherently with dependent invalidation and `FORBIDDEN` classification, and eleven core junction entities plus the Predictive Studio grid adopt the feature. Every read enforcement and hand-off point (actions, communications, search, data contexts, the sandbox bridge, viewing-core projections, entity-viewer and form surfaces, Excel and mobile clients) now withholds a record-name template column exactly like a field-security-denied field, through `EffectiveReadFieldSecurityApplies` / `GetEffectiveDeniedReadFields`.

The single-record `GetEntityRecordName` GraphQL query now answers through the same set-based path as `GetEntityRecordNames`. It finds the entity by name case-insensitively, and it reports a lookup that failed (a database or visibility-probe error) with status `Error` instead of the not-found status, so a client keeps its cached name rather than dropping it. CodeGen fails the run when a `VirtualEntities` `RecordNameTemplate` could not be written, including in the same run in which that entry's soft keys changed.

Generated forms label the record-name template column even when it is the only field in its section (a lone field otherwise hides its label behind the panel title, and the template column has no Category, so it sits alone in the generic "Details" panel).

Database providers now stop their timer-driven metadata refreshes in `Dispose()` (`ProviderBase.StopBackgroundMetadataRefreshes`): pending member-change, retry and peer-notice refreshes are cancelled and a running one is awaited, so a CLI command that writes metadata just before exiting (`mj sync push`) no longer runs a reload against the pool it has already closed.

`GetEntityRecordName` (the single-record call) now throws when the lookup itself failed; it still answers empty for a missing, withheld or unnamed record. Form fields, `<mj-record-link>` and `[mjFieldLink]` show the key with a Retry when a name could not be loaded.

`MJ: User Roles` records are now named `user · role` instead of the user's name alone.

A record tab no longer takes the title of a record it replaced when that record finishes loading late, for example when a record link is opened in a tab that is restoring another record.
