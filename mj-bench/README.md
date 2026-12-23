# MJ Bench

`mj-bench/` is the versioned benchmark store for MemberJunction's cross-configuration evaluation suite (**MJ Bench**). It tracks how MJ's flagship agents, platform builder agents, system/ops agents, and standalone general-purpose prompts perform across `MJ: AI Configurations` and MJ releases.

## Directory Layout

```text
mj-bench/
├── README.md                              # This overview
├── CLAUDE.md                              # Authoring & immutability rules
├── schema/
│   ├── benchmark-definition.schema.json   # Draft 2020-12 schema for weight manifests
│   ├── benchmark-run.schema.json          # Draft 2020-12 schema for run artifacts
│   └── leaderboard.schema.json            # Draft 2020-12 schema for latest & history leaderboards
├── definitions/
│   └── mj-bench-v1.0.json                 # Immutable v1.0.0 pillar & target weight manifest
├── configs/
│   └── index.json                         # Slug -> exact `MJ: AI Configurations` name registry
├── runs/
│   └── <mj-version>/
│       └── <YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json
└── leaderboard/
    ├── latest.json                        # Latest entry per config with Pareto ranks
    └── history.json                       # Time-series across mjVersion × aiConfiguration
```

## Running MJ Bench

```bash
# First sync optional MJ Bench configs, rubrics, tests, and suites into your database
mj sync push --dir=metadata-optional/mj-bench

# Run matrix across configurations with k=3 trials per target
mj test bench run --configs "Fast,Standard,High Power" --k 3

# Dry-run without executing models or writing DB records
mj test bench run --configs "Fast,Standard" --k 1 --dry-run

# Export existing database benchmark suite runs into mj-bench/runs/<mj-version>/
mj test bench export --mj-version 6.2.0

# Regenerate mj-bench/leaderboard/{latest,history}.json and display leaderboard
mj test bench leaderboard --format table
mj test bench leaderboard --include-partial

# Gate a candidate run against a baseline (exits non-zero on regression)
mj test bench compare \
  --baseline mj-bench/leaderboard/latest.json \
  --candidate mj-bench/runs/6.2.0/2026-12-22_standard_abc1234_a1b2c3d4.json
```

## Release Gate Workflow

`.github/workflows/mj-bench-release-gate.yml` is currently triggered via `workflow_dispatch` only (never per-PR; `release: [published]` will be re-enabled once benchmark suites and CI secrets are provisioned). It executes `mj test bench run`, compares the candidate against `mj-bench/leaderboard/latest.json` using the definition's thresholds (`maxHeadlineDropPoints: 3`, `maxCriticalDropPoints: 2`, `failOnTier1Critical: true`), uploads run artifacts, and — when `open_pr` is enabled — prints manual PR instructions for persisting the new run JSON and regenerated leaderboards (it does not open a PR automatically).

## Scoring & Composite Indices

- **Intelligence Index (0–100):** Weighted mean of pillar scores (Pillar 1 `0.40`, Pillar 2 `0.25`, Pillar 3 `0.10`, Pillar 4 `0.25`).
- **Reliability `pass^k` (0–100):** Weighted mean of target `pass^k` reliability percentages.
- **Latency p50 / p95 (ms):** Weighted median and 95th percentile execution latency.
- **Total Cost (USD):** Sum of target costs for the benchmark run.
- **Value Score:** Intelligence Index normalized against `log10(1 + totalCostUsd * 10)`.
- **Pareto Frontier:** Non-dominated entries maximizing `intelligenceIndex` while minimizing `totalCostUsd` receive `paretoOptimal: true` and `paretoRank: 1`.

## Related Docs

- **[Testing Framework Guide](../guides/testing-framework/README.md)** — End-to-end Testing & Evaluation Platform hub
- **[Agent Evals & MJ Bench Guide](../guides/testing-framework/agent-evals-and-mj-bench.md)** — Worked driver examples, rubric authoring, matrix benchmarking, and release-cut gating
- **[Workbench & UI Tour](../guides/testing-framework/workbench-and-ui.md)** — Tour of the `MJ Bench` leaderboard tab and Pareto Frontier widgets
