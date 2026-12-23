/**
 * Pure L1R `<TimelineFeed />` containment wrapper over `@memberjunction/display-core/dom` `MJTimelineController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  DisplayRecord,
  TimelineFeedItem,
  TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MJTimelineController,
  type TimelineControllerConfig,
  type TimelineSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterTimelineItemClickEventArgs,
  BeforeTimelineItemClickEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link TimelineFeed}. */
export interface TimelineFeedProps extends CommonDisplayWidgetProps {
  Config?: TimelineViewConfigSpec;
  RenderItem?: (item: TimelineFeedItem, itemKey: string) => ReactNode;
  OnBeforeTimelineItemClick?: (args: BeforeTimelineItemClickEventArgs) => void;
  OnAfterTimelineItemClick?: (args: AfterTimelineItemClickEventArgs) => void;
}

const SOURCE = 'TimelineFeed';

/** Thin L1R React TimelineFeed delegating 100% of rendering & interaction to `MJTimelineController`. */
export const TimelineFeed = forwardRef<DisplayWidgetHandle, TimelineFeedProps>(function TimelineFeed(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<TimelineControllerConfig>(
    () => ({ ...(props.Config ?? {}) }),
    [props.Config],
  );

  const recreateKey = [
    Boolean(props.RenderEmpty),
    Boolean(props.RenderTooltip),
    Boolean(props.RenderItem),
  ].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Timeline feed',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) => {
      const slots: Partial<TimelineSlotHooks> = {
        ...BuildBaseSlots(propsRef, portals),
      };

      if (propsRef.current.RenderItem) {
        slots.RenderEventCard = (container, record, itemKey, date) => {
          const fn = propsRef.current.RenderItem;
          if (!fn) return;
          const titleField = propsRef.current.Schema?.TitleField ?? 'Name';
          const item: TimelineFeedItem = {
            Record: record,
            Date: date,
            Title: String(record[titleField] ?? record['Name'] ?? itemKey),
            Subtitle: null,
            ColorKey: null,
            SegmentKey: '',
          };
          portals.RegisterPortal(container, fn(item, itemKey));
        };
      }

      return new MJTimelineController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Timeline feed',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: slots,
      });
    },
    BindEvents: (ctrl) => {
      const findRec = (key: string, rec: DisplayRecord | null): DisplayRecord =>
        rec ?? FindRecordByKeyInDataset(propsRef.current.Data, key, ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema));

      const onBeforeActivate = (args: { ItemKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeTimelineItemClickEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record));
        propsRef.current.OnBeforeTimelineItemClick?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterActivate = (args: { ItemKey: string; Record: DisplayRecord | null }) => {
        propsRef.current.OnAfterTimelineItemClick?.(
          new AfterTimelineItemClickEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record)),
        );
      };

      ctrl.On('BeforeItemActivate', onBeforeActivate);
      ctrl.On('AfterItemActivate', onAfterActivate);

      return () => {
        ctrl.Off('BeforeItemActivate', onBeforeActivate);
        ctrl.Off('AfterItemActivate', onAfterActivate);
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
