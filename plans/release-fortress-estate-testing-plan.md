# Release Fortress: Estate-Wide Multi-Repo Testing, Regression & Release Certification Plan

**Status:** Draft Plan for Team Review (`2026-12-22`)  
**Goal:** Make shipping regressions across MemberJunction Core and all 24+ downstream BizApps nearly impossible by unifying **Integration Testing, Adversarial Security/Pen Testing, UI Regression, and Live AI Agent Benchmarks (`MJ Bench`)** end-to-end on the **MemberJunction Testing Framework**, with mechanical anti-drift gates in Software Factory (`SWF`) and mandatory full-estate certification before every weekly `edge` and `LTS` release.

---

## 1. Locked Architectural Doctrine

1. **100% Native on the MemberJunction Testing Framework:**
   - **Integration & Adversarial Security/Pen Tests** → `MJ: Tests` (`Type: "Integration Test"`, driver: `IntegrationTestDriver`) under `metadata-optional/integration-test/`.
   - **UI Regression Tests** → `MJ: Tests` (`Type: "Computer Use"`, driver: `ComputerUseTestDriver`, plus a thin `PlaywrightTestDriver` plugin bridging existing BizApp Playwright specs into `MJ: Test Runs` / `MJ: Test Suite Runs`) under `metadata-optional/regression-test/`.
   - **AI Agent & Standalone Prompt Benchmarks (`MJ Bench`)** → `MJ: Tests` (`AgentEvalDriver`, `PromptEvalDriver`, `DecisionEvalDriver`, `RubricCalibrationTestDriver`, `MJBenchEngine`) under `metadata/tests/mj-bench/` + immutable git-tracked history in `mj-bench/`.
   - **Zero Loose Test Islands:** Absorb Core MJ's 26 ad-hoc `packages/IntegrationTests/world/*.mjs` scripts and downstream loose scripts into registered `IntegrationTestDriver` bundles so every test across the estate produces unified `MJ: Test Runs`, cost/latency ledgers, and Testing Workbench visibility.

2. **Universal, Immutable, Append-Only Test IDs (Never Delete, Never Reuse):**
   - **Legacy Core MJ IDs preserved untouched:** Existing `IT01`–`IT350` and `T001`–`T193` keep their numbers (zero unnecessary filename churn).
   - **Canonical format for all new Core & BizApp tests:**
     - Integration: `IT-MJ-0351+`, `IT-COMMON-0001+`, `IT-TASKS-0001+`, `IT-COLLAB-0001+`, `IT-COMMUNITY-0001+`, `IT-SALES-0001+`, …
     - UI Regression: `REG-MJ-0194+`, `REG-COMMON-0001+`, `REG-COMMUNITY-0001+`, `REG-SALES-0001+`, …
     - AI Evals (`MJ Bench`): `EVAL-MJ-0001+`, `EVAL-COMMON-0001+`, …
   - **Append-Only Deprecation (Zero Breaking Schema Migration):** Tests are **only ever added**. Retiring a test sets `Status: "Disabled"` (preserving existing `CK_Test_Status` constraint `'Pending' | 'Active' | 'Disabled'`) with `Configuration.deprecatedReason` and optional `Configuration.supersededBy`.
   - **Mechanical Guard:** `npm run check:test-ids` fails closed in CI and SWF if any existing test ID is deleted, renamed, or duplicated.

