---
"@memberjunction/open-app-engine": patch
"@memberjunction/integration-test-suite": patch
---

Fix PostgreSQL `spRebindLayeredOuterView` (based on `V202612142200`, preserving its double-quoted inner-view alias parsing) so that:

- `reloptions` (such as `security_invoker` and `security_barrier`) on the outer view are preserved on both the normal `CREATE OR REPLACE VIEW` path (PostgreSQL clears them on replace) and the `42P16` fallback path.
- Its `42P16` (`invalid_table_definition`) `DROP VIEW ... CASCADE` fallback snapshots and restores transitive dependent views and materialized views (ordered by `MAX(depth)`, filtered by `refclassid`, including `WITH NO DATA`), routines depending on those views (`RETURNS SETOF`, direct references, and rowtype parameters via `refclassid` on `pg_class`/`pg_type`), dependent view `reloptions`, and `relacl`/`proacl` grants (including `REVOKE ALL ... FROM PUBLIC` when an object's original ACL excluded `PUBLIC`). Each `CREATE`, `ALTER VIEW`, and `GRANT`/`REVOKE` statement runs in its own savepoint, and all temp-table drops are qualified with `pg_temp.`.
- If any snapshotted view or routine fails to restore, the function raises an exception listing the missing objects so the caller's transaction rolls back instead of silently losing schema objects.
- Adds integration check `layered-base-views.LBV7` (PostgreSQL-only) verifying a quoted mixed-case inner view with a non-`g` alias, normal-path `reloptions` preservation, and `42P16` restoration of a two-level dependent view chain, dependent function, and non-`PUBLIC` grants without leaking `PUBLIC EXECUTE`.
