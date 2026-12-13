# Reusable Performance Benchmarking Guide (`@memberjunction/testing-integration`)

This guide shows how any MemberJunction **OpenApp**, **BizApp**, or core package wires MJ's **Cross-Repo Performance Benchmarking Engine** into its test suite — combining deterministic **Layer 1 structural call budgets** (`ProviderCallProfiler`) with **Layer 2 machine-fingerprinted, same-run calibrated latency gating** (`CaptureMachineProfile` + `PerfBaselineStore`), native `MJ: Tests` / `MJ: Test Suites` / `MJ: Test Runs` storage, and the `mj test benchmark` CLI.

---

## Architecture: Two-Layer Regression Defense

| Layer | What It Catches | Tooling | Noise Resilience |
|---|---|---|---|
| **Layer 1: Structural Call Budgets** | N+1 SQL queries, extra `RunView` / `SELECT COUNT(*)` round trips, accidental `Save` / `Delete` calls | `ProviderCallProfiler` + `PerfBaselineStore` (`SqlStatements`, `RunViewCalls`, `MaxSqlStatements`, `MaxRunViewCalls`) | **100% deterministic** across every laptop and CI runner |
| **Layer 2: Machine-Fingerprinted Calibrated Latency** | Algorithmic slowdowns, missing indexes, heavy serialization regressions | `CaptureMachineProfile()` + `PerfBaselineStore` keyed by `MachineProfileKey` + same-run `CpuCalibrationMs` ratio | **Cross-machine isolated** — a laptop baseline never falsely fails a CI runner (or vice versa) |

---

## 1. Wire Any BizApp / OpenApp in <30 Lines

Register a check bundle or call this directly from an integration test — `ProviderCallProfiler`, `CaptureMachineProfile`, and `PerfBaselineStore` handle profiling, fingerprinting, comparison, and `history.jsonl` logging:

```typescript
import {
    CaptureMachineProfile,
    PerfBaselineStore,
    ProviderCallProfiler,
    type PerfBenchmarkMetricInput,
} from '@memberjunction/testing-integration';
import type { DatabaseProviderBase } from '@memberjunction/core';

export async function RunAppPerfBenchmark(provider: DatabaseProviderBase): Promise<void> {
    const profile = await CaptureMachineProfile({ Provider: provider });
    const profiler = new ProviderCallProfiler(provider);
    const { Metrics: callMetrics } = await profiler.Profile(() => loadWorkspaceSummary(provider));

    const samples: PerfBenchmarkMetricInput[] = [
        {
            Name: 'Workspace Load',
            MedianMs: callMetrics.DurationMs,
            SqlStatements: callMetrics.TotalSqlStatements,
            RunViewCalls: callMetrics.RunViewCalls,
            MaxSqlStatements: 6, // Layer 1 hard ceiling (enforced even before first baseline)
            MaxRunViewCalls: 2,
        },
    ];

    const doc = PerfBaselineStore.Load('./benchmark-logs/baselines.json', { CreateIfMissing: true });
    const comparison = PerfBaselineStore.Compare(samples, doc, profile);
    PerfBaselineStore.AppendHistory('./benchmark-logs/history.jsonl', comparison, { SuiteName: 'MyApp Perf' });
    PerfBaselineStore.AssertComparisonPassed(comparison);
}
```

When running inside an `IntegrationTestDriver` check (`IntegrationCheckFn`), push each `PerfBenchmarkMetricInput` onto `ctx.PerfMetrics?.push(...)` — the driver automatically attaches `PerfMetrics` onto `OracleResult.details` inside `MJ: Test Runs.ResultDetails`, and `mj test benchmark` picks them up natively!

---

## 2. Automatic Machine Capability Fingerprinting (`CaptureMachineProfile`)

`CaptureMachineProfile()` captures hardware, OS, Node, CI, database topology, and same-run calibration measurements:

- **Hardware / OS**: `CpuModel`, `Arch`, `PhysicalCores`, `LogicalCores`, `TotalMemoryGB`, `OsPlatform`, `OsRelease`, `NodeVersion`
- **Environment**: `IsCI`, `CiProvider` (`github-actions`, `gitlab-ci`, `azure-pipelines`, `circleci`, `buildkite`, `jenkins`, `ci-generic`, `local`), `CiRunnerLabel`
- **Database**: `DbEngine` (`sqlserver` | `postgresql` | `unknown`), `DbVersion`, `DbHostType` (`local-docker` | `ci-container` | `local-native` | `remote` | `unknown`)
- **Same-run calibration**:
  - `CpuCalibrationMs`: median duration of a deterministic tight integer compute loop (FNV-1a mixing with warmup trials). Used to compute `CalibratedRatio = MedianMs / CpuCalibrationMs`, normalizing out noisy-neighbor CPU contention on shared runners.
  - `DbRoundtripCalibrationMs` (optional): median duration of lightweight `SELECT 1` probes when `Provider` or `ExecuteSql` is supplied.

`ComputeMachineProfileKey()` hashes these capabilities into a stable, human-readable slug:

```text
<os>-<arch>-<cpu-or-ci-slug>-<cores>c-<db-slug>-<local|ci>
```

Examples:
- `darwin-arm64-apple-m5-16c-sqlserver22-local`
- `linux-x64-gha-4c-pg16-ci`

---

## 3. Multi-Profile `baselines.json` & Append-Only `history.jsonl` (`PerfBaselineStore`)

Each repository commits one `benchmark-logs/baselines.json` (`Version: 2`) storing independent baseline profiles keyed by `MachineProfileKey`:

