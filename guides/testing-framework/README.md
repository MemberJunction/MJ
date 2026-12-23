# MemberJunction Testing Framework

The **MemberJunction Testing Framework** is MJ's metadata-driven, general-purpose verification and evaluation platform. It executes, grades, replays, calibrates, benchmarks, and gates everything from deterministic integration checks, API/SQL contracts, and headless browser E2E regressions to AI agents, standalone prompts, typed decision models, sandboxed Harbor tasks, and cross-configuration **MJ Bench** leaderboards — all backed by first-class MJ entities (`MJ: Test Types`, `MJ: Tests`, `MJ: Test Suites`, `MJ: Test Runs`, `MJ: Test Suite Runs`, `MJ: Rubrics`, and `MJ: Rubric Versions`).

> [!NOTE]
> The Testing Framework is **general-purpose MJ test infrastructure**, not solely an AI eval harness. AI agents and prompts are built-in drivers alongside browser automation (`ComputerUseTestDriver`), sandboxed tasks (`HarborTaskDriver`), integration suites (`IntegrationTestDriver`), deterministic replay (`RecordedReplayDriver`), and any custom `BaseTestDriver` plugin you register with `@RegisterClass`.

![Testing Workbench Overview](assets/workbench-overview.png)

## Guide Suite Navigation

| Guide | What it covers |
|---|---|
| **[Workbench & UI Tour](workbench-and-ui.md)** | Complete walkthrough of the single-level Testing App (`7` nav items: `Overview`, `Explorer`, `Runs`, `Benchmarks`, `Analytics`, `Review & Judges`, `Canaries`), feature-gated `Eval Architect` drawer, and every tab/panel of `MJ: Tests`, `MJ: Test Suites`, `MJ: Test Runs`, `MJ: Test Suite Runs`, `MJ: Rubrics`, `MJ: Rubric Versions`, and `RubricBuilder`. |
| **[Agent Evals & MJ Bench](agent-evals-and-mj-bench.md)** | Worked examples for `AgentEvalDriver`, `PromptEvalDriver`, `DecisionEvalDriver`, and `RubricCalibrationTestDriver`; `MJ: Rubrics` authoring and `RubricOracle`; `MJ: AI Configurations` matrix benchmarking; `mj-bench/` schemas; `mj test bench` CLI; and PR vs. Nightly vs. Release-Cut gating. |
| **[Computer Use & Regression Testing](computer-use-and-regression-testing.md)** | How `ComputerUseTestDriver` runs visual/browser E2E tests with element grounding and replay scripts; deep guide to `metadata-optional/regression-test/` (`192` tests across `T001`–`T193`); Docker/CI execution; and authoring custom tests for OpenApps & custom MJ apps. |
| **[Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)** | How to extend `BaseTestDriver` + `@RegisterClass` and `IOracle` with **5 complete, strongly-typed examples**: REST/GraphQL contract & latency driver, SQL/data quality & migration parity driver, Action/Workflow execution driver, Harbor sandbox driver (`HarborTaskDriver` + `SubstrateSandboxProvider`), and custom deterministic & judge oracles. |

### Package & Related Documentation

