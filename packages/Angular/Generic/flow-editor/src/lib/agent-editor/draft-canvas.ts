import {
  ApplyWorkflowCompoundLayout,
  ApplyWorkflowDraftOperation,
  ApplyWorkflowNodeGeometry,
  ReadWorkflowNodeGeometry,
  type WorkflowDraftDocument,
  type WorkflowDraftStep,
} from '@memberjunction/workflow-studio-core';
import {
  DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
  DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
  FormatWorkflowEdgePillLabel,
  ResolveWorkflowDirection,
  WorkflowDirectionToLayoutDirection,
} from '@memberjunction/workflow-studio-core/diagram';
import type { FlowNode, FlowConnection, FlowNodeTypeConfig, FlowPosition, FlowLayoutDirection } from '../interfaces/flow-types';
import { DefaultWaitingStepConfiguration, IsWaitingStepType } from './waiting-step-config';
import { ApplyFlowStepDomainPreset, FlowStepDomainPresetRegistry, PresetKeyFromNodeType } from '../presets/flow-step-domain-preset';
import {
  ComputeLabelAwareFlowLayout,
  DEFAULT_FLOW_NODE_HEIGHT,
  DEFAULT_FLOW_NODE_WIDTH,
} from '../services/flow-layout.util';

const tones: Record<string, string> = {
  passed: 'success', simulated: 'info', pinned: 'info', running: 'info',
  'needs-sample': 'warning', blocked: 'warning', error: 'error'
};

/** Fallback column pitch (256px card + 184px label-friendly gutter) when coordinates are unpositioned. */
const DEFAULT_LINEAR_SPACING = 440; // Fallback pitch before hierarchical layout resolves unpositioned nodes

export function DraftNodes(
  doc: WorkflowDraftDocument,
  types: FlowNodeTypeConfig[],
  presence: string | null,
  statuses: Record<string, string> | null,
  layoutDirection?: FlowLayoutDirection,
): FlowNode[] {
  const effectiveDirection: FlowLayoutDirection =
    layoutDirection ?? WorkflowDirectionToLayoutDirection(ResolveWorkflowDirection(doc));
  const inputSide = effectiveDirection === 'horizontal' ? 'left' : 'top';
  const outputSide = effectiveDirection === 'horizontal' ? 'right' : 'bottom';
  const entries = Object.entries(doc.StepsByID).sort(([, a], [, b]) => (a.Sequence ?? 0) - (b.Sequence ?? 0));
  const unpositionedIds = new Set<string>();

  const nodes = entries.map(([id, step], index) => {
    const config = types.find(t => t.Type === step.StepType);
    const status = statuses?.[id];
    const tone = status && tones[status];
    // Read authored overlay first, legacy columns second, computed layout last (§2.5.2).
    const geom = ReadWorkflowNodeGeometry(doc, id);
    if (!geom) unpositionedIds.add(id);

    const node: FlowNode = {
      ID: id, Type: step.StepType, Label: step.Name, Icon: config?.Icon, Subtitle: config?.Label ?? step.StepType,
      Status: step.Status === 'Disabled' ? 'disabled' : 'default', IsStartNode: step.StartingStep,
      Position: geom ? { X: geom.Position.X, Y: geom.Position.Y } : { X: index * DEFAULT_LINEAR_SPACING, Y: 0 },
      Size: geom ? { Width: geom.Size.Width, Height: geom.Size.Height } : { Width: step.Width ?? DEFAULT_FLOW_NODE_WIDTH, Height: step.Height ?? DEFAULT_FLOW_NODE_HEIGHT },
      Ports: [
        { ID: id + '-input', Direction: 'input', Side: inputSide, Multiple: true, Disabled: step.StartingStep },
        { ID: id + '-output', Direction: 'output', Side: outputSide, Multiple: true }
      ],
      AgentPresent: presence === id, Badges: []
    };
    if (node.AgentPresent) node.Badges?.push({ Label: 'Co-editing', Value: 'Agent Manager', Color: 'var(--mj-brand-primary)' });
    if (status && tone) node.Badges?.push({ Label: 'Preview', Value: status, Color: 'var(--mj-status-' + tone + ')' });
    return node;
  });

  if (unpositionedIds.size > 0 && nodes.length > 0) {
    const connections = DraftConnections(doc, false);
    const laidOut = ComputeLabelAwareFlowLayout(nodes, connections, effectiveDirection, undefined, {
      NodeSeparation: DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
      VerticalRankGutter: DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
    });
    for (const node of nodes) {
      if (!unpositionedIds.has(node.ID)) continue;
      const computed = laidOut.Positions.get(node.ID);
      if (computed) {
        node.Position = computed;
      }
    }
  }

  return nodes;
}

