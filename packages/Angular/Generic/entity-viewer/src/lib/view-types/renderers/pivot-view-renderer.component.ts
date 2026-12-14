import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, IsDateOnlySQLType, RunViewParams, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { ExportEngine } from '@memberjunction/export-engine';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  BuildDateBucketRange,
  BuildDateBucketSqlPredicate,
  BuildPkString,
  ChartDateBucket,
  DateBucketRange,
  FormatDateBucket,
  NormalizePivotCellVisualization,
  PivotAggregatorEngine,
  PivotExportMatrix,
  PivotRow,
  PivotTableProjection,
  PivotValueConfig,
  ResolveSmartViewDefaults,
  SafeFormatCurrency,
  ViewingFieldValue,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest } from '../view-type.contracts';
import {
  PivotCellVisualization,
  PivotDrilldownSelection,
  PivotViewConfig,
  PivotViewPropSheetComponent,
} from './pivot-view-prop-sheet.component';
import {
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  DrilldownTabPredicate,
  HydratedDrilldownTab,
  MAX_DRILLDOWN_SPLIT_SIZE,
  MIN_DRILLDOWN_SPLIT_SIZE,
  NormalizePersistedDrilldownTabs,
  OpenOrFocusDrilldownTab,
  PersistedDrilldownState,
  PersistedDrilldownTab,
  ResolveActiveDrilldownTabId,
} from './drilldown-tabs.helper';

const PIVOT_DRILLDOWN_SETTING_PREFIX = 'mj.view.drilldown.pivot.';
const HEATMAP_MIN_ALPHA_PCT = 6; // Subtle floor so lowest non-zero heatmap cell remains visually distinguishable
const HEATMAP_MAX_ALPHA_PCT = 32; // Upper bound preserving WCAG contrast for primary body text in light & dark themes

/** Chip entry displayed for a Pivot drill-down tab's active dimension predicates. */
export interface PivotDrilldownChip {
  Field: string;
  FieldLabel: string;
  Value: string;
}

/** Date-bucket range metadata attached to a Pivot drill-down grid filter request. */
export interface PivotDrilldownDateRange extends DateBucketRange {
  Field: string;
  Bucket: ChartDateBucket;
  Negate?: boolean;
}

/** Pivot drill-down grid filter payload carrying prebuilt SQL range predicates for date-bucketed dimensions. */
export interface PivotDrilldownFilterRequest extends ViewDrilldownFilterRequest {
  SqlFilter?: string;
  DateRanges?: PivotDrilldownDateRange[];
}

/** Forward-compatible PivotRow shape exposing index-aligned metric arrays from `@memberjunction/viewing-core`. */
type PivotRowWithIndexedMetrics = PivotRow & {
  CellValues?: ReadonlyMap<string, ReadonlyArray<number | null>>;
  DisplayCellValues?: ReadonlyMap<string, ReadonlyArray<number | null>>;
  RowTotalValues?: ReadonlyArray<number | null>;
  DisplayRowTotalValues?: ReadonlyArray<number | null>;
};

/** Forward-compatible PivotTableProjection shape exposing index-aligned totals & bounds. */
type PivotProjectionWithIndexedMetrics = PivotTableProjection & {
  ColumnTotalValues?: ReadonlyMap<string, ReadonlyArray<number | null>>;
  DisplayColumnTotalValues?: ReadonlyMap<string, ReadonlyArray<number | null>>;
  GrandTotalValues?: ReadonlyArray<number | null>;
  DisplayGrandTotalValues?: ReadonlyArray<number | null>;
  MetricBoundsByIndex?: ReadonlyArray<{ Min: number; Max: number } | null | undefined>;
};

/**
 * Next-Gen Pivot Table view renderer (`PivotViewType`) implementing {@link IViewRenderer}.
 * Supports multi-level collapsible row hierarchies with bold parent subtotals, `% of Row/Col/Total`
 * and currency/compact/percent formatting, token-based Heatmap & inline Data Bars, sticky headers /
 * row column / Grand Totals, 1-click `.xlsx`/`.csv` matrix export, collapsible right-side Field Wells
 * drawer, color-matched multi-tab `<mj-drilldown-tabs-pane>`, and Compact Dashboard Card Mode.
 */