- **[Testing Framework Packages](../../packages/TestingFramework/README.md)** — Subsystem root catalog linking [`EngineBase`](../../packages/TestingFramework/EngineBase/README.md), [`Engine`](../../packages/TestingFramework/Engine/README.md), [`CLI`](../../packages/TestingFramework/CLI/README.md), [`Harbor`](../../packages/TestingFramework/Harbor/README.md), [`testing-integration`](../../packages/TestingFramework/testing-integration/README.md), and [`integration-test-suite`](../../packages/TestingFramework/integration-test-suite/README.md).
- **[Testing UI & Rubrics Packages](../../packages/Angular/Generic/Testing/README.md)** — Reusable Angular widgets ([`@memberjunction/ng-testing`](../../packages/Angular/Generic/Testing/README.md), [`@memberjunction/ng-rubrics`](../../packages/Angular/Generic/rubrics/README.md)) and rubric engines ([`@memberjunction/rubrics-base`](../../packages/Rubrics/Base/README.md), [`@memberjunction/rubrics`](../../packages/Rubrics/Engine/README.md)).
- **[Rubrics Guide](../RUBRICS_GUIDE.md)** — Authoritative deep dive into versioned rubrics, consensus, and agent rubric bindings.
- **[Integration Testing Quickstart](../INTEGRATION_TESTING_QUICKSTART.md)** — The `$0` deterministic and live-model integration test tier ([`@memberjunction/testing-integration`](../../packages/TestingFramework/testing-integration/README.md)).
- **[Angular Testing Guide](../ANGULAR_TESTING_GUIDE.md)** — Vitest unit and DOM-level testing for Angular components.
- **[Reusable Performance Benchmarking Guide](../../packages/TestingFramework/testing-integration/docs/perf-benchmarking-guide.md)** — Layer 1 SQL/RunView call budgets and Layer 2 calibrated latency gating (`mj test benchmark`).
- **[MJ Bench Store](../../mj-bench/README.md)** — Versioned benchmark manifests, JSON schemas, run artifacts, and leaderboards.
- **[MJ Explorer Regression Suite](../../metadata-optional/regression-test/README.md)** — Opt-in Computer Use browser test metadata (`T001`–`T193`).
- **[MJ Bench Metadata Pack](../../metadata-optional/mj-bench/README.md)** — Opt-in MJ Bench AI configurations, rubrics, tests, and 39 target suites (`mj sync push --dir=metadata-optional/mj-bench`).
- **[CLI Reference (`mj`)](../../packages/MJCLI/README.md)** — Full `mj test` and `mj harbor` command documentation (implemented by [`@memberjunction/testing-cli`](../../packages/TestingFramework/CLI/README.md)).

---

## End-to-End Architecture

Every layer separates **metadata caching** (UI-safe, browser-compatible) from **execution**, **evidence capture**, **offline replay**, **live production feedback**, **automated proposal synthesis**, **sandboxed external tasks**, and **release benchmarking**:

```mermaid
flowchart TD
    EB["EngineBase (@memberjunction/testing-engine-base) — UI-safe metadata cache & shared types"]
    ENG["TestEngine (@memberjunction/testing-engine) — Runner, variable cascade & persistence"]
    TS["TrialScheduler — k trials, concurrency, budgets, pass@k & pass^k"]
    DRV["Pluggable Drivers (BaseTestDriver + @RegisterClass)"]
    ORA["12 Built-in + Custom Oracles (IOracle)"]
    RUB["Rubrics (@memberjunction/rubrics) — Versioned criteria, weights & gates"]
    TAPE["Run Tape Builder & PIIScrubber (mj-pii-strict-v2) — FLS + SHA-256 digests"]
    REP["RecordedReplayDriver & DecisionForkRunner — $0 deterministic replay"]
    CAN["Live Canaries (AIExperimentInterceptor + Split Tests) — B-S2 / B-S3"]
    ARCH["EvalArchitectOrchestrator + HeldOutSplitGuard — A-S4 drafts"]
    HAR["Harbor (@memberjunction/testing-harbor) + HarborTaskDriver — C-S1 / C-S2"]
    MJB["MJBenchEngine & mj-bench/ — Intelligence Index, Pareto & leaderboards"]
    UI["Testing Workbench UI (7-item App Nav) & Entity Forms"]

    EB --> ENG
    ENG --> TS
    TS --> DRV
    DRV --> ORA
    RUB --> ORA
    DRV --> TAPE
    TAPE --> REP
    REP -->|"Zero live LLM calls"| ORA
    CAN -->|"Losing live runs"| TAPE
    TAPE --> ARCH
    CAN --> ARCH
    ORA -->|"Disagreements"| ARCH
    HAR --> DRV
    ENG --> MJB
    MJB --> UI
    ENG --> UI
    CAN --> UI
    ARCH --> UI
    TAPE --> UI
```

### Layer Responsibilities

