import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo } from '@memberjunction/core';
import {
  TagCloudColorScheme,
  TagCloudViewConfigSpec,
  TagCloudWeightOp,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

interface TagCloudDropdownOption {
  Value: string;
  Label: string;
}

const SOURCE_MODE_OPTIONS: readonly TagCloudDropdownOption[] = [
  { Value: 'field', Label: 'Entity Field' },
  { Value: 'tagged_items', Label: 'MJ: Tagged Items' },
];

const WEIGHT_OP_OPTIONS: readonly TagCloudDropdownOption[] = [
  { Value: 'count', Label: 'Frequency (Count)' },
  { Value: 'sum', Label: 'Sum of Field' },
  { Value: 'avg', Label: 'Average of Field' },
];

const COLOR_SCHEME_OPTIONS: readonly TagCloudDropdownOption[] = [
  { Value: 'categorical', Label: 'Categorical Palette' },
  { Value: 'brand', Label: 'Brand Accent' },
  { Value: 'sequential', Label: 'Weight Gradient' },
];

/** Default maximum distinct tags shown when `config.maxTags` is unset. */
const DEFAULT_MAX_TAGS = 60; // UX density: keeps SVG word cloud legible without crowding
/** Default minimum tag frequency when `config.minFrequency` is unset. */
const DEFAULT_MIN_FREQUENCY = 1; // Inclusion default: show every tag appearing at least once

/**
 * Returns true when a field holds a raw GUID / foreign-key identifier rather than human-readable labels.
 */
function isGuidOrRawForeignKeyField(field: EntityFieldInfo): boolean {
  const sqlType = (field.Type ?? '').trim().toLowerCase();
  if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
    return true;
  }
  if (field.RelatedEntityID && !field.IsVirtual) {
    return true;
  }
  return false;
}

/**
 * Resolves the default tag/category text field for an entity when `fieldName` is not explicitly configured.
 * Skips raw GUID/UUID foreign-key columns so virtual display siblings (`Category`, `Type`, etc.) are chosen.
 */
export function ResolveDefaultTagCloudField(entity: EntityInfo | null): string {
  if (!entity?.Fields?.length) return '';
  const candidates = entity.Fields.filter(
    (f) =>
      f.TSType === EntityFieldTSType.String &&
      !f.IsPrimaryKey &&
      !isGuidOrRawForeignKeyField(f) &&
      !f.Name.toLowerCase().startsWith('__mj_')
  );
  const preferredKeywords = ['tag', 'category', 'type', 'status', 'stage', 'label', 'industry', 'department'];
  for (const kw of preferredKeywords) {
    const match = candidates.find((f) => f.Name.toLowerCase().includes(kw));
    if (match) return match.Name;
  }
  const defaultInView = candidates.find((f) => f.DefaultInView && !f.IsNameField);
  if (defaultInView) return defaultInView.Name;
  return candidates[0]?.Name ?? entity.NameField?.Name ?? '';
}

/**
 * Configuration property sheet for {@link TagCloudViewType} (`IViewPropSheet<TagCloudViewConfigSpec>`).
 */