@Component({
  standalone: false,
  selector: 'mj-pivot-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pivot-view-shell" [class.pivot-view-shell--compact]="IsCompactCardMode">
      @if (!IsCompactCardMode) {
        <div class="pivot-view-toolbar" data-testid="pivot-toolbar">
          <div class="pivot-toolbar-left">
            <i class="fa-solid fa-table-cells pivot-toolbar-icon" aria-hidden="true"></i>
            <span class="pivot-title-text">{{ EntityDisplayTitle }}</span>
            <span class="pivot-summary-pill" data-testid="pivot-summary-pill">
              {{ SummaryPillText }}
            </span>
          </div>
          <div class="pivot-toolbar-right">
            <div class="pivot-viz-toggle" role="group" aria-label="Cell visualization">
              <button
                type="button"
                class="pivot-viz-btn"
                data-testid="pivot-viz-heatmap"
                [class.active]="EffectiveCellVisualization === 'heatmap'"
                [attr.aria-pressed]="EffectiveCellVisualization === 'heatmap'"
                (click)="SetCellVisualization('heatmap')">
                Heatmap
              </button>
              <button
                type="button"
                class="pivot-viz-btn"
                data-testid="pivot-viz-databars"
                [class.active]="EffectiveCellVisualization === 'databars'"
                [attr.aria-pressed]="EffectiveCellVisualization === 'databars'"
                (click)="SetCellVisualization('databars')">
                Data Bars
              </button>
              <button
                type="button"
                class="pivot-viz-btn"
                data-testid="pivot-viz-plain"
                [class.active]="EffectiveCellVisualization === 'none'"
                [attr.aria-pressed]="EffectiveCellVisualization === 'none'"
                (click)="SetCellVisualization('none')">
                Plain
              </button>
            </div>

            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              AriaLabel="Export pivoted matrix"
              data-testid="pivot-export-btn"
              [disabled]="Projection.Rows.length === 0 || IsExporting"
              (click)="ExportMatrix()">
              <i class="fa-solid fa-download" aria-hidden="true"></i>
              <span>{{ IsExporting ? 'Exporting…' : 'Export Matrix' }}</span>
            </button>

            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              AriaLabel="Pivot field wells"
              data-testid="pivot-field-wells-btn"
              [Toggleable]="true"
              [(Selected)]="ShowSettings"
              (click)="Cdr.markForCheck()">
              <i class="fa-solid fa-sliders" aria-hidden="true"></i>
              <span>Field Wells</span>
            </button>
          </div>
        </div>
      }

      @if (Projection.OmittedFlsFields.length > 0) {
        <div class="pivot-fls-notice" role="status">
          <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
          <span>Omitted restricted fields: {{ Projection.OmittedFlsFields.join(', ') }}</span>
        </div>
      }

      <ng-template #pivotMatrix>
        <table class="pivot-table" data-testid="pivot-matrix-table">
          <thead>
            <tr>
              @if (UseHierarchyColumn) {
                <th class="pivot-row-header pivot-sticky-left pivot-sticky-corner" scope="col">
                  {{ HierarchyHeaderLabel }}
                </th>
              } @else {
                @for (rowField of Projection.RowFields; track rowField; let ri = $index) {
                  <th
                    class="pivot-row-header"
                    [class.pivot-sticky-left]="ri === 0"
                    [class.pivot-sticky-corner]="ri === 0"
                    scope="col">
                    {{ GetFieldDisplayName(rowField) }}
                  </th>
                }
                @if (Projection.RowFields.length === 0) {
                  <th class="pivot-row-header pivot-sticky-left pivot-sticky-corner" scope="col">Summary</th>
                }
              }
              @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                <th
                  class="pivot-col-header pivot-clickable-header"
                  scope="col"
                  title="Click to drill down to this column"
                  [attr.colspan]="Projection.MetricLabels.length"
                  (click)="OnColumnHeaderClicked(colKey, ci)">
                  {{ FormatColumnHeader(ci) }}
                </th>
              }
              <th
                class="pivot-col-header pivot-total-header pivot-sticky-right"
                scope="col"
                [attr.colspan]="Projection.MetricLabels.length">
                Row Total
              </th>
            </tr>
            @if (Projection.MetricLabels.length > 1) {
              <tr>
                @if (UseHierarchyColumn) {
                  <th class="pivot-metric-sub pivot-sticky-left pivot-sticky-corner"></th>
                } @else {
                  @for (rowField of Projection.RowFields; track rowField; let ri = $index) {
                    <th class="pivot-metric-sub" [class.pivot-sticky-left]="ri === 0" [class.pivot-sticky-corner]="ri === 0"></th>
                  }
                  @if (Projection.RowFields.length === 0) {
                    <th class="pivot-metric-sub pivot-sticky-left pivot-sticky-corner"></th>
                  }
                }
                @for (colKey of Projection.ColumnKeys; track colKey) {
                  @for (metric of Projection.MetricLabels; track $index) {
                    <th class="pivot-metric-sub" scope="col">{{ metric }}</th>
                  }
                }
                @for (metric of Projection.MetricLabels; track $index) {
                  <th class="pivot-metric-sub pivot-total-header pivot-sticky-right" scope="col">{{ metric }}</th>
                }
              </tr>
            }
          </thead>
          <tbody>
            @let activeCell = ActiveCellTabId;
            @for (row of Projection.Rows; track row.Key) {
              <tr
                class="pivot-data-row"
                [class.pivot-subtotal-row]="row.IsSubtotal"
                [attr.data-depth]="row.Depth"
                [attr.data-subtotal]="row.IsSubtotal ? 'true' : null">
                @if (UseHierarchyColumn) {
                  <th
                    class="pivot-row-label pivot-clickable-header pivot-sticky-left"
                    [class.pivot-row-label--subtotal]="row.IsSubtotal"
                    [style.padding-left.px]="12 + row.Depth * 20"
                    scope="row"
                    title="Click to drill down to this row"
                    (click)="OnRowHeaderClicked(row.RowLabels)">
                    <span class="pivot-hierarchy-cell">
                      @if (row.HasChildren) {
                        <button
                          type="button"
                          class="pivot-collapse-btn"
                          data-testid="pivot-collapse-toggle"
                          [attr.aria-expanded]="!row.IsCollapsed"
                          [attr.aria-label]="row.IsCollapsed ? 'Expand group' : 'Collapse group'"
                          (click)="ToggleRowCollapsed(row.Key, $event)">
                          <i class="fa-solid" [class.fa-plus]="row.IsCollapsed" [class.fa-minus]="!row.IsCollapsed" aria-hidden="true"></i>
                        </button>
                      }
                      <span class="pivot-row-label-text">{{ GetHierarchyRowLabel(row) }}</span>
                      @if (row.IsCollapsed) {
                        <span class="pivot-collapsed-badge" data-testid="pivot-collapsed-badge">(collapsed)</span>
                      }
                    </span>
                  </th>
                } @else {
                  @for (label of row.RowLabels; track $index; let li = $index) {
                    <th
                      class="pivot-row-label pivot-clickable-header"
                      [class.pivot-sticky-left]="li === 0"
                      scope="row"
                      title="Click to drill down to this row"
                      (click)="OnRowHeaderClicked(row.RowLabels)">
                      {{ label }}
                    </th>
                  }
                  @if (row.RowLabels.length === 0) {
                    <th class="pivot-row-label pivot-sticky-left" scope="row">All Records</th>
                  }
                }
                @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                  @let selected = activeCell !== null && MatchesActiveCell(row.RowLabels, ci, activeCell);
                  @for (metric of Projection.MetricLabels; track $index; let mi = $index) {
                    <td
                      class="pivot-data-cell"
                      [class.pivot-data-cell--subtotal]="row.IsSubtotal"
                      [class.selected]="selected"
                      [style.background]="GetCellHeatmapBackground(row, colKey, metric, mi)"
                      (click)="OnCellClicked(row.RowLabels, colKey, ci)">
                      <span class="pivot-cell-value">{{ FormatMetricCell(GetDisplayCellValue(row, colKey, metric, mi), mi) }}</span>
                      @if (EffectiveCellVisualization === 'databars' && !row.IsSubtotal) {
                        <span class="pivot-databar-track" aria-hidden="true">
                          <span
                            class="pivot-databar-fill"
                            data-testid="pivot-data-bar"
                            [style.width.%]="GetDataBarPercent(GetDisplayCellValue(row, colKey, metric, mi), metric, mi)">
                          </span>
                        </span>
                      }
                    </td>
                  }
                }
                @for (metric of Projection.MetricLabels; track $index; let mi = $index) {
                  <td
                    class="pivot-row-total-cell pivot-clickable-header pivot-sticky-right"
                    [class.pivot-data-cell--subtotal]="row.IsSubtotal"
                    title="Click to drill down to this row"
                    (click)="OnRowHeaderClicked(row.RowLabels)">
                    <span class="pivot-cell-value">{{ FormatMetricCell(GetDisplayRowTotal(row, metric, mi), mi) }}</span>
                  </td>
                }
              </tr>
            }
          </tbody>
          @if (config.showGrandTotals !== false) {
            <tfoot class="pivot-sticky-footer">
              <tr class="pivot-grand-total-row">
                <th
                  class="pivot-row-label pivot-sticky-left pivot-grand-total-label"
                  scope="row"
                  [attr.colspan]="UseHierarchyColumn ? 1 : MathMax(1, Projection.RowFields.length)">
                  Grand Total
                </th>
                @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                  @for (metric of Projection.MetricLabels; track $index; let mi = $index) {
                    <td
                      class="pivot-col-total-cell pivot-clickable-header"
                      title="Click to drill down to this column"
                      (click)="OnColumnHeaderClicked(colKey, ci)">
                      {{ FormatMetricCell(GetDisplayColumnTotal(colKey, metric, mi), mi) }}
                    </td>
                  }
                }
                @for (metric of Projection.MetricLabels; track $index; let mi = $index) {
                  <td class="pivot-grand-total-cell pivot-sticky-right">
                    {{ FormatMetricCell(GetGrandTotalDisplayValue(metric, mi), mi) }}
                  </td>
                }
              </tr>
            </tfoot>
          }
        </table>
      </ng-template>

      <div class="pivot-workspace-body">
        <div class="pivot-workspace-main">
          @if (Projection.Rows.length === 0) {
            <div class="pivot-empty-wrap">
              <mj-empty-state
                Icon="fa-solid fa-table-cells"
                Title="No records to cross-tabulate"
                Message="Adjust filters or assign row and column dimensions in Field Wells." />
            </div>
          } @else if (HydratedDrilldownTabs.length > 0 && !IsCompactCardMode) {
            <div class="pivot-split-container">
              <mj-split-pane
                Direction="vertical"
                Unit="percent"
                PrimaryPane="second"
                [PrimarySize]="DrilldownSplitSize"
                [DefaultSize]="DefaultDrilldownSplitSize"
                [MinSize]="MinDrilldownSplitSize"
                [MaxSize]="MaxDrilldownSplitSize"
                [Collapsible]="false"
                AriaLabel="Resize pivot drill-down pane"
                (PrimarySizeChange)="OnDrilldownSplitSizeChange($event)"
                (ResizeEnd)="OnDrilldownSplitResizeEnd($event)">
                <div paneFirst class="pivot-table-scroll pivot-table-scroll--split">
                  <ng-container *ngTemplateOutlet="pivotMatrix"></ng-container>
                </div>
                <div paneSecond class="pivot-drilldown-split-pane">
                  <mj-drilldown-tabs-pane
                    [Provider]="Provider"
                    [Entity]="entity"
                    [Tabs]="HydratedDrilldownTabs"
                    [ActiveTabId]="ActiveDrilldownTabId"
                    [GridParams]="DrilldownGridParams"
                    TestIdPrefix="pivot"
                    (TabSelected)="OnDrilldownTabSelected($event)"
                    (TabClosed)="OnDrilldownTabClosed($event)"
                    (CloseAllRequested)="ClearDrilldown(true)"
                    (OpenAsGridFilterRequested)="OnOpenDrilldownTabAsGridFilter($event)"
                    (RowClicked)="OnDrilldownRowClick($event)"
                    (RowDoubleClicked)="OnDrilldownRowDoubleClick($event)">
                  </mj-drilldown-tabs-pane>
                </div>
              </mj-split-pane>
            </div>
          } @else {
            <div class="pivot-table-scroll">
              <ng-container *ngTemplateOutlet="pivotMatrix"></ng-container>
            </div>
          }
        </div>

        @if (ShowSettings && !IsCompactCardMode) {
          <aside class="pivot-field-wells-drawer" data-testid="pivot-field-wells-drawer" aria-label="Pivot Field Wells">
            <div class="pivot-drawer-header">
              <span class="pivot-drawer-title">Pivot Field Wells</span>
              <button
                type="button"
                class="pivot-drawer-close"
                aria-label="Close Field Wells"
                (click)="ToggleSettings()">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
            <div class="pivot-drawer-body">
              <mj-pivot-view-prop-sheet
                [DrawerMode]="true"
                [Provider]="Provider"
                [entity]="entity"
                [config]="config"
                (configChange)="OnPropSheetConfigChange($event)">
              </mj-pivot-view-prop-sheet>
            </div>
          </aside>
        }
      </div>
    </div>
  `,
  styles: [`
    .pivot-view-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
      container-type: inline-size;
    }
    .pivot-view-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .pivot-toolbar-left,
    .pivot-toolbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pivot-toolbar-icon {
      color: var(--mj-brand-primary);
    }
    .pivot-title-text {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .pivot-summary-pill {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
    .pivot-viz-toggle {
      display: inline-flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
      background: var(--mj-bg-surface);
    }
    .pivot-viz-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 500;
      padding: 4px 10px;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .pivot-viz-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .pivot-viz-btn.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .pivot-fls-notice {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
      font-size: 12px;
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-workspace-body {
      flex: 1 1 auto;
      display: flex;
      min-height: 0;
      overflow: hidden;
    }
    .pivot-workspace-main {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pivot-field-wells-drawer {
      width: 304px;
      flex: 0 0 304px;
      display: flex;
      flex-direction: column;
      border-left: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      min-height: 0;
    }
    .pivot-drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }
    .pivot-drawer-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .pivot-drawer-close {
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      width: 24px;
      height: 24px;
      border-radius: 4px;
      cursor: pointer;
    }
    .pivot-drawer-close:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .pivot-drawer-body {
      flex: 1 1 auto;
      overflow-y: auto;
      min-height: 0;
    }
    .pivot-empty-wrap {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .pivot-split-container {
      flex: 1 1 auto;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
    .pivot-table-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
    }
    .pivot-table-scroll--split {
      height: 100%;
    }
    .pivot-drilldown-split-pane {
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pivot-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 13px;
    }
    .pivot-row-header,
    .pivot-col-header,
    .pivot-metric-sub {
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      border-bottom: 1px solid var(--mj-border-default);
      border-right: 1px solid var(--mj-border-subtle);
      text-align: left;
      font-weight: 600;
      position: sticky;
      top: 0;
      z-index: 3;
      white-space: nowrap;
    }
    .pivot-col-header,
    .pivot-metric-sub {
      text-align: right;
    }
    .pivot-sticky-left {
      position: sticky;
      left: 0;
      z-index: 2;
    }
    .pivot-sticky-corner {
      z-index: 5;
    }
    .pivot-sticky-right {
      position: sticky;
      right: 0;
      z-index: 2;
      border-left: 1px solid var(--mj-border-default);
    }
    thead .pivot-sticky-right {
      z-index: 4;
    }
    .pivot-sticky-footer {
      position: sticky;
      bottom: 0;
      z-index: 3;
    }
    .pivot-clickable-header {
      cursor: pointer;
    }
    .pivot-clickable-header:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-brand-primary);
    }
    .pivot-row-label {
      padding: 8px 12px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      border-bottom: 1px solid var(--mj-border-subtle);
      border-right: 1px solid var(--mj-border-default);
      text-align: left;
      font-weight: 500;
      white-space: nowrap;
    }
    .pivot-subtotal-row .pivot-row-label,
    .pivot-subtotal-row .pivot-data-cell,
    .pivot-subtotal-row .pivot-row-total-cell {
      background: var(--mj-bg-surface-card);
      font-weight: 600;
    }
    .pivot-hierarchy-cell {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .pivot-collapse-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border: 1px solid var(--mj-border-default);
      border-radius: 4px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 9px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .pivot-collapse-btn:hover {
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
    }
    .pivot-collapsed-badge {
      font-size: 11px;
      font-weight: 400;
      color: var(--mj-text-muted);
    }
    .pivot-data-cell,
    .pivot-row-total-cell,
    .pivot-col-total-cell,
    .pivot-grand-total-cell {
      padding: 8px 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      border-right: 1px solid var(--mj-border-subtle);
      text-align: right;
      font-variant-numeric: tabular-nums;
      color: var(--mj-text-primary);
      white-space: nowrap;
    }
    .pivot-data-cell {
      cursor: pointer;
    }
    .pivot-data-cell:hover {
      outline: 1px solid color-mix(in srgb, var(--mj-brand-primary) 50%, transparent);
      outline-offset: -1px;
    }
    .pivot-data-cell.selected {
      background: color-mix(in srgb, var(--mj-brand-primary) 16%, var(--mj-bg-surface));
      outline: 2px solid var(--mj-brand-primary);
      outline-offset: -2px;
    }
    .pivot-databar-track {
      display: block;
      width: 100%;
      height: 4px;
      margin-top: 3px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      overflow: hidden;
    }
    .pivot-databar-fill {
      display: block;
      height: 100%;
      border-radius: 999px;
      background: var(--mj-brand-primary);
    }
    .pivot-total-header,
    .pivot-row-total-cell,
    .pivot-col-total-cell,
    .pivot-grand-total-row,
    .pivot-grand-total-label,
    .pivot-grand-total-cell {
      background: var(--mj-bg-surface-sunken);
      font-weight: 600;
    }
    .pivot-grand-total-row th,
    .pivot-grand-total-row td {
      border-top: 1px solid var(--mj-border-strong);
    }
    .pivot-grand-total-cell {
      color: var(--mj-brand-primary);
    }

    /* Compact Home Dashboard / Docs / Slides Card Mode */
    .pivot-view-shell--compact .pivot-table {
      font-size: 12px;
    }
    .pivot-view-shell--compact .pivot-row-header,
    .pivot-view-shell--compact .pivot-col-header,
    .pivot-view-shell--compact .pivot-row-label,
    .pivot-view-shell--compact .pivot-data-cell,
    .pivot-view-shell--compact .pivot-row-total-cell,
    .pivot-view-shell--compact .pivot-col-total-cell,
    .pivot-view-shell--compact .pivot-grand-total-cell {
      padding: 5px 8px;
    }
    @container (max-width: 420px) {
      .pivot-view-toolbar,
      .pivot-field-wells-drawer {
        display: none;
      }
      .pivot-table {
        font-size: 12px;
      }
      .pivot-row-header,
      .pivot-col-header,
      .pivot-row-label,
      .pivot-data-cell,
      .pivot-row-total-cell,
      .pivot-col-total-cell,
      .pivot-grand-total-cell {
        padding: 5px 8px;
      }
    }
  `],
})
export class PivotViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<PivotViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  public readonly DefaultDrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public readonly MinDrilldownSplitSize = MIN_DRILLDOWN_SPLIT_SIZE;
  public readonly MaxDrilldownSplitSize = MAX_DRILLDOWN_SPLIT_SIZE;

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: PivotViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;
  private _drilldownGridParams: RunViewParams | null = null;
  private drilldownTabs: PersistedDrilldownTab[] = [];
  private hasExplicitDrilldownConfig = false;
  private _savedViewId: string | null = null;

  /** ID of the persisted `MJ: User Views` record backing the active view, or `null` for Default/unsaved views. */
  @Input()
  set SavedViewID(value: string | null) {
    const normalized = value?.trim() || null;
    const changed = !UUIDsEqual(this._savedViewId, normalized);
    this._savedViewId = normalized;
    if (changed && normalized && !this.hasExplicitDrilldownConfig) {
      this.clearDrilldownInMemory(false);
      this.applyDrilldownFromConfig(this._config);
      this.Cdr.markForCheck();
    }
  }
  get SavedViewID(): string | null {
    return this._savedViewId;
  }

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
      this.hasExplicitDrilldownConfig = false;
      this.refreshSmartDefaults();
      this.clearDrilldownInMemory(false);
    }
    this.rebuildProjection();
    if (changed) {
      this.restorePersistedDrilldown();
      this.maybeRequestLoadAll();
    }
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input()
  set records(value: IViewRenderer['records']) {
    this._records = Array.isArray(value) ? [...value] : [];
    this.rebuildProjection();
    this.rehydrateDrilldownTabs();
  }
  get records(): IViewRenderer['records'] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  @Input()
  set config(value: PivotViewConfig) {
    this._config = value ?? {};
    this.rebuildProjection();
    this.applyDrilldownFromConfig(this._config);
    if (this.drilldownTabs.length > 0 && !Array.isArray(this._config.drilldownTabs) && !this._config.drilldown) {
      this.rehydrateDrilldownTabs();
    }
  }
  get config(): PivotViewConfig {
    return this._config;
  }

  @Input()
  set totalRecordCount(value: number | undefined) {
    this._totalRecordCount = value;
    this.maybeRequestLoadAll();
  }
  get totalRecordCount(): number | undefined {
    return this._totalRecordCount;
  }

  @Input() page?: number;
  @Input() pageSize?: number;
  @Input() isLoading?: boolean;
  @Input() alternateBaseView: string | null = null;

  @Output() recordSelected: IViewRenderer['recordSelected'] = new EventEmitter();
  @Output() recordOpened: IViewRenderer['recordOpened'] = new EventEmitter();
  @Output() configChanged = new EventEmitter<PivotViewConfig>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();

  /** Latest computed cross-tabulation table from {@link PivotAggregatorEngine}. */
  public Projection: PivotTableProjection = {
    RowFields: [],
    ColumnFields: [],
    MetricLabels: [],
    MetricConfigs: [],
    ColumnKeys: [],
    ColumnHeaders: [],
    Rows: [],
    ColumnTotals: new Map(),
    DisplayColumnTotals: new Map(),
    ColumnTotalValues: new Map(),
    DisplayColumnTotalValues: new Map(),
    GrandTotals: {},
    DisplayGrandTotals: {},
    GrandTotalValues: [],
    DisplayGrandTotalValues: [],
    MetricBounds: {},
    MetricBoundsByIndex: [],
    TotalInputRecords: 0,
    OmittedFlsFields: [],
  };

  /** True when the right-side Pivot Field Wells drawer is open. */
  public ShowSettings = false;

  /** True while `.xlsx`/`.csv` matrix export is in progress. */
  public IsExporting = false;

  /** Open hydrated drill-down tabs rendered inside `<mj-drilldown-tabs-pane>`. */
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];

  /** Currently focused drill-down tab ID. */
  public ActiveDrilldownTabId: string | null = null;

  /** Current bottom pane percentage for the vertical `<mj-split-pane>`. */
  public DrilldownSplitSize: number = DEFAULT_DRILLDOWN_SPLIT_SIZE;

  /** True when compact card mode is explicitly enabled for Home Dashboard tiles or embeds. */
  get IsCompactCardMode(): boolean {
    return Boolean(this._config.compactCardMode);
  }

  /** Effective cell visualization mode (`'none' | 'heatmap' | 'databars'`), honoring legacy `heatmapMode`. */
  get EffectiveCellVisualization(): PivotCellVisualization {
    return NormalizePivotCellVisualization(this._config as Record<string, unknown>);
  }

  /** True when multi-level collapsible row hierarchy column mode is active. */
  get UseHierarchyColumn(): boolean {
    return this.Projection.RowFields.length > 1 && this._config.showSubtotals !== false;
  }

  /** Header text for unified hierarchy column (`Region ▸ Tier`). */
  get HierarchyHeaderLabel(): string {
    return this.Projection.RowFields.map((f) => this.GetFieldDisplayName(f)).join(' ▸ ');
  }

  get EntityDisplayTitle(): string {
    return `${this._entity?.DisplayNameOrName ?? 'Pivot'} Cross-Tab`;
  }

  get SummaryPillText(): string {
    const r = this.Projection.RowFields.length;
    const c = this.Projection.ColumnKeys.length;
    const rec = this.Projection.TotalInputRecords;
    return r > 1
      ? `${r}-Level Rows × ${c} Columns · ${rec} records`
      : `${this.Projection.Rows.length} row groups × ${c} columns (${rec} records)`;
  }

  /** Serializable open drill-down tabs (for testing and inspection). */
  get DrilldownTabs(): PersistedDrilldownTab[] {
    return this.drilldownTabs;
  }

  /** Active tab's label (backward compatibility). */
  get DrilldownTitle(): string | null {
    return this.activeHydratedTab?.Tab.label ?? null;
  }

  /** Active tab's dimension chips (backward compatibility). */
  get DrilldownChips(): PivotDrilldownChip[] {
    const active = this.activeHydratedTab;
    if (!active) return [];
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    return active.Tab.filterPredicates.map((p) => ({
      Field: p.Field,
      FieldLabel: p.FieldLabel ?? this.GetFieldDisplayName(p.Field),
      Value: p.IsBlank || p.Value == null ? blankLabel : p.Value,
    }));
  }

  /** Active tab's matching source records (backward compatibility). */
  get DrilldownRecords(): IViewRenderer['records'] {
    return this.activeHydratedTab?.Records ?? [];
  }

  get DrilldownGridParams(): RunViewParams | null {
    return this._drilldownGridParams;
  }

  ngOnInit(): void {
    this.refreshSmartDefaults();
    this.rebuildProjection();
    this.restorePersistedDrilldown();
    this.maybeRequestLoadAll();
  }

  public MathMax(a: number, b: number): number {
    return Math.max(a, b);
  }

  public GetFieldDisplayName(fieldName: string): string {
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  public SetCellVisualization(mode: PivotCellVisualization): void {
    if (this.EffectiveCellVisualization === mode && this._config.heatmapMode === undefined) return;
    const { heatmapMode: _legacyHeatmapMode, ...rest } = this._config;
    this._config = { ...rest, cellVisualization: mode };
    this.configChanged.emit(this._config);
    this.Cdr.markForCheck();
  }

  /** Expands or collapses a parent subtotal row in multi-level hierarchy mode. */
  public ToggleRowCollapsed(rowKey: string, event?: MouseEvent): void {
    event?.stopPropagation();
    const current = new Set(this._config.collapsedRowKeys ?? []);
    if (current.has(rowKey)) {
      current.delete(rowKey);
    } else {
      current.add(rowKey);
    }
    this._config = { ...this._config, collapsedRowKeys: Array.from(current) };
    this.rebuildProjection();
    this.configChanged.emit(this._config);
  }

  public GetHierarchyRowLabel(row: PivotRow): string {
    return row.RowLabels[row.RowLabels.length - 1] ?? 'All';
  }

  /** Builds the flattened export matrix preserving unique headers and display-transformed totals. */
  public BuildExportMatrix(): PivotExportMatrix {
    return PivotAggregatorEngine.FlattenToExportMatrix(
      this.Projection,
      this._config.showGrandTotals !== false
    );
  }

  /** Converts a flattened {@link PivotExportMatrix} into ordered row objects with guaranteed unique keys. */
  public BuildExportRecords(matrix: PivotExportMatrix = this.BuildExportMatrix()): Array<Record<string, string | number | null>> {
    return matrix.Rows.map((row) => {
      const rec: Record<string, string | number | null> = {};
      matrix.Headers.forEach((h, i) => {
        rec[h] = row[i] ?? null;
      });
      return rec;
    });
  }

  /** Exports the pivoted matrix to `.xlsx` via `@memberjunction/export-engine` with CSV fallback. */
  public async ExportMatrix(): Promise<void> {
    if (this.Projection.Rows.length === 0 || this.IsExporting) return;
    this.IsExporting = true;
    this.Cdr.markForCheck();
    try {
      const matrix = this.BuildExportMatrix();
      const objects = this.BuildExportRecords(matrix);
      const baseName = `${(this._entity?.Name ?? 'pivot').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-pivot`;
      try {
        const result = await ExportEngine.ToExcel(objects, {
          fileName: baseName,
          columns: matrix.Headers.map((h) => ({ name: h, displayName: h })),
        });
        if (result.success && result.data) {
          this.triggerDownload(result.data, `${baseName}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
          return;
        }
      } catch {
        // Fall through to clean CSV export
      }
      const csv = this.buildCsvContent(matrix.Headers, matrix.Rows);
      this.triggerDownload(csv, `${baseName}.csv`, 'text/csv;charset=utf-8;');
    } finally {
      this.IsExporting = false;
      this.Cdr.markForCheck();
    }
  }

  public OnPropSheetConfigChange(updated: PivotViewConfig): void {
    this.clearDrilldownInMemory(false);
    this._config = {
      ...updated,
      drilldown: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
    this.rebuildProjection();
  }

  public FormatColumnHeader(colIndex: number): string {
    const parts = this.Projection.ColumnHeaders[colIndex] ?? [];
    return parts.length > 0 ? parts.join(' / ') : 'Total';
  }

  public GetCellValue(row: PivotRow, colKey: string, metric: string, metricIndex?: number): number | null {
    if (metricIndex !== undefined) {
      const indexed = (row as PivotRowWithIndexedMetrics).CellValues?.get(colKey)?.[metricIndex];
      if (indexed !== undefined) {
        return indexed;
      }
    }
    return row.Cells.get(colKey)?.[metric] ?? null;
  }

  public GetDisplayCellValue(row: PivotRow, colKey: string, metric: string, metricIndex?: number): number | null {
    if (metricIndex !== undefined) {
      const indexedRow = row as PivotRowWithIndexedMetrics;
      const indexedDisplay = indexedRow.DisplayCellValues?.get(colKey)?.[metricIndex];
      if (indexedDisplay !== undefined) {
        return indexedDisplay;
      }
      const indexedRaw = indexedRow.CellValues?.get(colKey)?.[metricIndex];
      if (indexedRaw !== undefined) {
        return indexedRaw;
      }
    }
    const display = row.DisplayCells?.get(colKey)?.[metric];
    return display !== undefined ? display : (row.Cells.get(colKey)?.[metric] ?? null);
  }

  public GetDisplayRowTotal(row: PivotRow, metric: string, metricIndex?: number): number | null {
    if (metricIndex !== undefined) {
      const indexedRow = row as PivotRowWithIndexedMetrics;
      const indexedDisplay = indexedRow.DisplayRowTotalValues?.[metricIndex];
      if (indexedDisplay !== undefined) {
        return indexedDisplay;
      }
      const indexedRaw = indexedRow.RowTotalValues?.[metricIndex];
      if (indexedRaw !== undefined) {
        return indexedRaw;
      }
    }
    return row.DisplayRowTotals[metric] ?? row.RowTotals[metric] ?? null;
  }

  public GetColumnTotal(colKey: string, metric: string, metricIndex?: number): number | null {
    if (metricIndex !== undefined) {
      const indexed = (this.Projection as PivotProjectionWithIndexedMetrics).ColumnTotalValues?.get(colKey)?.[metricIndex];
      if (indexed !== undefined) {
        return indexed;
      }
    }
    return this.Projection.ColumnTotals.get(colKey)?.[metric] ?? null;
  }

  public GetDisplayColumnTotal(colKey: string, metric: string, metricIndex?: number): number | null {
    if (metricIndex !== undefined) {
      const indexedProj = this.Projection as PivotProjectionWithIndexedMetrics;
      const indexedDisplay = indexedProj.DisplayColumnTotalValues?.get(colKey)?.[metricIndex];
      if (indexedDisplay !== undefined) {
        return indexedDisplay;
      }
      const indexedRaw = indexedProj.ColumnTotalValues?.get(colKey)?.[metricIndex];
      if (indexedRaw !== undefined) {
        return indexedRaw;
      }
    }
    const display = this.Projection.DisplayColumnTotals?.get(colKey)?.[metric];
    return display !== undefined ? display : (this.Projection.ColumnTotals.get(colKey)?.[metric] ?? null);
  }

  public GetGrandTotalDisplayValue(metric: string, metricIndex: number): number | null {
    const indexedProj = this.Projection as PivotProjectionWithIndexedMetrics;
    const indexedDisplay = indexedProj.DisplayGrandTotalValues?.[metricIndex];
    if (indexedDisplay !== undefined) {
      return indexedDisplay;
    }
    const displayVal = this.Projection.DisplayGrandTotals?.[metric];
    if (displayVal !== undefined) {
      return displayVal;
    }
    const cfg = this.Projection.MetricConfigs?.[metricIndex];
    if (cfg?.ShowAs && cfg.ShowAs !== 'value') {
      return 1;
    }
    const indexedRaw = indexedProj.GrandTotalValues?.[metricIndex];
    if (indexedRaw !== undefined) {
      return indexedRaw;
    }
    return this.Projection.GrandTotals[metric] ?? null;
  }

  /** Formats a pivot cell value using `PivotAggregatorEngine.FormatValue` with safe currency fallback. */
  public FormatMetricCell(value: number | null, metricIndex: number): string {
    const metricCfg: PivotValueConfig | undefined = this.Projection.MetricConfigs?.[metricIndex];
    if (
      metricCfg?.Format === 'currency' &&
      (metricCfg.ShowAs === undefined || metricCfg.ShowAs === 'value') &&
      typeof value === 'number'
    ) {
      return SafeFormatCurrency(value, metricCfg.CurrencyCode, 'en-US', metricCfg.Decimals ?? 0);
    }
    return PivotAggregatorEngine.FormatValue(value, metricCfg);
  }

  /** Backward-compatible numeric formatter helper. */
  public FormatNumber(value: number | null): string {
    return PivotAggregatorEngine.FormatValue(value);
  }

  /** Computes semantic `color-mix()` heatmap shading scaled by `MetricBounds` (index-first for duplicate labels). */
  public GetCellHeatmapBackground(row: PivotRow, colKey: string, metric: string, metricIndex?: number): string | null {
    if (this.EffectiveCellVisualization !== 'heatmap' || row.IsSubtotal) {
      return null;
    }
    const ratio = this.computeMetricRatio(this.GetDisplayCellValue(row, colKey, metric, metricIndex), metric, metricIndex);
    if (ratio === null) return null;
    const pct = Math.round(HEATMAP_MIN_ALPHA_PCT + ratio * (HEATMAP_MAX_ALPHA_PCT - HEATMAP_MIN_ALPHA_PCT));
    return `color-mix(in srgb, var(--mj-brand-primary) ${pct}%, var(--mj-bg-surface))`;
  }

  /** Computes 0–100 bar width percentage for inline Data Bars mode. */
  public GetDataBarPercent(value: number | null, metric: string, metricIndex?: number): number {
    const ratio = this.computeMetricRatio(value, metric, metricIndex);
    return ratio === null ? 0 : Math.round(ratio * 100);
  }

  /** Resolve once per table check, including the first-tab fallback. */
  protected get ActiveCellTabId(): string | null {
    return this.activeHydratedTab?.Tab.id ?? null;
  }

  public IsCellSelected(rowKey: string, colKey: string): boolean {
    const active = this.ActiveCellTabId;
    if (active === null) return false;
    const row = this.Projection.Rows.find((r) => r.Key === rowKey);
    const colIndex = this.Projection.ColumnKeys.indexOf(colKey);
    return !!row && colIndex !== -1 && this.MatchesActiveCell(row.RowLabels, colIndex, active);
  }

  /** The template already has the row and column. Metrics share one cell identity.
   * Display labels do not participate in the canonical drilldown ID. */
  protected MatchesActiveCell(rowLabels: readonly string[], colIndex: number, active: string): boolean {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    const predicates = this.buildPredicates(rowLabels, colLabels, false);
    return predicates.length > 0 && BuildDrilldownTabId(predicates) === active;
  }

  public OnCellClicked(rowLabels: string[], _colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    this.openOrFocusPivotSelection(rowLabels, colLabels);
  }

  public OnRowHeaderClicked(rowLabels: string[]): void {
    this.openOrFocusPivotSelection(rowLabels, []);
  }

  public OnColumnHeaderClicked(_colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    this.openOrFocusPivotSelection([], colLabels);
  }

  public OnDrilldownRowClick(event: AfterRowClickEventArgs): void {
    if (event.row) {
      this.recordSelected.emit(event.row);
    }
  }

  public OnDrilldownRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) {
      this.recordOpened.emit(event.row);
    }
  }

  public OnDrilldownTabSelected(tabId: string): void {
    if (tabId === this.ActiveDrilldownTabId || !this.drilldownTabs.some((t) => t.id === tabId)) return;
    this.ActiveDrilldownTabId = tabId;
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  public OnDrilldownTabClosed(tabId: string): void {
    const result = CloseDrilldownTab(this.drilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  public OnDrilldownSplitSizeChange(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.Cdr.markForCheck();
  }

  public OnDrilldownSplitResizeEnd(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /**
   * Builds a SQL `WHERE` predicate for a Pivot drill-down tab, emitting half-open date range clauses
   * via {@link BuildDateBucketSqlPredicate} for any dimension configured in `config.dateBuckets`.
   */
  public BuildGridFilterSqlForTab(tab: PersistedDrilldownTab): string {
    if (!tab || tab.filterPredicates.length === 0) {
      return '';
    }
    return tab.filterPredicates
      .map((pred) => this.buildSqlClauseForPredicate(pred))
      .filter((clause) => clause.length > 0)
      .join(' AND ');
  }

  public OnOpenDrilldownTabAsGridFilter(tab: PersistedDrilldownTab): void {
    if (!tab || tab.filterPredicates.length === 0) return;
    const sqlFilter = this.BuildGridFilterSqlForTab(tab);
    const dateRanges = this.buildDateRangesForTab(tab);
    const payload: PivotDrilldownFilterRequest = {
      Filters: tab.filterPredicates.map((p) => ({
        Field: p.Field,
        Value: p.IsBlank ? null : p.Value,
        IsBlank: Boolean(p.IsBlank),
      })),
      Label: tab.label,
      SqlFilter: sqlFilter,
      ...(dateRanges.length > 0 ? { DateRanges: dateRanges } : {}),
    };
    this.DrilldownToGridRequested.emit(payload);
  }

  public OnOpenDrilldownAsGridFilter(): void {
    const active = this.activeHydratedTab;
    if (active) {
      this.OnOpenDrilldownTabAsGridFilter(active.Tab);
    }
  }

  public ClearDrilldown(persist = false): void {
    this.clearDrilldownInMemory(false);
    if (persist) {
      this.commitDrilldownConfigChange();
    }
    this.Cdr.markForCheck();
  }

  public ResetDrilldownTabs(): void {
    const hadTabs = this.drilldownTabs.length > 0 || Boolean(this._config.drilldown);
    this.hasExplicitDrilldownConfig = true;
    this.clearDrilldownInMemory(false);
    this._config = {
      ...this._config,
      drilldown: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    if (hadTabs) {
      this.persistDefaultDrilldownState();
    }
    this.Cdr.markForCheck();
  }

  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  public DescribeRecord(record: IViewRenderer['records'][number]): string {
    const nameField = this._entity?.NameField?.Name;
    if (nameField && record[nameField] != null) return String(record[nameField]);
    if (this._entity) {
      const pk = BuildPkString(record, this._entity);
      if (pk) return pk;
    }
    return 'Record';
  }

  private computeMetricRatio(value: number | null, metric: string, metricIndex?: number): number | null {
    if (value == null || !Number.isFinite(value)) return null;
    const indexedBounds =
      metricIndex !== undefined
        ? (this.Projection as PivotProjectionWithIndexedMetrics).MetricBoundsByIndex?.[metricIndex]
        : undefined;
    const bounds = indexedBounds ?? this.Projection.MetricBounds?.[metric];
    if (!bounds) return null;
    const span = bounds.Max - bounds.Min;
    if (span <= 0) {
      return value > 0 ? 1 : 0;
    }
    return Math.min(1, Math.max(0, (value - bounds.Min) / span));
  }

  private buildCsvContent(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
    const escape = (v: string | number | null): string => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\r\n');
  }

  private triggerDownload(data: string | Uint8Array | ArrayBuffer, fileName: string, mimeType: string): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const blobPart: BlobPart = typeof data === 'string'
      ? data
      : data instanceof Uint8Array
        ? new Uint8Array(data).buffer
        : data;
    const blob = new Blob([blobPart], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  private get activeHydratedTab(): HydratedDrilldownTab | null {
    if (this.HydratedDrilldownTabs.length === 0) return null;
    if (this.ActiveDrilldownTabId) {
      const match = this.HydratedDrilldownTabs.find((entry) => entry.Tab.id === this.ActiveDrilldownTabId);
      if (match) return match;
    }
    return this.HydratedDrilldownTabs[0];
  }

  private buildPredicates(rowLabels: readonly string[], colLabels: readonly string[], includeLabels = true): DrilldownTabPredicate[] {
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    const predicates: DrilldownTabPredicate[] = [];
    for (let i = 0; i < rowLabels.length && i < this.Projection.RowFields.length; i++) {
      const field = this.Projection.RowFields[i];
      const val = rowLabels[i];
      const isBlank = val === blankLabel;
      predicates.push({
        Field: field,
        FieldLabel: includeLabels ? this.GetFieldDisplayName(field) : field,
        Value: isBlank ? null : val,
        IsBlank: isBlank,
      });
    }
    for (let i = 0; i < colLabels.length && i < this.Projection.ColumnFields.length; i++) {
      const field = this.Projection.ColumnFields[i];
      const val = colLabels[i];
      const isBlank = val === blankLabel;
      predicates.push({
        Field: field,
        FieldLabel: includeLabels ? this.GetFieldDisplayName(field) : field,
        Value: isBlank ? null : val,
        IsBlank: isBlank,
      });
    }
    return predicates;
  }

  private buildTabFromSelection(rowLabels: readonly string[], colLabels: readonly string[]): PersistedDrilldownTab | null {
    const predicates = this.buildPredicates(rowLabels, colLabels);
    if (predicates.length === 0) return null;
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    const label = predicates
      .map((p) => `${p.FieldLabel ?? p.Field}: ${p.IsBlank || p.Value == null ? blankLabel : p.Value}`)
      .join(' × ');
    return {
      id: BuildDrilldownTabId(predicates),
      label,
      filterPredicates: predicates,
    };
  }

  private openOrFocusPivotSelection(rowLabels: readonly string[], colLabels: readonly string[]): void {
    const candidate = this.buildTabFromSelection(rowLabels, colLabels);
    if (!candidate) return;
    const result = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  private commitDrilldownConfigChange(): void {
    this.hasExplicitDrilldownConfig = true;
    this._config = {
      ...this._config,
      drilldown: null,
      drilldownTabs: this.drilldownTabs.map((t) => ({
        id: t.id,
        label: t.label,
        filterPredicates: t.filterPredicates.map((p) => ({ ...p })),
      })),
      activeDrilldownTabId: this.ActiveDrilldownTabId,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
  }

  private applyDrilldownFromConfig(cfg: PivotViewConfig): void {
    if (cfg.drilldownSplitSize != null) {
      this.DrilldownSplitSize = ClampDrilldownSplitSize(cfg.drilldownSplitSize);
    }
    if (Array.isArray(cfg.drilldownTabs)) {
      this.hasExplicitDrilldownConfig = true;
      this.drilldownTabs = NormalizePersistedDrilldownTabs(cfg.drilldownTabs);
      this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, cfg.activeDrilldownTabId);
      this.rehydrateDrilldownTabs();
      return;
    }
    if (cfg.drilldown) {
      const migrated = this.buildTabFromSelection(
        cfg.drilldown.RowLabels ?? [],
        cfg.drilldown.ColumnLabels ?? []
      );
      if (migrated) {
        this.hasExplicitDrilldownConfig = true;
        this.drilldownTabs = [migrated];
        this.ActiveDrilldownTabId = migrated.id;
        this.rehydrateDrilldownTabs();
      }
    }
  }

  private clearDrilldownInMemory(resetSplitSize: boolean): void {
    this.drilldownTabs = [];
    this.ActiveDrilldownTabId = null;
    this.HydratedDrilldownTabs = [];
    if (resetSplitSize) {
      this.DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
    }
  }

  private rehydrateDrilldownTabs(): void {
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    this.HydratedDrilldownTabs = this.drilldownTabs.map((tab) => ({
      Tab: tab,
      Records: this.filterRecordsForDrilldownTab(tab.filterPredicates, blankLabel),
    }));
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, this.ActiveDrilldownTabId);
  }

  private filterRecordsForDrilldownTab(
    predicates: readonly DrilldownTabPredicate[],
    blankLabel: string
  ): IViewRenderer['records'] {
    if (predicates.length === 0 || this._records.length === 0) {
      return [];
    }
    // Resolve each date bucket and field type once per filtering pass.
    // Earlier filters can still skip later fields.
    const matches = predicates.map(pred => {
      let prepared = false;
      let bucket: ChartDateBucket | undefined;
      let dateOnly = false;
      return (record: IViewRenderer['records'][number]) => {
        if (!prepared) {
          bucket = this.resolveDateBucketForField(pred.Field);
          dateOnly = Boolean(bucket) && this.isDateOnlyField(pred.Field);
          prepared = true;
        }
        return this.recordMatchesPredicate(record, pred, blankLabel, bucket, dateOnly);
      };
    });
    return this._records.filter(record => matches.every(match => match(record)));
  }

  private recordMatchesPredicate(
    rec: Record<string, unknown>,
    pred: DrilldownTabPredicate,
    blankLabel: string,
    bucket: ChartDateBucket | undefined,
    dateOnly: boolean
  ): boolean {
    const raw = rec[pred.Field] as ViewingFieldValue;
    let formatted: string;
    if (bucket) {
      formatted = FormatDateBucket(raw, bucket, dateOnly, blankLabel);
    } else if (raw instanceof Date) {
      formatted = raw.toISOString();
    } else {
      formatted = raw == null || String(raw).trim() === '' ? blankLabel : String(raw).trim();
    }

    if (Array.isArray(pred.ExcludeValues) && pred.ExcludeValues.length > 0) {
      return !pred.ExcludeValues.some((excluded) => excluded.trim() === formatted);
    }
    if (pred.IsBlank || pred.Value == null) {
      return formatted === blankLabel;
    }
    return formatted === String(pred.Value).trim();
  }

  private resolveDateBucketForField(fieldName: string): ChartDateBucket | undefined {
    const buckets = this._config.dateBuckets;
    if (!buckets) return undefined;
    const target = fieldName.trim().toLowerCase();
    for (const [key, value] of Object.entries(buckets)) {
      if (value && key.trim().toLowerCase() === target) {
        return value;
      }
    }
    return undefined;
  }

  private isDateOnlyField(fieldName: string): boolean {
    const field = this._entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase());
    return Boolean(field && IsDateOnlySQLType(field.Type));
  }

  private buildSqlClauseForPredicate(pred: DrilldownTabPredicate): string {
    const safeField = pred.Field.trim().replace(/\]/g, ']]');
    const bucket = this.resolveDateBucketForField(pred.Field);
    const dateOnly = this.isDateOnlyField(pred.Field);

    if (pred.IsBlank || pred.Value == null) {
      return bucket
        ? BuildDateBucketSqlPredicate(pred.Field, '(Blank)', bucket, { DateOnly: dateOnly })
        : `[${safeField}] IS NULL`;
    }
    if (bucket) {
      return BuildDateBucketSqlPredicate(pred.Field, pred.Value, bucket, { DateOnly: dateOnly });
    }
    return `[${safeField}] = '${String(pred.Value).replace(/'/g, "''")}'`;
  }

  private buildDateRangesForTab(tab: PersistedDrilldownTab): PivotDrilldownDateRange[] {
    const ranges: PivotDrilldownDateRange[] = [];
    for (const pred of tab.filterPredicates) {
      if (pred.IsBlank || pred.Value == null) continue;
      const bucket = this.resolveDateBucketForField(pred.Field);
      if (!bucket) continue;
      const range = BuildDateBucketRange(pred.Value, bucket, { DateOnly: this.isDateOnlyField(pred.Field) });
      if (range) {
        ranges.push({ Field: pred.Field, Bucket: bucket, ...range });
      }
    }
    return ranges;
  }

  private refreshSmartDefaults(): void {
    if (!this._entity) {
      this._smartRowField = null;
      this._smartColField = null;
      return;
    }
    const defaults = ResolveSmartViewDefaults(this._entity, this.currentUser);
    this._smartRowField = defaults.PivotRowField;
    this._smartColField = defaults.PivotColumnField;
  }

  private persistDefaultDrilldownState(): void {
    if (this.SavedViewID || !this._entity?.ID) return;
    try {
      const key = `${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      const payload: PersistedDrilldownState = {
        drilldownTabs: this.drilldownTabs,
        activeDrilldownTabId: this.ActiveDrilldownTabId,
        drilldownSplitSize: this.DrilldownSplitSize,
      };
      const serialized = JSON.stringify(payload);
      if (typeof UserInfoEngine.Instance.SetSetting === 'function') {
        void UserInfoEngine.Instance.SetSetting(key, serialized);
      } else {
        UserInfoEngine.Instance.SetSettingDebounced(key, serialized);
      }
    } catch {
      // Safe fallback in unit tests
    }
  }

  private restorePersistedDrilldown(): void {
    if (this.hasExplicitDrilldownConfig || Array.isArray(this._config.drilldownTabs) || this._config.drilldown) {
      this.applyDrilldownFromConfig(this._config);
      return;
    }
    if (this.SavedViewID || !this._entity?.ID) return;
    try {
      const raw = UserInfoEngine.Instance.GetSetting(`${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (!raw || raw.trim().length === 0) return;
      const parsed = SafeJSONParse<PersistedDrilldownState & PivotDrilldownSelection>(raw, false);
      if (!parsed) return;
      if (Array.isArray(parsed.drilldownTabs) || parsed.drilldownSplitSize != null) {
        if (parsed.drilldownSplitSize != null) {
          this.DrilldownSplitSize = ClampDrilldownSplitSize(parsed.drilldownSplitSize);
        }
        this.drilldownTabs = NormalizePersistedDrilldownTabs(parsed.drilldownTabs);
        this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, parsed.activeDrilldownTabId);
        this.rehydrateDrilldownTabs();
        return;
      }
      if ((parsed.RowLabels?.length ?? 0) > 0 || (parsed.ColumnLabels?.length ?? 0) > 0) {
        const migrated = this.buildTabFromSelection(parsed.RowLabels ?? [], parsed.ColumnLabels ?? []);
        if (migrated) {
          this.drilldownTabs = [migrated];
          this.ActiveDrilldownTabId = migrated.id;
          this.rehydrateDrilldownTabs();
        }
      }
    } catch {
      // Safe fallback in unit tests
    }
  }

  private rebuildProjection(): void {
    const rowFields = this.resolveEffectiveRowFields();
    const columnFields = this.resolveEffectiveColumnFields(rowFields);
    const showSubtotals = rowFields.length > 1 && this._config.showSubtotals !== false;
    this.Projection = PivotAggregatorEngine.Build(
      this._records,
      {
        RowFields: rowFields,
        ColumnFields: columnFields,
        Values: PivotViewPropSheetComponent.ToEngineValues(this._config),
        BlankLabel: this._config.blankLabel,
        ShowSubtotals: showSubtotals,
        CollapsedRowKeys: this._config.collapsedRowKeys,
        DateBuckets: this._config.dateBuckets,
        SortDirection: this._config.sortDirection,
      },
      this._entity,
      this.currentUser
    );
    this.Cdr.markForCheck();
  }

  private resolveEffectiveRowFields(): string[] {
    if (Array.isArray(this._config.rowFields)) {
      return [...this._config.rowFields];
    }
    if (this._smartRowField) return [this._smartRowField];
    const firstDim = this.defaultDimensionFields()[0];
    return firstDim ? [firstDim] : [];
  }

  private resolveEffectiveColumnFields(rowFields: string[]): string[] {
    if (Array.isArray(this._config.columnFields)) {
      return [...this._config.columnFields];
    }
    if (this._smartColField && !rowFields.includes(this._smartColField)) {
      return [this._smartColField];
    }
    const secondDim = this.defaultDimensionFields().find((name) => !rowFields.includes(name));
    return secondDim ? [secondDim] : [];
  }

  private defaultDimensionFields(): string[] {
    if (!this._entity) return [];
    return ResolveSmartViewDefaults(this._entity, this.currentUser).RankedCategoricalFields.map((c) => c.Field.Name);
  }

  private maybeRequestLoadAll(): void {
    if (!this._entity) return;
    if (this._requestedLoadAllForEntityId === this._entity.ID) return;
    const hasMoreRows = this._totalRecordCount != null && this._totalRecordCount > this._records.length;
    if (this._records.length === 0 || hasMoreRows) {
      this._requestedLoadAllForEntityId = this._entity.ID;
      this.dataRequest.emit({ loadAll: true });
    }
  }

  private get currentUser(): UserInfo | undefined {
    return this.ProviderToUse?.CurrentUser;
  }
}

/** Tree-shaking guard preserving {@link PivotViewRendererComponent} and {@link PivotViewPropSheetComponent}. */
export function LoadPivotViewRenderer(): void {
  // no-op
}
