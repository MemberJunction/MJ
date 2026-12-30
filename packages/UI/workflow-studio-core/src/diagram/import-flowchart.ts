import {
    CanonicalDiagramKey,
    NormalizeDiagramDocument,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramNode,
    type DiagramShapeKind,
} from '@memberjunction/diagram-core';
import { ApplyWorkflowDraftOperations } from '../operations.js';
import type { WorkflowDraftDocument, WorkflowDraftOperation, WorkflowDraftStep } from '../types.js';
import { ApplyWorkflowVisualOperations } from './visual-operations.js';
import {
    WORKFLOW_LOGICAL_LAYER_ID,
    WORKFLOW_LOGICAL_PAGE_ID,
    type WorkflowVisualOperation,
} from './visual-types.js';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype', WORKFLOW_LOGICAL_PAGE_ID, WORKFLOW_LOGICAL_LAYER_ID]);
const MAX_SLUG_LENGTH = 96; // Keeps generated temporary slugs well under the 128-char slug limit

/** Diagnostic finding emitted by dry-run flowchart conversion (§5.3). */
export interface WorkflowFlowchartImportDiagnostic {
    Code:
        | 'InvalidDiagram'
        | 'EmptyFlowchart'
        | 'MissingStart'
        | 'AmbiguousStart'
        | 'DisconnectedNodes'
        | 'UnsupportedCycle'
        | 'MultiPageSelected'
        | 'LiveCardStripped'
        | 'ParallelEdgeDropped'
        | 'UnboundStep'
        | 'EdgeLabelAsDescription';
    Severity: 'error' | 'warning';
    ElementID?: string;
    Message: string;
}

/** Explicit unresolved executable binding that a human or Agent Manager must bind before publishing (§5.3). */
export interface WorkflowUnresolvedBinding {
    TempStepID: string;
    StepName: string;
    StepType: WorkflowDraftStep['StepType'];
    SourceShapeKind: DiagramShapeKind;
    RequiredBinding: 'ActionID' | 'PromptID' | 'SubAgentID' | 'DecisionConfiguration' | 'HumanReviewOnly';
    Reason: string;
}

/** Candidate step summary returned by `ConvertDiagramToWorkflowCandidate`. */
export interface WorkflowCandidateStepSummary {
    TempStepID: string;
    Label: string;
    SuggestedStepType: WorkflowDraftStep['StepType'];
    SourceShapeKind: DiagramShapeKind;
    StartingStep: boolean;
    RequiresBinding: boolean;
    Position: { X: number; Y: number };
}

/** Candidate path summary returned by `ConvertDiagramToWorkflowCandidate`. */
export interface WorkflowCandidatePathSummary {
    TempPathID: string;
    OriginTempStepID: string;
    DestinationTempStepID: string;
    Description?: string;
}

/** Options for `ConvertDiagramToWorkflowCandidate` (§5.3). */
export interface ConvertFlowchartOptions {
    /** Optional page ID to convert when the source diagram has multiple pages (defaults to first page). */
    PageID?: string;
    /** Target draft used to allocate collision-free temporary IDs and build the dry-run `PreviewDraft`. */
    TargetDraft: WorkflowDraftDocument;
}

/**
 * Dry-run result of converting a validated `DiagramDocument` into unbound Workflow draft operations (§5.3).
 * Never publishes, never executes, and never synthesizes executable conditions, expressions, or live IDs from labels.
 */
export interface WorkflowFlowchartConversionResult {
    Success: boolean;
    SelectedPageID: string;
    Errors: WorkflowFlowchartImportDiagnostic[];
    Warnings: WorkflowFlowchartImportDiagnostic[];
    Losses: WorkflowFlowchartImportDiagnostic[];
    UnresolvedBindings: WorkflowUnresolvedBinding[];
    CandidateSteps: WorkflowCandidateStepSummary[];
    CandidatePaths: WorkflowCandidatePathSummary[];
    StepOperations: WorkflowDraftOperation[];
    PathOperations: WorkflowDraftOperation[];
    VisualOperations: WorkflowVisualOperation[];
    /** Dry-run preview draft built on a private copy when `Success` is true (never persisted by converter). */
    PreviewDraft?: WorkflowDraftDocument;
}

