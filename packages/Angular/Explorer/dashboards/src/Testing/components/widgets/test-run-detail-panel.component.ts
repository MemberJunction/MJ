import { Component, Input, Output, EventEmitter, inject } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { TestRunSummary, TestingInstrumentationService } from '../../services/testing-instrumentation.service';
import { OracleResult } from './oracle-breakdown-table.component';
import { RubricRunView } from '@memberjunction/ng-testing';

@Component({
  standalone: false,
  selector: 'app-test-run-detail-panel',
  template: `
    @if (testRun) {
      <div class="test-run-detail-panel">
        <div class="detail-header">
          <div class="header-left">
            <h3>{{ testRun.testName }}</h3>
            <div class="header-meta">
              <span class="test-type">
                <i class="fa-solid fa-tag"></i>
                {{ testRun.testType }}
              </span>
              <span class="run-time">
                <i class="fa-solid fa-clock"></i>
                {{ testRun.runDateTime | date:'medium' }}
              </span>
            </div>
          </div>
          <div class="header-right">
            <app-test-status-badge [status]="testRun.status"></app-test-status-badge>
            @if (closeable) {
              <button class="close-btn" (click)="onClose()">
                <i class="fa-solid fa-times"></i>
              </button>
            }
          </div>
        </div>
        <div class="detail-content">
          <!-- Main Metrics -->
          <div class="metrics-section">
            <div class="metric-card">
              <div class="metric-label">Score</div>
              @if (testRun.status === 'Running') { <span>In progress</span> } @else if (testRun.score == null) { <span>—</span> } @else { <app-score-indicator [score]="testRun.score" [showBar]="true" [showIcon]="true"></app-score-indicator> }
            </div>
            <div class="metric-card">
              <div class="metric-label">Cost</div>
              <app-cost-display [cost]="testRun.cost" [showIcon]="true"></app-cost-display>
            </div>
            <div class="metric-card">
              <div class="metric-label">Duration</div>
              <div class="metric-value">{{ formatDuration(testRun.duration) }}</div>
            </div>
            @if (testRun.targetType) {
              <div class="metric-card">
                <div class="metric-label">Target</div>
                <div class="metric-value target-link" (click)="onViewTarget()">
                  <i class="fa-solid fa-external-link-alt"></i>
                  {{ testRun.targetType }}
                </div>
              </div>
            }
          </div>
          <!-- Oracle Breakdown -->
          @if (oracleResults && oracleResults.length > 0) {
            <div class="oracle-section">
              <app-oracle-breakdown-table [results]="oracleResults"></app-oracle-breakdown-table>
            </div>
          }
          @if (RubricView) {
            <mj-testing-rubric-result [OracleResults]="oracleResults" [Provider]="SessionProvider"></mj-testing-rubric-result>
          }
          <!-- Result Details -->
          @if (resultDetails) {
            <div class="details-section">
              <mj-accordion-panel Size="sm" [FlushBody]="true" [(Expanded)]="showResultDetails">
                <ng-template mjAccordionTitle>
                  <i class="fa-solid fa-file-alt" style="color: var(--mj-brand-primary)"></i>
                  Result Details
                </ng-template>
                <ng-template mjAccordionBody>
                  <div class="details-content">
                    <pre class="json-viewer">{{ formatJSON(resultDetails) }}</pre>
                  </div>
                </ng-template>
              </mj-accordion-panel>
            </div>
          }
          <!-- Feedback Section -->
          <div class="feedback-section">
            <div class="section-header">
              <h4>
                <i class="fa-solid fa-comment-dots"></i>
                Human Feedback
              </h4>
            </div>
            <div class="feedback-form">
              <div class="form-row">
                <div class="form-group">
                  <label>Rating (1-10)</label>
                  <input
                    type="number"
                    [(ngModel)]="feedbackRating"
                    min="1"
                    max="10"
                    class="rating-input"
                    />
                </div>
                <div class="form-group">
                  <label>Is Correct?</label>
                  <div class="checkbox-group">
                    <label class="checkbox-label">
                      <input type="checkbox" [(ngModel)]="feedbackIsCorrect" />
                      <span>Yes, the automated result is correct</span>
                    </label>
                  </div>
                </div>
              </div>
              <div class="form-group">
                <label>Comments</label>
                <textarea
                  [(ngModel)]="feedbackComments"
                  rows="3"
                  class="comments-textarea"
                  placeholder="Enter your feedback comments..."
                ></textarea>
              </div>
              <button class="submit-btn" (click)="onSubmitFeedback()" [disabled]="submittingFeedback">
                <i class="fa-solid fa-paper-plane"></i>
                {{ submittingFeedback ? 'Submitting...' : 'Submit Feedback' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    }
    `,
  styles: [`
    .test-run-detail-panel {
      background: var(--mj-bg-surface);
      border-radius: 8px;
      overflow: hidden;
      box-shadow: var(--mj-shadow-md);
    }

    .detail-header {
      padding: 20px;
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
    }

    .header-left h3 {
      margin: 0 0 8px 0;
      font-size: 18px;
      font-weight: 600;
    }

    .header-meta {
      display: flex;
      gap: 16px;
      font-size: 12px;
      opacity: 0.9;
    }

    .header-meta span {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .header-right {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .close-btn {
      background: rgba(255, 255, 255, 0.2);
      border: none;
      color: var(--mj-text-inverse);
      padding: 8px 12px;
      border-radius: 4px;
      cursor: pointer;
      transition: background 0.2s ease;
    }

    .close-btn:hover {
      background: rgba(255, 255, 255, 0.3);
    }

    .detail-content {
      padding: 20px;
    }

    .metrics-section {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }

    .metric-card {
      background: var(--mj-bg-surface-card);
      padding: 16px;
      border-radius: 8px;
      border-left: 4px solid var(--mj-brand-primary);
    }

    .metric-label {
      font-size: 11px;
      color: var(--mj-text-secondary);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 8px;
    }

    .metric-value {
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .target-link {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--mj-brand-primary);
      cursor: pointer;
      font-size: 14px;
    }

    .target-link:hover {
      text-decoration: underline;
    }

    .oracle-section,
    .details-section,
    .feedback-section {
      margin-bottom: 24px;
    }

    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .section-header h4 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .section-header h4 i {
      color: var(--mj-brand-primary);
    }

    /* .toggle-btn removed — the Result Details chevron is now provided by
       <mj-accordion-panel>. (.section-header is kept; the Feedback section
       still uses it.) */

    .details-content {
      margin-top: 12px;
    }

    .json-viewer {
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      padding: 16px;
      font-size: 11px;
      line-height: 1.5;
      overflow-x: auto;
      max-height: 300px;
      overflow-y: auto;
      font-family: 'Courier New', monospace;
    }

    .feedback-form {
      background: var(--mj-bg-surface-card);
      padding: 16px;
      border-radius: 8px;
    }

    .form-row {
      display: grid;
      grid-template-columns: 1fr 2fr;
      gap: 16px;
      margin-bottom: 16px;
    }

    .form-group {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .form-group label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }

    .rating-input {
      padding: 8px 12px;
      border: 1px solid var(--mj-border-default);
      border-radius: 4px;
      font-size: 14px;
    }

    .checkbox-group {
      display: flex;
      align-items: center;
    }

    .checkbox-label {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }

    .checkbox-label input[type="checkbox"] {
      width: 16px;
      height: 16px;
      cursor: pointer;
    }

    .comments-textarea {
      padding: 10px 12px;
      border: 1px solid var(--mj-border-default);
      border-radius: 4px;
      font-size: 13px;
      font-family: inherit;
      resize: vertical;
    }

    .submit-btn {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      padding: 10px 20px;
      border-radius: 4px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: background 0.2s ease;
    }

    .submit-btn:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .submit-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    @media (max-width: 768px) {
      .form-row {
        grid-template-columns: 1fr;
      }

      .metrics-section {
        grid-template-columns: 1fr;
      }
    }
  `]
})
export class TestRunDetailPanelComponent {
  private readonly session = inject(TestingInstrumentationService, { optional: true });

