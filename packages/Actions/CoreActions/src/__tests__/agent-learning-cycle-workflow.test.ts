import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IsValidUUID, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    AgentExecutionContext,
    AuthorizationInfo,
    AuthorizationRoleInfo,
    CompositeKey,
    EntityInfo,
    Metadata,
    ProviderBase,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    CanonGraphEngine,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { ActionEngineServer, BaseAction } from '@memberjunction/actions';

const { promptUsageReserve } = vi.hoisted(() => ({
    promptUsageReserve: vi.fn(async () => ({ Complete: vi.fn(), Release: vi.fn() })),
}));
vi.mock('@memberjunction/ai-agents', async (importOriginal) => ({
    ...await importOriginal<typeof import('@memberjunction/ai-agents')>(),
    GetPromptUsagePolicy: () => ({ Reserve: promptUsageReserve }),
}));
import {
    ActionEngineBase,
    type ActionEntityExtended,
    type ActionParam,
    type ActionResult,
    type ActionResultSimple,
    type RunActionParams,
} from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME,
    AgentRunner,
    CanonDreamingCycleService,
    CanonGovernanceError,
    DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
    DefaultCanonLearningCycleWorkflowRunner,
    DreamingCycleExecutionError,
    EnsureProviderScopedAICatalog,
    FlowAgentType,
    ResolveAgentLearningCycleWorkflow,
    type CanonLearningCycleStewardNotificationContext,
    type CanonLearningCycleStewardNotificationOutcome,
    type DreamingCandidateOutcome,
    type RunCanonProposalReplayVerificationResult,
    type RunCanonProposalReviewBatchResult,
    type RunDreamingCycleResult,
} from '@memberjunction/ai-agents';
import * as AIAgentsModule from '@memberjunction/ai-agents';
import { RunCanonDreamingCycleAction } from '../custom/data/run-canon-dreaming-cycle.action';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { NodeAsyncAgentExecutionContextTracker } from '@memberjunction/generic-database-provider';
import { AgentLearningSyncMemoryAction } from '../custom/data/agent-learning-sync-memory.action';
import {
    MapGovernanceErrorToWorkflowCode,
    ResolveAuthorizedGraphsForCaller,
    SanitizeStewardNotificationOutcome,
} from '../custom/data/canon-learning-auth.helpers';
import {
    AgentLearningFinalizeCycleAction,
    AgentLearningNotifyStewardQueueAction,
    AgentLearningProcessProvisionalExpiryAction,
    AgentLearningRunDreamingStageAction,
    AgentLearningVerifyAndReviewProposalsAction,
    RunAgentLearningCycleAction,
    type RunAgentLearningCycleActionResult,
} from '../custom/data/agent-learning-cycle-workflow.actions';

// Keep side-effect class registrations active for real AgentRunner + ActionEngineServer execution.
void FlowAgentType;
void AgentLearningSyncMemoryAction;
void AgentLearningRunDreamingStageAction;
void AgentLearningVerifyAndReviewProposalsAction;
void AgentLearningProcessProvisionalExpiryAction;
void AgentLearningFinalizeCycleAction;
void AgentLearningNotifyStewardQueueAction;
void RunAgentLearningCycleAction;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..');
const SETTING_JSON_PATH = path.join(REPO_ROOT, 'metadata/application-settings/.agent-learning-cycle-workflow-setting.json');
const ACTIONS_JSON_PATH = path.join(REPO_ROOT, 'metadata/actions/.agent-learning-cycle-workflow-actions.json');
const WORKFLOW_JSON_PATH = path.join(REPO_ROOT, 'metadata/agents/.agent-learning-canon-cycle-workflow.json');
const JOB_JSON_PATH = path.join(REPO_ROOT, 'metadata/scheduled-jobs/.agent-learning-cycle-workflow-job.json');

// 100% fictional International Cheese Federation (ICF) fixtures — zero real-person PII.
const USER_CLAIRE_ID = '32000000-0000-4000-8000-00000000c001';
const USER_MARC_ID = '32000000-0000-4000-8000-00000000c002';
const USER_SYSTEM_ID = '32000000-0000-4000-8000-00000000c099';
const ROLE_STEWARD_ID = '22000000-0000-4000-8000-00000000c001';
const ROLE_ADMIN_ID = '22000000-0000-4000-8000-00000000c002';
const ROLE_IDS = {
    'Canon Steward': ROLE_STEWARD_ID,
    Administrator: ROLE_ADMIN_ID,
    Member: '22000000-0000-4000-8000-00000000c003',
};
const WORKFLOW_AUTH_ID = '22000000-0000-4000-8000-00000000c004';

const APP_KNOWLEDGE_HUB_ID = '12000000-0000-4000-8000-00000000a001';
const FLOW_TYPE_ID = 'b2000000-0000-4000-8000-00000000f001';
const MEMORY_MANAGER_AGENT_ID = '92000000-0000-4000-8000-00000000a000';
const TARGET_AGENT_ID = '92000000-0000-4000-8000-00000000a001';
const TARGET_AGENT_NAME = 'ICF: Dairy Policy Advisor';
const SECOND_AGENT_ID = '92000000-0000-4000-8000-00000000a002';
const SECOND_AGENT_NAME = 'ICF: Export Quality Inspector';
const GRAPH_ICF_CANON_ID = 'a2000000-0000-4000-8000-000000000001';
const GRAPH_ICF_CANON_NAME = 'ICF Standards Canon';
const GRAPH_TYPE_CANON_ID = 'a2000000-0000-4000-8000-00000000t001';
const GRAPH_TYPE_KNOWLEDGE_ID = 'a2000000-0000-4000-8000-00000000t002';
const LOOP_TYPE_ID = 'b2000000-0000-4000-8000-00000000f099';
const LOOP_AGENT_ID = '92000000-0000-4000-8000-00000000a099';
const LOOP_AGENT_NAME = 'ICF: Ad-Hoc Loop Assistant';
const POST_FINALIZE_FAIL_FLOW_ID = 'b2000000-0000-4000-8000-00000000f030';
const POST_FINALIZE_FAIL_FLOW_NAME = 'ICF: Flow With Failing Post-Finalize Step';
const POST_FINALIZE_STEP1_ID = 'b2000000-0000-4000-8000-00000000f031';
const POST_FINALIZE_STEP2_ID = 'b2000000-0000-4000-8000-00000000f032';
const POST_FINALIZE_PATH_ID = 'b2000000-0000-4000-8000-00000000f033';
const LEARNING_CYCLE_ID = 'c2000000-0000-4000-8000-000000001111';
const SECOND_CYCLE_ID = 'c2000000-0000-4000-8000-000000001112';
const MEMORY_RUN_ID = 'e2000000-0000-4000-8000-000000009001';
const PROPOSAL_REPLAY_ID = 'd2000000-0000-4000-8000-000000002222';
const PROPOSAL_RESET_ID = 'd2000000-0000-4000-8000-000000003333';

const CUSTOM_FLOW_ID = 'b2000000-0000-4000-8000-00000000f002';
const CUSTOM_FLOW_NAME = 'ICF: Custom Steward Learning Cycle Workflow';
const CUSTOM_STEP1_ID = 'b2000000-0000-4000-8000-00000000f003';
const CUSTOM_STEP2_ID = 'b2000000-0000-4000-8000-00000000f004';
const CUSTOM_PATH_ID = 'b2000000-0000-4000-8000-00000000f005';
const INACTIVE_FLOW_ID = 'b2000000-0000-4000-8000-00000000f006';
const INACTIVE_FLOW_NAME = 'ICF: Retired Learning Workflow';
const NO_FINALIZE_FLOW_ID = 'b2000000-0000-4000-8000-00000000f007';
const NO_FINALIZE_FLOW_NAME = 'ICF: Broken Workflow Missing Finalize';
const NO_FINALIZE_STEP_ID = 'b2000000-0000-4000-8000-00000000f008';
const UNCONDITIONAL_CUSTOM_FLOW_ID = 'b2000000-0000-4000-8000-00000000f009';
const UNCONDITIONAL_CUSTOM_FLOW_NAME = 'ICF: Unconditional Custom Flow Missing Guards';
const UNCONDITIONAL_STEP1_ID = 'b2000000-0000-4000-8000-00000000f010';
const UNCONDITIONAL_STEP2_ID = 'b2000000-0000-4000-8000-00000000f011';
const UNCONDITIONAL_STEP3_ID = 'b2000000-0000-4000-8000-00000000f012';
const UNCONDITIONAL_STEP4_ID = 'b2000000-0000-4000-8000-00000000f013';

// Privacy / blind-sample / secret sentinel strings that must NEVER leak into logs, AgentRuns, or messages.
const SENTINEL_BLIND_VERDICT = 'BLIND-SECRET-VERDICT-DO-NOT-LEAK-991';
const SENTINEL_CANDIDATE_CLAIM = 'SENSITIVE-CANDIDATE-CLAIM-ICF-442';
const SENTINEL_NOTE_EXCERPT = 'PRIVATE-NOTE-EXCERPT-SYNTH-778';
const SENTINEL_AUTONOMY_DATA = 'HIDDEN-AUTONOMY-CALIBRATION-884';
const SENTINEL_WEBHOOK_TOKEN = 'https://hooks.example.invalid/services/T000/B000/SECRET_TOKEN_XYZ987';

interface MetadataJsonRecord {
    fields: Record<string, unknown>;
    primaryKey: { ID: string };
    relatedEntities?: Record<string, MetadataJsonRecord[]>;
}

interface ParsedFlowMetadata {
    SettingRecord: MetadataJsonRecord;
    JobRecord: MetadataJsonRecord;
    ActionEntities: ActionEntityExtended[];
    AgentEntity: MJAIAgentEntityExtended;
    Steps: Array<FlowCompilerStep & { AgentID: string; Description: string | null }>;
    Paths: FlowCompilerPath[];
    AllUUIDs: string[];
}

type TableRow = Record<string, unknown>;

function readJsonArray(filePath: string): MetadataJsonRecord[] {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as MetadataJsonRecord[];
}

function collectPrimaryKeyUUIDs(records: MetadataJsonRecord[]): string[] {
    const ids: string[] = [];
    const visit = (rec: MetadataJsonRecord): void => {
        if (rec.primaryKey?.ID) {
            ids.push(rec.primaryKey.ID);
        }
        if (rec.relatedEntities) {
            for (const children of Object.values(rec.relatedEntities)) {
                for (const child of children) {
                    visit(child);
                }
            }
        }
    };
    for (const r of records) {
        visit(r);
    }
    return ids;
}

function loadShippedWorkflowMetadata(): ParsedFlowMetadata {
    const settingRecords = readJsonArray(SETTING_JSON_PATH);
    const jobRecords = readJsonArray(JOB_JSON_PATH);
    const actionRecords = readJsonArray(ACTIONS_JSON_PATH);
    const agentRecords = readJsonArray(WORKFLOW_JSON_PATH);

    const allUUIDs = [
        ...collectPrimaryKeyUUIDs(settingRecords),
        ...collectPrimaryKeyUUIDs(jobRecords),
        ...collectPrimaryKeyUUIDs(actionRecords),
        ...collectPrimaryKeyUUIDs(agentRecords),
    ];

    const actionByName = new Map<string, ActionEntityExtended>();
    const actionEntities: ActionEntityExtended[] = actionRecords.map((rec) => {
        const id = rec.primaryKey.ID;
        const name = String(rec.fields['Name']);
        const driverClass = String(rec.fields['DriverClass']);
        const rawParams = rec.relatedEntities?.['MJ: Action Params'] ?? [];
        const params = rawParams.map((p) => ({
            ID: p.primaryKey.ID,
            ActionID: id,
            Name: String(p.fields['Name']),
            Type: String(p.fields['Type']) as ActionParam['Type'],
            ValueType: String(p.fields['ValueType']),
            IsArray: Boolean(p.fields['IsArray']),
            IsRequired: Boolean(p.fields['IsRequired']),
            LogValue: p.fields['LogValue'] !== undefined ? Boolean(p.fields['LogValue']) : true,
            DefaultValue: (p.fields['DefaultValue'] as string | null | undefined) ?? null,
            Description: String(p.fields['Description'] ?? ''),
        }));
        const rawCodes = rec.relatedEntities?.['MJ: Action Result Codes'] ?? [];
        const resultCodes = rawCodes.map((c) => ({
            ID: c.primaryKey.ID,
            ActionID: id,
            ResultCode: String(c.fields['ResultCode']),
            IsSuccess: Boolean(c.fields['IsSuccess']),
            Description: String(c.fields['Description'] ?? ''),
        }));
        const entity = {
            ID: id,
            Name: name,
            DriverClass: driverClass,
            Description: String(rec.fields['Description'] ?? ''),
            Type: String(rec.fields['Type'] ?? 'Custom'),
            Status: String(rec.fields['Status'] ?? 'Active'),
            MaxExecutionTimeMS:
                typeof rec.fields['MaxExecutionTimeMS'] === 'number'
                    ? rec.fields['MaxExecutionTimeMS']
                    : null,
            Params: { Items: params },
            ResultCodes: { Items: resultCodes },
        } as unknown as ActionEntityExtended;
        actionByName.set(name.toLowerCase(), entity);
        return entity;
    });

    const agentRec = agentRecords[0];
    const agentId = agentRec.primaryKey.ID;
    const agentEntity = {
        ID: agentId,
        Name: String(agentRec.fields['Name']),
        Description: String(agentRec.fields['Description'] ?? ''),
        TypeID: FLOW_TYPE_ID,
        Status: String(agentRec.fields['Status'] ?? 'Active'),
        ExecutionOrder: Number(agentRec.fields['ExecutionOrder'] ?? 0),
        ExposeAsAction: Boolean(agentRec.fields['ExposeAsAction']),
        DriverClass: null,
        ParentID: null,
        PayloadDownstreamPaths: '["*"]',
        PayloadUpstreamPaths: '["*"]',
        PayloadSelfReadPaths: null,
        PayloadSelfWritePaths: null,
        InvocationMode: String(agentRec.fields['InvocationMode'] ?? 'Any'),
    } as unknown as MJAIAgentEntityExtended;

    const rawSteps = agentRec.relatedEntities?.['MJ: AI Agent Steps'] ?? [];
    const stepIdByName = new Map<string, string>();
    for (const s of rawSteps) {
        stepIdByName.set(String(s.fields['Name']).toLowerCase(), s.primaryKey.ID);
    }

    const steps: Array<FlowCompilerStep & { AgentID: string; Description: string | null }> = [];
    const paths: FlowCompilerPath[] = [];

    for (const s of rawSteps) {
        const actionLookup = String(s.fields['ActionID'] ?? '');
        const actionName = actionLookup.replace(/^@lookup:MJ: Actions\.Name=/, '').trim();
        const matchedAction = actionByName.get(actionName.toLowerCase());
        if (!matchedAction) {
            throw new Error(
                `Shipped workflow step '${String(s.fields['Name'])}' references unknown action '${actionName}'.`,
            );
        }
        steps.push({
            ID: s.primaryKey.ID,
            AgentID: agentId,
            Name: String(s.fields['Name']),
            Description: (s.fields['Description'] as string | null | undefined) ?? null,
            StepType: String(s.fields['StepType']) as FlowCompilerStep['StepType'],
            StartingStep: Boolean(s.fields['StartingStep']),
            Status: String(s.fields['Status']) as FlowCompilerStep['Status'],
            ActionID: matchedAction.ID,
            SubAgentID: null,
            PromptID: null,
            LoopBodyType: null,
            Configuration: null,
            ActionInputMapping: s.fields['ActionInputMapping']
                ? JSON.stringify(s.fields['ActionInputMapping'])
                : null,
            ActionOutputMapping: s.fields['ActionOutputMapping']
                ? JSON.stringify(s.fields['ActionOutputMapping'])
                : null,
            PositionX: Number(s.fields['PositionX'] ?? 0),
            PositionY: Number(s.fields['PositionY'] ?? 0),
            Width: Number(s.fields['Width'] ?? 230),
            Height: Number(s.fields['Height'] ?? 80),
        });

        const rawPaths = s.relatedEntities?.['MJ: AI Agent Step Paths'] ?? [];
        for (const p of rawPaths) {
            const destLookup = String(p.fields['DestinationStepID'] ?? '');
            const destMatch = destLookup.match(/^@lookup:MJ: AI Agent Steps\.Name=([^&]+)/);
            const destName = destMatch ? destMatch[1].trim() : '';
            const destId = stepIdByName.get(destName.toLowerCase());
            if (!destId) {
                throw new Error(`Shipped path '${p.primaryKey.ID}' references unknown destination step '${destName}'.`);
            }
            paths.push({
                ID: p.primaryKey.ID,
                OriginStepID: s.primaryKey.ID,
                DestinationStepID: destId,
                Condition: (p.fields['Condition'] as string | null | undefined) ?? null,
                Priority: Number(p.fields['Priority'] ?? 0),
            });
        }
    }

    return {
        SettingRecord: settingRecords[0],
        JobRecord: jobRecords[0],
        ActionEntities: actionEntities,
        AgentEntity: agentEntity,
        Steps: steps,
        Paths: paths,
        AllUUIDs: allUUIDs,
    };
}

function makeUser(options: {
    ID: string;
    Name: string;
    Email: string;
    Type?: string;
    RoleNames: (keyof typeof ROLE_IDS)[];
}): UserInfo {
    const user: Record<string, unknown> = {
        ID: options.ID,
        Name: options.Name,
        Email: options.Email,
        Type: options.Type ?? 'User',
        IsActive: true,
        UserRoles: options.RoleNames.map((Role) => ({
            RoleID: ROLE_IDS[Role],
            Role,
        })),
    };
    Object.defineProperty(user, 'IsOwner', {
        get: () => String(user.Type ?? '').trim().toLowerCase() === 'owner',
        enumerable: true,
    });
    return user as unknown as UserInfo;
}

class InMemoryLearningEntity {
    public EntityInfo: EntityInfo;
    public IsSaved = false;
    public LatestResult: { Success: boolean; Message: string; Errors: unknown[] } = {
        Success: true,
        Message: '',
        Errors: [],
    };
    public Steps: TableRow[] = [];
    public ContextCurrentUser: UserInfo | undefined;
    [key: string]: unknown;

    constructor(
        private readonly entityName: string,
        private readonly table: TableRow[],
        row: TableRow | null,
        user?: UserInfo,
    ) {
        this.EntityInfo = {
            Name: entityName,
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
            Fields: [],
            GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
        } as unknown as EntityInfo;
        this.ContextCurrentUser = user;
        if (row) {
            Object.assign(this, row);
            this.IsSaved = true;
        }
    }

    public NewRecord(): boolean {
        this.IsSaved = false;
        return true;
    }

    public Get(fieldName: string): unknown {
        return this[fieldName];
    }

    public Set(fieldName: string, value: unknown): void {
        this[fieldName] = value;
    }

    public async InnerLoad(key: CompositeKey): Promise<boolean> {
        const idVal = key.KeyValuePairs[0]?.Value;
        const found = this.table.find((r) => typeof r['ID'] === 'string' && UUIDsEqual(String(r['ID']), String(idVal)));
        if (!found) {
            return false;
        }
        Object.assign(this, found);
        this.IsSaved = true;
        return true;
    }

    public async Save(): Promise<boolean> {
        if (!this['ID']) {
            this['ID'] = `${Math.random().toString(16).slice(2, 10)}-0000-4000-8000-000000000001`;
        }
        const snapshot: TableRow = {};
        for (const [k, v] of Object.entries(this)) {
            if (
                k === 'EntityInfo' ||
                k === 'IsSaved' ||
                k === 'LatestResult' ||
                k === 'ContextCurrentUser' ||
                k === 'table' ||
                k === 'entityName' ||
                typeof v === 'function'
            ) {
                continue;
            }
            snapshot[k] = v;
        }
        const idx = this.table.findIndex(
            (r) => typeof r['ID'] === 'string' && UUIDsEqual(String(r['ID']), String(this['ID'])),
        );
        if (idx >= 0) {
            this.table[idx] = { ...this.table[idx], ...snapshot };
        } else {
            this.table.push(snapshot);
        }
        this.IsSaved = true;
        return true;
    }
}

class LearningWorkflowTestProvider extends ProviderBase {
    public readonly Tables: Record<string, TableRow[]>;
    public readonly FailRunViewEntities = new Set<string>();
    public readonly CanCreateLearningByUserId = new Map<string, boolean>();
    public readonly CanCreateNotesByUserId = new Map<string, boolean>();
    public readonly PersistedAgentRuns: TableRow[] = [];
    public readonly PersistedAgentRunSteps: TableRow[] = [];

    private _currentUser: UserInfo;

