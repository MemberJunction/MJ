/**
 * Pure L1R `<CalendarDisplay />` containment wrapper over `@memberjunction/display-core/dom` `MJCalendarController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import {
  FormatIsoDateLocal,
  type CalendarItem,
  type CalendarViewConfigSpec,
  type DisplayRecord,
} from '@memberjunction/display-core';
import { MJCalendarController } from '@memberjunction/display-core/dom';
import {
  AfterCalendarEventMoveEventArgs,
  BeforeCalendarEventClickEventArgs,
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarQuickCreateEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link CalendarDisplay}. */
export interface CalendarDisplayProps extends CommonDisplayWidgetProps {
  Config?: CalendarViewConfigSpec;
  InitialDate?: Date;
  RenderEvent?: (item: CalendarItem, eventKey: string) => ReactNode;
  OnBeforeCalendarEventMove?: (args: BeforeCalendarEventMoveEventArgs) => void;
  OnAfterCalendarEventMove?: (args: AfterCalendarEventMoveEventArgs) => void;
  OnBeforeCalendarQuickCreate?: (args: BeforeCalendarQuickCreateEventArgs) => void;
  OnBeforeCalendarEventClick?: (args: BeforeCalendarEventClickEventArgs) => void;
}

const SOURCE = 'CalendarDisplay';

/** Thin L1R React CalendarDisplay delegating 100% of rendering & interaction to `MJCalendarController`. */
export const CalendarDisplay = forwardRef<DisplayWidgetHandle, CalendarDisplayProps>(
  function CalendarDisplay(props, ref) {
    const propsRef = useRef(props);
    propsRef.current = props;

    const keyField = ResolveKeyField(props.KeyField, props.Schema);
    const effectiveConfig = useMemo<CalendarViewConfigSpec>(
      () => ({
        ...(props.Config ?? {}),
        ...(props.ReadOnly ? { allowDragReschedule: false, enableQuickCreate: false } : {}),
      }),
      [props.Config, props.ReadOnly],
    );

    const anchorKey = props.InitialDate ? props.InitialDate.getTime() : '';
    const recreateKey = [Boolean(props.RenderEmpty), Boolean(props.RenderTooltip), anchorKey].join('|');

    const { HostRef, Portals } = UseL1Controller({
      SourceName: SOURCE,
      RecreateKey: recreateKey,
      Records: props.Data,
      Schema: props.Schema,
      Config: effectiveConfig,
      KeyField: keyField,
      DeniedFields: props.DeniedFields,
      AriaLabel: props.AriaLabel ?? 'Calendar',
      KeyboardNavigation: props.KeyboardNavigation,
      EmptyMessage: props.EmptyLabel,
      SelectedKeys: props.SelectedKeys,
      CommonProps: props,
      Ref: ref,
      CreateController: (portals) =>
        new MJCalendarController({
          Records: propsRef.current.Data,
          Schema: propsRef.current.Schema ?? null,
          Config: effectiveConfig,
          AnchorDate: propsRef.current.InitialDate,
          KeyField: keyField,
          DeniedFields: propsRef.current.DeniedFields,
          AriaLabel: propsRef.current.AriaLabel ?? 'Calendar',
          KeyboardNavigation: propsRef.current.KeyboardNavigation,
          EmptyMessage: propsRef.current.EmptyLabel,
          Slots: BuildBaseSlots(propsRef, portals),
        }),
      BindEvents: (ctrl) => {
        const findRec = (key: string, rec: DisplayRecord | null): DisplayRecord =>
          rec ?? FindRecordByKeyInDataset(propsRef.current.Data, key, ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema));

        const buildPatches = (nextDate: Date): Record<string, string> => {
          const startField = propsRef.current.Config?.startFieldName ?? 'StartDate';
          return { [startField]: FormatIsoDateLocal(nextDate) };
        };

        const onBeforeMove = (args: { EventKey: string; NextStart: Date; Cancel: boolean; CancelReason?: string }) => {
          const ev = new BeforeCalendarEventMoveEventArgs(
            SOURCE,
            args.EventKey,
            findRec(args.EventKey, null),
            args.NextStart,
            buildPatches(args.NextStart),
          );
          propsRef.current.OnBeforeCalendarEventMove?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onAfterMove = (args: { EventKey: string; NextStart: Date }) => {
          propsRef.current.OnAfterCalendarEventMove?.(
            new AfterCalendarEventMoveEventArgs(SOURCE, args.EventKey, args.NextStart, buildPatches(args.NextStart)),
          );
        };

        const onBeforeCreate = (args: { Date: Date; Cancel: boolean; CancelReason?: string }) => {
          const ev = new BeforeCalendarQuickCreateEventArgs(SOURCE, args.Date);
          propsRef.current.OnBeforeCalendarQuickCreate?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onBeforeActivate = (args: { ItemKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
          const ev = new BeforeCalendarEventClickEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record));
          propsRef.current.OnBeforeCalendarEventClick?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        ctrl.On('BeforeEventMove', onBeforeMove);
        ctrl.On('AfterEventMove', onAfterMove);
        ctrl.On('BeforeCalendarCreate', onBeforeCreate);
        ctrl.On('BeforeItemActivate', onBeforeActivate);

        return () => {
          ctrl.Off('BeforeEventMove', onBeforeMove);
          ctrl.Off('AfterEventMove', onAfterMove);
          ctrl.Off('BeforeCalendarCreate', onBeforeCreate);
          ctrl.Off('BeforeItemActivate', onBeforeActivate);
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
  },
);
