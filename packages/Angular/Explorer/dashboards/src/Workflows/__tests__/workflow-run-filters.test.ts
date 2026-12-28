import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    ComputeDateRangeCutoffIso,
    ExtractWorkflowFilterOptions,
    FilterWorkflowRuns,
    InferWorkflowRunTriggerType,
    type FilterableWorkflowRun,
} from '../components/workflow-run-filters.util';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const RUNS_TS = path.join(HERE, '..', 'components', 'workflow-runs-resource.component.ts');
const RUNS_HTML = path.join(HERE, '..', 'components', 'workflow-runs-resource.component.html');

const NOW = new Date('2026-06-15T15:00:00Z').getTime();

const SAMPLE_RUNS: FilterableWorkflowRun[] = [
    {
        ID: 'r-1',
        Name: 'ICF Morning Grant Triage',
        WorkflowName: 'ICF Morning Grant Triage',
        AgentID: '11111111-1111-1111-1111-111111111111',
        Status: 'Complete',
        TriggerType: 'schedule',
        StartedAt: new Date('2026-06-15T13:00:00Z'),
        CompletedAt: new Date('2026-06-15T13:00:12Z'),
    },
    {
        ID: 'r-2',
        Name: 'ICF Member Renewal Digest',
        WorkflowName: 'ICF Member Renewal Digest',
        AgentID: '22222222-2222-2222-2222-222222222222',
        Status: 'In Progress',
        TriggerType: 'manual',
        StartedAt: new Date('2026-06-11T10:00:00Z'),
        CompletedAt: null,
        HasPendingPersonStep: true,
    },
    {
        ID: 'r-3',
        Name: 'ICF Donor Receipt Sync',
        WorkflowName: 'ICF Donor Receipt Sync',
        AgentID: '33333333-3333-3333-3333-333333333333',
        Status: 'Failed',
        TriggerType: 'agent',
        StartedAt: new Date('2026-05-01T08:00:00Z'),
        CompletedAt: new Date('2026-05-01T08:01:00Z'),
    },
];

describe('Workflow Runs Filters', () => {
    it('infers trigger type strictly from server-recorded provenance without mislabeling manual Run live executions', () => {
        // Event via TaskGraphService submittedByEntityActionID
        expect(InferWorkflowRunTriggerType('{"submittedByEntityActionID":"ea-1"}', 'ar-1', null, null, true)).toBe('event');

        // Scheduled via routineID in payload OR ScheduledJobRunID on linked AgentRun
        expect(InferWorkflowRunTriggerType('{"routineID":"rt-1"}', 'ar-1', null, null, true)).toBe('schedule');
        expect(InferWorkflowRunTriggerType(null, 'ar-1', null, { ID: 'ar-1', ScheduledJobRunID: 'sjr-1', ParentRunID: null }, true)).toBe('schedule');

        // Agent via ParentRunID on linked AgentRun OR ConversationDetailID on task
        expect(InferWorkflowRunTriggerType(null, 'ar-2', null, { ID: 'ar-2', ScheduledJobRunID: null, ParentRunID: 'parent-1' }, true)).toBe('agent');
        expect(InferWorkflowRunTriggerType(null, null, 'cd-1', null, true)).toBe('agent');

        // Manual Run live (top-level AgentRun with neither ScheduledJobRunID nor ParentRunID) MUST be 'manual'
        expect(InferWorkflowRunTriggerType(null, 'ar-3', null, { ID: 'ar-3', ScheduledJobRunID: null, ParentRunID: null }, true)).toBe('manual');

        // When provenance query fails for a run with AgentRunID, return 'unknown' instead of guessing
        expect(InferWorkflowRunTriggerType(null, 'ar-4', null, null, false)).toBe('unknown');
    });

    it('extracts sorted workflow options and filters by workflow, trigger, date range, status, and search', () => {
        const options = ExtractWorkflowFilterOptions(SAMPLE_RUNS);
        expect(options.map((o) => o.Label)).toEqual([
            'ICF Donor Receipt Sync',
            'ICF Member Renewal Digest',
            'ICF Morning Grant Triage',
        ]);
        expect(ComputeDateRangeCutoffIso('7d', NOW)).toBe('2026-06-08T15:00:00.000Z');
        expect(ComputeDateRangeCutoffIso('all', NOW)).toBeNull();

        expect(
            FilterWorkflowRuns(SAMPLE_RUNS, {
                StatusFilter: 'all',
                WorkflowFilter: 'agent:11111111-1111-1111-1111-111111111111',
                TriggerFilter: 'all',
                DateRangeFilter: 'all',
                SearchText: '',
            }, NOW).map((r) => r.ID),
        ).toEqual(['r-1']);

        expect(
            FilterWorkflowRuns(SAMPLE_RUNS, {
                StatusFilter: 'all',
                WorkflowFilter: 'all',
                TriggerFilter: 'schedule',
                DateRangeFilter: 'all',
                SearchText: '',
            }, NOW).map((r) => r.ID),
        ).toEqual(['r-1']);

        expect(
            FilterWorkflowRuns(SAMPLE_RUNS, {
                StatusFilter: 'all',
                WorkflowFilter: 'all',
                TriggerFilter: 'all',
                DateRangeFilter: '7d',
                SearchText: '',
            }, NOW).map((r) => r.ID),
        ).toEqual(['r-1', 'r-2']);

        expect(
            FilterWorkflowRuns(SAMPLE_RUNS, {
                StatusFilter: 'Waiting on Person',
                WorkflowFilter: 'all',
                TriggerFilter: 'manual',
                DateRangeFilter: '30d',
                SearchText: 'renewal',
            }, NOW).map((r) => r.ID),
        ).toEqual(['r-2']);
    });

    it('keeps deep-linked runs visible across filters and clears pendingRunParam when closed (M-1 / M-2)', () => {
        const html = fs.readFileSync(RUNS_HTML, 'utf-8');
        const ts = fs.readFileSync(RUNS_TS, 'utf-8');

        // Empty-state gate must NOT hide the detail pane when a deep-linked run is selected (M-2)
        expect(html).toContain('VisibleRuns.length === 0 && !SelectedRun');
        // Deep-link matching clears pendingRunParam and missing ?run clears it so closed runs never reopen (M-1)
        expect(ts).toContain('this.pendingRunParam = null;');
        // Reloads retain pendingRunParam ?? SelectedRunID (M-2)
        expect(ts).toContain('const pinnedRunId = this.pendingRunParam ?? this.SelectedRunID;');
    });
});
