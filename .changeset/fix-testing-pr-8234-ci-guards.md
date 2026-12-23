---
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-testing": patch
---

Fix CI source guard violations following #8234: align `mj-bench-release-gate.yml` with workflow structure and Turbo remote-cache guards, replace `NO_ERRORS_SCHEMA` with explicit child stubs in `testing-benchmarks.component.dom.test.ts`, and replace `as never` casts with typed `satisfies Pick<...>` seam casts in `run-tape-viewer.component.dom.test.ts`.
