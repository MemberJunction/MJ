# @memberjunction/ng-record-digests

## 6.3.0-edge.9

### Minor Changes

- d9f9681: Add MemberJunction core Record Digests primitive (`MJ: Record Digest Types`, `MJ: Record Digest Type Sources`, `MJ: Record Digest Epoches`, `MJ: Record Digest Documents`, `MJ: Record Digests`, `MJ: Record Digest Citations`, `MJ: Record Digest Requests`), distributed work-queue Record Processes (`MJ: Process Run Items`, `MJ: Process Schedule States`, RSP-1..RSP-4 fixes, hard run-level cost caps, deterministic evenly-spread & `LastDay` scheduling), dual-engine SQL Server & PostgreSQL migrations (`pg-migrate-v2`), `ArtifactGraphIndexer` managed-artifact no-index exclusion, `RecordDigest.*` Remote Operations, `Build Record Digest` Action, and L0/L1/L1R/L1A/L3A Record Digests UI surfaces across React Display Showcase and MJ Explorer.
- 024dae9: Retire the standalone `Record Digests` application and relocate its three surfaces to their native MJExplorer homes:
  - **Entity Record Forms**: Add unpinned-by-default `RecordDigestsToolbarAction` (`Key: 'digests'`, `Order: 68`), right-side slide-in drawer rendering the digest inside MJ's real MJ Doc Viewer (`<mj-markdown-artifact-viewer>`) with an **Open in MJ Docs** button, Citations & Source Provenance rail, immutable `vN-1 <-> vN` diff toggle, and live build cancellation, plus a strictly self-hiding wildcard `RecordDigestFormPanel` (`slot: 'after-fields'`).
  - **Knowledge Hub -> `Digests`**: Mount `RecordDigestStudioResource` immediately after `Feature Pipelines` with immutable-ID multi-type switching, Draft creation with required Reader Role selection, atomic `TransactionGroup` Revision CAS policy persistence, and a **View Batch Runs** cross-link.
  - **Admin -> `System & Dev` -> `Record Processes`**: Generalize `RecordProcessesQueueResource` across all 8 `RecordProcess.WorkType` workloads with per-process scoped run/schedule queries, `ProcessScheduleState` slot hydration, authoritative control transitions, and `?workType=` / `?processId=` deep links.
  - **Security & Library Isolation**: Enforce `BuildUser ∩ ReaderRole` entity and field-level security intersection in `RecordDigestEngine`, authorize form discovery via `RecordDigest.GetHistory`, ensure `System Only` Record Digest artifacts stay excluded from Library browse/shared feeds, and ship dual-engine SQL Server & PostgreSQL retirement migrations covering all incoming `Application` foreign keys plus `guides/RECORD_DIGESTS_GUIDE.md`.

### Patch Changes

- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
  - @memberjunction/record-digests-core@6.3.0-edge.9
