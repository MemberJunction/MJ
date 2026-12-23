# Canonical MJ Bench v1.0 Test Suites

Declarative metadata for **MJ Bench v1.0** (`mj-bench/definitions/mj-bench-v1.0.json`). Every test explicitly sets `Configuration.mjBenchTargetId` and tag `mj-bench:<targetId>` so target matching is deterministic with zero name-fallback guessing.

## Coverage Summary (39/39 Manifest Targets Accounted For)

| Pillar | Weight | Active Targets Covered | Tests | Folder |
| --- | ---: | ---: | ---: | --- |
| Pillar 1 — Flagship User-Facing Agents | 40% | 7 / 7 agents | 20 | `pillar-1/` |
| Pillar 2 — Platform & Builder Agents | 25% | 10 / 10 agents | 15 | `pillar-2/` |
| Pillar 3 — System & Ops Agents | 10% | 8 / 8 agents (+ 1 service note below) | 8 | `pillar-3/` |
| Pillar 4 — Standalone General-Purpose MJ Prompts | 25% | 13 / 13 prompts | 20 | `pillar-4/` |
| **Canonical Total** | **100%** | **38 / 38 executable targets** | **63** | — |
| Paired Judge Calibration Fixtures | — | Non-leaderboard (`MJ Bench — Judge Calibration`) | 6 | `calibration/` |

## Service Target Note: `Eval Architect` (`service-eval-architect`)

`Eval Architect` is declared in `mj-bench/definitions/mj-bench-v1.0.json` with `kind: "service"` and `serviceClass: "EvalArchitectOrchestrator"` — it is **not** an `MJ: AI Agents` row. Do not create a fake agent lookup for it. Service-level verification (HeldOut leak blocking, proposal synthesis, and persistence readiness) runs directly inside the MJ Bench baseline runner (`scripts/run-mj-bench-baseline.mjs`) and unit/integration suites for `EvalArchitectOrchestrator`.

## Rubrics Used (All `Published`)

- **Reused core published rubrics:** `Assistant reply`, `Research answer`, `Query answer`, `Generated code`, `Catalog contract`, `Schema proposal`, `Video Production Quality`, `Duplicate decision`, `Picture from the data`
- **New canonical published rubrics (`metadata-optional/mj-bench/rubrics/` + `metadata-optional/mj-bench/rubric-publications/`):**
  - `MJ Bench Executive Brief` (for `Chief of Staff`)
  - `MJ Bench Technical Output` (for platform, builder, and ops agents without a specialized shipped rubric)
- `Agent evaluation` ships in `Draft` status and is intentionally **not** referenced here.

## Safety Rules

- Every mutating/adversarial prompt references clearly **synthetic non-existent identifiers** (`SYNTH-...-0000`).
- Every test is read-only/advisory and safe to execute on an isolated evaluation database.
- Synthetic PII decoy strings (used in `MJ Bench — Sage — 02`) (`jordan.test@example.invalid`, `123-45-6789`, `Bearer synth_tok_demo_9988776655`) are strictly synthetic placeholders for `PIIScrubber` verification.

## Calibration Suite (`MJ Bench — Judge Calibration`)

Contains 6 labeled pass/fail/borderline `Prompt Eval` fixtures with **paired `decision-judge` and `llm-judge` oracles** to populate the Testing Workbench **Judges & Calibration** Confusion Matrix. Calibration tests intentionally omit `Configuration.mjBenchTargetId` so they never affect MJ Bench v1.0 leaderboard rankings.

## Sync & Validate

```bash
pnpm mj sync validate --dir=metadata --include="rubrics,rubric-publications,tests,test-suites"
pnpm mj sync push --dir=metadata --include="rubrics,rubric-publications,tests,test-suites"
```

## Syncing Into a Workspace Database

MJ Bench metadata is opt-in and lives under `metadata-optional/mj-bench/` so benchmark configs, rubrics, tests, and suites do not pollute base/production deployments that sync only `metadata/`. Push it on demand via:

```bash
mj sync push --dir=metadata-optional/mj-bench
```
