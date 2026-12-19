---
"@memberjunction/core": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/integration-test-suite": patch
---

Normalize PostgreSQL catalog string matchers across `@memberjunction/postgresql-dataprovider` and `@memberjunction/codegen-lib` (matching the `| PassThrough (` policy-comment segment and using `ESCAPE '!'` on `_Unfiltered` `ILIKE` predicates), add PostgreSQL-only migration `V202612181500__v6.3.x__Restore_Security_Invoker_Base_Table_Grants.pg-only.sql` to restore missing base-table `SELECT` grants for `EntityPermission`-allowed SQL roles holding `SELECT` on entities whose primary `BaseView` carries `security_invoker = true`, and add PostgreSQL integration check `layered-base-views.LBV8` verifying both outer-to-inner reloption parity and RLS-backed view hardening.
