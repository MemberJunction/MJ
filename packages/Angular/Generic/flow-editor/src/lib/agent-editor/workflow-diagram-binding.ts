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
  ReadWorkflowNodeGeometry,
  ResolveWorkflowVisualKey,
  type WorkflowDiagramOverlay,
  type WorkflowDraftDocument,
  type WorkflowVisualAnnotationAnchor,
  type WorkflowVisualAnnotationKind,
  type WorkflowVisualGroupKind,
  type WorkflowVisualNodeShape,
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
  const doc = ProjectWorkflowToDiagram(draft, {
    SafeLabelsOnly: false,
    StudioMode: options.StudioMode,
    ActivePresenceStepID: options.ActivePresenceStepID,
    PreviewStepStatuses: options.PreviewStepStatuses,
    StepIconsByType: iconsByType,
    StepSubtitlesByType: subtitlesByType,
  });
  for (const node of doc.Nodes) {
    node.Data = { ...(node.Data ?? {}), WorkflowStepID: node.ID };
  }
  for (const edge of doc.Edges) {
    edge.Data = { ...(edge.Data ?? {}), WorkflowPathID: edge.ID };
  }
  return doc;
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

function randomDecorativeSuffix(): string {
  const uuid = typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : '';
  if (uuid) {
    return uuid.replace(/-/g, '').slice(0, 8).toLowerCase();
  }
  return Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
}

function allocateUniqueDecorativeSlug(existing: Set<string>, prefix: string): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `${prefix}-${randomDecorativeSuffix()}`;
    if (!existing.has(candidate)) {
      existing.add(candidate);
      return candidate;
    }
  }
  let n = 1;
  while (existing.has(`${prefix}-${n}`)) n++;
  const fallback = `${prefix}-${n}`;
  existing.add(fallback);
  return fallback;
}

