---
"@memberjunction/split-tests": patch
"@memberjunction/split-tests-client": patch
---

Add `@memberjunction/split-tests-client` (zero-server-dependency surface adapters and carryover URL helpers for Pages, Comms, Prompts, Agents, Checkout, and Guided Tours) and `@memberjunction/split-tests` (`SplitTestEngine` with deterministic stratified audience partitioning and `MJ: Lists` write-back, sticky assignment, anonymous visitor promotion, HMAC-signed `?mj_stg=` carryover tokens, Bayesian/frequentist snapshots with `IsMachineEvent` exclusion, Thompson Sampling/UCB bandits with burn-in floors, guardrail kill-switches, Predictive Studio and Guided Tours hooks, and four registered Split Tests Core Actions).
