/**
 * Pure L1R `<HierarchyTree />` containment wrapper over `@memberjunction/display-core/dom` `MJHierarchyController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  HierarchyNodeInput,
  HierarchyViewConfigSpec,
  PositionedHierarchyNode,
} from '@memberjunction/display-core';
import {
  MJHierarchyController,
  type HierarchySlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterNodeReparentEventArgs,
  AfterNodeSelectEventArgs,
  AfterNodeToggleEventArgs,
  BeforeNodeReparentEventArgs,
  BeforeNodeSelectEventArgs,
  BeforeNodeToggleEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  HierarchyNodesToRecords,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link HierarchyTree}. */
export interface HierarchyTreeProps extends CommonDisplayWidgetProps {
  Config?: HierarchyViewConfigSpec;
  Nodes?: readonly HierarchyNodeInput[];
  RenderNodeCard?: (node: PositionedHierarchyNode, selected: boolean) => ReactNode;
  OnBeforeNodeToggle?: (args: BeforeNodeToggleEventArgs) => void;
  OnAfterNodeToggle?: (args: AfterNodeToggleEventArgs) => void;
  OnBeforeNodeSelect?: (args: BeforeNodeSelectEventArgs) => void;
  OnAfterNodeSelect?: (args: AfterNodeSelectEventArgs) => void;
  OnBeforeNodeReparent?: (args: BeforeNodeReparentEventArgs) => void;
  OnAfterNodeReparent?: (args: AfterNodeReparentEventArgs) => void;
}

const SOURCE = 'HierarchyTree';

/** Thin L1R React HierarchyTree delegating 100% of D3 layout & rendering to `MJHierarchyController`. */
export const HierarchyTree = forwardRef<DisplayWidgetHandle, HierarchyTreeProps>(
  function HierarchyTree(props, ref) {
    const propsRef = useRef(props);
    propsRef.current = props;

    const effectiveRecords = useMemo(
      () => (props.Nodes ? HierarchyNodesToRecords(props.Nodes) : props.Data),
      [props.Nodes, props.Data],
    );

    const keyField = props.Nodes ? 'ID' : ResolveKeyField(props.KeyField, props.Schema);
    const effectiveConfig = useMemo<HierarchyViewConfigSpec>(
      () => ({
        ...(props.Config ?? {}),
        ...(props.Nodes
          ? {
              parentField: props.Config?.parentField ?? 'ParentID',
              nameField: props.Config?.nameField ?? 'Name',
            }
          : {}),
        ...(props.ReadOnly ? { allowDragDropReparent: false } : {}),
      }),
      [props.Config, props.Nodes, props.ReadOnly],
    );

    const recreateKey = [
      Boolean(props.RenderEmpty),
      Boolean(props.RenderTooltip),
      Boolean(props.RenderNodeCard),
    ].join('|');

    const { HostRef, Portals } = UseL1Controller({
      SourceName: SOURCE,
      RecreateKey: recreateKey,
      Records: effectiveRecords,
      Schema: props.Schema,
      Config: effectiveConfig,
      KeyField: keyField,
      DeniedFields: props.DeniedFields,
      AriaLabel: props.AriaLabel ?? 'Hierarchy diagram',
      KeyboardNavigation: props.KeyboardNavigation,
      EmptyMessage: props.EmptyLabel,
      SelectedKeys: props.SelectedKeys,
      CommonProps: props,
      Ref: ref,
      CreateController: (portals) => {
        const slots: Partial<HierarchySlotHooks> = {
          ...BuildBaseSlots(propsRef, portals),
        };

        if (propsRef.current.RenderNodeCard) {
          slots.RenderNodeCard = (container, node) => {
            const fn = propsRef.current.RenderNodeCard;
            if (!fn) return;
            const selected = ctrl.SelectedKeys.some((k) => k.toLowerCase() === node.ID.toLowerCase());
            portals.RegisterPortal(container, fn(node, selected));
          };
        }

        const ctrl = new MJHierarchyController({
          Records: effectiveRecords,
          Schema: propsRef.current.Schema ?? null,
          Config: effectiveConfig,
          KeyField: keyField,
          DeniedFields: propsRef.current.DeniedFields,
          AriaLabel: propsRef.current.AriaLabel ?? 'Hierarchy diagram',
          KeyboardNavigation: propsRef.current.KeyboardNavigation,
          EmptyMessage: propsRef.current.EmptyLabel,
          Slots: slots,
        });
        return ctrl;
      },
      BindEvents: (ctrl) => {
        const findNodeName = (nodeId: string): string =>
          ctrl.Layout?.Nodes.find((n) => n.ID.toLowerCase() === nodeId.toLowerCase())?.Name ?? nodeId;

        const onBeforeToggle = (args: { NodeId: string; Collapsing: boolean; Cancel: boolean; CancelReason?: string }) => {
          const ev = new BeforeNodeToggleEventArgs(SOURCE, args.NodeId, !args.Collapsing);
          propsRef.current.OnBeforeNodeToggle?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onAfterToggle = (args: { NodeId: string; Collapsed: boolean }) => {
          propsRef.current.OnAfterNodeToggle?.(
            new AfterNodeToggleEventArgs(SOURCE, args.NodeId, !args.Collapsed),
          );
        };

        const onBeforeSelect = (args: { NodeId: string; Cancel: boolean; CancelReason?: string }) => {
          const ev = new BeforeNodeSelectEventArgs(SOURCE, args.NodeId, findNodeName(args.NodeId));
          propsRef.current.OnBeforeNodeSelect?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onAfterSelect = (args: { NodeId: string }) => {
          propsRef.current.OnAfterNodeSelect?.(
            new AfterNodeSelectEventArgs(SOURCE, args.NodeId, findNodeName(args.NodeId)),
          );
        };

        const onBeforeReparent = (args: {
          NodeId: string;
          PreviousParentId: string | null;
          NextParentId: string | null;
          Cancel: boolean;
          CancelReason?: string;
        }) => {
          const ev = new BeforeNodeReparentEventArgs(
            SOURCE,
            args.NodeId,
            args.PreviousParentId,
            args.NextParentId,
          );
          propsRef.current.OnBeforeNodeReparent?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onAfterReparent = (args: {
          NodeId: string;
          PreviousParentId: string | null;
          NextParentId: string | null;
        }) => {
          propsRef.current.OnAfterNodeReparent?.(
            new AfterNodeReparentEventArgs(SOURCE, args.NodeId, args.PreviousParentId, args.NextParentId),
          );
        };

        ctrl.On('BeforeNodeToggle', onBeforeToggle);
        ctrl.On('AfterNodeToggle', onAfterToggle);
        ctrl.On('BeforeNodeSelect', onBeforeSelect);
        ctrl.On('AfterNodeSelect', onAfterSelect);
        ctrl.On('BeforeNodeReparent', onBeforeReparent);
        ctrl.On('AfterNodeReparent', onAfterReparent);

        return () => {
          ctrl.Off('BeforeNodeToggle', onBeforeToggle);
          ctrl.Off('AfterNodeToggle', onAfterToggle);
          ctrl.Off('BeforeNodeSelect', onBeforeSelect);
          ctrl.Off('AfterNodeSelect', onAfterSelect);
          ctrl.Off('BeforeNodeReparent', onBeforeReparent);
          ctrl.Off('AfterNodeReparent', onAfterReparent);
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
