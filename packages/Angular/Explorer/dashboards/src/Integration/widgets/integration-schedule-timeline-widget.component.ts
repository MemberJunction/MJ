import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_SCHEDULE_TIMELINE_WIDGET_CLASS } from '../integration-constants';
import {
  FleetScheduleOverviewItem,
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot
} from '../services/integration-overview-data.service';
import {
  ComputeScheduleTimelineLayout,
  ScheduleTimelineLayoutResult
} from '../components/shared/schedule-timeline-layout';

/**
 * Compiled BaseDashboardPart widget displaying a 24-hour fleet schedule timeline
 * with an accurate current-time indicator and Sync vs Discovery markers.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationScheduleTimelineWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-schedule-timeline-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="tl-empty">Loading schedules...</div>
    } @else if (ErrorMessage) {
      <div class="tl-error" role="alert">{{ ErrorMessage }}</div>
    } @else if (!Snapshot || ActiveSchedules.length === 0) {
      <div class="tl-empty">
        <p>No active integration schedules configured.</p>
        <button type="button" class="tl-btn" (click)="OpenSchedules()">Configure Schedules</button>
      </div>
    } @else {
      <div class="tl-head">
        <span class="tl-count">{{ ActiveSchedules.length }} active schedule{{ ActiveSchedules.length === 1 ? '' : 's' }}</span>
        <div class="tl-legend">
          <span><span class="tl-dot tl-dot--sync"></span> Sync</span>
          <span><span class="tl-dot tl-dot--disc"></span> Discovery</span>
          <span><span class="tl-dot tl-dot--now"></span> Now</span>
        </div>
      </div>

      <div class="tl-track" [style.height.px]="TimelineLayout.TrackHeightPx">
        <div class="tl-now" [style.left.%]="NowPercent">
          <span class="tl-now__tag">NOW</span>
        </div>
        @for (pin of TimelineLayout.Pins; track pin.Item.ID) {
          <button
            type="button"
            class="tl-pin"
            [class.tl-pin--discovery]="pin.Item.JobKind === 'discovery'"
            [style.left.%]="pin.LeftPercent"
            [style.top.px]="pin.TopPx"
            [title]="pin.Item.ConnectionName + ' (' + pin.Item.JobKind + ') — ' + pin.Item.CronExpression + ' ' + pin.Item.Timezone"
            (click)="OpenConnectionSchedule(pin.Item.CompanyIntegrationID)">
            {{ pin.Label }}
          </button>
        }
      </div>
      <div class="tl-axis">
        <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
      </div>

      <div class="tl-upcoming">
        @for (item of ActiveSchedules.slice(0, 4); track item.ID) {
          <button type="button" class="tl-row" (click)="OpenConnectionSchedule(item.CompanyIntegrationID)">
            <span class="tl-row__name">{{ item.ConnectionName }}</span>
            <span class="tl-row__kind" [class.is-disc]="item.JobKind === 'discovery'">{{ item.JobKind }}</span>
            <span class="tl-row__cron">{{ item.CronExpression }} &middot; {{ item.Timezone }}</span>
          </button>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .tl-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin-bottom: 20px;
    }
    .tl-legend { display: flex; gap: 10px; }
    .tl-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; margin-right: 3px; }
    .tl-dot--sync { background: var(--mj-brand-primary); }
    .tl-dot--disc { background: var(--mj-color-violet-500, #8b5cf6); }
    .tl-dot--now { background: var(--mj-status-error); }
    .tl-track {
      position: relative;
      min-height: 54px;
      border-radius: var(--mj-radius-md, 8px);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      margin-bottom: 5px;
      transition: height 160ms ease;
    }
    .tl-now {
      position: absolute;
      top: -4px;
      bottom: -4px;
      width: 2px;
      background: var(--mj-status-error);
      z-index: 4;
    }
    .tl-now__tag {
      position: absolute;
      top: -17px;
      left: 50%;
      transform: translateX(-50%);
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
      font-size: 9px;
      font-weight: 700;
      line-height: 1.25;
      padding: 1px 5px;
      border-radius: 3px;
      white-space: nowrap;
    }
    .tl-pin {
      position: absolute;
      transform: translate(-50%, -50%);
      padding: 3px 7px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 600;
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 40%, transparent);
      background: var(--mj-brand-soft, var(--mj-status-info-bg));
      color: var(--mj-brand-primary);
      cursor: pointer;
      white-space: nowrap;
      z-index: 3;
    }
    .tl-pin--discovery {
      background: color-mix(in srgb, var(--mj-color-violet-500, #8b5cf6) 14%, transparent);
      border-color: color-mix(in srgb, var(--mj-color-violet-500, #8b5cf6) 40%, transparent);
      color: var(--mj-color-violet-500, #7c3aed);
    }
    .tl-axis {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: var(--mj-text-muted);
      font-family: var(--mj-font-family-mono, monospace);
      margin-bottom: 10px;
    }
    .tl-upcoming { display: flex; flex-direction: column; gap: 5px; }
    .tl-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 12px;
      cursor: pointer;
      text-align: left;
    }
    .tl-row:hover { border-color: var(--mj-brand-primary); }
    .tl-row__name { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tl-row__kind {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mj-status-info-bg);
      color: var(--mj-status-info-text);
    }
    .tl-row__kind.is-disc { background: color-mix(in srgb, var(--mj-color-violet-500, #8b5cf6) 14%, transparent); color: var(--mj-color-violet-500, #7c3aed); }
    .tl-row__cron { font-family: var(--mj-font-family-mono, monospace); font-size: 11px; color: var(--mj-text-muted); }
    .tl-btn {
      margin-top: 8px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12px;
      cursor: pointer;
    }
    .tl-empty, .tl-error { padding: 16px; text-align: center; font-size: 13px; color: var(--mj-text-muted); }
    .tl-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; text-align: left; }
  `]
})
export class IntegrationScheduleTimelineWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_SCHEDULE_TIMELINE_WIDGET_CLASS,
    {
      Title: 'Upcoming Schedules (24h)',
      Description: 'Fleet-wide 24-hour Sync and Discovery schedule timeline with accurate current-time marker.',
      Icon: 'fa-solid fa-calendar-day',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 5,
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

  public get NowPercent(): number {
    const now = new Date();
    return Math.round(((now.getHours() * 60 + now.getMinutes()) / 1440) * 1000) / 10;
  }

  public get ActiveSchedules(): FleetScheduleOverviewItem[] {
    return (this.Snapshot?.Schedules ?? []).filter(s => s.Status === 'Active');
  }

  public get PlottedSchedules(): FleetScheduleOverviewItem[] {
    return this.ActiveSchedules.filter(s => s.NextRunHour24 != null);
  }

  public get TimelineLayout(): ScheduleTimelineLayoutResult<FleetScheduleOverviewItem> {
    return ComputeScheduleTimelineLayout(
      this.PlottedSchedules,
      s => s.NextRunHour24,
      s => s.ConnectionName,
      { EstimatedTrackWidthPx: 460, LaneHeightPx: 28, VerticalPaddingPx: 10, MinTrackHeightPx: 54 }
    );
  }

  public GetPinPercent(item: FleetScheduleOverviewItem): number {
    const h = item.NextRunHour24 ?? 12;
    return Math.min(93, Math.max(7, (h / 24) * 100));
  }

  public ShortName(name: string): string {
    const first = name.trim().split(/\s+/)[0] || name;
    return first.length > 14 ? `${first.slice(0, 13)}…` : first;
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

  public OpenSchedules(): void {
    this.RequestOpenNavItem('Schedules');
  }

  public OpenConnectionSchedule(companyIntegrationID: string): void {
    this.RequestOpenNavItem('Integrations', 'Integrations', { integration: companyIntegrationID, tab: 'schedules' });
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationScheduleTimelineWidget(): void {
  void IntegrationScheduleTimelineWidgetComponent;
}
