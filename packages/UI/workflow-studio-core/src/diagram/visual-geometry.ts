import { CheckDiagramColor, CloneDiagramValue, type DiagramPoint, type DiagramSize } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument, WorkflowDraftPath, WorkflowDraftStep } from '../types.js';
import { NormalizeWorkflowVisualKey, ResolveWorkflowVisualKey } from './visual-identity.js';
import {
    DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
    DEFAULT_WORKFLOW_STEP_WIDTH_PX,
    MIN_WORKFLOW_ELEMENT_SIZE_PX,
    WORKFLOW_VISUAL_EDGE_ROUTINGS,
    WORKFLOW_VISUAL_LABEL_PLACEMENTS,
    WORKFLOW_VISUAL_NODE_SHAPES,
    type WorkflowEdgeGeometryPatch,
    type WorkflowNodeGeometryPatch,
    type WorkflowVisualDirection,
    type WorkflowVisualEdgeRow,
    type WorkflowVisualNodeRow,
} from './visual-types.js';

const SHAPE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_NODE_SHAPES);
const ROUTING_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_EDGE_ROUTINGS);
const LABEL_PLACEMENT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_LABEL_PLACEMENTS);

/** Options for `ApplyWorkflowNodeGeometry` and `ApplyWorkflowEdgeGeometry` (§2.5.2). */
export interface WorkflowGeometryWriteOptions {
    /** Optional snap grid size in CSS px (defaults to 1 = integer pixel rounding). */
    GridSize?: number;
    /** Optional set of locked step keys that reject geometry mutations. */
    LockedStepIDs?: ReadonlySet<string> | readonly string[];
    /** Internal flag used by compound operations to increment `Revision` once at the end. */
    SkipRevisionIncrement?: boolean;
}

/** Resolved step geometry read overlay-first, legacy-second (§2.5.2). */
export interface ResolvedWorkflowNodeGeometry {
    Position: DiagramPoint;
    Size: DiagramSize;
    Source: 'overlay' | 'legacy';
}

/** Rounds a coordinate once to the integer grid (`gridSize` defaults to 1px). */
export function NormalizeWorkflowPoint(point: DiagramPoint, gridSize: number = 1): DiagramPoint {
    if (!point || typeof point.X !== 'number' || !Number.isFinite(point.X) || typeof point.Y !== 'number' || !Number.isFinite(point.Y)) {
        throw new Error('Workflow geometry position requires finite numeric X and Y coordinates.');
    }
    const step = Number.isFinite(gridSize) && gridSize > 1 ? Math.round(gridSize) : 1;
    const snap = (value: number): number => {
        const rounded = step > 1 ? Math.round(value / step) * step : Math.round(value);
        return Object.is(rounded, -0) ? 0 : rounded;
    };
    return { X: snap(point.X), Y: snap(point.Y) };
}

/** Validates finite positive dimensions and rounds once to integer pixels. */
export function NormalizeWorkflowSize(size: DiagramSize): DiagramSize {
    if (
        !size ||
        typeof size.Width !== 'number' ||
        !Number.isFinite(size.Width) ||
        size.Width < MIN_WORKFLOW_ELEMENT_SIZE_PX ||
        typeof size.Height !== 'number' ||
        !Number.isFinite(size.Height) ||
        size.Height < MIN_WORKFLOW_ELEMENT_SIZE_PX
    ) {
        throw new Error(`Workflow geometry size requires finite Width and Height >= ${MIN_WORKFLOW_ELEMENT_SIZE_PX}.`);
    }
    return {
        Width: Math.round(size.Width),
        Height: Math.round(size.Height),
    };
}

function isLockedStep(stepKey: string, locked: WorkflowGeometryWriteOptions['LockedStepIDs']): boolean {
    if (!locked) return false;
    const canonical = NormalizeWorkflowVisualKey(stepKey);
    for (const item of locked) {
        if (item === stepKey || item === canonical || NormalizeWorkflowVisualKey(item) === canonical) return true;
    }
    return false;
}

function pointsEqual(a: DiagramPoint | undefined, b: DiagramPoint | undefined): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.X === b.X && a.Y === b.Y;
}

