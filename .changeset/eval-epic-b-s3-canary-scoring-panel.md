---
"@memberjunction/split-tests": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/ng-testing": patch
"@memberjunction/integration-test-suite": patch
---

Add live AI canary async scoring, end-to-end `EvaluatedDenominator` statistics, read-only `Testing.GetCanaryReport`, standalone Angular canary widgets, and deterministic integration test coverage (Contract B Slice B/S-3):

- **`@memberjunction/split-tests`**: Add `EvaluatedDenominator` support across `ComputeGoalStatisticsDetailed` / `SplitTestEngine` snapshots plus `ResolveEffectiveDenominator` and chi-square `ComputeSampleRatioMismatch` (SRM) diagnostics.
- **`@memberjunction/server`**: Add `AIExperimentScoringService` and `AIExperimentScoringWorkHandler` (`ai.experiment.score`) with `ClaimToken` lease fencing, `ServerOperationScopeManager.RunWithAuthority(...)` writes, managed-goal zero-overwrite protection, and `EvaluatedDenominator` snapshot rollup; add 100% write-free, fail-closed `Testing.GetCanaryReport` (`BaseRemotableOperation`).
- **`@memberjunction/server-bootstrap`**: Register `AIExperimentScoringWorkHandler` and `TestingGetCanaryReportOperation` additively (1915 → 1917).
- **`@memberjunction/ng-testing`**: Add browser-safe `canary-stats`, `UserInfoEngine`-backed `CanaryPreferencesService`, and standalone L1/L2 `<mj-canary-health-widget>` and `<mj-ai-canary-panel>` components with losing-run → `MJ: Tests` promotion hooks.
- **`@memberjunction/integration-test-suite`**: Add the `ai-canary-scoring` deterministic check bundle (CS1–CS4).
