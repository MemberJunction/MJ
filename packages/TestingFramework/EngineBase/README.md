# @memberjunction/testing-engine-base

Isomorphic, browser-safe metadata engine, shared type definitions, statistical estimators, and Remote Operation contracts for the MemberJunction Testing Framework. Contains **zero server or execution dependencies** so it can be imported safely in Angular UI packages, CLI tools, and server engines alike.

> **Related Docs:** [Testing Framework Root](../README.md) · [Testing Framework Guide](../../../guides/testing-framework/README.md) · [Execution Engine (`@memberjunction/testing-engine`)](../Engine/README.md) · [Angular UI (`@memberjunction/ng-testing`)](../../Angular/Generic/Testing/README.md)

---

## Architecture

```mermaid
flowchart TD
    subgraph "Metadata Entities (Cached in TestEngineBase)"
        TT["MJ: Test Types"]
        T["MJ: Tests"]
        TS["MJ: Test Suites"]
        TST["MJ: Test Suite Tests"]
        TOT["MJ: Test Run Output Types"]
        TR["MJ: Test Rubrics (deprecated)"]
    end

    subgraph "@memberjunction/testing-engine-base"
        EB["TestEngineBase (BaseEngine singleton)"]
        TYPES["Core Execution, Result & Variable Types"]
        METRICS["Trial Metrics — pass@k, pass^k, Pareto, Calibration"]
        TAPE["Run Tape v1 & Evidence Types"]
        OPS["Shared BaseRemotableOperation Contracts"]
        ARCH["Eval Architect & Promotion/Fork Types"]
        MJB["MJ Bench Manifest & Leaderboard Types"]
    end

    TT --> EB
    T --> EB
    TS --> EB
    TST --> EB
    TOT --> EB
    TR --> EB

    EB --> ENG["@memberjunction/testing-engine"]
    EB --> UI["@memberjunction/ng-testing & Testing Workbench"]
    OPS --> ENG
    OPS --> UI
    METRICS --> ENG
    METRICS --> UI
```

---

## Metadata Caching (`TestEngineBase`)

`TestEngineBase` extends `BaseEngine<TestEngineBase>` and caches read-heavy testing metadata in memory on both client and server:

- **Cached metadata entities:** `MJ: Test Types`, `MJ: Tests`, `MJ: Test Suites`, `MJ: Test Suite Tests`, `MJ: Test Run Output Types` (plus deprecated `MJ: Test Rubrics` retained for backwards compatibility — versioned rubrics live in `MJ: Rubrics` / `MJ: Rubric Versions`).
- **Transactional run entities** (`MJ: Test Runs`, `MJ: Test Suite Runs`, `MJ: Test Run Feedbacks`) are **not** held in `TestEngineBase`; query them via `RunView` or persist them through [`TestEngine`](../Engine/README.md).

### Usage

```typescript
import { TestEngineBase } from '@memberjunction/testing-engine-base';

const engine = TestEngineBase.Instance;
await engine.Config(false, contextUser);

// Lookups by ID, name, type, tag, and suite membership
const test = engine.GetTestByName('Sage - Executive Brief Synthesis');
const testType = engine.GetTestTypeByName('Agent Eval');
const suite = engine.GetTestSuiteByName('MJ Bench — Sage');

const activeTests = engine.GetActiveTests();
const activeSuites = engine.GetActiveTestSuites();
const agentTests = testType ? engine.GetTestsByType(testType.ID) : [];
const regressionTests = engine.GetTestsByTag('regression');
const orderedSuiteTests = suite ? engine.GetTestsForSuite(suite.ID) : [];
```

### `TestEngineBase` API Summary

| Member | Return Type | Description |
|---|---|---|
| `Config(forceRefresh?, contextUser?, provider?)` | `Promise<void>` | Loads and caches testing metadata for the active `IMetadataProvider`. |
| `TestTypes` / `Tests` / `TestSuites` / `TestSuiteTests` / `TestOutputTypes` | Entity arrays | Direct access to cached metadata collections (`TestRubrics` is deprecated). |
| `GetTestTypeByID(id)` / `GetTestTypeByName(name)` | `MJTestTypeEntity \| undefined` | Case-insensitive name or UUID lookup for `MJ: Test Types`. |
| `GetTestByID(id)` / `GetTestByName(name)` | `MJTestEntity \| undefined` | Lookup for `MJ: Tests`. |
| `GetTestSuiteByID(id)` / `GetTestSuiteByName(name)` | `MJTestSuiteEntity \| undefined` | Lookup for `MJ: Test Suites`. |
| `GetTestsByType(typeId)` / `GetTestsByTag(tag)` | `MJTestEntity[]` | Filter cached tests by type ID or tag string. |
| `GetTestsForSuite(suiteId)` | `MJTestEntity[]` | Returns suite member tests ordered by `Sequence`. |
| `GetActiveTests()` / `GetActiveTestSuites()` | Entity arrays | Returns records whose `Status === 'Active'`. |