@Component({
  standalone: false,
  selector: 'mj-tag-cloud-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="tag-cloud-prop-sheet" data-testid="tag-cloud-prop-sheet">
      <div class="tag-cloud-prop-row">
        <span class="tag-cloud-prop-label">Tag Source</span>
        <mj-dropdown
          AriaLabel="Tag Source"
          data-testid="tag-cloud-source-mode-select"
          [Data]="SourceModeOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [ngModel]="SourceMode"
          (ValueChange)="OnSourceModeChange($event)">
        </mj-dropdown>
      </div>

      @if (SourceMode === 'field') {
        <div class="tag-cloud-prop-row">
          <span class="tag-cloud-prop-label">Tag / Category Field</span>
          <mj-dropdown
            AriaLabel="Tag / Category Field"
            data-testid="tag-cloud-field-select"
            [Data]="TextFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="FieldName"
            (ValueChange)="OnFieldNameChange($event)">
          </mj-dropdown>
        </div>
      }

      <div class="tag-cloud-prop-row">
        <span class="tag-cloud-prop-label">Size Weight By</span>
        <mj-dropdown
          AriaLabel="Size Weight By"
          data-testid="tag-cloud-weight-op-select"
          [Data]="WeightOpOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [ngModel]="WeightOp"
          (ValueChange)="OnWeightOpChange($event)">
        </mj-dropdown>
      </div>

      @if (SourceMode === 'field' && WeightOp !== 'count') {
        <div class="tag-cloud-prop-row">
          <span class="tag-cloud-prop-label">Numeric Weight Field</span>
          <mj-dropdown
            AriaLabel="Numeric Weight Field"
            data-testid="tag-cloud-weight-field-select"
            [Data]="NumericFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="WeightField"
            (ValueChange)="OnWeightFieldChange($event)">
          </mj-dropdown>
        </div>
      }

      <div class="tag-cloud-prop-row">
        <span class="tag-cloud-prop-label">Color Scheme</span>
        <mj-dropdown
          AriaLabel="Color Scheme"
          data-testid="tag-cloud-color-scheme-select"
          [Data]="ColorSchemeOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [ngModel]="ColorScheme"
          (ValueChange)="OnColorSchemeChange($event)">
        </mj-dropdown>
      </div>

      <div class="tag-cloud-prop-row tag-cloud-prop-row--compact">
        <label class="tag-cloud-prop-label" for="tag-cloud-max-tags">Max Tags</label>
        <input
          id="tag-cloud-max-tags"
          data-testid="tag-cloud-max-tags-input"
          type="number"
          class="tag-cloud-prop-input"
          min="5"
          max="250"
          [ngModel]="MaxTags"
          (ngModelChange)="OnMaxTagsChange($event)" />
      </div>

      <div class="tag-cloud-prop-row tag-cloud-prop-row--compact">
        <label class="tag-cloud-prop-label" for="tag-cloud-min-freq">Min Frequency</label>
        <input
          id="tag-cloud-min-freq"
          data-testid="tag-cloud-min-freq-input"
          type="number"
          class="tag-cloud-prop-input"
          min="1"
          max="100"
          [ngModel]="MinFrequency"
          (ngModelChange)="OnMinFrequencyChange($event)" />
      </div>

      @if (SourceMode === 'field') {
        <div class="tag-cloud-prop-row tag-cloud-prop-row--compact">
          <label class="tag-cloud-prop-label" for="tag-cloud-delimiters">Split Delimiters</label>
          <input
            id="tag-cloud-delimiters"
            data-testid="tag-cloud-delimiters-input"
            type="text"
            class="tag-cloud-prop-input"
            placeholder=",;|"
            [ngModel]="SplitDelimiters"
            (ngModelChange)="OnSplitDelimitersChange($event)" />
        </div>
      }
    </div>
  `,
  styles: [`
    .tag-cloud-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface);
    }
    .tag-cloud-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 180px;
    }
    .tag-cloud-prop-row--compact {
      min-width: 120px;
      max-width: 150px;
    }
    .tag-cloud-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
    .tag-cloud-prop-input {
      height: 32px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
    }
    .tag-cloud-prop-input:focus {
      outline: none;
      border-color: var(--mj-border-focus);
    }
  `],
})
export class TagCloudViewPropSheetComponent implements IViewPropSheet<TagCloudViewConfigSpec> {
  private _entity: EntityInfo | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.rebuildFieldLists();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: TagCloudViewConfigSpec = {};

  @Output() configChange = new EventEmitter<TagCloudViewConfigSpec>();

  public readonly SourceModeOptions = SOURCE_MODE_OPTIONS;
  public readonly WeightOpOptions = WEIGHT_OP_OPTIONS;
  public readonly ColorSchemeOptions = COLOR_SCHEME_OPTIONS;

  public TextFieldOptions: TagCloudDropdownOption[] = [];
  public NumericFieldOptions: TagCloudDropdownOption[] = [];

  public get SourceMode(): 'field' | 'tagged_items' {
    return this.config?.sourceMode ?? 'field';
  }

  public get FieldName(): string {
    return this.config?.fieldName || ResolveDefaultTagCloudField(this._entity);
  }

  public get WeightOp(): TagCloudWeightOp {
    return this.config?.weightOp ?? 'count';
  }

  public get WeightField(): string {
    return this.config?.weightField ?? '';
  }

  public get ColorScheme(): TagCloudColorScheme {
    return this.config?.colorScheme ?? 'categorical';
  }

  public get MaxTags(): number {
    return this.config?.maxTags ?? DEFAULT_MAX_TAGS;
  }

  public get MinFrequency(): number {
    return this.config?.minFrequency ?? DEFAULT_MIN_FREQUENCY;
  }

  public get SplitDelimiters(): string {
    return this.config?.splitDelimiters ?? ',;|';
  }

  public OnSourceModeChange(val: unknown): void {
    if (val === 'field' || val === 'tagged_items') {
      this.Patch({ sourceMode: val });
    }
  }

  public OnFieldNameChange(val: unknown): void {
    if (typeof val === 'string' && val.trim().length > 0) {
      this.Patch({ fieldName: val.trim() });
    }
  }

  public OnWeightOpChange(val: unknown): void {
    if (val === 'count' || val === 'sum' || val === 'avg') {
      const nextWeightField =
        val !== 'count' && !this.config?.weightField
          ? this.NumericFieldOptions[0]?.Value
          : this.config?.weightField;
      this.Patch({ weightOp: val, ...(nextWeightField ? { weightField: nextWeightField } : {}) });
    }
  }

  public OnWeightFieldChange(val: unknown): void {
    if (typeof val === 'string') {
      this.Patch({ weightField: val.trim() || undefined });
    }
  }

  public OnColorSchemeChange(val: unknown): void {
    if (val === 'brand' || val === 'categorical' || val === 'sequential') {
      this.Patch({ colorScheme: val });
    }
  }

  public OnMaxTagsChange(val: unknown): void {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 1) {
      this.Patch({ maxTags: Math.round(num) });
    }
  }

  public OnMinFrequencyChange(val: unknown): void {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 1) {
      this.Patch({ minFrequency: Math.round(num) });
    }
  }

  public OnSplitDelimitersChange(val: unknown): void {
    if (typeof val === 'string') {
      this.Patch({ splitDelimiters: val });
    }
  }

  public Patch(change: Partial<TagCloudViewConfigSpec>): void {
    this.config = { ...this.config, ...change };
    this.configChange.emit(this.config);
  }

  private rebuildFieldLists(): void {
    const fields: EntityFieldInfo[] = (this._entity?.Fields ?? []).filter(
      (f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_')
    );
    this.TextFieldOptions = fields
      .filter((f) => f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean)
      .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
    this.NumericFieldOptions = fields
      .filter((f) => f.TSType === EntityFieldTSType.Number)
      .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
  }
}
