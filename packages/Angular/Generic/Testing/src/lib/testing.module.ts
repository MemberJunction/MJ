import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';

import { MJButtonDirective, MJEmptyStateComponent, MJAlertComponent, MJAccordionModule } from '@memberjunction/ng-ui-components';


// MemberJunction Modules
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { RubricScoringFormComponent } from '@memberjunction/ng-rubrics';
import { TestingRubricResultComponent } from './components/testing-rubric-result.component';
import { ParetoFrontierWidgetComponent } from './components/widgets/pareto-frontier-widget.component';
import { JudgeCalibrationWidgetComponent } from './components/widgets/judge-calibration-widget.component';
import { EvalProposalReviewComponent } from './components/widgets/eval-proposal-review.component';
import { EvalArchitectQueueWidgetComponent } from './components/widgets/eval-architect-queue-widget.component';
import { CanaryHealthWidgetComponent } from './components/widgets/canary-health-widget.component';
import { AICanaryPanelComponent } from './components/widgets/ai-canary-panel.component';
import { HarborImportPreviewComponent } from './components/widgets/harbor-import-preview.component';
import { EvalFlywheelWidgetComponent } from './components/widgets/eval-flywheel-widget.component';
import { RunTapeViewerComponent } from './components/widgets/run-tape-viewer.component';
import { TestPromotionDialogComponent } from './components/widgets/test-promotion-dialog.component';
import { ReplayDiffTimelineComponent } from './components/widgets/replay-diff-timeline.component';

// Components
import { TestFeedbackDialogComponent } from './components/test-feedback-dialog.component';
import { TestRunDialogComponent } from './components/test-run-dialog.component';
import { TestStatusBadgeComponent } from './components/widgets/test-status-badge.component';
import { ScoreIndicatorComponent } from './components/widgets/score-indicator.component';
import { CostDisplayComponent } from './components/widgets/cost-display.component';
import { TestResultsMatrixComponent } from './components/widgets/test-results-matrix.component';
import { EvaluationBadgeComponent } from './components/widgets/evaluation-badge.component';
import { EvaluationModeToggleComponent } from './components/widgets/evaluation-mode-toggle.component';
import { ReviewStatusIndicatorComponent } from './components/widgets/review-status-indicator.component';
import { ExecutionContextComponent } from './components/widgets/execution-context.component';

@NgModule({
  declarations: [
    TestFeedbackDialogComponent,
    TestRunDialogComponent,
    TestStatusBadgeComponent,
    ScoreIndicatorComponent,
    CostDisplayComponent,
    TestResultsMatrixComponent,
    EvaluationBadgeComponent,
    EvaluationModeToggleComponent,
    ReviewStatusIndicatorComponent,
    ExecutionContextComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MJButtonDirective,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule,
    ContainerDirectivesModule,
    RubricScoringFormComponent,
    TestingRubricResultComponent,
    ParetoFrontierWidgetComponent,
    JudgeCalibrationWidgetComponent,
    EvalProposalReviewComponent,
    EvalArchitectQueueWidgetComponent,
    CanaryHealthWidgetComponent,
    AICanaryPanelComponent,
    HarborImportPreviewComponent,
    EvalFlywheelWidgetComponent,
    RunTapeViewerComponent,
    TestPromotionDialogComponent,
    ReplayDiffTimelineComponent
  ],
  exports: [
    TestFeedbackDialogComponent,
    TestRunDialogComponent,
    TestStatusBadgeComponent,
    ScoreIndicatorComponent,
    CostDisplayComponent,
    TestResultsMatrixComponent,
    EvaluationBadgeComponent,
    EvaluationModeToggleComponent,
    ReviewStatusIndicatorComponent,
    ExecutionContextComponent,
    TestingRubricResultComponent,
    ParetoFrontierWidgetComponent,
    JudgeCalibrationWidgetComponent,
    EvalProposalReviewComponent,
    EvalArchitectQueueWidgetComponent,
    CanaryHealthWidgetComponent,
    AICanaryPanelComponent,
    HarborImportPreviewComponent,
    EvalFlywheelWidgetComponent,
    RunTapeViewerComponent,
    TestPromotionDialogComponent,
    ReplayDiffTimelineComponent
  ],
  providers: [
    // TestingDialogService, TestingExecutionService, and EvaluationPreferencesService
    // use providedIn: 'root' — do NOT re-provide here or it creates duplicate instances
  ]
})
export class TestingModule { }
