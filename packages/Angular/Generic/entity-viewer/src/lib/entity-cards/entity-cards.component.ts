import { Component, Input, Output, EventEmitter, OnChanges, OnInit, SimpleChanges, ElementRef, AfterViewChecked, ChangeDetectorRef, ViewEncapsulation } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntityInfo, EntityFieldInfo, EntityFieldValueListType, RunView, CoerceImageSrc, IsDateOnlySQLType, FormatDateOnly } from '@memberjunction/core';
import { CardTemplate, CardDisplayField, CardFieldType, RecordSelectedEvent, RecordOpenedEvent } from '../types';
import {
  BuildCompositeKey,
  BuildPkString,
  ComputeFieldsList,
  ResolvePolymorphicTargetEntity,
  BuildPolymorphicCompositeKey,
  PolymorphicCacheKey,
  BatchResolvePolymorphicRecordNames,
  PillColorUtil,
  HighlightUtil,
  CardTemplateEngine,
  CardsLayoutMode,
  FieldFormatterCore,
  PivotNumberFormat,
} from '@memberjunction/viewing-core';

/** Formatters live for one synchronous pass. A later rebuild resolves
 * the reader's current locale and time zone again. */
interface CardFormatters {
  CalendarDay?: Intl.DateTimeFormat;
  Timestamp?: Intl.DateTimeFormat;
  Currency?: Intl.NumberFormat;
  WholeCurrency?: Intl.NumberFormat;
  Decimal?: Intl.NumberFormat;
}

/**
 * Precomputed display field value for a card, resolved once per record per
 * (records/filter/template) change rather than via per-CD method calls.
 */
interface CardDisplayFieldVM {
  /** The underlying display field definition (name/type/label). */
  field: CardDisplayField;
  /** Boolean value (used when field.type === 'boolean'). */
  booleanValue: boolean;
  /** Numeric display string (used when field.type === 'number'). */
  numericValue: string;
  /** Date display string (used when field.type === 'date'). */
  dateValue: string;
  /** Highlighted text HTML (used for default/text fields). */
  highlightedText: string;
}

/**
 * Precomputed, per-record view-model backing a single card. Built once whenever
 * the source records, filter text, or template change — NOT on every Angular
 * change-detection cycle. Mirrors the canonical precompute pattern used by
 * conversations' MessageItemComponent (`_messageClasses` / `buildMessageClasses`).
 */
interface CardViewModel {
  /** The original record (passed through to event emitters). */
  record: Record<string, unknown>;
  /** Stable PK concatenated string — computed ONCE here instead of 4-5x/CD. */
  pkString: string;
  /** Stable track id for @for (falls back to record_<index> when no PK). */
  trackId: string;
  /** Whether this card is the currently selected record. */
  isSelected: boolean;
  /** Whether this card is checked in multi-select mode. */
  isMultiSelected: boolean;
  /** Prominent KPI metric formatted value (empty when no MetricField is configured). */
  metricValue: string;
  /** Label for the KPI metric badge. */
  metricLabel: string;
  /** Avatar/background color derived from the PK hash. */
  color: string;
  /** How to render the thumbnail (image/icon/none). */
  thumbnailType: 'image' | 'icon' | 'none';
  /** Thumbnail URL/value (image src or icon class). */
  thumbnailUrl: string;
  /** Two-letter initials shown when there is no thumbnail. */
  initials: string;
  /** Highlighted combined title HTML. */
  highlightedTitle: string;
  /** Raw subtitle value (used for the pill rendering path). */
  subtitleValue: string;
  /** Highlighted subtitle HTML (used for the non-pill rendering path). */
  highlightedSubtitle: string;
  /** Highlighted description HTML (empty when no description field). */
  highlightedDescription: string;
  /** Precomputed display field VMs in template order. */
  displayFields: CardDisplayFieldVM[];
  /** Raw badge value (used for the footer pill). */
  badgeValue: string;
  /** Whether this record matched on a hidden (non-visible) field. */
  hasHiddenFieldMatch: boolean;
  /** Display name of the hidden field that matched ('' when none). */
  hiddenMatchFieldName: string;
}

