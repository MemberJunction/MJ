import { ApplyWorkflowDraftOperation, type WorkflowDraftDocument, type WorkflowDraftStep } from '@memberjunction/workflow-studio-core';
import type { FlowNode, FlowConnection, FlowNodeTypeConfig, FlowPosition } from '../interfaces/flow-types';
import { DefaultWaitingStepConfiguration, IsWaitingStepType } from './waiting-step-config';
import { ApplyFlowStepDomainPreset, FlowStepDomainPresetRegistry, PresetKeyFromNodeType } from '../presets/flow-step-domain-preset';

const tones: Record<string, string> = {
  passed: 'success', simulated: 'info', pinned: 'info', running: 'info',
  'needs-sample': 'warning', blocked: 'warning', error: 'error'
};

// Leave one standard card width plus room for its connecting port.
const spacing = 280;
export function DraftNodes(doc: WorkflowDraftDocument, types: FlowNodeTypeConfig[], presence: string | null,
                            statuses: Record<string, string> | null): FlowNode[] {
  return Object.entries(doc.StepsByID).sort(([,a],[,b]) => (a.Sequence ?? 0) - (b.Sequence ?? 0)).map(([id, step], index) => {
    const config = types.find(t => t.Type === step.StepType);
    const status = statuses?.[id];
    const tone = status && tones[status];
    const node: FlowNode = {
      ID: id, Type: step.StepType, Label: step.Name, Icon: config?.Icon, Subtitle: config?.Label ?? step.StepType,
      Status: step.Status === 'Disabled' ? 'disabled' : 'default', IsStartNode: step.StartingStep,
      Position: { X: step.PositionX ?? index * spacing, Y: step.PositionY ?? 0 },
      Ports: [
        { ID: id + '-input', Direction: 'input', Side: 'top', Multiple: true, Disabled: step.StartingStep },
        { ID: id + '-output', Direction: 'output', Side: 'bottom', Multiple: true }
      ],
      AgentPresent: presence === id, Badges: []
    };
    if (node.AgentPresent) node.Badges?.push({ Label: 'Co-editing', Value: 'Agent Manager', Color: 'var(--mj-brand-primary)' });
    if (status && tone) node.Badges?.push({ Label: 'Preview', Value: status, Color: 'var(--mj-status-' + tone + ')' });
    return node;
  });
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
