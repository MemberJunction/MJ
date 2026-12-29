---
"@memberjunction/geo-core": patch
"@memberjunction/core-actions": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/core": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
---

Fix geocoding writing `RecordGeoCode.RecordID` in two letter cases for GUID keys, and the scheduler re-running a crashed job every lease period (MJ#7316). Save-time geocoding wrote the lower-case in-memory ID while the Scheduled Geocoding job read upper-case IDs from SQL Server and compared them case-sensitively, so every save-time row looked "missing", the INSERT hit `UQ_RecordGeoCode_EntityRecordLocation` on every run, an already-settled row was geocoded again, and the run still counted it as a success.

- `GeoCodeSyncService.BuildRecordID` is now the only RecordID builder (save path, scheduled job, delete cleanup). UUID key values are lower-cased — the form PostgreSQL's view join (`uuid::text`) needs — and other keys keep their exact case.
- `GeoCodeSyncService.IndexExistingGeoCodes` / `HasExistingGeoCode` build and query the job's lookup map with canonical keys, so legacy upper-case rows still match. No data migration is needed.
- New `GeoCodeSyncService.Sync` returns a `GeoSyncOutcome` (`geocoded` / `skipped` / `not_geocodable` / `failed`). The scheduled job counts `failed` as a failure. `SyncIfChanged` keeps its signature.
- A settled row found by the duplicate-key fallback is no longer geocoded again.
- The scheduled job stops processing an entity, with a logged error, when its existing RecordGeoCode rows cannot be loaded, instead of treating every record as missing.
- The job's orphan-cleanup step no longer loads every RecordGeoCode row to find which entities have geocode rows. That read was cacheable, so the server widened it to every column (about 330k full rows), which ran MJAPI out of heap and blocked the event loop for about 24 s. It now reads one distinct `EntityID` per query (an index seek, `BypassCache`), and a failed read is logged instead of silently skipping cleanup.
- Scheduler: when a process wins a job's lock and the job still has a run marked `Running`, the previous holder died mid-run. That run is closed as `Failed`, counted as a failed run, the job moves to its next occurrence and is not started again now. Before, a run that killed its process was started again every time its lease ran out, with no limit. The failure is counted before the run is closed, so a failed count leaves the run for the next tick to retry instead of re-opening the loop. The same recovery runs when a `MissedRunPolicy='Skip'` job skips missed occurrences, and before an on-demand `ExecuteScheduledJob` run (which then still runs). A job whose swept run is still being closed is not dispatched until that finishes. Only a run of the job's current occurrence (started at or after `NextRunAt`) counts as that crash. A `Running` record from an earlier occurrence (for example, one left by a crash before this release) is closed as stale, not counted as a failure, and the job runs as scheduled. Concurrent-mode jobs are not affected.
- A save that fails on a duplicate key is logged as one line naming the entity and constraint, not with the whole save batch. New protected `DatabaseProviderBase.UniqueKeyViolationConstraint` hook, implemented by the SQL Server (error 2627/2601) and PostgreSQL (SQLSTATE 23505) providers. Every other save failure is still logged in full.
