---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/cli": minor
"@memberjunction/server": minor
---

Implement Slice 2 of the Cross-Entity Record Access & Hierarchy RLS Framework: Core projection triggers (`AccessControlRule`, `ResourcePermission`, `ResourceType` cascade, `ArtifactPermission`, `CollectionPermission`, `Collection.OwnerID`) and deadlock-free Kahn closure triggers (`Employee.SupervisorID`, `Collection.ParentID`) with initial backfill across SQL Server and PostgreSQL; add `RecordAccessEngine` (`SyncRecordGrants`, `CheckGrants`, `ReconcileAll`, `--commit-model`), startup drift probe (`ProbeRecordAccessGrantDriftAtStartup`) surfaced on `/healthcheck`, `mj rls reconcile --check-grants / --rebuild-grants / --commit-model`, `AccessControlRuleProvider` `Everyone` vs `Public` identity alignment, and hierarchy closure metadata configuration for `MJ: Collections.ParentID` and `MJ: Employees.SupervisorID`.
