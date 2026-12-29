# MemberJunction Testing Framework

The **MemberJunction Testing Framework** is MJ's general-purpose, metadata-driven verification and evaluation platform. Rather than limiting teams to isolated unit tests, it provides a single entity-backed architecture (`MJ: Test Types`, `MJ: Tests`, `MJ: Test Suites`, `MJ: Test Runs`, `MJ: Test Suite Runs`, `MJ: Test Run Feedbacks`, `MJ: Rubrics`, and `MJ: Rubric Versions`) spanning:

- **AI Agent & Prompt Evals** — single- and multi-turn `AgentEvalDriver`, `PromptEvalDriver`, and typed `DecisionEvalDriver` with rich artifact/component judge evidence and full step-trace linking.
- **Versioned Rubrics & Multi-Judge Calibration** — semver-versioned `MJ: Rubrics` scored identically across LLM judges, Decision models, human reviewers, and `RubricCalibrationTestDriver` (quadratic-weighted Cohen's κ, Pearson *r*, Spearman *ρ*).
- **Deterministic Replay & Decision Forking** — PII-scrubbed (`mj-pii-strict-v2`), FLS-projected, SHA-256 content-addressed `RunTape` artifacts replayed at `$0` via `RecordedReplayDriver` and branched safely via `DecisionForkRunner`.
- **Browser & Computer Use Regression Testing** — headless Chromium E2E testing (`ComputerUseTestDriver`) with element grounding, promoted `$0` replay scripts, and LLM-guided fallback (`T001`–`T193`).
- **Deterministic & Live Integration Testing** — headless, real-provider integration check bundles (`IntegrationTestDriver` + `IntegrationCheckRegistry`) plus two-layer SQL/latency performance benchmarking (`mj test benchmark`).
- **Live Production Canaries** — production A/B experiments over `MJ: Split Tests` (`AIExperimentInterceptor`) with Bayesian posterior telemetry, SRM alerts, and one-click loss promotion to `MJ: Tests`.
- **Harbor Sandboxed Task Interop** — inert Contract C/S-1 bundle validation/import/export (`@memberjunction/testing-harbor`) paired with air-gapped, pinned-digest execution over `SubstrateSandboxProvider` (`HarborTaskDriver`).
- **Cross-Configuration Benchmarking (`MJ Bench`)** — `MJBenchEngine` computing composite Intelligence Index, `pass^k` reliability, p50/p95 latency, cost, and Pareto frontiers across `MJ: AI Configurations`.

> **Flagship Developer Guide:** Start with the 5-part **[Testing Framework Guide](../../guides/testing-framework/README.md)**:
> 1. **[Hub & Architecture](../../guides/testing-framework/README.md)** — End-to-end architecture, driver/oracle catalogs, and metrics reference
> 2. **[Workbench & UI Tour](../../guides/testing-framework/workbench-and-ui.md)** — Single-level `7`-view Testing App (`Overview`, `Explorer`, `Runs`, `Benchmarks`, `Analytics`, `Review & Judges`, `Canaries`) and every entity form
> 3. **[Agent Evals & MJ Bench](../../guides/testing-framework/agent-evals-and-mj-bench.md)** — Worked AI eval examples, versioned rubrics, and cross-configuration leaderboards
> 4. **[Computer Use & Regression Testing](../../guides/testing-framework/computer-use-and-regression-testing.md)** — Headless Chromium replay scripts and Docker/CI execution
> 5. **[Plugin Architecture & Custom Drivers](../../guides/testing-framework/plugin-architecture-and-custom-drivers.md)** — Extending `BaseTestDriver` and `IOracle` for any API, SQL, Action, or sandbox workload

---

## Architecture

```mermaid
flowchart TD
    EB["EngineBase (@memberjunction/testing-engine-base) — Browser-safe metadata cache, types & trial metrics"]
    ENG["TestEngine (@memberjunction/testing-engine) — Variable cascade, orchestration & persistence"]
    TS["TrialScheduler — k trials, concurrency, budgets, pass@k & pass^k"]
    DRV["Pluggable Drivers (BaseTestDriver + @RegisterClass)"]
    ORA["12 Built-in + Custom Oracles (IOracle)"]
    RUB["Rubrics (@memberjunction/rubrics + @memberjunction/rubrics-base)"]
    TAPE["Run Tape Builder, PIIScrubber & DecisionForkRunner"]
    CAN["Live Canaries (MJ: Split Tests + AIExperimentInterceptor)"]
    MJB["MJBenchEngine — Intelligence Index, Pareto & leaderboards"]
    HAR["Harbor (@memberjunction/testing-harbor) — Inert bundle import/export & reward parser"]
    CLI["Testing CLI (@memberjunction/testing-cli) — mj test / mj harbor / mj rubric"]
    INT["Integration Framework (@memberjunction/testing-integration) + Private Suite (integration-test-suite)"]
    UI["Testing Workbench UI (@memberjunction/ng-testing + @memberjunction/ng-rubrics + Explorer Testing App)"]

    EB --> ENG
    ENG --> TS
    TS --> DRV
    DRV --> ORA
    RUB --> ORA
    DRV --> TAPE
    CAN --> TAPE
    ENG --> MJB
    HAR --> DRV
    INT --> DRV
    ENG --> CLI
    HAR --> CLI
    ENG --> UI
    MJB --> UI
    CAN --> UI
    TAPE --> UI
    EB --> UI
```

---

## Package Catalog

### Core Packages (`packages/TestingFramework/`)

| Package | npm | Visibility | Role |
|---|---|---|---|
| **[EngineBase](./EngineBase/README.md)** | `@memberjunction/testing-engine-base` | Published | Isomorphic, browser-safe metadata cache (`TestEngineBase`), shared execution/variable/Run Tape/Eval Architect/MJ Bench types, statistical estimators (`ComputePassAtK`, `ComputePassHatK`, `ComputeParetoFrontier`, `ComputeJudgeCalibrationMetrics`), and shared `BaseRemotableOperation` contracts. |
| **[Engine](./Engine/README.md)** | `@memberjunction/testing-engine` | Published | Server execution engine (`TestEngine`), `BaseTestDriver`, `6` built-in drivers (`AgentEvalDriver`, `PromptEvalDriver`, `DecisionEvalDriver`, `RubricCalibrationTestDriver`, `RecordedReplayDriver`, `HarborTaskDriver`), `12` built-in `IOracle` evaluators, `TrialScheduler`, Run Tape + `PIIScrubber`, `DecisionForkRunner`, `TestPromotionService`, `EvalArchitectOrchestrator`, `MJBenchEngine`, and `4` server Remote Operations. |
| **[CLI](./CLI/README.md)** | `@memberjunction/testing-cli` | Published | Command implementations behind `mj test` (`run`, `suite`, `list`, `validate`, `history`, `compare`, `report`, `promote-criteria`, `scripts`, `benchmark`, `bench`), top-level `mj harbor` (`validate`, `import`, `export`, `reward`), and `mj rubric`. |
| **[Harbor](./Harbor/README.md)** | `@memberjunction/testing-harbor` | Published | Inert Contract C/S-1 Harbor task bundle validator, importer, exporter, deterministic SHA-256 digest calculator, path/symlink/archive-bomb defense suite, safe TOML parser, and safe reward parser (zero code or container execution). |
| **[testing-integration](./testing-integration/README.md)** | `@memberjunction/testing-integration` | Published | Shippable, content-free integration testing framework: `IntegrationCheckRegistry`, `IntegrationTestDriver`, instrumented first-caller `LocalCacheManager`, dual server/client bootstraps, RLS/FLS/AI verification fixtures, and two-layer performance benchmarking (`ProviderCallProfiler` + `PerfBaselineStore`). |
| **[integration-test-suite](./integration-test-suite/README.md)** | `@memberjunction/integration-test-suite` | Private | MemberJunction's own repo-local integration check bundles (`src/checks/`), standalone verification rigs (`rigs/`), and sub-suite documentation loaded into `mj test` at runtime via `mj.config.cjs` `testing.checkModules`. |

### Companion UI & Rubrics Packages

| Package | npm | Role |
|---|---|---|
| **[ng-testing](../Angular/Generic/Testing/README.md)** | `@memberjunction/ng-testing` | Reusable Angular dialogs, widgets (`RunTapeViewer`, `ReplayDiffTimeline`, `ParetoFrontierWidget`, `JudgeCalibrationWidget`, `EvalFlywheelWidget`, `EvalProposalReview`, `AICanaryPanel`, `HarborImportPreview`, `TestResultsMatrix`, and more), and root services backing the Testing Workbench and entity forms. |
| **[Rubrics Base](../Rubrics/Base/README.md)** | `@memberjunction/rubrics-base` | Pure, UI-safe rubric scoring (`RubricScoring.Compute`) and semver diff classification (`RubricVersionDiff.Diff`) shared across server and browser. |
| **[Rubrics Engine](../Rubrics/Engine/README.md)** | `@memberjunction/rubrics` | Server rubric engine (`ProviderRubricEngine`), registered evaluators (`LLM`, `Decision`, `DecisionThenLLM`, `Agent`, `Deterministic`, `Human`), `MJ: Actions`, production sampling, and `mj rubric` CLI implementation. |
| **[ng-rubrics](../Angular/Generic/rubrics/README.md)** | `@memberjunction/ng-rubrics` | Presentational Angular rubric widgets (`mj-rubric-builder`, `mj-rubric-scoring-form`, `mj-rubric-result`, `mj-rubric-publish-dialog`, `mj-rubric-version-diff`, `mj-rubric-comparison-matrix`, `mj-rubric-version-board`). |

---

## Quickstart

### CLI Commands

```bash
# List registered test types, suites, and tests
mj test list --types
mj test list --suites
mj test validate --all

# Execute a single test or parallel test suite
mj test run --name "My Test" --var AIConfiguration="Standard" --verbose
mj test suite --name "My Suite" --parallel --max-parallel 4

# Run headless deterministic ($0) and live-model integration tests
pnpm run test:integration
MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"

# Run MJ Bench across AI configurations (dry-run first)
mj test bench run --configs "Fast,Standard,High Power" --k 3 --dry-run
mj test bench leaderboard --format table

# Run calibrated performance benchmarks
mj test benchmark --suite "Perf Benchmark Suite"

# Validate and import a Harbor task bundle (top-level `mj harbor` namespace)
mj harbor validate ./path/to/task-bundle --require-pinned-image --require-air-gapped
mj harbor import ./path/to/task-bundle --out ./mapped-test.json --json
```

### Registering a Custom `BaseTestDriver`

Any workload can plug into `TestEngine` by subclassing `BaseTestDriver` from `@memberjunction/testing-engine` and registering it with `@RegisterClass`:

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
    BaseTestDriver,
    type DriverExecutionContext,
    type DriverExecutionResult,
} from '@memberjunction/testing-engine';
import type { ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';

@RegisterClass(BaseTestDriver, 'HealthcheckDriver')
export class HealthcheckDriver extends BaseTestDriver {
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const input = this.parseInputDefinition<{ url?: string }>(test);
        const errors = input.url
            ? []
            : [{ category: 'input' as const, field: 'url', message: 'InputDefinition.url is required' }];
        return { valid: errors.length === 0, errors, warnings: [] };
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const input = this.parseInputDefinition<{ url: string }>(context.test);
        const start = performance.now();
        const res = await fetch(input.url);
        const durationMs = Math.round(performance.now() - start);
        const passed = res.ok;

        return {
            targetType: 'HTTP Endpoint',
            targetLogId: input.url,
            status: passed ? 'Passed' : 'Failed',
            score: passed ? 1 : 0,
            actualOutput: { status: res.status },
            oracleResults: [{
                oracleType: 'http-ok',
                passed,
                score: passed ? 1 : 0,
                message: `HTTP ${res.status}`,
            }],
            passedChecks: passed ? 1 : 0,
            failedChecks: passed ? 0 : 1,
            totalChecks: 1,
            totalCost: 0,
            durationMs,
        };
    }
}
```

Seed a matching `MJ: Test Types` row with `DriverClass: "HealthcheckDriver"`, push via `mj sync push`, and the new test type is immediately runnable via `TestEngine`, `mj test`, and the Testing Workbench UI.

---

## Further Reading

- **[Testing Framework Guide](../../guides/testing-framework/README.md)** (5-page developer hub)
- **[Rubrics Guide](../../guides/RUBRICS_GUIDE.md)**
- **[Integration Testing Quickstart](../../guides/INTEGRATION_TESTING_QUICKSTART.md)**
- **[Reusable Performance Benchmarking Guide](./testing-integration/docs/perf-benchmarking-guide.md)**
- **[MJ Bench Store](../../mj-bench/README.md)**
- **[MJ Explorer Regression Suite](../../metadata-optional/regression-test/README.md)**
