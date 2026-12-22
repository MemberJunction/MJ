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
│       └── <YYYY-MM-DD>_<config-slug>_<git-sha7>.json
└── leaderboard/
    ├── latest.json                        # Latest entry per config with Pareto ranks
    └── history.json                       # Time-series across mjVersion × aiConfiguration
```

## Running MJ Bench

```bash
# Run matrix across configurations with k=3 trials per target
mj test bench run --configs "Fast,Standard,High Power" --k 3

# Dry-run without executing models or writing DB records
mj test bench run --configs "Fast,Standard" --k 1 --dry-run

# Export existing database benchmark suite runs into mj-bench/runs/<mj-version>/
mj test bench export --mj-version 6.2.0

# Regenerate leaderboard/latest.json and leaderboard/history.json from mj-bench/runs/
mj test bench leaderboard

# Gate a candidate run against a baseline (exits non-zero on regression)
mj test bench compare \
  --baseline mj-bench/leaderboard/latest.json \
  --candidate mj-bench/runs/6.2.0/2026-12-22_standard_abc1234.json
```

## Release Gate Workflow

`.github/workflows/mj-bench-release-gate.yml` runs on `release: [published]` and `workflow_dispatch` (never per-PR). It executes `mj test bench run`, compares the candidate against `mj-bench/leaderboard/latest.json` using the definition's thresholds (`maxHeadlineDropPoints: 3`, `failOnTier1Critical: true`), uploads run artifacts, and optionally opens a PR appending the new run JSON and regenerated leaderboards.

## Scoring & Composite Indices

- **Intelligence Index (0–100):** Weighted mean of pillar scores (Pillar 1 `0.40`, Pillar 2 `0.25`, Pillar 3 `0.10`, Pillar 4 `0.25`).
- **Reliability `pass^k` (0–100):** Weighted mean of target `pass^k` reliability percentages.
- **Latency p50 / p95 (ms):** Weighted median and 95th percentile execution latency.
- **Total Cost (USD):** Sum of target costs for the benchmark run.
- **Value Score:** Intelligence Index normalized against `log10(1 + totalCostUsd * 10)`.
- **Pareto Frontier:** Non-dominated entries maximizing `intelligenceIndex` while minimizing `totalCostUsd` receive `paretoOptimal: true` and `paretoRank: 1`.
