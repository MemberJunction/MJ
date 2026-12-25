import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import { EntityFieldInfo, EntityInfo, type CompositeFilterDescriptor } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CreateEmptyFilter, type FilterFieldInfo, type FilterFieldType } from '@memberjunction/ng-filter-builder';

/**
 * Wraps `<mj-filter-builder>` inside `<mj-dialog>` inside `ng-entity-viewer` so the visual
 * filter builder opens as a keyboard-accessible modal without altering `packages/Angular/Generic/filter-builder`.
 */
@Component({
  standalone: false,
  selector: 'mj-filter-builder-dialog',
  templateUrl: './filter-builder-dialog.component.html',
  styleUrls: ['./filter-builder-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FilterBuilderDialogComponent extends BaseAngularComponent implements OnChanges {
  @Input() Visible: boolean = false;
  @Input() Entity: EntityInfo | null = null;
  @Input() Fields: FilterFieldInfo[] = [];
  @Input() Filter: CompositeFilterDescriptor | null = null;
  @Input() Title: string = 'Edit Filters';
  @Input() SmartFilterEnabled: boolean = false;
  @Input() SmartFilterPrompt: string = '';

  @Output() Close = new EventEmitter<void>();
  @Output() Apply = new EventEmitter<CompositeFilterDescriptor>();
  @Output() ClearSmartFilter = new EventEmitter<void>();

  public PendingFilter: CompositeFilterDescriptor = CreateEmptyFilter();
  public ResolvedFields: FilterFieldInfo[] = [];

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['Fields'] || changes['Entity']) {
      this.ResolvedFields = this.resolveFilterFields();
    }
    if (changes['Filter'] || (changes['Visible'] && this.Visible)) {
      this.PendingFilter = this.cloneFilter(this.Filter);
    }
  }

  public OnPendingFilterChange(filter: CompositeFilterDescriptor): void {
    this.PendingFilter = filter;
  }

  public OnApply(explicitFilter?: CompositeFilterDescriptor): void {
    const next = this.cloneFilter(explicitFilter ?? this.PendingFilter);
    this.Apply.emit(next);
  }

  public OnCancel(): void {
    this.Close.emit();
  }

  public OnClearSmartFilter(): void {
    this.ClearSmartFilter.emit();
  }

  private resolveFilterFields(): FilterFieldInfo[] {
    if (this.Fields && this.Fields.length > 0) {
      return this.Fields;
    }
    if (!this.Entity) {
      return [];
    }
    const user = this.ProviderToUse?.CurrentUser ?? null;
    const denied = user && this.Entity.EffectiveReadFieldSecurityApplies
      ? this.Entity.GetEffectiveDeniedReadFields(user)
      : new Set<string>();

    return this.Entity.Fields
      .filter((f) => !f.IsBinaryFieldType && !f.Name.startsWith('__mj_'))
      .filter((f) => !denied.has(f.Name.trim().toLowerCase()))
      .map((field) => ({
        name: field.Name,
        displayName: field.DisplayNameOrName,
        type: this.mapFieldType(field),
        description: field.Description || undefined,
        lookupEntityName: field.RelatedEntity || undefined,
        valueList:
          field.ValueListType === 'List' && field.EntityFieldValues?.length > 0
            ? field.EntityFieldValues.map((v) => ({ value: v.Value, label: v.Value }))
            : undefined,
      }));
  }

  private mapFieldType(field: EntityFieldInfo): FilterFieldType {
    if (field.RelatedEntity) {
      return 'lookup';
    }
    const sqlType = field.Type.toLowerCase();
    if (sqlType.includes('bit') || sqlType === 'boolean') {
      return 'boolean';
    }
    if (sqlType.includes('date') || sqlType.includes('time')) {
      return 'date';
    }
    if (
      sqlType.includes('int') ||
      sqlType.includes('decimal') ||
      sqlType.includes('numeric') ||
      sqlType.includes('float') ||
      sqlType.includes('real') ||
      sqlType.includes('money')
    ) {
      return 'number';
    }
    return 'string';
  }

  private cloneFilter(filter: CompositeFilterDescriptor | null | undefined): CompositeFilterDescriptor {
    if (!filter || !Array.isArray(filter.filters)) {
      return CreateEmptyFilter();
    }
    return JSON.parse(JSON.stringify(filter)) as CompositeFilterDescriptor;
  }
}
