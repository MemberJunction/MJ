---
"@memberjunction/open-app-engine": patch
"@memberjunction/cli": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
---

Grant temporary PostgreSQL `CREATE ON SCHEMA` to `mj_rls_bypass` (and revoke it immediately after) around `ALTER FUNCTION ... OWNER TO mj_rls_bypass` in `mj app install`/`upgrade`, `mj migrate`, native RLS enforcement (`rlsEnforcementDriver`), and generated record-access triggers (`recordAccessTriggerCompiler`), so non-superuser logins on managed PostgreSQL (Aurora/RDS) can install apps, run migrations, and reconcile native RLS without manual schema `CREATE` workarounds.
