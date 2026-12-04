---
"@memberjunction/codegen-lib": patch
---

CodeGen backfills a NULL SchemaInfo.CanonicalSchemaName from installed Open Apps and logs the UPDATE keyed on `SchemaName`, so it matches on every database that runs the migration. Non-Open-App schemas declare their casing in the database via an `MJ: Schema Info` metadata-sync record pushed before CodeGen.
