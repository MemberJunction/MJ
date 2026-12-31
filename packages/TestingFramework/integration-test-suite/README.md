# @memberjunction/integration-test-suite

MemberJunction's **own integration-test content** — every check bundle, the special rigs, and
their heavy dependencies. This package is the *content* half of the July-2026 framework/content
split; the *framework* half (registry, check contracts, `TestRunner`, bootstraps,
`IntegrationTestDriver`, instrumented cache, tiers) is the published
[`@memberjunction/testing-integration`](../testing-integration/README.md) package.

## Why this package is private

`"private": true` — this package is **never published**, by design. Before the split, the check
bundles lived inside `@memberjunction/testing-integration`, which is a runtime dependency of
`@memberjunction/server-bootstrap` (its generated manifest imports `IntegrationTestDriver` from
the barrel). That meant **MJ's entire test suite — and its heavy dependency tree**
(`ai-agents`, `record-set-processor`, `predictive-studio`, `open-app-engine`, …) **shipped to
every customer install**. The split makes the framework package small and legitimately
shippable, while MJ's own test content stays repo-local here.

Corollary: heavy dependencies belong HERE, never in `testing-integration`. If a new bundle
needs a package the framework doesn't already have, add it to *this* package.json.

## Layout

```
src/
  index.ts              barrel — side-effect-imports every bundle so importing the package
                        registers the full catalog on the shared IntegrationCheckRegistry
  checks/               the check bundles (<bundle>.checks.ts) — the actual test logic
  __tests__/
    check-registry.test.ts   registry semantics + per-bundle count table (coverage-loss guard)
    sibling-parity.test.ts   bundle ↔ IT-record/suite-membership drift check + the
                             mj.config.cjs checkModules assertion (see below)
rigs/                   standalone tsx scripts that are deliberately NOT catalog entry paths
  lib/                  harness.ts + ai-bootstrap.ts (shared by the rigs only)
docs/                   the suite's documentation home — per-sub-suite deep docs (mechanism +
                        per-check inventory for every bundle family) + the candidate
                        test-catalog. Start at docs/README.md.
```

## How bundles load at runtime — the `checkModules` seam

The published `mj` CLI cannot depend on a private package, so it loads this one **at runtime**
via config. The repo root `mj.config.cjs` carries:

```javascript
testing: {
  checkModules: ['@memberjunction/integration-test-suite'],
},
```

At `mj test run` / `mj test suite` startup — **after** the instrumented-cache first-caller
install and **before** provider/engine setup — the CLI side-effect-imports each listed module,
which registers every bundle on the `IntegrationCheckRegistry`. Ad-hoc override:
`--checks-module <specifier>` on `mj test run` / `mj test suite`. External adopters point
`checkModules` at their **own** check packages — the framework stays generic.

`sibling-parity.test.ts` asserts the repo config actually lists this package, so the seam can't
silently rot.

## Running the suite

**Single entry path: `mj test`.** Both the `$0` deterministic gate and the live-model suite execute headlessly through `IntegrationTestDriver` (from [`@memberjunction/testing-integration`](../testing-integration/README.md)):

```bash
# 1. Deterministic ($0) tier — required PR gate (from repo root)
pnpm run test:integration          # = MJ_INTEGRATION_TEST=1 pnpm mj test suite "Integration Tests — Deterministic"

# 2. Live-model tier — requires MJAPI running + AI_VENDOR_API_KEY__* in .env and packages/MJAPI/.env
MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"

# 3. Filter by transport (client-first doctrine: client exercises real MJAPI GraphQL; server exercises DB provider)
MJ_INTEGRATION_TEST=1 pnpm mj test suite "Integration Tests — Deterministic" --transport client
MJ_INTEGRATION_TEST=1 pnpm mj test suite "Integration Tests — Deterministic" --transport server

# 4. Single bundle while iterating (by its MJ: Tests name)
MJ_INTEGRATION_TEST=1 pnpm mj test run --name "IT01 - Server RunView Cache Integrity"

# 5. This package's own unit tests + rig type-check (no DB required)
cd packages/TestingFramework/integration-test-suite && pnpm test
```

> **Client-First Transport Doctrine:** Prefer `transport: 'client'` (exercising the real GraphQL/MJAPI boundary with auth, RLS, and FLS in effect) whenever a behavior is observable over the wire; reserve `transport: 'server'` for direct provider, transaction-group, or instrumented-cache invariants. See [Integration Testing Quickstart](../../../guides/INTEGRATION_TESTING_QUICKSTART.md) for tier rules (`deterministic`, `RUN_MUTATION_TESTS=1`, `RUN_AGENT_TESTS=1`).

