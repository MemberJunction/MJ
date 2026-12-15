/**
 * @fileoverview Type definitions for server-rendered SVG visualizations.
 * These types support the MemberJunction infographic system and provide
 * consistent interfaces across all visualization actions.
 *
 * @module @memberjunction/actions-core/visualization
 * @since 2.107.0
 */

import { ActionResultSimple } from '@memberjunction/actions-base';

/**
 * ViewBox configuration for SVG canvas dimensions and padding
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ViewBox {
    /** Final pixel width of the SVG */
    width: number;
    /** Final pixel height of the SVG */
    height: number;
    /** Padding around content (uniform or per-side) */
    padding?: number | { top?: number; right?: number; bottom?: number; left?: number };
}

/**
 * Font specification for text rendering
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FontSpec {
    /** Font family stack (e.g., 'Inter, Arial, sans-serif') */
    family?: string;
    /** Font size in pixels (default: 12-14) */
    size?: number;
    /** Font weight (400, 600, 'bold', etc.) */
    weight?: number | string;
    /** Line height in em units */
    lineHeight?: number;
}

/**
 * Color palette configuration
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type Palette =
    | { type: 'named'; name: 'mjDefault' | 'gray' | 'pastel' | 'highContrast' }
    | {
          type: 'manual';
          background?: string;
          foreground?: string;
          categorical?: string[];
          sequential?: string[];
      };

/**
 * Branding and visual identity configuration
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface Branding {
    /** Color palette to use */
    palette?: Palette;
    /** Font specification */
    font?: FontSpec;
    /** Optional logo SVG snippet to place in corner */
    logoSvg?: string;
    /** Optional watermark text */
    watermarkText?: string;
}

/**
 * Accessibility configuration for WCAG compliance
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface Accessibility {
    /** Title for <title> element */
    title?: string;
    /** Description for <desc> element */
    desc?: string;
    /** ARIA role for root SVG */
    ariaRole?: 'img' | 'graphics-document';
    /** Include data table for screen readers */
    includeDataTable?: boolean;
}

/**
 * Animation configuration (primarily for web display)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnimationOptions {
    /** Enable animations (default: false for print-first) */
    enabled?: boolean;
    /** Prefer CSS animations over inline JS */
    preferCSS?: boolean;
    /** Animation duration in milliseconds */
    durationMs?: number;
    /** Easing function */
    ease?: 'linear' | 'ease' | 'ease-in' | 'ease-out' | 'ease-in-out';
    /** Stagger delay between items in milliseconds */
    staggerMs?: number;
}

/**
 * Interactivity configuration (requires inline JS)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface InteractivityOptions {
    /** Enable interactivity (default: false) */
    enabled?: boolean;
    /** Show tooltips on hover */
    tooltips?: boolean;
    /** Enable expand/collapse for trees */
    expandCollapse?: boolean;
    /** Enable pan and zoom */
    panZoom?: boolean;
    /** Minimum zoom scale (default: 0.5) */
    panZoomMinScale?: number;
    /** Maximum zoom scale (default: 3) */
    panZoomMaxScale?: number;
    /** Show zoom control buttons (default: false) */
    panZoomShowControls?: boolean;
    /** Highlight connected nodes on hover (network graphs) */
    highlightConnected?: boolean;
}

/**
 * Export and rendering controls
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ExportControls {
    /** Inline CSS in <style> tag (default: true) */
    embedCSS?: boolean;
    /** Inline JavaScript in <script> tag (default: false) */
    embedJS?: boolean;
    /** Prefix for element IDs to ensure uniqueness */
    idPrefix?: string;
    /** Seed for deterministic random layouts */
    seed?: number;
    /** Wrap SVG in scrollable HTML container */
    wrapWithContainer?: boolean;
    /** Maximum container width (default: 1200) */
    maxContainerWidth?: number;
    /** Maximum container height (default: 800) */
    maxContainerHeight?: number;
}

/**
 * Base configuration shared by all SVG actions
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ActionBase {
    /** ViewBox dimensions and padding */
    viewBox: ViewBox;
    /** Branding and visual identity */
    branding?: Branding;
    /** Accessibility configuration */
    a11y?: Accessibility;
    /** Animation options */
    animation?: AnimationOptions;
    /** Interactivity options */
    interactivity?: InteractivityOptions;
    /** Export controls */
    export?: ExportControls;
    /** Pass-through metadata for tracing/debugging */
    meta?: Record<string, unknown>;
}

/**
 * Standardized result from SVG actions
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SVGActionResult extends ActionResultSimple {
    /** SVG XML string ready to embed */
    svg?: string;
    /** Width in pixels */
    width?: number;
    /** Height in pixels */
    height?: number;
    /** Warnings about rendering issues */
    warnings?: string[];
    /** Diagnostic information */
    diagnostics?: Record<string, unknown>;
}

