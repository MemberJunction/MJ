---
"@memberjunction/ng-testing": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-rubrics": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/testing-engine": minor
"@memberjunction/testing-engine-base": minor
"@memberjunction/feature-pipelines-engine": minor
"@memberjunction/rubrics": minor
---

Wave 2 UI-1 integration: add `<mj-eval-flywheel-widget>` (Option B closed-loop pill bar + expandable 5-stage Executive Topology with Loop Integrity score), wire the Integrated Testing Workbench (`dashboards/src/Testing/`) with Overview Pareto Frontier, Exec/Human/Auto toggle, pointer-draggable splitters, Eval Architect copilot drawer, Reset Layout, `UserInfoEngine.Instance` persistence, Runs/Evidence, Matrix, Live Canaries, Judges & Calibration (with real `@memberjunction/ng-rubrics` widgets), and Harbor Import Preview; revise `MJ: Tests` and `MJ: Test Suites` entity forms with zero-loss parity and embedded `@memberjunction/ng-rubrics` widgets, Cohort/Retry/Budget controls, and Replay/Harbor hooks; add browser regression tests `T191`–`T193`; clean up duplicate `CLASS_REGISTRATIONS_8`/`9` chunks in `server-bootstrap`; and thread `TestRunOptions.provider` with per-worker provider isolation in `TestEngine` and drivers while preserving `RubricEngine` post-commit errors.
