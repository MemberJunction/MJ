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
- `SplitTestEngine.Instance.CreateAndPartition(input, options)` validates all parent, variant (including token-safe `VariantKey` without `:`, at most one `IsControl`, and at most one `IsHoldout`), goal, and audience inputs upfront. External Predictive Studio scoring and read-only audience resolution/stratification execute **before** opening any database transaction. Core metadata (`SplitTest`, `Variants`, `Goals`) and `MJ: Lists` materialization persist inside `RunInEntityTransaction` with the test staged in non-serving `'Draft'` status whenever pre-partitioned assignments are queued; assignments then commit in bounded per-chunk transactions and the final chunk atomically activates the test to the requested status (leaving the test in `'Draft'` and surfacing partial commit counts if any chunk fails).
- Resolves an `AudienceSource` (`list`, `view`, or `adhoc`) via `AudienceResolver`, hydrates `StratifyByFields` using primary-key-safe batch queries (preserving exact case for case-sensitive non-UUID primary keys), and runs `PartitionAudienceRecords`.
- Uses SHA-256 deterministic permutation inside each stratum and running-deficit allocation so both per-stratum balance and global proportions stay within `±1` record regardless of input row order.
- Materializes variant `MJ: Lists` (`VariantListIDs` / `SplitTestVariant.TargetListID`) and holdout `MJ: Lists` (`HoldoutListID` / `SplitTest.HoldoutListID`) via `ListOperations.CreateListFromRecords`, plus pre-partitioned sticky `MJ: Split Test Assignments`.

### 2. Sticky Assignment, Visitor Promotion & HMAC Carryover Tokens
- `SplitTestEngine.Instance.Assign(input, options)` guarantees sticky `(SplitTestID, SubjectKey)` assignment across repeated calls (with UUID-shaped `RecordID` segments lowercased canonically while non-UUID keys preserve exact case) and recovers cleanly from concurrent unique-key insert races by returning the winning sticky assignment (`WasExisting: true`).
- **Explicit lifecycle governance for both pre-assigned and new subjects**: Every non-`Running` status is handled explicitly (`Killed`, `Paused`, `Draft`, `Scheduled`, and any future unknown status fail safe to `control`; `Promoted` and `Completed` route to `WinnerVariantID` when set, else `control`) without persisting new assignments or exposures. For already-assigned subjects, the stored assignment row remains intact for analysis while `Assign` returns the effective serving variant along with `SplitTestStatus`, `LifecycleOverridden`, `PersistedVariantID`, and `PersistedVariantKey`, reporting `CarryoverTokenStatus: 'IgnoredLifecycle'` whenever carryover was attempted.
- Anonymous visitor assignments promote cleanly to resolved principals (`PromotedFromVisitorID`) via `Assign(..., { AnonymousVisitorID })` or bulk `PromoteVisitorAssignments(...)` without flipping the assigned variant.
- `GenerateCarryoverToken` and `VerifyCarryoverToken` sign and verify `?mj_stg=<groupId>:<variantKey>:<sig>` tokens with HMAC-SHA256 and constant-time comparison (`timingSafeEqual`), rejecting tampered group IDs, variant keys, expirations, or signatures. Configure the secret server-side via `MJ_SPLIT_TEST_CARRYOVER_SECRET` or `SetCarryoverTokenSecret(...)`; Core Actions always use the server-configured secret and never accept a caller-supplied secret parameter.

