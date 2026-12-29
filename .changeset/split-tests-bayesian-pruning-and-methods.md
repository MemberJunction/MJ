---
"@memberjunction/split-tests": patch
"@memberjunction/ng-pages": patch
"@memberjunction/ng-dashboards": patch
---

Split tests: Bayesian per-arm auto-elimination (`P(best) < AutoEliminateThreshold`), manual `DropSplitTestVariant` / `RestoreSplitTestVariant` (with Web Studio Drop/Restore buttons), Expected Loss / Value Remaining / ROPE decision metrics with an expected-loss winner rule, and Top-Two Thompson Sampling, Epsilon-Greedy and Softmax bandit algorithms selectable via `SplitTest.Configuration.BanditAlgorithm`. No schema change: settings live in `SplitTest.Configuration`, elimination state in `SplitTestVariant.Configuration`.
