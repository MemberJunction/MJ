import { ChangeDetectorRef, Directive, EventEmitter, Input, Output, inject } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
  BuiltInViewTypeName,
  DisplayRecord,
  IDatasetSchema,
  IFieldDisplayOverride,
  IUniversalDisplaySettings,
} from '@memberjunction/display-core';
import { ResolveSmartDisplayDefaults } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { IDataRenderer } from '../contracts/data-renderer.contracts';
import type {
  DataViewerCellEditEventArgs,
  DataViewerDataRequest,
  DataViewerDrilldownNavigateEventArgs,
  DataViewerDrilldownRequest,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
  DataViewerRowExpandEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
} from '../contracts/data-viewer.events';
import {
  ApplyFieldOverridesToSchema,
  BuildRowKey,
  CanMutateDatasetField,
  CollectDeniedFieldNames,
  ProjectRowsForFLS,
  ResolvePrimaryKeyField,
  ResolveTitleField,
} from '../helpers';

/**
 * Shared abstract base directive for all 13 L2A `IDataRenderer<TConfig>` implementations.
 * Centralizes strict PascalCase inputs/outputs, memoized FLS projection, universal field
 * overrides, OnPush change-detection marking, and synchronous `MJCancellableEventArgs` emission.
 */
@Directive()
export abstract class BaseDataRendererComponent<TConfig = Record<string, unknown>>
  implements IDataRenderer<TConfig>
{
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });

  public abstract readonly ViewTypeName: BuiltInViewTypeName | string;

  private _schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private _data: DisplayRecord[] = [];
  private _universalSettings: IUniversalDisplaySettings | null = null;
  private _config: TConfig = {} as TConfig;
  private _selectedKeys: string[] = [];
  private _provider: IMetadataProvider | null = null;
  private _readOnly: boolean = false;
  private _loading: boolean = false;
  private _totalRowCount: number = 0;
  private _ariaLabel: string = 'Data view';
  private _nestingDepth: number = 0;
  private _ancestorKeys: readonly string[] = [];

  private cachedEffectiveSchema: IDatasetSchema | null = null;
  private cachedSafeRows: DisplayRecord[] = [];
  private cachedDeniedFieldNames: Set<string> = new Set();
  private cachedRowKeyField: string = 'ID';
  private cachedTitleField: string = 'ID';

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null) {
    this._schema = value ?? null;
    this.recomputeDerivedState();
    this.notifyInputsChanged();
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this._schema;
  }

  @Input()
  public set Data(value: DisplayRecord[]) {
    this._data = value ? [...value] : [];
    this.cachedSafeRows = ProjectRowsForFLS(this._data, this._schema);
    this.notifyInputsChanged();
  }
  public get Data(): DisplayRecord[] {
    return this._data;
  }

  @Input()
  public set UniversalSettings(value: IUniversalDisplaySettings | null) {
    this._universalSettings = value ?? null;
    this.cachedEffectiveSchema = ApplyFieldOverridesToSchema(
      this._schema,
      this._universalSettings?.fieldOverrides,
    );
    const smartDefaults = ResolveSmartDisplayDefaults(
      this.cachedEffectiveSchema,
      this.cachedDeniedFieldNames,
      this.cachedSafeRows,
    );
    this.cachedTitleField = smartDefaults.TitleField ?? ResolveTitleField(this.cachedEffectiveSchema);
    this.notifyInputsChanged();
  }
  public get UniversalSettings(): IUniversalDisplaySettings | null {
    return this._universalSettings;
  }

  @Input()
  public set Config(value: TConfig) {
    this._config = value ?? ({} as TConfig);
    this.notifyInputsChanged();
  }
  public get Config(): TConfig {
    return this._config;
  }

  @Input()
  public set SelectedKeys(value: string[]) {
    this._selectedKeys = value ? [...value] : [];
    this.notifyInputsChanged();
  }
  public get SelectedKeys(): string[] {
    return this._selectedKeys;
  }

  @Input()
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value ?? null;
    this.MarkForCheck();
  }
  public get Provider(): IMetadataProvider | null {
    return this._provider;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    const next = Boolean(value);
    if (next === this._readOnly) {
      return;
    }
    this._readOnly = next;
    this.notifyInputsChanged();
  }
  public get ReadOnly(): boolean {
    return this._readOnly;
  }

  @Input()
  public set Loading(value: boolean) {
    const next = Boolean(value);
    if (next === this._loading) {
      return;
    }
    this._loading = next;
    this.MarkForCheck();
  }
  public get Loading(): boolean {
    return this._loading;
  }

  @Input()
  public set TotalRowCount(value: number) {
    const next = value ?? 0;
    if (next === this._totalRowCount) {
      return;
    }
    this._totalRowCount = next;
    this.MarkForCheck();
  }
  public get TotalRowCount(): number {
    return this._totalRowCount;
  }

  @Input()
  public set NestingDepth(value: number) {
    const next = Math.max(0, Math.floor(Number(value) || 0));
    if (next === this._nestingDepth) {
      return;
    }
    this._nestingDepth = next;
    this.MarkForCheck();
  }
  public get NestingDepth(): number {
    return this._nestingDepth;
  }

  @Input()
  public set AncestorKeys(value: readonly string[] | null | undefined) {
    this._ancestorKeys = value ? [...value] : [];
    this.MarkForCheck();
  }
  public get AncestorKeys(): readonly string[] {
    return this._ancestorKeys;
  }

  private _parentQueryParameters: Record<string, unknown> | null = null;
  @Input()
  public set ParentQueryParameters(value: Record<string, unknown> | null | undefined) {
    this._parentQueryParameters = value ? { ...value } : null;
    this.MarkForCheck();
  }
  public get ParentQueryParameters(): Record<string, unknown> | null {
    return this._parentQueryParameters;
  }

  @Input()
  public set AriaLabel(value: string) {
    const next = value ?? 'Data view';
    if (next === this._ariaLabel) {
      return;
    }
    this._ariaLabel = next;
    this.MarkForCheck();
  }
  public get AriaLabel(): string {
    return this._ariaLabel;
  }

  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public set AriaLabelledBy(value: string | undefined) {
    if (value === this._ariaLabelledBy) {
      return;
    }
    this._ariaLabelledBy = value;
    this.MarkForCheck();
  }
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }

  @Input()
  public set Summary(value: string | undefined) {
    if (value === this._summary) {
      return;
    }
    this._summary = value;
    this.MarkForCheck();
  }
  public get Summary(): string | undefined {
    return this._summary;
  }

  @Input()
  public set HideTableToggle(value: boolean) {
    const next = Boolean(value);
    if (next === this._hideTableToggle) {
      return;
    }
    this._hideTableToggle = next;
    this.MarkForCheck();
  }
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }

  @Output() public readonly BeforeRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly AfterRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly BeforeRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly AfterRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly BeforeRowExpand = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly AfterRowExpand = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly BeforeRowCollapse = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly AfterRowCollapse = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly BeforeCellEdit = new EventEmitter<DataViewerCellEditEventArgs>();
  @Output() public readonly AfterCellEdit = new EventEmitter<DataViewerCellEditEventArgs>();
  @Output() public readonly BeforeTaskReschedule = new EventEmitter<DataViewerTaskRescheduleEventArgs>();
  @Output() public readonly AfterTaskReschedule = new EventEmitter<DataViewerTaskRescheduleEventArgs>();
  @Output() public readonly BeforeTaskResize = new EventEmitter<DataViewerTaskResizeEventArgs>();
  @Output() public readonly AfterTaskResize = new EventEmitter<DataViewerTaskResizeEventArgs>();
  @Output() public readonly BeforeProgressChange = new EventEmitter<DataViewerProgressChangeEventArgs>();
  @Output() public readonly AfterProgressChange = new EventEmitter<DataViewerProgressChangeEventArgs>();
  @Output() public readonly BeforeLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly BeforeLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly BeforeQuickCreate = new EventEmitter<DataViewerQuickCreateEventArgs>();
  @Output() public readonly AfterQuickCreate = new EventEmitter<DataViewerQuickCreateEventArgs>();
  @Output() public readonly BeforeCardMove = new EventEmitter<DataViewerKanbanMoveEventArgs>();
  @Output() public readonly AfterCardMove = new EventEmitter<DataViewerKanbanMoveEventArgs>();
  @Output() public readonly BeforeNodeReparent = new EventEmitter<DataViewerNodeReparentEventArgs>();
  @Output() public readonly AfterNodeReparent = new EventEmitter<DataViewerNodeReparentEventArgs>();
  @Output() public readonly BeforeEventMove = new EventEmitter<DataViewerEventMoveEventArgs>();
  @Output() public readonly AfterEventMove = new EventEmitter<DataViewerEventMoveEventArgs>();
  @Output() public readonly BeforeEventResize = new EventEmitter<DataViewerEventResizeEventArgs>();
  @Output() public readonly AfterEventResize = new EventEmitter<DataViewerEventResizeEventArgs>();
  @Output() public readonly BeforeRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() public readonly AfterRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() public readonly ConfigChange = new EventEmitter<TConfig>();
  @Output() public readonly FieldOverridesChange = new EventEmitter<IFieldDisplayOverride[]>();
  @Output() public readonly SelectionChange = new EventEmitter<string[]>();
  @Output() public readonly DrilldownRequested = new EventEmitter<DataViewerDrilldownRequest>();
  @Input() public AllowDrilldownNavigation?: boolean;
  @Output() public readonly DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();
  @Output() public readonly DataRequest = new EventEmitter<DataViewerDataRequest>();
  @Output() public readonly ConfigureRequested = new EventEmitter<void>();
  @Output() public readonly CreateRecordRequested = new EventEmitter<void>();

  /** Memoized effective schema after applying `universalSettings.fieldOverrides`. */
  protected get EffectiveSchema(): IDatasetSchema | null {
    return this.cachedEffectiveSchema;
  }

  /** Memoized rows masked against FLS-denied fields. */
  protected get SafeRows(): DisplayRecord[] {
    return this.cachedSafeRows;
  }

  /** Memoized lowercase set of FLS-denied field names. */
  protected get DeniedFieldNames(): Set<string> {
    return this.cachedDeniedFieldNames;
  }

  /** Resolved primary key column name for L1A widgets. */
  protected get RowKeyField(): string {
    return this.cachedRowKeyField;
  }

  /** Resolved display title column name for L1A widgets. */
  protected get TitleField(): string {
    return this.cachedTitleField;
  }

  /** Builds a composite-safe row key string. */
  protected GetRowKey(row: DisplayRecord, index: number = 0): string {
    return BuildRowKey(row, this._schema, index);
  }

  /** Synchronous FLS + ReadOnly gate checking whether a field can be mutated. */
  protected CanMutateField(fieldName: string | null | undefined): boolean {
    return CanMutateDatasetField(this._schema, fieldName, this._readOnly);
  }

  /** Marks this renderer's own OnPush view dirty. */
  protected MarkForCheck(): void {
    this.cdr?.markForCheck();
  }

  /** Extension hook invoked whenever any core `@Input()` setter updates. */
  protected OnRendererInputsChanged(): void {
    // Subclasses override to recompute L1A view models.
  }

  /** Imperative refresh hook (override when subclass wraps a stateful L1A widget). */
  public Refresh(): void {
    this.recomputeDerivedState();
    this.notifyInputsChanged();
  }

  private recomputeDerivedState(): void {
    this.cachedDeniedFieldNames = CollectDeniedFieldNames(this._schema);
    this.cachedEffectiveSchema = ApplyFieldOverridesToSchema(
      this._schema,
      this._universalSettings?.fieldOverrides,
    );
    this.cachedSafeRows = ProjectRowsForFLS(this._data, this._schema);
    this.cachedRowKeyField = ResolvePrimaryKeyField(this._schema);
    this.cachedTitleField = ResolveTitleField(this.cachedEffectiveSchema);
  }

  private notifyInputsChanged(): void {
    this.OnRendererInputsChanged();
    this.MarkForCheck();
  }
}
