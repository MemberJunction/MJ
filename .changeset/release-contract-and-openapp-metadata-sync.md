---
"@memberjunction/open-app-engine": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/metadata-sync": patch
"@memberjunction/cli": patch
---

Add canonical per-repository release contract (`mj-release.json` / `mj-app.json` `"release"` block, JSON Schema, Zod validator, and CI check), upgrade SQL migration schema-placeholder rewriting to be SQL-lexical (preserving string literals and comments) with native `--app-schema` / `--auto-app-schema` flags on `mj sync push`, and add the deterministic `mj release metadata-migration` CLI command with safe unreleased holdback, token verification, optional PostgreSQL conversion, and CodeGen drift checks.
