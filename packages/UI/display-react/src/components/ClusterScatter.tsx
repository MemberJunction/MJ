/**
 * Pure L1R `<ClusterScatter />` containment wrapper over `@memberjunction/display-core/dom` `MJClusterScatterController`.
 */

import { forwardRef, useMemo, useRef, type ReactNode } from 'react';
import type { ClusterViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import {
  MJClusterScatterController,
  type ClusterScatterSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterClusterPointSelectEventArgs,
  BeforeClusterFilterEventArgs,
  BeforeClusterPointSelectEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link ClusterScatter}. */
export interface ClusterScatterProps extends CommonDisplayWidgetProps {
  Config?: ClusterViewConfigSpec;
  XField?: string;
  YField?: string;
  ClusterIdField?: string;
  RenderCard?: (record: DisplayRecord, pointId: string, clusterId: number) => ReactNode;
  OnBeforeClusterPointSelect?: (args: BeforeClusterPointSelectEventArgs) => void;
  OnAfterClusterPointSelect?: (args: AfterClusterPointSelectEventArgs) => void;
  OnBeforeClusterFilter?: (args: BeforeClusterFilterEventArgs) => void;
}

const SOURCE = 'ClusterScatter';

/** Thin L1R React ClusterScatter delegating 100% of D3 hull & scatter rendering to `MJClusterScatterController`. */
export const ClusterScatter = forwardRef<DisplayWidgetHandle, ClusterScatterProps>(
  function ClusterScatter(props, ref) {
    const propsRef = useRef(props);
    propsRef.current = props;

    const keyField = ResolveKeyField(props.KeyField, props.Schema);
    const effectiveConfig = useMemo<ClusterViewConfigSpec>(
      () => ({ ...(props.Config ?? {}) }),
      [props.Config],
    );

    const recreateKey = [
      Boolean(props.RenderEmpty),
      Boolean(props.RenderTooltip),
      Boolean(props.RenderCard),
      props.XField ?? '',
      props.YField ?? '',
      props.ClusterIdField ?? '',
    ].join('|');

    const { HostRef, Portals } = UseL1Controller({
      SourceName: SOURCE,
      RecreateKey: recreateKey,
      Records: props.Data,
      Schema: props.Schema,
      Config: effectiveConfig,
      KeyField: keyField,
      DeniedFields: props.DeniedFields,
      AriaLabel: props.AriaLabel ?? 'Cluster scatter plot',
      KeyboardNavigation: props.KeyboardNavigation,
      EmptyMessage: props.EmptyLabel,
      SelectedKeys: props.SelectedKeys,
      CommonProps: props,
      Ref: ref,
      CreateController: (portals) => {
        const slots: Partial<ClusterScatterSlotHooks> = {
          ...BuildBaseSlots(propsRef, portals),
        };

        if (propsRef.current.RenderCard) {
          slots.RenderClusterCard = (container, record, clusterId) => {
            const fn = propsRef.current.RenderCard;
            if (!fn) return;
            const kf = ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema);
            const pointId = String(record[kf] ?? record['ID'] ?? '');
            portals.RegisterPortal(container, fn(record, pointId, clusterId));
          };
        }

        return new MJClusterScatterController({
          Records: propsRef.current.Data,
          Schema: propsRef.current.Schema ?? null,
          Config: effectiveConfig,
          XField: propsRef.current.XField,
          YField: propsRef.current.YField,
          ClusterIdField: propsRef.current.ClusterIdField,
          KeyField: keyField,
          DeniedFields: propsRef.current.DeniedFields,
          AriaLabel: propsRef.current.AriaLabel ?? 'Cluster scatter plot',
          KeyboardNavigation: propsRef.current.KeyboardNavigation,
          EmptyMessage: propsRef.current.EmptyLabel,
          Slots: slots,
        });
      },
      BindEvents: (ctrl) => {
        const findRec = (pointId: string) =>
          FindRecordByKeyInDataset(propsRef.current.Data, pointId, ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema));

        const onBeforeSelect = (args: { ClusterId: number; PointId: string | null; Cancel: boolean; CancelReason?: string }) => {
          if (args.PointId === null) {
            const filterEv = new BeforeClusterFilterEventArgs(SOURCE, args.ClusterId);
            propsRef.current.OnBeforeClusterFilter?.(filterEv);
            if (filterEv.Cancel) {
              args.Cancel = true;
              args.CancelReason = filterEv.CancelReason;
            }
            return;
          }
          const ev = new BeforeClusterPointSelectEventArgs(
            SOURCE,
            args.PointId,
            args.ClusterId,
            findRec(args.PointId),
          );
          propsRef.current.OnBeforeClusterPointSelect?.(ev);
          if (ev.Cancel) {
            args.Cancel = true;
            args.CancelReason = ev.CancelReason;
          }
        };

        const onAfterSelect = (args: { ClusterId: number; PointId: string | null; NeighborIds: readonly string[] }) => {
          if (args.PointId === null) return;
          propsRef.current.OnAfterClusterPointSelect?.(
            new AfterClusterPointSelectEventArgs(SOURCE, args.PointId, args.ClusterId, args.NeighborIds),
          );
        };

        ctrl.On('BeforeClusterSelect', onBeforeSelect);
        ctrl.On('AfterClusterSelect', onAfterSelect);

        return () => {
          ctrl.Off('BeforeClusterSelect', onBeforeSelect);
          ctrl.Off('AfterClusterSelect', onAfterSelect);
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
