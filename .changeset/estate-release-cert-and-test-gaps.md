---
"@memberjunction/server": patch
"@memberjunction/testing-integration": patch
"@memberjunction/integration-test-suite": patch
---

Add automated full-stack release certification pipeline (dual-DB SQL Server + PostgreSQL bootstrap, 7-layer BizApps DAG walk through live more-cheese, 3-layer verification, and non-compensatory Release Clearance Scorecard), arm Playwright e2e with zero-secret local dev-auth fallback, register and wire all 31 IntegrationTests *.check.mjs security/RLS checks with an orphan CI guard, fix IT220 PT4 ResourcePermissionEngine cache staleness and PT220 Owner teardown cleanup, tighten MJExplorer initial bundle budgets, add Unified Inbox & AI Skills browser regressions, and add ProviderCallProfiler/Keyset/GraphQL DoS performance benchmark and guard suites.