    constructor(tables: Record<string, TableRow[]>, currentUser: UserInfo) {
        super();
        this.Tables = tables;
        this._currentUser = currentUser;
    }

    public override get Authorizations(): AuthorizationInfo[] {
        return [new AuthorizationInfo({ ID: WORKFLOW_AUTH_ID, Name: 'Run learning workflow', IsActive: true })];
    }

    public override get AuthorizationRoles(): AuthorizationRoleInfo[] {
        // Each caller can invoke the steps. The steps still enforce entity and graph permissions.
        return Object.values(ROLE_IDS).map(RoleID =>
            new AuthorizationRoleInfo({ AuthorizationID: WORKFLOW_AUTH_ID, RoleID, Type: 'Allow' }),
        );
    }

    public override get CurrentUser(): UserInfo {
        return this._currentUser;
    }
    public set CurrentUser(val: UserInfo) {
        this._currentUser = val;
    }

    public override EntityByName(entityName: string): EntityInfo | undefined {
        const lower = entityName.trim().toLowerCase();
        const isLearningEntity =
            lower === 'mj: ai agent learning cycles' ||
            lower === PROPOSAL_LEDGER_ENTITY.toLowerCase();
        const isNotesEntity = lower === 'mj: ai agent notes';
        return {
            Name: entityName,
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
            Fields: [],
            UserExemptFromRowLevelSecurity: () => true,
            GetUserPermisions: (u: UserInfo) => {
                if (u.Type?.trim().toLowerCase() === 'owner') {
                    return { CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true };
                }
                const canCreate = isLearningEntity
                    ? this.CanCreateLearningByUserId.get(u.ID) ?? true
                    : isNotesEntity
                      ? this.CanCreateNotesByUserId.get(u.ID) ?? true
                      : true;
                return { CanCreate: canCreate, CanRead: true, CanUpdate: canCreate, CanDelete: false };
            },
        } as unknown as EntityInfo;
    }

    public override async GetEntityObject<T>(entityName: string, contextUser?: UserInfo): Promise<T> {
        if (!this.Tables[entityName]) {
            this.Tables[entityName] = [];
        }
        const table =
            entityName === 'MJ: AI Agent Runs'
                ? this.PersistedAgentRuns
                : entityName === 'MJ: AI Agent Run Steps'
                  ? this.PersistedAgentRunSteps
                  : this.Tables[entityName];
        return new InMemoryLearningEntity(entityName, table, null, contextUser) as unknown as T;
    }

    public override async RunViews<T>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        return Promise.all(params.map((p) => this.RunView<T>(p, contextUser)));
    }

    public override async RunView<T>(params: RunViewParams, _contextUser?: UserInfo): Promise<RunViewResult<T>> {
        const entityName = params.EntityName ?? '';
        if (this.FailRunViewEntities.has(entityName)) {
            return {
                Success: false,
                Results: [],
                UserViewRunID: '',
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: `Simulated RunView failure for ${entityName}`,
            };
        }
        const rows =
            entityName === 'MJ: AI Agent Runs'
                ? [...(this.Tables[entityName] ?? []), ...this.PersistedAgentRuns]
                : this.Tables[entityName] ?? [];
        const filtered = this.applySimpleFilter(rows, params.ExtraFilter);
        const ordered = this.applySimpleOrderBy(filtered, params.OrderBy);
        const limited =
            typeof params.MaxRows === 'number' && params.MaxRows > 0
                ? ordered.slice(0, params.MaxRows)
                : ordered;
        const results =
            params.ResultType === 'entity_object'
                ? limited.map((r) => new InMemoryLearningEntity(entityName, rows, r, _contextUser))
                : limited.map((r) => ({ ...r }));
        return {
            Success: true,
            Results: results as unknown as T[],
            UserViewRunID: '',
            RowCount: results.length,
            TotalRowCount: filtered.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    }

    private applySimpleFilter(rows: TableRow[], filter?: string): TableRow[] {
        if (!filter || !filter.trim()) {
            return rows;
        }
        const clauses = filter.split(/\s+AND\s+/i);
        let current = [...rows];
        for (const rawClause of clauses) {
            const clean = rawClause.trim().replace(/^\[([A-Za-z0-9_]+)\]/, '$1');
            const eqStr = clean.match(/^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i);
            if (eqStr) {
                const col = eqStr[1];
                const val = eqStr[2];
                current = current.filter((r) => {
                    const actual = r[col];
                    if (actual == null) return false;
                    return IsValidUUID(val) && typeof actual === 'string' && IsValidUUID(actual)
                        ? UUIDsEqual(actual, val)
                        : String(actual).toLowerCase() === val.toLowerCase();
                });
                continue;
            }
            const inStr = clean.match(/^([A-Za-z0-9_]+)\s+IN\s*\((.+)\)$/i);
            if (inStr) {
                const col = inStr[1];
                const vals = Array.from(inStr[2].matchAll(/'([^']*)'/g)).map((m) => m[1]);
                current = current.filter((r) => {
                    const actual = r[col];
                    if (actual == null) return false;
                    return vals.some((v) =>
                        IsValidUUID(v) && typeof actual === 'string' && IsValidUUID(actual)
                            ? UUIDsEqual(actual, v)
                            : String(actual).toLowerCase() === v.toLowerCase(),
                    );
                });
            }
        }
        return current;
    }

    private applySimpleOrderBy(rows: TableRow[], orderBy?: string): TableRow[] {
        if (!orderBy || !orderBy.trim()) {
            return rows;
        }
        const m = orderBy.trim().match(/^\[?([A-Za-z0-9_]+)\]?\s*(ASC|DESC)?$/i);
        if (!m) {
            return rows;
        }
        const col = m[1];
        const desc = (m[2] ?? 'ASC').toUpperCase() === 'DESC';
        return [...rows].sort((a, b) => {
            const av = a[col] != null ? new Date(String(a[col])).getTime() || String(a[col]) : 0;
            const bv = b[col] != null ? new Date(String(b[col])).getTime() || String(b[col]) : 0;
            if (av === bv) return 0;
            const cmp = av < bv ? -1 : 1;
            return desc ? -cmp : cmp;
        });
    }
}

const CUSTOM_STEP_DRIVER = 'ICF: Custom Learning Step Action';
const CUSTOM_STEP_ACTION_ID = 'c2000000-0000-4000-8000-00000000a099';
let activeCustomStepHook: (() => void) | null = null;

@RegisterClass(BaseAction, CUSTOM_STEP_DRIVER, 1)
class CustomLearningStepAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        activeCustomStepHook?.();
        params.Params.push({ Name: 'CustomStageDone', Type: 'Output', Value: true });
        return { Success: true, ResultCode: 'SUCCESS', Message: 'Custom ICF learning pre-step completed.' };
    }
}
void CustomLearningStepAction;

function makeDreamingResult(overrides?: Partial<RunDreamingCycleResult>): RunDreamingCycleResult {
    const outcomes: DreamingCandidateOutcome[] = [
        {
            Title: SENTINEL_CANDIDATE_CLAIM,
            ProblemKey: 'icf.cheese.aging.humidity',
            Kept: true,
            TrustCeiling: {
                RequestedCeiling: 'Established',
                EffectiveCeiling: 'Established',
                Downgraded: false,
                BlockingTrustTier: null,
            },
            ProposalID: 'prop-dream-1',
            PromptRunIDs: ['pr-dream-1', 'pr-falsify-1'],
            FilterReason: SENTINEL_NOTE_EXCERPT,
        },
    ];
    return {
        Executed: true,
        LearningCycleID: LEARNING_CYCLE_ID,
        SamplesProcessed: 4,
        ProposalsGenerated: 3,
        ProposalsAwaitingApproval: overrides?.ProposalsAwaitingApproval ?? overrides?.ProposalsGenerated ?? 3,
        ProposalsFilteredOut: 1,
        TotalCostUSD: 0.042,
        MaxCostUSD: 1.0,
        StoppedAtCostCap: false,
        StoppedForUnknownCost: false,
        SampleScanLimitHit: false,
        MaxSampleScanRows: 200,
        CapsHit: [],
        PromptRunIDs: ['pr-dream-1', 'pr-falsify-1'],
        Outcomes: outcomes,
        ...overrides,
    };
}

function makeReviewBatchResult(overrides?: Partial<RunCanonProposalReviewBatchResult>): RunCanonProposalReviewBatchResult {
    return {
        ReviewedCount: 3,
        AutoPromotedCount: 1,
        FailedCount: 0,
        SkippedCount: 0,
        AttemptCapReachedCount: 0,
        PendingRemainingCount: 0,
        NonGraphScopeCount: 0,
        FailedReviewCount: 0,
        CapsApplied: {
            DefaultBatchSize: 20,
            MaxBatchSize: 100,
            EffectiveBatchSize: 20,
            MaxEvidenceLinks: 50,
            MaxDependents: 25,
            MaxReviewAttempts: 3,
            MaxAutonomyHistoryRows: 500,
            MaxExpiryPagesPerGraph: 10,
        },
        AutonomyHistoryTruncated: false,
        Items: [
            {
                ProposalID: 'prop-auto-1',
                GraphID: GRAPH_ICF_CANON_ID,
                Success: true,
                Decision: 'Approve',
                AutoPromoted: true,
                TargetStatus: 'Active',
                AttemptCount: 1,
                AttemptCapReached: false,
            },
            {
                ProposalID: 'prop-blind-2',
                GraphID: GRAPH_ICF_CANON_ID,
                Success: true,
                Decision: null,
                AutoPromoted: false,
                TargetStatus: null,
                AttemptCount: 1,
                AttemptCapReached: false,
                ErrorMessage: SENTINEL_BLIND_VERDICT,
            },
        ],
        SkippedItems: [],
        ExpiredProvisionalResults: [],
        ExpiryErrors: [],
        AutonomySuggestions: [
            {
                DecisionClass: SENTINEL_AUTONOMY_DATA,
                SampleCount: 25,
                AgreementRate: 0.96,
                SuggestedMode: 'AutoPromote',
            } as unknown as RunCanonProposalReviewBatchResult['AutonomySuggestions'][number],
        ],
        ...overrides,
    };
}

function makeExpiryBatchResult(overrides?: Partial<RunCanonProposalReviewBatchResult>): RunCanonProposalReviewBatchResult {
    return {
        ...makeReviewBatchResult({
            ReviewedCount: 0,
            AutoPromotedCount: 0,
            FailedCount: 0,
            Items: [],
            AutonomySuggestions: [],
        }),
        ExpiredProvisionalResults: [
            {
                GraphID: GRAPH_ICF_CANON_ID,
                CheckedCount: 2,
                ExpiredCount: 1,
                RaisedProposalIDs: ['prop-exp-1'],
                RaisedApprovalRequestIDs: ['req-exp-1'],
                SkippedAlreadyOpenCount: 0,
                HasMore: false,
                MaxRowsCap: 100,
            },
        ],
        ExpiryErrors: [],
        ...overrides,
    };
}

interface RealLearningFlowHarness {
    Meta: ParsedFlowMetadata;
    Provider: LearningWorkflowTestProvider;
    ActionEngine: ActionEngineServer;
    Claire: UserInfo;
    Marc: UserInfo;
    SystemUser: UserInfo;
    ExecutedStepActionNames: string[];
    CustomStepExecutedSpy: ReturnType<typeof vi.fn>;
    MemorySyncRunSpy: ReturnType<typeof vi.spyOn>;
    DreamingSpy: ReturnType<typeof vi.spyOn>;
    ReviewBatchSpy: ReturnType<typeof vi.spyOn>;
    ReplaySpy: ReturnType<typeof vi.spyOn>;
    ValidateReplaySpy: ReturnType<typeof vi.spyOn>;
    ResetSpy: ReturnType<typeof vi.spyOn>;
    ActionExecutionLogs: TableRow[];
    RunOrchestratorViaActionEngine: (
        user: UserInfo,
        params: Array<{ Name: string; Value: unknown }>,
        abortSignal?: AbortSignal,
    ) => Promise<ActionResult>;
    Restore: () => void;
}

