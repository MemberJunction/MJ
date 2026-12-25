/**
 * @fileoverview Framework-agnostic types and helpers for MemberJunction metadata-driven dashboards.
 * Zero DOM, zero Angular, zero runtime `golden-layout` import (structural layout shapes match
 * Golden Layout 2.x `ResolvedLayoutConfig` directly so web hosts stay 100% compatible).
 */

import type { DashboardProperty, DashboardWire } from './dashboard-properties.js';
import type { CardGridLayoutConfig } from './card-grid-layout.js';

// ========================================
// Pure-TS Structural Golden Layout Types
// ========================================

/** Structural Golden Layout node shape (pure TS, zero runtime `golden-layout` import). */
export interface GoldenLayoutItemNode {
    type?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    content?: GoldenLayoutItemNode[]; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    size?: number; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    sizeUnit?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    minSizeUnit?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    id?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    isClosable?: boolean; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    maximised?: boolean; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    activeItemIndex?: number; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    reorderEnabled?: boolean; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    title?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    componentType?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    componentName?: string; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
    componentState?: unknown; // case-violation-ok-legacy-back-compat: matches Golden Layout JSON schema
}

/** Structural Golden Layout saved/resolved configuration shape (pure TS, zero DOM). */
export interface GoldenLayoutConfigLike {
    root?: GoldenLayoutItemNode; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
    openPopouts?: unknown[]; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
    settings?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
    dimensions?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
    header?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
    resolved?: boolean; // case-violation-ok-legacy-back-compat: matches Golden Layout ResolvedLayoutConfig
}

/**
 * Creates a default empty Golden Layout resolved config object matching Golden Layout 2.x's
 * `ResolvedLayoutConfig.createDefault()` without importing `golden-layout` at runtime.
 */
export function CreateDefaultGoldenLayoutConfig(): GoldenLayoutConfigLike {
    return {
        root: undefined,
        openPopouts: [],
        settings: {
            constrainDragToContainer: true,
            reorderEnabled: true,
            popoutWholeStack: false,
            blockedPopoutsThrowError: true,
            closePopoutsOnUnload: true,
            responsiveMode: 'none',
            tabOverlapAllowance: 0,
            reorderOnTabMenuClick: true,
            tabControlOffset: 10,
            popInOnClose: false,
        },
        dimensions: {
            borderWidth: 5,
            borderGrabWidth: 5,
            defaultMinItemHeight: 0,
            defaultMinItemHeightUnit: 'px',
            defaultMinItemWidth: 10,
            defaultMinItemWidthUnit: 'px',
            headerHeight: 20,
            dragProxyWidth: 300,
            dragProxyHeight: 200,
        },
        header: {
            show: 'top',
            popout: 'open in new window',
            dock: 'dock',
            close: 'close',
            maximise: 'maximise',
            minimise: 'minimise',
            tabDropdown: 'additional tabs',
        },
        resolved: true,
    };
}

// ========================================
// Dashboard Configuration
// ========================================

/**
 * Layout engine mode for a dashboard.
 * Defaults to `'golden-layout'` when omitted to preserve 100% backward compatibility.
 */
export type DashboardLayoutMode = 'golden-layout' | 'card-grid';

/**
 * Root configuration for a dashboard stored in `MJ: Dashboards.UIConfigDetails`.
 */
export interface DashboardConfig {
    /** Golden Layout configuration (native format for lossless persistence). */
    layout: GoldenLayoutConfigLike | null; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    /** Optional layout mode (`'golden-layout' | 'card-grid'`). Defaults to `'golden-layout'`. */
    layoutMode?: DashboardLayoutMode; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    /** Optional layered Card Grid layout configuration used when `layoutMode === 'card-grid'`. */
    cardGrid?: CardGridLayoutConfig; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    /** Dashboard-level settings (not per-panel). */
    settings: DashboardSettings; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    /**
     * Optional MJ entity name (`EntityInfo.Name`) binding this dashboard to a specific entity's
     * primary key (`CompositeKey`, supporting both single-column and composite primary keys).
     * Entity-bound dashboards are hidden from top-level galleries and Home pickers by default and
     * can be embedded inside Grid Row Expansion panels or previewed via the generic Entity Record Picker.
     */
    BoundEntityName?: string;
    /** Dashboard properties shared across parts. */
    Properties?: DashboardProperty[];
    /** Wires: a part's event sets a dashboard property. */
    Wires?: DashboardWire[];
}

/**
 * Resolves the effective layout mode for a {@link DashboardConfig}, defaulting to `'golden-layout'`.
 */
export function ResolveDashboardLayoutMode(config: DashboardConfig | null | undefined): DashboardLayoutMode {
    return config?.layoutMode === 'card-grid' ? 'card-grid' : 'golden-layout';
}

/** Dashboard-level settings. */
export interface DashboardSettings {
    theme: 'light' | 'dark'; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    showHeaders: boolean; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    enablePopout: boolean; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    enableMaximize: boolean; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    enableDragDrop: boolean; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    enableResize: boolean; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
}

/** Default dashboard settings. */
export const DEFAULT_DASHBOARD_SETTINGS: DashboardSettings = {
    theme: 'light',
    showHeaders: true,
    enablePopout: false,
    enableMaximize: true,
    enableDragDrop: true,
    enableResize: true,
};

// ========================================
// Panel Configuration
// ========================================