/**
 * EntityCardsComponent - Card-based view for entity records
 *
 * This component provides an auto-generated card layout for displaying
 * entity records. Cards are automatically structured based on entity metadata.
 *
 * Supports two modes:
 * 1. Parent-managed data: Records are passed in via [records] input
 * 2. Standalone: Component loads its own data with pagination
 *
 * @example
 * ```html
 * <mj-entity-cards
 *   [entity]="selectedEntity"
 *   [records]="filteredRecords"
 *   [selectedRecordId]="selectedId"
 *   (recordSelected)="onRecordSelected($event)"
 *   (recordOpened)="onRecordOpened($event)">
 * </mj-entity-cards>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-entity-cards',
  templateUrl: './entity-cards.component.html',
  styleUrls: ['./entity-cards.component.css'],
  encapsulation: ViewEncapsulation.None
})
export class EntityCardsComponent extends BaseAngularComponent implements OnChanges, OnInit, AfterViewChecked  {
  constructor(
    private elementRef: ElementRef,
    private cdr: ChangeDetectorRef
  ) {
  super();}
  /**
   * The entity metadata for the records being displayed
   */
  @Input() entity: EntityInfo | null = null;

  /**
   * The records to display as cards (optional - component can load its own)
   */
  @Input() records: Record<string, unknown>[] | null = null;

  /**
   * The currently selected record's primary key string
   */
  @Input() selectedRecordId: string | null = null;

  /**
   * Custom card template (optional - auto-generated if not provided)
   */
  @Input() CardTemplate: CardTemplate | null = null;

  /** @deprecated Use {@link CardTemplate}. */
  @Input() set cardTemplate(value: CardTemplate | null) {
    this.CardTemplate = value;
  }
  /** @deprecated Use {@link CardTemplate}. */
  get cardTemplate(): CardTemplate | null {
    return this.CardTemplate;
  }

  /**
   * Map of record IDs to hidden field names that matched the filter
   * Used to display an indicator when a match occurred in a non-visible field
   */
  @Input() HiddenFieldMatches: Map<string, string> = new Map();

  /** @deprecated Use {@link HiddenFieldMatches}. */
  @Input() set hiddenFieldMatches(value: Map<string, string>) {
    this.HiddenFieldMatches = value;
  }
  /** @deprecated Use {@link HiddenFieldMatches}. */
  get hiddenFieldMatches(): Map<string, string> {
    return this.HiddenFieldMatches;
  }

  /**
   * Current filter text for highlighting matches
   * Supports SQL-style % wildcards
   */
  @Input() filterText: string = '';

  /**
   * Page size for standalone data loading
   * @default 100
   */
  @Input() pageSize: number = 100;

  /** Gallery layout mode: Magazine grid, Masonry waterfall, or Compact horizontal rows. */
  @Input() Layout: CardsLayoutMode = 'magazine';

  /** Optional prominent KPI metric field rendered as a hero badge on each card. */
  @Input() MetricField: string | null = null;

  /** Formatting applied to `MetricField`. */
  @Input() MetricFormat: PivotNumberFormat = 'compact';

  /** Show hover quick actions (Open, Copy Link) on each card. */
  @Input() ShowQuickActions: boolean = true;

  /** Show multi-select checkboxes on cards. */
  @Input() EnableMultiSelect: boolean = false;

  /** Set of primary-key strings currently checked in multi-select mode. */
  @Input() MultiSelectedIds: ReadonlySet<string> = new Set();

  /**
   * Emitted when a record is selected (single click)
   */
  @Output() recordSelected = new EventEmitter<RecordSelectedEvent>();

  /**
   * Emitted when a record should be opened (double click or open button)
   */
  @Output() recordOpened = new EventEmitter<RecordOpenedEvent>();

  /** Emitted when a card's multi-select checkbox is toggled. */
  @Output() MultiSelectToggled = new EventEmitter<{ Record: Record<string, unknown>; PkString: string; Selected: boolean }>();

  /** Emitted when the user clicks the hover Copy Link quick action on a card. */
  @Output() CopyLinkRequested = new EventEmitter<{ Record: Record<string, unknown>; PkString: string }>();

  /** Auto-generated card template */
  public AutoCardTemplate: CardTemplate | null = null;

  /** @deprecated Use {@link AutoCardTemplate}. */
  public get autoCardTemplate(): CardTemplate | null {
    return this.AutoCardTemplate;
  }
  /** @deprecated Use {@link AutoCardTemplate}. */
  public set autoCardTemplate(value: CardTemplate | null) {
    this.AutoCardTemplate = value;
  }

  /** Internal records when loading standalone */
  private internalRecords: Record<string, unknown>[] = [];

  /** Track if we're in standalone mode */
  private standaloneMode: boolean = false;

  /** Loading state for standalone mode */
  public isLoading: boolean = false;

  /** Flag to trigger scroll to selected card after view renders */
  private pendingScrollToSelected: boolean = false;

  /**
   * Precomputed per-record view-models bound by the template's @for. Rebuilt
   * only when the source records, filter, selection, hidden matches, or template
   * change — never per change-detection cycle. This eliminates the 4-5
   * buildPkString() allocations + 4 RegExp-building highlight calls that the
   * previous per-card-per-CD method bindings incurred.
   */
  public CardViewModels: CardViewModel[] = [];

  /** @deprecated Use {@link CardViewModels}. */
  public get cardViewModels(): CardViewModel[] {
    return this.CardViewModels;
  }
  /** @deprecated Use {@link CardViewModels}. */
  public set cardViewModels(value: CardViewModel[]) {
    this.CardViewModels = value;
  }

  ngOnInit(): void {
    this.standaloneMode = this.records === null;

    if (this.entity?.Fields && !this.EffectiveTemplate) {
      this.AutoCardTemplate = this.generateCardTemplate(this.entity);
    }

    if (this.standaloneMode && this.entity) {
      this.loadData();
    }

    this.buildCardViewModels();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['entity'] && this.entity?.Fields) {
      this.AutoCardTemplate = this.generateCardTemplate(this.entity);
    } else if (changes['entity'] && !this.entity) {
      this.AutoCardTemplate = null;
    }

    if (changes['entity'] && this.standaloneMode && this.entity) {
      this.loadData();
    }

    if (changes['records']) {
      this.standaloneMode = this.records === null;
      // When records change and we have a selection, scroll to it
      if (this.selectedRecordId) {
        this.pendingScrollToSelected = true;
      }
    }

    // When selectedRecordId changes programmatically, scroll to the selected card
    if (changes['selectedRecordId'] && this.selectedRecordId) {
      this.pendingScrollToSelected = true;
    }

    // Rebuild the precomputed VMs whenever any input that affects card *content*
    // changes. cardTemplate is included because effectiveTemplate derives from it.
    // A selection-only change must NOT trigger a full rebuild — that would re-run
    // the expensive per-card buildPkString()/CompositeKey allocations and the 4
    // RegExp-building highlightMatch() calls for every card on every selection
    // click (O(n) heavy work). Instead we only flip the cheap isSelected flags.
    const contentChanged = !!(changes['records'] || changes['filterText'] ||
        changes['hiddenFieldMatches'] || changes['HiddenFieldMatches'] || changes['entity'] ||
        changes['cardTemplate'] || changes['CardTemplate'] || changes['MetricField'] || changes['MetricFormat']);
    if (contentChanged) {
      // Full rebuild also recomputes isSelected correctly (buildCardViewModel does).
      this.buildCardViewModels();
      if (this.entity && this.EffectiveRecords.length > 0) {
        void this.resolvePolymorphicNamesForCards();
      }
    } else if (changes['selectedRecordId'] || changes['MultiSelectedIds']) {
      // Selection-only change: just update the isSelected / isMultiSelected flags on the existing
      // VMs (string compare per card — no rebuild, no regex, no allocation).
      this.updateSelectionFlags();
    }
  }

  ngAfterViewChecked(): void {
    if (this.pendingScrollToSelected && this.selectedRecordId) {
      this.pendingScrollToSelected = false;
      // Delay scroll to allow detail panel animation to complete and layout to stabilize
      // This ensures the scroll happens after the viewport width has adjusted
      setTimeout(() => this.scrollToSelectedCard(), 350);
    }
  }

  /**
   * Scroll the selected card into view
   */
  private scrollToSelectedCard(): void {
    if (!this.selectedRecordId) return;

    // Find the selected card element using the CSS class
    const selectedCard = this.elementRef.nativeElement.querySelector('.data-card.selected') as HTMLElement;
    if (selectedCard) {
      selectedCard.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }

  /**
   * Get effective records (external or internal)
   */
  get EffectiveRecords(): Record<string, unknown>[] {
    return this.records ?? this.internalRecords;
  }

  /** @deprecated Use {@link EffectiveRecords}. */
  get effectiveRecords(): Record<string, unknown>[] {
    return this.EffectiveRecords;
  }

  /**
   * Load data in standalone mode
   */
  private async loadData(): Promise<void> {
    if (!this.entity) return;

    this.isLoading = true;

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<Record<string, unknown>>({
        EntityName: this.entity.Name,
        ResultType: 'simple',
        Fields: ComputeFieldsList(this.entity),
        MaxRows: this.pageSize
      });

      if (result.Success) {
        this.internalRecords = result.Results;
        this.buildCardViewModels();
      }
    } catch (error) {
      console.error('Error loading cards data:', error);
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Get the effective card template (custom or auto-generated)
   */
  get EffectiveTemplate(): CardTemplate | null {
    return this.CardTemplate || this.AutoCardTemplate;
  }

  /** @deprecated Use {@link EffectiveTemplate}. */
  get effectiveTemplate(): CardTemplate | null {
    return this.EffectiveTemplate;
  }

  // ========================================
  // TEMPLATE GENERATION
  // ========================================

  /**
   * Generate card template from entity metadata
   */
  private generateCardTemplate(entity: EntityInfo): CardTemplate | null {
    return CardTemplateEngine.GenerateTemplate(entity);
  }

  // ========================================
  // VALUE FORMATTING
  // ========================================

  private _polymorphicRecordNames = new Map<string, string>();

  private async resolvePolymorphicNamesForCards(): Promise<void> {
    if (!this.entity || this.EffectiveRecords.length === 0) return;
    const sizeBefore = this._polymorphicRecordNames.size;
    await BatchResolvePolymorphicRecordNames(
      this.EffectiveRecords,
      this.entity,
      this.ProviderToUse,
      this._polymorphicRecordNames,
    );
    if (this._polymorphicRecordNames.size !== sizeBefore) {
      this.buildCardViewModels();
      this.cdr.detectChanges();
    }
  }

  GetFieldValue(record: Record<string, unknown>, fieldName: string | null): string {
    if (!fieldName) return '';
    const value = record[fieldName];
    if (value === null || value === undefined) return '';
    if (this.entity?.Fields) {
      const fieldInfo = this.entity.Fields.find(f => f.Name === fieldName);
      if (fieldInfo?.EntityIDFieldName) {
        const targetEntity = ResolvePolymorphicTargetEntity(record, fieldInfo, this.ProviderToUse);
        if (targetEntity) {
          const compositeKey = BuildPolymorphicCompositeKey(value, targetEntity);
          if (compositeKey) {
            const resolved = this._polymorphicRecordNames.get(PolymorphicCacheKey(targetEntity.Name, compositeKey));
            if (resolved) return resolved;
          }
        }
      }
    }
    return String(value);
  }

  /** @deprecated Use {@link GetFieldValue}. */
  getFieldValue(record: Record<string, unknown>, fieldName: string | null): string {
    return this.GetFieldValue(record, fieldName);
  }

  GetNumericValue(record: Record<string, unknown>, fieldName: string): string {
    return FieldFormatterCore.FormatCompactNumber(record[fieldName], fieldName);
  }

  /** @deprecated Use {@link GetNumericValue}. */
  getNumericValue(record: Record<string, unknown>, fieldName: string): string {
    return this.GetNumericValue(record, fieldName);
  }

  GetBooleanValue(record: Record<string, unknown>, fieldName: string): boolean {
    const value = record[fieldName];
    if (value === null || value === undefined) return false;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') return value.toLowerCase() === 'true' || value === '1';
    return Boolean(value);
  }

  /** @deprecated Use {@link GetBooleanValue}. */
  getBooleanValue(record: Record<string, unknown>, fieldName: string): boolean {
    return this.GetBooleanValue(record, fieldName);
  }

  GetTextValue(record: Record<string, unknown>, fieldName: string, maxLength: number = 50): string {
    const value = this.GetFieldValue(record, fieldName);
    if (!value) return '-';
    if (value.length <= maxLength) return value;
    return value.substring(0, maxLength) + '...';
  }

  /** @deprecated Use {@link GetTextValue}. */
  getTextValue(record: Record<string, unknown>, fieldName: string, maxLength: number = 50): string {
    return this.GetTextValue(record, fieldName, maxLength);
  }

  private cardFormatters?: CardFormatters;

  GetDateValue(record: Record<string, unknown>, fieldName: string): string {
    const value = record[fieldName];
    if (value === null || value === undefined) return '-';

    try {
      const date = value instanceof Date ? value : new Date(value as string | number);
      if (isNaN(date.getTime())) return String(value);
      const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
      // A `date` column is a calendar day that arrives as UTC midnight; a local-zone formatter
      // would land on the previous day for every reader west of Greenwich (MJ#4210). A timestamp
      // names an instant and stays in local time.
      const dateOnly = this.isDateOnlyField(fieldName);
      const formats = this.cardFormatters;
      if (!formats) return dateOnly ? FormatDateOnly(date, options) : date.toLocaleDateString(undefined, options);
      const key = dateOnly ? 'CalendarDay' : 'Timestamp';
      formats[key] ??= new Intl.DateTimeFormat(undefined, dateOnly ? { ...options, timeZone: 'UTC' } : options);
      return formats[key].format(date);
    } catch {
      return String(value);
    }
  }

  /** @deprecated Use {@link GetDateValue}. */
  getDateValue(record: Record<string, unknown>, fieldName: string): string {
    return this.GetDateValue(record, fieldName);
  }

  private isDateOnlyField(fieldName: string): boolean {
    return IsDateOnlySQLType(this.entity?.Fields.find(f => f.Name === fieldName)?.Type);
  }

  /**
   * Get display label for a field using EntityFieldInfo's built-in DisplayNameOrName property
   */
  GetFieldLabel(field: EntityFieldInfo): string {
    return field.DisplayNameOrName;
  }

  /** @deprecated Use {@link GetFieldLabel}. */
  getFieldLabel(field: EntityFieldInfo): string {
    return this.GetFieldLabel(field);
  }

  // ========================================
  // CARD DISPLAY HELPERS
  // ========================================

  GetRecordTrackId(record: Record<string, unknown>, index: number): string {
    if (!this.entity) return `record_${index}`;
    try {
      const pk = BuildPkString(record, this.entity);
      if (pk && pk.trim().length > 0) return pk;
    } catch { /* ignore */ }
    return `record_${index}`;
  }

  /** @deprecated Use {@link GetRecordTrackId}. */
  getRecordTrackId(record: Record<string, unknown>, index: number): string {
    return this.GetRecordTrackId(record, index);
  }

  IsSelected(record: Record<string, unknown>): boolean {
    if (!this.entity) return false;
    return BuildPkString(record, this.entity) === this.selectedRecordId;
  }

  /** @deprecated Use {@link IsSelected}. */
  isSelected(record: Record<string, unknown>): boolean {
    return this.IsSelected(record);
  }

  OnCardClick(record: Record<string, unknown>): void {
    if (!this.entity) return;
    this.recordSelected.emit({
      record,
      entity: this.entity,
      compositeKey: BuildCompositeKey(record, this.entity)
    });
  }

  /** @deprecated Use {@link OnCardClick}. */
  onCardClick(record: Record<string, unknown>): void {
    return this.OnCardClick(record);
  }

  OnOpenClick(event: Event, record: Record<string, unknown>): void {
    event.stopPropagation();
    if (!this.entity) return;
    this.recordOpened.emit({
      record,
      entity: this.entity,
      compositeKey: BuildCompositeKey(record, this.entity)
    });
  }

  /** @deprecated Use {@link OnOpenClick}. */
  onOpenClick(event: Event, record: Record<string, unknown>): void {
    return this.OnOpenClick(event, record);
  }

  public OnCopyLinkClick(event: Event, vm: CardViewModel): void {
    event.stopPropagation();
    this.CopyLinkRequested.emit({ Record: vm.record, PkString: vm.pkString });
  }

  public OnToggleMultiSelect(event: Event, vm: CardViewModel): void {
    event.stopPropagation();
    const nextSelected = !vm.isMultiSelected;
    this.MultiSelectToggled.emit({ Record: vm.record, PkString: vm.pkString, Selected: nextSelected });
  }

  // ========================================
  // PRECOMPUTED VIEW-MODELS (perf)
  // ========================================

  /**
   * Rebuild the precomputed per-record view-models. Called from ngOnInit,
   * ngOnChanges (on any render-affecting input), and after standalone loadData.
   * Doing this work here — once per data/filter/selection change — instead of via
   * template method bindings avoids re-running it on every Angular CD cycle.
   */
  private buildCardViewModels(): void {
    const records = this.EffectiveRecords;
    const previous = this.cardFormatters;
    this.cardFormatters = {};
    try {
      this.CardViewModels = records.map((record, index) => this.buildCardViewModel(record, index));
    } finally {
      this.cardFormatters = previous;
    }
  }

  /**
   * Cheaply update the isSelected flag on the EXISTING card view-models in place,
   * preserving the array and every VM object reference. Called when ONLY
   * selectedRecordId changes — avoids a full buildCardViewModels() rebuild (which
   * re-runs buildPkString() allocations + RegExp-building highlightMatch() calls
   * per card). Uses the already-computed vm.pkString, so this is a plain string
   * compare per card with zero allocation or regex work.
   */
  private updateSelectionFlags(): void {
    for (const vm of this.CardViewModels) {
      vm.isSelected = vm.pkString.length > 0 && vm.pkString === this.selectedRecordId;
      vm.isMultiSelected = vm.pkString.length > 0 && this.MultiSelectedIds.has(vm.pkString);
    }
  }

  /**
   * Build a single card view-model, computing the PK string exactly once and
   * reusing it for selection, color, hidden-match, and track-id derivation.
   */
  private buildCardViewModel(record: Record<string, unknown>, index: number): CardViewModel {
    const pkString = this.computePkString(record);
    const trackId = pkString && pkString.trim().length > 0 ? pkString : `record_${index}`;
    const template = this.EffectiveTemplate;

    const subtitleField = template?.subtitleField ?? null;
    const subtitleValue = subtitleField ? this.GetFieldValue(record, subtitleField) : '';
    const descriptionField = template?.descriptionField ?? null;

    const metricMeta = this.MetricField
      ? this.entity?.Fields.find((f) => f.Name.toLowerCase() === this.MetricField!.toLowerCase())
      : undefined;
    const metricLabel = metricMeta?.DisplayNameOrName ?? this.MetricField ?? '';
    const metricValue = this.MetricField ? this.formatMetricValue(record[this.MetricField]) : '';

    const rawDescription = descriptionField ? this.GetFieldValue(record, descriptionField).trim() : '';
    const truncatedDescription =
      rawDescription.length > 100 ? rawDescription.substring(0, 100) + '...' : rawDescription;

    return {
      record,
      pkString,
      trackId,
      isSelected: pkString.length > 0 && pkString === this.selectedRecordId,
      isMultiSelected: pkString.length > 0 && this.MultiSelectedIds.has(pkString),
      metricValue,
      metricLabel,
      color: this.computeRecordColor(pkString),
      thumbnailType: this.GetThumbnailType(record),
      thumbnailUrl: this.GetThumbnailUrl(record),
      initials: this.GetInitials(record),
      highlightedTitle: this.HighlightMatch(this.GetCombinedTitle(record)),
      subtitleValue,
      highlightedSubtitle: subtitleValue ? this.HighlightMatch(subtitleValue) : '',
      highlightedDescription: truncatedDescription ? this.HighlightMatch(truncatedDescription) : '',
      displayFields: this.buildDisplayFieldVMs(record, template),
      badgeValue: template?.badgeField ? this.GetFieldValue(record, template.badgeField) : '',
      hasHiddenFieldMatch: this.computeHasHiddenFieldMatch(pkString),
      hiddenMatchFieldName: this.computeHiddenMatchFieldName(pkString)
    };
  }

  /**
   * Precompute the display-field VMs for a record, in template order.
   */
  private buildDisplayFieldVMs(record: Record<string, unknown>, template: CardTemplate | null): CardDisplayFieldVM[] {
    if (!template || template.displayFields.length === 0) return [];
    return template.displayFields.map(field => ({
      field,
      booleanValue: this.GetBooleanValue(record, field.name),
      numericValue: this.GetNumericValue(record, field.name),
      dateValue: this.GetDateValue(record, field.name),
      highlightedText: this.HighlightMatch(this.GetTextValue(record, field.name, 40))
    }));
  }

  /**
   * Compute the PK concatenated string for a record. Returns '' when no entity
   * or on error, so callers can treat it as "no stable key".
   */
  private computePkString(record: Record<string, unknown>): string {
    if (!this.entity) return '';
    try {
      return BuildPkString(record, this.entity);
    } catch {
      return '';
    }
  }

  /**
   * Derive the avatar/background color from an already-computed PK string.
   */
  private computeRecordColor(pkString: string): string {
    return CardTemplateEngine.ComputeRecordColor(pkString);
  }

  /**
   * Whether the record (by PK string) matched on a hidden field.
   */
  private computeHasHiddenFieldMatch(pkString: string): boolean {
    if (!this.entity || !pkString) return false;
    return this.HiddenFieldMatches.has(pkString);
  }

  /**
   * Resolve the display name of the hidden field that matched, from a PK string.
   */
  private computeHiddenMatchFieldName(pkString: string): string {
    if (!this.entity || !pkString) return '';
    const fieldName = this.HiddenFieldMatches.get(pkString);
    if (!fieldName) return '';
    const field = this.entity.Fields.find(f => f.Name === fieldName);
    return field ? field.DisplayNameOrName : fieldName;
  }

  /**
   * Get the combined title from all title fields for a record.
   * Joins multiple IsNameField values with spaces (e.g., "Elizabeth Rodriguez").
   */
  GetCombinedTitle(record: Record<string, unknown>): string {
    return CardTemplateEngine.GetCombinedTitle(
      record,
      this.EffectiveTemplate,
      (rec, fieldName) => this.GetFieldValue(rec, fieldName)
    );
  }

  /** @deprecated Use {@link GetCombinedTitle}. */
  getCombinedTitle(record: Record<string, unknown>): string {
    return this.GetCombinedTitle(record);
  }

  GetInitials(record: Record<string, unknown>): string {
    return CardTemplateEngine.GetInitials(this.GetCombinedTitle(record));
  }

  /** @deprecated Use {@link GetInitials}. */
  getInitials(record: Record<string, unknown>): string {
    return this.GetInitials(record);
  }

  /**
   * Get the thumbnail type for a record, with per-record fallback through thumbnailFields
   */
  GetThumbnailType(record: Record<string, unknown>): 'image' | 'icon' | 'none' {
    const fieldInfo = this.getEffectiveThumbnailField(record);
    if (!fieldInfo) return 'none';

    const { fieldName, value } = fieldInfo;
    const fieldMeta = this.entity?.Fields.find(f => f.Name === fieldName);

    if (fieldMeta?.ExtendedType === 'Image' && CoerceImageSrc(value)) return 'image';
    if (fieldMeta?.ExtendedType === 'Icon') return 'icon';

    if (this.isImageValue(value)) return 'image';
    if (this.isIconClass(value)) return 'icon';

    return 'none';
  }

  /** @deprecated Use {@link GetThumbnailType}. */
  getThumbnailType(record: Record<string, unknown>): 'image' | 'icon' | 'none' {
    return this.GetThumbnailType(record);
  }

  /**
   * Get the thumbnail URL/value for a record, with per-record fallback
   */
  GetThumbnailUrl(record: Record<string, unknown>): string {
    const fieldInfo = this.getEffectiveThumbnailField(record);
    if (!fieldInfo) return '';
    return CoerceImageSrc(fieldInfo.value) || fieldInfo.value;
  }

  /** @deprecated Use {@link GetThumbnailUrl}. */
  getThumbnailUrl(record: Record<string, unknown>): string {
    return this.GetThumbnailUrl(record);
  }

  /**
   * Find the first thumbnail field that has a value for this record
   * Returns both the field name and value for type determination
   */
  private getEffectiveThumbnailField(record: Record<string, unknown>): { fieldName: string; value: string } | null {
    const template = this.EffectiveTemplate;
    if (!template?.thumbnailFields || template.thumbnailFields.length === 0) return null;

    // Try each field in priority order until we find one with a value
    for (const fieldName of template.thumbnailFields) {
      const value = this.GetFieldValue(record, fieldName);
      if (value && value.trim() !== '') {
        return { fieldName, value };
      }
    }

    return null;
  }

  private isImageValue(value: string): boolean {
    return CoerceImageSrc(value) != null;
  }

  private isIconClass(value: string): boolean {
    if (!value) return false;
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith('fa-') || trimmed.startsWith('fa ') ||
        trimmed.startsWith('fas ') || trimmed.startsWith('far ') ||
        trimmed.startsWith('fal ') || trimmed.startsWith('fab ')) return true;
    if (trimmed.includes('material-icons') || trimmed.startsWith('mat-icon')) return true;
    if (trimmed.startsWith('bi-') || trimmed.startsWith('bi ')) return true;
    return false;
  }

  GetRecordColor(record: Record<string, unknown>): string {
    return this.computeRecordColor(this.computePkString(record));
  }

  /** @deprecated Use {@link GetRecordColor}. */
  getRecordColor(record: Record<string, unknown>): string {
    return this.GetRecordColor(record);
  }

  IsEnumField(fieldName: string): boolean {
    if (!this.entity) return false;
    const field = this.entity.Fields.find(f => f.Name === fieldName);
    if (!field) return false;
    return field.ValueListTypeEnum !== EntityFieldValueListType.None && field.EntityFieldValues.length > 0;
  }

  /** @deprecated Use {@link IsEnumField}. */
  isEnumField(fieldName: string): boolean {
    return this.IsEnumField(fieldName);
  }

  get SubtitleIsPill(): boolean {
    const template = this.EffectiveTemplate;
    if (!template?.subtitleField || !this.entity) return false;
    return this.IsEnumField(template.subtitleField);
  }

  /** @deprecated Use {@link SubtitleIsPill}. */
  get subtitleIsPill(): boolean {
    return this.SubtitleIsPill;
  }

  GetPillColorType(value: string): string {
    return PillColorUtil.getColorType(value);
  }

  /** @deprecated Use {@link GetPillColorType}. */
  getPillColorType(value: string): string {
    return this.GetPillColorType(value);
  }

  /**
   * Check if a record matched on a hidden field
   */
  HasHiddenFieldMatch(record: Record<string, unknown>): boolean {
    if (!this.entity) return false;
    return this.HiddenFieldMatches.has(BuildPkString(record, this.entity));
  }

  /** @deprecated Use {@link HasHiddenFieldMatch}. */
  hasHiddenFieldMatch(record: Record<string, unknown>): boolean {
    return this.HasHiddenFieldMatch(record);
  }

  /**
   * Get the display name of the hidden field that matched
   */
  GetHiddenMatchFieldName(record: Record<string, unknown>): string {
    if (!this.entity) return '';
    const fieldName = this.HiddenFieldMatches.get(BuildPkString(record, this.entity));
    if (!fieldName || !this.entity) return '';
    // Look up the field in entity metadata and use DisplayNameOrName
    const field = this.entity.Fields.find(f => f.Name === fieldName);
    return field ? field.DisplayNameOrName : fieldName;
  }

  /** @deprecated Use {@link GetHiddenMatchFieldName}. */
  getHiddenMatchFieldName(record: Record<string, unknown>): string {
    return this.GetHiddenMatchFieldName(record);
  }

  /**
   * Highlight matching text in a string based on the filter text
   * Uses HighlightUtil which escapes HTML and only highlights if the text matches the pattern
   */
  HighlightMatch(text: string): string {
    return HighlightUtil.highlight(text, this.filterText);
  }

  /** @deprecated Use {@link HighlightMatch}. */
  highlightMatch(text: string): string {
    return this.HighlightMatch(text);
  }

  private formatMetricValue(raw: unknown): string {
    if (raw === null || raw === undefined || raw === '') return '';
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) return String(raw);
    const formats = this.cardFormatters ?? {};
    switch (this.MetricFormat) {
      case 'currency': {
        const key = Math.abs(num) >= 1000 ? 'WholeCurrency' : 'Currency';
        formats[key] ??= new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: key === 'WholeCurrency' ? 0 : 2,
        });
        return formats[key].format(num);
      }
      case 'percent':
        return `${(Math.abs(num) <= 1 ? num * 100 : num).toFixed(1)}%`;
      case 'integer':
        return Math.round(num).toLocaleString('en-US');
      case 'compact':
        return FieldFormatterCore.FormatCompactNumber(num, this.MetricField ?? '');
      default:
        formats.Decimal ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
        return formats.Decimal.format(num);
    }
  }
}