function sizesEqual(a: DiagramSize | undefined, b: DiagramSize | undefined): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.Width === b.Width && a.Height === b.Height;
}

function waypointArraysEqual(a: readonly DiagramPoint[] | undefined, b: readonly DiagramPoint[] | undefined): boolean {
    const left = a ?? [];
    const right = b ?? [];
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
        if (!pointsEqual(left[i], right[i])) return false;
    }
    return true;
}

/**
 * Reads a step's authored geometry with strict precedence:
 * 1. Authored `VisualNodesByID[stepKey]` overlay
 * 2. Legacy `StepsByID[stepKey]` `PositionX`/`PositionY`/`Width`/`Height`
 * 3. `null` when unpositioned (caller computes layout without auto-saving, §2.5.2)
 */
export function ReadWorkflowNodeGeometry(
    draft: WorkflowDraftDocument,
    stepKey: string,
): ResolvedWorkflowNodeGeometry | null {
    const resolvedStepKey = ResolveWorkflowVisualKey(draft.StepsByID, stepKey);
    if (!resolvedStepKey) return null;
    const step = draft.StepsByID[resolvedStepKey];
    if (!step) return null;

    const visualKey = ResolveWorkflowVisualKey(draft.VisualNodesByID, resolvedStepKey);
    const visual = visualKey ? draft.VisualNodesByID?.[visualKey] : undefined;

    if (visual?.Position) {
        const width = visual.Size?.Width ?? step.Width ?? DEFAULT_WORKFLOW_STEP_WIDTH_PX;
        const height = visual.Size?.Height ?? step.Height ?? DEFAULT_WORKFLOW_STEP_HEIGHT_PX;
        return {
            Position: { X: visual.Position.X, Y: visual.Position.Y },
            Size: { Width: width, Height: height },
            Source: 'overlay',
        };
    }

    if (typeof step.PositionX === 'number' && Number.isFinite(step.PositionX) && typeof step.PositionY === 'number' && Number.isFinite(step.PositionY)) {
        const width = visual?.Size?.Width ?? step.Width ?? DEFAULT_WORKFLOW_STEP_WIDTH_PX;
        const height = visual?.Size?.Height ?? step.Height ?? DEFAULT_WORKFLOW_STEP_HEIGHT_PX;
        return {
            Position: { X: step.PositionX, Y: step.PositionY },
            Size: { Width: width, Height: height },
            Source: 'legacy',
        };
    }

    return null;
}

/**
 * Sole authoring primitive for Workflow step position, size, and node-level visual attributes (§2.5.2).
 * Requires an existing step, validates finite positive bounds and locks, updates `VisualNodesByID[stepKey]`
 * AND legacy `PositionX`/`PositionY`/`Width`/`Height` mirrors atomically in a private candidate, and
 * preserves unrelated properties. A no-op returns the original draft with zero revision bump.
 */
