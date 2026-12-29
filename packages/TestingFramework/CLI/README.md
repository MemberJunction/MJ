# @memberjunction/testing-cli

Command-line implementation layer for the MemberJunction Testing Framework. Powers the `mj test`, `mj harbor`, and `mj rubric` command groups exposed through `@memberjunction/cli` (`mj`).

> **Full Guides:** [Testing Framework Guide](../../../guides/testing-framework/README.md) · [Agent Evals & MJ Bench](../../../guides/testing-framework/agent-evals-and-mj-bench.md) · [Computer Use & Regression Testing](../../../guides/testing-framework/computer-use-and-regression-testing.md) · [Reusable Performance Benchmarking](../testing-integration/docs/perf-benchmarking-guide.md)  
> **Related Packages:** [TestingFramework Root](../README.md) · [`Engine`](../Engine/README.md) · [`EngineBase`](../EngineBase/README.md) · [`Harbor`](../Harbor/README.md) · [`testing-integration`](../testing-integration/README.md)

---

## Architecture

```mermaid
flowchart TD
    MJ["mj CLI (@memberjunction/cli)"]
    subgraph "@memberjunction/testing-cli"
        CORE["Core Commands: run, suite, list, validate, history, compare, report"]
        RUB["Rubric Commands: promote-criteria, mj rubric"]
        CU["Browser Replay: scripts, mj test regression"]
        BENCH["Benchmarking: mj test benchmark (perf), mj test bench (MJ Bench)"]
        HAR["Harbor Interop: mj harbor (validate, import, export, reward)"]
        UTILS["Utilities: ConfigLoader, OutputFormatter, VariableParser, check-module-loader, oracle-module-loader, MJProvider"]
    end

    MJ --> CORE
    MJ --> RUB
    MJ --> CU
    MJ --> BENCH
    MJ --> HAR
    CORE --> ENG["@memberjunction/testing-engine"]
    BENCH --> ENG
    BENCH --> INT["@memberjunction/testing-integration"]
    HAR --> HARPKG["@memberjunction/testing-harbor"]
    RUB --> RUBPKG["@memberjunction/rubrics"]
```

---

## Command Reference

### 1. Core Test Execution (`mj test`)

| Command | Class Export | Purpose |
|---|---|---|
| `mj test run [testId]` | `RunCommand` | Execute a single test by ID or `--name`. |
| `mj test suite [suiteId]` | `SuiteCommand` | Execute a test suite sequentially, in parallel, or across shards. |
| `mj test list` | `ListCommand` | List available tests, suites (`--suites`), or test types (`--types`). |
| `mj test validate [testId]` | `ValidateCommand` | Validate test definitions without executing (`--all`, `--type`, `--save-report`). |
| `mj test history` | `HistoryCommand` | View historical test run records (`--test`, `--recent`, `--from`, `--status`). |
| `mj test compare [runId1] [runId2]` | `CompareCommand` | Compare two runs (DB or `--from-json` files) for regression detection. |
| `mj test report <runId>` | `ReportCommand` | Print the per-criterion rubric breakdown for a completed test run. |
| `mj test promote-criteria <test>` | `PromoteCriteriaCommand` | Copy a test's inline judge criteria into a Draft `MJ: Rubric` and set `Test.RubricID` (does not publish). |
| `mj test scripts` | `ScriptsCommand` | Inspect, `--promote`, or `--discard` pending Computer Use replay scripts (`--test`, `--yes`). |

#### Key Flags & Examples

