import {
  type DiagramDocument,
  type DiagramOperation,
  type DiagramPoint,
  type DiagramSelection,
} from '@memberjunction/diagram-core';
import type { DiagramStencilDefinition } from '@memberjunction/diagram-core/dom';
import type { MJAIAgentStepEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import {
  ApplyWorkflowCompoundLayout,
  ApplyWorkflowDraftOperation,
  ApplyWorkflowEdgeGeometry,
  ApplyWorkflowNodeGeometry,
  CreateWorkflowDraft,
  IsWorkflowDiagramOverlay,
  NormalizeWorkflowVisualKey,
  type WorkflowDiagramOverlay,
  type WorkflowDraftDocument,
  type WorkflowVisualAnnotationKind,
  type WorkflowVisualGroupKind,
  type WorkflowVisualOperation,
} from '@memberjunction/workflow-studio-core';
import {
  ApplyWorkflowVisualOperation,
  ApplyWorkflowVisualOperations,
  LayoutDirectionToWorkflowDirection,
  ProjectWorkflowToDiagram,
  ResolveWorkflowDirection,
  WorkflowDirectionToLayoutDirection,
} from '@memberjunction/workflow-studio-core/diagram';
import type { FlowLayoutDirection, FlowNodeTypeConfig } from '../interfaces/flow-types';
import { AddDraftStep, ConnectDraft } from './draft-canvas';

/** Prefix identifying Workflow step stencils in `<mj-diagram-canvas>` palette. */
export const WORKFLOW_STEP_STENCIL_PREFIX = 'wf-step:';

/** Prefix identifying non-functional decorative stencils (zero execution impact). */
export const WORKFLOW_DECOR_STENCIL_PREFIX = 'wf-decor:';

/** Decorative stencil IDs available right inside the Workflow Editor palette. */
export type WorkflowDecorativeStencilKind = 'group' | 'swimlane' | 'sticky' | 'callout' | 'label';

/** Semantic MJ design token swatches offered for decorative zone/note tinting (zero hardcoded colors). */
export const WORKFLOW_DECORATIVE_TINT_TOKENS: ReadonlyArray<{ Label: string; Token: string }> = [
  { Label: 'Brand', Token: 'var(--mj-brand-primary)' },
  { Label: 'Info', Token: 'var(--mj-status-info)' },
  { Label: 'Success', Token: 'var(--mj-status-success)' },
  { Label: 'Warning', Token: 'var(--mj-status-warning)' },
  { Label: 'Error', Token: 'var(--mj-status-error)' },
  { Label: 'Violet', Token: 'var(--mj-text-violet)' },
  { Label: 'Neutral', Token: 'var(--mj-text-muted)' },
];

/** Resolves the authoritative canvas layout direction for a Workflow draft (`'TB'` → `'vertical'`, `'LR'` → `'horizontal'`, §5.3). */
export function ResolveDraftLayoutDirection(draft: WorkflowDraftDocument): FlowLayoutDirection {
  return WorkflowDirectionToLayoutDirection(ResolveWorkflowDirection(draft));
}

/**
 * Safely extracts and validates `AIAgent.TypeConfiguration.diagram` for overlay-first read
 * in read-only Agent Form and entity-backed views (§2.5.2). Returns `null` when absent or malformed.
 */
export function ParseAgentDiagramOverlay(typeConfiguration: string | null | undefined): WorkflowDiagramOverlay | null {
  if (!typeConfiguration || !typeConfiguration.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(typeConfiguration) as { diagram?: unknown };
    if (!parsed || typeof parsed !== 'object' || !parsed.diagram) return null;
    return IsWorkflowDiagramOverlay(parsed.diagram) ? parsed.diagram : null;
  } catch {
    return null;
  }
}

function mapStepTypeToStencilKind(stepType: string): DiagramStencilDefinition['Kind'] {
  const lower = stepType.toLowerCase();
  if (lower === 'decision' || lower === 'choice') return 'decision';
  if (lower === 'foreach' || lower === 'while' || lower === 'sub-agent') return 'subprocess';
  if (lower === 'human' || lower === 'wait' || lower === 'external') return 'manual-operation';
  return 'process';
}

function mapStepTypeToAccentToken(stepType: string): string {
  const lower = stepType.toLowerCase();
  if (lower === 'decision' || lower === 'choice') return 'var(--mj-status-info)';
  if (lower === 'foreach' || lower === 'while') return 'var(--mj-status-warning)';
  if (lower === 'sub-agent') return 'var(--mj-status-success)';
  if (lower === 'human') return 'var(--mj-text-violet)';
  if (lower === 'prompt') return 'var(--mj-text-violet)';
  return 'var(--mj-brand-primary)';
}

/**
 * Builds the unified Workflow palette combining executable step types and the full
 * decorative/non-functional annotation palette (shaded sections, swimlanes, sticky notes,
 * callouts, and floating text labels — 0 execution impact).
 */
export function BuildWorkflowCanvasStencils(nodeTypes: readonly FlowNodeTypeConfig[]): DiagramStencilDefinition[] {
  const stepStencils: DiagramStencilDefinition[] = nodeTypes
    .filter((nt) => nt.Draggable !== false)
    .map((nt) => ({
      ID: `${WORKFLOW_STEP_STENCIL_PREFIX}${nt.Type}`,
      Kind: mapStepTypeToStencilKind(nt.Type),
      Label: nt.Label,
      DefaultLabel: nt.Label,
      DefaultSubtitle: nt.Category ?? nt.Type,
      DefaultSize: { Width: 240, Height: 96 },
      AccentColor: mapStepTypeToAccentToken(nt.Type),
      Description: nt.Description,
    }));

  const decorativeStencils: DiagramStencilDefinition[] = [
    {
      ID: `${WORKFLOW_DECOR_STENCIL_PREFIX}group`,
      Kind: 'group',
      Label: 'Section / Phase',
      DefaultLabel: 'Phase Section',
      DefaultSubtitle: 'Decorative background zone (0 execution impact)',
      DefaultSize: { Width: 380, Height: 240 },
      AccentColor: 'var(--mj-brand-primary)',
    },
    {
      ID: `${WORKFLOW_DECOR_STENCIL_PREFIX}swimlane`,
      Kind: 'swimlane',
      Label: 'Swimlane',
      DefaultLabel: 'Team Swimlane',
      DefaultSubtitle: 'Decorative lane (0 execution impact)',
      DefaultSize: { Width: 440, Height: 240 },
      AccentColor: 'var(--mj-status-info)',
    },
    {
      ID: `${WORKFLOW_DECOR_STENCIL_PREFIX}sticky`,
      Kind: 'sticky',
      Label: 'Sticky Note',
      DefaultLabel: 'Review note',
      DefaultSubtitle: 'Decorative sticky note',
      DefaultSize: { Width: 188, Height: 116 },
      AccentColor: 'var(--mj-status-warning)',
    },
    {
      ID: `${WORKFLOW_DECOR_STENCIL_PREFIX}callout`,
      Kind: 'callout',
      Label: 'Callout Box',
      DefaultLabel: 'Callout note',
      DefaultSubtitle: 'Decorative callout',
      DefaultSize: { Width: 216, Height: 104 },
      AccentColor: 'var(--mj-status-info)',
    },
    {
      ID: `${WORKFLOW_DECOR_STENCIL_PREFIX}label`,
      Kind: 'note',
      Label: 'Text Label',
      DefaultLabel: 'Section heading',
      DefaultSubtitle: 'Floating text label',
      DefaultSize: { Width: 184, Height: 56 },
      AccentColor: 'var(--mj-text-secondary)',
    },
  ];

  return [...stepStencils, ...decorativeStencils];
}

/** Projects a `WorkflowDraftDocument` to a live interactive `DiagramDocument` for `<mj-diagram-canvas>`. */
export function BuildWorkflowCanvasDocument(
  draft: WorkflowDraftDocument,
  options: {
    StudioMode: 'simple' | 'pro';
    ActivePresenceStepID?: string | null;
    PreviewStepStatuses?: Readonly<Record<string, string>> | null;
    NodeTypes?: readonly FlowNodeTypeConfig[];
  },
): DiagramDocument {
  const iconsByType: Record<string, string> = {};
  const subtitlesByType: Record<string, string> = {};
  for (const nt of options.NodeTypes ?? []) {
    if (nt.Icon) iconsByType[nt.Type] = nt.Icon;
    subtitlesByType[nt.Type] = nt.Label;
  }
  return ProjectWorkflowToDiagram(draft, {
    SafeLabelsOnly: false,
    StudioMode: options.StudioMode,
    ActivePresenceStepID: options.ActivePresenceStepID,
    PreviewStepStatuses: options.PreviewStepStatuses,
    StepIconsByType: iconsByType,
    StepSubtitlesByType: subtitlesByType,
  });
}

/**
 * Projects a persisted read-only Flow agent + its `TypeConfiguration.diagram` overlay into a
 * `DiagramDocument` for the Agent Form (`[EditMode]="false"`), reading authored overlay first,
 * legacy columns second, and computed TB layout last (§2.5.2).
 */
export function BuildReadOnlyEntityCanvasDocument(
  agentId: string,
  agentName: string,
  steps: readonly MJAIAgentStepEntity[],
  paths: readonly MJAIAgentStepPathEntity[],
  overlay: WorkflowDiagramOverlay | null,
  nodeTypes?: readonly FlowNodeTypeConfig[],
): DiagramDocument {
  const draft = CreateWorkflowDraft({ Name: agentName || 'Workflow' });
  draft.Base = { AgentID: agentId };

  for (const step of steps) {
    const key = NormalizeWorkflowVisualKey(step.ID);
    draft.StepsByID[key] = {
      Name: step.Name,
      StepType: step.StepType,
      StartingStep: step.StartingStep === true,
      Status: step.Status,
      ...(step.PositionX != null ? { PositionX: step.PositionX } : {}),
      ...(step.PositionY != null ? { PositionY: step.PositionY } : {}),
      ...(step.Width != null ? { Width: step.Width } : {}),
      ...(step.Height != null ? { Height: step.Height } : {}),
    };
  }

  for (const [idx, path] of paths.entries()) {
    const key = NormalizeWorkflowVisualKey(path.ID);
    draft.PathsByID[key] = {
      OriginStepID: NormalizeWorkflowVisualKey(path.OriginStepID),
      DestinationStepID: NormalizeWorkflowVisualKey(path.DestinationStepID),
      Priority: path.Priority ?? 0,
      Sequence: idx,
      ...(path.Condition ? { Condition: path.Condition } : {}),
      ...(path.Description ? { Description: path.Description } : {}),
      ...(path.PathPoints ? { PathPoints: path.PathPoints } : {}),
    };
  }

  if (overlay) {
    draft.VisualNodesByID = structuredClone(overlay.NodesByStepID);
    draft.VisualEdgesByID = structuredClone(overlay.EdgesByPathID);
    draft.VisualGroupsByID = structuredClone(overlay.GroupsByID);
    draft.VisualAnnotationsByID = structuredClone(overlay.AnnotationsByID);
    draft.VisualSettings = {
      SchemaVersion: 1,
      ...(overlay.Direction ? { Direction: overlay.Direction } : {}),
      ...(overlay.Theme ? { Theme: structuredClone(overlay.Theme) } : {}),
    };
  }

  return BuildWorkflowCanvasDocument(draft, { StudioMode: 'pro', NodeTypes: nodeTypes });
}

/** Allocates a collision-free lowercase slug ID for a new decorative group or annotation. */
export function CreateDecorativeElementSlug(
  draft: WorkflowDraftDocument,
  prefix: 'zone' | 'lane' | 'sticky' | 'callout' | 'label',
): string {
  const existing = new Set([
    ...Object.keys(draft.VisualGroupsByID ?? {}),
    ...Object.keys(draft.VisualAnnotationsByID ?? {}),
  ]);
  let n = 1;
  while (existing.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

/** Adds a decorative group/swimlane or annotation onto a Workflow draft with 0 execution impact. */
export function AddDecorativeElementToDraft(
  draft: WorkflowDraftDocument,
  kind: WorkflowDecorativeStencilKind,
  position: DiagramPoint,
  customLabel?: string,
): { Draft: WorkflowDraftDocument; ElementID: string; ElementKind: 'group' | 'annotation' } {
  if (kind === 'group' || kind === 'swimlane') {
    const id = CreateDecorativeElementSlug(draft, kind === 'swimlane' ? 'lane' : 'zone');
    const isLane = kind === 'swimlane';
    const next = ApplyWorkflowVisualOperation(draft, {
      ExpectedRevision: draft.Revision,
      Type: 'upsert_visual_group',
      GroupID: id,
      Group: {
        Kind: kind as WorkflowVisualGroupKind,
        Label: customLabel?.trim() || (isLane ? 'Team Swimlane' : 'Phase Section'),
        Position: { X: Math.round(position.X), Y: Math.round(position.Y) },
        Size: isLane ? { Width: 440, Height: 240 } : { Width: 380, Height: 240 },
        Orientation: isLane ? 'horizontal' : undefined,
        AccentToken: isLane ? 'var(--mj-status-info)' : 'var(--mj-brand-primary)',
      },
    });
    return { Draft: next, ElementID: id, ElementKind: 'group' };
  }

  const annKind: WorkflowVisualAnnotationKind = kind;
  const id = CreateDecorativeElementSlug(draft, annKind);
  const defaults: Record<WorkflowVisualAnnotationKind, { Text: string; Width: number; Height: number; Tone: 'warning' | 'info' | 'neutral' }> = {
    sticky: { Text: 'Review note', Width: 188, Height: 116, Tone: 'warning' },
    callout: { Text: 'Callout note', Width: 216, Height: 104, Tone: 'info' },
    label: { Text: 'Section heading', Width: 184, Height: 56, Tone: 'neutral' },
  };
  const cfg = defaults[annKind];
  const next = ApplyWorkflowVisualOperation(draft, {
    ExpectedRevision: draft.Revision,
    Type: 'upsert_visual_annotation',
    AnnotationID: id,
    Annotation: {
      Kind: annKind,
      Text: customLabel?.trim() || cfg.Text,
      Position: { X: Math.round(position.X), Y: Math.round(position.Y) },
      Size: { Width: cfg.Width, Height: cfg.Height },
      Tone: cfg.Tone,
    },
  });
  return { Draft: next, ElementID: id, ElementKind: 'annotation' };
}

/**
 * Translates controlled `<mj-diagram-canvas>` operations (`OperationsRequested`) into canonical
 * Workflow draft mutations (single geometry writer + guarded visual ops, §2.5.2, §5.3).
 */
export function TranslateDiagramOperationsToWorkflowDraft(
  draft: WorkflowDraftDocument,
  operations: readonly DiagramOperation[],
): WorkflowDraftDocument {
  let current = draft;
  const visualBatch: WorkflowVisualOperation[] = [];

  const flushVisualBatch = (): void => {
    if (visualBatch.length === 0) return;
    const rev = current.Revision;
    const stamped = visualBatch.map((op) => ({ ...op, ExpectedRevision: rev }));
    current = ApplyWorkflowVisualOperations(current, stamped, { AtomicBatch: true });
    visualBatch.length = 0;
  };

  for (const op of operations) {
    switch (op.Type) {
      case 'update_node': {
        const changes = op.Changes;
        if (!changes || !current.StepsByID[op.NodeID]) break;
        const patch: Parameters<typeof ApplyWorkflowNodeGeometry>[2] = {};
        if (changes.Position) patch.Position = changes.Position;
        if (changes.Size) patch.Size = changes.Size;
        if (changes.GroupID !== undefined) patch.GroupID = changes.GroupID;
        if (changes.Collapsed !== undefined) patch.Collapsed = changes.Collapsed;
        if (Object.keys(patch).length > 0) {
          visualBatch.push({ Type: 'set_visual_geometry', StepID: op.NodeID, Geometry: patch, ExpectedRevision: current.Revision });
        }
        break;
      }

      case 'update_group': {
        const changes = op.Changes;
        const existing = current.VisualGroupsByID?.[op.GroupID];
        if (!changes || !existing) break;
        visualBatch.push({
          Type: 'upsert_visual_group',
          GroupID: op.GroupID,
          Group: {
            Kind: existing.Kind,
            Label: changes.Label ?? existing.Label,
            Position: changes.Position ?? existing.Position,
            Size: changes.Size ?? existing.Size,
            ...(changes.ParentGroupID !== undefined
              ? { ParentGroupID: changes.ParentGroupID }
              : existing.ParentGroupID !== undefined
                ? { ParentGroupID: existing.ParentGroupID }
                : {}),
            ...(changes.Orientation ?? existing.Orientation ? { Orientation: changes.Orientation ?? existing.Orientation } : {}),
            ...(changes.AccentColor ?? existing.AccentToken ? { AccentToken: changes.AccentColor ?? existing.AccentToken } : {}),
            ...(changes.Collapsed !== undefined
              ? { Collapsed: changes.Collapsed }
              : existing.Collapsed !== undefined
                ? { Collapsed: existing.Collapsed }
                : {}),
          },
          ExpectedRevision: current.Revision,
        });
        break;
      }

      case 'update_annotation': {
        const changes = op.Changes;
        const existing = current.VisualAnnotationsByID?.[op.AnnotationID];
        if (!changes || !existing) break;
        visualBatch.push({
          Type: 'upsert_visual_annotation',
          AnnotationID: op.AnnotationID,
          Annotation: {
            Kind: changes.Kind ?? existing.Kind,
            Text: changes.Text ?? existing.Text,
            Position: changes.Position ?? existing.Position,
            Size: changes.Size ?? existing.Size,
            ...(existing.Anchor ? { Anchor: existing.Anchor } : {}),
            ...(changes.Tone ?? existing.Tone ? { Tone: changes.Tone ?? existing.Tone } : {}),
            ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
          },
          ExpectedRevision: current.Revision,
        });
        break;
      }

      case 'update_edge': {
        const changes = op.Changes;
        if (!changes || !current.PathsByID[op.EdgeID]) break;
        const patch: Parameters<typeof ApplyWorkflowEdgeGeometry>[2] = {};
        if (changes.Routing) patch.Routing = changes.Routing;
        if (changes.Waypoints !== undefined) patch.Waypoints = changes.Waypoints;
        if (Object.keys(patch).length > 0) {
          visualBatch.push({ Type: 'set_visual_edge', PathID: op.EdgeID, Geometry: patch, ExpectedRevision: current.Revision });
        }
        break;
      }

      case 'auto_layout': {
        flushVisualBatch();
        const dir =
          op.Direction === 'TB' || op.Direction === 'LR'
            ? op.Direction
            : op.Direction
              ? LayoutDirectionToWorkflowDirection(op.Direction)
              : ResolveWorkflowDirection(current);
        current = ApplyWorkflowVisualOperation(current, {
          ExpectedRevision: current.Revision,
          Type: 'layout_workflow',
          Direction: dir,
        });
        break;
      }

      case 'delete_node': {
        flushVisualBatch();
        if (current.StepsByID[op.NodeID]) {
          current = ApplyWorkflowDraftOperation(current, {
            ExpectedRevision: current.Revision,
            Type: 'remove_step',
            StepID: op.NodeID,
          });
        }
        break;
      }

      case 'delete_edge': {
        flushVisualBatch();
        if (current.PathsByID[op.EdgeID]) {
          current = ApplyWorkflowDraftOperation(current, {
            ExpectedRevision: current.Revision,
            Type: 'remove_path',
            PathID: op.EdgeID,
          });
        }
        break;
      }

      case 'delete_group': {
        if (current.VisualGroupsByID?.[op.GroupID]) {
          visualBatch.push({ Type: 'remove_visual_group', GroupID: op.GroupID, ExpectedRevision: current.Revision });
        }
        break;
      }

      case 'delete_annotation': {
        if (current.VisualAnnotationsByID?.[op.AnnotationID]) {
          visualBatch.push({ Type: 'remove_visual_annotation', AnnotationID: op.AnnotationID, ExpectedRevision: current.Revision });
        }
        break;
      }

      case 'add_edge': {
        flushVisualBatch();
        current = ConnectDraft(current, op.Edge.SourceNodeID, op.Edge.TargetNodeID);
        break;
      }

      case 'add_node': {
        flushVisualBatch();
        if (op.Node.Kind === 'sticky' || op.Node.Kind === 'callout' || op.Node.Kind === 'note') {
          const decorKind: WorkflowDecorativeStencilKind =
            op.Node.Kind === 'callout' ? 'callout' : op.Node.Kind === 'note' ? 'label' : 'sticky';
          current = AddDecorativeElementToDraft(current, decorKind, op.Node.Position, op.Node.Label).Draft;
        } else {
          const stepType = op.Node.Type ?? (op.Node.Kind === 'decision' ? 'Decision' : op.Node.Kind === 'manual-operation' ? 'Human' : 'Action');
          current = AddDraftStep(current, stepType, op.Node.Label || stepType, op.Node.Position).Document;
        }
        break;
      }

      case 'add_group': {
        flushVisualBatch();
        const kind: WorkflowDecorativeStencilKind = op.Group.Kind === 'swimlane' ? 'swimlane' : 'group';
        current = AddDecorativeElementToDraft(current, kind, op.Group.Position, op.Group.Label).Draft;
        break;
      }

      default:
        break;
    }
  }

  flushVisualBatch();
  return current;
}

/** Applies a controlled delete selection from `<mj-diagram-canvas>` to a `WorkflowDraftDocument`. */
export function DeleteCanvasSelectionFromDraft(
  draft: WorkflowDraftDocument,
  selection: DiagramSelection,
): WorkflowDraftDocument {
  let current = draft;
  for (const edgeId of selection.EdgeIDs) {
    if (current.PathsByID[edgeId]) {
      current = ApplyWorkflowDraftOperation(current, { ExpectedRevision: current.Revision, Type: 'remove_path', PathID: edgeId });
    }
  }
  for (const nodeId of selection.NodeIDs) {
    if (current.StepsByID[nodeId]) {
      current = ApplyWorkflowDraftOperation(current, { ExpectedRevision: current.Revision, Type: 'remove_step', StepID: nodeId });
    }
  }
  const visualDeletes: WorkflowVisualOperation[] = [];
  for (const groupId of selection.GroupIDs) {
    if (current.VisualGroupsByID?.[groupId]) {
      visualDeletes.push({ ExpectedRevision: current.Revision, Type: 'remove_visual_group', GroupID: groupId });
    }
  }
  for (const annId of selection.AnnotationIDs ?? []) {
    if (current.VisualAnnotationsByID?.[annId]) {
      visualDeletes.push({ ExpectedRevision: current.Revision, Type: 'remove_visual_annotation', AnnotationID: annId });
    }
  }
  if (visualDeletes.length > 0) {
    current = ApplyWorkflowVisualOperations(current, visualDeletes, { AtomicBatch: true });
  }
  return current;
}

/** Applies controlled node move deltas from `<mj-diagram-canvas>` through `ApplyWorkflowCompoundLayout`. */
export function ApplyCanvasNodeMovesToDraft(
  draft: WorkflowDraftDocument,
  moves: ReadonlyArray<{ NodeID: string; To: DiagramPoint }>,
): WorkflowDraftDocument {
  const placements = moves
    .filter((m) => Boolean(draft.StepsByID[m.NodeID]))
    .map((m) => ({ StepID: m.NodeID, Position: m.To }));
  if (placements.length === 0) return draft;
  return ApplyWorkflowCompoundLayout(draft, draft.Revision, placements);
}

/** Applies controlled group + member move deltas from `<mj-diagram-canvas>` in one revision. */
export function ApplyCanvasGroupMovesToDraft(
  draft: WorkflowDraftDocument,
  groupMoves: ReadonlyArray<{ GroupID: string; To: DiagramPoint }>,
  memberMoves: ReadonlyArray<{ NodeID: string; To: DiagramPoint }>,
): WorkflowDraftDocument {
  const ops: WorkflowVisualOperation[] = [];
  for (const gm of groupMoves) {
    const existing = draft.VisualGroupsByID?.[gm.GroupID];
    if (!existing) continue;
    ops.push({
      ExpectedRevision: draft.Revision,
      Type: 'upsert_visual_group',
      GroupID: gm.GroupID,
      Group: {
        Kind: existing.Kind,
        Label: existing.Label,
        Position: gm.To,
        Size: existing.Size,
        ...(existing.ParentGroupID !== undefined ? { ParentGroupID: existing.ParentGroupID } : {}),
        ...(existing.Orientation ? { Orientation: existing.Orientation } : {}),
        ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
        ...(existing.Collapsed !== undefined ? { Collapsed: existing.Collapsed } : {}),
      },
    });
  }
  for (const mm of memberMoves) {
    if (!draft.StepsByID[mm.NodeID]) continue;
    ops.push({
      ExpectedRevision: draft.Revision,
      Type: 'set_visual_geometry',
      StepID: mm.NodeID,
      Geometry: { Position: mm.To },
    });
  }
  if (ops.length === 0) return draft;
  return ApplyWorkflowVisualOperations(draft, ops, { AtomicBatch: true });
}
