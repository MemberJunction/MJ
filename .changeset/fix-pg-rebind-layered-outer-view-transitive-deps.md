---
"@memberjunction/open-app-engine": patch
"@memberjunction/integration-test-suite": patch
---

Fix PostgreSQL `spRebindLayeredOuterView` (based on `V202612142200`, preserving its double-quoted inner-view alias parsing) so that:

- `reloptions` (such as `security_invoker` and `security_barrier`) on the outer view are preserved on both the normal `CREATE OR REPLACE VIEW` path (PostgreSQL clears them on replace) and the `42P16` fallback path.
- Its `42P16` (`invalid_table_definition`) `DROP VIEW ... CASCADE` fallback snapshots and restores transitive dependent views and materialized views (ordered by `MAX(depth)`, filtered by `refclassid`, including `WITH NO DATA`), routines depending on those views (`RETURNS SETOF`, direct references, and rowtype parameters via `refclassid` on `pg_class`/`pg_type`), and dependent view `reloptions`.
- **Exact ACL replay**: snapshots effective target ACLs via `coalesce(relacl, acldefault('r', relowner))` and `coalesce(proacl, acldefault('f', proowner))` (preserving `WITH GRANT OPTION` and all relation privileges including PostgreSQL 17 `MAINTAIN`), revokes all non-owner grantees from each recreated object's fresh post-create ACL (clearing `PUBLIC` and `ALTER DEFAULT PRIVILEGES` grants), and replays the captured target grants.
- **Ownership preservation**: snapshots `relowner`/`proowner` on the outer view, dependent views/matviews, and dependent routines; refuses `42P16` before `DROP ... CASCADE` if `current_user` does not hold `USAGE` on every captured owner; restores ownership via `ALTER ... OWNER TO` after recreate (creating populated matviews owned by another role `WITH NO DATA`, transferring ownership back, and then running `REFRESH MATERIALIZED VIEW` under the restored owner).
- **Pre-flight and post-replay fail-loud guards**: walks `pg_depend` (across captured views/matviews, their row/array types, and captured routines) and `pg_attribute.attacl` before `DROP ... CASCADE` to roll back cleanly if an unsupported dependent would be dropped or lose column grants, and verifies after replay that every snapshotted view and routine exists.
- Adds integration check `layered-base-views.LBV7` (PostgreSQL-only) verifying quoted non-`g` aliases, normal-path `reloptions`, 2-level dependent views, unpopulated matviews, rowtype-parameter and default-ACL routines, exact ACL replay under `ALTER DEFAULT PRIVILEGES`, and both pre-flight and post-replay fail-loud rollback.
