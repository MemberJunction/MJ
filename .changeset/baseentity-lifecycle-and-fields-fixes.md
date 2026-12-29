---
"@memberjunction/core": patch
---

Harden `BaseEntity` lifecycle, `finalizeSave`, primary key caching, provenance contexts, and `JSONFieldBinding` state handling:

- Back `EnsureSaveComplete()`, `EnsureDeleteComplete()`, and `EnsureLoadComplete()` with operation-settled promises so callers never hang on failure/no-op exits and never resume before commit/cleanup and pending-operation clearing finish.
- Route composite `Delete()` through `_pendingDelete$` deduplication and `IsDeleting` tracking with a `TransactionGroup` guard.
- Reference-count concurrent `InnerLoad()` / `HydrateFromRow()` calls via `_activeLoadCount` and fence stale load responses against `Delete()`, `NewRecord()`, `Save()`, and newer loads using a monotonic `_lifecycleEpoch`.
- Restore the record's fields, saved/loaded flags, and child links to their state before the load if `InitializeChildEntity()` or `loadEagerCompanions()` throws during `applyLoadedRowData()`.
- Snapshot pre-save field values and dirty field names before `ProviderToUse.Save()` so `finalizeSave()` preserves concurrent in-flight user edits (but not rows a load lands during the save) in both full-return and `datestamps_only` modes, reports accurate `ChangedFieldNames`, and triggers follow-up saves for concurrent `Save()` callers arriving after an in-flight mutation.
- Track a monotonic `_resultHistorySequence` counter so ring-buffer overflow never causes catch-block fallbacks to overwrite detailed provider failures, and preserve `_resultHistory` across `finalizeSave()` so `LatestResult.NewValues` is populated.
- Invalidate `_compositeKey` on PK mutations (`Set`, `SetMany`, `Revert`, `LoadFromData` slow path), make the `LoadFromData()` slow path update read-only fields and replace the old values when the data is a different record's, clear/enforce mutual exclusion/propagate provenance contexts (`RestoreContext`, `CloneContext`, `SyncContext`) across IS-A chains, and prevent `SetMany(..., true)` / `Hydrate` / `From` from producing mismatched `_everSaved` state.
- Flush companion and IS-A chain `JSONFieldObject`s before `Save()`, `Validate()`, and `BuildSavePlan()`, invalidate un-flushed adopted trees on external raw writes, allow clearing `NotLoaded` or empty-string JSON columns via `SetValue(null)`, and roll back proxy mutations when `writeRaw()` throws.
