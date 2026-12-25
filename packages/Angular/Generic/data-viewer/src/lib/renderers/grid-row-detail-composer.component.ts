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
  ElementRef,
  QueryList,
  ViewChild,
  ViewChildren,
  ViewContainerRef,
  inject,
  type Type,
} from '@angular/core';
import { CompositeKey,
  type EntityInfo, RunView, type IMetadataProvider, type PlatformSQL } from '@memberjunction/core';
import {
  BuildNextAncestorKeys,
  BuildNextTargetAncestorKeys,
  BuildNextVisitedDashboardIds,
  CanExpandFurther,
  CanExpandTargetFurther,
  ClampMasterDetailMaxDepth,
  CollectDisplayConfigRequiredFields,
  DEFAULT_DETAIL_PANEL_MAX_ROWS,
  MAX_DETAIL_PANEL_ROWS,
  FieldFormatterEngine,
  InferDatasetSchema,
  NormalizeBuiltInViewTypeName,
  ResolveEffectiveDetailLayout,
  SelectRecordOverviewFields,
  SanitizeDashboardDetailPanelConfig,
  ValidateDashboardDetailPanelConfig,
  ValidateRelatedQueryPanelConfig,
  WouldCreateCycle,
  WouldCreateDashboardCycle,
  WouldCreateTargetCycle,
  type BuiltInViewTypeName,
  type ChildFilterBuildOptions,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridDetailDashboardPanelConfig,
  type GridDetailFormContributionPanelConfig,
  type GridDetailPanelConfig,
  type GridDetailRecordOverviewPanelConfig,
  type GridDetailRelatedQueryPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailSelfHierarchyPanelConfig,
  type GridMasterDetailSlotConfig,
  type IDataFieldSchema,
  type IDatasetSchema,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import { IsValidUUID, MJGlobal, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  BuildPolymorphicRecordIdCandidates,
  AnalyzeDatasetGrain,
  CompileQueryBindings,
  CompileViewFilterBindings,
  EntitySchemaAdapter,
  GetDeniedFieldSet,
  IsEntityRestrictedForClientSubquery,
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  QuerySchemaAdapter,
  ResolveAccessibleQueryDetailConfig,
  ResolveSavedViewDetailConfig,
  type FormDetailNavigationEvent,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import { MJ_DATA_VIEWER_COMPONENT_TOKEN } from '../contracts/data-viewer-nesting.token';
import {
  DataViewerDrilldownNavigateEventArgs,
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
} from '../contracts/data-viewer.events';
import { ResolvePrimaryKeyField, ResolveRelatedRecordTarget } from '../helpers';
import { MJ_MASTER_DETAIL_NESTING_DEPTH, MJ_VISITED_DASHBOARD_IDS } from '../contracts/grid-dashboard-detail.contracts';
import { DashboardDetailHostComponent, type DashboardDetailOpenDashboardEvent, type DashboardDetailOpenEntityRecordEvent } from './dashboard-detail-host.component';
import { FormContributionDetailHostComponent } from './form-contribution-detail-host.component';


/** Reason a nested query panel could not execute or render. */
export type DetailPanelBlockedReason =
  | 'cycle'
  | 'max-depth'
  | 'missing-key'
  | 'invalid-config'
  | 'fls-denied'
  | 'viewer-unavailable';

/** Runtime load state for a single `related-view`, `related-query`, or `self-hierarchy` detail panel. */
export interface DetailPanelRuntimeState {
  Loading: boolean;
  Loaded: boolean;
  Error: string | null;
  Rows: DisplayRecord[];
  Schema: IMJDatasetSchema | IDatasetSchema | null;
  BlockedReason: DetailPanelBlockedReason | null;
  BlockedMessage: string | null;
  DisplayConfig: IDisplayConfiguration | null;
  EffectiveViewType: BuiltInViewTypeName;
  SavedViewName: string | null;
  ProvenanceSummary: string | null;
  ResolvedQueryId: string | null;
  ResolvedQueryName: string | null;
  CompiledParameters: Record<string, unknown> | null;
  CompiledFilter: PlatformSQL | null;
  ChildAncestorKeys: readonly string[];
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
  DrilldownNavigateRequested?: EventEmitter<DataViewerDrilldownNavigateEventArgs>;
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
  private parentQueryParameters: Record<string, unknown> | null = null;
  @Input() public AllowDrilldownNavigation?: boolean;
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
  public set ParentQueryParameters(value: Record<string, unknown> | null) {
    this.parentQueryParameters = value ? { ...value } : null;
    this.syncInputs();
  }
  public get ParentQueryParameters(): Record<string, unknown> | null {
    return this.parentQueryParameters;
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
  @Output() public readonly NestedDrilldownNavigate = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();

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
    if (inst.DrilldownNavigateRequested) {
      const s = inst.DrilldownNavigateRequested.subscribe((e) => this.NestedDrilldownNavigate.emit(e));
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
    this.viewerRef.setInput('ParentQueryParameters', this.parentQueryParameters);
    this.viewerRef.setInput('AllowDrilldownNavigation', this.AllowDrilldownNavigation);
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
  imports: [NestedDataViewerHostComponent, FormContributionDetailHostComponent, DashboardDetailHostComponent, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-detail-composer" [attr.data-layout]="EffectiveLayout" [attr.data-depth]="NestingDepth + 1">
      @if (EffectiveLayout === 'tabbed' && ResolvedPanels.length > 1) {
        <div class="mj-detail-tabs" role="tablist" aria-label="Row detail panels">
          @for (panel of ResolvedPanels; track panel.id; let i = $index) {
            <button
              #detailTabBtn
              type="button"
              role="tab"
              class="mj-detail-tab"
              [id]="GetDetailTabId(panel.id)"
              [class.active]="ActiveTabId === panel.id"
              [attr.aria-selected]="ActiveTabId === panel.id"
              [attr.aria-controls]="GetDetailPanelId(panel.id)"
              [attr.tabindex]="ActiveTabId === panel.id ? 0 : -1"
              [attr.data-panel-tab]="panel.id"
              (click)="SelectTab(panel.id)"
              (keydown)="OnDetailTabKeyDown($event, i)">
              <i [class]="GetPanelIcon(panel) + ' mj-detail-tab-icon'" aria-hidden="true"></i>
              <span>{{ GetPanelTitle(panel) }}</span>
              @if (GetPanelCount(panel.id) !== null) {
                <span class="mj-detail-tab-count">{{ GetPanelCount(panel.id) }}</span>
              }
            </button>
          }
        </div>
      }

      @for (panel of VisiblePanels; track panel.id) {
        <section
          class="mj-detail-panel-card"
          [id]="GetDetailPanelId(panel.id)"
          [attr.role]="EffectiveLayout === 'tabbed' && ResolvedPanels.length > 1 ? 'tabpanel' : 'region'"
          [attr.aria-labelledby]="EffectiveLayout === 'tabbed' && ResolvedPanels.length > 1 ? GetDetailTabId(panel.id) : null"
          [attr.data-panel-type]="panel.type"
          [attr.data-panel-id]="panel.id">
          <div class="mj-detail-panel-header">
            <div class="mj-detail-panel-title-wrap">
              <i [class]="GetPanelIcon(panel) + ' mj-detail-panel-title-icon'" aria-hidden="true"></i>
              <h4 class="mj-detail-panel-title">{{ GetPanelTitle(panel) }}</h4>
              @if (panel.type === 'related-view') {
                <span class="mj-detail-panel-meta">{{ GetRelatedPanelMeta(panel) }}</span>
              } @else if (panel.type === 'related-query') {
                <span class="mj-detail-panel-meta">{{ GetRelatedQueryMeta(panel) }}</span>
              } @else if (panel.type === 'self-hierarchy') {
                <span class="mj-detail-panel-meta">Children via {{ panel.parentKeyField }}</span>
              } @else if (panel.type === 'form-contribution') {
                <span class="mj-detail-panel-badge">{{ panel.entityAnchor ? panel.entityAnchor.entityName + ' · Form Panel' : 'Form Panel' }}</span>
              } @else if (panel.type === 'dashboard') {
                <span class="mj-detail-panel-badge">{{ panel.sourceForeignKeyField ? panel.boundEntityName + ' via ' + panel.sourceForeignKeyField : panel.boundEntityName + ' · Record Dashboard' }}</span>
              }
              @if (GetPanelState(panel.id)?.ProvenanceSummary; as prov) {
                <span class="mj-detail-panel-badge" data-testid="detail-provenance-pill" [title]="prov">{{ prov }}</span>
              }
            </div>
            @if (panel.type === 'record-overview' && CanOpenFullRecord(panel)) {
              <button
                type="button"
                mjButton
                variant="outline"
                size="sm"
                class="mj-detail-open-btn"
                data-testid="detail-open-record-btn"
                (click)="OnOpenFullRecord(panel)">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Full Record</span>
              </button>
            } @else if (panel.type === 'related-view' && CanNavigateDrilldown && panel.showOpenFullButton !== false && GetPanelState(panel.id)?.Loaded && !GetPanelState(panel.id)?.BlockedReason) {
              <button
                type="button"
                mjButton
                variant="outline"
                size="sm"
                class="mj-detail-open-btn"
                data-testid="detail-open-full-view-btn"
                (click)="OnOpenFullRelatedView(panel)">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Full View</span>
              </button>
            } @else if (panel.type === 'related-query' && CanNavigateDrilldown && panel.showOpenFullButton !== false && GetPanelState(panel.id)?.Loaded && !GetPanelState(panel.id)?.BlockedReason) {
              <button
                type="button"
                mjButton
                variant="outline"
                size="sm"
                class="mj-detail-open-btn"
                data-testid="detail-open-full-query-btn"
                (click)="OnOpenFullRelatedQuery(panel)">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Query</span>
              </button>
            } @else if (panel.type === 'dashboard' && CanNavigateDrilldown && panel.showOpenFullButton !== false && !ResolveDashboardBinding(panel).BlockedReason) {
              <button
                type="button"
                class="mj-detail-open-btn"
                data-testid="detail-open-full-dashboard-btn"
                (click)="OnOpenFullDashboard(panel)">
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Open Full Dashboard</span>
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
          } @else if (panel.type === 'related-view' || panel.type === 'related-query' || panel.type === 'self-hierarchy') {
            @if (GetPanelState(panel.id); as state) {
              @if (state.BlockedReason === 'cycle') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-cycle-guard">
                  <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                  <span>Circular drilldown reference detected; further nesting stopped.</span>
                </div>
              } @else if (state.BlockedReason === 'max-depth') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-depth-guard">
                  <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                  <span>Maximum nesting depth reached ({{ EffectiveMaxDepth }}).</span>
                </div>
              } @else if (state.BlockedReason === 'invalid-config' || state.BlockedReason === 'fls-denied') {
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
                <div class="mj-detail-state-box" role="status" data-testid="detail-missing-key">
                  <span>{{ state.BlockedMessage || 'No parent key value available on this row to query related records.' }}</span>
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
                    <span>No matching records.</span>
                  </div>
                }
              } @else {
                <div class="mj-detail-nested-host">
                  <mj-nested-data-viewer-host
                    [Provider]="Provider"
                    [Schema]="state.Schema"
                    [Data]="state.Rows"
                    [ActiveViewType]="state.EffectiveViewType"
                    [DisplayConfiguration]="state.DisplayConfig"
                    [NestingDepth]="EffectiveDashboardNestingDepth"
                    [AncestorKeys]="state.ChildAncestorKeys.length > 0 ? state.ChildAncestorKeys : NextAncestorKeys"
                    [ParentQueryParameters]="panel.type === 'related-query' ? (state.CompiledParameters ?? null) : null"
                    [AllowDrilldownNavigation]="CanNavigateDrilldown"
                    [ReadOnly]="ReadOnly"
                    [AriaLabel]="GetPanelTitle(panel)"
                    (NestedRowOpen)="OnNestedRowOpen(panel, $event)"
                    (NestedRelatedRecordOpen)="RelatedRecordOpenRequested.emit($event)"
                    (NestedDrilldownNavigate)="DrilldownNavigateRequested.emit($event)">
                  </mj-nested-data-viewer-host>
                </div>
              }
            }
          } @else if (panel.type === 'form-contribution') {
            @if (ResolveContributionAnchor(panel); as anchor) {
              @if (anchor.MissingKey) {
                <div class="mj-detail-state-box" role="status" data-testid="detail-contribution-missing-key">
                  <span>No {{ anchor.KeyField }} value available on this row to load {{ anchor.EntityName }} form panel.</span>
                </div>
              } @else {
                <mj-form-contribution-detail-host
                  [Provider]="ProviderToUse"
                  [EntityName]="anchor.EntityName"
                  [RowKey]="anchor.RowKey"
                  [Record]="Record"
                  [PanelConfig]="panel"
                  (NavigationRequested)="OnContributionNavigate($event)"
                  (RowCountChanged)="OnContributionRowCountChange(panel.id, $event)">
                </mj-form-contribution-detail-host>
              }
            }
          } @else if (panel.type === 'dashboard') {
            @if (ResolveDashboardBinding(panel); as binding) {
              @if (binding.BlockedReason === 'cycle') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-cycle-guard">
                  <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                  <span>{{ binding.BlockedMessage }}</span>
                </div>
              } @else if (binding.BlockedReason === 'max-depth') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-depth-guard">
                  <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                  <span>Maximum nesting depth reached ({{ EffectiveMaxDepth }}).</span>
                </div>
              } @else if (binding.BlockedReason === 'invalid-config' || binding.BlockedReason === 'fls-denied') {
                <div class="mj-detail-state-box is-warning" role="status" data-testid="detail-invalid-config">
                  <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                  <span>{{ binding.BlockedMessage }}</span>
                </div>
              } @else if (binding.BlockedReason === 'missing-key') {
                <div class="mj-detail-state-box" role="status" data-testid="detail-missing-key">
                  <span>{{ binding.BlockedMessage }}</span>
                </div>
              } @else {
                <mj-dashboard-detail-host
                  [Provider]="ProviderToUse"
                  [PanelConfig]="panel"
                  [BoundRecordKey]="binding.BoundRecordKey"
                  [BoundRecord]="binding.BoundRecord"
                  [ExtraPropertyValues]="binding.ExtraPropertyValues"
                  [VisitedDashboardIds]="binding.NextVisitedDashboardIds"
                  [NestingDepth]="EffectiveDashboardNestingDepth"
                  (OpenEntityRecordRequested)="OnDashboardOpenEntityRecord($event)"
                  (OpenDashboardRequested)="OnDashboardOpenNestedDashboard($event)">
                </mj-dashboard-detail-host>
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
  private readonly ancestorVisitedDashboardIds: readonly string[] | null = inject(MJ_VISITED_DASHBOARD_IDS, { optional: true });
  private readonly ancestorNestingDepth: number | null = inject(MJ_MASTER_DETAIL_NESTING_DEPTH, { optional: true });
  private readonly dashboardBindingCache = new Map<string, ReturnType<GridRowDetailComposerComponent['computeDashboardBinding']>>();

  private record: DisplayRecord = {};
  private rowKey = '';
  private schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private masterDetail: GridMasterDetailSlotConfig = { enabled: true };
  private nestingDepth = 0;
  private ancestorKeys: readonly string[] = [];
  private visitedDashboardIds: readonly string[] = [];
  private parentQueryParameters: Record<string, unknown> | null = null;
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
  private readonly contributionIconsByKey = new Map<string, string>();
  private contributionIconsEntityKey = '';
  private readonly overviewItemsByPanelId = new Map<string, OverviewFieldDisplayItem[]>();
  private readonly contributionRowCounts = new Map<string, number>();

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
  public set VisitedDashboardIds(value: readonly string[] | null | undefined) {
    this.visitedDashboardIds = value ? [...value] : [];
    this.scheduleRebuild();
  }
  public get VisitedDashboardIds(): readonly string[] {
    return this.visitedDashboardIds;
  }

  public get EffectiveDashboardNestingDepth(): number {
    return Math.max(this.NestingDepth, this.ancestorNestingDepth ?? 0) + 1;
  }

  public get EffectiveVisitedDashboardIds(): readonly string[] {
    const seen = new UUIDSet();
    const merged: string[] = [];
    for (const id of [...(this.ancestorVisitedDashboardIds ?? []), ...(this.visitedDashboardIds ?? [])]) {
      const trimmed = id?.trim();
      if (trimmed && !seen.Has(trimmed)) {
        seen.Add(trimmed);
        merged.push(trimmed);
      }
    }
    return merged;
  }

  @Input()
  public set ParentQueryParameters(value: Record<string, unknown> | null | undefined) {
    this.parentQueryParameters = value ? { ...value } : null;
    this.scheduleRebuild();
  }
  public get ParentQueryParameters(): Record<string, unknown> | null {
    return this.parentQueryParameters;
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
  @Input() public AllowDrilldownNavigation?: boolean;
  @Output() public readonly DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();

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

  private static nextComposerInstanceId = 0;
  private readonly composerInstanceId = ++GridRowDetailComposerComponent.nextComposerInstanceId;

  @ViewChildren('detailTabBtn') private detailTabBtns?: QueryList<ElementRef<HTMLButtonElement>>;

  private sanitizeDomIdPart(raw: string | null | undefined): string {
    const safe = raw ?? '';
    const cleaned = safe.replace(/[^A-Za-z0-9_-]/g, '_');
    let hash = 0;
    for (let i = 0; i < safe.length; i++) {
      hash = ((hash << 5) - hash + safe.charCodeAt(i)) | 0;
    }
    return `${cleaned.slice(0, 32)}_${(hash >>> 0).toString(36)}`;
  }

  public GetDetailTabId(panelId: string): string {
    return `mj-detail-tab-${this.composerInstanceId}-${this.sanitizeDomIdPart(this.RowKey)}-${this.sanitizeDomIdPart(panelId)}`;
  }

  public GetDetailPanelId(panelId: string): string {
    return `mj-detail-panel-${this.composerInstanceId}-${this.sanitizeDomIdPart(this.RowKey)}-${this.sanitizeDomIdPart(panelId)}`;
  }

  public OnDetailTabKeyDown(event: KeyboardEvent, index: number): void {
    const count = this.ResolvedPanels.length;
    if (count === 0) return;
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex >= 0) {
      event.preventDefault();
      const target = this.ResolvedPanels[nextIndex];
      if (target) {
        this.SelectTab(target.id);
        this.detailTabBtns?.toArray()[nextIndex]?.nativeElement.focus();
      }
    }
  }

  public SelectTab(panelId: string): void {
    this.ActiveTabId = panelId;
    const panel = this.ResolvedPanels.find((p) => p.id === panelId);
    if (panel) {
      const state = this.panelStates.get(panel.id);
      if (!state?.Loaded && !state?.Loading && !state?.BlockedReason) {
        if (panel.type === 'related-view' || panel.type === 'self-hierarchy') {
          void this.loadQueryPanel(panel, this.loadGeneration);
        } else if (panel.type === 'related-query') {
          void this.loadRelatedQueryPanel(panel, this.loadGeneration);
        }
      }
    }
    this.cdr.markForCheck();
  }

  public GetPanelIcon(panel: GridDetailPanelConfig): string {
    const explicit = panel.icon?.trim();
    if (explicit) {
      return explicit;
    }
    const provider = this.ProviderToUse;
    const parentEntityName = this.schema?.Name ?? '';
    const hasEntityByName = Boolean(provider && typeof provider.EntityByName === 'function');
    const parentEntityIcon = parentEntityName && hasEntityByName
      ? this.normalizeIconClass(provider.EntityByName(parentEntityName)?.Icon)
      : '';

    switch (panel.type) {
      case 'form-contribution': {
        this.ensureContributionIconsLoaded(parentEntityName);
        const contribKey = (panel.contributionKey ?? '').trim().toLowerCase();
        const regKey = (panel.registrationKey ?? '').trim().toLowerCase();
        const contribIcon =
          (contribKey ? this.contributionIconsByKey.get(contribKey) : undefined) ??
          (regKey ? this.contributionIconsByKey.get(regKey) : undefined);
        if (contribIcon) {
          return contribIcon;
        }
        return parentEntityIcon || 'fa-solid fa-puzzle-piece';
      }
      case 'related-view': {
        const relIcon = panel.relatedEntityName && hasEntityByName
          ? this.normalizeIconClass(provider.EntityByName(panel.relatedEntityName)?.Icon)
          : '';
        if (relIcon) {
          return relIcon;
        }
        const state = this.panelStates.get(panel.id);
        const vt = state?.EffectiveViewType ?? (panel.viewType && panel.viewType !== 'inherit' ? panel.viewType : 'Grid');
        return this.defaultViewTypeIcon(vt);
      }
      case 'record-overview':
        return parentEntityIcon || 'fa-solid fa-id-card';
      case 'related-query': {
        const state = this.panelStates.get(panel.id);
        const vt = state?.EffectiveViewType ?? (panel.viewType && panel.viewType !== 'inherit' ? panel.viewType : 'Grid');
        return vt === 'Grid' ? 'fa-solid fa-database' : this.defaultViewTypeIcon(vt);
      }
      case 'self-hierarchy':
        return parentEntityIcon || 'fa-solid fa-sitemap';
      case 'dashboard':
        return 'fa-solid fa-gauge-high';
      case 'custom-slot':
        return 'fa-solid fa-sliders';
    }
  }

  private normalizeIconClass(raw: string | null | undefined): string {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return '';
    if (trimmed.includes('fa-')) {
      return /fa-(solid|regular|brands|light|thin|duotone)/.test(trimmed)
        ? trimmed
        : `fa-solid ${trimmed}`;
    }
    return trimmed;
  }

  private defaultViewTypeIcon(viewType: BuiltInViewTypeName): string {
    switch (viewType) {
      case 'Chart': return 'fa-solid fa-chart-column';
      case 'Pivot': return 'fa-solid fa-table-cells';
      case 'Kanban': return 'fa-solid fa-columns';
      case 'Cards': return 'fa-solid fa-grip';
      case 'Timeline': return 'fa-solid fa-timeline';
      case 'Gantt': return 'fa-solid fa-bars-staggered';
      case 'Calendar': return 'fa-solid fa-calendar-days';
      case 'Map': return 'fa-solid fa-map-location-dot';
      case 'Cluster': return 'fa-solid fa-circle-nodes';
      case 'TagCloud': return 'fa-solid fa-cloud';
      case 'Graph': return 'fa-solid fa-diagram-project';
      case 'Hierarchy': return 'fa-solid fa-sitemap';
      default: return 'fa-solid fa-table-list';
    }
  }

  private ensureContributionIconsLoaded(entityName: string): void {
    const provider = this.ProviderToUse;
    if (!entityName || !provider) return;
    const cacheKey = `${entityName.toLowerCase()}::${provider.CurrentUser?.ID ?? ''}`;
    if (this.contributionIconsEntityKey === cacheKey) return;
    this.contributionIconsEntityKey = cacheKey;
    const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseFormDetailContributionDriver>(
      BaseFormDetailContributionDriver,
      FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
    );
    if (!driver) return;
    void driver.ListContributionsForEntity(entityName, provider, provider.CurrentUser ?? undefined).then((list) => {
      if (this.destroyed || this.contributionIconsEntityKey !== cacheKey) return;
      let updated = false;
      for (const desc of list) {
        const icon = this.normalizeIconClass(desc.Icon);
        if (!icon) continue;
        if (desc.ContributionKey) {
          this.contributionIconsByKey.set(desc.ContributionKey.trim().toLowerCase(), icon);
          updated = true;
        }
        if (desc.RegistrationKey) {
          this.contributionIconsByKey.set(desc.RegistrationKey.trim().toLowerCase(), icon);
          updated = true;
        }
      }
      if (updated) {
        this.cdr.markForCheck();
      }
    }).catch(() => {
      // Non-fatal: fallback icons remain active if driver listing fails
    });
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
      case 'related-query':
        return panel.queryName || this.panelStates.get(panel.id)?.ResolvedQueryName || 'Related Query';
      case 'self-hierarchy':
        return `Child ${this.schema?.DisplayName ?? this.schema?.Name ?? 'Records'}`;
      case 'form-contribution':
        return panel.contributionKey || panel.registrationKey || 'Form Panel';
      case 'dashboard':
        return panel.dashboardName?.trim() || 'Record Dashboard';
      case 'custom-slot':
        return 'Details';
    }
  }

  public GetRelatedPanelMeta(panel: GridDetailRelatedViewPanelConfig): string {
    const state = this.panelStates.get(panel.id);
    const effectiveVt =
      state?.EffectiveViewType ??
      (panel.viewType && panel.viewType !== 'inherit' ? panel.viewType : 'Grid');
    const viewPart = state?.SavedViewName ? `${state.SavedViewName} (${effectiveVt})` : effectiveVt;
    if (panel.relationshipKind === 'many-to-many' || panel.joinView) {
      return `${panel.relatedEntityName} (M:N) · ${viewPart}`;
    }
    if (panel.relationshipKind === 'polymorphic' || panel.entityIdField) {
      return `${panel.relatedEntityName} (Polymorphic) · ${viewPart}`;
    }
    if (panel.filterBindings && panel.filterBindings.length > 0) {
      return `${panel.relatedEntityName} (Filtered) · ${viewPart}`;
    }
    if (panel.foreignKeyFields && panel.foreignKeyFields.length > 1) {
      return `${panel.relatedEntityName} (Multi-FK) · ${viewPart}`;
    }
    return `${panel.relatedEntityName} · ${viewPart}`;
  }

  public GetRelatedQueryMeta(panel: GridDetailRelatedQueryPanelConfig): string {
    const state = this.panelStates.get(panel.id);
    const effectiveVt =
      state?.EffectiveViewType ??
      (panel.viewType && panel.viewType !== 'inherit' ? panel.viewType : 'Grid');
    const name = state?.ResolvedQueryName || panel.queryName || 'Query';
    return `Query · ${name} (${effectiveVt})`;
  }

  public ResolveContributionAnchor(panel: GridDetailFormContributionPanelConfig): {
    EntityName: string;
    RowKey: string;
    KeyField: string;
    MissingKey: boolean;
  } {
    if (panel.entityAnchor?.entityName?.trim() && panel.entityAnchor?.keyField?.trim()) {
      const raw = this.readField(panel.entityAnchor.keyField);
      const keyStr = raw !== null && raw !== undefined ? String(raw).trim() : '';
      return {
        EntityName: panel.entityAnchor.entityName.trim(),
        RowKey: keyStr,
        KeyField: panel.entityAnchor.keyField.trim(),
        MissingKey: keyStr.length === 0,
      };
    }
    return {
      EntityName: this.schema?.Name ?? '',
      RowKey: this.rowKey,
      KeyField: ResolvePrimaryKeyField(this.schema),
      MissingKey: false,
    };
  }

  public GetPanelCount(panelId: string): number | null {
    if (this.contributionRowCounts.has(panelId)) {
      return this.contributionRowCounts.get(panelId) ?? null;
    }
    const state = this.panelStates.get(panelId);
    if (!state || !state.Loaded || state.Loading || state.Error || state.BlockedReason) {
      return null;
    }
    return state.Rows.length;
  }

  public OnContributionRowCountChange(panelId: string, rowCount: number): void {
    if (Number.isFinite(rowCount) && rowCount >= 0) {
      this.contributionRowCounts.set(panelId, rowCount);
      this.cdr.markForCheck();
    }
  }

  public OnContributionNavigate(event: FormDetailNavigationEvent): void {
    if (!event.EntityName || !event.RecordKey) {
      return;
    }
    const pkPairs = event.PrimaryKey?.KeyValuePairs ?? [];
    const targetEntity = this.ProviderToUse?.EntityByName?.(event.EntityName);
    const singleTargetPk = targetEntity?.PrimaryKeys?.length === 1 ? targetEntity.FirstPrimaryKey?.Name : ''; // first-pk-ok: single-column PK verified via PrimaryKeys.length === 1
    const fieldName = event.PrimaryKeyField || pkPairs[0]?.FieldName || singleTargetPk || '';
    const recordKey =
      pkPairs.length > 1 && event.PrimaryKey
        ? event.PrimaryKey.ToConcatenatedString()
        : event.RecordKey;
    this.RelatedRecordOpenRequested.emit(
      new DataViewerRelatedRecordEventArgs(
        this,
        event.EntityName,
        recordKey,
        fieldName,
        false,
      ),
    );
  }

  public GetPanelState(panelId: string): DetailPanelRuntimeState | null {
    return this.panelStates.get(panelId) ?? null;
  }

  public GetCachedOverviewItems(panelId: string): readonly OverviewFieldDisplayItem[] {
    return this.overviewItemsByPanelId.get(panelId) ?? [];
  }

  public ShouldShowEmptyState(
    panel: GridDetailRelatedViewPanelConfig | GridDetailRelatedQueryPanelConfig | GridDetailSelfHierarchyPanelConfig,
  ): boolean {
    return panel.type === 'self-hierarchy' ? panel.showEmptyChildrenState !== false : true;
  }

  public get CanNavigateDrilldown(): boolean {
    return this.AllowDrilldownNavigation ?? this.DrilldownNavigateRequested.observed;
  }

  public CanOpenFullRecord(panel?: GridDetailRecordOverviewPanelConfig): boolean {
    if (panel && panel.showOpenRecordButton === false) {
      return false;
    }
    if (panel?.entityAnchor?.entityName?.trim() && panel.entityAnchor?.keyField?.trim()) {
      const raw = this.readField(panel.entityAnchor.keyField);
      return raw !== null && raw !== undefined && String(raw).trim().length > 0;
    }
    const isQuerySource = Boolean(
      this.schema && 'SourceKind' in this.schema && this.schema.SourceKind === 'query',
    );
    if (isQuerySource) {
      // Pure/anchorless query rows do not map to an authoritative MJ entity record
      return false;
    }
    return true;
  }

  public OnOpenFullRecord(panel?: GridDetailRecordOverviewPanelConfig): void {
    if (!this.CanOpenFullRecord(panel)) {
      return;
    }
    if (panel?.entityAnchor?.entityName?.trim() && panel.entityAnchor?.keyField?.trim()) {
      const raw = this.readField(panel.entityAnchor.keyField);
      const anchorKey = raw !== null && raw !== undefined ? String(raw).trim() : '';
      if (anchorKey.length === 0) {
        return;
      }
      this.RelatedRecordOpenRequested.emit(
        new DataViewerRelatedRecordEventArgs(
          this,
          panel.entityAnchor.entityName.trim(),
          anchorKey,
          panel.entityAnchor.keyField.trim(),
          false,
        ),
      );
      return;
    }
    this.OpenRecordRequested.emit({
      Record: this.record,
      RowKey: this.rowKey,
      EntityName: this.schema?.Name ?? null,
    });
  }

  public OnOpenFullRelatedView(panel: GridDetailRelatedViewPanelConfig): void {
    const state = this.panelStates.get(panel.id);
    this.DrilldownNavigateRequested.emit(
      new DataViewerDrilldownNavigateEventArgs(this, 'view', {
        EntityName: panel.relatedEntityName,
        ...(panel.savedViewId ? { SavedViewID: panel.savedViewId } : {}),
        ...(state?.CompiledFilter ? { ExtraFilter: state.CompiledFilter } : {}),
        Label: this.GetPanelTitle(panel),
      }),
    );
  }

  public OnOpenFullRelatedQuery(panel: GridDetailRelatedQueryPanelConfig): void {
    const state = this.panelStates.get(panel.id);
    this.DrilldownNavigateRequested.emit(
      new DataViewerDrilldownNavigateEventArgs(this, 'query', {
        QueryID: state?.ResolvedQueryId ?? panel.queryId,
        QueryName: state?.ResolvedQueryName ?? panel.queryName ?? this.GetPanelTitle(panel),
        ...(state?.CompiledParameters ? { Parameters: state.CompiledParameters } : {}),
        Label: this.GetPanelTitle(panel),
      }),
    );
  }

  public ResolveDashboardBinding(panel: GridDetailDashboardPanelConfig): {
    BoundRecordKey: CompositeKey | string | null;
    BoundRecord: DisplayRecord | null;
    ExtraPropertyValues: Record<string, unknown> | null;
    SerializedRecordKey: string;
    NextVisitedDashboardIds: readonly string[];
    BlockedReason: DetailPanelBlockedReason | null;
    BlockedMessage: string | null;
  } {
    const cached = this.dashboardBindingCache.get(panel.id);
    if (cached) {
      return cached;
    }
    const computed = this.computeDashboardBinding(panel);
    this.dashboardBindingCache.set(panel.id, computed);
    return computed;
  }

  private computeDashboardBinding(panel: GridDetailDashboardPanelConfig): {
    BoundRecordKey: CompositeKey | string | null;
    BoundRecord: DisplayRecord | null;
    ExtraPropertyValues: Record<string, unknown> | null;
    SerializedRecordKey: string;
    NextVisitedDashboardIds: readonly string[];
    BlockedReason: DetailPanelBlockedReason | null;
    BlockedMessage: string | null;
  } {
    const sanitized = SanitizeDashboardDetailPanelConfig(panel);
    const effectivePanel = sanitized ?? panel;
    const nextVisited = BuildNextVisitedDashboardIds(this.EffectiveVisitedDashboardIds, effectivePanel.dashboardId);
    const validation = ValidateDashboardDetailPanelConfig(effectivePanel);
    if (!sanitized || !validation.Valid) {
      return {
        BoundRecordKey: null,
        BoundRecord: null,
        ExtraPropertyValues: null,
        SerializedRecordKey: '',
        NextVisitedDashboardIds: nextVisited,
        BlockedReason: 'invalid-config',
        BlockedMessage: validation.Valid ? 'Invalid dashboard panel configuration.' : validation.Errors.join(' '),
      };
    }

    if (WouldCreateDashboardCycle(this.EffectiveVisitedDashboardIds, sanitized.dashboardId)) {
      return {
        BoundRecordKey: null,
        BoundRecord: null,
        ExtraPropertyValues: null,
        SerializedRecordKey: '',
        NextVisitedDashboardIds: nextVisited,
        BlockedReason: 'cycle',
        BlockedMessage: 'Circular dashboard reference detected; further nesting stopped.',
      };
    }

    const effectiveDepth = Math.max(this.NestingDepth, this.ancestorNestingDepth ?? 0);
    if (effectiveDepth >= this.EffectiveMaxDepth || this.ancestorKeys.length >= this.EffectiveMaxDepth) {
      return {
        BoundRecordKey: null,
        BoundRecord: null,
        ExtraPropertyValues: null,
        SerializedRecordKey: '',
        NextVisitedDashboardIds: nextVisited,
        BlockedReason: 'max-depth',
        BlockedMessage: `Maximum nesting depth reached (${this.EffectiveMaxDepth}).`,
      };
    }

    const provider = this.ProviderToUse;
    const deniedFields = GetDeniedFieldSet(this.schema);
    const isDenied = (fieldName: string): boolean => {
      const lower = fieldName.trim().toLowerCase();
      for (const d of deniedFields) {
        if (d.trim().toLowerCase() === lower) return true;
      }
      return false;
    };

    const boundEntityInfo = provider && typeof provider.EntityByName === 'function'
      ? (provider.EntityByName(sanitized.boundEntityName) ?? null)
      : null;
    let boundKey: CompositeKey | string | null = null;
    let boundRecord: DisplayRecord | null = null;

    if (sanitized.sourceForeignKeyField) {
      const fkField = sanitized.sourceForeignKeyField;
      if (isDenied(fkField)) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'fls-denied',
          BlockedMessage: `Field "${fkField}" is restricted by field-level security.`,
        };
      }
      // Verify the outbound FK actually targets the dashboard's bound entity when metadata is available
      const hostEntityInfo = this.schema?.Name && provider && typeof provider.EntityByName === 'function'
        ? (provider.EntityByName(this.schema.Name) ?? null)
        : null;
      const fkFieldMeta = hostEntityInfo?.Fields?.find((f) => f.Name.toLowerCase() === fkField.toLowerCase());
      if (
        fkFieldMeta?.RelatedEntity &&
        fkFieldMeta.RelatedEntity.trim().toLowerCase() !== sanitized.boundEntityName.trim().toLowerCase()
      ) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'invalid-config',
          BlockedMessage: `Field "${fkField}" references "${fkFieldMeta.RelatedEntity}", not "${sanitized.boundEntityName}".`,
        };
      }
      const rawFk = this.readField(fkField);
      const fkStr = rawFk !== null && rawFk !== undefined ? String(rawFk).trim() : '';
      if (!fkStr) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'missing-key',
          BlockedMessage: `No ${fkField} value on this row to load ${this.GetPanelTitle(sanitized)}.`,
        };
      }
      if (!this.isValidBoundSingleKeyValue(boundEntityInfo, fkStr)) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'invalid-config',
          BlockedMessage: `Field "${fkField}" value does not match the primary key type of ${sanitized.boundEntityName}.`,
        };
      }
      boundKey = boundEntityInfo ? CompositeKey.FromURLSegment(boundEntityInfo, fkStr) : fkStr;
      boundRecord = null;
    } else if (sanitized.entityAnchor?.entityName && sanitized.entityAnchor?.keyField) {
      if (sanitized.entityAnchor.entityName.trim().toLowerCase() !== sanitized.boundEntityName.trim().toLowerCase()) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'invalid-config',
          BlockedMessage: `Query anchor entity "${sanitized.entityAnchor.entityName}" does not match dashboard entity "${sanitized.boundEntityName}".`,
        };
      }
      const keyField = sanitized.entityAnchor.keyField;
      if (isDenied(keyField)) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'fls-denied',
          BlockedMessage: `Field "${keyField}" is restricted by field-level security.`,
        };
      }
      const rawVal = this.readField(keyField);
      const keyStr = rawVal !== null && rawVal !== undefined ? String(rawVal).trim() : '';
      if (!keyStr) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'missing-key',
          BlockedMessage: `No ${keyField} value on this row to load ${this.GetPanelTitle(sanitized)}.`,
        };
      }
      if (!this.isValidBoundSingleKeyValue(boundEntityInfo, keyStr)) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'invalid-config',
          BlockedMessage: `Field "${keyField}" value does not match the primary key type of ${sanitized.boundEntityName}.`,
        };
      }
      boundKey = boundEntityInfo ? CompositeKey.FromURLSegment(boundEntityInfo, keyStr) : keyStr;
      boundRecord = null;
    } else {
      if (this.schema?.Name && this.schema.Name.trim().toLowerCase() !== sanitized.boundEntityName.toLowerCase()) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'invalid-config',
          BlockedMessage: `Dashboard "${this.GetPanelTitle(sanitized)}" is bound to "${sanitized.boundEntityName}" and cannot direct-bind rows from "${this.schema.Name}".`,
        };
      }
      const parentEntityInfo = this.schema?.Name && provider && typeof provider.EntityByName === 'function'
        ? (provider.EntityByName(this.schema.Name) ?? null)
        : null;
      const targetEntityInfo = parentEntityInfo ?? boundEntityInfo;
      if (targetEntityInfo && targetEntityInfo.PrimaryKeys.length > 0) {
        const ck = CompositeKey.FromEntityRecord(targetEntityInfo, this.record);
        const allPresentAndValid = ck.KeyValuePairs.length === targetEntityInfo.PrimaryKeys.length
          && ck.KeyValuePairs.every((pair, idx) =>
            pair.Value !== null
            && pair.Value !== undefined
            && String(pair.Value).trim() !== ''
            && this.isValidKeyValueForSqlType(targetEntityInfo.PrimaryKeys[idx]?.Type, pair.Value),
          );
        if (allPresentAndValid) {
          boundKey = ck;
        }
      }
      if (!boundKey && this.rowKey?.trim()) {
        const candidateKey = this.rowKey.trim();
        if (targetEntityInfo) {
          const parsed = CompositeKey.FromURLSegment(targetEntityInfo, candidateKey);
          const validParsed = parsed.KeyValuePairs.length === targetEntityInfo.PrimaryKeys.length
            && parsed.KeyValuePairs.every((pair, idx) =>
              pair.Value !== null
              && pair.Value !== undefined
              && String(pair.Value).trim() !== ''
              && this.isValidKeyValueForSqlType(targetEntityInfo.PrimaryKeys[idx]?.Type, pair.Value),
            );
          if (validParsed) {
            boundKey = parsed;
          }
        } else if (!/^row-\d+$/i.test(candidateKey)) {
          boundKey = candidateKey;
        }
      }
      if (!boundKey) {
        return {
          BoundRecordKey: null,
          BoundRecord: null,
          ExtraPropertyValues: null,
          SerializedRecordKey: '',
          NextVisitedDashboardIds: nextVisited,
          BlockedReason: 'missing-key',
          BlockedMessage: `No primary key value available on this row to load ${this.GetPanelTitle(sanitized)}.`,
        };
      }
      boundRecord = this.record;
    }

    let extraProps: Record<string, unknown> | null = null;
    if (sanitized.propertyBindings) {
      const mapped: Record<string, unknown> = {};
      for (const [propName, fieldName] of Object.entries(sanitized.propertyBindings)) {
        if (isDenied(fieldName)) continue;
        const val = this.readField(fieldName);
        if (val !== undefined) {
          mapped[propName] = val;
        }
      }
      if (Object.keys(mapped).length > 0) {
        extraProps = mapped;
      }
    }

    const serialized = boundKey instanceof CompositeKey
      ? boundKey.ToCompactURLSegment()
      : String(boundKey);

    return {
      BoundRecordKey: boundKey,
      BoundRecord: boundRecord,
      ExtraPropertyValues: extraProps,
      SerializedRecordKey: serialized,
      NextVisitedDashboardIds: nextVisited,
      BlockedReason: null,
      BlockedMessage: null,
    };
  }

  private isValidBoundSingleKeyValue(entityInfo: EntityInfo | null, value: string): boolean {
    if (!entityInfo || entityInfo.PrimaryKeys.length === 0) {
      return value.trim().length > 0;
    }
    if (entityInfo.PrimaryKeys.length === 1) {
      return entityInfo.PrimaryKeys.every((pk) => this.isValidKeyValueForSqlType(pk.Type, value));
    }
    const parsed = CompositeKey.FromURLSegment(entityInfo, value);
    return parsed.KeyValuePairs.length === entityInfo.PrimaryKeys.length
      && parsed.KeyValuePairs.every((pair, idx) =>
        this.isValidKeyValueForSqlType(entityInfo.PrimaryKeys[idx]?.Type, pair.Value),
      );
  }

  private isValidKeyValueForSqlType(sqlType: string | undefined, value: unknown): boolean {
    if (value === null || value === undefined) return false;
    const normalized = (sqlType ?? '').trim().toLowerCase();
    if (normalized === 'uniqueidentifier' || normalized === 'uuid') {
      return typeof value === 'string' && IsValidUUID(value.trim());
    }
    if (
      normalized === 'int' || normalized === 'integer' || normalized === 'bigint' ||
      normalized === 'smallint' || normalized === 'tinyint' || normalized === 'decimal' ||
      normalized === 'numeric' || normalized === 'float' || normalized === 'real' ||
      normalized === 'money' || normalized === 'smallmoney'
    ) {
      const n = typeof value === 'number' ? value : Number(String(value).trim());
      return Number.isFinite(n);
    }
    return String(value).trim().length > 0;
  }

  public OnOpenFullDashboard(panel: GridDetailDashboardPanelConfig): void {
    const binding = this.ResolveDashboardBinding(panel);
    if (binding.BlockedReason) return;
    this.DrilldownNavigateRequested.emit(
      new DataViewerDrilldownNavigateEventArgs(this, 'dashboard', {
        DashboardID: panel.dashboardId,
        DashboardName: this.GetPanelTitle(panel),
        BoundEntityName: panel.boundEntityName,
        BoundRecordKey: binding.SerializedRecordKey,
        Label: this.GetPanelTitle(panel),
      }),
    );
  }

  public OnDashboardOpenEntityRecord(event: DashboardDetailOpenEntityRecordEvent): void {
    if (!event.EntityName || !event.RecordKey) return;
    this.RelatedRecordOpenRequested.emit(
      new DataViewerRelatedRecordEventArgs(this, event.EntityName, event.RecordKey, '', false),
    );
  }

  public OnDashboardOpenNestedDashboard(event: DashboardDetailOpenDashboardEvent): void {
    if (!event.DashboardID) return;
    this.DrilldownNavigateRequested.emit(
      new DataViewerDrilldownNavigateEventArgs(this, 'dashboard', {
        DashboardID: event.DashboardID,
        BoundEntityName: event.BoundEntityName,
        BoundRecordKey: event.RecordKey,
      }),
    );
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
    panel: GridDetailRelatedViewPanelConfig | GridDetailRelatedQueryPanelConfig | GridDetailSelfHierarchyPanelConfig,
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
    if (panel.type === 'related-query') {
      const grain = state?.Schema ? AnalyzeDatasetGrain(state.Schema as IMJDatasetSchema) : null;
      const anchor = grain?.Anchors[0] ?? null;
      if (!anchor) {
        // Pure aggregated/computed query row has no authoritative MJ entity to open
        return;
      }
      const rawAnchorVal = event.Row?.[anchor.KeyField];
      const anchorKey = rawAnchorVal !== null && rawAnchorVal !== undefined ? String(rawAnchorVal).trim() : '';
      if (anchorKey.length === 0) {
        return;
      }
      this.RelatedRecordOpenRequested.emit(
        new DataViewerRelatedRecordEventArgs(this, anchor.EntityName, anchorKey, anchor.KeyField, false),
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
              fks: p.foreignKeyFields ?? null,
              pk: p.parentKeyField,
              pkVal: this.readField(p.parentKeyField || defaultPk),
              kind: p.relationshipKind ?? null,
              jv: p.joinView ?? null,
              jjf: p.joinEntityJoinField ?? null,
              jif: p.joinEntityInverseJoinField ?? null,
              eid: p.entityIdField ?? null,
              peid: p.parentEntityId ?? null,
              kb: p.keyBindings?.map((b) => ({ c: b.childField, p: b.parentField, v: this.readField(b.parentField) })) ?? null,
              fb: p.filterBindings?.map((b) => ({
                tf: b.targetField,
                op: b.op,
                s: b.source,
                v: b.source === 'row-field' && b.parentField
                  ? this.readField(b.parentField)
                  : b.source === 'parent-param' && b.parentParam
                    ? this.parentQueryParameters?.[b.parentParam]
                    : b.staticValue ?? null,
                dg: b.dateGranularity ?? null,
                mn: b.matchNullAsIsNull ?? null,
              })) ?? null,
              sv: p.savedViewId ?? null,
              vt: p.viewType ?? null,
              max: p.maxRows ?? null,
            }
          : p.type === 'related-query'
            ? {
                id: p.id,
                t: p.type,
                qid: p.queryId,
                vt: p.viewType ?? null,
                max: p.maxRows ?? null,
                pb: p.parameterBindings.map((b) => ({
                  p: b.parameterName,
                  s: b.source,
                  v: b.source === 'row-field' && b.parentField
                    ? this.readField(b.parentField)
                    : b.source === 'parent-param' && b.parentParam
                      ? this.parentQueryParameters?.[b.parentParam]
                      : b.staticValue ?? null,
                  tr: b.transform ?? null,
                  dg: b.dateGranularity ?? null,
                  req: b.required ?? null,
                })),
                sp: p.staticParameters ?? null,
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
            : p.type === 'form-contribution'
              ? {
                  id: p.id,
                  t: p.type,
                  ck: p.contributionKey ?? null,
                  rk: p.registrationKey ?? null,
                  rid: p.rowId ?? null,
                  src: p.source ?? null,
                  chrome: Boolean(p.showChrome),
                  ea: p.entityAnchor ? { e: p.entityAnchor.entityName, k: p.entityAnchor.keyField, v: this.readField(p.entityAnchor.keyField) } : null,
                }
              : p.type === 'dashboard'
                ? {
                    id: p.id,
                    t: p.type,
                    did: p.dashboardId,
                    be: p.boundEntityName,
                    fk: p.sourceForeignKeyField ?? null,
                    fkVal: p.sourceForeignKeyField ? this.readField(p.sourceForeignKeyField) : null,
                    ea: p.entityAnchor
                      ? { e: p.entityAnchor.entityName, k: p.entityAnchor.keyField, v: this.readField(p.entityAnchor.keyField) }
                      : null,
                    pb: p.propertyBindings
                      ? Object.entries(p.propertyBindings).map(([prop, field]) => [prop, field, this.readField(field)])
                      : null,
                    rec: !p.sourceForeignKeyField && !p.entityAnchor ? (this.record ?? null) : null,
                    vd: this.EffectiveVisitedDashboardIds,
                  }
              : { id: p.id, t: p.type },
      ),
    );
    return `${parentEntity}|${this.rowKey}|${this.EffectiveMaxDepth}|${this.ancestorKeys.join(',')}|${panelKey}`;
  }

  private rebuildAndLoad(): void {
    this.dashboardBindingCache.clear();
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
    this.contributionRowCounts.clear();
    const generation = ++this.loadGeneration;

    for (const panel of panels) {
      if (panel.type === 'related-view' || panel.type === 'self-hierarchy') {
        const shouldLoadNow = this.EffectiveLayout === 'stacked' || panel.id === this.ActiveTabId;
        this.initializeQueryPanelState(panel);
        if (shouldLoadNow) {
          void this.loadQueryPanel(panel, generation);
        }
      } else if (panel.type === 'related-query') {
        const shouldLoadNow = this.EffectiveLayout === 'stacked' || panel.id === this.ActiveTabId;
        this.initializeRelatedQueryPanelState(panel);
        if (shouldLoadNow) {
          void this.loadRelatedQueryPanel(panel, generation);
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
    const initialViewType: BuiltInViewTypeName =
      panel.type === 'related-view' && panel.viewType && panel.viewType !== 'inherit'
        ? panel.viewType
        : 'Grid';
    this.panelStates.set(panel.id, {
      Loading: false,
      Loaded: false,
      Error: null,
      Rows: [],
      Schema: null,
      BlockedReason: guard?.Reason ?? null,
      BlockedMessage: guard?.Message ?? null,
      DisplayConfig: null,
      EffectiveViewType: initialViewType,
      SavedViewName: null,
      ProvenanceSummary: null,
      ResolvedQueryId: null,
      ResolvedQueryName: null,
      CompiledParameters: null,
      CompiledFilter: null,
      ChildAncestorKeys: this.NextAncestorKeys,
    });
  }

  private initializeRelatedQueryPanelState(panel: GridDetailRelatedQueryPanelConfig): void {
    const validation = ValidateRelatedQueryPanelConfig(panel);
    let blockedReason: DetailPanelBlockedReason | null = null;
    let blockedMessage: string | null = null;
    if (!validation.Valid) {
      blockedReason = 'invalid-config';
      blockedMessage = validation.Errors.join(' ');
    } else if (!this.nestedViewerType) {
      blockedReason = 'viewer-unavailable';
    } else if (this.ancestorKeys.length >= this.EffectiveMaxDepth) {
      blockedReason = 'max-depth';
    }
    this.panelStates.set(panel.id, {
      Loading: false,
      Loaded: false,
      Error: null,
      Rows: [],
      Schema: null,
      BlockedReason: blockedReason,
      BlockedMessage: blockedMessage,
      DisplayConfig: null,
      EffectiveViewType:
        panel.viewType && panel.viewType !== 'inherit'
          ? (NormalizeBuiltInViewTypeName(panel.viewType) ?? 'Grid')
          : 'Grid',
      SavedViewName: null,
      ProvenanceSummary: null,
      ResolvedQueryId: panel.queryId,
      ResolvedQueryName: panel.queryName ?? null,
      CompiledParameters: null,
      CompiledFilter: null,
      ChildAncestorKeys: this.NextAncestorKeys,
    });
  }

  private resolveTrustedJoinPanel(
    panel: GridDetailRelatedViewPanelConfig,
  ):
    | { Ok: true; EffectivePanel: GridDetailRelatedViewPanelConfig; JoinViewSchema: string | null }
    | { Ok: false; Error: string } {
    if (panel.relationshipKind !== 'many-to-many' && !panel.joinView?.trim()) {
      return { Ok: true, EffectivePanel: panel, JoinViewSchema: null };
    }
    const rawJoinView = panel.joinView?.trim() ?? '';
    const joinField = panel.joinEntityJoinField?.trim() ?? '';
    const inverseField = panel.joinEntityInverseJoinField?.trim() ?? '';
    if (!rawJoinView || !joinField || !inverseField) {
      return { Ok: false, Error: 'Many-to-many related view is missing joinView or join field metadata.' };
    }

    const provider = this.ProviderToUse;
    const entities = provider?.Entities ?? [];
    if (entities.length === 0) {
      return { Ok: false, Error: 'Many-to-many join view cannot be verified without entity metadata.' };
    }

    const dotIdx = rawJoinView.indexOf('.');
    const reqSchema =
      dotIdx >= 0 ? rawJoinView.slice(0, dotIdx).replace(/^[\["]|[\]"]$/g, '').toLowerCase() : null;
    const reqView = (dotIdx >= 0 ? rawJoinView.slice(dotIdx + 1) : rawJoinView)
      .replace(/^[\["]|[\]"]$/g, '')
      .toLowerCase();

    const joinEntity = entities.find((e) => {
      if (e.BaseView?.trim().toLowerCase() !== reqView) return false;
      if (reqSchema && e.SchemaName?.trim().toLowerCase() !== reqSchema) return false;
      return true;
    });
    if (!joinEntity) {
      return { Ok: false, Error: `Many-to-many join view "${rawJoinView}" is not a registered entity view.` };
    }

    const user = provider?.CurrentUser;
    if (!user) {
      return { Ok: false, Error: `User context is required to verify permissions on join entity "${joinEntity.Name}".` };
    }
    try {
      if (!joinEntity.GetUserPermisions(user)?.CanRead) {
        return { Ok: false, Error: `You do not have permission to read join entity "${joinEntity.Name}".` };
      }
    } catch {
      return { Ok: false, Error: `Unable to verify read permission on join entity "${joinEntity.Name}".` };
    }
    const subqueryCheck = IsEntityRestrictedForClientSubquery(joinEntity, user);
    if (subqueryCheck.Restricted) {
      return { Ok: false, Error: subqueryCheck.Reason ?? `Join entity "${joinEntity.Name}" cannot be queried via a client subquery.` };
    }

    const hasJoinField = joinEntity.Fields?.some((f) => f.Name.toLowerCase() === joinField.toLowerCase());
    const hasInverseField = joinEntity.Fields?.some((f) => f.Name.toLowerCase() === inverseField.toLowerCase());
    if (!hasJoinField || !hasInverseField) {
      return { Ok: false, Error: `Configured M:N join columns are not valid fields on "${joinEntity.Name}".` };
    }

    const trustedPanel: GridDetailRelatedViewPanelConfig = {
      ...panel,
      joinView: joinEntity.BaseView,
    };
    return {
      Ok: true,
      EffectivePanel: trustedPanel,
      JoinViewSchema: joinEntity.SchemaName?.trim() || null,
    };
  }

  private buildFilterOptions(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
    defaultPk: string,
    trustedJoinSchema: string | null = null,
  ): ChildFilterBuildOptions | undefined {
    if (panel.type !== 'related-view') {
      return undefined;
    }
    const provider = this.ProviderToUse;
    const parentEntity = this.schema?.Name ? provider?.EntityByName(this.schema.Name) : undefined;

    if (panel.relationshipKind === 'polymorphic' || Boolean(panel.entityIdField?.trim())) {
      const parentEntityId = panel.parentEntityId?.trim() || parentEntity?.ID || '';
      const parentKeyField = panel.parentKeyField?.trim() || defaultPk;
      const candidates = BuildPolymorphicRecordIdCandidates(parentEntity, this.record, parentKeyField);
      return {
        ParentEntityId: parentEntityId || null,
        PolymorphicRecordIds: candidates.length > 0 ? candidates : null,
      };
    }

    if (trustedJoinSchema) {
      return { JoinViewSchema: trustedJoinSchema };
    }

    return undefined;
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
    let effectivePanel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig = panel;
    let trustedSchema: string | null = null;
    if (panel.type === 'related-view' && !(panel.filterBindings && panel.filterBindings.length > 0)) {
      const joinCheck = this.resolveTrustedJoinPanel(panel);
      if (!joinCheck.Ok) {
        return { Reason: 'invalid-config', Message: joinCheck.Error };
      }
      effectivePanel = joinCheck.EffectivePanel;
      trustedSchema = joinCheck.JoinViewSchema;
    }
    const compiled = this.buildCrossPlatformFilter(effectivePanel, trustedSchema);
    if (!compiled.Ok) {
      return { Reason: compiled.Reason, Message: compiled.Error };
    }
    return null;
  }

  private buildCrossPlatformFilter(
    panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
    precheckedJoinSchema?: string | null,
  ): { Ok: true; Filter: PlatformSQL; ProvenanceSummary: string } | { Ok: false; Reason: 'missing-key' | 'invalid-config' | 'fls-denied'; Error: string } {
    let effectivePanel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig = panel;
    let trustedSchema: string | null = precheckedJoinSchema ?? null;
    if (panel.type === 'related-view' && precheckedJoinSchema === undefined && !(panel.filterBindings && panel.filterBindings.length > 0)) {
      const joinCheck = this.resolveTrustedJoinPanel(panel);
      if (!joinCheck.Ok) {
        return { Ok: false, Reason: 'invalid-config', Error: joinCheck.Error };
      }
      effectivePanel = joinCheck.EffectivePanel;
      trustedSchema = joinCheck.JoinViewSchema;
    }
    const defaultPk = ResolvePrimaryKeyField(this.schema);
    const filterOptions = this.buildFilterOptions(effectivePanel, defaultPk, trustedSchema);
    const provider = this.ProviderToUse;
    const parentEntity = provider && this.schema?.Name ? provider.EntityByName(this.schema.Name) : undefined;
    const targetName = panel.type === 'related-view' ? panel.relatedEntityName : this.schema?.Name;
    const relatedEntity = provider && targetName ? provider.EntityByName(targetName) : undefined;

    return CompileViewFilterBindings(effectivePanel, this.record, {
      ParentQueryParameters: this.parentQueryParameters,
      SourceSchema: this.schema,
      DefaultParentKeyField: defaultPk,
      ChildFilterOptions: filterOptions,
      ParentEntity: parentEntity ?? null,
      RelatedEntity: relatedEntity ?? null,
    });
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

      let effectiveViewType: BuiltInViewTypeName =
        panel.type === 'related-view' && panel.viewType && panel.viewType !== 'inherit'
          ? panel.viewType
          : 'Grid';
      let savedViewIdToRun: string | undefined;
      let savedDisplayConfig: IDisplayConfiguration | null = null;
      let savedViewName: string | null = null;

      if (panel.type === 'related-view' && panel.savedViewId?.trim()) {
        const resolvedSaved = await ResolveSavedViewDetailConfig(
          panel.savedViewId,
          provider,
          provider.CurrentUser,
        );
        if (this.destroyed || generation !== this.loadGeneration) {
          return;
        }
        if (!resolvedSaved) {
          state.Error = 'Saved view is unavailable or you do not have permission to view it.';
          state.Loading = false;
          state.Loaded = true;
          this.cdr.markForCheck();
          return;
        }
        if (!entityInfo) {
          state.Error = `Cannot verify saved view "${resolvedSaved.ViewName}" because metadata for "${entityName}" is unavailable.`;
          state.Loading = false;
          state.Loaded = true;
          this.cdr.markForCheck();
          return;
        }
        if (!UUIDsEqual(resolvedSaved.EntityID, entityInfo.ID)) {
          state.Error = `Saved view "${resolvedSaved.ViewName}" belongs to a different entity and cannot be used for ${entityName}.`;
          state.Loading = false;
          state.Loaded = true;
          this.cdr.markForCheck();
          return;
        }
        savedViewIdToRun = resolvedSaved.ViewID;
        savedViewName = resolvedSaved.ViewName;
        savedDisplayConfig = resolvedSaved.DisplayConfiguration;
        if (!panel.viewType || panel.viewType === 'inherit') {
          effectiveViewType = resolvedSaved.ViewTypeName;
        }
      }

      const rv = RunView.FromMetadataProvider(provider);
      const nestedDetailRefFields = CollectDisplayConfigRequiredFields([panel.type === 'related-view' ? panel.masterDetail : null, savedDisplayConfig]);
      const needsAllFieldsForSavedView = Boolean(
        savedViewIdToRun && entityInfo && (effectiveViewType !== 'Grid' || nestedDetailRefFields.length > 0),
      );
      const deniedNestedFields = new Set(
        Array.from(
          entityInfo && provider.CurrentUser && typeof entityInfo.GetEffectiveDeniedReadFields === 'function'
            ? entityInfo.GetEffectiveDeniedReadFields(provider.CurrentUser)
            : [],
        ).map((f) => f.trim().toLowerCase()),
      );
      const result = await rv.RunView<DisplayRecord>({
        EntityName: entityName,
        ...(savedViewIdToRun ? { ViewID: savedViewIdToRun } : {}),
        ...(needsAllFieldsForSavedView && entityInfo
          ? {
              Fields: entityInfo.Fields
                .filter((f) => !f.IsBinaryFieldType && !deniedNestedFields.has(f.Name.trim().toLowerCase()))
                .map((f) => f.Name),
            }
          : {}),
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
      state.EffectiveViewType = effectiveViewType;
      state.SavedViewName = savedViewName;
      state.CompiledFilter = filterBuild.Filter;
      state.ProvenanceSummary =
        panel.type === 'related-view' && panel.filterBindings && panel.filterBindings.length > 0
          ? filterBuild.ProvenanceSummary
          : null;
      state.DisplayConfig = this.buildNestedDisplayConfig(panel, effectiveViewType, savedDisplayConfig);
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

  private async loadRelatedQueryPanel(
    panel: GridDetailRelatedQueryPanelConfig,
    generation: number,
  ): Promise<void> {
    const state = this.panelStates.get(panel.id);
    if (!state || state.BlockedReason) {
      return;
    }
    const provider = this.ProviderToUse;
    if (!provider) {
      state.Error = 'Unable to resolve metadata provider for related query.';
      state.Loading = false;
      state.Loaded = true;
      this.cdr.markForCheck();
      return;
    }

    state.Loading = true;
    state.Error = null;
    this.cdr.markForCheck();

    try {
      let blockedMsg: string | null = null;
      const resolvedQuery = await ResolveAccessibleQueryDetailConfig(panel.queryId, provider, provider.CurrentUser, {
        OnBlocked: (_reason, msg) => {
          blockedMsg = msg;
        },
      });
      if (this.destroyed || generation !== this.loadGeneration) {
        return;
      }
      if (!resolvedQuery) {
        state.Error = blockedMsg ?? 'Related query is unavailable or you do not have permission to run it.';
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }

      const compiled = CompileQueryBindings(panel, this.record, resolvedQuery.Parameters, {
        ParentQueryParameters: this.parentQueryParameters,
        DeniedFieldNames: GetDeniedFieldSet(this.schema),
        SourceSchema: this.schema,
      });
      if (!compiled.Ok) {
        state.BlockedReason = compiled.Reason;
        state.BlockedMessage = compiled.Error;
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }

      if (WouldCreateTargetCycle(this.ancestorKeys, 'query', resolvedQuery.QueryID, compiled.BindingFingerprint)) {
        state.BlockedReason = 'cycle';
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }
      if (!CanExpandTargetFurther(this.ancestorKeys, 'query', resolvedQuery.QueryID, compiled.BindingFingerprint, this.masterDetail.maxDepth)) {
        state.BlockedReason = 'max-depth';
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }

      const maxRows = Math.min(Math.max(1, Math.floor(panel.maxRows ?? DEFAULT_DETAIL_PANEL_MAX_ROWS)), MAX_DETAIL_PANEL_ROWS);
      const result = await this.RunQueryToUse.RunQuery({
        QueryID: resolvedQuery.QueryID,
        Parameters: compiled.Parameters,
        MaxRows: maxRows,
        CacheLocal: true,
      });

      if (this.destroyed || generation !== this.loadGeneration) {
        return;
      }
      if (!result.Success) {
        state.Error = result.ErrorMessage || `Failed to execute query "${resolvedQuery.QueryName}".`;
        state.Loading = false;
        state.Loaded = true;
        this.cdr.markForCheck();
        return;
      }

      const rows: DisplayRecord[] = Array.isArray(result.Results) ? (result.Results as DisplayRecord[]) : [];
      const childSchema = resolvedQuery.QueryInfo
        ? QuerySchemaAdapter.FromQuery(resolvedQuery.QueryInfo, {
            Provider: provider,
            User: provider.CurrentUser,
            SampleRows: rows,
          })
        : InferDatasetSchema(rows, resolvedQuery.QueryName);

      const effectiveViewType: BuiltInViewTypeName =
        !panel.viewType || panel.viewType === 'inherit'
          ? resolvedQuery.ViewTypeName
          : (NormalizeBuiltInViewTypeName(panel.viewType) ?? 'Grid');

      state.Rows = rows;
      state.Schema = childSchema;
      state.EffectiveViewType = effectiveViewType;
      state.ResolvedQueryId = resolvedQuery.QueryID;
      state.ResolvedQueryName = resolvedQuery.QueryName;
      state.CompiledParameters = compiled.Parameters;
      state.ProvenanceSummary = compiled.ResolvedSummary;
      state.ChildAncestorKeys = BuildNextTargetAncestorKeys(
        this.ancestorKeys,
        'query',
        resolvedQuery.QueryID,
        compiled.BindingFingerprint,
      );
      state.DisplayConfig = this.buildNestedDisplayConfig(panel, effectiveViewType, resolvedQuery.DisplayConfiguration);
      state.Loading = false;
      state.Loaded = true;
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || generation !== this.loadGeneration) {
        return;
      }
      state.Error = err instanceof Error ? err.message : 'Unexpected error executing related query.';
      state.Loading = false;
      state.Loaded = true;
      this.cdr.markForCheck();
    }
  }

  private buildNestedDisplayConfig(
    panel: GridDetailRelatedViewPanelConfig | GridDetailRelatedQueryPanelConfig | GridDetailSelfHierarchyPanelConfig,
    effectiveViewType: BuiltInViewTypeName = 'Grid',
    savedDisplayConfig: IDisplayConfiguration | null = null,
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

    const baseEntries = Array.isArray(savedDisplayConfig?.viewTypeConfigs)
      ? savedDisplayConfig.viewTypeConfigs.map((entry) => ({
          viewTypeId: entry.viewTypeId,
          config: { ...(entry.config ?? {}) },
        }))
      : [];

    const matchIndex = baseEntries.findIndex((entry) => {
      const normalized = NormalizeBuiltInViewTypeName(entry.viewTypeId);
      return normalized === effectiveViewType || entry.viewTypeId === effectiveViewType;
    });

    const existingConfig = matchIndex >= 0 ? baseEntries[matchIndex].config : {};
    const mergedTargetConfig: Record<string, unknown> = {
      ...existingConfig,
      ...(effectiveViewType === 'Grid' ? { showToolbar: false, showColumnFilters: false } : {}),
      ...(panel.displayConfig ?? {}),
      ...(panel.masterDetail ? { masterDetail: panel.masterDetail } : {}),
    };

    if (matchIndex >= 0) {
      baseEntries[matchIndex] = {
        viewTypeId: baseEntries[matchIndex].viewTypeId,
        config: mergedTargetConfig,
      };
    } else {
      baseEntries.push({
        viewTypeId: effectiveViewType,
        config: mergedTargetConfig,
      });
    }

    return {
      ...(savedDisplayConfig ?? {}),
      viewTypeConfigs: baseEntries,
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
