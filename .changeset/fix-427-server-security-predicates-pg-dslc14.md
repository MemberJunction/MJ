---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities-server": patch
---

Fix PostgreSQL `MJ: Artifact Versions` `count_only` security predicate validation (`DSLC14` / Finding 427):

- Added an unforgeable server-only Symbol predicate channel (`AttachServerSecurityPredicate` / `GetServerSecurityPredicates` in `@memberjunction/core`, included in `RunViewParams.Equals` and `LocalCacheManager.GenerateRunViewFingerprint` `sec:` segment) so `PreRunView` security hooks never inject trusted server SQL into caller-supplied `ExtraFilter`.
- Updated `GenericDatabaseProvider` to AND server security predicates beside Row-Level Security while keeping `ValidateUserProvidedSQLClause` strictly enforced on caller-supplied `ExtraFilter`.
- Updated `ArtifactSecurityHookHelpers.PrepareScopedPreRunView` to attach its predicates via `AttachServerSecurityPredicate`, allowing PostgreSQL's bounded `WITH RECURSIVE` delegation walk to run cleanly through `RunView`.
- Removed `docs-slides-sheets-library-client.DSLC14` from `.github/integration-known-failures/postgresql.json`.
