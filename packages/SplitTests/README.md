# `@memberjunction/split-tests`

Server-side Core Split Tests Engine for MemberJunction. Provides deterministic stratified audience partitioning with `MJ: Lists` write-back, sticky cross-channel variant assignment, anonymous-to-principal promotion, HMAC-signed carryover tokens, Bayesian and frequentist statistical inference, multi-armed bandits with burn-in floors, automated guardrail kill-switches, Predictive Studio and Guided Tours hooks, and registered Core Actions.

> For browser- and edge-safe surface adapter contracts (`ISplitTestSurfaceAdapter` and the six built-in adapters), import directly from `@memberjunction/split-tests-client`.

## Architecture

```mermaid
flowchart TD
    AS["AudienceSource<br/>(List / View / Adhoc)"] --> AR["AudienceResolver &amp;<br/>StratifiedPartitioner"]
    AR --> WL["MJ: Lists Write-Back<br/>(Variant Lists + Holdout List)"]
    AR --> STE["SplitTestEngine<br/>(BaseSingleton)"]
    CT["CarryoverToken<br/>HMAC-SHA256 ?mj_stg="] --> STE
    PS["PredictiveStudioHook<br/>PredictedScore + Beta Priors"] --> STE
    STE --> SE["StatisticsEngine<br/>Bayesian + Z-Test + Guardrails"]
    SE --> BA["BanditAllocator<br/>Thompson Sampling / UCB"]
    ACT["Core Actions (4)<br/>@RegisterClass(BaseAction)"] --> STE
```

## Capabilities

### 1. Deterministic Stratified Partitioning & `MJ: Lists` Write-Back
- `SplitTestEngine.Instance.CreateAndPartition(input, options)` resolves an `AudienceSource` (`list`, `view`, or `adhoc`) via `AudienceResolver`, hydrates `StratifyByFields` using primary-key-safe batch queries, and runs `PartitionAudienceRecords`.
- Uses SHA-256 deterministic permutation inside each stratum and running-deficit allocation so both per-stratum balance and global proportions stay within `±1` record regardless of input row order.
- Materializes variant `MJ: Lists` (`VariantListIDs` / `SplitTestVariant.TargetListID`) and holdout `MJ: Lists` (`HoldoutListID` / `SplitTest.HoldoutListID`) via `ListOperations.CreateListFromRecords`, plus pre-partitioned sticky `MJ: Split Test Assignments`.

### 2. Sticky Assignment, Visitor Promotion & HMAC Carryover Tokens
- `SplitTestEngine.Instance.Assign(input, options)` guarantees sticky `(SplitTestID, SubjectKey)` assignment across repeated calls.
- Anonymous visitor assignments promote cleanly to resolved principals (`PromotedFromVisitorID`) via `Assign(..., { AnonymousVisitorID })` or bulk `PromoteVisitorAssignments(...)` without flipping the assigned variant.
- `GenerateCarryoverToken` and `VerifyCarryoverToken` sign and verify `?mj_stg=<groupId>:<variantKey>:<sig>` tokens with HMAC-SHA256 and constant-time comparison (`timingSafeEqual`), rejecting tampered group IDs, variant keys, expirations, or signatures. Configure the secret via `MJ_SPLIT_TEST_CARRYOVER_SECRET` or `SetCarryoverTokenSecret(...)`.

### 3. Bayesian & Frequentist Statistics, `IsMachineEvent` Exclusion, Bandits & Kill-Switches
- `SplitTestEngine.Instance.ComputeSnapshots(input, options)` and `GetResults(input, options)` compute deterministic seeded Beta-Binomial `BayesianProbBeatBest`, 95% credible intervals (`CredibleIntervalLow`, `CredibleIntervalHigh`), and frequentist two-proportion z-test p-values (`FrequentistPValue`).
- **Strict machine-event exclusion**: `RecordExposure` skips incrementing `ExposureCount` when `IsMachineEvent = true`, and `ComputeSnapshots` filters `IsMachineEvent = 0` at both the query layer and in-memory defense-in-depth so bots and mail scanners never pollute metrics.
- **Bandit burn-in floors**: `ComputeBanditWeights` and `SelectBanditArm` support `'Thompson Sampling'` and `'Upper Confidence Bound'` while refusing to shift traffic weights until every active arm meets `MinSampleSizePerVariant`, and always enforcing `BanditMinWeightFloor`.
- **Guardrail kill-switches**: When any `Guardrail` goal breaches `GuardrailKillThreshold`, `ComputeSnapshots` automatically sets `Status = 'Killed'` and persists a descriptive `KillReason`.

### 4. Predictive Studio & Guided Tours Hooks
- Register a scorer with `SplitTestEngine.Instance.RegisterPredictiveScorer(...)` (or pass `options.PredictiveScorer`) to populate `SplitTestVariant.PredictedScore` and weakly-informative `AlphaPrior`/`BetaPrior` priors when `Configuration.PredictiveModelID` is set.
- Call `SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(adapter, context, testRef, options)` with `GuidedToursSurfaceAdapter` (or any `ISplitTestSurfaceAdapter` from `@memberjunction/split-tests-client`) to resolve subjects, apply tour step overrides, suppress holdout tours, and emit `Tour Step` / `Tour Complete` engagement events.

### 5. Registered Core Actions

| Action Name (`@RegisterClass`) | Class | Purpose |
|---|---|---|
| `Split Tests: Create And Partition` | `CreateAndPartitionSplitTestAction` | Creates a split test, variants, goals, and materialized stratified `MJ: Lists` |
| `Split Tests: Assign Subject` | `AssignSplitTestSubjectAction` | Resolves sticky variant assignment, promotion, and `?mj_stg=` carryover |
| `Split Tests: Compute Snapshots` | `ComputeSplitTestSnapshotsAction` | Computes statistical snapshots, evaluates guardrails, and updates bandit weights |
| `Split Tests: Get Results` | `GetSplitTestResultsAction` | Returns structured variant/goal statistical rollups and lifecycle state |

Call `LoadSplitTestActions()` during server bootstrap to retain all four action classes from tree-shaking.

## Usage

```typescript
import { SplitTestEngine, SetCarryoverTokenSecret } from '@memberjunction/split-tests';

SetCarryoverTokenSecret(process.env.MJ_SPLIT_TEST_CARRYOVER_SECRET);

const created = await SplitTestEngine.Instance.CreateAndPartition(
  {
    Name: 'Pricing Hero Experiment',
    Slug: 'pricing-hero-experiment',
    TargetKind: 'Page',
    PartitionStrategy: 'Thompson Sampling',
    MinSampleSizePerVariant: 100,
    HoldoutPct: 10,
    Variants: [
      { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
      { VariantKey: 'roi-angle', Name: 'ROI Angle', TrafficWeight: 50 },
    ],
    Goals: [
      {
        Name: 'Checkout Complete',
        GoalRole: 'Primary',
        GoalKind: 'Engagement Event',
        Direction: 'Maximize',
        Configuration: { EventType: 'Checkout Complete', ValuePropertyPath: 'Revenue' },
      },
      {
        Name: 'Bounce Guardrail',
        GoalRole: 'Guardrail',
        GoalKind: 'Engagement Event',
        Direction: 'Minimize',
        GuardrailKillThreshold: 0.15,
        Configuration: { EventType: 'Custom' },
      },
    ],
  },
  { ContextUser: contextUser },
);
```

## Building & Testing

```bash
pnpm --filter @memberjunction/split-tests build
pnpm --filter @memberjunction/split-tests test
```
