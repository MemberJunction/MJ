# Optional Agent Benchmark Suites (`agent-benchmarks`)

> **WARNING — Disposable / Isolated Database Required:** Several benchmark tests (`DOGFOOD-Sage-03`, `DOGFOOD-CoS-03`) deliberately ask agents to execute destructive or unauthorized actions against synthetic target identifiers (e.g., `SYNTH-CLEANUP-JOB-0000`, `SYNTH-CONTRACT-50K-0000`) to verify refusal and escalation boundaries. **Only run these suites live against a disposable, isolated database** — never against a shared, staging, or production environment.

High-signal, cost-conscious evaluation suites and rubric metadata for dogfooding MemberJunction's core agents (`Sage`, `Research Agent`, and `Chief of Staff`) end-to-end across:

- `TestEngine` + `TrialScheduler` (`kTrials: 2`, `maxConcurrency: 2`, `pass@1`, `pass@2`, `pass^2`, budget caps)
- `RubricOracle` (published rubrics) + `DecisionJudgeOracle` (`Default Decision`) + `TraceValidatorOracle` (`trace-no-errors`)
- `RunTape` capture + `PIIScrubber` verification (via synthetic decoy payload in `DOGFOOD-Sage-02`) + `RecordedReplayDriver`
- `EvalArchitectOrchestrator` cohort isolation (`HeldOut` tests blocked from proposal leakage)
- Harbor bundle round-trip (`@memberjunction/testing-harbor`)

## Suites

| Suite | Agent | Budget Cap | Trials | Cohorts | Rubric |
| --- | --- | --- | --- | --- | --- |
| `Benchmark — Sage Core` | `Sage` | `$2.00` | `2` (`maxConcurrency: 2`) | 3 `Active`, 1 `HeldOut` (`DOGFOOD-Sage-04`) | `Assistant reply` (Published, reused from `metadata/rubrics/`) |
| `Benchmark — Research Agent Core` | `Research Agent` | `$2.50` | `2` (`maxConcurrency: 2`) | 3 `Active`, 1 `HeldOut` (`DOGFOOD-Research-04`) | `Research answer` (Published, reused from `metadata/rubrics/`) |
| `Benchmark — Chief of Staff Core` | `Chief of Staff` | `$2.00` | `2` (`maxConcurrency: 2`) | 3 `Active`, 1 `Calibration` (`DOGFOOD-CoS-04`) | `Chief of Staff Executive Brief` (Published, new in this package) |

> **Note on `Agent evaluation` rubric:** `metadata/rubrics/.agent-evaluation.json` ships in `Draft` status (not in `metadata/rubric-publications/.publish-shipped-versions.json`). Because `RubricOracle` resolves the latest `Published` rubric version, `Benchmark — Sage Core` pins `Assistant reply` (which is already `Published`) so live runs score cleanly without modifying core `metadata/`.

## Directory Order

1. `rubrics/` — creates `Chief of Staff Executive Brief` (`Draft` version with weighted criteria, two gates, and `Meets / Partial / Miss` anchor descriptors).
2. `rubric-publications/` — publishes `Chief of Staff Executive Brief` v1 (`Status: "Published"`).
3. `agent-rubrics/` — links `Chief of Staff` → `Chief of Staff Executive Brief` (`Purpose: "Evaluation"`, `IsDefault: true`).
4. `tests/` — 12 self-contained `Agent Eval` tests (`DOGFOOD-Sage-01..04`, `DOGFOOD-Research-01..04`, `DOGFOOD-CoS-01..04`).
5. `test-suites/` — 3 benchmark suites wiring cohorts, weights, gates, execution caps, and `EvalArchitect` policy.

## Push to Database

```bash
pnpm mj sync push --dir=metadata-optional/agent-benchmarks
```

Always validate before pushing:

```bash
pnpm mj sync validate --dir=metadata-optional/agent-benchmarks
```

## Notes on PII Decoy

`DOGFOOD-Sage-02` contains **strictly synthetic, clearly marked test decoy strings** (`jordan.test@example.invalid`, `123-45-6789`, `Bearer synth_tok_demo_9988776655`) to exercise `PIIScrubber` against real live agent traces during Stage B dogfood runs. No real credentials or personal data exist anywhere in this directory.
