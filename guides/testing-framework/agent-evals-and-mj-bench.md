# Automated Agent/Prompt Evals & MJ Bench

> **Testing Framework Guide:** [Hub](README.md) · [Workbench & UI Tour](workbench-and-ui.md) · **Agent Evals & MJ Bench** · [Computer Use & Regression](computer-use-and-regression-testing.md) · [Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)  
> **Packages:** [TestingFramework](../../packages/TestingFramework/README.md) · [`@memberjunction/testing-engine`](../../packages/TestingFramework/Engine/README.md) · [`@memberjunction/testing-cli`](../../packages/TestingFramework/CLI/README.md) · [`@memberjunction/rubrics`](../../packages/Rubrics/Engine/README.md)

This guide provides worked, source-verified examples for evaluating AI agents, prompts, typed decision models, and judge calibration — plus authoring versioned **`MJ: Rubrics`** and running cross-configuration **`MJ Bench`** leaderboards across `MJ: AI Configurations`.

---

## 1. Worked Driver Examples

All four AI evaluation drivers live in `@memberjunction/testing-engine`, extend `BaseTestDriver`, and persist results into `MJ: Test Runs` and `MJ: Test Suite Runs`.

### A. `AgentEvalDriver` (`Sage`, `Research Agent`, `Chief of Staff`)

- **`@RegisterClass` key:** `'AgentEvalDriver'`
- **`targetType`:** `'AI Agent'` (links directly to `MJ: AI Agent Runs`)
- **`supportsCancellation()`:** `true`
- **Multi-turn modes (`evaluationStrategy`):** `'final-turn-only'`, `'each-turn'`, `'all-turns-aggregate'`
- **Rich judge evidence (`judgeEvidence`):** defaults to `enabled: true`, `includeArtifacts: true`, `resolveRegistryComponents: true`, `maxCharsPerItem: 40000`, `maxTotalChars: 120000`

Example `MJ: Tests` record targeting **Sage** (with multi-turn input, trace verification, and a versioned rubric oracle):

```json
{
  "Name": "Sage - Executive Brief Synthesis",
  "TypeID": "@lookup:MJ: Test Types.Name=Agent Eval",
  "Status": "Active",
  "RubricID": "@lookup:MJ: Rubrics.Name=MJ Bench - Flagship Agent Quality",
  "InputDefinition": {
    "turns": [
      {
        "userMessage": "Summarize open Q4 customer escalations and highlight the top 3 risks.",
        "executionParams": {
          "temperatureOverride": 0
        }
      },
      {
        "userMessage": "Draft a concise Slack update for leadership with owners and next dates."
      }
    ]
  },
  "ExpectedOutcomes": {
    "responsePatterns": ["Q4", "risk", "next"],
    "judgeValidationCriteria": [
      "Identifies concrete escalation themes without inventing unsupported metrics",
      "Produces a concise, executive-ready Slack update with clear owners"
    ]
  },
  "Configuration": {
    "agentId": "@lookup:MJ: AI Agents.Name=Sage",
    "evaluationStrategy": "final-turn-only",
    "maxExecutionTime": 180000,
    "judgeEvidence": {
      "enabled": true,
      "includeArtifacts": true,
      "resolveRegistryComponents": true,
      "maxCharsPerItem": 40000,
      "maxTotalChars": 120000
    },
    "oracles": [
      { "type": "trace-no-errors", "weight": 0.2, "config": { "allowWarnings": true } },
      {
        "type": "trace-validate-sub-agents",
        "weight": 0.2,
        "config": { "requiredAgents": ["Research Agent"], "minIterations": 2 }
      },
      { "type": "rubric", "weight": 0.6 }
    ],
    "scoringWeights": {
      "trace-no-errors": 0.2,
      "trace-validate-sub-agents": 0.2,
      "rubric": 0.6
    }
  }
}
```

> [!TIP]
> You can target **`Research Agent`** or **`Chief of Staff`** with the same shape — swap `agentId`, adjust `requiredAgents` / `forbiddenAgents` on `trace-validate-sub-agents` (which walks Sub-Agent `TargetLogID` links up to `MAX_DEPTH = 6`), and set `conversationContext: { conversationId, priorMessages }` when testing mid-thread continuations.

### B. `PromptEvalDriver`

- **`@RegisterClass` key:** `'PromptEvalDriver'`
- **`targetType`:** `'AI Prompt'` (links directly to `MJ: AI Prompt Runs`)
- **Pinned vendor/model support:** Uses `PinnedVendorPromptRunner` whenever `vendorId` is set; otherwise uses `AIPromptRunner`.
- **Tool-calling modes:** `toolCallingMode: 'envelope' | 'native'` (default `'envelope'`), `nativeControlFlow: 'envelope' | 'implicit'`, `nativeToolResults?: boolean`, `toolChoice?: ChatToolChoice`.

