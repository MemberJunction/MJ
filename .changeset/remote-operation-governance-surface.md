---
"@memberjunction/codegen-lib": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/excel-addin": minor
"@memberjunction/excel-addin-server": minor
"@memberjunction/global": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/record-comparison": minor
"@memberjunction/record-set-processor": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/task-graph": minor
"@memberjunction/web-search-engine": minor
---

Harden Remote Operations security, add first-class governance metadata and sync-exempt operator override columns to `MJ: Remote Operations` (SQL Server + PostgreSQL), unify dispatch-layer enforcement under `Code Floor ∩ Release Metadata ∩ Operator Override`, and add opt-in wire-level isolated external surfaces (`/graphql/ops` and `/api/v1/ops/:opName`) with four thin core external portal operations (`Portal.BootstrapSession`, `UserProfile.GetMe`, `UserSettings.GetMine`, `UserSettings.SetMine`) and a static `RemoteOperationSurfaceCompliance` source guard.
