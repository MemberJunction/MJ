# Testing Workbench & UI Tour

This visual tour covers every navigation surface, tab, drawer, and entity form in the MemberJunction **Testing** application. Every tab name, button label, filter, and status indicator below reflects the real Angular templates in `packages/Angular/Explorer/dashboards/src/Testing/`, `packages/Angular/Explorer/core-entity-forms/src/lib/custom/{Tests,Rubrics}/`, and `packages/Angular/Generic/rubrics/`.

---

## Navigation Architecture: App Nav vs. Unified Workbench

It helps to distinguish the **Testing App** left navigation from the **Unified Workbench** tabs inside its default screen:

- **Testing App `DefaultNavItems` (`5` items)** — defined in `metadata/applications/.testing-application.json`:
  1. **Overview** → `TestingDashboard` (default landing view; hosts the **8-tab** Unified Workbench below)
  2. **Explorer** → `TestingExplorerResource` (`app-testing-explorer`, browse/create suites and tests)
  3. **Runs** → `TestingRunsResource` (`app-testing-runs`, standalone runs view)
  4. **Analytics** → `TestingAnalyticsResource` (`app-testing-analytics`, standalone analytics view)
  5. **Review** → `TestingReviewResource` (`app-testing-review`, standalone human review queue)
- **Unified Workbench (`TestingDashboardComponent` — `8` tabs + `Eval Architect` drawer)**:
  - **Header Chrome:** Title `Testing`, subtitle `Unified Workbench — closed-loop flywheel, matrix, replay, calibration, live canaries, and Harbor`, live `mj-stat-badge` showing active run count when `> 0`.
  - **Header Actions:**
    - `<app-evaluation-mode-toggle>` (`Show:` with toggles `Status`, `Human`, `Auto` — at least one must remain enabled).
    - **`Eval Architect`** button — toggles the right-side copilot drawer.
    - **`Reset Layout`** button — restores default preferences, filters, split-pane sizes, drawer width, and returns to the `Overview` tab.
  - **Active Runs Banner:** Appears above tabs whenever runs are executing, with a **`View`** button opening `<app-test-run-dialog>` inside `mj-slide-panel`.

---

## Testing Workbench — All 8 Tabs & `Eval Architect` Drawer

### 1. `Overview` (`dashboard`)

The executive command center for the closed-loop eval flywheel (`TestingDashboardTabComponent`, hosted with `ShowWorkbenchIntelligence="true"` and `HideToolbar="true"`).

![Testing Workbench Overview](assets/workbench-overview.png)

- **Flywheel Pill Bar (`mj-eval-flywheel-widget`):** `5` stage pills — `Prod Runs`, `Eval Architect`, `Offline Matrix`, `Judges & Calibration`, `Live Canary` — plus toggle button **`Executive Loop View (<pct>% | —)`** / **`Hide Topology`**.
- **KPI Tiles (`5`):** `Active Tests`, `Pass Rate`, `Total Cost`, `Avg Duration`, `Pending Review`.
- **Intelligence Grid (`4` cards):**
  1. **Cost vs. Accuracy Pareto Frontier** (`mj-pareto-frontier-widget`): interactive SVG scatter + frontier line with `pass@k` buttons (when `> 1` value of `k`), `3D Latency`, `Hide Dominated` / `Show Dominated`, and `Labels`.
  2. **Live AI Canary** (`mj-canary-health-widget`): denominator toggle **`Evaluated`** / **`Full Cohort`**, SRM alert banner, `P(B > A)`, `WorkQueue Lag`, `Loss / Actionable`, and actions **`Activate`** / **`Pause`** / **`Resume`**, **`Diagnostics`**, **`Promote Loss`**.
  3. **Judge Calibration & Disagreements** (`mj-judge-calibration-widget`): **`Confusion Matrix`** and **`Re-Calibrate Fit`** buttons; KPIs `Balanced Agreement`, `Cohen's κ`, `Pearson r`, `Spearman ρ`, `Mean |Δ|`; threshold slider (`0.05–0.95`); optional 2×2 TP/FP/FN/TN matrix; Disagreement Queue filters (`All`, `Flagged (n)`, `Open`, `High Δ`).
  4. **Eval Architect Proposal Queue** (`mj-eval-architect-queue-widget`): **`Review Batch (n)`**, **`Reset`**, search box, severity chips, and `Origin:`, `Kind:`, and `Status:` selects.
