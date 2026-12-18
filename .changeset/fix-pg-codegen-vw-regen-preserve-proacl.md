---
"@memberjunction/codegen-lib": patch
---

Preserve exact ACLs and ownership across PostgreSQL `generateBaseView` (`DO $vw_regen$`) `42P16` fallback recreates for the target view, dependent views/materialized views, and dependent routines. Captures effective target ACLs via `coalesce(acl, pg_catalog.acldefault(...))` using `pg_catalog.aclexplode`, `pg_catalog.pg_get_userbyid`, and `pg_catalog.pg_get_function_identity_arguments` (preserving `WITH GRANT OPTION`, `PUBLIC`, and all relation privileges), revokes all non-owner grantees added by `ALTER DEFAULT PRIVILEGES` before replaying captured grants, recreates populated materialized views owned by another role via `WITH NO DATA` → `OWNER TO` → `REFRESH MATERIALIZED VIEW`, and runs a pre-flight `pg_has_role(..., 'USAGE')` ownership check before `DROP VIEW ... CASCADE` that refuses with `vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %` when `current_user` cannot restore ownership cleanly.
