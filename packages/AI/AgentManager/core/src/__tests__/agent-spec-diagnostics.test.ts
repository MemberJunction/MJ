import { describe, it, expect } from 'vitest';
import type { AgentSpec } from '@memberjunction/ai-core-plus';
import { FLOW_AGENT_TYPE_ID, LOOP_AGENT_TYPE_ID } from '../agent-kind';
import {
    ComputeAgentSpecDiff,
    DiagnoseAgentSpec,
    FormatAgentSpecDiagnosticsMarkdown,
    FormatAgentSpecDiffMarkdown,
} from '../agent-spec-diagnostics';

const ACTION_GET_RECORD = '11111111-1111-4111-8111-111111111111';
const ACTION_DELETE_RECORD = '22222222-2222-4222-8222-222222222222';
const ACTION_INBOX_READ = '33333333-3333-4333-8333-333333333333';
const ACTION_CREATE_DRAFT = '44444444-4444-4444-8444-444444444444';
const ACTION_SEND_EMAIL = '55555555-5555-4555-8555-555555555555';
const AGENT_DB_RESEARCH = '746CD1E8-CB8D-49A4-BE69-D0F208A0B462';
const CATEGORY_PRODUCTIVITY = '66666666-6666-4666-8666-666666666666';

const ACTION_NAMES: Record<string, string> = {
    [ACTION_GET_RECORD]: 'Get Record',
    [ACTION_DELETE_RECORD]: 'Delete Record',
    [ACTION_INBOX_READ]: 'List Inbox Threads',
    [ACTION_CREATE_DRAFT]: 'Create Email Draft',
    [ACTION_SEND_EMAIL]: 'Send Single Message',
};

function makeHealthyLoopSpec(overrides: Partial<AgentSpec> = {}): AgentSpec {
    return {
        ID: '',
        Name: 'VIP Sponsor Draft Assistant',
        Description: 'Reads VIP Outlook emails and creates draft replies without sending.',
        CategoryID: CATEGORY_PRODUCTIVITY,
        TypeID: LOOP_AGENT_TYPE_ID,
        Status: 'Active',
        InvocationMode: 'Any',
        StartingPayloadValidationMode: 'Fail',
        AgentTypePromptParams: { enableBindingRequests: true },
        Actions: [
            { AgentActionID: '', ActionID: ACTION_INBOX_READ, Status: 'Active' },
            { AgentActionID: '', ActionID: ACTION_CREATE_DRAFT, Status: 'Active' },
        ],
        Prompts: [
            {
                ID: '',
                PromptID: '',
                PromptName: 'VIP Sponsor System Prompt',
                PromptDescription: 'Drafts replies for VIP sponsors',
                PromptText: 'Read VIP Outlook threads and create polite draft replies. Never send emails automatically.',
                PromptTypeID: 'A6DA423E-F36B-1410-8DAC-00021F8B792E',
            },
        ],
        ...overrides,
    };
}

