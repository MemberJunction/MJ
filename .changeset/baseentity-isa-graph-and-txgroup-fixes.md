---
"@memberjunction/core": patch
"@memberjunction/core-entities-server": patch
---

Harden `BaseEntity` IS-A hierarchy operations, composite companion graphs, `UnitOfWork` rollback/commit settlement, `EmbeddedRecord` clear lifecycle, and `TransactionGroupBase` retry and preprocessing state handling:

- Prevent disjoint IS-A parent cascade deletes from double-deleting the parent row and leaving `IsSaved = true`.
- Mirror server-generated or server-overridden parent primary keys downward to IS-A children before disjoint checks and child saves.
- Share one save between a disjoint parent and child that save at the same time, save overlapping subtypes and their parent independently, and prevent shared options from bypassing `OnSubtypeChange: 'Refuse'` or detaching an in-flight child.
- Avoid reattaching permanently deleted replaced subtypes on non-transactional providers, defer chain `PostSave` hooks until outer transaction commit, and propagate `_unitOfWork` across `_innerDelete` leaf delegation.
- Serialize concurrent overlapping subtype deletes with an optional parent row lock and conservatively preserve overlapping parents when child discovery is unavailable.
- Clean up pre-await IS-A parent/child links and `_childEntities` on load/ensure errors, recover bidirectional links and primary keys in `AttachToParent`, and detach unsaved children chosen by subtype resolution when it transitions to `null`, while keeping a child attached by name.
- Deduplicate `UnitOfWork` snapshots with reverse rollback restoration, defer `acceptCompanionChanges` and batched leaf delete events/`NewRecord()` resets until outer unit commit, guard graph rollback errors, and hold entity transaction scopes locally per operation.
- Preserve concurrent root and companion edits during remote graph saves, stage companion result deserialization before mutating state, and reset cleared delete-mode `EmbeddedRecord` instances on remote save.
- Retain `_inTransactionAfterSaveHooks` across `TransactionGroupBase.Submit(true)` retries, drain concurrently registered preprocessing items safely with explicit failure/timeout cleanup, isolate throwing failure callbacks, restore `TransactionVariable` values and substituted entity fields to their pre-attempt state on rollback, revert provider-hydrated primary keys on rollback, and run non-durable `OnAfterSaveExecute`/`OnAfterDeleteExecute` hooks only after `CommitGroupTransaction()` succeeds.
