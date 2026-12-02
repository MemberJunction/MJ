---
"@memberjunction/sql-dialect": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/db-auto-doc": minor
---

Fix entity index metadata issues on `next` after #7106 (#7118):
- Wire `MetadataProvider` + `ContextUser` + database-identity guard into DBAutoDoc `IndexAdvisorPlugin` and `IndexProposalPersister`, using typed `MJEntityIndexEntity` / `MJEntityIndexFieldEntity` inside a transaction.
- Skip indexes with unmapped columns (with warning) instead of storing partial indexes; preserve `Source = 'DBAutoDoc'` across CodeGen runs; ignore `INCLUDE` column order in `ComputeIndexSignature`; execute index sync writes atomically via `logSQLBatchAndExecuteAtomically`.
- Return `Promise<boolean>` from `EnsureEntityIndexesLoaded`, trim its `RunViews` projections and exclude `Rejected` rows, prevent `EntityInfo.toJSON()` from leaking stale lazily-loaded indexes into browser local metadata cache, cache `IsIndexed` / `IsLeadingIndexColumn` per entity, and remove dead `#6932` dataset plumbing.
- Add filtered unique index `UQ_EntityIndexField_EntityIndexID_EntityFieldID` on `EntityIndexField (EntityIndexID, EntityFieldID) WHERE EntityFieldID IS NOT NULL`.
- Fix `SQLDialect` `toBool` typing and real SQL Server columnstore test fixtures.
