---
"@memberjunction/core": patch
---

Related-record collections now load every child: `RelatedRecordCollection.Load()`, `BaseEntity.LoadRelatedRecords()` and `RunView`'s `IncludeRelatedRecords` no longer truncate at the child entity's `UserViewMaxRows` (MJ#7823). All three go through one reader, and `LoadRelatedRecords()` now throws when a read fails instead of only logging it. That error also reaches a parent's own `Load()` when an embedded record is loaded with `LoadNested: 'related'`. A database-sourced collection always reads fresh (`BypassCache`), so in the browser separate `Load()` calls are no longer combined into one request. A child whose non-UUID key differs from its parent's only in letter case (a case-insensitive collation) is matched to that parent; if it could belong to more than one parent, the load throws.
