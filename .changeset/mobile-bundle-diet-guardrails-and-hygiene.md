---
"@memberjunction/mobile-app": patch
---

Refactor Metro bundle-diet stubs into a declarative, self-documented manifest (`STUB_MANIFEST`) with rationale and owning package metadata, add bundle-diet guards verifying all stub targets exist and no server-only packages enter the mobile dependency graph, add `scripts/check-bundle-budget.mjs` (`check:bundle-budget`) with delta and top-module attribution diagnostics, harden the live integration test harness with fail-fast `globalSetup` preflight checks and an opt-in nightly non-blocking CI job, and refresh `PLAN_CHECKLIST.md` and `docs/SCREENS.md` to match current state on `next`.
