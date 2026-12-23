# @memberjunction/split-tests

## 6.3.0-edge.7

### Minor Changes

- 44f9588: Add Contract 1 (`B/S-1`) up-front additive schema and `JSONType` sweep for Unified MJ Testing, Replay, Live AI Canaries, and Harbor Interoperability:
  - Add `SplitTestRunObservation` and `SplitTestRunScore` tables with `ServerOperationOnly` write authority, fenced `ClaimToken`/`ClaimedAt` lease columns, `CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL)`, filtered unique and composite query indexes, and dual-dialect RLS filters bound via `MJ: Entity Permissions`.
  - Add nullable `EvaluatedDenominator` to `SplitTestSnapshot` and nullable `Configuration` columns to `SplitTestSnapshot`, `SplitTestAssignment`, `TestRun`, `TestRunFeedback`, and `TestRunOutput`, with a matching `pg-migrate-v2` PostgreSQL migration (`migrations-pg/v6/`).
  - Extend existing `JSONType` definitions (`ITestConfiguration`, `ISplitTestConfiguration`, `ISplitTestVariantConfiguration`, `ISplitTestGoalConfiguration`) and add the 10 new `JSONType` definitions covering all 14 evaluation and canary entities.
  - Add a minimal read-only Run Observations grid section to the custom `MJ: Split Tests` Explorer form.

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/lists@6.3.0-edge.7
  - @memberjunction/lists-base@6.3.0-edge.7
  - @memberjunction/split-tests-client@6.3.0-edge.7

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