function toSafeSlug(raw: string, fallback: string): string {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_SLUG_LENGTH);
    if (!cleaned || UNSAFE_KEYS.has(cleaned) || !/^[a-z0-9]/.test(cleaned)) {
        return fallback;
    }
    return cleaned;
}

function mapShapeToCandidateStep(shape: DiagramShapeKind): {
    StepType: WorkflowDraftStep['StepType'];
    RequiredBinding: WorkflowUnresolvedBinding['RequiredBinding'];
    Reason: string;
} {
    switch (shape) {
        case 'decision':
            return {
                StepType: 'Decision',
                RequiredBinding: 'DecisionConfiguration',
                Reason: 'Decision step requires explicit structured questions and branch conditions (ReadFlowDecisionStepConfiguration).',
            };
        case 'subprocess':
            return {
                StepType: 'Sub-Agent',
                RequiredBinding: 'SubAgentID',
                Reason: 'Subprocess shape requires an explicit authorized SubAgentID or loop configuration.',
            };
        case 'manual-operation':
        case 'actor':
        case 'start-end':
            return {
                StepType: 'Human',
                RequiredBinding: 'HumanReviewOnly',
                Reason: 'Human/terminal step requires explicit review instructions; no external action is bound.',
            };
        default:
            return {
                StepType: 'Action',
                RequiredBinding: 'ActionID',
                Reason: 'Candidate step requires an explicit authorized ActionID, PromptID, or Human step assignment.',
            };
    }
}

function detectDirectedCycle(nodeIds: readonly string[], edges: ReadonlyArray<{ From: string; To: string }>): string[] {
    const adj = new Map<string, string[]>();
    for (const id of nodeIds) adj.set(id, []);
    for (const edge of edges) {
        adj.get(edge.From)?.push(edge.To);
    }
    const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
    const cycleNodes = new Set<string>();

    const dfs = (u: string): void => {
        state.set(u, 1);
        for (const v of adj.get(u) ?? []) {
            const st = state.get(v) ?? 0;
            if (st === 1) {
                cycleNodes.add(v);
            } else if (st === 0) {
                dfs(v);
            }
        }
        state.set(u, 2);
    };

    for (const id of nodeIds) {
        if ((state.get(id) ?? 0) === 0) dfs(id);
    }
    return [...cycleNodes];
}

function detectStartCandidates(
    nodes: readonly DiagramNode[],
    incomingCount: ReadonlyMap<string, number>,
): DiagramNode[] {
    const roots = nodes.filter((n) => (incomingCount.get(CanonicalDiagramKey(n.ID)) ?? 0) === 0);
    const startEndRoots = roots.filter((n) => n.Kind === 'start-end');
    if (startEndRoots.length > 0) return startEndRoots;
    return roots;
}

/**
 * Pure dry-run converter translating a validated `DiagramDocument` into unbound Workflow draft operations (§5.3).
 *
 * Hard invariants:
 * - Rejects ambiguous start topology (0 or >1 start roots) and unsupported directed cycles without emitting operations.
 * - Converts edge labels to `Description` ONLY — `Condition` is NEVER synthesized from label text.
 * - Strips live `Card` references with explicit loss diagnostics.
 * - Keeps groups and annotations purely visual (0 execution impact).
 * - Flags every unbound candidate step explicitly in `UnresolvedBindings`.
 */
