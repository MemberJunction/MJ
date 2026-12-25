# MJ Bench

`mj-bench/` is the versioned benchmark store for MemberJunction's cross-configuration, Model Family, and Single-Model evaluation suite (**MJ Bench**). It tracks how MJ's flagship agents, platform builder agents, system/ops agents, and standalone general-purpose prompts perform across `MJ: AI Configurations`, vendor Model Family presets, individual `MJ: AI Models`, and MJ releases.

## Directory Layout

```text
mj-bench/
├── README.md                              # This overview
├── CLAUDE.md                              # Authoring & immutability rules
├── schema/
│   ├── benchmark-definition.schema.json   # Draft 2020-12 schema for weight manifests
│   ├── benchmark-run.schema.json          # Draft 2020-12 schema for run artifacts
│   ├── calibration-report.schema.json     # Draft 2020-12 schema for variance calibration reports
│   └── leaderboard.schema.json            # Draft 2020-12 schema for latest & history leaderboards
├── definitions/
│   └── mj-bench-v1.0.json                 # Immutable v1.0.0 pillar & target weight manifest
├── configs/
│   └── index.json                         # Slug -> MJ: AI Configurations & Model Family registry
├── calibration/
│   └── <YYYY-MM-DD>_<config-slug>_<git-sha7>.json  # Empirical variance calibration reports
├── runs/
│   └── <mj-version>/
│       └── <YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json
└── leaderboard/
    ├── latest.json                        # Latest entry per config/model with Pareto ranks
    └── history.json                       # Time-series across mjVersion × config/model
```

## Entry Classification (`configKind`)

Every run artifact and leaderboard entry carries strongly typed provenance metadata:

- **`single-model`**: Zero-boilerplate runtime model pin via `--model` / `--models` (pins `override.modelId` dynamically without authoring per-prompt metadata rows).
- **`model-family`**: Vendor-scoped Model Family preset via `--family` or `metadata-optional/mj-bench/ai-configurations/.bench-model-families.json` (`Family: Google Gemini`, `Family: Anthropic Claude`, `Family: OpenAI`).
- **`blended-config`**: Multi-vendor MJ tier configurations (`Fast`, `Standard`, `High Power`). Legacy entries without `configKind` default cleanly to `blended-config`.

Entries also carry `vendor`, `modelFamily`, `modelsUsed`, and `verdict` (`pass` | `regression` | `inconclusive`) with `inconclusiveReason` when provider/auth/rate-limit/model-substitution/judge failures occur.

## Running MJ Bench

```bash
# First sync optional MJ Bench configs, Model Family presets, rubrics, tests, and suites
mj sync push --dir=metadata-optional/mj-bench

# Run matrix across blended configs, Model Families, and single-model runtime pins
mj test bench run --configs "Fast,Standard,High Power" --k 3
mj test bench run --model "Gemini 2.5 Pro" --model "GPT 5.4" --k 3
mj test bench run --models "Gemini 2.5 Pro,GPT 5.4" --family "Anthropic Claude" --k 1 --dry-run

# Empirical variance calibration (N repeated identical-commit runs or offline run artifacts)
mj test bench calibrate --config Standard --runs 8 --k 1
mj test bench calibrate --from-dir mj-bench/runs/6.3.0 --config-slug standard --format json

# Export existing database benchmark suite runs into mj-bench/runs/<mj-version>/
mj test bench export --mj-version 6.3.0

# Regenerate mj-bench/leaderboard/{latest,history}.json and display leaderboard
mj test bench leaderboard --format table
mj test bench leaderboard --include-partial --include-inconclusive

# Gate a candidate run against a baseline
# Exit codes: 0 = pass (or --advisory regression), 1 = confirmed regression, 2 = inconclusive
mj test bench compare \
  --baseline mj-bench/leaderboard/latest.json \
  --candidate mj-bench/runs/6.3.0/2026-12-23_standard_abc1234_a1b2c3d4.json --advisory
```

## Release Gate Workflow & Advisory Mode

`.github/workflows/mj-bench-release-gate.yml` is triggered via `workflow_dispatch` and defaults to **`--advisory` (shadow mode)** until an empirical calibration report under `mj-bench/calibration/` marks `ThresholdValidated: true`. It distinguishes:

- **Exit `0`**: `PASS` or `ADVISORY REGRESSION` (shadow mode)
- **Exit `1`**: Confirmed regression exceeding `maxHeadlineDropPoints: 3` or `maxCriticalDropPoints: 2`
- **Exit `2`**: `INCONCLUSIVE` (HTTP `401`/`429`/`5xx`/`529`, network timeout, missing credentials, unexpected model substitution, or judge failure — never misclassified as a code regression)

## Scoring & Composite Indices

- **Intelligence Index (0–100):** Weighted mean of pillar scores (Pillar 1 `0.40`, Pillar 2 `0.25`, Pillar 3 `0.10`, Pillar 4 `0.25`).
- **Reliability `pass^k` (0–100):** Weighted mean of target `pass^k` reliability percentages.
- **Latency p50 / p95 (ms):** Weighted median and 95th percentile execution latency.
- **Total Cost (USD):** Sum of target costs for the benchmark run.
- **Value Score:** Intelligence Index normalized against `log10(1 + totalCostUsd * 10)`.
- **Pareto Frontier:** Non-dominated entries maximizing `intelligenceIndex` while minimizing `totalCostUsd` receive `paretoOptimal: true` and `paretoRank: 1`.

## Related Docs

- **[Testing Framework Guide](../guides/testing-framework/README.md)** — End-to-end Testing & Evaluation Platform hub
- **[Agent Evals & MJ Bench Guide](../guides/testing-framework/agent-evals-and-mj-bench.md)** — Worked driver examples, rubric authoring, matrix benchmarking, calibration, and release-cut gating
- **[Workbench & UI Tour](../guides/testing-framework/workbench-and-ui.md)** — Tour of the `MJ Bench` leaderboard tab and Pareto Frontier widgets