3. **IT NEVER Tears Down Data + Mandatory Hardcoded RFC-4122 PK UUIDs:**
   - Certification databases (SQL Server and PostgreSQL) are **ephemeral/throwaway** once the full pipeline finishes.
   - Every IT check leaves its created and mutated records in place (`noTeardown: true`) so both human engineers and downstream suites can inspect and build directly on live data.
   - **Hardcoded PK UUIDs:** Every canonical record emitted into `world-manifest.<app>.json` MUST use a **deterministic, hardcoded RFC-4122 primary-key UUID** (validated mechanically), enabling intra-repo and downstream BizApp IT and UI Regression suites to tie straight to upstream records via real foreign keys.
   - **Atomic Cross-Process Fixture Claiming (`world.claim()` / `world.claimGraph()`):** Parallel mutating tests never collide on the same world record. `SuiteFixtureContext` gains an optional `WorldClaimClient` backed by a throwaway-DB claim table using row-level lock-and-skip semantics (`UPDLOCK, READPAST` on SQL Server; `FOR UPDATE SKIP LOCKED` on PostgreSQL; atomic in-memory/file lease adapter for unit/non-DB runs):
     - **Canonical vs. Claimable Separation:** Canonical read-only `Scratch: false` records remain immutable and shared; mutating tests draw from claimable pool records (`available | claimed | mutated | released`).
     - **Post-Mutation Eligibility:** `markMutated()` / `release({ updatedFields })` updates predicate eligibility so subsequent claims never receive invalidated state.
     - **Pool Exhaustion & Related Graphs:** Explicit pool-exhaustion handling (fail fast with typed `WorldPoolExhaustedError` or invoke an optional on-demand `mint` callback) plus atomic multi-entity claiming via `world.claimGraph(...)` so parent/child graphs are claimed together.
   - **`more-cheese` stays separate:** `more-cheese` remains our curated demo database built with `loom` and is not conflated with the IT test world.

4. **Weekly Edge Release Rule — "Unchanged BizApps Skip Publishing, NEVER Skip Testing":**
   - Every weekly `edge` release evaluates all 24 BizApps in topological dependency order:
     - **New commits on `next` since last weekly edge:** Run full IT + UI Regression **and** cut a new weekly `edge` release.
     - **Zero new commits on `next` since last weekly edge:** **Skip publishing a new release**, **STILL RUN full IT + UI Regression** against the new upstream MJ and upstream BizApps. *(An unchanged `bizapps-sales` test catching an upstream regression in Core MJ or `bizapps-common` is one of our highest-leverage safety nets.)*

---

## 2. Live 7-Level OpenApp Dependency DAG (All 24 BizApps)

Derived directly from live `mj-app.json` dependency graphs. Sibling repos at the same topological level execute **in parallel** while enforcing strict level barriers so downstream apps always layer onto verified upstream IT world data:

| Topo Level | Repos (Parallelizable Within Level) | Builds Directly On |
|---:|---|---|
| **L0** | `MemberJunction/MJ` (`core-mj`) | Fresh throwaway SQL Server & PostgreSQL DBs |
| **L1** | `bizapps-common`, `bizapps-sonar` | L0 |
| **L2** | `bizapps-tasks`, `bizapps-contact-center`, `bizapps-voting`, `bizapps-secure-messaging` | L0–L1 |
| **L3** | `bizapps-accounting`, `bizapps-collaboration`, `bizapps-forms`, `bizapps-issues`, `bizapps-planning`, `bizapps-referrals`, `bizapps-tasks-github` | L0–L2 |
| **L4** | `bizapps-caliber`, `bizapps-community`, `bizapps-fpna`, `bizapps-orders`, `bizapps-committees` | L0–L3 (`community` builds on `common+tasks+collab+forms`) |
| **L5** | `bizapps-ats`, `bizapps-contracts`, `bizapps-credentialing`, `bizapps-marketplace` | L0–L4 |
| **L6** | `bizapps-sales` | L0–L5 (`common+tasks+accounting+orders+contracts`) |
| **L7** | `bizapps-marketing` | L0–L6 (`common+sales`) |

