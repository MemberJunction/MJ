import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartDateBucket,
  NormalizePivotCellVisualization,
  PivotAggregateOp,
  PivotNumberFormat,
  PivotShowAs,
  PivotValueConfig,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import {
  CreateDefaultPivotValueRangeRule,
  IsPivotColorScalePreset,
  IsPivotIconSetPreset,
  IsPivotSemanticTone,
  PIVOT_COLOR_SCALE_OPTIONS,
  PIVOT_ICON_SET_OPTIONS,
  PIVOT_PRESET_ICONS,
  PIVOT_SEMANTIC_TONE_OPTIONS,
  ResolveEffectivePivotColorScale,
  type PivotColorScalePreset,
  type PivotColumnFormatRule,
  type PivotIconPosition,
  type PivotIconSetPreset,
  type PivotSemanticTone,
  type PivotValueRangeRule,
} from '@memberjunction/display-core';
import { IViewPropSheet } from '../view-type.contracts';
import { PersistedDrilldownTab } from './drilldown-tabs.helper';

/** Visual overlay applied to pivot data cells. */
export type PivotCellVisualization = 'none' | 'heatmap' | 'databars';

/**
 * Serializable value metric entry stored inside {@link PivotViewConfig}.
 */
export interface PivotViewValueSpec {
  field: string;
  op: PivotAggregateOp;
  label?: string;
  showAs?: PivotShowAs;
  format?: PivotNumberFormat;
  currencyCode?: string;
  decimals?: number;
}

/** Persisted drilldown selection for Pivot view refresh restoration. */
export interface PivotDrilldownSelection {
  RowLabels?: string[];
  ColumnLabels?: string[];
  ColKey?: string;
}

/**
 * Configuration persisted for a Pivot view type (`PivotViewType`).
 */
export interface PivotViewConfig {
  /** Primary row grouping field names (supports multi-level row hierarchies). */
  rowFields?: string[];
  /** Primary column grouping field names. */
  columnFields?: string[];
  /** Metric aggregations computed per cell (supports multiple metrics, ShowAs, Format). */
  values?: PivotViewValueSpec[];
  /** Label shown for blank/null dimension values. */
  blankLabel?: string;
  /** Whether to render column and grand total footer rows (default `true`). */
  showGrandTotals?: boolean;
  /** Whether to emit collapsible parent subtotal rows for multi-level row hierarchies (default `true` when >1 row field). */
  showSubtotals?: boolean;
  /** Serialized parent row keys currently collapsed in multi-level row hierarchies. */
  collapsedRowKeys?: string[];
  /** Optional date bucketing granularity per dimension field name. */
  dateBuckets?: Record<string, ChartDateBucket>;
  /** Conditional cell visualization (`'none' | 'heatmap' | 'databars'`, default `'none'`). */
  cellVisualization?: PivotCellVisualization;
  /** @deprecated Legacy alias normalized into `cellVisualization` by {@link NormalizePivotCellVisualization}. */
  heatmapMode?: 'none' | 'heatmap' | 'data_bars' | 'databars';
  /** Built-in semantic color scale preset for heatmap cells and data bars. */
  colorScale?: PivotColorScalePreset;
  /** Assign distinct harmonious semantic tones per pivot column group. */
  colorByColumn?: boolean;
  /** Built-in semantic icon set rendered alongside cell values. */
  iconSet?: PivotIconSetPreset;
  /** Horizontal placement of conditional formatting icons within cells. */
  iconPosition?: PivotIconPosition;
  /** Declarative value-range rules for colors and icons. */
  valueRanges?: readonly PivotValueRangeRule[];
  /** Per-column or per-measure conditional formatting overrides. */
  columnRules?: readonly PivotColumnFormatRule[];
  /** Row sort direction (`'asc' | 'desc'`, default `'asc'`). */
  sortDirection?: 'asc' | 'desc';
  /** Compact Home Dashboard / Docs / Slides card mode (hides toolbar and Field Wells chrome). */
  compactCardMode?: boolean;
  /** Legacy single-tab persisted drilldown selection (migrated into `drilldownTabs`). */
  drilldown?: PivotDrilldownSelection | null;
  /** Serializable open multi-tab drill-down slices (no raw record arrays). */
  drilldownTabs?: PersistedDrilldownTab[];
  /** Currently focused drill-down tab ID. */
  activeDrilldownTabId?: string | null;
  /** Vertical `<mj-split-pane>` drill-down bottom pane percentage (20–75). */
  drilldownSplitSize?: number;
}

/** Option item bound to `<mj-dropdown>` inside the Pivot property sheet. */
export interface PivotDropdownOption {
  Value: string;
  Label: string;
}

const PIVOT_OP_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'count', Label: 'Count' },
  { Value: 'count_distinct', Label: 'Count Distinct' },
  { Value: 'sum', Label: 'Sum' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Minimum' },
  { Value: 'max', Label: 'Maximum' },
];

const PIVOT_SHOW_AS_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'value', Label: 'Value' },
  { Value: 'percent_of_row', Label: '% of Row' },
  { Value: 'percent_of_col', Label: '% of Column' },
  { Value: 'percent_of_total', Label: '% of Total' },
];

const PIVOT_FORMAT_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'number', Label: 'Number' },
  { Value: 'currency', Label: 'Currency ($)' },
  { Value: 'percent', Label: 'Percent (%)' },
  { Value: 'compact', Label: 'Compact (1.2K)' },
  { Value: 'integer', Label: 'Integer' },
];

const PIVOT_DATE_BUCKET_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: '', Label: 'Exact' },
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

