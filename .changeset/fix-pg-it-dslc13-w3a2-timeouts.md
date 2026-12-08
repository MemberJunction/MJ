---
"@memberjunction/integration-test-suite": patch
---

Fix two PostgreSQL deterministic integration-test timeout flakes: batch temporary `EntityPermission` fixture inserts/deletes via `GrantTemporaryEntityPermissions` (used by `CreateRestrictedRoleAndUser` and `canon-wave3-access-control` `W3A3`/`W3A5`) to eliminate ~180 overlapping full `MJ_Metadata` reloads per `IT211` run, and boot the ephemeral `DSLC13` MJAPI child process with `MJ_SERVER_ROLE=api` and a 120s healthcheck ceiling.
