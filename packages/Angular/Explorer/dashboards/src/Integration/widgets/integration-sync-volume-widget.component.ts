import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_SYNC_VOLUME_WIDGET_CLASS } from '../integration-constants';
import { DailyRecordCount } from '../services/integration-data.service';
import { IntegrationOverviewDataService, IntegrationOverviewSnapshot } from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget displaying daily records synced vs failed
 * over the active dashboard lookback window (7d / 14d / 30d).
 */
@RegisterClass(BaseDashboardPart, 'IntegrationSyncVolumeWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-sync-volume-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="vol-empty">Loading volume chart...</div>
    } @else if (ErrorMessage) {
      <div class="vol-error" role="alert">{{ ErrorMessage }}</div>
    } @else if (!Snapshot || Snapshot.DailyCounts.length === 0) {
      <div class="vol-empty">No sync volume recorded in this window.</div>
    } @else {
      <div class="vol-legend">
        <span>Window: <strong>{{ Snapshot.WindowDays }} days</strong></span>
        <div class="vol-legend__keys">
          <span><span class="vol-dot vol-dot--ok"></span> Synced</span>
          <span><span class="vol-dot vol-dot--err"></span> Failed</span>
        </div>
      </div>
      <div class="vol-chart">
        @for (day of VisibleDays; track day.Date) {
          <div class="vol-col" [title]="day.Date + ': ' + day.Records.toLocaleString() + ' synced, ' + (day.FailedRecords ?? 0).toLocaleString() + ' failed'">
            <span class="vol-val">{{ FormatShort(day.Records) }}</span>
            <div class="vol-stack">
              @if ((day.FailedRecords ?? 0) > 0) {
                <div class="vol-bar vol-bar--err" [style.height.px]="BarHeight(day.FailedRecords ?? 0)"></div>
              }
              <div class="vol-bar vol-bar--ok" [style.height.px]="BarHeight(day.Records)"></div>
            </div>
            <span class="vol-label">{{ day.Label }}</span>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .vol-legend {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin-bottom: 10px;
    }
    .vol-legend__keys { display: flex; gap: 12px; }
    .vol-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 4px; }
    .vol-dot--ok { background: var(--mj-brand-primary); }
    .vol-dot--err { background: var(--mj-status-error); }
    .vol-chart {
      display: flex;
      align-items: flex-end;
      gap: 6px;
      height: 180px;
      padding-top: 8px;
    }
    .vol-col {
      flex: 1;
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
      gap: 5px;
      min-width: 0;
    }
    .vol-val { font-size: 10px; font-weight: 600; color: var(--mj-text-secondary); }
    .vol-stack {
      width: 100%;
      max-width: 34px;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      border-radius: 4px 4px 2px 2px;
      overflow: hidden;
    }
    .vol-bar--ok { background: var(--mj-brand-primary); }
    .vol-bar--err { background: var(--mj-status-error); }
    .vol-label {
      font-size: 10px;
      color: var(--mj-text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .vol-empty, .vol-error { padding: 16px; font-size: 13px; color: var(--mj-text-muted); text-align: center; }
    .vol-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; text-align: left; }
  `]
})
export class IntegrationSyncVolumeWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_SYNC_VOLUME_WIDGET_CLASS,
    {
      Title: 'Records Synced Volume',
      Description: 'Daily records synced vs failed bar chart synced to the active lookback window.',
      Icon: 'fa-solid fa-chart-column',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 7,
      DefaultRowSpan: 2,
    }
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public Snapshot: IntegrationOverviewSnapshot | null = null;
  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly subs = new Subscription();

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  public get VisibleDays(): DailyRecordCount[] {
    const all = this.Snapshot?.DailyCounts ?? [];
    if (all.length <= 14) return all;
    // Bucket 30d into 10 compact 3-day buckets so labels remain clean on all viewports
    const buckets: DailyRecordCount[] = [];
    for (let i = 0; i < all.length; i += 3) {
      const slice = all.slice(i, i + 3);
      buckets.push({
        Date: slice[slice.length - 1].Date,
        Label: slice[0].Label,
        Records: slice.reduce((s, d) => s + d.Records, 0),
        FailedRecords: slice.reduce((s, d) => s + (d.FailedRecords ?? 0), 0),
      });
    }
    return buckets;
  }

  private get maxVal(): number {
    return Math.max(1, ...this.VisibleDays.map(d => d.Records + (d.FailedRecords ?? 0)));
  }

  protected override initialize(): void {
    this.subs.add(
      this.overviewService.Snapshot$.subscribe(snap => {
        this.Snapshot = snap;
        if (snap) {
          this.IsLoading = false;
          this.ErrorMessage = null;
        }
        this.cdr.markForCheck();
      })
    );
    queueMicrotask(() => void this.loadContent());
  }

  public override async loadContent(): Promise<void> {
    this.setLoading(true);
    const snap = await this.overviewService.LoadSnapshot(this.overviewService.WindowDays$.value, this.RunViewToUse);
    if (snap) {
      this.Snapshot = snap;
      this.IsLoading = false;
      this.ErrorMessage = null;
      this.emitDataChanged(snap);
    } else if (this.overviewService.Error$.value) {
      this.setError(this.overviewService.Error$.value);
    }
    this.cdr.markForCheck();
  }

  public BarHeight(val: number): number {
    if (val <= 0) return 3;
    return Math.max(6, Math.round((val / this.maxVal) * 124));
  }

  public FormatShort(n: number): string {
    if (n === 0) return '0';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationSyncVolumeWidget(): void {
  void IntegrationSyncVolumeWidgetComponent;
}
