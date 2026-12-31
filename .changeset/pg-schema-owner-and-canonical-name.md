---
"@memberjunction/codegen-lib": patch
"@memberjunction/open-app-engine": patch
---

Backfill `SchemaInfo.CanonicalSchemaName` from installed Open App records during CodeGen (`#5641`) and assign PostgreSQL Open App schemas to the core schema's owner via `AUTHORIZATION` while preserving runtime role privilege grants (`#5640`).
