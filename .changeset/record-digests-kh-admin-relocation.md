---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/record-digests-engine": minor
"@memberjunction/record-digests-core": minor
"@memberjunction/ng-record-digests": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-bootstrap": minor
---

Retire the standalone `Record Digests` application and relocate its three surfaces to their native MJExplorer homes:

- **Entity Record Forms**: Add unpinned-by-default `RecordDigestsToolbarAction` (`Key: 'digests'`, `Order: 68`), right-side slide-in drawer rendering the digest inside MJ's real MJ Doc Viewer (`<mj-markdown-artifact-viewer>`) with an **Open in MJ Docs** button, Citations & Source Provenance rail, immutable `vN-1 <-> vN` diff toggle, and live build cancellation, plus a strictly self-hiding wildcard `RecordDigestFormPanel` (`slot: 'after-fields'`).
- **Knowledge Hub -> `Digests`**: Mount `RecordDigestStudioResource` immediately after `Feature Pipelines` with immutable-ID multi-type switching, Draft creation with required Reader Role selection, atomic `TransactionGroup` Revision CAS policy persistence, and a **View Batch Runs** cross-link.
- **Admin -> `System & Dev` -> `Record Processes`**: Generalize `RecordProcessesQueueResource` across all 8 `RecordProcess.WorkType` workloads with per-process scoped run/schedule queries, `ProcessScheduleState` slot hydration, authoritative control transitions, and `?workType=` / `?processId=` deep links.
- **Security & Library Isolation**: Enforce `BuildUser ∩ ReaderRole` entity and field-level security intersection in `RecordDigestEngine`, authorize form discovery via `RecordDigest.GetHistory`, ensure `System Only` Record Digest artifacts stay excluded from Library browse/shared feeds, and ship dual-engine SQL Server & PostgreSQL retirement migrations covering all incoming `Application` foreign keys plus `guides/RECORD_DIGESTS_GUIDE.md`.