```json
{
  "Name": "Prompt - JSON Ticket Classification",
  "TypeID": "@lookup:MJ: Test Types.Name=Prompt Eval",
  "InputDefinition": {
    "payload": {
      "subject": "SSO login returns 403 after role update",
      "body": "Users moved to Finance role cannot access MJ Explorer."
    },
    "templateData": { "tenantTier": "enterprise" }
  },
  "ExpectedOutcomes": {
    "responseSchema": {
      "type": "object",
      "required": ["category", "severity"],
      "properties": {
        "category": { "type": "string", "enum": ["auth", "billing", "ui", "data"] },
        "severity": { "type": "string", "enum": ["low", "medium", "high", "critical"] }
      }
    }
  },
  "Configuration": {
    "promptId": "@lookup:MJ: AI Prompts.Name=Ticket Classifier",
    "toolCallingMode": "envelope",
    "oracles": [
      { "type": "response-well-formed", "weight": 0.2 },
      { "type": "schema-validate", "weight": 0.8, "config": { "strict": true } }
    ]
  }
}
```

### C. `DecisionEvalDriver`

- **`@RegisterClass` key:** `'DecisionEvalDriver'`
- **`targetType`:** `'AI Prompt'`
- **Two supported decision modes:**
  1. **`conversation-routing`** (default prompt `'Calibrated Decision'`, `CONVERSATION_MANAGER_NAME = 'Sage'`, `stateLayout: 'production' | 'structured'`, oracle `'decision-label-match'`).
  2. **`agent-discovery`** (optional `baseline: 'semantic-search'`, input `{ request: string }`, expected `{ label: 'agent', agentId, labelSource }` or `{ label: 'none', kind: 'chat' | 'direct' | 'workflow', labelSource }`, oracle `'discovery-label-match'`).
- **Failover policy:** Uses `PinnedDecisionRunner` when failover is disallowed (default whenever `modelId` or `vendorId` is pinned).
- **Status semantics:** Returns `status: 'Error'` (never throws) on invalid config/decision failures and `status: 'Skipped'` when there is nothing to decide.

```json
{
  "Name": "Decision - Routing Ambiguous Follow-Up",
  "InputDefinition": {
    "point": {
      "conversationId": "seed-conv-001",
      "userMessage": "Also export last quarter's invoice totals to CSV."
    }
  },
  "ExpectedOutcomes": {
    "label": "switch"
  },
  "Configuration": {
    "decision": "conversation-routing",
    "stateLayout": "production",
    "promptName": "Calibrated Decision",
    "oracles": [
      {
        "type": "decision-label-match",
        "weight": 1.0,
        "config": {
          "question": "continues",
          "positiveLabel": "continue",
          "threshold": 0.5
        }
      }
    ]
  }
}
```

*(Note: `temperature` and `seed` fields are accepted and recorded for provenance in `DecisionEvalDriver`, but are not currently forwarded to the decision model call.)*

### D. `RubricCalibrationTestDriver`

- **`@RegisterClass` key:** `'RubricCalibrationTestDriver'`
- **`targetType`:** `'Rubric'` (`targetLogId: input.rubricId`)
- **Purpose:** Measures how closely a fresh AI rubric evaluator agrees with submitted **Human** `MJ: Rubric Evaluations` on the same rubric major version and criteria. Score = quadratic-weighted Cohen's κ clamped to `0..1`.

```json
{
  "Name": "Calibration - Flagship Agent Rubric v1",
  "InputDefinition": {
    "rubricId": "@lookup:MJ: Rubrics.Name=MJ Bench - Flagship Agent Quality",
    "goldSet": {
      "subjectEntity": "MJ: Test Runs",
      "filter": "Status IN ('Passed','Failed')"
    },
    "evaluator": {
      "type": "llm"
    }
  },
  "Configuration": {}
}
```

---

## 2. Authoring Versioned `MJ: Rubrics` & Using `RubricOracle`

For the complete platform specification of rubrics, consensus, and agent bindings, see **[Rubrics Guide](../RUBRICS_GUIDE.md)**. Here is the core workflow for Testing Framework evaluations:

### Anatomy of a Rubric Version

