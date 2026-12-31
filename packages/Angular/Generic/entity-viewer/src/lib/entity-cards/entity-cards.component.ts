import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
  ViewChild,
  ViewEncapsulation,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntityInfo, RunView } from '@memberjunction/core';
import type {
  CardTemplate as DisplayCardTemplate,
  CardsLayoutMode,
  CardsViewConfigSpec,
  DisplayRecord,
  IDatasetSchema,
  PivotNumberFormat,
} from '@memberjunction/display-core';
import {
  BuildCompositeKey,
  BuildPkString,
  ComputeFieldsList,
  EntitySchemaAdapter,
} from '@memberjunction/viewing-core';
import {
  MJCardGalleryComponent,
  type AfterCardActionEventArgs,
  type AfterCardOpenEventArgs,
  type AfterCardSelectEventArgs,
} from '@memberjunction/ng-card-gallery';
import type { CardTemplate, RecordOpenedEvent, RecordSelectedEvent } from '../types';

/** Converts entity-viewer camelCase {@link CardTemplate} to L0 PascalCase {@link DisplayCardTemplate}. */
function toDisplayCardTemplate(template: CardTemplate | null): DisplayCardTemplate | null {
  if (!template) {
    return null;
  }
  return {
    TitleFields: [...template.titleFields],
    SubtitleField: template.subtitleField,
    DescriptionField: template.descriptionField,
    DisplayFields: template.displayFields.map((field) => ({
      Name: field.name,
      Type: field.type,
      Label: field.label,
    })),
    ThumbnailFields: [...template.thumbnailFields],
    BadgeField: template.badgeField,
  };
}

/**
 * Thin L3A entity-aware wrapper over pure L1A `<mj-card-gallery>` (`@memberjunction/ng-card-gallery`).
 *
 * Preserves the public `<mj-entity-cards>` `@Input()`/`@Output()` contract (parent-managed
 * `[records]` or standalone `RunView.FromMetadataProvider` loading, `EntityInfo` schema bridging,
 * `CompositeKey` event payloads, and multi-select/copy-link outputs) while delegating all card
 * layout, rendering, filtering, highlighting, selection, and styling to `<mj-card-gallery>`.
 */
@Component({
  standalone: false,
  selector: 'mj-entity-cards',
  templateUrl: './entity-cards.component.html',
  styleUrls: ['./entity-cards.component.css'],
  encapsulation: ViewEncapsulation.None,
})
export class EntityCardsComponent extends BaseAngularComponent implements OnInit, OnChanges {
  @ViewChild(MJCardGalleryComponent) public Gallery?: MJCardGalleryComponent;

  constructor(private cdr: ChangeDetectorRef) {
    super();
  }

  /** The entity metadata for the records being displayed. */
  @Input() entity: EntityInfo | null = null;

  /** Pre-loaded records to display (when null, the component loads its own page via RunView). */
  @Input() records: Record<string, unknown>[] | null = null;

  /** Currently selected record primary key string. */
  @Input() selectedRecordId: string | null = null;

  /** Custom card template (optional — auto-inferred from schema when omitted). */
  @Input() CardTemplate: CardTemplate | null = null;

  /** @deprecated Use {@link CardTemplate}. */
  @Input()
  set cardTemplate(value: CardTemplate | null) {
    this.CardTemplate = value;
  }
  get cardTemplate(): CardTemplate | null { // case-violation-ok-legacy-back-compat: origin/next entity-cards public API back-compat
    return this.CardTemplate;
  }

  /** Map of record IDs to hidden field names that matched the active filter. */
  @Input() HiddenFieldMatches: Map<string, string> = new Map();

  /** @deprecated Use {@link HiddenFieldMatches}. */
  @Input()
  set hiddenFieldMatches(value: Map<string, string>) {
    this.HiddenFieldMatches = value;
  }
  get hiddenFieldMatches(): Map<string, string> { // case-violation-ok-legacy-back-compat: origin/next entity-cards public API back-compat
    return this.HiddenFieldMatches;
  }

  /** Active search/filter text forwarded to `<mj-card-gallery>` for highlighting. */
  @Input() filterText: string = '';

  /** Page size for standalone RunView loading. */
  @Input() pageSize: number = 100;

  /** Gallery layout mode: Magazine grid, Masonry waterfall, or Compact horizontal rows. */
  @Input() Layout: CardsLayoutMode = 'magazine';

  /** Optional prominent KPI metric field rendered on each card. */
  @Input() MetricField: string | null = null;

  /** Formatting applied to `MetricField`. */
  @Input() MetricFormat: PivotNumberFormat = 'compact';

  /** Show hover quick actions (Open, Copy Link) on each card. */
  @Input() ShowQuickActions: boolean = true;

  /** Enable multi-select checkboxes on cards. */
  @Input() EnableMultiSelect: boolean = false;

  /** Primary-key strings currently checked in multi-select mode. */
  @Input() MultiSelectedIds: ReadonlySet<string> = new Set();

  /** Emitted when a record card is selected. */
  @Output() recordSelected = new EventEmitter<RecordSelectedEvent>();

  /** Emitted when a record card is opened (double-click or Open action). */
  @Output() recordOpened = new EventEmitter<RecordOpenedEvent>();

  /** Emitted when a card's multi-select checkbox is toggled. */
  @Output() MultiSelectToggled = new EventEmitter<{
    Record: Record<string, unknown>;
    PkString: string;
    Selected: boolean;
  }>();