/**
 * Next-Gen Pivot Field Wells & Configuration property sheet implementing {@link IViewPropSheet}.
 * Supports multi-level row/column hierarchies, date bucketing, multiple value metrics with
 * `ShowAs` + `Format`, subtotal/grand-total toggles, and works both inside the collapsible
 * right-hand Field Wells drawer (`DrawerMode = true`) and standalone in config panels.
 */
let nextPivotSheetInstanceId = 0;

@Component({
  standalone: false,
  selector: 'mj-pivot-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="pivot-prop-sheet" [class.pivot-prop-sheet--drawer]="DrawerMode">
      <!-- ROWS (HIERARCHY) WELL -->
      <section class="pivot-well-section" data-testid="pivot-rows-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">ROWS (HIERARCHY)</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-row-btn"
            [disabled]="AvailableRowFieldsToAdd.length === 0"
            (click)="AddNextRowField()">
            + Add
          </button>
        </div>

        <div class="pivot-well-item">
          <mj-dropdown
            AriaLabel="Row dimension"
            data-testid="pivot-row-field-select"
            [Data]="RowDimensionOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="PrimaryRowField"
            (ValueChange)="UpdateRowFieldAt(0, AsString($event))">
          </mj-dropdown>
          @if (IsDateField(PrimaryRowField)) {
            <mj-dropdown
              class="pivot-bucket-select"
              AriaLabel="Row date bucket"
              data-testid="pivot-row-date-bucket-select"
              [Data]="DateBucketOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="GetDateBucket(PrimaryRowField)"
              (ValueChange)="UpdateDateBucket(PrimaryRowField, AsString($event))">
            </mj-dropdown>
          }
        </div>

        @for (rowField of ExtraRowFields; track rowField; let idx = $index) {
          <div class="pivot-well-chip" data-testid="pivot-extra-row-chip">
            <span class="pivot-well-chip-name">{{ GetFieldDisplayName(rowField) }}</span>
            @if (IsDateField(rowField)) {
              <mj-dropdown
                class="pivot-bucket-select"
                AriaLabel="Date bucket"
                [Data]="DateBucketOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="GetDateBucket(rowField)"
                (ValueChange)="UpdateDateBucket(rowField, AsString($event))">
              </mj-dropdown>
            }
            <div class="pivot-well-chip-actions">
              <button type="button" class="pivot-icon-btn" title="Move up" (click)="MoveRowField(idx + 1, -1)">
                <i class="fa-solid fa-chevron-up" aria-hidden="true"></i>
              </button>
              <button type="button" class="pivot-icon-btn" title="Remove row level" data-testid="pivot-remove-row-btn" (click)="RemoveRowFieldAt(idx + 1)">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        }
      </section>

      <!-- COLUMNS WELL -->
      <section class="pivot-well-section" data-testid="pivot-columns-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">COLUMNS</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-col-btn"
            [disabled]="AvailableColumnFieldsToAdd.length === 0"
            (click)="AddNextColumnField()">
            + Add
          </button>
        </div>

        <div class="pivot-well-item">
          <mj-dropdown
            AriaLabel="Column dimension"
            data-testid="pivot-column-field-select"
            [Data]="ColumnDimensionOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="PrimaryColumnField"
            (ValueChange)="UpdateColumnFieldAt(0, AsString($event))">
          </mj-dropdown>
          @if (IsDateField(PrimaryColumnField)) {
            <mj-dropdown
              class="pivot-bucket-select"
              AriaLabel="Column date bucket"
              data-testid="pivot-col-date-bucket-select"
              [Data]="DateBucketOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="GetDateBucket(PrimaryColumnField)"
              (ValueChange)="UpdateDateBucket(PrimaryColumnField, AsString($event))">
            </mj-dropdown>
          }
        </div>

        @for (colField of ExtraColumnFields; track colField; let idx = $index) {
          <div class="pivot-well-chip" data-testid="pivot-extra-col-chip">
            <span class="pivot-well-chip-name">{{ GetFieldDisplayName(colField) }}</span>
            <div class="pivot-well-chip-actions">
              <button type="button" class="pivot-icon-btn" title="Move up" (click)="MoveColumnField(idx + 1, -1)">
                <i class="fa-solid fa-chevron-up" aria-hidden="true"></i>
              </button>
              <button type="button" class="pivot-icon-btn" title="Remove column level" (click)="RemoveColumnFieldAt(idx + 1)">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        }
      </section>

      <!-- VALUES (MEASURES) WELL -->
      <section class="pivot-well-section" data-testid="pivot-values-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">VALUES (MEASURES)</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-metric-btn"
            (click)="AddMetric()">
            + Add
          </button>
        </div>

        @for (metric of EffectiveMetrics; track $index; let mi = $index) {
          <div class="pivot-metric-card" data-testid="pivot-metric-card">
            <div class="pivot-metric-row">
              <mj-dropdown
                AriaLabel="Aggregation"
                [attr.data-testid]="mi === 0 ? 'pivot-op-select' : 'pivot-op-select-' + mi"
                [Data]="PivotOpOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [Filterable]="true"
                [ngModel]="metric.op"
                (ValueChange)="UpdateMetricAt(mi, { op: AsOp($event) })">
              </mj-dropdown>
              <mj-dropdown
                AriaLabel="Measure field"
                [attr.data-testid]="mi === 0 ? 'pivot-value-field-select' : 'pivot-value-field-select-' + mi"
                [Data]="MeasureFieldOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [Filterable]="true"
                [ngModel]="metric.field"
                (ValueChange)="UpdateMetricAt(mi, { field: AsString($event) || '*' })">
              </mj-dropdown>
              @if (EffectiveMetrics.length > 1) {
                <button
                  type="button"
                  class="pivot-icon-btn"
                  title="Remove measure"
                  data-testid="pivot-remove-metric-btn"
                  (click)="RemoveMetricAt(mi)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              }
            </div>
            <div class="pivot-metric-row pivot-metric-row--sub">
              <mj-dropdown
                AriaLabel="Show values as"
                [attr.data-testid]="mi === 0 ? 'pivot-show-as-select' : 'pivot-show-as-select-' + mi"
                [Data]="ShowAsOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="metric.showAs ?? 'value'"
                (ValueChange)="UpdateMetricAt(mi, { showAs: AsShowAs($event) })">
              </mj-dropdown>
              <mj-dropdown
                AriaLabel="Number format"
                [attr.data-testid]="mi === 0 ? 'pivot-format-select' : 'pivot-format-select-' + mi"
                [Data]="FormatOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="metric.format ?? 'number'"
                (ValueChange)="UpdateMetricAt(mi, { format: AsFormat($event) })">
              </mj-dropdown>
            </div>
          </div>
        }
      </section>

      <!-- DISPLAY OPTIONS -->
      <section class="pivot-well-section" data-testid="pivot-display-options">
        <div class="pivot-well-header">
          <span class="pivot-well-title">DISPLAY OPTIONS</span>
        </div>

        <label class="pivot-toggle-row">
          <span class="pivot-toggle-label">Row Subtotals</span>
          <input
            type="checkbox"
            class="pivot-toggle-input"
            data-testid="pivot-subtotals-toggle"
            [checked]="config.showSubtotals !== false"
            (change)="ToggleSubtotals($event)" />
        </label>

        <label class="pivot-toggle-row">
          <span class="pivot-toggle-label">Sticky Grand Totals</span>
          <input
            type="checkbox"
            class="pivot-toggle-input"
            data-testid="pivot-grand-totals-toggle"
            [checked]="config.showGrandTotals !== false"
            (change)="ToggleGrandTotals($event)" />
        </label>

        <div class="pivot-toggle-row">
          <span class="pivot-toggle-label">Cell Visual</span>
          <div class="pivot-seg-group" role="group" aria-label="Cell visualization">
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-none"
              [class.active]="EffectiveCellVisualization === 'none'"
              (click)="UpdateCellVisualization('none')">Plain</button>
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-heatmap"
              [class.active]="EffectiveCellVisualization === 'heatmap'"
              (click)="UpdateCellVisualization('heatmap')">Heatmap</button>
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-databars"
              [class.active]="EffectiveCellVisualization === 'databars'"
              (click)="UpdateCellVisualization('databars')">Data Bars</button>
          </div>
        </div>

        <div class="pivot-toggle-row">
          <span class="pivot-toggle-label">Row Sort</span>
          <div class="pivot-seg-group">
            <button
              type="button"
              class="pivot-seg-btn"
              [class.active]="(config.sortDirection ?? 'asc') === 'asc'"
              (click)="UpdateSortDirection('asc')">A–Z</button>
            <button
              type="button"
              class="pivot-seg-btn"
              [class.active]="config.sortDirection === 'desc'"
              (click)="UpdateSortDirection('desc')">Z–A</button>
          </div>
        </div>
      </section>

      <!-- CONDITIONAL FORMATTING SECTION -->
      <section class="pivot-well-section pivot-cf-section" data-testid="pivot-conditional-formatting">
        <div class="pivot-well-header">
          <span class="pivot-well-title">CONDITIONAL FORMATTING</span>
        </div>

        <div class="pivot-cf-field">
          <span class="pivot-cf-label">Color Scale</span>
          <mj-dropdown
            AriaLabel="Color scale preset"
            data-testid="pivot-color-scale-select"
            [Data]="ColorScaleOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="EffectiveColorScale"
            (ValueChange)="UpdateColorScale(AsColorScale($event))">
          </mj-dropdown>
        </div>

        <label class="pivot-toggle-row">
          <span class="pivot-toggle-label">Color by Column</span>
          <input
            type="checkbox"
            class="pivot-toggle-input"
            data-testid="pivot-color-by-column-toggle"
            [checked]="EffectiveColorByColumn"
            (change)="ToggleColorByColumn($event)" />
        </label>

        <div class="pivot-cf-field">
          <span class="pivot-cf-label">Icon Set</span>
          <mj-dropdown
            AriaLabel="Cell icon set"
            data-testid="pivot-icon-set-select"
            [Data]="IconSetOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="EffectiveIconSet"
            (ValueChange)="UpdateIconSet(AsIconSet($event))">
          </mj-dropdown>
        </div>

        @if (ShowIconPositionControl) {
          <div class="pivot-toggle-row">
            <span class="pivot-toggle-label">Icon Position</span>
            <div class="pivot-seg-group" role="group" aria-label="Icon position">
              <button
                type="button"
                class="pivot-seg-btn"
                data-testid="pivot-icon-pos-start"
                [class.active]="EffectiveIconPosition === 'start'"
                (click)="UpdateIconPosition('start')">Before</button>
              <button
                type="button"
                class="pivot-seg-btn"
                data-testid="pivot-icon-pos-end"
                [class.active]="EffectiveIconPosition === 'end'"
                (click)="UpdateIconPosition('end')">After</button>
            </div>
          </div>
        }

        <!-- PER-COLUMN COLOR & SCALE OVERRIDES -->
        <div class="pivot-cf-subblock" data-testid="pivot-column-rules-section">
          <div class="pivot-well-header">
            <span class="pivot-cf-subtitle">Per-Column Overrides</span>
            <button
              type="button"
              mjButton
              variant="flat"
              size="sm"
              data-testid="pivot-add-column-rule-btn"
              (click)="AddColumnRule()">
              + Column Rule
            </button>
          </div>

          <datalist [id]="ColumnSuggestionsDatalistId">
            @for (suggestion of DiscoveredColumnSuggestions; track suggestion) {
              <option [value]="suggestion"></option>
            }
          </datalist>

          @for (rule of ColumnRules; track $index; let idx = $index) {
            <div class="pivot-cf-rule-card" data-testid="pivot-column-rule-card">
              <div class="pivot-cf-rule-row">
                <span
                  class="pivot-cf-tone-swatch"
                  [attr.data-mj-pivot-tone]="rule.tone ?? 'brand'"
                  aria-hidden="true"></span>
                <input
                  type="text"
                  class="pivot-cf-input"
                  [attr.list]="ColumnSuggestionsDatalistId"
                  placeholder="Column (e.g. Gold)"
                  aria-label="Column name"
                  [value]="rule.columnKey ?? ''"
                  (input)="UpdateColumnRuleAt(idx, { columnKey: ReadInputString($event) || undefined })" />
                <button
                  type="button"
                  class="pivot-icon-btn"
                  title="Remove column rule"
                  data-testid="pivot-remove-column-rule-btn"
                  (click)="RemoveColumnRuleAt(idx)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              <div class="pivot-metric-row">
                <mj-dropdown
                  AriaLabel="Column tone"
                  [Data]="ToneOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.tone ?? 'brand'"
                  (ValueChange)="UpdateColumnRuleAt(idx, { tone: AsTone($event) })">
                </mj-dropdown>
                <mj-dropdown
                  AriaLabel="Measure override"
                  [Data]="RuleMetricOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.metricField ?? ''"
                  (ValueChange)="UpdateColumnRuleAt(idx, { metricField: AsString($event) || undefined })">
                </mj-dropdown>
              </div>
              <div class="pivot-metric-row">
                <mj-dropdown
                  AriaLabel="Column scale override"
                  [Data]="OptionalColorScaleOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.colorScale ?? ''"
                  (ValueChange)="UpdateColumnRuleAt(idx, { colorScale: AsOptionalColorScale($event) })">
                </mj-dropdown>
                <mj-dropdown
                  AriaLabel="Column icon set override"
                  [Data]="OptionalIconSetOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.iconSet ?? ''"
                  (ValueChange)="UpdateColumnRuleAt(idx, { iconSet: AsOptionalIconSet($event) })">
                </mj-dropdown>
              </div>
            </div>
          }
        </div>

        <!-- VALUE RANGE RULES -->
        <div class="pivot-cf-subblock" data-testid="pivot-value-ranges-section">
          <div class="pivot-well-header">
            <span class="pivot-cf-subtitle">Value Range Rules</span>
            <button
              type="button"
              mjButton
              variant="flat"
              size="sm"
              data-testid="pivot-add-range-rule-btn"
              (click)="AddValueRangeRule()">
              + Range Rule
            </button>
          </div>

          @for (rule of ValueRanges; track $index; let idx = $index) {
            <div class="pivot-cf-rule-card" data-testid="pivot-value-range-card">
              <div class="pivot-cf-rule-row">
                <span
                  class="pivot-cf-tone-swatch"
                  [attr.data-mj-pivot-tone]="rule.tone"
                  aria-hidden="true"></span>
                <input
                  type="number"
                  class="pivot-cf-num-input"
                  placeholder="Min"
                  aria-label="Minimum value"
                  [value]="rule.min ?? ''"
                  (change)="UpdateValueRangeAt(idx, { min: ReadNullableNumber($event) })" />
                <span class="pivot-cf-sep">to</span>
                <input
                  type="number"
                  class="pivot-cf-num-input"
                  placeholder="Max"
                  aria-label="Maximum value"
                  [value]="rule.max ?? ''"
                  (change)="UpdateValueRangeAt(idx, { max: ReadNullableNumber($event) })" />
                <div class="pivot-seg-group" role="group" aria-label="Range basis">
                  <button
                    type="button"
                    class="pivot-seg-btn"
                    [class.active]="(rule.basis ?? 'value') === 'value'"
                    (click)="UpdateValueRangeAt(idx, { basis: 'value' })">#</button>
                  <button
                    type="button"
                    class="pivot-seg-btn"
                    [class.active]="rule.basis === 'percent'"
                    (click)="UpdateValueRangeAt(idx, { basis: 'percent' })">%</button>
                </div>
                <button
                  type="button"
                  class="pivot-icon-btn"
                  title="Remove range rule"
                  data-testid="pivot-remove-range-rule-btn"
                  (click)="RemoveValueRangeAt(idx)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              <div class="pivot-metric-row">
                <mj-dropdown
                  AriaLabel="Range tone"
                  [Data]="ToneOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.tone"
                  (ValueChange)="UpdateValueRangeAt(idx, { tone: AsTone($event) })">
                </mj-dropdown>
                <mj-dropdown
                  AriaLabel="Range icon"
                  [Data]="PresetIconOptions"
                  TextField="Label"
                  ValueField="Value"
                  [ValuePrimitive]="true"
                  [ngModel]="rule.icon ?? ''"
                  (ValueChange)="UpdateValueRangeAt(idx, { icon: AsString($event) || undefined })">
                </mj-dropdown>
              </div>
              <div class="pivot-cf-rule-row">
                <input
                  type="text"
                  class="pivot-cf-input"
                  placeholder="Tooltip / status label"
                  aria-label="Rule label"
                  [value]="rule.label ?? ''"
                  (input)="UpdateValueRangeAt(idx, { label: ReadInputString($event) || undefined })" />
                <div class="pivot-seg-group" role="group" aria-label="Apply target">
                  <button
                    type="button"
                    class="pivot-seg-btn"
                    [class.active]="(rule.applyTo ?? 'both') === 'both'"
                    (click)="UpdateValueRangeAt(idx, { applyTo: 'both' })">Both</button>
                  <button
                    type="button"
                    class="pivot-seg-btn"
                    [class.active]="rule.applyTo === 'cell'"
                    (click)="UpdateValueRangeAt(idx, { applyTo: 'cell' })">Cell</button>
                  <button
                    type="button"
                    class="pivot-seg-btn"
                    [class.active]="rule.applyTo === 'bar'"
                    (click)="UpdateValueRangeAt(idx, { applyTo: 'bar' })">Bar</button>
                </div>
              </div>
            </div>
          }
        </div>
      </section>
    </div>
  `,
  styles: [`
    .pivot-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-prop-sheet--drawer {
      flex-direction: column;
      flex-wrap: nowrap;
      border-bottom: none;
      background: transparent;
      padding: 12px;
      gap: 16px;
    }
    .pivot-well-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 210px;
      flex: 1 1 220px;
    }
    .pivot-prop-sheet--drawer .pivot-well-section {
      flex: 0 0 auto;
      min-width: 0;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .pivot-prop-sheet--drawer .pivot-well-section:last-child {
      border-bottom: none;
      padding-bottom: 0;
    }
    .pivot-well-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pivot-well-title {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      color: var(--mj-text-muted);
    }
    .pivot-well-add-btn {
      border: none;
      background: transparent;
      color: var(--mj-brand-primary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .pivot-well-add-btn:hover:not(:disabled) {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }
    .pivot-well-add-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .pivot-well-item {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .pivot-well-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      font-size: 12px;
      color: var(--mj-text-primary);
    }
    .pivot-well-chip-name {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .pivot-well-chip-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .pivot-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 11px;
    }
    .pivot-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .pivot-metric-card {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border-radius: 8px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
    }
    .pivot-metric-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .pivot-metric-row > mj-dropdown {
      flex: 1 1 0;
      min-width: 0;
    }
    .pivot-toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .pivot-toggle-label {
      font-weight: 500;
    }
    .pivot-toggle-input {
      accent-color: var(--mj-brand-primary);
      width: 15px;
      height: 15px;
      cursor: pointer;
    }
    .pivot-seg-group {
      display: inline-flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
      background: var(--mj-bg-surface);
    }
    .pivot-seg-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      cursor: pointer;
    }
    .pivot-seg-btn.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }
    .pivot-cf-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .pivot-cf-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .pivot-cf-subblock {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-top: 6px;
      border-top: 1px dashed var(--mj-border-subtle);
    }
    .pivot-cf-subtitle {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .pivot-cf-rule-card {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border-radius: 8px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
    }
    .pivot-cf-rule-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .pivot-cf-input,
    .pivot-cf-num-input {
      flex: 1 1 0;
      min-width: 0;
      padding: 4px 7px;
      border: 1px solid var(--mj-border-default);
      border-radius: 5px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12px;
    }
    .pivot-cf-num-input {
      max-width: 68px;
      font-variant-numeric: tabular-nums;
    }
    .pivot-cf-input:focus-visible,
    .pivot-cf-num-input:focus-visible {
      outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
      outline-offset: 1px;
    }
    .pivot-cf-sep {
      font-size: 11px;
      color: var(--mj-text-muted);
    }
    .pivot-cf-tone-swatch {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--mj-pivot-tone-color, var(--mj-brand-primary));
    }
  `],
})
export class PivotViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<PivotViewConfig> {
  public readonly ColumnSuggestionsDatalistId = `pivot-col-suggestions-${++nextPivotSheetInstanceId}`;
  private _entity: EntityInfo | null = null;
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;

  @Input() DrawerMode = false;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.refreshFieldLists();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: PivotViewConfig = {};
  @Output() configChange = new EventEmitter<PivotViewConfig>();

  public readonly PivotOpOptions = PIVOT_OP_OPTIONS;
  public readonly ShowAsOptions = PIVOT_SHOW_AS_OPTIONS;
  public readonly FormatOptions = PIVOT_FORMAT_OPTIONS;
  public readonly DateBucketOptions = PIVOT_DATE_BUCKET_OPTIONS;
  public readonly ColorScaleOptions: readonly PivotDropdownOption[] = PIVOT_COLOR_SCALE_OPTIONS.map((o) => ({ Value: o.Value, Label: o.Label }));
  public readonly OptionalColorScaleOptions: readonly PivotDropdownOption[] = [
    { Value: '', Label: 'Scale: Inherit' },
    ...PIVOT_COLOR_SCALE_OPTIONS.map((o) => ({ Value: o.Value, Label: o.Label })),
  ];
  public readonly IconSetOptions: readonly PivotDropdownOption[] = PIVOT_ICON_SET_OPTIONS.map((o) => ({ Value: o.Value, Label: o.Label }));
  public readonly OptionalIconSetOptions: readonly PivotDropdownOption[] = [
    { Value: '', Label: 'Icons: Inherit' },
    ...PIVOT_ICON_SET_OPTIONS.map((o) => ({ Value: o.Value, Label: o.Label })),
  ];
  public readonly ToneOptions: readonly PivotDropdownOption[] = PIVOT_SEMANTIC_TONE_OPTIONS.map((o) => ({ Value: o.Value, Label: o.Label }));
  public readonly PresetIconOptions: readonly PivotDropdownOption[] = PIVOT_PRESET_ICONS.map((o) => ({ Value: o.Value, Label: o.Label }));

  /** Available grouping/dimension fields on the entity, ranked by smart suitability. */
  public DimensionFields: EntityFieldInfo[] = [];

  /** Available measure fields (numeric + fallback). */
  public MeasureFields: EntityFieldInfo[] = [];

  public RowDimensionOptions: PivotDropdownOption[] = [];
  public ColumnDimensionOptions: PivotDropdownOption[] = [];
  public MeasureFieldOptions: PivotDropdownOption[] = [];

  /** Active row field hierarchy (explicit config or smart default). */
  get EffectiveRowFields(): string[] {
    if (Array.isArray(this.config?.rowFields)) {
      return [...this.config.rowFields];
    }
    const primary = this._smartRowField ?? this.DimensionFields[0]?.Name;
    return primary ? [primary] : [];
  }

  /** Active column fields (explicit config or smart default). */
  get EffectiveColumnFields(): string[] {
    if (Array.isArray(this.config?.columnFields)) {
      return [...this.config.columnFields];
    }
    const primary = this._smartColField ?? this.DimensionFields[1]?.Name;
    return primary ? [primary] : [];
  }

  /** First configured row field name, or smart default dimension field when unconfigured. */
  get PrimaryRowField(): string {
    return this.EffectiveRowFields[0] ?? '';
  }

  /** Secondary+ row fields beyond level 0. */
  get ExtraRowFields(): string[] {
    return this.EffectiveRowFields.slice(1);
  }

  /** First configured column field name, or smart secondary dimension field when unconfigured. */
  get PrimaryColumnField(): string {
    return this.EffectiveColumnFields[0] ?? '';
  }

  /** Secondary+ column fields beyond level 0. */
  get ExtraColumnFields(): string[] {
    return this.EffectiveColumnFields.slice(1);
  }

  /** Normalized cell visualization mode supporting both canonical `cellVisualization` and legacy `heatmapMode`. */
  get EffectiveCellVisualization(): PivotCellVisualization {
    return NormalizePivotCellVisualization(this.config as Record<string, unknown>);
  }

  /** Active metrics list (defaults to single Count metric). */
  get EffectiveMetrics(): PivotViewValueSpec[] {
    return Array.isArray(this.config?.values) && this.config.values.length > 0
      ? this.config.values
      : [{ field: '*', op: 'count', label: 'Count' }];
  }

  /** First configured metric definition, defaulting to count(`*`). */
  get PrimaryMetric(): PivotViewValueSpec {
    return this.EffectiveMetrics[0];
  }

  /** Dimension fields not yet used in Rows. */
  get AvailableRowFieldsToAdd(): EntityFieldInfo[] {
    const used = new Set(this.EffectiveRowFields.map((f) => f.toLowerCase()));
    return this.DimensionFields.filter((f) => !used.has(f.Name.toLowerCase()));
  }

  /** Dimension fields not yet used in Columns. */
  get AvailableColumnFieldsToAdd(): EntityFieldInfo[] {
    const used = new Set(this.EffectiveColumnFields.map((f) => f.toLowerCase()));
    return this.DimensionFields.filter((f) => !used.has(f.Name.toLowerCase()));
  }

  /** Converts a UI config to the L0 engine's {@link PivotValueConfig} array. */
  public static ToEngineValues(config: PivotViewConfig | undefined): PivotValueConfig[] {
    const specs = Array.isArray(config?.values) && config.values.length > 0
      ? config.values
      : [{ field: '*', op: 'count' as PivotAggregateOp, label: 'Count' }];
    return specs.map((s) => ({
      Field: s.field || '*',
      Op: s.op ?? 'count',
      Label: s.label,
      ShowAs: s.showAs,
      Format: s.format,
      CurrencyCode: s.currencyCode,
      Decimals: s.decimals,
    }));
  }

  public GetFieldDisplayName(fieldName: string): string {
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  public IsDateField(fieldName: string): boolean {
    if (!fieldName || !this._entity) return false;
    const f = this._entity.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    if (!f) return false;
    return IsDateOnlySQLType(f.Type) || f.Type?.toLowerCase().includes('date') === true;
  }

  public GetDateBucket(fieldName: string): string {
    return this.config?.dateBuckets?.[fieldName] ?? '';
  }

  public UpdateDateBucket(fieldName: string, bucketRaw: string): void {
    if (!fieldName) return;
    const next = { ...(this.config?.dateBuckets ?? {}) };
    if (bucketRaw) {
      next[fieldName] = bucketRaw as ChartDateBucket;
    } else {
      delete next[fieldName];
    }
    this.patch({ dateBuckets: next });
  }

  /** Updates the single primary row dimension (kept for backward compatibility). */
  public UpdateSingleRowField(fieldName: string): void {
    this.patch({ rowFields: fieldName ? [fieldName] : [] });
  }

  /** Updates the single primary column dimension (kept for backward compatibility). */
  public UpdateSingleColumnField(fieldName: string): void {
    this.patch({ columnFields: fieldName ? [fieldName] : [] });
  }

  public UpdateRowFieldAt(index: number, fieldName: string): void {
    const next = [...this.EffectiveRowFields];
    if (!fieldName) {
      next.splice(index, 1);
    } else {
      next[index] = fieldName;
    }
    this.patch({ rowFields: next.filter(Boolean) });
  }

  public AddNextRowField(): void {
    const candidate = this.AvailableRowFieldsToAdd[0];
    if (!candidate) return;
    this.patch({
      rowFields: [...this.EffectiveRowFields, candidate.Name],
      showSubtotals: this.config.showSubtotals ?? true,
    });
  }

  public RemoveRowFieldAt(index: number): void {
    const next = [...this.EffectiveRowFields];
    next.splice(index, 1);
    this.patch({ rowFields: next });
  }

  public MoveRowField(index: number, delta: number): void {
    const next = [...this.EffectiveRowFields];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this.patch({ rowFields: next });
  }

  public UpdateColumnFieldAt(index: number, fieldName: string): void {
    const next = [...this.EffectiveColumnFields];
    if (!fieldName) {
      next.splice(index, 1);
    } else {
      next[index] = fieldName;
    }
    this.patch({ columnFields: next.filter(Boolean) });
  }

  public AddNextColumnField(): void {
    const candidate = this.AvailableColumnFieldsToAdd[0];
    if (!candidate) return;
    this.patch({ columnFields: [...this.EffectiveColumnFields, candidate.Name] });
  }

  public RemoveColumnFieldAt(index: number): void {
    const next = [...this.EffectiveColumnFields];
    next.splice(index, 1);
    this.patch({ columnFields: next });
  }

  public MoveColumnField(index: number, delta: number): void {
    const next = [...this.EffectiveColumnFields];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this.patch({ columnFields: next });
  }

  /** Updates the aggregation operator on the primary metric (kept for backward compatibility). */
  public UpdatePrimaryMetricOp(opRaw: string): void {
    this.UpdateMetricAt(0, { op: this.AsOp(opRaw) });
  }

  /** Updates the measure field on the primary metric (kept for backward compatibility). */
  public UpdatePrimaryMetricField(field: string): void {
    this.UpdateMetricAt(0, { field: field || '*' });
  }

  public UpdateMetricAt(index: number, patchSpec: Partial<PivotViewValueSpec>): void {
    const next = this.EffectiveMetrics.map((m) => ({ ...m }));
    const cur = next[index] ?? { field: '*', op: 'count' as PivotAggregateOp };
    const merged: PivotViewValueSpec = { ...cur, ...patchSpec };
    if (merged.field === '*' && merged.op !== 'count') {
      merged.op = 'count';
    }
    merged.label = this.formatMetricLabel(merged.op, merged.field, merged.showAs);
    next[index] = merged;
    this.patch({ values: next });
  }

  public AddMetric(): void {
    const existing = this.EffectiveMetrics.map((m) => ({ ...m }));
    const firstNumeric = this.MeasureFields[0]?.Name;
    const nextSpec: PivotViewValueSpec = existing.length === 1 && existing[0].showAs !== 'percent_of_row'
      ? {
          field: existing[0].field,
          op: existing[0].op,
          showAs: 'percent_of_row',
          format: 'percent',
          label: '% Row',
        }
      : {
          field: firstNumeric ?? '*',
          op: firstNumeric ? 'sum' : 'count',
          label: firstNumeric ? `sum(${firstNumeric})` : 'Count',
        };
    this.patch({ values: [...existing, nextSpec] });
  }

  public RemoveMetricAt(index: number): void {
    const next = this.EffectiveMetrics.filter((_, i) => i !== index);
    if (next.length > 0) {
      this.patch({ values: next });
    }
  }

  public ToggleSubtotals(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({ showSubtotals: checked });
  }

  public ToggleGrandTotals(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({ showGrandTotals: checked });
  }

  public UpdateCellVisualization(mode: PivotCellVisualization): void {
    const { heatmapMode: _legacyHeatmapMode, ...rest } = this.config ?? {};
    this.config = { ...rest, cellVisualization: mode };
    this.configChange.emit(this.config);
  }

  public UpdateSortDirection(dir: 'asc' | 'desc'): void {
    this.patch({ sortDirection: dir });
  }

  public get EffectiveColorScale(): PivotColorScalePreset {
    return ResolveEffectivePivotColorScale({ colorScale: this.config?.colorScale, colorByColumn: this.config?.colorByColumn });
  }

  public get EffectiveColorByColumn(): boolean {
    return this.EffectiveColorScale === 'distinct-columns';
  }

  public get EffectiveIconSet(): PivotIconSetPreset {
    return this.config?.iconSet ?? 'none';
  }

  public get EffectiveIconPosition(): PivotIconPosition {
    return this.config?.iconPosition === 'end' ? 'end' : 'start';
  }

  public get ShowIconPositionControl(): boolean {
    return this.EffectiveIconSet !== 'none' || this.ValueRanges.some((r) => Boolean(r.icon)) || this.ColumnRules.some((r) => Boolean(r.iconSet && r.iconSet !== 'none'));
  }

  public get ColumnRules(): readonly PivotColumnFormatRule[] {
    return this.config?.columnRules ?? [];
  }

  public get ValueRanges(): readonly PivotValueRangeRule[] {
    return this.config?.valueRanges ?? [];
  }

  public get RuleMetricOptions(): PivotDropdownOption[] {
    return [
      { Value: '', Label: 'All Measures' },
      ...this.EffectiveMetrics.map((m) => ({
        Value: m.label || m.field,
        Label: m.label || m.field,
      })),
    ];
  }

  public get DiscoveredColumnSuggestions(): string[] {
    const colFieldName = this.PrimaryColumnField;
    if (!colFieldName || !this._entity) return [];
    const field = this._entity.Fields.find((f) => f.Name.toLowerCase() === colFieldName.toLowerCase());
    if (!field?.EntityFieldValues || field.EntityFieldValues.length === 0) return [];
    return field.EntityFieldValues.map((v) => v.Value).filter((v): v is string => Boolean(v && v.trim()));
  }

  public UpdateColorScale(scale: PivotColorScalePreset): void {
    this.patch({
      colorScale: scale,
      colorByColumn: scale === 'distinct-columns',
    });
  }

  public ToggleColorByColumn(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({
      colorByColumn: checked,
      colorScale: checked ? 'distinct-columns' : (this.config?.colorScale === 'distinct-columns' ? 'brand' : this.config?.colorScale),
    });
  }

  public UpdateIconSet(iconSet: PivotIconSetPreset): void {
    this.patch({ iconSet });
  }

  public UpdateIconPosition(iconPosition: PivotIconPosition): void {
    this.patch({ iconPosition });
  }

  public AddColumnRule(): void {
    const existing = this.ColumnRules.map((r) => ({ ...r }));
    const usedKeys = new Set(existing.map((r) => (r.columnKey ?? '').toLowerCase()));
    const nextSuggestion = this.DiscoveredColumnSuggestions.find((s) => !usedKeys.has(s.toLowerCase())) ?? '';
    const nextRule: PivotColumnFormatRule = {
      columnKey: nextSuggestion || undefined,
      tone: 'warning',
    };
    this.patch({ columnRules: [...existing, nextRule] });
  }

  public UpdateColumnRuleAt(index: number, patchRule: Partial<PivotColumnFormatRule>): void {
    const next = this.ColumnRules.map((r, i) => (i === index ? { ...r, ...patchRule } : { ...r }));
    this.patch({ columnRules: next });
  }

  public RemoveColumnRuleAt(index: number): void {
    const next = this.ColumnRules.filter((_, i) => i !== index);
    this.patch({ columnRules: next.length > 0 ? next : undefined });
  }

  public AddValueRangeRule(): void {
    const existing = this.ValueRanges.map((r) => ({ ...r }));
    const nextRule = CreateDefaultPivotValueRangeRule(existing.length);
    this.patch({ valueRanges: [...existing, nextRule] });
  }

  public UpdateValueRangeAt(index: number, patchRule: Partial<PivotValueRangeRule>): void {
    const next = this.ValueRanges.map((r, i) => (i === index ? { ...r, ...patchRule } : { ...r }));
    this.patch({ valueRanges: next });
  }

  public RemoveValueRangeAt(index: number): void {
    const next = this.ValueRanges.filter((_, i) => i !== index);
    this.patch({ valueRanges: next.length > 0 ? next : undefined });
  }

  public ReadInputString(event: Event): string {
    return (event.target as HTMLInputElement).value.trim();
  }

  public ReadNullableNumber(event: Event): number | null {
    const raw = (event.target as HTMLInputElement).value.trim();
    if (raw === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  public AsColorScale(val: unknown): PivotColorScalePreset {
    return IsPivotColorScalePreset(val) ? val : 'brand';
  }

  public AsOptionalColorScale(val: unknown): PivotColorScalePreset | undefined {
    return IsPivotColorScalePreset(val) ? val : undefined;
  }

  public AsIconSet(val: unknown): PivotIconSetPreset {
    return IsPivotIconSetPreset(val) ? val : 'none';
  }

  public AsOptionalIconSet(val: unknown): PivotIconSetPreset | undefined {
    return IsPivotIconSetPreset(val) ? val : undefined;
  }

  public AsTone(val: unknown): PivotSemanticTone {
    return IsPivotSemanticTone(val) ? val : 'brand';
  }

  public AsString(val: unknown): string {
    return typeof val === 'string' ? val : '';
  }

  public AsOp(val: unknown): PivotAggregateOp {
    const s = typeof val === 'string' ? val : 'count';
    return (s || 'count') as PivotAggregateOp;
  }

  public AsShowAs(val: unknown): PivotShowAs {
    const s = typeof val === 'string' ? val : 'value';
    return (s || 'value') as PivotShowAs;
  }

  public AsFormat(val: unknown): PivotNumberFormat {
    const s = typeof val === 'string' ? val : 'number';
    return (s || 'number') as PivotNumberFormat;
  }

  private patch(change: Partial<PivotViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
  }

  private formatMetricLabel(op: PivotAggregateOp, field: string, showAs?: PivotShowAs): string {
    const base = op === 'count' && field === '*' ? 'Count' : `${op}(${field})`;
    switch (showAs) {
      case 'percent_of_row':
        return `% Row (${base})`;
      case 'percent_of_col':
        return `% Col (${base})`;
      case 'percent_of_total':
        return `% Total (${base})`;
      default:
        return base;
    }
  }

  private refreshFieldLists(): void {
    if (!this._entity) {
      this.DimensionFields = [];
      this.MeasureFields = [];
      this.RowDimensionOptions = [{ Value: '', Label: '(single total row)' }];
      this.ColumnDimensionOptions = [{ Value: '', Label: '(total column only)' }];
      this.MeasureFieldOptions = [{ Value: '*', Label: 'All Records (*)' }];
      this._smartRowField = null;
      this._smartColField = null;
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const defaults = ResolveSmartViewDefaults(this._entity, user);
    this._smartRowField = defaults.PivotRowField;
    this._smartColField = defaults.PivotColumnField;

    this.DimensionFields = defaults.RankedCategoricalFields.map((c) => c.Field);
    const rankedNumeric = defaults.RankedMeasureFields.map((m) => m.Field);
    this.MeasureFields = rankedNumeric.length > 0 ? rankedNumeric : this.DimensionFields;

    const dimOptions: PivotDropdownOption[] = defaults.RankedCategoricalFields.map((c) => ({
      Value: c.Field.Name,
      Label: c.IsRecommended ? `★ ${c.Field.DisplayNameOrName}` : c.Field.DisplayNameOrName,
    }));
    this.RowDimensionOptions = [{ Value: '', Label: '(single total row)' }, ...dimOptions];
    this.ColumnDimensionOptions = [{ Value: '', Label: '(total column only)' }, ...dimOptions];
    this.MeasureFieldOptions = [
      { Value: '*', Label: 'All Records (*)' },
      ...(defaults.RankedMeasureFields.length > 0
        ? defaults.RankedMeasureFields.map((m) => ({
            Value: m.Field.Name,
            Label: m.IsRecommended ? `★ ${m.Field.DisplayNameOrName}` : m.Field.DisplayNameOrName,
          }))
        : dimOptions),
    ];
  }
}