| Layer | Package / Location | Role in the Closed-Loop Flywheel |
|---|---|---|
| **EngineBase** | [`@memberjunction/testing-engine-base`](../../packages/TestingFramework/EngineBase/README.md) | Browser-safe singleton metadata cache for test types, suites, tests, plus shared types for Run Tapes, Trial Metrics (`pass@k` / `pass^k`, Pareto, calibration), Promotion & Fork, Eval Architect, and MJ Bench. |
| **Engine** | [`@memberjunction/testing-engine`](../../packages/TestingFramework/Engine/README.md) | Server-side `TestEngine` orchestrating variable cascading (`Run > Suite > Test > Type`), driver dispatch, oracle scoring, cost/duration calculation, execution context capture, and DB persistence to `MJ: Test Runs` and `MJ: Test Suite Runs`. |
| **Rubrics** | [`@memberjunction/rubrics`](../../packages/Rubrics/Engine/README.md) / [`rubrics-base`](../../packages/Rubrics/Base/README.md) | Immutable semver-versioned scoring definitions (`MJ: Rubrics`, `MJ: Rubric Versions`, `MJ: Rubric Criteria`, `MJ: Rubric Bands`) shared by human reviewers, LLM judges, decision models, and `RubricOracle`. |
| **Oracles** | `Engine/src/oracles/` | `12` built-in `IOracle` evaluators (deterministic, SQL, schema, trace, decision, inline LLM judge, decision judge, and versioned `RubricOracle`). |
| **TrialScheduler** | `Engine/src/engine/TrialScheduler.ts` | Executes `k` independent trials with concurrency bounds, shared suite/parent USD budget ledgers, SplitMix32 provenance seeds, and exact `ComputePassAtK` / `ComputePassHatK` estimators. |
| **Run Tape & PIIScrubber** | `Engine/src/replay/` | Converts `MJ: AI Agent Runs` and `MJ: AI Prompt Runs` into canonical, FLS-projected, PII-redacted (`mj-pii-strict-v2`), SHA-256 content-addressed `RunTape` artifacts invariant under display truncation. |
| **RecordedReplayDriver** | `Engine/src/drivers/RecordedReplayDriver.ts` | Replays stored `RunTape` JSON at `$0` with zero live model calls or mutating tool execution, restricted to a strict deterministic oracle allowlist. |
| **DecisionForkRunner** | `Engine/src/replay/decision-fork-runner.ts` | Branches a `RunTape` at a chosen step with swapped `modelId`, `promptId`, `policyId`, or `skillIds` overrides while blocking mutating suffix steps fail-closed. |
| **Live Canaries** | `packages/MJServer/src/experiments/` + `operations/` | Runs production A/B canary experiments over `MJ: Split Tests` via `AIExperimentInterceptor` and Remote Operations (`Testing.CreateCanaryDraft`, `Testing.ControlCanary`, `Testing.GetCanaryReport`). |
| **Eval Architect** | `Engine/src/eval-architect/` | Synthesizes digest-bound, `Pending` proposal drafts from failing runs, verified `.mjdiag` bundles, oracle disagreements, and canary losses while blocking `HeldOut` cohort leakage (`HeldOutSplitGuard`). |
| **Harbor** | [`@memberjunction/testing-harbor`](../../packages/TestingFramework/Harbor/README.md) + `HarborTaskDriver` | Inert bundle importer/validator/exporter (Contract C/S-1) paired with an air-gapped, pinned-OCI-digest, separate-verifier execution driver over `SubstrateSandboxProvider` (Contract C/S-2). |
| **MJ Bench** | `Engine/src/mj-bench/MJBenchEngine.ts` + `mj-bench/` | Cross-configuration benchmark engine evaluating `4` pillars / `39` targets across `MJ: AI Configurations` using a fixed cross-vendor `MJ Bench Judge`, emitting versioned JSON runs and Pareto-ranked leaderboards. |
| **Workbench UI** | [`@memberjunction/ng-testing`](../../packages/Angular/Generic/Testing/README.md) + `packages/Angular/Explorer/dashboards/src/Testing/` | Unified Testing App with a single-level `7`-item App Nav, feature-gated `Eval Architect` drawer, and rich entity forms for tests, suites, runs, suite runs, and rubrics. |

---

## Closed-Loop Execution & Flywheel Sequence

The sequence below shows how a single test execution flows through drivers, oracles, evidence capture, and continuous improvement:

