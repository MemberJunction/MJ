---
"@memberjunction/open-app-engine": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
---

Fix five PostgreSQL Open App and CodeGen issues (#7575–#7579) and CI pnpm lockfile handling:

- `mj app remove` deletes referencing `EntityIndexField` rows instead of executing `SET NULL` on `EntityFieldID` (avoiding `CK_EntityIndexField_ColumnOrExpression` failures) and aborts schema drop when metadata teardown fails (#7575).
- `mj app *` commands and `mj user clone` close DB connection pools, stop active spinners, and stop `UserCache` / `BaseEngineSweeper` timers in `finally` blocks so `--non-interactive` installs and upgrades exit cleanly (#7576).
- `mj app install` exits `1` by default when package installation fails and leaves the app `Disabled`, with `--allow-disabled` to opt into exit `0` (#7577).
- CodeGen excludes `IsComputed` (`GENERATED ALWAYS`) columns from `spCreate`/`spUpdate` INSERT and UPDATE lists and defaults `AllowUpdateAPI = false` for computed columns (#7578).
- Schema-scoped `mj codegen` (`includeSchemas`/`excludeSchemas`) filters virtual entity, external entity, and entity-config metadata passes so core MJ entities are not written into an Open App's `CodeGen_Run_*.sql` (#7579).
- `BuildPackageInstallPlan` passes `--no-frozen-lockfile` to `pnpm install` so `mj app install` and `mj app upgrade` succeed under `CI=true`.