// ============================================================================
// DIAGRAM-SPECIFIC TYPES
// ============================================================================

/**
 * Types of nodes in flowcharts
 */
export type FlowNodeKind = 'start' | 'end' | 'process' | 'decision' | 'input' | 'output' | 'subprocess';

/**
 * Node in a flowchart
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FlowNode {
    /** Unique node identifier */
    id: string;
    /** Node type/shape */
    kind: FlowNodeKind;
    /** Display label */
    label: string;
    /** Optional note/description */
    note?: string;
    /** Optional icon SVG */
    icon?: string;
    /** Override width (auto-calculated if not provided) */
    width?: number;
    /** Override height (auto-calculated if not provided) */
    height?: number;
}

/**
 * Edge connecting flowchart nodes
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FlowEdge {
    /** Source node ID */
    from: string;
    /** Target node ID */
    to: string;
    /** Optional edge label */
    label?: string;
    /** Render as dashed line */
    dashed?: boolean;
}

/**
 * Layout configuration for flowcharts
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FlowLayout {
    /** Layout direction */
    direction?: 'TB' | 'LR' | 'RL' | 'BT';
    /** Vertical spacing between ranks */
    rankSep?: number;
    /** Horizontal spacing between nodes */
    nodeSep?: number;
}

/**
 * Node in an org chart
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OrgNode {
    /** Unique node identifier */
    id: string;
    /** Person/position name */
    label: string;
    /** Job title/role */
    role?: string;
    /** Avatar URL (data URI or omitted) */
    avatarUrl?: string;
    /** Child nodes in hierarchy */
    children?: OrgNode[];
    /** Highlight this node */
    highlight?: boolean;
}

/**
 * Attribute in an entity
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERAttribute {
    /** Attribute name */
    name: string;
    /** Data type */
    type?: string;
    /** Primary key indicator */
    pk?: boolean;
    /** Foreign key indicator */
    fk?: boolean;
}

/**
 * Table/Entity in ER diagram
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERTable {
    /** Unique table identifier */
    id: string;
    /** Table display name */
    name: string;
    /** Table attributes/columns */
    attrs: ERAttribute[];
}

/**
 * Relationship between entities
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERRelation {
    /** Source table ID */
    from: string;
    /** Target table ID */
    to: string;
    /** Relationship cardinality */
    label?: '1-1' | '1-N' | 'N-M';
}

// ============================================================================
// WORD CLOUD TYPES
// ============================================================================

/**
 * Word with weight for cloud/tag visualization
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface WordItem {
    /** The word/term */
    text: string;
    /** Weight/frequency/importance */
    weight: number;
}

/**
 * Word cloud layout configuration
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CloudLayout {
    /** Rotation strategy */
    rotate?: 'none' | 'few' | 'mixed';
    /** Padding between words */
    padding?: number;
    /** Spiral algorithm type */
    spiral?: 'archimedean' | 'rectangular';
    /** Minimum font size */
    minFont?: number;
    /** Maximum font size */
    maxFont?: number;
}

// ============================================================================
// NETWORK/GRAPH TYPES
// ============================================================================

/**
 * Node in a network graph
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GraphNode {
    /** Unique node identifier */
    id: string;
    /** Display label */
    label?: string;
    /** Group/category for coloring */
    group?: string;
    /** Node size (auto-calculated if not provided) */
    size?: number;
}

/**
 * Edge connecting graph nodes
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GraphEdge {
    /** Optional edge identifier */
    id?: string;
    /** Source node ID */
    source: string;
    /** Target node ID */
    target: string;
    /** Edge weight/strength */
    weight?: number;
    /** Directed edge (arrow) */
    directed?: boolean;
}

/**
 * Network layout type
 */
export type NetworkLayoutType = 'force' | 'radial' | 'tree' | 'grid';

/**
 * Physics simulation parameters for force-directed layouts
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PhysicsParams {
    /** Charge/repulsion strength (negative = repel) */
    charge?: number;
    /** Ideal distance between connected nodes */
    linkDistance?: number;
    /** Number of simulation iterations */
    iterations?: number;
}

/**
 * Decision tree node (hierarchical)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DecisionNode {
    /** Unique node identifier */
    id: string;
    /** Node label */
    label: string;
    /** Optional value/probability */
    value?: number;
    /** Child nodes in tree */
    children?: DecisionNode[];
    /** Collapsed state (if interactivity enabled) */
    collapsed?: boolean;
    /** Optional note */
    note?: string;
}

/**
 * Node shape for decision trees
 */
export type NodeShape = 'rect' | 'circle' | 'pill';
