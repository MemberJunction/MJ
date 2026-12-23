---
"@memberjunction/core": minor
"@memberjunction/testing-engine-base": minor
"@memberjunction/testing-engine": minor
"@memberjunction/server": minor
"@memberjunction/ng-testing": minor
"@memberjunction/ng-rubrics": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-bootstrap": minor
---

Consolidate Testing Workbench navigation into a single-level Explorer App Nav (Overview, Explorer, Runs, Benchmarks, Analytics, Review & Judges, Canaries), generalize MJ Bench into a metadata-driven Benchmarks workspace auto-loaded via `Testing.GetBenchmarkLeaderboard` with suite-scoped Pareto and Matrix views, move Harbor import/export into Explorer and Suite Form menus, feature-gate unconfigured Eval Architect chrome, wire `EvaluationPreferencesService` in Runs, preserve null scores on Running runs, guard `PromptEvalDriver` persisted `TargetLogID`, purge superseded dogfood benchmark metadata, and polish Testing/Rubric forms and documentation.
