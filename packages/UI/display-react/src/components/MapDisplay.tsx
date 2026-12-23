/**
 * Pure L1R `<MapDisplay />` containment wrapper over `@memberjunction/display-core/dom` `MJMapController`.
 */

import { forwardRef, useMemo, useRef } from 'react';
import type { MapBoundingBoxFilter, MapViewConfigSpec } from '@memberjunction/display-core';
import { MJMapController, type MapGeoResolver } from '@memberjunction/display-core/dom';
import {
  AfterMapPointSelectEventArgs,
  BeforeBoundsChangeEventArgs,
  BeforeMapPointSelectEventArgs,
} from '../core/events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  BuildBaseSlots,
  FindRecordByKeyInDataset,
  L1HostContainer,
  ResolveKeyField,
  UseL1Controller,
} from '../core/use-l1-controller.js';

/** Strict-PascalCase props for {@link MapDisplay}. */
export interface MapDisplayProps extends CommonDisplayWidgetProps {
  Config?: MapViewConfigSpec;
  GeoResolver?: MapGeoResolver | null;
  ClusterMarkers?: boolean;
  BoundaryField?: string;
  HasBoundaryField?: boolean;
  OnBeforeMapPointSelect?: (args: BeforeMapPointSelectEventArgs) => void;
  OnAfterMapPointSelect?: (args: AfterMapPointSelectEventArgs) => void;
  OnBeforeBoundsChange?: (args: BeforeBoundsChangeEventArgs) => void;
}

const SOURCE = 'MapDisplay';

/** Thin L1R React MapDisplay delegating 100% of Leaflet map tiles & pins to `MJMapController`. */
export const MapDisplay = forwardRef<DisplayWidgetHandle, MapDisplayProps>(function MapDisplay(props, ref) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const keyField = ResolveKeyField(props.KeyField, props.Schema);
  const effectiveConfig = useMemo<MapViewConfigSpec>(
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
    AriaLabel: props.AriaLabel ?? 'Map display',
    KeyboardNavigation: props.KeyboardNavigation,
    EmptyMessage: props.EmptyLabel,
    SelectedKeys: props.SelectedKeys,
    CommonProps: props,
    Ref: ref,
    CreateController: (portals) =>
      new MJMapController({
        Records: propsRef.current.Data,
        Schema: propsRef.current.Schema ?? null,
        Config: effectiveConfig,
        KeyField: keyField,
        DeniedFields: propsRef.current.DeniedFields,
        AriaLabel: propsRef.current.AriaLabel ?? 'Map display',
        KeyboardNavigation: propsRef.current.KeyboardNavigation,
        EmptyMessage: propsRef.current.EmptyLabel,
        GeoResolver: propsRef.current.GeoResolver ?? null,
        ClusterMarkers: propsRef.current.ClusterMarkers,
        BoundaryField: propsRef.current.BoundaryField,
        HasBoundaryField: propsRef.current.HasBoundaryField,
        Slots: BuildBaseSlots(propsRef, portals),
      }),
    BindEvents: (ctrl) => {
      const findRec = (key: string) =>
        FindRecordByKeyInDataset(propsRef.current.Data, key, ResolveKeyField(propsRef.current.KeyField, propsRef.current.Schema));

      const onBeforePin = (args: { PinKey: string; Latitude: number; Longitude: number; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeMapPointSelectEventArgs(
          SOURCE,
          args.PinKey,
          args.Latitude,
          args.Longitude,
          findRec(args.PinKey),
        );
        propsRef.current.OnBeforeMapPointSelect?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      const onAfterPin = (args: { PinKey: string }) => {
        propsRef.current.OnAfterMapPointSelect?.(
          new AfterMapPointSelectEventArgs(SOURCE, args.PinKey, findRec(args.PinKey)),
        );
      };

      const onBeforeBounds = (args: { NextBounds: MapBoundingBoxFilter | null; Cancel: boolean; CancelReason?: string }) => {
        const ev = new BeforeBoundsChangeEventArgs(SOURCE, args.NextBounds);
        propsRef.current.OnBeforeBoundsChange?.(ev);
        if (ev.Cancel) {
          args.Cancel = true;
          args.CancelReason = ev.CancelReason;
        }
      };

      ctrl.On('BeforeMapPinSelect', onBeforePin);
      ctrl.On('AfterMapPinSelect', onAfterPin);
      ctrl.On('BeforeMapBoundsChange', onBeforeBounds);

      return () => {
        ctrl.Off('BeforeMapPinSelect', onBeforePin);
        ctrl.Off('AfterMapPinSelect', onAfterPin);
        ctrl.Off('BeforeMapBoundsChange', onBeforeBounds);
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
