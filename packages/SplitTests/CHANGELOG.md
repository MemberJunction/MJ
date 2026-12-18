# @memberjunction/split-tests

## 6.3.0-edge.6

### Patch Changes

- 516f94f: Split tests: Bayesian per-arm auto-elimination (`P(best) < AutoEliminateThreshold`), manual `DropSplitTestVariant` / `RestoreSplitTestVariant` (with Web Studio Drop/Restore buttons), Expected Loss / Value Remaining / ROPE decision metrics with an expected-loss winner rule, and Top-Two Thompson Sampling, Epsilon-Greedy and Softmax bandit algorithms selectable via `SplitTest.Configuration.BanditAlgorithm`. No schema change: settings live in `SplitTest.Configuration`, elimination state in `SplitTestVariant.Configuration`.
- ed500cf: Add `@memberjunction/split-tests-client` (zero-server-dependency surface adapters and carryover URL helpers for Pages, Comms, Prompts, Agents, Checkout, and Guided Tours) and `@memberjunction/split-tests` (`SplitTestEngine` with deterministic stratified audience partitioning, transactional metadata + `MJ: Lists` write-back, `Draft`-staged chunked assignment persistence with final-chunk activation, sticky assignment and post-promotion returning-visitor stickiness with concurrent-race recovery, lifecycle-gated `RecordExposure`, holdout-safe lifecycle-gated HMAC `?mj_stg=` carryover tokens, anonymous visitor promotion, Bayesian/frequentist snapshots with `IsMachineEvent` exclusion and scoped Comms Activity attribution, Thompson Sampling/UCB bandits with live burn-in, holdout gating, and `BanditMinWeightFloor` enforcement, sample-floored guardrail kill-switches gated on `Running` status, Predictive Studio and Guided Tours hooks, and four registered Split Tests Core Actions). Server host bootstrap wiring (`LoadSplitTestActions()` import in `MJAPI`/`@memberjunction/server-bootstrap`) and `MJ: Actions` / `MJ: Action Params` metadata seeding are intentionally deferred to the dedicated surface & host integration follow-up (no `metadata/` files are modified here).
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [ed500cf]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/split-tests-client@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/lists@6.3.0-edge.6
  - @memberjunction/lists-base@6.3.0-edge.6
