import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_RECENT_ACTIVITY_WIDGET_CLASS } from '../integration-constants';
import { IntegrationOverviewDataService, IntegrationOverviewSnapshot } from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget listing recent sync runs with click-to-inspect
 * navigation directly into Activity.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationRecentActivityWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-recent-activity-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="feed-empty">Loading activity...</div>
    } @else if (ErrorMessage) {
      <div class="feed-error" role="alert">{{ ErrorMessage }}</div>
    } @else if (!Snapshot || Snapshot.RecentActivity.length === 0) {
      <div class="feed-empty">No recent sync runs in this window.</div>
    } @else {
      <div class="feed-list">
        @for (item of Snapshot.RecentActivity.slice(0, 8); track item.RunID) {
          <button type="button" class="feed-item" (click)="OpenRun(item.RunID)">
            <div class="feed-item__left">
              <strong class="feed-item__name">{{ item.IntegrationName }}</strong>
              <span class="feed-item__meta">{{ item.TotalRecords.toLocaleString() }} records &middot; {{ item.RelativeTime }}</span>
            </div>
            <span class="feed-badge" [class]="'feed-badge feed-badge--' + item.StatusColor">
              {{ item.Status }}
            </span>
          </button>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .feed-list { display: flex; flex-direction: column; gap: 7px; }
    .feed-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      border-radius: var(--mj-radius-md, 8px);
      border: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      text-align: left;
      cursor: pointer;
    }
    .feed-item:hover {
      border-color: var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }
    .feed-item__left { display: flex; flex-direction: column; min-width: 0; }
    .feed-item__name {
      font-size: 12.5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .feed-item__meta { font-size: 11px; color: var(--mj-text-muted); margin-top: 2px; }
    .feed-badge {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .feed-badge--green { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
    .feed-badge--red { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
    .feed-badge--amber { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); }
    .feed-badge--gray { background: var(--mj-bg-surface-sunken); color: var(--mj-text-secondary); }
    .feed-empty, .feed-error { padding: 16px; font-size: 13px; color: var(--mj-text-muted); text-align: center; }
    .feed-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; text-align: left; }
  `]
})
export class IntegrationRecentActivityWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_RECENT_ACTIVITY_WIDGET_CLASS,
    {
      Title: 'Recent Sync Activity',
      Description: 'Latest integration sync runs with status badges and one-click drill-down into Activity.',
      Icon: 'fa-solid fa-clock-rotate-left',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'sm',
      DefaultColSpan: 4,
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

  public OpenRun(runID: string): void {
    this.RequestOpenNavItem('Activity', 'Integrations', { run: runID });
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationRecentActivityWidget(): void {
  void IntegrationRecentActivityWidgetComponent;
}
