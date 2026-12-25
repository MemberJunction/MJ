/**
 * Pure L1R `<GanttChart />` containment wrapper over `@memberjunction/display-core/dom` `MJGanttController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import {
  AddDays,
  CalendarDayDelta,
  type GanttDependencyLink,
  type GanttDependencyType,
  type GanttViewConfigSpec,
  type GanttWbsNode,
} from '@memberjunction/display-core';
import {
  MJGanttController,
  type GanttSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterLinkCreateEventArgs,
  AfterLinkDeleteEventArgs,
  AfterTaskRescheduleEventArgs,
  AfterTaskResizeEventArgs,
  BeforeGanttRowToggleEventArgs,
  BeforeLinkCreateEventArgs,
  BeforeLinkDeleteEventArgs,
  BeforeTaskProgressChangeEventArgs,
  BeforeTaskRescheduleEventArgs,
  BeforeTaskResizeEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link GanttChart}. */
export interface GanttChartProps extends CommonDisplayWidgetProps {
  Config?: GanttViewConfigSpec;
  Links?: readonly GanttDependencyLink[];
  RenderTaskBar?: (node: GanttWbsNode) => ReactNode;
  OnBeforeTaskReschedule?: (args: BeforeTaskRescheduleEventArgs) => void;
  OnAfterTaskReschedule?: (args: AfterTaskRescheduleEventArgs) => void;
  OnBeforeTaskResize?: (args: BeforeTaskResizeEventArgs) => void;
  OnAfterTaskResize?: (args: AfterTaskResizeEventArgs) => void;
  OnBeforeTaskProgressChange?: (args: BeforeTaskProgressChangeEventArgs) => void;
  OnBeforeLinkCreate?: (args: BeforeLinkCreateEventArgs) => void;
  OnAfterLinkCreate?: (args: AfterLinkCreateEventArgs) => void;
  OnBeforeLinkDelete?: (args: BeforeLinkDeleteEventArgs) => void;
  OnAfterLinkDelete?: (args: AfterLinkDeleteEventArgs) => void;
  OnBeforeGanttRowToggle?: (args: BeforeGanttRowToggleEventArgs) => void;
}

const SOURCE = 'GanttChart';

