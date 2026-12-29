# @memberjunction/testing-engine

Server-side execution, evaluation, replay, calibration, promotion, and benchmarking engine for the MemberJunction Testing Framework. Orchestrates pluggable `BaseTestDriver` implementations, `12` built-in `IOracle` evaluators, `TrialScheduler`, PII-scrubbed `RunTape` replay and decision forking, `EvalArchitectOrchestrator`, `MJBenchEngine`, and server Remote Operations.

> **Full Guides:** [Testing Framework Guide](../../../guides/testing-framework/README.md) · [Agent Evals & MJ Bench](../../../guides/testing-framework/agent-evals-and-mj-bench.md) · [Plugin Architecture & Custom Drivers](../../../guides/testing-framework/plugin-architecture-and-custom-drivers.md)  
> **Related Packages:** [TestingFramework Root](../README.md) · [`EngineBase`](../EngineBase/README.md) · [`CLI`](../CLI/README.md) · [`Harbor`](../Harbor/README.md) · [`Rubrics`](../../Rubrics/Engine/README.md)

---

## Architecture

```mermaid
flowchart TD
    EB["TestEngineBase (@memberjunction/testing-engine-base)"]
    TE["TestEngine (BaseSingleton)"]
    VR["VariableResolver (Run > Suite > Test > Type)"]
    TS["TrialScheduler (k trials, concurrency, TrialBudgetLedger)"]
    DRV["BaseTestDriver (@RegisterClass plugins)"]
    ORA["12 Built-in + Custom Oracles (IOracle)"]
    RUB["RubricOracle -> @memberjunction/rubrics"]
    REP["Replay: RunTapeBuilder, PIIScrubber, ReplayInterpreter, DecisionForkRunner"]
    PROM["Promotion: TestPromotionService & ValidatePromotionDraft"]
    ARCH["EvalArchitectOrchestrator, HeldOutSplitGuard, BoundApprovalStore"]
    MJB["MJBenchEngine — Indices, Pareto, Export, Leaderboards, Compare"]
    OPS["Server Remote Operations (InspectEvidence, PreviewPromotion, ApplyProposal, ForkDecision)"]

    EB --> TE
    TE --> VR
    TE --> TS
    TS --> DRV
    DRV --> ORA
    RUB --> ORA
    DRV --> REP
    REP --> PROM
    REP --> ARCH
    TE --> MJB
    OPS --> REP
    OPS --> PROM
```

---

## Built-In Test Drivers

Drivers subclass `BaseTestDriver` and register via `@RegisterClass(BaseTestDriver, '<DriverClassKey>')`, matched to `MJ: Test Types.DriverClass` at runtime:

| Driver Class | `@RegisterClass` Key | Purpose |
|---|---|---|
| `AgentEvalDriver` | `'AgentEvalDriver'` | Runs `MJ: AI Agents` (single- or multi-turn) with rich artifact/component judge evidence and `MJ: AI Agent Runs` step-trace linking. |
| `PromptEvalDriver` | `'PromptEvalDriver'` | Runs `MJ: AI Prompts` via `AIPromptRunner` or `PinnedVendorPromptRunner` (`envelope` or `native` tool-calling modes). |
| `DecisionEvalDriver` | `'DecisionEvalDriver'` | Evaluates typed decision models (`conversation-routing` and `agent-discovery` corpora) via `PinnedDecisionRunner`. |
| `RubricCalibrationTestDriver` | `'RubricCalibrationTestDriver'` | Benchmarks an AI rubric evaluator against submitted human gold-set `MJ: Rubric Evaluations` via quadratic-weighted Cohen's κ. |
| `RecordedReplayDriver` | `'RecordedReplayDriver'` | `$0` deterministic replay of verified `RunTape` artifacts with zero live LLM calls or side-effecting tool execution. |
| `HarborTaskDriver` | `'HarborTaskDriver'` | Contract C/S-2 air-gapped, pinned-OCI-digest sandbox execution over `SubstrateSandboxProvider` (`@memberjunction/ai-agent-harness`) with a clean separate verifier container. |

> **Additional first-party drivers in sibling packages:**
> - `ComputerUseTestDriver` (`@memberjunction/computer-use-engine`) — headless Chromium browser E2E testing with replay scripts.
> - [`IntegrationTestDriver`](../testing-integration/README.md) (`@memberjunction/testing-integration`) — headless real-provider integration check bundles.

---

## Built-In Oracles (`IOracle`)

Oracles are **not** `@RegisterClass` plugins. Built-in oracles register inside `TestEngine.registerBuiltInOracles()`, and custom oracles register via `TestEngine.Instance.RegisterOracle(oracle)` or the CLI `--oracles-module` flag:

| Oracle Class | `type` Key | Category | Summary |
|---|---|---|---|
| `ExactMatchOracle` | `'exact-match'` | Deterministic | Exact, contains, regex, deep, or partial output comparison. |
| `SchemaValidatorOracle` | `'schema-validate'` | Deterministic | JSON schema validation against `expectedOutput.responseSchema`. |
| `SQLValidatorOracle` | `'sql-validate'` | Deterministic | Runs parameterized validation SQL from `expectedOutput.sqlValidations`. |
| `TraceValidatorOracle` | `'trace-no-errors'` | Trace | Verifies agent run status and `MJ: AI Agent Run Steps` (required/max steps, warnings). |
| `TraceSubAgentValidatorOracle` | `'trace-validate-sub-agents'` | Trace | Walks Sub-Agent `TargetLogID` links (`MAX_DEPTH = 6`) for required/forbidden agents and `minIterations`. |
| `AgentDecisionOracle` | `'agent-decision-match'` | Decision | Compares prompt-eval envelope or native tool calls against `DecisionExpectation`. |
| `ResponseWellFormedOracle` | `'response-well-formed'` | Decision | Verifies prompt-eval output is structurally usable without judging decision correctness. |
| `DecisionLabelMatchOracle` | `'decision-label-match'` | Decision | Compares a typed decision `Likelihood` probability against a corpus label (`ambiguous` is advisory). |
| `DiscoveryLabelMatchOracle` | `'discovery-label-match'` | Decision | Verifies agent-discovery selection (or `none` non-injection) against labeled ground truth. |
| `LLMJudgeOracle` | `'llm-judge'` | Judge | Scores inline criteria via `RubricScoring` metadata prompts (`RUBRIC_EVALUATOR_PROMPT`, `RUBRIC_CRITERION_PROMPT`). |
| `DecisionJudgeOracle` | `'decision-judge'` | Judge | Evaluates inline criteria with a typed decision model (one `Likelihood` question per criterion). |
| `RubricOracle` | `'rubric'` | Versioned Rubric | Scores `MJ: Test Runs` against a published, pinned `MJ: Rubric Versions` record via [`@memberjunction/rubrics`](../../Rubrics/Engine/README.md). |

### Rubric Resolution Precedence

`TestEngine` resolves **one** rubric per run from the first source that specifies one:
1. Run override (`options.rubric` / `--rubric`)
2. The `rubric` oracle's own `config`
3. `MJ: Tests.RubricID`
4. `MJ: Test Suites.RubricID` (walking up `ParentID`)
5. The target agent's default `Evaluation` rubric

Published rubric versions are pinned at suite-run start so mid-suite publishes never split scoring across versions. Tests with an explicit `llm-judge` oracle keep that configuration; use `mj test promote-criteria <test>` (backed by `promote-criteria.ts`) to migrate legacy inline criteria into a Draft `MJ: Rubric`.

---

## Core Subsystems

### `TrialScheduler` (`engine/TrialScheduler.ts`)
Executes `k` independent trials per test with bounded concurrency (`DEFAULT_TRIAL_MAX_CONCURRENCY = 1`, `DEFAULT_SEQUENTIAL_TRIAL_DELAY_MS = 100`), shared USD budget enforcement (`CreateTrialBudgetLedger`, `AcquireTrialBudgetProbeSlot`), SplitMix32 trial seeds, and aggregated `pass@k` / `pass^k` statistics.

### Run Tape, `PIIScrubber` & `DecisionForkRunner` (`replay/`)
- `BuildAgentRunTape`, `BuildPromptRunTape`, `LoadAndBuildRunTape` — extract canonical v1 `RunTape` artifacts with `ComputeStepDigest` / `ComputeTapeDigest` SHA-256 digests invariant under display truncation.
- `PIIScrubber` (`DEFAULT_REDACTION_PROFILE_ID = 'mj-pii-strict-v2'`) — strips secrets, tokens, and PII; `VerifyRunTapeClean` validates redaction before replay or promotion.
- `ReplayInterpreter` — executes deterministic offline replays at `$0`.
- `DecisionForkRunner` — branches a `RunTape` at a chosen step with overridden `modelId`, `promptId`, `policyId`, or `skillIds` while fail-closed blocking mutating suffix actions (`DetectMutatingActionStep`), verified via `ReconstructAndVerifyForkedTape`.

### Test Promotion (`promotion/`)
`TestPromotionService` and `ValidatePromotionDraft` convert verified `RunTape` runs into deduplicated, re-scrubbed `MJ: Tests` records (`ComputePromotionIdempotencyKey`, `DeriveDeterministicPromotionTestId`) with strict schema and cohort validation.

### Eval Architect (`eval-architect/`)
- `EvalArchitectOrchestrator` — synthesizes `Pending` proposal drafts from failing runs, oracle disagreements, canary losses, and verified `.mjdiag` bundles (`AdaptMjdiagArchive` / `AdaptMjdiagBundleData`).
- `HeldOutSplitGuard` (`PartitionSuiteTestsByCohort`, `ProjectVisibleTestsForEvalArchitect`, `AssertNoHeldOutAccess`, `HeldOutLeakError`) — strictly isolates `HeldOut` cohort tests so synthesized proposals can never leak held-out benchmarks.
- `IBoundApprovalStore` / `InMemoryBoundApprovalStore` — SHA-256 digest-bound (`ComputeProposalDigestSha256`), expiring (`DEFAULT_APPROVAL_TTL_MS = 7 days`) single-claim human approval lifecycle.