export function ApplyWorkflowNodeGeometry(
    draft: WorkflowDraftDocument,
    stepKey: string,
    geometry: WorkflowNodeGeometryPatch,
    options?: WorkflowGeometryWriteOptions,
): WorkflowDraftDocument {
    const resolvedStepKey = ResolveWorkflowVisualKey(draft.StepsByID, stepKey);
    if (!resolvedStepKey || !draft.StepsByID[resolvedStepKey]) {
        throw new Error(`Step "${stepKey}" does not exist in workflow draft.`);
    }
    if (isLockedStep(resolvedStepKey, options?.LockedStepIDs)) {
        throw new Error(`Step "${resolvedStepKey}" is locked and cannot be moved or resized.`);
    }

    const existingStep = draft.StepsByID[resolvedStepKey]!;
    const existingVisualKey = ResolveWorkflowVisualKey(draft.VisualNodesByID, resolvedStepKey);
    const existingVisual: WorkflowVisualNodeRow | undefined = existingVisualKey
        ? draft.VisualNodesByID?.[existingVisualKey]
        : undefined;

    const nextVisual: WorkflowVisualNodeRow = existingVisual ? CloneDiagramValue(existingVisual) : {};
    let nextPosX = existingStep.PositionX;
    let nextPosY = existingStep.PositionY;
    let nextWidth = existingStep.Width;
    let nextHeight = existingStep.Height;

    if (geometry.Position !== undefined) {
        const normalizedPos = NormalizeWorkflowPoint(geometry.Position, options?.GridSize);
        nextVisual.Position = normalizedPos;
        nextPosX = normalizedPos.X;
        nextPosY = normalizedPos.Y;
    }
    if (geometry.Size !== undefined) {
        const normalizedSize = NormalizeWorkflowSize(geometry.Size);
        nextVisual.Size = normalizedSize;
        nextWidth = normalizedSize.Width;
        nextHeight = normalizedSize.Height;
    }
    if (geometry.GroupID !== undefined) {
        if (geometry.GroupID === null) {
            delete nextVisual.GroupID;
        } else {
            const resolvedGroup = ResolveWorkflowVisualKey(draft.VisualGroupsByID, geometry.GroupID);
            if (!resolvedGroup) {
                throw new Error(`Visual group "${geometry.GroupID}" does not exist in workflow draft.`);
            }
            nextVisual.GroupID = resolvedGroup;
        }
    }
    if (geometry.Shape !== undefined) {
        if (geometry.Shape === null) {
            delete nextVisual.Shape;
        } else {
            if (!SHAPE_SET.has(geometry.Shape)) {
                throw new Error(`Unsupported workflow node shape "${String(geometry.Shape)}".`);
            }
            nextVisual.Shape = geometry.Shape;
        }
    }
    if (geometry.Collapsed !== undefined) {
        if (geometry.Collapsed === null) delete nextVisual.Collapsed;
        else nextVisual.Collapsed = Boolean(geometry.Collapsed);
    }
    if (geometry.AccentToken !== undefined) {
        if (geometry.AccentToken === null || geometry.AccentToken === '') {
            delete nextVisual.AccentToken;
        } else {
            const trimmed = geometry.AccentToken.trim();
            CheckDiagramColor(trimmed, 'AccentToken');
            nextVisual.AccentToken = trimmed;
        }
    }

    const visualUnchanged =
        existingVisual !== undefined &&
        existingVisualKey === resolvedStepKey &&
        pointsEqual(existingVisual.Position, nextVisual.Position) &&
        sizesEqual(existingVisual.Size, nextVisual.Size) &&
        (existingVisual.GroupID ?? undefined) === (nextVisual.GroupID ?? undefined) &&
        existingVisual.Shape === nextVisual.Shape &&
        existingVisual.Collapsed === nextVisual.Collapsed &&
        existingVisual.AccentToken === nextVisual.AccentToken;

    const mirrorsUnchanged =
        existingStep.PositionX === nextPosX &&
        existingStep.PositionY === nextPosY &&
        existingStep.Width === nextWidth &&
        existingStep.Height === nextHeight;

    const isEmptyVisual = Object.keys(nextVisual).length === 0;
    if ((visualUnchanged || (!existingVisual && isEmptyVisual)) && mirrorsUnchanged) {
        return draft;
    }

    const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
    const step = candidate.StepsByID[resolvedStepKey]!;
    if (nextPosX !== undefined) step.PositionX = nextPosX;
    if (nextPosY !== undefined) step.PositionY = nextPosY;
    if (nextWidth !== undefined) step.Width = nextWidth;
    if (nextHeight !== undefined) step.Height = nextHeight;

    if (!candidate.VisualNodesByID) candidate.VisualNodesByID = {};
    if (existingVisualKey && existingVisualKey !== resolvedStepKey) {
        delete candidate.VisualNodesByID[existingVisualKey];
    }
    if (isEmptyVisual) {
        delete candidate.VisualNodesByID[resolvedStepKey];
    } else {
        candidate.VisualNodesByID[resolvedStepKey] = nextVisual;
    }

    if (!options?.SkipRevisionIncrement) {
        candidate.Revision += 1;
    }
    return candidate;
}

/**
 * Analogous single writer for Workflow path visual geometry (`Routing`, `Waypoints`, `LabelPlacement`)
 * and legacy `PathPoints` mirror (§2.5.2). A no-op returns the original draft with zero revision bump.
 */
