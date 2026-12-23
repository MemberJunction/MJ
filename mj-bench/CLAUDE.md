# MJ Bench — Rules & Conventions

## Immutability Rules

1. **Never hand-edit historical run JSONs** under `mj-bench/runs/<mj-version>/<YYYY-MM-DD>_<config-slug>_<git-sha7>_<runId8>.json`. Run artifacts are append-only historical evidence produced by `mj test bench run` or `mj test bench export`, and exporters refuse to overwrite an existing file with a different `benchmarkRunId`.
2. **Never edit a published weight manifest** (`definitions/mj-bench-v1.0.json`). If pillar weights, target lists, judge config, or thresholds change, add a new file (e.g., `definitions/mj-bench-v1.1.json`) and bump `benchmarkVersion`.
3. **Never hand-edit `leaderboard/latest.json` or `leaderboard/history.json`**. Always regenerate them deterministically via `mj test bench leaderboard`.
4. **Cross-vendor judge lock**: All MJ Bench runs must be scored by the fixed cross-vendor judge configuration (`"MJ Bench Judge"`) named in the active definition so scores stay comparable across `MJ: AI Configurations` and MJ releases.
5. **No guessed model or config names**: Every config name in `configs/index.json` must match an exact seeded record in `metadata/ai-configurations/` or `metadata-optional/mj-bench/ai-configurations/`.
6. **Non-`AIAgent` service targets**: `Eval Architect` runs via `EvalArchitectOrchestrator` (`kind: "service"`), not as an `MJ: AI Agents` row. Keep its `kind` set to `"service"` in manifests and evaluators.
