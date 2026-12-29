import { Component, Input, Output, EventEmitter, OnInit, ViewEncapsulation } from '@angular/core';
import {
  FilterFieldInfo,
  FilterListOption,
  FilterRelatedOption,
  FilterSource,
  CreateFilterRule,
  CreateListFilter,
  CreateRelatedFilter,
  RelatedOptionKey,
  ResolveNestedRelatedOptions,
  ResolveRelatedOptionFields
} from '../types/filter.types';
import {
  IsCompositeFilter,
  IsListFilter,
  IsRelatedFilter,
  IsSimpleFilter,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
  type FilterLogic,
  type FilterNode,
  type ListFilterDescriptor,
  type RelatedFilterDescriptor,
  type RelatedFilterQuantifier,
} from '../types/filter-protocol';

/**
 * FilterGroupComponent - A group of filter rules with AND/OR logic
 *
 * Supports nested groups for complex filter expressions.
 */
@Component({
  standalone: false,
  selector: 'mj-filter-group',
  templateUrl: './filter-group.component.html',
  styleUrls: ['./filter-group.component.css'],
  encapsulation: ViewEncapsulation.None
})
export class FilterGroupComponent implements OnInit {
  /**
   * The composite filter descriptor for this group
   */
  @Input() Filter!: CompositeFilterDescriptor;

  /** @deprecated Use {@link Filter}. */
  @Input() set filter(value: CompositeFilterDescriptor) {
    this.Filter = value;
  }
  /** @deprecated Use {@link Filter}. */
  get filter(): CompositeFilterDescriptor {
    return this.Filter;
  }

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

  /** Multi-entity sources. Empty = legacy single-entity field list. */
  @Input() Sources: FilterSource[] = [];

  /** Optional related-entity relationships available for authoring `RelatedFilterDescriptor` nodes. */
  @Input() RelatedOptions: FilterRelatedOption[] = [];

  /** Optional entity-scoped `MJ: Lists` records available for authoring `ListFilterDescriptor` nodes. */
  @Input() ListOptions: FilterListOption[] = [];

  /** When true, shows the "Add List" control even before `ListOptions` are loaded, emitting `RequestListOptions` on click. */
  @Input() AllowListFilters: boolean = false;

  /** @deprecated Use {@link Sources}. */
  @Input() set sources(value: FilterSource[]) {
    this.Sources = value;
  }
  /** @deprecated Use {@link Sources}. */
  get sources(): FilterSource[] {
    return this.Sources;
  }

  /**
   * Whether this is the root group (affects delete button visibility)
   */
  @Input() IsRoot: boolean = false;

  /** @deprecated Use {@link IsRoot}. */
  @Input() set isRoot(value: boolean) {
    this.IsRoot = value;
  }
  /** @deprecated Use {@link IsRoot}. */
  get isRoot(): boolean {
    return this.IsRoot;
  }

  /**
   * Nesting depth (for visual indication)
   */
  @Input() Depth: number = 0;

  /** @deprecated Use {@link Depth}. */
  @Input() set depth(value: number) {
    this.Depth = value;
  }
  /** @deprecated Use {@link Depth}. */
  get depth(): number {
    return this.Depth;
  }

  /**
   * Maximum nesting depth allowed
   */
  @Input() MaxDepth: number = 3;

  /** @deprecated Use {@link MaxDepth}. */
  @Input() set maxDepth(value: number) {
    this.MaxDepth = value;
  }
  /** @deprecated Use {@link MaxDepth}. */
  get maxDepth(): number {
    return this.MaxDepth;
  }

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

  /** Emitted when the user requests list membership options that have not been loaded yet. */
  @Output() RequestListOptions = new EventEmitter<void>();

  /**
   * Emitted when the delete button is clicked (for nested groups)
   */
  @Output() Delete = new EventEmitter<void>();

