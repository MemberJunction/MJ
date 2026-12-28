import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, ViewChild } from '@angular/core';
import {
  ColumnLayoutEngine,
  type GridConditionalFormatRule,
  type GridViewConfigSpec,
  type IFieldDisplayOverride,
  type SortState,
} from '@memberjunction/display-core';
import {
  MJDataGridComponent,
  type AfterDataGridCellEditEventArgs,
  type AfterDataGridRowCollapseEventArgs,
  type AfterDataGridRowDoubleClickEventArgs,
  type AfterDataGridRowExpandEventArgs,
  type AfterDataGridRowSelectEventArgs,
  type AfterDataGridColumnMoveEventArgs,
  type AfterDataGridColumnResizeEventArgs,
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
import {
  GridRowDetailComposerComponent,
  type DetailOpenRecordEvent,
} from './grid-row-detail-composer.component';

/**
 * L2A Grid renderer (`GridViewType`) powered strictly by pure L1A `<mj-data-grid>`
 * (MIT `ag-grid-community` — ZERO AG Grid Enterprise).
 * Enforces FLS column filtering/edit veto and forwards FK/polymorphic FK navigation
 * and synchronous `MJCancellableEventArgs` (`Before*`/`After*`).
 */
@Component({
  standalone: true,
  selector: 'mj-grid-data-renderer',
  imports: [MJDataGridComponent, GridRowDetailComposerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #rowDetailSlot let-record let-rowKey="RowKey">
      <mj-grid-row-detail-composer
        [Provider]="Provider"
        [Record]="record"
        [RowKey]="rowKey"
        [Schema]="Schema"
        [MasterDetail]="Config.masterDetail ?? null"
        [NestingDepth]="NestingDepth"
        [AncestorKeys]="AncestorKeys"
        [ParentQueryParameters]="ParentQueryParameters"
        [AllowDrilldownNavigation]="AllowDrilldownNavigation"
        [ReadOnly]="ReadOnly"
        (OpenRecordRequested)="OnDetailOpenRecord($event)"
        (RelatedRecordOpenRequested)="OnDetailRelatedRecordOpen($event)"
        (DrilldownNavigateRequested)="DrilldownNavigateRequested.emit($event)">
      </mj-grid-row-detail-composer>
    </ng-template>
    <mj-data-grid
      [Rows]="SafeRows"
      [Columns]="ColumnDefs"
      [Schema]="EffectiveSchema"
      [RowKeyField]="RowKeyField"
      [Density]="Config.density ?? 'comfortable'"
      [RowHeight]="Config.rowHeight ?? null"
      [ShowToolbar]="Config.showToolbar ?? false"
      [ShowColumnFilters]="Config.showColumnFilters ?? false"
      [ShowFooterTotals]="Config.showTotalsFooter ?? false"
      [ColumnSummaries]="Config.columnSummaries ?? {}"
      [ConditionalFormatRules]="MergedFormatRules"
      [SearchText]="UniversalSettings?.searchText ?? ''"
      [SortState]="UniversalSort"
      [RowExpandable]="Config.masterDetail?.enabled ?? false"
      [MasterDetailConfig]="Config.masterDetail ?? null"
      [NestingDepth]="NestingDepth"
      [DetailRowHeightPx]="DetailRowHeightPx"
      [DetailRowTemplate]="Config.masterDetail?.enabled ? rowDetailSlot : null"
      [ReadOnly]="ReadOnly"
      [Editable]="(Config.enableInlineEdit ?? false) && !ReadOnly"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      [SelectionMode]="SelectionMode"
      [SelectedRowKeys]="SelectedKeys"
      [AllowMultiSelect]="EffectiveAllowMultiSelect"
      [MultiSelectActive]="MultiSelectActive"
      (MultiSelectActiveChanged)="MultiSelectActiveChanged.emit($event)"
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
      (AfterColumnResize)="OnAfterColumnResize($event)"
      (AfterColumnMove)="OnAfterColumnMove($event)"
      (DetailRowHeightChanged)="DetailRowHeightChanged.emit($event)"
      (SelectionChanged)="SelectionChange.emit($event)">
    </mj-data-grid>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 240px; } :host-context(.mj-detail-nested-host) { height: auto; min-height: 0; }`],
})
export class GridDataRendererComponent extends BaseDataRendererComponent<GridViewConfigSpec> {
  public readonly ViewTypeName = 'Grid' as const;

  @ViewChild(MJDataGridComponent) public GridWidget?: MJDataGridComponent;

  /** Optional user-preferred expanded detail row height in pixels (null = auto-fit). */
  @Input() public DetailRowHeightPx: number | null = null;
  /** Emitted when the user resizes an expanded master-detail row via the bottom splitter or resets it (null). */
  @Output() public readonly DetailRowHeightChanged = new EventEmitter<number | null>();
  /** Controls whether multi-row selection is permitted (defaults to true at Depth 0, false on nested sub-grids). */
  @Input() public AllowMultiSelect: boolean | undefined = undefined;
  /** Controls whether multi-row checkbox selection mode is currently active (checkboxes hidden at rest). */
  @Input() public MultiSelectActive: boolean = false;
  /** Emitted when the user toggles multi-row selection mode inside the grid toolbar. */
  @Output() public readonly MultiSelectActiveChanged = new EventEmitter<boolean>();

  public get EffectiveAllowMultiSelect(): boolean {
    if (this.Config.selectionMode === 'none' || this.Config.selectionMode === 'single') return false;
    if (this.AllowMultiSelect !== undefined) return this.AllowMultiSelect;
    if (this.Config.allowMultiSelect !== undefined) return this.Config.allowMultiSelect;
    return this.NestingDepth === 0;
  }

  public ColumnDefs: DataGridColumnDef[] = [];
  public MergedFormatRules: GridConditionalFormatRule[] = [];
  public UniversalSort: SortState[] = [];
  public SelectionMode: 'none' | 'single' | 'multiple' = 'single';

  protected override OnRendererInputsChanged(): void {
    this.SelectionMode = this.resolveSelectionMode();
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

  private resolveSelectionMode(): 'none' | 'single' | 'multiple' {
    const raw = (this.Config as Record<string, unknown>)['selectionMode'];
    if (raw === 'none') return 'none';
    if (raw === 'multi' || raw === 'multiple' || raw === 'checkbox') return 'multiple';
    if (raw === 'single') return 'single';
    return this.EffectiveAllowMultiSelect ? 'multiple' : 'single';
  }

  private buildColumnDefs(): DataGridColumnDef[] {
    const schema = this.EffectiveSchema;
    if (!schema) {
      return [];
    }
    const pinnedLeft = new Set((this.Config.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const pinnedRight = new Set((this.Config.pinnedRightFields ?? []).map((f) => f.toLowerCase()));
    const overrides = this.UniversalSettings?.fieldOverrides ?? [];
    const overrideByLower = new Map<string, IFieldDisplayOverride>();
    for (const ov of overrides) {
      if (ov.fieldName) {
        overrideByLower.set(ov.fieldName.toLowerCase(), ov);
      }
    }
    const hasExplicitOverrides = overrideByLower.size > 0;
    const allSafeFields = FilterVisibleSchemaFields(schema);
    const visibleFields = (
      hasExplicitOverrides
        ? allSafeFields
            .filter((f) => {
              const ov = overrideByLower.get(f.Name.toLowerCase());
              return ov ? ov.hidden !== true : false;
            })
            .sort((a, b) => {
              const ovA = overrideByLower.get(a.Name.toLowerCase());
              const ovB = overrideByLower.get(b.Name.toLowerCase());
              const seqA = ovA?.sequence ?? a.Sequence ?? Number.MAX_SAFE_INTEGER;
              const seqB = ovB?.sequence ?? b.Sequence ?? Number.MAX_SAFE_INTEGER;
              return seqA - seqB;
            })
        : ColumnLayoutEngine.ResolveDefaultVisibleFields(allSafeFields)
    );
    return visibleFields.map((field) => {
      const ov = overrideByLower.get(field.Name.toLowerCase());
      return {
        Field: field.Name,
        HeaderName: ov?.displayName ?? field.DisplayName,
        Width: ov?.width ?? field.Capabilities?.DefaultColumnWidth,
        Pinned: pinnedLeft.has(field.Name.toLowerCase())
          ? 'left'
          : pinnedRight.has(field.Name.toLowerCase())
            ? 'right'
            : null,
        Editable: this.CanMutateField(field.Name),
        Sortable: field.Capabilities?.Sortable !== false,
      };
    });
  }

  public OnAfterColumnResize(args: AfterDataGridColumnResizeEventArgs): void {
    const nextOverrides = this.buildNextFieldOverrides((ov, fieldName) => {
      if (fieldName.toLowerCase() === args.Field.toLowerCase()) {
        return { ...ov, width: Math.round(args.NewWidth) };
      }
      return ov;
    });
    this.FieldOverridesChange.emit(nextOverrides);
  }

  public OnAfterColumnMove(args: AfterDataGridColumnMoveEventArgs): void {
    const orderedFields = this.ColumnDefs.map((c) => c.Field);
    const fromIdx = orderedFields.findIndex((f) => f.toLowerCase() === args.Field.toLowerCase());
    if (fromIdx >= 0) {
      const [moved] = orderedFields.splice(fromIdx, 1);
      const clampedTo = Math.max(0, Math.min(args.ToIndex, orderedFields.length));
      orderedFields.splice(clampedTo, 0, moved!);
    }
    const orderMap = new Map<string, number>();
    orderedFields.forEach((f, idx) => orderMap.set(f.toLowerCase(), idx));
    const nextOverrides = this.buildNextFieldOverrides((ov, fieldName) => {
      const seq = orderMap.get(fieldName.toLowerCase());
      return seq !== undefined ? { ...ov, sequence: seq } : ov;
    });
    this.FieldOverridesChange.emit(nextOverrides);
  }

  private buildNextFieldOverrides(
    transform: (existing: IFieldDisplayOverride, fieldName: string) => IFieldDisplayOverride,
  ): IFieldDisplayOverride[] {
    const byLower = new Map<string, IFieldDisplayOverride>();
    for (const ov of this.UniversalSettings?.fieldOverrides ?? []) {
      if (ov.fieldName) {
        byLower.set(ov.fieldName.toLowerCase(), { ...ov });
      }
    }
    this.ColumnDefs.forEach((col, idx) => {
      const key = col.Field.toLowerCase();
      const base: IFieldDisplayOverride = byLower.get(key) ?? {
        fieldName: col.Field,
        hidden: false,
        sequence: idx,
        ...(col.Width != null ? { width: col.Width } : {}),
      };
      byLower.set(key, transform(base, col.Field));
    });
    return Array.from(byLower.values());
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

  public OnDetailOpenRecord(event: DetailOpenRecordEvent): void {
    const before = new DataViewerRowEventArgs(this, event.Record, event.RowKey, -1);
    this.BeforeRowOpen.emit(before);
    if (!before.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, event.Record, event.RowKey, -1));
    }
  }

  public OnDetailRelatedRecordOpen(event: DataViewerRelatedRecordEventArgs): void {
    this.BeforeRelatedRecordOpen.emit(event);
    if (!event.Cancel) {
      this.AfterRelatedRecordOpen.emit(event);
    }
  }

  public override Refresh(): void {
    super.Refresh();
    this.GridWidget?.Refresh();
  }
}
