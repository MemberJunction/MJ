import type { ComponentType } from 'react';
import {
  Badge,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Icon,
  Metric,
  Row,
  RowContent,
  RowLeading,
  RowTrailing,
  RovingGroup,
  StatTile,
  Surface,
  SurfaceBody,
  SurfaceFooter,
  SurfaceHeader,
  type BadgeProps,
  type CardProps,
  type IconProps,
  type MetricProps,
  type PrimitivePartProps,
  type RovingGroupProps,
  type RowProps,
  type StatTileProps,
  type SurfaceProps,
} from '../react/index.js';

/** Host-supplied MJ UI Primitives registry passed on dedicated `props.primitives` (P12). */
export interface UIPrimitiveRegistry {
  Surface: ComponentType<SurfaceProps>;
  SurfaceHeader: ComponentType<PrimitivePartProps>;
  SurfaceBody: ComponentType<PrimitivePartProps>;
  SurfaceFooter: ComponentType<PrimitivePartProps>;
  Row: ComponentType<RowProps>;
  RowLeading: ComponentType<PrimitivePartProps>;
  RowContent: ComponentType<PrimitivePartProps>;
  RowTrailing: ComponentType<PrimitivePartProps>;
  RovingGroup: ComponentType<RovingGroupProps>;
  Badge: ComponentType<BadgeProps>;
  Metric: ComponentType<MetricProps>;
  Card: ComponentType<CardProps>;
  CardHeader: ComponentType<PrimitivePartProps>;
  CardBody: ComponentType<PrimitivePartProps>;
  CardFooter: ComponentType<PrimitivePartProps>;
  StatTile: ComponentType<StatTileProps>;
  Icon: ComponentType<IconProps>;
}

/** User-authored sub-component map passed on `props.components` (strictly isolated from `props.primitives`). */
export type ComponentSpecSubComponentMap = object;

/** Host utility functions exposed to a ComponentSpec runtime component. */
export interface ComponentSpecHostUtilities {
  OpenEntityRecord?: (entityName: string, recordId: string) => void;
}

/** Host callbacks exposed to a ComponentSpec runtime component. */
export interface ComponentSpecHostCallbacks {
  OnSelectRecord?: (entityName: string, recordId: string) => void;
}

/**
 * Strongly-typed ComponentSpec runtime props carrying a dedicated host `primitives` prop
 * strictly separated from user-authored `components` (P12).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentSpecPrimitiveHostProps<
  TData = Record<string, never>,
  TUserComponents extends ComponentSpecSubComponentMap = ComponentSpecSubComponentMap,
> {
  data: TData;
  primitives: UIPrimitiveRegistry;
  components: TUserComponents;
  utilities?: ComponentSpecHostUtilities;
  callbacks?: ComponentSpecHostCallbacks;
  themeMode?: 'light' | 'dark';
}

/** Creates the canonical host-supplied MJ UI Primitives registry backed by shared `Compute*Props` functions. */
export function CreateUIPrimitiveRegistry(): UIPrimitiveRegistry {
  return {
    Surface,
    SurfaceHeader,
    SurfaceBody,
    SurfaceFooter,
    Row,
    RowLeading,
    RowContent,
    RowTrailing,
    RovingGroup,
    Badge,
    Metric,
    Card,
    CardHeader,
    CardBody,
    CardFooter,
    StatTile,
    Icon,
  };
}

/**
 * Builds `ComponentSpecPrimitiveHostProps` where `primitives` is always host-controlled and never
 * overridable by colliding entries inside `components` (e.g. a user sub-component named `Surface` or `Row`).
 */
export function CreateComponentSpecPrimitiveHostProps<
  TData,
  TUserComponents extends ComponentSpecSubComponentMap = ComponentSpecSubComponentMap,
>(options: {
  Data: TData;
  Components?: TUserComponents;
  Utilities?: ComponentSpecHostUtilities;
  Callbacks?: ComponentSpecHostCallbacks;
  ThemeMode?: 'light' | 'dark';
}): ComponentSpecPrimitiveHostProps<TData, TUserComponents> {
  return {
    data: options.Data,
    primitives: CreateUIPrimitiveRegistry(),
    components: (options.Components ?? {}) as TUserComponents,
    utilities: options.Utilities,
    callbacks: options.Callbacks,
    themeMode: options.ThemeMode,
  };
}