### ⚠️ Metadata is load-bearing

`mj test` discovers tests from `MJ: Tests` / `MJ: Test Suites` records. **Every environment
(fresh dev DB, CI) must seed them once** or `mj test` has nothing to dispatch:

```bash
pnpm mj sync push --dir=metadata-optional/integration-test
```

## Adding a new bundle

No dispatcher, no run-all registration — five steps:

1. Write `src/checks/<bundle>.checks.ts` — `NamedCheck[]` (throw-on-fail), registered on
   `IntegrationCheckRegistry.Instance`, plus a `BundleLifecycle` if the checks share fixtures.
2. Register it in [`src/index.ts`](src/index.ts) (`export * from './checks/<bundle>.checks';`).
3. Add the metadata Test record —
   `metadata-optional/integration-test/tests/integration/.IT##-<bundle>.json`
   (omit `primaryKey`/`sync`; mj-sync populates them).
4. Join it to the right suite in
   `metadata-optional/integration-test/test-suites/.integration-suite.json`.
5. Update the per-bundle count table in
   [`src/__tests__/check-registry.test.ts`](src/__tests__/check-registry.test.ts).

Then build, push the metadata, and run it via `mj test run`. `sibling-parity.test.ts` fails the
build if a bundle is missing its IT record / suite membership, or if a record points at a
non-existent bundle.

## Rigs are standalone

Everything under [`rigs/`](rigs/) runs as a plain `npx tsx` script — these need topologies or
gates the one-process catalog can't provide, and they are **not** dispatched by `mj test`:

| Rig | Needs |
|---|---|
| `cross-server-invalidation-tests.ts` | TWO MJAPI processes + shared Redis (`RUN_CROSS_SERVER=1`, `MJAPI_A_URL`/`MJAPI_B_URL`, `MJ_API_KEY`) — XS1–XS4 cover cache **invalidation** (XS3: metadata, XS4: transaction groups), XS5–XS7 cover **payload materialization** (that cross-server rows arrive as real BaseEntity instances, not prototype-less JSON); **mutates** (touches a query's `Feedback`, always restored) |
| `cache-payload-materialization-tests.ts` | one process + real Redis (`REDIS_URL`) — captures a real cache publish off the wire and replays it as a foreign server; **mutates** (seeds/deletes agent notes) |
| `agent-memory-tests.ts` | live-model gate (`RUN_AGENT_TESTS=1`) |
| `runview-matrix-tests.ts` | running MJAPI + `MJ_API_KEY` — client-first RunView sweep across every entity |
| `ps-inproc-*.ts` / `ps-live-*.ts` | Predictive Studio flows (`PS_INTEGRATION=1`, Python sidecar) |
| `fit-decision-calibration.ts` | a points JSONL, or a labels JSONL plus the database (`.env`) — fits Platt calibrations for any decision use and model; see [Fitting a decision calibration](#fitting-a-decision-calibration) |
| `native-tool-matrix.ts` | LLM provider API keys (`AI_VENDOR_API_KEY__{Anthropic,OpenAI,Gemini}LLM`) — the provider tool-calling probe. **Dry-run by default**; `--live` sends requests. Reports rates, asserts nothing. |

```bash
npx tsx packages/TestingFramework/integration-test-suite/rigs/runview-matrix-tests.ts
```

### Fitting a decision calibration

A decision model's raw probabilities are not calibrated, so a consumer that acts on a threshold
applies a Platt calibration fitted for the exact model and question. The fits live in the model
catalog: `ModelConfiguration.Decision.Calibrations` on the answering model's `MJ: AI Models` row
(`metadata/ai-models/`). `rigs/fit-decision-calibration.ts` makes one for any use and any model:

1. **Collect labelled points**, either way:
   - a **points file**, one per line:
     `{"Use":"conversation-routing","Question":"continues","ModelName":"Jev","ResolvedModel":"typesafe/jev-1.13-20260917","RawProbability":0.82,"Label":true}`
     (optional `Weight`, a repeat count, and `Fold`: give every repeat of one case the same fold);
   - a **labels file** naming decision prompt runs already in the database (production, shadow or
     eval runs): `{"PromptRunID":"…","Question":"continues","Label":true}`, or for a Choice or Score
     `{"PromptRunID":"…","Question":"agent","ExpectedValue":"research"}`. The rig reads each run's
     `Model`, `ResolvedModel` and answer from `MJ: AI Prompt Runs`. A Likelihood is scored on its
     probability, a Choice or Score on its confidence.
2. **Run the rig**, writing outside the repository:
   ```bash
   npx tsx packages/TestingFramework/integration-test-suite/rigs/fit-decision-calibration.ts \
     --labels ~/corpora/routing-labels.jsonl --use conversation-routing \
     --target-prior 0.9 --corpus-label "routing corpus 08dd187a" --out ~/fits/routing-2026-11
   ```
   `--target-prior` re-targets each fit from the corpus's class mix to the one production sees
   (`B' = B + logit(target) − logit(corpus mix)`; a share, or `use=share,…,*=share`). Groups with
   fewer than `--min-points` (30) points, or fewer than `--min-per-class` (5) of either class, are
   refused and listed with the reason.
3. **Read `report.md`**: raw → calibrated balanced accuracy, ECE and Brier, out of fold.
4. **Paste** each model's entries from `calibrations.json` into `Decision.Calibrations` on its
   `metadata/ai-models/` record, replacing any entry with the same `Use`, `Question` and
   `ResolvedModel`. Then set the consumer's threshold on calibrated values, and re-measure.
5. **Bind**, if the model should answer the calibrated uses: once it has fits for conversation
   routing, both agent discovery questions, the memory note gate and duplicate detection, it may be
   bound to the `Calibrated Decision` prompt (`metadata/prompts/.calibrated-decision-prompt.json`).

Refit whenever a model, its pinned version, the question's wording or the state's layout changes.

### Golden-label-quality rig (`rigs/feature-pipelines/`)

`golden-label-quality.ts` labels the job-title golden set with two vendors' models, adjudicates against labeler A and
writes the set with its label-quality record (usage and exit codes in its header; live model calls, capped by
`--max-cost`). The rigs sit outside the package's `tsconfig`, so `pnpm run check:rigs` (`tsconfig.rigs.json`)
type-checks this folder; the package's `pnpm test` runs it too.

## Further reading

- [`docs/README.md`](docs/README.md) — **this suite's documentation home**: comprehensive per-sub-suite docs (cache, data-access, security, writes/transactions, AI, platform — mechanism, per-check inventory, tiers/transports, known pinned gaps) plus the [candidate test-catalog](docs/test-catalog.md)
- **Canon Wave 1b Graph Extraction (`canon-wave1b-extraction` / `IT201` & `canon-wave1b-extraction-live` / `IT202`)**: real-DB deterministic checks (`W1B_1`–`W1B_5`) in [`src/checks/canon-wave1b-extraction.checks.ts`](src/checks/canon-wave1b-extraction.checks.ts) covering model-only concept/edge persistence, zero document-tag leakage into `Synonyms`, adversarial prompt-injection `Status = 'Proposed'` enforcement & edge endpoint validation, `MJ: Content Item Attributes` SHA-256 hash caching, `MaxCostPerRunUSD` cap stop, and unconfigured `GraphStage` skipping across SQL Server and PostgreSQL; plus live-model SG5 parity (`SG5_LIVE`) in [`src/checks/canon-wave1b-extraction-live.checks.ts`](src/checks/canon-wave1b-extraction-live.checks.ts) and recorded Gemini 4 Hydrogen replay in [`src/checks/fixtures/sg5-gemini4-hydrogen-replay.json`](src/checks/fixtures/sg5-gemini4-hydrogen-replay.json).
- [`guides/INTEGRATION_TESTING_QUICKSTART.md`](../../../guides/INTEGRATION_TESTING_QUICKSTART.md) — the full quickstart
- [`guides/testing-framework/README.md`](../../../guides/testing-framework/README.md) — flagship Testing Framework Guide
- [`packages/TestingFramework/README.md`](../README.md) — Testing Framework subsystem root & package catalog
- [`packages/TestingFramework/testing-integration/README.md`](../testing-integration/README.md) — shippable framework API & performance benchmarking engine
- [`packages/TestingFramework/testing-integration/CATALOG.md`](../testing-integration/CATALOG.md) — the living coverage index
- [`plans/integration-test-expansion/framework-restructure-proposal.md`](../../../plans/integration-test-expansion/framework-restructure-proposal.md) — the restructure rationale (executed 2026-07-20)
