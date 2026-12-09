---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/sql-parser": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/integration-test-suite": minor
---

Implement the 4-pillar RLS & Record Access performance architecture for SQL Server and PostgreSQL:
1. Graduate 15 simple owner/broadcast Core entities from `LegacyRowFilter` to declarative `RecordGrant` (`MJ: Entity Access Policies` + compiled projection triggers + idempotent backfill), eliminate 2x-3x `LegacyRowFilterTargets` nesting in `File` and `RecordArtifact`, merge correlated principal/broadcast grant subqueries, and compact generated polymorphic RLS predicates (cutting `fn_rls_File_read` from ~249 KB to ~44 KB and `fn_rls_Conversation_*` / `fn_rls_Artifact_*` from ~77-83 KB to ~16-19 KB).
2. Materialize `__mj.UserEffectivePrincipal` (with synchronous triggers on `User`, `UserRole`, `Employee`, `PrincipalGroupMember`, and `RecordHierarchyClosure` plus runtime `ExpiresAt` enforcement) on both SQL Server and PostgreSQL, replacing per-predicate `vwUserEffectivePrincipals` / MSTVF evaluation.
3. Push scalar startup short-circuit guards (`IS_MEMBER(N'mj_rls_bypass') = 0` + `NOT (ExemptRoleMatch)` and self-anchor `IS NOT NULL` preconditions) into SQL Server filtered-role subqueries so bypass/exempt callers and unanchored rows perform 0 ACL reads.
4. Order `SQLParser` and `CompileRLSEntityEnforcementRules` `RequiredIndexes` columns by selectivity instead of alphabetically, add filtered covering indexes on `AIAgentRunStep`, `FileEntityRecordLink`, and `Conversation`, upgrade SQL Server `spCreate*` codegen and hot-path procedures (`spCreateAIPromptRun`, `spCreateConversationDetail`, `spCreateConversation`) to materialize `@__mj_InsertedID` as a scalar before returning, and expand `IT219` (`RP5` & `RP6`) with hot-path SP, seeded `AIAgentRunStep`, predicate-size ceiling, and `UserEffectivePrincipal` parity gates.
5. Add lexer-backed `AutoParameterizeLiteralUUIDs` (`OPENJSON(@mj_pN)` / `ANY($N::uuid[])` + typed UUID equality parameters) in `GenericDatabaseProvider`, propagate verified native RLS runtime health proof (`_lastRLSEnforcementHealthReport`, `_verifiedNativeReadEntities`, `_verifiedNativeOpsByEntity`, `_rlsDriftEntities`) across per-request child providers in `CopyRLSSessionStampingConfigFrom`, and introduce SQL Server `WITH SCHEMABINDING` non-inlineable compile-barrier scalar UDFs (`rlsCompileBarrier.ts`, `fn_rls_h_*`) keeping 1-hop owner fast paths SARGable and inline while isolating cold polymorphic/nested branches.
