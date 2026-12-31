import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo } from '@memberjunction/core';
import {
  CardsLayoutMode,
  CardsViewConfigSpec,
  PivotNumberFormat,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

interface CardsDropdownOption {
  Value: string;
  Label: string;
}

const LAYOUT_OPTIONS: readonly CardsDropdownOption[] = [
  { Value: 'magazine', Label: 'Magazine Grid' },
  { Value: 'masonry', Label: 'Masonry Gallery' },
  { Value: 'compact', Label: 'Compact List' },
];

const METRIC_FORMAT_OPTIONS: readonly CardsDropdownOption[] = [
  { Value: 'number', Label: 'Number' },
  { Value: 'currency', Label: 'Currency ($)' },
  { Value: 'percent', Label: 'Percent (%)' },
  { Value: 'compact', Label: 'Compact (1.2K)' },
  { Value: 'integer', Label: 'Integer' },
];

/**
 * Configuration property sheet for {@link CardsViewType} (`IViewPropSheet<CardsViewConfigSpec>`).
 * Exposes Layout mode, Field-Role mapping (Cover, Title, Subtitle, KPI Metric, Badge, Description,
 * Footer Fields), GroupBy sectioning, Quick Actions toggle, and Multi-Select toggle.
 */
@Component({
  standalone: false,
  selector: 'mj-cards-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="cards-prop-sheet" data-testid="cards-prop-sheet">
      <div class="cards-prop-grid">
        <div class="cards-prop-row">
          <span class="cards-prop-label">Layout</span>
          <mj-dropdown
            AriaLabel="Layout"
            data-testid="cards-layout-select"
            [Data]="LayoutOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="Layout"
            (ValueChange)="OnLayoutChange($event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">Group By</span>
          <mj-dropdown
            AriaLabel="Group By"
            data-testid="cards-groupby-select"
            [Data]="OptionalAllFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="GroupByField"
            (ValueChange)="OnOptionalFieldChange('groupByField', $event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">Cover / Image Field</span>
          <mj-dropdown
            AriaLabel="Cover / Image Field"
            data-testid="cards-cover-select"
            [Data]="OptionalStringFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="CoverField"
            (ValueChange)="OnOptionalFieldChange('coverField', $event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">Title Field</span>
          <mj-dropdown
            AriaLabel="Title Field"
            data-testid="cards-title-select"
            [Data]="OptionalAllFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="TitleField"
            (ValueChange)="OnOptionalFieldChange('titleField', $event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">Subtitle Field</span>
          <mj-dropdown
            AriaLabel="Subtitle Field"
            data-testid="cards-subtitle-select"
            [Data]="OptionalAllFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="SubtitleField"
            (ValueChange)="OnOptionalFieldChange('subtitleField', $event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">KPI Metric Field</span>
          <mj-dropdown
            AriaLabel="KPI Metric Field"
            data-testid="cards-metric-select"
            [Data]="OptionalNumericFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="MetricField"
            (ValueChange)="OnOptionalFieldChange('metricField', $event)">
          </mj-dropdown>
        </div>

        @if (MetricField) {
          <div class="cards-prop-row">
            <span class="cards-prop-label">KPI Format</span>
            <mj-dropdown
              AriaLabel="KPI Format"
              data-testid="cards-metric-format-select"
              [Data]="MetricFormatOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="MetricFormat"
              (ValueChange)="OnMetricFormatChange($event)">
            </mj-dropdown>
          </div>
        }

        <div class="cards-prop-row">
          <span class="cards-prop-label">Badge Field</span>
          <mj-dropdown
            AriaLabel="Badge Field"
            data-testid="cards-badge-select"
            [Data]="OptionalAllFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="BadgeField"
            (ValueChange)="OnOptionalFieldChange('badgeField', $event)">
          </mj-dropdown>
        </div>

        <div class="cards-prop-row">
          <span class="cards-prop-label">Description Field</span>
          <mj-dropdown
            AriaLabel="Description Field"
            data-testid="cards-description-select"
            [Data]="OptionalStringFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="DescriptionField"
            (ValueChange)="OnOptionalFieldChange('descriptionField', $event)">
          </mj-dropdown>
        </div>
      </div>

      @if (AllFields.length > 0) {
        <div class="cards-prop-section">
          <span class="cards-prop-label">Footer Fields</span>
          <div class="cards-footer-chips" data-testid="cards-footer-fields">
            @for (f of AllFields; track f.Name) {
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="IsFooterFieldSelected(f.Name) ? 'primary' : 'outline'"
                (click)="ToggleFooterField(f.Name)">
                {{ f.DisplayNameOrName }}
              </button>
            }
          </div>
        </div>
      }

      <div class="cards-prop-toggles">
        <label class="cards-prop-toggle" data-testid="cards-quick-actions-toggle">
          <mj-switch
            [ngModel]="ShowQuickActions"
            (ngModelChange)="Patch({ showQuickActions: $event })">
          </mj-switch>
          <span>Hover Quick Actions</span>
        </label>

        <label class="cards-prop-toggle" data-testid="cards-multiselect-toggle">
          <mj-switch
            [ngModel]="EnableMultiSelect"
            (ngModelChange)="Patch({ enableMultiSelect: $event })">
          </mj-switch>
          <span>Multi-Select Batch Bar</span>
        </label>
      </div>
    </div>
  `,
  styles: [`
    .cards-prop-sheet {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 12px;
      background: var(--mj-bg-surface);
    }
    .cards-prop-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }
    .cards-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 175px;
    }
    .cards-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
    .cards-prop-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .cards-footer-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-height: 120px;
      overflow-y: auto;
    }
    .cards-prop-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 18px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .cards-prop-toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
  `],
})
export class CardsViewPropSheetComponent implements IViewPropSheet<CardsViewConfigSpec> {
  private _entity: EntityInfo | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.rebuildFieldOptions();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: CardsViewConfigSpec = {};

  @Output() configChange = new EventEmitter<CardsViewConfigSpec>();

  public readonly LayoutOptions = LAYOUT_OPTIONS;
  public readonly MetricFormatOptions = METRIC_FORMAT_OPTIONS;

  public AllFields: EntityFieldInfo[] = [];
  public OptionalAllFieldOptions: CardsDropdownOption[] = [];
  public OptionalStringFieldOptions: CardsDropdownOption[] = [];
  public OptionalNumericFieldOptions: CardsDropdownOption[] = [];

  public get Layout(): CardsLayoutMode {
    return this.config?.layout ?? 'magazine';
  }

  public get GroupByField(): string {
    return this.config?.groupByField ?? '';
  }

  public get CoverField(): string {
    return this.config?.coverField ?? '';
  }

  public get TitleField(): string {
    return this.config?.titleField ?? '';
  }

  public get SubtitleField(): string {
    return this.config?.subtitleField ?? '';
  }

  public get MetricField(): string {
    return this.config?.metricField ?? '';
  }

  public get MetricFormat(): PivotNumberFormat {
    return this.config?.metricFormat ?? 'compact';
  }

  public get BadgeField(): string {
    return this.config?.badgeField ?? '';
  }

  public get DescriptionField(): string {
    return this.config?.descriptionField ?? '';
  }

  public get ShowQuickActions(): boolean {
    return this.config?.showQuickActions ?? true;
  }

  public get EnableMultiSelect(): boolean {
    return this.config?.enableMultiSelect ?? false;
  }

  public IsFooterFieldSelected(fieldName: string): boolean {
    const selected = this.config?.footerFields ?? [];
    return selected.some((f) => f.toLowerCase() === fieldName.toLowerCase());
  }

  public ToggleFooterField(fieldName: string): void {
    const current = [...(this.config?.footerFields ?? [])];
    const idx = current.findIndex((f) => f.toLowerCase() === fieldName.toLowerCase());
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      current.push(fieldName);
    }
    this.Patch({ footerFields: current });
  }

  public OnLayoutChange(val: unknown): void {
    if (val === 'magazine' || val === 'masonry' || val === 'compact') {
      this.Patch({ layout: val });
    }
  }

  public OnMetricFormatChange(val: unknown): void {
    if (
      val === 'number' ||
      val === 'currency' ||
      val === 'percent' ||
      val === 'compact' ||
      val === 'integer'
    ) {
      this.Patch({ metricFormat: val });
    }
  }

  public OnOptionalFieldChange(
    key: 'groupByField' | 'coverField' | 'titleField' | 'subtitleField' | 'metricField' | 'badgeField' | 'descriptionField',
    val: unknown
  ): void {
    const str = typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
    this.Patch({ [key]: str });
  }

  public Patch(change: Partial<CardsViewConfigSpec>): void {
    this.config = { ...this.config, ...change };
    this.configChange.emit(this.config);
  }

  private rebuildFieldOptions(): void {
    const fields = (this._entity?.Fields ?? []).filter(
      (f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_')
    );
    this.AllFields = fields;
    const autoOpt: CardsDropdownOption = { Value: '', Label: '(Auto / None)' };
    this.OptionalAllFieldOptions = [
      autoOpt,
      ...fields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
    this.OptionalStringFieldOptions = [
      autoOpt,
      ...fields
        .filter((f) => f.TSType === EntityFieldTSType.String)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
    this.OptionalNumericFieldOptions = [
      autoOpt,
      ...fields
        .filter((f) => f.TSType === EntityFieldTSType.Number)
        .map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }
}