```mermaid
sequenceDiagram
    participant Caller as "CLI / UI / CI Caller"
    participant Engine as "TestEngine"
    participant Sched as "TrialScheduler"
    participant Driver as "BaseTestDriver"
    participant Target as "System Under Test"
    participant Oracle as "IOracle Evaluators"
    participant Tape as "RunTapeBuilder + PIIScrubber"
    participant Store as "MJ: Test Runs & Eval Queue"

    Caller->>Engine: "RunTest(testId, contextUser, options)"
    Engine->>Engine: "Resolve variables (Run > Suite > Test > Type) & pin Rubric version"
    Engine->>Sched: "Schedule k trials with budget cap & concurrency"
    loop "Each trial (0..k-1)"
        Sched->>Driver: "Execute(DriverExecutionContext)"
        Driver->>Target: "Run agent, prompt, browser, sandbox, or API"
        Target-->>Driver: "Output, trace, screenshots, cost & latency"
        Driver->>Oracle: "Evaluate(OracleInput, OracleConfig)"
        Oracle-->>Driver: "Score, passed, advisory flag & evidence"
        Driver->>Tape: "Optional: project FLS, scrub PII, compute SHA-256"
        Tape-->>Driver: "Immutable RunTape (verifiedClean)"
        Driver-->>Sched: "DriverExecutionResult"
    end
    Sched-->>Engine: "Aggregate pass@k, pass^k, p50/p95 latency & parent cost projection"
    Engine->>Store: "Persist MJ: Test Runs, output items & rubric evaluations"
    Store-->>Caller: "Result summary, diagnostics & replayable evidence"
```

---

## Built-In Test Drivers & Oracles at a Glance

### Built-In Test Drivers

| Driver Class | `@RegisterClass` Key | Package | Primary Use |
|---|---|---|---|
| `AgentEvalDriver` | `'AgentEvalDriver'` | `@memberjunction/testing-engine` | Executes `MJ: AI Agents` (single-turn or multi-turn) with artifact/component judge evidence and full step trace linking. |
| `PromptEvalDriver` | `'PromptEvalDriver'` | `@memberjunction/testing-engine` | Executes `MJ: AI Prompts` or pinned vendor/model prompt turns (`envelope` or `native` tool calling). |
| `DecisionEvalDriver` | `'DecisionEvalDriver'` | `@memberjunction/testing-engine` | Evaluates typed decision models (`conversation-routing` and `agent-discovery` corpora). |
| `RubricCalibrationTestDriver` | `'RubricCalibrationTestDriver'` | `@memberjunction/testing-engine` | Compares fresh AI rubric evaluations against submitted human gold-set evaluations via quadratic-weighted Cohen's κ. |
| `RecordedReplayDriver` | `'RecordedReplayDriver'` | `@memberjunction/testing-engine` | `$0` deterministic replay of verified `RunTape` artifacts with zero live LLM calls or side effects. |
| `HarborTaskDriver` | `'HarborTaskDriver'` | `@memberjunction/testing-engine` | Air-gapped, pinned-digest sandboxed task execution over `SubstrateSandboxProvider` with separate verifier container. |
| `ComputerUseTestDriver` | `'ComputerUseTestDriver'` | `@memberjunction/computer-use-engine` | Headless Chromium browser E2E testing with element grounding, replay script recording, and LLM-guided fallback. |
| `IntegrationTestDriver` | `'IntegrationTestDriver'` | `@memberjunction/testing-integration` | Executes headless `IntegrationCheckRegistry` bundles against a real provider stack (DB + GraphQL + instrumented cache). |

### Built-In Oracles (`TestEngine.registerBuiltInOracles()`)

Oracles are **not** `@RegisterClass` plugins — they implement `IOracle` (`readonly type: string; evaluate(input, config)`) and register on `TestEngine`'s oracle registry (built-in oracles listed below; custom oracles load via `--oracles-module` or programmatic registration):

