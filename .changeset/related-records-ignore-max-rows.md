---
"@memberjunction/core": patch
---

Related-record collections now load every child: `RelatedRecordCollection.Load()`, `BaseEntity.LoadRelatedRecords()` and `RunView`'s `IncludeRelatedRecords` no longer truncate at the child entity's `UserViewMaxRows` (MJ#7823). All three go through one reader, and `LoadRelatedRecords()` now throws when a read fails instead of only logging it.