describe('DiagnoseAgentSpec', () => {
    it.each([{ compensationActionId: ACTION_DELETE_RECORD }, JSON.stringify({ compensationActionId: ACTION_DELETE_RECORD })])(
        'rejects a flat compensation action that would bypass rollback and authorization', Configuration => {
            const result = DiagnoseAgentSpec({
                Name: 'Workflow', ID: '', TypeID: FLOW_AGENT_TYPE_ID, StartingPayloadValidationMode: 'Fail',
                Steps: [{ ID: 'post', StepType: 'Action', Name: 'Post', ActionID: ACTION_GET_RECORD, StartingStep: true, Configuration }],
            });
            expect(result.Healthy).toBe(false);
            expect(result.Findings).toContainEqual(expect.objectContaining({ Severity: 'error', Code: 'LEGACY_COMPENSATION_ACTION' }));
        });
    it('reports a healthy least-privilege Loop agent with zero findings', () => {
        const report = DiagnoseAgentSpec(makeHealthyLoopSpec({ Actions: [
            { AgentActionID: '', ActionID: ACTION_INBOX_READ, Status: 'Active' },
        ] }), { Actions: [{ ID: ACTION_INBOX_READ, Name: 'ICF Inbox', ConfigObject: { sideEffectLevel: 'read' } }] });
        expect(report.Healthy).toBe(true);
        expect(report.ErrorCount).toBe(0);
        expect(report.WarningCount).toBe(0);
        expect(FormatAgentSpecDiagnosticsMarkdown(report)).toContain('No issues detected');
    });

    it('classifies action metadata instead of inferring risk from display names', () => {
        const spec = makeHealthyLoopSpec({ Actions: [{ AgentActionID: '', ActionID: ACTION_INBOX_READ, Status: 'Active' }] });
        const action = { ID: ACTION_INBOX_READ, Name: 'ICF summary' };
        for (const candidate of [action, { ...action, ConfigObject: { sideEffectLevel: 'irreversible' } }]) {
            expect(DiagnoseAgentSpec(spec, { Actions: [candidate] }).Findings.map(f => f.Code))
                .toContain('UNGUARDED_DESTRUCTIVE_OR_SEND_ACTION');
        }
    });

    it('catches @lookup: syntax leaked into runtime GUID fields and invalid enums', () => {
        const broken = makeHealthyLoopSpec({
            TypeID: '@lookup:MJ: AI Agent Types.Name=Loop',
            CategoryID: '@lookup:MJ: AI Agent Categories.Name=Assistant',
            Status: 'Inactive' as AgentSpec['Status'],
            InvocationMode: 'User' as AgentSpec['InvocationMode'],
            Actions: [{ AgentActionID: '', ActionID: 'not-a-uuid', Status: 'Active' }],
        });

        const report = DiagnoseAgentSpec(broken);
        const codes = report.Findings.map((f) => f.Code);
        expect(report.Healthy).toBe(false);
        expect(codes).toContain('METADATA_LOOKUP_IN_RUNTIME_SPEC');
        expect(codes).toContain('INVALID_STATUS');
        expect(codes).toContain('INVALID_INVOCATION_MODE');
        expect(codes).toContain('INVALID_UUID');
    });

    it('flags Flow agent structural errors: agent-level prompts, missing starting step, and incomplete Choice fork', () => {
        const brokenFlow: AgentSpec = {
            ID: '',
            Name: 'Broken Triage Flow',
            TypeID: FLOW_AGENT_TYPE_ID,
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
            Prompts: [
                {
                    ID: '',
                    PromptID: '',
                    PromptName: 'Illegal Prompt',
                    PromptDescription: 'Should not exist on Flow',
                    PromptText: 'Review {{ payload.ticket }} {% for x in items %}{% endfor %}',
                    PromptTypeID: '',
                },
            ],
            Steps: [
                {
                    ID: '',
                    Name: 'Classify',
                    StepType: 'Decision',
                    StartingStep: false,
                    Configuration: {
                        key: 'triage',
                        questions: {
                            bucket: {
                                instructions: 'Classify ticket',
                                kind: 'Choice',
                                options: [
                                    { value: 'vip', description: 'VIP' },
                                    { value: 'billing', description: 'Billing' },
                                    { value: 'general', description: 'General' },
                                ],
                            },
                        },
                    },
                },
                {
                    ID: '',
                    Name: 'Handle VIP',
                    StepType: 'Action',
                    StartingStep: false,
                    ActionID: ACTION_INBOX_READ,
                },
                {
                    ID: '',
                    Name: 'Handle Billing',
                    StepType: 'Action',
                    StartingStep: false,
                    ActionID: ACTION_CREATE_DRAFT,
                },
            ],
            Paths: [
                {
                    ID: '',
                    OriginStepID: 'Classify',
                    DestinationStepID: 'Handle VIP',
                    Condition: "decisions.triage.bucket.value === 'vip'",
                    Priority: 10,
                },
                {
                    ID: '',
                    OriginStepID: 'Classify',
                    DestinationStepID: 'Handle Billing',
                    Condition: "decisions.triage.bucket.value === 'billing'",
                    Priority: 10,
                },
            ],
        };

        const report = DiagnoseAgentSpec(brokenFlow);
        const codes = report.Findings.map((f) => f.Code);
        expect(codes).toContain('FLOW_HAS_AGENT_PROMPTS');
        expect(codes).toContain('FLOW_MISSING_STARTING_STEP');
        expect(codes).toContain('TEMPLATE_SYNTAX_IN_GENERATED_PROMPT');

        // Once StartingStep is fixed, ValidateFlowGraph catches the incomplete Choice fork
        brokenFlow.Steps![0].StartingStep = true;
        const reportAfterStartFix = DiagnoseAgentSpec(brokenFlow);
        expect(reportAfterStartFix.Findings.some((f) => f.Code === 'INVALID_FLOW_GRAPH' && f.Message.includes('IncompleteFork'))).toBe(true);
    });

    it('notes a Flow that is offered in chat, without calling it a defect', () => {
        const flow = (InvocationMode: AgentSpec['InvocationMode']): AgentSpec => makeHealthyLoopSpec({
            TypeID: FLOW_AGENT_TYPE_ID, Prompts: [], InvocationMode,
        });
        const finding = (spec: AgentSpec) => DiagnoseAgentSpec(spec).Findings.find((f) => f.Code === 'FLOW_OFFERED_IN_CHAT');

        expect(finding(flow('Any'))).toMatchObject({ Severity: 'info', Path: 'InvocationMode' });
        expect(finding(flow('Top-Level'))).toBeDefined();
        expect(finding(flow('Sub-Agent'))).toBeUndefined();
        expect(finding(makeHealthyLoopSpec({ InvocationMode: 'Any' }))).toBeUndefined();
    });

    it('flags #8324 Entity-Layer Inbox Binding Guard bypass anti-pattern when raw Get Record targets MJ: Inbox Threads', () => {
        const unsafeInboxAgent = makeHealthyLoopSpec({
            Actions: [{ AgentActionID: '', ActionID: ACTION_GET_RECORD, Status: 'Active' }],
            Prompts: [
                {
                    ID: '',
                    PromptID: '',
                    PromptName: 'Inbox Reader',
                    PromptDescription: 'Reads inbox directly',
                    PromptText: 'Use Get Record on MJ: Inbox Threads to read all personal emails.',
                    PromptTypeID: '',
                },
            ],
        });

        const report = DiagnoseAgentSpec(unsafeInboxAgent, { ActionNamesById: ACTION_NAMES });
        expect(report.Healthy).toBe(false);
        expect(report.Findings.some((f) => f.Code === 'INBOX_BINDING_GUARD_BYPASS_ANTIPATTERN' && f.Severity === 'error')).toBe(true);
    });

    it('detects Inbox access specified only in the attached step input mapping', () => {
        const spec = makeHealthyLoopSpec({
            TypeID: FLOW_AGENT_TYPE_ID, Name: 'ICF', Description: '', Prompts: [], Actions: [],
            Steps: [{ ID: '', Name: 'ICF record', StartingStep: true, StepType: 'Action',
                ActionID: ACTION_GET_RECORD, ActionInputMapping: { EntityName: 'MJ: Inbox Threads' } }],
        });
        const report = DiagnoseAgentSpec(spec, { ActionNamesById: ACTION_NAMES });
        expect(report.Findings.some(issue => issue.Code === 'INBOX_BINDING_GUARD_BYPASS_ANTIPATTERN')).toBe(true);
    });

    it('warns when Connected Account Loop agent omits enableBindingRequests (#8305) and clears once enabled', () => {
        const missingBindingFlag = makeHealthyLoopSpec({ AgentTypePromptParams: undefined });
        const warnReport = DiagnoseAgentSpec(missingBindingFlag, { ActionNamesById: ACTION_NAMES });
        expect(warnReport.Findings.some((f) => f.Code === 'MISSING_ENABLE_BINDING_REQUESTS')).toBe(true);

        const withStringFlag = makeHealthyLoopSpec({
            AgentTypePromptParams: JSON.stringify({ enableBindingRequests: true }),
        });
        const cleanReport = DiagnoseAgentSpec(withStringFlag, { ActionNamesById: ACTION_NAMES });
        expect(cleanReport.Findings.some((f) => f.Code === 'MISSING_ENABLE_BINDING_REQUESTS')).toBe(false);
    });

    it('warns on redundant Get Record alongside Database Research Agent and unguarded Delete/Send actions', () => {
        const overPrivileged = makeHealthyLoopSpec({
            Actions: [
                { AgentActionID: '', ActionID: ACTION_GET_RECORD, Status: 'Active' },
                { AgentActionID: '', ActionID: ACTION_DELETE_RECORD, Status: 'Active' },
                { AgentActionID: '', ActionID: ACTION_SEND_EMAIL, Status: 'Active' },
            ],
            SubAgents: [
                {
                    Type: 'related',
                    SubAgent: {
                        ID: AGENT_DB_RESEARCH,
                        Name: 'Database Research Agent',
                        StartingPayloadValidationMode: 'Fail',
                    },
                    SubAgentInputMapping: { '*': 'query' },
                },
            ],
            Prompts: [
                {
                    ID: '',
                    PromptID: '',
                    PromptName: 'Auto Cleaner',
                    PromptDescription: 'Deletes and emails automatically',
                    PromptText: 'Query customers, delete inactive ones, and email everyone immediately.',
                    PromptTypeID: '',
                },
            ],
        });

        const report = DiagnoseAgentSpec(overPrivileged, { ActionNamesById: ACTION_NAMES });
        const codes = report.Findings.map((f) => f.Code);
        expect(codes).toContain('REDUNDANT_BROAD_READ_ACTION');
        expect(codes).toContain('UNGUARDED_DESTRUCTIVE_OR_SEND_ACTION');
        expect(FormatAgentSpecDiagnosticsMarkdown(report)).toContain('UNGUARDED_DESTRUCTIVE_OR_SEND_ACTION');
    });
});

