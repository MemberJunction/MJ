import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import { SafeConditionEvaluator } from '@memberjunction/ai-agents';
import {
    CompositeKey,
    DatabaseProviderBase,
    EntityInfo,
    IMetadataProvider,
    RecordMergeRequest,
    RecordMergeResult,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    ComputeEffectiveDuplicateScore,
    DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME,
    DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES,
    DUPLICATE_REVIEW_WORKFLOW_SETTING_NAME,
    DataGovernanceAutoMergeHighConfidenceAction,
    DataGovernanceEvaluateDuplicateMatchesAction,
    DataGovernanceFinalizeDuplicateReviewAction,
    DataGovernanceRouteStewardReviewAction,
    DataGovernanceRunDuplicateReviewWorkflowAction,
    DoesRecordReferenceMatchKey,
    DuplicateReviewWorkflowPayload,
    ResolveDuplicatePairKeys,
    RunDuplicateReviewWorkflow,
} from '../custom/data/duplicate-review-workflow.actions';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../..');

const USER_CLAIRE = {
    ID: 'ab500000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
    Type: 'User',
    UserRoles: [{ Role: 'Administrator', RoleID: 'role-admin' }],
} as unknown as UserInfo;

const DUPE_RUN_ID = 'ab500000-0000-4000-8000-000000001001';
const ENTITY_ID = 'ab500000-0000-4000-8000-000000002001';
const ENTITY_DOC_ID = 'ab500000-0000-4000-8000-000000002501';
const DETAIL_1_ID = 'ab500000-0000-4000-8000-000000003001';
const DETAIL_2_ID = 'ab500000-0000-4000-8000-000000003002';
const REC_1_GUID = 'ab500000-0000-4000-8000-000000003101';
const REC_1_DUP_GUID = 'ab500000-0000-4000-8000-000000003102';
const REC_2_GUID = 'ab500000-0000-4000-8000-000000003201';
const REC_2_MAYBE_GUID = 'ab500000-0000-4000-8000-000000003202';
const REC_2_NOPE_GUID = 'ab500000-0000-4000-8000-000000003203';
const MATCH_HIGH_ID = 'ab500000-0000-4000-8000-000000004001';
const MATCH_STEWARD_ID = 'ab500000-0000-4000-8000-000000004002';
const MATCH_IGNORE_ID = 'ab500000-0000-4000-8000-000000004003';
const MERGE_LOG_ID = 'ab500000-0000-4000-8000-000000005001';

interface RawFlowStep {
    primaryKey: { ID: string };
    fields: {
        Name: string;
        StepType: string;
        StartingStep: boolean;
        ActionID?: string;
        ActionInputMapping?: Record<string, string>;
        ActionOutputMapping?: Record<string, string>;
    };
    relatedEntities?: {
        'MJ: AI Agent Step Paths'?: Array<{
            primaryKey: { ID: string };
            fields: {
                DestinationStepID: string;
                Condition?: string;
                Priority?: number;
            };
        }>;
    };
}

function loadShippedFlow(): {
    AgentName: string;
    Steps: RawFlowStep[];
    Setting: { fields: { Name: string; Value: string } };
    Actions: Array<{ primaryKey: { ID: string }; fields: { Name: string; DriverClass: string } }>;
} {
    const agentJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/agents/.duplicate-review-merge-workflow.json'), 'utf8'),
    );
    const settingJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/application-settings/.duplicate-review-workflow-setting.json'), 'utf8'),
    );
    const actionsJson = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/actions/.duplicate-review-workflow-actions.json'), 'utf8'),
    );
    return {
        AgentName: agentJson[0].fields.Name as string,
        Steps: agentJson[0].relatedEntities['MJ: AI Agent Steps'] as RawFlowStep[],
        Setting: settingJson[0],
        Actions: actionsJson,
    };
}

