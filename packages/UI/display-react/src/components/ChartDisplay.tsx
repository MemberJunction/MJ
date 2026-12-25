/**
 * Pure L1R `<ChartDisplay />` containment wrapper over `@memberjunction/display-core/dom` `MJChartController`.
 */

import { forwardRef, useMemo, useRef } from 'react';
import type { ChartViewConfigSpec } from '@memberjunction/display-core';
import { MJChartController } from '@memberjunction/display-core/dom';
import {
  AfterChartSegmentClickEventArgs,
  BeforeChartSegmentClickEventArgs,
  BeforeSeriesToggleEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link ChartDisplay}. */
export interface ChartDisplayProps extends CommonDisplayWidgetProps {
  Config?: ChartViewConfigSpec;
  OnBeforeSeriesToggle?: (args: BeforeSeriesToggleEventArgs) => void;
  OnBeforeChartSegmentClick?: (args: BeforeChartSegmentClickEventArgs) => void;
  OnAfterChartSegmentClick?: (args: AfterChartSegmentClickEventArgs) => void;
}

const SOURCE = 'ChartDisplay';

/** Thin L1R React ChartDisplay delegating 100% of D3 chart rendering to `MJChartController`. */
export const ChartDisplay = forwardRef<DisplayWidgetHandle, ChartDisplayProps>(function ChartDisplay(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<ChartViewConfigSpec>(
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
    AriaLabel: props.AriaLabel ?? 'Chart display',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) =>
      new MJChartController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Chart display',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: BuildBaseSlots(propsRef, portals),
      }),
    BindEvents: (ctrl) => {
      const onBeforeSeries = (args: { SeriesName: string; NextHidden: boolean; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeSeriesToggleEventArgs(SOURCE, args.SeriesName, args.NextHidden);
        propsRef.current.OnBeforeSeriesToggle?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onBeforePoint = (args: { Category: string; SeriesName: string; Value: number | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeChartSegmentClickEventArgs(SOURCE, args.Category, args.SeriesName, args.Value);
        propsRef.current.OnBeforeChartSegmentClick?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterPoint = (args: { Category: string; SeriesName: string; Value: number | null }) => {
        propsRef.current.OnAfterChartSegmentClick?.(
          new AfterChartSegmentClickEventArgs(SOURCE, args.Category, args.SeriesName, args.Value),
        );
      };

      ctrl.On('BeforeSeriesToggle', onBeforeSeries);
      ctrl.On('BeforeChartPointSelect', onBeforePoint);
      ctrl.On('AfterChartPointSelect', onAfterPoint);

      return () => {
        ctrl.Off('BeforeSeriesToggle', onBeforeSeries);
        ctrl.Off('BeforeChartPointSelect', onBeforePoint);
        ctrl.Off('AfterChartPointSelect', onAfterPoint);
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
