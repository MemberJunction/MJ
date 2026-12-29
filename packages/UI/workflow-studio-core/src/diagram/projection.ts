import {
    CloneDiagramValue,
    ComputeHierarchicalLayout,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    ResolveConcreteColor,
    ResolveDiagramExportTheme,
    type DiagramAnnotation,
    type DiagramBadge,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayoutDirection,
    type DiagramNode,
    type DiagramShapeKind,
} from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument, WorkflowDraftPath, WorkflowDraftStep } from '../types.js';
import { ReadWorkflowNodeGeometry } from './visual-geometry.js';
import { NormalizeWorkflowVisualKey, ResolveWorkflowVisualKey } from './visual-identity.js';
import {
    DEFAULT_WORKFLOW_GRID_SIZE_PX,
    DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
    DEFAULT_WORKFLOW_STEP_WIDTH_PX,
    WORKFLOW_LOGICAL_LAYER_ID,
    WORKFLOW_LOGICAL_PAGE_ID,
    type WorkflowVisualDirection,
    type WorkflowVisualNodeRow,
} from './visual-types.js';

/** Hard character cap for visible connector pill labels so verbose prose never collides with neighboring nodes. */
export const MAX_WORKFLOW_EDGE_PILL_CHARS = 32; // Concise connector pill cap (full text moves to hover tooltip)

/** Generous vertical rank spacing (px) for default TB vertical workflow layouts (>= 90px requirement). */
export const DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX = 124; // Crisp vertical breathing room for orthogonal edges and pills

/** Generous horizontal node separation (px) between sibling workflow branches (>= 70px requirement). */
export const DEFAULT_WORKFLOW_NODE_SEPARATION_PX = 108; // Prevents adjacent branch elbows and pills from overlapping

/** Generous horizontal rank spacing (px) for LR workflow layouts. */
export const DEFAULT_WORKFLOW_LR_RANK_GUTTER_PX = 168; // Clear horizontal gutter between LR columns

/** Options controlling `ProjectWorkflowToDiagram` (§2.2, §2.5, §5.3). */
export interface ProjectWorkflowToDiagramOptions {
    /**
     * When true (frozen embeds, inherited Diagram inspection/export), strips arbitrary annotations,
     * executable conditions, and descriptions — emitting only approved step names, group headings,
     * and generic branch ordinals (§2.7.2, §4.3). Defaults to `true` (fail-safe).
     */
    SafeLabelsOnly?: boolean;
    /** Optional active Studio mode affecting interactive edge label display when `SafeLabelsOnly` is false. */
    StudioMode?: 'simple' | 'pro';
    /** Optional step ID currently highlighted by Agent Manager / collaborator presence. */
    ActivePresenceStepID?: string | null;
    /** Optional preview status badges keyed by step ID (e.g. `'simulated'`, `'passed'`, `'pinned'`). */
    PreviewStepStatuses?: Readonly<Record<string, string>> | null;
    /** Optional icon class lookup by StepType for interactive authoring. */
    StepIconsByType?: Readonly<Record<string, string>>;
    /** Optional subtitle lookup by StepType for interactive authoring. */
    StepSubtitlesByType?: Readonly<Record<string, string>>;
}

/** Result of formatting a concise connector pill and full hover tooltip. */
export interface FormattedWorkflowEdgeLabel {
    Label?: string;
    LabelDetail?: string;
}

const PREVIEW_TONE_BY_STATUS: Readonly<Record<string, DiagramBadge['Tone']>> = {
    passed: 'success',
    simulated: 'info',
    pinned: 'info',
    running: 'info',
    'needs-sample': 'warning',
    blocked: 'warning',
    error: 'error',
};

/**
 * Resolves the authoritative Workflow direction (`VisualSettings.Direction ?? 'TB'`, §5.3).
 * Draft direction defaults to top-to-bottom (`'TB'`) and never reads legacy browser preferences.
 */
export function ResolveWorkflowDirection(draft: WorkflowDraftDocument): WorkflowVisualDirection {
    return draft.VisualSettings?.Direction === 'LR' ? 'LR' : 'TB';
}

/** Converts `'TB' | 'LR'` to `DiagramLayoutDirection` (`'vertical' | 'horizontal'`). */
export function WorkflowDirectionToLayoutDirection(direction: WorkflowVisualDirection): DiagramLayoutDirection {
    return direction === 'LR' ? 'horizontal' : 'vertical';
}

/** Converts `DiagramLayoutDirection` (`'vertical' | 'horizontal'`) to `'TB' | 'LR'`. */
export function LayoutDirectionToWorkflowDirection(direction: DiagramLayoutDirection): WorkflowVisualDirection {
    return direction === 'horizontal' ? 'LR' : 'TB';
}