function makeFakeDatabaseProvider(options: {
    allowRecordMerge?: boolean;
    processingStatus?: 'Complete' | 'In Progress' | 'Failed' | 'Pending';
    approvalStatus?: 'Approved' | 'Pending' | 'Rejected';
    entityDoc?: {
        EnableLLMReasoning: boolean;
        AutomationLevel: 'ReviewAll' | 'LLMGated' | 'AutoMergeAboveAbsolute';
        AbsoluteMatchThreshold: number;
    } | null;
    liveRecords?: Record<string, Record<string, unknown>>;
    mergeImpl?: (req: RecordMergeRequest, user?: UserInfo) => Promise<RecordMergeResult>;
    matches: Array<Record<string, unknown>>;
}): { provider: DatabaseProviderBase; mergeCalls: RecordMergeRequest[]; savedMatches: Array<Record<string, unknown>> } {
    const mergeCalls: RecordMergeRequest[] = [];
    const savedMatches: Array<Record<string, unknown>> = [];
    const liveRecords: Record<string, Record<string, unknown>> = options.liveRecords ?? {
        [REC_1_GUID]: { ID: REC_1_GUID, Email: 'old-cellar@cheese-federation.org', Name: 'Fromagerie Saint-Clair' },
        [REC_1_DUP_GUID]: { ID: REC_1_DUP_GUID, Email: 'billing@cheese-federation.org', Name: 'Fromagerie Saint-Clair' },
        [REC_2_GUID]: { ID: REC_2_GUID, Email: 'alpine@cheese-federation.org', Name: 'Alpine Vat Systems' },
        [REC_2_MAYBE_GUID]: { ID: REC_2_MAYBE_GUID, Email: 'alpine2@cheese-federation.org', Name: 'Alpine Vat' },
    };
    const entityStub = {
        ID: ENTITY_ID,
        Name: 'ICF: Creameries',
        AllowRecordMerge: options.allowRecordMerge ?? true,
        FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
        PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
    } as unknown as EntityInfo;

    const prov = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
        EntityByID: (id: string) => EntityInfo | undefined;
        EntityByName: (name: string) => EntityInfo | undefined;
        RunView: ReturnType<typeof vi.fn>;
        MergeRecords: ReturnType<typeof vi.fn>;
        GetEntityObject: ReturnType<typeof vi.fn>;
    };
    prov.EntityByID = (id: string) => (id.toLowerCase() === ENTITY_ID.toLowerCase() ? entityStub : undefined);
    prov.EntityByName = (name: string) => (name === entityStub.Name ? entityStub : undefined);
    prov.RunView = vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Duplicate Runs') {
            return {
                Success: true,
                Results: [
                    {
                        ID: DUPE_RUN_ID,
                        EntityID: ENTITY_ID,
                        EntityDocumentID: options.entityDoc === null ? null : ENTITY_DOC_ID,
                        ProcessingStatus: options.processingStatus ?? 'Complete',
                        ApprovalStatus: options.approvalStatus ?? 'Pending',
                    },
                ],
            };
        }
        if (params.EntityName === 'MJ: Entity Documents') {
            const doc = options.entityDoc ?? {
                EnableLLMReasoning: true,
                AutomationLevel: 'AutoMergeAboveAbsolute',
                AbsoluteMatchThreshold: 0.95,
            };
            return {
                Success: true,
                Results: [{ ID: ENTITY_DOC_ID, ...doc }],
            };
        }
        if (params.EntityName === 'MJ: Duplicate Run Details') {
            // Mirror DuplicateRecordDetector's real prefixed `ID|<guid>` storage format!
            return {
                Success: true,
                Results: [
                    { ID: DETAIL_1_ID, DuplicateRunID: DUPE_RUN_ID, RecordID: `ID|${REC_1_GUID}`, MatchStatus: 'Complete' },
                    { ID: DETAIL_2_ID, DuplicateRunID: DUPE_RUN_ID, RecordID: `ID|${REC_2_GUID}`, MatchStatus: 'Complete' },
                ],
            };
        }
        if (params.EntityName === 'MJ: Duplicate Run Detail Matches') {
            return { Success: true, Results: options.matches };
        }
        return { Success: true, Results: [] };
    });
    prov.MergeRecords = vi.fn(async (req: RecordMergeRequest, user?: UserInfo) => {
        mergeCalls.push(req);
        if (options.mergeImpl) {
            return options.mergeImpl(req, user);
        }
        return {
            Success: true,
            OverallStatus: 'Merged cleanly',
            RecordMergeLogID: MERGE_LOG_ID,
            RecordStatus: [],
        } as unknown as RecordMergeResult;
    });
    prov.GetEntityObject = vi.fn(async (entityName: string) => {
        if (entityName === 'MJ: Duplicate Run Detail Matches') {
            const record: Record<string, unknown> = {
                Load: vi.fn(async (id: string) => {
                    record.ID = id;
                    return true;
                }),
                Save: vi.fn(async () => {
                    savedMatches.push({
                        ID: record.ID,
                        ApprovalStatus: record.ApprovalStatus,
                        MergeStatus: record.MergeStatus,
                        RecordMergeLogID: record.RecordMergeLogID,
                    });
                    return true;
                }),
            };
            return record;
        }
        // Live entity liveness & field lookup for C2 + H3
        let loadedRow: Record<string, unknown> | null = null;
        return {
            InnerLoad: vi.fn(async (key: CompositeKey) => {
                const rawId = String(key.GetValueByFieldName('ID') ?? '').toLowerCase();
                const foundEntry = Object.entries(liveRecords).find(([k]) => k.toLowerCase() === rawId);
                if (!foundEntry) {
                    return false;
                }
                loadedRow = foundEntry[1];
                return true;
            }),
            GetFieldByName: (name: string) => {
                if (!loadedRow || !(name in loadedRow)) return null;
                return { Name: name, Value: loadedRow[name] };
            },
        };
    });
    return { provider: prov, mergeCalls, savedMatches };
}

