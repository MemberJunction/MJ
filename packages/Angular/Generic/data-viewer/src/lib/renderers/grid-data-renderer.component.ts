import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import type {
  GridConditionalFormatRule,
  GridViewConfigSpec,
  SortState,
} from '@memberjunction/display-core';
import {
  MJDataGridComponent,
  type AfterDataGridCellEditEventArgs,
  type AfterDataGridRowCollapseEventArgs,
  type AfterDataGridRowDoubleClickEventArgs,
  type AfterDataGridRowExpandEventArgs,
  type AfterDataGridRowSelectEventArgs,
  type AfterDataGridSortChangeEventArgs,
  type BeforeDataGridCellEditEventArgs,
  type BeforeDataGridRowClickEventArgs,
  type BeforeDataGridRowCollapseEventArgs,
  type BeforeDataGridRowDoubleClickEventArgs,
  type BeforeDataGridRowExpandEventArgs,
  type BeforeDataGridRowSelectEventArgs,
  type DataGridColumnDef,
} from '@memberjunction/ng-data-grid';
import {
  DataViewerCellEditEventArgs,
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
  DataViewerRowExpandEventArgs,
} from '../contracts/data-viewer.events';
import {
  FilterVisibleSchemaFields,
  MergeConditionalFormatRules,
  ResolveRelatedRecordTarget,
} from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/**
 * L2A Grid renderer (`GridViewType`) powered strictly by pure L1A `<mj-data-grid>`
 * (MIT `ag-grid-community` — ZERO AG Grid Enterprise).
 * Enforces FLS column filtering/edit veto and forwards FK/polymorphic FK navigation
 * and synchronous `MJCancellableEventArgs` (`Before*`/`After*`).
 */
