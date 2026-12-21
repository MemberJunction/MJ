---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
---

Fix `EntityField.Dirty` for boolean/`bit` fields so transitions between `null`/`undefined` and `false` (in either direction) are reported as dirty instead of normalizing nullish values to `false`. This ensures `BaseEntity.Save()` persists clearing or setting a nullable boolean field while keeping `null`/`undefined` equivalent and existing truthy/falsy representations (`true`/`1`, `false`/`0`) clean.

Also restrict null-to-false boolean normalization in `ClientOldValueToFieldValue` and `StoredValueForComparison` (`@memberjunction/generic-database-provider`) to non-nullable boolean fields (`!field.AllowsNull`) so optimistic concurrency checks preserve all three states (`null`, `false`, `true`) for nullable booleans and detect concurrent clears as conflicts.