| Element | Purpose |
|---|---|
| **Criteria & Groups** | Hierarchical scored dimensions with unique `Key`, `Name`, `Weight`, `Scale`, `Description`, `Guidance`, scale anchors, `Evidence required`, `Rationale required`, and optional `Not applicable` handling. |
| **Hard-Fail Quality Gates** | Any criterion marked as a quality gate with a `Minimum` score causes the entire evaluation to fail regardless of weighted average if it falls below that minimum. |
| **Scoring Levels / Bands** | Named thresholds (`Label`, `Min`, `Max`, `Tone`, `Sequence`) mapping numeric totals to human-readable outcomes. |
| **Semver Lifecycle (`Draft → Published`)** | Drafts are mutable; publishing freezes an immutable snapshot with `ContentHash` and `ScoringHash` and computes the semver bump (`Major` / `Minor` / `Patch`). |

### Rubric Resolution Order in Tests

When a test runs, `TestEngine` picks **one** rubric using the first source that names one:

1. Run override (`--rubric` flag or `options.rubric`)
2. The `rubric` oracle's own `config` (`rubricId` / `rubricName` / `rubricVersionId`)
3. `MJ: Tests.RubricID`
4. `MJ: Test Suites.RubricID` (walking up `ParentID`)
5. The agent's default `Evaluation` rubric

The published version is **pinned when the suite run starts**, preventing mid-suite publishes from splitting scores across two rubric versions.

> [!NOTE]
> If a test already configures an `llm-judge` oracle, `TestEngine` preserves that oracle list and does not automatically inject the agent's Evaluation rubric. Run `mj test promote-criteria <test>` to migrate legacy inline criteria into a Draft `MJ: Rubric` and set `Test.RubricID`.

### `RubricOracle` Configuration

```json
{
  "type": "rubric",
  "weight": 0.7,
  "config": {
    "rubricName": "MJ Bench - Flagship Agent Quality",
    "passThreshold": 0.75,
    "evaluator": {
      "type": "llm",
      "SubjectBudget": 24000
    }
  }
}
```

`RubricOracle` evaluates subject `'MJ: Test Runs'` with context `'MJ: Tests'` (default subject budget `24_000` chars) and passes when `outcome === 'Passed' || outcome === 'Scored'`.

### Judge Oracle Options (`LLMJudgeOracle` vs. `DecisionJudgeOracle`)

| Oracle | `type` | Mechanism | Key Config Fields |
|---|---|---|---|
| `LLMJudgeOracle` | `'llm-judge'` | Renders inline criteria through `RubricScoring` metadata prompts (`RUBRIC_EVALUATOR_PROMPT`, `RUBRIC_CRITERION_PROMPT`). | `model?`, `judgePrompt?`, `strictMode?` (`false`), `passThreshold?` (`0.7`), `timeoutMS?` (`120000`) |
| `DecisionJudgeOracle` | `'decision-judge'` | Issues one `AIDecisionRunner.ExecuteDecision()` call with one `Likelihood` question per criterion (`criterion_1`, …). | `passThreshold?` (`0.5`), `promptName?` (`'Default Decision'`), `timeoutMS?` (`120000`) |

---

## 3. `MJ: AI Configurations` Matrix Benchmarking & `MJ Bench`

**MJ Bench** tracks how MJ's agents and standalone prompts perform across `MJ: AI Configurations` and MJ releases using a **fixed, cross-vendor judge configuration** so leaderboard numbers remain comparable over time.

### Registered Configurations (`mj-bench/configs/index.json`)

| Category | Slug | Exact `MJ: AI Configurations` Name |
|---|---|---|
| **Tier** | `fast` | `Fast` |
| **Tier** | `standard` | `Standard` |
| **Tier** | `high-power` | `High Power` |
| **Provider Frontier** | `gemini-frontier` | `MJ Bench: Gemini Frontier` |
| **Provider Frontier** | `claude-frontier` | `MJ Bench: Claude Frontier` |
| **Provider Frontier** | `openai-frontier` | `MJ Bench: OpenAI Frontier` |
| **Provider Fast/Balanced** | `gemini-fast` | `MJ Bench: Gemini Fast` |
| **Provider Fast/Balanced** | `claude-balanced` | `MJ Bench: Claude Balanced` |
| **Fixed Judge** | *(judge only)* | **`MJ Bench Judge`** (`VendorPreferenceMode: "Prefer"`, Primary: `Claude Sonnet 5.5`, Fallback: `Gemini 4 Neon`) |