export function DraftConnections(doc: WorkflowDraftDocument, pro: boolean): FlowConnection[] {
  const unconditionalByOrigin = new Map<string, number>();
  for (const p of Object.values(doc.PathsByID)) {
    if (!p.Condition?.trim()) {
      unconditionalByOrigin.set(p.OriginStepID, (unconditionalByOrigin.get(p.OriginStepID) ?? 0) + 1);
    }
  }

  return Object.entries(doc.PathsByID).map(([ID, path]) => {
    const hasCondition = Boolean(path.Condition?.trim());
    const formatted = FormatWorkflowEdgePillLabel(path, {
      SafeLabelsOnly: false,
      StudioMode: pro ? 'pro' : 'simple',
      IsAmbiguousDefault: !hasCondition && (unconditionalByOrigin.get(path.OriginStepID) ?? 0) > 1,
    });
    return {
      ID,
      SourceNodeID: path.OriginStepID,
      TargetNodeID: path.DestinationStepID,
      SourcePortID: path.OriginStepID + '-output',
      TargetPortID: path.DestinationStepID + '-input',
      Label: formatted.Label,
      LabelDetail: formatted.LabelDetail,
      Condition: path.Condition,
      Priority: path.Priority,
      Style: hasCondition ? 'dashed' : 'solid',
    };
  });
}

export function AddDraftStep(doc: WorkflowDraftDocument, type: string, name: string, pos: FlowPosition, from?: string) {
  // Persisted UUID keys are reserved for steps already in the server baseline.
  const StepID = 'step_' + crypto.randomUUID();
  const key = PresetKeyFromNodeType(type);
  const preset = key ? FlowStepDomainPresetRegistry.Instance.GetPreset(key) : null;
  if (key && !preset) throw new Error('Step preset unavailable.');
  const StepType = preset?.BaseStepType ?? type;
  const step: WorkflowDraftStep = {
    Name: name,
    StepType,
    Status: 'Active',
    StartingStep: !Object.keys(doc.StepsByID).length,
  };
  if (StepType === 'Decision') step.Configuration = { key: StepID.replaceAll('-', '_'), state: 'payload', questions: {} };
  if (IsWaitingStepType(StepType)) step.Configuration = DefaultWaitingStepConfiguration(StepType);
  if (preset) Object.assign(step, ApplyFlowStepDomainPreset(preset, typeof step.Configuration === 'string' ? step.Configuration : null));

  const added = ApplyWorkflowDraftOperation(doc, { Type: 'add_step', StepID, Step: step, ExpectedRevision: doc.Revision });
  // Route geometry through the single authoring writer (§2.5.2) without an extra revision bump.
  const positioned = ApplyWorkflowNodeGeometry(
    added,
    StepID,
    { Position: { X: pos.X, Y: pos.Y } },
    { SkipRevisionIncrement: true },
  );
  return { StepID, Document: from ? ConnectDraft(positioned, from, StepID) : positioned };
}

export function ConnectDraft(doc: WorkflowDraftDocument, from: string, to: string): WorkflowDraftDocument {
  if (Object.values(doc.PathsByID).some(p => p.OriginStepID === from && p.DestinationStepID === to)) return doc;
  return ApplyWorkflowDraftOperation(doc, {
    Type: 'connect_steps',
    PathID: 'path_' + crypto.randomUUID(),
    Path: { OriginStepID: from, DestinationStepID: to, Priority: 0 },
    ExpectedRevision: doc.Revision,
  });
}

/**
 * Single geometry writer delegation for all drag/move/resize commits on a Workflow draft (§2.5.2).
 * Applies every moved node inside ONE expected-revision compound operation.
 */
export function MoveDraftNodes(doc: WorkflowDraftDocument, nodes: FlowNode[]): WorkflowDraftDocument {
  const placements = nodes.map((node) => ({
    StepID: node.ID,
    Position: { X: node.Position.X, Y: node.Position.Y },
    ...(node.Size ? { Size: { Width: node.Size.Width, Height: node.Size.Height } } : {}),
  }));
  return ApplyWorkflowCompoundLayout(doc, doc.Revision, placements);
}
