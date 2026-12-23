/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core` Golden Layout tree editor.
 */

import type { ResolvedLayoutConfig } from 'golden-layout';
import {
    DescribePath as CoreDescribePath,
    FindPanelPath as CoreFindPanelPath,
    InsertPanel as CoreInsertPanel,
    LayoutEditError as CoreLayoutEditError,
    MovePanel as CoreMovePanel,
    PANEL_PLACEMENTS as CORE_PANEL_PLACEMENTS,
    RemovePanelFromLayout as CoreRemovePanelFromLayout,
    ResizePanel as CoreResizePanel,
    SimplifyLayout as CoreSimplifyLayout,
    SwapPanels as CoreSwapPanels,
    type GoldenLayoutConfigLike,
    type LayoutPathStep as CoreLayoutPathStep,
    type PanelPlacement as CorePanelPlacement,
    type PanelPosition as CorePanelPosition,
    type SimplifiedLayoutNode as CoreSimplifiedLayoutNode,
} from '@memberjunction/dashboards-core';
import type { DashboardPanel } from './dashboard-types';

export const PANEL_PLACEMENTS = CORE_PANEL_PLACEMENTS;
export type PanelPlacement = CorePanelPlacement;
export type PanelPosition = CorePanelPosition;
export type LayoutPathStep = CoreLayoutPathStep;
export type SimplifiedLayoutNode = CoreSimplifiedLayoutNode;

export class LayoutEditError extends CoreLayoutEditError {}

export function FindPanelPath(layout: ResolvedLayoutConfig | null, panelId: string): LayoutPathStep[] | null {
    return CoreFindPanelPath(layout as unknown as GoldenLayoutConfigLike | null, panelId);
}

export function DescribePath(path: LayoutPathStep[]): string {
    return CoreDescribePath(path);
}

export function InsertPanel(layout: ResolvedLayoutConfig | null, panel: DashboardPanel, position: PanelPosition): ResolvedLayoutConfig {
    try {
        return CoreInsertPanel(layout as unknown as GoldenLayoutConfigLike | null, panel, position) as unknown as ResolvedLayoutConfig;
    } catch (err) {
        if (err instanceof CoreLayoutEditError) throw new LayoutEditError(err.message);
        throw err;
    }
}

export function RemovePanelFromLayout(layout: ResolvedLayoutConfig | null, panelId: string): ResolvedLayoutConfig {
    try {
        return CoreRemovePanelFromLayout(layout as unknown as GoldenLayoutConfigLike | null, panelId) as unknown as ResolvedLayoutConfig;
    } catch (err) {
        if (err instanceof CoreLayoutEditError) throw new LayoutEditError(err.message);
        throw err;
    }
}

export function MovePanel(layout: ResolvedLayoutConfig | null, panelId: string, position: PanelPosition): ResolvedLayoutConfig {
    try {
        return CoreMovePanel(layout as unknown as GoldenLayoutConfigLike | null, panelId, position) as unknown as ResolvedLayoutConfig;
    } catch (err) {
        if (err instanceof CoreLayoutEditError) throw new LayoutEditError(err.message);
        throw err;
    }
}

export function SwapPanels(layout: ResolvedLayoutConfig | null, panelIdA: string, panelIdB: string): ResolvedLayoutConfig {
    try {
        return CoreSwapPanels(layout as unknown as GoldenLayoutConfigLike | null, panelIdA, panelIdB) as unknown as ResolvedLayoutConfig;
    } catch (err) {
        if (err instanceof CoreLayoutEditError) throw new LayoutEditError(err.message);
        throw err;
    }
}

export function ResizePanel(
    layout: ResolvedLayoutConfig | null,
    panelId: string,
    size: { widthPct?: number; heightPct?: number },
): ResolvedLayoutConfig {
    try {
        return CoreResizePanel(layout as unknown as GoldenLayoutConfigLike | null, panelId, size) as unknown as ResolvedLayoutConfig;
    } catch (err) {
        if (err instanceof CoreLayoutEditError) throw new LayoutEditError(err.message);
        throw err;
    }
}

export function SimplifyLayout(layout: ResolvedLayoutConfig | null): SimplifiedLayoutNode | null {
    return CoreSimplifyLayout(layout as unknown as GoldenLayoutConfigLike | null);
}
