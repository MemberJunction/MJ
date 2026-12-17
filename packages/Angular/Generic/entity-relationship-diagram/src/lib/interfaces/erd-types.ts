/**
 * Generic ERD Types for the Entity Relationship Diagram component.
 * These types are designed to be framework-agnostic and can work with any data source.
 */

/**
 * Represents a field in an ERD node (entity).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDField {
  /** Unique identifier for the field */
  id: string;
  /** Display name of the field */
  name: string;
  /** Data type of the field (e.g., 'string', 'int', 'uuid') */
  type?: string;
  /** Whether this field is a primary key */
  isPrimaryKey: boolean;
  /** ID of the related node (for foreign keys) */
  relatedNodeId?: string;
  /** Name of the related node (for display purposes) */
  relatedNodeName?: string;
  /** Name of the field in the related node (for FK relationships) */
  relatedFieldName?: string;
  /** Optional description of the field */
  description?: string;
  /** Whether the field allows null values */
  allowsNull?: boolean;
  /** Default value for the field */
  defaultValue?: string;
  /** Maximum length (for string fields) */
  length?: number;
  /** Precision (for numeric fields) */
  precision?: number;
  /** Scale (for numeric fields) */
  scale?: number;
  /** Whether the field is virtual/computed */
  isVirtual?: boolean;
  /** Whether the field is auto-increment */
  autoIncrement?: boolean;
  /** Possible values for the field (for enums/dropdowns) */
  possibleValues?: ERDFieldValue[];
  /** Additional custom data */
  customData?: Record<string, unknown>;
}

/**
 * Represents a possible value for an ERD field (enum values, dropdown options, etc.)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDFieldValue {
  /** Unique identifier for the value */
  id?: string;
  /** The actual value */
  value: string;
  /** Code representation (may differ from value) */
  code?: string;
  /** Description of what this value means */
  description?: string;
  /** Sort order */
  sequence?: number;
}

/**
 * Represents a node (entity/table) in the ERD.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNode {
  /** Unique identifier for the node */
  id: string;
  /** Display name of the node */
  name: string;
  /** Optional schema/namespace name */
  schemaName?: string;
  /** Optional description */
  description?: string;
  /** Status of the node (e.g., 'Active', 'Deprecated') */
  status?: string;
  /** Base table name (if different from display name) */
  baseTable?: string;
  /** All fields in this node */
  fields: ERDField[];
  /** Additional custom data that can be used by the consumer */
  customData?: Record<string, unknown>;
}

/**
 * Represents a link (relationship) between two nodes in the ERD.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDLink {
  /** ID of the source node */
  sourceNodeId: string;
  /** ID of the target node */
  targetNodeId: string;
  /** The field that creates this relationship (usually the FK field) */
  sourceField: ERDField;
  /** The field in the target node (usually the PK field) */
  targetField?: ERDField;
  /** Whether this is a self-referencing relationship */
  isSelfReference: boolean;
  /** Relationship type (e.g., 'one-to-many', 'many-to-one') */
  relationshipType?: 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
  /** Optional label for the relationship */
  label?: string;
}

/**
 * Configuration options for the ERD diagram.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDConfig {
  /** Width of each node box in pixels */
  nodeWidth?: number;
  /** Base height of each node box in pixels */
  nodeBaseHeight?: number;
  /** Height per field in pixels */
  fieldHeight?: number;
  /** Maximum height of a node in pixels */
  maxNodeHeight?: number;
  /** Charge strength for force simulation (negative = repel) */
  chargeStrength?: number;
  /** Link distance for force simulation */
  linkDistance?: number;
  /** Collision radius padding */
  collisionPadding?: number;
  /** Whether to show field details in nodes (PK + FK rows). Defaults to true. */
  showFieldDetails?: boolean;
  /**
   * Whether to render all non-PK/non-FK fields as well.  When true, every field on
   * each node is rendered (PKs first, FKs next, then all other fields in declaration
   * order).  Use for "table card" style diagrams where users want to see every column.
   * Defaults to false (classic schema-relationship view: keys only).
   */
  showAllFields?: boolean;
  /** Whether to show relationship labels */
  showRelationshipLabels?: boolean;
  /** Whether to enable node dragging */
  enableDragging?: boolean;
  /** Whether to enable zoom/pan */
  enableZoom?: boolean;
  /** Initial zoom level */
  initialZoom?: number;
  /** Colors for different node states */
  colors?: ERDColorScheme;
}

