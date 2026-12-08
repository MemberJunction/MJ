---
"@memberjunction/ai-agents": minor
"@memberjunction/cli": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ng-artifacts": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/sql-converter": minor
"@memberjunction/sql-dialect": minor
"@memberjunction/sql-parser": minor
"@memberjunction/sqlglot-ts": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/testing-integration": minor
---

Implement Slice 4 core polymorphic RLS cutover and RecordAccessGrant projection across SQL Server and PostgreSQL:
- Add computed UUID columns (`LinkedRecordUUID`, `DelegateRecordUUID`, `RecordUUID`), denormalized `CollectionArtifact.ArtifactID`, unified `RecordAccessGrant` backfill, and polymorphic anchor `RecordGrant` cutover across Conversations, Comments, Field Suggestions, Agent Channels, Transcripts, Notetaker Sessions, Artifacts, Collections, Files, and Projects.
- Extend `GeneratePolymorphicAttachmentFilter` and `CompileRecordGrantAccessPredicate` with nested attachment branches, multi-hop owner chains, catalog read checks, required readable target gates, LegacyRowFilter target inlining, `mj rls reconcile --verify-anchor-cutover`, and compile-barrier `fn_mj_rls_user_effective_principals` MSTVF app-layer parameter rewriting in `SQLServerDataProvider`.
- Add SQL Server and PostgreSQL server-hook/engine cutover, anonymous-user fail-closed guards across SQL and app layers, parameterized key/RLS binding in `GenericDatabaseProvider`, and updated dual-DB RLS integration coverage.
