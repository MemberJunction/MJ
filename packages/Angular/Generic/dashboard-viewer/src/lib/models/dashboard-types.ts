/**
 * Angular-layer dashboard configuration types & utilities delegating pure runtime logic to
 * `@memberjunction/dashboards-core` while preserving Golden Layout's `ResolvedLayoutConfig` typing.
 */

import type { ResolvedLayoutConfig } from 'golden-layout';
import {
    CreateDefaultDashboardConfig as CoreCreateDefaultDashboardConfig,
    DEFAULT_DASHBOARD_SETTINGS as CORE_DEFAULT_DASHBOARD_SETTINGS,
    ExtractPanelsFromLayout as CoreExtractPanelsFromLayout,
    FindPanelInLayout as CoreFindPanelInLayout,
    GeneratePanelId as CoreGeneratePanelId,
    ResolveDashboardLayoutMode as CoreResolveDashboardLayoutMode,
    type BaseNavRequest as CoreBaseNavRequest,
    type DashboardLayoutMode as CoreDashboardLayoutMode,
    type DashboardNavRequest as CoreDashboardNavRequest,
    type DashboardNavRequestEvent as CoreDashboardNavRequestEvent,
    type DashboardPanel as CoreDashboardPanel,
    type DashboardSettings as CoreDashboardSettings,
    type GoldenLayoutConfigLike,
    type OpenApplicationNavRequest as CoreOpenApplicationNavRequest,
    type OpenDashboardNavRequest as CoreOpenDashboardNavRequest,
    type OpenEntityRecordNavRequest as CoreOpenEntityRecordNavRequest,
    type OpenNavItemNavRequest as CoreOpenNavItemNavRequest,
    type OpenQueryNavRequest as CoreOpenQueryNavRequest,
    type PanelConfig as CorePanelConfig,
    type PanelInteractionEvent as CorePanelInteractionEvent,
    type ValidationError as CoreValidationError,
    type ValidationResult as CoreValidationResult,
    type ValidationWarning as CoreValidationWarning,
} from '@memberjunction/dashboards-core';
import type { DashboardProperty, DashboardWire } from './dashboard-properties';
import type { CardGridLayoutConfig } from './card-grid-layout';

export type DashboardLayoutMode = CoreDashboardLayoutMode;
export type DashboardSettings = CoreDashboardSettings;
export type DashboardPanel = CoreDashboardPanel;
export type PanelConfig = CorePanelConfig;
export type PanelInteractionEvent = CorePanelInteractionEvent;
export type DashboardNavRequest = CoreDashboardNavRequest;
export type BaseNavRequest = CoreBaseNavRequest;
export type OpenEntityRecordNavRequest = CoreOpenEntityRecordNavRequest;
export type OpenDashboardNavRequest = CoreOpenDashboardNavRequest;
export type OpenQueryNavRequest = CoreOpenQueryNavRequest;
export type OpenApplicationNavRequest = CoreOpenApplicationNavRequest;
export type OpenNavItemNavRequest = CoreOpenNavItemNavRequest;
export type DashboardNavRequestEvent = CoreDashboardNavRequestEvent;
export type ValidationResult = CoreValidationResult;
export type ValidationError = CoreValidationError;
export type ValidationWarning = CoreValidationWarning;

/** Root configuration for a dashboard stored in `Dashboard.UIConfigDetails`. */
export interface DashboardConfig {
    layout: ResolvedLayoutConfig | null; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    layoutMode?: DashboardLayoutMode; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    cardGrid?: CardGridLayoutConfig; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    settings: DashboardSettings; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    BoundEntityName?: string;
    Properties?: DashboardProperty[];
    Wires?: DashboardWire[];
}

export interface DashboardConfigChangedEvent {
    config: DashboardConfig; // case-violation-ok-legacy-back-compat: matches existing event contract
    changeType: 'panel-added' | 'panel-removed' | 'panel-config' | 'layout' | 'settings'; // case-violation-ok-legacy-back-compat: matches existing event contract
}

export interface LayoutChangedEvent {
    layout: ResolvedLayoutConfig; // case-violation-ok-legacy-back-compat: matches existing event contract
    changeType: 'resize' | 'move' | 'stack' | 'close' | 'maximize'; // case-violation-ok-legacy-back-compat: matches existing event contract
}

export const DEFAULT_DASHBOARD_SETTINGS: DashboardSettings = { ...CORE_DEFAULT_DASHBOARD_SETTINGS };

export function ResolveDashboardLayoutMode(config: DashboardConfig | null | undefined): DashboardLayoutMode {
    return CoreResolveDashboardLayoutMode(config as unknown as Parameters<typeof CoreResolveDashboardLayoutMode>[0]);
}

export function CreateDefaultDashboardConfig(): DashboardConfig {
    return CoreCreateDefaultDashboardConfig() as unknown as DashboardConfig;
}

/** @deprecated Use {@link CreateDefaultDashboardConfig}. */
export function createDefaultDashboardConfig(): DashboardConfig {
    return CreateDefaultDashboardConfig();
}

export function GeneratePanelId(): string {
    return CoreGeneratePanelId();
}

/** @deprecated Use {@link GeneratePanelId}. */
export function generatePanelId(): string {
    return GeneratePanelId();
}

export function ExtractPanelsFromLayout(layout: ResolvedLayoutConfig | null): DashboardPanel[] {
    return CoreExtractPanelsFromLayout(layout as unknown as GoldenLayoutConfigLike | null);
}

/** @deprecated Use {@link ExtractPanelsFromLayout}. */
export function extractPanelsFromLayout(layout: ResolvedLayoutConfig | null): DashboardPanel[] {
    return ExtractPanelsFromLayout(layout);
}

export function FindPanelInLayout(layout: ResolvedLayoutConfig | null, panelId: string): DashboardPanel | null {
    return CoreFindPanelInLayout(layout as unknown as GoldenLayoutConfigLike | null, panelId);
}

/** @deprecated Use {@link FindPanelInLayout}. */
export function findPanelInLayout(layout: ResolvedLayoutConfig | null, panelId: string): DashboardPanel | null {
    return FindPanelInLayout(layout, panelId);
}
