import type {
    DiagramBadgeTone,
    DiagramEdgeRouting,
    DiagramPoint,
    DiagramShapeKind,
    DiagramSize,
    DiagramThemeBinding,
} from '@memberjunction/diagram-core';

/** Current integer schema version for Workflow visual settings and persisted diagram overlays (§2.5.1). */
export const WORKFLOW_VISUAL_SCHEMA_VERSION = 1; // Persisted Workflow overlay wire contract version 1

/** Canonical single logical page ID used when projecting a Workflow draft to a DiagramDocument (§2.5.1). */
export const WORKFLOW_LOGICAL_PAGE_ID = 'flow';

/** Canonical single logical layer ID used when projecting a Workflow draft to a DiagramDocument. */
export const WORKFLOW_LOGICAL_LAYER_ID = 'layer-flow';

/** Minimum allowed width/height (px) for Workflow step cards, groups, and annotations (§2.5.2). */
export const MIN_WORKFLOW_ELEMENT_SIZE_PX = 16; // Prevents degenerate zero-area visual geometry

/** Default step card width (px) when a step has neither visual nor legacy width. */
export const DEFAULT_WORKFLOW_STEP_WIDTH_PX = 240; // Matches diagram-core card width for readable step titles

/** Default step card height (px) when a step has neither visual nor legacy height. */
export const DEFAULT_WORKFLOW_STEP_HEIGHT_PX = 96; // Matches diagram-core card height for subtitle + badges

/** Integer snap grid (px) used when snapping Workflow layout coordinates. */
export const DEFAULT_WORKFLOW_GRID_SIZE_PX = 8; // 8px visual alignment grid for Workflow layouts

/** Supported primary layout directions for a Workflow draft (§2.5.1, §5.3). */
export type WorkflowVisualDirection = 'TB' | 'LR';

/** Supported shape kinds for Workflow step projections (excludes page-reference and card). */
export type WorkflowVisualNodeShape = Exclude<DiagramShapeKind, 'page-reference' | 'card'>;

/** Allowed Workflow visual shape values for runtime validation. */
export const WORKFLOW_VISUAL_NODE_SHAPES: readonly WorkflowVisualNodeShape[] = [
    'process',
    'decision',
    'start-end',
    'database',
    'note',
    'swimlane',
    'group',
    'subprocess',
    'data',
    'document',
    'actor',
    'manual-operation',
    'sticky',
    'callout',
    'lifeline',
    'table',
    'custom',
] as const;

/** Allowed edge routing algorithms for Workflow visual edge overlays. */
export const WORKFLOW_VISUAL_EDGE_ROUTINGS: readonly DiagramEdgeRouting[] = ['orthogonal', 'curved', 'straight'] as const;

/** Allowed label placements along a Workflow connector. */
export type WorkflowVisualLabelPlacement = 'start' | 'center' | 'end';

export const WORKFLOW_VISUAL_LABEL_PLACEMENTS: readonly WorkflowVisualLabelPlacement[] = ['start', 'center', 'end'] as const;

/** Decorative group/zone container kinds on a Workflow canvas (§2.5.1). */
export type WorkflowVisualGroupKind = 'group' | 'swimlane';

export const WORKFLOW_VISUAL_GROUP_KINDS: readonly WorkflowVisualGroupKind[] = ['group', 'swimlane'] as const;

/** Swimlane orientation options. */
export type WorkflowVisualGroupOrientation = 'horizontal' | 'vertical';

export const WORKFLOW_VISUAL_GROUP_ORIENTATIONS: readonly WorkflowVisualGroupOrientation[] = ['horizontal', 'vertical'] as const;

/** Decorative non-functional annotation kinds on a Workflow canvas (§2.5.1). */
export type WorkflowVisualAnnotationKind = 'sticky' | 'callout' | 'label';

export const WORKFLOW_VISUAL_ANNOTATION_KINDS: readonly WorkflowVisualAnnotationKind[] = ['sticky', 'callout', 'label'] as const;

/** Allowed directions for `WorkflowVisualSettings.Direction`. */
export const WORKFLOW_VISUAL_DIRECTIONS: readonly WorkflowVisualDirection[] = ['TB', 'LR'] as const;

/** Allowed appearance values for `DiagramThemeBinding.Appearance`. */
export const WORKFLOW_VISUAL_APPEARANCES: readonly DiagramThemeBinding['Appearance'][] = ['system', 'light', 'dark'] as const;

/** Allowed badge tone names for decorative annotations. */
export const WORKFLOW_VISUAL_ANNOTATION_TONES: readonly DiagramBadgeTone[] = [
    'neutral',
    'brand',
    'success',
    'warning',
    'error',
    'info',
] as const;

/** Visual presentation row attached to an executable Workflow step (§2.5.1). */
export interface WorkflowVisualNodeRow {
    Position?: DiagramPoint;
    Size?: DiagramSize;
    GroupID?: string | null;
    Shape?: WorkflowVisualNodeShape;
    Collapsed?: boolean;
    AccentToken?: string;
}