export function ApplyWorkflowEdgeGeometry(
    draft: WorkflowDraftDocument,
    pathKey: string,
    geometry: WorkflowEdgeGeometryPatch,
    options?: Pick<WorkflowGeometryWriteOptions, 'GridSize' | 'SkipRevisionIncrement'>,
): WorkflowDraftDocument {
    const resolvedPathKey = ResolveWorkflowVisualKey(draft.PathsByID, pathKey);
    if (!resolvedPathKey || !draft.PathsByID[resolvedPathKey]) {
        throw new Error(`Path "${pathKey}" does not exist in workflow draft.`);
    }

    const existingPath = draft.PathsByID[resolvedPathKey]!;
    const existingVisualKey = ResolveWorkflowVisualKey(draft.VisualEdgesByID, resolvedPathKey);
    const existingVisual: WorkflowVisualEdgeRow | undefined = existingVisualKey
        ? draft.VisualEdgesByID?.[existingVisualKey]
        : undefined;

    const nextVisual: WorkflowVisualEdgeRow = existingVisual ? CloneDiagramValue(existingVisual) : {};
    let nextPathPoints = existingPath.PathPoints;

    if (geometry.Routing !== undefined) {
        if (geometry.Routing === null) delete nextVisual.Routing;
        else {
            if (!ROUTING_SET.has(geometry.Routing)) {
                throw new Error(`Unsupported workflow edge routing "${String(geometry.Routing)}".`);
            }
            nextVisual.Routing = geometry.Routing;
        }
    }
    if (geometry.Waypoints !== undefined) {
        if (geometry.Waypoints === null || geometry.Waypoints.length === 0) {
            delete nextVisual.Waypoints;
            nextPathPoints = undefined;
        } else {
            const normalizedWaypoints = geometry.Waypoints.map((pt) => NormalizeWorkflowPoint(pt, options?.GridSize));
            nextVisual.Waypoints = normalizedWaypoints;
            nextPathPoints = JSON.stringify(normalizedWaypoints);
        }
    }
    if (geometry.LabelPlacement !== undefined) {
        if (geometry.LabelPlacement === null) delete nextVisual.LabelPlacement;
        else {
            if (!LABEL_PLACEMENT_SET.has(geometry.LabelPlacement)) {
                throw new Error(`Unsupported workflow label placement "${String(geometry.LabelPlacement)}".`);
            }
            nextVisual.LabelPlacement = geometry.LabelPlacement;
        }
    }
    if (geometry.Label !== undefined) {
        if (geometry.Label === null || !geometry.Label.trim()) {
            delete nextVisual.Label;
        } else {
            nextVisual.Label = geometry.Label.trim();
        }
    }

    const visualUnchanged =
        existingVisual !== undefined &&
        existingVisualKey === resolvedPathKey &&
        existingVisual.Routing === nextVisual.Routing &&
        existingVisual.LabelPlacement === nextVisual.LabelPlacement &&
        existingVisual.Label === nextVisual.Label &&
        waypointArraysEqual(existingVisual.Waypoints, nextVisual.Waypoints);

    const mirrorUnchanged = existingPath.PathPoints === nextPathPoints;
    const isEmptyVisual = Object.keys(nextVisual).length === 0;
    if ((visualUnchanged || (!existingVisual && isEmptyVisual)) && mirrorUnchanged) {
        return draft;
    }

    const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
    const path = candidate.PathsByID[resolvedPathKey]!;
    if (nextPathPoints === undefined) delete path.PathPoints;
    else path.PathPoints = nextPathPoints;

    if (!candidate.VisualEdgesByID) candidate.VisualEdgesByID = {};
    if (existingVisualKey && existingVisualKey !== resolvedPathKey) {
        delete candidate.VisualEdgesByID[existingVisualKey];
    }
    if (isEmptyVisual) {
        delete candidate.VisualEdgesByID[resolvedPathKey];
    } else {
        candidate.VisualEdgesByID[resolvedPathKey] = nextVisual;
    }

    if (!options?.SkipRevisionIncrement) {
        candidate.Revision += 1;
    }
    return candidate;
}

/** Placement entry passed to `ApplyWorkflowCompoundLayout` (§2.5.2). */
export interface WorkflowCompoundNodePlacement {
    StepID: string;
    Position: DiagramPoint;
    Size?: DiagramSize;
}

