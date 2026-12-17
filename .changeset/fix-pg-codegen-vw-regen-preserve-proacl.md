---
"@memberjunction/codegen-lib": patch
---

Preserve dependent routine `proacl` (`EXECUTE`) grants in PostgreSQL `generateBaseView` (`DO $vw_regen$`) `42P16` fallback blocks. Previously, `_vw_regen_fn_deps` replayed `pg_get_functiondef` without restoring `proacl`, leaving restored downstream routines with `proacl = NULL` (PostgreSQL's default `PUBLIC EXECUTE`). The block now captures each routine's `proacl` using `pg_catalog.aclexplode`, `pg_catalog.pg_get_userbyid`, and schema-qualified `pg_catalog.pg_get_function_identity_arguments` (preserving `WITH GRANT OPTION`, handling grantee `0` as `PUBLIC`, and emitting `REVOKE ALL ON FUNCTION|PROCEDURE ... FROM PUBLIC` whenever the original non-null ACL excluded `PUBLIC`), replays each grant statement in its own savepoint after `EXECUTE rec.definition`, and qualifies temp-table drops with `pg_temp.`.