- **Activity & Lower Grid:** Live Activity card (`N test(s) running` / `No tests currently running`), `Recent Runs`, `Suite Health`, and `Alerts`.

### 2. `Runs & Evidence` (`runs`)

Split-pane investigation workspace (`54%` default split, resizable `30–72%`). The tab label also displays a dynamic warning badge count while tests are running.

![Testing Workbench Runs and Evidence](assets/workbench-runs-evidence.png)

- **Left Pane (`app-testing-runs`):**
  - Filter bar: status chips (`all`, `running`, `passed`, `failed`, `error`), time select (`Today`, `This Week`, `This Month`, `Last 90 Days`), search input (`Search by test name...`).
  - `4` stat tiles: `Total Runs`, `Pass Rate`, `Avg Duration`, `Total Cost`.
  - Runs table columns: `Test Name`, `Evaluation`, `Score`, `Duration`, `Cost`, `Started`, `Actions` (`View details`, `Re-run test`).
  - Slide-in detail panel with `Evaluation`, `Execution Context`, and `Human Feedback` (1–10 rating, Yes/No correctness, comments, **`Submit Feedback`**).
- **Right Pane (`evidence-pane`):**
  - Sub-nav buttons: **`Run Tape`**, **`Replay Diff`**, **`Promote`**, plus the run picker (`Select an AI run…`).
  - **`Run Tape` (`mj-run-tape-viewer`):** Header `Run Tape Evidence`, **`Proof Mode: ON`** / **`PII Redacted (N hits)`** toggle, fidelity pills, optional **`Fork From Step N`** and **`Promote to MJ: Test`**, split-pane `Execution Tape (N)` step list, and step detail (`Diff` / `Raw JSON`), plus **`Reset Layout`**.
  - **`Replay Diff` (`mj-replay-diff-timeline`):** Compare original vs. forked decision outcomes without touching external systems.
  - **`Promote` (`mj-test-promotion-dialog`):** Turn a verified Run Tape into a reusable `MJ: Tests` record with form fields (`Test Name`, `Description`, `Status`, `Target Test Suite`, `Cohort`, `Weight`, `Blocking Gate`, `Advisory Only`, `Tags (comma-separated)`), provenance block (`Source Digest`, `Redaction Profile`, `FLS Omitted Fields`), and **`Confirm Promote`** / **`Cancel`**.

![Replay Decision-Fork Diff Timeline](assets/workbench-replay-diff.png)

Controls on **`Replay Decision-Fork Diff Timeline`** include `Fork at step`, `Model Override ID`, `Prompt Override ID`, `Policy Override ID`, `Skill IDs (comma)`, **`Run Decision Fork`**, **`Promote Fork`**, `Show unchanged steps`, and `Filter`, displaying side-by-side **Original Output** vs. **Forked Output** columns.

### 3. `Analytics` (`analytics`)

Historical trend and hotspot analysis (`TestingAnalyticsComponent`).

![Testing Workbench Analytics](assets/workbench-analytics.png)

- **Conditional `Rubric scores` section:** Appears when rubric trend or failure-rate data exists, keyed by `CriterionKey`, with **`Open run`** links.
- **`Trend Overview` (2-column charts):** `Pass Rate Trend`, `Run Volume` (stacked Passed / Failed / Skipped), `Score Trend`, and `Cost Trend`.
- **`Insights` (3-column lists):** `Top Failing Tests`, `Slowest Tests`, and `Most Expensive Tests`.
- **`Score Distribution`:** Horizontal bar breakdown.
- **`Version Comparison` table:** `Version`, `Date`, `Tests`, `Pass Rate`, and `Cost`.

### 4. `Matrix` (`matrix`)

Multi-run and multi-trial comparison view combining Pareto optimization with per-test trial reliability metrics.

![Testing Workbench Matrix and Pareto Frontier](assets/workbench-matrix-pareto.png)