/**
 * Truncates connector pill text on a word boundary to at most `maxChars` characters with `…`.
 * Full text is always preserved in `LabelDetail` for hover tooltips.
 */
export function TruncateWorkflowEdgePill(text: string, maxChars: number = MAX_WORKFLOW_EDGE_PILL_CHARS): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= maxChars) return flat;
    const budget = Math.max(4, maxChars - 1);
    const slice = flat.slice(0, budget);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace > Math.floor(budget * 0.6) ? slice.slice(0, lastSpace) : slice;
    return `${cut.trimEnd()}…`;
}

/**
 * Produces a concise connector pill (`<= 32` chars) plus full hover tooltip detail.
 * - In safe/export mode (`safeLabelsOnly: true`): never exposes executable conditions or prose descriptions;
 *   conditional paths receive generic `Branch N` ordinals and unconditional paths have no label.
 * - In authoring mode (`safeLabelsOnly: false`): prefers short condition/path badges hard-capped at 32 chars
 *   with ellipsis, placing full condition + description prose in `LabelDetail` (hover tooltip) so verbose
 *   120-char descriptions can never collide with neighboring nodes or clip off canvas.
 */
export function FormatWorkflowEdgePillLabel(
    path: WorkflowDraftPath,
    options: {
        SafeLabelsOnly: boolean;
        BranchOrdinal?: number;
        StudioMode?: 'simple' | 'pro';
        IsAmbiguousDefault?: boolean;
    },
): FormattedWorkflowEdgeLabel {
    const condition = path.Condition?.trim() ?? '';
    const description = path.Description?.trim() ?? '';

    if (options.SafeLabelsOnly) {
        if (!condition) return {};
        return { Label: `Branch ${options.BranchOrdinal ?? 1}` };
    }

    if (condition) {
        const rawPill = options.StudioMode === 'simple' && description && description.length <= MAX_WORKFLOW_EDGE_PILL_CHARS
            ? description
            : condition;
        const label = TruncateWorkflowEdgePill(rawPill, MAX_WORKFLOW_EDGE_PILL_CHARS);
        const detail = description ? `${condition}\n\n${description}` : condition;
        return { Label: label, LabelDetail: detail };
    }

    if (options.IsAmbiguousDefault) {
        return {
            Label: 'Duplicate default',
            LabelDetail: description
                ? `Duplicate default paths: only highest priority executes.\n\n${description}`
                : 'Duplicate default paths: only highest priority executes.',
        };
    }

    // Unconditional path: never dump long description prose onto the connector pill; keep it on hover tooltip.
    if (!description) return {};
    if (description.length <= MAX_WORKFLOW_EDGE_PILL_CHARS) {
        return { Label: description, LabelDetail: description };
    }
    return { LabelDetail: description };
}

/**
 * Maps a Workflow step to its default diagram stencil shape (§5.3).
 * Visual shape never changes `StepType`, `StartingStep`, or outgoing path semantics.
 */
export function ResolveWorkflowStepShape(
    step: WorkflowDraftStep,
    options: { IsTerminal: boolean; Visual?: WorkflowVisualNodeRow },
): DiagramShapeKind {
    if (options.Visual?.Shape) return options.Visual.Shape;
    if (step.StartingStep) return 'start-end';
    const typeLower = (step.StepType ?? '').toLowerCase();
    if (typeLower === 'decision' || typeLower === 'choice' || typeLower.includes('branch')) return 'decision';
    if (typeLower === 'foreach' || typeLower === 'while' || typeLower === 'sub-agent' || typeLower.includes('loop')) {
        return 'subprocess';
    }
    if (typeLower === 'human' || typeLower === 'wait' || typeLower === 'external') {
        return 'manual-operation';
    }
    if (options.IsTerminal) return 'start-end';
    return 'process';
}

function buildAuthoringBadges(
    stepKey: string,
    step: WorkflowDraftStep,
    isTerminal: boolean,
    options: ProjectWorkflowToDiagramOptions,
): DiagramBadge[] {
    const badges: DiagramBadge[] = [];
    if (step.StartingStep) {
        badges.push({ Label: 'Start', Value: '', Tone: 'success' });
    } else if (isTerminal) {
        badges.push({ Label: 'End', Value: '', Tone: 'neutral' });
    }
    if (step.Status === 'Disabled') {
        badges.push({ Label: 'Status', Value: 'Disabled', Tone: 'neutral' });
    }
    if (options.ActivePresenceStepID && NormalizeWorkflowVisualKey(options.ActivePresenceStepID) === stepKey) {
        badges.push({ Label: 'Co-editing', Value: 'Agent Manager', Tone: 'brand' });
    }
    const status = options.PreviewStepStatuses?.[stepKey];
    if (status) {
        badges.push({ Label: 'Preview', Value: status, Tone: PREVIEW_TONE_BY_STATUS[status] ?? 'info' });
    }
    return badges;
}

