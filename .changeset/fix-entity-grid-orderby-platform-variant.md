---
"@memberjunction/server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-base-forms": patch
---

Expose the server's active database platform via `CurrentDatabasePlatform` (batched into `CurrentUserAndRoles`), store and report it from `GraphQLDataProvider.PlatformKey` (inherited by `AngularGraphQLDataProvider`), and resolve per-platform `PlatformSQL` `OrderBy` objects (`{ default, postgresql, sqlserver }`) in `EntityDataGridComponent` using `ResolvePlatformKey` instead of always returning `default`. Also update the stale `plainSQL` comment in `form-panel-host-props.builder.ts`. (#5813)
