/**
 * Pure L1R `<KanbanBoard />` containment wrapper over `@memberjunction/display-core/dom` `MJKanbanController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  DisplayFieldValue,
  DisplayRecord,
  KanbanColumn,
  KanbanViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MJKanbanController,
  type KanbanSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterCardActivateEventArgs,
  AfterCardMoveEventArgs,
  BeforeCardActivateEventArgs,
  BeforeCardMoveEventArgs,
  BeforeColumnToggleEventArgs,
  BeforeQuickAddCardEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link KanbanBoard}. */
export interface KanbanBoardProps extends CommonDisplayWidgetProps {
  Config?: KanbanViewConfigSpec;
  RenderCard?: (record: DisplayRecord, cardId: string, column: KanbanColumn) => ReactNode;
  RenderColumnHeader?: (column: KanbanColumn) => ReactNode;
  OnBeforeCardActivate?: (args: BeforeCardActivateEventArgs) => void;
  OnAfterCardActivate?: (args: AfterCardActivateEventArgs) => void;
  OnBeforeCardMove?: (args: BeforeCardMoveEventArgs) => void;
  OnAfterCardMove?: (args: AfterCardMoveEventArgs) => void;
  OnBeforeColumnToggle?: (args: BeforeColumnToggleEventArgs) => void;
  OnBeforeQuickAddCard?: (args: BeforeQuickAddCardEventArgs) => void;
}

const SOURCE = 'KanbanBoard';

/** Thin L1R React KanbanBoard delegating 100% of rendering & interaction to `MJKanbanController`. */
export const KanbanBoard = forwardRef<DisplayWidgetHandle, KanbanBoardProps>(function KanbanBoard(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<KanbanViewConfigSpec>(
    () => ({
      ...(props.Config ?? {}),
      ...(props.ReadOnly ? { allowCardDrag: false, enableQuickAdd: false } : {}),
    }),
    [props.Config, props.ReadOnly],
  );

  const recreateKey = [
    Boolean(props.RenderEmpty),
    Boolean(props.RenderTooltip),
    Boolean(props.RenderCard),
    Boolean(props.RenderColumnHeader),
  ].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Kanban board',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) => {
      const slots: Partial<KanbanSlotHooks> = {
        ...BuildBaseSlots(propsRef, portals),
      };

      if (propsRef.current.RenderCard) {
        slots.RenderCard = (container, record, cardId) => {
          const fn = propsRef.current.RenderCard;
          if (!fn) return;
          const groupField = propsRef.current.Config?.groupByField ?? 'Status';
          const colKey = String(record[groupField] ?? '__unassigned__');
          const column: KanbanColumn =
            ctrl.Projection?.Columns.find((c) => c.Key === colKey) ?? {
              Key: colKey,
              Label: colKey,
              Records: [record],
              Count: 1,
              IsOverWipLimit: false,
              IsUnassigned: colKey === '__unassigned__',
              IsCollapsed: false,
            };
          portals.RegisterPortal(container, fn(record, cardId, column));
        };
      }

      if (propsRef.current.RenderColumnHeader) {
        slots.RenderColumnHeader = (container, column) => {
          const fn = propsRef.current.RenderColumnHeader;
          if (fn) portals.RegisterPortal(container, fn(column));
        };
      }

      const ctrl = new MJKanbanController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Kanban board',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: slots,
      });
      return ctrl;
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

      const onBeforeMove = (args: {
        CardId: string;
        FromColumnKey: string;
        ToColumnKey: string;
        FromSwimlaneKey?: string;
        ToSwimlaneKey?: string;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const patches: Record<string, DisplayFieldValue> = {};
        const groupField = propsRef.current.Config?.groupByField ?? 'Status';
        patches[groupField] = args.ToColumnKey === '__unassigned__' ? null : args.ToColumnKey;
        const swimField = propsRef.current.Config?.swimlaneField;
        if (swimField && args.ToSwimlaneKey !== undefined) {
          patches[swimField] = args.ToSwimlaneKey === '__unassigned__' ? null : args.ToSwimlaneKey;
        }
        const ev = new BeforeCardMoveEventArgs(
          SOURCE,
          args.CardId,
          args.FromColumnKey,
          args.ToColumnKey,
          patches,
          args.FromSwimlaneKey,
          args.ToSwimlaneKey,
        );
        propsRef.current.OnBeforeCardMove?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterMove = (args: {
        CardId: string;
        FromColumnKey: string;
        ToColumnKey: string;
        FieldPatches: Readonly<Record<string, DisplayFieldValue>>;
        FromSwimlaneKey?: string;
        ToSwimlaneKey?: string;
      }) => {
        propsRef.current.OnAfterCardMove?.(
          new AfterCardMoveEventArgs(
            SOURCE,
            args.CardId,
            args.FromColumnKey,
            args.ToColumnKey,
            args.FieldPatches,
            args.FromSwimlaneKey,
            args.ToSwimlaneKey,
          ),
        );
      };

      const onBeforeColumnToggle = (args: { ColumnKey: string; Collapsing: boolean; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeColumnToggleEventArgs(SOURCE, args.ColumnKey, args.Collapsing);
        propsRef.current.OnBeforeColumnToggle?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onBeforeQuickAdd = (args: {
        ColumnKey: string;
        SwimlaneKey?: string;
        Payload: Record<string, DisplayFieldValue>;
        Cancel: boolean;
        CancelReason?: string;
      }) => {
        const ev = new BeforeQuickAddCardEventArgs(SOURCE, args.ColumnKey, args.Payload, args.SwimlaneKey);
        propsRef.current.OnBeforeQuickAddCard?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      ctrl.On('BeforeItemActivate', onBeforeActivate);
      ctrl.On('AfterItemActivate', onAfterActivate);
      ctrl.On('BeforeCardMove', onBeforeMove);
      ctrl.On('AfterCardMove', onAfterMove);
      ctrl.On('BeforeColumnToggle', onBeforeColumnToggle);
      ctrl.On('BeforeQuickAdd', onBeforeQuickAdd);

      return () => {
        ctrl.Off('BeforeItemActivate', onBeforeActivate);
        ctrl.Off('AfterItemActivate', onAfterActivate);
        ctrl.Off('BeforeCardMove', onBeforeMove);
        ctrl.Off('AfterCardMove', onAfterMove);
        ctrl.Off('BeforeColumnToggle', onBeforeColumnToggle);
        ctrl.Off('BeforeQuickAdd', onBeforeQuickAdd);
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
