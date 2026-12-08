---
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/redis-provider": patch
"@memberjunction/open-app-engine": patch
"@memberjunction/server": patch
"@memberjunction/cli": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add `MetadataOverrideApplierService`, topological layered conflict engine (`EvaluateMetadataOverrideState`), pinned cross-process advisory locking (`sp_getapplock` / `pg_advisory_lock`), `BasePostMigrationTask` / `RunPostMigrationTasks` extension point, OpenApp install/upgrade/remove override reconciliation and cleanup, `MJServer` pre-listen startup guarantee and Admin "Apply Now" GraphQL mutation, and CLI Redis peer entity invalidation fan-out (Slice 4).
