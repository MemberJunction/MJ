---
"@memberjunction/sql-dialect": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/db-auto-doc": minor
---

Fix entity index metadata issues on `next` after #7106 (#7118):
- DBAutoDoc's Index Advisor hands its proposals to CodeGen through `additionalSchemaInfo.json` (`ProposedIndexes[]` per table), named exactly as its index migration names them; DBAutoDoc no longer depends on MJ packages.
- CodeGen stores each proposal as a `Status = 'Proposed'`, `Source = 'DBAutoDoc'` `EntityIndex` row with its `EntityIndexField` rows, inside its atomic index sync. It skips a proposal that the live catalog or a stored row (in any status, including `Rejected`) already has by name or by columns, and promotes a proposal to `Active` once the index exists.
- Skip indexes with unmapped columns (with a warning) instead of storing partial indexes; preserve `Source = 'DBAutoDoc'` across CodeGen runs; ignore `INCLUDE` column order in `ComputeIndexSignature`.
- `EnsureEntityIndexesLoaded` returns `Promise<boolean>`, excludes `Rejected` rows, and keeps the `Entity`, `Description` and `EntityField` view columns; `EntityInfo.toJSON()` no longer leaks lazily loaded indexes into the browser metadata cache; `IsIndexed` / `IsLeadingIndexColumn` are cached per entity.
- Add filtered unique index `UQ_EntityIndexField_EntityIndexID_EntityFieldID` on `EntityIndexField (EntityIndexID, EntityFieldID) WHERE EntityFieldID IS NOT NULL`, with its PostgreSQL migration.
- Fix `SQLDialect` `toBool` typing and the SQL Server columnstore test fixtures.
