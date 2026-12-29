/**
 * Pure L1R `<WordCloud />` containment wrapper over `@memberjunction/display-core/dom` `MJWordCloudController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  DisplayRecord,
  TagCloudItem,
  TagCloudViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MJWordCloudController,
  type WordCloudControllerConfig,
} from '@memberjunction/display-core/dom';
import {
  AfterTagSelectEventArgs,
  BeforeTagSelectEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link WordCloud}. */
export interface WordCloudProps extends CommonDisplayWidgetProps {
  Config?: TagCloudViewConfigSpec;
  RenderTag?: (item: TagCloudItem, selected: boolean) => ReactNode;
  OnBeforeTagSelect?: (args: BeforeTagSelectEventArgs) => void;
  OnAfterTagSelect?: (args: AfterTagSelectEventArgs) => void;
}

const SOURCE = 'WordCloud';

/** Thin L1R React WordCloud delegating 100% of Archimedean spiral layout & rendering to `MJWordCloudController`. */
export const WordCloud = forwardRef<DisplayWidgetHandle, WordCloudProps>(function WordCloud(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<WordCloudControllerConfig>(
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
    AriaLabel: props.AriaLabel ?? 'Word cloud',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) =>
      new MJWordCloudController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Word cloud',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: BuildBaseSlots(propsRef, portals),
      }),
    BindEvents: (ctrl) => {
      const findTagItem = (tag: string): TagCloudItem | undefined =>
        ctrl.Projection?.Items.find((item) => item.Tag.toLowerCase() === tag.toLowerCase());

      const findMatchingRecords = (tag: string): readonly DisplayRecord[] => {
        const item = findTagItem(tag);
        return item ? item.MatchingRecords : [];
      };

      const onBeforeTag = (args: { Tag: string; Weight: number; Cancel: boolean; CancelReason?: string }) => {
        const item = findTagItem(args.Tag);
        const ev = new BeforeTagSelectEventArgs(SOURCE, args.Tag, args.Weight, item?.RecordCount ?? 0);
        propsRef.current.OnBeforeTagSelect?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterTag = (args: { Tag: string }) => {
        propsRef.current.OnAfterTagSelect?.(
          new AfterTagSelectEventArgs(SOURCE, args.Tag, findMatchingRecords(args.Tag)),
        );
      };

      ctrl.On('BeforeTagSelect', onBeforeTag);
      ctrl.On('AfterTagSelect', onAfterTag);

      return () => {
        ctrl.Off('BeforeTagSelect', onBeforeTag);
        ctrl.Off('AfterTagSelect', onAfterTag);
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