  /** The signed-in session provider. An input wins; otherwise the testing service's provider is used. */
  @Input() Provider: IMetadataProvider | null = null;

  public get SessionProvider(): IMetadataProvider | null {
    return this.Provider ?? this.session?.Provider ?? null;
  }

  @Input() TestRun!: TestRunSummary;

  /** @deprecated Use {@link TestRun}. */
  @Input() set testRun(value: TestRunSummary) {
    this.TestRun = value;
  }
  /** @deprecated Use {@link TestRun}. */
  get testRun(): TestRunSummary {
    return this.TestRun;
  }
  @Input() OracleResults: OracleResult[] = [];

  /** @deprecated Use {@link OracleResults}. */
  @Input() set oracleResults(value: OracleResult[]) {
    this.OracleResults = value;
  }
  get RubricView() {
    return RubricRunView(this.OracleResults);
  }

  /** @deprecated Use {@link OracleResults}. */
  get oracleResults(): OracleResult[] {
    return this.OracleResults;
  }
  @Input() ResultDetails: any = null;

  /** @deprecated Use {@link ResultDetails}. */
  @Input() set resultDetails(value: any) {
    this.ResultDetails = value;
  }
  /** @deprecated Use {@link ResultDetails}. */
  get resultDetails(): any {
    return this.ResultDetails;
  }
  @Input() Closeable = true;

