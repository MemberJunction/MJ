import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ComponentRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  ViewContainerRef,
  inject,
  type Type,
} from '@angular/core';
import { RunView, type IMetadataProvider, type PlatformSQL } from '@memberjunction/core';
import {
  BuildNextAncestorKeys,
  CanExpandFurther,
  ClampMasterDetailMaxDepth,
  DEFAULT_DETAIL_PANEL_MAX_ROWS,
  MAX_DETAIL_PANEL_ROWS,
  FieldFormatterEngine,
  ResolveEffectiveDetailLayout,
  SelectRecordOverviewFields,
  TryBuildChildFilterClause,
  WouldCreateCycle,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridDetailPanelConfig,
  type GridDetailRecordOverviewPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailSelfHierarchyPanelConfig,
  type GridMasterDetailSlotConfig,
  type IDataFieldSchema,
  type IDatasetSchema,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntitySchemaAdapter, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import { MJ_DATA_VIEWER_COMPONENT_TOKEN } from '../contracts/data-viewer-nesting.token';
import {
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
} from '../contracts/data-viewer.events';
import { ResolvePrimaryKeyField, ResolveRelatedRecordTarget } from '../helpers';


/** Reason a nested query panel could not execute or render. */
export type DetailPanelBlockedReason =
  | 'cycle'
  | 'max-depth'
  | 'missing-key'
  | 'invalid-config'
  | 'viewer-unavailable';

/** Runtime load state for a single `related-view` or `self-hierarchy` detail panel. */
export interface DetailPanelRuntimeState {
  Loading: boolean;
  Loaded: boolean;
  Error: string | null;
  Rows: DisplayRecord[];
  Schema: IMJDatasetSchema | IDatasetSchema | null;
  BlockedReason: DetailPanelBlockedReason | null;
  BlockedMessage: string | null;
  DisplayConfig: IDisplayConfiguration | null;
}

/** Curated overview field row rendered by a `record-overview` panel. */
export interface OverviewFieldDisplayItem {
  Field: IDataFieldSchema;
  Label: string;
  FormattedValue: string;
  IsStatus: boolean;
  RelatedEntityName: string | null;
  RelatedRecordKey: string | null;
  IsPolymorphic: boolean;
}

/** Event emitted when the user clicks "Open Full Record" inside a detail overview panel. */
export interface DetailOpenRecordEvent {
  Record: DisplayRecord;
  RowKey: string;
  EntityName: string | null;
}

interface NestedViewerInstanceLike {
  AfterRowOpen?: EventEmitter<DataViewerRowEventArgs>;
  BeforeRelatedRecordOpen?: EventEmitter<DataViewerRelatedRecordEventArgs>;
}

/**
 * Lightweight host mounting a recursive `<mj-data-viewer>` instance via
 * {@link MJ_DATA_VIEWER_COMPONENT_TOKEN} so nested master-detail panels support every
 * modality (`Grid`, `Cards`, `Timeline`, `Kanban`, `Chart`, `Pivot`) with zero circular imports.
 */
@Component({
  standalone: true,
  selector: 'mj-nested-data-viewer-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-container #nestedHost></ng-container>`,
  styles: [`:host { display: block; width: 100%; min-width: 0; }`],
})
export class NestedDataViewerHostComponent implements AfterViewInit, OnDestroy {
  private readonly viewerType: Type<unknown> | null = inject(MJ_DATA_VIEWER_COMPONENT_TOKEN, { optional: true });

  @ViewChild('nestedHost', { read: ViewContainerRef, static: true })
  private nestedHost?: ViewContainerRef;

  private viewerRef: ComponentRef<unknown> | null = null;
  private readonly unsubscribes: Array<() => void> = [];
  private viewReady = false;

  private provider: IMetadataProvider | null = null;
  private schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private data: DisplayRecord[] = [];
  private activeViewType = 'Grid';
  private displayConfig: IDisplayConfiguration | null = null;
  private nestingDepth = 1;
  private ancestorKeys: readonly string[] = [];
  private readOnly = false;
  private ariaLabel = 'Nested detail view';

  @Input()
  public set Provider(value: IMetadataProvider | null) {
    this.provider = value ?? null;
    this.syncInputs();
  }
  public get Provider(): IMetadataProvider | null {
    return this.provider;
  }

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null) {
    this.schema = value ?? null;
    this.syncInputs();
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set Data(value: DisplayRecord[]) {
    this.data = value ? [...value] : [];
    this.syncInputs();
  }
  public get Data(): DisplayRecord[] {
    return this.data;
  }

  @Input()
  public set ActiveViewType(value: string) {
    this.activeViewType = value || 'Grid';
    this.syncInputs();
  }
  public get ActiveViewType(): string {
    return this.activeViewType;
  }

  @Input()
  public set DisplayConfiguration(value: IDisplayConfiguration | null) {
    this.displayConfig = value ?? null;
    this.syncInputs();
  }
  public get DisplayConfiguration(): IDisplayConfiguration | null {
    return this.displayConfig;
  }

  @Input()
  public set NestingDepth(value: number) {
    this.nestingDepth = value;
    this.syncInputs();
  }
  public get NestingDepth(): number {
    return this.nestingDepth;
  }

  @Input()
  public set AncestorKeys(value: readonly string[]) {
    this.ancestorKeys = value ? [...value] : [];
    this.syncInputs();
  }
  public get AncestorKeys(): readonly string[] {
    return this.ancestorKeys;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    this.readOnly = Boolean(value);
    this.syncInputs();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
  }

  @Input()
  public set AriaLabel(value: string) {
    this.ariaLabel = value || 'Nested detail view';
    this.syncInputs();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Output() public readonly NestedRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly NestedRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();

  public ngAfterViewInit(): void {
    this.viewReady = true;
    this.mountViewer();
  }

  public ngOnDestroy(): void {
    for (const unsub of this.unsubscribes) {
      unsub();
    }
    this.unsubscribes.length = 0;
    if (this.viewerRef) {
      this.viewerRef.destroy();
      this.viewerRef = null;
    }
  }

  private mountViewer(): void {
    if (!this.viewReady || !this.nestedHost || !this.viewerType || this.viewerRef) {
      return;
    }
    const ref = this.nestedHost.createComponent(this.viewerType);
    this.viewerRef = ref;
    const inst = ref.instance as NestedViewerInstanceLike;
    if (inst.AfterRowOpen) {
      const s = inst.AfterRowOpen.subscribe((e) => this.NestedRowOpen.emit(e));
      this.unsubscribes.push(() => s.unsubscribe());
    }
    if (inst.BeforeRelatedRecordOpen) {
      const s = inst.BeforeRelatedRecordOpen.subscribe((e) => this.NestedRelatedRecordOpen.emit(e));
      this.unsubscribes.push(() => s.unsubscribe());
    }
    this.syncInputs();
  }

  private syncInputs(): void {
    if (!this.viewerRef) {
      return;
    }
    this.viewerRef.setInput('Provider', this.provider);
    this.viewerRef.setInput('Schema', this.schema);
    this.viewerRef.setInput('Data', this.data);
    this.viewerRef.setInput('ActiveViewType', this.activeViewType);
    this.viewerRef.setInput('DisplayConfiguration', this.displayConfig);
    this.viewerRef.setInput('NestingDepth', this.nestingDepth);
    this.viewerRef.setInput('AncestorKeys', this.ancestorKeys);
    this.viewerRef.setInput('ReadOnly', this.readOnly);
    this.viewerRef.setInput('ShowToolbar', false);
    this.viewerRef.setInput('ShowViewSwitcher', false);
    this.viewerRef.setInput('ShowSearchBar', false);
    this.viewerRef.setInput('AriaLabel', this.ariaLabel);
    this.viewerRef.changeDetectorRef.markForCheck();
  }
}

/**
 * Declarative L2A Row Detail Composer mounted inside `<mj-grid-data-renderer>`'s
 * `#rowDetailSlot` whenever `Config.masterDetail?.enabled` is active.
 *
 * Composes `record-overview`, `related-view`, `self-hierarchy`, and `custom-slot` panels
 * in either `Stacked` or `Tabbed` layout with coalesced multi-provider `RunView`
 * (`PlatformSQL` cross-dialect filters), FLS projection, entity-scoped UUID cycle protection,
 * and arbitrary recursive nesting depth.
 */
@Component({
  standalone: true,
  selector: 'mj-grid-row-detail-composer',
  imports: [NestedDataViewerHostComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-detail-composer" [attr.data-layout]="EffectiveLayout" [attr.data-depth]="NestingDepth + 1">
      @if (EffectiveLayout === 'tabbed' && ResolvedPanels.length > 1) {
        <div class="mj-detail-tabs" role="tablist" aria-label="Row detail panels">
          @for (panel of ResolvedPanels; track panel.id) {
            <button
              type="button"
              role="tab"
              class="mj-detail-tab"
              [class.active]="ActiveTabId === panel.id"
              [attr.aria-selected]="ActiveTabId === panel.id"
              [attr.data-panel-tab]="panel.id"
              (click)="SelectTab(panel.id)">
              <span>{{ GetPanelTitle(panel) }}</span>
              @if (GetPanelCount(panel.id) !== null) {
                <span class="mj-detail-tab-count">{{ GetPanelCount(panel.id) }}</span>
              }
            </button>
          }
        </div>
      }

      @for (panel of VisiblePanels; track panel.id) {
        <section class="mj-detail-panel-card" [attr.data-panel-type]="panel.type" [attr.data-panel-id]="panel.id">
          <div class="mj-detail-panel-header">
            <div class="mj-detail-panel-title-wrap">
              <h4 class="mj-detail-panel-title">{{ GetPanelTitle(panel) }}</h4>
              @if (panel.type === 'related-view') {
                <span class="mj-detail-panel-meta">{{ panel.relatedEntityName }} · {{ panel.viewType ?? 'Grid' }}</span>
              } @else if (panel.type === 'self-hierarchy') {
                <span class="mj-detail-panel-meta">Children via {{ panel.parentKeyField }}</span>
              }
            </div>
            @if (panel.type === 'record-overview' && panel.showOpenRecordButton !== false) {
              <button
                type="button"
                class="mj-detail-open-btn"
                data-testid="detail-open-record-btn"
                (click)="OnOpenFullRecord()">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Full Record</span>
              </button>
            }
          </div>

          @if (panel.type === 'record-overview') {
            <div
              class="mj-detail-overview-grid"
              [class.cols-2]="panel.columns === 2"
              [class.cols-4]="panel.columns === 4"
              [class.mode-form-section]="panel.mode === 'form-section'">
              @for (item of GetCachedOverviewItems(panel.id); track item.Field.Name) {
                <div class="mj-detail-field-item">
                  <span class="mj-detail-field-label">{{ item.Label }}</span>
                  @if (item.RelatedEntityName && item.RelatedRecordKey) {
                    <button
                      type="button"
                      class="mj-detail-fk-link"
                      (click)="OnOpenFkField(item)">
                      <span>{{ item.FormattedValue }}</span>
                      <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                    </button>
                  } @else if (item.IsStatus) {
                    <span class="mj-detail-status-pill">{{ item.FormattedValue }}</span>
                  } @else {
                    <span class="mj-detail-field-value">{{ item.FormattedValue }}</span>
                  }
                </div>
              }
            </div>
          } @else if (panel.type === 'related-view' || panel.type === 'self-hierarchy') {
            @if (GetPanelState(panel.id); as state) {
              @if (state.BlockedReason === 'cycle') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-cycle-guard">
                  <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                  <span>Circular hierarchy reference detected for this record; further nesting stopped.</span>
                </div>
              } @else if (state.BlockedReason === 'max-depth') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-depth-guard">
                  <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                  <span>Maximum nesting depth reached ({{ EffectiveMaxDepth }}).</span>
                </div>
              } @else if (state.BlockedReason === 'invalid-config') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-invalid-config">
                  <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                  <span>{{ state.BlockedMessage || 'Invalid detail panel configuration.' }}</span>
                </div>
              } @else if (state.BlockedReason === 'viewer-unavailable') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-viewer-unavailable">
                  <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                  <span>Nested viewer is unavailable in this standalone host context.</span>
                </div>
              } @else if (state.BlockedReason === 'missing-key') {
                <div class="mj-detail-state-box" role="status">
                  <span>No parent key value available on this row to query related records.</span>
                </div>
              } @else if (state.Loading) {
                <div class="mj-detail-state-box" role="status" aria-busy="true">
                  <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                  <span>Loading {{ GetPanelTitle(panel) }}...</span>
                </div>
              } @else if (state.Error) {
                <div class="mj-detail-state-box is-error" role="alert">
                  <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                  <span>{{ state.Error }}</span>
                </div>
              } @else if (state.Rows.length === 0) {
                @if (ShouldShowEmptyState(panel)) {
                  <div class="mj-detail-state-box" role="status" data-testid="detail-empty-state">
                    <i class="fa-regular fa-folder-open" aria-hidden="true"></i>
                    <span>No matching child records.</span>
                  </div>
                }
              } @else {
                <div class="mj-detail-nested-host">
                  <mj-nested-data-viewer-host
                    [Provider]="Provider"
                    [Schema]="state.Schema"
                    [Data]="state.Rows"
                    [ActiveViewType]="panel.type === 'related-view' ? (panel.viewType ?? 'Grid') : 'Grid'"
                    [DisplayConfiguration]="state.DisplayConfig"
                    [NestingDepth]="NestingDepth + 1"
                    [AncestorKeys]="NextAncestorKeys"
                    [ReadOnly]="ReadOnly"
                    [AriaLabel]="GetPanelTitle(panel)"
                    (NestedRowOpen)="OnNestedRowOpen(panel, $event)"
                    (NestedRelatedRecordOpen)="RelatedRecordOpenRequested.emit($event)">
                  </mj-nested-data-viewer-host>
                </div>
              }
            }
          } @else {
            <div class="mj-detail-state-box">
              <span>Custom detail slot ({{ panel.title ?? panel.id }}).</span>
            </div>
          }
        </section>
      }
    </div>
  `,
})
export class GridRowDetailComposerComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly nestedViewerType: Type<unknown> | null = inject(MJ_DATA_VIEWER_COMPONENT_TOKEN, { optional: true });

  private record: DisplayRecord = {};
  private rowKey = '';
  private schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private masterDetail: GridMasterDetailSlotConfig = { enabled: true };
  private nestingDepth = 0;
  private ancestorKeys: readonly string[] = [];
  private readOnly = false;
  private initialized = false;
  private destroyed = false;
  private loadGeneration = 0;
  private lastLoadSignature = '';
  private rebuildScheduled = false;

  public ActiveTabId = '';
  public ResolvedPanels: GridDetailPanelConfig[] = [];
  public EffectiveLayout: 'stacked' | 'tabbed' = 'stacked';
  public EffectiveMaxDepth = ClampMasterDetailMaxDepth(undefined);
  public NextAncestorKeys: string[] = [];

  private readonly panelStates = new Map<string, DetailPanelRuntimeState>();
  private readonly overviewItemsByPanelId = new Map<string, OverviewFieldDisplayItem[]>();

  @Input()
  public set Record(value: DisplayRecord | null | undefined) {
    this.record = value ? { ...value } : {};
    this.scheduleRebuild();
  }
  public get Record(): DisplayRecord {
    return this.record;
  }

  @Input()
  public set RowKey(value: string) {
    this.rowKey = value || '';
    this.scheduleRebuild();
  }
  public get RowKey(): string {
    return this.rowKey;
  }

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null) {
    this.schema = value ?? null;
    this.scheduleRebuild();
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set MasterDetail(value: GridMasterDetailSlotConfig | null | undefined) {
    this.masterDetail = value ?? { enabled: true };
    this.scheduleRebuild();
  }
  public get MasterDetail(): GridMasterDetailSlotConfig {
    return this.masterDetail;
  }

  @Input()
  public set NestingDepth(value: number) {
    this.nestingDepth = Math.max(0, Math.floor(Number(value) || 0));
    this.cdr.markForCheck();
  }
  public get NestingDepth(): number {
    return this.nestingDepth;
  }

  @Input()
  public set AncestorKeys(value: readonly string[] | null | undefined) {
    this.ancestorKeys = value ? [...value] : [];
    this.scheduleRebuild();
  }
  public get AncestorKeys(): readonly string[] {
    return this.ancestorKeys;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    this.readOnly = Boolean(value);
    this.cdr.markForCheck();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
  }

  @Output() public readonly OpenRecordRequested = new EventEmitter<DetailOpenRecordEvent>();
  @Output() public readonly RelatedRecordOpenRequested = new EventEmitter<DataViewerRelatedRecordEventArgs>();

  public get VisiblePanels(): readonly GridDetailPanelConfig[] {
    if (this.EffectiveLayout === 'tabbed' && this.ResolvedPanels.length > 1) {
      const selected = this.ResolvedPanels.find((p) => p.id === this.ActiveTabId) ?? this.ResolvedPanels[0];
      return selected ? [selected] : [];
    }
    return this.ResolvedPanels;
  }

  public ngOnInit(): void {
    this.initialized = true;
    this.rebuildAndLoad();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.loadGeneration++;
  }

  public SelectTab(panelId: string): void {
    this.ActiveTabId = panelId;
    const panel = this.ResolvedPanels.find((p) => p.id === panelId);
    if (panel && (panel.type === 'related-view' || panel.type === 'self-hierarchy')) {
      const state = this.panelStates.get(panel.id);
      if (!state?.Loaded && !state?.Loading && !state?.BlockedReason) {
        void this.loadQueryPanel(panel, this.loadGeneration);
      }
    }
    this.cdr.markForCheck();
  }

  public GetPanelTitle(panel: GridDetailPanelConfig): string {
    if (panel.title && panel.title.trim().length > 0) {
      return panel.title;
    }
    switch (panel.type) {
      case 'record-overview':
        return 'Record Overview';
      case 'related-view':
        return panel.relatedEntityName;
      case 'self-hierarchy':
        return `Child ${this.schema?.DisplayName ?? this.schema?.Name ?? 'Records'}`;
      case 'custom-slot':
        return 'Details';
    }
  }

  public GetPanelCount(panelId: string): number | null {
    const state = this.panelStates.get(panelId);
    if (!state || !state.Loaded || state.Loading || state.Error || state.BlockedReason) {
      return null;
    }
    return state.Rows.length;
  }

  public GetPanelState(panelId: string): DetailPanelRuntimeState | null {
    return this.panelStates.get(panelId) ?? null;
  }

  public GetCachedOverviewItems(panelId: string): readonly OverviewFieldDisplayItem[] {
    return this.overviewItemsByPanelId.get(panelId) ?? [];
  }

  public ShouldShowEmptyState(panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig): boolean {
    return panel.type === 'self-hierarchy' ? panel.showEmptyChildrenState !== false : true;
  }

  public OnOpenFullRecord(): void {
    this.OpenRecordRequested.emit({
      Record: this.record,
      RowKey: this.rowKey,
      EntityName: this.schema?.Name ?? null,
    });
  }

  public OnOpenFkField(item: OverviewFieldDisplayItem): void {
    if (!item.RelatedEntityName || !item.RelatedRecordKey) {
      return;
    }
    this.RelatedRecordOpenRequested.emit(
      new DataViewerRelatedRecordEventArgs(
        this,
        item.RelatedEntityName,
        item.RelatedRecordKey,
        item.Field.Name,
        item.IsPolymorphic,
      ),
    );
  }

  public OnNestedRowOpen(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
    event: DataViewerRowEventArgs,
  ): void {
    const state = this.panelStates.get(panel.id);
    const childPkField = ResolvePrimaryKeyField(state?.Schema ?? this.schema);
    const rawChildPk = event.Row?.[childPkField];
    const resolvedKey =
      rawChildPk !== null && rawChildPk !== undefined && String(rawChildPk).length > 0
        ? String(rawChildPk)
        : event.RowKey;

    if (panel.type === 'related-view') {
      this.RelatedRecordOpenRequested.emit(
        new DataViewerRelatedRecordEventArgs(
          this,
          panel.relatedEntityName,
          resolvedKey,
          childPkField,
          false,
        ),
      );
      return;
    }
    this.OpenRecordRequested.emit({
      Record: event.Row,
      RowKey: resolvedKey,
      EntityName: this.schema?.Name ?? null,
    });
  }

  /** Coalesces synchronous setter batches into a single rebuild/query pass per microtask. */
  private scheduleRebuild(): void {
    if (!this.initialized || this.destroyed) {
      return;
    }
    if (this.rebuildScheduled) {
      return;
    }
    this.rebuildScheduled = true;
    queueMicrotask(() => {
      this.rebuildScheduled = false;
      if (!this.destroyed) {
        this.rebuildAndLoad();
      }
    });
  }

  private computeLoadSignature(panels: readonly GridDetailPanelConfig[]): string {
    const parentEntity = this.schema?.Name ?? '';
    const defaultPk = ResolvePrimaryKeyField(this.schema);
    const panelKey = JSON.stringify(
      panels.map((p) =>
        p.type === 'related-view'
          ? {
              id: p.id,
              t: p.type,
              e: p.relatedEntityName,
              fk: p.foreignKeyField,
              pk: p.parentKeyField,
              pkVal: this.readField(p.parentKeyField || defaultPk),
              vt: p.viewType,
              max: p.maxRows,
            }
          : p.type === 'self-hierarchy'
            ? {
                id: p.id,
                t: p.type,
                fk: p.parentKeyField,
                pk: p.keyField,
                pkVal: this.readField(p.keyField || defaultPk),
                max: p.maxRows,
              }
            : { id: p.id, t: p.type },
      ),
    );
    return `${parentEntity}|${this.rowKey}|${this.EffectiveMaxDepth}|${this.ancestorKeys.join(',')}|${panelKey}`;
  }

  private rebuildAndLoad(): void {
    const panels = this.resolvePanels();
    this.ResolvedPanels = panels;
    this.EffectiveLayout = ResolveEffectiveDetailLayout(this.masterDetail);
    this.EffectiveMaxDepth = ClampMasterDetailMaxDepth(this.masterDetail.maxDepth);
    this.NextAncestorKeys = BuildNextAncestorKeys(this.ancestorKeys, this.rowKey, this.schema?.Name);

    // Refresh cached overview items cleanly without wiping loaded child query panels
    this.overviewItemsByPanelId.clear();
    for (const panel of panels) {
      if (panel.type === 'record-overview') {
        this.overviewItemsByPanelId.set(panel.id, this.computeOverviewItems(panel));
      }
    }

    if (!panels.some((p) => p.id === this.ActiveTabId)) {
      this.ActiveTabId = panels[0]?.id ?? '';
    }

    const nextSig = this.computeLoadSignature(panels);
    if (nextSig === this.lastLoadSignature && this.panelStates.size > 0) {
      this.cdr.markForCheck();
      return;
    }
    this.lastLoadSignature = nextSig;

    this.panelStates.clear();
    const generation = ++this.loadGeneration;

    for (const panel of panels) {
      if (panel.type === 'related-view' || panel.type === 'self-hierarchy') {
        const shouldLoadNow = this.EffectiveLayout === 'stacked' || panel.id === this.ActiveTabId;
        this.initializeQueryPanelState(panel);
        if (shouldLoadNow) {
          void this.loadQueryPanel(panel, generation);
        }
      }
    }
    this.cdr.markForCheck();
  }

  private computeOverviewItems(panel: GridDetailRecordOverviewPanelConfig): OverviewFieldDisplayItem[] {
    const fields = SelectRecordOverviewFields(this.schema, this.record, panel.fields);

    return fields.map((field) => {
      const displayField = field.DisplayValueField;
      const rawValue = this.readField(field.Name);
      const displayValue = displayField ? (this.readField(displayField) ?? rawValue) : rawValue;
      const formatted = FieldFormatterEngine.FormatDisplayValue(displayValue, field, { EmptyPlaceholder: '—' });
      const fkTarget = ResolveRelatedRecordTarget(this.record, field.Name, this.schema, this.ProviderToUse);
      const isStatus =
        field.SemanticRole === 'status' ||
        field.Name.toLowerCase() === 'status' ||
        field.Name.toLowerCase() === 'state';

      return {
        Field: field,
        Label: field.DisplayName || field.Name,
        FormattedValue: formatted || '—',
        IsStatus: isStatus && formatted.length > 0 && formatted !== '—',
        RelatedEntityName: fkTarget?.TargetEntityName ?? null,
        RelatedRecordKey: fkTarget?.RecordKey ?? null,
        IsPolymorphic: fkTarget?.IsPolymorphic ?? false,
      };
    });
  }

  private resolvePanels(): GridDetailPanelConfig[] {
    if (Array.isArray(this.masterDetail.panels) && this.masterDetail.panels.length > 0) {
      return [...this.masterDetail.panels];
    }
    return [
      {
        id: 'default-overview',
        type: 'record-overview',
        title: 'Record Overview',
        columns: 3,
        showOpenRecordButton: true,
        mode: 'summary',
      },
    ];
  }

  private initializeQueryPanelState(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  ): void {
    const guard = this.evaluateGuard(panel);
    this.panelStates.set(panel.id, {
      Loading: false,
      Loaded: false,
      Error: null,
      Rows: [],
      Schema: null,
      BlockedReason: guard?.Reason ?? null,
      BlockedMessage: guard?.Message ?? null,
      DisplayConfig: null,
    });
  }

  private evaluateGuard(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  ): { Reason: DetailPanelBlockedReason; Message: string | null } | null {
    const entityName = this.schema?.Name ?? null;
    if (WouldCreateCycle(this.ancestorKeys, this.rowKey, entityName)) {
      return { Reason: 'cycle', Message: null };
    }
    if (!CanExpandFurther(this.ancestorKeys, this.rowKey, this.masterDetail.maxDepth, entityName)) {
      return { Reason: 'max-depth', Message: null };
    }
    if (!this.nestedViewerType) {
      return { Reason: 'viewer-unavailable', Message: null };
    }
    const defaultPk = ResolvePrimaryKeyField(this.schema);
    const filterResult = TryBuildChildFilterClause(panel, this.record, 'ansi', defaultPk);
    if (!filterResult.Ok) {
      return { Reason: filterResult.Reason, Message: filterResult.Error };
    }
    return null;
  }

  private buildCrossPlatformFilter(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  ): { Ok: true; Filter: PlatformSQL } | { Ok: false; Reason: 'missing-key' | 'invalid-config'; Error: string } {
    const defaultPk = ResolvePrimaryKeyField(this.schema);
    const sqlServer = TryBuildChildFilterClause(panel, this.record, 'sqlserver', defaultPk);
    if (!sqlServer.Ok) {
      return sqlServer;
    }
    const postgresql = TryBuildChildFilterClause(panel, this.record, 'postgresql', defaultPk);
    if (!postgresql.Ok) {
      return postgresql;
    }
    return {
      Ok: true,
      Filter: {
        default: sqlServer.Clause,
        sqlserver: sqlServer.Clause,
        postgresql: postgresql.Clause,
      },
    };
  }

  private async loadQueryPanel(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
    generation: number,
  ): Promise<void> {
    const state = this.panelStates.get(panel.id);
    if (!state || state.BlockedReason) {
      return;
    }

    const provider = this.ProviderToUse;
    const entityName = panel.type === 'related-view' ? panel.relatedEntityName : (this.schema?.Name ?? '');
    if (!provider || !entityName) {
      state.Error = 'Unable to resolve entity metadata for nested detail view.';
      state.Loaded = true;
      this.cdr.markForCheck();
      return;
    }

    const filterBuild = this.buildCrossPlatformFilter(panel);
    if (!filterBuild.Ok) {
      state.BlockedReason = filterBuild.Reason;
      state.BlockedMessage = filterBuild.Error;
      this.cdr.markForCheck();
      return;
    }

    state.Loading = true;
    state.Error = null;
    this.cdr.markForCheck();

    try {
      const entityInfo = provider.EntityByName(entityName);
      const childSchema: IMJDatasetSchema | IDatasetSchema | null =
        panel.type === 'self-hierarchy'
          ? this.schema
          : entityInfo
            ? EntitySchemaAdapter.FromEntity(entityInfo, { User: provider.CurrentUser })
            : null;

      const rv = RunView.FromMetadataProvider(provider);
      const result = await rv.RunView<DisplayRecord>({
        EntityName: entityName,
        ExtraFilter: filterBuild.Filter,
        MaxRows: Math.min(Math.max(1, Math.floor(panel.maxRows ?? DEFAULT_DETAIL_PANEL_MAX_ROWS)), MAX_DETAIL_PANEL_ROWS),
        ResultType: 'simple',
      });

      if (this.destroyed || generation !== this.loadGeneration) {
        return;
      }

      if (!result.Success) {
        state.Error = result.ErrorMessage || `Failed to load ${entityName}.`;
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }

      state.Rows = result.Results ?? [];
      state.Schema = childSchema;
      state.DisplayConfig = this.buildNestedDisplayConfig(panel);
      state.Loading = false;
      state.Loaded = true;
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || generation !== this.loadGeneration) {
        return;
      }
      state.Error = err instanceof Error ? err.message : 'Unexpected error loading nested rows.';
      state.Loading = false;
      state.Loaded = true;
      this.cdr.markForCheck();
    }
  }

  private buildNestedDisplayConfig(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  ): IDisplayConfiguration {
    if (panel.type === 'self-hierarchy') {
      return {
        viewTypeConfigs: [
          {
            viewTypeId: 'Grid',
            config: {
              showToolbar: false,
              showColumnFilters: false,
              masterDetail: { ...this.masterDetail },
            },
          },
        ],
      };
    }

    const viewType = panel.viewType ?? 'Grid';
    const nestedGridConfig: Record<string, unknown> = {
      showToolbar: false,
      showColumnFilters: false,
      ...(panel.displayConfig ?? {}),
      ...(panel.masterDetail ? { masterDetail: panel.masterDetail } : {}),
    };
    return {
      viewTypeConfigs: [
        {
          viewTypeId: viewType,
          config: nestedGridConfig,
        },
      ],
    };
  }

  private readField(fieldName: string): DisplayFieldValue {
    if (fieldName in this.record) {
      return this.record[fieldName];
    }
    const target = fieldName.toLowerCase();
    for (const key of Object.keys(this.record)) {
      if (key.toLowerCase() === target) {
        return this.record[key];
      }
    }
    return undefined;
  }

}