/** Thin L1R React GanttChart delegating 100% of CPM scheduling & rendering to `MJGanttController`. */
export const GanttChart = forwardRef<DisplayWidgetHandle, GanttChartProps>(function GanttChart(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<GanttViewConfigSpec>(
    () => ({
      ...(props.Config ?? {}),
      ...(props.ReadOnly
        ? { allowDragReschedule: false, allowDragResize: false, allowLinkEditing: false }
        : {}),
    }),
    [props.Config, props.ReadOnly],
  );

  const recreateKey = [
    Boolean(props.RenderEmpty),
    Boolean(props.RenderTooltip),
    Boolean(props.RenderTaskBar),
  ].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Gantt chart',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) => {
      const slots: Partial<GanttSlotHooks> = {
        ...BuildBaseSlots(propsRef, portals),
      };

      if (propsRef.current.RenderTaskBar) {
        slots.RenderTaskBar = (container, node) => {
          const fn = propsRef.current.RenderTaskBar;
          if (fn) {
            portals.RegisterPortal(container as unknown as HTMLElement, fn(node));
          }
        };
      }

      return new MJGanttController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        Links: propsRef.current.Links,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Gantt chart',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: slots,
      });
    },
    SyncController: (ctrl) => {
      if (propsRef.current.Links !== undefined) {
        ctrl.Links = propsRef.current.Links;
      }
    },
    BindEvents: (ctrl) => {
      const findNode = (taskId: string): GanttWbsNode | undefined =>
        ctrl.WbsNodes.find((n) => n.ID.toLowerCase() === taskId.toLowerCase());

      const onBeforeReschedule = (args: {
        TaskId: string;
        PreviousStartDate: Date;
        NextStartDate: Date;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const node = findNode(args.TaskId);
        const oldEnd = node?.EndDate ?? args.PreviousStartDate;
        const shift = CalendarDayDelta(args.PreviousStartDate, args.NextStartDate);
        const newEnd = AddDays(oldEnd, shift);
        const ev = new BeforeTaskRescheduleEventArgs(
          SOURCE,
          args.TaskId,
          args.PreviousStartDate,
          oldEnd,
          args.NextStartDate,
          newEnd,
        );
        propsRef.current.OnBeforeTaskReschedule?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterReschedule = (args: {
        TaskId: string;
        NextStartDate: Date;
        CascadedTaskIds: readonly string[];
      }) => {
        const node = findNode(args.TaskId);
        const newEnd = node?.EndDate ?? args.NextStartDate;
        propsRef.current.OnAfterTaskReschedule?.(
          new AfterTaskRescheduleEventArgs(SOURCE, args.TaskId, args.NextStartDate, newEnd, args.CascadedTaskIds),
        );
      };

      const onBeforeResize = (args: {
        TaskId: string;
        PreviousEndDate: Date;
        NextEndDate: Date;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const node = findNode(args.TaskId);
        const start = node?.StartDate ?? args.PreviousEndDate;
        const ev = new BeforeTaskResizeEventArgs(
          SOURCE,
          args.TaskId,
          start,
          args.PreviousEndDate,
          start,
          args.NextEndDate,
        );
        propsRef.current.OnBeforeTaskResize?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterResize = (args: { TaskId: string; NextEndDate: Date }) => {
        const node = findNode(args.TaskId);
        const start = node?.StartDate ?? args.NextEndDate;
        propsRef.current.OnAfterTaskResize?.(
          new AfterTaskResizeEventArgs(SOURCE, args.TaskId, start, args.NextEndDate),
        );
      };

      const onBeforeProgress = (args: {
        TaskId: string;
        PreviousProgressPct: number;
        NextProgressPct: number;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const ev = new BeforeTaskProgressChangeEventArgs(
          SOURCE,
          args.TaskId,
          args.PreviousProgressPct,
          args.NextProgressPct,
        );
        propsRef.current.OnBeforeTaskProgressChange?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onBeforeLinkCreate = (args: {
        PredecessorId: string;
        SuccessorId: string;
        LinkType: GanttDependencyType;
        LagDays: number;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const ev = new BeforeLinkCreateEventArgs(
          SOURCE,
          args.PredecessorId,
          args.SuccessorId,
          args.LinkType,
          args.LagDays,
        );
        propsRef.current.OnBeforeLinkCreate?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterLinkCreate = (args: {
        LinkId: string;
        PredecessorId: string;
        SuccessorId: string;
        LinkType: GanttDependencyType;
        LagDays: number;
      }) => {
        propsRef.current.OnAfterLinkCreate?.(
          new AfterLinkCreateEventArgs(
            SOURCE,
            args.LinkId,
            args.PredecessorId,
            args.SuccessorId,
            args.LinkType,
            args.LagDays,
          ),
        );
      };

      const onBeforeLinkDelete = (args: { LinkId: string; Cancel: boolean; CancelReason?: string }) => {
        const existing = ctrl.Links.find((l) => l.ID === args.LinkId);
        const ev = new BeforeLinkDeleteEventArgs(
          SOURCE,
          args.LinkId,
          existing?.PredecessorID ?? '',
          existing?.SuccessorID ?? '',
        );
        propsRef.current.OnBeforeLinkDelete?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterLinkDelete = (args: { LinkId: string }) => {
        propsRef.current.OnAfterLinkDelete?.(new AfterLinkDeleteEventArgs(SOURCE, args.LinkId));
      };

      const onBeforeToggle = (args: { TaskId: string; Collapsing: boolean; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeGanttRowToggleEventArgs(SOURCE, args.TaskId, args.Collapsing);
        propsRef.current.OnBeforeGanttRowToggle?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      ctrl.On('BeforeTaskReschedule', onBeforeReschedule);
      ctrl.On('AfterTaskReschedule', onAfterReschedule);
      ctrl.On('BeforeTaskResize', onBeforeResize);
      ctrl.On('AfterTaskResize', onAfterResize);
      ctrl.On('BeforeTaskProgressChange', onBeforeProgress);
      ctrl.On('BeforeLinkCreate', onBeforeLinkCreate);
      ctrl.On('AfterLinkCreate', onAfterLinkCreate);
      ctrl.On('BeforeLinkDelete', onBeforeLinkDelete);
      ctrl.On('AfterLinkDelete', onAfterLinkDelete);
      ctrl.On('BeforeTaskToggle', onBeforeToggle);

      return () => {
        ctrl.Off('BeforeTaskReschedule', onBeforeReschedule);
        ctrl.Off('AfterTaskReschedule', onAfterReschedule);
        ctrl.Off('BeforeTaskResize', onBeforeResize);
        ctrl.Off('AfterTaskResize', onAfterResize);
        ctrl.Off('BeforeTaskProgressChange', onBeforeProgress);
        ctrl.Off('BeforeLinkCreate', onBeforeLinkCreate);
        ctrl.Off('AfterLinkCreate', onAfterLinkCreate);
        ctrl.Off('BeforeLinkDelete', onBeforeLinkDelete);
        ctrl.Off('AfterLinkDelete', onAfterLinkDelete);
        ctrl.Off('BeforeTaskToggle', onBeforeToggle);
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
