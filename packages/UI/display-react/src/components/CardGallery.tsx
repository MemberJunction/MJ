/**
 * Pure L1R `<CardGallery />` containment wrapper over `@memberjunction/display-core/dom` `MJCardGalleryController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  CardTemplate,
  CardsViewConfigSpec,
  DisplayRecord,
} from '@memberjunction/display-core';
import {
  MJCardGalleryController,
  type CardSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterCardActivateEventArgs,
  AfterCardSelectEventArgs,
  BeforeCardActivateEventArgs,
  BeforeCardSelectEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
  type L1PortalCollector,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link CardGallery}. */
export interface CardGalleryProps extends CommonDisplayWidgetProps {
  Config?: CardsViewConfigSpec;
  RenderCardBody?: (record: DisplayRecord, template: CardTemplate | null) => ReactNode;
  RenderCardActions?: (record: DisplayRecord, recordKey: string) => ReactNode;
  RenderBatchActions?: (selectedKeys: readonly string[]) => ReactNode;
  OnBeforeCardActivate?: (args: BeforeCardActivateEventArgs) => void;
  OnAfterCardActivate?: (args: AfterCardActivateEventArgs) => void;
  OnBeforeCardSelect?: (args: BeforeCardSelectEventArgs) => void;
  OnAfterCardSelect?: (args: AfterCardSelectEventArgs) => void;
}

const SOURCE = 'CardGallery';

/** Thin L1R React CardGallery delegating 100% of rendering & interaction to `MJCardGalleryController`. */
export const CardGallery = forwardRef<DisplayWidgetHandle, CardGalleryProps>(function CardGallery(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const batchHeaderElRef = useRef<HTMLElement | null>(null);
  const portalsRef = useRef<L1PortalCollector | null>(null);

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<CardsViewConfigSpec>(
    () => ({ ...(props.Config ?? {}) }),
    [props.Config],
  );

  const recreateKey = [
    Boolean(props.RenderEmpty),
    Boolean(props.RenderTooltip),
    Boolean(props.RenderCardBody),
    Boolean(props.RenderCardActions),
    Boolean(props.RenderBatchActions),
  ].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Card gallery',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) => {
      portalsRef.current = portals;
      const slots: Partial<CardSlotHooks> = {
        ...BuildBaseSlots(propsRef, portals),
      };

      if (propsRef.current.RenderCardBody) {
        slots.RenderCardBody = (container, record, template) => {
          const fn = propsRef.current.RenderCardBody;
          if (fn) portals.RegisterPortal(container, fn(record, template));
        };
      }
      if (propsRef.current.RenderCardActions) {
        slots.RenderCardActions = (container, record, cardKey) => {
          const fn = propsRef.current.RenderCardActions;
          if (fn) portals.RegisterPortal(container, fn(record, cardKey));
        };
      }
      if (propsRef.current.RenderBatchActions) {
        slots.RenderHeader = (container) => {
          batchHeaderElRef.current = container;
          const fn = propsRef.current.RenderBatchActions;
          const keys = propsRef.current.SelectedKeys ?? [];
          if (fn && keys.length > 0) {
            portals.RegisterPortal(container, fn(keys));
          }
        };
      }

      return new MJCardGalleryController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Card gallery',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: slots,
      });
    },
    BindEvents: (ctrl) => {
      const findRec = (key: string, rec: DisplayRecord | null): DisplayRecord =>
        rec ?? FindRecordByKeyInDataset(propsRef.current.Data, key, ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema));

      const onBeforeActivate = (args: { ItemKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeCardActivateEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record));
        propsRef.current.OnBeforeCardActivate?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterActivate = (args: { ItemKey: string; Record: DisplayRecord | null }) => {
        propsRef.current.OnAfterCardActivate?.(
          new AfterCardActivateEventArgs(SOURCE, args.ItemKey, findRec(args.ItemKey, args.Record)),
        );
      };

      const onBeforeCardSelect = (args: { CardKey: string; Record: DisplayRecord | null; Cancel: boolean; CancelReason?: string }) => {
        const nextSelected = !ctrl.SelectedKeys.some((k) => k.toLowerCase() === args.CardKey.toLowerCase());
        const ev = new BeforeCardSelectEventArgs(SOURCE, args.CardKey, findRec(args.CardKey, args.Record), nextSelected);
        propsRef.current.OnBeforeCardSelect?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterCardSelect = (args: { CardKey: string; SelectedKeys: readonly string[] }) => {
        const selected = args.SelectedKeys.some((k) => k.toLowerCase() === args.CardKey.toLowerCase());
        propsRef.current.OnAfterCardSelect?.(
          new AfterCardSelectEventArgs(SOURCE, args.CardKey, findRec(args.CardKey, null), selected),
        );
      };

      const onAfterSelection = (args: { SelectedKeys: readonly string[] }) => {
        const headerEl = batchHeaderElRef.current;
        const fn = propsRef.current.RenderBatchActions;
        if (headerEl && headerEl.isConnected && fn && portalsRef.current) {
          portalsRef.current.RegisterPortal(headerEl, args.SelectedKeys.length > 0 ? fn(args.SelectedKeys) : null);
        }
      };

      ctrl.On('BeforeItemActivate', onBeforeActivate);
      ctrl.On('AfterItemActivate', onAfterActivate);
      ctrl.On('BeforeCardSelect', onBeforeCardSelect);
      ctrl.On('AfterCardSelect', onAfterCardSelect);
      ctrl.On('AfterSelectionChange', onAfterSelection);

      return () => {
        ctrl.Off('BeforeItemActivate', onBeforeActivate);
        ctrl.Off('AfterItemActivate', onAfterActivate);
        ctrl.Off('BeforeCardSelect', onBeforeCardSelect);
        ctrl.Off('AfterCardSelect', onAfterCardSelect);
        ctrl.Off('AfterSelectionChange', onAfterSelection);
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