/** Visual presentation row attached to an executable Workflow path (§2.5.1). */
export interface WorkflowVisualEdgeRow {
    Routing?: DiagramEdgeRouting;
    Waypoints?: DiagramPoint[];
    LabelPlacement?: WorkflowVisualLabelPlacement;
    /** Optional concise 2–5 word authoring pill label overriding long condition/description prose (omitted in SafeLabelsOnly mode). */
    Label?: string;
}

/** Decorative shaded phase box or swimlane on a Workflow canvas (zero execution impact, §2.5.1). */
export interface WorkflowVisualGroupRow {
    ID: string;
    Kind: WorkflowVisualGroupKind;
    Label: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    ParentGroupID?: string | null;
    Orientation?: WorkflowVisualGroupOrientation;
    AccentToken?: string;
    Collapsed?: boolean;
}

/** Optional structural or canvas anchor for a Workflow visual annotation (§2.5.1). */
export type WorkflowVisualAnnotationAnchor =
    | { Kind: 'step' | 'path' | 'group' | 'annotation'; ElementID: string }
    | { Kind: 'canvas'; Point: DiagramPoint };

/** Decorative sticky note, callout, or floating text label on a Workflow canvas (zero execution impact, §2.5.1). */
export interface WorkflowVisualAnnotationRow {
    ID: string;
    Kind: WorkflowVisualAnnotationKind;
    Text: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    Anchor?: WorkflowVisualAnnotationAnchor;
    Tone?: DiagramBadgeTone;
    AccentToken?: string;
}

/** Draft-level visual settings for layout direction and Brand Kit theme binding (§2.5.1). */
export interface WorkflowVisualSettings {
    SchemaVersion: 1;
    Direction?: WorkflowVisualDirection;
    Theme?: DiagramThemeBinding | null;
}

/** The five optional lifted visual roots persisted inside `workflowDraft` (§2.4.3, §2.5.1). */
export interface WorkflowVisualDraftRoots {
    VisualNodesByID?: Record<string, WorkflowVisualNodeRow>;
    VisualEdgesByID?: Record<string, WorkflowVisualEdgeRow>;
    VisualGroupsByID?: Record<string, WorkflowVisualGroupRow>;
    VisualAnnotationsByID?: Record<string, WorkflowVisualAnnotationRow>;
    VisualSettings?: WorkflowVisualSettings;
}

/** Persisted live visual overlay stored ONLY at `AIAgent.TypeConfiguration.diagram` (§2.5.1, §2.5.4). */
export interface WorkflowDiagramOverlay {
    SchemaVersion: 1;
    Direction?: WorkflowVisualDirection;
    Theme?: DiagramThemeBinding;
    NodesByStepID: Record<string, WorkflowVisualNodeRow>;
    EdgesByPathID: Record<string, WorkflowVisualEdgeRow>;
    GroupsByID: Record<string, WorkflowVisualGroupRow>;
    AnnotationsByID: Record<string, WorkflowVisualAnnotationRow>;
}

/** Input patch accepted by `ApplyWorkflowNodeGeometry` (§2.5.2). */
export interface WorkflowNodeGeometryPatch {
    Position?: DiagramPoint;
    Size?: DiagramSize;
    GroupID?: string | null;
    Shape?: WorkflowVisualNodeShape | null;
    Collapsed?: boolean | null;
    AccentToken?: string | null;
}

/** Input patch accepted by `ApplyWorkflowEdgeGeometry` (§2.5.2). */
export interface WorkflowEdgeGeometryPatch {
    Routing?: DiagramEdgeRouting | null;
    Waypoints?: DiagramPoint[] | null;
    LabelPlacement?: WorkflowVisualLabelPlacement | null;
    Label?: string | null;
}

/** Guarded visual-only operation union applied via `ApplyWorkflowVisualOperations` (§2.5.3, §5.3). */
export type WorkflowVisualOperation = { ExpectedRevision: number } & (
    | { Type: 'set_visual_geometry'; StepID: string; Geometry: WorkflowNodeGeometryPatch }
    | { Type: 'set_visual_edge'; PathID: string; Geometry: WorkflowEdgeGeometryPatch }
    | { Type: 'upsert_visual_group'; GroupID: string; Group: Omit<WorkflowVisualGroupRow, 'ID'> }
    | { Type: 'remove_visual_group'; GroupID: string }
    | { Type: 'upsert_visual_annotation'; AnnotationID: string; Annotation: Omit<WorkflowVisualAnnotationRow, 'ID'> }
    | { Type: 'remove_visual_annotation'; AnnotationID: string }
    | { Type: 'set_visual_direction'; Direction: WorkflowVisualDirection; Relayout?: boolean; LockedStepIDs?: readonly string[] }
    | { Type: 'layout_workflow'; Direction?: WorkflowVisualDirection; LockedStepIDs?: readonly string[] }
    | { Type: 'apply_workflow_theme'; Theme: DiagramThemeBinding | null }
);

/** Names of the five lifted visual roots inside `WorkflowDraftDocument`. */
export const WORKFLOW_VISUAL_ROOT_KEYS = [
    'VisualNodesByID',
    'VisualEdgesByID',
    'VisualGroupsByID',
    'VisualAnnotationsByID',
    'VisualSettings',
] as const;

export type WorkflowVisualRootKey = (typeof WORKFLOW_VISUAL_ROOT_KEYS)[number];