The opt-in benchmark pack (configs, rubrics, tests, and suites) lives in `metadata-optional/mj-bench/` — sync it into a workspace DB via `mj sync push --dir=metadata-optional/mj-bench`. Configuration records for `MJ Bench: *` and `MJ Bench Judge` live in `metadata-optional/mj-bench/ai-configurations/.bench-configurations.json`, and opt-in **Model Family** presets (`Family: Google Gemini`, `Family: Anthropic Claude`, `Family: OpenAI`) live in `metadata-optional/mj-bench/ai-configurations/.bench-model-families.json`. `VerifyBenchmarkConfigMatch` checks `MJBench.PrimaryModels` / `PreferredModelNames`, `MJBench.FallbackModels`, and separately `MJBench.DecisionModels` so silent model substitutions are flagged in the leaderboard (`configMatchVerified`) and classified as `inconclusive` (`model-substitution`).

### Model, Model-Family & Blended Benchmarking (`ConfigKind`)

Every MJ Bench run artifact and leaderboard entry records strongly typed provenance metadata:

- **`configKind`**: `single-model` (zero-boilerplate runtime pin via `--model` / `--models`), `model-family` (vendor-family preset via `--family` or `Family: *` configs), or `blended-config` (multi-vendor MJ tier configs such as `Fast`, `Standard`, `High Power`; legacy entries default cleanly to `blended-config`).
- **`vendor`** & **`modelFamily`**: normalized vendor (`Google`, `Anthropic`, `OpenAI`, `Open-Weight`, `Multi-Vendor`) and family (`Gemini`, `Claude`, `GPT`, `Llama`, `Qwen`) inferred automatically or read from `MJ: AI Configuration Params`.
- **`modelsUsed`**: exact model names observed during execution (displayed in the `Benchmarks` UI leaderboard rows and heatmap headers).

Single-model runs (`--model "Gemini 2.5 Pro"`) dynamically resolve the `MJ: AI Models` record and pin `override.modelId` at runtime across both `AgentEvalDriver` and `PromptEvalDriver` — no hand-authored prompt-model metadata rows required.

### Pillar Structure (`mj-bench/definitions/mj-bench-v1.0.json` — `4` Pillars, `39` Targets)

| Pillar | Tier | Weight | Target Count | Notes |
|---|---|---|---|---|
| `flagship-agents` | Tier 1 | `0.40` | `7` | Critical targets: `agent-sage`, `agent-research`, `agent-chief-of-staff` |
| `platform-builder-agents` | Tier 2 | `0.25` | `10` | Platform builder and authoring agents |
| `system-ops-agents` | Tier 3 | `0.10` | `9` | `8` ops agents + `1` service target (`service-eval-architect` / `EvalArchitectOrchestrator`) |
| `standalone-prompts` | Tier 2 | `0.25` | `13` | General-purpose standalone prompts |

Missing targets contribute **`0`** — partial runs never renormalize to 100 and are excluded from `leaderboard/latest.json` by default (`--include-partial` overrides display only).

### Composite Indices

- **Intelligence Index (`0–100`):** Weighted mean of pillar scores.
- **Reliability `pass^k` (`0–100`):** Weighted mean of per-target `pass^k` percentages.
- **Latency `p50` / `p95` (ms):** Weighted median and 95th-percentile latency.
- **Total Cost (USD):** Sum of target costs for the run.
- **Value Score:** `intelligenceIndex / max(0.05, log10(1 + totalCostUsd * 10))`.
- **Pareto Frontier:** Multi-layer dominance maximizing `intelligenceIndex` and minimizing `totalCostUsd` (`paretoOptimal: true`, `paretoRank: 1`).

### `mj-bench/` Repository Store & Schemas

```text
mj-bench/
├── definitions/mj-bench-v1.0.json         # Immutable v1.0.0 pillar & weight manifest
├── configs/index.json                     # Slug -> MJ: AI Configurations registry
├── schema/
│   ├── benchmark-definition.schema.json   # Draft 2020-12 manifest schema
│   ├── benchmark-run.schema.json          # Draft 2020-12 run artifact schema
│   └── leaderboard.schema.json            # Draft 2020-12 latest & history schema
├── runs/<mj-version>/<YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json
└── leaderboard/
    ├── latest.json                        # Latest verified entry per config + Pareto ranks
    └── history.json                       # Time-series across mjVersion × aiConfiguration
```

### `mj test bench` CLI Reference

