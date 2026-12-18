---
"@memberjunction/postgresql-dataprovider": patch
---

Add a PostgreSQL-only migration (`V202612180950__v6.3.x__Reassert_Layered_View_RLS_Reloptions.pg-only.sql`) that idempotently re-asserts `security_invoker = true, security_barrier = true` on non-`_Unfiltered` views whose `reloptions` were cleared by earlier `spRebindLayeredOuterView` runs (prior to `#7903`), covering views that transitively read an RLS-protected table with an active non-PassThrough `pol_rls_*` SELECT policy or a `security_invoker = true` inner view, and restores any `cdp_*` base-table `SELECT` grant skipped while `security_invoker` was absent.
