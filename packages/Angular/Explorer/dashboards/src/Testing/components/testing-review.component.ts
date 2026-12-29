import {
  Component,
  OnInit,
  OnDestroy,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  ChangeDetectionStrategy
} from '@angular/core';
import { Subject, Observable, combineLatest, BehaviorSubject } from 'rxjs';
import { takeUntil, map, shareReplay } from 'rxjs/operators';
import {
  TestingInstrumentationService,
  FeedbackPending,
  FeedbackStats,
  TestRunWithFeedbackSummary,
  EvaluationSummaryMetrics
} from '../services/testing-instrumentation.service';
import { UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, RunView } from '@memberjunction/core';
import { SharedService, UserSettingObject } from '@memberjunction/ng-shared';
import {
  CohortDisagreement,
  type CalibrationQueueItem,
  type DisagreementItem,
} from '@memberjunction/ng-testing';
import type { MatrixColumn, RubricVersionCard } from '@memberjunction/ng-rubrics';
import { DEFAULT_CALIBRATION_PASS_THRESHOLD } from '@memberjunction/testing-engine-base';
import { LoadTestingWorkbenchFilters, SaveTestingWorkbenchFilters } from '../testing-workbench-prefs';
import {
  LoadSubjectComparisonMatrix,
  LoadTestingWorkbenchSnapshot,
  type ComparisonSubjectOption,
} from '../testing-workbench-data';

type ViewMode = 'queue' | 'history' | 'judges';
type HistorySort = 'date' | 'rating' | 'test-name';

interface ReviewFormState {
  rating: number | null;
  isCorrect: boolean | null;
  comments: string;
}

