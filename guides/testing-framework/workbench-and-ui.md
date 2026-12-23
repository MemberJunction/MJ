# Testing Workbench & UI Tour

> **Testing Framework Guide:** [Hub](README.md) · **Workbench & UI Tour** · [Agent Evals & MJ Bench](agent-evals-and-mj-bench.md) · [Computer Use & Regression](computer-use-and-regression-testing.md) · [Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)  
> **Packages:** [TestingFramework](../../packages/TestingFramework/README.md) · [`@memberjunction/ng-testing`](../../packages/Angular/Generic/Testing/README.md) · [`@memberjunction/ng-rubrics`](../../packages/Angular/Generic/rubrics/README.md) · [`@memberjunction/testing-engine-base`](../../packages/TestingFramework/EngineBase/README.md)

This visual tour covers every navigation surface, inspector drawer, and entity form in the MemberJunction **Testing** application. Every view label, button, filter, and status indicator below reflects the real Angular templates in `packages/Angular/Explorer/dashboards/src/Testing/`, `packages/Angular/Explorer/core-entity-forms/src/lib/custom/{Tests,Rubrics}/`, and `packages/Angular/Generic/rubrics/`.

---

## Single-Level Navigation Architecture

The **Testing** application exposes a single, flat top-level navigation bar (`metadata/applications/.testing-application.json`) with `7` focused views — eliminating duplicate nested tab strips:

| # | App Nav Item | Resource Component | Purpose |
|---|---|---|---|
| 1 | **Overview** | `TestingDashboard` | Executive command center: configured-only Pipeline pill bar, 5 KPI tiles, Active Canary card (when running), Live Activity, Recent Runs, Suite Health, and Alerts. |
| 2 | **Explorer** | `TestingExplorerResource` | Browse, search, filter, and create Test Suites & Tests, plus **Import / Export** for Harbor task bundles. |
| 3 | **Runs** | `TestingRunsResource` | Execution history with wired `Show: Status / Human / Auto` display toggle and integrated slide-in inspector (`Details`, `Run Tape`, `Replay Diff`, `Promote`). |
| 4 | **Benchmarks** | `TestingBenchmarksResource` | Generic benchmark leaderboard & target heatmap (`MJ Bench v1.0` auto-loaded via `Testing.GetBenchmarkLeaderboard`, plus live database suite runs) and suite-scoped **Suite Matrix & Pareto**. |
| 5 | **Analytics** | `TestingAnalyticsResource` | Historical Pass Rate, Run Volume, Score, and Cost trends, formatted `Rubric Score Trend` & criterion failure-rate table, hotspots, and version comparison. |
| 6 | **Review & Judges** | `TestingReviewResource` | Human Review Queue, Review History, `Judges & Calibration` (`Judge Calibration & Disagreements` + `Confusion Matrix`), and `Rubric Comparison Matrix`. |
| 7 | **Canaries** | `TestingCanariesResource` | Production A/B canary monitor (`MJ: Split Tests` + `AIExperimentInterceptor`) with Bayesian posterior `P(B > A)`, SRM alerts, denominator policy toggle, and one-click loss promotion. |

> [!NOTE]
> **Feature-Gated `Eval Architect`:** When durable server-side Eval Architect proposal storage is enabled (`ArchitectDataAvailable === true`), the **Eval Architect** button, right-side proposal review drawer (`mj-eval-proposal-review`), Overview proposal queue card, and pipeline stage automatically appear. When unconfigured, those surfaces stay hidden so no permanently unavailable controls clutter the workspace.

---

## Testing App Surfaces

### 1. `Overview` (`TestingDashboard`)

The executive command center (`TestingDashboardTabComponent`) surfaces only active, configured telemetry at a glance:

![Testing Workbench Overview](assets/workbench-overview.png)

- **Header Chrome:** Title `Testing Workbench`, subtitle `AI agent & prompt evaluation command center`, **`Refresh`**, and **`Run Test`** (plus active run counter badge and **`Eval Architect`** button when enabled).
- **Pipeline Pill Bar (`mj-eval-flywheel-widget`):** Displays configured stages (`Offline Matrix`, `Judges & Calibration`, `Live Canary`, plus `Prod Runs` / `Eval Architect` when active) with a **`Pipeline Details`** toggle that expands the `Pipeline Summary` breakdown.
- **KPI Tiles (`5`):** `Active Tests`, `Pass Rate`, `Total Cost`, `Avg Duration`, `Pending Review`.
- **Active Canary Card (conditional):** Renders full-width whenever at least one live canary is running, with `Evaluated` / `Full Cohort` denominator toggle, `P(B > A)`, `WorkQueue Lag`, `Loss / Actionable`, and **`Pause`**, **`Diagnostics`**, **`Promote Loss`** actions.
- **Activity & Lower Grid:** Live Activity strip, `Recent Runs` (in-progress runs show `"In progress"` / `"—"` instead of `0%`), `Suite Health`, and `Alerts`.

