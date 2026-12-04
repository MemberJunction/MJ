---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/cli": minor
"@memberjunction/integration-engine": minor
"@memberjunction/integration-schema-builder": minor
---

Add soft-delete indicator column support (`Entity.DeleteIndicatorFieldID`, `DeleteIndicatorDeletedValue`, `DeleteIndicatorLiveValue`), server-side `IncludeDeleted` reads (backed by `<GeneratedViewName>_All` companion views), `BaseEntity.Restore()`, CodeGen backfill & `mj codegen reconcile-soft-deletes` drift repair, and Integration Engine / opt-in SchemaBuilder soft-delete lifecycle integration (#6805).