/**
 * Applies a batch of node placements (and optional direction update) through `ApplyWorkflowNodeGeometry`
 * inside ONE expected-revision check and ONE revision increment (§2.5.2).
 */
export function ApplyWorkflowCompoundLayout(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    placements: readonly WorkflowCompoundNodePlacement[],
    options?: {
        Direction?: WorkflowVisualDirection;
        GridSize?: number;
        LockedStepIDs?: ReadonlySet<string> | readonly string[];
    },
): WorkflowDraftDocument {
    if (expectedRevision !== draft.Revision) {
        throw new Error('Stale workflow revision, reload before editing');
    }
    let current = draft;
    let mutated = false;

    for (const item of placements) {
        const resolvedKey = ResolveWorkflowVisualKey(current.StepsByID, item.StepID);
        if (!resolvedKey) continue;
        if (isLockedStep(resolvedKey, options?.LockedStepIDs)) continue;
        const next = ApplyWorkflowNodeGeometry(
            current,
            resolvedKey,
            { Position: item.Position, ...(item.Size ? { Size: item.Size } : {}) },
            { GridSize: options?.GridSize, SkipRevisionIncrement: true },
        );
        if (next !== current) {
            current = next;
            mutated = true;
        }
    }

    if (options?.Direction && current.VisualSettings?.Direction !== options.Direction) {
        if (current === draft) current = CloneDiagramValue(draft);
        current.VisualSettings = {
            ...(current.VisualSettings ?? { SchemaVersion: 1 }),
            SchemaVersion: 1,
            Direction: options.Direction,
        };
        mutated = true;
    }

    if (!mutated) return draft;
    current.Revision = draft.Revision + 1;
    return current;
}

/**
 * Deterministic mirror synchronization: aligns legacy `PositionX`/`PositionY`/`Width`/`Height`
 * and `PathPoints` from winning visual overlay rows in place on a private draft copy (§2.5.2).
 */
export function SyncWorkflowVisualMirrors(draft: WorkflowDraftDocument): WorkflowDraftDocument {
    const candidate: WorkflowDraftDocument = CloneDiagramValue(draft);
    SyncWorkflowVisualMirrorsInPlace(candidate);
    return candidate;
}

/** Mutates `draft` in place to normalize legacy mirror columns from winning visual overlay rows. */
export function SyncWorkflowVisualMirrorsInPlace(draft: WorkflowDraftDocument): void {
    if (draft.VisualNodesByID) {
        for (const [key, visual] of Object.entries(draft.VisualNodesByID)) {
            const stepKey = ResolveWorkflowVisualKey(draft.StepsByID, key);
            if (!stepKey) continue;
            const step: WorkflowDraftStep | undefined = draft.StepsByID[stepKey];
            if (!step) continue;
            if (visual.Position) {
                step.PositionX = Math.round(visual.Position.X);
                step.PositionY = Math.round(visual.Position.Y);
            }
            if (visual.Size) {
                step.Width = Math.round(visual.Size.Width);
                step.Height = Math.round(visual.Size.Height);
            }
        }
    }

    if (draft.VisualEdgesByID) {
        for (const [key, visual] of Object.entries(draft.VisualEdgesByID)) {
            const pathKey = ResolveWorkflowVisualKey(draft.PathsByID, key);
            if (!pathKey) continue;
            const path: WorkflowDraftPath | undefined = draft.PathsByID[pathKey];
            if (!path) continue;
            if (visual.Waypoints && visual.Waypoints.length > 0) {
                path.PathPoints = JSON.stringify(visual.Waypoints);
            }
        }
    }
}

/**
 * Reconciles a legacy-only geometry move or resize against a prior mirrored baseline (§2.5.2):
 * - If legacy `PositionX`/`PositionY` changed while `VisualNodesByID[key].Position` did not,
 *   translates the legacy move into `VisualNodesByID[key].Position`.
 * - If legacy `Width`/`Height` changed while `VisualNodesByID[key].Size` did not,
 *   translates the legacy resize into `VisualNodesByID[key].Size`.
 * - If BOTH legacy and visual position or size changed to contradictory values, throws an error.
 */