describe('ComputeAgentSpecDiff', () => {
    it('tracks preserved actions/prompts and warns if Agent ID or all actions are dropped during edit', () => {
        const before = makeHealthyLoopSpec({
            ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
            Actions: [
                { AgentActionID: '1', ActionID: ACTION_INBOX_READ, Status: 'Active' },
                { AgentActionID: '2', ActionID: ACTION_CREATE_DRAFT, Status: 'Active' },
            ],
        });

        const safeEdit: AgentSpec = {
            ...before,
            Description: 'Updated description with Executive TL;DR summary',
        };
        const safeDiff = ComputeAgentSpecDiff(before, safeEdit);
        expect(safeDiff.AgentIDPreserved).toBe(true);
        expect(safeDiff.PreservedActionCount).toBe(2);
        expect(safeDiff.AddedActions).toEqual([]);
        expect(safeDiff.RemovedActions).toEqual([]);
        expect(safeDiff.Warnings).toEqual([]);
        expect(FormatAgentSpecDiffMarkdown(safeDiff)).toContain('2 preserved untouched');

        const destructiveEdit: AgentSpec = {
            ...before,
            ID: '',
            Actions: [],
        };
        const badDiff = ComputeAgentSpecDiff(before, destructiveEdit);
        expect(badDiff.AgentIDPreserved).toBe(false);
        expect(badDiff.RemovedActions).toHaveLength(2);
        expect(badDiff.Warnings.length).toBeGreaterThanOrEqual(2);
    });

    it('reports content edits on stable steps and parallel paths, including settings kept on the Flow', () => {
        const before = makeHealthyLoopSpec({
            Steps: [{ ID: AGENT_DB_RESEARCH, Name: 'ICF review', StepType: 'Prompt', StartingStep: true,
                PromptText: 'Review', Configuration: '{"limit":1}', Status: 'Active' }],
            Paths: ['p1', 'p2'].map(ID => ({ ID, OriginStepID: 'a', DestinationStepID: 'b', Priority: 1 })),
            TypeConfiguration: '{"paths":{"p2":{"sequence":1}}}',
        });
        const after = structuredClone(before);
        Object.assign(after.Steps![0], { ID: AGENT_DB_RESEARCH.toLowerCase(), PromptText: 'Summarize', ActionInputMapping: { a: 1 },
            ActionOutputMapping: { b: 2 }, Configuration: { limit: 2 }, Status: 'Disabled', StepTypeID: ACTION_GET_RECORD, LoopBodyType: 'Action' });
        Object.assign(after.Paths![1], { Priority: 2, Condition: 'approved' });
        after.Paths!.reverse();
        after.TypeConfiguration = '{"paths":{"p2":{"sequence":2}}}';
        after.BaseAgentID = AGENT_DB_RESEARCH;
        after.CategoryID = ACTION_GET_RECORD;
        after.AgentTypePromptParams = { enableBindingRequests: false };
        after.InvocationMode = 'Top-Level';
        const diff = ComputeAgentSpecDiff(before, after);
        expect(diff.ChangedFields).toEqual(expect.arrayContaining(['BaseAgentID', 'CategoryID', 'InvocationMode', 'AgentTypePromptParams']));
        expect(diff.StepsChanged[0].ChangedFields).toEqual(['ActionInputMapping', 'ActionOutputMapping', 'Configuration',
            'LoopBodyType', 'PromptText', 'Status', 'StepTypeID']);
        expect(diff.PathsChanged).toMatchObject([{ ID: 'p2', ChangedFields: ['Condition', 'Priority', 'Sequence'] }]);
        expect(diff.PathsAddedCount + diff.PathsRemovedCount).toBe(0);
        expect(FormatAgentSpecDiffMarkdown(diff)).toContain('ActionInputMapping');
    });

    it('distinguishes replacements from renames and matches an ID-less row only once', () => {
        const before = makeHealthyLoopSpec({ Steps: [{ ID: 'a', Name: 'ICF', StepType: 'Wait', StartingStep: true, Configuration: '{"a":1}' }] });
        const after = structuredClone(before);
        after.Steps![0].ID = 'b';
        expect(ComputeAgentSpecDiff(before, after)).toMatchObject({ StepsAdded: ['ICF'], StepsRemoved: ['ICF'] });
        after.Steps![0].ID = '';
        after.Steps![0].Configuration = { a: 1 };
        expect(ComputeAgentSpecDiff(before, after)).toMatchObject({ StepsAdded: [], StepsRemoved: [], StepsChanged: [] });
        Object.assign(after.Steps![0], { ID: 'a', Name: 'ICF renamed' });
        expect(ComputeAgentSpecDiff(before, after).StepsChanged[0].ChangedFields).toEqual(['Name']);
    });
});
