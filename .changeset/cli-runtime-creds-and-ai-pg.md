---
"@memberjunction/ai-cli": patch
"@memberjunction/cli": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/metadata-sync": patch
---

Add PostgreSQL support (including SSL and token auth) and clean pool teardown to `@memberjunction/ai-cli`, await action execution log persistence before provider shutdown, and allow runtime CLI commands (`mj queue *` and `mj ai *`) to authenticate with `DB_USERNAME`/`DB_PASSWORD` (`DB_USER` is accepted as an alias) without requiring `CODEGEN_DB_*` credentials. These commands send the user identity that row-level security policies check, keep running when PostgreSQL drops an idle connection, and refuse to mix the runtime and CodeGen logins. `mj ai` follows `dbEncrypt` and `dbTrustServerCertificate` on SQL Server, where it used to always trust the server certificate. The `mj.config.cjs` in the MJ repo turns an unset `DB_TRUST_SERVER_CERTIFICATE` into `false`, as `mj migrate` does, so a server with a self-signed certificate now needs `DB_TRUST_SERVER_CERTIFICATE=1`; the error says so.