| Oracle Class | `type` Key | Category | Summary |
|---|---|---|---|
| `ExactMatchOracle` | `'exact-match'` | Deterministic | `exact`, `contains`, `regex`, `deep`, or `partial` comparison |
| `SchemaValidatorOracle` | `'schema-validate'` | Deterministic | JSON schema validation against `expectedOutput.responseSchema` |
| `SQLValidatorOracle` | `'sql-validate'` | Deterministic | Runs parameterized validation SQL from `expectedOutput.sqlValidations` |
| `TraceValidatorOracle` | `'trace-no-errors'` | Trace | Verifies agent run status and `MJ: AI Agent Run Steps` (required/max steps, warnings) |
| `TraceSubAgentValidatorOracle` | `'trace-validate-sub-agents'` | Trace | Walks Sub-Agent `TargetLogID` links (`MAX_DEPTH = 6`) for required/forbidden agents and min iterations |
| `AgentDecisionOracle` | `'agent-decision-match'` | Decision | Compares prompt-eval envelope or native tool calls against `DecisionExpectation` |
| `ResponseWellFormedOracle` | `'response-well-formed'` | Decision | Verifies prompt-eval output is well-formed without judging correctness |
| `DecisionLabelMatchOracle` | `'decision-label-match'` | Decision | Compares a typed decision `Likelihood` probability against a corpus label and Brier score |
| `DiscoveryLabelMatchOracle` | `'discovery-label-match'` | Decision | Verifies agent-discovery selection (or `none` non-injection) against labeled ground truth |
| `LLMJudgeOracle` | `'llm-judge'` | Judge | Evaluates inline criteria using `RubricScoring` metadata prompts |
| `DecisionJudgeOracle` | `'decision-judge'` | Judge | Asks a typed decision model one `Likelihood` question per inline criterion |
| `RubricOracle` | `'rubric'` | Versioned Rubric | Evaluates `'MJ: Test Runs'` against a published, pinned `MJ: Rubric Versions` record |

*(Note: `ComputerUseTestDriver` additionally registers five browser-specific oracles resolved ahead of the global registry: `'goal-completion'`, `'url-match'`, `'step-count'`, `'no-console-errors'`, and `'dom-assert'`.)*

---

## Core Metrics Reference

| Metric | Estimator / Definition | Best Used For |
|---|---|---|
| **`pass@k`** | Unbiased estimator `1 - C(n - c, k) / C(n, k)` (`ComputePassAtK`) — probability at least one of `k` independent trials passes. | Capability measurement ("can the agent solve this at all?"). |
| **`pass^k`** | Exact estimator `C(c, k) / C(n, k)` (`ComputePassHatK`) — probability all `k` trials pass without replacement. | Reliability measurement for production workflows and **MJ Bench**. |
| **Latency p50 / p95** | Linear interpolation (R type 7) via `ComputeLatencyQuantile`. | Tail latency SLOs and Pareto 3D optimization. |
| **Parent Cost Projection** | `ProjectParallelParentCost` excludes `IsParallelParent: true` rollups when child trials exist to avoid double-counting. | Accurate USD cost attribution across parallel trial groups. |
| **Balanced Agreement / κ / r / ρ** | `ComputeJudgeCalibrationMetrics` compares judge scores vs. human verdicts (default threshold `0.5`, disagreement flag `0.25`). | Proving LLM/decision judges stay aligned with human reviewers. |
| **Pareto Frontier** | `ComputeParetoFrontier` ranks non-dominated configurations maximizing accuracy/`intelligenceIndex` and minimizing `totalCostUsd` (optionally latency). | Picking the optimal `Fast` / `Standard` / `High Power` configuration for a budget. |

---

## Quick Start CLI Commands

```bash
# List available tests, suites, and types
mj test list
mj test list --suites
mj test list --types

# Validate definitions without executing
mj test validate --all

# Run a single test or a parallel suite
mj test run --name "My Test" --var AIConfiguration="Standard" --verbose
mj test suite --name "My Suite" --parallel --max-parallel 4

# Promote inline judge criteria into a Draft MJ: Rubric
mj test promote-criteria "My Test"

# Inspect per-criterion rubric breakdown for a completed run
mj test report <runId>

# Run headless deterministic integration tests
pnpm run test:integration

# Run MJ Bench across configurations (dry-run first)
mj test bench run --configs "Fast,Standard,High Power" --k 3 --dry-run

# Validate or import a Harbor task bundle (top-level `mj harbor` command)
mj harbor validate ./path/to/task-bundle --require-pinned-image --require-air-gapped
mj harbor import ./path/to/task-bundle --json
```

Continue to **[Workbench & UI Tour](workbench-and-ui.md)** to explore every visual surface, or jump directly to **[Agent Evals & MJ Bench](agent-evals-and-mj-bench.md)**, **[Computer Use & Regression Testing](computer-use-and-regression-testing.md)**, or **[Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)**.
