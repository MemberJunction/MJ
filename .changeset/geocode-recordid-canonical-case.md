---
"@memberjunction/geo-core": patch
"@memberjunction/core-actions": patch
"@memberjunction/generic-database-provider": patch
---

Fix geocoding writing `RecordGeoCode.RecordID` in two letter cases for GUID keys (MJ#7316). Save-time geocoding wrote the lower-case in-memory ID while the Scheduled Geocoding job read upper-case IDs from SQL Server and compared them case-sensitively, so every save-time row looked "missing", the INSERT hit `UQ_RecordGeoCode_EntityRecordLocation` on every run, an already-settled row was geocoded again, and the run still counted it as a success.

- `GeoCodeSyncService.BuildRecordID` is now the only RecordID builder (save path, scheduled job, delete cleanup). UUID key values are lower-cased — the form PostgreSQL's view join (`uuid::text`) needs — and other keys keep their exact case.
- `GeoCodeSyncService.IndexExistingGeoCodes` / `HasExistingGeoCode` build and query the job's lookup map with canonical keys, so legacy upper-case rows still match. No data migration is needed.
- New `GeoCodeSyncService.Sync` returns a `GeoSyncOutcome` (`geocoded` / `skipped` / `not_geocodable` / `failed`). The scheduled job counts `failed` as a failure. `SyncIfChanged` keeps its signature.
- A settled row found by the duplicate-key fallback is no longer geocoded again.
- The scheduled job stops processing an entity, with a logged error, when its existing RecordGeoCode rows cannot be loaded, instead of treating every record as missing.
