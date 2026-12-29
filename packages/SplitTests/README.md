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
- `SplitTestEngine.Instance.CreateAndPartition(input, options)` validates all parent, variant (including token-safe `VariantKey` without `:`, at most one `IsControl`, at most one `IsHoldout`, and non-negative integer `FixedCount`), goal, schema-mirrored integer/pairing constraints (positive integer `MinSampleSizePerVariant` and `AttributionWindowHours`, non-negative integer `HoldoutCount`, and paired `OwnerEntityID`/`OwnerRecordID`), and audience inputs upfront. External Predictive Studio scoring and read-only audience resolution/stratification execute **before** opening any database transaction. Core metadata (`SplitTest`, `Variants`, `Goals`) and `MJ: Lists` materialization persist inside `RunInEntityTransaction` with the test staged in non-serving `'Draft'` status whenever pre-partitioned assignments are queued; assignments then commit in bounded per-chunk transactions and the final chunk atomically activates the test to the requested status (leaving the test in `'Draft'` and surfacing partial commit counts if any chunk fails).
- Resolves an `AudienceSource` (`list`, `view`, or `adhoc`) via `AudienceResolver`, hydrates `StratifyByFields` using primary-key-safe batch queries (preserving exact case for case-sensitive non-UUID primary keys), and runs `PartitionAudienceRecords`.
- Uses SHA-256 deterministic permutation inside each stratum and running-deficit allocation so both per-stratum balance and global proportions stay within `±1` record regardless of input row order.
- Materializes variant `MJ: Lists` (`VariantListIDs` / `SplitTestVariant.TargetListID`) and holdout `MJ: Lists` (`HoldoutListID` / `SplitTest.HoldoutListID`) via `ListOperations.CreateListFromRecords`, plus pre-partitioned sticky `MJ: Split Test Assignments`.

