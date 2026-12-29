import {
  Component,
  OnInit,
  OnDestroy,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  ViewContainerRef,
  HostListener,
  inject
} from '@angular/core';
import { Observable, Subject, BehaviorSubject, combineLatest } from 'rxjs';
import { takeUntil, map, tap } from 'rxjs/operators';
import { CompositeKey } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { SharedService, UserSettingObject } from '@memberjunction/ng-shared';
import { TestingDialogService } from '@memberjunction/ng-testing';
import {
  EvaluationPreferences,
  DEFAULT_EVALUATION_PREFERENCES,
  EvaluationPreferencesService,
  ResolveInspectableRunEntity,
  type PromotionSuiteOption,
} from '@memberjunction/ng-testing';
import { TestEngineBase, type InspectableRunEntity } from '@memberjunction/testing-engine-base';
import {
  TestingInstrumentationService,
  TestRunWithFeedbackSummary,
  EvaluationSummaryMetrics
} from '../services/testing-instrumentation.service';

type StatusFilter = 'all' | 'running' | 'passed' | 'failed' | 'error';
type TimeRange = 'today' | 'week' | 'month' | '90days';

interface RunsFilterState {
  status: StatusFilter;
  timeRange: TimeRange;
  searchText: string;
}

interface FilteredStats {
  totalRuns: number;
  passRate: number;
  avgDuration: number;
  totalCost: number;
}

