import { Directive, EventEmitter, Input, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
  BuiltInViewTypeName,
  DisplayRecord,
  IDatasetSchema,
  IUniversalDisplaySettings,
} from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { IDataRenderer } from '../contracts/data-renderer.contracts';
import type {
  DataViewerCellEditEventArgs,
  DataViewerDataRequest,
  DataViewerDrilldownRequest,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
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
 * Centralizes strict PascalCase inputs/outputs, FLS projection, universal field overrides,
 * and synchronous `MJCancellableEventArgs` emission.
 */
@Directive()
export abstract class BaseDataRendererComponent<TConfig = Record<string, unknown>>
  implements IDataRenderer<TConfig>
{
  public abstract readonly ViewTypeName: BuiltInViewTypeName | string;

  private _schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private _data: DisplayRecord[] = [];
  private _universalSettings: IUniversalDisplaySettings | null = null;
  private _config: TConfig = {} as TConfig;
  private _selectedKeys: string[] = [];

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null) {
    this._schema = value ?? null;
    this.OnRendererInputsChanged();
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this._schema;
  }

  @Input()
  public set Data(value: DisplayRecord[]) {
    this._data = value ? [...value] : [];
    this.OnRendererInputsChanged();
  }
  public get Data(): DisplayRecord[] {
    return this._data;
  }

  @Input()
  public set UniversalSettings(value: IUniversalDisplaySettings | null) {
    this._universalSettings = value ?? null;
    this.OnRendererInputsChanged();
  }
  public get UniversalSettings(): IUniversalDisplaySettings | null {
    return this._universalSettings;
  }

  @Input()
  public set Config(value: TConfig) {
    this._config = value ?? ({} as TConfig);
    this.OnRendererInputsChanged();
  }
  public get Config(): TConfig {
    return this._config;
  }

  @Input()
  public set SelectedKeys(value: string[]) {
    this._selectedKeys = value ? [...value] : [];
    this.OnRendererInputsChanged();
  }
  public get SelectedKeys(): string[] {
    return this._selectedKeys;
  }

  @Input() public Provider: IMetadataProvider | null = null;
  @Input() public ReadOnly: boolean = false;
  @Input() public Loading: boolean = false;
  @Input() public TotalRowCount: number = 0;
  @Input() public AriaLabel: string = 'Data view';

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
  @Output() public readonly BeforeLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly BeforeLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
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
  @Output() public readonly SelectionChange = new EventEmitter<string[]>();
  @Output() public readonly DrilldownRequested = new EventEmitter<DataViewerDrilldownRequest>();
  @Output() public readonly DataRequest = new EventEmitter<DataViewerDataRequest>();
  @Output() public readonly ConfigureRequested = new EventEmitter<void>();
  @Output() public readonly CreateRecordRequested = new EventEmitter<void>();

  /** Effective schema after applying `universalSettings.fieldOverrides`. */
  protected get EffectiveSchema(): IDatasetSchema | null {
    return ApplyFieldOverridesToSchema(this._schema, this._universalSettings?.fieldOverrides);
  }

  /** Rows masked against FLS-denied fields. */
  protected get SafeRows(): DisplayRecord[] {
    return ProjectRowsForFLS(this._data, this._schema);
  }

  /** Lowercase set of FLS-denied field names. */
  protected get DeniedFieldNames(): Set<string> {
    return CollectDeniedFieldNames(this._schema);
  }

  /** Resolved primary key column name for L1A widgets. */
  protected get RowKeyField(): string {
    return ResolvePrimaryKeyField(this._schema);
  }

  /** Resolved display title column name for L1A widgets. */
  protected get TitleField(): string {
    return ResolveTitleField(this.EffectiveSchema);
  }

  /** Builds a composite-safe row key string. */
  protected GetRowKey(row: DisplayRecord, index: number = 0): string {
    return BuildRowKey(row, this._schema, index);
  }

  /** Synchronous FLS + ReadOnly gate checking whether a field can be mutated. */
  protected CanMutateField(fieldName: string | null | undefined): boolean {
    return CanMutateDatasetField(this._schema, fieldName, this.ReadOnly);
  }

  /** Extension hook invoked whenever any core `@Input()` setter updates. */
  protected OnRendererInputsChanged(): void {
    // Subclasses override to recompute L1A view models.
  }

  /** Imperative refresh hook (override when subclass wraps a stateful L1A widget). */
  public Refresh(): void {
    this.OnRendererInputsChanged();
  }
}