export function ReconcileLegacyWorkflowGeometry(
    baseline: WorkflowDraftDocument,
    candidate: WorkflowDraftDocument,
): WorkflowDraftDocument {
    const out: WorkflowDraftDocument = CloneDiagramValue(candidate);
    for (const [stepKey, step] of Object.entries(out.StepsByID)) {
        const baseStepKey = ResolveWorkflowVisualKey(baseline.StepsByID, stepKey);
        const baseStep = baseStepKey ? baseline.StepsByID[baseStepKey] : undefined;
        if (!baseStep) continue;

        const baseVisualKey = ResolveWorkflowVisualKey(baseline.VisualNodesByID, stepKey);
        const baseVisual = baseVisualKey ? baseline.VisualNodesByID?.[baseVisualKey] : undefined;
        const nextVisualKey = ResolveWorkflowVisualKey(out.VisualNodesByID, stepKey);
        const nextVisual = nextVisualKey ? out.VisualNodesByID?.[nextVisualKey] : undefined;
        if (!baseVisual && !nextVisual) continue;

        const visualPosChanged = !pointsEqual(baseVisual?.Position, nextVisual?.Position);
        const legacyPosChanged =
            step.PositionX !== baseStep.PositionX || step.PositionY !== baseStep.PositionY;

        if (legacyPosChanged && !visualPosChanged) {
            const nextX = step.PositionX ?? baseVisual?.Position?.X ?? baseStep.PositionX;
            const nextY = step.PositionY ?? baseVisual?.Position?.Y ?? baseStep.PositionY;
            if (typeof nextX === 'number' && Number.isFinite(nextX) && typeof nextY === 'number' && Number.isFinite(nextY)) {
                out.VisualNodesByID ??= {};
                const targetKey = nextVisualKey ?? stepKey;
                out.VisualNodesByID[targetKey] = {
                    ...(out.VisualNodesByID[targetKey] ?? {}),
                    Position: NormalizeWorkflowPoint({ X: nextX, Y: nextY }),
                };
            }
        } else if (legacyPosChanged && visualPosChanged && nextVisual?.Position) {
            if (step.PositionX !== nextVisual.Position.X || step.PositionY !== nextVisual.Position.Y) {
                throw new Error(
                    `Contradictory dual geometry edit on step "${stepKey}": legacy (${String(step.PositionX)}, ${String(step.PositionY)}) disagrees with visual overlay (${nextVisual.Position.X}, ${nextVisual.Position.Y}).`,
                );
            }
        }

        const currentVisualAfterPos = out.VisualNodesByID?.[nextVisualKey ?? stepKey];
        const visualSizeChanged = !sizesEqual(baseVisual?.Size, nextVisual?.Size);
        const legacySizeChanged =
            step.Width !== baseStep.Width || step.Height !== baseStep.Height;

        if (legacySizeChanged && !visualSizeChanged) {
            const nextW = step.Width ?? baseVisual?.Size?.Width ?? baseStep.Width;
            const nextH = step.Height ?? baseVisual?.Size?.Height ?? baseStep.Height;
            if (
                typeof nextW === 'number' &&
                Number.isFinite(nextW) &&
                nextW >= MIN_WORKFLOW_ELEMENT_SIZE_PX &&
                typeof nextH === 'number' &&
                Number.isFinite(nextH) &&
                nextH >= MIN_WORKFLOW_ELEMENT_SIZE_PX
            ) {
                out.VisualNodesByID ??= {};
                const targetKey = nextVisualKey ?? stepKey;
                out.VisualNodesByID[targetKey] = {
                    ...(currentVisualAfterPos ?? {}),
                    Size: NormalizeWorkflowSize({ Width: nextW, Height: nextH }),
                };
            }
        } else if (legacySizeChanged && visualSizeChanged && nextVisual?.Size) {
            if (step.Width !== nextVisual.Size.Width || step.Height !== nextVisual.Size.Height) {
                throw new Error(
                    `Contradictory dual size edit on step "${stepKey}": legacy (${String(step.Width)}x${String(step.Height)}) disagrees with visual overlay (${nextVisual.Size.Width}x${nextVisual.Size.Height}).`,
                );
            }
        }
    }
    SyncWorkflowVisualMirrorsInPlace(out);
    return out;
}
