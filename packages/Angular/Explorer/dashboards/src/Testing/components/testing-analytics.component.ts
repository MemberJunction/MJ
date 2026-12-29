import { Component, OnInit, OnDestroy, Input, Output, EventEmitter, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Observable, Subject, BehaviorSubject } from 'rxjs';
import { takeUntil, map, shareReplay } from 'rxjs/operators';
import {
  TestingInstrumentationService,
  TestTrendData,
  TestAnalytics,
  TestRunSummary,
  VersionMetrics
} from '../services/testing-instrumentation.service';
import { CompositeKey, RunView } from '@memberjunction/core';
import { SharedService, UserSettingObject } from '@memberjunction/ng-shared';
import { CriterionFailureRates, CriterionIdentity, RubricScoreTrend } from '@memberjunction/ng-testing';

// ---------------------------------------------------------------------------
// Local interfaces
// ---------------------------------------------------------------------------

interface TimeRangeOption {
  label: string;
  days: number;
}

interface ScoreDistributionBucket {
  label: string;
  color: string;
  count: number;
  percentage: number;
}

interface VersionRow {
  version: string;
  gitCommitShort: string;
  agentVersion: string;
  date: Date;
  totalTests: number;
  passRate: number;
  totalCost: number;
  passRateDelta: number | null;
  costDelta: number | null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

@Component({
  standalone: false,
  selector: 'app-testing-analytics',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (HideToolbar) {
      <ng-container *ngTemplateOutlet="content"></ng-container>
    } @else {
      <mj-page-layout>
        <mj-page-header
          Title="Testing Analytics"
          Icon="fa-solid fa-chart-bar"
          Subtitle="Test trends, pass rates, and version metrics">
          <div actions>
            @for (range of TimeRanges; track range.days) {
              <mj-filter-chip
                [Label]="range.label"
                [Active]="SelectedDays === range.days"
                (Clicked)="OnTimeRangeSelect(range.days)">
              </mj-filter-chip>
            }
            <mj-refresh-button (Clicked)="Refresh()"></mj-refresh-button>
          </div>
        </mj-page-header>
        <mj-page-body>
          <ng-container *ngTemplateOutlet="content"></ng-container>
        </mj-page-body>
      </mj-page-layout>
    }

    <ng-template #content>
    <div class="testing-analytics">

      <!-- ===== 2. Trend Overview (2-column CSS charts) ===== -->
      <div class="section-title">
        <i class="fa-solid fa-chart-line"></i>
        Trend Overview
      </div>
      <div class="trend-grid">

        <!-- Pass Rate Trend -->
        <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
          <h4><i class="fa-solid fa-check-double"></i> Pass Rate Trend</h4>
          @if (DisplayTrends$ | async; as trends) {
            @if (trends.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-chart-area" Title="No trend data" />
            } @else {
              <div class="bar-chart">
                @for (t of trends; track trackTrend($index, t)) {
                  <div class="bar-row">
                    <span class="bar-label">{{ FormatBucketDate(t.timestamp) }}</span>
                    <div class="bar-track">
                      <div class="bar-fill pass-rate-bar" [style.width.%]="PassRate(t)"></div>
                    </div>
                    <span class="bar-value" [class]="PassRateClass(t)">{{ PassRate(t) | number:'1.0-0' }}%</span>
                  </div>
                }
              </div>
              <div class="trend-direction">
                @if (PassRateTrendDirection$ | async; as dir) {
                  @if (dir === 'up') {
                    <mj-badge Tone="success" Variant="subtle" Size="xs" Pill>Improving</mj-badge>
                  } @else if (dir === 'down') {
                    <mj-badge Tone="error" Variant="subtle" Size="xs" Pill>Declining</mj-badge>
                  } @else {
                    <mj-badge Tone="neutral" Variant="subtle" Size="xs" Pill>Stable</mj-badge>
                  }
                }
              </div>
            }
          }
        </mj-card>

        <!-- Run Volume -->
        <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
          <h4><i class="fa-solid fa-layer-group"></i> Run Volume</h4>
          @if (DisplayTrends$ | async; as trends) {
            @if (trends.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-chart-bar" Title="No volume data" />
            } @else {
              <div class="bar-chart">
                @for (t of trends; track trackTrend($index, t)) {
                  <div class="bar-row">
                    <span class="bar-label">{{ FormatBucketDate(t.timestamp) }}</span>
                    <div class="bar-track stacked">
                      <div class="bar-segment passed-seg" [style.width.%]="SegmentPct(t, 'passed')"></div>
                      <div class="bar-segment failed-seg" [style.width.%]="SegmentPct(t, 'failed')"></div>
                      <div class="bar-segment skipped-seg" [style.width.%]="SegmentPct(t, 'skipped')"></div>
                    </div>
                    <span class="bar-value">{{ t.totalRuns }}</span>
                  </div>
                }
              </div>
              <div class="legend-row">
                <span class="legend-dot passed-seg"></span> Passed
                <span class="legend-dot failed-seg"></span> Failed
                <span class="legend-dot skipped-seg"></span> Skipped
              </div>
            }
          }
        </mj-card>

        <!-- Score Trend -->
        <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
          <h4><i class="fa-solid fa-star-half-stroke"></i> Score Trend</h4>
          @if (DisplayTrends$ | async; as trends) {
            @if (trends.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-star" Title="No score data" />
            } @else {
              <div class="bar-chart">
                @for (t of trends; track trackTrend($index, t)) {
                  <div class="bar-row">
                    <span class="bar-label">{{ FormatBucketDate(t.timestamp) }}</span>
                    <div class="bar-track">
                      <div class="bar-fill" [class]="ScoreBarClass(t.averageScore)" [style.width.%]="t.averageScore * 100"></div>
                    </div>
                    <span class="bar-value" [class]="ScoreTextClass(t.averageScore)">{{ (t.averageScore * 100) | number:'1.0-0' }}%</span>
                  </div>
                }
              </div>
            }
          }
        </mj-card>

        <!-- Cost Trend -->
        <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
          <h4><i class="fa-solid fa-dollar-sign"></i> Cost Trend</h4>
          @if (DisplayTrends$ | async; as trends) {
            @if (trends.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-wallet" Title="No cost data" />
            } @else {
              <div class="bar-chart">
                @for (t of trends; track trackTrend($index, t)) {
                  <div class="bar-row">
                    <span class="bar-label">{{ FormatBucketDate(t.timestamp) }}</span>
                    <div class="bar-track">
                      <div class="bar-fill cost-bar" [style.width.%]="CostBarPct(t, trends)"></div>
                    </div>
                    <span class="bar-value">\${{ t.totalCost | number:'1.2-2' }}</span>
                  </div>
                }
              </div>
            }
          }
        </mj-card>
      </div>

      <!-- ===== 2b. Rubric Evaluation Analytics ===== -->
      @if (RubricAnalyticsError || RubricTrendBuckets.length > 0 || FailureRates.length > 0) {
        <div class="section-title">
          <i class="fa-solid fa-scale-balanced"></i>
          Rubric Evaluation Analytics
        </div>
        @if (RubricAnalyticsError) {
          <mj-alert Variant="error" Size="sm" [Message]="RubricAnalyticsError"></mj-alert>
        }
        <div class="trend-grid" data-testid="rubric-analytics-grid">
          <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
            <div class="rubric-card-head">
              <h4><i class="fa-solid fa-chart-column"></i> Rubric Score Trend</h4>
              @if (RubricTrend.length > 0) {
                <span class="rubric-meta-pill">{{ RubricTrend.length }} evaluations · Avg {{ RubricAveragePct | number:'1.0-1' }}%</span>
              }
            </div>
            @if (RubricTrendBuckets.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-scale-balanced" Title="No submitted rubric evaluations" />
            } @else {
              <div class="bar-chart rubric-bar-chart">
                @for (bucket of RubricTrendBuckets; track bucket.label) {
                  <div
                    class="bar-col"
                    role="button"
                    tabindex="0"
                    [attr.aria-label]="bucket.tooltip"
                    [attr.title]="bucket.tooltip"
                    (click)="bucket.latestRunId && OpenRun(bucket.latestRunId)"
                    (keydown.enter)="bucket.latestRunId && OpenRun(bucket.latestRunId)"
                    (keydown.space)="$event.preventDefault(); bucket.latestRunId && OpenRun(bucket.latestRunId)">
                    <span class="bar-value">{{ bucket.avgPct | number:'1.0-0' }}%</span>
                    <div class="bar-track">
                      <div
                        class="bar-fill"
                        [style.height.%]="bucket.avgPct"
                        [style.background]="bucket.avgPct >= 80 ? 'var(--mj-status-success)' : bucket.avgPct >= 60 ? 'var(--mj-status-warning)' : 'var(--mj-status-error)'">
                      </div>
                    </div>
                    <span class="bar-label">{{ bucket.label }}</span>
                  </div>
                }
              </div>
            }
          </mj-card>

          <mj-card class="card trend-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm">
            <div class="rubric-card-head">
              <h4><i class="fa-solid fa-triangle-exclamation"></i> Criterion Failure Rates</h4>
              @if (FailureRates.length > 0) {
                <span class="rubric-meta-pill">{{ FailureRates.length }} criteria</span>
              }
            </div>
            @if (FailureRates.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-check-circle" Title="No criterion failure data" />
            } @else {
              <div class="criterion-table-wrap">
                <table class="criterion-table">
                  <thead>
                    <tr>
                      <th>Criterion</th>
                      <th>Failure Rate</th>
                      <th class="num">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (rate of SortedFailureRates; track rate.key) {
                      <tr>
                        <td><code class="criterion-key">{{ rate.key }}</code></td>
                        <td>
                          <div class="criterion-bar">
                            <div
                              class="criterion-bar-fill"
                              [style.width.%]="rate.rate * 100"
                              [style.background]="rate.rate <= 0.15 ? 'var(--mj-status-success)' : rate.rate <= 0.4 ? 'var(--mj-status-warning)' : 'var(--mj-status-error)'">
                            </div>
                          </div>
                        </td>
                        <td class="num">{{ (rate.rate * 100) | number:'1.0-0' }}%</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </mj-card>
        </div>
      }

            <!-- ===== 3. Insights Section ===== -->
      <div class="section-title">
        <i class="fa-solid fa-magnifying-glass-chart"></i>
        Insights
      </div>
      <div class="insights-grid">

        <!-- Top Failing Tests -->
        <div class="card insight-card">
          <h4><i class="fa-solid fa-triangle-exclamation"></i> Top Failing Tests</h4>
          @if (TopFailingTests$ | async; as tests) {
            @if (tests.length === 0) {
              <mj-empty-state Variant="success" Size="compact" Title="No failing tests" />
            } @else {
              <div class="insight-list">
                @for (t of tests; track t.testName) {
                  <div class="insight-row">
                    <span class="insight-name" [title]="t.testName">{{ t.testName }}</span>
                    <span class="badge-fail">{{ t.failureCount }}</span>
                    <span class="insight-secondary">{{ t.failureRate | number:'1.0-1' }}%</span>
                  </div>
                }
              </div>
            }
          }
        </div>

        <!-- Slowest Tests -->
        <div class="card insight-card">
          <h4><i class="fa-solid fa-clock"></i> Slowest Tests</h4>
          @if (SlowestTests$ | async; as tests) {
            @if (tests.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-bolt" Title="No duration data" />
            } @else {
              <div class="insight-list">
                @for (t of tests; track t.testName) {
                  <div class="insight-row">
                    <span class="insight-name" [title]="t.testName">{{ t.testName }}</span>
                    <span class="insight-primary">{{ FormatDuration(t.avgDuration) }}</span>
                    <span class="insight-secondary">max {{ FormatDuration(t.maxDuration) }}</span>
                  </div>
                }
              </div>
            }
          }
        </div>

        <!-- Most Expensive Tests -->
        <div class="card insight-card">
          <h4><i class="fa-solid fa-coins"></i> Most Expensive Tests</h4>
          @if (MostExpensiveTests$ | async; as tests) {
            @if (tests.length === 0) {
              <mj-empty-state Size="compact" Icon="fa-solid fa-dollar-sign" Title="No cost data" />
            } @else {
              <div class="insight-list">
                @for (t of tests; track t.testName) {
                  <div class="insight-row">
                    <span class="insight-name" [title]="t.testName">{{ t.testName }}</span>
                    <span class="insight-primary">\${{ t.totalCost | number:'1.2-2' }}</span>
                    <span class="insight-secondary">\${{ t.avgCost | number:'1.4-4' }}/run</span>
                  </div>
                }
              </div>
            }
          }
        </div>
      </div>

      <!-- ===== 4. Score Distribution ===== -->
      <div class="section-title">
        <i class="fa-solid fa-chart-pie"></i>
        Score Distribution
      </div>
      <div class="card distribution-card">
        @if (ScoreDistribution$ | async; as buckets) {
          @if (buckets.length === 0) {
            <mj-empty-state Size="compact" Icon="fa-solid fa-chart-simple" Title="No score data available" />
          } @else {
            <div class="distribution-bars">
              @for (b of buckets; track b.label) {
                <div class="dist-row">
                  <span class="dist-label">{{ b.label }}</span>
                  <div class="dist-track">
                    <div class="dist-fill" [style.width.%]="b.percentage" [style.background]="b.color"></div>
                  </div>
                  <span class="dist-count">{{ b.count }}</span>
                  <span class="dist-pct">{{ b.percentage | number:'1.0-1' }}%</span>
                </div>
              }
            </div>
          }
        }
      </div>

      <!-- ===== 5. Version Comparison ===== -->
      <div class="section-title">
        <i class="fa-solid fa-code-compare"></i>
        Version Comparison
        <span class="section-subtitle">Compare metrics across different builds</span>
      </div>
      <div class="card version-card">
        @if (IsLoadingVersions) {
          <div class="empty-mini"><i class="fa-solid fa-spinner fa-spin"></i><span>Loading versions...</span></div>
        } @else if (VersionMetricsError) {
          <p role="alert">{{ VersionMetricsError }}</p>
        } @else if (VersionRows.length === 0) {
          <mj-empty-state Size="compact" Icon="fa-solid fa-code-branch" Title="No version data available" />
        } @else {
          <div class="version-table-wrap">
            <table class="version-table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Date</th>
                  <th class="num">Tests</th>
                  <th class="num">Pass Rate</th>
                  <th class="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                @for (row of VersionRows; track row.version) {
                  <tr>
                    <td>
                      <span class="version-label">{{ row.gitCommitShort }}</span>
                      <span class="version-agent">{{ row.agentVersion }}</span>
                    </td>
                    <td>{{ row.date | date:'mediumDate' }}</td>
                    <td class="num">{{ row.totalTests }}</td>
                    <td class="num">
                      <span>{{ row.passRate | number:'1.1-1' }}%</span>
                      @if (row.passRateDelta !== null) {
                        <span class="delta" [class.delta-up]="row.passRateDelta > 0" [class.delta-down]="row.passRateDelta < 0" [class.delta-neutral]="row.passRateDelta === 0">
                          @if (row.passRateDelta > 0) {
                            <i class="fa-solid fa-arrow-up"></i>
                          } @else if (row.passRateDelta < 0) {
                            <i class="fa-solid fa-arrow-down"></i>
                          }
                          {{ AbsNum(row.passRateDelta) | number:'1.1-1' }}%
                        </span>
                      }
                    </td>
                    <td class="num">
                      <span>\${{ row.totalCost | number:'1.2-2' }}</span>
                      @if (row.costDelta !== null) {
                        <span class="delta" [class.delta-up]="row.costDelta < 0" [class.delta-down]="row.costDelta > 0" [class.delta-neutral]="row.costDelta === 0">
                          @if (row.costDelta > 0) {
                            <i class="fa-solid fa-arrow-up"></i>
                          } @else if (row.costDelta < 0) {
                            <i class="fa-solid fa-arrow-down"></i>
                          }
                          {{ AbsNum(row.costDelta) | number:'1.1-1' }}%
                        </span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    </div>
    </ng-template>
  `,
  styles: [`
    .rubric-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .rubric-meta-pill {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
    .rubric-bar-chart .bar-col { cursor: pointer; }
    .criterion-table-wrap { max-height: 240px; overflow-y: auto; }
    .criterion-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .criterion-table th, .criterion-table td {
      padding: 6px 8px;
      border-bottom: 1px solid var(--mj-border-subtle);
      text-align: left;
    }
    .criterion-table th { font-size: 11px; text-transform: uppercase; color: var(--mj-text-muted); }
    .criterion-table th.num, .criterion-table td.num { text-align: right; font-variant-numeric: tabular-nums; width: 48px; }
    .criterion-key { font-size: 11px; color: var(--mj-text-primary); }
    .criterion-bar { width: 100%; min-width: 80px; height: 6px; border-radius: 3px; background: var(--mj-bg-surface-sunken); overflow: hidden; }
    .criterion-bar-fill { display: block; height: 100%; border-radius: 3px; }

    /* ------------------------------------------------------------------ */
    /*  Layout & page                                                      */
    /* ------------------------------------------------------------------ */
    .testing-analytics {
      padding: 24px;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
    }

    /* ------------------------------------------------------------------ */
    /*  Page header                                                        */
    /* ------------------------------------------------------------------ */
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      background: var(--mj-bg-surface);
      padding: 20px 24px;
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      margin-bottom: 24px;
    }
    .header-left h2 {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .header-left h2 i { color: var(--mj-brand-primary); }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    /* time-range pills */
    .time-range-pills {
      display: flex;
      gap: 4px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 8px;
      padding: 3px;
    }
    .pill {
      padding: 6px 14px;
      border: none;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      background: transparent;
      cursor: pointer;
      transition: all 0.2s ease;
    }
    .pill:hover { background: var(--mj-border-default); }
    .pill.active {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      box-shadow: var(--mj-shadow-sm);
    }

    .refresh-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.2s ease;
    }
    .refresh-btn:hover { background: var(--mj-bg-surface-card); border-color: var(--mj-border-strong); }

    /* ------------------------------------------------------------------ */
    /*  Section titles                                                     */
    /* ------------------------------------------------------------------ */
    .section-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 15px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      margin-bottom: 14px;
    }
    .section-title i { color: var(--mj-brand-primary); }
    .section-subtitle {
      font-size: 12px;
      font-weight: 400;
      color: var(--mj-text-disabled);
      margin-left: 4px;
    }

    /* ------------------------------------------------------------------ */
    /*  Cards                                                              */
    /* ------------------------------------------------------------------ */
    .card {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-sm);
      padding: 20px;
      transition: transform 0.2s ease, box-shadow 0.2s ease;
    }
    .card:hover {
      transform: translateY(-2px);
      box-shadow: var(--mj-shadow-md);
    }
    .card h4 {
      margin: 0 0 14px 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .card h4 i { color: var(--mj-brand-primary); font-size: 14px; }

    /* ------------------------------------------------------------------ */
    /*  Trend grid (2 columns)                                             */
    /* ------------------------------------------------------------------ */
    .trend-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 28px;
    }

    /* CSS bar charts */
    .bar-chart {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .bar-row {
      display: grid;
      grid-template-columns: 60px 1fr 52px;
      align-items: center;
      gap: 8px;
    }
    .bar-label {
      font-size: 10px;
      color: var(--mj-text-disabled);
      font-weight: 500;
      text-align: right;
      white-space: nowrap;
    }
    .bar-track {
      height: 14px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 7px;
      overflow: hidden;
      position: relative;
    }
    .bar-track.stacked {
      display: flex;
    }
    .bar-fill {
      height: 100%;
      border-radius: 7px;
      transition: width 0.4s ease;
    }
    .bar-value {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      text-align: right;
    }

    /* colour classes for bars */
    .pass-rate-bar {
      background: var(--mj-status-success);
    }
    .cost-bar {
      background: var(--mj-status-warning);
    }
    .score-excellent { background: var(--mj-status-success); }
    .score-good      { background: var(--mj-brand-primary); }
    .score-fair      { background: var(--mj-status-warning); }
    .score-poor      { background: var(--mj-status-error); }

    /* text colour classes */
    .text-excellent { color: var(--mj-status-success); }
    .text-good      { color: var(--mj-brand-primary); }
    .text-fair      { color: var(--mj-status-warning); }
    .text-poor      { color: var(--mj-status-error); }
    .text-pass-good { color: var(--mj-status-success); }
    .text-pass-warn { color: var(--mj-status-warning); }
    .text-pass-bad  { color: var(--mj-status-error); }

    /* stacked segments */
    .bar-segment { height: 100%; transition: width 0.4s ease; }
    .passed-seg  { background: var(--mj-status-success); }
    .failed-seg  { background: var(--mj-status-error); }
    .skipped-seg { background: var(--mj-text-disabled); }

    .legend-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
      font-size: 10px;
      color: var(--mj-text-disabled);
    }
    .legend-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      display: inline-block;
      margin-left: 8px;
    }
    .legend-dot:first-child { margin-left: 0; }
    .legend-dot.passed-seg  { background: var(--mj-status-success); }
    .legend-dot.failed-seg  { background: var(--mj-status-error); }
    .legend-dot.skipped-seg { background: var(--mj-text-disabled); }

    .trend-direction {
      margin-top: 10px;
      font-size: 12px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .trend-up      { color: var(--mj-status-success); }
    .trend-down    { color: var(--mj-status-error); }
    .trend-neutral { color: var(--mj-text-disabled); }

    /* ------------------------------------------------------------------ */
    /*  Insights grid (3 columns)                                          */
    /* ------------------------------------------------------------------ */
    .insights-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 16px;
      margin-bottom: 28px;
    }

    .insight-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .insight-row {
      display: grid;
      grid-template-columns: 1fr auto auto;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 6px;
      transition: background 0.15s ease;
    }
    .insight-row:hover { background: var(--mj-bg-surface-card); }
    .insight-name {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .badge-fail {
      background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
      color: var(--mj-status-error);
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 10px;
    }
    .insight-primary {
      font-size: 12px;
      font-weight: 700;
      color: var(--mj-brand-primary);
    }
    .insight-secondary {
      font-size: 11px;
      font-weight: 500;
      color: var(--mj-text-disabled);
    }

    /* ------------------------------------------------------------------ */
    /*  Score Distribution                                                 */
    /* ------------------------------------------------------------------ */
    .distribution-card {
      margin-bottom: 28px;
    }
    .distribution-bars {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dist-row {
      display: grid;
      grid-template-columns: 110px 1fr 40px 50px;
      align-items: center;
      gap: 10px;
    }
    .dist-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .dist-track {
      height: 22px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 6px;
      overflow: hidden;
    }
    .dist-fill {
      height: 100%;
      border-radius: 6px;
      transition: width 0.4s ease;
    }
    .dist-count {
      font-size: 12px;
      font-weight: 700;
      color: var(--mj-text-primary);
      text-align: right;
    }
    .dist-pct {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-disabled);
      text-align: right;
    }

    /* ------------------------------------------------------------------ */
    /*  Version Comparison                                                 */
    /* ------------------------------------------------------------------ */
    .version-card {
      margin-bottom: 28px;
    }
    .version-table-wrap {
      overflow-x: auto;
    }
    .version-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .version-table th {
      text-align: left;
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-disabled);
      text-transform: uppercase;
      padding: 10px 12px;
      border-bottom: 2px solid var(--mj-border-default);
    }
    .version-table th.num,
    .version-table td.num { text-align: right; }
    .version-table td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
      vertical-align: middle;
    }
    .version-table tbody tr:hover { background: var(--mj-bg-surface-card); }
    .version-label {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-weight: 600;
      font-size: 12px;
      color: var(--mj-brand-primary);
    }
    .version-agent {
      display: block;
      font-size: 11px;
      color: var(--mj-text-disabled);
      margin-top: 2px;
    }

    .delta {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 11px;
      font-weight: 600;
      margin-left: 6px;
      padding: 1px 6px;
      border-radius: 4px;
    }
    .delta i { font-size: 9px; }
    .delta-up   { background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface)); color: var(--mj-status-success); }
    .delta-down { background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface)); color: var(--mj-status-error); }
    .delta-neutral { background: var(--mj-bg-surface-card); color: var(--mj-text-disabled); }

    /* ------------------------------------------------------------------ */
    /*  Loading placeholder (data-empty states now use <mj-empty-state>)   */
    /* ------------------------------------------------------------------ */
    .empty-mini {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 32px 16px;
      color: var(--mj-border-strong);
      gap: 8px;
    }
    .empty-mini i { font-size: 28px; opacity: 0.5; }
    .empty-mini span { font-size: 12px; }

    /* ------------------------------------------------------------------ */
    /*  Responsive                                                         */
    /* ------------------------------------------------------------------ */
    @media (max-width: 1100px) {
      .trend-grid { grid-template-columns: 1fr; }
      .insights-grid { grid-template-columns: 1fr 1fr; }
    }
    @media (max-width: 720px) {
      .page-header { flex-direction: column; align-items: flex-start; }
      .insights-grid { grid-template-columns: 1fr; }
      .dist-row { grid-template-columns: 80px 1fr 32px 42px; }
    }
  `]
})
export class TestingAnalyticsComponent implements OnInit, OnDestroy {

  // ------- Inputs / Outputs -------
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

  // ------- Public state -------
  TimeRanges: TimeRangeOption[] = [
    { label: '7 Days', days: 7 },
    { label: '30 Days', days: 30 },
    { label: '90 Days', days: 90 }
  ];
  SelectedDays = 30;
  VersionRows: VersionRow[] = [];
  IsLoadingVersions = false;
  RubricTrend: { at: string; score: number; runId: string }[] = [];
  FailureRates: { key: string; rate: number; count: number }[] = [];
  RubricAnalyticsError = '';
  VersionMetricsError = '';

  // Cached breakdown name lists for the dashboard's agent context.
  private topFailingNames: string[] = [];
  private slowestNames: string[] = [];
  private mostExpensiveNames: string[] = [];

  // ------- Observables -------
  DisplayTrends$!: Observable<TestTrendData[]>;
  PassRateTrendDirection$!: Observable<'up' | 'down' | 'stable'>;
  TopFailingTests$!: Observable<TestAnalytics['topFailingTests']>;
  SlowestTests$!: Observable<TestAnalytics['slowestTests']>;
  MostExpensiveTests$!: Observable<TestAnalytics['mostExpensiveTests']>;
  ScoreDistribution$!: Observable<ScoreDistributionBucket[]>;

  // ------- Private -------
  private destroy$ = new Subject<void>();
  private maxTrendRuns = 0; // cached for cost bar scaling

  constructor(
    private instrumentationService: TestingInstrumentationService,
    private cdr: ChangeDetectorRef
  ) {}

  // ===================================================================
  // Lifecycle
  // ===================================================================

  ngOnInit(): void {
    this.restoreState();
    this.setupObservables();
    this.loadVersionMetrics();
    void this.LoadRubricAnalytics();
  }

  /** Submitted evaluation scores over time, and per-criterion failure rates. Suite-run scores are not rubric scores. */
  async LoadRubricAnalytics(): Promise<void> {
    try {
      const provider = this.instrumentationService.Provider;
      if (!provider) return;
      const view = RunView.FromMetadataProvider(provider);
      const evaluations = await view.RunView({
        EntityName: 'MJ: Rubric Evaluations',
        ExtraFilter: `Status = 'Submitted' AND NormalizedScore IS NOT NULL`,
        OrderBy: 'SubmittedAt DESC',
        ResultType: 'simple',
        MaxRows: 500,
      });
      if (!evaluations.Success) throw new Error(evaluations.ErrorMessage || 'Could not load evaluations.');
      this.RubricTrend = RubricScoreTrend(((evaluations.Results ?? []) as Record<string, unknown>[]).map(row => ({
        at: row.SubmittedAt == null ? null : String(row.SubmittedAt),
        score: row.NormalizedScore == null ? null : Number(row.NormalizedScore),
        runId: row.SubjectRecordID == null ? null : String(row.SubjectRecordID),
      })));
      this.rebuildRubricTrendBuckets();
      const scores = await view.RunView({
        EntityName: 'MJ: Rubric Evaluation Scores',
        ExtraFilter: `EvaluationStatus = 'Submitted' AND NormalizedScore IS NOT NULL`,
        ResultType: 'simple',
        MaxRows: 1000,
      });
      if (!scores.Success) throw new Error(scores.ErrorMessage || 'Could not load rubric scores.');
      const versions = await view.RunView({
        EntityName: 'MJ: Rubric Versions',
        ResultType: 'simple',
        MaxRows: 500,
      });
      if (!versions.Success) throw new Error(versions.ErrorMessage || 'Could not load rubric versions.');
      const evaluationById = new Map(((evaluations.Results ?? []) as Record<string, unknown>[]).map(row => [String(row.ID), row]));
      const thresholdByVersion = new Map(((versions.Results ?? []) as Record<string, unknown>[]).map(row => [String(row.ID), row.PassThreshold == null ? null : Number(row.PassThreshold)]));
      this.FailureRates = CriterionFailureRates(((scores.Results ?? []) as Record<string, unknown>[]).map(row => {
        const evaluation = evaluationById.get(String(row.EvaluationID ?? ''));
        const versionId = evaluation ? String(evaluation.RubricVersionID ?? '') : '';
        return {
          key: CriterionIdentity(row).key,
          normalizedScore: row.NormalizedScore == null ? null : Number(row.NormalizedScore),
          gateFailed: row.GateFailed === true || row.GateFailed === 1,
          passThreshold: thresholdByVersion.get(versionId) ?? null,
        };
      }).filter(row => row.key.length > 0));
      this.RubricAnalyticsError = '';
      this.cdr.markForCheck();
    } catch (error) {
      this.RubricTrend = [];
      this.rebuildRubricTrendBuckets();
      this.FailureRates = [];
      this.RubricAnalyticsError = error instanceof Error ? error.message : 'Could not load rubric analytics.';
      this.cdr.markForCheck();
    }
  }

  public get RubricAveragePct(): number {
    if (this.RubricTrend.length === 0) return 0;
    const avg = this.RubricTrend.reduce((sum, pt) => sum + pt.score, 0) / this.RubricTrend.length;
    return avg <= 1 ? avg * 100 : avg;
  }

  public RubricTrendBuckets: Array<{ label: string; avgPct: number; count: number; tooltip: string; latestRunId: string | null }> = [];

  private rebuildRubricTrendBuckets(): void {
    if (this.RubricTrend.length === 0) {
      this.RubricTrendBuckets = [];
      return;
    }
    const withTime = this.RubricTrend.map((pt) => {
      const parsed = new Date(pt.at);
      const ms = parsed.getTime();
      return { pt, parsed, valid: !Number.isNaN(ms), ms };
    }).sort((a, b) => (a.valid && b.valid ? a.ms - b.ms : 0));

    const validTimes = withTime.filter((x) => x.valid).map((x) => x.ms);
    const spanHours = validTimes.length >= 2
      ? (validTimes[validTimes.length - 1] - validTimes[0]) / (1000 * 60 * 60)
      : 0;
    const useHourlyBuckets = spanHours <= 48;

    const hourFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', hourCycle: 'h23' });
    const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
    const grouped = new Map<string, { label: string; scores: number[]; latestRunId: string | null }>();

    for (const { pt, parsed, valid } of withTime) {
      const pad = (n: number) => String(n).padStart(2, '0');
      const bucketKey = valid
        ? (useHourlyBuckets
            ? `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}`
            : `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`)
        : pt.at.slice(0, 10);
      const label = valid
        ? (useHourlyBuckets ? `${hourFmt.format(parsed)}:00` : dayFmt.format(parsed))
        : pt.at.slice(0, 10);
      const pct = pt.score <= 1 ? pt.score * 100 : pt.score;
      const entry = grouped.get(bucketKey) ?? { label, scores: [], latestRunId: null };
      entry.scores.push(pct);
      entry.latestRunId = pt.runId ?? entry.latestRunId;
      grouped.set(bucketKey, entry);
    }

    this.RubricTrendBuckets = Array.from(grouped.values())
      .slice(-14)
      .map((g) => {
        const avgPct = g.scores.reduce((s, v) => s + v, 0) / g.scores.length;
        return {
          label: g.label,
          avgPct,
          count: g.scores.length,
          tooltip: `${g.label}: ${avgPct.toFixed(1)}% avg across ${g.scores.length} evaluation${g.scores.length === 1 ? '' : 's'}`,
          latestRunId: g.latestRunId,
        };
      });
  }

  public get SortedFailureRates(): Array<{ key: string; rate: number }> {
    return [...this.FailureRates].sort((a, b) => b.rate - a.rate).slice(0, 12);
  }

    OpenRun(runId: string): void {
    if (!runId) return;
    SharedService.Instance.OpenEntityRecord('MJ: Test Runs', CompositeKey.FromID(runId));
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ===================================================================
  // Public methods (template-bound)
  // ===================================================================

  OnTimeRangeSelect(days: number): void {
    this.SelectedDays = days;
    const end = new Date();
    const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
    this.instrumentationService.setDateRange(start, end);
    this.loadVersionMetrics();
    this.emitState();
  }

  Refresh(): void {
    this.instrumentationService.refresh();
    this.loadVersionMetrics();
  }

  // -- Trend helpers (called from template) --

  PassRate(t: TestTrendData): number {
    return t.totalRuns === 0 ? 0 : (t.passed / t.totalRuns) * 100;
  }

  PassRateClass(t: TestTrendData): string {
    const rate = this.PassRate(t);
    if (rate >= 80) return 'text-pass-good';
    if (rate >= 60) return 'text-pass-warn';
    return 'text-pass-bad';
  }

  SegmentPct(t: TestTrendData, segment: 'passed' | 'failed' | 'skipped'): number {
    if (t.totalRuns === 0) return 0;
    const value = segment === 'passed' ? t.passed : segment === 'failed' ? t.failed : t.skipped;
    return (value / t.totalRuns) * 100;
  }

  ScoreBarClass(score: number): string {
    if (score >= 0.9) return 'bar-fill score-excellent';
    if (score >= 0.7) return 'bar-fill score-good';
    if (score >= 0.5) return 'bar-fill score-fair';
    return 'bar-fill score-poor';
  }

  ScoreTextClass(score: number): string {
    if (score >= 0.9) return 'text-excellent';
    if (score >= 0.7) return 'text-good';
    if (score >= 0.5) return 'text-fair';
    return 'text-poor';
  }

  CostBarPct(t: TestTrendData, all: TestTrendData[]): number {
    const maxCost = Math.max(...all.map(x => x.totalCost), 0.01);
    return (t.totalCost / maxCost) * 100;
  }

  FormatBucketDate(d: Date): string {
    const dt = d instanceof Date ? d : new Date(d);
    return `${dt.getMonth() + 1}/${dt.getDate()}`;
  }

  FormatDuration(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
  }

  AbsNum(n: number): number {
    return Math.abs(n);
  }

  /** trackBy for trend @for loops */
  TrackTrend(index: number, t: TestTrendData): number {
    return index;
  }

  /** @deprecated Use {@link TrackTrend}. */
  trackTrend(index: number, t: TestTrendData): number {
    return this.TrackTrend(index, t);
  }

  // ===================================================================
  // Private helpers
  // ===================================================================

  private restoreState(): void {
    if (this.InitialState != null) {
      if (typeof this.InitialState['selectedDays'] === 'number') {
        this.SelectedDays = this.InitialState['selectedDays'] as number;
      }
    }
    // Apply initial date range
    const end = new Date();
    const start = new Date(end.getTime() - this.SelectedDays * 24 * 60 * 60 * 1000);
    this.instrumentationService.setDateRange(start, end);
  }

  private setupObservables(): void {
    // Limit trends to last 10 buckets for readability
    this.DisplayTrends$ = this.instrumentationService.trends$.pipe(
      map(trends => trends.slice(-10)),
      shareReplay(1)
    );

    this.PassRateTrendDirection$ = this.DisplayTrends$.pipe(
      map(trends => this.calculateTrendDirection(trends)),
      shareReplay(1)
    );

    const analytics$ = this.instrumentationService.analytics$;

    this.TopFailingTests$ = analytics$.pipe(
      map(a => a.topFailingTests.slice(0, 5)),
      shareReplay(1)
    );

    this.SlowestTests$ = analytics$.pipe(
      map(a => a.slowestTests.slice(0, 5)),
      shareReplay(1)
    );

    this.MostExpensiveTests$ = analytics$.pipe(
      map(a => a.mostExpensiveTests.slice(0, 5)),
      shareReplay(1)
    );

    // Cache the breakdown name lists so the dashboard's agent context can publish
    // them (top failing / slowest / most expensive tests).
    analytics$.pipe(takeUntil(this.destroy$)).subscribe(a => {
      this.topFailingNames = a.topFailingTests.slice(0, 5).map(t => t.testName);
      this.slowestNames = a.slowestTests.slice(0, 5).map(t => t.testName);
      this.mostExpensiveNames = a.mostExpensiveTests.slice(0, 5).map(t => t.testName);
      this.emitState();
    });

    this.ScoreDistribution$ = this.instrumentationService.testRuns$.pipe(
      map(runs => this.buildScoreDistribution(runs)),
      shareReplay(1)
    );
  }

  private calculateTrendDirection(trends: TestTrendData[]): 'up' | 'down' | 'stable' {
    if (trends.length < 2) return 'stable';
    const recentHalf = trends.slice(Math.floor(trends.length / 2));
    const olderHalf = trends.slice(0, Math.floor(trends.length / 2));

    const avgRecent = this.averagePassRate(recentHalf);
    const avgOlder = this.averagePassRate(olderHalf);
    const diff = avgRecent - avgOlder;

    if (diff > 2) return 'up';
    if (diff < -2) return 'down';
    return 'stable';
  }

  private averagePassRate(trends: TestTrendData[]): number {
    const withRuns = trends.filter(t => t.totalRuns > 0);
    if (withRuns.length === 0) return 0;
    return withRuns.reduce((s, t) => s + (t.passed / t.totalRuns) * 100, 0) / withRuns.length;
  }

  private buildScoreDistribution(runs: TestRunSummary[]): ScoreDistributionBucket[] {
    const defs: Array<{ label: string; color: string; min: number; max: number }> = [
      { label: 'Excellent (>=0.9)', color: '#43a047', min: 0.9, max: 1.01 },
      { label: 'Good (0.7-0.89)',   color: '#1e88e5', min: 0.7, max: 0.9 },
      { label: 'Fair (0.5-0.69)',   color: '#f57c00', min: 0.5, max: 0.7 },
      { label: 'Poor (0.3-0.49)',   color: '#e64a19', min: 0.3, max: 0.5 },
      { label: 'Fail (<0.3)',       color: '#e53935', min: 0,   max: 0.3 }
    ];

    const total = runs.length || 1;

    return defs.map(d => {
      const count = runs.filter(r => r.score != null && r.score >= d.min && r.score < d.max).length;
      return {
        label: d.label,
        color: d.color,
        count,
        percentage: (count / total) * 100
      };
    });
  }

  private async loadVersionMetrics(): Promise<void> {
    this.IsLoadingVersions = true;
    this.cdr.markForCheck();

    try {
      const metrics = await this.instrumentationService.getVersionMetrics();
      this.VersionRows = this.buildVersionRows(metrics);
      this.VersionMetricsError = '';
    } catch (error) {
      this.VersionRows = [];
      this.VersionMetricsError = error instanceof Error ? error.message : 'Could not load version metrics.';
    } finally {
      this.IsLoadingVersions = false;
      this.emitState();
      this.cdr.markForCheck();
    }
  }

  private buildVersionRows(metrics: VersionMetrics[]): VersionRow[] {
    // metrics are already sorted newest-first by the service
    return metrics.map((m, i) => {
      const prev = i < metrics.length - 1 ? metrics[i + 1] : null;

      let passRateDelta: number | null = null;
      let costDelta: number | null = null;

      if (prev) {
        passRateDelta = m.passRate - prev.passRate;
        costDelta = prev.totalCost !== 0
          ? ((m.totalCost - prev.totalCost) / prev.totalCost) * 100
          : null;
      }

      return {
        version: m.version,
        gitCommitShort: m.gitCommit.length > 7 ? m.gitCommit.substring(0, 7) : m.gitCommit,
        agentVersion: m.agentVersion,
        date: m.runDate,
        totalTests: m.totalTests,
        passRate: m.passRate,
        totalCost: m.totalCost,
        passRateDelta,
        costDelta
      };
    });
  }

  private emitState(): void {
    this.StateChange.emit({
      selectedDays: this.SelectedDays,
      // Breakdown name lists + version count for the dashboard's agent context.
      topFailingTests: this.topFailingNames,
      slowestTests: this.slowestNames,
      mostExpensiveTests: this.mostExpensiveNames,
      versionCount: this.VersionRows.length
    });
  }
}
