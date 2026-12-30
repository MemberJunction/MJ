---
"@memberjunction/core-entities-server": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/server": patch
---

Allow the startup RecordAccess grant drift probe to run safely under a non-`mj_rls_bypass` runtime database login on PostgreSQL and SQL Server, and distinguish unchecked or failed probes from clean results in logs and `/healthcheck`:

- **`@memberjunction/codegen-lib`**: Reconcile a count-only privileged drift probe helper (`__mj.fn_mj_rls_check_record_access_drift()` `SECURITY DEFINER` owned by `mj_rls_bypass` on PostgreSQL; `[__mj].[sp_mj_rls_check_record_access_drift]` `WITH EXECUTE AS N'mj_rls_trigger_exec'` on SQL Server) during `mj rls reconcile` / `mj codegen`, returning aggregate drift counts and checksums only without granting direct table `SELECT` on `RecordAccessGrant`, `RecordHierarchyClosure`, or `UserConnectedAccount` to `cdp_*` roles.
- **`@memberjunction/core-entities-server`**: Add inline-literal support for drift check query parts, a non-throwing catalog preflight check, and `PreferPrivilegedDriftHelper` support in `RecordAccessEngine.CheckGrants` so startup probes continue using direct live-policy queries when the login can read `RecordAccessGrant` and `RecordHierarchyClosure`, fall back to the single count-only helper otherwise, and fail fast with `ProbeStatus: 'not_checked'` when neither is permitted instead of emitting 31 permission-denied query errors.
- **`@memberjunction/server`**: Pass `PreferPrivilegedDriftHelper: true` from `ProbeRecordAccessGrantDriftAtStartup`, log one concise actionable message when the probe cannot run, and report `grantDriftProbeStatus` (`'not_checked'` vs `'drift_detected'` vs `'clean'`) on `/healthcheck` so permission failures, query errors, and timeouts are never masked as clean.