### `MJBenchEngine` (`mj-bench/MJBenchEngine.ts`)
Computes composite Intelligence Index, `pass^k` reliability, latency quantiles, value scores, and multi-layer Pareto frontiers (`ComputeBenchmarkIndices`, `ComputeParetoFrontier`), verifies `MJ: AI Configurations` model bindings (`VerifyBenchmarkConfigMatch`), exports canonical run JSONs (`ExportBenchmarkRun`), regenerates `mj-bench/leaderboard/{latest,history}.json` (`RegenerateLeaderboards`), and gates candidate releases (`CompareBenchmarkRuns`).

### Server Remote Operations (`operations/`)
Registered on `BaseRemotableOperation` for secure client-to-server execution from MJ Explorer:
- `TestingInspectEvidenceServerOperation` (`'Testing.InspectEvidence'`)
- `TestingPreviewPromotionServerOperation` (`'Testing.PreviewPromotion'`)
- `TestingApplyProposalServerOperation` (`'Testing.ApplyProposal'`)
- `TestingForkDecisionServerOperation` (`'Testing.ForkDecision'`)

*(Live Canary operations `Testing.CreateCanaryDraft`, `Testing.ControlCanary`, `Testing.GetCanaryReport` and `Testing.GetBenchmarkLeaderboard` are registered in `@memberjunction/server` alongside `AIExperimentInterceptor`.)*

### Utilities (`utils/`)
`VariableResolver` (`Run > Suite > Test > Type` cascade with provenance), `scoring`, `cost-calculator`, `result-formatter`, `execution-context`, and `suite-sharding` (duration-aware LPT sharding).

---

## Programmatic Usage

### Running a Test or Suite

```typescript
import { TestEngine } from '@memberjunction/testing-engine';

const engine = TestEngine.Instance;
await engine.Config(false, contextUser);

const result = await engine.RunTest(testId, contextUser, {
    verbose: true,
    variables: { AIConfiguration: 'Standard' },
    progressCallback: (p) => console.log(`${p.percentage}%: ${p.message}`),
});

const suiteResult = await engine.RunSuite(suiteId, contextUser, {
    parallel: true,
    maxParallel: 4,
    failFast: false,
    variables: { AIConfiguration: 'Fast' },
});
```

### Authoring a Custom `BaseTestDriver` & `IOracle`

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
    BaseTestDriver,
    TestEngine,
    type DriverExecutionContext,
    type DriverExecutionResult,
    type IOracle,
    type OracleConfig,
    type OracleInput,
    type OracleResult,
} from '@memberjunction/testing-engine';
import type { ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';

@RegisterClass(BaseTestDriver, 'MyCustomDriver')
export class MyCustomDriver extends BaseTestDriver {
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const input = this.parseInputDefinition<{ endpoint?: string }>(test);
        return {
            valid: Boolean(input.endpoint),
            errors: input.endpoint ? [] : [{ category: 'input', field: 'endpoint', message: 'endpoint required' }],
            warnings: [],
        };
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const start = performance.now();
        const input = this.parseInputDefinition<{ endpoint: string }>(context.test);
        const res = await fetch(input.endpoint);
        const durationMs = Math.round(performance.now() - start);
        return {
            targetType: 'HTTP',
            targetLogId: input.endpoint,
            status: res.ok ? 'Passed' : 'Failed',
            score: res.ok ? 1 : 0,
            actualOutput: { status: res.status },
            oracleResults: [{ oracleType: 'http-status', passed: res.ok, score: res.ok ? 1 : 0, message: `HTTP ${res.status}` }],
            passedChecks: res.ok ? 1 : 0,
            failedChecks: res.ok ? 0 : 1,
            totalChecks: 1,
            totalCost: 0,
            durationMs,
        };
    }
}

export class NonEmptyOracle implements IOracle {
    public readonly type = 'non-empty';
    public async evaluate(input: OracleInput, _config: OracleConfig): Promise<OracleResult> {
        const passed = input.actualOutput != null && String(input.actualOutput).trim().length > 0;
        return { oracleType: this.type, passed, score: passed ? 1 : 0, message: passed ? 'Output present' : 'Empty output' };
    }
}

TestEngine.Instance.RegisterOracle(new NonEmptyOracle());
```

See **[Plugin Architecture & Custom Drivers](../../../guides/testing-framework/plugin-architecture-and-custom-drivers.md)** for five complete worked driver and oracle examples.

---

## Build & Test

```bash
cd packages/TestingFramework/Engine
pnpm run build
pnpm test
pnpm run test:coverage
```

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
