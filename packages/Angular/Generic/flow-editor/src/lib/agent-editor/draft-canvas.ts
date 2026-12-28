import { ApplyWorkflowDraftOperation, type WorkflowDraftDocument, type WorkflowDraftStep } from '@memberjunction/workflow-studio-core';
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
const DEFAULT_LINEAR_SPACING = 440;
export function DraftNodes(doc: WorkflowDraftDocument, types: FlowNodeTypeConfig[], presence: string | null,
                            statuses: Record<string, string> | null, layoutDirection: FlowLayoutDirection = 'horizontal'): FlowNode[] {
  const inputSide = layoutDirection === 'horizontal' ? 'left' : 'top';
  const outputSide = layoutDirection === 'horizontal' ? 'right' : 'bottom';
  const entries = Object.entries(doc.StepsByID).sort(([,a],[,b]) => (a.Sequence ?? 0) - (b.Sequence ?? 0));
  const needsAutoLayout = entries.some(([, step]) => step.PositionX == null || step.PositionY == null);

  const nodes = entries.map(([id, step], index) => {
    const config = types.find(t => t.Type === step.StepType);
    const status = statuses?.[id];
    const tone = status && tones[status];
    const node: FlowNode = {
      ID: id, Type: step.StepType, Label: step.Name, Icon: config?.Icon, Subtitle: config?.Label ?? step.StepType,
      Status: step.Status === 'Disabled' ? 'disabled' : 'default', IsStartNode: step.StartingStep,
      Position: { X: step.PositionX ?? index * DEFAULT_LINEAR_SPACING, Y: step.PositionY ?? 0 },
      Size: { Width: step.Width ?? DEFAULT_FLOW_NODE_WIDTH, Height: step.Height ?? DEFAULT_FLOW_NODE_HEIGHT },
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

  if (needsAutoLayout && nodes.length > 0) {
    const connections = DraftConnections(doc, false);
    const laidOut = ComputeLabelAwareFlowLayout(nodes, connections, layoutDirection);
    for (const node of nodes) {
      const step = doc.StepsByID[node.ID];
      const computed = laidOut.Positions.get(node.ID);
      if (computed && (step?.PositionX == null || step?.PositionY == null)) {
        node.Position = computed;
      }
    }
  }

  return nodes;
}

export function DraftConnections(doc: WorkflowDraftDocument, pro: boolean): FlowConnection[] {
  return Object.entries(doc.PathsByID).map(([ID, path]) => ({
    ID, SourceNodeID: path.OriginStepID, TargetNodeID: path.DestinationStepID,
    SourcePortID: path.OriginStepID + '-output', TargetPortID: path.DestinationStepID + '-input',
    Label: path.Description || (path.Condition ? (pro ? path.Condition : 'Condition') : 'Always'),
    Priority: path.Priority, Style: path.Condition ? 'dashed' : 'solid'
  }));
}

export function AddDraftStep(doc: WorkflowDraftDocument, type: string, name: string, pos: FlowPosition, from?: string) {
  // Persisted UUID keys are reserved for steps already in the server baseline.
  const StepID = 'step_' + crypto.randomUUID();
  const key = PresetKeyFromNodeType(type);
  const preset = key ? FlowStepDomainPresetRegistry.Instance.GetPreset(key) : null;
  if (key && !preset) throw new Error('Step preset unavailable.');
  const StepType = preset?.BaseStepType ?? type;
  const step: WorkflowDraftStep = { Name: name, StepType, Status: 'Active', StartingStep: !Object.keys(doc.StepsByID).length,
    PositionX: Math.round(pos.X), PositionY: Math.round(pos.Y) };
  if (StepType === 'Decision') step.Configuration = { key: StepID.replaceAll('-', '_'), state: 'payload', questions: {} };
  if (IsWaitingStepType(StepType)) step.Configuration = DefaultWaitingStepConfiguration(StepType);
  if (preset) Object.assign(step, ApplyFlowStepDomainPreset(preset, typeof step.Configuration === 'string' ? step.Configuration : null));
  const next = ApplyWorkflowDraftOperation(doc, { Type: 'add_step', StepID, Step: step, ExpectedRevision: doc.Revision });
  return { StepID, Document: from ? ConnectDraft(next, from, StepID) : next };
}

export function ConnectDraft(doc: WorkflowDraftDocument, from: string, to: string): WorkflowDraftDocument {
  if (Object.values(doc.PathsByID).some(p => p.OriginStepID === from && p.DestinationStepID === to)) return doc;
  return ApplyWorkflowDraftOperation(doc, { Type: 'connect_steps', PathID: 'path_' + crypto.randomUUID(),
    Path: { OriginStepID: from, DestinationStepID: to, Priority: 0 }, ExpectedRevision: doc.Revision });
}

export function MoveDraftNodes(doc: WorkflowDraftDocument, nodes: FlowNode[]): WorkflowDraftDocument {
  let result = doc;
  for (const node of nodes) {
    const step = doc.StepsByID[node.ID];
    const PositionX = Math.round(node.Position.X);
    const PositionY = Math.round(node.Position.Y);
    if (step && (step.PositionX !== PositionX || step.PositionY !== PositionY)) {
      result = ApplyWorkflowDraftOperation(result, { Type: 'update_step', StepID: node.ID, Changes: { PositionX, PositionY },
        ExpectedRevision: result.Revision });
    }
  }
  return result;
}