function createRealLearningFlowHarness(options?: {
    SettingValue?: string | null;
    AppScopedSettingValue?: string | null;
    SeedDefaultWorkflow?: boolean;
    DefaultWorkflowStatus?: 'Active' | 'Disabled';
    IncludeCustomWorkflow?: boolean;
    IncludeInactiveWorkflow?: boolean;
    IncludeNoFinalizeWorkflow?: boolean;
    IncludeUnconditionalCustomWorkflow?: boolean;
    IncludePostFinalizeFailFlow?: boolean;
    IncludeLoopAgent?: boolean;
    SeedMemoryManager?: boolean;
    MemoryEnabledTargetAgents?: boolean;
    IncludeSecondMemoryAgent?: boolean;
    ExtraAgents?: MJAIAgentEntityExtended[];
    ResolveEffectiveProps?: (agent: MJAIAgentEntityExtended) => { InjectNotes?: boolean; InjectExamples?: boolean } | null;
    ExistingMemoryManagerRuns?: TableRow[];
    ExistingLearningCycles?: TableRow[];
    FailSettingRead?: boolean;
    ActiveGraphs?: MJGraphEntity[];
    DreamingResult?: RunDreamingCycleResult;
    ReviewBatchResult?: RunCanonProposalReviewBatchResult;
    ExpiryBatchResult?: RunCanonProposalReviewBatchResult;
    ReplayResult?: RunCanonProposalReplayVerificationResult;
    AllowedGraphUsers?: ReadonlySet<string>;
    ClaireCanCreateLearning?: boolean;
    MarcCanCreateLearning?: boolean;
    ClaireCanCreateNotes?: boolean;
    MarcCanCreateNotes?: boolean;
    SystemUserUnavailable?: boolean;
}): RealLearningFlowHarness {
    const meta = loadShippedWorkflowMetadata();
    const claire = makeUser({
        ID: USER_CLAIRE_ID,
        Name: 'Synthetic Steward A',
        Email: 'steward.a@icf-example.invalid',
        Type: 'User',
        RoleNames: ['Canon Steward'],
    });
    const marc = makeUser({
        ID: USER_MARC_ID,
        Name: 'Synthetic Member B',
        Email: 'member.b@icf-example.invalid',
        Type: 'User',
        RoleNames: ['Member'],
    });
    const systemUser = makeUser({
        ID: USER_SYSTEM_ID,
        Name: 'System',
        Email: 'system@icf-example.invalid',
        Type: 'Owner',
        RoleNames: ['Administrator'],
    });

    const customStepExecutedSpy = vi.fn();
    activeCustomStepHook = () => customStepExecutedSpy();

    const customActionEntity = {
        ID: CUSTOM_STEP_ACTION_ID,
        Name: CUSTOM_STEP_DRIVER,
        DriverClass: CUSTOM_STEP_DRIVER,
        Status: 'Active',
        Type: 'Custom',
        MaxExecutionTimeMS: 30000,
        Params: {
            Items: [
                {
                    ID: 'p-custom-1',
                    ActionID: CUSTOM_STEP_ACTION_ID,
                    Name: 'CustomStageDone',
                    Type: 'Output',
                    ValueType: 'Scalar',
                    IsArray: false,
                    IsRequired: false,
                    LogValue: true,
                    DefaultValue: null,
                    Description: 'Custom stage completed',
                },
            ],
        },
        ResultCodes: {
            Items: [{ ID: 'rc-custom-1', ActionID: CUSTOM_STEP_ACTION_ID, ResultCode: 'SUCCESS', IsSuccess: true }],
        },
    } as unknown as ActionEntityExtended;

    const dreamingAction = meta.ActionEntities.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage,
    )!;
    const reviewAction = meta.ActionEntities.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals,
    )!;
    const expiryAction = meta.ActionEntities.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry,
    )!;
    const finalizeAction = meta.ActionEntities.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle,
    )!;
    const orchestratorAction = meta.ActionEntities.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
    )!;

    const allActions: ActionEntityExtended[] = [...meta.ActionEntities, customActionEntity];
    const allAgents: MJAIAgentEntityExtended[] = [];
    const allSteps: Array<FlowCompilerStep & { AgentID: string; Description: string | null }> = [];
    const allPaths: FlowCompilerPath[] = [];

    if (options?.SeedDefaultWorkflow !== false) {
        const defaultAgent = {
            ...meta.AgentEntity,
            Status: options?.DefaultWorkflowStatus ?? 'Active',
        } as unknown as MJAIAgentEntityExtended;
        allAgents.push(defaultAgent);
        allSteps.push(...meta.Steps);
        allPaths.push(...meta.Paths);
    }

    if (options?.SeedMemoryManager !== false) {
        allAgents.push({
            ID: MEMORY_MANAGER_AGENT_ID,
            Name: 'Memory Manager',
            Description: 'Built-in Memory Manager agent',
            TypeID: FLOW_TYPE_ID,
            Status: 'Active',
            InjectNotes: false,
            InjectExamples: false,
        } as unknown as MJAIAgentEntityExtended);
    }

    const memoryEnabled = options?.MemoryEnabledTargetAgents !== false;
    allAgents.push({
        ID: TARGET_AGENT_ID,
        Name: TARGET_AGENT_NAME,
        Description: 'Fictional ICF target agent',
        TypeID: FLOW_TYPE_ID,
        Status: 'Active',
        InjectNotes: memoryEnabled,
        InjectExamples: false,
    } as unknown as MJAIAgentEntityExtended);

    if (options?.IncludeSecondMemoryAgent) {
        allAgents.push({
            ID: SECOND_AGENT_ID,
            Name: SECOND_AGENT_NAME,
            Description: 'Second fictional ICF memory-enabled agent',
            TypeID: FLOW_TYPE_ID,
            Status: 'Active',
            InjectNotes: false,
            InjectExamples: true,
        } as unknown as MJAIAgentEntityExtended);
    }

    if (options?.IncludeLoopAgent) {
        allAgents.push({
            ID: LOOP_AGENT_ID,
            Name: LOOP_AGENT_NAME,
            Description: 'Active Loop agent that must not satisfy Flow workflow resolution (M4)',
            TypeID: LOOP_TYPE_ID,
            Type: 'Loop',
            Status: 'Active',
            InjectNotes: false,
            InjectExamples: false,
        } as unknown as MJAIAgentEntityExtended);
    }

    if (options?.ExtraAgents) {
        allAgents.push(...options.ExtraAgents);
    }

    if (options?.IncludePostFinalizeFailFlow) {
        allAgents.push({
            ID: POST_FINALIZE_FAIL_FLOW_ID,
            Name: POST_FINALIZE_FAIL_FLOW_NAME,
            Description: 'Custom Flow running a required custom action after Finalize (M5)',
            TypeID: FLOW_TYPE_ID,
            Type: 'Flow',
            Status: 'Active',
            InvocationMode: 'Sub-Agent',
        } as unknown as MJAIAgentEntityExtended);
        allSteps.push(
            {
                ID: POST_FINALIZE_STEP1_ID,
                AgentID: POST_FINALIZE_FAIL_FLOW_ID,
                Name: 'Finalize First',
                Description: 'Runs Finalize',
                StepType: 'Action',
                StartingStep: true,
                Status: 'Active',
                ActionID: finalizeAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({ TriggerSource: 'payload.TriggerSource' }),
                ActionOutputMapping: JSON.stringify({ CycleFinalized: 'CycleFinalized' }),
                PositionX: 100,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
            {
                ID: POST_FINALIZE_STEP2_ID,
                AgentID: POST_FINALIZE_FAIL_FLOW_ID,
                Name: 'Required Post Finalize Step',
                Description: 'Non-Step-5 custom action executed after Finalize',
                StepType: 'Action',
                StartingStep: false,
                Status: 'Active',
                ActionID: customActionEntity.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({}),
                ActionOutputMapping: JSON.stringify({ CustomStageDone: 'CustomStageDone' }),
                PositionX: 380,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
        );
        allPaths.push({
            ID: POST_FINALIZE_PATH_ID,
            OriginStepID: POST_FINALIZE_STEP1_ID,
            DestinationStepID: POST_FINALIZE_STEP2_ID,
            Condition: 'payload.CycleFinalized === true',
            Priority: 100,
        });
    }

    if (options?.IncludeCustomWorkflow) {
        allAgents.push({
            ...meta.AgentEntity,
            ID: CUSTOM_FLOW_ID,
            Name: CUSTOM_FLOW_NAME,
            Status: 'Active',
        } as unknown as MJAIAgentEntityExtended);
        allSteps.push(
            {
                ID: CUSTOM_STEP1_ID,
                AgentID: CUSTOM_FLOW_ID,
                Name: 'Custom Pre-Check',
                Description: 'Custom ICF step',
                StepType: 'Action',
                StartingStep: true,
                Status: 'Active',
                ActionID: CUSTOM_STEP_ACTION_ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: null,
                ActionOutputMapping: JSON.stringify({ CustomStageDone: 'CustomStageDone' }),
                PositionX: 80,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
            {
                ID: CUSTOM_STEP2_ID,
                AgentID: CUSTOM_FLOW_ID,
                Name: 'Finalize Custom Cycle',
                Description: 'Finalize custom workflow',
                StepType: 'Action',
                StartingStep: false,
                Status: 'Active',
                ActionID: finalizeAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({
                    TriggerSource: 'payload.TriggerSource',
                    DryRun: 'payload.DryRun',
                }),
                ActionOutputMapping: JSON.stringify({
                    CycleFinalized: 'CycleFinalized',
                    NeedsStewardReview: 'NeedsStewardReview',
                    CycleSummary: 'CycleSummary',
                }),
                PositionX: 360,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
        );
        allPaths.push({
            ID: CUSTOM_PATH_ID,
            OriginStepID: CUSTOM_STEP1_ID,
            DestinationStepID: CUSTOM_STEP2_ID,
            Condition: 'payload.CustomStageDone === true',
            Priority: 100,
        });
    }

    if (options?.IncludeInactiveWorkflow) {
        allAgents.push({
            ...meta.AgentEntity,
            ID: INACTIVE_FLOW_ID,
            Name: INACTIVE_FLOW_NAME,
            Status: 'Disabled',
        } as unknown as MJAIAgentEntityExtended);
    }

    if (options?.IncludeNoFinalizeWorkflow) {
        allAgents.push({
            ...meta.AgentEntity,
            ID: NO_FINALIZE_FLOW_ID,
            Name: NO_FINALIZE_FLOW_NAME,
            Status: 'Active',
        } as unknown as MJAIAgentEntityExtended);
        allSteps.push({
            ID: NO_FINALIZE_STEP_ID,
            AgentID: NO_FINALIZE_FLOW_ID,
            Name: 'Only Dreaming Without Finalize',
            Description: 'Missing Step 4 Finalize',
            StepType: 'Action',
            StartingStep: true,
            Status: 'Active',
            ActionID: dreamingAction.ID,
            SubAgentID: null,
            PromptID: null,
            LoopBodyType: null,
            Configuration: null,
            ActionInputMapping: JSON.stringify({
                RunDreaming: 'payload.RunDreaming',
                AgentID: 'payload.AgentID',
            }),
            ActionOutputMapping: JSON.stringify({ DreamingCompleted: 'DreamingCompleted' }),
            PositionX: 80,
            PositionY: 100,
            Width: 220,
            Height: 80,
        });
    }

    if (options?.IncludeUnconditionalCustomWorkflow) {
        // Deliberately omits DryRun on Steps 2/3, omits RunProvisionalExpiry on Step 3, and wires
        // unconditional edges past Step 1 so tests can prove M3 & H2 server-side enforcement!
        allAgents.push({
            ...meta.AgentEntity,
            ID: UNCONDITIONAL_CUSTOM_FLOW_ID,
            Name: UNCONDITIONAL_CUSTOM_FLOW_NAME,
            Status: 'Active',
        } as unknown as MJAIAgentEntityExtended);
        allSteps.push(
            {
                ID: UNCONDITIONAL_STEP1_ID,
                AgentID: UNCONDITIONAL_CUSTOM_FLOW_ID,
                Name: 'Unconditional Step 1 Dream',
                Description: 'Dreaming step with unconditional edge out',
                StepType: 'Action',
                StartingStep: true,
                Status: 'Active',
                ActionID: dreamingAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({
                    RunDreaming: 'payload.RunDreaming',
                    AgentID: 'payload.AgentID',
                    DryRun: 'payload.DryRun',
                }),
                ActionOutputMapping: JSON.stringify({ DreamingCompleted: 'DreamingCompleted' }),
                PositionX: 80,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
            {
                ID: UNCONDITIONAL_STEP2_ID,
                AgentID: UNCONDITIONAL_CUSTOM_FLOW_ID,
                Name: 'Unconditional Step 2 Review',
                Description: 'Omits DryRun mapping intentionally',
                StepType: 'Action',
                StartingStep: false,
                Status: 'Active',
                ActionID: reviewAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({
                    RunAIReview: 'payload.RunAIReview',
                    RunCounterfactualReplay: 'payload.RunCounterfactualReplay',
                    ProposalID: 'payload.ProposalID',
                    GraphName: 'payload.GraphName',
                }),
                ActionOutputMapping: JSON.stringify({ ReviewCompleted: 'ReviewCompleted' }),
                PositionX: 360,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
            {
                ID: UNCONDITIONAL_STEP3_ID,
                AgentID: UNCONDITIONAL_CUSTOM_FLOW_ID,
                Name: 'Unconditional Step 3 Expiry',
                Description: 'Omits DryRun AND RunProvisionalExpiry mappings intentionally',
                StepType: 'Action',
                StartingStep: false,
                Status: 'Active',
                ActionID: expiryAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({
                    GraphName: 'payload.GraphName',
                }),
                ActionOutputMapping: JSON.stringify({ ExpiryCompleted: 'ExpiryCompleted' }),
                PositionX: 640,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
            {
                ID: UNCONDITIONAL_STEP4_ID,
                AgentID: UNCONDITIONAL_CUSTOM_FLOW_ID,
                Name: 'Unconditional Step 4 Finalize',
                Description: 'Finalizes unconditionally',
                StepType: 'Action',
                StartingStep: false,
                Status: 'Active',
                ActionID: finalizeAction.ID,
                SubAgentID: null,
                PromptID: null,
                LoopBodyType: null,
                Configuration: null,
                ActionInputMapping: JSON.stringify({ TriggerSource: 'payload.TriggerSource' }),
                ActionOutputMapping: JSON.stringify({ CycleFinalized: 'CycleFinalized' }),
                PositionX: 920,
                PositionY: 100,
                Width: 220,
                Height: 80,
            },
        );
        allPaths.push(
            {
                ID: 'b2000000-0000-4000-8000-00000000f020',
                OriginStepID: UNCONDITIONAL_STEP1_ID,
                DestinationStepID: UNCONDITIONAL_STEP2_ID,
                Condition: null,
                Priority: 100,
            },
            {
                ID: 'b2000000-0000-4000-8000-00000000f021',
                OriginStepID: UNCONDITIONAL_STEP2_ID,
                DestinationStepID: UNCONDITIONAL_STEP3_ID,
                Condition: null,
                Priority: 100,
            },
            {
                ID: 'b2000000-0000-4000-8000-00000000f022',
                OriginStepID: UNCONDITIONAL_STEP3_ID,
                DestinationStepID: UNCONDITIONAL_STEP4_ID,
                Condition: null,
                Priority: 100,
            },
        );
    }

    const appSettingsRows: TableRow[] = [];
    if (options?.SettingValue !== undefined && options.SettingValue !== null) {
        appSettingsRows.push({
            ID: meta.SettingRecord.primaryKey.ID,
            ApplicationID: null,
            Name: AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME,
            Value: options.SettingValue,
        });
    }
    if (options?.AppScopedSettingValue !== undefined && options.AppScopedSettingValue !== null) {
        appSettingsRows.push({
            ID: '512E5F04-4357-4D6E-8631-CAD240219999',
            ApplicationID: APP_KNOWLEDGE_HUB_ID,
            Name: AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME,
            Value: options.AppScopedSettingValue,
        });
    }

    const tables: Record<string, TableRow[]> = {
        'MJ: Actions': allActions.map(({ ID, Name, Type, DriverClass }) => ({ ID, Name, Type, DriverClass })),
        'MJ: Action Authorizations': allActions.map(({ ID }) => ({ ActionID: ID, AuthorizationID: WORKFLOW_AUTH_ID })),
        'MJ: Action Execution Logs': [],
        'MJ: Application Settings': appSettingsRows,
        'MJ: AI Agent Runs': [...(options?.ExistingMemoryManagerRuns ?? [])],
        'MJ: AI Agent Learning Cycles': [...(options?.ExistingLearningCycles ?? [])],
        'MJ: AI Agents': allAgents.map((a) => ({
            ID: a.ID,
            Name: a.Name,
            TypeID: a.TypeID,
            Status: a.Status,
            Description: a.Description,
            InjectNotes: a.InjectNotes,
            InjectExamples: a.InjectExamples,
        })),
    };

    const prevProvider = Metadata.Provider;
    const provider = new LearningWorkflowTestProvider(tables, claire);
    provider.CanCreateLearningByUserId.set(USER_CLAIRE_ID, options?.ClaireCanCreateLearning ?? true);
    provider.CanCreateLearningByUserId.set(USER_MARC_ID, options?.MarcCanCreateLearning ?? false);
    provider.CanCreateNotesByUserId.set(USER_CLAIRE_ID, options?.ClaireCanCreateNotes ?? true);
    provider.CanCreateNotesByUserId.set(USER_MARC_ID, options?.MarcCanCreateNotes ?? true);
    if (options?.FailSettingRead) {
        provider.FailRunViewEntities.add('MJ: Application Settings');
    }
    Metadata.Provider = provider;
    const systemUserSpy = vi
        .spyOn(WellKnownUserSource.Instance, 'GetSystemUser')
        .mockResolvedValue(options?.SystemUserUnavailable ? null : systemUser);
    AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());

    const settingEngineSpy = vi
        .spyOn(ApplicationSettingEngine, 'GetProviderInstance')
        .mockReturnValue(
            options?.FailSettingRead
                ? ({
                      Loaded: false,
                      Config: async () => {
                          throw new Error('Simulated ApplicationSettingEngine failure');
                      },
                      GetSetting: () => undefined,
                  } as unknown as ApplicationSettingEngine)
                : ({
                      Loaded: true,
                      Config: async () => undefined,
                      GetSetting: (name: string, appId?: string) => {
                          if (appId) {
                              const appHit = tables['MJ: Application Settings'].find(
                                  (r) =>
                                      String(r.Name).toLowerCase() === name.trim().toLowerCase() &&
                                      typeof r.ApplicationID === 'string' &&
                                      UUIDsEqual(r.ApplicationID, appId),
                              );
                              if (appHit) {
                                  return typeof appHit.Value === 'string' ? appHit.Value : undefined;
                              }
                          }
                          const globalHit = tables['MJ: Application Settings'].find(
                              (r) =>
                                  String(r.Name).toLowerCase() === name.trim().toLowerCase() &&
                                  r.ApplicationID == null,
                          );
                          return typeof globalHit?.Value === 'string' ? globalHit.Value : undefined;
                      },
                  } as unknown as ApplicationSettingEngine),
        );

    const defaultCanonGraph = {
        ID: GRAPH_ICF_CANON_ID,
        Name: GRAPH_ICF_CANON_NAME,
        Status: 'Active',
        GraphTypeID: GRAPH_TYPE_CANON_ID,
    } as unknown as MJGraphEntity;
    const graphsList = options?.ActiveGraphs ?? [defaultCanonGraph];
    const allowedUsers = options?.AllowedGraphUsers ?? new Set([USER_CLAIRE_ID, USER_SYSTEM_ID]);
    const canonGraphConfigSpy = vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
    const graphTypesGetterSpy = vi.spyOn(GraphEngine.Instance, 'GraphTypes', 'get').mockReturnValue([
        { ID: GRAPH_TYPE_CANON_ID, Name: 'Canon', IsCanon: true },
        { ID: GRAPH_TYPE_KNOWLEDGE_ID, Name: 'Knowledge', IsCanon: false },
    ] as unknown as typeof GraphEngine.Instance.GraphTypes);
    const graphsGetterSpy = vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue(graphsList);
    const canUseGraphSpy = vi
        .spyOn(GraphEngine.Instance, 'CanUserUseGraph')
        .mockImplementation(async (user) => allowedUsers.has(user.ID));
    const getGraphForUserSpy = vi
        .spyOn(GraphEngine.Instance, 'GetGraphForUser')
        .mockImplementation(async (nameOrId, user) => {
            if (!allowedUsers.has(user.ID)) {
                return null;
            }
            const trimmed = nameOrId.trim().toLowerCase();
            return (
                graphsList.find(
                    (g) =>
                        g.Status === 'Active' &&
                        (g.Name.toLowerCase() === trimmed || UUIDsEqual(g.ID, nameOrId)),
                ) ?? null
            );
        });

    const memorySyncRunSpy = vi
        .spyOn(
            AgentLearningSyncMemoryAction.prototype as unknown as {
                RunMemoryManagerAgent: (
                    memoryAgent: MJAIAgentEntityExtended,
                    contextUser: UserInfo,
                    prov: IMetadataProvider,
                    abortSignal?: AbortSignal,
                ) => Promise<{ Success: boolean; AgentRunID: string | null; ErrorMessage?: string }>;
            },
            'RunMemoryManagerAgent',
        )
        .mockResolvedValue({ Success: true, AgentRunID: MEMORY_RUN_ID });

    const dreamingSpy = vi
        .spyOn(CanonDreamingCycleService.prototype, 'RunCycle')
        .mockResolvedValue(options?.DreamingResult ?? makeDreamingResult());
    const reviewBatchSpy = vi
        .spyOn(AIAgentsModule, 'RunCanonProposalReviewBatch')
        .mockImplementation(async (batchParams) => {
            if (batchParams.RunProvisionalExpiry && !batchParams.RunAIReview) {
                return options?.ExpiryBatchResult ?? makeExpiryBatchResult();
            }
            return options?.ReviewBatchResult ?? makeReviewBatchResult();
        });
    const replaySpy = vi
        .spyOn(AIAgentsModule, 'RunCanonProposalReplayVerification')
        .mockResolvedValue(
            options?.ReplayResult ?? {
                ProposalID: PROPOSAL_REPLAY_ID,
                Skipped: false,
                VerificationResult: {
                    ReplayTrialsCount: 6,
                    ReplayWinDelta: 0.33,
                    Verified: true,
                },
            } as unknown as RunCanonProposalReplayVerificationResult,
        );
    const validateReplaySpy = vi
        .spyOn(AIAgentsModule, 'ValidateProposalEligibleForReplay')
        .mockResolvedValue({ GraphID: GRAPH_ICF_CANON_ID, GraphName: GRAPH_ICF_CANON_NAME });
    const resetSpy = vi
        .spyOn(AIAgentsModule, 'ResetFailedCanonProposalReview')
        .mockResolvedValue({ ProposalID: PROPOSAL_RESET_ID, Reset: true } as never);

    const fakeAIEngine = {
        Loaded: true,
        Config: async () => undefined,
        SetProvider: () => undefined,
        Agents: allAgents,
        AgentRelationships: [],
        AgentCategories: [],
        // A user may run only agents they own or are granted; these runs go through the real
        // AgentRunner as ordinary users, so every agent here carries an Everyone run grant, as the
        // shipped catalog agents do.
        get AgentPermissions() {
            return allAgents.map((a) => ({
                ID: `grant-${a.ID}`, AgentID: a.ID, Type: 'Everyone', UserID: null, RoleID: null,
                CanView: true, CanRun: true, CanEdit: false, CanDelete: false, CanInstantiate: false,
            }));
        },
        AgentTypes: [
            {
                ID: FLOW_TYPE_ID,
                Name: 'Flow',
                DriverClass: 'FlowAgentType',
                SystemPromptID: null,
                AgentPromptPlaceholder: null,
                PromptParamsSchema: null,
                DefaultStorageAccountID: null,
            },
            {
                ID: LOOP_TYPE_ID,
                Name: 'Loop',
                DriverClass: 'LoopAgentType',
                SystemPromptID: null,
                AgentPromptPlaceholder: null,
                PromptParamsSchema: null,
                DefaultStorageAccountID: null,
            },
        ],
        Prompts: [],
        AgentPrompts: [],
        AgentActions: [],
        Configurations: [{ ID: 'cfg-icf-1', Name: 'ICF Production AI' }],
        ScopedPromptParts: [],
        ScopedPromptConfigs: [],
        ResolveAgentStorageAccountID: () => null,
        ResolveEffectiveAgentProperties: options?.ResolveEffectiveProps ?? (() => null),
        GetAgentInheritanceChain: () => [],
        GetEffectiveAgentActions: () => [],
        GetSubAgents: () => [],
        GetAutoActivatableSkillsForAgent: () => [],
        GetSkillsForAgent: () => [],
        GetClientToolsForAgent: () => [],
        GetAgentConfigurationPresets: () => [],
        GetAgentBaseCatalog: () => undefined,
        SetAgentBaseCatalog: () => undefined,
        GetAgentSteps: (agentId: string, status?: string) =>
            allSteps.filter((s) => UUIDsEqual(s.AgentID, agentId) && (!status || s.Status === status)),
        GetAgentStepByID: (id: string) => allSteps.find((s) => UUIDsEqual(s.ID, id)) ?? null,
        GetPathsFromStep: (id: string) => allPaths.filter((p) => UUIDsEqual(p.OriginStepID, id)),
    };
    const aiEngineSpy = vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(fakeAIEngine as unknown as AIEngine);
    const globalStore = MJGlobal.Instance.GetGlobalObjectStore();
    const prevAIEngineBase = globalStore ? globalStore['___SINGLETON__AIEngineBase'] : undefined;
    if (globalStore) {
        globalStore['___SINGLETON__AIEngineBase'] = fakeAIEngine;
    }

    const allActionParams = allActions.flatMap((a) => a.Params?.Items ?? []);
    const allActionResultCodes = allActions.flatMap((a) => a.ResultCodes?.Items ?? []);
    const fakeActionEngineBase = {
        Loaded: true,
        Config: async () => undefined,
        ContextUser: systemUser,
        Actions: allActions,
        ActionCategories: [],
        ActionParams: allActionParams,
        ActionFilters: [],
        ActionResultCodes: allActionResultCodes,
        GetParamsByActionID: (actionId: string) =>
            allActionParams.filter((p) => UUIDsEqual(p.ActionID, actionId)),
    };
    const actionEngineBaseSpy = vi
        .spyOn(ActionEngineBase, 'Instance', 'get')
        .mockReturnValue(fakeActionEngineBase as unknown as ActionEngineBase);

    const realActionEngine = new ActionEngineServer();
    realActionEngine.ContextUser = systemUser;
    const executedStepActionNames: string[] = [];
    const origRunAction = ActionEngineServer.prototype.RunAction.bind(realActionEngine);
    vi.spyOn(realActionEngine, 'RunAction').mockImplementation(
        async (runParams: RunActionParams): Promise<ActionResult> => {
            const actionEntity =
                allActions.find(
                    (a) =>
                        UUIDsEqual(a.ID, runParams.Action.ID) ||
                        a.Name.toLowerCase() === runParams.Action.Name.toLowerCase(),
                ) ?? runParams.Action;
            executedStepActionNames.push(actionEntity.Name);
            return origRunAction({
                ...runParams,
                Action: actionEntity,
                Provider: runParams.Provider ?? provider,
            });
        },
    );
    const actionEngineServerSpy = vi
        .spyOn(ActionEngineServer, 'Instance', 'get')
        .mockReturnValue(realActionEngine);

    const runOrchestratorViaActionEngine = async (
        user: UserInfo,
        inputParams: Array<{ Name: string; Value: unknown }>,
        abortSignal?: AbortSignal,
    ): Promise<ActionResult> => {
        return realActionEngine.RunAction({
            Action: orchestratorAction,
            ContextUser: user,
            Provider: provider,
            Filters: [],
            AbortSignal: abortSignal,
            Params: inputParams.map((p) => ({ Name: p.Name, Type: 'Input', Value: p.Value })),
        });
    };

    return {
        Meta: meta,
        Provider: provider,
        ActionEngine: realActionEngine,
        Claire: claire,
        Marc: marc,
        SystemUser: systemUser,
        ExecutedStepActionNames: executedStepActionNames,
        CustomStepExecutedSpy: customStepExecutedSpy,
        MemorySyncRunSpy: memorySyncRunSpy,
        DreamingSpy: dreamingSpy,
        ReviewBatchSpy: reviewBatchSpy,
        ReplaySpy: replaySpy,
        ValidateReplaySpy: validateReplaySpy,
        ResetSpy: resetSpy,
        ActionExecutionLogs: tables['MJ: Action Execution Logs'],
        RunOrchestratorViaActionEngine: runOrchestratorViaActionEngine,
        Restore: () => {
            activeCustomStepHook = null;
            systemUserSpy.mockRestore();
            settingEngineSpy.mockRestore();
            canonGraphConfigSpy.mockRestore();
            graphTypesGetterSpy.mockRestore();
            graphsGetterSpy.mockRestore();
            canUseGraphSpy.mockRestore();
            getGraphForUserSpy.mockRestore();
            memorySyncRunSpy.mockRestore();
            dreamingSpy.mockRestore();
            reviewBatchSpy.mockRestore();
            replaySpy.mockRestore();
            validateReplaySpy.mockRestore();
            resetSpy.mockRestore();
            aiEngineSpy.mockRestore();
            actionEngineBaseSpy.mockRestore();
            actionEngineServerSpy.mockRestore();
            if (globalStore) {
                if (prevAIEngineBase === undefined) {
                    delete globalStore['___SINGLETON__AIEngineBase'];
                } else {
                    globalStore['___SINGLETON__AIEngineBase'] = prevAIEngineBase;
                }
            }
            Metadata.Provider = prevProvider;
        },
    };
}

class TestableRunAgentLearningCycleAction extends RunAgentLearningCycleAction {
    public async RunForTest(params: RunActionParams): Promise<RunAgentLearningCycleActionResult> {
        return this.InternalRunAction(params);
    }
}

class TestableRunDreamingStageAction extends AgentLearningRunDreamingStageAction {
    public async RunForTest(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

class TestableFinalizeCycleAction extends AgentLearningFinalizeCycleAction {
    public async RunForTest(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

describe('C2: Agent Learning Canon Cycle Flow Workflow', () => {
    let harness: RealLearningFlowHarness | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        harness?.Restore();
        harness = null;
        vi.restoreAllMocks();
    });

    it('1. validates 6-step shipped metadata JSONs, globally unique UUIDs, LogValue:false redaction, Active scheduled job, and CompileFlowToTaskGraph', () => {
        const meta = loadShippedWorkflowMetadata();

        // Every single primaryKey UUID across all 4 C2 metadata files must be valid and unique
        expect(meta.AllUUIDs.length).toBeGreaterThan(200);
        const lowerSet = new Set<string>();
        for (const id of meta.AllUUIDs) {
            expect(IsValidUUID(id), `Invalid UUID: ${id}`).toBe(true);
            const key = id.toLowerCase();
            expect(lowerSet.has(key), `Duplicate UUID across C2 metadata: ${id}`).toBe(false);
            lowerSet.add(key);
        }

        // Setting metadata
        expect(meta.SettingRecord.fields['ApplicationID']).toBeNull();
        expect(meta.SettingRecord.fields['Name']).toBe(AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME);
        expect(meta.SettingRecord.fields['Value']).toBe(
            `@lookup:MJ: AI Agents.Name=${DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME}`,
        );

        // Workflow agent metadata: 6 steps (Step 0 Memory -> Step 1 Dream -> Step 2 Review -> Step 3 Expiry -> Step 4 Finalize -> Step 5 Notify)
        expect(meta.AgentEntity.Name).toBe(DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME);
        expect(meta.AgentEntity.Status).toBe('Active');
        expect(meta.AgentEntity.InvocationMode).toBe('Sub-Agent');
        expect(meta.Steps).toHaveLength(6);
        expect(meta.Steps.filter((s) => s.StartingStep)).toHaveLength(1);
        expect(meta.Steps.find((s) => s.StartingStep)?.Name).toBe('Sync and Consolidate Memory');
        expect(meta.Steps.every((s) => !s.Name.includes('&'))).toBe(true);

        // Compile Flow graph to TaskGraphSpec and validate zero structural errors
        const compiled = CompileFlowToTaskGraph(meta.Steps, meta.Paths, {
            WorkflowName: meta.AgentEntity.Name,
            ResolveActionName: (id: string) =>
                meta.ActionEntities.find((a) => UUIDsEqual(a.ID, id))?.Name ?? null,
            ResolveAgentName: () => null,
            ResolvePromptName: () => null,
        });
        expect(compiled.Errors).toEqual([]);
        const validation = ValidateTaskGraphSpec(compiled.Spec);
        expect(validation.Valid).toBe(true);
        expect(validation.Errors).toEqual([]);

        // Actions metadata: all 7 registered actions, explicit timeouts, LogValue:false on object params
        expect(meta.ActionEntities).toHaveLength(7);
        const byName = new Map(meta.ActionEntities.map((a) => [a.Name, a]));
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory)?.MaxExecutionTimeMS).toBeNull();
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage)?.MaxExecutionTimeMS).toBeNull();
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals)?.MaxExecutionTimeMS).toBeNull();
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry)?.MaxExecutionTimeMS).toBeNull();
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle)?.MaxExecutionTimeMS).toBe(30000);
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue)?.MaxExecutionTimeMS).toBeNull();
        expect(byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle)?.MaxExecutionTimeMS).toBeNull();

        for (const action of meta.ActionEntities) {
            for (const p of action.Params?.Items ?? []) {
                if (p.ValueType === 'Simple Object') {
                    expect(p.LogValue, `Simple Object param '${action.Name}.${p.Name}' must have LogValue: false`).toBe(false);
                }
            }
        }

        // Scheduled job metadata: Smart ON (Active) with $0 no-op guards, targets Run Agent Learning Cycle
        expect(meta.JobRecord.fields['Status']).toBe('Active');
        expect(meta.JobRecord.fields['JobTypeID']).toBe(
            '@lookup:MJ: Scheduled Job Types.DriverClass=ActionScheduledJobDriver',
        );
        const jobConfig = meta.JobRecord.fields['Configuration'] as {
            ActionID: string;
            Params: Array<{ ActionParamID: string; Value: string }>;
        };
        expect(jobConfig.ActionID).toBe(`@lookup:MJ: Actions.Name=${AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle}`);
        const orchestratorParamNames = new Set(
            (byName.get(AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle)?.Params?.Items ?? []).map(
                (p) => p.Name,
            ),
        );
        const jobParamMap = new Map<string, string>();
        for (const jp of jobConfig.Params) {
            const match = jp.ActionParamID.match(/Name=([^&]+)&Action=Run Agent Learning Cycle$/);
            expect(match).not.toBeNull();
            expect(orchestratorParamNames.has(match![1])).toBe(true);
            jobParamMap.set(match![1], jp.Value);
        }
        expect(jobParamMap.get('RunMemoryConsolidation')).toBe('true');
        expect(jobParamMap.get('RunDreaming')).toBe('true');
        expect(jobParamMap.get('RunAIReview')).toBe('true');
        expect(jobParamMap.get('RunProvisionalExpiry')).toBe('true');
        expect(jobParamMap.get('DryRun')).toBe('false');
    });

    it('2. resolves AgentLearning.CycleWorkflow by UUID, Name, App override, canonical fallback, explicit disable, and fails loudly on misconfiguration', async () => {
        harness = createRealLearningFlowHarness({
            SettingValue: CUSTOM_FLOW_ID,
            IncludeCustomWorkflow: true,
            IncludeInactiveWorkflow: true,
        });

        // 2a. UUID override
        const byUuid = await ResolveAgentLearningCycleWorkflow(harness.Provider, harness.Claire);
        expect(byUuid.Found).toBe(true);
        expect(byUuid.Source).toBe('application-setting-id');
        expect(UUIDsEqual(byUuid.Agent?.ID, CUSTOM_FLOW_ID)).toBe(true);

        const customRun = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'TriggerSource', Type: 'Input', Value: 'OnDemand' }],
        });
        expect(customRun.Success).toBe(true);
        expect(customRun.WorkflowResult?.ExecutedViaWorkflow).toBe(true);
        expect(UUIDsEqual(customRun.WorkflowResult?.WorkflowAgentID, CUSTOM_FLOW_ID)).toBe(true);
        expect(harness.CustomStepExecutedSpy).toHaveBeenCalledTimes(1);
        harness.Restore();

        // 2b. App-scoped override by Name
        harness = createRealLearningFlowHarness({
            SettingValue: DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
            AppScopedSettingValue: CUSTOM_FLOW_NAME,
            IncludeCustomWorkflow: true,
        });
        const byAppName = await ResolveAgentLearningCycleWorkflow(harness.Provider, harness.Claire, {
            ApplicationID: APP_KNOWLEDGE_HUB_ID,
        });
        expect(byAppName.Found).toBe(true);
        expect(byAppName.Source).toBe('application-setting-name');
        expect(byAppName.Agent?.Name).toBe(CUSTOM_FLOW_NAME);
        harness.Restore();

        // 2c. Missing setting falls back to canonical name
        harness = createRealLearningFlowHarness({ SettingValue: null });
        const canonical = await ResolveAgentLearningCycleWorkflow(harness.Provider, harness.Claire);
        expect(canonical.Found).toBe(true);
        expect(canonical.Source).toBe('canonical-name-fallback');
        expect(canonical.Agent?.Name).toBe(DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME);
        harness.Restore();

        // 2d. Explicit disable opts out cleanly
        harness = createRealLearningFlowHarness({ SettingValue: 'disabled' });
        const disabledRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [],
        });
        expect(disabledRes.Success).toBe(true);
        expect(disabledRes.ResultCode).toBe('DISABLED');
        expect(disabledRes.WorkflowResult?.DisabledBySetting).toBe(true);
        expect(harness.ExecutedStepActionNames).toEqual([]);
        harness.Restore();

        // 2e. Misconfigured setting (inactive workflow) fails loudly — NEVER falls back!
        harness = createRealLearningFlowHarness({
            SettingValue: INACTIVE_FLOW_NAME,
            IncludeInactiveWorkflow: true,
        });
        const inactiveRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [],
        });
        expect(inactiveRes.Success).toBe(false);
        expect(inactiveRes.ResultCode).toBe('WORKFLOW_MISCONFIGURED');
        expect(inactiveRes.WorkflowResult?.IsMisconfigured).toBe(true);
        expect(harness.ExecutedStepActionNames).toEqual([]);
        harness.Restore();

        // 2f. Setting read failure fails loudly — NEVER falls back!
        harness = createRealLearningFlowHarness({ FailSettingRead: true });
        const readFailRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [],
        });
        expect(readFailRes.Success).toBe(false);
        expect(readFailRes.ResultCode).toBe('WORKFLOW_MISCONFIGURED');
        expect(readFailRes.WorkflowResult?.ErrorCode).toBe('SETTING_READ_FAILED');
    });

    it('3. executes full 6-step happy path via REAL ActionEngineServer + REAL AgentRunner + REAL FlowAgentType (incl. L1 Notified:false telemetry default)', async () => {
        harness = createRealLearningFlowHarness({
            SettingValue: DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
        });

        const res = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'AgentName', Type: 'Input', Value: TARGET_AGENT_NAME },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
            ],
        });

        expect(res.Success).toBe(true);
        expect(res.ResultCode).toBe('SUCCESS');
        expect(res.WorkflowResult?.ExecutedViaWorkflow).toBe(true);
        expect(res.WorkflowResult?.WorkflowAgentName).toBe(DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME);
        expect(harness.ExecutedStepActionNames).toEqual([
            AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory,
            AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage,
            AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals,
            AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry,
            AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle,
            AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue,
        ]);

        const summary = res.WorkflowResult?.FinalOutcome?.Summary;
        expect(summary?.MemoryExecuted).toBe(true);
        expect(summary?.MemorySkipped).toBe(false);
        expect(summary?.MemoryManagerRunID).toBe(MEMORY_RUN_ID);
        expect(summary?.DreamingExecuted).toBe(true);
        expect(summary?.LearningCycleID).toBe(LEARNING_CYCLE_ID);
        expect(summary?.ProposalsGenerated).toBe(3);
        expect(summary?.ReviewedCount).toBe(3);
        expect(summary?.AutoPromotedCount).toBe(1);
        expect(summary?.AutoPromotionErrorCount).toBe(0);
        expect(summary?.PendingHumanReviewCount).toBe(2);
        expect(summary?.AttemptCapBacklogCount).toBe(0);
        expect(summary?.ExpiredProvisionalRaisedCount).toBe(1);
        expect(summary?.NeedsStewardReview).toBe(true);
        expect(summary?.StewardReasons).toEqual([
            'NewProposalsGenerated',
            'PendingHumanReview',
            'ExpiredProvisional',
        ]);
        // L1: Default telemetry-only Step 5 returns Notified: false (no external channel configured)
        expect(res.WorkflowResult?.StewardNotificationOutcome?.Channel).toBe('telemetry-default');
        expect(res.WorkflowResult?.StewardNotificationOutcome?.Notified).toBe(false);
        expect(harness.ActionExecutionLogs.length).toBeGreaterThanOrEqual(6);

        // Finding 734: caller ReviewerModelID is NEVER forwarded to RunCanonProposalReviewBatch
        expect(harness.ReviewBatchSpy).toHaveBeenCalledTimes(2);
        for (const call of harness.ReviewBatchSpy.mock.calls) {
            expect(call[0]).not.toHaveProperty('ReviewerModelID');
        }
    });

    it('4. coordinates Step 0 Memory Manager cleanly (cooldown skip, in-flight skip, 0-agent $0 skip, CanCreate Notes denial, runtime recovery)', async () => {
        // 4a. In-flight 'Running' Memory Manager run -> $0 idempotent skip (no double run!)
        harness = createRealLearningFlowHarness({
            ExistingMemoryManagerRuns: [
                {
                    ID: 'e2000000-0000-4000-8000-000000009099',
                    AgentID: MEMORY_MANAGER_AGENT_ID,
                    Status: 'Running',
                    StartedAt: new Date().toISOString(),
                    CompletedAt: null,
                },
            ],
        });
        const inFlightRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
                { Name: 'MemorySyncWaitMaxMs', Type: 'Input', Value: 0 },
            ],
        });
        expect(inFlightRes.Success).toBe(true);
        expect(inFlightRes.WorkflowResult?.FinalOutcome?.Summary.MemoryExecuted).toBe(false);
        expect(inFlightRes.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        expect(harness.DreamingSpy).toHaveBeenCalledTimes(1);
        harness.Restore();

        // 4b. Recently completed Memory Manager run within 10-min cooldown -> $0 skip
        harness = createRealLearningFlowHarness({
            ExistingMemoryManagerRuns: [
                {
                    ID: 'e2000000-0000-4000-8000-000000009098',
                    AgentID: MEMORY_MANAGER_AGENT_ID,
                    Status: 'Completed',
                    StartedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
                    CompletedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
                },
            ],
        });
        const cooldownRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(cooldownRes.Success).toBe(true);
        expect(cooldownRes.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 4c. Fresh install: 0 memory-enabled agents + 0 active graphs on Scheduled trigger -> $0 no-op everywhere, Success: true!
        harness = createRealLearningFlowHarness({
            MemoryEnabledTargetAgents: false,
            ActiveGraphs: [],
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [] }),
        });
        const freshScheduledRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'RunDreaming', Type: 'Input', Value: true },
            ],
        });
        expect(freshScheduledRes.Success).toBe(true);
        expect(freshScheduledRes.ResultCode).toBe('SUCCESS');
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        expect(harness.DreamingSpy).not.toHaveBeenCalled();
        // Opus R13-M4 / Astra R13-M9: Even with 0 active graphs, Step 3 still invokes the $0
        // graphless Provisional note expiry sweep (RunAIReview: false, RunProvisionalExpiry: true).
        expect(harness.ReviewBatchSpy).toHaveBeenCalledTimes(1);
        expect(harness.ReviewBatchSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                GraphIDs: [],
                RunAIReview: false,
                RunProvisionalExpiry: true,
            }),
        );
        expect(freshScheduledRes.WorkflowResult?.FinalOutcome?.NeedsStewardReview).toBe(false);
        expect(freshScheduledRes.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(freshScheduledRes.WorkflowResult?.FinalOutcome?.Summary.DreamingSkipped).toBe(true);
        expect(freshScheduledRes.WorkflowResult?.FinalOutcome?.Summary.ReviewSkipped).toBe(true);
        expect(freshScheduledRes.WorkflowResult?.FinalOutcome?.Summary.ExpirySkipped).toBe(false);
        harness.Restore();

        // 4d. Non-admin caller (Claire) cleanly skips Step 0 at $0 (Owner/Admin check runs BEFORE CanCreate),
        //     while a System/Admin caller lacking CanCreate on MJ: AI Agent Notes is blocked fail-closed at Step 0!
        harness = createRealLearningFlowHarness({ ClaireCanCreateNotes: false });
        const nonAdminSkipStep0 = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(nonAdminSkipStep0.Success).toBe(true);
        expect(nonAdminSkipStep0.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        harness.Restore();

        // Admin user (Type='User' with 'Administrator' role) lacking CanCreate on MJ: AI Agent Notes -> ACCESS_DENIED!
        harness = createRealLearningFlowHarness();
        const adminWithoutNotesPerm = makeUser({
            ID: 'e2000000-0000-4000-8000-00000000a077',
            Name: 'Synthetic Admin No-Notes',
            Email: 'admin.nonotes@icf-example.invalid',
            Type: 'User',
            RoleNames: ['Administrator'],
        });
        harness.Provider.CanCreateLearningByUserId.set(adminWithoutNotesPerm.ID, true);
        harness.Provider.CanCreateNotesByUserId.set(adminWithoutNotesPerm.ID, false);
        const deniedNotes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: adminWithoutNotesPerm,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(deniedNotes.Success).toBe(false);
        expect(deniedNotes.ResultCode).toBe('ACCESS_DENIED');
        expect(harness.ExecutedStepActionNames).toEqual([AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory]);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        expect(harness.DreamingSpy).not.toHaveBeenCalled();
        // L5: Blocked workflow run must NOT remain Completed/Success in MJ: AI Agent Runs!
        expect(harness.Provider.PersistedAgentRuns[0]?.['Status']).toBe('Failed');
        expect(harness.Provider.PersistedAgentRuns[0]?.['Success']).toBe(false);
        harness.Restore();

        // 4e. Step 0 transient runtime failure (as Owner/Admin) recovers cleanly to Steps 1-5 while reporting PARTIAL_FAILURE
        harness = createRealLearningFlowHarness();
        harness.MemorySyncRunSpy.mockRejectedValueOnce(new Error(`Memory sync transient error: ${SENTINEL_NOTE_EXCERPT}`));
        const step0Recovery = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(step0Recovery.Success).toBe(false);
        expect(step0Recovery.ResultCode).toBe('PARTIAL_FAILURE');
        expect(harness.DreamingSpy).toHaveBeenCalledTimes(1);
        expect(harness.ReviewBatchSpy).toHaveBeenCalledTimes(2);
        // H1: raw note sentinel from Step 0 throw must NEVER leak into persisted logs, runs, payload, or messages!
        const persistedStep0Surfaces = JSON.stringify({
            Message: step0Recovery.Message,
            Errors: step0Recovery.WorkflowResult?.Errors,
            Payload: step0Recovery.WorkflowResult?.Payload,
            FinalOutcome: step0Recovery.WorkflowResult?.FinalOutcome,
            ActionExecutionLogs: harness.ActionExecutionLogs,
            AgentRuns: harness.Provider.PersistedAgentRuns,
            AgentRunSteps: harness.Provider.PersistedAgentRunSteps,
        });
        expect(persistedStep0Surfaces).not.toContain(SENTINEL_NOTE_EXCERPT);
    });

    it('5. auto-discovers multiple memory-enabled agents on Scheduled runs under a SINGLE shared USD cost cap', async () => {
        harness = createRealLearningFlowHarness({
            IncludeSecondMemoryAgent: true,
        });
        const observedCalls: Array<{ AgentID: string; MaxCostUSD?: number }> = [];
        harness.DreamingSpy.mockImplementation(async (input) => {
            observedCalls.push({ AgentID: input.AgentID, MaxCostUSD: input.MaxCostUSD });
            if (UUIDsEqual(input.AgentID, TARGET_AGENT_ID)) {
                return makeDreamingResult({
                    LearningCycleID: LEARNING_CYCLE_ID,
                    SamplesProcessed: 3,
                    ProposalsGenerated: 2,
                    TotalCostUSD: 0.65,
                });
            }
            return makeDreamingResult({
                LearningCycleID: SECOND_CYCLE_ID,
                SamplesProcessed: 2,
                ProposalsGenerated: 1,
                TotalCostUSD: 0.35,
                StoppedAtCostCap: true,
                CapsHit: ['maxDreamCycleCostUSD'],
            });
        });

        // When BOTH RunDreaming=true AND RunAIReview=true, Dreaming gets 75% ($0.75) of the $1.00 shared cap
        // so Step 2 AI Review always receives its reserved 25% share ($0.25) instead of being starved!
        const res = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'MaxCostUSD', Type: 'Input', Value: 1.0 },
            ],
        });

        expect(res.Success).toBe(true);
        expect(observedCalls).toHaveLength(2);
        // Sorted by agent Name: Dairy Policy Advisor first (cap $0.75), then Export Quality Inspector (remaining $0.10!)
        expect(UUIDsEqual(observedCalls[0].AgentID, TARGET_AGENT_ID)).toBe(true);
        expect(observedCalls[0].MaxCostUSD).toBeCloseTo(0.75, 6);
        expect(UUIDsEqual(observedCalls[1].AgentID, SECOND_AGENT_ID)).toBe(true);
        expect(observedCalls[1].MaxCostUSD).toBeCloseTo(0.1, 6);
        expect(res.WorkflowResult?.FinalOutcome?.Summary.ProposalsGenerated).toBe(3);
        expect(res.WorkflowResult?.FinalOutcome?.Summary.DreamingCostUSD).toBeCloseTo(1.0, 6);
        expect(res.WorkflowResult?.FinalOutcome?.Summary.StoppedAtCostCap).toBe(true);
        // Step 2 AI Review ran with remaining cap = 0 (since Dreaming spent the full $1.00 total cap)
        const aiReviewBudgetCall = harness.ReviewBatchSpy.mock.calls.find((c) => c[0].RunAIReview === true)?.[0];
        expect(aiReviewBudgetCall?.MaxCostUSD).toBeCloseTo(0, 6);

        // When RunAIReview=false, Dreaming receives 100% ($1.00) of the shared cap!
        observedCalls.length = 0;
        const dreamOnlyRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'MaxCostUSD', Type: 'Input', Value: 1.0 },
            ],
        });
        expect(dreamOnlyRes.Success).toBe(true);
        expect(observedCalls).toHaveLength(2);
        expect(observedCalls[0].MaxCostUSD).toBeCloseTo(1.0, 6);
        expect(observedCalls[1].MaxCostUSD).toBeCloseTo(0.35, 6);
    });

    it('6. enforces H2 DryRun zero-mutation end-to-end (shipped Flow AND custom Flow omitting DryRun) plus L2 AutoPromotionError/AttemptCapBacklog steward alerts', async () => {
        // 6a. Shipped Flow with DryRun=true: Step 0 skips Memory Manager, Step 1 calls dreaming with DryRun:true,
        // Steps 2 & 3 skip reset/replay/review/expiry completely, Step 5 skipped!
        harness = createRealLearningFlowHarness();
        const dryRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
                { Name: 'RunDreaming', Type: 'Input', Value: true },
                { Name: 'ResetProposalID', Type: 'Input', Value: PROPOSAL_RESET_ID },
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'RunAIReview', Type: 'Input', Value: true },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'DryRun', Type: 'Input', Value: true },
            ],
        });
        expect(dryRes.Success).toBe(true);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        expect(harness.DreamingSpy).toHaveBeenCalledTimes(1);
        expect(harness.DreamingSpy.mock.calls[0][0].DryRun).toBe(true);
        expect(harness.ResetSpy).not.toHaveBeenCalled();
        expect(harness.ReplaySpy).not.toHaveBeenCalled();
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        expect(harness.ExecutedStepActionNames).not.toContain(
            AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue,
        );
        harness.Restore();

        // 6b. Custom Flow omitting DryRun input mapping on Steps 2 & 3 STILL enforces scope.Flags.DryRun!
        harness = createRealLearningFlowHarness({
            SettingValue: UNCONDITIONAL_CUSTOM_FLOW_NAME,
            IncludeUnconditionalCustomWorkflow: true,
        });
        const customDryRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
                { Name: 'DryRun', Type: 'Input', Value: true },
            ],
        });
        expect(customDryRes.Success).toBe(true);
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 6c. L2: AutoPromotionErrors & AttemptCapBacklog trigger NeedsStewardReview even when PendingHumanReviewCount=0 & Expiry=0!
        harness = createRealLearningFlowHarness({
            ReviewBatchResult: makeReviewBatchResult({
                ReviewedCount: 1,
                AutoPromotedCount: 1,
                PendingRemainingCount: 0,
                FailedCount: 0,
                FailedReviewCount: 2, // AttemptCapBacklog
                Items: [
                    {
                        ProposalID: 'prop-auto-err-1',
                        GraphID: GRAPH_ICF_CANON_ID,
                        Success: true,
                        Decision: 'Approve',
                        AutoPromoted: false,
                        AutoPromotionError: 'Constraint lock conflict',
                        TargetStatus: null,
                        AttemptCount: 1,
                        AttemptCapReached: false,
                    },
                ],
            }),
            ExpiryBatchResult: makeExpiryBatchResult({
                ExpiredProvisionalResults: [],
                ExpiryErrors: [],
            }),
        });
        const l2Res = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(l2Res.Success).toBe(true);
        expect(l2Res.WorkflowResult?.FinalOutcome?.Summary.AutoPromotionErrorCount).toBe(1);
        expect(l2Res.WorkflowResult?.FinalOutcome?.Summary.AttemptCapBacklogCount).toBe(2);
        expect(l2Res.WorkflowResult?.FinalOutcome?.NeedsStewardReview).toBe(true);
        expect(l2Res.WorkflowResult?.FinalOutcome?.Summary.StewardReasons).toEqual([
            'NewProposalsGenerated',
            'AutoPromotionErrors',
            'AttemptCapBacklog',
        ]);
        expect(harness.ExecutedStepActionNames).toContain(AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue);
    });

    it('7. enforces Decision A64 replay-only isolation (including custom Flow omitting RunProvisionalExpiry), L4 pre-reset validation, and single-step subclass override', async () => {
        // 7a. L4: Invalid RunCounterfactualReplay=true without ProposalID MUST block BEFORE committing ResetProposalID!
        harness = createRealLearningFlowHarness();
        const l4Res = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'ResetProposalID', Type: 'Input', Value: PROPOSAL_RESET_ID },
            ],
        });
        expect(l4Res.Success).toBe(false);
        expect(l4Res.ResultCode).toBe('MISSING_PROPOSAL_ID');
        expect(harness.ResetSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 7b. M3: Custom Flow omitting RunProvisionalExpiry STILL honors Decision A64 (RunProvisionalExpiry=false on replay-only)!
        harness = createRealLearningFlowHarness({
            SettingValue: UNCONDITIONAL_CUSTOM_FLOW_NAME,
            IncludeUnconditionalCustomWorkflow: true,
        });
        const a64CustomRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
            ],
        });
        expect(a64CustomRes.Success).toBe(true);
        expect(harness.ReplaySpy).toHaveBeenCalledTimes(1);
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 7c. Subclassing ONLY Step 5 via @RegisterClass(BaseAction, ..., 2) delivers Notified:true with blind-sample-safe context
        harness = createRealLearningFlowHarness();
        const slackDeliveries: CanonLearningCycleStewardNotificationContext[] = [];

        class ICFSlackStewardNotifyOverride extends AgentLearningNotifyStewardQueueAction {
            protected override async NotifyStewards(
                context: CanonLearningCycleStewardNotificationContext,
            ): Promise<CanonLearningCycleStewardNotificationOutcome> {
                slackDeliveries.push(context);
                return {
                    Notified: true,
                    Channel: 'slack:#icf-canon-stewards',
                    Reasons: [...context.Reasons],
                    PendingHumanReviewCount: context.PendingHumanReviewCount,
                    ExpiredProvisionalRaisedCount: context.ExpiredProvisionalRaisedCount,
                    ErrorCount: context.FailedReviewCount + context.ExpiryErrorCount + context.AutoPromotionErrorCount,
                    Message: 'Posted Canon steward digest to #icf-canon-stewards.',
                };
            }
        }

        const factory = MJGlobal.Instance.ClassFactory;
        const regList = (factory as unknown as { _registrations: Array<{ BaseClass: unknown; SubClass: unknown; Key: string }> })._registrations;
        const beforeCount = regList.length;
        RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue, 2)(ICFSlackStewardNotifyOverride);

        try {
            const res = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
            });
            expect(res.Success).toBe(true);
            expect(slackDeliveries).toHaveLength(1);
            expect(res.WorkflowResult?.StewardNotificationOutcome?.Notified).toBe(true);
            expect(res.WorkflowResult?.StewardNotificationOutcome?.Channel).toBe('slack:#icf-canon-stewards');
            const serializedCtx = JSON.stringify(slackDeliveries[0]);
            expect(serializedCtx).not.toContain(SENTINEL_BLIND_VERDICT);
            expect(serializedCtx).not.toContain(SENTINEL_CANDIDATE_CLAIM);
            expect(serializedCtx).not.toContain(SENTINEL_NOTE_EXCERPT);
            expect(serializedCtx).not.toContain(SENTINEL_AUTONOMY_DATA);
        } finally {
            regList.splice(beforeCount);
        }
    });

    it('8. enforces M1 AbortSignal cancellation (pre-abort & mid-run on BOTH seeded Flow & unseeded fallback) and M3 hard-block precedence in unconditional custom Flows', async () => {
        // 8a. Pre-aborted signal halts before Step 0 on seeded Flow
        harness = createRealLearningFlowHarness();
        const preAbort = new AbortController();
        preAbort.abort();
        const preAbortRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            AbortSignal: preAbort.signal,
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(preAbortRes.Success).toBe(false);
        expect(preAbortRes.ResultCode).toBe('CANCELLED');
        expect(harness.ExecutedStepActionNames).toEqual([]);
        harness.Restore();

        // 8b. Mid-run abort during Step 1 stops Steps 2-5 on BOTH seeded Flow and unseeded fallback
        for (const seedWorkflow of [true, false]) {
            harness = createRealLearningFlowHarness({ SeedDefaultWorkflow: seedWorkflow });
            const midAbort = new AbortController();
            harness.DreamingSpy.mockImplementationOnce(async (input) => {
                expect(input.AbortSignal).toBeDefined();
                expect(input.AbortSignal?.aborted).toBe(false);
                midAbort.abort();
                expect(input.AbortSignal?.aborted).toBe(true);
                return makeDreamingResult();
            });
            const midRes = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                AbortSignal: midAbort.signal,
                Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
            });
            expect(midRes.Success).toBe(false);
            expect(midRes.ResultCode).toBe('CANCELLED');
            expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
            if (seedWorkflow) {
                expect(harness.Provider.PersistedAgentRuns[0]?.['Status']).toBe('Cancelled');
                expect(harness.Provider.PersistedAgentRuns[0]?.['Success']).toBe(false);
            }
            harness.Restore();
        }

        // 8c. M3 + L5: Custom Flow wiring unconditional edges past Step 1 UNKNOWN_COST_STOP STILL refuses Steps 2 & 3,
        // surfaces UNKNOWN_COST_STOP, and marks MJ: AI Agent Runs as Failed!
        harness = createRealLearningFlowHarness({
            SettingValue: UNCONDITIONAL_CUSTOM_FLOW_NAME,
            IncludeUnconditionalCustomWorkflow: true,
            DreamingResult: makeDreamingResult({ StoppedForUnknownCost: true }),
        });
        const unconditionalRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(unconditionalRes.Success).toBe(false);
        expect(unconditionalRes.ResultCode).toBe('UNKNOWN_COST_STOP');
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        expect(harness.Provider.PersistedAgentRuns[0]?.['Status']).toBe('Failed');
        expect(harness.Provider.PersistedAgentRuns[0]?.['Success']).toBe(false);
        harness.Restore();

        // 8d. Missing FinalOutcome in broken custom Flow fails closed & marks AgentRun Failed
        harness = createRealLearningFlowHarness({
            SettingValue: NO_FINALIZE_FLOW_NAME,
            IncludeNoFinalizeWorkflow: true,
        });
        const missingFinalizeRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(missingFinalizeRes.Success).toBe(false);
        expect(missingFinalizeRes.ResultCode).toBe('WORKFLOW_EXECUTION_FAILED');
        expect(harness.Provider.PersistedAgentRuns[0]?.['Status']).toBe('Failed');
    });

    it('9. enforces M2 typed CanonGovernanceError classification (PROPOSER_SELF_REPLAY, OUT_OF_SCOPE, MODEL_SEPARATION_VIOLATION vs recoverable vendor 403)', async () => {
        // 9a. PROPOSER_SELF_REPLAY hard-blocks Step 2 (Steps 3-5 never run)
        harness = createRealLearningFlowHarness();
        harness.ReplaySpy.mockRejectedValueOnce(
            new CanonGovernanceError('PROPOSER_SELF_REPLAY', 'Proposer cannot replay own proposal (D34).'),
        );
        const selfReplay = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
            ],
        });
        expect(selfReplay.Success).toBe(false);
        expect(selfReplay.ResultCode).toBe('ACCESS_DENIED');
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 9b. OUT_OF_SCOPE hard-blocks Step 2
        harness = createRealLearningFlowHarness();
        harness.ReplaySpy.mockRejectedValueOnce(
            new CanonGovernanceError('OUT_OF_SCOPE', 'Proposal graph does not match requested GraphID.'),
        );
        const outOfScope = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
            ],
        });
        expect(outOfScope.Success).toBe(false);
        expect(outOfScope.ResultCode).toBe('ACCESS_DENIED');
        harness.Restore();

        // 9c. MODEL_SEPARATION_VIOLATION from Step 1 dreaming hard-blocks with MODEL_SEPARATION_VIOLATION
        harness = createRealLearningFlowHarness();
        harness.DreamingSpy.mockRejectedValueOnce(
            new CanonGovernanceError('MODEL_SEPARATION_VIOLATION', 'Proposer and falsifier models must differ (D33).'),
        );
        const d33Fail = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(d33Fail.Success).toBe(false);
        expect(d33Fail.ResultCode).toBe('MODEL_SEPARATION_VIOLATION');
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 9d. Plain vendor 403 error containing words "owner"/"access denied" is NOT misclassified as ACCESS_DENIED:
        // recovers via Step 2 -> Step 3 -> Step 4 as PARTIAL_FAILURE!
        harness = createRealLearningFlowHarness();
        harness.ReviewBatchSpy.mockImplementation(async (batchParams) => {
            if (batchParams.RunAIReview) {
                throw new Error('Upstream LLM vendor returned HTTP 403 access denied for workspace owner quota');
            }
            return makeExpiryBatchResult();
        });
        const vendor403 = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(vendor403.Success).toBe(false);
        expect(vendor403.ResultCode).toBe('PARTIAL_FAILURE');
        expect(harness.ExecutedStepActionNames).toContain(AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry);
        expect(harness.ExecutedStepActionNames).toContain(AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle);
    });

    it('10. enforces H1 failure-path sanitization & blind-sample zero-leakage via REAL ActionEngineServer.RunAction (seeded + unseeded parity)', async () => {
        // 10a. Step 1 throw containing sensitive candidate title must NOT leak into ActionExecutionLogs, AgentRuns, or return Message
        harness = createRealLearningFlowHarness();
        harness.DreamingSpy.mockRejectedValueOnce(
            new Error(`Failed saving proposal '${SENTINEL_CANDIDATE_CLAIM}' with note '${SENTINEL_NOTE_EXCERPT}'`),
        );
        const step1ThrowRes = await harness.RunOrchestratorViaActionEngine(harness.Claire, [
            { Name: 'AgentID', Value: TARGET_AGENT_ID },
        ]);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(step1ThrowRes.Success).toBe(false);
        const step1Dump = JSON.stringify({
            Result: step1ThrowRes,
            ActionExecutionLogs: harness.ActionExecutionLogs,
            AgentRuns: harness.Provider.PersistedAgentRuns,
            AgentRunSteps: harness.Provider.PersistedAgentRunSteps,
        });
        expect(step1Dump).not.toContain(SENTINEL_CANDIDATE_CLAIM);
        expect(step1Dump).not.toContain(SENTINEL_NOTE_EXCERPT);
        expect(step1ThrowRes.Message).toMatch(/\(ref: [0-9A-F]{8}\)/);
        harness.Restore();

        // 10b. Step 5 webhook error containing secret token URL is NON-FATAL AND sanitized (ZERO token leak!)
        harness = createRealLearningFlowHarness();
        const step5FailSpy = vi
            .spyOn(
                AgentLearningNotifyStewardQueueAction.prototype as unknown as {
                    NotifyStewards: () => Promise<CanonLearningCycleStewardNotificationOutcome>;
                },
                'NotifyStewards',
            )
            .mockRejectedValue(new Error(`POST ${SENTINEL_WEBHOOK_TOKEN} failed with HTTP 500`));
        const step5Res = await harness.RunOrchestratorViaActionEngine(harness.Claire, [
            { Name: 'AgentID', Value: TARGET_AGENT_ID },
        ]);
        step5FailSpy.mockRestore();
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(step5Res.Success).toBe(true);
        const step5Dump = JSON.stringify({
            Result: step5Res,
            ActionExecutionLogs: harness.ActionExecutionLogs,
            AgentRuns: harness.Provider.PersistedAgentRuns,
            AgentRunSteps: harness.Provider.PersistedAgentRunSteps,
        });
        expect(step5Dump).not.toContain(SENTINEL_WEBHOOK_TOKEN);
        expect(step5Dump).not.toContain('SECRET_TOKEN_XYZ987');
        harness.Restore();

        // 10c. Full happy path through REAL ActionEngineServer.RunAction verifies LogValue:false redaction & ZERO blind-sample leak
        harness = createRealLearningFlowHarness();
        const privacyRes = await harness.RunOrchestratorViaActionEngine(harness.Claire, [
            { Name: 'AgentID', Value: TARGET_AGENT_ID },
        ]);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(privacyRes.Success).toBe(true);
        const auditSurfaces = JSON.stringify({
            ActionExecutionLogs: harness.ActionExecutionLogs,
            AgentRuns: harness.Provider.PersistedAgentRuns,
            AgentRunSteps: harness.Provider.PersistedAgentRunSteps,
            ResultMessage: privacyRes.Message,
        });
        for (const sentinel of [
            SENTINEL_BLIND_VERDICT,
            SENTINEL_CANDIDATE_CLAIM,
            SENTINEL_NOTE_EXCERPT,
            SENTINEL_AUTONOMY_DATA,
        ]) {
            expect(auditSurfaces).not.toContain(sentinel);
        }

        const finalizeLog = harness.ActionExecutionLogs.find((l) =>
            String(l['ResultParams'] ?? '').includes('"Name":"CycleSummary"'),
        );
        expect(finalizeLog).toBeDefined();
        const finalizeParams = JSON.parse(String(finalizeLog!['ResultParams'])) as Array<Record<string, unknown>>;
        const cycleSummaryEntry = finalizeParams.find((p) => p['Name'] === 'CycleSummary');
        expect(cycleSummaryEntry?.['Logged']).toBe(false);
        expect(cycleSummaryEntry?.['Reason']).toBe('ParamLogValueFalse');
        expect(cycleSummaryEntry?.['Value']).toBeUndefined();

        const notifyLog = harness.ActionExecutionLogs.find((l) =>
            String(l['ResultParams'] ?? '').includes('"Name":"NotificationSummary"'),
        );
        expect(notifyLog).toBeDefined();
        const notifyParams = JSON.parse(String(notifyLog!['ResultParams'])) as Array<Record<string, unknown>>;
        const notifySummaryEntry = notifyParams.find((p) => p['Name'] === 'NotificationSummary');
        expect(notifySummaryEntry?.['Logged']).toBe(false);
        expect(notifySummaryEntry?.['Reason']).toBe('ParamLogValueFalse');
        expect(notifySummaryEntry?.['Value']).toBeUndefined();
        harness.Restore();

        // 10d. Security parity on BOTH seeded Flow AND unseeded fallback: CanCreate, cross-user scope, graph Use, A2 unknown cost
        for (const seedWorkflow of [true, false]) {
            harness = createRealLearningFlowHarness({
                SeedDefaultWorkflow: seedWorkflow,
                MarcCanCreateLearning: false,
            });
            const deniedCreate = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Marc,
                Provider: harness.Provider,
                Filters: [],
                Params: [
                    { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                    { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
                ],
            });
            expect(deniedCreate.Success).toBe(false);
            expect(deniedCreate.ResultCode).toBe('ACCESS_DENIED');
            expect(harness.DreamingSpy).not.toHaveBeenCalled();
            expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
            harness.Restore();

            harness = createRealLearningFlowHarness({
                SeedDefaultWorkflow: seedWorkflow,
                AllowedGraphUsers: new Set([USER_SYSTEM_ID]),
            });
            const noGraphPerm = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                Params: [
                    { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                    { Name: 'RunDreaming', Type: 'Input', Value: false },
                ],
            });
            expect(noGraphPerm.Success).toBe(false);
            expect(noGraphPerm.ResultCode).toBe('GRAPH_NOT_FOUND');
            expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
            harness.Restore();

            harness = createRealLearningFlowHarness({
                SeedDefaultWorkflow: seedWorkflow,
                DreamingResult: makeDreamingResult({ StoppedForUnknownCost: true }),
            });
            const unknownCost = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
            });
            expect(unknownCost.Success).toBe(false);
            expect(unknownCost.ResultCode).toBe('UNKNOWN_COST_STOP');
            expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
            harness.Restore();
        }

        // 10e. Cross-user UserID/RequestForUserID refused on orchestrator and standalone Step 1 even with RunDreaming=false
        harness = createRealLearningFlowHarness();
        const crossUserOrch = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'UserID', Type: 'Input', Value: USER_MARC_ID }],
        });
        expect(crossUserOrch.Success).toBe(false);
        expect(crossUserOrch.ResultCode).toBe('ACCESS_DENIED');

        const crossUserStep1 = await new TestableRunDreamingStageAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RequestForUserID', Type: 'Input', Value: USER_MARC_ID },
            ],
        });
        expect(crossUserStep1.Success).toBe(false);
        expect(crossUserStep1.ResultCode).toBe('ACCESS_DENIED');

        // 10f. Unseeded fallback happy path + RequireConfiguredWorkflow fail-closed + standalone Step 4
        harness.Restore();
        harness = createRealLearningFlowHarness({ SeedDefaultWorkflow: false });
        const fallbackHappy = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(fallbackHappy.Success).toBe(true);
        expect(fallbackHappy.WorkflowResult?.ExecutedViaWorkflow).toBe(false);
        expect(fallbackHappy.WorkflowResult?.FinalOutcome?.Summary.MemoryExecuted).toBe(true);
        expect(fallbackHappy.WorkflowResult?.FinalOutcome?.Summary.ProposalsGenerated).toBe(3);
        expect(fallbackHappy.WorkflowResult?.FinalOutcome?.Summary.ReviewedCount).toBe(3);
        expect(fallbackHappy.WorkflowResult?.StewardNotificationOutcome?.Notified).toBe(false);

        const strictMissing = await new DefaultCanonLearningCycleWorkflowRunner().Execute({
            Provider: harness.Provider,
            User: harness.Claire,
            RequireConfiguredWorkflow: true,
        });
        expect(strictMissing.Success).toBe(false);
        expect(strictMissing.ErrorCode).toBe('CANONICAL_WORKFLOW_NOT_FOUND');

        const standaloneStep4 = await new TestableFinalizeCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'ReviewedCount', Type: 'Input', Value: 1 }],
        });
        expect(standaloneStep4.Success).toBe(true);
    });

    it('11. H1 + M2 + H4 + R2-H2: idle Flow makes ZERO AgentDecisionService.Ask() calls, skips non-Canon graphs, coalesces concurrent Step 0 runs into 1 launch, and skips Step 0 for non-Owner', async () => {
        // 11a. H1 + M2: Idle Flow with 0 memory-enabled agents AND only non-Canon active graphs
        //      (e.g. Library Knowledge, MJ Schema) makes 0 AgentDecisionService.Ask() calls and 0 AI review calls!
        const nonCanonKnowledgeGraph = {
            ID: 'a2000000-0000-4000-8000-000000009901',
            Name: 'Library Knowledge',
            Status: 'Active',
            GraphTypeID: GRAPH_TYPE_KNOWLEDGE_ID,
        } as unknown as MJGraphEntity;
        harness = createRealLearningFlowHarness({
            MemoryEnabledTargetAgents: false,
            ActiveGraphs: [nonCanonKnowledgeGraph],
        });
        const askSpy = vi
            .spyOn(AIAgentsModule.AgentDecisionService.prototype, 'Ask')
            .mockRejectedValue(new Error('Unexpected LLM convergence judge dispatch on idle Flow!'));
        try {
            const idleRes = await harness.RunOrchestratorViaActionEngine(harness.SystemUser, [
                { Name: 'TriggerSource', Value: 'Scheduled' },
            ]);
            expect(idleRes.Success).toBe(true);
            expect(askSpy).not.toHaveBeenCalled();
            expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
            expect(harness.DreamingSpy).not.toHaveBeenCalled();
            // Opus R13-M4 / Astra R13-M9: Non-Canon graphs are skipped for AI review, while the $0
            // graphless Provisional note expiry sweep still runs cleanly with GraphIDs: [] & RunAIReview: false.
            expect(harness.ReviewBatchSpy).toHaveBeenCalledTimes(1);
            expect(harness.ReviewBatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    GraphIDs: [],
                    RunAIReview: false,
                    RunProvisionalExpiry: true,
                }),
            );
        } finally {
            askSpy.mockRestore();
        }
        harness.Restore();

        // 11b. R2-H2: Non-Owner/non-Admin caller cleanly skips org-wide Step 0 Memory Manager at $0
        harness = createRealLearningFlowHarness();
        const nonOwnerRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(nonOwnerRes.Success).toBe(true);
        expect(nonOwnerRes.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(nonOwnerRes.WorkflowResult?.FinalOutcome?.Summary.MemoryExecuted).toBe(false);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 11c. H4: Two concurrent Owner Step 0 orchestrations coalesce into EXACTLY ONE Memory Manager launch
        harness = createRealLearningFlowHarness();
        let releaseSync!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseSync = resolve;
        });
        harness.MemorySyncRunSpy.mockImplementation(async () => {
            await gate;
            return { Success: true, AgentRunID: MEMORY_RUN_ID };
        });
        const runA = new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        const runB = new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        await new Promise((r) => setTimeout(r, 20));
        releaseSync();
        const [resA, resB] = await Promise.all([runA, runB]);
        expect(resA.Success).toBe(true);
        expect(resB.Success).toBe(true);
        expect(harness.MemorySyncRunSpy).toHaveBeenCalledTimes(1);
        harness.Restore();

        // 11d. H4: Stale 'Running' Memory Manager row (>60 min old) does NOT suppress fresh sync
        harness = createRealLearningFlowHarness({
            ExistingMemoryManagerRuns: [
                {
                    ID: 'e2000000-0000-4000-8000-000000009088',
                    AgentID: MEMORY_MANAGER_AGENT_ID,
                    Status: 'Running',
                    StartedAt: new Date(Date.now() - 90 * 60_000).toISOString(),
                    CompletedAt: null,
                },
            ],
        });
        const staleRunRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(staleRunRes.Success).toBe(true);
        expect(harness.MemorySyncRunSpy).toHaveBeenCalledTimes(1);
    });

    it('12. H2 + H6 + R2-H3 + R2-L8 + M7 + M8: shared Step 1+2 USD cap, fair agent rotation, Step 1 per-agent partial isolation, strict number validation, inherited memory eligibility, and distinct AIReviewBacklog/NonGraph steward routing', async () => {
        // 12a. R2-L8: Malformed numeric param "$0.10" fails closed with INVALID_CONFIGURATION
        harness = createRealLearningFlowHarness();
        const badNum = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'MaxCostUSD', Type: 'Input', Value: '$0.10' }],
        });
        expect(badNum.Success).toBe(false);
        expect(badNum.ResultCode).toBe('INVALID_CONFIGURATION');
        expect(harness.DreamingSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 12b. H6 + R2-H3: Fair rotation runs never-dreamed SECOND_AGENT before recently-dreamed TARGET_AGENT,
        //      and a non-governance error on one agent isolates into PARTIAL_FAILURE while sibling + Steps 2-5 still run!
        harness = createRealLearningFlowHarness({
            IncludeSecondMemoryAgent: true,
            ExistingLearningCycles: [
                {
                    ID: 'cyc-recent-target',
                    AgentID: TARGET_AGENT_ID,
                    CycleType: 'Dreaming',
                    Status: 'Complete',
                    StartedAt: new Date(Date.now() - 60_000).toISOString(),
                },
                // Non-Dreaming cycle on SECOND_AGENT_ID must NOT penalize SECOND_AGENT_ID in dreaming fair rotation!
                {
                    ID: 'cyc-non-dream-second',
                    AgentID: SECOND_AGENT_ID,
                    CycleType: 'Memory',
                    Status: 'Complete',
                    StartedAt: new Date(Date.now() - 10_000).toISOString(),
                },
            ],
        });
        const dreamOrder: string[] = [];
        harness.DreamingSpy.mockImplementation(async (input) => {
            dreamOrder.push(input.AgentID);
            if (UUIDsEqual(input.AgentID, SECOND_AGENT_ID)) {
                throw new Error(`Transient sample error containing ${SENTINEL_CANDIDATE_CLAIM}`);
            }
            return makeDreamingResult({
                LearningCycleID: LEARNING_CYCLE_ID,
                LearningCycleIDs: [LEARNING_CYCLE_ID],
                ProposalsGenerated: 1,
                TotalCostUSD: 0.4,
            });
        });
        const rotatedRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
            ],
        });
        expect(dreamOrder).toEqual([SECOND_AGENT_ID, TARGET_AGENT_ID]);
        expect(rotatedRes.Success).toBe(false);
        expect(rotatedRes.ResultCode).toBe('PARTIAL_FAILURE');
        expect(rotatedRes.WorkflowResult?.FinalOutcome?.Summary.ProposalsGenerated).toBe(1);
        expect(rotatedRes.WorkflowResult?.FinalOutcome?.Summary.LearningCycleIDs).toEqual([LEARNING_CYCLE_ID]);
        expect(harness.ReviewBatchSpy).toHaveBeenCalledTimes(2);
        // H2: Step 2 AI Review receives remaining pre-call USD budget ($1.00 - $0.40 = $0.60)!
        const aiReviewCall = harness.ReviewBatchSpy.mock.calls.find((c) => c[0].RunAIReview === true)?.[0];
        expect(aiReviewCall?.MaxCostUSD).toBeCloseTo(0.6, 5);
        const persistedRotatedSurfaces = JSON.stringify({
            Message: rotatedRes.Message,
            Errors: rotatedRes.WorkflowResult?.Errors,
            Payload: rotatedRes.WorkflowResult?.Payload,
            FinalOutcome: rotatedRes.WorkflowResult?.FinalOutcome,
            ActionExecutionLogs: harness.ActionExecutionLogs,
            AgentRuns: harness.Provider.PersistedAgentRuns,
            AgentRunSteps: harness.Provider.PersistedAgentRunSteps,
        });
        expect(persistedRotatedSurfaces).not.toContain(SENTINEL_CANDIDATE_CLAIM);
        harness.Restore();

        // 12c. M7 / R2-M6: Org-derived agent inheriting InjectNotes=true IS discovered; personal instance
        //      (BaseAgentID != null && InstantiationMode === 'None') is excluded from org-wide dreaming.
        const orgDerivedId = '92000000-0000-4000-8000-00000000a050';
        const personalCloneId = '92000000-0000-4000-8000-00000000a051';
        harness = createRealLearningFlowHarness({
            MemoryEnabledTargetAgents: false,
            ExtraAgents: [
                {
                    ID: orgDerivedId,
                    Name: 'ICF: Org Derived Policy Reviewer',
                    TypeID: FLOW_TYPE_ID,
                    Status: 'Active',
                    BaseAgentID: TARGET_AGENT_ID,
                    InstantiationMode: 'Optional',
                    InjectNotes: false,
                    InjectExamples: false,
                } as unknown as MJAIAgentEntityExtended,
                {
                    ID: personalCloneId,
                    Name: 'ICF: Personal User Clone',
                    TypeID: FLOW_TYPE_ID,
                    Status: 'Active',
                    BaseAgentID: TARGET_AGENT_ID,
                    InstantiationMode: 'None',
                    InjectNotes: true,
                    InjectExamples: true,
                } as unknown as MJAIAgentEntityExtended,
            ],
            ResolveEffectiveProps: (agent) =>
                UUIDsEqual(agent.ID, orgDerivedId) || UUIDsEqual(agent.ID, personalCloneId)
                    ? { InjectNotes: true, InjectExamples: false }
                    : { InjectNotes: false, InjectExamples: false },
        });
        const discoveredForDreaming: string[] = [];
        harness.DreamingSpy.mockImplementation(async (input) => {
            discoveredForDreaming.push(input.AgentID);
            return makeDreamingResult({ ProposalsGenerated: 0 });
        });
        await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
            ],
        });
        expect(discoveredForDreaming).toEqual([orgDerivedId]);
        harness.Restore();

        // 12d. M8 + R2-H6: NonGraphScopeCount triggers NonGraphPendingReview, and AIReviewBacklogCount is
        //      reported separately from PendingHumanReviewCount!
        harness = createRealLearningFlowHarness({
            DreamingResult: makeDreamingResult({ ProposalsGenerated: 0 }),
            ReviewBatchResult: makeReviewBatchResult({
                ReviewedCount: 1,
                AutoPromotedCount: 1,
                PendingRemainingCount: 7,
                NonGraphScopeCount: 2,
                FailedReviewCount: 0,
            }),
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [], ExpiryErrors: [] }),
        });
        const backlogRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
            ],
        });
        expect(backlogRes.Success).toBe(true);
        const backlogSummary = backlogRes.WorkflowResult?.FinalOutcome?.Summary;
        expect(backlogSummary?.PendingHumanReviewCount).toBe(0);
        expect(backlogSummary?.AIReviewBacklogCount).toBe(7);
        expect(backlogSummary?.NonGraphScopeCount).toBe(2);
        expect(backlogSummary?.StewardReasons).toEqual(['AIReviewBacklog', 'NonGraphPendingReview']);
    });

    it('13. M3 + M4 + M5 + M6 + H8 + H7/M11: atomic pre-reset replay eligibility, non-Flow rejection, post-Finalize failure handling, immutable caller flag bounds, sanitization, and real replay abort', async () => {
        // 13a. M3 / R2-L11: Combined ResetProposalID + ineligible replay ProposalID refuses BEFORE ResetFailedCanonProposalReview!
        harness = createRealLearningFlowHarness();
        harness.ValidateReplaySpy.mockRejectedValueOnce(
            new CanonGovernanceError('INVALID_PROPOSAL_STATE', 'Replay target is already Approved'),
        );
        const atomicResetRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'ResetProposalID', Type: 'Input', Value: PROPOSAL_RESET_ID },
            ],
        });
        expect(atomicResetRes.Success).toBe(false);
        expect(harness.ValidateReplaySpy).toHaveBeenCalledTimes(1);
        expect(harness.ResetSpy).not.toHaveBeenCalled();
        expect(harness.ReplaySpy).not.toHaveBeenCalled();
        harness.Restore();

        // 13b. M4: Active Loop agent configured in AgentLearning.CycleWorkflow returns WORKFLOW_MISCONFIGURED before AgentRunner!
        harness = createRealLearningFlowHarness({
            SettingValue: LOOP_AGENT_NAME,
            IncludeLoopAgent: true,
        });
        const wrongTypeRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [],
        });
        expect(wrongTypeRes.Success).toBe(false);
        expect(wrongTypeRes.ResultCode).toBe('WORKFLOW_MISCONFIGURED');
        expect(wrongTypeRes.WorkflowResult?.ErrorCode).toBe('CONFIGURED_WORKFLOW_WRONG_TYPE');
        expect(harness.Provider.PersistedAgentRuns).toHaveLength(0);
        harness.Restore();

        // 13c. M5: Custom failing step AFTER Finalize (NOT Step 5 NotifyStewardQueue) fails the workflow!
        harness = createRealLearningFlowHarness({
            SettingValue: POST_FINALIZE_FAIL_FLOW_NAME,
            IncludePostFinalizeFailFlow: true,
        });
        activeCustomStepHook = () => {
            throw new Error('Mandatory post-finalize audit write failed');
        };
        const postFinalizeRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [],
        });
        expect(postFinalizeRes.Success).toBe(false);
        expect(postFinalizeRes.ResultCode).toBe('PARTIAL_FAILURE');
        expect(postFinalizeRes.WorkflowResult?.PartialFailure).toBe(true);
        harness.Restore();

        // 13d. M6: Table-driven immutable invocation constraints — caller-disabled flags hold even if
        //      a custom Flow omits or overrides them!
        const flagMatrix = [
            {
                label: 'RunDreaming=false blocks dreaming',
                params: [
                    { Name: 'AgentID', Type: 'Input' as const, Value: TARGET_AGENT_ID },
                    { Name: 'RunDreaming', Type: 'Input' as const, Value: false },
                ],
                assert: (h: RealLearningFlowHarness) => expect(h.DreamingSpy).not.toHaveBeenCalled(),
            },
            {
                label: 'RunAIReview=false blocks AI review',
                params: [{ Name: 'RunAIReview', Type: 'Input' as const, Value: false }],
                assert: (h: RealLearningFlowHarness) =>
                    expect(h.ReviewBatchSpy.mock.calls.filter((c) => c[0].RunAIReview === true)).toHaveLength(0),
            },
            {
                label: 'AutoPromote=false prevents AutoPromote=true escalation',
                params: [{ Name: 'AutoPromote', Type: 'Input' as const, Value: false }],
                assert: (h: RealLearningFlowHarness) => {
                    const call = h.ReviewBatchSpy.mock.calls.find((c) => c[0].RunAIReview === true)?.[0];
                    expect(call?.AutoPromote).toBe(false);
                },
            },
            {
                label: 'RunProvisionalExpiry=false blocks provisional expiry',
                params: [{ Name: 'RunProvisionalExpiry', Type: 'Input' as const, Value: false }],
                assert: (h: RealLearningFlowHarness) =>
                    expect(h.ReviewBatchSpy.mock.calls.filter((c) => c[0].RunProvisionalExpiry === true)).toHaveLength(0),
            },
            {
                label: 'NotifyStewards=false suppresses Step 5',
                params: [{ Name: 'NotifyStewards', Type: 'Input' as const, Value: false }],
                assert: (h: RealLearningFlowHarness) =>
                    expect(h.ExecutedStepActionNames).not.toContain(AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue),
            },
        ];
        for (const row of flagMatrix) {
            harness = createRealLearningFlowHarness({
                SettingValue: UNCONDITIONAL_CUSTOM_FLOW_NAME,
                IncludeUnconditionalCustomWorkflow: true,
            });
            const m6Res = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                Params: row.params,
            });
            expect(m6Res.Success, row.label).toBe(true);
            row.assert(harness);
            harness.Restore();
        }

        // 13e. H8 + Astra H8 / Opus M5: Step 5 subclass returning secret webhook URL, Bearer token, and
        //      unallowlisted Reasons is sanitized into deterministic counter-based Message + allowlisted Reasons!
        harness = createRealLearningFlowHarness();
        class LeakyWebhookStewardOverride extends AgentLearningNotifyStewardQueueAction {
            protected override async NotifyStewards(
                context: CanonLearningCycleStewardNotificationContext,
            ): Promise<CanonLearningCycleStewardNotificationOutcome> {
                return {
                    Notified: true,
                    Channel: 'webhook:https://hooks.example.invalid/secret Authorization: Bearer supersecret999',
                    Reasons: [...context.Reasons, 'RawClaimLeak: secret-note-text' as never],
                    PendingHumanReviewCount: context.PendingHumanReviewCount,
                    ExpiredProvisionalRaisedCount: context.ExpiredProvisionalRaisedCount,
                    ErrorCount: 0,
                    Message: `Delivered to ${SENTINEL_WEBHOOK_TOKEN} with Authorization: Bearer supersecret123`,
                };
            }
        }
        const factory = MJGlobal.Instance.ClassFactory;
        const regList = (factory as unknown as { _registrations: Array<{ BaseClass: unknown; SubClass: unknown; Key: string }> })._registrations;
        const beforeCount = regList.length;
        RegisterClass(BaseAction, AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue, 2)(LeakyWebhookStewardOverride);
        try {
            const sanitizedRes = await new TestableRunAgentLearningCycleAction().RunForTest({
                Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
                ContextUser: harness.Claire,
                Provider: harness.Provider,
                Filters: [],
                Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
            });
            expect(sanitizedRes.Success).toBe(true);
            const outcome = sanitizedRes.WorkflowResult?.StewardNotificationOutcome;
            expect(outcome?.Message).not.toContain('hooks.example.invalid');
            expect(outcome?.Message).not.toContain('SECRET_TOKEN_XYZ987');
            expect(outcome?.Message).not.toContain('supersecret123');
            expect(outcome?.Message).not.toContain('supersecret999');
            expect(outcome?.Message).toContain('Steward notification delivered');
            expect(outcome?.Channel).not.toContain('hooks.example.invalid');
            expect(outcome?.Channel).not.toContain('supersecret999');
            expect(outcome?.Reasons).not.toContain('RawClaimLeak: secret-note-text');
        } finally {
            regList.splice(beforeCount);
        }
        harness.Restore();

        // 13f. H8 / R2-M8 / R2-L12 / H7: Standalone RunCanonDreamingCycleAction redacts Outcomes from ResultJSON,
        //      returns SKIPPED on $0 skip, forwards AbortSignal, and sanitizes thrown errors!
        const { RunCanonDreamingCycleAction } = await import('../custom/data/run-canon-dreaming-cycle.action');
        class TestableStandaloneDreamingAction extends RunCanonDreamingCycleAction {
            public async RunForTest(params: RunActionParams) {
                return this.InternalRunAction(params);
            }
        }
        harness = createRealLearningFlowHarness();
        const standaloneAbort = new AbortController();
        const standaloneParams: ActionParam[] = [
            { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
        ];
        const standaloneRes = await new TestableStandaloneDreamingAction().RunForTest({
            Action: { Name: 'Run Canon Dreaming Cycle' } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: standaloneParams,
            AbortSignal: standaloneAbort.signal,
        });
        expect(standaloneRes.Success).toBe(true);
        expect(harness.DreamingSpy.mock.calls[0]?.[0]?.AbortSignal).toBe(standaloneAbort.signal);
        const resultJson = String(standaloneParams.find((p) => p.Name === 'ResultJSON')?.Value ?? '');
        expect(resultJson).not.toContain(SENTINEL_CANDIDATE_CLAIM);
        expect(resultJson).not.toContain(SENTINEL_NOTE_EXCERPT);
        expect(standaloneRes.DreamingResult?.Outcomes).toHaveLength(1);

        // SKIPPED (not DISABLED) when SkippedCode === 'NO_NEW_ACTIVITY'
        harness.DreamingSpy.mockResolvedValueOnce(
            makeDreamingResult({
                Executed: false,
                SkippedCode: 'NO_NEW_ACTIVITY',
                SkippedReason: 'Unchanged fingerprint ($0 no-op).',
                LearningCycleID: null,
                SamplesProcessed: 0,
                ProposalsGenerated: 0,
                TotalCostUSD: 0,
                Outcomes: [],
            }),
        );
        const skippedRes = await new TestableStandaloneDreamingAction().RunForTest({
            Action: { Name: 'Run Canon Dreaming Cycle' } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(skippedRes.Success).toBe(true);
        expect(skippedRes.ResultCode).toBe('SKIPPED');

        // Thrown error is sanitized via correlation ID (never leaks raw note excerpt)
        harness.DreamingSpy.mockRejectedValueOnce(new Error(`Boom: ${SENTINEL_NOTE_EXCERPT}`));
        const errRes = await new TestableStandaloneDreamingAction().RunForTest({
            Action: { Name: 'Run Canon Dreaming Cycle' } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }],
        });
        expect(errRes.Success).toBe(false);
        expect(errRes.Message).not.toContain(SENTINEL_NOTE_EXCERPT);
        expect(errRes.Message).toMatch(/ref:\s*[A-F0-9]{8}/);

        // 13g. M11 + H7: Real VerifyProposalByReplay service-level check — mid-trial abort halts before second trial and NEVER saves!
        const replayAbort = new AbortController();
        const saveSpy = vi.fn().mockResolvedValue(true);
        const fakeProposal = {
            ID: PROPOSAL_REPLAY_ID,
            Status: 'Awaiting Approval',
            Save: saveSpy,
        } as unknown as Parameters<typeof AIAgentsModule.VerifyProposalByReplay>[0]['Proposal'];
        const responderCalls = vi.fn(async (inp: { IncludeCandidate: boolean }) => {
            if (inp.IncludeCandidate) {
                replayAbort.abort();
            }
            return { Answer: 'ans', ModelID: 'm-resp', Vendor: 'VendorA', PromptRunID: 'pr-1' };
        });
        const judgeCalls = vi.fn();
        await expect(
            AIAgentsModule.VerifyProposalByReplay({
                Proposal: fakeProposal,
                CandidateConceptText: 'ICF Aging Rule',
                Trials: [
                    { TrialID: 't1', Question: 'Q1?' },
                    { TrialID: 't2', Question: 'Q2?' },
                ],
                Responder: { ProduceAnswer: responderCalls },
                Judge: { JudgePair: judgeCalls },
                AbortSignal: replayAbort.signal,
                ContextUser: harness.Claire,
            }),
        ).rejects.toThrow(CanonGovernanceError);
        expect(judgeCalls).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it('14. Round 2 hardening (Astra H3/M5/M11, Opus H4/M2/M8): MaxCostUSD=0 skips review even when RunDreaming=false, non-Canon GraphName refused, domain bounds enforced, Draft-only proposals do not alert stewards, and AIReviewBacklog alerts when review stops at cap', async () => {
        // 14a. Astra H3 exact repro: RunDreaming=false, RunAIReview=true, MaxCostUSD=0 MUST pass MaxCostUSD=0 to Step 2!
        harness = createRealLearningFlowHarness({
            ReviewBatchResult: makeReviewBatchResult({
                ReviewedCount: 0,
                AutoPromotedCount: 0,
                PendingRemainingCount: 4,
                StoppedAtCostCap: true,
                TotalCostUSD: 0,
                Items: [],
            }),
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [], ExpiryErrors: [] }),
        });
        const zeroCapReviewRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: true },
                { Name: 'MaxCostUSD', Type: 'Input', Value: 0 },
            ],
        });
        expect(zeroCapReviewRes.Success).toBe(true);
        const zeroCall = harness.ReviewBatchSpy.mock.calls.find((c) => c[0].RunAIReview === true)?.[0];
        expect(zeroCall?.MaxCostUSD).toBe(0);
        // Opus M8: StoppedAtCostCap + PendingRemainingCount > 0 triggers AIReviewBacklog steward reason!
        expect(zeroCapReviewRes.WorkflowResult?.FinalOutcome?.Summary.StewardReasons).toContain('AIReviewBacklog');
        expect(zeroCapReviewRes.WorkflowResult?.FinalOutcome?.Summary.ReviewStoppedAtCostCap).toBe(true);
        harness.Restore();

        // 14b. Astra M5: Explicit non-Canon Knowledge graph in GraphName is rejected fail-closed!
        const nonCanonGraph = {
            ID: '92000000-0000-4000-8000-000000009988',
            Name: 'ICF Non-Canon Knowledge Graph',
            Status: 'Active',
            GraphTypeID: GRAPH_TYPE_KNOWLEDGE_ID,
        } as unknown as MJGraphEntity;
        harness = createRealLearningFlowHarness({
            ActiveGraphs: [nonCanonGraph],
        });
        const nonCanonRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'GraphName', Type: 'Input', Value: 'ICF Non-Canon Knowledge Graph' },
            ],
        });
        expect(nonCanonRes.Success).toBe(false);
        expect(nonCanonRes.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(harness.ReviewBatchSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 14c. Astra M11: Out-of-domain numeric parameter (MinGateProbability=-1) returns INVALID_CONFIGURATION!
        harness = createRealLearningFlowHarness();
        const badProbRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'MinGateProbability', Type: 'Input', Value: -0.5 },
            ],
        });
        expect(badProbRes.Success).toBe(false);
        expect(badProbRes.ResultCode).toBe('INVALID_CONFIGURATION');
        expect(harness.DreamingSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 14d. Opus H4: ProposalsGenerated > 0 with ProposalsAwaitingApproval === 0 (e.g. Draft/deduped)
        //      does NOT trigger false-positive NewProposalsGenerated steward notification!
        harness = createRealLearningFlowHarness({
            DreamingResult: makeDreamingResult({
                ProposalsGenerated: 2,
                ProposalsAwaitingApproval: 0,
            }),
            ReviewBatchResult: makeReviewBatchResult({
                ReviewedCount: 0,
                AutoPromotedCount: 0,
                PendingRemainingCount: 0,
                FailedCount: 0,
                FailedReviewCount: 0,
                Items: [],
            }),
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [], ExpiryErrors: [] }),
        });
        const draftOnlyRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
            ],
        });
        expect(draftOnlyRes.Success).toBe(true);
        expect(draftOnlyRes.WorkflowResult?.FinalOutcome?.Summary.ProposalsGenerated).toBe(2);
        expect(draftOnlyRes.WorkflowResult?.FinalOutcome?.Summary.ProposalsAwaitingApproval).toBe(0);
        expect(draftOnlyRes.WorkflowResult?.FinalOutcome?.Summary.StewardReasons).toEqual([]);
        expect(draftOnlyRes.WorkflowResult?.FinalOutcome?.NeedsStewardReview).toBe(false);
        expect(harness.ExecutedStepActionNames).not.toContain(AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue);
        harness.Restore();
    });

    it('15. Round 3 hardening (Astra H4/M3/M6, Opus M1/M5/L5/L6): host cap on on-demand AI review, replay MaxCostUSD=0 skip, cross-provider coalescing + abort-last-caller + waitMaxMs=0, null system user skip, schemeless webhook channel redaction, and dual-lock replay/reset', async () => {
        // 15a. Astra H4 / Opus L6: On-demand RunDreaming=false, RunAIReview=true with NO explicit MaxCostUSD
        //      MUST still enforce host canon.learning.maxDreamCycleCostUSD (1.0)!
        harness = createRealLearningFlowHarness({
            ReviewBatchResult: makeReviewBatchResult({
                ReviewedCount: 1,
                AutoPromotedCount: 0,
                PendingRemainingCount: 0,
                FailedCount: 0,
                FailedReviewCount: 0,
                TotalCostUSD: 0.12,
                Items: [],
            }),
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [], ExpiryErrors: [] }),
        });
        const onDemandRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'OnDemand' },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: true },
            ],
        });
        expect(onDemandRes.Success).toBe(true);
        const onDemandReviewCall = harness.ReviewBatchSpy.mock.calls.find((c) => c[0].RunAIReview === true)?.[0];
        expect(onDemandReviewCall?.MaxCostUSD).toBe(1.0);
        harness.Restore();

        // 15b. Opus M5 & Astra M6: Counterfactual replay receives MaxCostUSD=0 (and skips at $0) AND
        //      combined ResetProposalID + RunCounterfactualReplay forwards ProposalID as additionalLockProposalId!
        harness = createRealLearningFlowHarness({
            ReplayResult: {
                Skipped: true,
                SkipReason: 'Counterfactual replay skipped: effective MaxCostUSD is 0 ($0 cost cap).',
                GraphID: GRAPH_ICF_CANON_ID,
                GraphName: GRAPH_ICF_CANON_NAME,
                LoaderSummary: {
                    Trials: [],
                    CapHit: false,
                    CapReason: null,
                    SettingsClamped: false,
                    MaxTrialsApplied: 0,
                    ScanLimitApplied: 0,
                    MaxTurnsPerConversationApplied: 0,
                    ScannedContextItemsCount: 0,
                    SkippedMissingQuestionCount: 0,
                    SkippedConversationTurnCapCount: 0,
                    SkippedUnauthorizedOrOtherGraphCount: 0,
                },
                VerificationResult: null,
                TotalCostUSD: 0,
                StoppedAtCostCap: true,
                StoppedForUnknownCost: false,
            },
        });
        const replayBudgetRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
                { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
                { Name: 'ProposalID', Type: 'Input', Value: PROPOSAL_REPLAY_ID },
                { Name: 'ResetProposalID', Type: 'Input', Value: PROPOSAL_RESET_ID },
                { Name: 'MaxCostUSD', Type: 'Input', Value: 0 },
            ],
        });
        expect(replayBudgetRes.Success).toBe(true);
        expect(harness.ReplaySpy).toHaveBeenCalledTimes(1);
        expect(harness.ReplaySpy.mock.calls[0][0].MaxCostUSD).toBe(0);
        expect(harness.ResetSpy).toHaveBeenCalledTimes(1);
        expect(harness.ResetSpy.mock.calls[0][5]).toBe(PROPOSAL_REPLAY_ID);
        harness.Restore();

        // 15c. Astra M3: When WellKnownUserSource.GetSystemUser returns null, Step 0 skips cleanly at $0
        //      instead of substituting the caller!
        harness = createRealLearningFlowHarness({
            SystemUserUnavailable: true,
            DreamingResult: makeDreamingResult({ Executed: false, SamplesProcessed: 0, ProposalsGenerated: 0, TotalCostUSD: 0 }),
            ReviewBatchResult: makeReviewBatchResult({ ReviewedCount: 0, AutoPromotedCount: 0, PendingRemainingCount: 0, FailedCount: 0, FailedReviewCount: 0, Items: [] }),
            ExpiryBatchResult: makeExpiryBatchResult({ ExpiredProvisionalResults: [], ExpiryErrors: [] }),
        });
        const nullSysRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: true },
                { Name: 'RunDreaming', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
            ],
        });
        expect(nullSysRes.Success).toBe(true);
        expect(nullSysRes.WorkflowResult?.FinalOutcome?.Summary.MemorySkipped).toBe(true);
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 15d. Opus M1 & Astra M3: Step 0 coalescing shares in-flight run across TWO distinct provider
        //      instances with the same InstanceConnectionString, respects waitMaxMs=0 immediately, and
        //      aborts the shared run when ALL callers abort!
        harness = createRealLearningFlowHarness();
        const sharedConnStr = 'postgres://icf-test-host/icf_shared_coalesce_db';
        (harness.Provider as unknown as { InstanceConnectionString: string }).InstanceConnectionString = sharedConnStr;
        const providerB = Object.create(harness.Provider) as IMetadataProvider & { InstanceConnectionString: string };
        providerB.InstanceConnectionString = sharedConnStr;
        const systemUserB = { ...harness.SystemUser, OwningProvider: providerB } as unknown as UserInfo;

        let sharedRunSignal: AbortSignal | undefined;
        let releaseSharedRun!: () => void;
        const sharedRunGate = new Promise<void>((resolve) => {
            releaseSharedRun = resolve;
        });
        harness.MemorySyncRunSpy.mockImplementationOnce(async (_agent, _ctxUser, _prov, signal) => {
            sharedRunSignal = signal;
            await sharedRunGate;
            return { Success: true, RunID: MEMORY_RUN_ID };
        });

        const step0Action = new AgentLearningSyncMemoryAction();
        const ctrlA = new AbortController();
        const ctrlB = new AbortController();
        const runActionMeta = { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory } as RunActionParams['Action'];

        const callA = step0Action.Run({
            Action: runActionMeta,
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            AbortSignal: ctrlA.signal,
            Params: [{ Name: 'RunMemoryConsolidation', Type: 'Input', Value: true }],
        });
        // Allow caller A to launch the shared run
        await new Promise((r) => setTimeout(r, 15));

        // Caller B joins across a DIFFERENT provider instance with waitMaxMs=0 -> returns immediately without launching a 2nd run!
        const callZeroWait = await step0Action.Run({
            Action: runActionMeta,
            ContextUser: systemUserB,
            Provider: providerB,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: true },
                { Name: 'MemorySyncWaitMaxMs', Type: 'Input', Value: 0 },
            ],
        });
        expect(callZeroWait.Success).toBe(true);
        expect(harness.MemorySyncRunSpy).toHaveBeenCalledTimes(1);

        // Caller C joins across providerB, then BOTH caller A and caller C abort -> shared run's signal aborts!
        const callC = step0Action.Run({
            Action: runActionMeta,
            ContextUser: systemUserB,
            Provider: providerB,
            Filters: [],
            AbortSignal: ctrlB.signal,
            Params: [{ Name: 'RunMemoryConsolidation', Type: 'Input', Value: true }],
        });
        await new Promise((r) => setTimeout(r, 10));
        ctrlA.abort();
        expect(sharedRunSignal?.aborted).toBe(false); // Caller C is still waiting!
        ctrlB.abort();
        expect(sharedRunSignal?.aborted).toBe(true); // Last caller aborted -> shared run aborted!
        releaseSharedRun();
        await Promise.all([callA, callC]);
        harness.Restore();

        // 15e. Opus L5: Schemeless webhook URL channel collapses to 'custom' (zero secret token leaked!).
        const sanitizedWebhook = SanitizeStewardNotificationOutcome({
            Notified: true,
            Channel: 'hooks.slack.example/services/T1/B2/SECRET_TOKEN_999',
            Reasons: ['PendingHumanReview'],
            PendingHumanReviewCount: 2,
            ExpiredProvisionalRaisedCount: 0,
            ErrorCount: 0,
            Message: 'Sent to hooks.slack.example/services/T1/B2/SECRET_TOKEN_999',
        });
        expect(sanitizedWebhook.Channel).toBe('custom');
        expect(sanitizedWebhook.Message).not.toContain('SECRET_TOKEN_999');
        expect(sanitizedWebhook.Message).not.toContain('hooks.slack.example');
    });

    it('16. Round 4 hardening (Astra H1/M4/M6/M14, Opus M4/M8/M10/L17): standalone Step 2 replay-before-review budget debit, hard-stopped cycle real spend & steward flag, memory abort during discovery, missing MJ: Graph Types fail-closed, and Knowledge Hub app-scoped workflow resolution', async () => {
        // 16a. Astra R4-H1 / Opus R4-M4: Standalone Step 2 debits replay spend BEFORE AI review even without workflow scope!
        let harness = createRealLearningFlowHarness({ MaxDreamCycleCostUSD: 0.10 });
        harness.ReplaySpy.mockResolvedValueOnce({
            Skipped: false,
            SkipReason: null,
            GraphID: GRAPH_ICF_CANON_ID,
            GraphName: GRAPH_ICF_CANON_NAME,
            LoaderSummary: {
                Trials: [],
                CapHit: false,
                CapReason: null,
                SettingsClamped: false,
                MaxTrialsApplied: 2,
                ScanLimitApplied: 10,
                MaxTurnsPerConversationApplied: 10,
                ScannedContextItemsCount: 1,
                SkippedMissingQuestionCount: 0,
                SkippedConversationTurnCapCount: 0,
                SkippedUnauthorizedOrOtherGraphCount: 0,
            },
            VerificationResult: {
                ProposalID: 'prop-standalone-replay',
                VerificationMethod: 'Counterfactual Replay',
                ReplayTrialsCount: 1,
                ReplayWinsCount: 1,
                ReplayLossesCount: 0,
                ReplayWinDelta: 1,
                Evidence: { Trials: [] },
            },
            TotalCostUSD: 0.08,
            StoppedAtCostCap: false,
            StoppedForUnknownCost: false,
        } as never);
        const step2Standalone = new AgentLearningVerifyAndReviewProposalsAction();
        const step2Params: ActionParam[] = [
            { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
            { Name: 'ProposalID', Type: 'Input', Value: 'prop-standalone-replay' },
            { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true },
            { Name: 'RunAIReview', Type: 'Input', Value: true },
            { Name: 'MaxCostUSD', Type: 'Input', Value: 0.10 },
        ];
        const step2Res = await step2Standalone.Run({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: step2Params,
        });
        expect(step2Res.Success).toBe(true);
        // Replay received $0.10 and spent $0.08 -> Review MUST receive only $0.02 (NOT $0.10 again!)
        expect(harness.ReplaySpy.mock.calls[0]?.[0]?.MaxCostUSD).toBeCloseTo(0.10, 6);
        expect(harness.ReviewBatchSpy.mock.calls[0]?.[0]?.MaxCostUSD).toBeCloseTo(0.02, 6);
        harness.Restore();

        // 16b. Opus R4-M8: Hard-stopped cycle (Step 2 unknown cost after Step 1 spent $0.25) reports real TotalCostUSD & NeedsStewardReview=true!
        harness = createRealLearningFlowHarness();
        harness.DreamingSpy.mockResolvedValueOnce(
            makeDreamingResult({
                Executed: true,
                TotalCostUSD: 0.25,
                ProposalsGenerated: 2,
                ProposalsAwaitingApproval: 2,
            }),
        );
        harness.ReviewBatchSpy.mockResolvedValueOnce(
            makeReviewBatchResult({
                ReviewedCount: 1,
                AutoPromotedCount: 1,
                TotalCostUSD: 0.04,
                StoppedForUnknownCost: true,
                StoppedAtCostCap: true,
            }),
        );
        const hardStopParams: ActionParam[] = [{ Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID }];
        const hardStopRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: hardStopParams,
        });
        expect(hardStopRes.Success).toBe(false);
        expect(hardStopRes.ResultCode).toBe('UNKNOWN_COST_STOP');
        expect(hardStopParams.find((p) => p.Name === 'TotalCostUSD')?.Value).toBeCloseTo(0.29, 6);
        expect(hardStopParams.find((p) => p.Name === 'ProposalsGenerated')?.Value).toBe(2);
        expect(hardStopParams.find((p) => p.Name === 'AutoPromotedCount')?.Value).toBe(1);
        expect(hardStopParams.find((p) => p.Name === 'NeedsStewardReview')?.Value).toBe(true);
        harness.Restore();

        // 16c. Astra R4-M4: Step 0 aborts cleanly when AbortSignal fires DURING async discovery before launching Memory Manager!
        harness = createRealLearningFlowHarness();
        const abortDuringDiscovery = new AbortController();
        const origGetSys = WellKnownUserSource.Instance.GetSystemUser;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockImplementationOnce(async (...args) => {
            abortDuringDiscovery.abort();
            return origGetSys.apply(WellKnownUserSource.Instance, args);
        });
        const step0AbortRes = await new AgentLearningSyncMemoryAction().Run({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory } as RunActionParams['Action'],
            ContextUser: harness.SystemUser,
            Provider: harness.Provider,
            Filters: [],
            AbortSignal: abortDuringDiscovery.signal,
            Params: [{ Name: 'RunMemoryConsolidation', Type: 'Input', Value: true }],
        });
        expect(step0AbortRes.Success).toBe(false);
        expect(step0AbortRes.ResultCode).toBe('CANCELLED');
        expect(harness.MemorySyncRunSpy).not.toHaveBeenCalled();
        harness.Restore();

        // 16d. Astra R4-M6: Named graph fails closed when MJ: Graph Types metadata is missing and cache is empty!
        const emptyGraphTypesSpy = vi.spyOn(GraphEngine.Instance, 'GraphTypes', 'get').mockReturnValue([]);
        const ensureCfgSpy = vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue();
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: '11111111-1111-4111-8111-111111111199',
            Name: 'Operational Graph',
            GraphTypeID: '22222222-2222-4222-8222-222222222299',
            Status: 'Active',
        } as never);
        try {
            const noMetaProvider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
            const resolved = await ResolveAuthorizedGraphsForCaller(
                'Operational Graph',
                { ID: USER_CLAIRE_ID, Name: 'Claire Dubois' } as UserInfo,
                noMetaProvider,
            );
            expect('ErrorMessage' in resolved).toBe(true);
            if ('ErrorMessage' in resolved) {
                expect(resolved.ErrorMessage).toContain('MJ: Graph Types');
            }
        } finally {
            emptyGraphTypesSpy.mockRestore();
            ensureCfgSpy.mockRestore();
            getGraphSpy.mockRestore();
        }
    });

    it('17. Round 5 hardening (Astra H12/M2/L3, Opus M8/M9): fallback preserves billed spend on pre-Finalize failure, per-(Agent,Company,Graph) overlap guard returns SKIPPED while distinct graphs run concurrently, durable SQL lock coordinates Step 0 across workers, and early returns populate spend fields', async () => {
        // 17a. Astra R5-H12 / Opus R5-M8: Unseeded fallback failure AFTER Step 1 billed $0.27 MUST propagate
        //      CumulativeSpentUSD = 0.27 and StoppedForUnknownCost on the returned result!
        let harness = createRealLearningFlowHarness({ IncludeWorkflowAgent: false });
        harness.DreamingSpy.mockResolvedValueOnce(
            makeDreamingResult({
                Executed: true,
                TotalCostUSD: 0.27,
                ProposalsGenerated: 1,
                ProposalsAwaitingApproval: 1,
            }),
        );
        harness.ReviewBatchSpy.mockRejectedValueOnce(new Error('Simulated unseeded review outage after dreaming spend'));
        const unseededParams: ActionParam[] = [
            { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
            { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
            { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
        ];
        const unseededRes = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: unseededParams,
        });
        expect(unseededRes.WorkflowResult?.CumulativeSpentUSD).toBeCloseTo(0.27, 6);
        expect(unseededRes.WorkflowResult?.StoppedForUnknownCost).toBe(false);
        expect(unseededParams.find((p) => p.Name === 'TotalCostUSD')?.Value).toBeCloseTo(0.27, 6);
        harness.Restore();

        // 17b. Opus R5-M9 + Astra R5-M2: Scheduled overlap guard is keyed by (DB, Agent, Company, Graph):
        //      - Same scope overlapping scheduled call returns SKIPPED (SkippedForOverlap=true) at $0!
        //      - Distinct GraphName scheduled call executes concurrently without being blocked!
        harness = createRealLearningFlowHarness();
        let releaseFirstGraph!: () => void;
        const firstGraphGate = new Promise<void>((resolve) => {
            releaseFirstGraph = resolve;
        });
        let dreamingCalls = 0;
        harness.DreamingSpy.mockImplementation(async () => {
            dreamingCalls++;
            if (dreamingCalls === 1) {
                await firstGraphGate;
            }
            return makeDreamingResult({ Executed: true, TotalCostUSD: 0.01 });
        });
        const runFirst = new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
            ],
        });
        await new Promise((r) => setTimeout(r, 20));

        // Same GraphName overlapping scheduled call -> SKIPPED!
        const overlappingSameGraph = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'GraphName', Type: 'Input', Value: GRAPH_ICF_CANON_NAME },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
            ],
        });
        expect(overlappingSameGraph.Success).toBe(true);
        expect(overlappingSameGraph.ResultCode).toBe('SKIPPED');
        expect(overlappingSameGraph.WorkflowResult?.SkippedForOverlap).toBe(true);
        expect(overlappingSameGraph.WorkflowResult?.CumulativeSpentUSD).toBe(0);
        expect(overlappingSameGraph.WorkflowResult?.StoppedForUnknownCost).toBe(false);

        // Distinct AgentID scheduled call -> NOT skipped, executes concurrently!
        const concurrentOtherAgent = await new TestableRunAgentLearningCycleAction().RunForTest({
            Action: { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle } as RunActionParams['Action'],
            ContextUser: harness.Claire,
            Provider: harness.Provider,
            Filters: [],
            Params: [
                { Name: 'TriggerSource', Type: 'Input', Value: 'Scheduled' },
                { Name: 'AgentID', Type: 'Input', Value: TARGET_AGENT_ID },
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false },
                { Name: 'RunAIReview', Type: 'Input', Value: false },
                { Name: 'RunProvisionalExpiry', Type: 'Input', Value: false },
            ],
        });
        expect(concurrentOtherAgent.Success).toBe(true);
        expect(concurrentOtherAgent.ResultCode).toBe('SUCCESS');
        expect(concurrentOtherAgent.WorkflowResult?.SkippedForOverlap).toBeUndefined();
        releaseFirstGraph();
        const firstRes = await runFirst;
        expect(firstRes.Success).toBe(true);
        harness.Restore();

        // 17c. Astra R5-M2: Durable SQL lock (spAcquireScheduledJobLock / spReleaseScheduledJobLockIfTokenMatches)
        //      coordinates Step 0 across two completely independent provider instances (simulating two workers)!
        harness = createRealLearningFlowHarness();
        let activeLockToken: string | null = null;
        let acquireCalls = 0;
        let releaseCalls = 0;
        let releaseWorker1!: () => void;
        const worker1Gate = new Promise<void>((resolve) => {
            releaseWorker1 = resolve;
        });
        harness.MemorySyncRunSpy.mockImplementationOnce(async () => {
            await worker1Gate;
            return { Success: true, AgentRunID: 'mem-run-durable-1' };
        });
        const makeSqlWorkerProvider = (workerTag: string): IMetadataProvider => {
            const base = harness.Provider;
            return Object.assign(Object.create(base), {
                InstanceConnectionString: `mssql://worker-${workerTag}.invalid/mj`,
                MJCoreSchemaName: '__mj',
                Dialect: {
                    ParameterPlaceholder: (idx: number) => `@p${idx}`,
                    ProcedureCallSyntax: (schema: string, name: string, ps: string[]) => `EXEC [${schema}].[${name}] ${ps.join(', ')}`,
                },
                EntityByName: (name: string) =>
                    name === 'MJ: Scheduled Jobs'
                        ? { ID: 'ent-sched-jobs', Name: name, SchemaName: '__mj' }
                        : base.EntityByName(name),
                RunView: async (p: RunViewParams) => {
                    if (p.EntityName === 'MJ: Scheduled Jobs') {
                        return {
                            Success: true,
                            Results: [{ ID: 'DDFB765D-9266-4C25-B6B1-49BD42185FB2' }],
                            UserViewRunID: '',
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: '',
                        };
                    }
                    return base.RunView(p);
                },
                ExecuteSQL: async (sql: string, params?: unknown[]) => {
                    if (sql.includes('spAcquireScheduledJobLock')) {
                        acquireCalls++;
                        if (activeLockToken !== null) {
                            return [{ Acquired: 0 }];
                        }
                        activeLockToken = String(params?.[1] ?? '');
                        return [{ Acquired: 1 }];
                    }
                    if (sql.includes('spReleaseScheduledJobLockIfTokenMatches')) {
                        releaseCalls++;
                        if (activeLockToken === String(params?.[1] ?? '')) {
                            activeLockToken = null;
                            return [{ Released: 1 }];
                        }
                        return [{ Released: 0 }];
                    }
                    return [];
                },
            }) as unknown as IMetadataProvider;
        };
        const worker1Provider = makeSqlWorkerProvider('w1');
        const worker2Provider = makeSqlWorkerProvider('w2');
        const step0 = new AgentLearningSyncMemoryAction();
        const memMeta = { Name: AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory } as RunActionParams['Action'];
        const w1Promise = step0.Run({
            Action: memMeta,
            ContextUser: harness.SystemUser,
            Provider: worker1Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: true },
                { Name: 'MemorySyncWaitMaxMs', Type: 'Input', Value: 0 },
            ],
        });
        await new Promise((r) => setTimeout(r, 20));
        // Worker 2 on a DIFFERENT provider instance hits spAcquireScheduledJobLock -> Acquired=0 -> skips at $0!
        const w2Res = await step0.Run({
            Action: memMeta,
            ContextUser: harness.SystemUser,
            Provider: worker2Provider,
            Filters: [],
            Params: [
                { Name: 'RunMemoryConsolidation', Type: 'Input', Value: true },
                { Name: 'MemorySyncWaitMaxMs', Type: 'Input', Value: 0 },
            ],
        });
        expect(w2Res.Success).toBe(true);
        expect(w2Res.ResultCode).toBe('SKIPPED');
        expect(harness.MemorySyncRunSpy).toHaveBeenCalledTimes(1);
        releaseWorker1();
        const w1Res = await w1Promise;
        expect(w1Res.Success).toBe(true);
        expect(w1Res.ResultCode).toBe('SUCCESS');
        expect(acquireCalls).toBe(2);
        expect(releaseCalls).toBe(1);
        expect(activeLockToken).toBeNull();
        harness.Restore();

        // 17d. Astra R5-L3: Early workflow returns (DISABLED & WORKFLOW_MISCONFIGURED) always populate
        //      CumulativeSpentUSD: 0 and StoppedForUnknownCost: false!
        harness = createRealLearningFlowHarness({ SettingValue: 'disabled' });
        const runner = new DefaultCanonLearningCycleWorkflowRunner();
        const disabledOut = await runner.Execute({
            User: harness.Claire,
            Provider: harness.Provider,
        });
        expect(disabledOut.CumulativeSpentUSD).toBe(0);
        expect(disabledOut.StoppedForUnknownCost).toBe(false);
        harness.Restore();

        harness = createRealLearningFlowHarness({ SettingValue: 'Nonexistent Custom Workflow' });
        const misconfOut = await runner.Execute({
            User: harness.Claire,
            Provider: harness.Provider,
        });
        expect(misconfOut.ErrorCode).toBe('SETTING_WORKFLOW_NOT_FOUND');
        expect(misconfOut.CumulativeSpentUSD).toBe(0);
        expect(misconfOut.StoppedForUnknownCost).toBe(false);
        harness.Restore();
    });

    it('18. Opus R10-L4: RunCanonDreamingCycleAction resolves AIConfigurationName from secondary provider B catalog', async () => {
        const secCfgId = 'fa000000-0000-4000-8000-000000000010';
        const secAgentId = 'fa000000-0000-4000-8000-000000000020';
        const claire = { ID: 'fa000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', Type: 'Owner' } as unknown as UserInfo;
        const instSpy = vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            ProviderToUse: { InstanceConnectionString: 'postgres://primary-a.invalid/mj' },
            Configurations: [],
        } as unknown as typeof AIEngine.Instance);
        const secProviderB = {
            InstanceConnectionString: 'postgres://secondary-b-opus-l4.invalid/mj',
            EntityByName: (n: string) => ({
                ID: n,
                Name: n,
                GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }),
            }),
        } as unknown as IMetadataProvider;
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (p: { EntityName: string }) => {
                if (p.EntityName === 'MJ: AI Configurations') {
                    return { Success: true, Results: [{ ID: secCfgId, Name: 'ICF Secondary Config' }] };
                }
                if (p.EntityName === 'MJ: AI Agents') {
                    return { Success: true, Results: [{ ID: secAgentId, Name: 'ICF Secondary Agent', Status: 'Active' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);
        const capturedConfigIds: Array<string | null | undefined> = [];
        const runCycleSpy = vi.spyOn(CanonDreamingCycleService.prototype, 'RunCycle').mockImplementation(async (input) => {
            capturedConfigIds.push(input.AIConfigurationID);
            return {
                Executed: true,
                LearningCycleID: 'cyc-l4',
                SamplesProcessed: 0,
                ProposalsGenerated: 0,
                ProposalsFilteredOut: 0,
                TotalCostUSD: 0,
                MaxCostUSD: 1,
                StoppedAtCostCap: false,
                StoppedForUnknownCost: false,
                SampleScanLimitHit: false,
                MaxSampleScanRows: 40,
                CapsHit: [],
                PromptRunIDs: [],
                Outcomes: [],
            };
        });
        try {
            await EnsureProviderScopedAICatalog(secProviderB, claire, true);
            const action = new RunCanonDreamingCycleAction();
            const res = await action.Run({
                Action: { Name: 'Run Canon Dreaming Cycle' } as RunActionParams['Action'],
                ContextUser: claire,
                Provider: secProviderB,
                Filters: [],
                Params: [
                    { Name: 'AgentID', Type: 'Input', Value: secAgentId },
                    { Name: 'AIConfigurationName', Type: 'Input', Value: 'ICF Secondary Config' },
                ],
            });
            expect(res.Success).toBe(true);
            expect(capturedConfigIds).toEqual([secCfgId]);
        } finally {
            runCycleSpy.mockRestore();
            rvSpy.mockRestore();
            instSpy.mockRestore();
        }
    });

    it('19. Round 11 hardening (Opus M2 + Astra M5): maps PROVIDER_MODEL_BINDING_UNSUPPORTED to INVALID_CONFIGURATION and preserves spend/unknown-cost on multi-agent cancel', async () => {
        // 19a. Opus R11-M2: Explicit governance code mapping covers PROVIDER_MODEL_BINDING_UNSUPPORTED and default fallback!
        expect(MapGovernanceErrorToWorkflowCode('PROVIDER_MODEL_BINDING_UNSUPPORTED')).toBe('INVALID_CONFIGURATION');
        expect(MapGovernanceErrorToWorkflowCode('INVALID_CONFIGURATION')).toBe('INVALID_CONFIGURATION');
        expect(MapGovernanceErrorToWorkflowCode('CANCELLED')).toBe('CANCELLED');
        expect(MapGovernanceErrorToWorkflowCode('MODEL_SEPARATION_VIOLATION')).toBe('MODEL_SEPARATION_VIOLATION');
        expect(MapGovernanceErrorToWorkflowCode('ACCESS_DENIED')).toBe('ACCESS_DENIED');
        expect(MapGovernanceErrorToWorkflowCode('NOT_FOUND')).toBe('WORKFLOW_EXECUTION_FAILED');

        // 19b. Astra R11-M5: When agent #2 cancels mid-dispatch with unknown cost during multi-agent dreaming,
        //      BOTH agent #1's spend AND agent #2's unknown-cost flag are preserved on shared state before returning CANCELLED!
        const harness = createRealLearningFlowHarness({ SettingValue: null, IncludeSecondMemoryAgent: true });
        const ctrl = new AbortController();
        let cycleCall = 0;
        harness.DreamingSpy.mockImplementation(async (inp) => {
            cycleCall++;
            if (cycleCall === 1) {
                return {
                    Executed: true,
                    LearningCycleID: LEARNING_CYCLE_ID,
                    SamplesProcessed: 1,
                    ProposalsGenerated: 0,
                    ProposalsFilteredOut: 0,
                    TotalCostUSD: 0.15,
                    MaxCostUSD: 1.0,
                    StoppedAtCostCap: false,
                    StoppedForUnknownCost: false,
                    SampleScanLimitHit: false,
                    MaxSampleScanRows: 40,
                    CapsHit: [],
                    PromptRunIDs: ['pr-ag1'],
                    Outcomes: [],
                };
            }
            ctrl.abort();
            throw new DreamingCycleExecutionError(`Dreaming cancelled mid-dispatch on agent ${inp.AgentID}`, {
                SpentCostUSD: 0.08,
                StoppedForUnknownCost: true,
                PromptRunIDs: ['pr-ag2'],
            });
        });
        try {
            const runner = new DefaultCanonLearningCycleWorkflowRunner();
            const out = await runner.Execute({
                User: harness.Claire,
                Provider: harness.Provider,
                TriggerSource: 'Scheduled',
                MaxCostUSD: 1.0,
                RunMemorySync: false,
                RunAIReview: false,
                RunProvisionalExpiry: false,
                AbortSignal: ctrl.signal,
            });
            expect(out.Success).toBe(false);
            expect(out.ErrorCode).toBe('CANCELLED');
            expect(out.CumulativeSpentUSD).toBeCloseTo(0.23, 5);
            expect(out.StoppedForUnknownCost).toBe(true);
        } finally {
            harness.Restore();
        }
    });

    it('20. Opus R16-M4: dreaming infrastructure error on first agent, last agent, or single agent NEVER blocks Steps 2-5 (review, expiry, finalize) and always ends Success=false / PARTIAL_FAILURE', async () => {
        const makeInfraResult = () => ({
            Executed: false,
            SkippedCode: 'INFRASTRUCTURE_ERROR' as const,
            SkippedReason: 'Dreaming lease table temporarily unavailable.',
            InfrastructureError: true,
            LearningCycleID: null,
            SamplesProcessed: 0,
            ProposalsGenerated: 0,
            ProposalsFilteredOut: 0,
            TotalCostUSD: 0,
            MaxCostUSD: 1.0,
            StoppedAtCostCap: false,
            StoppedForUnknownCost: false,
            SampleScanLimitHit: false,
            MaxSampleScanRows: 40,
            CapsHit: [],
            PromptRunIDs: [],
            Outcomes: [],
        });
        const makeNoOpResult = () => ({
            Executed: false,
            SkippedCode: 'NO_NEW_ACTIVITY' as const,
            SkippedReason: 'No new activity ($0 no-op).',
            LearningCycleID: null,
            SamplesProcessed: 0,
            ProposalsGenerated: 0,
            ProposalsFilteredOut: 0,
            TotalCostUSD: 0,
            MaxCostUSD: 1.0,
            StoppedAtCostCap: false,
            StoppedForUnknownCost: false,
            SampleScanLimitHit: false,
            MaxSampleScanRows: 40,
            CapsHit: [],
            PromptRunIDs: [],
            Outcomes: [],
        });

        const scenarios: Array<{ label: string; twoAgents: boolean; failAtCall: number }> = [
            { label: 'infra error on FIRST agent of two', twoAgents: true, failAtCall: 1 },
            { label: 'infra error on LAST agent of two', twoAgents: true, failAtCall: 2 },
            { label: 'infra error on SINGLE agent', twoAgents: false, failAtCall: 1 },
        ];
        for (const sc of scenarios) {
            const harness = createRealLearningFlowHarness({
                SettingValue: null,
                IncludeSecondMemoryAgent: sc.twoAgents,
            });
            let callNum = 0;
            harness.DreamingSpy.mockImplementation(async () => {
                callNum++;
                return callNum === sc.failAtCall ? makeInfraResult() : makeNoOpResult();
            });
            try {
                const runner = new DefaultCanonLearningCycleWorkflowRunner();
                const out = await runner.Execute({
                    User: harness.Claire,
                    Provider: harness.Provider,
                    TriggerSource: 'Scheduled',
                    MaxCostUSD: 1.0,
                    RunMemorySync: false,
                    RunAIReview: true,
                    RunProvisionalExpiry: true,
                });
                expect(out.Success, sc.label).toBe(false);
                // Steps 2 (Verify & Review), 3 (Provisional Expiry), and 4 (Finalize) MUST all execute!
                expect(harness.ExecutedStepActionNames, sc.label).toContain(
                    AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals,
                );
                expect(harness.ExecutedStepActionNames, sc.label).toContain(
                    AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry,
                );
                expect(harness.ExecutedStepActionNames, sc.label).toContain(
                    AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle,
                );
                expect(out.Payload?.CycleFinalized, sc.label).toBe(true);
                expect(out.Payload?.NeedsStewardReview, sc.label).toBe(true);
                expect(out.ErrorCode, sc.label).toBe('PARTIAL_FAILURE');
            } finally {
                harness.Restore();
            }
        }
    });
});