  /**
   * @deprecated Use {@link Delete}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (delete) keeps working. Must stay AFTER Delete: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() delete = this.Delete;

  ngOnInit(): void {
    // Ensure filter has at least one rule
    if (!this.Filter.filters || this.Filter.filters.length === 0) {
      this.AddRule();
    }
  }

  /**
   * Toggle the logic between AND and OR
   */
  ToggleLogic(): void {
    const newLogic: FilterLogic = this.Filter.logic === 'and' ? 'or' : 'and';
    this.emitChange({
      ...this.Filter,
      logic: newLogic
    });
  }

  /** @deprecated Use {@link ToggleLogic}. */
  toggleLogic(): void {
    return this.ToggleLogic();
  }

  /**
   * Set specific logic
   */
  SetLogic(logic: FilterLogic): void {
    if (this.Filter.logic !== logic) {
      this.emitChange({
        ...this.Filter,
        logic
      });
    }
  }

  /** @deprecated Use {@link SetLogic}. */
  setLogic(logic: FilterLogic): void {
    return this.SetLogic(logic);
  }

  /**
   * Add a new filter rule
   */
  AddRule(): void {
    const defaultField = this.fields[0]?.name || '';
    const newRule = CreateFilterRule(defaultField);

    this.emitChange({
      ...this.Filter,
      filters: [...(this.Filter.filters || []), newRule]
    });
  }

  /** @deprecated Use {@link AddRule}. */
  addRule(): void {
    return this.AddRule();
  }

  /**
   * Add a new nested group
   */
  AddGroup(): void {
    if (this.Depth >= this.MaxDepth) return;

    const defaultField = this.fields[0]?.name || '';
    const newGroup: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [CreateFilterRule(defaultField)]
    };

