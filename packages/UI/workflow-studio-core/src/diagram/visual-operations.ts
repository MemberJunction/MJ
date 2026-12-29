import { AutoSizeDiagramGroups, CheckDiagramColor, CloneDiagramValue, ComputeHierarchicalLayout } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument } from '../types.js';
import {
    ApplyWorkflowCompoundLayout,
    ApplyWorkflowEdgeGeometry,
    ApplyWorkflowNodeGeometry,
    NormalizeWorkflowPoint,
    NormalizeWorkflowSize,
    ReadWorkflowNodeGeometry,
} from './visual-geometry.js';
import { AssertWorkflowSlug, NormalizeWorkflowVisualKey, PruneWorkflowVisualReferences, ResolveWorkflowVisualKey } from './visual-identity.js';
import { ValidateWorkflowVisualRoots } from './visual-schema.js';
import {
    DEFAULT_WORKFLOW_LR_RANK_GUTTER_PX,
    DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
    DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
    ProjectWorkflowToDiagram,
    ResolveWorkflowDirection,
    WorkflowDirectionToLayoutDirection,
} from './projection.js';
import {
    DEFAULT_WORKFLOW_GRID_SIZE_PX,
    DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
    DEFAULT_WORKFLOW_STEP_WIDTH_PX,
    WORKFLOW_VISUAL_ANNOTATION_KINDS,
    WORKFLOW_VISUAL_ANNOTATION_TONES,
    WORKFLOW_VISUAL_DIRECTIONS,
    WORKFLOW_VISUAL_GROUP_KINDS,
    WORKFLOW_VISUAL_GROUP_ORIENTATIONS,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualDirection,
    type WorkflowVisualGroupRow,
    type WorkflowVisualOperation,
} from './visual-types.js';

const GROUP_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_KINDS);
const GROUP_ORIENTATION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_ORIENTATIONS);
const ANNOTATION_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_KINDS);
const ANNOTATION_TONE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_TONES);
const DIRECTION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_DIRECTIONS);

function hasGroupCycle(
    groups: Readonly<Record<string, WorkflowVisualGroupRow>>,
    groupId: string,
    parentId: string | null | undefined,
): boolean {
    let cursor = parentId ?? null;
    const seen = new Set<string>([groupId]);
    while (cursor) {
        if (seen.has(cursor)) return true;
        seen.add(cursor);
        cursor = groups[cursor]?.ParentGroupID ?? null;
    }
    return false;
}