async function runRealFlowGraph(
    steps: RawFlowStep[],
    initialPayload: DuplicateReviewWorkflowPayload,
    provider: IMetadataProvider,
): Promise<{ payload: DuplicateReviewWorkflowPayload; visitedSteps: string[] }> {
    const evaluator = new SafeConditionEvaluator();
    const stepByName = new Map(steps.map((s) => [s.fields.Name, s]));
    const payload: DuplicateReviewWorkflowPayload = { ...initialPayload };
    const visitedSteps: string[] = [];

    let current: RawFlowStep | undefined = steps.find((s) => s.fields.StartingStep);
    const maxHops = 20;
    let hops = 0;

    while (current && hops < maxHops) {
        hops++;
        visitedSteps.push(current.fields.Name);
        const actionLookup = current.fields.ActionID ?? '';
        const actionName = actionLookup.replace(/^@lookup:MJ: Actions\.Name=/, '');
        const actionInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, actionName);
        if (!actionInstance) {
            throw new Error(`No BaseAction registered for '${actionName}'`);
        }

        const inputParams: ActionParam[] = [];
        for (const [paramName, expr] of Object.entries(current.fields.ActionInputMapping ?? {})) {
            const payloadKey = expr.replace(/^payload\./, '');
            inputParams.push({ Name: paramName, Value: payload[payloadKey], Type: 'Input' });
        }
        for (const outName of Object.keys(current.fields.ActionOutputMapping ?? {})) {
            inputParams.push({ Name: outName, Value: undefined, Type: 'Output' });
        }

        const runParams: RunActionParams = {
            Action: { ID: 'act-1', Name: actionName, DriverClass: actionName } as never,
            ContextUser: USER_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: inputParams,
        };
        await actionInstance.Run(runParams);

        for (const [outName, targetKey] of Object.entries(current.fields.ActionOutputMapping ?? {})) {
            const outParam = runParams.Params.find((p) => p.Name === outName);
            if (outParam) {
                payload[targetKey] = outParam.Value;
            }
        }

        const paths = [...(current.relatedEntities?.['MJ: AI Agent Step Paths'] ?? [])].sort(
            (a, b) => (b.fields.Priority ?? 0) - (a.fields.Priority ?? 0),
        );
        let nextStep: RawFlowStep | undefined;
        for (const path of paths) {
            const evalRes = path.fields.Condition
                ? evaluator.Evaluate(path.fields.Condition, { payload })
                : { Success: true, Value: true };
            if (evalRes.Success && Boolean(evalRes.Value)) {
                const destName = path.fields.DestinationStepID
                    .replace(/^@lookup:MJ: AI Agent Steps\.Name=/, '')
                    .split('&')[0];
                nextStep = stepByName.get(destName);
                break;
            }
        }
        current = nextStep;
    }

    return { payload, visitedSteps };
}

