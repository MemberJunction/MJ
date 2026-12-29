# @memberjunction/ng-testing

Reusable Angular UI widgets, dialogs, models, and root services for MemberJunction's Testing & Evaluation Platform (`mjUILayer: "widgets"`). Powers the `7`-view Explorer Testing Workbench, entity forms (`MJ: Tests`, `MJ: Test Suites`, `MJ: Test Runs`, `MJ: Test Suite Runs`), and any custom MJ application embedding test execution, Run Tape inspection, Pareto frontiers, judge calibration, live canaries, or Harbor bundle previews.

> **UI Layering:** As a Generic `widgets` package, `@memberjunction/ng-testing` never imports `@angular/router` or Explorer packages; host surfaces handle routing and navigation. See the **[UI Layering Guide](../../../../guides/UI_LAYERING_GUIDE.md)** and **[Testing Workbench & UI Tour](../../../../guides/testing-framework/workbench-and-ui.md)**.  
> **Related Packages:** [TestingFramework Root](../../../TestingFramework/README.md) · [`@memberjunction/testing-engine-base`](../../../TestingFramework/EngineBase/README.md) · [`@memberjunction/ng-rubrics`](../rubrics/README.md) · [`@memberjunction/rubrics-base`](../../../Rubrics/Base/README.md)

---

## Architecture

```mermaid
flowchart TD
    MOD["TestingModule (@memberjunction/ng-testing)"]
    DLG["Dialogs: TestRunDialogComponent, TestFeedbackDialogComponent, TestPromotionDialogComponent"]
    CORE["Core Badges & Results: Status, Score, Cost, Eval Badge/Mode, Review Status, Execution Context, Rubric Result, Results Matrix"]
    EVAL["Eval & Replay Widgets: RunTapeViewer, ReplayDiffTimeline, ParetoFrontierWidget, JudgeCalibrationWidget, EvalFlywheelWidget, EvalProposalReview, EvalArchitectQueueWidget"]
    OPS["Canaries & Harbor: AICanaryPanel, CanaryHealthWidget, HarborImportPreview"]
    SVC["Root Services: TestingDialogService, TestingExecutionService, EvaluationPreferencesService, CanaryPreferencesService"]

    MOD --> DLG
    MOD --> CORE
    MOD --> EVAL
    MOD --> OPS
    SVC --> MOD
    MOD --> EB["@memberjunction/testing-engine-base"]
    MOD --> RUB["@memberjunction/ng-rubrics & @memberjunction/rubrics-base"]
```

---

## Usage

Import `TestingModule` (which declares/imports and exports all `22` components) or import standalone components directly:

```typescript
import { NgModule } from '@angular/core';
import { TestingModule } from '@memberjunction/ng-testing';

@NgModule({
    imports: [TestingModule],
})
export class MyFeatureModule {}
```

> [!NOTE]
> All four services (`TestingDialogService`, `TestingExecutionService`, `EvaluationPreferencesService`, `CanaryPreferencesService`) are `providedIn: 'root'`. Do **not** re-provide them in feature modules or you will create duplicate state instances.

---

## Exported Components

### Dialogs & Promotion

| Component Class | Selector | Standalone | Purpose |
|---|---|---|---|
| `TestRunDialogComponent` | `app-test-run-dialog` | No (`TestingModule`) | Slide-in panel / dialog for launching and live-monitoring single tests or test suites. |
| `TestFeedbackDialogComponent` | `mj-test-feedback-dialog` | No (`TestingModule`) | Collects human reviewer ratings (1–10), correctness verdict, and correction notes for `MJ: Test Run Feedbacks`. |
| `TestPromotionDialogComponent` | `mj-test-promotion-dialog` | Yes | Previews and applies Run Tape promotion into a reusable `MJ: Tests` record (`Testing.PreviewPromotion` / `Testing.ApplyProposal`). |

### Core Status, Evaluation & Matrix Widgets

| Component Class | Selector | Standalone | Purpose |
|---|---|---|---|
| `TestStatusBadgeComponent` | `app-test-status-badge` | No (`TestingModule`) | Color-coded badge for test/suite run statuses (`Passed`, `Failed`, `Running`, `Error`, `Skipped`, etc.). |
| `ScoreIndicatorComponent` | `app-score-indicator` | No (`TestingModule`) | Visual indicator for normalized test scores (null-safe for in-progress runs). |
| `CostDisplayComponent` | `app-cost-display` | No (`TestingModule`) | Formats USD execution costs with sensible precision. |
| `EvaluationBadgeComponent` | `app-evaluation-badge` | No (`TestingModule`) | Displays automated vs. human evaluation summary badges. |
| `EvaluationModeToggleComponent` | `app-evaluation-mode-toggle` | No (`TestingModule`) | `Show: Status \| Human \| Auto` segmented toggle backed by `EvaluationPreferencesService`. |
| `ReviewStatusIndicatorComponent` | `app-review-status-indicator` | No (`TestingModule`) | Shows pending/reviewed human feedback status for a run. |
| `ExecutionContextComponent` | `mj-execution-context` | No (`TestingModule`) | Displays `RunContextDetails` (machine, user, environment, git metadata, context JSON). |
| `TestResultsMatrixComponent` | `mj-test-results-matrix` | No (`TestingModule`) | Cross-run / cross-configuration test outcome matrix with filtering, sorting, and CSV export. |
| `TestingRubricResultComponent` | `mj-testing-rubric-result` | Yes | Renders stored versioned rubric evaluation breakdowns for a test run using `@memberjunction/ng-rubrics`. |

