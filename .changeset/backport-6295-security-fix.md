---
"@memberjunction/server": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
"@memberjunction/metadata-sync": patch
"@memberjunction/testing-cli": patch
"@memberjunction/core-entities-server": patch
---

Security fix in MJServer API-key scope checks, REST entity lists, and the server's choice of system user for startup, CodeGen and CLI work (backport of #6295).