### 2. Sticky Assignment, Visitor Promotion & HMAC Carryover Tokens
- `SplitTestEngine.Instance.Assign(input, options)` normalizes `User` subjects without an explicit `EntityID` by resolving `'MJ: Users'` from the active metadata provider (failing loudly if `'MJ: Users'` metadata is missing) so every persisted assignment and exposure engagement event carries a paired `(EntityID, RecordID)` and canonical `u:<usersEntityId>:<recordId>` key. Independent entity loads (`Variants`, existing `Assignment`, and optional `SplitTestGroup`) are batched via `RunViews`, guaranteeing sticky `(SplitTestID, SubjectKey)` assignment across repeated calls using collation-independent canonical keys and recovering cleanly from concurrent unique-key insert races (`WasExisting: true`). When a caller supplies a `?mj_stg=` token for a subject who already has a sticky or promoted assignment on a running test, the existing assignment wins and `CarryoverTokenStatus: 'IgnoredSticky'` is reported.
- **Explicit lifecycle governance & holdout protection**: Every non-`Running` status is handled explicitly (`Killed`, `Paused`, `Draft`, `Scheduled`, and any future unknown status fail safe to `control`; `Completed` and `Promoted` route active subjects to `WinnerVariantID` when set, else `control`) without persisting new assignments or exposures. Persisted **holdout** subjects remain suppressed in holdout (`IsHoldout = true`, `LifecycleOverridden = false`) across `Paused`, `Killed`, `Draft`, `Scheduled`, `Completed`, unknown, and winnerless `Promoted` statuses, and are only released when `Status === 'Promoted'` has a resolved `WinnerVariantID`. For already-assigned active subjects, the stored assignment row remains intact for analysis while `Assign` returns the effective serving variant along with `SplitTestStatus`, `LifecycleOverridden`, `PersistedVariantID`, and `PersistedVariantKey`, reporting `CarryoverTokenStatus: 'IgnoredLifecycle'` whenever carryover was attempted.
- **Lifecycle- and holdout-gated `RecordExposure`**: `SplitTestEngine.Instance.RecordExposure(input, options)` checks the owning split test's `Status` and the assigned variant's `IsHoldout` flag before mutating an assignment or emitting an engagement event; any non-`Running` status returns `Recorded: false` with `SkipReason: 'LifecycleNotRunning'` and `SplitTestStatus`, and any holdout assignment returns `Recorded: false` with `SkipReason: 'Holdout'` (never mutating `ExposureCount`/`FirstExposedAt`/`LastExposedAt` or emitting `'Split Test Expose'`, whether called directly or via `Assign(..., { RecordExposureImmediately: true })`). On `Running` non-holdout assignments, bot/scanner hits (`IsMachineEvent: true`) return `Recorded: false` with `SkipReason: 'MachineEvent'`; human exposures reload the assignment immediately before incrementing `ExposureCount` to minimize stale read-modify-write races.
- **Sticky visitor promotion, privacy & concurrent race recovery**: Anonymous visitor assignments promote cleanly to resolved principals or users (`PromotedFromVisitorID`) via `Assign(..., { AnonymousVisitorID })` or bulk `PromoteVisitorAssignments(...)` without flipping the assigned variant, and recover cleanly from concurrent unique-key races by merging into the winning principal row. When an existing principal calls `Assign` on a `Running` test with `AnonymousVisitorID` (or a non-`Visitor` `Subject.VisitorID`), any orphaned visitor assignment is merged atomically inside `RunInEntityTransaction` so exposure transfers never commit without the companion delete or alias update. If the visitor delete does not succeed, the engine re-queries by `SubjectKey`: when the row is already gone, a concurrent merge won and the call succeeds without re-adding exposures; if the row still exists, the transaction rolls back (skipping exposure transfer), logs the error, and `Assign` fails open by still serving the existing sticky principal assignment rather than throwing.
- **Multi-visitor stickiness & cross-variant merge semantics**: When a principal assignment already records a different `PromotedFromVisitorID`, merging an additional visitor retains that visitor's row re-pointed to the principal's variant (atomically transferring same-variant exposures and zeroing the alias row's exposure fields) so subsequent anonymous lookups for every merged visitor remain sticky without creating new rows or leaking the principal's `SubjectKey`. Bulk `PromoteVisitorAssignments` counts only mutating promotions and merges (`Merged` / `KeptAlias`) in `PromotedCount`, `MergedCount`, and `AssignmentIDs`, treating idempotent already-aligned aliases and concurrently merged rows as zero-count no-ops. Across all merges, exposures and timestamps transfer only when both rows share the same `SplitTestVariantID`: when a principal already assigned to variant A merges with a visitor previously assigned (and possibly exposed) to a different variant B, variant A takes precedence and deleting or re-pointing the visitor row intentionally drops that exposure from variant B's live assignment denominator. Historical `'Split Test Expose'` records already persisted in `MJ: Engagement Events` retain the visitor's original `SplitTestVariantID`, providing an immutable audit trail for downstream analysis or contamination exclusion.
- `GenerateCarryoverToken` and `VerifyCarryoverToken` sign and verify `?mj_stg=<groupId>:<variantKey>:<sig>` tokens with HMAC-SHA256 and constant-time comparison (`timingSafeEqual`), rejecting tampered group IDs, variant keys, expirations, or signatures. Configure the secret server-side via `MJ_SPLIT_TEST_CARRYOVER_SECRET` or `SetCarryoverTokenSecret(...)`; Core Actions always use the server-configured secret and never accept a caller-supplied secret parameter.

### 3. Bayesian & Frequentist Statistics, `IsMachineEvent` Exclusion, Bandits & Kill-Switches
- `SplitTestEngine.Instance.ComputeSnapshots(input, options)` and `GetResults(input, options)` batch independent entity loads via `RunViews` using narrow `ResultType: 'simple'` projections with explicit `Fields` and `IgnoreMaxRows: true` (across assignments, engagement events, communication logs/activities, snapshots, strata hydration, entity conditions, and visitor promotion so entity-level `UserViewMaxRows` caps never silently truncate metrics or lifecycle decisions), computing deterministic seeded Beta-Binomial `BayesianProbBeatBest`, 95% credible intervals (`CredibleIntervalLow`, `CredibleIntervalHigh`), and frequentist two-proportion z-test p-values (`FrequentistPValue`). For intentionally unexposed `IsHoldout` baseline arms, conversions are measured over all assigned holdout subjects (`AssignedCount` denominator) within `[AssignedAt, AssignedAt + AttributionWindowHours]` while always enforcing `ExposedCount = 0`, `BayesianProbBeatBest = null`, and `FrequentistPValue = null`.
- **Strict machine-event exclusion & engagement goal defaults**: `RecordExposure` skips incrementing `ExposureCount` when `IsMachineEvent = true`, and `ComputeSnapshots` filters `IsMachineEvent = 0` at both the query layer and in-memory defense-in-depth so bots and mail scanners never pollute metrics. For `Engagement Event` goals, omitting `Configuration.EventType` (whether `Configuration` is `null` or specifies narrowing properties like `Channel`, `SourceEntityID`, `SourceRecordID`, or `ValuePropertyPath`) defaults the required event type to `'Split Test Goal'`; engine lifecycle `'Split Test Expose'` events are never counted as conversions unless a goal explicitly sets `EventType: 'Split Test Expose'`.
- **Fail-closed Comms Activity attribution**: `Comms Activity` goals query narrow `ResultType: 'simple'` projections scoped to the test's `[StartedAt, now + AttributionWindowHours]` window and the test's linked communication logs (`OwnerEntityID`/`OwnerRecordID` for `MJ: Communication Runs`, `CommunicationRunID`, `VariantRunIDs` with case-insensitive variant-key matching, `CommunicationSenderID`, `CommunicationProviderID`, or `CommunicationLogIDs`). Shared SQL log pushdown applies run, sender, or log-ID filters only when configured at test level or shared across every `Comms Activity` goal (with `VariantRunIDs` covering every active variant), ensuring narrowly scoped sibling goals never exclude valid logs for run-wide goals. When neither test-level nor goal-level linkage is configured, attribution fails closed and counts only communication logs explicitly tagged with a matching `CorrelationData.SplitTestID`.
- **Bandit burn-in floors, exploration floors & holdout gating**: `Assign` honours `HoldoutPct` deterministically before bandit selection, resolves only a `GoalRole === 'Primary'` optimization target (never optimizing `Guardrail` goals and falling back to configured `TrafficWeight` when no `Primary` goal exists or before snapshots clear burn-in), loads only the single latest snapshot per active variant for the primary goal (`MaxRows: 1`, `OrderBy: 'SnapshotAt DESC'`, `ResultType: 'simple'`), uses batched per-variant `ResultType: 'count_only'` queries for live exposure counts only while snapshots remain in burn-in (skipping live counts completely once every active arm clears `MinSampleSizePerVariant`), and enforces `BanditMinWeightFloor` during both `ComputeBanditWeights` updates and online post-burn-in `SelectBanditArm` serving (mixing uniform floor exploration with Thompson Sampling / UCB). On bandit tests, persisted `SplitTestVariant.TrafficWeight` values updated by `ComputeSnapshots` are advisory/reporting targets rather than direct serving weights: post-burn-in `SelectBanditArm` evaluates the latest snapshot counts directly, drawing fresh Beta posterior samples per subject under `'Thompson Sampling'` and serving greedily (deterministic UCB1 argmax outside the exploration floor) under `'Upper Confidence Bound'` between snapshot refreshes.
- **Guardrail kill-switches, unique-argmax winner promotion & `ManualGoalMetrics` validation**: `ComputeSnapshots` validates `ManualGoalMetrics` upfront (requiring non-negative integer `ConversionsCount` and finite `ValueSum`), persists snapshots and `BreachedGuardrails` diagnostics for any status, and executes automated lifecycle mutations (guardrail auto-kill setting `Status = 'Killed'` and `KillReason`, bandit traffic-weight updates when a `Primary` goal is configured, and winner auto-promotion) strictly after reloading the split test and confirming `Status === 'Running'`, skipping mutation if an operator concurrently paused or completed the test. Both `GetResults.RecommendedWinnerVariantID` and `AutoPromoteWinner` select the unique active arm with the strictly highest `BayesianProbBeatBest >= ConfidenceThreshold` (returning no winner on an exact top tie). Guardrail evaluation enforces a minimum exposed sample floor (`goal.Configuration.Custom.MinSampleSize` or `SplitTest.MinSampleSizePerVariant`), excludes holdout arms, and optionally evaluates conservative credible-interval bounds (`goal.Configuration.Custom.UseCredibleIntervalBound: true`).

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
