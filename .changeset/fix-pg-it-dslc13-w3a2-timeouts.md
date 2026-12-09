---
"@memberjunction/generic-database-provider": patch
"@memberjunction/integration-test-suite": patch
---

Eliminate the ~100s PostgreSQL startup and metadata-refresh stall in `rlsEnforcementDriver` (caused by `ValidateRLSRolloutAtStartup` compiling all 633 entities and `applyCrossEntityCycleHelpers` rebuilding the full cross-entity PostgreSQL Read graph O(N²) times per batch), batch temporary `EntityPermission` fixture inserts/deletes in `GrantTemporaryEntityPermissions` (`CreateRestrictedRoleAndUser` and `canon-wave3-access-control` `W3A3`/`W3A5`), and boot the ephemeral `DSLC13` MJAPI in API-only mode without a secondary CodeGen pool and with a 120s healthcheck ceiling.
