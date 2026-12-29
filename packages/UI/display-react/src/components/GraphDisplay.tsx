/**
 * Pure L1R `<GraphDisplay />` containment wrapper over `@memberjunction/display-core/dom` `MJGraphController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type {
  GraphEdgeInput,
  GraphLayoutMode,
  GraphNodeInput,
  GraphViewConfigSpec,
  PositionedGraphNode,
} from '@memberjunction/display-core';
import { MJGraphController } from '@memberjunction/display-core/dom';
import {
  AfterGraphNodeSelectEventArgs,
  BeforeGraphEdgeSelectEventArgs,
  BeforeGraphHopChangeEventArgs,
  BeforeGraphLayoutChangeEventArgs,
  BeforeGraphNodeSelectEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link GraphDisplay}. */
export interface GraphDisplayProps extends CommonDisplayWidgetProps {
  Config?: GraphViewConfigSpec;
  Nodes?: readonly GraphNodeInput[];
  Edges?: readonly GraphEdgeInput[];
  RenderNode?: (node: PositionedGraphNode, selected: boolean) => ReactNode;
  OnBeforeGraphNodeSelect?: (args: BeforeGraphNodeSelectEventArgs) => void;
  OnAfterGraphNodeSelect?: (args: AfterGraphNodeSelectEventArgs) => void;
  OnBeforeGraphEdgeSelect?: (args: BeforeGraphEdgeSelectEventArgs) => void;
  OnBeforeGraphLayoutChange?: (args: BeforeGraphLayoutChangeEventArgs) => void;
  OnBeforeGraphHopChange?: (args: BeforeGraphHopChangeEventArgs) => void;
}

const SOURCE = 'GraphDisplay';

/** Thin L1R React GraphDisplay delegating 100% of D3 force/radial/circular graph rendering to `MJGraphController`. */
export const GraphDisplay = forwardRef<DisplayWidgetHandle, GraphDisplayProps>(function GraphDisplay(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<GraphViewConfigSpec>(
    () => ({ ...(props.Config ?? {}) }),
    [props.Config],
  );

  // Explicit Nodes/Edges are stored in MJGraphController constructor, so track structural identity for recreation.
  const graphDataKey = useMemo(() => {
    const nodeSig = props.Nodes ? props.Nodes.map((n) => `${n.ID}:${n.Label}`).join(',') : '';
    const edgeSig = props.Edges ? props.Edges.map((e) => `${e.ID}:${e.SourceID}->${e.TargetID}`).join(',') : '';
    return `${nodeSig}#${edgeSig}`;
  }, [props.Nodes, props.Edges]);

  const recreateKey = [Boolean(props.RenderEmpty), Boolean(props.RenderTooltip), graphDataKey].join('|');

  const { HostRef, Portals } = UseL1Controller({
    SourceName: SOURCE,
    RecreateKey: recreateKey,
    Records: props.Data,
    Schema: props.Schema,
    Config: effectiveConfig,
    KeyField: keyField,
    DeniedFields: props.DeniedFields,
    AriaLabel: props.AriaLabel ?? 'Relationship graph',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) =>
      new MJGraphController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        Nodes: propsRef.current.Nodes,
        Edges: propsRef.current.Edges,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Relationship graph',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        Slots: BuildBaseSlots(propsRef, portals),
      }),
    BindEvents: (ctrl) => {
      const findLabel = (nodeId: string): string =>
        ctrl.Layout?.Nodes.find((n) => n.ID.toLowerCase() === nodeId.toLowerCase())?.Label ?? nodeId;

      const onBeforeSelect = (args: { NodeId: string; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeGraphNodeSelectEventArgs(SOURCE, args.NodeId, findLabel(args.NodeId));
        propsRef.current.OnBeforeGraphNodeSelect?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterSelect = (args: { NodeId: string }) => {
        propsRef.current.OnAfterGraphNodeSelect?.(
          new AfterGraphNodeSelectEventArgs(SOURCE, args.NodeId, findLabel(args.NodeId)),
        );
      };

      const onBeforeLayout = (args: { NextMode: GraphLayoutMode; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeGraphLayoutChangeEventArgs(SOURCE, args.NextMode);
        propsRef.current.OnBeforeGraphLayoutChange?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onBeforeFocus = (args: { NextFocusNodeId: string | null; MaxHops: number; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeGraphHopChangeEventArgs(SOURCE, args.NextFocusNodeId, args.MaxHops);
        propsRef.current.OnBeforeGraphHopChange?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      ctrl.On('BeforeGraphNodeSelect', onBeforeSelect);
      ctrl.On('AfterGraphNodeSelect', onAfterSelect);
      ctrl.On('BeforeGraphLayoutChange', onBeforeLayout);
      ctrl.On('BeforeGraphFocusChange', onBeforeFocus);

      return () => {
        ctrl.Off('BeforeGraphNodeSelect', onBeforeSelect);
        ctrl.Off('AfterGraphNodeSelect', onAfterSelect);
        ctrl.Off('BeforeGraphLayoutChange', onBeforeLayout);
        ctrl.Off('BeforeGraphFocusChange', onBeforeFocus);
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