@Component({
  standalone: false,
  selector: 'app-testing-runs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (HideToolbar) {
      <ng-container *ngTemplateOutlet="content"></ng-container>
    } @else {
      <mj-page-layout>
        <mj-page-header
          Title="Test Runs"
          Icon="fa-solid fa-list-check"
          Subtitle="Test execution history and monitoring">
          <div actions>
            <mj-refresh-button [Loading]="IsRefreshing" (Clicked)="Refresh()"></mj-refresh-button>
            <button mjButton variant="primary" size="sm" (click)="StartNewTest()">
              <i class="fa-solid fa-play"></i> <span class="action-btn-label">Run Test</span>
            </button>
          </div>
        </mj-page-header>
        <mj-page-body>
          <ng-container *ngTemplateOutlet="content"></ng-container>
        </mj-page-body>
      </mj-page-layout>
    }

    <ng-template #content>
    <div class="runs-container" (keydown.escape)="CloseDetailPanel()">

      <!-- Filter Bar -->
      <div class="filter-bar">
        <div class="filter-left">
          <div class="filter-chips">
            @for (chip of StatusChips; track chip.value) {
              <button
                class="chip"
                [class.active]="filterState.status === chip.value"
                [attr.data-status]="chip.value"
                (click)="SetStatusFilter(chip.value)"
              >
                @if (chip.icon) {
                  <i [class]="chip.icon"></i>
                }
                {{ chip.label }}
              </button>
            }
          </div>
          <span class="result-count">{{ (FilteredRuns$ | async)?.length ?? 0 }} results</span>
        </div>
        <div class="filter-right">
          <app-evaluation-mode-toggle data-mj-tour-anchor="testing.eval-mode"></app-evaluation-mode-toggle>
          <select
            class="time-select"
            [value]="filterState.timeRange"
            (change)="OnTimeRangeChange($event)"
          >
            <option value="today">Today</option>
            <option value="week">This Week</option>
            <option value="month">This Month</option>
            <option value="90days">Last 90 Days</option>
          </select>
          <div class="search-box">
            <i class="fa-solid fa-search"></i>
            <input
              type="text"
              placeholder="Search by test name..."
              [value]="filterState.searchText"
              (input)="OnSearchInput($event)"
            />
            @if (filterState.searchText) {
              <button class="clear-search" (click)="ClearSearch()">
                <i class="fa-solid fa-times"></i>
              </button>
            }
          </div>
        </div>
      </div>

      <!-- Summary Stats Row -->
      @if (FilteredStats$ | async; as stats) {
        <mj-surface class="stats-surface" Level="bare" [Frameless]="true" Padding="none" style="margin-bottom: 20px;">
          <div class="stats-row" style="margin-bottom: 0;">
            <mj-stat-tile class="stat-card" Label="Total Runs" [Value]="stats.totalRuns" IconName="activity" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="stat-card" Label="Pass Rate" [Value]="FormatPercent(stats.passRate)" IconName="check" IconTone="success" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="stat-card" Label="Avg Duration" [Value]="FormatDuration(stats.avgDuration)" IconName="chart-line" IconTone="neutral" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="stat-card" Label="Total Cost" [Value]="FormatCostTotal(stats.totalCost)" IconName="dollar" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
          </div>
        </mj-surface>
      }

      <!-- Runs Table -->
      <div class="runs-table-wrapper">
        <div class="table-header">
          <div class="col col-name">Test Name</div>
          <div class="col col-eval">Evaluation</div>
          <div class="col col-score">Score</div>
          <div class="col col-duration">Duration</div>
          <div class="col col-cost">Cost</div>
          <div class="col col-time">Started</div>
          <div class="col col-actions">Actions</div>
        </div>

        @if (instrumentationService.isLoading$ | async) {
          <div class="table-loading">
            <mj-loading text="Loading test runs..."></mj-loading>
          </div>
        } @else if ((FilteredRuns$ | async)?.length === 0) {
          <mj-empty-state Variant="no-results" Icon="fa-solid fa-inbox"
            Title="No test runs found"
            Message="Try adjusting your filters or run a new test." />
        } @else {
          @for (run of FilteredRuns$ | async; track TrackByRunId($index, run)) {
            <div
              class="table-row"
              [class.is-running]="run.status === 'Running'"
              [class.is-selected]="SelectedRun?.id === run.id"
              (click)="SelectRun(run)"
            >
              <div class="col col-name">
                <span class="test-name-link" [attr.title]="run.testName" (click)="NavigateToTest(run, $event)">
                  {{ run.testName }}
                </span>
              </div>
              <div class="col col-eval">
                <app-evaluation-badge
                  [executionStatus]="run.status"
                  [originalStatus]="run.status"
                  [autoScore]="run.status === 'Running' ? null : run.score"
                  [passedChecks]="run.passedChecks"
                  [failedChecks]="run.failedChecks"
                  [totalChecks]="run.totalChecks"
                  [humanRating]="run.humanRating"
                  [humanIsCorrect]="run.humanIsCorrect"
                  [hasHumanFeedback]="run.hasHumanFeedback"
                  [preferences]="EvalPreferences"
                  mode="compact"
                ></app-evaluation-badge>
              </div>
              <div class="col col-score">
                @if (run.status === 'Running') {
                  <span class="score-in-progress"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> In progress</span>
                } @else if (run.score == null) {
                  <span class="score-unavailable">—</span>
                } @else {
                  <app-score-indicator [score]="run.score" [showBar]="true" [decimals]="3"></app-score-indicator>
                }
              </div>
              <div class="col col-duration">{{ FormatDuration(run.duration) }}</div>
              <div class="col col-cost">
                <app-cost-display [cost]="run.cost"></app-cost-display>
              </div>
              <div class="col col-time">{{ FormatRelativeTime(run.runDateTime) }}</div>
              <div class="col col-actions">
                <button class="icon-btn" title="View details" (click)="SelectRun(run); $event.stopPropagation()">
                  <i class="fa-solid fa-eye"></i>
                </button>
                <button class="icon-btn" title="Re-run test" (click)="RerunTest(run); $event.stopPropagation()">
                  <i class="fa-solid fa-rotate-right"></i>
                </button>
              </div>
            </div>
          }
        }
      </div>

      <!-- Detail Panel (slide-in) -->
      @if (SelectedRun) {
        <div class="detail-overlay" (click)="CloseDetailPanel()"></div>
        <div class="detail-panel">
          <div class="detail-panel-header">
            <div class="detail-title-section">
              <h3>{{ SelectedRun.testName }}</h3>
              <app-test-status-badge [status]="SelectedRun.status"></app-test-status-badge>
            </div>
            <button class="close-btn" (click)="CloseDetailPanel()">
              <i class="fa-solid fa-times"></i>
            </button>
          </div>

          <div class="detail-inspector-tabs" role="tablist" aria-label="Run inspection views">
            <button type="button" role="tab" class="inspector-tab" [attr.aria-selected]="InspectorTab === 'details'" [class.active]="InspectorTab === 'details'" (click)="SetInspectorTab('details')">
              <i class="fa-solid fa-circle-info" aria-hidden="true"></i> Details
            </button>
            <button type="button" role="tab" class="inspector-tab" [attr.aria-selected]="InspectorTab === 'tape'" [class.active]="InspectorTab === 'tape'" (click)="SetInspectorTab('tape')" data-testid="runs-inspector-tape-tab">
              <i class="fa-solid fa-film" aria-hidden="true"></i> Run Tape
            </button>
            <button type="button" role="tab" class="inspector-tab" [attr.aria-selected]="InspectorTab === 'diff'" [class.active]="InspectorTab === 'diff'" (click)="SetInspectorTab('diff')" data-testid="runs-inspector-diff-tab">
              <i class="fa-solid fa-code-compare" aria-hidden="true"></i> Replay Diff
            </button>
            <button type="button" role="tab" class="inspector-tab" [attr.aria-selected]="InspectorTab === 'promote'" [class.active]="InspectorTab === 'promote'" (click)="SetInspectorTab('promote')" data-testid="runs-inspector-promote-tab">
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i> Promote
            </button>
          </div>

          <div class="detail-panel-body">
            @if (InspectorTab === 'tape') {
              @if (SelectedEvidenceEntity && SelectedEvidenceRunId) {
                <mj-run-tape-viewer
                  [Provider]="InstrumentationService.Provider"
                  [SourceEntity]="SelectedEvidenceEntity"
                  [SourceRunId]="SelectedEvidenceRunId"
                  (ForkRequested)="OnInspectorForkRequested()"
                  (PromoteRequested)="OnInspectorPromoteRequested()">
                </mj-run-tape-viewer>
              } @else {
                <mj-empty-state
                  Size="compact"
                  Icon="fa-solid fa-film"
                  Title="No execution trace linked"
                  Message="This run does not have a persisted AI Agent Run or AI Prompt Run trace available for Run Tape inspection." />
              }
            } @else if (InspectorTab === 'diff') {
              @if (SelectedEvidenceEntity && SelectedEvidenceRunId) {
                <mj-replay-diff-timeline
                  [Provider]="InstrumentationService.Provider"
                  [SourceEntity]="SelectedEvidenceEntity"
                  [SourceRunId]="SelectedEvidenceRunId"
                  (PromoteRequested)="OnInspectorPromoteRequested()">
                </mj-replay-diff-timeline>
              } @else {
                <mj-empty-state
                  Size="compact"
                  Icon="fa-solid fa-code-compare"
                  Title="No trace available for Replay Diff"
                  Message="Select a completed run with a linked execution trace to compare recorded replay steps." />
              }
            } @else if (InspectorTab === 'promote') {
              @if (SelectedEvidenceEntity && SelectedEvidenceRunId) {
                <mj-test-promotion-dialog
                  [Open]="true"
                  [Provider]="InstrumentationService.Provider"
                  [SourceEntity]="SelectedEvidenceEntity"
                  [SourceRunId]="SelectedEvidenceRunId"
                  [Suites]="PromotionSuiteOptions"
                  (Cancelled)="SetInspectorTab('details')">
                </mj-test-promotion-dialog>
              } @else {
                <mj-empty-state
                  Size="compact"
                  Icon="fa-solid fa-arrow-up-right-from-square"
                  Title="Cannot promote without trace"
                  Message="Promotion requires a persisted AI Agent Run or AI Prompt Run trace." />
              }
            } @else {
            <!-- Metrics row -->
            <div class="detail-metrics">
              <div class="detail-metric">
                <span class="dm-label">Score</span>
                @if (SelectedRun.status === 'Running') {
                  <span class="score-in-progress">In progress</span>
                } @else if (SelectedRun.score == null) {
                  <span class="score-unavailable">—</span>
                } @else {
                  <app-score-indicator [score]="SelectedRun.score" [showBar]="true"></app-score-indicator>
                }
              </div>
              <div class="detail-metric">
                <span class="dm-label">Duration</span>
                <span class="dm-value">{{ FormatDuration(SelectedRun.duration) }}</span>
              </div>
              <div class="detail-metric">
                <span class="dm-label">Cost</span>
                <app-cost-display [cost]="SelectedRun.cost"></app-cost-display>
              </div>
              <div class="detail-metric">
                <span class="dm-label">Started</span>
                <span class="dm-value">{{ FormatDateTime(SelectedRun.runDateTime) }}</span>
              </div>
            </div>

            <!-- Evaluation Badge (expanded) -->
            <div class="detail-section">
              <h4><i class="fa-solid fa-clipboard-check"></i> Evaluation</h4>
              <app-evaluation-badge
                [executionStatus]="SelectedRun.status"
                [originalStatus]="SelectedRun.status"
                [autoScore]="SelectedRun.status === 'Running' ? null : SelectedRun.score"
                [passedChecks]="SelectedRun.passedChecks"
                [failedChecks]="SelectedRun.failedChecks"
                [totalChecks]="SelectedRun.totalChecks"
                [humanRating]="SelectedRun.humanRating"
                [humanIsCorrect]="SelectedRun.humanIsCorrect"
                [hasHumanFeedback]="SelectedRun.hasHumanFeedback"
                [preferences]="EvalPreferences"
                mode="expanded"
              ></app-evaluation-badge>
            </div>

            <!-- Execution Context -->
            @if (SelectedRun.targetType) {
              <div class="detail-section">
                <h4><i class="fa-solid fa-server"></i> Execution Context</h4>
                <mj-execution-context
                  [machineName]="SelectedRun.machineName ?? null"
                  [machineId]="SelectedRun.machineID ?? null"
                  [runByUserName]="SelectedRun.runByUserName ?? null"
                  [runByUserEmail]="SelectedRun.runByUserEmail ?? null"
                  [runContextDetailsJson]="SelectedRun.runContextDetails ?? null">
                </mj-execution-context>
              </div>
            }

            <!-- Inline Feedback Form -->
            <div class="detail-section feedback-section">
              <h4><i class="fa-solid fa-comment-dots"></i> Human Feedback</h4>
              @if (SelectedRun.hasHumanFeedback) {
                <div class="existing-feedback">
                  <span class="feedback-label">Rating:</span>
                  <span class="feedback-value">{{ SelectedRun.humanRating }}/10</span>
                  <span class="feedback-label">Correct:</span>
                  <span class="feedback-value">
                    @if (SelectedRun.humanIsCorrect === true) {
                      <i class="fa-solid fa-check" style="color: var(--mj-status-success)"></i> Yes
                    } @else if (SelectedRun.humanIsCorrect === false) {
                      <i class="fa-solid fa-times" style="color: var(--mj-status-error)"></i> No
                    } @else {
                      --
                    }
                  </span>
                  @if (SelectedRun.humanComments) {
                    <div class="feedback-comments">{{ SelectedRun.humanComments }}</div>
                  }
                </div>
              } @else {
                <div class="feedback-form">
                  <div class="rating-row">
                    <label>Rating</label>
                    <div class="rating-buttons">
                      @for (n of RatingValues; track n) {
                        <button
                          class="rating-btn"
                          [class.selected]="feedbackRating === n"
                          (click)="feedbackRating = n"
                        >
                          {{ n }}
                        </button>
                      }
                    </div>
                  </div>
                  <div class="correctness-row">
                    <label>Is the result correct?</label>
                    <div class="toggle-group">
                      <button
                        class="toggle-btn"
                        [class.active]="feedbackIsCorrect === true"
                        (click)="feedbackIsCorrect = true"
                      >
                        <i class="fa-solid fa-check"></i> Yes
                      </button>
                      <button
                        class="toggle-btn"
                        [class.active]="feedbackIsCorrect === false"
                        (click)="feedbackIsCorrect = false"
                      >
                        <i class="fa-solid fa-times"></i> No
                      </button>
                    </div>
                  </div>
                  <div class="comments-row">
                    <label>Comments</label>
                    <textarea
                      rows="3"
                      placeholder="Optional feedback comments..."
                      [value]="feedbackComments"
                      (input)="OnFeedbackCommentInput($event)"
                    ></textarea>
                  </div>
                  <button
                    class="btn btn-primary submit-feedback-btn"
                    (click)="SubmitFeedback()"
                    [disabled]="IsSubmittingFeedback"
                  >
                    <i class="fa-solid fa-paper-plane"></i>
                    {{ IsSubmittingFeedback ? 'Submitting...' : 'Submit Feedback' }}
                  </button>
                </div>
              }
            </div>
            }
          </div>
        </div>
      }
    </div>
    </ng-template>
  `,
  styles: [`
    /* ==========================================
       Testing Runs Component
       ========================================== */

    .runs-container {
      padding: 16px;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
      position: relative;
      box-sizing: border-box;
      container-type: inline-size;
      container-name: runs-pane;
    }

    /* Page Header */
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
    }

    .header-title {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .header-title i {
      font-size: 22px;
      color: var(--mj-brand-primary);
    }

    .header-title h2 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }

    .header-actions {
      display: flex;
      gap: 10px;
    }

    /* Buttons */
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 10px 18px;
      border: none;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-primary {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
      transform: translateY(-1px);
      box-shadow: var(--mj-shadow-md);
    }

    .btn-secondary {
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-default);
    }

    .btn-secondary:hover:not(:disabled) {
      background: var(--mj-bg-surface-sunken);
    }

    .spinning {
      animation: spin 1s linear infinite;
    }

    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* Filter Bar */
    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px 12px;
      margin-bottom: 16px;
      padding: 12px 14px;
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      box-sizing: border-box;
    }

    .filter-left {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
      flex: 1 1 auto;
      min-width: 0;
    }

    .filter-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 11px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid transparent;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.2s ease;
    }

    .chip:hover {
      background: var(--mj-border-default);
    }

    .chip.active {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border-color: var(--mj-brand-primary);
    }

    .chip.active[data-status="running"] {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
    }

    .chip.active[data-status="passed"] {
      background: var(--mj-status-success);
      border-color: var(--mj-status-success);
    }

    .chip.active[data-status="failed"] {
      background: var(--mj-status-error);
      border-color: var(--mj-status-error);
    }

    .chip.active[data-status="error"] {
      background: var(--mj-status-warning);
      border-color: var(--mj-status-warning);
    }

    .result-count {
      font-size: 12px;
      color: var(--mj-text-disabled);
      font-weight: 500;
      white-space: nowrap;
    }

    .filter-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      flex: 1 1 240px;
      justify-content: flex-end;
      min-width: 0;
    }

    .time-select {
      padding: 6px 10px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      background: var(--mj-bg-surface);
      cursor: pointer;
      flex-shrink: 0;
    }

    .time-select:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
    }

    .search-box {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      flex: 1 1 150px;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      transition: border-color 0.2s ease;
    }

    .search-box:focus-within {
      border-color: var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }

    .search-box i {
      color: var(--mj-text-disabled);
      font-size: 13px;
      flex-shrink: 0;
    }

    .search-box input {
      flex: 1;
      min-width: 0;
      width: 100%;
      border: none;
      background: transparent;
      outline: none;
      font-size: 12px;
      color: var(--mj-text-secondary);
    }

    .search-box input::placeholder {
      color: var(--mj-text-disabled);
    }

    .clear-search {
      border: none;
      background: transparent;
      color: var(--mj-text-disabled);
      cursor: pointer;
      padding: 2px 4px;
      border-radius: 4px;
    }

    .clear-search:hover {
      color: var(--mj-text-muted);
      background: var(--mj-border-default);
    }

    /* Stats Row — always 4x1 or 2x2 (never 3+1 orphan wrap) */
    .stats-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    @container runs-pane (max-width: 720px) {
      .stats-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @container runs-pane (max-width: 340px) {
      .stats-row {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .stat-card {
      display: flex;
      align-items: center;
      gap: 14px;
      padding: 16px 20px;
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
    }

    .stat-icon {
      width: 42px;
      height: 42px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
    }

    .stat-icon.total { background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface)); color: var(--mj-brand-primary); }
    .stat-icon.pass { background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface)); color: var(--mj-status-success); }
    .stat-icon.duration { background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface)); color: var(--mj-brand-primary); }
    .stat-icon.cost { background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface)); color: var(--mj-status-warning); }

    .stat-body {
      flex: 1;
    }

    .stat-value {
      font-size: 22px;
      font-weight: 700;
      color: var(--mj-text-primary);
      line-height: 1.1;
    }

    .stat-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-disabled);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-top: 2px;
    }

    /* Runs Table */
    .runs-table-wrapper {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      overflow-x: auto;
      overflow-y: hidden;
    }

    .table-header {
      display: grid;
      grid-template-columns: minmax(170px, 2fr) minmax(138px, 156px) 136px 76px 88px 96px 76px;
      gap: 10px;
      padding: 12px 16px;
      min-width: 850px;
      box-sizing: border-box;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      font-size: 11px;
      font-weight: 700;
      color: var(--mj-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .table-row {
      display: grid;
      grid-template-columns: minmax(170px, 2fr) minmax(138px, 156px) 136px 76px 88px 96px 76px;
      gap: 10px;
      padding: 12px 16px;
      min-width: 850px;
      box-sizing: border-box;
      border-bottom: 1px solid var(--mj-bg-surface-sunken);
      cursor: pointer;
      transition: background 0.15s ease;
      align-items: center;
    }

    .table-row:last-child {
      border-bottom: none;
    }

    .table-row:hover {
      background: var(--mj-bg-surface-card);
    }

    .table-row.is-selected {
      background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface));
      border-left: 3px solid var(--mj-brand-primary);
    }

    .table-row.is-running {
      background: color-mix(in srgb, var(--mj-brand-primary) 4%, var(--mj-bg-surface));
    }

    .table-row.is-running .test-name-link::after {
      content: '';
      display: inline-block;
      width: 8px;
      height: 8px;
      background: var(--mj-brand-primary);
      border-radius: 50%;
      margin-left: 8px;
      animation: pulse-dot 1.5s infinite;
    }

    @keyframes pulse-dot {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.3; }
    }

    .col {
      display: flex;
      align-items: center;
      font-size: 13px;
      color: var(--mj-text-secondary);
      min-width: 0;
      overflow: hidden;
    }

    .col-eval,
    .col-duration,
    .col-cost,
    .col-time,
    .col-score {
      white-space: nowrap;
      overflow: visible;
    }

    .test-name-link {
      font-weight: 600;
      color: var(--mj-text-primary);
      cursor: pointer;
      text-decoration: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .test-name-link:hover {
      color: var(--mj-brand-primary);
      text-decoration: underline;
    }

    .col-actions {
      gap: 6px;
      justify-content: flex-end;
    }

    .icon-btn {
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-muted);
      cursor: pointer;
      border-radius: 8px;
      font-size: 13px;
      transition: all 0.2s ease;
    }

    .icon-btn:hover {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      transform: translateY(-1px);
      box-shadow: var(--mj-shadow-md);
    }

    /* Table states */
    .table-loading {
      display: flex;
      justify-content: center;
      align-items: center;
      padding: 80px 40px;
    }

    /* Detail Panel Overlay */
    .detail-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: var(--mj-bg-overlay);
      z-index: 999;
    }

    /* Detail Panel */
    .score-in-progress {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-status-info-text);
      background: var(--mj-status-info-bg);
      padding: 2px 8px;
      border-radius: 999px;
    }
    .score-unavailable {
      color: var(--mj-text-muted);
      font-size: 13px;
    }
    .detail-inspector-tabs {
      display: flex;
      gap: 4px;
      padding: 8px 16px;
      border-bottom: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      flex-shrink: 0;
    }
    .inspector-tab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .inspector-tab:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .inspector-tab.active {
      background: var(--mj-bg-surface);
      color: var(--mj-brand-primary);
      border-color: var(--mj-border-default);
      font-weight: 600;
    }
    .detail-panel {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: 520px;
      max-width: 90vw;
      background: var(--mj-bg-surface);
      box-shadow: var(--mj-shadow-lg);
      z-index: 1000;
      display: flex;
      flex-direction: column;
      animation: slideIn 0.25s ease-out;
    }

    @keyframes slideIn {
      from { transform: translateX(100%); }
      to { transform: translateX(0); }
    }

    .detail-panel-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      padding: 20px 24px;
      border-bottom: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }

    .detail-title-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
      min-width: 0;
    }

    .detail-title-section h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .close-btn {
      width: 36px;
      height: 36px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 14px;
      flex-shrink: 0;
      margin-left: 12px;
      transition: all 0.15s ease;
    }

    .close-btn:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
    }

    .detail-panel-body {
      flex: 1;
      overflow-y: auto;
      padding: 20px 24px;
    }

    .detail-metrics {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 24px;
    }

    .detail-metric {
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-radius: 8px;
      border-left: 3px solid var(--mj-brand-primary);
    }

    .dm-label {
      display: block;
      font-size: 10px;
      font-weight: 700;
      color: var(--mj-text-disabled);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 6px;
    }

    .dm-value {
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .detail-section {
      margin-bottom: 24px;
    }

    .detail-section h4 {
      font-size: 13px;
      font-weight: 700;
      color: var(--mj-text-secondary);
      margin: 0 0 12px 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .detail-section h4 i {
      color: var(--mj-brand-primary);
      font-size: 14px;
    }

    /* Feedback Section */
    .existing-feedback {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      align-items: center;
      padding: 14px;
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      border-radius: 8px;
      font-size: 13px;
    }

    .feedback-label {
      font-weight: 600;
      color: var(--mj-text-muted);
    }

    .feedback-value {
      color: var(--mj-text-primary);
      font-weight: 500;
    }

    .feedback-comments {
      width: 100%;
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid color-mix(in srgb, var(--mj-status-success) 25%, var(--mj-bg-surface));
      font-size: 13px;
      color: var(--mj-text-secondary);
      font-style: italic;
    }

    .feedback-form {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .feedback-form label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
      margin-bottom: 6px;
    }

    .rating-buttons {
      display: flex;
      gap: 4px;
    }

    .rating-btn {
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 2px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
      cursor: pointer;
      transition: all 0.15s ease;
    }

    .rating-btn:hover {
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
    }

    .rating-btn.selected {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    .toggle-group {
      display: flex;
      gap: 8px;
    }

    .toggle-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      border: 2px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
      cursor: pointer;
      transition: all 0.15s ease;
    }

    .toggle-btn.active {
      border-color: var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .comments-row textarea {
      width: 100%;
      padding: 10px 12px;
      border: 2px solid var(--mj-border-default);
      border-radius: 8px;
      font-size: 13px;
      font-family: inherit;
      color: var(--mj-text-secondary);
      resize: vertical;
      box-sizing: border-box;
    }

    .comments-row textarea:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
    }

    .comments-row textarea::placeholder {
      color: var(--mj-text-disabled);
    }

    .submit-feedback-btn {
      align-self: flex-start;
    }

    /* Container-aware responsive layout for split-pane usage */
    @container runs-pane (max-width: 829px) {
      .filter-right {
        justify-content: flex-start;
      }

      .table-header,
      .table-row {
        grid-template-columns: minmax(150px, 1.8fr) 108px 132px 84px 76px;
        min-width: 590px;
        padding: 10px 14px;
      }

      .col-duration,
      .col-time {
        display: none;
      }
    }

    @container runs-pane (max-width: 599px) {
      .table-header,
      .table-row {
        grid-template-columns: minmax(130px, 1.6fr) 130px 84px 74px;
        min-width: 450px;
        padding: 10px 12px;
      }

      .col-eval,
      .col-duration,
      .col-time {
        display: none;
      }
    }

    /* Responsive fallback */
    @media (max-width: 1200px) {
      .filter-bar {
        flex-direction: column;
        align-items: stretch;
      }

      .filter-left, .filter-right {
        justify-content: flex-start;
      }
    }

    @media (max-width: 768px) {
      .stats-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .detail-panel {
        width: 100vw;
        max-width: 100vw;
      }
    }

    @media (max-width: 480px) {
      .table-header, .table-row {
        grid-template-columns: 1fr 80px 60px;
      }

      .col-score, .col-duration {
        display: none;
      }

      .chip {
        min-height: 44px;
        padding: 8px 14px;
      }

      .table-row {
        min-height: 44px;
      }
    }
  `]
})
export class TestingRunsComponent implements OnInit, OnDestroy {
  @Input() InitialState: Record<string, unknown> | null = null;

  /** @deprecated Use {@link InitialState}. */
  @Input() set initialState(value: Record<string, unknown> | null) {
    this.InitialState = value;
  }
  /** @deprecated Use {@link InitialState}. */
  get initialState(): Record<string, unknown> | null {
    return this.InitialState;
  }
  /** When true, the inner bespoke .page-header is hidden — the parent shell owns the chrome. */
  @Input() HideToolbar = false;
  @Output() StateChange = new EventEmitter<UserSettingObject>();

  /**
   * @deprecated Use {@link StateChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (stateChange) keeps working. Must stay AFTER StateChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() stateChange = this.StateChange;

  private destroy$ = new Subject<void>();
  private filterTrigger$ = new BehaviorSubject<void>(undefined);

  // Filter state
  FilterState: RunsFilterState = {
    status: 'all',
    timeRange: 'month',
    searchText: ''
  };

  /** @deprecated Use {@link FilterState}. */
  get filterState(): RunsFilterState {
    return this.FilterState;
  }
  /** @deprecated Use {@link FilterState}. */
  set filterState(value: RunsFilterState) {
    this.FilterState = value;
  }

  // Feedback form state
  FeedbackRating = 5;

  /** @deprecated Use {@link FeedbackRating}. */
  get feedbackRating() {
    return this.FeedbackRating;
  }
  /** @deprecated Use {@link FeedbackRating}. */
  set feedbackRating(value) {
    this.FeedbackRating = value;
  }
  FeedbackIsCorrect: boolean | null = null;

  /** @deprecated Use {@link FeedbackIsCorrect}. */
  get feedbackIsCorrect(): boolean | null {
    return this.FeedbackIsCorrect;
  }
  /** @deprecated Use {@link FeedbackIsCorrect}. */
  set feedbackIsCorrect(value: boolean | null) {
    this.FeedbackIsCorrect = value;
  }
  FeedbackComments = '';

  /** @deprecated Use {@link FeedbackComments}. */
  get feedbackComments() {
    return this.FeedbackComments;
  }
  /** @deprecated Use {@link FeedbackComments}. */
  set feedbackComments(value) {
    this.FeedbackComments = value;
  }
  IsSubmittingFeedback = false;
  IsRefreshing = false;

  SelectedRun: TestRunWithFeedbackSummary | null = null;

  /** Latest filtered/visible runs, cached for state reporting (agent context). */
  private latestVisibleRuns: TestRunWithFeedbackSummary[] = [];

  private readonly evalPrefsService = inject(EvaluationPreferencesService);
  EvalPreferences: EvaluationPreferences = { ...DEFAULT_EVALUATION_PREFERENCES };
  public InspectorTab: 'details' | 'tape' | 'diff' | 'promote' = 'details';

  public get SelectedEvidenceEntity(): InspectableRunEntity | null {
    if (!this.SelectedRun) return null;
    return ResolveInspectableRunEntity(this.SelectedRun.targetType);
  }

  public get SelectedEvidenceRunId(): string | null {
    const id = this.SelectedRun?.targetLogID?.trim();
    return id && id.length > 0 ? id : null;
  }

  public PromotionSuiteOptions: PromotionSuiteOption[] = [];

  private async loadPromotionSuiteOptions(): Promise<void> {
    try {
      await TestEngineBase.Instance.Config(false);
      this.PromotionSuiteOptions = (TestEngineBase.Instance.TestSuites ?? []).map((s) => ({ ID: s.ID, Name: s.Name }));
      this.cdr.markForCheck();
    } catch {
      // Non-fatal: suite list remains empty until TestEngineBase initializes
    }
  }

  public SetInspectorTab(tab: 'details' | 'tape' | 'diff' | 'promote'): void {
    this.InspectorTab = tab;
    this.cdr.markForCheck();
  }

  public OnInspectorForkRequested(): void {
    this.SetInspectorTab('diff');
  }

  public OnInspectorPromoteRequested(): void {
    this.SetInspectorTab('promote');
  }

  // Observables
  FilteredRuns$!: Observable<TestRunWithFeedbackSummary[]>;
  FilteredStats$!: Observable<FilteredStats>;

  // Constants
  readonly StatusChips: Array<{ value: StatusFilter; label: string; icon: string }> = [
    { value: 'all', label: 'All', icon: '' },
    { value: 'running', label: 'Running', icon: 'fa-solid fa-spinner fa-spin' },
    { value: 'passed', label: 'Passed', icon: 'fa-solid fa-check' },
    { value: 'failed', label: 'Failed', icon: 'fa-solid fa-times' },
    { value: 'error', label: 'Error', icon: 'fa-solid fa-exclamation-triangle' }
  ];

  readonly RatingValues: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  constructor(
    public InstrumentationService: TestingInstrumentationService,
    private testingDialogService: TestingDialogService,
    private cdr: ChangeDetectorRef,
    private viewContainerRef: ViewContainerRef
  ) {}

  /** @deprecated Use {@link InstrumentationService}. */
  public get instrumentationService(): TestingInstrumentationService {
    return this.InstrumentationService;
  }
  /** @deprecated Use {@link InstrumentationService}. */
  public set instrumentationService(value: TestingInstrumentationService) {
    this.InstrumentationService = value;
  }

  ngOnInit(): void {
    this.applyInitialState();
    this.updateServiceDateRange();
    this.setupObservables();
    void this.loadPromotionSuiteOptions();
    this.subscribeToAgentFilterIntents();
    this.subscribeToAgentSelectionIntents();
    this.evalPrefsService.preferences$.pipe(takeUntil(this.destroy$)).subscribe((prefs) => {
      this.EvalPreferences = prefs;
      this.cdr.markForCheck();
    });
  }

  /**
   * Apply agent-driven run-SELECTION intents published on the shared
   * instrumentation service (from the dashboard's `SelectTestRun` / open-run
   * client tools). The dashboard owns no `SelectedRun` UI state — it publishes a
   * target run id (+ open flag + monotonic nonce) here, and this surface resolves
   * it against the currently-loaded runs. Read-only navigational affordance:
   * selecting opens the detail panel; `open` additionally opens the run's record
   * in the entity workspace. Neither executes a test.
   */
  private subscribeToAgentSelectionIntents(): void {
    let lastNonce = -1;
    combineLatest([
      this.InstrumentationService.runSelectionIntent$,
      this.InstrumentationService.testRunsWithFeedback$,
    ]).pipe(
      takeUntil(this.destroy$)
    ).subscribe(([intent, runs]) => {
      if (!intent || intent.nonce === lastNonce) {
        return;
      }
      const run = runs.find(r => r.id.toLowerCase() === intent.runId.toLowerCase());
      if (!run) {
        return; // Run not in the loaded set yet; a later testRunsWithFeedback$ tick may carry it.
      }
      lastNonce = intent.nonce;
      this.SelectRun(run);
      if (intent.open) {
        SharedService.Instance.OpenEntityRecord('MJ: Test Runs', CompositeKey.FromID(run.id));
      }
      this.emitStateChange();
      this.cdr.markForCheck();
    });
  }

  /**
   * Apply agent-driven filter intents published on the shared instrumentation
   * service (from the Testing dashboard's `FilterTestsByStatus` / `SearchTests`
   * client tools). Decouples those tools from this component's lifetime — the
   * intent is replayed via BehaviorSubject when this surface mounts.
   */
  private subscribeToAgentFilterIntents(): void {
    this.InstrumentationService.runsFilterIntent$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(intent => {
      if (!intent) return;
      let changed = false;
      if (intent.status && intent.status !== this.FilterState.status) {
        this.FilterState.status = intent.status;
        changed = true;
      }
      if (intent.searchText != null && intent.searchText !== this.FilterState.searchText) {
        this.FilterState.searchText = intent.searchText;
        changed = true;
      }
      if (changed) {
        this.filterTrigger$.next();
        this.emitStateChange();
        this.cdr.markForCheck();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  @HostListener('document:keydown.escape')
  OnEscapeKey(): void {
    if (this.SelectedRun) {
      this.CloseDetailPanel();
    }
  }

  // ------- Public Methods -------

  SetStatusFilter(status: StatusFilter): void {
    this.FilterState.status = status;
    this.filterTrigger$.next();
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  OnTimeRangeChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    this.FilterState.timeRange = select.value as TimeRange;
    this.updateServiceDateRange();
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  OnSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.FilterState.searchText = input.value;
    this.filterTrigger$.next();
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  ClearSearch(): void {
    this.FilterState.searchText = '';
    this.filterTrigger$.next();
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  Refresh(): void {
    this.IsRefreshing = true;
    this.InstrumentationService.refresh();
    setTimeout(() => {
      this.IsRefreshing = false;
      this.cdr.markForCheck();
    }, 1000);
  }

  StartNewTest(): void {
    console.log('[TestingRuns] StartNewTest called, service IsPanelOpen before:', this.testingDialogService.IsPanelOpen);
    this.testingDialogService.OpenAsPanel();
    console.log('[TestingRuns] After OpenAsPanel, IsPanelOpen:', this.testingDialogService.IsPanelOpen);
  }

  SelectRun(run: TestRunWithFeedbackSummary): void {
    if (!UUIDsEqual(this.SelectedRun?.id, run.id)) {
      this.InspectorTab = 'details';
    }
    this.SelectedRun = run;
    this.resetFeedbackForm();
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  CloseDetailPanel(): void {
    this.SelectedRun = null;
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  NavigateToTest(run: TestRunWithFeedbackSummary, event: MouseEvent): void {
    event.stopPropagation();
    SharedService.Instance.OpenEntityRecord('MJ: Test Runs', CompositeKey.FromID(run.id));
  }

  RerunTest(run: TestRunWithFeedbackSummary): void {
    if (!run.testId) return;
    this.testingDialogService.OpenTestPanel(run.testId);
  }

  async SubmitFeedback(): Promise<void> {
    if (!this.SelectedRun) return;

    this.IsSubmittingFeedback = true;
    this.cdr.markForCheck();

    const success = await this.InstrumentationService.submitFeedback(
      this.SelectedRun.id,
      this.FeedbackRating,
      this.FeedbackIsCorrect === true,
      this.FeedbackComments
    );

    this.IsSubmittingFeedback = false;

    if (success) {
      // Update the selected run to reflect feedback was submitted
      this.SelectedRun = {
        ...this.SelectedRun,
        hasHumanFeedback: true,
        humanRating: this.FeedbackRating,
        humanIsCorrect: this.FeedbackIsCorrect,
        humanComments: this.FeedbackComments
      };
    }

    this.cdr.markForCheck();
  }

  OnFeedbackCommentInput(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    this.FeedbackComments = textarea.value;
  }

  TrackByRunId(_index: number, run: TestRunWithFeedbackSummary): string {
    return run.id;
  }

  // ------- Formatting Helpers -------

  FormatDuration(milliseconds: number): string {
    if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`;
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  }

  FormatRelativeTime(date: Date): string {
    const now = Date.now();
    const then = date instanceof Date ? date.getTime() : new Date(date).getTime();
    const diffMs = now - then;
    const diffMinutes = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);

    if (diffMinutes < 1) return 'Just now';
    if (diffMinutes < 60) return `${diffMinutes}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;

    return this.formatShortDate(date);
  }

  FormatDateTime(date: Date): string {
    const d = date instanceof Date ? date : new Date(date);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  FormatPercent(value: number): string {
    return `${Math.round(value)}%`;
  }

  FormatCostTotal(cost: number): string {
    if (cost < 0.01) return '$0.00';
    if (cost < 1) return `$${cost.toFixed(2)}`;
    return `$${cost.toFixed(2)}`;
  }

  // ------- Private Methods -------

  private setupObservables(): void {
    const data$ = this.InstrumentationService.testRunsWithFeedback$.pipe(
      takeUntil(this.destroy$)
    );

    this.FilteredRuns$ = combineLatest([data$, this.filterTrigger$]).pipe(
      map(([runs]) => this.applyClientFilters(runs)),
      tap(runs => {
        this.latestVisibleRuns = runs;
        // Re-report so the dashboard's agent context reflects the visible set.
        this.emitStateChange();
      }),
      takeUntil(this.destroy$)
    );

    this.FilteredStats$ = this.FilteredRuns$.pipe(
      map(runs => this.computeStats(runs)),
      takeUntil(this.destroy$)
    );
  }

  private applyClientFilters(runs: TestRunWithFeedbackSummary[]): TestRunWithFeedbackSummary[] {
    let filtered = runs;

    filtered = this.filterByStatus(filtered);
    filtered = this.filterBySearch(filtered);
    filtered = this.sortRunsWithRunningFirst(filtered);

    return filtered;
  }

  private filterByStatus(runs: TestRunWithFeedbackSummary[]): TestRunWithFeedbackSummary[] {
    const status = this.FilterState.status;
    if (status === 'all') return runs;

    const statusMap: Record<string, string[]> = {
      running: ['Running'],
      passed: ['Passed'],
      failed: ['Failed'],
      error: ['Error', 'Timeout']
    };

    const validStatuses = statusMap[status] ?? [];
    return runs.filter(r => validStatuses.includes(r.status));
  }

  private filterBySearch(runs: TestRunWithFeedbackSummary[]): TestRunWithFeedbackSummary[] {
    const text = this.FilterState.searchText.toLowerCase().trim();
    if (!text) return runs;
    return runs.filter(r => r.testName.toLowerCase().includes(text));
  }

  private sortRunsWithRunningFirst(runs: TestRunWithFeedbackSummary[]): TestRunWithFeedbackSummary[] {
    return [...runs].sort((a, b) => {
      // Running tests at the top
      if (a.status === 'Running' && b.status !== 'Running') return -1;
      if (a.status !== 'Running' && b.status === 'Running') return 1;
      // Then by StartedAt DESC
      return b.runDateTime.getTime() - a.runDateTime.getTime();
    });
  }

  private computeStats(runs: TestRunWithFeedbackSummary[]): FilteredStats {
    const total = runs.length;
    if (total === 0) {
      return { totalRuns: 0, passRate: 0, avgDuration: 0, totalCost: 0 };
    }

    const passed = runs.filter(r => r.status === 'Passed').length;
    const passRate = (passed / total) * 100;

    const completedRuns = runs.filter(r => r.duration > 0 && r.status !== 'Running');
    const avgDuration = completedRuns.length > 0
      ? completedRuns.reduce((sum, r) => sum + r.duration, 0) / completedRuns.length
      : 0;

    const totalCost = runs.reduce((sum, r) => sum + r.cost, 0);

    return { totalRuns: total, passRate, avgDuration, totalCost };
  }

  private updateServiceDateRange(): void {
    const now = new Date();
    let startDate: Date;

    switch (this.FilterState.timeRange) {
      case 'today':
        startDate = new Date(now);
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case '90days':
        startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        break;
      default:
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
    }

    this.InstrumentationService.setDateRange(startDate, now);
  }

  private applyInitialState(): void {
    if (!this.InitialState) return;

    const state = this.InitialState;
    if (state['status'] && typeof state['status'] === 'string') {
      this.FilterState.status = state['status'] as StatusFilter;
    }
    if (state['timeRange'] && typeof state['timeRange'] === 'string') {
      this.FilterState.timeRange = state['timeRange'] as TimeRange;
    }
    if (state['searchText'] && typeof state['searchText'] === 'string') {
      this.FilterState.searchText = state['searchText'] as string;
    }
  }

  private emitStateChange(): void {
    this.StateChange.emit({
      status: this.FilterState.status,
      timeRange: this.FilterState.timeRange,
      searchText: this.FilterState.searchText,
      // Richer state for the dashboard's agent context (selected run id+NAME,
      // visible run names + count, detail-panel state). Read-only — the dashboard
      // does not mutate this; it only publishes it to the agent.
      visibleRunCount: this.latestVisibleRuns.length,
      visibleRunNames: this.latestVisibleRuns.map(r => r.testName),
      selectedRunId: this.SelectedRun?.id ?? null,
      selectedRunName: this.SelectedRun?.testName ?? null,
      detailPanelOpen: this.SelectedRun != null
    });
  }

  private resetFeedbackForm(): void {
    this.FeedbackRating = 5;
    this.FeedbackIsCorrect = null;
    this.FeedbackComments = '';
    this.IsSubmittingFeedback = false;
  }

  private formatShortDate(date: Date): string {
    const d = date instanceof Date ? date : new Date(date);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
}
