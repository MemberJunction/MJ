---
"@memberjunction/core": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/codegen-lib": minor
---

IS-A soft-delete groundwork (#6805 PR 1 / #3607 Gap 3):
- Emit ancestor `__mj_isa_p<N>.__mj_DeletedAt IS NULL` predicates in IS-A child base views on both SQL Server and PostgreSQL whenever any ancestor in `ParentChain` uses `DeleteType = 'Soft'`.
- Add `{ includeDeleted?: boolean }` to `FindISAChildEntity` / `FindISAChildEntities` (probing child `BaseTable` instead of `BaseView` when `true`) and use it in parent-delete protection, disjoint sibling enforcement, overlapping-subtype parent preservation, and `MergeRecords` refusal so soft-deleted subtype rows remain visible to structural integrity checks.