### 2. `Explorer` (`TestingExplorerResource`) & Harbor Import / Export

Browse and manage test suites and individual tests from a single split-pane catalog (`TestingExplorerComponent`).

![Testing App Test Explorer](assets/explorer-test-explorer.png)

- Header **`Test Explorer`**, live count badge, **`Import / Export`** (Harbor task bundle modal), **`New Suite`**, and **`New Test`** buttons.
- `mj-left-nav` rail switching between **`Test Suites`** (quick actions: `Run Suite`, `Results`, `Edit`) and **`Tests`** (quick actions: `Run`, `History`, `Edit`), with full-width pass-rate/score preview bars.
- Slideout **`Create Test`** / **`Create Test Suite`** drawer for rapid metadata authoring.

Clicking **`Import / Export`** opens the slide-panel Harbor task bundle preview (`mj-harbor-import-preview`) for Contract C/S-1 bundles without occupying a dedicated top-level navigation tab:

![Testing App Harbor Import Preview](assets/workbench-harbor.png)

- Paste the JSON output of `mj harbor import <path> --json` and click **`Preview Bundle`** to inspect `taskDigestSha256` (with **`Copy`**), `Network Policy`, `Timeout`, `Bundle Size`, `Sandbox Image Digest`, `Validation Findings`, `Bundle Files`, `Target MJ: Tests Mapping`, and `Reward Parser`.

### 3. `Runs` (`TestingRunsResource`)

Unified execution history and evidence investigation workspace (`TestingRunsComponent`).

![Testing App Runs and Evidence Inspector](assets/workbench-runs-evidence.png)

- **Toolbar & Filters:** Status chips (`all`, `running`, `passed`, `failed`, `error`), time range select (`Today`, `This Week`, `This Month`, `Last 90 Days`), search box (`Search by test name...`), and the wired **`Show: Status | Human | Auto`** (`<app-evaluation-mode-toggle>`) preference control persisted via `UserInfoEngine`.
- **Stat Tiles (`4`):** `Total Runs`, `Pass Rate`, `Avg Duration`, `Total Cost`.
- **Null-Safe `Running` State:** In-progress runs display `"In progress"` / `"—"` rather than coercing `null` scores to red `0%`.
- **Slide-In Inspector (`4` tabs):** Clicking any run opens the right inspector panel (no premature trace fetch or permission error banner on initial page load):
  - **`Details`:** Score, Duration, Cost, Started, Evaluation badges, Execution Context (`Machine & User`), and inline Human Feedback (1–10 rating, Yes/No correctness, comments, **`Submit Feedback`**).
  - **`Run Tape` (`mj-run-tape-viewer`):** Deterministic step trace with **`Proof Mode: ON`** / **`PII Redacted`** toggle, fidelity pills, step list (`Diff` / `Raw JSON`), **`Fork From Step N`**, and **`Promote to MJ: Test`**.
  - **`Replay Diff` (`mj-replay-diff-timeline`):** Compare original vs. forked decision outcomes at `$0` external side-effect cost.
  - **`Promote` (`mj-test-promotion-dialog`):** Convert a verified Run Tape into a reusable `MJ: Tests` record with provenance digest and cohort assignment.

![Replay Decision-Fork Diff Timeline](assets/workbench-replay-diff.png)

Controls on **`Replay Decision-Fork Diff Timeline`** include `Fork at step`, `Model Override ID`, `Prompt Override ID`, `Policy Override ID`, `Skill IDs (comma)`, **`Run Decision Fork`**, **`Promote Fork`**, `Show unchanged steps`, and `Filter`, displaying side-by-side **Original Output** vs. **Forked Output** columns.

### 4. `Benchmarks` (`TestingBenchmarksResource`)

Generic, metadata-driven benchmark comparison workspace (`TestingBenchmarksComponent`) with two views: **`Leaderboard & Heatmap`** and **`Suite Matrix & Pareto`**.

