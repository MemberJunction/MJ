---
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Eliminate the PostgreSQL RLS startup/metadata-refresh O(N²) stall (`rlsEnforcementDriver`), isolate large (>=16 KB) SQL Server native RLS predicates behind companion `WITH SCHEMABINDING` `_eval` multi-statement TVFs (`SQLServerRLSEnforcementDriver`) so outer queries avoid 1–15s / 165 MB query-plan compilation stalls while keeping bypass/exempt/deny checks inline and covered by `MJ_RLS_IntegrityDigest`, batch temporary `EntityPermission` fixture inserts/deletes in `GrantTemporaryEntityPermissions`, boot the ephemeral `DSLC13` MJAPI in API-only mode with a 120s healthcheck ceiling, and align `IT220` (`rls-security-pentest`) with ambient RLS stamping and polymorphic RecordAccess rules.