---

## Pure Statistical & Evaluation Helpers (`trial-metrics.types.ts`)

Shared deterministic math used identically by server engines, CLI reporters, and Angular Workbench widgets:

| Export | Purpose |
|---|---|
| `DeriveTrialSeed(baseSeed, trialIndex)` | Deterministic SplitMix32 provenance seed derivation per trial index. |
| `ComputePassAtK(n, c, k)` | Unbiased estimator `1 - C(n - c, k) / C(n, k)` — probability at least one of `k` trials passes. |
| `ComputePassHatK(n, c, k)` | Exact reliability estimator `C(c, k) / C(n, k)` — probability all `k` trials pass. |
| `ComputeLatencyQuantile(values, quantile)` | Linear-interpolated (R type 7) latency quantiles (p50, p95, p99). |
| `ProjectParallelParentCost(runs)` | Prevents double-counting when `IsParallelParent: true` rollups coexist with child trial runs. |
| `ComputeTrialSummaryStats(...)` | Aggregates trial outcomes, pass rates, latency quantiles, and costs. |
| `ComputeParetoFrontier(candidates, options?)` | Multi-layer dominance ranking maximizing accuracy/score and minimizing cost (and optional latency). |
| `EvaluateOracleDisagreement(...)` | Flags material score divergences between judge evaluators and human verdicts. |
| `ComputeJudgeCalibrationMetrics(pairs, options?)` | Computes Balanced Agreement, Cohen's κ, Pearson *r*, Spearman *ρ*, mean `\|Δ\|`, and confusion matrix. |

---

## Exported Modules & Contracts

| Module | Key Exports |
|---|---|
| `types.ts` | `TestRunOptions`, `SuiteRunOptions`, `TestRunResult`, `TestSuiteRunResult`, `OracleResult`, `OracleConfig`, `ScoringWeights`, `ValidationResult`, `ValidationError`, `ValidationWarning`, `RunContextDetails`, `TestProgress`, `TestLogMessage`, `TestRunOutputItem`, `SuiteFixtureContext`, `ReplayTelemetry`, `PriorAttemptSummary`, and variable cascade types (`TestTypeVariablesSchema`, `TestVariableDefinition`, `TestVariablesConfig`, `TestSuiteVariablesConfig`, `ResolvedTestVariables`, `TestRunVariables`). |
| `run-tape.types.ts` | Canonical `RunTape` v1 schema, step records, fidelity tags, and redaction summaries. |
| `inspect-evidence-operation.ts` | `TESTING_INSPECT_EVIDENCE_OPERATION_KEY` (`'Testing.InspectEvidence'`), `TestingInspectEvidenceOperation`, input/output types. |
| `promotion-and-fork.types.ts` & `promotion-and-fork-operations.ts` | `TestingPreviewPromotionOperation` (`'Testing.PreviewPromotion'`), `TestingApplyProposalOperation` (`'Testing.ApplyProposal'`), `TestingForkDecisionOperation` (`'Testing.ForkDecision'`), `TESTING_APPLY_PROPOSAL_WRITE_ENTITIES`, scope helpers. |
| `eval-architect.types.ts` | `EvalCohort`, `EvalProposal`, `EvalProposalPayload`, `BoundEvalApprovalRequest`, `EvalProposalQueueFilter`, `BuildEvalApprovalScopeKey`, `IsApprovalExpired`. |
| `mj-bench.types.ts` | Benchmark definition manifests, pillar/target structures, run artifact schemas, leaderboard snapshots, and regression comparison types. |

---

## Installation & Build

```bash
# Add to a workspace package's package.json, then install at repo root:
pnpm install

# Compile and test this package
cd packages/TestingFramework/EngineBase
pnpm run build
pnpm test
```

## Dependencies

| Package | Purpose |
|---|---|
| `@memberjunction/core` | `BaseEngine`, `BaseRemotableOperation`, `UserInfo`, `IMetadataProvider` |
| `@memberjunction/core-entities` | Generated `MJ: Test*` entity classes and JSON configuration types |
| `@memberjunction/global` | Singleton and registry utilities |
| `rxjs` | Reactive streams |
| `debug` | Diagnostic logging |

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