![Testing App Benchmarks Leaderboard and Heatmap](assets/workbench-mj-bench.png)

- **Header:** Title `Benchmarks`, subtitle `Compare AI configurations, models, and versions across benchmark definitions and suites`, **Benchmark Definition selector** (defaults to `MJ Bench v1.0`, alongside `Live Suite Runs (Database)` and any custom benchmark definitions), **`Import JSON`**, and **`Refresh`**.
- **Automatic Server Loading (`Testing.GetBenchmarkLeaderboard`):** Opening `Benchmarks` automatically loads available benchmark definitions and live database suite aggregations from MJAPI — zero manual JSON pasting required (manual **`Import JSON`** remains available for ad-hoc local artifacts):
  - **Discovery & Deployment Config:** MJAPI locates definitions in `mj-bench/definitions/*.json` (or an explicit directory configured via the `MJ_BENCH_DIR` environment variable in containerized/npm deployments).
  - **Per-Definition Artifacts:** Each definition resolves its leaderboard from explicit `leaderboardPath` / `historyPath` fields in the definition JSON or from `leaderboard/<definition-id>/latest.json` (and `history.json`). When no artifact exists for a selected repository definition, the server returns `Source: 'none'` with a warning banner rather than falling back to unrelated data.
  - **Comparable Live-DB Ranking:** The `Live Suite Runs (Database)` option scores configurations strictly over the intersection of suites executed by every compared configuration. If configurations ran disjoint suites, headline ranks (`—`) and Pareto optimality are disabled with an explanatory warning banner.
- **`Leaderboard & Heatmap` View:**
  1. **`Overall Leaderboard`:** Sortable columns (`Rank`, `AI Configuration`, `Version`, `Intelligence`, `Pass^k`, `p50 Latency`, `p95 Latency`, `Total Cost`, `Value`, plus `Pareto Optimal` pills).
  2. **`AI Configuration × Target Heatmap`:** Matrix across all targets with a pillar filter dropdown (`All Pillars` or individual pillars).
  3. **`MJ Version Regression Trendline`:** SVG polyline chart (shown when multi-version history exists) with **`Intelligence`** / **`Pass^k`** toggle.

Switching to **`Suite Matrix & Pareto`** scopes both the Pareto frontier and the per-test execution matrix strictly to **one selected suite** so configurations and versions are compared apples-to-apples:

![Testing App Benchmarks Suite Matrix and Pareto Frontier](assets/workbench-matrix-pareto.png)

- **Suite Selector:** Pick any suite with completed runs (e.g. `MJ Bench — Sage`) to compare AI configurations (`Standard`, `Fast`, versions) strictly within that suite.
- **Top Card — `Cost vs. Accuracy Pareto Frontier` (`mj-pareto-frontier-widget`):** Interactive scatter plot with `pass@k` buttons, `3D Latency`, `Show Dominated` / `Hide Dominated`, and `Labels`.
- **Bottom Card — `Execution Matrix` (`mj-test-results-matrix`):** Per-test pass/fail outcomes across AI configurations and suite runs, labeling columns with configuration badges (`Standard`, `Fast`) and pass rates rather than raw timestamps alone.

### 5. `Analytics` (`TestingAnalyticsResource`)

Historical trend, rubric score, and hotspot analysis (`TestingAnalyticsComponent`).

![Testing App Analytics](assets/workbench-analytics.png)

- **`Trend Overview` (2-column charts):** `Pass Rate Trend`, `Run Volume` (stacked Passed / Failed / Skipped), `Score Trend`, and `Cost Trend`.
- **`Rubric Score Trend` & `Criterion Failure Rates`:** Clean aggregated score bar chart with formatted timestamps (`MMM d, HH:mm`) paired with a compact per-criterion failure-rate table (`Criterion`, `Failure Rate`, `%`), with clickable score-trend bars opening the latest run.
- **`Insights` (3-column lists):** `Top Failing Tests`, `Slowest Tests`, and `Most Expensive Tests`.
- **`Score Distribution` & `Version Comparison`:** Horizontal score buckets and `Version`, `Date`, `Tests`, `Pass Rate`, `Cost` summary table.

### 6. `Review & Judges` (`TestingReviewResource`)

Unified human review queue and automated judge alignment workspace (`TestingReviewComponent`).

![Testing App Review and Judges Calibration](assets/workbench-judges-calibration.png)