export function ConvertDiagramToWorkflowCandidate(
    sourceDoc: DiagramDocument,
    options: ConvertFlowchartOptions,
): WorkflowFlowchartConversionResult {
    const errors: WorkflowFlowchartImportDiagnostic[] = [];
    const warnings: WorkflowFlowchartImportDiagnostic[] = [];
    const losses: WorkflowFlowchartImportDiagnostic[] = [];

    let normalized: DiagramDocument;
    try {
        normalized = NormalizeDiagramDocument(sourceDoc);
    } catch (error) {
        errors.push({
            Code: 'InvalidDiagram',
            Severity: 'error',
            Message: error instanceof Error ? error.message : 'Invalid diagram document.',
        });
        return emptyFailure(errors, warnings, losses, sourceDoc?.Pages?.[0]?.ID ?? 'page-1');
    }
    const validationIssues = ValidateDiagramDocument(normalized).filter((i) => i.Severity === 'error');
    if (validationIssues.length > 0) {
        for (const issue of validationIssues) {
            errors.push({
                Code: 'InvalidDiagram',
                Severity: 'error',
                ElementID: issue.ElementID,
                Message: issue.Message,
            });
        }
        return emptyFailure(errors, warnings, losses, normalized.Pages?.[0]?.ID ?? 'page-1');
    }

    const pages = normalized.Pages ?? [{ ID: 'page-1', Name: 'Page 1', Order: 0 }];
    const selectedPage =
        (options.PageID ? pages.find((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(options.PageID!)) : undefined) ??
        pages[0]!;
    if (pages.length > 1) {
        warnings.push({
            Code: 'MultiPageSelected',
            Severity: 'warning',
            Message: `Source diagram has ${pages.length} pages; converting page "${selectedPage.Name}" (${selectedPage.ID}) only.`,
        });
    }

    const selectedPageKey = CanonicalDiagramKey(selectedPage.ID);
    const pageNodes = normalized.Nodes.filter((n) => CanonicalDiagramKey(n.PageID ?? selectedPage.ID) === selectedPageKey);
    const pageNodeKeys = new Set(pageNodes.map((n) => CanonicalDiagramKey(n.ID)));
    const pageEdges = normalized.Edges.filter(
        (e) =>
            CanonicalDiagramKey(e.PageID ?? selectedPage.ID) === selectedPageKey &&
            pageNodeKeys.has(CanonicalDiagramKey(e.SourceNodeID)) &&
            pageNodeKeys.has(CanonicalDiagramKey(e.TargetNodeID)),
    );
    const pageGroups = normalized.Groups.filter((g) => CanonicalDiagramKey(g.PageID ?? selectedPage.ID) === selectedPageKey);
    const pageAnnotations = (normalized.Annotations ?? []).filter(
        (a) => CanonicalDiagramKey(a.PageID ?? selectedPage.ID) === selectedPageKey,
    );

    // Strip any live data cards — workflow drafts never inherit embedded card references (§5.3).
    const executableNodes: DiagramNode[] = [];
    for (const node of pageNodes) {
        if (node.Card || node.Kind === 'card') {
            losses.push({
                Code: 'LiveCardStripped',
                Severity: 'warning',
                ElementID: node.ID,
                Message: `Live card reference on "${node.Label || node.ID}" was excluded from workflow conversion.`,
            });
            if (node.Kind === 'card') continue;
        }
        if (node.Kind === 'sticky' || node.Kind === 'callout' || node.Kind === 'note') {
            // Decorative note shapes stay visual annotations rather than executable steps.
            continue;
        }
        executableNodes.push(node);
    }

    if (executableNodes.length === 0) {
        errors.push({
            Code: 'EmptyFlowchart',
            Severity: 'error',
            Message: 'Selected page contains no convertible flowchart steps.',
        });
        return emptyFailure(errors, warnings, losses, selectedPage.ID);
    }

    const execNodeKeys = new Set(executableNodes.map((n) => CanonicalDiagramKey(n.ID)));
    const execEdges = pageEdges.filter(
        (e) => execNodeKeys.has(CanonicalDiagramKey(e.SourceNodeID)) && execNodeKeys.has(CanonicalDiagramKey(e.TargetNodeID)),
    );

    const incomingCount = new Map<string, number>();
    for (const node of executableNodes) incomingCount.set(CanonicalDiagramKey(node.ID), 0);
    for (const edge of execEdges) {
        const toKey = CanonicalDiagramKey(edge.TargetNodeID);
        incomingCount.set(toKey, (incomingCount.get(toKey) ?? 0) + 1);
    }

    const startCandidates = detectStartCandidates(executableNodes, incomingCount);
    if (startCandidates.length === 0) {
        errors.push({
            Code: 'MissingStart',
            Severity: 'error',
            Message: 'Flowchart has no unambiguous entry step (every node has incoming connectors).',
        });
        return emptyFailure(errors, warnings, losses, selectedPage.ID);
    }
    if (startCandidates.length > 1) {
        errors.push({
            Code: 'AmbiguousStart',
            Severity: 'error',
            Message: `Flowchart has ${startCandidates.length} ambiguous start candidates (${startCandidates.map((n) => n.Label || n.ID).join(', ')}); select or mark a single start step.`,
        });
        return emptyFailure(errors, warnings, losses, selectedPage.ID);
    }

    const cycleNodes = detectDirectedCycle(
        executableNodes.map((n) => CanonicalDiagramKey(n.ID)),
        execEdges.map((e) => ({ From: CanonicalDiagramKey(e.SourceNodeID), To: CanonicalDiagramKey(e.TargetNodeID) })),
    );
    if (cycleNodes.length > 0) {
        errors.push({
            Code: 'UnsupportedCycle',
            Severity: 'error',
            ElementID: cycleNodes[0],
            Message: `Flowchart contains an unsupported directed cycle involving ${cycleNodes.length} node(s); model loops explicitly as ForEach or While steps.`,
        });
        return emptyFailure(errors, warnings, losses, selectedPage.ID);
    }

    const startNodeKey = CanonicalDiagramKey(startCandidates[0]!.ID);

    // Check reachability from the unique start step.
    const reachable = new Set<string>();
    const queue = [startNodeKey];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (reachable.has(cur)) continue;
        reachable.add(cur);
        for (const edge of execEdges) {
            if (CanonicalDiagramKey(edge.SourceNodeID) === cur) {
                queue.push(CanonicalDiagramKey(edge.TargetNodeID));
            }
        }
    }
    const unreachableNodes = executableNodes.filter((n) => !reachable.has(CanonicalDiagramKey(n.ID)));
    if (unreachableNodes.length > 0) {
        warnings.push({
            Code: 'DisconnectedNodes',
            Severity: 'warning',
            ElementID: unreachableNodes[0]!.ID,
            Message: `${unreachableNodes.length} step(s) are not reachable from the start step and must be connected before publishing.`,
        });
    }

    // Allocate collision-free lowercase temporary canonical IDs.
    const targetDraft = options.TargetDraft;
    const usedIds = new Set<string>([
        WORKFLOW_LOGICAL_PAGE_ID,
        WORKFLOW_LOGICAL_LAYER_ID,
        ...Object.keys(targetDraft.StepsByID),
        ...Object.keys(targetDraft.PathsByID),
        ...Object.keys(targetDraft.VisualGroupsByID ?? {}),
        ...Object.keys(targetDraft.VisualAnnotationsByID ?? {}),
    ]);
    const allocId = (prefix: string, raw: string, index: number): string => {
        const base = `${prefix}_${toSafeSlug(raw, String(index + 1))}`;
        if (!usedIds.has(base)) {
            usedIds.add(base);
            return base;
        }
        let counter = 2;
        while (usedIds.has(`${base}-${counter}`)) counter++;
        const nextId = `${base}-${counter}`;
        usedIds.add(nextId);
        return nextId;
    };

    const stepIdByOrigKey = new Map<string, string>();
    const groupIdByOrigKey = new Map<string, string>();

    const visualOps: WorkflowVisualOperation[] = [];
    const stepOps: WorkflowDraftOperation[] = [];
    const pathOps: WorkflowDraftOperation[] = [];
    const candidateSteps: WorkflowCandidateStepSummary[] = [];
    const candidatePaths: WorkflowCandidatePathSummary[] = [];
    const unresolvedBindings: WorkflowUnresolvedBinding[] = [];

    let rev = targetDraft.Revision;

    // 1. Add executable candidate steps (strictly unbound; never infer ActionID/PromptID/SubAgentID/Condition).
    const existingHasStart = Object.values(targetDraft.StepsByID).some((s) => s.StartingStep);
    for (let i = 0; i < executableNodes.length; i++) {
        const node = executableNodes[i]!;
        const origKey = CanonicalDiagramKey(node.ID);
        const tempStepId = allocId('step', node.ID, i);
        stepIdByOrigKey.set(origKey, tempStepId);

        const mapped = mapShapeToCandidateStep(node.Kind);
        const isStart = !existingHasStart && origKey === startNodeKey;
        const stepLabel = (node.Label ?? '').trim() || `Imported step ${i + 1}`;
        const pos = { X: Math.round(node.Position.X), Y: Math.round(node.Position.Y) };
        const size = { Width: Math.max(80, Math.round(node.Size.Width)), Height: Math.max(48, Math.round(node.Size.Height)) };

        const draftStep: WorkflowDraftStep = {
            Name: stepLabel,
            StepType: mapped.StepType,
            StartingStep: isStart,
            Status: 'Active',
            PositionX: pos.X,
            PositionY: pos.Y,
            Width: size.Width,
            Height: size.Height,
        };
        if (mapped.StepType === 'Decision') {
            draftStep.Configuration = {
                key: toSafeSlug(tempStepId, `decision_${i + 1}`).replaceAll('-', '_'),
                state: 'payload',
                questions: {},
            };
        }

        stepOps.push({
            Type: 'add_step',
            StepID: tempStepId,
            Step: draftStep,
            ExpectedRevision: rev++,
        });

        candidateSteps.push({
            TempStepID: tempStepId,
            Label: stepLabel,
            SuggestedStepType: mapped.StepType,
            SourceShapeKind: node.Kind,
            StartingStep: isStart,
            RequiresBinding: true,
            Position: pos,
        });

        unresolvedBindings.push({
            TempStepID: tempStepId,
            StepName: stepLabel,
            StepType: mapped.StepType,
            SourceShapeKind: node.Kind,
            RequiredBinding: mapped.RequiredBinding,
            Reason: mapped.Reason,
        });
    }

    // 2. Connect candidate paths; edge labels become Description ONLY (Condition is NEVER inferred, §5.3).
    const seenPairs = new Set<string>();
    for (let i = 0; i < execEdges.length; i++) {
        const edge = execEdges[i]!;
        const fromId = stepIdByOrigKey.get(CanonicalDiagramKey(edge.SourceNodeID));
        const toId = stepIdByOrigKey.get(CanonicalDiagramKey(edge.TargetNodeID));
        if (!fromId || !toId) continue;
        const pairKey = `${fromId}->${toId}`;
        if (seenPairs.has(pairKey)) {
            const droppedLabel = edge.Label?.trim();
            losses.push({
                Code: 'ParallelEdgeDropped',
                Severity: 'warning',
                ElementID: edge.ID,
                Message: droppedLabel
                    ? `Parallel connector "${droppedLabel}" (${edge.ID}) between "${fromId}" and "${toId}" was dropped; combine or model distinct branch conditions explicitly.`
                    : `Parallel connector (${edge.ID}) between "${fromId}" and "${toId}" was dropped.`,
            });
            continue;
        }
        seenPairs.add(pairKey);

        const tempPathId = allocId('path', edge.ID, i);
        const description = edge.Label?.trim() || undefined;
        if (description) {
            warnings.push({
                Code: 'EdgeLabelAsDescription',
                Severity: 'warning',
                ElementID: tempPathId,
                Message: `Connector label "${description}" was stored as Description only; author explicit branch Condition if conditional.`,
            });
        }

        pathOps.push({
            Type: 'connect_steps',
            PathID: tempPathId,
            Path: {
                OriginStepID: fromId,
                DestinationStepID: toId,
                Priority: 0,
                ...(description ? { Description: description } : {}),
            },
            ExpectedRevision: rev++,
        });

        candidatePaths.push({
            TempPathID: tempPathId,
            OriginTempStepID: fromId,
            DestinationTempStepID: toId,
            ...(description ? { Description: description } : {}),
        });
    }

    // 3. Visual groups & annotations (zero execution impact).
    for (let i = 0; i < pageGroups.length; i++) {
        const g = pageGroups[i]!;
        const slug = allocId('group', g.ID, i);
        groupIdByOrigKey.set(CanonicalDiagramKey(g.ID), slug);
    }

    const visualBaseRev = rev;
    for (const g of pageGroups) {
        const slug = groupIdByOrigKey.get(CanonicalDiagramKey(g.ID))!;
        const parentSlug = g.ParentGroupID ? groupIdByOrigKey.get(CanonicalDiagramKey(g.ParentGroupID)) : undefined;
        visualOps.push({
            Type: 'upsert_visual_group',
            GroupID: slug,
            Group: {
                Kind: g.Kind === 'swimlane' ? 'swimlane' : 'group',
                Label: (g.Label ?? '').trim() || slug,
                Position: { X: Math.round(g.Position.X), Y: Math.round(g.Position.Y) },
                Size: { Width: Math.max(80, Math.round(g.Size.Width)), Height: Math.max(60, Math.round(g.Size.Height)) },
                ...(parentSlug ? { ParentGroupID: parentSlug } : {}),
                ...(g.Orientation ? { Orientation: g.Orientation } : {}),
            },
            ExpectedRevision: visualBaseRev,
        });
    }

    // Attach step visual geometry & group memberships.
    for (const node of executableNodes) {
        const tempStepId = stepIdByOrigKey.get(CanonicalDiagramKey(node.ID))!;
        const groupSlug = node.GroupID ? groupIdByOrigKey.get(CanonicalDiagramKey(node.GroupID)) : undefined;
        visualOps.push({
            Type: 'set_visual_geometry',
            StepID: tempStepId,
            Geometry: {
                Position: { X: Math.round(node.Position.X), Y: Math.round(node.Position.Y) },
                Size: { Width: Math.max(80, Math.round(node.Size.Width)), Height: Math.max(48, Math.round(node.Size.Height)) },
                ...(groupSlug ? { GroupID: groupSlug } : {}),
                ...(node.Kind !== 'card' && node.Kind !== 'page-reference' ? { Shape: node.Kind } : {}),
            },
            ExpectedRevision: visualBaseRev,
        });
    }

    // Convert diagram annotations + decorative sticky/callout/note nodes into visual annotations.
    let annIdx = 0;
    for (const ann of pageAnnotations) {
        if (ann.Card) {
            losses.push({
                Code: 'LiveCardStripped',
                Severity: 'warning',
                ElementID: ann.ID,
                Message: `Live card reference on annotation "${ann.ID}" was excluded from workflow conversion.`,
            });
        }
        const slug = allocId('note', ann.ID, annIdx++);
        visualOps.push({
            Type: 'upsert_visual_annotation',
            AnnotationID: slug,
            Annotation: {
                Kind: ann.Kind,
                Text: ann.Text,
                Position: { X: Math.round(ann.Position.X), Y: Math.round(ann.Position.Y) },
                Size: { Width: Math.max(60, Math.round(ann.Size.Width)), Height: Math.max(40, Math.round(ann.Size.Height)) },
                ...(ann.Tone ? { Tone: ann.Tone } : {}),
            },
            ExpectedRevision: visualBaseRev,
        });
    }
    for (const node of pageNodes) {
        if (node.Kind !== 'sticky' && node.Kind !== 'callout' && node.Kind !== 'note') continue;
        const slug = allocId('note', node.ID, annIdx++);
        visualOps.push({
            Type: 'upsert_visual_annotation',
            AnnotationID: slug,
            Annotation: {
                Kind: node.Kind === 'callout' ? 'callout' : 'sticky',
                Text: (node.Label ?? '').trim() || 'Note',
                Position: { X: Math.round(node.Position.X), Y: Math.round(node.Position.Y) },
                Size: { Width: Math.max(60, Math.round(node.Size.Width)), Height: Math.max(40, Math.round(node.Size.Height)) },
            },
            ExpectedRevision: visualBaseRev,
        });
    }

    // Build dry-run preview draft on a private copy via the real draft & visual operation engines (§5.3).
    const afterStruct = ApplyWorkflowDraftOperations(targetDraft, [...stepOps, ...pathOps]);
    const previewDraft =
        visualOps.length > 0
            ? ApplyWorkflowVisualOperations(afterStruct, visualOps, { AtomicBatch: true })
            : afterStruct;

    return {
        Success: true,
        SelectedPageID: selectedPage.ID,
        Errors: errors,
        Warnings: warnings,
        Losses: losses,
        UnresolvedBindings: unresolvedBindings,
        CandidateSteps: candidateSteps,
        CandidatePaths: candidatePaths,
        StepOperations: stepOps,
        PathOperations: pathOps,
        VisualOperations: visualOps,
        PreviewDraft: previewDraft,
    };
}

function emptyFailure(
    errors: WorkflowFlowchartImportDiagnostic[],
    warnings: WorkflowFlowchartImportDiagnostic[],
    losses: WorkflowFlowchartImportDiagnostic[],
    selectedPageId: string,
): WorkflowFlowchartConversionResult {
    return {
        Success: false,
        SelectedPageID: selectedPageId,
        Errors: errors,
        Warnings: warnings,
        Losses: losses,
        UnresolvedBindings: [],
        CandidateSteps: [],
        CandidatePaths: [],
        StepOperations: [],
        PathOperations: [],
        VisualOperations: [],
    };
}
