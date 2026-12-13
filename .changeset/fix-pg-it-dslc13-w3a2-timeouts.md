---
"@memberjunction/generic-database-provider": patch
"@memberjunction/integration-test-suite": patch
---

Eliminate the PostgreSQL RLS startup/metadata-refresh O(N²) stall (`rlsEnforcementDriver`), batch temporary `EntityPermission` fixture inserts/deletes in `GrantTemporaryEntityPermissions` (`canon-wave2-security.fixtures` / `canon-wave3-access-control`), and boot the ephemeral `DSLC13` MJAPI in API-only mode with a 120s healthcheck ceiling.