- **KPI Row (`4` tiles):** `Pending Review`, `Reviewed`, `Avg Rating`, `Agreement Rate`.
- **Three Sub-Views:**
  1. **`Review Queue`:** Accordion items with 1–10 rating circles, **`Correct`** / **`Incorrect`**, notes, **`Submit`**, **`Skip`**, plus the **`Human vs Auto Agreement`** donut card (shown when human reviews exist).
  2. **`History`:** Searchable, sortable (`Date`, `Rating`, `Test Name`) log of completed human reviews.
  3. **`Judges & Calibration`:** Side-by-side **`Judge Calibration & Disagreements`** (`mj-judge-calibration-widget` with `Balanced Agreement`, `Cohen's κ`, `Pearson r`, `Spearman ρ`, `Mean |Δ|`, persisted `DJ Pass Threshold` slider, and `Confusion Matrix`) alongside **`Rubric Comparison Matrix`** (`mj-rubric-comparison-matrix` comparing evaluator criteria and rationales per subject evaluation) and **`Rubric Version Board`**.

### 7. `Canaries` (`TestingCanariesResource`)

Production A/B canary management built on `MJ: Split Tests` and `AIExperimentInterceptor` (`TestingCanariesResourceComponent`).

![Testing App Live Canaries](assets/workbench-live-canaries.png)

- **Canary Picker:** Dropdown of configured `MJ: Split Tests` experiments (prompts you to create one via **`Canary via Split Test`** on a Test Suite when none exist).
- **`mj-ai-canary-panel`:**
  - Status badge showing **`Kill-Switch Armed (BypassCache: true)`** while running.
  - Lifecycle buttons: **`Activate Canary`**, **`Pause & Fallback`**, **`Resume Canary`**.
  - Conditional **`Pre-Sampling SRM Alert`** banner with **`Inspect SRM`**.
  - **`Denominator Policy:`** toggle between **`Evaluated (WorkQueue Scored)`** and **`Full Cohort (All Exposed)`**.
  - KPIs: `Posterior P(B > A)`, `Evaluated Lift` / `Full Cohort Lift`, `WorkQueue Lag`, and `Cost / 1k Runs (B)`.
  - Variant telemetry cards (`Challenger` vs. `Control` traffic split, evaluated score bar, assigned/eval counts, `p50 / p95`, error rate) and **`Losing Live Runs → Promote to MJ: Tests`** table with **`+ Promote → Test`** buttons.

---

## Entity Forms Reference

### `MJ: Tests` Form (`7` tabs)

Header actions: **`Run Test`**, **`Refresh`**. Sticky bottom save bar appears when dirty (**`Save changes`**, **`Discard`**). Keyboard shortcuts `1–7` switch tabs.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | `Test Information` grid; `Test Definition` JSON viewer with sub-tabs `Input Definition`, `Expected Outcomes`, `Configuration`, `Tags`. |
| 2 | **`Configuration`** | `Details` (Name, Description, Status, Rubric, Test Type, Tags chip editor); `Execution Settings` (Priority, Repeat Count, Estimated Duration, Estimated Cost, Max Execution Time); editable JSON editors (`Input Definition (JSON)`, `Expected Outcomes (JSON)`, `Configuration (JSON)`); read-only metadata. |
| 3 | **`Rubrics & Judges`** | Focused Rubric Picker & summary view: `Rubric Version Pin Picker` (`mj-rubric-version-board`), **`Edit Rubric`** link to `MJ: Rubrics`, **`Version Diff`**, **`Quick Publish`**, compact **`Active Rubric Criteria`** summary table (`Criterion`, `Key`, `Weight`, `Gate`), and **`DecisionJudge ↔ LLMJudge ↔ Human Matrix`** (for a selected `Subject Evaluation`). |
| 4 | **`Runs`** | Run list with `<app-evaluation-mode-toggle>` (`Show: Status / Human / Auto`), badge count, evaluation pills, `mj-entity-link-pill` navigation, and **`Replay & Promotion`** (`Run Tape Viewer` + `Promote Run to Test`). |
| 5 | **`Test Suites`** | Parent suites list with badge count and Sequence numbers. |
| 6 | **`Analytics`** | Time range (`7 Days`, `30 Days`, `90 Days`, `All Time`), **`Export CSV`**, KPI cards, `Daily Performance` table, and `Performance by Suite` cards. |
| 7 | **`Config JSON`** | Read-only `Typed Configuration JSON` view. |

![MJ Tests Form Rubrics and Judges Tab](assets/form-test-rubrics-judges.png)

