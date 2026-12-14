---
"@memberjunction/split-tests": patch
"@memberjunction/split-tests-client": patch
---

Add `@memberjunction/split-tests-client` (zero-server-dependency surface adapters and carryover URL helpers for Pages, Comms, Prompts, Agents, Checkout, and Guided Tours) and `@memberjunction/split-tests` (`SplitTestEngine` with atomic stratified audience partitioning and `MJ: Lists` write-back, sticky assignment with concurrent-race recovery, lifecycle-gated HMAC `?mj_stg=` carryover tokens, anonymous visitor promotion, Bayesian/frequentist snapshots with `IsMachineEvent` exclusion and scoped Comms Activity attribution, Thompson Sampling/UCB bandits with live burn-in and holdout gating, sample-floored guardrail kill-switches, Predictive Studio and Guided Tours hooks, and four registered Split Tests Core Actions). Server host bootstrap wiring (`LoadSplitTestActions()` import in `MJAPI`/`@memberjunction/server-bootstrap`) and `MJ: Actions` / `MJ: Action Params` metadata seeding are intentionally deferred to the dedicated surface & host integration follow-up (no `metadata/` files are modified here).
