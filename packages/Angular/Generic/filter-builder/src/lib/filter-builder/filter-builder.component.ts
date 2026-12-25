import { Component, Input, Output, EventEmitter, OnInit, OnChanges, SimpleChanges } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import {
  FilterFieldInfo,
  FilterBuilderConfig,
  FilterListOption,
  FilterRelatedOption,
  FilterSource,
  CreateEmptyFilter
} from '../types/filter.types';
import {
  BuildFilterSummaryHtml,
  FormatFilterField,
  IsCompositeFilter,
  IsListFilter,
  IsRelatedFilter,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
} from '../types/filter-protocol';
import {
  AfterFilterApplyEventArgs,
  AfterFilterChangeEventArgs,
  AfterFilterClearEventArgs,
  BeforeFilterApplyEventArgs,
  BeforeFilterChangeEventArgs,
  BeforeFilterClearEventArgs,
  type FilterBuilderViewState,
} from '../types/filter-events';

/**
 * Default configuration for the filter builder
 */
const DEFAULT_CONFIG: FilterBuilderConfig = {
  maxDepth: 3,
  allowGroups: true,
  showClearButton: true,
  showApplyButton: false,
  applyOnChange: true
};

/**
 * FilterBuilderComponent - Main filter builder component
 *
 * Provides a complete UI for building complex filter expressions
 * with AND/OR logic and nested groups. Outputs MJ's portable
 * CompositeFilterDescriptor JSON format.
 *
 * @example
 * ```html
 * <mj-filter-builder
 *   [fields]="filterFields"
 *   [filter]="currentFilter"
 *   (filterChange)="onFilterChange($event)"
 *   (apply)="onApply($event)">
 * </mj-filter-builder>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-filter-builder',
  templateUrl: './filter-builder.component.html',
  styleUrls: ['./filter-builder.component.css']
})
export class FilterBuilderComponent implements OnInit, OnChanges {
  /**
   * Available fields to filter on
   */
  @Input() Fields: FilterFieldInfo[] = [];

  /** @deprecated Use {@link Fields}. */
  @Input() set fields(value: FilterFieldInfo[]) {
    this.Fields = value;
  }
  /** @deprecated Use {@link Fields}. */
  get fields(): FilterFieldInfo[] {
    return this.Fields;
  }

  /**
   * When set (even one source), every written field is `source.key.fieldName`.
   * Several sources: two-pane field picker. One source: same JSON prefix, simpler picker.
   * Omit for legacy views that still persist bare field names.
   */
  @Input() Sources: FilterSource[] | null = null;

  /** @deprecated Use {@link Sources}. */
  @Input() set sources(value: FilterSource[] | null) {
    this.Sources = value;
  }
  /** @deprecated Use {@link Sources}. */
  get sources(): FilterSource[] | null {
    return this.Sources;
  }

  /** Optional related-entity relationships available for `RelatedFilterDescriptor` authoring. */
  @Input() RelatedOptions: FilterRelatedOption[] = [];

  /** Optional entity-scoped `MJ: Lists` records available for `ListFilterDescriptor` authoring. */
  @Input() ListOptions: FilterListOption[] = [];

  /** When true, exposes the "Add List" control and emits {@link RequestListOptions} on first click when `ListOptions` is empty. */
  @Input() AllowListFilters: boolean = false;

  /** Emitted when the user opens list-membership authoring and `ListOptions` has not been loaded yet. */
  @Output() RequestListOptions = new EventEmitter<void>();

  /**
   * Current filter state (`CompositeFilterDescriptor` from `@memberjunction/core`)
   */
  @Input() Filter: CompositeFilterDescriptor | null = null;

  /** @deprecated Use {@link Filter}. */
  @Input() set filter(value: CompositeFilterDescriptor | null) {
    this.Filter = value;
  }
  /** @deprecated Use {@link Filter}. */
  get filter(): CompositeFilterDescriptor | null {
    return this.Filter;
  }

  /**
   * Configuration options
   */
  @Input() Config: Partial<FilterBuilderConfig> = {};

  /** @deprecated Use {@link Config}. */
  @Input() set config(value: Partial<FilterBuilderConfig>) {
    this.Config = value;
  }
  /** @deprecated Use {@link Config}. */
  get config(): Partial<FilterBuilderConfig> {
    return this.Config;
  }

  /** Accessible label for the filter builder region */
  @Input() AriaLabel: string = 'Filter builder';

  /** Polite screen-reader live-region announcement text */
  public LiveAnnouncement: string = '';

  /**
   * Whether the component is disabled
   */
  @Input() Disabled: boolean = false;

  /** @deprecated Use {@link Disabled}. */
  @Input() set disabled(value: boolean) {
    this.Disabled = value;
  }
  /** @deprecated Use {@link Disabled}. */
  get disabled(): boolean {
    return this.Disabled;
  }

  /**
   * Whether to show the natural language filter summary at the bottom
   */
  @Input() ShowSummary: boolean = false;

  /** @deprecated Use {@link ShowSummary}. */
  @Input() set showSummary(value: boolean) {
    this.ShowSummary = value;
  }
  /** @deprecated Use {@link ShowSummary}. */
  get showSummary(): boolean {
    return this.ShowSummary;
  }

  /**
   * Whether the filter summary is expanded (visible)
   */
  public IsSummaryExpanded: boolean = false;

  /** @deprecated Use {@link IsSummaryExpanded}. */
  public get isSummaryExpanded(): boolean {
    return this.IsSummaryExpanded;
  }
  /** @deprecated Use {@link IsSummaryExpanded}. */
  public set isSummaryExpanded(value: boolean) {
    this.IsSummaryExpanded = value;
  }

  /**
   * Cancelable event fired BEFORE a filter change commits. Set `Cancel = true` to veto.
   */
  @Output() BeforeFilterChange = new EventEmitter<BeforeFilterChangeEventArgs<FilterBuilderComponent>>();

  /**
   * Event fired AFTER a non-canceled filter change commits.
   */
  @Output() AfterFilterChange = new EventEmitter<AfterFilterChangeEventArgs<FilterBuilderComponent>>();

  /**
   * Cancelable event fired BEFORE Apply executes. Set `Cancel = true` to veto.
   */
  @Output() BeforeApply = new EventEmitter<BeforeFilterApplyEventArgs<FilterBuilderComponent>>();

  /**
   * Event fired AFTER a non-canceled Apply executes.
   */
  @Output() AfterApply = new EventEmitter<AfterFilterApplyEventArgs<FilterBuilderComponent>>();

  /**
   * Cancelable event fired BEFORE Clear executes. Set `Cancel = true` to veto.
   */
  @Output() BeforeClear = new EventEmitter<BeforeFilterClearEventArgs<FilterBuilderComponent>>();

  /**
   * Event fired AFTER a non-canceled Clear executes.
   */
  @Output() AfterClear = new EventEmitter<AfterFilterClearEventArgs<FilterBuilderComponent>>();

  /**
   * Emitted when the filter changes
   */
  @Output() FilterChange = new EventEmitter<CompositeFilterDescriptor>();

  /**
   * @deprecated Use {@link FilterChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (filterChange) keeps working. Must stay AFTER FilterChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() filterChange = this.FilterChange;

  /**
   * Emitted when the Apply button is clicked (if showApplyButton is true)
   */
  @Output() Apply = new EventEmitter<CompositeFilterDescriptor>();

  /**
   * @deprecated Use {@link Apply}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (apply) keeps working. Must stay AFTER Apply: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() apply = this.Apply;

  /**
   * Emitted when the Clear button is clicked
   */
  @Output() Clear = new EventEmitter<void>();

  /**
   * @deprecated Use {@link Clear}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (clear) keeps working. Must stay AFTER Clear: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() clear = this.Clear;

  /**
   * Internal filter state
   */
  public InternalFilter: CompositeFilterDescriptor = CreateEmptyFilter();

  /** @deprecated Use {@link InternalFilter}. */
  public get internalFilter(): CompositeFilterDescriptor {
    return this.InternalFilter;
  }
  /** @deprecated Use {@link InternalFilter}. */
  public set internalFilter(value: CompositeFilterDescriptor) {
    this.InternalFilter = value;
  }

  /**
   * Merged configuration
   */
  public MergedConfig: FilterBuilderConfig = { ...DEFAULT_CONFIG };

  /** @deprecated Use {@link MergedConfig}. */
  public get mergedConfig(): FilterBuilderConfig {
    return this.MergedConfig;
  }
  /** @deprecated Use {@link MergedConfig}. */
  public set mergedConfig(value: FilterBuilderConfig) {
    this.MergedConfig = value;
  }

  /**
   * Whether there are any active filters
   */
  public HasActiveFilters: boolean = false;

  /** @deprecated Use {@link HasActiveFilters}. */
  public get hasActiveFilters(): boolean {
    return this.HasActiveFilters;
  }
  /** @deprecated Use {@link HasActiveFilters}. */
  public set hasActiveFilters(value: boolean) {
    this.HasActiveFilters = value;
  }

  private _cachedEffectiveFields: FilterFieldInfo[] | null = null;
  private _cachedSourcesRef: FilterSource[] | null = null;
  private _cachedFieldsRef: FilterFieldInfo[] | null = null;
  private readonly _emptySources: FilterSource[] = [];

  /**
   * Stable array passed to child `<mj-filter-group>` so `[sources]` does not allocate a fresh
   * empty array on every change-detection cycle when `Sources` is unset.
   */
  public get ResolvedSources(): FilterSource[] {
    return this.Sources ?? this._emptySources;
  }

  /**
   * Fields the rule UI binds to. When `sources` is set, names are always `key.field`.
   * Memoized by input array references (`Sources` and `fields`) so Angular change detection
   * does not receive a fresh array reference every tick (which would reset child
   * `FilterRuleComponent.ActiveSourceKey`). Callers must pass a new array reference when
   * updating `Sources` or `fields` rather than mutating the bound array in place.
   */
  public get EffectiveFields(): FilterFieldInfo[] {
    if (
      this._cachedEffectiveFields !== null &&
      this._cachedSourcesRef === this.Sources &&
      this._cachedFieldsRef === this.Fields
    ) {
      return this._cachedEffectiveFields;
    }
    this._cachedSourcesRef = this.Sources;
    this._cachedFieldsRef = this.Fields;
    if (this.Sources?.length) {
      this._cachedEffectiveFields = this.Sources.flatMap((s) =>
        (s.fields ?? []).map((f) => ({
          ...f,
          name: FormatFilterField(s.key, f.name),
          displayName: f.displayName,
        })),
      );
    } else {
      this._cachedEffectiveFields = this.Fields;
    }
    return this._cachedEffectiveFields;
  }

  /** @deprecated Use {@link EffectiveFields}. */
  public get effectiveFields(): FilterFieldInfo[] {
    return this.EffectiveFields;
  }

  constructor(private sanitizer: DomSanitizer) {}

  ngOnInit(): void {
    this.initializeFilter();
    this.mergeConfig();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['Sources'] || changes['sources'] || changes['Fields'] || changes['fields']) {
      this._cachedEffectiveFields = null;
    }
    if (changes['Filter'] || changes['filter']) {
      this.initializeFilter();
    }
    if (changes['Config'] || changes['config']) {
      this.mergeConfig();
    }
  }

  /**
   * Initialize the internal filter state
   */
  private initializeFilter(): void {
    if (this.Filter && IsCompositeFilter(this.Filter)) {
      this.InternalFilter = this.deepCloneFilter(this.Filter);
    } else {
      this.InternalFilter = CreateEmptyFilter();
    }
    this.updateHasActiveFilters();
  }

  /**
   * Merge provided config with defaults
   */
  private mergeConfig(): void {
    this.MergedConfig = { ...DEFAULT_CONFIG, ...this.Config };
  }

  /**
   * Handle filter change from the filter group
   */
  public OnFilterChange(filter: CompositeFilterDescriptor): void {
    const before = new BeforeFilterChangeEventArgs(filter, this.InternalFilter, this);
    this.BeforeFilterChange.emit(before);
    if (before.Cancel) {
      return;
    }
    this.InternalFilter = filter;
    this.updateHasActiveFilters();
    const count = this.GetFilterCount();
    this.LiveAnnouncement = count === 0 ? 'No filters applied.' : `${count} filter condition${count === 1 ? '' : 's'} active.`;
    this.AfterFilterChange.emit(new AfterFilterChangeEventArgs(filter, count, this));

    if (this.MergedConfig.applyOnChange) {
      this.FilterChange.emit(filter);
    }
  }

  /** @deprecated Use {@link OnFilterChange}. */
  public onFilterChange(filter: CompositeFilterDescriptor): void {
    this.OnFilterChange(filter);
  }

  /**
   * Handle Apply button click
   */
  OnApply(): void {
    const before = new BeforeFilterApplyEventArgs(this.InternalFilter, this);
    this.BeforeApply.emit(before);
    if (before.Cancel) {
      return;
    }
    this.FilterChange.emit(this.InternalFilter);
    this.Apply.emit(this.InternalFilter);
    this.AfterApply.emit(new AfterFilterApplyEventArgs(this.InternalFilter, this));
    this.LiveAnnouncement = `Applied ${this.GetFilterCount()} filter condition${this.GetFilterCount() === 1 ? '' : 's'}.`;
  }

  /** @deprecated Use {@link OnApply}. */
  onApply(): void {
    return this.OnApply();
  }

  /**
   * Handle Clear button click
   */
  OnClear(): void {
    const before = new BeforeFilterClearEventArgs(this.InternalFilter, this);
    this.BeforeClear.emit(before);
    if (before.Cancel) {
      return;
    }
    this.InternalFilter = CreateEmptyFilter();
    this.updateHasActiveFilters();
    this.FilterChange.emit(this.InternalFilter);
    this.Clear.emit();
    this.AfterClear.emit(new AfterFilterClearEventArgs(this));
    this.LiveAnnouncement = 'All filters cleared.';
  }

  /** @deprecated Use {@link OnClear}. */
  onClear(): void {
    return this.OnClear();
  }

  /** Imperative alias for {@link OnApply}. */
  public ApplyFilter(): void {
    this.OnApply();
  }

  /** Imperative alias for {@link OnClear}. */
  public ClearFilter(): void {
    this.OnClear();
  }

  /** Resets the internal draft filter back to the current bound `Filter` input. */
  public ResetToInputFilter(): void {
    this.initializeFilter();
  }

  /** Expands the filter summary expression panel. */
  public ExpandSummary(): void {
    this.IsSummaryExpanded = true;
  }

  /** Collapses the filter summary expression panel. */
  public CollapseSummary(): void {
    this.IsSummaryExpanded = false;
  }

  /** Returns true when every active rule has a non-empty field name. */
  public Validate(): boolean {
    const check = (group: CompositeFilterDescriptor): boolean => {
      for (const item of group.filters || []) {
        if (IsCompositeFilter(item)) {
          if (!check(item)) return false;
        } else if (IsRelatedFilter(item)) {
          if (!check(item.where)) return false;
        } else if (IsListFilter(item)) {
          if (!item.list?.listId) return false;
        } else if (!(item as FilterDescriptor).field) {
          return false;
        }
      }
      return true;
    };
    return check(this.InternalFilter);
  }

  /** Captures serializable filter builder state. */
  public GetState(): FilterBuilderViewState {
    return {
      Filter: this.deepCloneFilter(this.InternalFilter),
      IsSummaryExpanded: this.IsSummaryExpanded,
    };
  }

  /** Restores serializable filter builder state. */
  public ApplyState(state: Partial<FilterBuilderViewState>): void {
    if (state.Filter && IsCompositeFilter(state.Filter)) {
      this.InternalFilter = this.deepCloneFilter(state.Filter);
      this.updateHasActiveFilters();
    }
    if (state.IsSummaryExpanded !== undefined) {
      this.IsSummaryExpanded = state.IsSummaryExpanded;
    }
  }

  /**
   * Get the count of active filter rules
   */
  GetFilterCount(): number {
    return this.countFilters(this.InternalFilter);
  }

  /**
   * Count filters recursively
   */
  private countFilters(filter: CompositeFilterDescriptor): number {
    let count = 0;
    for (const item of filter.filters || []) {
      if (IsCompositeFilter(item)) {
        count += this.countFilters(item);
      } else if (IsRelatedFilter(item)) {
        count += Math.max(1, this.countFilters(item.where));
      } else if (IsListFilter(item)) {
        if (item.list?.listId) {
          count++;
        }
      } else {
        // Only count if the filter has a valid field
        const rule = item as FilterDescriptor;
        if (rule.field) {
          count++;
        }
      }
    }
    return count;
  }

  /**
   * Update hasActiveFilters flag
   */
  private updateHasActiveFilters(): void {
    this.HasActiveFilters = this.GetFilterCount() > 0;
  }

  /**
   * Deep clone a filter to prevent mutation
   */
  private deepCloneFilter(filter: CompositeFilterDescriptor): CompositeFilterDescriptor {
    return JSON.parse(JSON.stringify(filter));
  }

  /**
   * Toggle the filter summary visibility
   */
  ToggleSummary(): void {
    this.IsSummaryExpanded = !this.IsSummaryExpanded;
  }

  /** @deprecated Use {@link ToggleSummary}. */
  toggleSummary(): void {
    return this.ToggleSummary();
  }

  /**
   * Generate HTML-formatted summary of the filter expression with syntax highlighting
   */
  GetFilterSummaryHtml(): SafeHtml {
    const html = BuildFilterSummaryHtml(this.InternalFilter, {
      Fields: this.EffectiveFields.map((f) => ({ Name: f.name, DisplayName: f.displayName })),
      SourceLabels: Object.fromEntries((this.Sources ?? []).map((s) => [s.key, s.label])),
    });
    return this.sanitizer.bypassSecurityTrustHtml(html);
  }
}