/** Complete panel data stored in Golden Layout's `componentState`. */
export interface DashboardPanel {
    id: string; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    title: string; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    icon?: string; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    partTypeId: string; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    config: PanelConfig; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    state?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
}

/** Generic panel configuration interface. */
export interface PanelConfig {
    type: string; // case-violation-ok-legacy-back-compat: persisted UIConfigDetails JSON schema
    [key: string]: unknown;
}

// ========================================
// Events
// ========================================

/** Event emitted when a panel interacts with content. */
export interface PanelInteractionEvent {
    panelId: string; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
    interactionType: 'record-select' | 'record-open' | 'entity-link' | 'query-execute' | 'custom'; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
    payload: Record<string, unknown>; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
}

/** Event emitted when dashboard configuration changes. */
export interface DashboardConfigChangedEvent {
    config: DashboardConfig; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
    changeType: 'panel-added' | 'panel-removed' | 'panel-config' | 'layout' | 'settings'; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
}

/** Event emitted when Golden Layout changes (resize, move, etc.). */
export interface LayoutChangedEvent {
    layout: GoldenLayoutConfigLike; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
    changeType: 'resize' | 'move' | 'stack' | 'close' | 'maximize'; // case-violation-ok-legacy-back-compat: matches existing dashboard event payload
}

// ========================================
// Navigation Request Events
// ========================================

/** Union type for all navigation requests emitted by dashboard parts. */
export type DashboardNavRequest =
    | OpenEntityRecordNavRequest
    | OpenDashboardNavRequest
    | OpenQueryNavRequest
    | OpenApplicationNavRequest
    | OpenNavItemNavRequest;

/** Base interface for navigation requests. */
export interface BaseNavRequest {
    type: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    sourcePanelId: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    openInNewTab?: boolean; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Request to open a specific entity record by entity name and ID. */
export interface OpenEntityRecordNavRequest extends BaseNavRequest {
    type: 'OpenEntityRecord'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    entityName: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    recordId: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    mode?: 'view' | 'edit'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Request to navigate to another dashboard. */
export interface OpenDashboardNavRequest extends BaseNavRequest {
    type: 'OpenDashboard'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    dashboardId: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    categoryId?: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Request to navigate to a query. */
export interface OpenQueryNavRequest extends BaseNavRequest {
    type: 'OpenQuery'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    queryId: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    parameters?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    autoExecute?: boolean; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Request to navigate to another application. */
export interface OpenApplicationNavRequest extends BaseNavRequest {
    type: 'OpenApplication'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    applicationId: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    resourceName?: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Request to navigate to a specific nav item within an application. */
export interface OpenNavItemNavRequest extends BaseNavRequest {
    type: 'OpenNavItem'; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    appName?: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    navItemName: string; // case-violation-ok-legacy-back-compat: matches existing nav request schema
    queryParams?: Record<string, string>; // case-violation-ok-legacy-back-compat: matches existing nav request schema
}

/** Event wrapper for navigation requests emitted from dashboard parts. */
export interface DashboardNavRequestEvent {
    request: DashboardNavRequest; // case-violation-ok-legacy-back-compat: matches existing nav request event
    panel: DashboardPanel; // case-violation-ok-legacy-back-compat: matches existing nav request event
}

// ========================================
// Validation
// ========================================

/** Result of configuration validation. */
export interface ValidationResult {
    valid: boolean; // case-violation-ok-legacy-back-compat: matches existing validation shape
    errors: ValidationError[]; // case-violation-ok-legacy-back-compat: matches existing validation shape
    warnings: ValidationWarning[]; // case-violation-ok-legacy-back-compat: matches existing validation shape
}

export interface ValidationError {
    field: string; // case-violation-ok-legacy-back-compat: matches existing validation shape
    message: string; // case-violation-ok-legacy-back-compat: matches existing validation shape
}

export interface ValidationWarning {
    field: string; // case-violation-ok-legacy-back-compat: matches existing validation shape
    message: string; // case-violation-ok-legacy-back-compat: matches existing validation shape
}

// ========================================
// Utility Functions
// ========================================

/** Creates a default dashboard configuration with empty layout. */
export function CreateDefaultDashboardConfig(): DashboardConfig {
    return {
        layout: null,
        settings: { ...DEFAULT_DASHBOARD_SETTINGS },
    };
}

/** Generates a unique panel ID. */
export function GeneratePanelId(): string {
    return `panel-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Extracts all panels from a Golden Layout config.
 * Walks the layout tree and extracts `DashboardPanel` from each component's `componentState`.
 */
export function ExtractPanelsFromLayout(layout: GoldenLayoutConfigLike | null | undefined): DashboardPanel[] {
    if (!layout?.root) {
        return [];
    }

    const panels: DashboardPanel[] = [];

    const extractFromNode = (node: GoldenLayoutItemNode | undefined): void => {
        if (!node) return;

        if (node.type === 'component') {
            const state = node.componentState as DashboardPanel | undefined;
            if (state?.id) {
                panels.push(state);
            }
        }

        if (Array.isArray(node.content)) {
            for (const child of node.content) {
                extractFromNode(child);
            }
        }
    };

    extractFromNode(layout.root);
    return panels;
}

/** Finds a panel in the Golden Layout tree by ID. */
export function FindPanelInLayout(layout: GoldenLayoutConfigLike | null | undefined, panelId: string): DashboardPanel | null {
    const panels = ExtractPanelsFromLayout(layout);
    return panels.find(p => p.id === panelId) || null;
}