/**
 * Pure L0 adapter projecting a `WorkflowDraftDocument` into a normalized `DiagramDocument` (`SchemaVersion: 2`, §2.5, §5.3).
 * - Resolves TB/LR direction from `VisualSettings.Direction ?? 'TB'`.
 * - Reads coordinates overlay-first, legacy-second, computed TB/LR layout last (never mutating the input draft).
 * - Maps semantic shapes (start/end pills, decision diamonds, loop/subagent subprocesses, human/wait manual steps, muted disabled steps).
 * - Maps `VisualGroupsByID[*].AccentToken` to `DiagramGroup.AccentColor` via concrete/semantic palette resolution.
 * - Quarantines/omits unmatched orphan visual step/path entries.
 * - Never leaks `PromptText`, `Configuration`, mappings, bindings, or payloads into the projected diagram.
 */
export function ProjectWorkflowToDiagram(
    draft: WorkflowDraftDocument,
    options: ProjectWorkflowToDiagramOptions = {},
): DiagramDocument {
    const safeLabelsOnly = options.SafeLabelsOnly ?? true;
    const direction = ResolveWorkflowDirection(draft);
    const layoutDirection = WorkflowDirectionToLayoutDirection(direction);
    const visualGroups = draft.VisualGroupsByID ?? {};
    const visualAnnotations = draft.VisualAnnotationsByID ?? {};

    const resolvedTheme = ResolveDiagramExportTheme({
        Appearance: draft.VisualSettings?.Theme?.Appearance ?? 'light',
        ThemeBinding: draft.VisualSettings?.Theme ?? undefined,
    });
    const resolveAccent = (token: string | undefined, label: string): string | undefined => {
        if (!token) return undefined;
        if (!safeLabelsOnly && token.trim().startsWith('var(--mj-')) {
            return token.trim();
        }
        return ResolveConcreteColor(token, resolvedTheme.Appearance, resolvedTheme.CssTokens, resolvedTheme.Surface, label);
    };

    const stepEntries = Object.entries(draft.StepsByID).sort(
        ([keyA, stepA], [keyB, stepB]) => (stepA.Sequence ?? 0) - (stepB.Sequence ?? 0) || keyA.localeCompare(keyB),
    );
    const stepKeySet = new Set(stepEntries.map(([k]) => NormalizeWorkflowVisualKey(k)));

    // Analyze outgoing paths per step for terminal detection and ambiguous-default detection.
    const outgoingCountByStep = new Map<string, number>();
    const unconditionalCountByStep = new Map<string, number>();
    const validPathEntries: Array<[string, WorkflowDraftPath]> = [];

    for (const [pathId, path] of Object.entries(draft.PathsByID).sort(([a], [b]) => a.localeCompare(b))) {
        const fromKey = NormalizeWorkflowVisualKey(path.OriginStepID);
        const toKey = NormalizeWorkflowVisualKey(path.DestinationStepID);
        if (!stepKeySet.has(fromKey) || !stepKeySet.has(toKey)) continue;
        validPathEntries.push([pathId, path]);
        outgoingCountByStep.set(fromKey, (outgoingCountByStep.get(fromKey) ?? 0) + 1);
        if (!path.Condition?.trim()) {
            unconditionalCountByStep.set(fromKey, (unconditionalCountByStep.get(fromKey) ?? 0) + 1);
        }
    }

    const inputSide = layoutDirection === 'horizontal' ? 'left' : 'top';
    const outputSide = layoutDirection === 'horizontal' ? 'right' : 'bottom';

    const unpositionedKeys = new Set<string>();
    const nodes: DiagramNode[] = stepEntries.map(([rawStepId, step], idx) => {
        const stepId = NormalizeWorkflowVisualKey(rawStepId);
        const visualKey = ResolveWorkflowVisualKey(draft.VisualNodesByID, stepId);
        const visual = visualKey ? draft.VisualNodesByID?.[visualKey] : undefined;
        const geom = ReadWorkflowNodeGeometry(draft, rawStepId);
        if (!geom) unpositionedKeys.add(stepId);

        const isTerminal = !step.StartingStep && (outgoingCountByStep.get(stepId) ?? 0) === 0;
        const shape = ResolveWorkflowStepShape(step, { IsTerminal: isTerminal, Visual: visual });
        const groupId = visual?.GroupID && Object.hasOwn(visualGroups, visual.GroupID) ? visual.GroupID : undefined;
        const accentColor = resolveAccent(visual?.AccentToken, `VisualNodesByID.${stepId}.AccentToken`);
        const badges = safeLabelsOnly ? undefined : buildAuthoringBadges(stepId, step, isTerminal, options);

        return {
            ID: stepId,
            Kind: shape,
            Type: step.StepType,
            Label: (step.Name ?? '').trim() || stepId,
            ...(safeLabelsOnly
                ? {}
                : {
                      Subtitle: options.StepSubtitlesByType?.[step.StepType] ?? step.StepType,
                      Icon: options.StepIconsByType?.[step.StepType],
                  }),
            Status: step.Status === 'Disabled' ? 'disabled' : 'default',
            Position: geom ? { X: geom.Position.X, Y: geom.Position.Y } : { X: 80 + (idx % 3) * 320, Y: 80 + Math.floor(idx / 3) * 200 },
            Size: geom
                ? { Width: geom.Size.Width, Height: geom.Size.Height }
                : {
                      Width: visual?.Size?.Width ?? step.Width ?? DEFAULT_WORKFLOW_STEP_WIDTH_PX,
                      Height: visual?.Size?.Height ?? step.Height ?? DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
                  },
            Ports: [
                { ID: `${stepId}:in`, Direction: 'input', Side: inputSide, Multiple: true, Disabled: step.StartingStep },
                { ID: `${stepId}:out`, Direction: 'output', Side: outputSide, Multiple: true },
            ],
            ...(badges && badges.length > 0 ? { Badges: badges } : {}),
            ...(groupId ? { GroupID: groupId } : {}),
            ...(visual?.Collapsed !== undefined ? { Collapsed: visual.Collapsed } : {}),
            ...(accentColor ? { AccentColor: accentColor } : {}),
            PageID: WORKFLOW_LOGICAL_PAGE_ID,
            LayerID: WORKFLOW_LOGICAL_LAYER_ID,
        };
    });

    let branchOrdinal = 0;
    const edges: DiagramEdge[] = validPathEntries.map(([rawPathId, path]) => {
        const pathId = NormalizeWorkflowVisualKey(rawPathId);
        const fromId = NormalizeWorkflowVisualKey(path.OriginStepID);
        const toId = NormalizeWorkflowVisualKey(path.DestinationStepID);
        const visualKey = ResolveWorkflowVisualKey(draft.VisualEdgesByID, pathId);
        const visual = visualKey ? draft.VisualEdgesByID?.[visualKey] : undefined;
        const hasCondition = Boolean(path.Condition?.trim());
        if (hasCondition) branchOrdinal++;
        const isAmbiguousDefault = !hasCondition && (unconditionalCountByStep.get(fromId) ?? 0) > 1;
        const formatted = FormatWorkflowEdgePillLabel(path, {
            SafeLabelsOnly: safeLabelsOnly,
            BranchOrdinal: branchOrdinal,
            StudioMode: options.StudioMode,
            IsAmbiguousDefault: isAmbiguousDefault,
        });

        let waypoints = visual?.Waypoints;
        if (!waypoints && path.PathPoints) {
            try {
                const parsed = JSON.parse(path.PathPoints) as unknown;
                if (
                    Array.isArray(parsed) &&
                    parsed.every(
                        (pt) =>
                            typeof pt === 'object' &&
                            pt !== null &&
                            typeof (pt as { X?: unknown }).X === 'number' &&
                            typeof (pt as { Y?: unknown }).Y === 'number',
                    )
                ) {
                    waypoints = parsed as Array<{ X: number; Y: number }>;
                }
            } catch {
                // Ignore malformed legacy PathPoints string on projection
            }
        }

        return {
            ID: pathId,
            SourceNodeID: fromId,
            SourcePortID: `${fromId}:out`,
            TargetNodeID: toId,
            TargetPortID: `${toId}:in`,
            ...(formatted.Label ? { Label: formatted.Label } : {}),
            ...(formatted.LabelDetail ? { LabelDetail: formatted.LabelDetail } : {}),
            ...(visual?.LabelPlacement ? { LabelAnchor: visual.LabelPlacement } : {}),
            Routing: visual?.Routing ?? 'orthogonal',
            LineStyle: hasCondition ? 'dashed' : 'solid',
            ...(waypoints && waypoints.length > 0 ? { Waypoints: waypoints.map((p) => ({ X: p.X, Y: p.Y })) } : {}),
            PageID: WORKFLOW_LOGICAL_PAGE_ID,
            LayerID: WORKFLOW_LOGICAL_LAYER_ID,
        };
    });

    // Apply deterministic TB/LR layout ONLY for unpositioned steps without mutating the source draft (§2.5.2, §5.3).
    if (unpositionedKeys.size > 0 && nodes.length > 0) {
        const computed = ComputeHierarchicalLayout(nodes, edges, {
            Direction: layoutDirection,
            NodeSeparation: DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
            VerticalRankGutter: DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
            HorizontalRankGutter: DEFAULT_WORKFLOW_LR_RANK_GUTTER_PX,
            DefaultNodeWidth: DEFAULT_WORKFLOW_STEP_WIDTH_PX,
            DefaultNodeHeight: DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
        });
        for (const node of nodes) {
            if (!unpositionedKeys.has(node.ID)) continue;
            const placed = computed.Positions.get(node.ID);
            if (placed) {
                node.Position = { X: Math.round(placed.X), Y: Math.round(placed.Y) };
            }
        }
    }

    const groups: DiagramGroup[] = Object.values(visualGroups)
        .sort((a, b) => a.ID.localeCompare(b.ID))
        .map((g) => {
            const accentColor = resolveAccent(g.AccentToken, `VisualGroupsByID.${g.ID}.AccentToken`);
            return {
                ID: g.ID,
                Kind: g.Kind,
                Label: g.Label,
                Position: { X: g.Position.X, Y: g.Position.Y },
                Size: { Width: g.Size.Width, Height: g.Size.Height },
                ...(g.ParentGroupID && Object.hasOwn(visualGroups, g.ParentGroupID) ? { ParentGroupID: g.ParentGroupID } : {}),
                ...(g.Orientation ? { Orientation: g.Orientation } : {}),
                ...(g.Collapsed !== undefined ? { Collapsed: g.Collapsed } : {}),
                ...(accentColor ? { AccentColor: accentColor } : {}),
                PageID: WORKFLOW_LOGICAL_PAGE_ID,
                LayerID: WORKFLOW_LOGICAL_LAYER_ID,
            };
        });

    // Omit arbitrary-text annotations in safe/frozen projections (§2.7.2); include full decorative palette in authoring mode.
    const annotations: DiagramAnnotation[] = safeLabelsOnly
        ? []
        : Object.values(visualAnnotations)
              .sort((a, b) => a.ID.localeCompare(b.ID))
              .map((a) => {
                  const accentColor = resolveAccent(a.AccentToken, `VisualAnnotationsByID.${a.ID}.AccentToken`);
                  return {
                      ID: a.ID,
                      Kind: a.Kind,
                      Text: a.Text,
                      Position: { X: a.Position.X, Y: a.Position.Y },
                      Size: { Width: a.Size.Width, Height: a.Size.Height },
                      ...(a.Tone ? { Tone: a.Tone } : {}),
                      ...(accentColor ? { AccentColor: accentColor } : {}),
                      ...(a.Anchor
                          ? a.Anchor.Kind === 'canvas'
                              ? { Anchor: { Kind: 'canvas' as const, PageID: WORKFLOW_LOGICAL_PAGE_ID, Point: { X: a.Anchor.Point.X, Y: a.Anchor.Point.Y } } }
                              : {
                                    Anchor: {
                                        Kind:
                                            a.Anchor.Kind === 'step'
                                                ? ('node' as const)
                                                : a.Anchor.Kind === 'path'
                                                  ? ('edge' as const)
                                                  : a.Anchor.Kind,
                                        PageID: WORKFLOW_LOGICAL_PAGE_ID,
                                        ElementID: a.Anchor.ElementID,
                                    },
                                }
                          : {}),
                      PageID: WORKFLOW_LOGICAL_PAGE_ID,
                      LayerID: WORKFLOW_LOGICAL_LAYER_ID,
                  };
              });

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: draft.Base.AgentID ?? 'workflow-draft',
        Title: (draft.Agent.Name ?? '').trim() || 'Workflow',
        Direction: layoutDirection,
        DefaultRouting: 'orthogonal',
        GridSize: DEFAULT_WORKFLOW_GRID_SIZE_PX,
        Pages: [{ ID: WORKFLOW_LOGICAL_PAGE_ID, Name: 'Flow', Order: 0 }],
        Layers: [{ ID: WORKFLOW_LOGICAL_LAYER_ID, PageID: WORKFLOW_LOGICAL_PAGE_ID, Name: 'Flow', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        Annotations: annotations,
        ...(draft.VisualSettings?.Theme ? { Theme: CloneDiagramValue(draft.VisualSettings.Theme) } : {}),
    };

    return NormalizeDiagramDocument(rawDoc);
}