- **Top Card — `mj-pareto-frontier-widget`:** Bound to `MaxExecutedTrials` and your persisted `PassK` selection so you can compare configurations across cost, accuracy, and optional latency.
- **Bottom Card — `mj-test-results-matrix` (`ShowTrialMetrics="true"`):** Displays `Test`, optional `pass@k`, `pass^k`, `Cost`, and `Latency` columns alongside suite run date columns. Shows `No Suite Matrix Runs Yet` before the first suite run completes.

### 5. `MJ Bench` (`mj-bench`)

Cross-configuration benchmark leaderboard and regression explorer (`TestingMJBenchComponent`).

![Testing Workbench MJ Bench](assets/workbench-mj-bench.png)

- **Header:** Title `MJ Bench`, source status pill (`Live DB runs · not yet exported` or `No runs loaded`), **`Load Leaderboard JSON`**, and **`Refresh`**.
- **Collapsible JSON Loader:** Paste `mj-bench/leaderboard/latest.json` or `history.json` and click **`Apply JSON`** (or **`Cancel`**).
- **Live Unexported Table:** When no leaderboard JSON is loaded but database runs carrying `aiConfigurationId` exist, displays **`Live DB Benchmark Runs (Not yet exported)`**.
- **Three Leaderboard Sections (when JSON is loaded):**
  1. **`Overall Leaderboard`:** Sortable columns — `Rank`, `Configuration`, `MJ Version`, `Intelligence`, `Pass^k`, `p50`, `p95`, `Cost`, `Value`, plus `Model Match` and `Pareto` indicators.
  2. **`AI Configuration × Agent / Prompt Heatmap`:** Matrix view with a pillar filter dropdown (`All Pillars` or a single pillar).
  3. **`MJ Version Regression Trendline`:** SVG polyline chart with **`Intelligence`** / **`Pass^k`** toggle buttons.

### 6. `Live Canaries` (`canaries`)

Production A/B canary management built on `MJ: Split Tests` and `AIExperimentInterceptor`.

![Testing Workbench Live Canaries](assets/workbench-live-canaries.png)

- **Canary Picker:** `Canary Experiment:` dropdown (displays an info prompt directing you to **`Canary via Split Test`** on a Test Suite when no canaries are configured).
- **`mj-ai-canary-panel`:**
  - Status badge showing **`Kill-Switch Armed (BypassCache: true)`** while running.
  - Lifecycle buttons: **`Activate Canary`**, **`Pause & Fallback`**, **`Resume Canary`**.
  - Conditional **`Pre-Sampling SRM Alert`** banner with **`Inspect SRM`**.
  - **`Denominator Policy:`** toggle between **`Evaluated (WorkQueue Scored)`** and **`Full Cohort (All Exposed)`**.
  - KPIs: `Posterior P(B > A)`, `Evaluated Lift` / `Full Cohort Lift`, `WorkQueue Lag`, and `Cost / 1k Runs (B)`.
  - Variant telemetry cards and **`Losing Live Runs → Promote to MJ: Tests`** table with **`Promote → Test`** buttons.

### 7. `Judges & Calibration` (`review`)

Split-pane human review and evaluator-alignment workspace (`55%` default split, resizable `30–72%`).

![Testing Workbench Judges and Calibration](assets/workbench-judges-calibration.png)

- **Left Pane (`app-testing-review`):**
  - Conditional `Rubric disagreement` section showing `CriterionKey`, human/AI means, and **`Open run`**.
  - `4` KPI tiles: `Pending Review`, `Reviewed`, `Avg Rating`, `Agreement Rate`.
  - Toggle between **`Review Queue`** (accordion items with 1–10 rating circles, **`Correct`** / **`Incorrect`**, notes, **`Submit`**, **`Skip`**) and **`History`** (search + `Sort by:` `Date` / `Rating` / `Test Name`).
  - Bottom card: **`Human vs Auto Agreement`** SVG donut gauge with a warning alert when agreement drops below `70%`.