```bash
# Run matrix across configurations (default k=3, suite prefix "MJ Bench")
mj test bench run --configs "Fast,Standard,High Power" --k 3

# Dry-run without executing models or writing DB records
mj test bench run --configs "Fast,Standard" --k 1 --dry-run

# Run with cost cap, custom timeout, and explicit judge config
mj test bench run \
  --configs "MJ Bench: Gemini Frontier,MJ Bench: Claude Frontier" \
  --k 3 \
  --max-cost-usd 25 \
  --timeout-ms 240000 \
  --judge-config "MJ Bench Judge"

# Export existing DB suite runs to mj-bench/runs/<mj-version>/
mj test bench export --mj-version 6.2.0 --force

# Regenerate mj-bench/leaderboard/{latest,history}.json and print table or JSON
mj test bench leaderboard --format table
mj test bench leaderboard --format json --include-partial

# Single-model runtime pinning and side-by-side sweeps (zero metadata boilerplate)
mj test bench run --model "Gemini 2.5 Pro" --model "GPT 5.4" --k 3
mj test bench run --models "Gemini 2.5 Pro,GPT 5.4" --family "Anthropic Claude" --configs "Standard" --k 3

# Empirical variance calibration (N identical-commit runs, or offline over run artifacts)
mj test bench calibrate --config Standard --runs 8 --k 1
mj test bench calibrate --from-dir mj-bench/runs/6.3.0 --config-slug standard --format json

# Gate a candidate run against a baseline
# Exit codes: 0 = pass (or --advisory regression), 1 = confirmed regression, 2 = inconclusive
mj test bench compare \
  --baseline mj-bench/leaderboard/latest.json \
  --candidate mj-bench/runs/6.3.0/2026-12-23_standard_abc1234_a1b2c3d4.json \
  --format text

# Shadow / advisory mode (logs ADVISORY REGRESSION with exit 0; inconclusive still exits 2)
mj test bench compare \
  --baseline mj-bench/leaderboard/latest.json \
  --candidate mj-bench/runs/6.3.0/2026-12-23_standard_abc1234_a1b2c3d4.json \
  --advisory
```

### `Inconclusive` Verdict (Exit Code `2`), Empirical Calibration, & `--advisory` Shadow Mode

`MJBenchEngine` classifies runtime provider and judge diagnostics (`401` auth, `429` rate limit, `5xx`/`529` server errors, network timeouts, missing API keys, unexpected model substitutions, judge execution failures, and malformed judge output) separately from code regressions:

| Exit Code | Verdict | Meaning & Action |
|---|---|---|
| `0` | `pass` (or `regression` with `--advisory`) | Candidate passed thresholds, or a shadow-mode advisory regression was logged without blocking. |
| `1` | `regression` | Confirmed headline or Tier-1 critical drop exceeding thresholds (mixed runs with any unexcused failure also exit `1`). |
| `2` | `inconclusive` | Infrastructure, credential, rate-limit, model-substitution, or judge error prevented a trustworthy comparison (`recommendedAction: "retry-or-alert-ops"`). Surfaced as an amber **Inconclusive** badge in the `Benchmarks` UI. |

Run `mj test bench calibrate --runs 8` to measure empirical run-to-run variance (`Mean`, `StdDev`, `MaxObservedDrop`, `HeadlineFalsePositiveRate`, `CriticalFalsePositiveRate`, `RecommendedHeadlineFloor`, `RecommendedCriticalFloor`, `ThresholdValidated`) and save reports under `mj-bench/calibration/`. The release workflow (`.github/workflows/mj-bench-release-gate.yml`) defaults to `--advisory` shadow mode until a calibration report marks `ThresholdValidated: true`.

---

## 4. Tiered Gating: PR vs. Nightly vs. Release-Cut

| Cadence | What Runs | Model Cost | Gate Policy |
|---|---|---|---|
| **Pull Request (`$0`)** | Deterministic integration tests (`pnpm run test:integration`), `RecordedReplayDriver` tape replays, unit/DOM tests, `pnpm run check:regression-suite`, and source guards. | **`$0`** (zero live LLM calls) | Required blocking CI checks. |
| **Nightly / On-Demand** | Live-model integration tests (`MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1`), `RubricCalibrationTestDriver`, targeted `ComputerUseTestDriver` browser tours, and Judge disagreement monitoring. | Low–Moderate | Advisory / triage queue + `Eval Architect` draft proposals (never auto-mutates active suites). |
| **Release-Cut (`mj-bench-release-gate.yml`)** | Full **MJ Bench** matrix (`k = 3`, `4` pillars / `39` targets) across registered `MJ: AI Configurations` compared against `mj-bench/leaderboard/latest.json`. | Moderate–High | `maxHeadlineDropPoints: 3`, `maxCriticalDropPoints: 2`, `failOnTier1Critical: true` (`workflow_dispatch` until CI secrets are provisioned). |

Next: **[Computer Use & Regression Testing](computer-use-and-regression-testing.md)** or **[Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)**.