/**
 * Color scheme for the ERD diagram.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDColorScheme {
  /** Background color for node rectangles */
  nodeBackground?: string;
  /** Border color for node rectangles */
  nodeBorder?: string;
  /** Header background color for nodes */
  nodeHeader?: string;
  /** Text color for node headers */
  nodeHeaderText?: string;
  /** Background color for primary key fields */
  primaryKeyBackground?: string;
  /** Text color for primary key fields */
  primaryKeyText?: string;
  /** Background color for foreign key fields */
  foreignKeyBackground?: string;
  /** Text color for foreign key fields */
  foreignKeyText?: string;
  /** Color for relationship links */
  linkColor?: string;
  /** Color for selected nodes */
  selectedBorder?: string;
  /** Color for highlighted nodes */
  highlightBorder?: string;
  /** Color for related nodes (when showing relationships) */
  relatedBorder?: string;
}

/**
 * Filter configuration for the ERD.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDFilter {
  /** Filter by schema name */
  schemaName?: string | null;
  /** Filter by node name (search) */
  nodeName?: string;
  /** Filter by node status */
  nodeStatus?: string | null;
  /** Filter by base table name (search) */
  baseTable?: string;
  /** Custom filter function */
  customFilter?: (node: ERDNode) => boolean;
}

/**
 * Event data for node selection events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeSelectionEvent {
  /** The selected node (null if deselected) */
  node: ERDNode | null;
  /** Previous selected node (null if none) */
  previousNode: ERDNode | null;
  /** Whether the consumer can cancel this selection */
  cancel: boolean;
}

/**
 * Event data for node click events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeClickEvent {
  /** The clicked node */
  node: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Whether to cancel default behavior (selection) */
  cancel: boolean;
}

/**
 * Event data for node double-click events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeDoubleClickEvent {
  /** The double-clicked node */
  node: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Whether to cancel default behavior */
  cancel: boolean;
}

/**
 * Event data for link click events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDLinkClickEvent {
  /** The clicked link */
  link: ERDLink;
  /** Source node */
  sourceNode: ERDNode;
  /** Target node */
  targetNode: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Whether to cancel default behavior */
  cancel: boolean;
}

/**
 * Event data for zoom change events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDZoomEvent {
  /** Current zoom level */
  zoomLevel: number;
  /** X translation */
  translateX: number;
  /** Y translation */
  translateY: number;
}

/**
 * State of the ERD diagram for saving/restoring.
 * Use with `getState()` and `setState()` methods for persistence.
 *
 * @example
 * ```typescript
 * // Save state to localStorage
 * const state = erdComponent.getState();
 * localStorage.setItem('erd-state', JSON.stringify(state));
 *
 * // Restore state
 * const savedState = JSON.parse(localStorage.getItem('erd-state'));
 * erdComponent.setState(savedState);
 * ```
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDState {
  /** ID of the currently selected node */
  selectedNodeId: string | null;
  /** IDs of highlighted nodes */
  highlightedNodeIds: string[];
  /** Current zoom level (1 = 100%) */
  zoomLevel: number;
  /** X translation (pan position) */
  translateX: number;
  /** Y translation (pan position) */
  translateY: number;
  /** Focus node ID (if in focus mode) */
  focusNodeId: string | null;
  /** Focus depth (number of relationship hops to show) */
  focusDepth: number;
  /** Node positions for restoring exact layout */
  nodePositions: Record<string, { x: number; y: number; fx?: number | null; fy?: number | null }>;
  /**
   * Active layout algorithm — persisted so a user's preferred view
   * (schema-grid vs. dagre hierarchical) survives navigation and
   * reloads.  Defaults to 'schema-grid' when absent.
   */
  layoutAlgorithm?: 'schema-grid' | 'dagre';
}

/**
 * Event data for node hover events.
 * Emitted when the mouse enters a node.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeHoverEvent {
  /** The hovered node */
  node: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Nodes directly connected to this node via relationships */
  relatedNodes: ERDNode[];
  /** Position for displaying tooltips */
  position: { x: number; y: number };
}

