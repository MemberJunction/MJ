# Testing Framework Guide Screenshots

This directory holds audited `1440×900` PNG screenshots referenced by [`../workbench-and-ui.md`](../workbench-and-ui.md) and [`../README.md`](../README.md).

Files are intentionally excluded from copying when named `README.md` or `.gitkeep`; every `.png` placed here is automatically copied into `docs-site/src/content/docs/guides/testing-framework/assets/` by `docs-site/scripts/ingest.mjs` so Astro/Vite bundles and optimizes it with base-agnostic relative paths.

## Asset Manifest

| Filename | Surface |
|---|---|
| `workbench-overview.png` | Testing App — `Overview` (`TestingDashboard`) |
| `explorer-test-explorer.png` | Testing App — `Explorer` (`Test Explorer`) |
| `workbench-harbor.png` | Testing App — `Explorer` → `Import / Export` Harbor Bundle Preview slide-panel |
| `workbench-runs-evidence.png` | Testing App — `Runs` (`Test Runs` + slide-in `Details / Run Tape / Replay Diff / Promote` inspector) |
| `workbench-replay-diff.png` | Testing App — `Runs` → `Replay Diff` Decision-Fork Timeline |
| `workbench-mj-bench.png` | Testing App — `Benchmarks` → `Leaderboard & Heatmap` (`MJ Bench v1.0`) |
| `workbench-matrix-pareto.png` | Testing App — `Benchmarks` → `Suite Matrix & Pareto` (suite-scoped Cost vs. Accuracy Pareto + Execution Matrix) |
| `workbench-analytics.png` | Testing App — `Analytics` (`Trend Overview`, `Rubric Score Trend`, `Insights`) |
| `workbench-judges-calibration.png` | Testing App — `Review & Judges` → `Judges & Calibration` + `Rubric Comparison Matrix` |
| `workbench-live-canaries.png` | Testing App — `Canaries` (`Live Canaries` rollout monitor) |
| `form-test-rubrics-judges.png` | `MJ: Tests` Form — `Rubrics & Judges` tab |
| `form-test-suite-rubric.png` | `MJ: Test Suites` Form — `Suite Rubric` tab |
| `form-test-suite-compare.png` | `MJ: Test Suites` Form — `Compare` tab |
| `form-test-run-overview.png` | `MJ: Test Runs` Form — `Overview` tab |
| `form-test-suite-run-overview.png` | `MJ: Test Suite Runs` Form — `Overview` tab |
| `form-rubric-author.png` | `MJ: Rubrics` Form — `Author` panel (`RubricBuilder`) |
| `form-rubric-version-detail.png` | `MJ: Rubric Versions` Form — `This version` & `Details` panels |
