---
"@memberjunction/integration-schema-builder": patch
---

Make `SchemaEvolution.DiffSchema` add-only by default for existing columns (recording type and nullability differences in `Warnings` and `SkippedModifications` unless `AllowColumnModifications: true` is explicitly passed), validate inferred target SQL types per platform (rejecting invalid types such as `bit(4000)`, `datetimeoffset(4000)`, and `decimal(4000,2)` even when opted in), normalize PostgreSQL type aliases, and guard `GenerateEvolutionMigration` against emitting `ALTER COLUMN` or dependent-view drops for invalid types or cross-family conversions (#6410).
