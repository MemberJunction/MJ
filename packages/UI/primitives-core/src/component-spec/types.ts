import type { ComponentType } from 'react';
import {
  Row,
  RowContent,
  RowLeading,
  RowTrailing,
  RovingGroup,
  Surface,
  SurfaceBody,
  SurfaceFooter,
  SurfaceHeader,
  type PrimitivePartProps,
  type RovingGroupProps,
  type RowProps,
  type SurfaceProps,
} from '../react/index.js';

/** Host-supplied Lego primitive registry passed on dedicated `props.lego` (P12). */
export interface LegoPrimitiveRegistry {
  Surface: ComponentType<SurfaceProps>;
  SurfaceHeader: ComponentType<PrimitivePartProps>;
  SurfaceBody: ComponentType<PrimitivePartProps>;
  SurfaceFooter: ComponentType<PrimitivePartProps>;
  Row: ComponentType<RowProps>;
  RowLeading: ComponentType<PrimitivePartProps>;
  RowContent: ComponentType<PrimitivePartProps>;
  RowTrailing: ComponentType<PrimitivePartProps>;
  RovingGroup: ComponentType<RovingGroupProps>;
}

/** User-authored sub-component map passed on `props.components` (strictly isolated from `props.lego`). */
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
 * Strongly-typed ComponentSpec runtime props carrying a dedicated host `lego` prop
 * strictly separated from user-authored `components` (P12).
 */
export interface ComponentSpecLegoHostProps<
  TData = Record<string, never>,
  TUserComponents extends ComponentSpecSubComponentMap = ComponentSpecSubComponentMap,
> {
  data: TData;
  lego: LegoPrimitiveRegistry;
  components: TUserComponents;
  utilities?: ComponentSpecHostUtilities;
  callbacks?: ComponentSpecHostCallbacks;
  themeMode?: 'light' | 'dark';
}

/** Creates the canonical host-supplied Lego primitive registry backed by `ComputeSurfaceProps` and `ComputeRowProps`. */
export function CreateLegoPrimitiveRegistry(): LegoPrimitiveRegistry {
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
  };
}

/**
 * Builds `ComponentSpecLegoHostProps` where `lego` is always host-controlled and never
 * overridable by colliding entries inside `components` (e.g. a user sub-component named `Surface` or `Row`).
 */
export function CreateComponentSpecLegoHostProps<
  TData,
  TUserComponents extends ComponentSpecSubComponentMap = ComponentSpecSubComponentMap,
>(options: {
  Data: TData;
  Components?: TUserComponents;
  Utilities?: ComponentSpecHostUtilities;
  Callbacks?: ComponentSpecHostCallbacks;
  ThemeMode?: 'light' | 'dark';
}): ComponentSpecLegoHostProps<TData, TUserComponents> {
  return {
    data: options.Data,
    lego: CreateLegoPrimitiveRegistry(),
    components: (options.Components ?? {}) as TUserComponents,
    utilities: options.Utilities,
    callbacks: options.Callbacks,
    themeMode: options.ThemeMode,
  };
}