@Component({
  standalone: false,
  selector: 'app-testing-review',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (HideToolbar) {
      <ng-container *ngTemplateOutlet="content"></ng-container>
    } @else {
      <mj-page-layout>
        <mj-page-header
          Title="Review & Judges"
          Icon="fa-solid fa-clipboard-check"
          Subtitle="Human review queue, judge calibration, and rubric comparison">
          <div meta>
            @if (PendingCount > 0) {
              <mj-stat-badge
                Icon="fa-solid fa-hourglass-half"
                [Count]="PendingCount"
                Label="pending"
                Variant="warning">
              </mj-stat-badge>
            }
          </div>
          <div actions>
            <mj-refresh-button [Loading]="IsRefreshing" (Clicked)="Refresh()"></mj-refresh-button>
          </div>
        </mj-page-header>
        <mj-page-body>
          <ng-container *ngTemplateOutlet="content"></ng-container>
        </mj-page-body>
      </mj-page-layout>
    }

    <ng-template #content>
    <!-- Inner page content -->
    <div class="review-page">
      @if (DisagreementError) {
        <p role="alert">{{ DisagreementError }}</p>
      }
      @if (Disagreement.length) {
        <section class="rubric-disagreement" aria-label="Rubric disagreement">
          <h3>Rubric disagreement</h3>
          @for (row of Disagreement; track $index) {
            <p>
              {{ row.name }}
              CriterionKey <code>{{ row.key }}</code>
              — human {{ row.humanMean }} / AI {{ row.aiMean }}
              @if (row.runId) {
                <button type="button" mjButton variant="secondary" size="sm" (click)="OpenRun(row.runId)">Open run</button>
              }
            </p>
          }
        </section>
      }

      <!-- KPI Summary Row -->
      @if (Metrics) {
        <mj-surface class="review-kpi-surface" Level="bare" [Frameless]="true" Padding="none" style="margin-bottom: 20px;">
          <div class="kpi-row" style="margin-bottom: 0;">
            <mj-stat-tile class="kpi-card" Label="Pending Review" [Value]="Metrics.humanPendingCount" IconName="clock" [IconTone]="Metrics.humanPendingCount > 0 ? 'warning' : 'neutral'" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="kpi-card" Label="Reviewed" [Value]="Metrics.humanReviewedCount" IconName="check" IconTone="success" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="kpi-card" Label="Avg Rating" [Value]="FormatDecimal(Metrics.humanAvgRating, 1) + '/10'" IconName="activity" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
            <mj-stat-tile class="kpi-card" Label="Agreement Rate" [Value]="FormatDecimal(Metrics.agreementRate, 0) + '%'" IconName="check" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
          </div>
        </mj-surface>
      }

      <!-- View Mode Toggle -->
      <div class="view-toggle-bar">
        <div class="toggle-group">
          <button class="toggle-btn" [class.active]="CurrentView === 'queue'" (click)="SetView('queue')">
            <i class="fa-solid fa-list-check"></i>
            Review Queue
          </button>
          <button class="toggle-btn" [class.active]="CurrentView === 'history'" (click)="SetView('history')">
            <i class="fa-solid fa-clock-rotate-left"></i>
            History
          </button>
          <button class="toggle-btn" [class.active]="CurrentView === 'judges'" (click)="SetView('judges')" data-testid="review-judges-tab-btn">
            <i class="fa-solid fa-scale-balanced"></i>
            Judges &amp; Calibration
          </button>
        </div>
      </div>

      <!-- Review Queue View -->
      @if (CurrentView === 'queue') {
        <div class="content-card">
          @if (PendingItems.length === 0) {
            <mj-empty-state Variant="success"
              Title="All caught up!"
              Message="No tests currently require human review." />
          } @else {
            <div class="queue-list">
              @for (item of PendingItems; track item.testRunID) {
                <mj-accordion-panel
                  Size="sm"
                  [FlushBody]="true"
                  [Expanded]="IsItemExpanded(item.testRunID)"
                  (ExpandedChange)="OnItemExpandedChange(item.testRunID, $event)">
                  <ng-template mjAccordionTitle>
                    <div class="item-info">
                      <div class="item-name">{{ item.testName }}</div>
                      <div class="item-meta">
                        <span class="meta-time">
                          <i class="fa-solid fa-clock"></i>
                          {{ FormatRelativeTime(item.runDateTime) }}
                        </span>
                        <app-score-indicator [score]="item.automatedScore" [showBar]="true"></app-score-indicator>
                        <app-test-status-badge [status]="$any(item.automatedStatus)"></app-test-status-badge>
                        @if (item.automatedStatus === 'Failed' && item.automatedScore >= 0.8) {
                          <span class="meta-failure-hint" title="Score met threshold, but an assertion or gate failed">{{ item.failureHint || 'check failed' }}</span>
                        }
                      </div>
                    </div>
                  </ng-template>
                  <ng-template mjAccordionActions>
                    <span class="reason-badge" [class]="'reason-' + item.reason">
                      @if (item.reason === 'no-feedback') {
                        <i class="fa-solid fa-comment-slash"></i> No Feedback
                      } @else if (item.reason === 'high-score-failed') {
                        <i class="fa-solid fa-triangle-exclamation"></i> Score Mismatch
                      } @else {
                        <i class="fa-solid fa-circle-question"></i> Needs Verification
                      }
                    </span>
                  </ng-template>
                  <ng-template mjAccordionBody>
                    <div class="review-form-panel">
                      <!-- Rating -->
                      <div class="form-section">
                        <label class="form-label">Rating</label>
                        <div class="rating-row">
                          @for (n of RatingNumbers; track n) {
                            <button class="rating-circle"
                                    [class.selected]="FormState.rating != null && n <= FormState.rating"
                                    [class.current]="FormState.rating === n"
                                    (click)="SelectRating(n)">
                              {{ n }}
                            </button>
                          }
                          @if (FormState.rating != null) {
                            <span class="rating-display">{{ FormState.rating }}/10</span>
                          }
                        </div>
                      </div>

                      <!-- Correctness -->
                      <div class="form-section">
                        <label class="form-label">Is the automated result correct?</label>
                        <div class="correctness-row">
                          <button class="correctness-btn correct"
                                  [class.active]="FormState.isCorrect === true"
                                  (click)="SelectCorrectness(true)">
                            <i class="fa-solid fa-check"></i> Correct
                          </button>
                          <button class="correctness-btn incorrect"
                                  [class.active]="FormState.isCorrect === false"
                                  (click)="SelectCorrectness(false)">
                            <i class="fa-solid fa-xmark"></i> Incorrect
                          </button>
                        </div>
                      </div>

                      <!-- Notes -->
                      <div class="form-section">
                        <label class="form-label">Notes (optional)</label>
                        <textarea class="notes-textarea"
                                  rows="3"
                                  placeholder="Add any comments about this evaluation..."
                                  [value]="FormState.comments"
                                  (input)="OnCommentsChange($event)"></textarea>
                      </div>

                      <!-- Actions -->
                      <div class="form-actions">
                        <button class="submit-btn"
                                [disabled]="!IsFormValid || IsSubmitting"
                                (click)="SubmitReview(item)">
                          <i class="fa-solid fa-paper-plane"></i>
                          {{ IsSubmitting ? 'Submitting...' : 'Submit' }}
                        </button>
                        <button class="skip-btn" (click)="SkipItem()">
                          <i class="fa-solid fa-forward"></i> Skip
                        </button>
                      </div>
                    </div>
                  </ng-template>
                </mj-accordion-panel>
              }
            </div>
          }
        </div>
      }

      <!-- History View -->
      @if (CurrentView === 'history') {
        <div class="content-card">
          <!-- Filter Bar -->
          <div class="history-filters">
            <div class="search-wrapper">
              <i class="fa-solid fa-search"></i>
              <input type="text"
                     placeholder="Search by test name..."
                     [value]="HistorySearchText"
                     (input)="OnHistorySearch($event)" />
            </div>
            <div class="sort-control">
              <label>Sort by:</label>
              <select [value]="HistorySortField" (change)="OnHistorySortChange($event)">
                <option value="date">Date</option>
                <option value="rating">Rating</option>
                <option value="test-name">Test Name</option>
              </select>
            </div>
          </div>

          @if (FilteredHistoryItems.length === 0) {
            <mj-empty-state Icon="fa-solid fa-folder-open"
              Title="No reviewed items"
              Message="Reviewed tests will appear here once feedback is submitted." />
          } @else {
            <div class="history-list">
              @for (item of FilteredHistoryItems; track item.id) {
                <div class="history-item">
                  <div class="history-item-main">
                    <div class="history-name">{{ item.testName }}</div>
                    <div class="history-date">
                      <i class="fa-solid fa-calendar"></i>
                      {{ FormatRelativeTime(item.runDateTime) }}
                    </div>
                  </div>
                  <div class="history-rating">
                    <div class="rating-dots">
                      @for (n of RatingNumbers; track n) {
                        <span class="rating-dot" [class.filled]="item.humanRating != null && n <= item.humanRating"></span>
                      }
                    </div>
                    <span class="rating-label">{{ item.humanRating ?? 0 }}/10</span>
                  </div>
                  <div class="history-verdict">
                    @if (item.humanIsCorrect === true) {
                      <span class="verdict correct">
                        <i class="fa-solid fa-check"></i> Correct
                      </span>
                    } @else if (item.humanIsCorrect === false) {
                      <span class="verdict incorrect">
                        <i class="fa-solid fa-xmark"></i> Incorrect
                      </span>
                    }
                  </div>
                  <div class="history-auto-score">
                    @if (item.score == null) {
                      <span class="score-unavailable">—</span>
                    } @else {
                      <app-score-indicator [score]="item.score" [showBar]="true"></app-score-indicator>
                    }
                  </div>
                  @if (item.humanComments) {
                    <div class="history-comments"
                         [class.expanded]="ExpandedHistoryId === item.id"
                         (click)="ToggleHistoryComment(item.id)">
                      <p>{{ item.humanComments }}</p>
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>
      }

      <!-- Calibration Insights -->
      @if (CurrentView !== 'judges' && Metrics && Metrics.humanReviewedCount > 0) {
      <div class="calibration-section">
        <h3>
          <i class="fa-solid fa-scale-balanced"></i>
          Human vs Auto Agreement
        </h3>
        <div class="calibration-body">
          <div class="gauge-display">
            <div class="gauge-ring">
              <svg viewBox="0 0 120 120" class="gauge-svg">
                <circle cx="60" cy="60" r="52" fill="none" class="gauge-track" stroke-width="10" />
                <circle cx="60" cy="60" r="52" fill="none"
                        [attr.stroke]="AgreementColor"
                        stroke-width="10"
                        stroke-linecap="round"
                        [attr.stroke-dasharray]="AgreementDash"
                        stroke-dashoffset="0"
                        transform="rotate(-90 60 60)" />
              </svg>
              <div class="gauge-value">{{ FormatDecimal(AgreementRate, 0) }}%</div>
            </div>
          </div>
          <div class="calibration-text">
            <p class="calibration-description">
              Measures how often human reviewers agree with automated evaluation scores.
            </p>
            @if (AgreementRate < 70) {
              <mj-alert Variant="warning">
                Low agreement may indicate evaluation criteria need refinement.
              </mj-alert>
            }
          </div>
        </div>
      </div>
      }

      <!-- Judges & Calibration View -->
      @if (CurrentView === 'judges') {
        <div class="judges-workspace" data-testid="judges-calibration-workspace">
          @if (JudgesLoading) {
            <div class="judges-loading"><mj-loading text="Loading judge calibration & rubrics..."></mj-loading></div>
          } @else {
            @if (JudgesErrorMessage) {
              <mj-alert Variant="error" Size="sm" [Message]="JudgesErrorMessage"></mj-alert>
            }
            <div class="judges-grid">
              <section class="content-card judges-card">
                <div class="judges-card-head">
                  <h3><i class="fa-solid fa-scale-balanced" aria-hidden="true"></i> Judge Calibration</h3>
                </div>
                @if (CalibrationSamples.length === 0) {
                  <mj-empty-state
                    Size="compact"
                    Icon="fa-solid fa-scale-balanced"
                    Title="No calibration pairs yet"
                    Message="Submit human ratings in the Review Queue or run a calibration suite to measure Cohen's Kappa agreement between human reviewers and LLM judges."
                    ActionText="Go to Review Queue"
                    ActionIcon="fa-solid fa-list-check"
                    (Action)="SetView('queue')" />
                } @else {
                  <mj-judge-calibration-widget
                    [Samples]="CalibrationSamples"
                    [DecisionThreshold]="CalibrationThreshold"
                    [DecisionLabel]="CalibrationDecisionLabel"
                    [ReferenceLabel]="CalibrationReferenceLabel"
                    (ThresholdChange)="OnCalibrationThresholdChange($event)">
                  </mj-judge-calibration-widget>
                }
              </section>

              <section class="content-card judges-card">
                <div class="judges-card-head">
                  <h3><i class="fa-solid fa-table-columns" aria-hidden="true"></i> Rubric Comparison Matrix</h3>
                  <select
                    class="judges-select"
                    aria-label="Select subject evaluation"
                    [ngModel]="SelectedComparisonSubjectKey"
                    (ngModelChange)="OnSelectComparisonSubject($event)">
                    <option value="">{{ ComparisonSubjectOptions.length > 0 ? 'Select a subject evaluation…' : 'No submitted evaluations found' }}</option>
                    @for (opt of ComparisonSubjectOptions; track opt.Key) {
                      <option [value]="opt.Key">{{ opt.Label }}</option>
                    }
                  </select>
                </div>
                @if (ComparisonErrorMessage) {
                  <mj-alert Variant="error" Size="sm" [Message]="ComparisonErrorMessage"></mj-alert>
                }
                @if (ComparisonLoading) {
                  <p class="judges-muted">Loading evaluations for selected subject…</p>
                } @else if (!SelectedComparisonSubjectKey) {
                  <p class="judges-muted">Choose a subject evaluation above to compare Human, LLM Judge, and Decision Judge scores side by side.</p>
                } @else {
                  <mj-rubric-comparison-matrix
                    [Keys]="ComparisonKeys"
                    [Columns]="ComparisonColumns"
                    [Provider]="ProviderToUse">
                  </mj-rubric-comparison-matrix>
                }
              </section>
            </div>

            <section class="content-card judges-card">
              <div class="judges-card-head">
                <h3><i class="fa-solid fa-code-branch" aria-hidden="true"></i> Rubric Version Board</h3>
              </div>
              <mj-rubric-version-board
                [Cards]="RubricVersionCards"
                (Open)="OnOpenRubricVersion($event)">
              </mj-rubric-version-board>
            </section>
          }
        </div>
      }
    </div>
    </ng-template>
  `,
  styles: [`
    .judges-workspace { display: flex; flex-direction: column; gap: 16px; }
    .judges-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 16px; }
    .judges-card { padding: 16px; }
    .judges-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
    .judges-card-head h3 { margin: 0; font-size: 15px; display: flex; align-items: center; gap: 8px; color: var(--mj-text-primary); }
    .judges-select { padding: 6px 10px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); color: var(--mj-text-primary); font-size: 12px; max-width: 280px; }
    .judges-muted { color: var(--mj-text-muted); font-size: 13px; margin: 8px 0; }
    .judges-loading { padding: 32px; text-align: center; }

    :host {
      display: block;
      height: 100%;
    }

    .review-page {
      padding: 16px;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      box-sizing: border-box;
      container-type: inline-size;
      container-name: review-pane;
    }

    /* Page Header */
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      background: var(--mj-bg-surface);
      padding: 20px;
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
    }

    .header-left {
      display: flex;
      align-items: center;
      gap: 16px;
    }

    .header-left h2 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .header-left h2 i {
      color: var(--mj-brand-primary);
    }

    .pending-badge {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 14px;
      background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
      border: 1px solid var(--mj-status-warning);
      border-radius: 20px;
    }

    .badge-count {
      background: var(--mj-status-warning);
      color: var(--mj-status-on-warning);
      min-width: 24px;
      height: 24px;
      padding: 0 6px;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 700;
    }

    .badge-text {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-status-warning);
    }

    .refresh-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 18px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-muted);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .refresh-btn:hover:not(:disabled) {
      background: var(--mj-bg-surface-card);
      border-color: var(--mj-border-strong);
    }

    .refresh-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    /* KPI Row — always 4x1 or 2x2 (never 3+1 orphan wrap) */
    .kpi-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }

    @container review-pane (max-width: 720px) {
      .kpi-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    @container review-pane (max-width: 340px) {
      .kpi-row {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .kpi-card {
      background: var(--mj-bg-surface);
      padding: 20px;
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      display: flex;
      align-items: center;
      gap: 16px;
    }

    .kpi-icon {
      width: 48px;
      height: 48px;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      color: var(--mj-text-inverse);
      flex-shrink: 0;
    }

    .kpi-icon.orange { background: var(--mj-status-warning); }
    .kpi-icon.green { background: var(--mj-status-success); }
    .kpi-icon.gold { background: var(--mj-status-warning); }
    .kpi-icon.blue { background: var(--mj-brand-primary); }

    .kpi-content {
      flex: 1;
      min-width: 0;
    }

    .kpi-value {
      font-size: 26px;
      font-weight: 700;
      color: var(--mj-text-primary);
      line-height: 1;
      margin-bottom: 4px;
    }

    .kpi-unit {
      font-size: 14px;
      font-weight: 500;
      color: var(--mj-text-muted);
    }

    .kpi-label {
      font-size: 11px;
      color: var(--mj-text-muted);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    /* View Toggle */
    .view-toggle-bar {
      margin-bottom: 20px;
    }

    .toggle-group {
      display: inline-flex;
      background: var(--mj-bg-surface);
      border-radius: 10px;
      box-shadow: var(--mj-shadow-sm);
      overflow: hidden;
    }

    .toggle-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 24px;
      border: none;
      background: var(--mj-bg-surface);
      color: var(--mj-text-muted);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .toggle-btn:hover:not(.active) {
      background: var(--mj-bg-surface-card);
    }

    .toggle-btn.active {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    /* Content Card */
    .content-card {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      overflow: hidden;
      margin-bottom: 20px;
    }

    /* Queue List */
    .queue-list {
      max-height: 600px;
      overflow-y: auto;
    }

    /* Queue items migrated to <mj-accordion-panel> — the panel owns the row
       chrome (border, hover, expanded state) and the chevron toggle, so the
       bespoke .queue-item / .queue-item-header / .expand-toggle styles were
       removed. */

    .item-info {
      flex: 1;
      min-width: 0;
    }

    .item-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      margin-bottom: 6px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .item-meta {
      display: flex;
      gap: 14px;
      font-size: 12px;
      color: var(--mj-text-muted);
      align-items: center;
      flex-wrap: wrap;
    }

    .meta-time {
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .meta-failure-hint {
      font-size: 11px;
      color: var(--mj-status-warning-text);
      font-style: italic;
    }

    /* .item-actions-area removed — the reason badge now lives in the accordion's
       [mjAccordionActions] slot, which provides its own flex container. */

    .reason-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 16px;
      font-size: 11px;
      font-weight: 600;
    }

    .reason-no-feedback {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .reason-high-score-failed {
      background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
      color: var(--mj-status-warning);
    }

    .reason-low-score-passed {
      background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
      color: var(--mj-status-warning);
    }

    /* .expand-toggle removed — the bespoke chevron was replaced by
       <mj-accordion-panel>'s built-in chevron. */

    /* Review Form — rendered in the accordion body ([FlushBody]="true"), so it
       supplies its own padding; the header/body separator is owned by the
       accordion (border-top removed to avoid a doubled line). */
    .review-form-panel {
      padding: 20px 20px 20px 36px;
      background: var(--mj-bg-surface);
    }

    .form-section {
      margin-bottom: 20px;
    }

    .form-section:last-of-type {
      margin-bottom: 16px;
    }

    .form-label {
      display: block;
      font-size: 12px;
      font-weight: 700;
      color: var(--mj-text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 10px;
    }

    /* Rating Circles */
    .rating-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .rating-circle {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      border: 2px solid var(--mj-border-strong);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-disabled);
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .rating-circle:hover {
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
      transform: scale(1.1);
    }

    .rating-circle.selected {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    .rating-circle.current {
      background: var(--mj-brand-primary-hover);
      border-color: var(--mj-brand-primary-hover);
      color: var(--mj-text-inverse);
      box-shadow: var(--mj-shadow-sm);
    }

    .rating-display {
      margin-left: 12px;
      font-size: 16px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }

    /* Correctness Buttons */
    .correctness-row {
      display: flex;
      gap: 12px;
    }

    .correctness-btn {
      flex: 1;
      max-width: 200px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 12px 20px;
      border: 2px solid var(--mj-border-strong);
      border-radius: 10px;
      background: var(--mj-bg-surface-card);
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-muted);
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .correctness-btn.correct:hover,
    .correctness-btn.correct.active {
      border-color: var(--mj-status-success);
      background: color-mix(in srgb, var(--mj-status-success) 10%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    .correctness-btn.incorrect:hover,
    .correctness-btn.incorrect.active {
      border-color: var(--mj-status-error);
      background: color-mix(in srgb, var(--mj-status-error) 10%, var(--mj-bg-surface));
      color: var(--mj-status-error);
    }

    /* Notes */
    .notes-textarea {
      width: 100%;
      max-width: 500px;
      padding: 12px;
      border: 1px solid var(--mj-border-strong);
      border-radius: 8px;
      font-size: 14px;
      font-family: inherit;
      resize: vertical;
      min-height: 72px;
      box-sizing: border-box;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .notes-textarea:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    /* Form Actions */
    .form-actions {
      display: flex;
      gap: 12px;
    }

    .submit-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 11px 22px;
      border: none;
      border-radius: 8px;
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .submit-btn:hover:not(:disabled) {
      transform: translateY(-1px);
      box-shadow: var(--mj-shadow-md);
    }

    .submit-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .skip-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 11px 20px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-muted);
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .skip-btn:hover {
      border-color: var(--mj-border-strong);
      background: var(--mj-bg-surface-card);
    }

    /* History Filters */
    .history-filters {
      display: flex;
      gap: 16px;
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-bg-surface-sunken);
      align-items: center;
    }

    .search-wrapper {
      flex: 1;
      position: relative;
      display: flex;
      align-items: center;
    }

    .search-wrapper > i {
      position: absolute;
      left: 12px;
      color: var(--mj-text-disabled);
      font-size: 13px;
    }

    .search-wrapper input {
      width: 100%;
      padding: 10px 12px 10px 36px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      font-size: 13px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }

    .search-wrapper input:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    .sort-control {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .sort-control select {
      padding: 8px 12px;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      font-size: 12px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }

    /* History List */
    .history-list {
      max-height: 600px;
      overflow-y: auto;
    }

    .history-item {
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-bg-surface-sunken);
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }

    .history-item:last-child {
      border-bottom: none;
    }

    .history-item-main {
      flex: 1;
      min-width: 160px;
    }

    .history-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      margin-bottom: 4px;
    }

    .history-date {
      font-size: 12px;
      color: var(--mj-text-disabled);
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .history-rating {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .rating-dots {
      display: flex;
      gap: 3px;
    }

    .rating-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--mj-border-default);
    }

    .rating-dot.filled {
      background: var(--mj-status-warning);
    }

    .rating-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
    }

    .history-verdict {
      flex-shrink: 0;
    }

    .verdict {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 12px;
      border-radius: 14px;
      font-size: 11px;
      font-weight: 600;
    }

    .verdict.correct {
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    .verdict.incorrect {
      background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
      color: var(--mj-status-error);
    }

    .history-auto-score {
      flex-shrink: 0;
    }

    .history-comments {
      width: 100%;
      margin-top: 8px;
      padding: 10px 14px;
      background: var(--mj-bg-surface-card);
      border-radius: 8px;
      border-left: 3px solid var(--mj-brand-primary);
      cursor: pointer;
    }

    .history-comments p {
      margin: 0;
      font-size: 13px;
      color: var(--mj-text-secondary);
      line-height: 1.5;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .history-comments.expanded p {
      white-space: normal;
    }

    /* Calibration Section */
    .calibration-section {
      background: var(--mj-bg-surface);
      padding: 24px;
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
    }

    .calibration-section h3 {
      margin: 0 0 20px 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .calibration-section h3 i {
      color: var(--mj-brand-primary);
    }

    .calibration-body {
      display: flex;
      align-items: center;
      gap: 32px;
    }

    .gauge-display {
      flex-shrink: 0;
    }

    .gauge-ring {
      position: relative;
      width: 120px;
      height: 120px;
    }

    .gauge-svg {
      width: 100%;
      height: 100%;
    }

    .gauge-track {
      stroke: var(--mj-border-default);
    }

    .gauge-value {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
      font-weight: 800;
      color: var(--mj-text-primary);
    }

    .calibration-text {
      flex: 1;
    }

    .calibration-description {
      margin: 0 0 12px 0;
      font-size: 14px;
      color: var(--mj-text-muted);
      line-height: 1.6;
    }


    /* (Removed .queue-item fadeIn animation — the queue-item wrapper no longer
       exists; the accordion panel owns its own reveal.) */

    /* Responsive */
    @media (max-width: 1024px) {
      .kpi-row {
        grid-template-columns: repeat(2, 1fr);
      }
    }

    @media (max-width: 768px) {
      .review-page {
        padding: 16px;
      }

      .page-header {
        flex-direction: column;
        gap: 16px;
        align-items: flex-start;
      }

      .kpi-row {
        grid-template-columns: 1fr 1fr;
      }

      .kpi-card {
        padding: 16px;
      }

      .kpi-value {
        font-size: 22px;
      }

      .correctness-row {
        flex-direction: column;
      }

      .correctness-btn {
        max-width: 100%;
      }

      .history-item {
        flex-direction: column;
        align-items: flex-start;
      }

      .calibration-body {
        flex-direction: column;
        align-items: center;
        text-align: center;
      }
    }
  `]
})
export class TestingReviewComponent implements OnInit, OnDestroy {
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

  // View state
  CurrentView: ViewMode = 'queue';
  public JudgesLoading = false;
  public JudgesLoaded = false;
  public JudgesErrorMessage: string | null = null;
  public ComparisonErrorMessage: string | null = null;
  public CalibrationThreshold = DEFAULT_CALIBRATION_PASS_THRESHOLD;
  public CalibrationSamples: CalibrationQueueItem[] = [];
  public CalibrationDecisionLabel = 'Auto Oracle';
  public CalibrationReferenceLabel = 'Human Feedback';
  public ComparisonSubjectOptions: ComparisonSubjectOption[] = [];
  public SelectedComparisonSubjectKey = '';
  public ComparisonKeys: string[] = [];
  public ComparisonColumns: MatrixColumn[] = [];
  public ComparisonLoading = false;
  public RubricVersionCards: RubricVersionCard[] = [];
  ExpandedItemId: string | null = null;
  ExpandedHistoryId: string | null = null;
  IsRefreshing = false;
  IsSubmitting = false;
  HistorySearchText = '';
  HistorySortField: HistorySort = 'date';

  // Form state for active review
  FormState: ReviewFormState = { rating: null, isCorrect: null, comments: '' };

  // Data
  PendingItems: FeedbackPending[] = [];
  HistoryItems: TestRunWithFeedbackSummary[] = [];
  FilteredHistoryItems: TestRunWithFeedbackSummary[] = [];
  Metrics: EvaluationSummaryMetrics | null = null;
  PendingCount = 0;
  Disagreement: DisagreementItem[] = [];
  DisagreementError = '';

  // Constants
  readonly RatingNumbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  constructor(
    private instrumentationService: TestingInstrumentationService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.restoreState();
    this.setupSubscriptions();
    void this.LoadDisagreement();
  }

  /** Stored cohort means, largest gap first. The view computes the means; this screen does not average a sample. */
  async LoadDisagreement(): Promise<void> {
    try {
      const provider = this.instrumentationService.Provider;
      if (!provider) return;
      const view = RunView.FromMetadataProvider(provider);
      const scores = await view.RunView({
        EntityName: 'MJ: Rubric Evaluation Scores',
        ExtraFilter: `EvaluationStatus = 'Submitted' AND CriterionCohortHumanMeanScore IS NOT NULL AND CriterionCohortAIMeanScore IS NOT NULL`,
        ResultType: 'simple',
        MaxRows: 1000,
      });
      if (!scores.Success) throw new Error(scores.ErrorMessage || 'Could not load scores.');
      this.Disagreement = CohortDisagreement(((scores.Results ?? []) as Record<string, unknown>[]).map(row => ({
        CriterionKey: row.CriterionKey,
        Criterion: row.Criterion,
        CriterionCohortHumanMeanScore: row.CriterionCohortHumanMeanScore,
        CriterionCohortAIMeanScore: row.CriterionCohortAIMeanScore,
        SubjectRecordID: row.SubjectRecordID,
        ContextRecordID: row.ContextRecordID,
        RubricID: row.RubricID,
        RubricMajorVersion: row.RubricMajorVersion,
      })));
      this.DisagreementError = '';
      this.cdr.markForCheck();
    } catch (error) {
      this.Disagreement = [];
      this.DisagreementError = error instanceof Error ? error.message : 'Could not load disagreement.';
      this.cdr.markForCheck();
    }
  }

  public get ProviderToUse() {
    return this.instrumentationService.Provider;
  }

  public OnCalibrationThresholdChange(threshold: number): void {
    this.CalibrationThreshold = threshold;
    const filters = LoadTestingWorkbenchFilters();
    filters.Calibration.Threshold = threshold;
    void SaveTestingWorkbenchFilters(filters);
    this.cdr.markForCheck();
  }

  public async LoadJudgesWorkspace(): Promise<void> {
    const provider = this.instrumentationService.Provider;
    if (!provider) return;
    this.CalibrationThreshold = LoadTestingWorkbenchFilters().Calibration.Threshold ?? DEFAULT_CALIBRATION_PASS_THRESHOLD;
    this.JudgesLoading = true;
    this.JudgesErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const snap = await LoadTestingWorkbenchSnapshot(provider);
      this.CalibrationSamples = snap.CalibrationSamples;
      this.CalibrationDecisionLabel = snap.CalibrationDecisionLabel;
      this.CalibrationReferenceLabel = snap.CalibrationReferenceLabel;
      this.ComparisonSubjectOptions = snap.ComparisonSubjectOptions;
      this.RubricVersionCards = snap.RubricVersionCards;
      if (snap.LoadErrors.length > 0) {
        this.JudgesErrorMessage = snap.LoadErrors.join(' ');
      }
      this.JudgesLoaded = true;
      if (this.ComparisonSubjectOptions.length > 0 && !this.SelectedComparisonSubjectKey) {
        this.SelectedComparisonSubjectKey = this.ComparisonSubjectOptions[0].Key;
        void this.OnSelectComparisonSubject(this.SelectedComparisonSubjectKey);
      }
    } catch (error) {
      this.JudgesErrorMessage = error instanceof Error ? error.message : 'Failed to load judge calibration data.';
    } finally {
      this.JudgesLoading = false;
      this.cdr.markForCheck();
    }
  }

  public async OnSelectComparisonSubject(key: string): Promise<void> {
    this.SelectedComparisonSubjectKey = key;
    this.ComparisonErrorMessage = null;
    const opt = this.ComparisonSubjectOptions.find((o) => o.Key === key);
    const provider = this.instrumentationService.Provider;
    if (!opt || !provider) {
      this.ComparisonKeys = [];
      this.ComparisonColumns = [];
      this.cdr.markForCheck();
      return;
    }
    this.ComparisonLoading = true;
    this.cdr.markForCheck();
    try {
      const res = await LoadSubjectComparisonMatrix(provider, opt);
      this.ComparisonKeys = res.Keys;
      this.ComparisonColumns = res.Columns;
      if (res.ErrorMessage) {
        this.ComparisonErrorMessage = res.ErrorMessage;
      }
    } catch (error) {
      this.ComparisonKeys = [];
      this.ComparisonColumns = [];
      this.ComparisonErrorMessage = error instanceof Error ? error.message : 'Failed to load rubric comparison matrix.';
    } finally {
      this.ComparisonLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenRubricVersion(versionId: string): void {
    if (!versionId) return;
    SharedService.Instance.OpenEntityRecord('MJ: Rubric Versions', CompositeKey.FromID(versionId));
  }

  OpenRun(runId: string): void {
    if (!runId) return;
    SharedService.Instance.OpenEntityRecord('MJ: Test Runs', CompositeKey.FromID(runId));
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ------------------------------------------------------------------
  //  Computed properties
  // ------------------------------------------------------------------

  get IsFormValid(): boolean {
    return this.FormState.rating != null && this.FormState.isCorrect != null;
  }

  get AgreementRate(): number {
    return this.Metrics?.agreementRate ?? 0;
  }

  get AgreementColor(): string {
    const rate = this.AgreementRate;
    if (rate >= 80) return '#22c55e';
    if (rate >= 60) return '#eab308';
    return '#ef4444';
  }

  get AgreementDash(): string {
    const circumference = 2 * Math.PI * 52; // r=52
    const filled = (this.AgreementRate / 100) * circumference;
    return `${filled} ${circumference}`;
  }

  // ------------------------------------------------------------------
  //  Setup
  // ------------------------------------------------------------------

  private restoreState(): void {
    if (!this.InitialState) return;
    const view = this.InitialState['viewMode'] as string | undefined;
    if (view === 'queue' || view === 'history') {
      this.CurrentView = view;
    }
  }

  private setupSubscriptions(): void {
    this.instrumentationService.pendingFeedback$
      .pipe(takeUntil(this.destroy$))
      .subscribe(items => {
        this.PendingItems = items;
        this.PendingCount = items.length;
        this.emitState();
        this.cdr.markForCheck();
      });

    this.instrumentationService.evaluationMetrics$
      .pipe(takeUntil(this.destroy$))
      .subscribe(metrics => {
        this.Metrics = metrics;
        this.emitState();
        this.cdr.markForCheck();
      });

    this.instrumentationService.testRunsWithFeedback$
      .pipe(takeUntil(this.destroy$))
      .subscribe(runs => {
        this.HistoryItems = runs.filter(r => r.hasHumanFeedback);
        this.applyHistoryFilters();
        this.cdr.markForCheck();
      });
  }

  // ------------------------------------------------------------------
  //  View toggling
  // ------------------------------------------------------------------

  SetView(mode: ViewMode): void {
    this.CurrentView = mode;
    if (mode === 'judges' && !this.JudgesLoaded) {
      void this.LoadJudgesWorkspace();
    }
    this.ExpandedItemId = null;
    this.emitState();
    this.cdr.markForCheck();
  }

  // ------------------------------------------------------------------
  //  Queue interactions
  // ------------------------------------------------------------------

  IsItemExpanded(testRunID: string): boolean {
    return UUIDsEqual(this.ExpandedItemId, testRunID);
  }

  /**
   * Accordion ExpandedChange handler for a review queue item. Single-expand
   * (radio-like) model: expanding an item makes it the sole open one (the
   * template's `IsItemExpanded` binding collapses the prior one) and resets the
   * review form for the newly-opened item; collapsing the open item clears it.
   * OnPush — drives change detection. Preserves the original ToggleExpand side
   * effect (resetForm on open).
   */
  OnItemExpandedChange(testRunID: string, expanded: boolean): void {
    if (expanded) {
      this.ExpandedItemId = testRunID;
      this.resetForm();
    } else if (UUIDsEqual(this.ExpandedItemId, testRunID)) {
      this.ExpandedItemId = null;
    }
    this.cdr.markForCheck();
  }

  SelectRating(n: number): void {
    this.FormState = { ...this.FormState, rating: n };
    this.cdr.markForCheck();
  }

  SelectCorrectness(value: boolean): void {
    this.FormState = { ...this.FormState, isCorrect: value };
    this.cdr.markForCheck();
  }

  OnCommentsChange(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    this.FormState = { ...this.FormState, comments: target.value };
  }

  async SubmitReview(item: FeedbackPending): Promise<void> {
    if (!this.IsFormValid || this.IsSubmitting) return;

    this.IsSubmitting = true;
    this.cdr.markForCheck();

    try {
      const success = await this.instrumentationService.submitFeedback(
        item.testRunID,
        this.FormState.rating!,
        this.FormState.isCorrect!,
        this.FormState.comments
      );

      if (success) {
        this.ExpandedItemId = null;
        this.resetForm();
      }
    } finally {
      this.IsSubmitting = false;
      this.cdr.markForCheck();
    }
  }

  SkipItem(): void {
    const currentIndex = this.PendingItems.findIndex(
      i => UUIDsEqual(i.testRunID, this.ExpandedItemId)
    );
    this.ExpandedItemId = null;
    this.resetForm();

    // Expand the next item if available
    if (currentIndex >= 0 && currentIndex + 1 < this.PendingItems.length) {
      this.ExpandedItemId = this.PendingItems[currentIndex + 1].testRunID;
    }
    this.cdr.markForCheck();
  }

  // ------------------------------------------------------------------
  //  History interactions
  // ------------------------------------------------------------------

  OnHistorySearch(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.HistorySearchText = target.value;
    this.applyHistoryFilters();
    this.emitState();
    this.cdr.markForCheck();
  }

  OnHistorySortChange(event: Event): void {
    const target = event.target as HTMLSelectElement;
    this.HistorySortField = target.value as HistorySort;
    this.applyHistoryFilters();
    this.cdr.markForCheck();
  }

  ToggleHistoryComment(id: string): void {
    this.ExpandedHistoryId = this.ExpandedHistoryId === id ? null : id;
    this.cdr.markForCheck();
  }

  // ------------------------------------------------------------------
  //  Refresh
  // ------------------------------------------------------------------

  Refresh(): void {
    this.IsRefreshing = true;
    this.cdr.markForCheck();
    this.instrumentationService.refresh();

    setTimeout(() => {
      this.IsRefreshing = false;
      this.cdr.markForCheck();
    }, 1500);
  }

  // ------------------------------------------------------------------
  //  Formatting helpers
  // ------------------------------------------------------------------

  FormatDecimal(value: number | undefined | null, decimals: number): string {
    if (value == null) return '0';
    return value.toFixed(decimals);
  }

  FormatRelativeTime(date: Date): string {
    const now = Date.now();
    const then = date instanceof Date ? date.getTime() : new Date(date).getTime();
    const diffMs = now - then;
    const diffMin = Math.floor(diffMs / 60000);

    if (diffMin < 1) return 'just now';
    if (diffMin < 60) return `${diffMin}m ago`;

    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h ago`;

    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;

    const diffWeeks = Math.floor(diffDays / 7);
    if (diffWeeks < 4) return `${diffWeeks}w ago`;

    const diffMonths = Math.floor(diffDays / 30);
    return `${diffMonths}mo ago`;
  }

  // ------------------------------------------------------------------
  //  Private helpers
  // ------------------------------------------------------------------

  private resetForm(): void {
    this.FormState = { rating: null, isCorrect: null, comments: '' };
  }

  private applyHistoryFilters(): void {
    let items = [...this.HistoryItems];

    // Search filter
    if (this.HistorySearchText) {
      const term = this.HistorySearchText.toLowerCase();
      items = items.filter(i => i.testName.toLowerCase().includes(term));
    }

    // Sort
    items.sort((a, b) => {
      switch (this.HistorySortField) {
        case 'date':
          return b.runDateTime.getTime() - a.runDateTime.getTime();
        case 'rating':
          return (b.humanRating ?? 0) - (a.humanRating ?? 0);
        case 'test-name':
          return a.testName.localeCompare(b.testName);
        default:
          return 0;
      }
    });

    this.FilteredHistoryItems = items;
  }

  private emitState(): void {
    this.StateChange.emit({
      viewMode: this.CurrentView,
      // Richer state for the dashboard's agent context (queue depth, reviewed
      // count, avg human rating, agreement rate, history search).
      pendingCount: this.PendingCount,
      reviewedCount: this.Metrics?.humanReviewedCount ?? 0,
      averageHumanRating: this.Metrics?.humanAvgRating ?? 0,
      agreementRate: this.Metrics?.agreementRate ?? 0,
      historySearchText: this.HistorySearchText
    });
  }
}
