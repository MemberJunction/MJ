import type { WorkflowDraftChange, WorkflowDraftDocument, WorkflowDraftTrigger, WorkflowValue } from '@memberjunction/workflow-studio-core';
import type { WorkflowPreviewTrace } from '@memberjunction/ai-core-plus';

export const TraceBadges: Record<WorkflowPreviewTrace['Status'],string> = {
    Completed:'passed', Simulated:'simulated', Failed:'error', Pinned:'pinned',
    NeedsInput:'needs-sample', Unsupported:'blocked', Skipped:'blocked'
};

export function TriggerLabel(trigger: WorkflowDraftTrigger): string {
    switch(trigger.Type) {
        case 'EntityEvent': return 'Event · ' + trigger.EntityName + ' · ' + trigger.InvocationType;
        case 'Schedule': return 'Schedule · ' + trigger.Cron + ' ' + (trigger.Timezone ?? '');
        case 'OnDemand': return 'On Demand';
    }
}

function label(value?: WorkflowValue): string {
    return typeof value === 'object' && value && !Array.isArray(value) ? String(value.Name ?? '') : '';
}
export function DescribeChange(change: WorkflowDraftChange, draft: WorkflowDraftDocument): string {
    const { Section, Key, Field, Before, After, Kind } = change;
    const name = draft.StepsByID[Key]?.Name || label(After) || label(Before);
    const path = draft.PathsByID[Key];
    const field = Field ? ' · ' + Field : '';
    const delta = Field === 'Condition' ? ' · ' + (Before || 'Always') + ' → ' + (After || 'Always') : '';
    if (Section === 'StepsByID') return Kind + ' step · ' + (name || Key) + field;
    if (Section === 'PathsByID') return Kind + ' path · ' + (path ?
        draft.StepsByID[path.OriginStepID]?.Name + ' → ' + draft.StepsByID[path.DestinationStepID]?.Name : Key) + field + delta;
    if (Section === 'TriggersByID') return Kind + ' trigger · ' + (draft.TriggersByID[Key] ? TriggerLabel(draft.TriggersByID[Key]) : Key) + field;
    return Kind + ' ' + Section.replace('ByID','') + ' · ' + Key + field;
}
