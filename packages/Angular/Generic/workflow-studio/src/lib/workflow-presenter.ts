import type { WorkflowDraftChange, WorkflowDraftDocument, WorkflowDraftTrigger, WorkflowValue } from '@memberjunction/workflow-studio-core';
import type { WorkflowPreviewTrace } from '@memberjunction/ai-core-plus';

export const TraceBadges: Record<WorkflowPreviewTrace['Status'], string> = {
    Completed: 'passed',
    Simulated: 'simulated',
    Failed: 'error',
    Pinned: 'pinned',
    NeedsInput: 'needs-sample',
    Unsupported: 'blocked',
    Skipped: 'blocked',
};

const VISUAL_DIFF_SECTIONS: ReadonlySet<WorkflowDraftChange['Section']> = new Set([
    'VisualNodesByID',
    'VisualEdgesByID',
    'VisualGroupsByID',
    'VisualAnnotationsByID',
    'VisualSettings',
]);

/** Returns true when a Workflow diff entry touches presentation-only visual overlays (0 execution impact). */
export function IsVisualOnlyChange(change: WorkflowDraftChange): boolean {
    return VISUAL_DIFF_SECTIONS.has(change.Section);
}

/** Splits a Workflow draft diff into executable changes and presentation-only visual changes (§5.3). */
export function PartitionWorkflowDiff(diff: readonly WorkflowDraftChange[]): {
    Executable: WorkflowDraftChange[];
    Visual: WorkflowDraftChange[];
} {
    const executable: WorkflowDraftChange[] = [];
    const visual: WorkflowDraftChange[] = [];
    for (const change of diff) {
        if (IsVisualOnlyChange(change)) visual.push(change);
        else executable.push(change);
    }
    return { Executable: executable, Visual: visual };
}

export function TriggerLabel(trigger: WorkflowDraftTrigger): string {
    switch (trigger.Type) {
        case 'EntityEvent':
            return 'Event · ' + trigger.EntityName + ' · ' + trigger.InvocationType;
        case 'Schedule':
            return 'Schedule · ' + trigger.Cron + ' ' + (trigger.Timezone ?? '');
        case 'OnDemand':
            return 'On Demand';
    }
}

function label(value?: WorkflowValue): string {
    return typeof value === 'object' && value && !Array.isArray(value)
        ? String(value.Name ?? value.Label ?? value.Text ?? '')
        : '';
}

export function DescribeChange(change: WorkflowDraftChange, draft: WorkflowDraftDocument): string {
    const { Section, Key, Field, Before, After, Kind } = change;
    const name = draft.StepsByID[Key]?.Name || label(After) || label(Before);
    const path = draft.PathsByID[Key];
    const field = Field ? ' · ' + Field : '';
    const delta = Field === 'Condition' ? ' · ' + (Before || 'Always') + ' → ' + (After || 'Always') : '';
    if (Section === 'StepsByID') return Kind + ' step · ' + (name || Key) + field;
    if (Section === 'PathsByID')
        return (
            Kind +
            ' path · ' +
            (path ? draft.StepsByID[path.OriginStepID]?.Name + ' → ' + draft.StepsByID[path.DestinationStepID]?.Name : Key) +
            field +
            delta
        );
    if (Section === 'TriggersByID')
        return Kind + ' trigger · ' + (draft.TriggersByID[Key] ? TriggerLabel(draft.TriggersByID[Key]) : Key) + field;
    if (Section === 'VisualNodesByID') return Kind + ' visual step · ' + (draft.StepsByID[Key]?.Name || Key) + field;
    if (Section === 'VisualEdgesByID') return Kind + ' visual connector · ' + Key + field;
    if (Section === 'VisualGroupsByID') {
        const groupLabel = draft.VisualGroupsByID?.[Key]?.Label || label(After) || label(Before) || Key;
        return Kind + ' visual section · ' + groupLabel + field;
    }
    if (Section === 'VisualAnnotationsByID') {
        const noteLabel = draft.VisualAnnotationsByID?.[Key]?.Text || label(After) || label(Before) || Key;
        return Kind + ' visual note · ' + noteLabel + field;
    }
    if (Section === 'VisualSettings') return Kind + ' visual setting · ' + Key;
    return Kind + ' ' + Section.replace('ByID', '') + ' · ' + Key + field;
}