/**
 * Event data for link hover events.
 * Emitted when the mouse enters a relationship link.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDLinkHoverEvent {
  /** The hovered link */
  link: ERDLink;
  /** Source node of the relationship */
  sourceNode: ERDNode;
  /** Target node of the relationship */
  targetNode: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Position for displaying tooltips */
  position: { x: number; y: number };
}

/**
 * Event data for context menu events on nodes.
 * Set `cancel = true` to prevent default browser context menu.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeContextMenuEvent {
  /** The right-clicked node */
  node: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Set to true to prevent default context menu */
  cancel: boolean;
  /** Screen position for showing custom context menu */
  position: { x: number; y: number };
}

/**
 * Event data for context menu events on links.
 * Set `cancel = true` to prevent default browser context menu.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDLinkContextMenuEvent {
  /** The right-clicked link */
  link: ERDLink;
  /** Source node */
  sourceNode: ERDNode;
  /** Target node */
  targetNode: ERDNode;
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Set to true to prevent default context menu */
  cancel: boolean;
  /** Screen position for showing custom context menu */
  position: { x: number; y: number };
}

/**
 * Event data for context menu events on the diagram background.
 * Set `cancel = true` to prevent default browser context menu.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDDiagramContextMenuEvent {
  /** The mouse event */
  mouseEvent: MouseEvent;
  /** Set to true to prevent default context menu */
  cancel: boolean;
  /** Screen position for showing custom context menu */
  position: { x: number; y: number };
  /** Diagram coordinates of the click */
  diagramPosition: { x: number; y: number };
}

/**
 * Event data for node drag events.
 * Set `cancel = true` in dragStart to prevent dragging.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDNodeDragEvent {
  /** The dragged node */
  node: ERDNode;
  /** Position when drag started */
  startPosition: { x: number; y: number };
  /** Current position during drag */
  currentPosition: { x: number; y: number };
  /** Set to true in dragStart to cancel the drag */
  cancel: boolean;
}

/**
 * Layout algorithm options for the ERD diagram.
 * - 'schema-grid': Schema-grouped rectangular bands with grid-tiled nodes (default, clean, predictable)
 * - 'force': Legacy D3 force-directed layout (dynamic, animated) — retained for compat
 * - 'dagre': Legacy Dagre hierarchical layout with orthogonal edges — retained for compat
 * - 'horizontal': Left-to-right hierarchical layout using Dagre — retained for compat
 * - 'vertical': Top-to-bottom hierarchical layout using Dagre — retained for compat
 * - 'radial': Radial layout (not yet implemented)
 */
export type ERDLayoutAlgorithm = 'schema-grid' | 'force' | 'dagre' | 'horizontal' | 'vertical' | 'radial';

/**
 * Dagre-specific layout configuration options.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDDagreConfig {
  /** Direction of the graph layout. Default: 'LR' (left-to-right) */
  rankDir?: 'TB' | 'BT' | 'LR' | 'RL';
  /** Horizontal separation between nodes. Default: 50 */
  nodeSep?: number;
  /** Vertical separation between ranks/layers. Default: 100 */
  rankSep?: number;
  /** Separation between different edge paths. Default: 10 */
  edgeSep?: number;
  /** Algorithm for ranking nodes: 'network-simplex', 'tight-tree', 'longest-path'. Default: 'network-simplex' */
  ranker?: 'network-simplex' | 'tight-tree' | 'longest-path';
  /** Alignment of nodes within their rank: 'UL', 'UR', 'DL', 'DR'. Default: undefined (centered) */
  align?: 'UL' | 'UR' | 'DL' | 'DR';
}