  /** @deprecated Use {@link Closeable}. */
  @Input() set closeable(value: TestRunDetailPanelComponent['Closeable']) {
    this.Closeable = value;
  }
  /** @deprecated Use {@link Closeable}. */
  get closeable(): TestRunDetailPanelComponent['Closeable'] {
    return this.Closeable;
  }

  @Output() Close = new EventEmitter<void>();

  /**
   * @deprecated Use {@link Close}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (close) keeps working. Must stay AFTER Close: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() close = this.Close;
  @Output() ViewTarget = new EventEmitter<{ type: string; id: string }>();

  /**
   * @deprecated Use {@link ViewTarget}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (viewTarget) keeps working. Must stay AFTER ViewTarget: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() viewTarget = this.ViewTarget;
  @Output() SubmitFeedback = new EventEmitter<{
    rating: number;
    isCorrect: boolean;
    comments: string;
  }>();

  /**
   * @deprecated Use {@link SubmitFeedback}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (submitFeedback) keeps working. Must stay AFTER SubmitFeedback: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() submitFeedback = this.SubmitFeedback;

  ShowResultDetails = false;

  /** @deprecated Use {@link ShowResultDetails}. */
  get showResultDetails() {
    return this.ShowResultDetails;
  }
  /** @deprecated Use {@link ShowResultDetails}. */
  set showResultDetails(value) {
    this.ShowResultDetails = value;
  }
  FeedbackRating = 5;

  /** @deprecated Use {@link FeedbackRating}. */
  get feedbackRating() {
    return this.FeedbackRating;
  }
  /** @deprecated Use {@link FeedbackRating}. */
  set feedbackRating(value) {
    this.FeedbackRating = value;
  }
  FeedbackIsCorrect = true;

  /** @deprecated Use {@link FeedbackIsCorrect}. */
  get feedbackIsCorrect() {
    return this.FeedbackIsCorrect;
  }
  /** @deprecated Use {@link FeedbackIsCorrect}. */
  set feedbackIsCorrect(value) {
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
  SubmittingFeedback = false;

  /** @deprecated Use {@link SubmittingFeedback}. */
  get submittingFeedback() {
    return this.SubmittingFeedback;
  }
  /** @deprecated Use {@link SubmittingFeedback}. */
  set submittingFeedback(value) {
    this.SubmittingFeedback = value;
  }

  FormatDuration(milliseconds: number): string {
    if (milliseconds < 1000) {
      return `${milliseconds}ms`;
    }

    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);

    if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    }
    return `${seconds}s`;
  }

  /** @deprecated Use {@link FormatDuration}. */
  formatDuration(milliseconds: number): string {
    return this.FormatDuration(milliseconds);
  }

  FormatJSON(obj: any): string {
    try {
      return JSON.stringify(obj, null, 2);
    } catch (error) {
      return String(obj);
    }
  }

  /** @deprecated Use {@link FormatJSON}. */
  formatJSON(obj: any): string {
    return this.FormatJSON(obj);
  }

  // toggleResultDetails() removed — the Result Details disclosure is now an
  // <mj-accordion-panel> bound via [(Expanded)]="showResultDetails" (pure flip,
  // default change detection), so no explicit toggle handler is needed.

  OnClose(): void {
    this.Close.emit();
  }

  /** @deprecated Use {@link OnClose}. */
  onClose(): void {
    return this.OnClose();
  }

  OnViewTarget(): void {
    if (this.TestRun.targetType && this.TestRun.targetLogID) {
      this.ViewTarget.emit({
        type: this.TestRun.targetType,
        id: this.TestRun.targetLogID
      });
    }
  }

  /** @deprecated Use {@link OnViewTarget}. */
  onViewTarget(): void {
    return this.OnViewTarget();
  }

  async OnSubmitFeedback(): Promise<void> {
    this.SubmittingFeedback = true;
    this.SubmitFeedback.emit({
      rating: this.FeedbackRating,
      isCorrect: this.FeedbackIsCorrect,
      comments: this.FeedbackComments
    });

    // Reset after submission
    setTimeout(() => {
      this.SubmittingFeedback = false;
      this.FeedbackRating = 5;
      this.FeedbackIsCorrect = true;
      this.FeedbackComments = '';
    }, 1000);
  }

  /** @deprecated Use {@link OnSubmitFeedback}. */
  async onSubmitFeedback(): Promise<void> {
    return this.OnSubmitFeedback();
  }
}
