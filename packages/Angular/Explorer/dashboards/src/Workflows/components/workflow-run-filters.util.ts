import { NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import type { WorkflowRunStatusFilter } from './workflow-runs-resource.component';

export type WorkflowRunTriggerType = 'manual' | 'schedule' | 'event' | 'agent' | 'unknown';
export type WorkflowRunTriggerFilter = 'all' | Exclude<WorkflowRunTriggerType, 'unknown'>;
export type WorkflowRunDateRangeFilter = 'all' | 'today' | '7d' | '30d';

export interface AgentRunTriggerProvenance {
    ID: string;
    ScheduledJobRunID: string | null;
    ParentRunID: string | null;
}

export interface FilterableWorkflowRun {
    ID: string;
    Name: string;
    Status: MJTaskEntity['Status'];
    StartedAt: Date | null;
    CompletedAt: Date | null;
    CreatedAt?: Date | null;
    AgentID?: string | null;
    WorkflowName?: string | null;
    TriggerType?: WorkflowRunTriggerType;
    HasPendingPersonStep?: boolean;
}

export interface WorkflowRunFilterCriteria {
    StatusFilter: WorkflowRunStatusFilter;
    WorkflowFilter: string;
    TriggerFilter: WorkflowRunTriggerFilter;
    DateRangeFilter: WorkflowRunDateRangeFilter;
    SearchText: string;
}

export interface WorkflowRunWorkflowOption {
    Key: string;
    Label: string;
    Count: number;
}

export const WORKFLOW_RUN_TRIGGER_OPTIONS: ReadonlyArray<{ Value: WorkflowRunTriggerFilter; Label: string }> = [
    { Value: 'all', Label: 'All triggers' },
    { Value: 'manual', Label: 'On Demand' },
    { Value: 'schedule', Label: 'Scheduled' },
    { Value: 'event', Label: 'Event' },
    { Value: 'agent', Label: 'Agent' },
];

export const WORKFLOW_RUN_DATE_RANGE_OPTIONS: ReadonlyArray<{ Value: WorkflowRunDateRangeFilter; Label: string }> = [
    { Value: 'all', Label: 'All time' },
    { Value: 'today', Label: 'Today' },
    { Value: '7d', Label: 'Last 7 days' },
    { Value: '30d', Label: 'Last 30 days' },
];

export function WorkflowRunTriggerLabel(trigger: WorkflowRunTriggerFilter | WorkflowRunTriggerType | undefined): string {
    switch (trigger) {
        case 'schedule': return 'Scheduled';
        case 'event': return 'Event';
        case 'agent': return 'Agent';
        case 'manual': return 'On Demand';
        case 'unknown': return 'Unknown';
        default: return 'All triggers';
    }
}

/**
 * Computes the SQL ISO cutoff timestamp for a date-range filter so server queries can narrow
 * results before applying row limits.
 */
export function ComputeDateRangeCutoffIso(range: WorkflowRunDateRangeFilter, now: number = Date.now()): string | null {
    const cutoffMs = dateRangeCutoff(range, now);
    return cutoffMs != null ? new Date(cutoffMs).toISOString() : null;
}

/**
 * Determines how a workflow run was actually started using recorded server provenance:
 * - Event: `submittedByEntityActionID` in parent task `InputPayload` (set by `TaskGraphService`)
 * - Scheduled: `routineID` in `InputPayload` or `ScheduledJobRunID` on the linked `MJ: AI Agent Runs` row
 * - Agent: `ParentRunID` on the linked `MJ: AI Agent Runs` row, or `ConversationDetailID` on the task
 * - Unknown: when `AgentRunID` is present but provenance lookup failed
 * - On Demand (`manual`): otherwise (including manual "Run live" executions, which create a top-level `AgentRunID`)
 */
export function InferWorkflowRunTriggerType(
    inputPayload: string | null | undefined,
    agentRunID: string | null | undefined,
    conversationDetailID: string | null | undefined,
    agentRunProvenance: AgentRunTriggerProvenance | null | undefined,
    provenanceLoaded: boolean,
): WorkflowRunTriggerType {
    const bag = inputPayload ? SafeJSONParse<Record<string, unknown>>(inputPayload) : null;
    if (bag && typeof bag === 'object') {
        if (typeof bag['submittedByEntityActionID'] === 'string' && bag['submittedByEntityActionID'].trim().length > 0) {
            return 'event';
        }
        if (typeof bag['routineID'] === 'string' && bag['routineID'].trim().length > 0) {
            return 'schedule';
        }
    }

    if (agentRunProvenance) {
        if (agentRunProvenance.ScheduledJobRunID && agentRunProvenance.ScheduledJobRunID.trim().length > 0) {
            return 'schedule';
        }
        if (agentRunProvenance.ParentRunID && agentRunProvenance.ParentRunID.trim().length > 0) {
            return 'agent';
        }
    } else if (agentRunID && !provenanceLoaded) {
        return 'unknown';
    }

    if (conversationDetailID && conversationDetailID.trim().length > 0) {
        return 'agent';
    }

    return 'manual';
}

export function RunWorkflowKey(run: Pick<FilterableWorkflowRun, 'AgentID' | 'WorkflowName' | 'Name'>): string {
    if (run.AgentID) return `agent:${NormalizeUUID(run.AgentID)}`;
    const label = (run.WorkflowName || run.Name || '').trim().toLowerCase();
    return `name:${label}`;
}

export function ExtractWorkflowFilterOptions(
    runs: readonly FilterableWorkflowRun[],
    knownWorkflows: ReadonlyArray<{ ID: string; Name: string }> = [],
): WorkflowRunWorkflowOption[] {
    const map = new Map<string, WorkflowRunWorkflowOption>();
    for (const wf of knownWorkflows) {
        const key = `agent:${NormalizeUUID(wf.ID)}`;
        map.set(key, { Key: key, Label: wf.Name.trim() || '(unnamed workflow)', Count: 0 });
    }
    for (const run of runs) {
        const key = RunWorkflowKey(run);
        const label = (run.WorkflowName || run.Name || '(unnamed workflow)').trim();
        const existing = map.get(key);
        if (existing) {
            existing.Count++;
        } else {
            map.set(key, { Key: key, Label: label, Count: 1 });
        }
    }
    return [...map.values()]
        .filter((opt) => opt.Count > 0 || knownWorkflows.length > 0)
        .sort((a, b) => a.Label.localeCompare(b.Label));
}

export function FilterWorkflowRuns<T extends FilterableWorkflowRun>(
    runs: readonly T[],
    criteria: WorkflowRunFilterCriteria,
    now: number = Date.now(),
): T[] {
    const search = criteria.SearchText.trim().toLowerCase();
    const cutoff = dateRangeCutoff(criteria.DateRangeFilter, now);

    return runs.filter((run) => {
        if (criteria.StatusFilter === 'Waiting on Person') {
            if (!run.HasPendingPersonStep) return false;
        } else if (criteria.StatusFilter !== 'all' && run.Status !== criteria.StatusFilter) {
            return false;
        }

        if (criteria.WorkflowFilter && criteria.WorkflowFilter !== 'all') {
            if (criteria.WorkflowFilter.startsWith('agent:')) {
                const targetId = criteria.WorkflowFilter.slice('agent:'.length);
                if (!run.AgentID || !UUIDsEqual(run.AgentID, targetId)) return false;
            } else if (RunWorkflowKey(run) !== criteria.WorkflowFilter) {
                return false;
            }
        }

        if (criteria.TriggerFilter && criteria.TriggerFilter !== 'all') {
            if ((run.TriggerType ?? 'unknown') !== criteria.TriggerFilter) return false;
        }

        if (cutoff != null) {
            const stamp = run.StartedAt ?? run.CreatedAt ?? run.CompletedAt;
            if (!stamp) return false;
            const ms = new Date(stamp).getTime();
            if (!Number.isFinite(ms) || ms < cutoff) return false;
        }

        if (search) {
            const hay = `${run.Name} ${run.WorkflowName ?? ''} ${WorkflowRunTriggerLabel(run.TriggerType)}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }

        return true;
    });
}

function dateRangeCutoff(range: WorkflowRunDateRangeFilter, now: number): number | null {
    switch (range) {
        case 'today': {
            const d = new Date(now);
            d.setHours(0, 0, 0, 0);
            return d.getTime();
        }
        case '7d':
            return now - 7 * 86_400_000;
        case '30d':
            return now - 30 * 86_400_000;
        case 'all':
        default:
            return null;
    }
}
