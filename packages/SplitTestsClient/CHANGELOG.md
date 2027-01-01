# @memberjunction/split-tests-client

## 6.3.0-edge.9

### Minor Changes

- 5c4b582: Add MJ Core Rubric Criterion Graded Examples (`MJ: Rubric Criterion Examples` with draft immutability trigger, Patch versioning, historical ContentHash preservation, anti-verbosity prompt anchor rendering, and Rubric Builder UI), automated `SupersedesEvaluationID` forwarding in `RubricEngine`, and `Form` target support in Split Tests (`CK_SplitTest_TargetKind` + `SplitTestSurfaceKind` + `CreateAndPartitionSplitTestAction`) with paired PostgreSQL migration.

## 6.3.0-edge.8

## 6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- ed500cf: Add `@memberjunction/split-tests-client` (zero-server-dependency surface adapters and carryover URL helpers for Pages, Comms, Prompts, Agents, Checkout, and Guided Tours) and `@memberjunction/split-tests` (`SplitTestEngine` with deterministic stratified audience partitioning, transactional metadata + `MJ: Lists` write-back, `Draft`-staged chunked assignment persistence with final-chunk activation, sticky assignment and post-promotion returning-visitor stickiness with concurrent-race recovery, lifecycle-gated `RecordExposure`, holdout-safe lifecycle-gated HMAC `?mj_stg=` carryover tokens, anonymous visitor promotion, Bayesian/frequentist snapshots with `IsMachineEvent` exclusion and scoped Comms Activity attribution, Thompson Sampling/UCB bandits with live burn-in, holdout gating, and `BanditMinWeightFloor` enforcement, sample-floored guardrail kill-switches gated on `Running` status, Predictive Studio and Guided Tours hooks, and four registered Split Tests Core Actions). Server host bootstrap wiring (`LoadSplitTestActions()` import in `MJAPI`/`@memberjunction/server-bootstrap`) and `MJ: Actions` / `MJ: Action Params` metadata seeding are intentionally deferred to the dedicated surface & host integration follow-up (no `metadata/` files are modified here).