### `MJ: Test Suites` Form (`7` tabs)

Header actions: **`Canary via Split Test`** (opens Draft dialog with **`Create Canary Draft`** / **`Cancel`**), **`Export ▾`** (**`Export Suite Runs (CSV)`** + **`Harbor Import / Export`** modal), **`Run Suite`**, **`Refresh`**.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | `Details` (Name, Description, Status, Rubric, Parent Suite, Tags); `Execution Settings` (`Max Execution Time`); read-only metadata. |
| 2 | **`Suite Rubric`** | Toolbar (**`Version Diff`**); `Suite Default Rubric Version Board`; conditional read-only `Suite Default Rubric Preview` (`mj-rubric-builder`); conditional `Rubric Version Diff`; **`Execution Policy & Budget Controls`** (`Default Trials`, `Max Concurrency`, `Budget Cap (USD)`, `Fail Fast`); **`Quality Gates`** (`Min Pass Rate (0–1)`, `Max Mean Latency (ms)`, `Max Cost / Run (USD)`, `Require Zero Gate Failures`); **`Live Canary Template`** (`Default Traffic (%)`, `Min Sample / Variant`, `Auto-Pause on Regression`); **`Eval Architect Configuration`** (`Enable Eval Architect`, `Cadence`, `Source Retention (days)`); **`Cohort & Rubric Inheritance`** (filters `All`, `Active`, `HeldOut`, `Calibration`; per-member rubric dropdown + **`Reset`** + cohort select). |
| 3 | **`Tests`** | **`Add tests`** picker dialog + CDK drag-to-reorder suite member list with inline remove confirmation. |
| 4 | **`Runs`** | Suite run list with `<app-evaluation-mode-toggle>`, badge count, eval metrics row, and tags. |
| 5 | **`Analytics`** | Sub-nav views: **`Summary`** (KPIs + `Run History` table), **`Matrix`** (`Test Results Matrix` with filter, sort, **`Export`**), and **`Chart`** (`Test Results Flow` D3 visualization); shared collapsible `Filters` (`Time Range`, `Filter by Tag`). |
| 6 | **`Compare`** | Auto-loaded `Run A (Baseline)` vs. `Run B (Compare)` run cards (with clear loading/empty states), summary cards (`Pass Rate Change`, `Duration Change`, `Improved`, `Regressed`), and `Test-by-Test Comparison` table. |
| 7 | **`Config JSON`** | `Typed Configuration JSON` with **`Copy JSON`**. |

> [!WARNING]
> On **`MJ: Test Suites` → `Suite Rubric`**, changing a member test's rubric dropdown updates **`MJ: Tests.RubricID` globally** across all suites and standalone runs — it is not a suite-scoped override.

![MJ Test Suites Form Suite Rubric Tab](assets/form-test-suite-rubric.png)

![MJ Test Suites Form Compare Tab](assets/form-test-suite-compare.png)

### `MJ: Test Runs` Form (`5` tabs, plus conditional `Log` = up to `6`)

Header actions: **`Re-run`**, **`Refresh`**, metrics bar (`Started`, `Duration`, `Score`, `Checks`, `Cost`), and inline Tags editor.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | Result Hero (`TEST <STATUS>`), `Check Results` (when present), and `Data Comparison` (`Input`, `Expected`, `Actual` JSON viewer). |
| 2 | **`Details`** | Details grid (`Test Run ID`, `Test`, `Target Type`, `Started At`, `Completed At`, `Duration`), conditional `Error Message`, and conditional `Result Details`. |
| 3 | **`AI Runs`** | Linked `AI Agent Runs` and `AI Prompt Runs` (with combined badge count). |
| 4 | **`Feedback`** | Human reviewer cards (rating stars/10, verdict, `CorrectionSummary`). |
| 5 | **`Execution`** | `<mj-execution-context>` (machine, run-by user, context JSON). |
| 6 | **`Log`** *(conditional on `record.Log`)* | `Execution Log` with **`Copy`** button and read-only code editor. |

![MJ Test Runs Form Overview Tab](assets/form-test-run-overview.png)

### `MJ: Test Suite Runs` Form (`5` tabs)

