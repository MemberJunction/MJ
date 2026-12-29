---
"@memberjunction/integration-engine": minor
---

Guard `spClaimCompanyIntegrationRun` (SQL Server and PostgreSQL) so completed, failed, and cancelled `CompanyIntegrationRun` rows cannot be re-claimed, and prevent `RunOwnershipService` from firing `onLost` or `onCancelRequested` when an in-flight heartbeat renewal settles after `Release()`, stopping the heartbeat timer before invoking `onLost`.
