---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
---

Fix four post-merge RLS polish items and driver cleanups:
- Decompose top-level `AND` conjunctions in `rlsCompileBarrier.ts` (hoisting `0-SELECT` scalar guards into caller `CASE WHEN` prechecks and recursively decomposing heavy `EXISTS`/`IN` conjuncts into `_b`/`_l`/`_s` helpers).
- Gate `CheckUpdateRLSPostImage` with `shouldSkipAppLayerRoleRLSForVerifiedNativeOp(..., 'Update', false)` so verified native `AFTER UPDATE` / `WITH CHECK` policies avoid redundant app-layer Role RLS evaluation while keeping Step 2b pre-hook checks fail-closed.
- Add paired `V202612082200` migration casting `STRING_AGG` inputs to `NVARCHAR(MAX)` in all 5 SQL Server `UserEffectivePrincipal` sync triggers to prevent `Msg 9829` 8,000-byte overflow when `>= 103` users change in one statement.
- Enable `AutoParameterizeLiteralUUIDs` and `rlsBinder` coexistence in `RunViewCore` and `buildWhereClauseForCacheCheck` via `CreateRowFilterParameterBinder(startIndex)` with zero parameter collisions on SQL Server and PostgreSQL.
- Harden SQL Server dynamic barrier helper drops (`o.type IN ('FN', 'IF', 'TF')`, dependency-safe `WHILE` loop, `GenerateViewWrapper` cleanup), handle `CROSS APPLY`/`OUTER APPLY` aliases in `sqlClauseStructure.ts`, and remove duplicate `WHEN` check in `uuidFilterParameterizer.ts`.