```json
{
  "Version": 2,
  "Profiles": {
    "darwin-arm64-apple-m5-16c-sqlserver22-local": {
      "MachineProfileKey": "darwin-arm64-apple-m5-16c-sqlserver22-local",
      "MachineProfile": {
        "CpuModel": "Apple M5",
        "Arch": "arm64",
        "PhysicalCores": 16,
        "LogicalCores": 16,
        "TotalMemoryGB": 64,
        "OsPlatform": "darwin",
        "OsRelease": "24.3.0",
        "NodeVersion": "v22.14.0",
        "IsCI": false,
        "CiProvider": "local",
        "CiRunnerLabel": "local",
        "DbEngine": "sqlserver",
        "DbVersion": "Microsoft SQL Server 2022",
        "DbHostType": "local-docker",
        "CpuCalibrationMs": 8.4,
        "DbRoundtripCalibrationMs": 1.2,
        "CapturedAt": "2026-12-08T00:00:00.000Z"
      },
      "UpdatedAt": "2026-12-08T00:00:00.000Z",
      "Metrics": {
        "Workspace Load": {
          "MedianMs": 45.0,
          "CalibratedRatio": 5.3571,
          "P90Ms": 54.0,
          "SpreadRatio": 1.2,
          "SqlStatements": 4,
          "RunViewCalls": 2,
          "SourceCommits": ["a1b2c3d4e5"],
          "UpdatedAt": "2026-12-08T00:00:00.000Z"
        }
      }
    }
  },
  "Gates": {
    "MaxTimingRegressionPercentWarn": 25,
    "MaxTimingRegressionMultiplierFail": 2.0,
    "MinAbsoluteTimingDeltaMsWarn": 10,
    "MinAbsoluteTimingDeltaMsFailLocal": 25,
    "MinAbsoluteTimingDeltaMsFailCI": 50,
    "MaxCalibratedRegressionPercentWarn": 25,
    "MaxCalibratedRegressionMultiplierFailLocal": 1.75,
    "MaxCalibratedRegressionMultiplierFailCI": 2.0,
    "StructuralBudgets": {
      "MaxSqlStatementDelta": 0,
      "MaxRunViewCallDelta": 0
    }
  }
}
```

### Cross-Machine Isolation Guarantee

- `PerfBaselineStore.Compare()` **only** compares latency against `doc.Profiles[machineProfile.MachineProfileKey]`.
- If the current machine has no recorded profile yet (`BaselineStatus: 'NO_BASELINE_FOR_PROFILE'`), latency rows report `NO_BASELINE` and **never falsely fail** against a faster laptop or slower CI profile — while explicit Layer 1 ceilings (`MaxSqlStatements`, `MaxRunViewCalls`, `StructuralAssertions`) still enforce call budgets!
- `PerfBaselineStore.UpdateProfile()` updates **only** the current machine's profile entry, leaving all sibling machine profiles intact.
- `PerfBaselineStore.AppendHistory()` writes append-only JSONL records to `history.jsonl`, and `PerfBaselineStore.ReadHistory(path, { MachineProfileKey })` filters longitudinal trends per machine class.

---

## 4. Running Benchmarks via `mj test benchmark`

Execute any metadata-defined `MJ: Test Suites` or `MJ: Tests` benchmark directly through `TestEngine`:

```bash
# Run a benchmark suite and gate against matching MachineProfileKey in baselines.json
mj test benchmark --suite="Performance Benchmarks" \
  --compare \
  --baseline-file=./benchmark-logs/baselines.json \
  --history-file=./benchmark-logs/history.jsonl

# Refresh ONLY the current machine's profile entry in baselines.json
mj test benchmark --suite="Performance Benchmarks" --update-baseline

# Benchmark a single test and emit latest.json / latest.md artifacts
mj test benchmark --test="Workspace Read Path Benchmark" \
  --artifacts-dir=./benchmark-logs \
  --format=markdown \
  --output=./benchmark-logs/report.md
```

What `mj test benchmark` does natively:
1. Captures `MachineProfile` (including CPU + `SELECT 1` DB roundtrip calibration) and records `MachineProfileKey` + `MachineProfile` into `MJ: Test Suite Runs.RunContextDetails` and `MJ: Test Runs.RunContextDetails`.
2. Executes tests via `TestEngine` (`MJ: Tests` / `MJ: Test Suites` / `MJ: Test Runs` metadata & DB persistence).
3. Extracts structured `PerfMetrics` (or `mj-perf-benchmark-v1` oracle payloads / per-check durations) from `TestRun.ResultDetails`.
4. Compares against the matching `MachineProfileKey` in `baselines.json`, appends `history.jsonl`, prints a terminal comparison table (hardware profile, structural SQL/RunView transitions, raw + calibrated deltas), writes optional artifacts, and **exits non-zero** on any test failure, Layer 1 structural regression, or Layer 2 calibrated latency regression.

### Persisting Benchmark Results into `MJ: Test Runs.ResultDetails`

Use `PerfBaselineStore.ToTestRunOracleResult(comparison)` to construct an `OracleResult` (`oracleType: 'perf-benchmark'`, `details.Kind: 'mj-perf-benchmark-v1'`) that persists directly in `MJ: Test Runs.ResultDetails` and round-trips through `PerfBaselineStore.ExtractMetricsFromOracleResults()`.

---

## 5. Backwards Compatibility with v1 `perf-baseline.json`

Existing callers using `PerfBenchmarkHarness` with v1 `perf-baseline.json` (`Baseline` / `CIBaseline`, `LoadBaselineDocument`, `EvaluateMetrics`, `UpdateBaselineDocument`, `WriteArtifacts`) remain 100% supported with zero breaking changes. When ready to upgrade to multi-machine profiles, switch to `PerfBaselineStore` (or `PerfBenchmarkHarness.EvaluateMultiProfile` / `WriteMultiProfileArtifacts`).
