---
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/integration-test-suite": patch
---

Normalize PostgreSQL catalog string matchers across `@memberjunction/postgresql-dataprovider` and `@memberjunction/codegen-lib` (matching the `| PassThrough (` policy-comment segment and using `ESCAPE '!'` on `_Unfiltered` `ILIKE` predicates), and add PostgreSQL integration check `layered-base-views.LBV8` verifying that registered layered and alternate outer views retain every `pg_class.reloptions` entry carried by their inner view.