/**
 * Extended configuration options for the ERD diagram.
 * All options are optional with sensible defaults.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDConfig {
  // ============================================================================
  // Node Sizing
  // ============================================================================

  /** Width of each node box in pixels. Default: 180 */
  nodeWidth?: number;
  /** Base height of each node box in pixels (before adding fields). Default: 60 */
  nodeBaseHeight?: number;
  /** Height per field row in pixels. Default: 20 */
  fieldHeight?: number;
  /** Maximum height of a node in pixels. Default: 300 */
  maxNodeHeight?: number;

  // ============================================================================
  // Force Simulation
  // ============================================================================

  /** Charge strength for force simulation (negative = repel). Default: -800 */
  chargeStrength?: number;
  /** Base distance between linked nodes. Default: 80 */
  linkDistance?: number;
  /** Extra padding for collision detection. Default: 20 */
  collisionPadding?: number;

  // ============================================================================
  // Display Options
  // ============================================================================

  /** Whether to show field details (PKs, FKs) in nodes. Default: true */
  showFieldDetails?: boolean;
  /** Whether to show relationship labels on links. Default: true */
  showRelationshipLabels?: boolean;
  /** Whether to show the header bar with controls. Default: true */
  showHeader?: boolean;
  /** Whether to show node count in header. Default: true */
  showNodeCount?: boolean;
  /** Whether to show a minimap for navigation. Default: false */
  showMinimap?: boolean;
  /** Whether to show a legend explaining colors. Default: false */
  showLegend?: boolean;

  // ============================================================================
  // Interaction Options
  // ============================================================================

  /** Enable node dragging. Default: true */
  enableDragging?: boolean;
  /** Enable zoom with mouse wheel. Default: true */
  enableZoom?: boolean;
  /** Enable panning by dragging background. Default: true */
  enablePan?: boolean;
  /** Minimum zoom level. Default: 0.1 */
  minZoom?: number;
  /** Maximum zoom level. Default: 4 */
  maxZoom?: number;
  /**
   * Maximum zoom level applied during fit-to-view.  Default 2.5 — allows small
   * diagrams (e.g. Database Designer wizard preview with 1–3 entities) to scale
   * up enough to fill the pane without looking "lost", while still letting
   * manual zoom (wheel/pinch) go higher up to `maxZoom`.
   */
  maxFitZoom?: number;
  /** Initial zoom level (1 = 100%). Default: 1 */
  initialZoom?: number;
  /** Enable multi-select with Ctrl+click. Default: false */
  enableMultiSelect?: boolean;

  // ============================================================================
  // Animation
  // ============================================================================

  /** Duration of zoom/pan animations in milliseconds. Default: 750 */
  animationDuration?: number;
  /** Whether to auto-fit diagram to container on initial load. Default: true */
  fitOnLoad?: boolean;
  /**
   * Skip the D3 force simulation animation and render immediately.
   * When true, the simulation runs to completion synchronously and nodes
   * are positioned immediately without animation.
   * Default: false
   */
  skipAnimation?: boolean;

  // ============================================================================
  // Empty State
  // ============================================================================

  /** Message to show when no nodes are provided. Default: 'No entities to display' */
  emptyStateMessage?: string;
  /** Icon class for empty state. Default: 'fa-solid fa-diagram-project' */
  emptyStateIcon?: string;

  // ============================================================================
  // Layout
  // ============================================================================

  /** Layout algorithm to use. Default: 'schema-grid' */
  layoutAlgorithm?: ERDLayoutAlgorithm;

  /** Dagre-specific layout configuration (only used when layoutAlgorithm is 'dagre', 'horizontal', or 'vertical') */
  dagreConfig?: ERDDagreConfig;

  /** Draw rounded rectangular bands grouping nodes by schema. Default: true (schema-grid layout only) */
  showSchemaBands?: boolean;

  /** Draw crow's-foot markers at the source end of edges (many side). Default: true */
  crowsFoot?: boolean;

  /**
   * Max visible fields on a node before the "+N more" toggle kicks in.
   * Default: Infinity when `showAllFields` is true; when `showAllFields` is false,
   * only PK + FK fields are shown regardless of this value.
   */
  maxVisibleFields?: number;

  // ============================================================================
  // Colors
  // ============================================================================

  /** Color scheme for the diagram */
  colors?: ERDColorScheme;
}

/**
 * Information about a relationship for highlighting purposes.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ERDRelationshipInfo {
  /** The related node */
  node: ERDNode;
  /** The link connecting them */
  link: ERDLink;
  /** Direction of relationship from the perspective of the source node */
  direction: 'outgoing' | 'incoming';
  /** The field creating this relationship */
  field: ERDField;
}
