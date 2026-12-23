/**
 * Pure L1R `<PivotTable />` containment wrapper over `@memberjunction/display-core/dom` `MJPivotController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type { PivotViewConfigSpec } from '@memberjunction/display-core';
import { MJPivotController } from '@memberjunction/display-core/dom';
import {
  AfterPivotCellClickEventArgs,
  BeforePivotCellClickEventArgs,
  BeforePivotRowToggleEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link PivotTable}. */
export interface PivotTableProps extends CommonDisplayWidgetProps {
  Config?: PivotViewConfigSpec;
  RenderCell?: (context: { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null; Formatted: string }) => ReactNode;
  OnBeforePivotRowToggle?: (args: BeforePivotRowToggleEventArgs) => void;
  OnBeforePivotCellClick?: (args: BeforePivotCellClickEventArgs) => void;
  OnAfterPivotCellClick?: (args: AfterPivotCellClickEventArgs) => void;
}

const SOURCE = 'PivotTable';

/** Thin L1R React PivotTable delegating 100% of rendering & interaction to `MJPivotController`. */
export const PivotTable = forwardRef<DisplayWidgetHandle, PivotTableProps>(function PivotTable(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<PivotViewConfigSpec>(
    () => ({ ...(props.Config ?? {}) }),
    [props.Config],
  );

  const recreateKey = [Boolean(props.RenderEmpty), Boolean(props.RenderTooltip)].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Pivot table',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) =>
      new MJPivotController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Pivot table',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: BuildBaseSlots(propsRef, portals),
      }),
    BindEvents: (ctrl) => {
      const resolveMetricLabel = (metricIndex: number): string => {
        const spec = propsRef.current.Config?.values?.[metricIndex];
        return spec?.label ?? spec?.field ?? `Metric ${metricIndex + 1}`;
      };

      const onBeforeToggle = (args: { RowKey: string; Collapsing: boolean; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforePivotRowToggleEventArgs(SOURCE, args.RowKey, args.Collapsing);
        propsRef.current.OnBeforePivotRowToggle?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onBeforeCell = (args: { RowKey: string; ColumnKey: string; MetricIndex: number; Value: number | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforePivotCellClickEventArgs(
          SOURCE,
          args.RowKey,
          args.ColumnKey,
          resolveMetricLabel(args.MetricIndex),
          args.Value,
        );
        propsRef.current.OnBeforePivotCellClick?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterCell = (args: { RowKey: string; ColumnKey: string; MetricIndex: number; Value: number | null }) => {
        propsRef.current.OnAfterPivotCellClick?.(
          new AfterPivotCellClickEventArgs(
            SOURCE,
            args.RowKey,
            args.ColumnKey,
            resolveMetricLabel(args.MetricIndex),
            args.Value,
          ),
        );
      };

      ctrl.On('BeforePivotRowToggle', onBeforeToggle);
      ctrl.On('BeforePivotCellSelect', onBeforeCell);
      ctrl.On('AfterPivotCellSelect', onAfterCell);

      return () => {
        ctrl.Off('BeforePivotRowToggle', onBeforeToggle);
        ctrl.Off('BeforePivotCellSelect', onBeforeCell);
        ctrl.Off('AfterPivotCellSelect', onAfterCell);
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