```mermaid
flowchart TD
    START["Weekly Edge / LTS Trigger (Build Machine)\nCompute 7-Level OpenApp DAG + Changed-Since-Prior-Edge Set"]
    DB["Provision Throwaway DBs (SQL Server + PostgreSQL)\nNon-Exempt mj_api_svc Login (Native RLS Active)"]
    L0["Level 0: Core MJ\nMigrations -> Metadata -> Full IT-MJ-* + Adversarial Pen-IT (NO teardown)\nEmits world-manifest.core-mj.json (Hardcoded PK UUIDs)"]
    LN["Levels 1..7: All 24 BizApps in Topo-Level Parallel Waves\nInstall App -> Read Upstream Manifests -> Run IT + Pen-IT (NO teardown)\nEven unchanged apps run full tests to catch upstream breaks"]
    BENCH["Full Live MJ Bench v1.0 (All Shipped Agents + Standalone Prompts)\nExports canonical mj-bench/runs/version/*.json + leaderboard delta"]
    UI["Full-Estate UI Regression Suite (Single Populated Estate DB)\nBoot MJAPI + MJExplorer (Web + Electron) -> Run REG-MJ-* + ALL REG-BIZAPP-*\nScript-Lane deterministic first, Computer Use LLM-Lane heal + PlaywrightTestDriver"]
    RECEIPT["Emit SHA-Bound release-cert-receipt.json\nArchive Logs, Receipts, Visual Proof & Manifest -> Discard Throwaway DBs"]
    PUB["Publish Gate (publish.yml): Release Core MJ + ONLY Changed BizApps"]

    START --> DB --> L0 --> LN --> BENCH --> UI --> RECEIPT --> PUB
```

---

## 3. Four-Tier Execution Model (Fast PRs, Thorough Epics, Bulletproof Releases)

| Tier | Trigger | What Runs | Live LLM `MJ Bench`? | Full Downstream Estate? | Target Time / Cost |
|---|---|---|---|---|---|
| **Tier 1: PR & SWF Single-Issue Bug Fix** | Every PR; SWF `BUG_BATCH_TEST_AND_FIX` | Unit tests (`BaseReproRedGreenGate` for bugs) + Deterministic Repo IT + `$0` Run Tape Replay (`RecordedReplayDriver`) + `check:test-ids` + **targeted-only** UI/Pen check ONLY if the diff crosses a UI or resolver/RLS boundary. | **NO** *(kept fast & `$0`)* | **NO** | ~5–15 min · `$0` |
| **Tier 2: SWF Epic Approval Gate** | SWF `EPIC_FEATURE_DELIVERY` PR stacks | **Full 4-Pillar Gate:** Unit + no-teardown Repo IT/Pen (`world-manifest` updated) + **Live UX Regression** (`REG-*` + `BrowserSmokeGateRunner` + `axe-core` WCAG 2.1 AA + `MultimodalVisualEvaluator` light/dark screenshots) + scoped `MJ Bench` if agents/prompts touched + upstream DAG smoke. | **Scoped only** *(if agents/prompts touched)* | **Upstream deps + self** | ~25–60 min · `$1–$10` |
| **Tier 3: Weekly Edge Release Certification** | Weekly `edge.X` cut (mandatory on Build Machine) | `mj test estate-certify --ref next --tier edge --dialects mssql,postgres --bench` across **Core MJ + ALL 24 BizApps** (even unchanged!) + Full-Estate UI Regression + **Full Live `MJ Bench v1.0`** (`Fast` + `Standard`, `k=2`). | **YES — Full `MJ Bench`** (`k=2`) | **YES — ALL 24 tested** *(only changed release)* | ~2–4 hrs · `~$50–$120` |
| **Tier 4: Stable / LTS Release Certification** | Stable `v6.X` / `LTS` release cuts | Everything in Tier 3 + Full Adversarial GraphQL/Pen Sweep + Multi-Config `MJ Bench` (`Fast`, `Standard`, `High Power`, `k=3`) + GitHub Issue HITL Sign-Off. | **YES — Multi-Config `k=3`** | **YES — ALL 24 tested** | ~3–5 hrs · `~$100–$200` |

