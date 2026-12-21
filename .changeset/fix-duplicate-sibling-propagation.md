---
"@memberjunction/generic-database-provider": patch
---

Remove the duplicate `PropagateRecordChangesToSiblings` call from `GenericDatabaseProvider.OnSaveCompleted` so overlapping-subtype record changes are propagated once via `DatabaseProviderBase.OnSaveCompleted` while preserving parallel non-ambient geocoding and ambient-transaction `RunAfterCommit` deferral.
