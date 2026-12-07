---
"@memberjunction/core": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Failed entity saves and deletes no longer hand the executed SQL to the caller. Before, a caller not restricted by field-level security received the provider's full error, including the generated statement, its literal values and the audit-trail JSON; the SQL is now removed for every caller (the server log keeps the original). Unique-key and foreign-key violations become plain messages built from metadata, for example "A User with this Email already exists." (with the key fields in `LatestResult.Errors`, so a form can highlight them) and "This Role can't be deleted because other records still reference it (User Roles via Role).", on the direct, delete and transaction-group paths. MJServer's Apollo server also removes provider SQL from any GraphQL error message as a last line of defence.