    this.emitChange({
      ...this.Filter,
      filters: [...(this.Filter.filters || []), newGroup]
    });
  }

  /** @deprecated Use {@link AddGroup}. */
  addGroup(): void {
    return this.AddGroup();
  }

  /**
   * Add a new related-entity filter node (`RelatedFilterDescriptor`) using the first available relationship option.
   */
  AddRelated(): void {
    if (!this.CanAddRelated() || this.RelatedOptions.length === 0) return;
    const newRelated = CreateRelatedFilter(this.RelatedOptions[0], 'any');
    this.emitChange({
      ...this.Filter,
      filters: [...(this.Filter.filters || []), newRelated],
    });
  }

  /**
   * Add a new list-membership filter node (`ListFilterDescriptor`) using the first available list option,
   * or request lazy list loading from the host when `AllowListFilters` is enabled and none are loaded yet.
   */
  AddList(): void {
    if (this.ListOptions.length === 0) {
      if (this.AllowListFilters) {
        this.RequestListOptions.emit();
      }
      return;
    }
    const newList = CreateListFilter(this.ListOptions[0].ListID, 'any');
    this.emitChange({
      ...this.Filter,
      filters: [...(this.Filter.filters || []), newList],
    });
  }

  /** Update a `RelatedFilterDescriptor` node at `index`. */
  OnRelatedChange(index: number, updated: RelatedFilterDescriptor): void {
    const filters = [...(this.Filter.filters || [])];
    filters[index] = updated;
    this.emitChange({ ...this.Filter, filters });
  }

  /** Switch the quantifier (`'any'` | `'none'`) on a related node. */
  OnRelatedQuantifierChange(index: number, quantifier: RelatedFilterQuantifier): void {
    const current = this.AsRelated(this.Filter.filters[index]);
    this.OnRelatedChange(index, { ...current, quantifier });
  }

  /** Switch the target relationship on a related node, resetting its child rules to match the new entity. */
  OnRelatedReferenceChange(index: number, optionKey: string): void {
    const current = this.AsRelated(this.Filter.filters[index]);
    const option = this.RelatedOptions.find((o) => o.Key === optionKey);
    if (!option) return;
    const next = CreateRelatedFilter(option, current.quantifier);
    this.OnRelatedChange(index, next);
  }

  /** Update the nested `where` group inside a related node. */
  OnRelatedWhereChange(index: number, updatedWhere: CompositeFilterDescriptor): void {
    const current = this.AsRelated(this.Filter.filters[index]);
    this.OnRelatedChange(index, { ...current, where: updatedWhere });
  }

  /** Update the quantifier (`'any'` | `'none'`) on a list membership node. */
  OnListQuantifierChange(index: number, quantifier: RelatedFilterQuantifier): void {
    const current = this.AsList(this.Filter.filters[index]);
    const filters = [...(this.Filter.filters || [])];
    filters[index] = { ...current, quantifier };
    this.emitChange({ ...this.Filter, filters });
  }

  /** Update the target `listId` on a list membership node. */
  OnListIdChange(index: number, listId: string): void {
    const current = this.AsList(this.Filter.filters[index]);
    const filters = [...(this.Filter.filters || [])];
    filters[index] = { ...current, list: { listId } };
    this.emitChange({ ...this.Filter, filters });
  }

  /**
   * Handle rule change at specified index
   */
  OnRuleChange(index: number, updatedRule: FilterDescriptor): void {
    const filters = [...(this.Filter.filters || [])];
    filters[index] = updatedRule;
    this.emitChange({
      ...this.Filter,
      filters
    });
  }

  /** @deprecated Use {@link OnRuleChange}. */
  onRuleChange(index: number, updatedRule: FilterDescriptor): void {
    return this.OnRuleChange(index, updatedRule);
  }

  /**
   * Handle nested group change at specified index
   */
  OnGroupChange(index: number, updatedGroup: CompositeFilterDescriptor): void {
    const filters = [...(this.Filter.filters || [])];
    filters[index] = updatedGroup;
    this.emitChange({
      ...this.Filter,
      filters
    });
  }

  /** @deprecated Use {@link OnGroupChange}. */
  onGroupChange(index: number, updatedGroup: CompositeFilterDescriptor): void {
    return this.OnGroupChange(index, updatedGroup);
  }

  /**
   * Delete filter at specified index
   */
  DeleteFilter(index: number): void {
    const filters = [...(this.Filter.filters || [])];
    filters.splice(index, 1);

    // Ensure at least one rule remains if this is the root
    if (this.IsRoot && filters.length === 0) {
      const defaultField = this.fields[0]?.name || '';
      filters.push(CreateFilterRule(defaultField));
    }

    this.emitChange({
      ...this.Filter,
      filters
    });
  }

  /** @deprecated Use {@link DeleteFilter}. */
  deleteFilter(index: number): void {
    return this.DeleteFilter(index);
  }

  /**
   * Delete this group (only for nested groups)
   */
  OnDelete(): void {
    this.Delete.emit();
  }

  /** @deprecated Use {@link OnDelete}. */
  onDelete(): void {
    return this.OnDelete();
  }

  /**
   * Check if a filter node is a composite (group) filter
   */
  IsGroup(filter: FilterNode): boolean {
    return IsCompositeFilter(filter);
  }

  /** @deprecated Use {@link IsGroup}. */
  isGroup(filter: FilterNode): boolean {
    return this.IsGroup(filter);
  }

  /**
   * Check if a filter node is a simple field rule
   */
  IsRule(filter: FilterNode): boolean {
    return IsSimpleFilter(filter);
  }

  /** @deprecated Use {@link IsRule}. */
  isRule(filter: FilterNode): boolean {
    return this.IsRule(filter);
  }

  /**
   * Type guard cast to FilterDescriptor
   */
  AsRule(filter: FilterNode): FilterDescriptor {
    return filter as FilterDescriptor;
  }

  /** @deprecated Use {@link AsRule}. */
  asRule(filter: FilterNode): FilterDescriptor {
    return this.AsRule(filter);
  }

  /**
   * Type guard cast to CompositeFilterDescriptor
   */
  AsGroup(filter: FilterNode): CompositeFilterDescriptor {
    return filter as CompositeFilterDescriptor;
  }

  /** @deprecated Use {@link AsGroup}. */
  asGroup(filter: FilterNode): CompositeFilterDescriptor {
    return this.AsGroup(filter);
  }

  /** Check if a filter node is a related-entity filter (`RelatedFilterDescriptor`). */
  IsRelated(filter: FilterNode): boolean {
    return IsRelatedFilter(filter);
  }

  /** Cast a filter node to `RelatedFilterDescriptor`. */
  AsRelated(filter: FilterNode): RelatedFilterDescriptor {
    return filter as RelatedFilterDescriptor;
  }

  /** Check if a filter node is a list membership filter (`ListFilterDescriptor`). */
  IsList(filter: FilterNode): boolean {
    return IsListFilter(filter);
  }

  /** Cast a filter node to `ListFilterDescriptor`. */
  AsList(filter: FilterNode): ListFilterDescriptor {
    return filter as ListFilterDescriptor;
  }

  /** Resolve the option key for a `RelatedFilterDescriptor`. */
  GetRelatedKey(node: RelatedFilterDescriptor): string {
    return RelatedOptionKey(node.related);
  }

  /** Resolve the display label for a `RelatedFilterDescriptor` when its option is not in `RelatedOptions`. */
  GetRelatedFallbackLabel(node: RelatedFilterDescriptor): string {
    const r = node.related;
    if (r.kind === 'reverse') return `${r.relatedEntity} (${r.joinField})`;
    if (r.kind === 'forward') return `${r.relatedEntity} (${r.field})`;
    return `${r.relatedEntity} (${r.recordIdField})`;
  }

  /** True if `RelatedOptions` already contains the option matching `node`. */
  HasRelatedOption(node: RelatedFilterDescriptor): boolean {
    const key = this.GetRelatedKey(node);
    return this.RelatedOptions.some((o) => o.Key === key);
  }

  /** Resolve target fields for a `RelatedFilterDescriptor` (lazily invoking `ResolveFields` once). */
  GetRelatedFields(node: RelatedFilterDescriptor): FilterFieldInfo[] {
    const key = this.GetRelatedKey(node);
    return ResolveRelatedOptionFields(this.RelatedOptions.find((o) => o.Key === key));
  }

  /** Resolve nested related options for multi-hop authoring inside a `RelatedFilterDescriptor` (lazily invoking `ResolveRelatedOptions` once). */
  GetNestedRelatedOptions(node: RelatedFilterDescriptor): FilterRelatedOption[] {
    const key = this.GetRelatedKey(node);
    return ResolveNestedRelatedOptions(this.RelatedOptions.find((o) => o.Key === key));
  }

  /** Resolve nested list options for a `RelatedFilterDescriptor`. */
  GetNestedListOptions(node: RelatedFilterDescriptor): FilterListOption[] {
    const key = this.GetRelatedKey(node);
    return this.RelatedOptions.find((o) => o.Key === key)?.ListOptions ?? [];
  }

  /** True if `ListOptions` contains a list matching `listId` (case-insensitive UUID match). */
  HasListOption(listId: string): boolean {
    const lower = (listId ?? '').toLowerCase();
    return this.ListOptions.some((o) => o.ListID.toLowerCase() === lower);
  }

  /** True when another level of related-entity nesting can be added (`Depth < MaxDepth`). */
  CanAddRelated(): boolean {
    return this.Depth < this.MaxDepth;
  }

  /**
   * Check if we can add more nested groups
   */
  CanAddGroup(): boolean {
    return this.Depth < this.MaxDepth;
  }

  /** @deprecated Use {@link CanAddGroup}. */
  canAddGroup(): boolean {
    return this.CanAddGroup();
  }

  /**
   * Emit the filter change event
   */
  private emitChange(filter: CompositeFilterDescriptor): void {
    this.FilterChange.emit(filter);
  }

  /**
   * Track by function for ngFor optimization
   */
  TrackByIndex(index: number): number {
    return index;
  }

  /** @deprecated Use {@link TrackByIndex}. */
  trackByIndex(index: number): number {
    return this.TrackByIndex(index);
  }
}
