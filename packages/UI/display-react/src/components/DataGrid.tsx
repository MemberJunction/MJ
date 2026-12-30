/**
 * Pure L1R `<DataGrid />` containment wrapper over `@memberjunction/display-core/dom` `MJGridController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import {
  GridFormattingEngine,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridCellFormatEvaluation,
  type GridViewConfigSpec,
  type IDataFieldSchema,
  type SortState,
} from '@memberjunction/display-core';
import {
  MJGridController,
  type GridSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterCellEditEventArgs,
  AfterRowActivateEventArgs,
  AfterRowExpandEventArgs,
  AfterRowSelectEventArgs,
  AfterSortChangeEventArgs,
  BeforeCellEditEventArgs,
  BeforeQuickAddEventArgs,
  BeforeRowActivateEventArgs,
  BeforeRowExpandEventArgs,
  BeforeRowSelectEventArgs,
  BeforeSortChangeEventArgs,
  PageChangeEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Context provided to the {@link DataGridProps.RenderDetailRow} master-detail slot. */
export interface GridDetailRowContext {
  RowKey: string;
  Record: DisplayRecord;
  RowIndex: number;
  Collapse: () => void;
}

/** Context provided to the {@link DataGridProps.RenderCell} custom cell renderer slot. */
export interface GridCellRenderContext {
  RowKey: string;
  Record: DisplayRecord;
  Field: IDataFieldSchema;
  Value: DisplayFieldValue;
  FormattedValue: string;
  FormatEvaluation: GridCellFormatEvaluation;
}

/** Strict-PascalCase props for {@link DataGrid}. */
export interface DataGridProps extends CommonDisplayWidgetProps {
  Config?: GridViewConfigSpec;
  RowExpandable?: boolean | ((record: DisplayRecord, rowKey: string) => boolean);
  /** Zero-based nesting depth for recursive master-detail grids (0 = root grid). */
  Depth?: number;
  /** Optional user-preferred expanded detail row height in pixels (null = auto-fit). */
  DetailRowHeightPx?: number | null;
  /** Invoked when the user resizes a detail row via the bottom splitter or double-clicks to reset (null). */
  OnDetailHeightChanged?: (heightPx: number | null) => void;
  /** Enables multi-row selection mode (defaults to true at Depth 0, false on nested sub-grids). Checkboxes stay hidden at rest until active. */
  AllowMultiSelect?: boolean;
  /** Controls whether multi-row checkbox selection mode is currently active. */
  MultiSelectActive?: boolean;
  /** Invoked when the user toggles multi-row selection mode from the grid toolbar. */
  OnMultiSelectActiveChanged?: (active: boolean) => void;
  RenderDetailRow?: (context: GridDetailRowContext) => ReactNode;
  RenderCell?: (context: GridCellRenderContext) => ReactNode;
  RenderToolbarActions?: () => ReactNode;
  Sort?: readonly SortState[];
  /** Controlled 1-based current page index. Enables the pagination bar when provided. */
  Page?: number;
  /** Controlled rows per page (falls back to `Config.pageSize` or 25). */
  PageSize?: number;
  /** Total matching row count across all pages (e.g. SQL `TotalRowCount`). */
  TotalRowCount?: number;
  /** When true, `Data` already contains only the active page's rows (disables client-side slicing). */
  ExternalPagination?: boolean;
  /** When true, `Data` is already sorted externally (e.g. SQL `ORDER BY`); header clicks emit `OnSortChange` without local re-sorting. */
  ExternalSort?: boolean;
  /** Invoked when the user navigates pages or changes page size. */
  OnPageChange?: (args: PageChangeEventArgs) => void;
  /** Invoked after a column sort change is applied by user interaction. */
  OnSortChange?: (args: AfterSortChangeEventArgs) => void;
  OnBeforeRowSelect?: (args: BeforeRowSelectEventArgs) => void;
  OnAfterRowSelect?: (args: AfterRowSelectEventArgs) => void;
  OnBeforeRowActivate?: (args: BeforeRowActivateEventArgs) => void;
  OnAfterRowActivate?: (args: AfterRowActivateEventArgs) => void;
  OnBeforeRowExpand?: (args: BeforeRowExpandEventArgs) => void;
  OnAfterRowExpand?: (args: AfterRowExpandEventArgs) => void;
  OnBeforeCellEdit?: (args: BeforeCellEditEventArgs) => void;
  OnAfterCellEdit?: (args: AfterCellEditEventArgs) => void;
  OnBeforeSortChange?: (args: BeforeSortChangeEventArgs) => void;
  OnBeforeQuickAdd?: (args: BeforeQuickAddEventArgs) => void;
}