```bash
# Single test execution
mj test run --name "Sage - Executive Brief Synthesis" \
  --var AIConfiguration="Standard" \
  --rubric "MJ Bench - Flagship Agent Quality@1.0.0" \
  --oracles-module ./dist/my-oracles.js \
  --verbose

# Dry-run validation without executing target systems
mj test run --name "My Test" --dry-run
mj test validate --all

# Suite execution with parallelism, sharding, flakiness checks, or transport filters
mj test suite --name "Integration Tests — Deterministic" --transport client --verbose
mj test suite --name "My Suite" --parallel --max-parallel 4 --delay 250
mj test suite --name "My Suite" --shard 1/3 --test "Test A" --exclude-test "Test B"
mj test suite --name "My Suite" --flaky-check 3 --checks-module @memberjunction/integration-test-suite

# Inspect history, compare runs, or print rubric breakdown
mj test list --suites
mj test list --types
mj test history --test "My Test" --recent 10 --status Failed
mj test compare <runId1> <runId2> --diff-only
mj test compare --from-json prev/results.json --from-json curr/results.json --diff-only
mj test report <runId>

# Promote inline judge criteria or Computer Use replay scripts
mj test promote-criteria "My Agent Test"
mj test scripts --test "T001 - Login Smoke"
mj test scripts --promote --test "T001 - Login Smoke" --yes
```

---

### 2. Cross-Configuration AI Benchmarking (`mj test bench`)

Powered by `MJBenchCommand` and [`MJBenchEngine`](../Engine/README.md):

| Command | Key Flags | Purpose |
|---|---|---|
| `mj test bench run` | `--configs`, `--config`, `--model`, `--models`, `--family`, `--k`, `--calibrate`, `--advisory`, `--definition`, `--output-dir`, `--dry-run`, `--timeout-ms`, `--max-cost-usd`, `--suite-prefix`, `--judge-config`, `--skip-export`, `--skip-leaderboard`, `--manifest`, `--mj-version`, `--git-sha` | Execute an MJ Bench matrix run across `MJ: AI Configurations`, Model Family presets (`--family`), and/or zero-boilerplate single-model runtime pins (`--model` / `--models`). |
| `mj test bench calibrate` | `--config`, `--model`, `--family`, `--runs`, `--k`, `--artifact`, `--from-dir`, `--config-slug`, `--definition`, `--output-dir`, `--dry-run`, `--format`, `--skip-export` | Compute empirical variance (`Mean`, `StdDev`, `MaxObservedDrop`, false-positive rates, recommended floors, `ThresholdValidated`) over `N` identical-commit runs or offline artifacts and save under `mj-bench/calibration/`. |
| `mj test bench export` | `--definition`, `--output-dir`, `--mj-version`, `--suite-run-id`, `--skip-leaderboard`, `--force` | Export completed database `MJ: Test Suite Runs` to `mj-bench/runs/<mj-version>/`. |
| `mj test bench leaderboard` | `--output-dir`, `--format` (`table` \| `json`), `--include-partial`, `--include-inconclusive` | Regenerate `mj-bench/leaderboard/{latest,history}.json` and render the ranked leaderboard. |
| `mj test bench compare` | `--baseline` *(required)*, `--candidate` *(required)*, `--definition`, `--config-slug`, `--format` (`text` \| `json`), `--advisory` | Compare a candidate run against a baseline/leaderboard. Exit `0` = pass or `--advisory` shadow regression, `1` = confirmed regression, `2` = `inconclusive` (provider/auth/rate-limit/model-substitution/judge failure). |

```bash
# Side-by-side sweep across blended configs, model families, and single models
mj test bench run --configs "Fast,Standard" --family "Google Gemini" --models "Gemini 2.5 Pro,GPT 5.4" --k 3 --dry-run

# Empirical variance calibration (live or offline artifacts)
mj test bench calibrate --config Standard --runs 8 --k 1
mj test bench calibrate --from-dir mj-bench/runs/6.3.0 --config-slug standard --format json

# Leaderboard and shadow/advisory regression compare
mj test bench leaderboard --format table
mj test bench compare --baseline mj-bench/leaderboard/latest.json --candidate mj-bench/runs/6.3.0/run.json --advisory
```

---

### 3. Calibrated Performance Benchmarking (`mj test benchmark`)

Powered by `BenchmarkCommand` and [`@memberjunction/testing-integration`](../testing-integration/README.md) (`ProviderCallProfiler` + `CaptureMachineProfile` + `PerfBaselineStore`):

