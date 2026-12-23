---
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
"@memberjunction/ng-testing": patch
"@memberjunction/integration-test-suite": patch
---

Add Wave 2 A-S3 evaluation capabilities: bounded-parallel `TrialScheduler` inside `TestEngine.runRepeatedTest()` with pre-spawn USD budget guarding, deterministic seeds, overflow-safe `pass@k`/`pass^k`, and non-double-counted `ParallelParent` cost projection; pure deterministic 2D/3D Pareto frontier computation; `DecisionJudgeOracle` calibration & disagreement metrics persisted to `TestRun.ConfigurationObject.oracleDisagreement`; upgraded `<mj-test-results-matrix>` plus standalone `<mj-pareto-frontier-widget>` and `<mj-judge-calibration-widget>` with DOM specs and `UserInfoEngine.Instance` persistence; and deterministic integration test bundle `IT247`.