Header actions: **`Re-run Suite`**, **`Refresh`**, metrics bar (`Duration`, `Pass Rate`, `Total Cost`, `Started`), results summary (`Passed`, `Failed`, `Errors`, `Skipped`, `Total`), and inline Tags editor.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | Result Hero (`SUITE <STATUS>`), evaluation summary cards (`Human Feedback`, `Auto Evaluation`, `Execution`), `Needs Review` list, and running progress notice. |
| 2 | **`Test Runs`** | `<app-evaluation-mode-toggle>`, status filter buttons (`All`, `Passed`, `Failed`, `Error`), **`Export CSV`**, expandable rows with `Quick Feedback` (1–10 rating, Yes/No/Not Sure, comments, **`View Full Details`**, **`Save`** / **`Update`**). |
| 3 | **`Details`** | `Run Information` grid (`Run ID`, `Test Suite`, `Status`, `Run By`, `Started At`, `Completed At`, `Environment`, `Trigger Type`, `Git Commit`, `Agent Version`). |
| 4 | **`Analytics`** | `Summary Statistics` cards (`Passed`, `Failed`, `Avg Score`, `Avg Duration`, `Total Cost`) and `Test Results` table. |
| 5 | **`Execution`** | `<mj-execution-context>`. |

![MJ Test Suite Runs Form Overview Tab](assets/form-test-suite-run-overview.png)

### `MJ: Rubrics` & `MJ: Rubric Versions` Forms (`left-nav` layout)

Unlike the horizontal-tabbed Testing forms, both rubric forms use `Layout: 'left-nav'` via `BaseFormPolicy`.

- **`MJ: Rubrics` Form (`RubricFormPolicy`):**
  - **`Author`** (`rubric-author`) — **`Start new draft`** button (when editable & no draft exists) plus `<mj-rubric-builder>`.
  - **`Details`** — `Name`, `Description`, `CategoryID`, `Status`, timestamps.
  - **`Versions`** (`rubric-versions`) — `<mj-rubric-version-board>`.
  - **`Version diff`** (`rubric-diff`) — `<mj-rubric-version-diff>`.
  - **`Publish`** (`rubric-publish`) — `<mj-rubric-publish-dialog>` (or **`Start new draft`**).
  - Collapsed related-entity panels: `Tests`, `Rubric Versions`, `Test Suites`, `AI Agent Rubrics`.

![MJ Rubrics Form Author Panel with RubricBuilder](assets/form-rubric-author.png)

- **`MJ: Rubric Versions` Form (`RubricVersionFormPolicy`):**
  - Displays human-readable tab title `<Rubric Name> v<Major>.<Minor>.<Patch>` (e.g. `Assistant reply v1.0.0`).
  - **`This version`** (`rubric-version-summary`) — `<mj-rubric-version-host>` showing `Rubric Version · <x.y.z>` cleanly when viewing a single version (and `Rubric version diff` only when comparing against a base version).
  - **`Details`** — `RubricID`, `MajorVersion`, `MinorVersion`, `PatchVersion`, `Status`, `BasedOnVersionID`, `Instructions`, `PassThreshold`, `MinimumCompleteness`, `NotApplicablePolicy`, `ScoreDisplayMin`, `ScoreDisplayMax`, `RequestedBump`, `ComputedBump`, `AppliedBump`, `ChangeSummary`, `ChangeDetails`, `ContentHash`, `ScoringHash`, `PublishedAt`, `PublishedByUserID`, `RetiredAt`, timestamps.
  - Collapsed related-entity panels: `Rubric Bands`, `Rubric Criteria`, `Rubric Versions`, `Rubric Evaluations`.

![MJ Rubric Versions Form Detail Panel](assets/form-rubric-version-detail.png)

### `RubricBuilder` (`<mj-rubric-builder>`)

`RubricBuilder` uses a **single-page stacked card layout** (no tabs):

1. **Header card** (`Rubric author`): version switcher (`Published <x.y.z>`, `Draft` / `Draft (next <x.y.z>)`) and computed semver bump pill.
2. **`Criteria` card:** **`Add group`** and **`Add criterion`** buttons; ordered nodes with Name, Key, Type, Parent, Weight, Scale, Quality gate + Minimum, Scale anchors, Description, Guidance, Rollup, Advisory, Evidence required, Rationale required, Delete, and Not applicable.
3. **`Bands` card:** **`Add band`** button; removed-in-draft notices; band rows (Label, Min, Max, Tone, Sequence, Delete).
4. **`Live scoring` card:** `Simulated score` readout with **`Simulate Meets`** and **`Simulate Miss`** preview buttons.

Next: **[Agent Evals & MJ Bench](agent-evals-and-mj-bench.md)** for worked driver examples, rubric authoring, and release benchmarking.
