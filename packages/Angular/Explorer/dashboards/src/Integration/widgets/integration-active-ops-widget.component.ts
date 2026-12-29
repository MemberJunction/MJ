import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_ACTIVE_OPS_WIDGET_CLASS } from '../integration-constants';
import { IntegrationDataService } from '../services/integration-data.service';
import { IntegrationFeedbackService } from '../services/integration-feedback.service';
import {
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot,
  OverviewActiveRunItem
} from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget displaying live in-flight and queued sync
 * operations with one-click cross-process Cancel and Activity deep links.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationActiveOpsWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-active-ops-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="ops-empty">Checking live operations...</div>
    } @else if (!Snapshot || Snapshot.ActiveRuns.length === 0) {
      <div class="ops-idle">
        <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
        <span>No sync operations currently running or queued.</span>
      </div>
    } @else {
      <div class="ops-list">
        @for (op of Snapshot.ActiveRuns; track op.RunID) {
          <div class="ops-row">
            <div class="ops-info">
              <strong>{{ op.ConnectionName }}</strong>
              @if (op.InstanceCode) {
                <span class="ops-code">{{ op.InstanceCode }}</span>
              }
              <span class="ops-status">{{ op.Status }} &middot; {{ op.TotalRecords.toLocaleString() }} recs</span>
            </div>
            <div class="ops-actions">
              <button type="button" class="ops-btn" (click)="InspectRun(op.RunID)">Inspect</button>
              <button
                type="button"
                class="ops-btn ops-btn--danger"
                [disabled]="CancellingId === op.CompanyIntegrationID"
                (click)="CancelOp(op)">
                <i class="fa-solid fa-stop" aria-hidden="true"></i> Cancel
              </button>
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .ops-list { display: flex; flex-direction: column; gap: 8px; }
    .ops-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--mj-status-info, var(--mj-brand-primary)) 35%, var(--mj-border-default));
      background: var(--mj-status-info-bg);
      flex-wrap: wrap;
    }
    .ops-info { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; }
    .ops-code {
      font-family: var(--mj-font-family-mono, monospace);
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mj-bg-surface);
    }
    .ops-status { color: var(--mj-text-secondary); }
    .ops-actions { display: flex; gap: 6px; }
    .ops-btn {
      padding: 4px 9px;
      font-size: 11.5px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .ops-btn--danger {
      border-color: color-mix(in srgb, var(--mj-status-error) 40%, transparent);
      color: var(--mj-status-error-text);
    }
    .ops-idle {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px;
      font-size: 12.5px;
      color: var(--mj-text-muted);
    }
    .ops-idle i { color: var(--mj-status-success); }
    .ops-empty { padding: 12px; font-size: 12.5px; color: var(--mj-text-muted); }
  `]
})
export class IntegrationActiveOpsWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_ACTIVE_OPS_WIDGET_CLASS,
    {
      Title: 'Live Active Operations',
      Description: 'In-flight and queued integration sync runs with direct cross-process cancellation.',
      Icon: 'fa-solid fa-bolt',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6,
      DefaultRowSpan: 1,
    }
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public Snapshot: IntegrationOverviewSnapshot | null = null;
  public CancellingId: string | null = null;

  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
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
    }
    this.cdr.markForCheck();
  }

  public InspectRun(runID: string): void {
    this.RequestOpenNavItem('Activity', 'Integrations', { run: runID });
  }

  public async CancelOp(op: OverviewActiveRunItem): Promise<void> {
    this.CancellingId = op.CompanyIntegrationID;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.CancelSync(op.CompanyIntegrationID);
      if (this.feedback.NotifyResult(res, 'Cancellation Requested', `Failed to Cancel ${op.ConnectionName}`, `Cancel requested for ${op.ConnectionName}.`)) {
        await this.overviewService.LoadSnapshot(this.overviewService.WindowDays$.value, this.RunViewToUse, true);
      }
    } finally {
      this.CancellingId = null;
      this.cdr.markForCheck();
    }
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationActiveOpsWidget(): void {
  void IntegrationActiveOpsWidgetComponent;
}
