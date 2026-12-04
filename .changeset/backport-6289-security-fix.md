---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Security fix for field-level and row-level security: save and delete error messages, related rows loaded with a record, turning on field-level security, and saving entity permissions (backport of #6289).