### `MJ Bench` Natural Variance Calibration & `Inconclusive` Verdict
- **`inconclusive` vs. `regression`:** Provider HTTP `401`/`429`/`5xx`, network timeouts, missing vendor API keys, unexpected model substitution, and judge execution errors are classified as **`inconclusive`** (triggering retry / ops alerting) — **never** mislabeled as a code `regression`.
- **Empirical Variance Calibration (`mj test benchmark --calibrate N`):** Before enforcing `3-pt` headline / `2-pt` critical release-gate drops as blocking, run repeated passes against identical commit, model, and judge configs to measure empirical **mean**, **σ**, **min/max**, and **false-positive rate** at the candidate thresholds.
- **Shadow / Advisory Gate Mode:** Keep `MJ Bench` release-gate thresholds in **shadow/advisory mode** (`--advisory` / `ShadowMode: true`) until empirical calibration validates or tunes the `k` and drop thresholds (wired cleanly into `#8198` `MJBenchEngine` once merged).

---

## 4. Audit Findings Addressed by This Plan

A full read-only audit of Core MJ (`origin/next`), all 30 downstream ecosystem repos, and `MemberJunction/software-factory` surfaced specific concrete gaps that Release Fortress closes directly:

1. **GraphQL Security & Resolver Coverage (`packages/MJServer`):**
   - `ClientToolRequestResolver.ts` ignored `_context` on all 3 operations (fixed in Wave 0/1 Draft PR `#8211`).
   - 68 / 81 GraphQL resolvers lacked direct resolver-level IT/IDOR/FLS wire tests (`10 / 81` had neither unit nor IT stem coverage).
   - **GraphQL DoS / DDoS Protection (Team Input Requested):** Apollo Server currently has no `validationRules` (`depthLimit`, `aliasLimit`, `complexityLimit`), no batch cap, a global `50mb` JSON body limit, and no global `helmet` headers. Rather than unilaterally enforcing strict limits that might trip legitimate Explorer/BizApp queries, we are shipping an **opt-in warn-only telemetry plugin + Team RFC (`guides/GRAPHQL_DOS_PROTECTION_RFC.md`)** first to collect real P99 depth/alias/complexity baselines and align on safe ceilings with the team before enforcing.
2. **Core MJ UI Regression Blind Spots (`metadata-optional/regression-test/`):**
   - 189 `T*` tests exist (`174` replay scripts; 15 missing/quarantined), while **12 Explorer apps** (`rubrics`, `notetaker`, `web-studio`, `theme-studio`, `tour-studio`, `work-queue`, `scheduling-management`, `realtime-recordings`, `login-studio`, `my-connected-accounts`, `feedback`, `field-notes-sample`) and **20 dashboards** have zero dedicated `T*` tests.
   - `docker/regression/scripts/seed-sample-data.cjs` seeds only 1 integration connection and 6 communication logs — completely disconnected from IT data. Wiring `docker/regression/` to consume persisted `world-manifest.json` fixes this permanently.
3. **Downstream BizApps Gaps:**
   - All 24 BizApps currently have `0` Computer Use `REG-*` regression suites; `open-app-template`, `bizapps-ats`, `bizapps-marketplace`, and `bizapps-sonar` have `0` IT files; 13 BizApps have `0` Playwright/E2E tests.
4. **SWF Anti-Drift (2-Axis `Project Type × Diff Surface` Gate):**
   - `DiffToTestObligationGateService` + Pillar 4 (`ui-regression`) mechanically enforce that every future Epic PR updates matching Unit + IT/Security/World + UI Regression tests — while keeping single-issue bug fixes fast and targeted.

---

## 5. Build Engineer Integration & Phase Next (AI Release Engineer Agent)