- **Right Pane (`calibration-pane`):**
  1. **`mj-judge-calibration-widget`** with persisted `DecisionThreshold` slider and 2×2 Confusion Matrix.
  2. **`Rubric Comparison Matrix`:** Requires selecting a single **`Subject Evaluation:`** before rendering `mj-rubric-comparison-matrix` (`Evaluator comparison`).
  3. **`Rubric Version Board`:** `mj-rubric-version-board` with **`Open`** button navigating directly to `MJ: Rubric Versions`.

### 8. `Harbor` (`harbor`)

Read-only preview and verification surface for Contract C/S-1 Harbor task bundles.

![Testing Workbench Harbor Preview](assets/workbench-harbor.png)

> [!NOTE]
> Harbor bundle storage RPC is not yet configured on the server. Paste the JSON output of `mj harbor import <path> --json` into the textarea and click **`Preview JSON`** (`ShowActions="false"`).

- **`mj-harbor-import-preview`:** Metadata cards (`taskDigestSha256` with **`Copy`**, `Network Policy`, `Timeout`, `Bundle Size`, `Sandbox Image Digest`), **`Validation Findings`**, **`Bundle Files`** with inline file preview, **`Target MJ: Tests Mapping`**, and **`Reward Parser`**.

### Right-Side Copilot Drawer: `Eval Architect`

Always accessible from the **`Eval Architect`** button in the Workbench header regardless of active tab.

![Eval Architect Copilot Drawer](assets/workbench-eval-architect-drawer.png)

> [!NOTE]
> Durable server-side Eval Proposal persistence is not yet enabled. When no persistence source is configured, the drawer shows an informational notice and approval actions surface a warning notification.

- **`mj-eval-architect-queue-widget`:** Filterable queue of pending proposals.
- **`mj-eval-proposal-review`:** View toggles (**`Side-by-Side`**, **`Stacked`**, **`Wrap`**, **`Evidence (n)`**); safety strip (`HeldOut Safe` / `HeldOut Risk Detected`, `PII Verified Clean` / `PII Verification Failed`, expiry/claimed pill, `sha256:` copy button); Before/After diff; and **`Approve`**, **`Request Changes`**, **`Reject`** with confirm banner (**`Confirm <Action>`** / **`Cancel`**).

---

## Testing App `Explorer` (`TestingExplorerResource`)

Accessible from the Testing App left navigation (**`Explorer`** — not one of the 8 Workbench tabs).

![Testing App Test Explorer](assets/explorer-test-explorer.png)

- Header **`Test Explorer`**, `mj-stat-badge` result count, **`New Suite`** and **`New Test`** buttons, search/filter/view toolbar.
- `mj-left-nav` rail with **`Test Suites`** (quick actions: `Run Suite`, `Results`, `Edit`) and **`Tests`** (quick actions: `Run`, `History`, `Edit`).
- Slideout **`Create Test`** / **`Create Test Suite`** drawer for rapid metadata authoring.

---

## Entity Forms Reference

### `MJ: Tests` Form (`7` tabs)

Header actions: `<app-evaluation-mode-toggle>`, **`Run Test`**, **`Refresh`**. Sticky bottom save bar appears when dirty (**`Save changes`**, **`Discard`**). Keyboard shortcuts `1–7` switch tabs.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | `Test Information` grid; `Test Definition` JSON viewer with sub-tabs `Input Definition`, `Expected Outcomes`, `Configuration`, `Tags`. |
| 2 | **`Configuration`** | `Details` (Name, Description, Status, Rubric, Test Type, Tags chip editor); `Execution Settings` (Priority, Repeat Count, Estimated Duration, Estimated Cost, Max Execution Time); editable JSON editors (`Input Definition (JSON)`, `Expected Outcomes (JSON)`, `Configuration (JSON)`); read-only metadata. |
| 3 | **`Rubrics & Judges`** | Toolbar (**`Version Diff`**, **`Quick Publish`**, **`Replay & Promotion`**, optional inherited suite picker); `Rubric Version Pin Picker` (`mj-rubric-version-board`); conditional `Version Diff (Published vs Draft)` (`mj-rubric-version-diff`); conditional `Quick Publish Rubric` (`mj-rubric-publish-dialog`); read-only `Rubric Builder` preview; `Human Scoring Preview` (`mj-rubric-scoring-form`); `Rubric Result Preview` (`mj-rubric-result`); `DecisionJudge ↔ LLMJudge ↔ Human Matrix` (requires selecting a `Subject Evaluation:`); conditional `Run Tape Viewer` + `Promote Run to Test`. |
| 4 | **`Runs`** | Run list with badge count, evaluation pills, and `mj-entity-link-pill` navigation. |
| 5 | **`Test Suites`** | Parent suites list with badge count and Sequence numbers. |
| 6 | **`Analytics`** | Time range (`7 Days`, `30 Days`, `90 Days`, `All Time`), **`Export CSV`**, KPI cards, `Daily Performance` table, and `Performance by Suite` cards. |
| 7 | **`Config JSON`** | Read-only `Typed Configuration JSON` view. |

