/**
 * @fileoverview Canonical host registries for `props.primitives` (`L1R`) and
 * `props.displays` (`L1R` + `L2R` + `L3R`) shared across `@memberjunction/ng-react`
 * in-realm and iframe-opaque hosts.
 * @module @memberjunction/ng-react/displays
 */

import type * as ReactNS from 'react';
import {
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  Exportable,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  RecordCard,
  TimelineFeed,
  TreeView,
  WordCloud,
} from '@memberjunction/display-react';
import {
  ALL_DISPLAY_COMPONENT_NAMES,
  CreateMJDisplayRegistry,
  UI_PRIMITIVE_COMPONENT_NAMES,
  type DisplayComponentFn,
  type DisplayReactRuntime,
  type MJDisplayRegistry,
  type PureDisplayWidgetMap,
} from '@memberjunction/react-runtime';
import {
  CreateUIPrimitiveRegistry,
  type UIPrimitiveRegistry,
} from '@memberjunction/ui-primitives-core/component-spec';

let cachedPrimitiveRegistry: UIPrimitiveRegistry | null = null;
const displayRegistryCache = new WeakMap<object, MJDisplayRegistry>();
const hostUIBundleCache = new WeakMap<object, { primitives: UIPrimitiveRegistry; displays: MJDisplayRegistry }>();

/**
 * Builds (and caches) the host-controlled `props.primitives` registry sourced directly from
 * `@memberjunction/ui-primitives-core/component-spec`.
 */
export function BuildHostPrimitiveRegistry(): UIPrimitiveRegistry {
  if (!cachedPrimitiveRegistry) {
    cachedPrimitiveRegistry = CreateUIPrimitiveRegistry();
  }
  return cachedPrimitiveRegistry;
}

/**
 * Returns the 15 pure L1R display widget components (all 13 built-in modalities plus
 * `RecordCard` and `TreeView`) sourced directly from `@memberjunction/display-react`.
 */
export function BuildPureDisplayWidgetMap(): PureDisplayWidgetMap {
  return Object.freeze({
    DataGrid: DataGrid as unknown as DisplayComponentFn,
    CardGallery: CardGallery as unknown as DisplayComponentFn,
    KanbanBoard: KanbanBoard as unknown as DisplayComponentFn,
    ChartDisplay: ChartDisplay as unknown as DisplayComponentFn,
    PivotTable: PivotTable as unknown as DisplayComponentFn,
    TimelineFeed: TimelineFeed as unknown as DisplayComponentFn,
    GanttChart: GanttChart as unknown as DisplayComponentFn,
    CalendarDisplay: CalendarDisplay as unknown as DisplayComponentFn,
    MapDisplay: MapDisplay as unknown as DisplayComponentFn,
    ClusterScatter: ClusterScatter as unknown as DisplayComponentFn,
    WordCloud: WordCloud as unknown as DisplayComponentFn,
    GraphDisplay: GraphDisplay as unknown as DisplayComponentFn,
    HierarchyTree: HierarchyTree as unknown as DisplayComponentFn,
    TreeView: TreeView as unknown as DisplayComponentFn,
    RecordCard: RecordCard as unknown as DisplayComponentFn,
    Exportable: Exportable as unknown as DisplayComponentFn,
  });
}

/** React module or minimal hook runtime accepted by host display registry builders. */
export type HostReactModule = typeof ReactNS | DisplayReactRuntime;

/**
 * Builds (and caches per React runtime instance) the complete host-controlled `props.displays`
 * registry containing all 13 pure L1R display widgets (+ `RecordCard` & `TreeView`) plus
 * MJ-aware `<DataViewer>` (`L2R`), `<UserViewViewer>` (`L3R`), and `<QueryViewer>` (`L3R`).
 *
 * Caching per `reactLib` via `WeakMap` guarantees stable component function identity across
 * re-renders (theme changes, `SavedUserSettings` updates, `Refresh`) so React never remounts
 * viewer subtrees unnecessarily.
 */
export function BuildHostDisplayRegistry(reactLib: HostReactModule): MJDisplayRegistry {
  const key = reactLib as object;
  const existing = displayRegistryCache.get(key);
  if (existing) {
    return existing;
  }
  const registry = CreateMJDisplayRegistry(reactLib as DisplayReactRuntime, BuildPureDisplayWidgetMap());
  displayRegistryCache.set(key, registry);
  return registry;
}

/**
 * Returns the canonical list of primitive names injected by the host on `props.primitives`.
 */
export function GetInjectedPrimitiveNames(): readonly string[] {
  return UI_PRIMITIVE_COMPONENT_NAMES;
}

/**
 * Returns the canonical list of display names injected by the host on `props.displays`.
 */
export function GetInjectedDisplayNames(): readonly string[] {
  return ALL_DISPLAY_COMPONENT_NAMES;
}

/**
 * Builds (and caches per React runtime instance) the host-isolated `primitives` + `displays`
 * prop bundle shared between in-realm rendering and iframe-opaque sandbox bootstraps so user
 * `components` entries can never shadow host primitives or display widgets.
 */
export function CreateHostUIBundle(reactLib: HostReactModule): {
  primitives: UIPrimitiveRegistry;
  displays: MJDisplayRegistry;
} {
  const key = reactLib as object;
  const existing = hostUIBundleCache.get(key);
  if (existing) {
    return existing;
  }
  const bundle = Object.freeze({
    primitives: BuildHostPrimitiveRegistry(),
    displays: BuildHostDisplayRegistry(reactLib),
  });
  hostUIBundleCache.set(key, bundle);
  return bundle;
}
