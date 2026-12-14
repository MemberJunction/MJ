---
"@memberjunction/open-app-engine": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
"@memberjunction/metadata-sync": patch
---

Fix PostgreSQL Open App and CodeGen issues (#7575, #7577–#7579), harden CLI pool teardown (refs #7576), and fix CI pnpm lockfile handling:

- `mj app remove` deletes referencing `EntityIndexField` rows instead of executing `SET NULL` on `EntityFieldID` (avoiding `CK_EntityIndexField_ColumnOrExpression` failures), clears paired CHECK-constrained columns together on nullable `Entity` unlinks (e.g., `Conversation.LinkedEntityID` + `LinkedRecordID` + anchor columns, `AIAgentSession.LinkedEntityID` + `LinkedRecordID`), and aborts schema drop when metadata teardown fails (#7575).
- `mj app *` commands and `mj user clone` close DB connection pools and stop active spinners in `finally` blocks, and `CleanupProvider` disposes the provider and bounds `pg.Pool.end()` with a 4-second timeout matching SQL Server (refs #7576).
- `mj app install` and `mj app upgrade` exit `1` by default when package installation fails and leaves the app `Disabled`, with `--allow-disabled` to opt into exit `0` (#7577).
- CodeGen excludes `IsComputed` (`GENERATED ALWAYS`) columns from `spCreate`/`spUpdate` INSERT and UPDATE lists, defaults `AllowUpdateAPI = false` for computed columns, and marks PostgreSQL generated columns as `IsVirtual = 1` alongside `IsComputed = 1` in `vwSQLColumnsAndEntityFields` (#7578).
- Schema-scoped `mj codegen` (`includeSchemas`/`excludeSchemas`) filters virtual entity, external entity, organic key, soft PK/FK, LLM decoration, entity-config, and PostgreSQL virtual-field nullability metadata passes so core MJ entities are not written into an Open App's `CodeGen_Run_*.sql` (#7579).
- `BuildPackageInstallPlan` passes `--no-frozen-lockfile` to `pnpm install` so `mj app install` and `mj app upgrade` succeed under `CI=true`.