- **Build Machine Invocation:** A single command (`mj test estate-certify --ref next --tier edge --dialects mssql,postgres --bench`) orchestrates the throwaway SQL Server + PostgreSQL containers, DAG execution, `MJ Bench`, Full-Estate UI Regression, and emits a **SHA-bound `release-cert-receipt.json`**.
- **Two Explicit, Machine-Enforced Release Invariants:**
  1. **Invariant 1 — *Did we test everything we were supposed to test?*** Before execution begins, `mj test estate-certify` resolves an **immutable `release-manifest.json`** (hashed via canonical SHA-256 `ManifestHash`) pinning every participating repo (including unchanged BizApps), exact 40-hex git SHAs, required test suites, AI configurations, and dialects (`mssql`, `postgres`). Completeness is verified independently against:
     - **(a)** the authoritative OpenApp registry / catalog (`--registry-file`),
     - **(b)** `mj-app.json` dependency graph resolution, and
     - **(c)** a **coverage ratchet** against the previous successful certification receipt (`--previous-receipt`), requiring an explicit documented waiver entry for any removed repo, suite, AI config, or dialect.
  2. **Invariant 2 — *Are we releasing exactly what we tested?*** The final `release-cert-receipt.json` binds to `ManifestHash` and proves **100% pass/waived coverage** against the validated manifest. At publish time, **`mj test estate-certify verify-publish --manifest ... --receipt ...`** blocks publishing if any target repo/package SHA or version deviates from the certified manifest or receipt.
- **Release Gate:** `.github/workflows/publish.yml` and `guides/RELEASE_ENGINEERING_RUNBOOK.md` verify a green `release-cert-receipt.json` + `verify-publish` match against the target commit SHA and package versions (with an audited emergency override for P0 hotfixes).
- **Phase Next — Autonomous AI Build & Release Engineer Agent (Weekly Edge + LTS + GitHub Issues HITL):** Because `mj test estate-certify` is 100% deterministic and CLI-driven, our next phase turns Build Engineer into an autonomous AI agent that runs the weekly/LTS certification gauntlet, bisects upstream vs. downstream failures automatically, and opens a structured **GitHub Release Certification Issue** with `MJ Bench` deltas, unified test scorecards, and visual proof — pausing cleanly for authorized HITL `/approve-release` sign-off before tagging and publishing.

---

## 6. Phased Rollout & Active Draft PRs (All Held Unmerged Until End-to-End Verification)

- **Stage A — Wave 0+1 Foundation & Wave 2 Core MJ Completeness:**
  - `MemberJunction/software-factory#251` (`RF-SWF-1` + queued `RF-SWF-2` 2-axis gate) — `DiffToTestObligationGateService`, Pillar 4 `ui-regression`, `world-manifest` validation, `*.checks.ts` red→green.
  - `MemberJunction/open-app-template#32` (`RF-TPL-1`) — Canonical `IT-SAMPLE-0001` / `REG-SAMPLE-0001` starter, `world-manifest`, `check:test-ids`.
  - `MemberJunction/MJ#8211` (`RF-MJ-1a`) — `ClientToolRequestResolver` P0 fix, 10 untested resolvers, warn-only GraphQL DoS telemetry + Team RFC, `check:test-ids`.
  - `MemberJunction/MJ#8212` (`RF-MJ-1b` + queued `RF-MJ-1c` RFC-4122 UUIDs & topo-level parallelism) — `WorldManifest` composer, no-teardown `IntegrationTestDriver`, `PlaywrightTestDriver`, 26 absorbed world modules, `docker/regression` `{{world.*}}`, `mj test estate-certify`.
  - Wave 2 (`RF-MJ-2`, `RF-MJ-3`) — 81/81 GraphQL resolver Pen-IT ratchet + 15 missing replay scripts + 12 zero-coverage apps + 20 dashboards.
- **Stage B — 4-Level Vertical Proof (`L0 core-mj → L1 common → L2 tasks → L3 collaboration+forms → L4 community`):** Proven end-to-end on `m4max` (SQL Server + PostgreSQL).
- **Stage C — Cross-Hardware Proof on M5 + Brutal `Opus 5.6` Goal-Fulfillment Audit:** Run the perfected vertical chain headless on separate M5 hardware, audit honestly for any remaining blind spots, and iterate until spotless.
- **Stage D — Topological-Level Parallel Fan-Out Across All Remaining BizApps:** Apply the proven pattern level-by-level across the remaining 19 BizApps, run full-estate certification, and review with the team before merging.
