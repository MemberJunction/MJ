---
"@memberjunction/ai-cli": patch
"@memberjunction/cli": patch
---

Add PostgreSQL support (including SSL and token auth) and clean pool teardown to `@memberjunction/ai-cli`, await action execution log persistence before provider shutdown, and allow runtime CLI commands (`mj queue *` and `mj ai *`) to authenticate with `DB_USERNAME`/`DB_PASSWORD` without requiring `CODEGEN_DB_*` credentials.
