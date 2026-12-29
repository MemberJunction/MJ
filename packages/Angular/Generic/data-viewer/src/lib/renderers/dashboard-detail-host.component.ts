import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import type { CompositeKey, IMetadataProvider } from '@memberjunction/core';
import type { DisplayRecord, GridDetailDashboardPanelConfig } from '@memberjunction/display-core';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseGridDashboardDetailDriver,
  GRID_DASHBOARD_DETAIL_DRIVER_KEY,
  MJ_GRID_DASHBOARD_DETAIL_RENDERER,
  type GridDashboardDetailMountHandle,
  type GridDashboardDetailRenderer,
} from '../contracts/grid-dashboard-detail.contracts';

/** Navigation event emitted when a part inside an embedded dashboard requests opening an entity record. */
export interface DashboardDetailOpenEntityRecordEvent {
  readonly EntityName: string;
  readonly RecordKey: string;
}

/** Navigation event emitted when a part inside an embedded dashboard requests opening another dashboard. */
export interface DashboardDetailOpenDashboardEvent {
  readonly DashboardID: string;
  readonly BoundEntityName: string;
  readonly RecordKey: string;
}

/**
 * Lazy standalone host mounting an entity-bound `<mj-dashboard-viewer>` inside an expanded
 * Grid master-detail row via {@link MJ_GRID_DASHBOARD_DETAIL_RENDERER} (with `ClassFactory`
 * fallback to {@link BaseGridDashboardDetailDriver}) for zero circular package dependencies.
 */