/** Allocates a collision-free lowercase slug ID with random suffix so concurrent first-adds never collide (PR1-M07 F-4). */
export function CreateDecorativeElementSlug(
  draft: WorkflowDraftDocument,
  prefix: 'zone' | 'lane' | 'sticky' | 'callout' | 'label',
): string {
  const existing = new Set([
    ...Object.keys(draft.VisualGroupsByID ?? {}),
    ...Object.keys(draft.VisualAnnotationsByID ?? {}),
  ]);
  return allocateUniqueDecorativeSlug(existing, prefix);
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

      case 'move_elements': {
        const snap = (p: DiagramPoint): DiagramPoint => {
          if (op.SnapToGrid && Number.isFinite(op.SnapToGrid) && op.SnapToGrid > 0) {
            return {
              X: Math.round(p.X / op.SnapToGrid) * op.SnapToGrid,
              Y: Math.round(p.Y / op.SnapToGrid) * op.SnapToGrid,
            };
          }
          return { X: Math.round(p.X), Y: Math.round(p.Y) };
        };

        const movedNodes = new Set<string>();
        if (op.NodePositions) {
          for (const [nodeId, rawPos] of Object.entries(op.NodePositions)) {
            const stepKey = ResolveWorkflowVisualKey(current.StepsByID, nodeId);
            if (!stepKey) continue;
            movedNodes.add(stepKey);
            visualBatch.push({
              Type: 'set_visual_geometry',
              StepID: stepKey,
              Geometry: { Position: snap(rawPos) },
              ExpectedRevision: current.Revision,
            });
          }
        }

        const groupDeltas = new Map<string, DiagramPoint>();
        if (op.GroupPositions && current.VisualGroupsByID) {
          for (const [groupId, rawPos] of Object.entries(op.GroupPositions)) {
            const groupKey = ResolveWorkflowVisualKey(current.VisualGroupsByID, groupId);
            const existing = groupKey ? current.VisualGroupsByID[groupKey] : undefined;
            if (!groupKey || !existing) continue;
            const nextPos = snap(rawPos);
            groupDeltas.set(groupKey, { X: nextPos.X - existing.Position.X, Y: nextPos.Y - existing.Position.Y });
            visualBatch.push({
              Type: 'upsert_visual_group',
              GroupID: groupKey,
              Group: {
                Kind: existing.Kind,
                Label: existing.Label,
                Position: nextPos,
                Size: existing.Size,
                ...(existing.ParentGroupID !== undefined ? { ParentGroupID: existing.ParentGroupID } : {}),
                ...(existing.Orientation ? { Orientation: existing.Orientation } : {}),
                ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
                ...(existing.Collapsed !== undefined ? { Collapsed: existing.Collapsed } : {}),
              },
              ExpectedRevision: current.Revision,
            });
          }
        }

        if (op.IncludeGroupMembers && groupDeltas.size > 0 && current.VisualNodesByID) {
          const resolveGroupDelta = (groupId: string | null | undefined): DiagramPoint | null => {
            let cur = groupId ?? null;
            const seen = new Set<string>();
            while (cur && !seen.has(cur)) {
              seen.add(cur);
              const found = groupDeltas.get(cur);
              if (found) return found;
              cur = current.VisualGroupsByID?.[cur]?.ParentGroupID ?? null;
            }
            return null;
          };
          for (const [stepKey, visual] of Object.entries(current.VisualNodesByID)) {
            if (movedNodes.has(stepKey) || !current.StepsByID[stepKey]) continue;
            const delta = resolveGroupDelta(visual.GroupID);
            if (!delta || (delta.X === 0 && delta.Y === 0)) continue;
            const geom = ReadWorkflowNodeGeometry(current, stepKey);
            if (!geom) continue;
            movedNodes.add(stepKey);
            visualBatch.push({
              Type: 'set_visual_geometry',
              StepID: stepKey,
              Geometry: { Position: { X: geom.Position.X + delta.X, Y: geom.Position.Y + delta.Y } },
              ExpectedRevision: current.Revision,
            });
          }
        }

        if (op.AnnotationPositions && current.VisualAnnotationsByID) {
          for (const [annId, rawPos] of Object.entries(op.AnnotationPositions)) {
            const annKey = ResolveWorkflowVisualKey(current.VisualAnnotationsByID, annId);
            const existing = annKey ? current.VisualAnnotationsByID[annKey] : undefined;
            if (!annKey || !existing) continue;
            visualBatch.push({
              Type: 'upsert_visual_annotation',
              AnnotationID: annKey,
              Annotation: {
                Kind: existing.Kind,
                Text: existing.Text,
                Position: snap(rawPos),
                Size: existing.Size,
                ...(existing.Anchor ? { Anchor: existing.Anchor } : {}),
                ...(existing.Tone ? { Tone: existing.Tone } : {}),
                ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
              },
              ExpectedRevision: current.Revision,
            });
          }
        }

        if (op.EdgeWaypoints) {
          for (const [edgeId, waypoints] of Object.entries(op.EdgeWaypoints)) {
            const pathKey = ResolveWorkflowVisualKey(current.PathsByID, edgeId);
            if (!pathKey) continue;
            visualBatch.push({
              Type: 'set_visual_edge',
              PathID: pathKey,
              Geometry: { Waypoints: waypoints.length > 0 ? waypoints.map(snap) : null },
              ExpectedRevision: current.Revision,
            });
          }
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

/**
 * Applies a controlled `<mj-diagram-canvas>` paste/duplicate preview (`BeforeDocumentMutation`
 * with `Reason === 'paste'`) onto a `WorkflowDraftDocument`, cloning executable steps/paths
 * and decorative groups/annotations with fresh IDs and returning the new draft selection (F-5).
 */
export function ApplyCanvasPasteToDraft(
  draft: WorkflowDraftDocument,
  proposedDocument: DiagramDocument,
  proposedSelection: DiagramSelection,
): { Draft: WorkflowDraftDocument; Selection: DiagramSelection } {
  const pastedGroupIds = new Set(proposedSelection.GroupIDs);
  const pastedNodeIds = new Set(proposedSelection.NodeIDs);
  const pastedEdgeIds = new Set(proposedSelection.EdgeIDs);
  const pastedAnnIds = new Set(proposedSelection.AnnotationIDs ?? []);

  if (pastedGroupIds.size === 0 && pastedNodeIds.size === 0 && pastedEdgeIds.size === 0 && pastedAnnIds.size === 0) {
    return { Draft: draft, Selection: { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] } };
  }

  let current = draft;
  const groupIdMap = new Map<string, string>();
  const nodeIdMap = new Map<string, string>();
  const edgeIdMap = new Map<string, string>();
  const annIdMap = new Map<string, string>();

  // 1. Paste decorative groups/swimlanes first so pasted steps can attach to remapped GroupIDs.
  const groupOps: WorkflowVisualOperation[] = [];
  const pastedGroups = proposedDocument.Groups.filter((g) => pastedGroupIds.has(g.ID));
  const reservedGroupIds = new Set([
    ...Object.keys(current.VisualGroupsByID ?? {}),
    ...Object.keys(current.VisualAnnotationsByID ?? {}),
  ]);
  for (const g of pastedGroups) {
    const prefix = g.Kind === 'swimlane' ? 'lane' : 'zone';
    const nextId = allocateUniqueDecorativeSlug(reservedGroupIds, prefix);
    groupIdMap.set(g.ID, nextId);
  }
  for (const g of pastedGroups) {
    const nextId = groupIdMap.get(g.ID)!;
    const mappedParent = g.ParentGroupID
      ? groupIdMap.get(g.ParentGroupID) ??
        (current.VisualGroupsByID?.[g.ParentGroupID] ? g.ParentGroupID : undefined)
      : undefined;
    groupOps.push({
      ExpectedRevision: current.Revision,
      Type: 'upsert_visual_group',
      GroupID: nextId,
      Group: {
        Kind: g.Kind,
        Label: g.Label || (g.Kind === 'swimlane' ? 'Team Swimlane' : 'Phase Section'),
        Position: { X: Math.round(g.Position.X), Y: Math.round(g.Position.Y) },
        Size: { Width: Math.round(g.Size.Width), Height: Math.round(g.Size.Height) },
        ...(mappedParent ? { ParentGroupID: mappedParent } : {}),
        ...(g.Orientation ? { Orientation: g.Orientation } : {}),
        ...(g.AccentColor ? { AccentToken: g.AccentColor } : {}),
        ...(g.Collapsed !== undefined ? { Collapsed: g.Collapsed } : {}),
      },
    });
  }
  if (groupOps.length > 0) {
    current = ApplyWorkflowVisualOperations(current, groupOps, { AtomicBatch: true });
  }

  // 2. Paste executable steps, preserving source step config (with StartingStep: false) & visual overlay.
  const stepVisualOps: WorkflowVisualOperation[] = [];
  for (const node of proposedDocument.Nodes) {
    if (!pastedNodeIds.has(node.ID)) continue;
    const sourceStepId = typeof node.Data?.['WorkflowStepID'] === 'string' ? node.Data['WorkflowStepID'] : undefined;
    const sourceStep = sourceStepId ? draft.StepsByID[sourceStepId] : undefined;
    const sourceVisual = sourceStepId ? draft.VisualNodesByID?.[sourceStepId] : undefined;
    const stepType = sourceStep?.StepType ?? node.Type ?? (node.Kind === 'decision' ? 'Decision' : node.Kind === 'manual-operation' ? 'Human' : 'Action');
    const added = AddDraftStep(current, stepType, node.Label || sourceStep?.Name || stepType, node.Position);
    current = added.Document;
    const newStepId = added.StepID;
    nodeIdMap.set(node.ID, newStepId);

    if (sourceStep) {
      const clonedFields: Partial<WorkflowDraftDocument['StepsByID'][string]> = {
        StartingStep: false,
        ...(sourceStep.Description !== undefined ? { Description: sourceStep.Description } : {}),
        ...(sourceStep.ActionID !== undefined ? { ActionID: sourceStep.ActionID } : {}),
        ...(sourceStep.PromptID !== undefined ? { PromptID: sourceStep.PromptID } : {}),
        ...(sourceStep.PromptText !== undefined ? { PromptText: sourceStep.PromptText } : {}),
        ...(sourceStep.SubAgentID !== undefined ? { SubAgentID: sourceStep.SubAgentID } : {}),
        ...(sourceStep.LoopBodyType !== undefined ? { LoopBodyType: sourceStep.LoopBodyType } : {}),
        ...(sourceStep.Configuration !== undefined ? { Configuration: structuredClone(sourceStep.Configuration) } : {}),
        ...(sourceStep.ActionInputMapping !== undefined ? { ActionInputMapping: structuredClone(sourceStep.ActionInputMapping) } : {}),
        ...(sourceStep.ActionOutputMapping !== undefined ? { ActionOutputMapping: structuredClone(sourceStep.ActionOutputMapping) } : {}),
        ...(sourceStep.TimeoutSeconds !== undefined ? { TimeoutSeconds: sourceStep.TimeoutSeconds } : {}),
        ...(sourceStep.RetryCount !== undefined ? { RetryCount: sourceStep.RetryCount } : {}),
        ...(sourceStep.OnErrorBehavior !== undefined ? { OnErrorBehavior: sourceStep.OnErrorBehavior } : {}),
        ...(sourceStep.Status !== undefined ? { Status: sourceStep.Status } : {}),
      };
      current = ApplyWorkflowDraftOperation(current, {
        ExpectedRevision: current.Revision,
        Type: 'update_step',
        StepID: newStepId,
        Changes: clonedFields,
      });
    }

    const mappedGroup = node.GroupID
      ? groupIdMap.get(node.GroupID) ??
        (current.VisualGroupsByID?.[node.GroupID] ? node.GroupID : null)
      : null;
    const shapeCandidate =
      sourceVisual?.Shape ??
      (node.Kind !== 'card' && node.Kind !== 'page-reference' ? (node.Kind as WorkflowVisualNodeShape) : undefined);
    stepVisualOps.push({
      ExpectedRevision: current.Revision,
      Type: 'set_visual_geometry',
      StepID: newStepId,
      Geometry: {
        Position: { X: Math.round(node.Position.X), Y: Math.round(node.Position.Y) },
        Size: { Width: Math.round(node.Size.Width), Height: Math.round(node.Size.Height) },
        ...(mappedGroup ? { GroupID: mappedGroup } : {}),
        ...(shapeCandidate ? { Shape: shapeCandidate } : {}),
        ...(sourceVisual?.AccentToken ? { AccentToken: sourceVisual.AccentToken } : {}),
      },
    });
  }

  // 3. Paste paths between pasted/existing steps.
  const edgeVisualOps: WorkflowVisualOperation[] = [];
  for (const edge of proposedDocument.Edges) {
    if (!pastedEdgeIds.has(edge.ID)) continue;
    const originId = nodeIdMap.get(edge.SourceNodeID) ?? (current.StepsByID[edge.SourceNodeID] ? edge.SourceNodeID : null);
    const destId = nodeIdMap.get(edge.TargetNodeID) ?? (current.StepsByID[edge.TargetNodeID] ? edge.TargetNodeID : null);
    if (!originId || !destId) continue;
    const beforePathKeys = new Set(Object.keys(current.PathsByID));
    current = ConnectDraft(current, originId, destId);
    const newPathId = Object.keys(current.PathsByID).find((k) => !beforePathKeys.has(k));
    if (!newPathId) continue;
    edgeIdMap.set(edge.ID, newPathId);

    const sourcePathId = typeof edge.Data?.['WorkflowPathID'] === 'string' ? edge.Data['WorkflowPathID'] : undefined;
    const sourcePath = sourcePathId ? draft.PathsByID[sourcePathId] : undefined;
    const sourceEdgeVisual = sourcePathId ? draft.VisualEdgesByID?.[sourcePathId] : undefined;
    if (sourcePath && (sourcePath.Condition !== undefined || sourcePath.Description !== undefined || sourcePath.Priority !== 0)) {
      current = ApplyWorkflowDraftOperation(current, {
        ExpectedRevision: current.Revision,
        Type: 'update_path',
        PathID: newPathId,
        Changes: {
          ...(sourcePath.Condition !== undefined ? { Condition: sourcePath.Condition } : {}),
          ...(sourcePath.Description !== undefined ? { Description: sourcePath.Description } : {}),
          Priority: sourcePath.Priority,
        },
      });
    }
    if (sourceEdgeVisual || edge.Routing) {
      edgeVisualOps.push({
        ExpectedRevision: current.Revision,
        Type: 'set_visual_edge',
        PathID: newPathId,
        Geometry: {
          ...(sourceEdgeVisual?.Routing ?? edge.Routing ? { Routing: sourceEdgeVisual?.Routing ?? edge.Routing } : {}),
          ...(sourceEdgeVisual?.LabelPlacement ? { LabelPlacement: sourceEdgeVisual.LabelPlacement } : {}),
        },
      });
    }
  }

  // 4. Paste decorative annotations (sticky notes, callouts, floating labels) with remapped anchors.
  const annOps: WorkflowVisualOperation[] = [];
  for (const ann of proposedDocument.Annotations ?? []) {
    if (!pastedAnnIds.has(ann.ID)) continue;
    const nextAnnId = allocateUniqueDecorativeSlug(reservedGroupIds, ann.Kind);
    annIdMap.set(ann.ID, nextAnnId);

    let anchor: WorkflowVisualAnnotationAnchor | undefined;
    if (ann.Anchor) {
      if (ann.Anchor.Kind === 'canvas') {
        anchor = { Kind: 'canvas', Point: { X: Math.round(ann.Anchor.Point.X), Y: Math.round(ann.Anchor.Point.Y) } };
      } else if (ann.Anchor.Kind === 'node') {
        const mapped = nodeIdMap.get(ann.Anchor.ElementID);
        if (mapped) anchor = { Kind: 'step', ElementID: mapped };
      } else if (ann.Anchor.Kind === 'edge') {
        const mapped = edgeIdMap.get(ann.Anchor.ElementID);
        if (mapped) anchor = { Kind: 'path', ElementID: mapped };
      } else if (ann.Anchor.Kind === 'group') {
        const mapped = groupIdMap.get(ann.Anchor.ElementID);
        if (mapped) anchor = { Kind: 'group', ElementID: mapped };
      }
    }

    const sourceAnnAccent = Object.values(draft.VisualAnnotationsByID ?? {}).find(
      (existing) => existing.Kind === ann.Kind && existing.Text === ann.Text && existing.AccentToken,
    )?.AccentToken;
    annOps.push({
      ExpectedRevision: current.Revision,
      Type: 'upsert_visual_annotation',
      AnnotationID: nextAnnId,
      Annotation: {
        Kind: ann.Kind,
        Text: ann.Text,
        Position: { X: Math.round(ann.Position.X), Y: Math.round(ann.Position.Y) },
        Size: { Width: Math.round(ann.Size.Width), Height: Math.round(ann.Size.Height) },
        ...(anchor ? { Anchor: anchor } : {}),
        ...(ann.Tone ? { Tone: ann.Tone } : {}),
        ...(sourceAnnAccent ? { AccentToken: sourceAnnAccent } : {}),
      },
    });
  }

  const finalVisualOps = [...stepVisualOps, ...edgeVisualOps, ...annOps];
  if (finalVisualOps.length > 0) {
    const rev = current.Revision;
    current = ApplyWorkflowVisualOperations(
      current,
      finalVisualOps.map((op) => ({ ...op, ExpectedRevision: rev })),
      { AtomicBatch: true },
    );
  }

  return {
    Draft: current,
    Selection: {
      NodeIDs: Array.from(nodeIdMap.values()),
      EdgeIDs: Array.from(edgeIdMap.values()),
      GroupIDs: Array.from(groupIdMap.values()),
      AnnotationIDs: Array.from(annIdMap.values()),
    },
  };
}