```bash
# Run a performance benchmark suite and compare against the matching MachineProfileKey baseline
mj test benchmark --suite "Perf Benchmark Suite" --artifacts-dir ./benchmark-artifacts

# Update baselines.json for the current machine fingerprint
mj test benchmark --suite "Perf Benchmark Suite" --update-baseline --baseline-file ./benchmark-logs/baselines.json

# Fail CI on calibrated WARN latency regressions
mj test benchmark --test "IT - RunView Cold Path" --strict-timing --history-file ./benchmark-logs/history.jsonl
```

Flags: `--suite` (`-s`), `--test` (`-t`), `--compare` / `--no-compare`, `--update-baseline`, `--baseline-file`, `--history-file`, `--artifacts-dir`, `--strict-timing`, `--commit`, `--db-engine`, `--db-host-type`, `--skip-db-calibration`, `--environment`.

---

### 4. Harbor Task Bundle Interop (`mj harbor`)

Harbor commands live at the **top-level `mj harbor` namespace** (not `mj test harbor`) and are backed by `HarborCommand` + [`@memberjunction/testing-harbor`](../Harbor/README.md) with **zero code or container execution**:

```bash
# Validate a directory, .tar, or .tar.gz Harbor task bundle
mj harbor validate ./my-task --require-pinned-image --require-air-gapped --json

# Import a Harbor bundle into an MJ: Tests Configuration mapping JSON
mj harbor import ./my-task --out ./mapped-test.json --include-previews --require-pinned-image --require-air-gapped --json

# Export a mapping JSON into a clean directory (refuses non-empty directories)
mj harbor export ./mapped-test.json --out ./exported-bundle --network-policy none

# Parse and threshold-check a verifier reward.json or reward.txt file
mj harbor reward ./logs/verifier/reward.json --threshold 1 --json
```

---

### 5. Browser Regression (`mj test regression`) & Rubrics (`mj rubric`)

- **Browser Regression (`mj test regression`):** `up`, `down`, `build`, `compare`, `export`, `gen-forms`, `init`, `new`, `remote` — see **[Computer Use & Regression Testing](../../../guides/testing-framework/computer-use-and-regression-testing.md)** for full Docker stack and test-scaffolding workflows.
- **Rubrics (`mj rubric`):** `list`, `show`, `diff`, `validate`, `evaluate` (implemented via `RubricCommands` and [`@memberjunction/rubrics`](../../Rubrics/Engine/README.md)).

---

## Configuration & Plugin Module Loading

The CLI loads configuration via `cosmiconfig` from `.mjtestrc`, `.mjtestrc.json`, or the `testing` section of `mj.config.cjs`:

```javascript
// mj.config.cjs
module.exports = {
    testing: {
        // Integration check bundles registered on IntegrationCheckRegistry before runs
        checkModules: ['@memberjunction/integration-test-suite'],
    },
};
```

- **Custom check bundles:** configure `testing.checkModules` in `mj.config.cjs` or pass `--checks-module <specifier>` on `mj test run` / `mj test suite`.
- **Custom oracles:** pass `--oracles-module <path>` on `mj test run` / `mj test suite` (`LoadOraclesModule` loads every exported `IOracle` class or instance).
- **Instrumented cache mode:** set `MJ_INTEGRATION_TEST=1` when running integration suites so `InstallInstrumentedCacheFirst` claims `LocalCacheManager` before provider initialization.
- **SQL Server request timeout:** set `MJ_TEST_REQUEST_TIMEOUT` to how long one SQL Server statement may run, in milliseconds. The default is `120000`, and `0` means no limit.

---

## Programmatic Exports

`@memberjunction/testing-cli` exports all command classes (`RunCommand`, `SuiteCommand`, `ListCommand`, `ValidateCommand`, `ReportCommand`, `HistoryCommand`, `CompareCommand`, `ScriptsCommand`, `PromoteCriteriaCommand`, `RubricCommands`, `HarborCommand`, `BenchmarkCommand`, `MJBenchCommand`) along with helper utilities (`LoadOraclesModule`, `LoadCheckModules`, `ConfigLoader`, `OutputFormatter`, `SpinnerManager`, `VariableParser`, and `MJBench` formatting/comparison helpers).

---

## Build & Test

```bash
cd packages/TestingFramework/CLI
pnpm run build
pnpm test
```

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