@Component({
  standalone: true,
  selector: 'mj-dashboard-detail-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-dashboard-detail-host" [attr.data-dashboard-id]="PanelConfig?.dashboardId ?? ''">
      @if (Loading) {
        <div class="mj-detail-state-box" role="status" aria-busy="true" data-testid="dashboard-detail-loading">
          <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
          <span>Loading {{ PanelConfig?.title || PanelConfig?.dashboardName || 'dashboard' }}...</span>
        </div>
      }
      @if (ErrorMessage) {
        <div class="mj-detail-state-box is-warning" role="status" data-testid="dashboard-detail-error">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <span>{{ ErrorMessage }}</span>
        </div>
      }
      <ng-container #dashboardHost></ng-container>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        min-width: 0;
      }
      .mj-dashboard-detail-host {
        width: 100%;
        min-width: 0;
      }
    `,
  ],
})
export class DashboardDetailHostComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly diRenderer: GridDashboardDetailRenderer | null = inject(
    MJ_GRID_DASHBOARD_DETAIL_RENDERER,
    { optional: true },
  );

  @ViewChild('dashboardHost', { read: ViewContainerRef }) private dashboardHost?: ViewContainerRef;

  private provider: IMetadataProvider | null = null;
  private panelConfig: GridDetailDashboardPanelConfig | null = null;
  private boundRecordKey: CompositeKey | string | null = null;
  private boundRecord: DisplayRecord | null = null;
  private extraPropertyValues: Record<string, unknown> | null = null;
  private visitedDashboardIds: readonly string[] = [];
  private nestingDepth = 0;

  private viewReady = false;
  private destroyed = false;
  private mountGeneration = 0;
  private activeHandle: GridDashboardDetailMountHandle | null = null;
  private mountedDashboardId = '';
  private lastBoundSig = '';
  private syncScheduled = false;

  public Loading = false;
  public ErrorMessage: string | null = null;

  @Input()
  public set Provider(value: IMetadataProvider | null) {
    this.provider = value ?? null;
    this.scheduleSync();
  }
  public get Provider(): IMetadataProvider | null {
    return this.provider;
  }

  @Input()
  public set PanelConfig(value: GridDetailDashboardPanelConfig | null) {
    this.panelConfig = value ?? null;
    this.scheduleSync();
  }
  public get PanelConfig(): GridDetailDashboardPanelConfig | null {
    return this.panelConfig;
  }

  @Input()
  public set BoundRecordKey(value: CompositeKey | string | null) {
    this.boundRecordKey = value ?? null;
    this.scheduleSync();
  }
  public get BoundRecordKey(): CompositeKey | string | null {
    return this.boundRecordKey;
  }

  @Input()
  public set BoundRecord(value: DisplayRecord | null) {
    this.boundRecord = value ?? null;
    this.scheduleSync();
  }
  public get BoundRecord(): DisplayRecord | null {
    return this.boundRecord;
  }

  @Input()
  public set ExtraPropertyValues(value: Record<string, unknown> | null) {
    this.extraPropertyValues = value ?? null;
    this.scheduleSync();
  }
  public get ExtraPropertyValues(): Record<string, unknown> | null {
    return this.extraPropertyValues;
  }

  @Input()
  public set VisitedDashboardIds(value: readonly string[] | null | undefined) {
    this.visitedDashboardIds = value ? [...value] : [];
    this.scheduleSync();
  }
  public get VisitedDashboardIds(): readonly string[] {
    return this.visitedDashboardIds;
  }

  @Input()
  public set NestingDepth(value: number) {
    this.nestingDepth = Math.max(0, Math.floor(Number(value) || 0));
    this.scheduleSync();
  }
  public get NestingDepth(): number {
    return this.nestingDepth;
  }

  @Output() public readonly OpenEntityRecordRequested = new EventEmitter<DashboardDetailOpenEntityRecordEvent>();
  @Output() public readonly OpenDashboardRequested = new EventEmitter<DashboardDetailOpenDashboardEvent>();

  public ngAfterViewInit(): void {
    this.viewReady = true;
    void this.syncMount();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.mountGeneration++;
    this.teardownHandle();
  }

  private scheduleSync(): void {
    if (!this.viewReady || this.destroyed || this.syncScheduled) return;
    this.syncScheduled = true;
    queueMicrotask(() => {
      this.syncScheduled = false;
      if (!this.destroyed) {
        void this.syncMount();
      }
    });
  }

  private resolveRenderer(): GridDashboardDetailRenderer | null {
    if (this.diRenderer) {
      return this.diRenderer;
    }
    try {
      if (!MJGlobal.Instance.ClassFactory.GetRegistration(BaseGridDashboardDetailDriver, GRID_DASHBOARD_DETAIL_DRIVER_KEY)) {
        return null;
      }
      return MJGlobal.Instance.ClassFactory.CreateInstance<BaseGridDashboardDetailDriver<ViewContainerRef>>(
        BaseGridDashboardDetailDriver,
        GRID_DASHBOARD_DETAIL_DRIVER_KEY,
      ) ?? null;
    } catch {
      return null;
    }
  }

  private computeBoundSig(): string {
    const keyPart = typeof this.boundRecordKey === 'string'
      ? this.boundRecordKey
      : (this.boundRecordKey?.ToCompactURLSegment?.() ?? '');
    const extraPart = this.extraPropertyValues ? JSON.stringify(this.extraPropertyValues) : '';
    let recPart = 'n';
    if (this.boundRecord) {
      try {
        recPart = JSON.stringify(this.boundRecord);
      } catch {
        recPart = 'r';
      }
    }
    return `${keyPart}|${extraPart}|${recPart}`;
  }

  private teardownHandle(): void {
    if (this.activeHandle) {
      try {
        this.activeHandle.Destroy();
      } catch {
        // Non-fatal teardown safeguard
      }
      this.activeHandle = null;
    }
    this.mountedDashboardId = '';
    this.lastBoundSig = '';
  }

  private async syncMount(): Promise<void> {
    if (!this.viewReady || this.destroyed || !this.dashboardHost) return;
    const panel = this.panelConfig;
    const key = this.boundRecordKey;
    const provider = this.provider;

    if (!panel?.dashboardId?.trim() || !key || !provider) {
      this.teardownHandle();
      return;
    }

    const targetDashId = panel.dashboardId.trim().toLowerCase();
    const boundSig = this.computeBoundSig();

    if (this.activeHandle && this.mountedDashboardId === targetDashId) {
      if (boundSig !== this.lastBoundSig) {
        this.lastBoundSig = boundSig;
        this.activeHandle.UpdateBoundRecord(key, this.boundRecord, this.extraPropertyValues ?? undefined);
      }
      return;
    }

    const renderer = this.resolveRenderer();
    if (!renderer) {
      this.teardownHandle();
      this.Loading = false;
      this.ErrorMessage = 'Dashboard detail renderer is not registered in this application.';
      this.cdr.markForCheck();
      return;
    }

    this.teardownHandle();
    const generation = ++this.mountGeneration;
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const handle = await renderer.MountDashboard(this.dashboardHost, {
        DashboardID: panel.dashboardId.trim(),
        BoundEntityName: panel.boundEntityName.trim(),
        BoundRecordKey: key,
        BoundRecord: this.boundRecord,
        ExtraPropertyValues: this.extraPropertyValues ?? undefined,
        Provider: provider,
        ContextUser: provider.CurrentUser,
        VisitedDashboardIds: this.visitedDashboardIds,
        NestingDepth: this.nestingDepth,
        OnOpenEntityRecord: (entityName, recordKey) => {
          if (!this.destroyed) {
            this.OpenEntityRecordRequested.emit({ EntityName: entityName, RecordKey: recordKey });
          }
        },
        OnOpenDashboard: (dashboardId, boundEntityName, recordKey) => {
          if (!this.destroyed) {
            this.OpenDashboardRequested.emit({
              DashboardID: dashboardId,
              BoundEntityName: boundEntityName,
              RecordKey: recordKey,
            });
          }
        },
      });

      if (this.destroyed || generation !== this.mountGeneration) {
        try {
          handle.Destroy();
        } catch {
          // Stale mount cleanup
        }
        return;
      }

      this.activeHandle = handle;
      this.mountedDashboardId = targetDashId;
      this.lastBoundSig = boundSig;
      this.Loading = false;
      this.ErrorMessage = null;
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || generation !== this.mountGeneration) return;
      this.teardownHandle();
      this.Loading = false;
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to render this record dashboard.';
      this.cdr.markForCheck();
    }
  }
}
