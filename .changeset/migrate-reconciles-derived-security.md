---
"@memberjunction/cli": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
---

MJAPI starts after `mj migrate` on a new or upgraded database, without a manual `mj rls reconcile` (#8237).

- `mj migrate` now rebuilds field-level security rows and native RLS policies after a successful run, also when no migration was pending. It never drops a policy. It exits non-zero when the rebuild fails, and warns when the migration login is not in the RLS bypass role.
- New read-only command `mj rls check`: it runs the MJAPI startup RLS check with the MJAPI login, and exits non-zero when MJAPI would refuse to start.
- PostgreSQL: the policy and view digests no longer depend on the session `search_path`. Migration `V202612282155` corrects the digests that earlier migrations stamped with the core schema in `search_path`.