@Component({
  standalone: true,
  selector: 'mj-grid-data-renderer',
  imports: [MJDataGridComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-data-grid
      [Rows]="SafeRows"
      [Columns]="ColumnDefs"
      [Schema]="EffectiveSchema"
      [RowKeyField]="RowKeyField"
      [Density]="Config.density ?? 'comfortable'"
      [RowHeight]="Config.rowHeight ?? null"
      [ShowToolbar]="Config.showToolbar ?? false"
      [ShowFooterTotals]="Config.showTotalsFooter ?? false"
      [ColumnSummaries]="Config.columnSummaries ?? {}"
      [ConditionalFormatRules]="MergedFormatRules"
      [SearchText]="UniversalSettings?.searchText ?? ''"
      [SortState]="UniversalSort"
      [RowExpandable]="Config.masterDetail?.enabled ?? false"
      [ReadOnly]="ReadOnly"
      [Editable]="(Config.enableInlineEdit ?? false) && !ReadOnly"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      [SelectionMode]="SelectionMode"
      (BeforeRowSelect)="OnBeforeRowSelect($event)"
      (AfterRowSelect)="OnAfterRowSelect($event)"
      (BeforeRowClick)="OnBeforeRowClick($event)"
      (BeforeRowDoubleClick)="OnBeforeRowDoubleClick($event)"
      (AfterRowDoubleClick)="OnAfterRowDoubleClick($event)"
      (BeforeRowExpand)="OnBeforeRowExpand($event)"
      (AfterRowExpand)="OnAfterRowExpand($event)"
      (BeforeRowCollapse)="OnBeforeRowCollapse($event)"
      (AfterRowCollapse)="OnAfterRowCollapse($event)"
      (BeforeCellEdit)="OnBeforeCellEdit($event)"
      (AfterCellEdit)="OnAfterCellEdit($event)"
      (AfterSortChange)="OnAfterSortChange($event)"
      (SelectionChanged)="SelectionChange.emit($event)">
    </mj-data-grid>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 240px; }`],
})
export class GridDataRendererComponent extends BaseDataRendererComponent<GridViewConfigSpec> {
  public readonly ViewTypeName = 'Grid' as const;

  @ViewChild(MJDataGridComponent) public GridWidget?: MJDataGridComponent;

  public ColumnDefs: DataGridColumnDef[] = [];
  public MergedFormatRules: GridConditionalFormatRule[] = [];
  public UniversalSort: SortState[] = [];
  public SelectionMode: 'none' | 'single' | 'multiple' = 'single';

  protected override OnRendererInputsChanged(): void {
    this.ColumnDefs = this.buildColumnDefs();
    this.MergedFormatRules = MergeConditionalFormatRules(
      this.UniversalSettings?.conditionalFormatRules,
      this.Config.conditionalFormatRules,
    );
    const nextSort = this.UniversalSettings?.sort ?? [];
    if (!this.areSortStatesEqual(this.UniversalSort, nextSort)) {
      this.UniversalSort = [...nextSort];
    }
  }

  private buildColumnDefs(): DataGridColumnDef[] {
    const schema = this.EffectiveSchema;
    if (!schema) {
      return [];
    }
    const pinnedLeft = new Set((this.Config.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const pinnedRight = new Set((this.Config.pinnedRightFields ?? []).map((f) => f.toLowerCase()));
    return FilterVisibleSchemaFields(schema)
      .filter((f) => f.Capabilities?.DefaultVisible !== false)
      .map((field) => ({
        Field: field.Name,
        HeaderName: field.DisplayName,
        Width: field.Capabilities?.DefaultColumnWidth,
        Pinned: pinnedLeft.has(field.Name.toLowerCase())
          ? 'left'
          : pinnedRight.has(field.Name.toLowerCase())
            ? 'right'
            : null,
        Editable: this.CanMutateField(field.Name),
        Sortable: field.Capabilities?.Sortable !== false,
      }));
  }

  public OnBeforeRowSelect(args: BeforeDataGridRowSelectEventArgs): void {
    const fwd = new DataViewerRowEventArgs(this, args.Row, args.RowKey, args.RowIndex, args.IsAdditive);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterRowSelect(args: AfterDataGridRowSelectEventArgs): void {
    this.AfterRowSelect.emit(
      new DataViewerRowEventArgs(this, args.Row, args.RowKey, args.RowIndex, false, args.SelectedRowKeys),
    );
  }

  public OnBeforeRowClick(args: BeforeDataGridRowClickEventArgs): void {
    if (!args.Field) {
      return;
    }
    const target = ResolveRelatedRecordTarget(args.Row, args.Field, this.Schema, this.Provider);
    if (!target) {
      return;
    }
    const rel = new DataViewerRelatedRecordEventArgs(
      this,
      target.TargetEntityName,
      target.RecordKey,
      target.FieldName,
      target.IsPolymorphic,
    );
    this.BeforeRelatedRecordOpen.emit(rel);
    if (rel.Cancel) {
      args.Cancel = true;
      args.CancelReason = rel.CancelReason;
      return;
    }
    this.AfterRelatedRecordOpen.emit(rel);
  }

  public OnBeforeRowDoubleClick(args: BeforeDataGridRowDoubleClickEventArgs): void {
    const fwd = new DataViewerRowEventArgs(this, args.Row, args.RowKey, args.RowIndex);
    this.BeforeRowOpen.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterRowDoubleClick(args: AfterDataGridRowDoubleClickEventArgs): void {
    this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, args.Row, args.RowKey, args.RowIndex));
  }

  public OnBeforeRowExpand(args: BeforeDataGridRowExpandEventArgs): void {
    const fwd = new DataViewerRowExpandEventArgs(this, args.Row, args.RowKey, true);
    this.BeforeRowExpand.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterRowExpand(args: AfterDataGridRowExpandEventArgs): void {
    this.AfterRowExpand.emit(new DataViewerRowExpandEventArgs(this, args.Row, args.RowKey, true));
  }

  public OnBeforeRowCollapse(args: BeforeDataGridRowCollapseEventArgs): void {
    const fwd = new DataViewerRowExpandEventArgs(this, args.Row, args.RowKey, false);
    this.BeforeRowCollapse.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterRowCollapse(args: AfterDataGridRowCollapseEventArgs): void {
    this.AfterRowCollapse.emit(new DataViewerRowExpandEventArgs(this, args.Row, args.RowKey, false));
  }

  public OnBeforeCellEdit(args: BeforeDataGridCellEditEventArgs): void {
    if (!this.CanMutateField(args.Field)) {
      args.Cancel = true;
      args.CancelReason = `Field '${args.Field}' is read-only or restricted by field-level security.`;
      return;
    }
    const fwd = new DataViewerCellEditEventArgs(
      this,
      args.Row,
      args.RowKey,
      args.Field,
      args.OldValue,
      args.NewValue,
    );
    this.BeforeCellEdit.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    } else if (fwd.ModifiedValue !== undefined) {
      args.ModifiedValue = fwd.ModifiedValue;
    }
  }

  public OnAfterCellEdit(args: AfterDataGridCellEditEventArgs): void {
    this.AfterCellEdit.emit(
      new DataViewerCellEditEventArgs(this, args.Row, args.RowKey, args.Field, args.OldValue, args.NewValue),
    );
  }

  public OnAfterSortChange(args: AfterDataGridSortChangeEventArgs): void {
    if (this.areSortStatesEqual(this.UniversalSort, args.SortState)) {
      return;
    }
    this.UniversalSort = [...args.SortState];
    this.DataRequest.emit({ Sort: args.SortState });
  }

  private areSortStatesEqual(a: readonly SortState[], b: readonly SortState[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i]?.field !== b[i]?.field || a[i]?.direction !== b[i]?.direction) return false;
    }
    return true;
  }

  public override Refresh(): void {
    super.Refresh();
    this.GridWidget?.Refresh();
  }
}
