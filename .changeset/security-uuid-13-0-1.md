---
"@memberjunction/ai-prompts": patch
"@memberjunction/code-execution": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/global": patch
"@memberjunction/queue": patch
"@memberjunction/server": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/metadata-sync": patch
"@memberjunction/scheduling-engine": patch
---

Security: `uuid` is raised to `^13.0.1`, which fixes CVE-2026-41907 (missing buffer bounds check in `v3`, `v5` and `v6`).