### 3. Bayesian & Frequentist Statistics, `IsMachineEvent` Exclusion, Bandits & Kill-Switches
- `SplitTestEngine.Instance.ComputeSnapshots(input, options)` and `GetResults(input, options)` compute deterministic seeded Beta-Binomial `BayesianProbBeatBest`, 95% credible intervals (`CredibleIntervalLow`, `CredibleIntervalHigh`), and frequentist two-proportion z-test p-values (`FrequentistPValue`) using narrow `ResultType: 'simple'` projections with explicit `Fields`.
- **Strict machine-event exclusion**: `RecordExposure` skips incrementing `ExposureCount` when `IsMachineEvent = true`, and `ComputeSnapshots` filters `IsMachineEvent = 0` at both the query layer and in-memory defense-in-depth so bots and mail scanners never pollute metrics.
- **Scoped Comms Activity attribution**: `Comms Activity` goals query narrow `ResultType: 'simple'` projections scoped to the test's `[StartedAt, now + AttributionWindowHours]` window and the test's linked communication logs (`CommunicationRunID`, `VariantRunIDs`, `CommunicationSenderID`, `CommunicationProviderID`, `CommunicationLogIDs`, or `CorrelationData.SplitTestID`).
- **Bandit burn-in floors & holdout gating**: `Assign` honours `HoldoutPct` deterministically before bandit selection, loads only the single latest snapshot per active variant for the primary goal (`MaxRows: 1`, `OrderBy: 'SnapshotAt DESC'`, `ResultType: 'simple'`), combines it with live per-variant exposure counts and seeded burn-in tie-breaking so traffic spreads across all arms between snapshots, and `ComputeBanditWeights` refuses to shift traffic weights until every active arm meets `MinSampleSizePerVariant` while enforcing `BanditMinWeightFloor`.
- **Guardrail kill-switches**: Guardrail evaluation enforces a minimum exposed sample floor (`goal.Configuration.Custom.MinSampleSize` or `SplitTest.MinSampleSizePerVariant`) and optionally evaluates conservative credible-interval bounds (`goal.Configuration.Custom.UseCredibleIntervalBound: true`). When breached, `ComputeSnapshots` sets `Status = 'Killed'` and persists a descriptive `KillReason`.

### 4. Predictive Studio & Guided Tours Hooks
- Register a scorer with `SplitTestEngine.Instance.RegisterPredictiveScorer(...)` (or pass `options.PredictiveScorer`) to populate `SplitTestVariant.PredictedScore` and weakly-informative `AlphaPrior`/`BetaPrior` priors when `Configuration.PredictiveModelID` is set.
- Call `SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(adapter, context, testRef, options)` with `GuidedToursSurfaceAdapter` (or any `ISplitTestSurfaceAdapter` from `@memberjunction/split-tests-client`) to resolve subjects, apply tour step overrides, suppress holdout tours, and emit `Tour Step` / `Tour Complete` engagement events.

### 5. Registered Core Actions & Host Bootstrap Wiring

| Action Name (`@RegisterClass`) | Class | Purpose |
|---|---|---|
| `Split Tests: Create And Partition` | `CreateAndPartitionSplitTestAction` | Creates a split test, variants, goals, and materialized stratified `MJ: Lists` |
| `Split Tests: Assign Subject` | `AssignSplitTestSubjectAction` | Resolves sticky variant assignment, promotion, and `?mj_stg=` carryover |
| `Split Tests: Compute Snapshots` | `ComputeSplitTestSnapshotsAction` | Computes statistical snapshots, evaluates guardrails, and updates bandit weights |
| `Split Tests: Get Results` | `GetSplitTestResultsAction` | Returns structured variant/goal statistical rollups and lifecycle state |

All four Core Actions strictly validate value-list, JSON-shape, numeric, and boolean parameters, returning `ResultCode: 'INVALID_PARAMETER'` whenever a supplied value cannot be parsed cleanly rather than silently falling back to defaults.

To expose these actions in a MemberJunction API host (`MJAPI` / `@memberjunction/server-bootstrap`):
1. Add `@memberjunction/split-tests` to the host package dependencies.
2. Call `LoadSplitTestActions()` during server bootstrap so bundlers retain all four `@RegisterClass(BaseAction, ...)` subclasses.
3. Seed the corresponding `MJ: Actions` and `MJ: Action Params` metadata records in the host's metadata sync pipeline (host bootstrap wiring and declarative action metadata are maintained in the host integration layer rather than inside this engine library).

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