function applySingleVisualOperation(
    draft: WorkflowDraftDocument,
    op: WorkflowVisualOperation,
    skipRevisionIncrement: boolean,
): WorkflowDraftDocument {
    switch (op.Type) {
        case 'set_visual_geometry':
            return ApplyWorkflowNodeGeometry(draft, op.StepID, op.Geometry, { SkipRevisionIncrement: skipRevisionIncrement });

        case 'set_visual_edge':
            return ApplyWorkflowEdgeGeometry(draft, op.PathID, op.Geometry, { SkipRevisionIncrement: skipRevisionIncrement });

        case 'upsert_visual_group': {
            const groupId = AssertWorkflowSlug(op.GroupID, 'GroupID');
            if (!GROUP_KIND_SET.has(op.Group.Kind)) {
                throw new Error(`Unsupported visual group kind "${String(op.Group.Kind)}".`);
            }
            const label = typeof op.Group.Label === 'string' ? op.Group.Label.trim() : '';
            if (!label) throw new Error('Visual group Label must be a non-empty string.');
            const position = NormalizeWorkflowPoint(op.Group.Position);
            const size = NormalizeWorkflowSize(op.Group.Size);
            if (op.Group.Orientation !== undefined && !GROUP_ORIENTATION_SET.has(op.Group.Orientation)) {
                throw new Error(`Unsupported visual group orientation "${String(op.Group.Orientation)}".`);
            }
            let accentToken: string | undefined;
            if (op.Group.AccentToken !== undefined && op.Group.AccentToken !== '') {
                accentToken = op.Group.AccentToken.trim();
                CheckDiagramColor(accentToken, 'Group.AccentToken');
            }
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            candidate.VisualGroupsByID ??= {};
            let parentGroupId: string | null | undefined = undefined;
            if (op.Group.ParentGroupID !== undefined) {
                if (op.Group.ParentGroupID === null) {
                    parentGroupId = null;
                } else {
                    const pid = AssertWorkflowSlug(op.Group.ParentGroupID, 'Group.ParentGroupID');
                    if (!Object.hasOwn(candidate.VisualGroupsByID, pid)) {
                        throw new Error(`Parent group "${pid}" does not exist in workflow draft.`);
                    }
                    if (hasGroupCycle(candidate.VisualGroupsByID, groupId, pid)) {
                        throw new Error(`Group "${groupId}" parent cycle detected.`);
                    }
                    parentGroupId = pid;
                }
            }
            candidate.VisualGroupsByID[groupId] = {
                ID: groupId,
                Kind: op.Group.Kind,
                Label: label,
                Position: position,
                Size: size,
                ...(parentGroupId !== undefined ? { ParentGroupID: parentGroupId } : {}),
                ...(op.Group.Orientation ? { Orientation: op.Group.Orientation } : {}),
                ...(accentToken ? { AccentToken: accentToken } : {}),
                ...(op.Group.Collapsed !== undefined ? { Collapsed: Boolean(op.Group.Collapsed) } : {}),
            };
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        case 'remove_visual_group': {
            const resolved = ResolveWorkflowVisualKey(draft.VisualGroupsByID, op.GroupID);
            if (!resolved || !draft.VisualGroupsByID?.[resolved]) {
                throw new Error(`Visual group "${op.GroupID}" does not exist in workflow draft.`);
            }
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            PruneWorkflowVisualReferences(candidate, { RemovedGroupIDs: [resolved] });
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        case 'upsert_visual_annotation': {
            const annId = AssertWorkflowSlug(op.AnnotationID, 'AnnotationID');
            if (!ANNOTATION_KIND_SET.has(op.Annotation.Kind)) {
                throw new Error(`Unsupported visual annotation kind "${String(op.Annotation.Kind)}".`);
            }
            if (typeof op.Annotation.Text !== 'string') {
                throw new Error('Visual annotation Text must be a string.');
            }
            const position = NormalizeWorkflowPoint(op.Annotation.Position);
            const size = NormalizeWorkflowSize(op.Annotation.Size);
            if (op.Annotation.Tone !== undefined && !ANNOTATION_TONE_SET.has(op.Annotation.Tone)) {
                throw new Error(`Unsupported visual annotation tone "${String(op.Annotation.Tone)}".`);
            }
            let accentToken: string | undefined;
            if (op.Annotation.AccentToken !== undefined && op.Annotation.AccentToken !== '') {
                accentToken = op.Annotation.AccentToken.trim();
                CheckDiagramColor(accentToken, 'Annotation.AccentToken');
            }
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            candidate.VisualAnnotationsByID ??= {};
            const row: WorkflowVisualAnnotationRow = {
                ID: annId,
                Kind: op.Annotation.Kind,
                Text: op.Annotation.Text,
                Position: position,
                Size: size,
                ...(op.Annotation.Anchor ? { Anchor: CloneDiagramValue(op.Annotation.Anchor) } : {}),
                ...(op.Annotation.Tone ? { Tone: op.Annotation.Tone } : {}),
                ...(accentToken ? { AccentToken: accentToken } : {}),
            };
            candidate.VisualAnnotationsByID[annId] = row;
            const issues = ValidateWorkflowVisualRoots(candidate, { StrictReferences: false }).filter(
                (i) => i.Severity === 'error' || (i.Code === 'OrphanVisualAnchor' && i.Key === annId),
            );
            if (issues.length > 0) {
                throw new Error(issues[0]!.Message);
            }
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        case 'remove_visual_annotation': {
            const resolved = ResolveWorkflowVisualKey(draft.VisualAnnotationsByID, op.AnnotationID);
            if (!resolved || !draft.VisualAnnotationsByID?.[resolved]) {
                throw new Error(`Visual annotation "${op.AnnotationID}" does not exist in workflow draft.`);
            }
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            PruneWorkflowVisualReferences(candidate, { RemovedAnnotationIDs: [resolved] });
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        case 'set_visual_direction': {
            if (!DIRECTION_SET.has(op.Direction)) {
                throw new Error(`Unsupported workflow direction "${String(op.Direction)}".`);
            }
            if (op.Relayout) {
                return runWorkflowLayout(draft, op.Direction, op.LockedStepIDs, skipRevisionIncrement);
            }
            if (draft.VisualSettings?.Direction === op.Direction) return draft;
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            candidate.VisualSettings = {
                ...(candidate.VisualSettings ?? { SchemaVersion: 1 }),
                SchemaVersion: 1,
                Direction: op.Direction,
            };
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        case 'layout_workflow': {
            const direction = op.Direction ?? ResolveWorkflowDirection(draft);
            if (!DIRECTION_SET.has(direction)) {
                throw new Error(`Unsupported workflow direction "${String(direction)}".`);
            }
            return runWorkflowLayout(draft, direction, op.LockedStepIDs, skipRevisionIncrement);
        }

        case 'apply_workflow_theme': {
            const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
            candidate.VisualSettings = {
                ...(candidate.VisualSettings ?? { SchemaVersion: 1 }),
                SchemaVersion: 1,
            };
            if (op.Theme === null) {
                delete candidate.VisualSettings.Theme;
            } else {
                candidate.VisualSettings.Theme = CloneDiagramValue(op.Theme);
            }
            const issues = ValidateWorkflowVisualRoots(candidate, { StrictReferences: false }).filter((i) => i.Severity === 'error');
            if (issues.length > 0) {
                throw new Error(issues[0]!.Message);
            }
            if (!skipRevisionIncrement) candidate.Revision += 1;
            return candidate;
        }

        default:
            throw new Error('Unsupported workflow visual operation.');
    }
}

/** Gap (px) below the laid-out workflow bounds where colliding decorative annotations are parked cleanly after TB/LR relayout. */
const ANNOTATION_SHELF_GAP_PX = 40;
/** Horizontal spacing (px) between relocated annotations parked along the post-layout shelf. */
const ANNOTATION_SHELF_SPACING_PX = 24;
/** Margin (px) around laid-out steps/groups used to detect annotation collisions during relayout. */
const ANNOTATION_COLLISION_MARGIN_PX = 16;

interface LayoutRect {
    X: number;
    Y: number;
    Width: number;
    Height: number;
}

function rectsOverlapWithMargin(a: LayoutRect, b: LayoutRect, margin: number): boolean {
    return (
        a.X < b.X + b.Width + margin &&
        a.X + a.Width + margin > b.X &&
        a.Y < b.Y + b.Height + margin &&
        a.Y + a.Height + margin > b.Y
    );
}

function relocateAnnotationsAfterLayout(
    before: WorkflowDraftDocument,
    after: WorkflowDraftDocument,
    movedSteps: ReadonlySet<string>,
): WorkflowDraftDocument {
    const annotations = after.VisualAnnotationsByID;
    if (!annotations || Object.keys(annotations).length === 0) return after;

    const obstacles: LayoutRect[] = [];
    let minGraphX = Number.POSITIVE_INFINITY;
    let maxGraphY = Number.NEGATIVE_INFINITY;
    for (const stepKey of Object.keys(after.StepsByID)) {
        const geom = ReadWorkflowNodeGeometry(after, stepKey);
        if (!geom) continue;
        obstacles.push({ X: geom.Position.X, Y: geom.Position.Y, Width: geom.Size.Width, Height: geom.Size.Height });
        minGraphX = Math.min(minGraphX, geom.Position.X);
        maxGraphY = Math.max(maxGraphY, geom.Position.Y + geom.Size.Height);
    }
    for (const grp of Object.values(after.VisualGroupsByID ?? {})) {
        obstacles.push({ X: grp.Position.X, Y: grp.Position.Y, Width: grp.Size.Width, Height: grp.Size.Height });
        minGraphX = Math.min(minGraphX, grp.Position.X);
        maxGraphY = Math.max(maxGraphY, grp.Position.Y + grp.Size.Height);
    }
    if (!Number.isFinite(minGraphX) || !Number.isFinite(maxGraphY)) return after;

    const shelfY = Math.round(maxGraphY + ANNOTATION_SHELF_GAP_PX);
    let shelfCursorX = Math.round(minGraphX);
    const placedAnnotations: LayoutRect[] = [];
    let current = after;

    const sortedEntries = Object.entries(annotations).sort(
        (a, b) => a[1].Position.X - b[1].Position.X || a[1].Position.Y - b[1].Position.Y,
    );

    for (const [annId, ann] of sortedEntries) {
        let candidatePos = { X: ann.Position.X, Y: ann.Position.Y };
        if (ann.Anchor?.Kind === 'step') {
            const anchorStepKey = NormalizeWorkflowVisualKey(ann.Anchor.ElementID);
            if (movedSteps.has(anchorStepKey)) {
                const prevGeom = ReadWorkflowNodeGeometry(before, ann.Anchor.ElementID);
                const nextGeom = ReadWorkflowNodeGeometry(after, ann.Anchor.ElementID);
                if (prevGeom && nextGeom) {
                    candidatePos = NormalizeWorkflowPoint({
                        X: ann.Position.X + (nextGeom.Position.X - prevGeom.Position.X),
                        Y: ann.Position.Y + (nextGeom.Position.Y - prevGeom.Position.Y),
                    });
                }
            }
        }

        const candidateRect: LayoutRect = {
            X: candidatePos.X,
            Y: candidatePos.Y,
            Width: ann.Size.Width,
            Height: ann.Size.Height,
        };
        const hitsObstacle = obstacles.some((obs) => rectsOverlapWithMargin(candidateRect, obs, ANNOTATION_COLLISION_MARGIN_PX));
        const hitsPlaced = placedAnnotations.some((p) => rectsOverlapWithMargin(candidateRect, p, ANNOTATION_COLLISION_MARGIN_PX));
        if (hitsObstacle || hitsPlaced) {
            candidatePos = NormalizeWorkflowPoint({ X: shelfCursorX, Y: shelfY });
            shelfCursorX = Math.round(shelfCursorX + ann.Size.Width + ANNOTATION_SHELF_SPACING_PX);
        }

        placedAnnotations.push({
            X: candidatePos.X,
            Y: candidatePos.Y,
            Width: ann.Size.Width,
            Height: ann.Size.Height,
        });

        if (candidatePos.X !== ann.Position.X || candidatePos.Y !== ann.Position.Y) {
            if (current === after) current = CloneDiagramValue(after);
            if (!current.VisualAnnotationsByID) current.VisualAnnotationsByID = {};
            current.VisualAnnotationsByID[annId] = {
                ...ann,
                Position: candidatePos,
            };
        }
    }

    return current;
}

function collectMovedStepKeys(
    before: WorkflowDraftDocument,
    after: WorkflowDraftDocument,
    lockedStepSet: ReadonlySet<string>,
): Set<string> {
    const moved = new Set<string>();
    for (const stepKey of Object.keys(after.StepsByID)) {
        const canonical = NormalizeWorkflowVisualKey(stepKey);
        if (lockedStepSet.has(canonical)) continue;
        const prev = ReadWorkflowNodeGeometry(before, stepKey);
        const next = ReadWorkflowNodeGeometry(after, stepKey);
        if (!prev && next) {
            moved.add(canonical);
        } else if (
            prev &&
            next &&
            (prev.Position.X !== next.Position.X ||
                prev.Position.Y !== next.Position.Y ||
                prev.Size.Width !== next.Size.Width ||
                prev.Size.Height !== next.Size.Height)
        ) {
            moved.add(canonical);
        }
    }
    return moved;
}

function collectGroupsWithUnlockedMembers(
    draft: WorkflowDraftDocument,
    lockedStepSet: ReadonlySet<string>,
): Set<string> {
    const groups = draft.VisualGroupsByID ?? {};
    const membersByGroup = new Map<string, string[]>();
    for (const [stepKey, visual] of Object.entries(draft.VisualNodesByID ?? {})) {
        if (!visual.GroupID || !Object.hasOwn(groups, visual.GroupID)) continue;
        const list = membersByGroup.get(visual.GroupID) ?? [];
        list.push(NormalizeWorkflowVisualKey(stepKey));
        membersByGroup.set(visual.GroupID, list);
    }

    const active = new Set<string>();
    const markWithAncestors = (groupId: string): void => {
        let cur: string | null | undefined = groupId;
        const seen = new Set<string>();
        while (cur && Object.hasOwn(groups, cur) && !seen.has(cur)) {
            seen.add(cur);
            active.add(cur);
            cur = groups[cur]?.ParentGroupID;
        }
    };

    for (const [groupId, memberSteps] of membersByGroup.entries()) {
        if (memberSteps.some((stepKey) => !lockedStepSet.has(stepKey))) {
            markWithAncestors(groupId);
        }
    }
    return active;
}

function runWorkflowLayout(
    draft: WorkflowDraftDocument,
    direction: WorkflowVisualDirection,
    lockedStepIDs: readonly string[] | undefined,
    skipRevisionIncrement: boolean,
): WorkflowDraftDocument {
    const lockedSet = new Set((lockedStepIDs ?? []).map(NormalizeWorkflowVisualKey));
    const projected = ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: false });
    const layoutDirection = WorkflowDirectionToLayoutDirection(direction);
    const computed = ComputeHierarchicalLayout(projected.Nodes, projected.Edges, {
        Direction: layoutDirection,
        NodeSeparation: DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
        VerticalRankGutter: DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
        HorizontalRankGutter: DEFAULT_WORKFLOW_LR_RANK_GUTTER_PX,
        DefaultNodeWidth: DEFAULT_WORKFLOW_STEP_WIDTH_PX,
        DefaultNodeHeight: DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
    });

    const placements = projected.Nodes.flatMap((node) => {
        const pos = computed.Positions.get(node.ID);
        if (!pos) return [];
        return [{ StepID: node.ID, Position: pos, Size: node.Size }];
    });

    let current = ApplyWorkflowCompoundLayout(draft, draft.Revision, placements, {
        Direction: direction,
        GridSize: DEFAULT_WORKFLOW_GRID_SIZE_PX,
        LockedStepIDs: lockedStepIDs,
    });
    let mutated = current !== draft;

    // 1. Recompute bounds for groups containing unlocked member steps so zones/swimlanes stay aligned (F-3).
    const activeGroups = collectGroupsWithUnlockedMembers(current, lockedSet);
    if (activeGroups.size > 0 && current.VisualGroupsByID) {
        const postProjected = ProjectWorkflowToDiagram(current, { SafeLabelsOnly: false });
        const resizedGroups = AutoSizeDiagramGroups({ Nodes: postProjected.Nodes, Groups: postProjected.Groups });
        for (const resized of resizedGroups) {
            if (!activeGroups.has(resized.ID)) continue;
            const existing = current.VisualGroupsByID?.[resized.ID];
            if (!existing) continue;
            const nextPos = NormalizeWorkflowPoint(resized.Position);
            const nextSize = NormalizeWorkflowSize(resized.Size);
            if (
                existing.Position.X !== nextPos.X ||
                existing.Position.Y !== nextPos.Y ||
                existing.Size.Width !== nextSize.Width ||
                existing.Size.Height !== nextSize.Height
            ) {
                if (current === draft) current = CloneDiagramValue(draft);
                if (!current.VisualGroupsByID) current.VisualGroupsByID = {};
                current.VisualGroupsByID[resized.ID] = {
                    ...existing,
                    Position: nextPos,
                    Size: nextSize,
                };
                mutated = true;
            }
        }
    }

    // 2. Clear stale Waypoints and legacy PathPoints on edges whose endpoints moved, respecting locks (F-3).
    const movedSteps = collectMovedStepKeys(draft, current, lockedSet);
    if (movedSteps.size > 0) {
        for (const [pathKey, path] of Object.entries(current.PathsByID)) {
            const originKey = NormalizeWorkflowVisualKey(path.OriginStepID);
            const destKey = NormalizeWorkflowVisualKey(path.DestinationStepID);
            if (!movedSteps.has(originKey) && !movedSteps.has(destKey)) continue;
            const visualKey = ResolveWorkflowVisualKey(current.VisualEdgesByID, pathKey);
            const hasWaypoints = Boolean(visualKey && current.VisualEdgesByID?.[visualKey]?.Waypoints?.length);
            const hasLegacyPoints = Boolean(path.PathPoints);
            if (!hasWaypoints && !hasLegacyPoints) continue;
            const cleared = ApplyWorkflowEdgeGeometry(
                current,
                pathKey,
                { Waypoints: null },
                { SkipRevisionIncrement: true },
            );
            if (cleared !== current) {
                current = cleared;
                mutated = true;
            }
        }
    }

    // 3. Relocate step-anchored and colliding annotations clear of newly laid-out nodes/groups (F-3).
    if (movedSteps.size > 0) {
        const relocated = relocateAnnotationsAfterLayout(draft, current, movedSteps);
        if (relocated !== current) {
            current = relocated;
            mutated = true;
        }
    }

    if (!mutated) return draft;
    current.Revision = skipRevisionIncrement ? draft.Revision : draft.Revision + 1;
    return current;
}

/**
 * Applies a single guarded visual-only operation to a `WorkflowDraftDocument` (§2.5.3, §5.3).
 * Never widens or invokes executable draft mutations; validates expected revision and strict visual schema.
 */
export function ApplyWorkflowVisualOperation(
    draft: WorkflowDraftDocument,
    operation: WorkflowVisualOperation,
): WorkflowDraftDocument {
    if (operation.ExpectedRevision !== draft.Revision) {
        throw new Error('Stale workflow revision, reload before editing');
    }
    return applySingleVisualOperation(draft, operation, false);
}

/**
 * Applies a sequence of guarded visual-only operations.
 * When `atomicBatch` is true, validates the first operation's `ExpectedRevision` against `draft.Revision`
 * and commits the entire visual batch in ONE revision increment (returning `draft` unchanged on no-op).
 */
export function ApplyWorkflowVisualOperations(
    draft: WorkflowDraftDocument,
    operations: readonly WorkflowVisualOperation[],
    options?: { AtomicBatch?: boolean },
): WorkflowDraftDocument {
    if (operations.length === 0) return draft;
    if (!options?.AtomicBatch) {
        return operations.reduce(ApplyWorkflowVisualOperation, draft);
    }
    const expected = operations[0]!.ExpectedRevision;
    if (expected !== draft.Revision) {
        throw new Error('Stale workflow revision, reload before editing');
    }
    let current = draft;
    for (const op of operations) {
        current = applySingleVisualOperation(current, op, true);
    }
    if (current === draft) return draft;
    current.Revision = draft.Revision + 1;
    return current;
}
