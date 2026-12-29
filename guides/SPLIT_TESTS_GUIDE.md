# Split Tests Guide

> **Video walkthrough:** Watch the live 5-minute Web Studio demo — jump to **`02:17` (6-Arm Thompson Sampling Split Tests)** in the [MJ Pages Guide](./MJ_PAGES_GUIDE.md#live-video-walkthrough-504-1080p) ([direct MP4](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.mp4)).


MemberJunction Split Tests run controlled experiments across every surface MJ renders — public pages, emails, AI prompts, AI agents, checkout offers and guided tours — with one engine, one data model and one statistics pipeline. A split test assigns each subject (an anonymous visitor, a signed-in user, or any entity record) to a variant **stickily**, measures exposures and conversions from engagement events and communication activity, computes Bayesian and frequentist statistics, optionally shifts traffic with a multi-armed bandit, and automatically kills the whole test (serving control to non-holdout subjects) when a guardrail metric is breached.

This guide covers the data model, `SplitTestEngine`, stratified audience partitioning with `MJ: Lists` write-back, signed cross-channel carryover (`?mj_stg=`), the statistics and bandit modules, flicker-free server-side rendering on public pages, the four Core Actions, and a production checklist. Package-level API detail lives in the [`@memberjunction/split-tests` README](../packages/SplitTests/README.md) and the [`@memberjunction/split-tests-client` README](../packages/SplitTestsClient/README.md).

![Web Studio Split Tests view for Summit 2027 Hero CTA: Control A vs Treatment B with Bayesian win probability, cumulative conversion rate chart, posterior intervals, and guardrail status](./assets/web-studio/web-studio-split-tests.png)

*MJ Explorer **Web Studio → Split Tests** (`SplitTestsResource`) displaying live database results for `Summit 2027 Hero CTA` — Control `A` vs Treatment `B`, per-arm sample counts, Bayesian `P(B beats A)`, Beta-Binomial 95% credible intervals, cumulative conversion rate over time, and `Healthy` guardrail goals.*

![Web Studio Split Tests 6-arm Thompson Sampling experiment rendered on a 2400x1080 ultrawide display with 1:1 responsive SVG charts](./assets/web-studio-home-widgets/01-split-tests-ultrawide-2400.png)

*6-arm (`A`–`F`) Thompson Sampling experiment on a `2400×1080` ultrawide monitor — `<mj-split-test-analytics>` measures its containers via `ResizeObserver` and renders 1:1 pixel-matched SVGs so text stays crisp (`10–12px`) and all 6 arms stay legible above the fold.*

![Custom MJ: Split Tests Entity Form displaying embedded live Bayesian analytics and Variants table](./assets/web-studio-forms/02-split-test-entity-form-6-arm.png)

*The custom `MJ: Split Tests` Entity Form reusing the same `<mj-split-test-analytics>` L2 widget with container-query compact table and chart layouts.*

---

## Contents

1. [Packages](#packages)
2. [Data model](#data-model)
3. [Lifecycle](#lifecycle)
4. [`SplitTestEngine`](#splittestengine)
5. [Creating a test and partitioning an audience](#creating-a-test-and-partitioning-an-audience)
6. [Sticky assignment](#sticky-assignment)
7. [Exposure, conversions and machine-event exclusion](#exposure-conversions-and-machine-event-exclusion)
8. [Cross-channel carryover with `?mj_stg=`](#cross-channel-carryover-with-mj_stg)
9. [Statistics: Bayesian and frequentist](#statistics-bayesian-and-frequentist)
10. [Bandits, burn-in floors and guardrail kill-switches](#bandits-burn-in-floors-and-guardrail-kill-switches)
11. [Arm elimination: automatic and manual](#arm-elimination-automatic-and-manual)
12. [Flicker-free server-side rendering](#flicker-free-server-side-rendering)
13. [Surface adapters](#surface-adapters)
14. [Core Actions](#core-actions)
15. [Worked example: Summit 2027 Hero CTA](#worked-example-summit-2027-hero-cta)
16. [Production security & privacy checklist](#production-security--privacy-checklist)
17. [Related reading](#related-reading)

---

## Packages

| Package | Path | Runs on | Contents |
|---|---|---|---|
| `@memberjunction/split-tests` | [`packages/SplitTests`](../packages/SplitTests/README.md) | Server | `SplitTestEngine`, the `StratifiedPartitioner`, `StatisticsEngine`, `BanditAllocator` and `CarryoverToken` modules, `PredictiveStudioHook`, and the four Core Actions. |
| `@memberjunction/split-tests-client` | [`packages/SplitTestsClient`](../packages/SplitTestsClient/README.md) | Browser, edge, server | Zero-dependency contracts (`SplitTestSubjectRef`, `SplitTestAssignmentSummary`), carryover URL helpers (`SPLIT_TEST_CARRYOVER_QUERY_PARAM = 'mj_stg'`, `AppendCarryoverTokenToURL`, `ExtractCarryoverTokenFromURL`, `ParseCarryoverTokenParts`, `FormatCanonicalSubjectKey`), and six surface adapters. |

`StratifiedPartitioner`, `StatisticsEngine`, `BanditAllocator` and `CarryoverToken` are **modules of functions** (no classes), which keeps them unit-testable. They are deterministic for fixed inputs, with one caveat: by default the `CarryoverToken` functions read the process-wide secret (`SetCarryoverTokenSecret` / `MJ_SPLIT_TEST_CARRYOVER_SECRET`) and the wall clock. For deterministic or multi-tenant execution pass both explicitly — `Secret` and `NowMs` on `GenerateCarryoverToken` / `VerifyCarryoverToken` options, and `CarryoverSecret` plus `Now` on `SplitTestExecutionOptions`:

| Module | Key exports |
|---|---|
| `StratifiedPartitioner` | `PartitionAudienceRecords`, `PickVariantByHash`, `HashSubjectToUnitInterval`, `BuildStratumKey` |
| `StatisticsEngine` | `ComputeGoalStatistics`, `ComputeTwoProportionZTestPValue`, `SampleBetaDistribution`, `EvaluateGuardrailBreaches`, `FormatGuardrailKillReason`, `CreateSeededRandom` |
| `BanditAllocator` | `ComputeBanditWeights`, `SelectBanditArm`, `IsBanditInBurnIn`, `ComputeUcbScores` |
| `CarryoverToken` | `GenerateCarryoverToken`, `VerifyCarryoverToken`, `BuildCarryoverURL`, `VerifyCarryoverURL`, `SetCarryoverTokenSecret`, `ResolveCarryoverTokenSecret` |
| `PredictiveStudioHook` | `DeriveBetaPriorsFromPredictedScore`, `ApplyPredictiveScoreToVariant` |

Browser code must import only from `@memberjunction/split-tests-client`. Signature verification (`VerifyCarryoverToken`) is server-only because it needs the HMAC secret.

---

## Data model

```mermaid
erDiagram
    SPLIT_TEST_GROUP |o--o{ SPLIT_TEST : "SplitTestGroupID (optional)"
    SPLIT_TEST ||--|{ SPLIT_TEST_VARIANT : "SplitTestID"
    SPLIT_TEST ||--o{ SPLIT_TEST_GOAL : "SplitTestID"
    SPLIT_TEST ||--o{ SPLIT_TEST_ASSIGNMENT : "SplitTestID"
    SPLIT_TEST_VARIANT ||--o{ SPLIT_TEST_ASSIGNMENT : "SplitTestVariantID"
    SPLIT_TEST_GROUP |o--o{ SPLIT_TEST_ASSIGNMENT : "SplitTestGroupID (optional, denormalized)"
    SPLIT_TEST_VARIANT ||--o{ SPLIT_TEST_SNAPSHOT : "SplitTestVariantID"
    SPLIT_TEST_GOAL ||--o{ SPLIT_TEST_SNAPSHOT : "SplitTestGoalID"
    SPLIT_TEST_VARIANT |o--o| LIST : "TargetListID"
    SPLIT_TEST |o--o| LIST : "HoldoutListID"
    SPLIT_TEST |o--o| SPLIT_TEST_VARIANT : "WinnerVariantID"
    VISITOR |o--o{ SPLIT_TEST_ASSIGNMENT : "VisitorID (optional)"
    SPLIT_TEST_VARIANT |o--o{ ENGAGEMENT_EVENT : "SplitTestVariantID (optional)"
    PAGE }o--o| SPLIT_TEST : "SplitTestID"

    SPLIT_TEST_GROUP {
        uuid ID PK
        string Name
        string CohesionKey
        json Configuration
        string Status
    }
    SPLIT_TEST {
        uuid ID PK
        string Name
        string Slug
        string TargetKind
        string PartitionStrategy
        string AllocationMode
        decimal HoldoutPct
        int MinSampleSizePerVariant
        decimal ConfidenceThreshold
        int AttributionWindowHours
        string Status
        uuid WinnerVariantID FK
        string KillReason
    }
    SPLIT_TEST_VARIANT {
        uuid ID PK
        string VariantKey
        bool IsControl
        bool IsHoldout
        decimal TrafficWeight
        uuid TargetListID FK
        decimal PredictedScore
    }
    SPLIT_TEST_GOAL {
        uuid ID PK
        string Name
        string GoalRole
        string GoalKind
        string Direction
        decimal GuardrailKillThreshold
    }
    SPLIT_TEST_ASSIGNMENT {
        uuid ID PK
        string SubjectKind
        string SubjectKey
        string AssignmentSource
        uuid PromotedFromVisitorID FK
        int ExposureCount
    }
    SPLIT_TEST_SNAPSHOT {
        uuid ID PK
        int AssignedCount
        int ExposedCount
        int ConversionsCount
        decimal BayesianProbBeatBest
        decimal FrequentistPValue
        datetime SnapshotAt
    }
```

| Entity | Purpose and key fields |
|---|---|
| `MJ: Split Test Groups` | Ties tests on different channels together so a subject sees the same arm everywhere. `CohesionKey` is the identifier written into carryover tokens. `Configuration`: `CarryoverTokenTTLHours`, `MissingVariantFallback` (`'control' \| 'reassign' \| 'none'`). `Status`: `'Active' \| 'Archived' \| 'Completed'`. |
| `MJ: Split Tests` | One experiment. `TargetKind` (`'Page' \| 'Email' \| 'Prompt' \| 'Agent' \| 'Checkout' \| 'Tour' \| 'Custom'`), polymorphic owner (`OwnerEntityID` / `OwnerRecordID`), `AudienceSourceJSON`, `PartitionStrategy` (`'Random' \| 'Stratified' \| 'Thompson Sampling' \| 'Upper Confidence Bound'`), `StratifyByFields`, `AllocationMode` (`'Percentage' \| 'Fixed Count'`), `HoldoutPct` / `HoldoutCount` / `HoldoutListID`, `AttributionWindowHours`, `MinSampleSizePerVariant`, `ConfidenceThreshold`, `Configuration` (`BanditMinWeightFloor`, `SnapshotIntervalMinutes`, `PredictiveModelID`, `HashSalt`, `AutoPromoteWinner`, `AutoKillOnGuardrailBreach`, plus the bandit/decision keys in [Bandit and decision configuration](#bandit-and-decision-configuration)), `Status`, `WinnerVariantID`, `KillReason`, `StartedAt`, `EndedAt`. |
| `MJ: Split Test Variants` | Arms. `VariantKey` (unique per test, no `:`), `IsControl`, `IsHoldout`, `TrafficWeight`, `FixedCount`, `Configuration` (surface payload), `TargetListID` (materialized list), `PredictedScore`, `AlphaPrior` / `BetaPrior`. |
| `MJ: Split Test Goals` | What "better" means. `GoalRole` (`'Primary' \| 'Secondary' \| 'Guardrail'`), `GoalKind` (`'Engagement Event' \| 'Comms Activity' \| 'Entity Condition' \| 'Manual'`), `Direction` (`'Maximize' \| 'Minimize'`), `GuardrailKillThreshold`, `Configuration` (`EventType`, `Channel`, `SourceEntityID`, `SourceRecordID`, `CommsEventType`, `EntityName`, `EntityFilter`, `ValuePropertyPath`, `Custom`). |
| `MJ: Split Test Assignments` | One sticky row per `(SplitTestID, SubjectKey)`. `SubjectKind` (`'Visitor' \| 'User' \| 'Principal'`), `EntityID` / `RecordID` / `VisitorID`, canonical `SubjectKey`, `AssignmentSource` (`'Hash' \| 'Bandit' \| 'Audience Partition' \| 'Group Carryover'`), `PromotedFromVisitorID`, `AssignedAt`, `FirstExposedAt`, `LastExposedAt`, `ExposureCount`, denormalized `SplitTestGroupID`. |
| `MJ: Split Test Snapshots` | Point-in-time statistics per `(Variant, Goal)`: counts, `ConversionRate`, `BayesianProbBeatBest`, `FrequentistPValue`, `CredibleIntervalLow` / `CredibleIntervalHigh`, `SnapshotAt`. |
| `MJ: Lists` / `MJ: List Details` | Materialized audiences for each arm and for the holdout, written by `CreateAndPartition`. |

Related: `MJ: Engagement Events` carries `SplitTestID` and `SplitTestVariantID`, and its `EventType` includes `'Split Test Expose'` and `'Split Test Goal'` (see the [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)); `MJ: Pages` carries `SplitTestID` (see the [MJ Pages Guide](./MJ_PAGES_GUIDE.md)).

**Canonical subject keys.** `FormatCanonicalSubjectKey` produces lowercase, collation-independent keys (for example `v:<visitorId>` for visitors, `u:<usersEntityId>:<recordId>` for users). Non-UUID record keys with upper-case characters get a deterministic exact-case suffix, so case-differing primary keys never collide under a case-insensitive unique index on SQL Server and never split on PostgreSQL.

---

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Scheduled : operator schedules
    Draft --> Running : CreateAndPartition final chunk commits
    Scheduled --> Running : operator starts
    Running --> Paused : operator pauses
    Paused --> Running : operator resumes
    Running --> Killed : guardrail breach (AutoKillOnGuardrailBreach not false)
    Running --> Promoted : AutoPromoteWinner and unique winner above ConfidenceThreshold
    Running --> Completed : operator completes
    Killed --> [*]
    Promoted --> [*]
    Completed --> [*]
```

Status changes other than the automatic ones shown (activation after partitioning, guardrail kill, auto-promotion) are made by operators by updating `Status` and `WinnerVariantID`; the engine does not enforce a transition graph. Only `Running` tests create new assignments or record exposures. Every other status is handled explicitly and **fails safe**:

| Status | New subjects are served | Existing subjects are served | Holdout subjects |
|---|---|---|---|
| `Running` | Fresh assignment (persisted) | Their sticky arm | Stay in holdout |
| `Draft`, `Scheduled`, `Paused`, `Killed`, unknown | Control (not persisted) | Control | Stay in holdout |
| `Completed` | Winner if set, else control | Winner if set, else control | Stay in holdout |
| `Promoted` | Winner if set, else control | Winner if set, else control | Released to the winner only when `WinnerVariantID` is set |

When a lifecycle status overrides the stored arm, `Assign` returns `LifecycleOverridden: true` and still reports the stored arm in `PersistedVariantID` / `PersistedVariantKey`, so analysis is never rewritten.

---

## `SplitTestEngine`

`SplitTestEngine` is a `BaseSingleton` (`SplitTestEngine.Instance`). Every method takes a `SplitTestExecutionOptions`:

| Option | Purpose |
|---|---|
| `ContextUser` | **Required.** All reads and writes run as this user. |
| `Provider` | The request's `IMetadataProvider`. When omitted, entity writes use the global `Metadata.Provider`; reads use the supplied provider only if it implements `RunView`, otherwise they fall back to the global `RunView` — so per-request and multi-provider callers must pass a provider that supports both. |
| `Now` | Deterministic clock for assignment, exposure and snapshot timestamps in tests and replays. |
| `Seed` | Deterministic PRNG seed for Monte Carlo statistics and Thompson draws. |
| `CarryoverSecret` | Explicit HMAC secret for issuing and verifying carryover tokens. Prefer it over the process-wide setter in tests and multi-tenant hosts. |
| `PredictiveScorer` | Per-call Predictive Studio scorer. |

| Method | Returns | Purpose |
|---|---|---|
| `CreateAndPartition(input, options)` | `CreateAndPartitionResult` | Create test, variants, goals; optionally resolve, stratify and materialize an audience into `MJ: Lists`. |
| `Assign(input, options)` | `AssignSubjectResult` | Sticky assignment with promotion, carryover and lifecycle handling. |
| `RecordExposure(input, options)` | `RecordExposureResult` | Count a confirmed human exposure and emit `'Split Test Expose'`. |
| `PromoteVisitorAssignments(input, options)` | `PromoteVisitorResult` | Bulk-promote an anonymous visitor's assignments to a known principal. |
| `ComputeSnapshots(input, options)` | `ComputeSnapshotsResult` | Statistics, guardrails, bandit weights, auto-promotion. |
| `GetResults(input, options)` | `SplitTestResultsDTO` | Read-model rollup, optionally recomputing. Recomputes `ExpectedLoss` and goal-level `Decision` metrics from the latest snapshot counts. |
| `DropSplitTestVariant(input, options)` | `VariantLifecycleResult` | Manually remove an arm from new traffic and redistribute its weight ([details](#arm-elimination-automatic-and-manual)). |
| `RestoreSplitTestVariant(input, options)` | `VariantLifecycleResult` | Return a dropped or auto-eliminated arm to traffic at its previous weight. |
| `EvaluateWithSurfaceAdapter(adapter, context, testRef, options)` | `{ Assignment, Applied, ExposureMetadata }` | Resolve subject, assign and apply a variant through a surface adapter. |
| `RegisterPredictiveScorer(scorer)` | `void` | Default scorer for `PredictedScore` and Beta priors. |

Aggregate read paths (snapshots, results, audience and exposure counts) batch independent loads with `RunViews`, use narrow `ResultType: 'simple'` or `'count_only'` projections, and set `IgnoreMaxRows: true` so an entity's `UserViewMaxRows` cap can never silently truncate metrics or lifecycle decisions. Single-row lookups (the test by slug, an assignment by subject, a variant to update) use `ResultType: 'entity_object'` with `MaxRows: 1` because the row is then mutated and saved.

---

## Creating a test and partitioning an audience

`CreateAndPartition` validates everything up front (one control at most, one holdout at most, unique token-safe `VariantKey`s, integer counts, paired owner fields), then:

```mermaid
sequenceDiagram
    autonumber
    participant Caller
    participant Engine as SplitTestEngine
    participant Scorer as Predictive scorer
    participant Lists as AudienceResolver and ListOperations
    participant DB as Database
    Caller->>Engine: CreateAndPartition(input, options)
    Engine->>Engine: Validate input
    Engine->>Scorer: Score variants (only when PredictiveModelID is set)
    Engine->>Lists: Resolve AudienceSource (list, view or adhoc) and hydrate StratifyByFields
    Engine->>Engine: PartitionAudienceRecords (deterministic, running-deficit allocation)
    Note over Engine,DB: No transaction is open during external I/O. Transactions below are real only on providers with entity-transaction support
    Engine->>DB: Transaction 1 - test (Draft), variants, goals, variant and holdout MJ: Lists
    loop Bounded chunks
        Engine->>DB: Transaction per chunk - pre-partitioned assignments (Audience Partition)
    end
    Engine->>DB: Final chunk flips Status to requested status (default Running)
    Engine-->>Caller: SplitTestID, VariantListIDs, HoldoutListID, PartitionCounts, StrataBreakdown
```

**Stratification.** `PartitionAudienceRecords` groups records by `StratifyByFields` (only when `PartitionStrategy` is `'Stratified'`), permutes each stratum deterministically with SHA-256 keyed by `HashSalt` (default: the test's `Slug`), and allocates each record to the arm with the largest **running deficit** — a deficit carried across strata, not reset per stratum. Global proportions therefore track the configured weights closely, and each stratum receives an approximately proportional share, but there is **no hard per-stratum bound**: with small or uneven strata and three or more arms, a stratum can land more than one record away from its exact target (for example, a 40/35/25 split over strata of 1 and 18 records can yield 6/7/5 in the larger stratum against a 7.2/6.3/4.5 target). Inspect `StrataBreakdown` when per-stratum balance matters. The result is independent of input order — re-running the same partition yields the same lists.

**`MJ: Lists` write-back.** Each non-holdout arm gets a materialized list (`SplitTestVariant.TargetListID`, returned in `VariantListIDs` keyed by `VariantKey`) and the holdout gets `SplitTest.HoldoutListID`. Those lists are ordinary MJ lists: a communications send, a workflow enrollment, or an export can target "everyone in arm B" without knowing anything about split tests. Pre-partitioned members also get sticky **principal** assignment rows (`AssignmentSource: 'Audience Partition'`). A principal row does not by itself bind an anonymous browser: a recipient lands on the arm they were emailed only when the click carries identity the page can match — a signed-in principal (or a visitor promoted to that principal), or a carryover link the sender explicitly decorated (see [Cross-channel carryover](#cross-channel-carryover-with-mj_stg)). An existing sticky assignment on the page's test always wins over a carried token.

**Failure behaviour.** If any assignment chunk fails, the test is left in non-serving `Draft` with partial counts surfaced, never half-`Running`.

**Atomicity depends on the provider.** The creation transaction, each chunk transaction and the visitor-to-principal merge use `RunInEntityTransaction`, which is atomic only when the provider reports `SupportsEntityTransactions` (server database providers). On a provider without it — a browser/GraphQL client or a custom provider — the same work runs as sequential saves with no rollback, so a mid-way failure can leave partially written rows. Run `CreateAndPartition` and bulk promotion on the server.

---

## Sticky assignment

```mermaid
flowchart TD
    a["Assign(input, options)"] --> key["Normalize subject and build canonical SubjectKey"]
    key --> load["RunViews: test, variants, existing assignment, group"]
    load --> existing{"Sticky assignment exists?"}
    existing -->|yes| merge["Merge orphaned visitor row if a principal brought AnonymousVisitorID"]
    merge --> serveExisting["Serve stored arm (lifecycle override applies, token reports IgnoredSticky)"]
    existing -->|no| running{"Status = Running?"}
    running -->|no| lifecycle["Serve control or winner, nothing persisted"]
    running -->|yes| carry{"Carryover available? (verified token, or same SubjectKey in group)"}
    carry -->|yes| carried["Use carried arm (Group Carryover)"]
    carry -->|no| strategy{"Bandit strategy?"}
    strategy -->|yes| holdoutRoll["Hash holdout roll on HoldoutPct"]
    holdoutRoll -->|not holdout| bandit["SelectBanditArm (Bandit)"]
    holdoutRoll -->|holdout| holdoutArm["Holdout arm (Hash)"]
    strategy -->|no| hash["PickVariantByHash with normalized weights (Hash)"]
    carried --> persist["Persist assignment, optionally RecordExposure, mint carryover token when grouped"]
    bandit --> persist
    holdoutArm --> persist
    hash --> persist
```

- **Deterministic hashing.** Fresh `Random`/`Stratified` assignments use `PickVariantByHash(HashSalt, SubjectKey, weights)`; the same subject always hashes to the same arm for a given salt, even before the row is written.
- **Concurrency.** Two simultaneous first requests for one subject race on the unique `(SplitTestID, SubjectKey)` key; the loser re-reads and returns the winner's row with `WasExisting: true`.
- **Visitor promotion.** When an anonymous visitor signs in, call `Assign` with the principal `Subject` and `AnonymousVisitorID` (or `PromoteVisitorAssignments` in bulk). The visitor's arm is kept; the row is promoted in place (`PromotedFromVisitorID`) or merged into an existing principal row inside an entity transaction (atomic on transaction-capable providers only). Exposures transfer only when both rows share the same arm. Historic `'Split Test Expose'` events keep their original `SplitTestVariantID`, preserving an immutable audit trail.
- **`User` subjects** without an explicit `EntityID` are normalized to the `MJ: Users` entity, so every persisted row carries a paired `(EntityID, RecordID)`.

The example assigns first and records the exposure as a separate step. Do **not** pass
`RecordExposureImmediately: true` on shipped metadata: the engine would also create the `'Split Test Expose'`
row with a plain entity save, which `MJ: Engagement Events` rejects (see
[`AllowCreateAPI`](#exposure-conversions-and-machine-event-exclusion) below) — and it rejects it **after** the
assignment and its exposure count are already saved, so `Assign` throws and the caller never learns the arm it
just persisted.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    AssignSubjectResult,
    RecordExposureResult,
    SplitTestEngine,
    SplitTestExecutionOptions,
} from '@memberjunction/split-tests';
import { EngagementEventService } from '@memberjunction/server';

export interface HeroAssignment {
    Assignment: AssignSubjectResult;
    /** Null when no exposure was attempted: nothing persisted, test not Running, or a holdout arm. */
    Exposure: RecordExposureResult | null;
}

/**
 * Assigns an anonymous visitor to the Summit 2027 hero test (honouring any inbound ?mj_stg= token),
 * then records the exposure without the engine's own engagement-event save.
 */
export async function AssignHeroVariant(
    visitorId: string,
    carryoverToken: string | null,
    analyticsAllowed: boolean,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<HeroAssignment> {
    const engine = SplitTestEngine.Instance;
    const options: SplitTestExecutionOptions = { ContextUser: contextUser, Provider: provider };
    const assignment = await engine.Assign(
        {
            Slug: 'summit-2027-hero-cta',
            Subject: { SubjectKind: 'Visitor', VisitorID: visitorId },
            CarryoverToken: carryoverToken,
            RecordExposureImmediately: false,
            IsMachineEvent: false,
        },
        options,
    );
    // AssignmentID is '' when a non-Running test served control or the winner without persisting a row.
    if (!assignment.AssignmentID || assignment.SplitTestStatus !== 'Running' || assignment.IsHoldout) {
        return { Assignment: assignment, Exposure: null };
    }

    const exposure = await engine.RecordExposure(
        { AssignmentID: assignment.AssignmentID, Channel: 'Web', IsMachineEvent: false, EmitEngagementEvent: false },
        options,
    );
    if (exposure.Recorded && analyticsAllowed) {
        // The audit event goes through the ingestion pipeline, which applies consent and persists it.
        const queued = EngagementEventService.Instance.EnqueueEvent({
            EventType: 'Split Test Expose',
            Channel: 'Web',
            VisitorID: visitorId,
            SplitTestID: exposure.SplitTestID,
            SplitTestVariantID: exposure.SplitTestVariantID,
            IsMachineEvent: false,
        });
        if (!queued.Accepted) {
            LogError(`Split Test Expose event not queued: ${queued.DroppedReason ?? 'unknown reason'}`);
        }
    }
    return { Assignment: assignment, Exposure: exposure };
}
```

`ExposureCount` on the assignment row is what snapshots count as an exposure; the `'Split Test Expose'` event
is an audit trail. A dropped or consent-skipped event therefore does not remove the subject from the
denominator, while skipping `RecordExposure` would.

---

## Exposure, conversions and machine-event exclusion

**Assignment is not exposure.** A subject may be assigned (for example, partitioned into an email list) without ever seeing the variant. `RecordExposure` — or `Assign` with `RecordExposureImmediately: true` — marks the moment the subject actually saw it:

| Situation | Result |
|---|---|
| Test not `Running` | `Recorded: false`, `SkipReason: 'LifecycleNotRunning'` |
| Holdout assignment | `Recorded: false`, `SkipReason: 'Holdout'` (holdouts are never exposed) |
| `IsMachineEvent: true` | `Recorded: false`, `SkipReason: 'MachineEvent'` |
| Human exposure on a running test | `ExposureCount` incremented (after reloading the row), `FirstExposedAt` / `LastExposedAt` set, `'Split Test Expose'` engagement event written with a normal entity save (unless `EmitEngagementEvent: false`) |

**Engagement-event writes and `AllowCreateAPI`.** `MJ: Engagement Events` ships with `AllowCreateAPI: false`, so a database provider rejects an ordinary `BaseEntity.Save()` create (`CREATE not allowed for entity MJ: Engagement Events`). The engine's built-in `'Split Test Expose'` row is always written that way, so on a provider enforcing the flag the exposure count is saved and then the event write throws: `RecordExposure` throws after incrementing `ExposureCount`, and `Assign` with `RecordExposureImmediately: true` throws after saving the assignment (with its exposure), so the caller gets an error instead of the arm that was persisted. Record exposures with `Assign({ ..., RecordExposureImmediately: false })` followed by `RecordExposure({ AssignmentID, EmitEngagementEvent: false })`, and emit the `'Split Test Expose'` event (and every conversion event) through `EngagementEventService.EnqueueEvent` / `EnqueueBatch`, whose ingestion worker persists rows through a parameterized direct insert. See the [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md).

**Conversions** are counted per goal kind. The `[FirstExposedAt, FirstExposedAt + AttributionWindowHours]` window (anchored at `AssignedAt` for holdouts) applies to the event-based kinds — `Engagement Event` and `Comms Activity`. `Entity Condition` goals count matching records for eligible subjects without that window, and `Manual` goals take the supplied counts as-is.

**Subject matching.** An `Engagement Event` conversion counts only when the event can be tied to an exposed assignment — by `VisitorID` (or the visitor an assignment was promoted from) or by the principal `PrincipalEntityID` + `PrincipalRecordID`. A matching `SplitTestVariantID` alone is not enough. Conversion events must therefore be **subject-linked**: emitted by trusted server-side code that knows the visitor or principal, through the consent-checked ingestion path.

| `GoalKind` | Source | Notes |
|---|---|---|
| `Engagement Event` | `MJ: Engagement Events` | `Configuration.EventType` defaults to `'Split Test Goal'` when omitted; `'Split Test Expose'` never counts as a conversion unless named explicitly. `Channel`, `SourceEntityID`, `SourceRecordID` narrow the match; `ValuePropertyPath` extracts a numeric value (for example revenue) into `ValueSum`. |
| `Comms Activity` | Communication logs and activities | Scoped to the test's linked run, sender, provider or logs. **Fails closed:** with no linkage configured, only logs explicitly tagged with a matching `CorrelationData.SplitTestID` count. |
| `Entity Condition` | Any entity | `EntityName` + `EntityFilter`. |
| `Manual` | Supplied counts | `ComputeSnapshots({ ManualGoalMetrics })` keyed by `` `${VariantID}:${GoalID}` ``; `ConversionsCount` must be a non-negative integer and `ValueSum` finite. |

**Machine events are excluded twice**: at the query layer (`IsMachineEvent = 0`) and again in memory. Bots, link scanners and mail-security prefetchers therefore never inflate exposures or conversions. Holdout arms measure conversions over all *assigned* subjects (they are never exposed), so they act as a true "no treatment" baseline.

---

## Cross-channel carryover with `?mj_stg=`

A **split test group** keeps a person on one arm across channels — the email they received, the landing page they click through to, the checkout offer they see. Two mechanisms provide it:

1. **Database carryover.** When a subject already has an assignment in any test in the same group (matched by the denormalized `SplitTestGroupID` + `SubjectKey`), a new test in the group reuses that `VariantKey`.
2. **Signed token carryover.** When identity does not survive the hop (an email recipient arriving as an anonymous browser), the outbound link carries `?mj_stg=<groupKey>:<variantKey>:<signature>`.

```mermaid
sequenceDiagram
    autonumber
    participant Email as Email test (group summit-2027-launch)
    participant Engine as SplitTestEngine
    participant Browser
    participant Edge as Page edge (server)
    Email->>Engine: Assign(recipient) on Running grouped test
    Engine-->>Email: VariantKey B and CarryoverToken (HMAC-SHA256)
    Email->>Browser: Link decorated with ?mj_stg=summit-2027-launch:B:sig
    Browser->>Edge: GET /summit-2027?mj_stg=...
    Edge->>Engine: Assign(visitor, CarryoverToken)
    Engine->>Engine: VerifyCarryoverToken (constant-time, expiry)
    Engine->>Engine: Group matches test's group ID or CohesionKey
    Engine-->>Edge: Variant B, CarryoverTokenStatus Applied, AssignmentSource Group Carryover
    Edge-->>Browser: HTML rendered with arm B only
```

Token rules:

- **Format.** `<groupKey>:<variantKey>:<sig>`, where `groupKey` is the group's `CohesionKey` (or its ID when no key is set). With `CarryoverTokenTTLHours` set, the signature segment becomes `<expiryHex>.<hmac>`, so expiry is authenticated without changing the three-part grammar.
- **Signing.** HMAC-SHA256 over a domain-prefixed input, compared with `timingSafeEqual`. The secret comes from `SetCarryoverTokenSecret(...)` or `MJ_SPLIT_TEST_CARRYOVER_SECRET`; there is **no default secret** — without one, tokens are neither issued nor accepted.
- **Outcomes** (`CarryoverTokenStatus`): `NotProvided`, `Applied`, `GroupMismatch`, `VariantFallback`, `InvalidSignature`, `Expired`, `IgnoredLifecycle`, `IgnoredSticky`. Invalid tokens are ignored (the subject is assigned normally) unless `ThrowOnInvalidCarryoverToken: true`.
- **Missing variant.** If the carried key does not exist in the new test, the group's `MissingVariantFallback` decides: `'control'` serves control; `'reassign'` (default) and `'none'` assign fresh.
- **Stickiness wins.** A token never moves a subject who already has an assignment on the test (`IgnoredSticky`).

```typescript
import { AppendCarryoverTokenToURL, ExtractCarryoverTokenFromURL } from '@memberjunction/split-tests-client';
import { VerifyCarryoverToken } from '@memberjunction/split-tests';

// Anywhere (browser, edge, server): decorate or read links. Non-HTTP schemes, #anchors and {{placeholders}} are left untouched.
const decorated = AppendCarryoverTokenToURL('https://summit.northstar-demo.example/register', 'summit-2027-launch:B:sig');
const inbound = ExtractCarryoverTokenFromURL(decorated);

// Server only: verify before trusting a carried arm. SplitTestEngine.Assign does this for you.
if (inbound) {
    const verified = VerifyCarryoverToken(inbound);
    if (!verified.Valid) {
        // verified.ErrorCode: 'MALFORMED_TOKEN' | 'INVALID_SIGNATURE' | 'EXPIRED_TOKEN' | 'MISSING_SECRET'
    }
}
```

`ParseCarryoverTokenParts` (client package) is structural parsing only — never treat its output as trusted.

---

## Statistics: Bayesian and frequentist

`ComputeSnapshots` aggregates assignments, exposures and attributed conversions per `(Variant, Goal)` and calls `ComputeGoalStatistics` from the `StatisticsEngine` module:

| Statistic | Method |
|---|---|
| `ConversionRate` | `ConversionsCount / ExposedCount` (holdout: `/ AssignedCount`). |
| `BayesianProbBeatBest` | Beta-Binomial posterior per arm (`Beta(AlphaPrior + conversions, BetaPrior + non-conversions)`, uniform `Beta(1, 1)` when no prior), Monte Carlo with a **seeded** PRNG (10,000 draws by default) — the probability each active arm is best, honouring `Direction`. Deterministic for a given seed, so re-running a snapshot reproduces it. |
| `CredibleIntervalLow` / `CredibleIntervalHigh` | Equal-tailed credible interval at the test's `ConfidenceThreshold` (default `0.95`, so 95% unless configured otherwise). |
| `FrequentistPValue` | Two-tailed two-proportion z-test against control (`ComputeTwoProportionZTestPValue`). |
| `ExpectedLoss` | From the **same** posterior draws: `E[max(0, max_j θ_j − θ_i)]` (`Maximize`) or `E[max(0, θ_i − min_j θ_j)]` (`Minimize`) over active arms — the conversion rate you expect to give up by shipping arm *i* if it is not actually best. `0` when only one arm is active. Returned on `VariantGoalSnapshotDTO` and `VariantResultsSummary` (it is computed, not persisted — no snapshot column). |

Holdout arms always report `ExposedCount = 0` and `null` for `BayesianProbBeatBest`, `ExpectedLoss` and `FrequentistPValue`: they are a baseline, not a contender. [Eliminated arms](#arm-elimination-automatic-and-manual) are likewise excluded from posterior competition (`BayesianProbBeatBest` and `ExpectedLoss` are `null`), but every arm's draws still come from one seeded stream in variant order, so eliminating an arm never perturbs the other arms' credible intervals.

**Goal-level decision metrics.** `ComputeGoalStatisticsDetailed(variants, options)` returns `{ Variants, Decision }`, where `Decision` is a `GoalDecisionMetrics` derived from the same draws (`ComputeGoalStatistics` is unchanged and returns `Variants` only). `ComputeSnapshots` returns the primary goal's as `PrimaryDecision`; `GetResults` attaches one to every goal as `GoalResultsSummary.Decision`.

| Field | Meaning |
|---|---|
| `BestVariantID` / `RunnerUpVariantID` | Active arms with the highest and second-highest `P(best)`. |
| `ValueRemaining` | 95th percentile, across draws, of the leader's **relative** shortfall against the best arm in that draw: `(max_j θ_j − θ_best) / θ_best` (`Minimize`: `(θ_best − min_j θ_j) / θ_best`). "Even in the 95th-percentile bad case, a challenger beats the leader by at most this much." `null` until at least two active arms have exposures. A common stopping rule is `ValueRemaining < 0.01`. |
| `ProbInROPE` | Share of draws where `|θ_best − θ_runner_up| <= RopeHalfWidth` — the posterior probability the top two arms are *practically equivalent*. `null` unless `RopeHalfWidth > 0` and two arms are active. |
| `ProbInROPEVsControl` | Same, comparing the leader with the control arm. `null` when the control is the leader or inactive. |

A high `ProbInROPE` is a valid reason to stop: the arms differ by less than you care about, so ship the cheaper one.

**Winner selection.** When the test already has a `WinnerVariantID`, `GetResults().RecommendedWinnerVariantID` returns it unchanged. Otherwise — and never for a `Killed` test — it (and auto-promotion) considers the active, **non-eliminated** arms only after every one reaches `MinSampleSizePerVariant`, and applies two rules in order:

1. **Confidence rule** — the unique arm whose `BayesianProbBeatBest` is strictly highest *and* at least `ConfidenceThreshold` (default `0.95`). An exact tie at the top returns no winner.
2. **Expected-loss rule** (only when `Configuration.ExpectedLossThreshold` is set) — the unique arm with the lowest `ExpectedLoss` that is `<= ExpectedLossThreshold`, ties broken by higher `P(best)`; an exact tie on both returns no winner. This stops tests whose arms are nearly equal: `P(best)` may hover near `0.6` forever, but once the cost of being wrong is below the threshold, picking either is safe.

**Predictive priors.** When `Configuration.PredictiveModelID` is set and a scorer is registered, `CreateAndPartition` stores each arm's `PredictedScore` and derives weak `AlphaPrior` / `BetaPrior` (`DeriveBetaPriorsFromPredictedScore`, default strength of 10 pseudo-observations) so live traffic overrides the forecast quickly.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { SplitTestEngine, SplitTestResultsDTO } from '@memberjunction/split-tests';

/** Recomputes snapshots (for example from a scheduled job) and returns the results read-model. */
export async function RefreshHeroResults(contextUser: UserInfo, provider: IMetadataProvider): Promise<SplitTestResultsDTO | null> {
    const engine = SplitTestEngine.Instance;
    const options = { ContextUser: contextUser, Provider: provider };
    try {
        const snap = await engine.ComputeSnapshots({ Slug: 'summit-2027-hero-cta' }, options);
        if (snap.Killed) {
            LogError(`Summit 2027 Hero CTA was killed: ${snap.KillReason ?? 'guardrail breach'}`);
        }
        return await engine.GetResults({ Slug: 'summit-2027-hero-cta' }, options);
    } catch (error) {
        LogError(`Snapshot refresh failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
```

`SnapshotIntervalMinutes` is advisory metadata for the scheduler you use; the engine does not schedule itself. Run `ComputeSnapshots` (or the `Split Tests: Compute Snapshots` action) from a scheduled job.

---

## Bandits, burn-in floors and guardrail kill-switches

With `PartitionStrategy` set to `'Thompson Sampling'` or `'Upper Confidence Bound'`, the `BanditAllocator` module shifts traffic toward the better arm while it learns. The `PartitionStrategy` column only has those two bandit values; set `Configuration.BanditAlgorithm` to choose any of the five algorithms on a bandit-strategy test (`ResolveBanditAlgorithm(strategy, configured)` returns the override, the strategy's own algorithm, or `null` for `Random`/`Stratified`, where it is ignored).

| `BanditAlgorithm` | Online pick per subject | Persisted share (`ComputeBanditWeights`) | Tuning |
|---|---|---|---|
| `'Thompson Sampling'` | Fresh Beta posterior draw per arm, serve the best | Snapshot `P(best)` (re-simulated over survivors when any arm is eliminated) | — |
| `'Top-Two Thompson Sampling'` | Draw a Thompson leader; with probability `TopTwoBeta` serve it, otherwise re-draw (up to 200 times) until a different arm wins and serve that challenger | Share of 2,000 seeded TTTS decisions | `TopTwoBeta` in `(0, 1)`, default `0.5` |
| `'Upper Confidence Bound'` | Deterministic UCB1 argmax | Softmax of UCB1 scores | — |
| `'Epsilon-Greedy'` | With probability ε a uniformly random non-leader, else the empirical leader | Leader(s) split `1 − ε`, the others split `ε` (uniform when all tie) | `Epsilon` in `[0, 1]`, default `0.10`; `EpsilonDecay >= 0` uses `ε / sqrt(1 + decay × totalExposures)` |
| `'Softmax'` | Sample from the Boltzmann distribution over rates | `exp((r_i − r_max) / τ)` normalized (`Minimize` uses `−r`) | `SoftmaxTemperature > 0`, default `0.05` (a 5-point rate gap ≈ `e×` share ratio) |

TTTS is the algorithm to choose when the goal is *identifying* the best arm quickly rather than maximizing reward during the test: plain Thompson Sampling nearly stops sampling the runner-up once the leader looks good, while TTTS keeps measuring it.

```mermaid
flowchart TD
    req["Fresh subject on a bandit test"] --> holdout{"Hash roll below HoldoutPct?"}
    holdout -->|yes| hold["Holdout arm"]
    holdout -->|no| primary{"Primary goal configured?"}
    primary -->|no| weights["Hash by configured TrafficWeight"]
    primary -->|yes| snaps{"Latest snapshots show every active arm at MinSampleSizePerVariant?"}
    snaps -->|yes| floor{"Exploration floor draw (BanditMinWeightFloor, default 0.05)?"}
    snaps -->|"no or missing"| live{"Live exposure counts: any active arm below MinSampleSizePerVariant?"}
    live -->|yes| burnIn["Serve an under-sampled arm (burn-in)"]
    live -->|no| liveHash["Hash by TrafficWeight until a snapshot clears burn-in"]
    floor -->|yes| explore["Uniform exploration arm"]
    floor -->|no| strat{"Strategy"}
    strat -->|Thompson Sampling| ts["Fresh Beta posterior draw per subject, pick best"]
    strat -->|Upper Confidence Bound| ucb["Deterministic UCB1 argmax"]
```

- **Only the `Primary` goal is optimized.** Guardrail and secondary goals never steer traffic. Without a `Primary` goal, configured `TrafficWeight` is used.
- **Burn-in floor.** Until every active arm has `MinSampleSizePerVariant` exposures, under-sampled arms are served so no arm is starved before evidence exists. Live exposure counts are queried only when the latest snapshots are missing or have not cleared burn-in; if live counts show burn-in is already complete but no snapshot reflects it yet, new subjects are hashed by `TrafficWeight` until `ComputeSnapshots` runs.
- **Exploration floor.** `MinWeightFloor` (legacy key `BanditMinWeightFloor`, default `0.05`) guarantees each active arm a minimum share after burn-in, so a temporarily unlucky arm can recover. It applies to every algorithm, online and in persisted weights. `0` is honoured and disables the floor entirely — useful with Epsilon-Greedy or Softmax, which explore on their own.
- **Persisted weights are advisory.** `ComputeSnapshots` writes `ComputeBanditWeights` results to `SplitTestVariant.TrafficWeight` for dashboards; live serving draws from the latest snapshot counts directly.
- **Assignments stay sticky.** A bandit only changes where *new* subjects go.

### Bandit and decision configuration

All keys live in `SplitTest.Configuration` (JSON — no schema change). Each key is read from the top level, falling back to `Configuration.Custom[key]`; `ParseSplitTestBanditConfig(rawConfiguration)` returns the typed `SplitTestBanditConfig`, omitting anything missing, mistyped, non-finite or out of range (a bad value never coerces into a different one, and a legal `0` is always kept).

| Key | Range | Purpose |
|---|---|---|
| `BanditAlgorithm` | one of the five names above (exact match) | Bandit algorithm on a bandit-strategy test. |
| `MinWeightFloor` (alias `BanditMinWeightFloor`) | `[0, 1]` | Per-arm exploration floor. |
| `Epsilon` / `EpsilonDecay` | `[0, 1]` / `>= 0` | Epsilon-Greedy. |
| `SoftmaxTemperature` | `> 0` | Softmax. |
| `TopTwoBeta` | `(0, 1)` | Top-Two Thompson Sampling. |
| `AutoEliminateThreshold` | `(0, 1)` | Per-arm elimination ε — see [Arm elimination](#arm-elimination-automatic-and-manual). |
| `MinSampleSizeBeforeElimination` | `>= 0` | Exposures an arm needs before it can be auto-eliminated (default `MinSampleSizePerVariant`). |
| `ProtectControlFromElimination` | boolean | Default `true`: the control arm is never auto-eliminated. |
| `ExpectedLossThreshold` | `>= 0` | Enables the expected-loss winner rule. |
| `RopeHalfWidth` | `> 0` | Enables `ProbInROPE` / `ProbInROPEVsControl` (conversion-rate units, so `0.005` = ±0.5 points). |

```json
{
  "BanditAlgorithm": "Top-Two Thompson Sampling",
  "TopTwoBeta": 0.5,
  "MinWeightFloor": 0.02,
  "AutoEliminateThreshold": 0.01,
  "MinSampleSizeBeforeElimination": 500,
  "ExpectedLossThreshold": 0.001,
  "RopeHalfWidth": 0.005,
  "AutoPromoteWinner": true
}
```

**Guardrail kill-switch.** For each `Guardrail` goal with `GuardrailKillThreshold`, `EvaluateGuardrailBreaches` flags any non-holdout arm with enough exposures (`Configuration.Custom.MinSampleSize`, else `MinSampleSizePerVariant`) whose rate is above the threshold (`Direction: 'Minimize'`) or below it (`'Maximize'`). Set `Configuration.Custom.UseCredibleIntervalBound: true` to require the conservative credible bound to breach instead of the point estimate. Unless `AutoKillOnGuardrailBreach` is `false`, a breach on a `Running` test kills the **whole test** — `Status = 'Killed'` with a readable `KillReason`, not just the offending arm. Non-holdout subjects (new and existing) are then served control, existing holdout assignments stay in holdout, no exposures are recorded and no new winner is recommended. Lifecycle mutations (kill, weight updates, auto-promotion) re-read the test first and are skipped if an operator changed its status concurrently.

---

## Arm elimination: automatic and manual

With many arms, a clearly losing arm wastes traffic. Arms can be removed from **new** traffic two ways, both without a schema change: elimination state lives as top-level keys on `SplitTestVariant.Configuration` (`Eliminated`, `EliminatedAt`, `EliminationReason`, `EliminationProbBeatBest`, `PreviousTrafficWeight`), alongside — never replacing — `Payload`, `TemplateID`, `Custom` and the rest. Read it with `ParseVariantEliminationInfo` / `IsVariantEliminated`; write it with `BuildEliminatedVariantConfiguration` / `BuildRestoredVariantConfiguration`.

**Automatic: `P(best) < ε`.** When `AutoEliminateThreshold` is set, every `ComputeSnapshots` pass on a `Running` test — **any** `PartitionStrategy`, including `Random` and `Stratified` — calls `EvaluateEliminationCandidates`. An arm is eliminated (`EliminationReason: 'bayesian_prob_below_threshold'`) when all of these hold:

- its primary-goal `BayesianProbBeatBest` is below the threshold;
- it has at least `MinSampleSizeBeforeElimination` exposures (default `MinSampleSizePerVariant`);
- it is not the control arm, unless `ProtectControlFromElimination` is `false`;
- it is not the single best arm — and at least one active arm always survives.

The test is re-read immediately before writing, so a concurrent pause wins. Eliminated arms get `TrafficWeight = 0` and their weight is redistributed proportionally across the survivors in one entity transaction; on bandit tests, the bandit pass then reallocates the survivors under the configured algorithm. `ComputeSnapshotsResult.EliminatedVariants` lists what was removed. Elimination is checked even during burn-in, and an eliminated arm no longer counts toward burn-in, so a dead arm can never hold the rest of the test hostage — the remaining arms can still reach a winner and auto-promote.

**Manual: Drop / Restore.**

```typescript
import { UserInfo, IMetadataProvider } from '@memberjunction/core';
import { SplitTestEngine } from '@memberjunction/split-tests';

/** Stops sending new traffic to a variant the team has decided to abandon. */
export async function DropHeroVariant(splitTestId: string, variantId: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
    const result = await SplitTestEngine.Instance.DropSplitTestVariant(
        { SplitTestID: splitTestId, VariantID: variantId },
        { ContextUser: contextUser, Provider: provider },
    );
    // result.UpdatedWeights lists every TrafficWeight change, the dropped arm (now 0) included.
}
```

`DropSplitTestVariant` marks the arm `EliminationReason: 'manual'`, records its latest primary-goal `P(best)` (or `null`) and its `PreviousTrafficWeight`, and redistributes its weight across the survivors. When every active weight is 0 (uniform hash allocation), it records the arm's *effective* uniform share (`100 / activeCount`) and the survivors split 100 evenly, so a later restore never starves it. It rejects holdout arms, arms already eliminated, and the last active arm. `RestoreSplitTestVariant` accepts any eliminated arm (auto or manual) and clears only the top-level elimination keys — `Custom` is never touched. Weights follow one shared policy (`PlanRestoreWeights`, mirrored line-for-line by the Web Studio dashboard):

| Situation | Restored arm | Survivors |
|---|---|---|
| Survivors' weights sum to 0 | equal share of 100 | equal share of 100 |
| `0 < PreviousTrafficWeight < activeTotal` | exactly `PreviousTrafficWeight` (a normal drop round-trips exactly) | share the rest proportionally |
| `PreviousTrafficWeight >= activeTotal` | `[previous, ...survivors]` scaled to `activeTotal` | scaled with it (never starved to 0) |
| No usable `PreviousTrafficWeight` | `activeTotal / (survivors + 1)` | share the rest proportionally |

Every weight is allocated in whole `0.0001` units by largest remainder (`DistributeWeightBudget`): no weight is ever negative and the total is preserved exactly. Drop and Restore reload the test and every variant, validate, and save inside one entity transaction (the dashboard commits its writes through one transaction group and reverts every arm if the commit fails). Both throw a descriptive `Error` on invalid input — including a non-empty variant `Configuration` that is not a JSON object, which is never silently replaced.

**Consistency rules.** Stopping and recommendation rules compare *full-precision* expected loss (`GoalStatisticsDetailedOutput.RawExpectedLossByVariant`) against `ExpectedLossThreshold`; the rounded `ExpectedLoss` is for display only. `GetResults` recomputes `BayesianProbBeatBest`, `ExpectedLoss` and `Decision` together against the *current* arm membership, so a snapshot taken before a drop or restore never mixes in. The auto-elimination → bandit → auto-promotion pass reloads the test and variants inside one transaction, recomputes the primary-goal statistics after any elimination, and skips the pass entirely when the arm set changed concurrently — it never promotes an eliminated arm. Group carryover with `MissingVariantFallback: 'control'` only falls back to a control that still receives traffic.

**What elimination changes, and what it does not.**

| Area | Effect |
|---|---|
| New assignments | Never routed to an eliminated arm — not by hash (`Random`/`Stratified`), not by any bandit algorithm, not by cross-channel carryover (an eliminated carryover target is treated as missing, so `MissingVariantFallback` applies). If corrupted state left every arm eliminated, the non-holdout arms are used rather than failing. |
| Existing assignments | Unchanged. Assignments are sticky; subjects already on the arm keep it, and their data stays in the analysis. |
| Statistics | Snapshots are still written for the arm; it is excluded from `P(best)`, `ExpectedLoss`, decision metrics, burn-in and winner selection. |
| `GetResults` | `VariantResultsSummary.Eliminated`, `EliminationReason`, `EliminatedAt` and `EliminationProbBeatBest` are populated. |

**Web Studio.** The Split Tests dashboard adds an **Expected loss** column, *Value remaining* and *ROPE* chips on the posterior card, an *Eliminated* / *Dropped* badge on removed arms, and — while a test is `Running` or `Paused` — **Drop** and **Restore** buttons that ask for confirmation before saving. These are human-only controls: the dashboard's agent context reports expected loss and elimination state but exposes no tool that can drop or restore an arm.

![Web Studio Split Tests view for World Cheese Awards 2027 Entry Funnel 6-arm experiment showing the Expected loss column, Drop action buttons, Value remaining pill, 6-color cumulative conversion rate chart, and 6-arm posterior 95% credible intervals](./assets/web-studio-home-widgets/06-split-tests-bayesian-pruning.png)

*Live **Web Studio → Split Tests** view (`1440×1316`, side-by-side chart layout) for `World Cheese Awards 2027 — Entry Funnel (6-Path Experiment)` showing per-arm **Expected loss** (`7.62%` down to `0.02%` for leading arm `B`), human-only **Drop** controls, the **Value remaining** (`0.00%`) and `p = 0.000` pills in the posterior card header, the 6-color cumulative conversion rate trend, and all six 95% credible intervals.*

---

## Flicker-free server-side rendering

Client-side experimentation scripts flash the original content before swapping in the variant, leak every arm's markup to the browser, and let bots skew results. MJ assigns **before any HTML exists**.

On the public page edge (`PagesEdgeRouter` in `@memberjunction/server`, `packages/MJServer/src/pages/`, documented in the [MJ Pages Guide](./MJ_PAGES_GUIDE.md)), a page whose `MJ: Pages.SplitTestID` is set is rendered like this:

```mermaid
sequenceDiagram
    autonumber
    participant Browser
    participant Edge as PagesEdgeRouter
    participant Engine as SplitTestEngine
    participant Renderer as RenderPageDocument
    Browser->>Edge: GET page (cookies mj_vk and mj_stv, optional ?mj_stg=)
    Edge->>Edge: Guard, consent, bot check (LooksLikeBot)
    alt Bot
        Edge->>Edge: Control, never assigned
    else HEAD request or no visitor
        Edge->>Edge: Reuse mj_stv assignment cookie, else control
    else Human GET with visitor
        Edge->>Engine: Assign(Visitor, CarryoverToken from mj_stg, RecordExposureImmediately)
        alt Assign returns
            Engine-->>Edge: VariantKey, VariantID
            Edge->>Edge: Set mj_stv cookie (only with functional-cookie consent)
        else Assign throws
            Edge->>Edge: Reuse mj_stv assignment cookie, else control
        end
    end
    Edge->>Renderer: RenderPageDocument(spec, VariantKey, brand, nonce)
    Renderer->>Renderer: ApplyVariantOverrides before HTML generation
    Renderer-->>Edge: HTML containing only the assigned arm
    Edge-->>Browser: 200 HTML, Cache-Control private no-store, Vary Cookie Origin
```

Behaviour that matters in production:

- **Variant applied before rendering.** `ApplyVariantOverrides` (in `@memberjunction/public-pages-core`) merges `IPageSpec.VariantOverrides[variantKey]` — `ReplaceBlocks`, then `HiddenBlockIDs`, then `BlockPropOverrides`, plus `Title` / `MetaDescription` — and strips `VariantOverrides` from the spec. The browser receives one arm, with no flash and no leaked alternatives.
- **Bots always see control and are never assigned**, so crawlers neither pollute exposures nor index a random arm.
- **`HEAD` requests are read-only**: no assignment, exposure or cookie. A human `HEAD` reuses an existing `mj_stv` assignment cookie when present, otherwise control; bots always get control.
- **Engine failure is graceful**: an existing `mj_stv` cookie (`<SplitTestID>:<VariantKey>`) keeps the visitor on their arm; otherwise control is served and the error is logged. No `mj_stv` cookie is set on a failed call.
- **The default assigner fails on shipped metadata.** The edge calls `SplitTestEngine.Instance.Assign` with `RecordExposureImmediately: true` for every human `GET` with a visitor. Because `MJ: Engagement Events` ships with `AllowCreateAPI: false`, that call saves the assignment and its exposure and then throws on the `'Split Test Expose'` save ([details](#exposure-conversions-and-machine-event-exclusion)). The visitor is then served the cookie arm or control — not necessarily the persisted arm, and never with a new `mj_stv` cookie — while every later visit increments the persisted row's `ExposureCount` before throwing again, so a treatment arm accumulates exposures from visitors who were shown control. That corrupts the results. Until the edge stops requesting immediate exposure, pass `CreatePagesEdgeRouter({ SplitTestAssigner })` an `IPagesSplitTestAssigner` that calls `Assign` with `RecordExposureImmediately: false` and then records the exposure as in [the assignment example](#sticky-assignment) (`RecordExposure` with `EmitEngagementEvent: false`, plus an ingested event when analytics is allowed).
- **Consent-aware cookies.** The visitor and assignment cookies are only set when functional cookies are allowed.
- **Assignment is not analytics-gated.** On a split-tested page the edge resolves a visitor and calls `Assign` with `RecordExposureImmediately: true` even when analytics consent is denied or `DNT` / `Sec-GPC` is sent, so a visitor row and an exposed assignment can still be written. A custom `SplitTestAssigner` cannot prevent this: the visitor is resolved (and created) **before** the assigner runs, and the assigner's input carries no consent decision. Where visitor-linked processing is not permitted without consent, supply a consent-aware `VisitorResolver` that returns no visitor and no cookie for those requests — the edge then skips `Assign` and serves the `mj_stv` cookie arm or control — or leave split testing off those pages.
- **Never shared-cached.** Any page with a split test is treated as personalized: `Cache-Control: private, no-store` and `Vary: Cookie, Origin`. CDN caching of split-tested HTML would serve one visitor's arm to everyone.
- **Variant labels are best-effort, and not every event is attributable.** `Page View` and beacon events carry the page's `SplitTestID`; `SplitTestVariantID` is set only when the edge knows the served arm's variant row:
  - **Assigned by the engine** — the returned `VariantID`, for a control arm such as `A` exactly as for a treatment.
  - **Served from the `mj_stv` cookie** (no visitor, `HEAD`, or engine failure) — looked up by `VariantKey` on the page's split test; `null` when the lookup fails or the key no longer exists.
  - **Fallback control** (bots; no visitor and no cookie; engine failure without a cookie) — no `VariantKey` and `SplitTestVariantID: null`. Fallback control traffic is therefore **not** labelled as the control arm, so per-arm page metrics count only labelled rows.
  - **Beacon events** — resolved from the page's *current* split test and the beacon's stamped `VariantKey`; `null` when the beacon carries no key or was stamped under a different test, and not stored at all for bots or visitors without analytics consent.

  None of these events produce split-test conversions by themselves: the default Pages beacon stores no `VisitorID` and no principal, and `Page View` carries a `VisitorID` only when analytics consent was granted. Conversion goals need [subject-linked events](#exposure-conversions-and-machine-event-exclusion).

Example page spec fragment for the `Summit 2027 Hero CTA` treatment (control `A` has no overrides):

```json
{
  "SchemaVersion": 1,
  "Blocks": [
    { "ID": "hero", "Type": "hero", "Props": { "Headline": "Summit 2027", "CtaLabel": "Register now", "CtaHref": "/summit-2027/register" } }
  ],
  "VariantOverrides": {
    "B": {
      "BlockPropOverrides": { "hero": { "CtaLabel": "Save my seat" } }
    }
  }
}
```

Variant keys used in page specs must start with a letter or digit and contain only letters, digits, `_` and `-` (the renderer ignores anything else and renders control); `A` and `B` qualify.

---

## Surface adapters

`@memberjunction/split-tests-client` ships one adapter per surface (`ISplitTestSurfaceAdapter`), registered by `CreateDefaultSurfaceAdapterRegistry()`. Each adapter resolves a subject from the surface's context, applies the assigned variant in surface-native terms and describes the exposure. Run them through `SplitTestEngine.Instance.EvaluateWithSurfaceAdapter(adapter, context, testRef, options)`.

| Adapter | `SurfaceKind` | Applies |
|---|---|---|
| `PagesSurfaceAdapter` | `'Page'` | `PageVersionID`, block overrides; reads `?mj_stg=` from the request URL |
| `CommsSurfaceAdapter` | `'Email'` | `TemplateID`, `SubjectOverride`; decorates outbound links with `?mj_stg=`; `SuppressSend` for holdout |
| `PromptsSurfaceAdapter` | `'Prompt'` | `PromptID` and merged prompt parameters |
| `AgentsSurfaceAdapter` | `'Agent'` | `AgentID`, `ConfigurationID`, runtime options |
| `CheckoutSurfaceAdapter` | `'Checkout'` | Pricing and offer overrides (`OfferCode`); reads `?mj_stg=` |
| `GuidedToursSurfaceAdapter` | `'Tour'` | `TourID` and step overrides; suppresses tours for holdout; builds `Tour Step` / `Tour Complete` events |

---

## Core Actions

The package registers four actions (`@RegisterClass(BaseAction, ...)`) so agents, workflows and integrations can drive experiments without code. Hosts call `LoadSplitTestActions()` at server bootstrap so bundlers keep the registrations, and seed the matching `MJ: Actions` / `MJ: Action Params` metadata.

| Action name | Class | Key inputs | Outputs |
|---|---|---|---|
| `Split Tests: Create And Partition` | `CreateAndPartitionSplitTestAction` | `Name`, `Slug`, `TargetKind`, `Variants`, `Goals`, `AudienceSource`, `PartitionStrategy`, `StratifyByFields`, `AllocationMode`, `HoldoutPct`, `HoldoutCount`, `MinSampleSizePerVariant`, `ConfidenceThreshold`, `AttributionWindowHours`, `Configuration`, `SplitTestGroupID`, `OwnerEntityID`, `OwnerRecordID`, `ListCategoryID`, `Status`, `Description` | `SplitTestID`, `VariantListIDs`, `HoldoutListID`, `Result` |
| `Split Tests: Assign Subject` | `AssignSplitTestSubjectAction` | `SplitTestID` or `Slug`, `Subject` or `SubjectKind` + `EntityID` / `RecordID` / `VisitorID`, `AnonymousVisitorID`, `CarryoverToken`, `ThrowOnInvalidCarryoverToken`, `RecordExposureImmediately`, `ExposureChannel`, `IsMachineEvent` | `AssignmentID`, `VariantID`, `VariantKey`, `CarryoverToken`, `SplitTestStatus`, `LifecycleOverridden`, `Result` |
| `Split Tests: Compute Snapshots` | `ComputeSplitTestSnapshotsAction` | `SplitTestID` or `Slug`, `ManualGoalMetrics` | `Status`, `Killed`, `KillReason`, `Snapshots`, `Result` |
| `Split Tests: Get Results` | `GetSplitTestResultsAction` | `SplitTestID` or `Slug`, `RecomputeIfMissing`, `ForceRecompute` | `Status`, `WinnerVariantID`, `KillReason`, `Result` |

On shipped metadata leave `Split Tests: Assign Subject`'s `RecordExposureImmediately` at its default `false`: `true` makes the engine save the expose event with a plain entity save, which throws after the assignment is persisted.

All four accept an optional numeric `Seed`. Inputs are validated strictly — an unparseable value returns `ResultCode: 'INVALID_PARAMETER'` instead of silently falling back to a default — and the actions never accept a caller-supplied carryover secret.

---

## Worked example: Summit 2027 Hero CTA

`Northstar Labs` tests the hero call-to-action on the `Summit 2027` landing page: Control `A` ("Register now") against Treatment `B` ("Save my seat"), with registration as the primary goal and a guardrail that kills the test (reverting non-holdout traffic to control) if checkout starts collapse. A split test group links it to the launch email so recipients see the same arm on the page. All data is synthetic.

```typescript
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { MJSplitTestGroupEntity } from '@memberjunction/core-entities';
import { CreateAndPartitionResult, SplitTestEngine } from '@memberjunction/split-tests';

async function createLaunchGroup(contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null> {
    const group = await provider.GetEntityObject<MJSplitTestGroupEntity>('MJ: Split Test Groups', contextUser);
    group.NewRecord();
    group.Name = 'Summit 2027 Launch';
    group.CohesionKey = 'summit-2027-launch';
    group.Status = 'Active';
    group.ConfigurationObject = { CarryoverTokenTTLHours: 336, MissingVariantFallback: 'control' };
    if (!(await group.Save())) {
        LogError(`Group save failed: ${group.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        return null;
    }
    return group.ID;
}

/** Creates the Summit 2027 Hero CTA page test inside the launch group. */
export async function CreateSummitHeroCtaTest(
    pageId: string,
    pagesEntityId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CreateAndPartitionResult | null> {
    const groupId = await createLaunchGroup(contextUser, provider);
    if (!groupId) return null;

    try {
        return await SplitTestEngine.Instance.CreateAndPartition(
            {
                Name: 'Summit 2027 Hero CTA',
                Slug: 'summit-2027-hero-cta',
                Description: 'Does "Save my seat" lift registrations over "Register now"?',
                SplitTestGroupID: groupId,
                TargetKind: 'Page',
                OwnerEntityID: pagesEntityId,
                OwnerRecordID: pageId,
                PartitionStrategy: 'Random',
                MinSampleSizePerVariant: 200,
                ConfidenceThreshold: 0.95,
                AttributionWindowHours: 72,
                Configuration: { AutoKillOnGuardrailBreach: true, AutoPromoteWinner: false },
                Variants: [
                    { VariantKey: 'A', Name: 'Control - Register now', IsControl: true, TrafficWeight: 50 },
                    { VariantKey: 'B', Name: 'Treatment - Save my seat', TrafficWeight: 50 },
                ],
                Goals: [
                    {
                        Name: 'Registration Submitted',
                        GoalRole: 'Primary',
                        GoalKind: 'Engagement Event',
                        Direction: 'Maximize',
                        Configuration: { EventType: 'Form Submit', Channel: 'Web' },
                    },
                    {
                        Name: 'Hero CTA Click',
                        GoalRole: 'Secondary',
                        GoalKind: 'Engagement Event',
                        Direction: 'Maximize',
                        Configuration: { EventType: 'Page CTA' },
                    },
                    {
                        Name: 'Checkout Start Floor',
                        GoalRole: 'Guardrail',
                        GoalKind: 'Engagement Event',
                        Direction: 'Maximize',
                        GuardrailKillThreshold: 0.02,
                        Configuration: { EventType: 'Checkout Start', Custom: { UseCredibleIntervalBound: true } },
                    },
                ],
            },
            { ContextUser: contextUser, Provider: provider },
        );
    } catch (error) {
        LogError(`Split test creation failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
```

Then set `MJ: Pages.SplitTestID` on the `Summit 2027` page and add `VariantOverrides.B` to its published spec (see [Flicker-free server-side rendering](#flicker-free-server-side-rendering)).

Four integrations are explicit, not automatic:

- **Page exposure on shipped metadata.** Setting `MJ: Pages.SplitTestID` puts the page on the edge's default assigner, which requests immediate exposure and fails as described in [Flicker-free server-side rendering](#flicker-free-server-side-rendering). Mount the Pages router with a `SplitTestAssigner` that assigns with `RecordExposureImmediately: false` and records the exposure separately before you start the test.

- **Conversion events.** The `Form Submit`, `Page CTA` and `Checkout Start` goals count only events tied to an assigned subject. Emit them from the server-side registration and checkout handlers — which know the visitor (`mj_vk`-resolved `VisitorID`) or the signed-in principal — through `EngagementEventService`, and only when the visitor's consent allows analytics. Default Pages beacon events carry neither identity and never convert.
- **Email carryover.** The launch email test joins the same group, but the communications pipeline does not decorate links by itself. The sending code must call `SplitTestEngine.EvaluateWithSurfaceAdapter` (leave its `RecordExposureImmediately` unset — a send is not an exposure) with a `CommsSurfaceAdapter` (or `Assign` plus `AppendCarryoverTokenToURL`) and send the returned `DecoratedLinks`, honouring `SuppressSend` for holdouts. A recipient whose browser already has an assignment on the page test keeps it (`IgnoredSticky`).
- **Snapshots.** A scheduled job calls `ComputeSnapshots`; once both arms pass 200 exposures and one arm's `BayesianProbBeatBest` is at least `0.95`, `GetResults` returns it as `RecommendedWinnerVariantID` for an operator to promote.

---

## Production security & privacy checklist

- [ ] **Configure the carryover secret** (`MJ_SPLIT_TEST_CARRYOVER_SECRET` or `SetCarryoverTokenSecret` at boot) from your secret store; rotate it deliberately — rotation invalidates outstanding tokens, which then fall back to normal assignment. Never expose it to browsers, and never accept it as an action parameter.
- [ ] **Set `CarryoverTokenTTLHours`** on groups so forwarded links stop carrying an arm after the campaign window.
- [ ] **Verify tokens server-side only.** `ParseCarryoverTokenParts` is structural; trust only `VerifyCarryoverToken` (which `Assign` calls).
- [ ] **Never CDN-cache split-tested HTML.** Keep `Cache-Control: private, no-store` and `Vary: Cookie, Origin` intact through every proxy and CDN layer.
- [ ] **Honour consent.** Only set the `mj_stv` assignment cookie when functional cookies are allowed; analytics events follow the visitor's consent mode and DNT/GPC signals (see the [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)). Split-tested pages still resolve a visitor, assign and record an exposure for analytics-denied visitors — if your jurisdiction forbids that, use a consent-aware `VisitorResolver` (a custom `SplitTestAssigner` runs too late) or do not split-test those pages.
- [ ] **Keep machine traffic out.** `IsMachineEvent: true` suppresses exposure counting, but `Assign` still persists an assignment row for the subject. Detect bots, scanners and prefetchers *before* calling `Assign` and serve control without an engine call (as the Pages edge does); use `IsMachineEvent` only for traffic you could not classify up front.
- [ ] **No personal data in keys, variants or properties.** Subject keys are derived from IDs, not emails; keep `Variant.Configuration`, exposure `Properties` and `KillReason` free of names, emails and free text from visitors.
- [ ] **Pass the request's `ContextUser` and `Provider`** to every engine call; public edges should use a scoped, low-privilege public principal. Verify the principal your edge actually resolves: if `MJ_PAGES_CONTEXT_USER` is unset or matches no active user, the Pages edge falls back to the system user and then an active `Owner`, so split-test reads and writes run with that privilege.
- [ ] **Write engagement events through ingestion.** `MJ: Engagement Events` has `AllowCreateAPI: false`; use `EngagementEventService` for conversions and expose events, call `Assign` with `RecordExposureImmediately: false` and `RecordExposure` with `EmitEngagementEvent: false`, and give the Pages router a `SplitTestAssigner` that does the same — the default one requests immediate exposure.
- [ ] **Restrict write permissions** on `MJ: Split Tests`, `MJ: Split Test Variants`, `MJ: Split Test Goals` and `MJ: Split Test Groups` to experiment owners; status changes (kill, promote) should be auditable through Record Changes.
- [ ] **Keep holdouts clean.** Do not send communications to the `HoldoutListID` audience; `CommsSurfaceAdapter` sets `SuppressSend` for holdout subjects — respect it in custom senders.
- [ ] **Leave `AutoKillOnGuardrailBreach` on** for anything customer-facing, with guardrail goals on the metrics you cannot afford to regress.
- [ ] **Delete with the visitor.** Right-to-forget workflows must remove or anonymize the visitor's `MJ: Split Test Assignments` along with their engagement events.
- [ ] **Compare IDs with `UUIDsEqual`** (see [UUID Comparison](./UUID_COMPARISON_GUIDE.md)). Variant keys compare case-insensitively inside the engine, but MJ Pages looks up `VariantOverrides[variantKey]` with the exact stored `VariantKey` — keep override keys in a page spec in the same casing as the variant row.

---

## Related reading

- [`@memberjunction/split-tests` README](../packages/SplitTests/README.md) and [`@memberjunction/split-tests-client` README](../packages/SplitTestsClient/README.md)
- [MJ Pages Guide](./MJ_PAGES_GUIDE.md) — page specs, `VariantOverrides`, and the edge renderer.
- [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — where assignment sits in the public request lifecycle and how to deploy it behind CDNs.
- [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md) — visitors, consent, `IsMachineEvent`, and the events goals count.
- [Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md) — pinned brand tokens that every arm renders with.
- [Communications Guide](./COMMUNICATIONS_GUIDE.md) — sending to variant lists and attributing `Comms Activity` goals.
- [`packages/Angular/Generic/pages/README.md`](../packages/Angular/Generic/pages/README.md) — page rendering surfaces consuming `VariantOverrides`.
