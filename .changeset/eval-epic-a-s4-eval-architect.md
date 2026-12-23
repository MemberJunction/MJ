---
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
"@memberjunction/ng-testing": patch
"@memberjunction/integration-test-suite": patch
---

Add Wave 2 A-S4 Eval Architect capabilities: pure strict `.mjdiag` diagnostic bundle adapter reusing `@memberjunction/diagnostics` with A-S1 `PIIScrubber` verification and fail-closed zip-bomb/oversized/path/untrusted rejection; held-out cohort split enforcement (`Active` / `HeldOut` / `Calibration`) blocking Eval Architect reads and flagging leaked held-out fingerprints; atomic digest-bound single-use `BoundApprovalRequest` claim store preventing replay, tampering, expiry, wrong-user, and wrong-scope execution; deterministic + pluggable-LLM `EvalArchitectOrchestrator` emitting approval-bound proposals without mutating active tests or suites; standalone L1/L2 `<mj-eval-proposal-review>` and `<mj-eval-architect-queue-widget>` Angular widgets with DOM specs and `UserInfoEngine.Instance` persistence; and deterministic integration test bundle `IT248`.
