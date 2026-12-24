import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, type IMetadataProvider } from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import {
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type DisplayRecord,
  type DrilldownTargetPanelConfig,
  type GridMasterDetailSlotConfig,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import { RegisterClassEx, UUIDsEqual } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import {
  GetViewTypeConfigEntry,
  ResolveViewTypeNameFromKey,
  UpsertViewTypeConfigEntry,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import {
  BuildQueryDatasetSchemaSafe,
  ParseQueryDisplayState,
  QueryViewerComponent,
  ResolveQueryViewTypeIdForPersistence,
  type QueryEntityLinkClickEvent,
} from '@memberjunction/ng-query-viewer';
import { ViewTypeRegistryCore, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { MJQueryFormComponentExtended } from '../../custom/Queries/query-form.component';
import { QUERY_SECTION_KEYS } from './query-form-section-keys';

const QUICK_MODALITIES: ReadonlyArray<{ Key: BuiltInViewTypeName; Label: string; Icon: string }> = [
  { Key: 'Grid', Label: 'Grid', Icon: 'fa-solid fa-table' },
  { Key: 'Chart', Label: 'Chart', Icon: 'fa-solid fa-chart-column' },
  { Key: 'Pivot', Label: 'Pivot', Icon: 'fa-solid fa-table-cells' },
  { Key: 'Map', Label: 'Map', Icon: 'fa-solid fa-map-location-dot' },
  { Key: 'Timeline', Label: 'Timeline', Icon: 'fa-solid fa-timeline' },
  { Key: 'Cards', Label: 'Cards', Icon: 'fa-solid fa-grip' },
  { Key: 'Kanban', Label: 'Kanban', Icon: 'fa-solid fa-table-columns' },
];

const DRILLDOWN_TARGET_MODALITIES: ReadonlySet<string> = new Set([
  'Chart',
  'Pivot',
  'Map',
  'Kanban',
  'Cards',
  'TagCloud',
  'Cluster',
  'Graph',
]);

/**
 * Primary left-nav `BaseFormPanel` contribution for `MJ: Queries` embedding the full live
 * `<mj-query-viewer>` alongside a docked 2-tab `Display & Drill-Downs` property sheet studio.
 *
 * Interactive edits update the live preview immediately. In Edit mode (when `CanSaveDisplay` is
 * true), changes sync onto `Record.ViewTypeID` & `Record.DisplayState`; in View mode, changes stay
 * local until the user explicitly clicks `Save Display` (so viewing never silently dirties the record).
 */
@RegisterClassEx(BaseFormPanel, {
  key: 'queries:preview-studio',
  skipNullKeyWarning: true,
  metadata: {
    entity: 'MJ: Queries',
    slot: 'before-fields',
    sortKey: 260,
    contributionKey: QUERY_SECTION_KEYS.PreviewStudio,
    sectionKey: QUERY_SECTION_KEYS.PreviewStudio,
    inclusion: 'Primary',
    count: false,
    detailEligible: false,
  },
})
@Component({
  standalone: false,
  selector: 'mj-query-preview-studio-panel',
  templateUrl: './query-preview-studio.panel.html',
  styleUrls: ['./query-preview-studio.panel.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueryPreviewStudioPanel extends BaseFormPanel<MJQueryEntityExtended> implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private lastSyncedRecordId: string | null = null;
  private lastSyncedFingerprint: string | null = null;

  @ViewChild('embeddedQueryViewer') public EmbeddedQueryViewer?: QueryViewerComponent;

  public readonly SectionKeys = QUERY_SECTION_KEYS;
  public readonly QuickModalities = QUICK_MODALITIES;

  public ShowStudioInspector = true;
  public StudioTab: 'display' | 'drilldowns' = 'display';
  public ActiveViewType: BuiltInViewTypeName = 'Grid';
  public ActiveDisplayConfig: IDisplayConfiguration | null = null;
  public CachedSchema: IMJDatasetSchema | null = null;
  public CachedSampleRows: readonly DisplayRecord[] = [];
  public CachedLastRunParams: Record<string, unknown> | null = null;
  public HasPendingDisplayEdits = false;
  public IsSavingDisplay = false;

  public get HostForm(): MJQueryFormComponentExtended | null {
    return (this.FormComponent as unknown as MJQueryFormComponentExtended) ?? null;
  }

  public get ProviderToUse(): IMetadataProvider | null {
    return this.FormComponent?.ProviderToUse ?? null;
  }

  public get Query(): MJQueryEntityExtended | null {
    return this.Record ?? null;
  }

  public get ViewTypes(): readonly ViewTypeRowLike[] {
    try {
      return ViewTypeRegistryCore.Instance.ViewTypes ?? [];
    } catch {
      return [];
    }
  }

  public get ActiveViewTypeId(): string | null {
    return ResolveQueryViewTypeIdForPersistence(this.ActiveViewType, this.ViewTypes) || this.ActiveViewType;
  }

  public get IsDrilldownTargetModalityActive(): boolean {
    return DRILLDOWN_TARGET_MODALITIES.has(this.ActiveViewType);
  }

  public get ActiveGridMasterDetailConfig(): GridMasterDetailSlotConfig | null {
    const cfg = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, 'Grid', this.ViewTypes);
    const md = cfg ? cfg['masterDetail'] : undefined;
    return md && typeof md === 'object' && !Array.isArray(md) ? (md as GridMasterDetailSlotConfig) : null;
  }

  public get ActiveModalityDrilldownTarget(): DrilldownTargetPanelConfig | null {
    const cfg = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, this.ActiveViewType, this.ViewTypes);
    const dt = cfg ? cfg['drilldownTarget'] : undefined;
    return dt && typeof dt === 'object' && !Array.isArray(dt) ? (dt as DrilldownTargetPanelConfig) : null;
  }

  public get CanSaveDisplay(): boolean {
    return Boolean(this.Query?.IsSaved && this.HostForm?.CanEditQueryRecord);
  }

  public ngOnInit(): void {
    this.syncFromRecord(true);
    this.HostForm?.StudioStateChanged$
      ?.pipe(takeUntil(this.destroy$))
      .subscribe(() => this.syncFromRecord(false));
    this.HostForm?.RunPreviewRequested$
      ?.pipe(takeUntil(this.destroy$))
      .subscribe(() => this.RunPreview());
    this.HostForm?.OpenDisplayStudioRequested$
      ?.pipe(takeUntil(this.destroy$))
      .subscribe((tab) => {
        this.ShowStudioInspector = true;
        this.StudioTab = tab;
        this.cdr.markForCheck();
      });
  }

  public ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  public ToggleStudioInspector(): void {
    this.ShowStudioInspector = !this.ShowStudioInspector;
    this.cdr.markForCheck();
  }

  public SelectStudioTab(tab: 'display' | 'drilldowns'): void {
    this.StudioTab = tab;
    this.cdr.markForCheck();
  }

  public RunPreview(): void {
    this.EmbeddedQueryViewer?.Refresh();
    this.cdr.markForCheck();
  }

  /** Syncs cached schema and sample rows once query execution finishes (avoids NG0100 getter allocation). */
  public OnViewerQueryComplete(): void {
    this.refreshCachedViewerState();
    this.cdr.markForCheck();
  }

  public OnSelectModality(viewType: BuiltInViewTypeName | string): void {
    const normalized = NormalizeBuiltInViewTypeName(viewType) ?? 'Grid';
    if (normalized === this.ActiveViewType) {
      return;
    }
    this.ActiveViewType = normalized;
    this.EmbeddedQueryViewer?.SwitchViewType(normalized);
    this.handleUserDisplayEdit();
  }

  public OnStudioDisplayConfigChange(config: IDisplayConfiguration): void {
    this.ActiveDisplayConfig = config;
    this.handleUserDisplayEdit();
  }

  public OnStudioMasterDetailChange(slot: GridMasterDetailSlotConfig): void {
    const writeKey = ResolveQueryViewTypeIdForPersistence('Grid', this.ViewTypes) || 'Grid';
    const existing = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, 'Grid', this.ViewTypes) ?? {};
    this.ActiveDisplayConfig = UpsertViewTypeConfigEntry(
      this.ActiveDisplayConfig,
      writeKey,
      { ...existing, masterDetail: slot },
      this.ViewTypes,
    );
    this.handleUserDisplayEdit();
  }

  public OnStudioDrilldownTargetChange(target: DrilldownTargetPanelConfig | null): void {
    const writeKey = ResolveQueryViewTypeIdForPersistence(this.ActiveViewType, this.ViewTypes) || this.ActiveViewType;
    const existing = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, this.ActiveViewType, this.ViewTypes) ?? {};
    this.ActiveDisplayConfig = UpsertViewTypeConfigEntry(
      this.ActiveDisplayConfig,
      writeKey,
      { ...existing, drilldownTarget: target },
      this.ViewTypes,
    );
    this.handleUserDisplayEdit();
  }

  public OnViewerViewTypeIdChange(viewTypeId: string): void {
    const resolved = ResolveViewTypeNameFromKey(viewTypeId, this.ViewTypes);
    const normalized = NormalizeBuiltInViewTypeName(resolved) ?? 'Grid';
    if (normalized !== this.ActiveViewType) {
      this.ActiveViewType = normalized;
      this.cdr.markForCheck();
    }
  }

  public OnViewerDisplayConfigChange(config: IDisplayConfiguration): void {
    this.ActiveDisplayConfig = config;
    this.cdr.markForCheck();
  }

  public async SaveDisplayToQuery(): Promise<void> {
    if (!this.CanSaveDisplay || this.IsSavingDisplay || !this.HostForm) {
      return;
    }
    this.IsSavingDisplay = true;
    this.cdr.markForCheck();
    try {
      const viewTypeId = ResolveQueryViewTypeIdForPersistence(this.ActiveViewType, this.ViewTypes);
      const ok = await this.HostForm.SaveDisplayOnlyToRecord(viewTypeId, this.ActiveDisplayConfig);
      if (ok) {
        this.HasPendingDisplayEdits = false;
        this.captureRecordFingerprint();
      }
    } finally {
      this.IsSavingDisplay = false;
      this.cdr.markForCheck();
    }
  }

  public OnEntityLinkClick(event: QueryEntityLinkClickEvent): void {
    const entity = this.ProviderToUse?.EntityByName(event.entityName);
    if (!entity || !event.recordId) {
      return;
    }
    const pkey = CompositeKey.FromURLSegment(entity, event.recordId);
    this.FormComponent?.OnFormNavigate({
      Kind: 'record',
      EntityName: entity.Name,
      PrimaryKey: pkey,
    });
  }

  /** Resyncs local studio state from `Record` whenever the record identity or persisted display changes. */
  public SyncFromRecord(force = false): void {
    this.syncFromRecord(force);
  }

  private syncFromRecord(force: boolean): void {
    if (!this.Query) {
      return;
    }
    const recordSwitched = !UUIDsEqual(this.lastSyncedRecordId, this.Query.ID);
    // If the user tweaked Display/Drill-Downs in View mode and then entered Edit mode,
    // carry those pending studio edits onto the editable record so Save persists them.
    if (!force && !recordSwitched && this.EditMode && this.HasPendingDisplayEdits && this.CanSaveDisplay) {
      const viewTypeId = ResolveQueryViewTypeIdForPersistence(this.ActiveViewType, this.ViewTypes);
      this.HostForm?.ApplyStudioDisplayChange(viewTypeId, this.ActiveDisplayConfig);
      this.HasPendingDisplayEdits = false;
      this.captureRecordFingerprint();
      this.cdr.markForCheck();
      return;
    }
    const fp = `${this.Query.ID ?? ''}|${this.Query.ViewTypeID ?? ''}|${this.Query.DisplayState ?? ''}`;
    if (!force && !recordSwitched && fp === this.lastSyncedFingerprint) {
      return;
    }
    const resolvedName = ResolveViewTypeNameFromKey(this.Query.ViewTypeID, this.ViewTypes);
    this.ActiveViewType = NormalizeBuiltInViewTypeName(resolvedName) ?? 'Grid';
    this.ActiveDisplayConfig = ParseQueryDisplayState(this.Query.DisplayState);
    this.HasPendingDisplayEdits = false;
    this.lastSyncedRecordId = this.Query.ID ?? null;
    this.lastSyncedFingerprint = fp;
    this.refreshCachedViewerState();
    this.cdr.markForCheck();
  }

  private handleUserDisplayEdit(): void {
    const viewTypeId = ResolveQueryViewTypeIdForPersistence(this.ActiveViewType, this.ViewTypes);
    if (this.EditMode && this.CanSaveDisplay) {
      this.HostForm?.ApplyStudioDisplayChange(viewTypeId, this.ActiveDisplayConfig);
      this.captureRecordFingerprint();
      this.HasPendingDisplayEdits = false;
    } else if (this.CanSaveDisplay) {
      this.HasPendingDisplayEdits = true;
    }
    this.cdr.markForCheck();
  }

  private captureRecordFingerprint(): void {
    this.lastSyncedFingerprint = `${this.Query?.ID ?? ''}|${this.Query?.ViewTypeID ?? ''}|${this.Query?.DisplayState ?? ''}`;
  }

  private refreshCachedViewerState(): void {
    this.CachedSampleRows = this.EmbeddedQueryViewer?.DisplayRows ?? [];
    this.CachedLastRunParams = (this.EmbeddedQueryViewer?.LastRunParameters as Record<string, unknown> | null) ?? null;
    if (this.EmbeddedQueryViewer?.QuerySchema) {
      this.CachedSchema = this.EmbeddedQueryViewer.QuerySchema;
      return;
    }
    this.CachedSchema = this.Query
      ? BuildQueryDatasetSchemaSafe(
          this.Query,
          this.ProviderToUse,
          this.ProviderToUse?.CurrentUser ?? null,
          this.CachedSampleRows,
        )
      : null;
  }
}

/** Tree-shaking anchor so `@RegisterClassEx(BaseFormPanel, ...)` runs at module load. */
export function LoadQueryPreviewStudioPanel(): void {
  /* no-op marker */
}