const SOURCE = 'DataGrid';

/** Thin L1R React DataGrid delegating 100% of rendering & interaction to `MJGridController`. */
export const DataGrid = forwardRef<DisplayWidgetHandle, DataGridProps>(function DataGrid(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const rowExpandable = Boolean(props.RowExpandable || props.RenderDetailRow);
  const primarySort = props.Sort?.[0];

  const effectiveConfig = useMemo<GridViewConfigSpec>(
    () => ({
      ...(props.Config ?? {}),
      ...(props.ReadOnly ? { enableInlineEdit: false, enableQuickAddRow: false } : {}),
    }),
    [props.Config, props.ReadOnly],
  );

  const recreateKey = [
    Boolean(props.RenderEmpty),
    Boolean(props.RenderTooltip),
    Boolean(props.RenderDetailRow),
    Boolean(props.RenderCell),
    Boolean(props.RenderToolbarActions),
  ].join('|');

  const syncKey = [
    rowExpandable,
    props.Depth ?? 0,
    props.DetailRowHeightPx ?? '',
    props.AllowMultiSelect ?? '',
    props.MultiSelectActive ?? '',
    props.Sort !== undefined ? `${primarySort?.field ?? ''}:${primarySort?.direction ?? ''}` : 'uncontrolled',
    props.Page ?? '',
    props.PageSize ?? '',
    props.TotalRowCount ?? '',
    Boolean(props.ExternalPagination),
    Boolean(props.ExternalSort),
    Boolean(props.OnPageChange),
  ].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    SyncKey: syncKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Data grid',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) => {
      const slots: Partial<GridSlotHooks> = {
        ...BuildBaseSlots(propsRef, portals),
      };

      if (propsRef.current.RenderDetailRow) {
        slots.RenderDetailRow = (container, record, rowKey) => {
          const renderFn = propsRef.current.RenderDetailRow;
          if (!renderFn) return;
          const kf = ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema);
          const idx = propsRef.current.Data.findIndex(
            (r, i) => String(r[kf] ?? r['ID'] ?? i).toLowerCase() === rowKey.toLowerCase(),
          );
          portals.RegisterPortal(
            container,
            renderFn({
              RowKey: rowKey,
              Record: record,
              RowIndex: idx >= 0 ? idx : 0,
              Collapse: () => ctrl.CollapseRow(rowKey),
            }),
          );
        };
      }

      if (propsRef.current.RenderCell) {
        slots.RenderCell = (container, value, field, record) => {
          const renderFn = propsRef.current.RenderCell;
          if (!renderFn) return;
          const kf = ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema);
          const rowKey = String(record[kf] ?? record['ID'] ?? '');
          const rules = propsRef.current.Config?.conditionalFormatRules ?? [];
          const formatEval = GridFormattingEngine.EvaluateCell(field.Name, value, rules);
          const formatted = value === null || value === undefined ? '' : String(value);
          portals.RegisterPortal(
            container,
            renderFn({
              RowKey: rowKey,
              Record: record,
              Field: field,
              Value: value,
              FormattedValue: formatted,
              FormatEvaluation: formatEval,
            }),
          );
        };
      }

      if (propsRef.current.RenderToolbarActions) {
        slots.RenderToolbarRight = (container) => {
          const renderFn = propsRef.current.RenderToolbarActions;
          if (renderFn) portals.RegisterPortal(container, renderFn());
        };
      }

      const ctrl = new MJGridController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Data grid',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        RowExpandable: rowExpandable,
        Depth: propsRef.current.Depth ?? 0,
        DetailRowHeightPx: propsRef.current.DetailRowHeightPx ?? null,
        OnDetailHeightChanged: (heightPx) => propsRef.current.OnDetailHeightChanged?.(heightPx),
        AllowMultiSelect: propsRef.current.AllowMultiSelect,
        MultiSelectActive: propsRef.current.MultiSelectActive,
        OnMultiSelectActiveChanged: (active) => propsRef.current.OnMultiSelectActiveChanged?.(active),
        SortField: primarySort?.field ?? null,
        SortDirection: primarySort?.direction ?? null,
        Page: propsRef.current.Page,
        PageSize: propsRef.current.PageSize,
        TotalRowCount: propsRef.current.TotalRowCount,
        ExternalPagination: propsRef.current.ExternalPagination,
        ExternalSort: propsRef.current.ExternalSort,
        HasPageChangeHandler: Boolean(propsRef.current.OnPageChange),
        OnPageChange: (page, pageSize) => {
          propsRef.current.OnPageChange?.(new PageChangeEventArgs(SOURCE, page, pageSize));
        },
        Slots: slots,
      });
      return ctrl;
    },
    SyncController: (ctrl) => {
      if (ctrl.RowExpandable !== rowExpandable) {
        ctrl.RowExpandable = rowExpandable;
      }
      const nextDepth = props.Depth ?? 0;
      if (ctrl.Depth !== nextDepth) {
        ctrl.Depth = nextDepth;
      }
      if (props.DetailRowHeightPx !== undefined && ctrl.DetailRowHeightPx !== (props.DetailRowHeightPx ?? null)) {
        ctrl.SetDetailRowHeight(props.DetailRowHeightPx ?? null, false);
      }
      if (props.AllowMultiSelect !== undefined && ctrl.AllowMultiSelect !== props.AllowMultiSelect) {
        ctrl.AllowMultiSelect = props.AllowMultiSelect;
      }
      if (props.MultiSelectActive !== undefined && ctrl.MultiSelectActive !== props.MultiSelectActive) {
        ctrl.SetMultiSelectActive(props.MultiSelectActive, false);
      }
      if (props.Sort !== undefined) {
        const nextSortField = primarySort?.field ?? null;
        const nextSortDir = primarySort?.direction ?? null;
        if (ctrl.SortField !== nextSortField || ctrl.SortDirection !== nextSortDir) {
          ctrl.SyncSortState(nextSortField, nextSortDir);
        }
      }
      ctrl.SyncPaginationState({
        Page: props.Page,
        PageSize: props.PageSize,
        TotalRowCount: props.TotalRowCount,
        ExternalPagination: props.ExternalPagination,
        ExternalSort: props.ExternalSort,
        HasPageChangeHandler: Boolean(props.OnPageChange),
      });
    },
    BindEvents: (ctrl) => {
      const kf = () => ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema);
      const findRec = (key: string, rec: DisplayRecord | null): DisplayRecord =>
        rec ?? FindRecordByKeyInDataset(propsRef.current.Data, key, kf());

      const onBeforeRowSelect = (args: { RowKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const nextSelected = !ctrl.SelectedKeys.some((k) => k.toLowerCase() === args.RowKey.toLowerCase());
        const ev = new BeforeRowSelectEventArgs(SOURCE, args.RowKey, findRec(args.RowKey, args.Record), nextSelected);
        propsRef.current.OnBeforeRowSelect?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterRowSelect = (args: { RowKey: string; SelectedKeys: readonly string[] }) => {
        const isSelected = args.SelectedKeys.some((k) => k.toLowerCase() === args.RowKey.toLowerCase());
        propsRef.current.OnAfterRowSelect?.(
          new AfterRowSelectEventArgs(SOURCE, args.RowKey, findRec(args.RowKey, null), isSelected),
        );
      };

      const onBeforeActivate = (args: { ItemKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeRowActivateEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record));
        propsRef.current.OnBeforeRowActivate?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterActivate = (args: { ItemKey: string; Record: DisplayRecord | null }) => {
        propsRef.current.OnAfterRowActivate?.(
          new AfterRowActivateEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record)),
        );
      };

      const onBeforeExpand = (args: { RowKey: string; Expanding: boolean; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const rec = findRec(args.RowKey, args.Record);
        const predicate = propsRef.current.RowExpandable;
        if (typeof predicate === 'function' && args.Expanding && !predicate(rec, args.RowKey)) {
          args.Cancel = true;
          return;
        }
        const ev = new BeforeRowExpandEventArgs(SOURCE, args.RowKey, rec, args.Expanding);
        propsRef.current.OnBeforeRowExpand?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterExpand = (args: { RowKey: string; Expanded: boolean }) => {
        propsRef.current.OnAfterRowExpand?.(
          new AfterRowExpandEventArgs(SOURCE, args.RowKey, findRec(args.RowKey, null), args.Expanded),
        );
      };

      const onBeforeEdit = (args: { RowKey: string; Field: string; PreviousValue: DisplayFieldValue; NextValue: DisplayFieldValue; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeCellEditEventArgs(
          SOURCE,
          args.RowKey,
          args.Field,
          args.PreviousValue,
          args.NextValue,
          findRec(args.RowKey, null),
        );
        propsRef.current.OnBeforeCellEdit?.(ev);
        args.NextValue = ev.NewValue;
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterEdit = (args: { RowKey: string; Field: string; PreviousValue: DisplayFieldValue; NextValue: DisplayFieldValue }) => {
        propsRef.current.OnAfterCellEdit?.(
          new AfterCellEditEventArgs(SOURCE, args.RowKey, args.Field, args.PreviousValue, args.NextValue),
        );
      };

      const onBeforeSort = (args: { Field: string; Direction: 'asc' | 'desc' | null; Cancel: boolean; CancelReason?: string }) => {
        const nextSort: SortState[] = args.Direction ? [{ field: args.Field, direction: args.Direction }] : [];
        const ev = new BeforeSortChangeEventArgs(SOURCE, args.Field, nextSort);
        propsRef.current.OnBeforeSortChange?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterSort = (args: { Field: string; Direction: 'asc' | 'desc' | null }) => {
        const field = args.Direction && args.Field ? args.Field : null;
        const direction = field ? args.Direction : null;
        const sort: SortState[] = field && direction ? [{ field, direction }] : [];
        propsRef.current.OnSortChange?.(new AfterSortChangeEventArgs(SOURCE, field, direction, sort));
      };

      ctrl.On('BeforeRowSelect', onBeforeRowSelect);
      ctrl.On('AfterRowSelect', onAfterRowSelect);
      ctrl.On('BeforeItemActivate', onBeforeActivate);
      ctrl.On('AfterItemActivate', onAfterActivate);
      ctrl.On('BeforeRowExpand', onBeforeExpand);
      ctrl.On('AfterRowExpand', onAfterExpand);
      ctrl.On('BeforeCellEdit', onBeforeEdit);
      ctrl.On('AfterCellEdit', onAfterEdit);
      ctrl.On('BeforeSortChange', onBeforeSort);
      ctrl.On('AfterSortChange', onAfterSort);

      return () => {
        ctrl.Off('BeforeRowSelect', onBeforeRowSelect);
        ctrl.Off('AfterRowSelect', onAfterRowSelect);
        ctrl.Off('BeforeItemActivate', onBeforeActivate);
        ctrl.Off('AfterItemActivate', onAfterActivate);
        ctrl.Off('BeforeRowExpand', onBeforeExpand);
        ctrl.Off('AfterRowExpand', onAfterExpand);
        ctrl.Off('BeforeCellEdit', onBeforeEdit);
        ctrl.Off('AfterCellEdit', onAfterEdit);
        ctrl.Off('BeforeSortChange', onBeforeSort);
        ctrl.Off('AfterSortChange', onAfterSort);
      };
    },
  });

  return (
    <L1HostContainer
      HostRef={HostRef}
      Portals={Portals}
      Id={props.Id}
      TestId={props.TestId}
      ClassName={props.ClassName}
      Style={props.Style}
    />
  );
});