  /** Emitted when the user invokes the Copy Link quick action on a card. */
  @Output() CopyLinkRequested = new EventEmitter<{
    Record: Record<string, unknown>;
    PkString: string;
  }>();

  /** Loading indicator for standalone RunView fetches. */
  public isLoading: boolean = false;

  /** Derived dataset schema forwarded to `<mj-card-gallery>`. */
  public DatasetSchema: IDatasetSchema | null = null;

  /** Derived display template forwarded to `<mj-card-gallery>`. */
  public DisplayCardTemplate: DisplayCardTemplate | null = null;

  /** Derived config forwarded to `<mj-card-gallery>`. */
  public GalleryConfig: CardsViewConfigSpec = {};

  /** Derived selected key array forwarded to `<mj-card-gallery>`. */
  public SelectedKeys: string[] = [];

  private internalRecords: Record<string, unknown>[] = [];
  private standaloneMode: boolean = false;

  /** Effective records displayed by `<mj-card-gallery>`. */
  public get EffectiveRecords(): DisplayRecord[] {
    return (this.records ?? this.internalRecords) as DisplayRecord[];
  }

  /** Primary key field name for the current entity. */
  public get PrimaryKeyFieldName(): string {
    return this.entity?.PrimaryKeys?.[0]?.Name ?? 'ID';
  }

  /** Accessible label for the gallery region. */
  public get AriaLabel(): string {
    return this.entity?.DisplayNamePlural ?? this.entity?.Name ?? 'Card gallery';
  }

  /** Empty state message naming the entity when available. */
  public get EmptyMessage(): string {
    const plural = this.entity?.DisplayNamePlural ?? this.entity?.Name;
    return plural ? `No ${plural} to display` : 'No records to display';
  }

  /** Stable row-key resolver producing MJ composite primary-key strings. */
  public readonly RowKeyFn = (record: DisplayRecord, index: number): string => {
    if (this.entity) {
      const pk = BuildPkString(record, this.entity);
      if (pk) {
        return pk;
      }
    }
    return `record_${index}`;
  };

  ngOnInit(): void {
    this.syncGalleryInputs();
    if (this.records === null && this.entity) {
      this.standaloneMode = true;
      void this.loadStandaloneData();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['records'] && this.records !== null) {
      this.standaloneMode = false;
    }
    this.syncGalleryInputs();
    if (changes['entity'] && this.standaloneMode && this.entity) {
      void this.loadStandaloneData();
    }
  }

  /** Handles card selection emitted by `<mj-card-gallery>`. */
  public OnGalleryCardSelect(args: AfterCardSelectEventArgs): void {
    const entity = this.entity;
    const record = args.Record as Record<string, unknown>;
    if (this.EnableMultiSelect) {
      const isSelected = args.SelectedKeys.includes(args.CardKey);
      this.MultiSelectToggled.emit({ Record: record, PkString: args.CardKey, Selected: isSelected });
    }
    if (entity) {
      this.recordSelected.emit({
        record,
        entity,
        compositeKey: BuildCompositeKey(record, entity),
      });
    }
  }

  /** Handles card activation (double-click / Enter) emitted by `<mj-card-gallery>`. */
  public OnGalleryCardOpen(args: AfterCardOpenEventArgs): void {
    const entity = this.entity;
    if (!entity) {
      return;
    }
    const record = args.Record as Record<string, unknown>;
    this.recordOpened.emit({
      record,
      entity,
      compositeKey: BuildCompositeKey(record, entity),
    });
  }

  /** Handles quick-action invocations (`open`, `copy-link`) from `<mj-card-gallery>`. */
  public OnGalleryCardAction(args: AfterCardActionEventArgs): void {
    const record = args.Record as Record<string, unknown>;
    if (args.ActionName === 'copy-link') {
      this.CopyLinkRequested.emit({ Record: record, PkString: args.CardKey });
      return;
    }
    if (args.ActionName === 'open' && this.entity) {
      this.recordOpened.emit({
        record,
        entity: this.entity,
        compositeKey: BuildCompositeKey(record, this.entity),
      });
    }
  }

  private syncGalleryInputs(): void {
    this.DatasetSchema = this.buildSchemaSafe();
    this.DisplayCardTemplate = toDisplayCardTemplate(this.CardTemplate);
    this.GalleryConfig = {
      layout: this.Layout,
      metricField: this.MetricField,
      metricFormat: this.MetricFormat,
      showQuickActions: this.ShowQuickActions,
      enableMultiSelect: this.EnableMultiSelect,
    };
    this.SelectedKeys = this.EnableMultiSelect
      ? Array.from(this.MultiSelectedIds)
      : this.selectedRecordId
        ? [this.selectedRecordId]
        : [];
  }

  private buildSchemaSafe(): IDatasetSchema | null {
    if (!this.entity) {
      return null;
    }
    try {
      const user = this.ProviderToUse?.CurrentUser;
      return EntitySchemaAdapter.FromEntity(this.entity, { User: user ?? undefined });
    } catch {
      return null;
    }
  }

  private async loadStandaloneData(): Promise<void> {
    if (!this.entity) {
      return;
    }
    this.isLoading = true;
    this.cdr.markForCheck();
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const fields = ComputeFieldsList(this.entity);
      const result = await rv.RunView<Record<string, unknown>>({
        EntityName: this.entity.Name,
        MaxRows: this.pageSize,
        ResultType: 'simple',
        ...(fields.length > 0 ? { Fields: fields } : {}),
      });
      this.internalRecords = result.Success && result.Results ? result.Results : [];
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }
}
