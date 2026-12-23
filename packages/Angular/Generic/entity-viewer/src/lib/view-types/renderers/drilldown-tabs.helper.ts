/**
 * Thin delegation shim over canonical L0 `@memberjunction/display-core` drilldown-tabs engine.
 */
import {
  BuildDrilldownTabId as CoreBuildDrilldownTabId,
  ClampDrilldownSplitSize as CoreClampDrilldownSplitSize,
  CloseDrilldownTab as CoreCloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE as CORE_DEFAULT_SPLIT_SIZE,
  MAX_DRILLDOWN_SPLIT_SIZE as CORE_MAX_SPLIT_SIZE,
  MIN_DRILLDOWN_SPLIT_SIZE as CORE_MIN_SPLIT_SIZE,
  NormalizePersistedDrilldownTabs as CoreNormalizePersistedDrilldownTabs,
  OpenOrFocusDrilldownTab as CoreOpenOrFocusDrilldownTab,
  ResolveActiveDrilldownTabId as CoreResolveActiveDrilldownTabId,
  type CloseDrilldownTabResult as CoreCloseDrilldownTabResult,
  type DrilldownTabPredicate as CoreDrilldownTabPredicate,
  type HydratedDrilldownTab as CoreHydratedDrilldownTab,
  type OpenDrilldownTabResult as CoreOpenDrilldownTabResult,
  type PersistedDrilldownState as CorePersistedDrilldownState,
  type PersistedDrilldownTab as CorePersistedDrilldownTab,
} from '@memberjunction/display-core';

export const DEFAULT_DRILLDOWN_SPLIT_SIZE = CORE_DEFAULT_SPLIT_SIZE;
export const MIN_DRILLDOWN_SPLIT_SIZE = CORE_MIN_SPLIT_SIZE;
export const MAX_DRILLDOWN_SPLIT_SIZE = CORE_MAX_SPLIT_SIZE;

export type DrilldownTabPredicate = CoreDrilldownTabPredicate;
export type PersistedDrilldownTab = CorePersistedDrilldownTab;
export type HydratedDrilldownTab = CoreHydratedDrilldownTab;
export type PersistedDrilldownState = CorePersistedDrilldownState;
export type OpenDrilldownTabResult = CoreOpenDrilldownTabResult;
export type CloseDrilldownTabResult = CoreCloseDrilldownTabResult;

export function BuildDrilldownTabId(predicates: readonly DrilldownTabPredicate[]): string {
  return CoreBuildDrilldownTabId(predicates);
}

export function OpenOrFocusDrilldownTab(
  tabs: readonly PersistedDrilldownTab[],
  candidate: PersistedDrilldownTab,
): OpenDrilldownTabResult {
  return CoreOpenOrFocusDrilldownTab(tabs, candidate);
}

export function CloseDrilldownTab(
  tabs: readonly PersistedDrilldownTab[],
  activeTabId: string | null,
  tabIdToClose: string,
): CloseDrilldownTabResult {
  return CoreCloseDrilldownTab(tabs, activeTabId, tabIdToClose);
}

export function ClampDrilldownSplitSize(size: number | null | undefined): number {
  return CoreClampDrilldownSplitSize(size);
}

export function NormalizePersistedDrilldownTabs(raw: unknown): PersistedDrilldownTab[] {
  return CoreNormalizePersistedDrilldownTabs(raw);
}

export function ResolveActiveDrilldownTabId(
  tabs: readonly PersistedDrilldownTab[],
  preferredId: string | null | undefined,
): string | null {
  return CoreResolveActiveDrilldownTabId(tabs, preferredId);
}