![MJ Tests Form Rubrics and Judges Tab](assets/form-test-rubrics-judges.png)

### `MJ: Test Suites` Form (`7` tabs)

Header actions: `<app-evaluation-mode-toggle>`, **`Canary via Split Test`** (opens Draft dialog with **`Create Canary Draft`** / **`Cancel`**), **`Export`**, **`Run Suite`**, **`Refresh`**.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | `Details` (Name, Description, Status, Rubric, Parent Suite, Tags); `Execution Settings` (`Max Execution Time`); read-only metadata. |
| 2 | **`Suite Rubric`** | Toolbar (**`Version Diff`**, **`Harbor Import/Export`**); `Suite Default Rubric Version Board`; conditional read-only `Suite Default Rubric Preview` (`mj-rubric-builder`); conditional `Rubric Version Diff`; **`Execution Policy & Budget Controls`** (`Default Trials`, `Max Concurrency`, `Budget Cap (USD)`, `Fail Fast`); **`Quality Gates`** (`Min Pass Rate (0–1)`, `Max Mean Latency (ms)`, `Max Cost / Run (USD)`, `Require Zero Gate Failures`); **`Live Canary Template`** (`Default Traffic (%)`, `Min Sample / Variant`, `Auto-Pause on Regression`); **`Eval Architect Configuration`** (`Enable Eval Architect`, `Cadence`, `Source Retention (days)`); **`Cohort & Rubric Inheritance`** (filters `All`, `Active`, `HeldOut`, `Calibration`; per-member rubric dropdown + **`Reset`** + cohort select); conditional `Harbor Import / Export Preview`. |
| 3 | **`Tests`** | **`Add tests`** picker dialog + CDK drag-to-reorder suite member list with inline remove confirmation. |
| 4 | **`Runs`** | Suite run list with badge count, eval metrics row, and tags. |
| 5 | **`Analytics`** | Sub-nav views: **`Summary`** (KPIs + `Run History` table), **`Matrix`** (`Test Results Matrix` with filter, sort, **`Export`**), and **`Chart`** (`Test Results Flow` D3 visualization); shared collapsible `Filters` (`Time Range`, `Filter by Tag`). |
| 6 | **`Compare`** | `Run A (Baseline)` vs. `Run B (Compare)` selectors, summary cards (`Pass Rate Change`, `Duration Change`, `Improved`, `Regressed`), and `Test-by-Test Comparison` table. |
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

Header actions: `<app-evaluation-mode-toggle>`, **`Re-run Suite`**, **`Refresh`**, metrics bar (`Duration`, `Pass Rate`, `Total Cost`, `Started`), results summary (`Passed`, `Failed`, `Errors`, `Skipped`, `Total`), and inline Tags editor.

| # | Tab Label | Key Sections & Controls |
|---|---|---|
| 1 | **`Overview`** | Result Hero (`SUITE <STATUS>`), evaluation summary cards (`Human Feedback`, `Auto Evaluation`, `Execution`), `Needs Review` list, and running progress notice. |
| 2 | **`Test Runs`** | Status filter buttons (`All`, `Passed`, `Failed`, `Error`), **`Export CSV`**, expandable rows with `Quick Feedback` (1–10 rating, Yes/No/Not Sure, comments, **`View Full Details`**, **`Save`** / **`Update`**). |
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
  - **`This version`** (`rubric-version-summary`) — `<mj-rubric-version-host>`.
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
