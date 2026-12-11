---
"@memberjunction/core": patch
"@memberjunction/sql-parser": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
---

Implement the `{{IsAnonymous}}` session-stamped RLS token (`mj.is_anonymous`), support two-token `<>` and `!=` operators in `SQLParser`'s token-comparison analyzer, and validate Example A/B dual-dialect native RLS filters against SQLParser and ScreenRoleRowFilterText as part of Record Access & Hierarchy RLS Slice 0.
