---
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-rubrics": patch
"@memberjunction/ng-testing": patch
---

Fix CI source-guard and test:types failures following #8234: align `mj-bench-release-gate.yml` with workflow structure and Turbo remote-cache guards, replace `NO_ERRORS_SCHEMA` and `as never` in Testing DOM specs, import `RubricVersionSnapshot` in `version-diff.component.dom.test.ts`, and replace `Object.assign(Object.create(...))` private-member intersections with typed `createStub` helpers in Testing DOM specs.