describe('Catalog Item C5: Duplicate Review and Governed Merge Workflow', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shipped metadata compiles via CompileFlowToTaskGraph, passes ValidateTaskGraphSpec, and has zero & in lookup-referenced names', () => {
        const shipped = loadShippedFlow();
        expect(shipped.AgentName).toBe(DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME);
        expect(shipped.Setting.fields.Name).toBe(DUPLICATE_REVIEW_WORKFLOW_SETTING_NAME);
        expect(shipped.Setting.fields.Value).toBe(`@lookup:MJ: AI Agents.Name=${DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME}`);

        expect(shipped.AgentName).not.toContain('&');
        for (const action of shipped.Actions) {
            expect(action.fields.Name).not.toContain('&');
            expect(action.fields.DriverClass).not.toContain('&');
        }
        for (const step of shipped.Steps) {
            expect(step.fields.Name).not.toContain('&');
            for (const path of step.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
                const criteria = path.fields.DestinationStepID.replace(/^@lookup:[^.]+\./, '').split('&');
                for (const pair of criteria) {
                    expect(pair).toMatch(/^[^=]+=.+$/);
                }
            }
        }

        const actionsByName = new Map(shipped.Actions.map((a) => [a.fields.Name, a]));
        const actionsById = new Map(shipped.Actions.map((a) => [a.primaryKey.ID, a]));
        const stepByName = new Map(shipped.Steps.map((s) => [s.fields.Name, s.primaryKey.ID]));
        const compilerSteps: FlowCompilerStep[] = shipped.Steps.map((s) => {
            const actionName = (s.fields.ActionID ?? '').replace(/^@lookup:MJ: Actions\.Name=/, '');
            const matchedAction = actionsByName.get(actionName);
            expect(matchedAction).toBeDefined();
            return {
                ID: s.primaryKey.ID,
                Name: s.fields.Name,
                StepType: s.fields.StepType as FlowCompilerStep['StepType'],
                StartingStep: s.fields.StartingStep,
                ActionID: matchedAction!.primaryKey.ID,
                ActionInputMapping: JSON.stringify(s.fields.ActionInputMapping ?? {}),
                ActionOutputMapping: JSON.stringify(s.fields.ActionOutputMapping ?? {}),
                Status: 'Active',
            };
        });
        const compilerPaths: FlowCompilerPath[] = [];
        for (const s of shipped.Steps) {
            for (const p of s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? []) {
                const destName = p.fields.DestinationStepID
                    .replace(/^@lookup:MJ: AI Agent Steps\.Name=/, '')
                    .split('&')[0];
                const destId = stepByName.get(destName);
                expect(destId).toBeDefined();
                compilerPaths.push({
                    ID: p.primaryKey.ID,
                    OriginStepID: s.primaryKey.ID,
                    DestinationStepID: destId!,
                    Condition: p.fields.Condition ?? null,
                    Priority: p.fields.Priority ?? 0,
                });
            }
        }

        const compiled = CompileFlowToTaskGraph(compilerSteps, compilerPaths, {
            WorkflowName: shipped.AgentName,
            ResolveActionName: (id) => actionsById.get(id)?.fields.Name ?? null,
            ResolveAgentName: () => null,
            ResolvePromptName: () => null,
        });
        const validation = ValidateTaskGraphSpec(compiled.Spec);
        expect(validation.Valid).toBe(true);
    });

    it('C1 fix: resolves bare LLMProposedSurvivorRecordID against prefixed ID|<guid> RecordID/MatchRecordID and rejects unknown survivor proposals', () => {
        const entityStub = {
            ID: ENTITY_ID,
            Name: 'ICF: Creameries',
            FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
        } as unknown as EntityInfo;

        // Detector writes ID|<guid>, LLM proposes bare match <guid> in uppercase -> match MUST be survivor!
        const pairMatchSurvives = ResolveDuplicatePairKeys(entityStub, {
            SourceRecordID: `ID|${REC_1_GUID}`,
            MatchRecordID: `ID|${REC_1_DUP_GUID}`,
            ProposedSurvivorRecordID: REC_1_DUP_GUID.toUpperCase(),
        });
        expect(pairMatchSurvives).not.toBeNull();
        expect(pairMatchSurvives!.SurvivorKey.GetValueByFieldName('ID')).toBe(REC_1_DUP_GUID);
        expect(pairMatchSurvives!.LoserKey.GetValueByFieldName('ID')).toBe(REC_1_GUID);

        // Unknown proposed survivor -> returns null (routed to steward instead of deleting wrong record!)
        const pairUnknown = ResolveDuplicatePairKeys(entityStub, {
            SourceRecordID: `ID|${REC_1_GUID}`,
            MatchRecordID: `ID|${REC_1_DUP_GUID}`,
            ProposedSurvivorRecordID: 'ab500000-0000-4000-8000-999999999999',
        });
        expect(pairUnknown).toBeNull();

        expect(ComputeEffectiveDuplicateScore(0.99, 0.72)).toBe(0.72);
        expect(DoesRecordReferenceMatchKey(entityStub, pairMatchSurvives!.SurvivorKey, REC_1_DUP_GUID)).toBe(true);
    });

    it('C1 + H3 fix: runs real Flow graph honoring bare LLMProposedSurvivorRecordID (match survives) AND passes resolved LLMProposedFieldMap into MergeRecords.FieldMap', async () => {
        const shipped = loadShippedFlow();
        const { provider, mergeCalls, savedMatches } = makeFakeDatabaseProvider({
            matches: [
                {
                    ID: MATCH_HIGH_ID,
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${REC_1_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                    // LLM chooses the MATCH record as survivor AND preserves Email from the source record!
                    LLMProposedSurvivorRecordID: REC_1_DUP_GUID,
                    LLMProposedFieldMap: JSON.stringify([
                        { FieldName: 'Email', SourceRecordID: REC_1_GUID },
                    ]),
                },
                {
                    ID: MATCH_STEWARD_ID,
                    DuplicateRunDetailID: DETAIL_2_ID,
                    MatchRecordID: `ID|${REC_2_MAYBE_GUID}`,
                    MatchProbability: 0.88,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Uncertain',
                    LLMConfidence: 0.86,
                    LLMProposedSurvivorRecordID: null,
                },
                {
                    ID: MATCH_IGNORE_ID,
                    DuplicateRunDetailID: DETAIL_2_ID,
                    MatchRecordID: `ID|${REC_2_NOPE_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'NotDuplicate',
                    LLMConfidence: 0.95,
                    LLMProposedSurvivorRecordID: null,
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provider.RunView } as unknown as RunView);

        const result = await runRealFlowGraph(
            shipped.Steps,
            {
                DuplicateRunID: DUPE_RUN_ID,
                AllowAutoMerge: true,
                AutoMergeThreshold: 0.98,
                ReviewThreshold: 0.80,
                DryRun: false,
            },
            provider,
        );

        expect(result.visitedSteps).toEqual([
            'Evaluate Duplicate Run Matches',
            'Auto-Merge High Confidence Matches',
            'Route Steward Duplicate Review',
            'Finalize Duplicate Review',
        ]);
        expect(result.payload.AutoMergedCount).toBe(1);
        expect(result.payload.StewardQueuedCount).toBe(1);
        expect(result.payload.FailedMergeCount).toBe(0);
        expect(result.payload.ReviewFinalized).toBe(true);
        expect(result.payload.OverallSuccess).toBe(true);

        // Verify C1 (match survives, source is loser) AND H3 (FieldMap carries source's Email)
        expect(mergeCalls).toHaveLength(1);
        expect(mergeCalls[0].SurvivingRecordCompositeKey.GetValueByFieldName('ID')).toBe(REC_1_DUP_GUID);
        expect(mergeCalls[0].RecordsToMerge[0].GetValueByFieldName('ID')).toBe(REC_1_GUID);
        expect(mergeCalls[0].FieldMap).toEqual([
            { FieldName: 'Email', Value: 'old-cellar@cheese-federation.org' },
        ]);
        expect(savedMatches).toEqual([
            {
                ID: MATCH_HIGH_ID,
                ApprovalStatus: 'Approved',
                MergeStatus: 'Complete',
                RecordMergeLogID: MERGE_LOG_ID,
            },
        ]);
    });

    it('C2 fix: refuses to auto-merge when survivor or loser record was already deleted (never merges live record into deleted survivor)', async () => {
        const shipped = loadShippedFlow();
        const { provider, mergeCalls, savedMatches } = makeFakeDatabaseProvider({
            // REC_1_GUID was already deleted in a prior pass!
            liveRecords: {
                [REC_1_DUP_GUID]: { ID: REC_1_DUP_GUID, Name: 'Live Record' },
            },
            matches: [
                {
                    ID: MATCH_HIGH_ID,
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${REC_1_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                    LLMProposedSurvivorRecordID: REC_1_GUID,
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provider.RunView } as unknown as RunView);

        const result = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: true, DryRun: false },
            provider,
        );
        expect(mergeCalls).toHaveLength(0);
        expect(result.payload.AutoMergedCount).toBe(0);
        expect(result.payload.FailedMergeCount).toBe(1);
        expect(result.payload.OverallSuccess).toBe(false);
        expect(savedMatches).toEqual([
            {
                ID: MATCH_HIGH_ID,
                ApprovalStatus: 'Pending',
                MergeStatus: 'Error',
                RecordMergeLogID: undefined,
            },
        ]);
    });

    it('H1 + H2 fixes: enforces ReviewAll entity-document policy, blocks incomplete/rejected runs, and sends 0.99 matches to Steward Review when AllowAutoMerge=false', async () => {
        const shipped = loadShippedFlow();

        // 1. H2: When AllowAutoMerge=false, BOTH the 0.99 match AND the 0.87 match MUST be routed to Steward Review (count = 2)!
        const { provider: provManual, mergeCalls: manualMerges } = makeFakeDatabaseProvider({
            matches: [
                {
                    ID: MATCH_HIGH_ID,
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${REC_1_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                },
                {
                    ID: MATCH_STEWARD_ID,
                    DuplicateRunDetailID: DETAIL_2_ID,
                    MatchRecordID: `ID|${REC_2_MAYBE_GUID}`,
                    MatchProbability: 0.87,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provManual.RunView } as unknown as RunView);

        const resManual = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: false, DryRun: false },
            provManual,
        );
        expect(resManual.visitedSteps).toEqual([
            'Evaluate Duplicate Run Matches',
            'Route Steward Duplicate Review',
            'Finalize Duplicate Review',
        ]);
        expect(manualMerges).toHaveLength(0);
        expect(resManual.payload.HighConfidenceCount).toBe(0);
        expect(resManual.payload.StewardReviewCount).toBe(2);
        expect(resManual.payload.StewardQueuedCount).toBe(2);
        expect(resManual.payload.ReviewFinalized).toBe(true);

        // 2. H1: EntityDocument AutomationLevel='ReviewAll' MUST refuse auto-merge even when AllowAutoMerge=true, routing to Steward Review!
        const { provider: provReviewAll, mergeCalls: reviewAllMerges } = makeFakeDatabaseProvider({
            entityDoc: { EnableLLMReasoning: true, AutomationLevel: 'ReviewAll', AbsoluteMatchThreshold: 0.95 },
            matches: [
                {
                    ID: MATCH_HIGH_ID,
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${REC_1_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provReviewAll.RunView } as unknown as RunView);

        const resReviewAll = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: true, DryRun: false },
            provReviewAll,
        );
        expect(reviewAllMerges).toHaveLength(0);
        expect(resReviewAll.payload.StewardQueuedCount).toBe(1);

        // 3. H1: In-progress duplicate run MUST block evaluation immediately!
        const { provider: provInProgress } = makeFakeDatabaseProvider({
            processingStatus: 'In Progress',
            matches: [],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provInProgress.RunView } as unknown as RunView);

        const resInProgress = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: true },
            provInProgress,
        );
        expect(resInProgress.payload.EvaluationBlocked).toBe(true);
        expect(resInProgress.visitedSteps).toEqual(['Evaluate Duplicate Run Matches']);

        // 4. R2-H2: Overlapping 0.99 pair deferred during Auto-Merge MUST increment StewardReviewCount and route to Steward Review!
        const THIRD_DUP_GUID = 'ab500000-0000-4000-8000-000000003103';
        const { provider: provOverlap, mergeCalls: overlapMerges } = makeFakeDatabaseProvider({
            liveRecords: {
                [REC_1_GUID]: { ID: REC_1_GUID, Name: 'Fromagerie A' },
                [REC_1_DUP_GUID]: { ID: REC_1_DUP_GUID, Name: 'Fromagerie A dup 1' },
                [THIRD_DUP_GUID]: { ID: THIRD_DUP_GUID, Name: 'Fromagerie A dup 2' },
            },
            matches: [
                {
                    ID: MATCH_HIGH_ID,
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${REC_1_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                },
                {
                    ID: 'ab500000-0000-4000-8000-000000004099',
                    DuplicateRunDetailID: DETAIL_1_ID,
                    MatchRecordID: `ID|${THIRD_DUP_GUID}`,
                    MatchProbability: 0.99,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                    LLMRecommendation: 'Merge',
                    LLMConfidence: 0.99,
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provOverlap.RunView } as unknown as RunView);

        const resOverlap = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: true, DryRun: false },
            provOverlap,
        );
        expect(overlapMerges).toHaveLength(1);
        expect(resOverlap.visitedSteps).toEqual([
            'Evaluate Duplicate Run Matches',
            'Auto-Merge High Confidence Matches',
            'Route Steward Duplicate Review',
            'Finalize Duplicate Review',
        ]);
        expect(resOverlap.payload.AutoMergedCount).toBe(1);
        expect(resOverlap.payload.StewardQueuedCount).toBe(1);
        expect(resOverlap.payload.ReviewFinalized).toBe(true);
    });

    it('entrypoint action fails closed on blocked stage and unfinalized canonical workflow', async () => {
        const { provider } = makeFakeDatabaseProvider({ allowRecordMerge: false, matches: [] });

        const blockedEntry = new DataGovernanceRunDuplicateReviewWorkflowAction();
        vi.spyOn(
            blockedEntry as unknown as { ExecuteWorkflow: (...args: unknown[]) => Promise<unknown> },
            'ExecuteWorkflow',
        ).mockResolvedValue({
            Success: true,
            Executed: true,
            DisabledBySetting: false,
            IsMisconfigured: false,
            WorkflowAgentName: DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME,
            Payload: { DuplicateRunID: DUPE_RUN_ID, AutoMergeBlocked: true },
        });
        const blockedRes = await blockedEntry.Run({
            Action: { ID: 'a1', Name: DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: USER_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: [{ Name: 'DuplicateRunID', Value: DUPE_RUN_ID, Type: 'Input' }],
        });
        expect(blockedRes.Success).toBe(false);
        expect(blockedRes.ResultCode).toBe('WORKFLOW_BLOCKED');

        const incompleteEntry = new DataGovernanceRunDuplicateReviewWorkflowAction();
        vi.spyOn(
            incompleteEntry as unknown as { ExecuteWorkflow: (...args: unknown[]) => Promise<unknown> },
            'ExecuteWorkflow',
        ).mockResolvedValue({
            Success: true,
            Executed: true,
            DisabledBySetting: false,
            IsMisconfigured: false,
            WorkflowAgentName: DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME,
            Payload: { DuplicateRunID: DUPE_RUN_ID },
        });
        const incompleteRes = await incompleteEntry.Run({
            Action: { ID: 'a1', Name: DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RunWorkflow } as never,
            ContextUser: USER_CLAIRE,
            Provider: provider,
            Filters: [],
            Params: [{ Name: 'DuplicateRunID', Value: DUPE_RUN_ID, Type: 'Input' }],
        });
        expect(incompleteRes.Success).toBe(false);
        expect(incompleteRes.ResultCode).toBe('WORKFLOW_INCOMPLETE');
    });

    it('supports priority-2 BaseAction subclass override for Steward Review step without replacing the workflow', async () => {
        const customDispatches: string[] = [];

        @RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RouteStewardReview, 2)
        class CustomICFStewardRouter extends DataGovernanceRouteStewardReviewAction {
            protected override async RouteStewardReview(
                duplicateRunId: string,
                stewardReviewCount: number,
            ) {
                customDispatches.push(`${duplicateRunId}:${stewardReviewCount}`);
                return {
                    Success: true,
                    Blocked: false,
                    PartialFailure: false,
                    StewardQueuedCount: stewardReviewCount,
                    Message: 'Dispatched to ICF Data Steward queue',
                    ResultCode: 'SUCCESS',
                };
            }
        }

        const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(((base: unknown, key?: string) => {
            if (base === BaseAction && key === DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RouteStewardReview) {
                return new CustomICFStewardRouter();
            }
            return origCreate(base as never, key);
        }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);

        const shipped = loadShippedFlow();
        const { provider } = makeFakeDatabaseProvider({
            matches: [
                {
                    ID: MATCH_STEWARD_ID,
                    DuplicateRunDetailID: DETAIL_2_ID,
                    MatchRecordID: `ID|${REC_2_MAYBE_GUID}`,
                    MatchProbability: 0.85,
                    ApprovalStatus: 'Pending',
                    MergeStatus: 'Pending',
                },
            ],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: provider.RunView } as unknown as RunView);

        const result = await runRealFlowGraph(
            shipped.Steps,
            { DuplicateRunID: DUPE_RUN_ID, AllowAutoMerge: false },
            provider,
        );
        expect(customDispatches).toEqual([`${DUPE_RUN_ID}:1`]);
        expect(result.payload.ReviewFinalized).toBe(true);
    });

    it('RunDuplicateReviewWorkflow respects ExplicitSettingValue="disabled" opt-out cleanly', async () => {
        const { provider } = makeFakeDatabaseProvider({ matches: [] });
        const res = await RunDuplicateReviewWorkflow({
            Provider: provider,
            ContextUser: USER_CLAIRE,
            Payload: { DuplicateRunID: DUPE_RUN_ID },
            ExplicitSettingValue: 'disabled',
        });
        expect(res.Success).toBe(true);
        expect(res.DisabledBySetting).toBe(true);
        expect(res.Executed).toBe(false);
    });

    it('exports all 5 C5 action classes', () => {
        expect(DataGovernanceEvaluateDuplicateMatchesAction).toBeDefined();
        expect(DataGovernanceAutoMergeHighConfidenceAction).toBeDefined();
        expect(DataGovernanceRouteStewardReviewAction).toBeDefined();
        expect(DataGovernanceFinalizeDuplicateReviewAction).toBeDefined();
        expect(CompositeKey).toBeDefined();
    });
});
