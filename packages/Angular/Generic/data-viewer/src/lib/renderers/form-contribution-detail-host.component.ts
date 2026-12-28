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
import type { IMetadataProvider } from '@memberjunction/core';
import {
  ValidateFormContributionPanelConfig,
  type DisplayRecord,
  type GridDetailFormContributionPanelConfig,
} from '@memberjunction/display-core';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailContributionMountHandle,
  type FormDetailNavigationEvent,
} from '@memberjunction/viewing-core';

/**
 * Standalone L2A detail host that mounts any registered Form Contribution
 * (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) inside a Grid
 * master-detail row via `BaseFormDetailContributionDriver` (`ClassFactory`),
 * maintaining zero circular dependencies on `@memberjunction/ng-base-forms`.
 */
@Component({
  standalone: true,
  selector: 'mj-form-contribution-detail-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-detail-contribution-host" [attr.data-contribution-panel]="PanelConfig?.id ?? ''">
      @if (Loading) {
        <div class="mj-detail-skeleton" role="status" aria-busy="true" data-testid="detail-contribution-loading">
          <div class="mj-detail-skeleton-line"></div>
          <div class="mj-detail-skeleton-line is-short"></div>
        </div>
      }
      @if (ErrorMessage) {
        <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-contribution-error">
          <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
          <span>{{ ErrorMessage }}</span>
        </div>
      }
      <ng-container #contributionHost></ng-container>
    </div>
  `,
  styles: [`:host { display: block; width: 100%; min-width: 0; }`],
})
export class FormContributionDetailHostComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('contributionHost', { read: ViewContainerRef, static: true })
  private contributionHost?: ViewContainerRef;

  private provider: IMetadataProvider | null = null;
  private entityName = '';
  private rowKey = '';
  private record: DisplayRecord = {};
  private panelConfig: GridDetailFormContributionPanelConfig | null = null;

  private viewReady = false;
  private destroyed = false;
  private mountGeneration = 0;
  private updateGeneration = 0;
  private activeMountToken: object | null = null;
  private syncScheduled = false;
  private mountedTargetKey = '';
  private lastAppliedRecordKey = '';
  private activeHandle: FormDetailContributionMountHandle | null = null;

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
  public set EntityName(value: string | null | undefined) {
    this.entityName = (value ?? '').trim();
    this.scheduleSync();
  }
  public get EntityName(): string {
    return this.entityName;
  }

  @Input()
  public set RowKey(value: string | null | undefined) {
    this.rowKey = (value ?? '').trim();
    this.scheduleSync();
  }
  public get RowKey(): string {
    return this.rowKey;
  }

  @Input()
  public set Record(value: DisplayRecord | null | undefined) {
    this.record = value ? { ...value } : {};
    this.scheduleSync();
  }
  public get Record(): DisplayRecord {
    return this.record;
  }

  @Input()
  public set PanelConfig(value: GridDetailFormContributionPanelConfig | null | undefined) {
    this.panelConfig = value ?? null;
    this.scheduleSync();
  }
  public get PanelConfig(): GridDetailFormContributionPanelConfig | null {
    return this.panelConfig;
  }

  @Output() public readonly NavigationRequested = new EventEmitter<FormDetailNavigationEvent>();
  @Output() public readonly RowCountChanged = new EventEmitter<number>();

  public ngAfterViewInit(): void {
    this.viewReady = true;
    this.scheduleSync();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.mountGeneration++;
    this.updateGeneration++;
    this.teardownHandle();
  }

  private scheduleSync(): void {
    if (!this.viewReady || this.destroyed || this.syncScheduled) {
      return;
    }
    this.syncScheduled = true;
    queueMicrotask(() => {
      this.syncScheduled = false;
      if (!this.destroyed && this.viewReady) {
        void this.syncMount();
      }
    });
  }

  private computeTargetKey(): string {
    const p = this.panelConfig;
    if (!p) {
      return '';
    }
    return JSON.stringify({
      e: this.entityName,
      id: p.id,
      ck: p.contributionKey ?? '',
      rk: p.registrationKey ?? '',
      rid: p.rowId ?? '',
      src: p.source ?? '',
      chrome: Boolean(p.showChrome),
    });
  }

  private teardownHandle(): void {
    if (this.activeHandle) {
      try {
        this.activeHandle.Destroy();
      } catch {
        // Best-effort cleanup so a misbehaving third-party panel never blocks row collapse
      }
      this.activeHandle = null;
    }
    this.activeMountToken = null;
    this.mountedTargetKey = '';
    this.lastAppliedRecordKey = '';
    this.contributionHost?.clear();
  }

  private resolveDriver(): BaseFormDetailContributionDriver<ViewContainerRef> | null {
    try {
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<
        BaseFormDetailContributionDriver<ViewContainerRef>
      >(BaseFormDetailContributionDriver, FORM_DETAIL_CONTRIBUTION_DRIVER_KEY);
      return driver ?? null;
    } catch {
      return null;
    }
  }

  private async syncMount(): Promise<void> {
    if (!this.viewReady || this.destroyed || !this.contributionHost) {
      return;
    }

    const panel = this.panelConfig;
    if (!panel) {
      this.teardownHandle();
      this.ErrorMessage = 'Missing form contribution panel configuration.';
      this.Loading = false;
      this.cdr.markForCheck();
      return;
    }

    const validation = ValidateFormContributionPanelConfig(panel);
    if (!validation.Valid) {
      this.teardownHandle();
      this.ErrorMessage = validation.Errors.join(' ');
      this.Loading = false;
      this.cdr.markForCheck();
      return;
    }

    if (!this.provider || !this.entityName) {
      this.teardownHandle();
      this.ErrorMessage = 'Entity metadata or provider is unavailable for this form panel.';
      this.Loading = false;
      this.cdr.markForCheck();
      return;
    }

    const targetKey = this.computeTargetKey();
    const recordSig = JSON.stringify({ rk: this.rowKey, r: this.record });
    if (this.activeHandle && targetKey === this.mountedTargetKey) {
      if (recordSig === this.lastAppliedRecordKey) {
        this.updateGeneration++;
        return;
      }
      const updGen = ++this.updateGeneration;
      const tokenAtStart = this.activeMountToken;
      try {
        await this.activeHandle.UpdateRecord(this.record, this.rowKey);
        if (!this.destroyed && updGen === this.updateGeneration && tokenAtStart === this.activeMountToken) {
          this.lastAppliedRecordKey = recordSig;
        }
        if (!this.destroyed && updGen === this.updateGeneration && tokenAtStart === this.activeMountToken && this.ErrorMessage) {
          this.ErrorMessage = null;
          this.cdr.markForCheck();
        }
      } catch (err) {
        if (this.destroyed || updGen !== this.updateGeneration || tokenAtStart !== this.activeMountToken) {
          return;
        }
        this.ErrorMessage = err instanceof Error ? err.message : 'Failed to refresh form panel for this record.';
        this.cdr.markForCheck();
      }
      return;
    }

    const driver = this.resolveDriver();
    if (!driver) {
      this.teardownHandle();
      this.ErrorMessage = 'Form contribution host driver is not registered in this application.';
      this.Loading = false;
      this.cdr.markForCheck();
      return;
    }

    this.teardownHandle();
    const generation = ++this.mountGeneration;
    const mountToken = {};
    this.activeMountToken = mountToken;
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const handle = await driver.MountContribution(this.contributionHost, {
        EntityName: this.entityName,
        RowKey: this.rowKey,
        RawRecord: this.record,
        Provider: this.provider,
        ContextUser: this.provider.CurrentUser,
        PanelConfig: panel,
        OnNavigate: (evt) => {
          if (!this.destroyed && mountToken === this.activeMountToken) {
            this.NavigationRequested.emit(evt);
          }
        },
        OnRowCountChange: (count) => {
          if (!this.destroyed && mountToken === this.activeMountToken) {
            this.RowCountChanged.emit(count);
          }
        },
      });

      if (this.destroyed || generation !== this.mountGeneration || mountToken !== this.activeMountToken) {
        try {
          handle.Destroy();
        } catch {
          // Stale mount cleanup
        }
        return;
      }

      this.activeHandle = handle;
      this.mountedTargetKey = targetKey;
      this.lastAppliedRecordKey = recordSig;
      this.Loading = false;
      this.ErrorMessage = null;
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || generation !== this.mountGeneration) {
        return;
      }
      this.teardownHandle();
      this.Loading = false;
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to render this form panel.';
      this.cdr.markForCheck();
    }
  }
}