### Replay, Pareto, Calibration & Eval Architect Widgets

| Component Class | Selector | Standalone | Purpose |
|---|---|---|---|
| `RunTapeViewerComponent` | `mj-run-tape-viewer` | Yes | Deterministic step-by-step `RunTape` inspector with Proof Mode / PII Redacted toggle, fidelity pills, Diff/Raw JSON views, fork, and promote triggers. |
| `ReplayDiffTimelineComponent` | `mj-replay-diff-timeline` | Yes | Side-by-side decision-fork timeline comparing original vs. forked step outputs with model/prompt/policy/skill overrides (`Testing.ForkDecision`). |
| `ParetoFrontierWidgetComponent` | `mj-pareto-frontier-widget` | Yes | Interactive Cost vs. Accuracy (`pass@k`, optional 3D Latency) Pareto frontier scatter chart powered by `ComputeParetoFrontier`. |
| `JudgeCalibrationWidgetComponent` | `mj-judge-calibration-widget` | Yes | Judge calibration summary (`Balanced Agreement`, Cohen's κ, Pearson *r*, Spearman *ρ*, `Mean \|Δ\|`, confusion matrix, threshold slider) and disagreement list. |
| `EvalFlywheelWidgetComponent` | `mj-eval-flywheel-widget` | Yes | Configured-only pipeline pill bar and expandable summary breakdown for the Testing Overview. |
| `EvalProposalReviewComponent` | `mj-eval-proposal-review` | Yes | Feature-gated right-side drawer for reviewing, approving, or rejecting `Eval Architect` draft proposals. |
| `EvalArchitectQueueWidgetComponent` | `mj-eval-architect-queue-widget` | Yes | Compact overview queue card for pending `Eval Architect` proposals. |

### Live Canaries & Harbor Widgets

| Component Class | Selector | Standalone | Purpose |
|---|---|---|---|
| `AICanaryPanelComponent` | `mj-ai-canary-panel` | Yes | Full production A/B canary monitor (`MJ: Split Tests`) with kill-switch status, lifecycle controls, SRM alerts, `Evaluated` vs. `Full Cohort` denominator toggle, Bayesian `P(B > A)`, and losing-run promotion. |
| `CanaryHealthWidgetComponent` | `mj-canary-health-widget` | Yes | Compact live canary health card embedded in the Testing Overview. |
| `HarborImportPreviewComponent` | `mj-harbor-import-preview` | Yes | Inert Contract C/S-1 Harbor bundle preview panel (`harbor-import-preview.adapter.ts`) displaying `taskDigestSha256`, sandbox policy, validation findings, files, target `MJ: Tests` mapping, and reward parser preview. |

---

## Services (`providedIn: 'root'`)

| Service | Key Methods | Purpose |
|---|---|---|
| `TestingDialogService` | `OpenAsPanel`, `ClosePanel`, `OpenTestPanel`, `OpenTestMonitor`, `OpenSuitePanel`, `OpenTestDialog`, `OpenSuiteDialog`, `OpenTestRunDialog` | Programmatically opens the test/suite runner panel or monitor. |
| `TestingExecutionService` | `ExecuteTest`, `ExecuteSuite`, `RerunTest`, `DismissRun`, `GetActiveRun`, `RegisterRun`, `UpdateRunProgress`, `AddRunLog`, `CompleteRun` | Coordinates GraphQL test/suite execution and tracks live progress and logs. |
| `EvaluationPreferencesService` | `Load`, `UpdateAll`, `Toggle`, `Reset` | Persists `Status` / `Human` / `Auto` display preferences via `UserInfoEngine` (`MJ: User Settings`). |
| `CanaryPreferencesService` | `Load`, `Update`, `Reset` | Persists canary UI preferences (such as denominator policy) via `UserInfoEngine`. |

```typescript
import { inject } from '@angular/core';
import {
    TestingDialogService,
    TestingExecutionService,
    EvaluationPreferencesService,
} from '@memberjunction/ng-testing';

// Open the runner panel for a specific test or suite
const dialogService = inject(TestingDialogService);
dialogService.OpenTestPanel(testId);
dialogService.OpenSuitePanel(suiteId);

// Load persisted Status / Human / Auto evaluation display preferences
const evalPrefs = inject(EvaluationPreferencesService);
await evalPrefs.Load();
```

---

## Exported Models & Helpers

- `testing.models.ts` — `TestTag`, `TagsHelper`, analytics data points (`TestRunDataPoint`, `TestAnalyticsSummary`, `TestRunComparison`, `TestAnalyticsFilter`), and matrix cell/row/column interfaces.
- `evaluation.types.ts` — Evaluation mode display preferences and badge models.
- `testing-rubrics.ts` — Rubric snapshot loaders and comparison helpers for test runs and suites.
- `canary-stats.ts` — Canary statistical formatting, lift calculations, and denominator policy models.
- `harbor-import-preview.adapter.ts` — Adapter translating `mj harbor import --json` payloads for `HarborImportPreviewComponent`.

---

## Build & Test

```bash
cd packages/Angular/Generic/Testing
pnpm run build
pnpm test
pnpm run test:types
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.
