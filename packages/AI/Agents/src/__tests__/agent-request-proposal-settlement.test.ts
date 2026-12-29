/**
 * Unit tests for MJAIAgentRequestEntityServer non-waking Canon proposal settlement
 * (Slice 4.2, §5.3, Findings 413, 415, 424).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type AuthorizationInfo,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY,
    CANON_GOVERNANCE_RAISED_BY_USER_KEY,
    CANON_GOVERNANCE_REQUEST_TYPE_IDS,
    CANON_GOVERNANCE_SERVER_CREATED_KEY,
    CANON_INSTANCE_CONFLICT_SCHEMA_KEY,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    CANON_REVIEWER_AGENT_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
    IsServerCreatedCanonGovernanceSchema,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    MJAIAgentRequestEntity,
    PROPOSAL_LEDGER_ENTITY,
    ParseConstraintDisputeSchema,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsInHumanTaskProviderClearScope,
    MarkAgentRequestAnsweredByProvider,
} from '../canon/CanonGovernanceRequestHelpers';
import { AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION } from '../agent-request-human-task';
import * as AgentsPublicIndex from '../index';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';
import { AgentWakeTriggerService } from '../AgentWakeTriggerService';

const GRAPH_ID = '10101010-1010-4010-8010-101010101010';
const PROPOSER_USER_ID = '77777777-7777-4777-8777-777777777777';
const TEST_UI_ROLE_ID = 'aaaa0000-0000-4000-8000-000000000001';
const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', Type: 'Owner', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_ID = '44444444-4444-4444-8444-444444444444';
const REGULAR_AGENT_ID = '99999999-9999-4999-8999-999999999999';
const REGULAR_REQUEST_TYPE_ID = '88888888-8888-4888-8888-888888888888';
const AGENT_REQUESTS_ENTITY_ID = 'ffff6666-6666-4666-8666-666666666666';

const asHuman = <T>(fn: () => Promise<T>): Promise<T> =>
    ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);

function buildAgentRequestEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: AGENT_REQUESTS_ENTITY_ID,
        Name: 'MJ: AI Agent Requests',
        BaseTable: 'AIAgentRequest',
        BaseView: 'vwAIAgentRequests',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityPermissions: [
            { RoleID: TEST_UI_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'f1', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowUpdateAPI: false, AllowsNull: false },
            { ID: 'f2', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'AgentID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'f3', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Agent', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3, AllowUpdateAPI: false, IsVirtual: true, AllowsNull: true },
            { ID: 'f4', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'RequestTypeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 4, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f5', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'RequestType', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 5, AllowUpdateAPI: false, IsVirtual: true, AllowsNull: true },
            { ID: 'f6', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 6, AllowUpdateAPI: true, AllowsNull: false },
            { ID: 'f7', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Request', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 7, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f8', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'RequestForUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 8, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f9', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'OriginatingAgentRunID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 9, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f10', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ResumingAgentRunID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 10, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f11', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'OriginatingTaskID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 11, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f12', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'HumanTaskProvider', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 12, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f13', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'HumanTaskExternalReference', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 13, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f14', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ResponseByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 14, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f15', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Response', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 15, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f16', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Comments', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 16, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f17', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ResponseSchema', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 17, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f18', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ResponseData', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 18, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f19', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'RequestedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Sequence: 19, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f20', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'RespondedAt', Type: 'datetimeoffset', IsPrimaryKey: false, Sequence: 20, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f21', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'ResponseSource', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 21, AllowUpdateAPI: true, AllowsNull: true },
            { ID: 'f22', EntityID: AGENT_REQUESTS_ENTITY_ID, Name: 'Priority', Type: 'int', IsPrimaryKey: false, Sequence: 22, AllowUpdateAPI: true, AllowsNull: true },
        ],
    });
}

const AGENT_REQUEST_ENTITY_INFO = buildAgentRequestEntityInfo();

interface PersistedAgentRequestSnapshot {
    readonly ID: string;
    readonly Status: MJAIAgentRequestEntity['Status'];
    readonly ResponseData: MJAIAgentRequestEntity['ResponseData'];
    readonly Response: MJAIAgentRequestEntity['Response'];
    readonly Comments: MJAIAgentRequestEntity['Comments'];
}

let providerSaveSpy: ReturnType<typeof vi.fn>;
let providerDeleteSpy: ReturnType<typeof vi.fn>;
let savedRequestsById = new Map<string, PersistedAgentRequestSnapshot>();

function querySavedAgentRequests(extraFilter?: string): PersistedAgentRequestSnapshot[] {
    const all = Array.from(savedRequestsById.values());
    if (!extraFilter) {
        return all;
    }
    const idMatch = /\[ID\] = '([^']+)'/i.exec(extraFilter);
    if (!idMatch) {
        return all;
    }
    const targetId = idMatch[1];
    return all.filter((r) => UUIDsEqual(r.ID, targetId));
}

function attachRealProviderPersistence(provider: IMetadataProvider): IMetadataProvider {
    const p = provider as unknown as Record<string, unknown>;
    if (!Array.isArray(p.Entities)) {
        p.Entities = [AGENT_REQUEST_ENTITY_INFO];
    }
    if (typeof p.GetEntityObject !== 'function') {
        p.GetEntityObject = async (entityName: string) => {
            throw new Error(`Unexpected GetEntityObject('${entityName}')`);
        };
    }
    if (typeof p.RunViews !== 'function' && typeof p.RunView === 'function') {
        const rvFn = p.RunView as (params: RunViewParams, user?: UserInfo) => Promise<unknown>;
        p.RunViews = async (paramsList: RunViewParams[], user?: UserInfo) =>
            Promise.all(paramsList.map((params) => rvFn(params, user)));
    }
    if (typeof p.Save !== 'function') {
        p.Save = async (entity: BaseEntity) => {
            providerSaveSpy(entity);
            if (entity instanceof MJAIAgentRequestEntity && entity.ID) {
                savedRequestsById.set(entity.ID, {
                    ID: entity.ID,
                    Status: entity.Status,
                    ResponseData: entity.ResponseData ?? null,
                    Response: entity.Response ?? null,
                    Comments: entity.Comments ?? null,
                });
            }
            return entity.GetAll();
        };
    }
    if (typeof p.Delete !== 'function') {
        p.Delete = async (entity: BaseEntity) => {
            providerDeleteSpy(entity);
            return true;
        };
    }
    if (!p.ProviderType) {
        p.ProviderType = 'Database';
    }
    return provider;
}

async function makeRequest(overrides: {
    Status: MJAIAgentRequestEntity['Status'];
    OldStatus?: MJAIAgentRequestEntity['Status'] | null;
    IsSaved?: boolean;
    AgentID?: string;
    OldAgentID?: string | null;
    Agent?: string | null;
    RequestTypeID?: string | null;
    OldRequestTypeID?: string | null;
    RequestType?: string | null;
    Request?: string | null;
    OldRequest?: string | null;
    RequestForUserID?: string | null;
    OldRequestForUserID?: string | null;
    OriginatingAgentRunID?: string | null;
    ResponseSchema?: string | null;
    OldResponseSchema?: string | null;
    ResponseData?: string | null;
    Response?: string | null;
    Comments?: string | null;
    HumanTaskProvider?: string | null;
    OldHumanTaskProvider?: string | null;
    ContextCurrentUser?: UserInfo | null;
    Provider: IMetadataProvider;
}): Promise<MJAIAgentRequestEntityServer> {
    const provider = attachRealProviderPersistence(overrides.Provider);
    const req = new MJAIAgentRequestEntityServer(AGENT_REQUEST_ENTITY_INFO, provider);
    const agentId = overrides.AgentID ?? CANON_REVIEWER_AGENT_ID;
    const reqTypeId = overrides.RequestTypeID !== undefined ? overrides.RequestTypeID : LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID;
    const reqText = overrides.Request !== undefined ? overrides.Request : 'Canon proposal review required.';
    const reqForUser = overrides.RequestForUserID !== undefined ? overrides.RequestForUserID : null;
    const respSchema = overrides.ResponseSchema ?? null;
    const isSaved = overrides.IsSaved ?? true;
    const oldStatus = overrides.OldStatus !== undefined ? overrides.OldStatus : 'Requested';
    const oldAgentId = overrides.OldAgentID !== undefined ? overrides.OldAgentID : agentId;
    const oldReqTypeId = overrides.OldRequestTypeID !== undefined ? overrides.OldRequestTypeID : reqTypeId;
    const oldReqText = overrides.OldRequest !== undefined ? overrides.OldRequest : reqText;
    const oldReqForUser = overrides.OldRequestForUserID !== undefined ? overrides.OldRequestForUserID : reqForUser;
    const oldRespSchema = overrides.OldResponseSchema !== undefined ? overrides.OldResponseSchema : respSchema;
    const humanTaskProv = overrides.HumanTaskProvider ?? null;
    const oldHumanTaskProv = overrides.OldHumanTaskProvider !== undefined ? overrides.OldHumanTaskProvider : humanTaskProv;
    const user = overrides.ContextCurrentUser !== undefined ? overrides.ContextCurrentUser : OWNER_USER;
    req.ContextCurrentUser = user ?? undefined;

    if (!isSaved) {
        req.NewRecord();
        req.ID = REQUEST_ID;
        req.AgentID = agentId;
        req.RequestTypeID = reqTypeId;
        req.Status = overrides.Status;
        req.Request = reqText;
        req.RequestForUserID = reqForUser;
        req.OriginatingAgentRunID = overrides.OriginatingAgentRunID ?? null;
        req.ResumingAgentRunID = null;
        req.OriginatingTaskID = null;
        req.HumanTaskProvider = humanTaskProv;
        req.ResponseByUserID = null;
        req.Response = overrides.Response !== undefined ? overrides.Response : null;
        req.Comments = overrides.Comments ?? null;
        req.ResponseSchema = respSchema;
        req.ResponseData = overrides.ResponseData ?? null;
        return req;
    }

    // Load persisted ("OldValue") snapshot through real BaseEntity.LoadFromData(), then apply edits
    // through real property setters so EntityField.Dirty, OldValue, and BaseEntity.Save() run cleanly!
    await req.LoadFromData({
        ID: REQUEST_ID,
        AgentID: oldAgentId,
        Agent: overrides.Agent !== undefined ? overrides.Agent : 'Canon Reviewer',
        RequestTypeID: oldReqTypeId,
        RequestType: overrides.RequestType !== undefined ? overrides.RequestType : null,
        Status: oldStatus ?? 'Requested',
        Request: oldReqText,
        RequestForUserID: oldReqForUser,
        OriginatingAgentRunID: overrides.OriginatingAgentRunID ?? null,
        ResumingAgentRunID: null,
        OriginatingTaskID: null,
        HumanTaskProvider: oldHumanTaskProv,
        ResponseByUserID: null,
        Response: null,
        Comments: null,
        ResponseSchema: oldRespSchema,
        ResponseData: null,
    });
    if (agentId !== oldAgentId) req.AgentID = agentId;
    if (reqTypeId !== oldReqTypeId) req.RequestTypeID = reqTypeId;
    if (overrides.Status !== (oldStatus ?? 'Requested')) req.Status = overrides.Status;
    if (reqText !== oldReqText) req.Request = reqText;
    if (reqForUser !== oldReqForUser) req.RequestForUserID = reqForUser;
    if (respSchema !== oldRespSchema) req.ResponseSchema = respSchema;
    if (humanTaskProv !== oldHumanTaskProv) req.HumanTaskProvider = humanTaskProv;
    if (overrides.Response !== undefined) {
        req.Response = overrides.Response;
    } else if (overrides.Status !== (oldStatus ?? 'Requested')) {
        req.Response = 'Rejected by steward';
    }
    if (overrides.ResponseData !== undefined) req.ResponseData = overrides.ResponseData;
    if (overrides.Comments !== undefined) req.Comments = overrides.Comments;
    return req;
}

describe('MJAIAgentRequestEntityServer — non-waking Canon proposal settlement (Slice 4.2, Findings 413, 415, 424, 503)', () => {
    let wakeResolutionSpy: ReturnType<typeof vi.spyOn>;
    let wakeIncomingSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(OWNER_USER);
        providerSaveSpy = vi.fn();
        providerDeleteSpy = vi.fn();
        savedRequestsById = new Map<string, PersistedAgentRequestSnapshot>();
        wakeResolutionSpy = vi.spyOn(AgentWakeTriggerService.Instance, 'TriggerWakeOnAgentRequestResolution').mockResolvedValue({
            triggered: false,
            resultCode: 'SKIPPED_NOT_APPLICABLE',
            reason: 'mock',
            routineID: null,
            targetUserID: null,
            targetAgentID: null,
            workstreamKey: null,
            nextRunAtISO: null,
        });
        wakeIncomingSpy = vi.spyOn(AgentWakeTriggerService.Instance, 'TriggerWakeOnIncomingInterAgentRequest').mockResolvedValue({
            triggered: false,
            resultCode: 'SKIPPED_NOT_APPLICABLE',
            reason: 'mock',
            routineID: null,
            targetUserID: null,
            targetAgentID: null,
            workstreamKey: null,
            nextRunAtISO: null,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('synchronously rejects linked proposal & graph concept on Rejected without waking or resuming any agent', async () => {
        const conceptState = { ID: CONCEPT_ID, GraphID: GRAPH_ID, Status: 'Proposed' as string };
        const proposalState = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval' as string,
            UserID: PROPOSER_USER_ID,
            ApprovalRequestID: REQUEST_ID,
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, proposedByUserId: PROPOSER_USER_ID }),
            HumanOverruleReason: null as string | null,
            Save: async () => true,
        };
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => undefined,
                Rollback: async () => undefined,
            }),
            EntityByName: (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: 'e-concepts', Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: 'e-graphs', Name: name }
                      : undefined,
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [proposalState], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: AI Agent Requests') {
                    const persisted = querySavedAgentRequests(params.ExtraFilter);
                    return { Success: true, Results: persisted, RowCount: persisted.length, TotalRowCount: persisted.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === PROPOSAL_LEDGER_ENTITY) {
                    return {
                        ...proposalState,
                        InnerLoad: async (_key: CompositeKey) => true,
                        Save: async function (this: { Status: string }) {
                            proposalState.Status = this.Status;
                            return true;
                        },
                        LatestResult: null,
                    };
                }
                if (entityName === 'MJ: Graph Concepts') {
                    return {
                        ...conceptState,
                        InnerLoad: async (_key: CompositeKey) => true,
                        Save: async function (this: { Status: string }) {
                            conceptState.Status = this.Status;
                            return true;
                        },
                        LatestResult: null,
                    };
                }
                throw new Error(`Unexpected entity ${entityName}`);
            },
        } as unknown as IMetadataProvider;

        // Even if OriginatingAgentRunID were erroneously set, Canon proposal settlement NEVER resumes an agent!
        const req = await makeRequest({
            Status: 'Rejected',
            OldStatus: 'Requested',
            OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
            Provider: provider,
        });
        const resumeSpy = vi.spyOn(req as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();

        const saved = await asHuman(() => req.Save());
        expect(saved).toBe(true);
        expect(providerSaveSpy).toHaveBeenCalledTimes(1);
        expect(proposalState.Status).toBe('Rejected');
        expect(conceptState.Status).toBe('Rejected');
        expect(resumeSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
        expect(wakeIncomingSpy).not.toHaveBeenCalled();
    });

    it('Finding 413: a non-Canon request carrying canonProposalSettlement in ResponseSchema (or spoofed names) STILL resumes its agent', async () => {
        const runViewSpy = vi.fn();
        const provider = { RunView: runViewSpy } as unknown as IMetadataProvider;
        const req = await makeRequest({
            Status: 'Responded',
            OldStatus: 'Requested',
            AgentID: REGULAR_AGENT_ID,
            Agent: 'Canon Reviewer', // Spoofed name must be ignored
            RequestTypeID: REGULAR_REQUEST_TYPE_ID,
            RequestType: 'Learning Cycle Proposal Approval', // Spoofed name must be ignored
            OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
            ResponseSchema: JSON.stringify({
                [CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY]: {
                    proposalId: PROPOSAL_ID,
                    proposalType: 'Create Canon Concept',
                    graphId: GRAPH_ID,
                },
            }),
            Provider: provider,
        });
        const resumeSpy = vi.spyOn(req as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();

        const saved = await asHuman(() => req.Save());
        expect(saved).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(resumeSpy).toHaveBeenCalledTimes(1);
    });

    it('Finding 415 & 424: refuses missing ContextCurrentUser, non-human boundary, unmapped Responded free text, Found=false, and thrown errors — rolling back and returning false with LatestResult', async () => {
        let commits = 0;
        let rollbacks = 0;
        const makeTxProvider = (proposals: unknown[], throwOnRunView = false): IMetadataProvider =>
            ({
                SupportsEntityTransactions: true,
                BeginEntityTransaction: async () => ({
                    IsNested: false,
                    Commit: async () => { commits++; },
                    Rollback: async () => { rollbacks++; },
                }),
                EntityByName: () => undefined,
                RunView: async () => {
                    if (throwOnRunView) {
                        throw new Error('DB connection lost');
                    }
                    return { Success: true, Results: proposals, RowCount: proposals.length, TotalRowCount: proposals.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                },
            }) as unknown as IMetadataProvider;

        // 1. Missing ContextCurrentUser -> false with LatestResult
        const noUserReq = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            ContextCurrentUser: null,
            Provider: makeTxProvider([]),
        });
        expect(await asHuman(() => noUserReq.Save())).toBe(false);
        expect(noUserReq.LatestResult?.Message).toContain('ContextCurrentUser');
        expect(providerSaveSpy).not.toHaveBeenCalled();

        // 2. Outside direct client CRUD boundary (simulating an agent updating its own request, 424) -> false + ResponseByUserID = null
        const agentReq = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            Provider: makeTxProvider([]),
        });
        expect(await agentReq.Save()).toBe(false);
        expect(agentReq.ResponseByUserID).toBeNull();
        expect(agentReq.LatestResult?.Message).toContain('direct human client request');

        // 3. Found = false (no proposal linked by ApprovalRequestID) -> rolls back, returns false, never throws
        commits = 0;
        rollbacks = 0;
        const unlinkedReq = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            Provider: makeTxProvider([]),
        });
        expect(await asHuman(() => unlinkedReq.Save())).toBe(false);
        expect(commits).toBe(0);
        expect(rollbacks).toBe(1);
        expect(unlinkedReq.LatestResult?.Message).toContain('ApprovalRequestID');

        // 4. Free-text Responded that does not map to a settlement decision -> rolls back, returns false
        commits = 0;
        rollbacks = 0;
        const unmappedReq = await makeRequest({
            Status: 'Responded',
            OldStatus: 'Requested',
            Response: 'Sounds interesting, let me think about it',
            ResponseData: null,
            Provider: makeTxProvider([
                {
                    ID: PROPOSAL_ID,
                    ProposalType: 'Create Canon Concept',
                    Status: 'Awaiting Approval',
                    ApprovalRequestID: REQUEST_ID,
                    ProposedPayload: JSON.stringify({ graphId: GRAPH_ID }),
                },
            ]),
        });
        expect(await asHuman(() => unmappedReq.Save())).toBe(false);
        expect(commits).toBe(0);
        expect(rollbacks).toBe(1);
        expect(unmappedReq.LatestResult?.Message).toContain('did not map to a settlement decision');

        // 5. Thrown exception inside settlement -> rolls back, populates LatestResult, returns false (never throws)
        commits = 0;
        rollbacks = 0;
        const throwingReq = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            Provider: makeTxProvider([], true),
        });
        expect(await asHuman(() => throwingReq.Save())).toBe(false);
        expect(commits).toBe(0);
        expect(rollbacks).toBe(1);
        expect(throwingReq.LatestResult?.Message).toContain('DB connection lost');
    });

    it('never triggers incoming wake when creating a new Canon proposal review request inside server create scope and stamps serverCreated + raisedByUserId', async () => {
        const provider = { RunView: vi.fn() } as unknown as IMetadataProvider;
        const req = await makeRequest({
            Status: 'Requested',
            OldStatus: null,
            IsSaved: false,
            Provider: provider,
        });

        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: OWNER_USER.ID,
            },
            () => req.Save(),
        );
        expect(saved).toBe(true);
        expect(IsServerCreatedCanonGovernanceSchema(req.ResponseSchema)).toBe(true);
        expect(JSON.parse(req.ResponseSchema ?? '{}')[CANON_GOVERNANCE_RAISED_BY_USER_KEY]).toBe(OWNER_USER.ID);
        expect(wakeIncomingSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
    });

    it('never wakes an agent or queries the proposal ledger when answering a D69 Canon Judged Precision Audit request', async () => {
        const runViewSpy = vi.fn();
        const provider = { RunView: runViewSpy } as unknown as IMetadataProvider;
        const req = await makeRequest({
            Status: 'Responded',
            OldStatus: 'Requested',
            RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
            Provider: provider,
        });
        const resumeSpy = vi.spyOn(req as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();

        const saved = await asHuman(() => req.Save());
        expect(saved).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(resumeSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
    });

    it('Finding 450: refuses reclassification, self-assignment, direct cancellation, text/schema rewrite, and Canceled->Approved without settlement', async () => {
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
            EntityByName: () => undefined,
            RunView: vi.fn(),
        } as unknown as IMetadataProvider;
        const regularUser = { ID: '66666666-6666-4666-8666-666666666666', Name: 'Caller', Type: 'User', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;

        // 1. Reclassifying an ordinary request into the Canon governance branch on update -> REFUSED
        const reclassified = await makeRequest({
            Status: 'Requested',
            OldStatus: 'Requested',
            AgentID: CANON_REVIEWER_AGENT_ID,
            OldAgentID: REGULAR_AGENT_ID,
            RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
            OldRequestTypeID: REGULAR_REQUEST_TYPE_ID,
            ContextCurrentUser: regularUser,
            Provider: provider,
        });
        expect(await asHuman(() => reclassified.Save())).toBe(false);
        expect(reclassified.LatestResult?.Message).toContain('reclassified');

        // 2. Self-assignment (RequestForUserID: null -> user.ID) on a saved Canon governance request -> REFUSED
        const selfAssigned = await makeRequest({
            Status: 'Requested',
            OldStatus: 'Requested',
            RequestForUserID: regularUser.ID,
            OldRequestForUserID: null,
            ContextCurrentUser: regularUser,
            Provider: provider,
        });
        expect(await asHuman(() => selfAssigned.Save())).toBe(false);
        expect(selfAssigned.LatestResult?.Message).toContain('RequestForUserID');

        // 3. Direct cancellation (Requested -> Canceled) outside withdraw scope -> REFUSED; inside withdraw scope -> ALLOWED
        const canceledDirectly = await makeRequest({
            Status: 'Canceled',
            OldStatus: 'Requested',
            ContextCurrentUser: OWNER_USER,
            Provider: provider,
        });
        expect(await asHuman(() => canceledDirectly.Save())).toBe(false);
        expect(canceledDirectly.LatestResult?.Message).toContain('cannot be canceled');

        const withdrawnInScope = await makeRequest({
            Status: 'Canceled',
            OldStatus: 'Requested',
            ContextCurrentUser: OWNER_USER,
            Provider: provider,
        });
        const withdrawnResult = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: OWNER_USER.ID,
                targetRecordId: REQUEST_ID,
            },
            () => withdrawnInScope.Save(),
        );
        expect(withdrawnResult).toBe(true);

        // 4. Text / schema rewrite (Request or ResponseSchema mutated after create) -> REFUSED
        const rewrittenText = await makeRequest({
            Status: 'Requested',
            OldStatus: 'Requested',
            Request: 'Approve transferring admin ownership!',
            OldRequest: 'Canon proposal review required.',
            ContextCurrentUser: OWNER_USER,
            Provider: provider,
        });
        expect(await asHuman(() => rewrittenText.Save())).toBe(false);
        expect(rewrittenText.LatestResult?.Message).toContain('Request');

        const rewrittenSchema = await makeRequest({
            Status: 'Requested',
            OldStatus: 'Requested',
            ResponseSchema: '{"tampered":true}',
            OldResponseSchema: null,
            ContextCurrentUser: OWNER_USER,
            Provider: provider,
        });
        expect(await asHuman(() => rewrittenSchema.Save())).toBe(false);
        expect(rewrittenSchema.LatestResult?.Message).toContain('ResponseSchema');

        // 5. Canceled -> Approved without settlement -> REFUSED (never reaches provider.Save!)
        providerSaveSpy.mockClear();
        const resurrected = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Canceled',
            ContextCurrentUser: OWNER_USER,
            Provider: provider,
        });
        expect(await asHuman(() => resurrected.Save())).toBe(false);
        expect(resurrected.LatestResult?.Message).toContain('no longer Requested');
        expect(providerSaveSpy).not.toHaveBeenCalled();
    });

    it('Finding 452 & 463: refuses non-transactional provider on settlement, and settles verified human-task provider response via internal server scope', async () => {
        const nonTxProvider = {
            EntityByName: () => undefined,
            RunView: vi.fn(),
        } as unknown as IMetadataProvider;
        const nonTxReq = await makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            Provider: nonTxProvider,
        });
        expect(await asHuman(() => nonTxReq.Save())).toBe(false);
        expect(nonTxReq.LatestResult?.Message).toContain('entity-transaction-capable provider');

        // Verified human-task provider response settles outside client CRUD boundary via server-only scope
        const conceptState = { ID: CONCEPT_ID, GraphID: GRAPH_ID, Status: 'Proposed' as string };
        const proposalState = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval' as string,
            UserID: PROPOSER_USER_ID,
            ApprovalRequestID: REQUEST_ID,
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, proposedByUserId: PROPOSER_USER_ID }),
            HumanOverruleReason: null as string | null,
            Save: async () => true,
        };
        const txProvider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
            EntityByName: (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: 'e-concepts', Name: name }
                    : name === 'MJ: Graphs'
                      ? { ID: 'e-graphs', Name: name }
                      : undefined,
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [proposalState], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: AI Agent Requests') {
                    const persisted = querySavedAgentRequests(params.ExtraFilter);
                    return { Success: true, Results: persisted, RowCount: persisted.length, TotalRowCount: persisted.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async (entityName: string) => {
                if (entityName === PROPOSAL_LEDGER_ENTITY) {
                    return { ...proposalState, InnerLoad: async () => true, Save: async function (this: { Status: string }) { proposalState.Status = this.Status; return true; }, LatestResult: null };
                }
                return { ...conceptState, InnerLoad: async () => true, Save: async function (this: { Status: string }) { conceptState.Status = this.Status; return true; }, LatestResult: null };
            },
        } as unknown as IMetadataProvider;

        UserCache.Instance.SetUsers([OWNER_USER]);
        const providerReq = await makeRequest({
            Status: 'Rejected',
            OldStatus: 'Requested',
            HumanTaskProvider: 'slack-approvals',
            Provider: txProvider,
        });
        MarkAgentRequestAnsweredByProvider(providerReq, 'slack-approvals', OWNER_USER.ID);
        expect(await providerReq.Save()).toBe(true);
        expect(proposalState.Status).toBe('Rejected');
        expect(conceptState.Status).toBe('Rejected');
        UserCache.Instance.SetUsers([]);
    });

    describe('Slice 4.5 / D62: owner-first conflict routing & steward dispute escalation', () => {
        const INSTANCE_AGENT_ID = 'aaaa1111-1111-4111-8111-111111111111';
        const INSTANCE_OWNER_ID = 'bbbb2222-2222-4222-8222-222222222222';
        const OTHER_USER_ID = 'cccc3333-3333-4333-8333-333333333333';
        const STEWARD_USER_ID = 'dddd4444-4444-4444-8444-444444444444';
        const STEWARD_ROLE_ID = 'eeee5555-5555-4555-8555-555555555555';

        const instanceOwnerUser = { ID: INSTANCE_OWNER_ID, Name: 'Alice Owner', Type: 'User', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;
        const otherUser = { ID: OTHER_USER_ID, Name: 'Bob NonOwner', Type: 'User', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;
        const stewardUser = {
            ID: STEWARD_USER_ID,
            Name: 'Carol Steward',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }, { RoleID: STEWARD_ROLE_ID, Role: 'Canon Steward' }],
        } as unknown as UserInfo;

        const conflictResponseSchema = JSON.stringify({
            type: 'object',
            properties: { decision: { type: 'string', enum: ['acknowledge', 'update_instance', 'dispute'] }, reason: { type: 'string' } },
            [CANON_INSTANCE_CONFLICT_SCHEMA_KEY]: {
                instanceAgentId: INSTANCE_AGENT_ID,
                instanceAgentName: 'Alice Assistant',
                ownerUserId: INSTANCE_OWNER_ID,
                constraintKind: 'GraphConcept',
                constraintId: CONCEPT_ID,
                constraintTitle: 'No Unredacted PII Export',
                graphId: GRAPH_ID,
                sourcePhase: 'Runtime',
            },
        });

        function makeDisputeProvider(savedDisputes: Array<Record<string, unknown>>, authorizations: AuthorizationInfo[] = []): IMetadataProvider {
            let nextDisputeId = 1;
            const reqEntity = { ID: 'ffff6666-6666-4666-8666-666666666666', Name: 'MJ: AI Agent Requests', Fields: [] };
            return {
                SupportsEntityTransactions: true,
                BeginEntityTransaction: async () => ({
                    IsNested: false,
                    Commit: async () => undefined,
                    Rollback: async () => undefined,
                }),
                Authorizations: authorizations,
                EntityByName: (name: string) => (name.toLowerCase() === 'mj: ai agent requests' ? reqEntity : undefined),
                RunView: async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: AI Agent Requests') {
                        const open = savedDisputes.filter((d) => d.Status === 'Requested');
                        return { Success: true, Results: open, RowCount: open.length, TotalRowCount: open.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                },
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: AI Agent Requests') {
                        const rec: Record<string, unknown> = {
                            ID: `dddd0000-0000-4000-8000-${String(nextDisputeId++).padStart(12, '0')}`,
                            NewRecord: () => {},
                            Save: async () => {
                                savedDisputes.push({ ...rec });
                                return true;
                            },
                        };
                        return rec as unknown as MJAIAgentRequestEntity;
                    }
                    throw new Error(`Unexpected entity ${entityName}`);
                },
            } as unknown as IMetadataProvider;
        }

        it('owner acknowledge / update_instance saves cleanly with 0 steward requests and never wakes an agent', async () => {
            const savedDisputes: Array<Record<string, unknown>> = [];
            const provider = makeDisputeProvider(savedDisputes);

            for (const decision of ['acknowledge', 'update_instance'] as const) {
                const req = await makeRequest({
                    Status: 'Responded',
                    OldStatus: 'Requested',
                    RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
                    RequestForUserID: INSTANCE_OWNER_ID,
                    OldRequestForUserID: INSTANCE_OWNER_ID,
                    OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
                    ResponseSchema: conflictResponseSchema,
                    OldResponseSchema: conflictResponseSchema,
                    ResponseData: JSON.stringify({ decision }),
                    ContextCurrentUser: instanceOwnerUser,
                    Provider: provider,
                });
                const resumeSpy = vi.spyOn(req as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();

                expect(await req.Save()).toBe(true);
                expect(savedDisputes).toHaveLength(0);
                expect(resumeSpy).not.toHaveBeenCalled();
                expect(wakeResolutionSpy).not.toHaveBeenCalled();
                expect(wakeIncomingSpy).not.toHaveBeenCalled();
            }
        });

        it('owner dispute raises 1 deduplicated steward dispute request in the same transaction and never wakes an agent', async () => {
            const savedDisputes: Array<Record<string, unknown>> = [];
            const provider = makeDisputeProvider(savedDisputes);

            const makeDisputeAnswer = () =>
                makeRequest({
                    Status: 'Responded',
                    OldStatus: 'Requested',
                    RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
                    RequestForUserID: INSTANCE_OWNER_ID,
                    OldRequestForUserID: INSTANCE_OWNER_ID,
                    OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
                    ResponseSchema: conflictResponseSchema,
                    OldResponseSchema: conflictResponseSchema,
                    ResponseData: JSON.stringify({ decision: 'dispute', reason: 'Regional compliance allows masked IDs' }),
                    ContextCurrentUser: instanceOwnerUser,
                    Provider: provider,
                });

            const req1 = await makeDisputeAnswer();
            const resumeSpy = vi.spyOn(req1 as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();
            expect(await req1.Save()).toBe(true);
            expect(savedDisputes).toHaveLength(1);
            expect(savedDisputes[0].RequestTypeID).toBe(CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID);
            expect(savedDisputes[0].RequestForUserID).toBeNull();
            expect(savedDisputes[0].AgentID).toBe(CANON_REVIEWER_AGENT_ID);
            expect(savedDisputes[0].OriginatingAgentRunID).toBeNull();
            const parsedDispute = ParseConstraintDisputeSchema(String(savedDisputes[0].ResponseSchema));
            expect(parsedDispute?.conflictRequestId).toBe(REQUEST_ID);
            expect(parsedDispute?.ownerUserId).toBe(INSTANCE_OWNER_ID);
            expect(parsedDispute?.constraintId).toBe(CONCEPT_ID);
            expect(parsedDispute?.graphId).toBe(GRAPH_ID);
            expect(parsedDispute?.disputeReason).toBe('Regional compliance allows masked IDs');
            expect(resumeSpy).not.toHaveBeenCalled();
            expect(wakeResolutionSpy).not.toHaveBeenCalled();

            // Deduplication: a second dispute for the same conflictRequestId creates 0 additional rows
            const req2 = await makeDisputeAnswer();
            expect(await req2.Save()).toBe(true);
            expect(savedDisputes).toHaveLength(1);
        });

        it('refuses non-owner responding to a Canon Instance Constraint Conflict request', async () => {
            const savedDisputes: Array<Record<string, unknown>> = [];
            const provider = makeDisputeProvider(savedDisputes);
            providerSaveSpy.mockClear();

            const nonOwnerReq = await makeRequest({
                Status: 'Responded',
                OldStatus: 'Requested',
                RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
                RequestForUserID: INSTANCE_OWNER_ID,
                OldRequestForUserID: INSTANCE_OWNER_ID,
                ResponseSchema: conflictResponseSchema,
                OldResponseSchema: conflictResponseSchema,
                ResponseData: JSON.stringify({ decision: 'dispute', reason: 'Attempted hijack' }),
                ContextCurrentUser: otherUser,
                Provider: provider,
            });
            expect(await nonOwnerReq.Save()).toBe(false);
            expect(nonOwnerReq.LatestResult?.Message).toContain('instance owner');
            expect(providerSaveSpy).not.toHaveBeenCalled();
            expect(savedDisputes).toHaveLength(0);
        });

        it('enforces steward approval gate & blocks self-approval on Canon Constraint Dispute Review (graph-scoped and note-scoped) without waking any agent', async () => {
            const graphDisputeSchema = JSON.stringify({
                [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                    conflictRequestId: REQUEST_ID,
                    instanceAgentId: INSTANCE_AGENT_ID,
                    instanceAgentName: 'Alice Assistant',
                    ownerUserId: INSTANCE_OWNER_ID,
                    constraintKind: 'GraphConcept',
                    constraintId: CONCEPT_ID,
                    constraintTitle: 'No Unredacted PII Export',
                    graphId: GRAPH_ID,
                    disputeReason: 'Needs regional exception',
                },
            });
            const noteDisputeSchema = JSON.stringify({
                [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                    conflictRequestId: REQUEST_ID,
                    instanceAgentId: INSTANCE_AGENT_ID,
                    instanceAgentName: 'Alice Assistant',
                    ownerUserId: INSTANCE_OWNER_ID,
                    constraintKind: 'AgentNote',
                    constraintId: CONCEPT_ID,
                    constraintTitle: null,
                    graphId: null,
                    disputeReason: 'Canonical note needs update',
                },
            });
            const globalApproveAuth = [
                {
                    ID: 'auth-1',
                    Name: GRAPH_APPROVE_EDGES_AUTHORIZATION,
                    IsActive: true,
                    Roles: [{ RoleID: STEWARD_ROLE_ID, Type: 'Allow' }],
                    UserCanExecute: (u: UserInfo) => u.UserRoles?.some((r) => r.RoleID === STEWARD_ROLE_ID) ?? false,
                },
            ] as unknown as AuthorizationInfo[];

            const provider = makeDisputeProvider([], globalApproveAuth);
            const canApproveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph');

            // 1. Disputing instance owner cannot self-approve their own dispute (even if they had graph Approve)
            canApproveSpy.mockResolvedValue(true);
            providerSaveSpy.mockClear();
            const selfApproveReq = await makeRequest({
                Status: 'Approved',
                OldStatus: 'Requested',
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                OldRequestForUserID: null,
                ResponseSchema: graphDisputeSchema,
                OldResponseSchema: graphDisputeSchema,
                ContextCurrentUser: instanceOwnerUser,
                Provider: provider,
            });
            expect(await selfApproveReq.Save()).toBe(false);
            expect(selfApproveReq.LatestResult?.Message).toContain('cannot resolve or self-approve');
            expect(providerSaveSpy).not.toHaveBeenCalled();

            // 2. Non-steward without Approve on schema.graphId is refused
            canApproveSpy.mockResolvedValue(false);
            const unauthGraphReq = await makeRequest({
                Status: 'Approved',
                OldStatus: 'Requested',
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                OldRequestForUserID: null,
                ResponseSchema: graphDisputeSchema,
                OldResponseSchema: graphDisputeSchema,
                ContextCurrentUser: otherUser,
                Provider: provider,
            });
            expect(await unauthGraphReq.Save()).toBe(false);
            expect(unauthGraphReq.LatestResult?.Message).toContain('lacks Approve permission');

            // 3. Authorized graph steward succeeds without waking any agent
            canApproveSpy.mockResolvedValue(true);
            const stewardGraphReq = await makeRequest({
                Status: 'Responded',
                OldStatus: 'Requested',
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                OldRequestForUserID: null,
                OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
                ResponseSchema: graphDisputeSchema,
                OldResponseSchema: graphDisputeSchema,
                ContextCurrentUser: stewardUser,
                Provider: provider,
            });
            const resumeSpy = vi.spyOn(stewardGraphReq as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();
            expect(await stewardGraphReq.Save()).toBe(true);
            expect(resumeSpy).not.toHaveBeenCalled();
            expect(wakeResolutionSpy).not.toHaveBeenCalled();

            // 4. Non-graph-scoped note dispute: user without global 'Graph: Approve Edges' refused; steward with global auth allowed
            const unauthNoteReq = await makeRequest({
                Status: 'Approved',
                OldStatus: 'Requested',
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                OldRequestForUserID: null,
                ResponseSchema: noteDisputeSchema,
                OldResponseSchema: noteDisputeSchema,
                ContextCurrentUser: otherUser,
                Provider: provider,
            });
            expect(await unauthNoteReq.Save()).toBe(false);
            expect(unauthNoteReq.LatestResult?.Message).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

            const globalStewardNoteReq = await makeRequest({
                Status: 'Approved',
                OldStatus: 'Requested',
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                OldRequestForUserID: null,
                ResponseSchema: noteDisputeSchema,
                OldResponseSchema: noteDisputeSchema,
                ContextCurrentUser: stewardUser,
                Provider: provider,
            });
            expect(await globalStewardNoteReq.Save()).toBe(true);
            expect(wakeResolutionSpy).not.toHaveBeenCalled();
        });
    });

    describe('Wave 4 Review 5 request security (Findings 476, 483, 494)', () => {
        const SYSTEM_USER = { ID: UserCache.Instance.SYSTEM_USER_ID, Name: 'System', Type: 'System', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;
        const NON_APPROVER_ID = '51515151-5151-4515-8515-515151515151';
        const APPROVER_ID = '61616161-6161-4616-8616-616161616161';
        const APPROVER_ROLE_ID = '71717171-7171-4717-8717-717171717171';
        const NON_APPROVER_USER = { ID: NON_APPROVER_ID, Name: 'UI User', Type: 'User', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }] } as unknown as UserInfo;
        const APPROVER_USER = { ID: APPROVER_ID, Name: 'Graph Steward', Type: 'User', IsActive: true, UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }, { RoleID: APPROVER_ROLE_ID, Role: 'Canon Steward' }] } as unknown as UserInfo;

        afterEach(() => { UserCache.Instance.SetUsers([]); });

        it('Finding 476 & 494: refuses Delete() on all 5 Canon governance families, freezes HumanTaskProvider, hides MarkAnsweredByProvider, and gates D69 audit responses', async () => {
            const provider = { Authorizations: [], EntityByName: () => undefined, RunView: vi.fn() } as unknown as IMetadataProvider;
            expect('MarkAnsweredByProvider' in MJAIAgentRequestEntityServer.prototype).toBe(false);
            expect('MarkAnsweredByProvider' in AgentsPublicIndex).toBe(false);
            expect('MarkAgentRequestAnsweredByProvider' in AgentsPublicIndex).toBe(false);

            for (const reqTypeId of [
                LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
                CANON_AUDIT_REQUEST_TYPE_ID, CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID, CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
            ]) {
                const req = await makeRequest({
                    Status: 'Requested', RequestTypeID: REGULAR_REQUEST_TYPE_ID, OldRequestTypeID: reqTypeId,
                    AgentID: REGULAR_AGENT_ID, OldAgentID: CANON_REVIEWER_AGENT_ID, Provider: provider,
                });
                expect(await req.Delete()).toBe(false);
                expect(req.LatestResult?.Message).toContain('cannot be deleted');
            }
            expect(providerDeleteSpy).not.toHaveBeenCalled();

            const regularReq = await makeRequest({
                Status: 'Requested', RequestTypeID: REGULAR_REQUEST_TYPE_ID, OldRequestTypeID: REGULAR_REQUEST_TYPE_ID,
                AgentID: REGULAR_AGENT_ID, OldAgentID: REGULAR_AGENT_ID, Provider: provider,
            });
            expect(await regularReq.Delete()).toBe(true);
            expect(providerDeleteSpy).toHaveBeenCalledTimes(1);

            const mutatedProviderReq = await makeRequest({
                Status: 'Requested', OldStatus: 'Requested', HumanTaskProvider: 'spoofed-provider',
                OldHumanTaskProvider: 'slack-approvals', Provider: provider,
            });
            expect(await asHuman(() => mutatedProviderReq.Save())).toBe(false);
            expect(mutatedProviderReq.LatestResult?.Message).toContain('HumanTaskProvider');

            const canApproveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);
            const auditSchemaWithGraph = JSON.stringify({ canonAuditIdentity: { graphId: GRAPH_ID } });
            const deniedAudit = await makeRequest({
                Status: 'Responded', OldStatus: 'Requested', RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
                ResponseSchema: auditSchemaWithGraph, OldResponseSchema: auditSchemaWithGraph,
                ContextCurrentUser: NON_APPROVER_USER, Provider: provider,
            });
            expect(await asHuman(() => deniedAudit.Save())).toBe(false);
            expect(deniedAudit.LatestResult?.Message).toContain('lacks Approve permission');

            canApproveSpy.mockResolvedValue(true);
            const allowedAudit = await makeRequest({
                Status: 'Responded', OldStatus: 'Requested', RequestTypeID: CANON_AUDIT_REQUEST_TYPE_ID,
                ResponseSchema: auditSchemaWithGraph, OldResponseSchema: auditSchemaWithGraph,
                ContextCurrentUser: APPROVER_USER, Provider: provider,
            });
            expect(await asHuman(() => allowedAudit.Save())).toBe(true);
        });

        it('Finding 483: human-task provider callback as SYSTEM_USER refuses non-approver or missing RespondingUserID and succeeds for valid approver RespondingUserID', async () => {
            const conceptState = { ID: CONCEPT_ID, GraphID: GRAPH_ID, Status: 'Proposed' as string };
            const makeProposal = () => ({
                ID: PROPOSAL_ID, ProposalType: 'Create Canon Concept', Status: 'Awaiting Approval' as string,
                UserID: PROPOSER_USER_ID, ApprovalRequestID: REQUEST_ID, AppliedGraphConceptID: CONCEPT_ID,
                AppliedGraphEdgeID: null, ProposedPayload: JSON.stringify({ graphId: GRAPH_ID, proposedByUserId: PROPOSER_USER_ID }),
                HumanOverruleReason: null as string | null, Save: async () => true,
            });
            let activeProposal = makeProposal();
            const txProvider = {
                SupportsEntityTransactions: true,
                BeginEntityTransaction: async () => ({ IsNested: false, Commit: async () => undefined, Rollback: async () => undefined }),
                EntityByName: (name: string) => (name === 'MJ: Graph Concepts' ? { ID: 'e-concepts', Name: name } : undefined),
                RunView: async (params: RunViewParams) => {
                    if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        return { Success: true, Results: [activeProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (params.EntityName === 'MJ: AI Agent Requests') {
                        const persisted = querySavedAgentRequests(params.ExtraFilter);
                        return { Success: true, Results: persisted, RowCount: persisted.length, TotalRowCount: persisted.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (params.EntityName === 'MJ: Users' && String(params.ExtraFilter).includes(APPROVER_ID)) {
                        return { Success: true, Results: [{ ID: APPROVER_ID, Name: 'Graph Steward', Email: 'steward@test.local', Type: 'User', IsActive: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (params.EntityName === 'MJ: User Roles' && String(params.ExtraFilter).includes(APPROVER_ID)) {
                        return { Success: true, Results: [{ UserID: APPROVER_ID, RoleID: APPROVER_ROLE_ID, Role: 'Canon Steward' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                },
                GetEntityObject: async (entityName: string) => {
                    if (entityName === PROPOSAL_LEDGER_ENTITY) {
                        return { ...activeProposal, InnerLoad: async () => true, Save: async function (this: { Status: string }) { activeProposal.Status = this.Status; return true; }, LatestResult: null };
                    }
                    return { ...conceptState, InnerLoad: async () => true, Save: async function (this: { Status: string }) { conceptState.Status = this.Status; return true; }, LatestResult: null };
                },
            } as unknown as IMetadataProvider;

            const canApproveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockImplementation(async (u) => u?.ID === APPROVER_ID);
            UserCache.Instance.SetUsers([SYSTEM_USER, NON_APPROVER_USER]); // APPROVER_USER absent to test RunView fallback!

            const missingRespReq = await makeRequest({
                Status: 'Rejected', OldStatus: 'Requested', HumanTaskProvider: 'slack-approvals',
                ContextCurrentUser: SYSTEM_USER, Provider: txProvider,
            });
            MarkAgentRequestAnsweredByProvider(missingRespReq, 'slack-approvals', null);
            expect(await missingRespReq.Save()).toBe(false);
            expect(missingRespReq.LatestResult?.Message).toContain('RespondingUserID');

            activeProposal = makeProposal();
            const nonApproverReq = await makeRequest({
                Status: 'Rejected', OldStatus: 'Requested', HumanTaskProvider: 'slack-approvals',
                ContextCurrentUser: SYSTEM_USER, Provider: txProvider,
            });
            MarkAgentRequestAnsweredByProvider(nonApproverReq, 'slack-approvals', NON_APPROVER_ID);
            expect(await nonApproverReq.Save()).toBe(false);
            expect(canApproveSpy).toHaveBeenCalledWith(expect.objectContaining({ ID: NON_APPROVER_ID }), GRAPH_ID, txProvider);
            expect(activeProposal.Status).toBe('Awaiting Approval');

            activeProposal = makeProposal();
            const approverReq = await makeRequest({
                Status: 'Rejected', OldStatus: 'Requested', HumanTaskProvider: 'slack-approvals',
                ContextCurrentUser: SYSTEM_USER, Provider: txProvider,
            });
            MarkAgentRequestAnsweredByProvider(approverReq, 'slack-approvals', APPROVER_ID);
            expect(await approverReq.Save()).toBe(true);
            expect(approverReq.ResponseByUserID).toBe(APPROVER_ID);
            expect(activeProposal.Status).toBe('Rejected');
            expect(conceptState.Status).toBe('Rejected');
        });
    });

    describe('Wave 4 Review 7 (Findings 523 / Ruling A41 & 530): Canon governance Delete() rule & strict HumanTaskProvider clear scope', () => {
        const NON_OWNER_USER = {
            ID: '52525252-5252-4525-8525-525252525252',
            Name: 'Regular User',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: TEST_UI_ROLE_ID, Role: 'UI' }],
        } as unknown as UserInfo;

        it('Finding 523 (A41): Owner deletes a terminal Canon governance request -> ALLOWED', async () => {
            const provider = { Authorizations: [], EntityByName: () => undefined, RunView: vi.fn() } as unknown as IMetadataProvider;
            const terminalStatuses: readonly MJAIAgentRequestEntity['Status'][] = [
                'Approved',
                'Rejected',
                'Responded',
                'Canceled',
                'Expired',
            ];
            for (const status of terminalStatuses) {
                providerDeleteSpy.mockClear();
                const req = await makeRequest({
                    Status: status,
                    OldStatus: status,
                    RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                    OldRequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                    ContextCurrentUser: OWNER_USER,
                    Provider: provider,
                });
                expect(await req.Delete()).toBe(true);
                expect(providerDeleteSpy).toHaveBeenCalledTimes(1);
            }
        });

        it('Finding 523 (A41): Non-Owner deletes a terminal Canon governance request -> REFUSED', async () => {
            const provider = { Authorizations: [], EntityByName: () => undefined, RunView: vi.fn() } as unknown as IMetadataProvider;
            const terminalStatuses: readonly MJAIAgentRequestEntity['Status'][] = [
                'Approved',
                'Rejected',
                'Responded',
                'Canceled',
                'Expired',
            ];
            for (const status of terminalStatuses) {
                providerDeleteSpy.mockClear();
                const req = await makeRequest({
                    Status: status,
                    OldStatus: status,
                    RequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
                    OldRequestTypeID: CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
                    RequestForUserID: NON_OWNER_USER.ID,
                    OldRequestForUserID: NON_OWNER_USER.ID,
                    ContextCurrentUser: NON_OWNER_USER,
                    Provider: provider,
                });
                expect(await req.Delete()).toBe(false);
                expect(req.LatestResult?.Message).toContain('Only an Owner or system user may delete a terminal Canon governance request');
                expect(providerDeleteSpy).not.toHaveBeenCalled();
            }
        });

        it('Finding 523 (A41): Anyone (including Owner) deletes an open (Requested) Canon governance request -> REFUSED', async () => {
            const provider = { Authorizations: [], EntityByName: () => undefined, RunView: vi.fn() } as unknown as IMetadataProvider;
            for (const caller of [OWNER_USER, NON_OWNER_USER]) {
                providerDeleteSpy.mockClear();
                // Even if in-memory Status is mutated to Canceled, stored OldStatus === 'Requested' must still refuse Delete().
                const req = await makeRequest({
                    Status: 'Canceled',
                    OldStatus: 'Requested',
                    RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                    OldRequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                    ContextCurrentUser: caller,
                    Provider: provider,
                });
                expect(await req.Delete()).toBe(false);
                expect(req.LatestResult?.Message).toContain('Open Canon governance requests cannot be deleted');
                expect(providerDeleteSpy).not.toHaveBeenCalled();
            }
        });

        it('Finding 530: IsInHumanTaskProviderClearScope requires BOTH userId and targetRecordId on the active scope frame', async () => {
            const missingUser = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    targetRecordId: REQUEST_ID,
                },
                async () => IsInHumanTaskProviderClearScope(REQUEST_ID, OWNER_USER),
            );
            expect(missingUser).toBe(false);

            const missingTarget = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    userId: OWNER_USER.ID,
                },
                async () => IsInHumanTaskProviderClearScope(REQUEST_ID, OWNER_USER),
            );
            expect(missingTarget).toBe(false);

            const bothBound = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AGENT_REQUEST_HUMAN_TASK_CLEAR_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    userId: OWNER_USER.ID,
                    targetRecordId: REQUEST_ID,
                },
                async () => IsInHumanTaskProviderClearScope(REQUEST_ID, OWNER_USER),
            );
            expect(bothBound).toBe(true);
        });

        it('Finding 541: refuses un-scoped client/server create of all 5 Canon governance request types (including forged dispute naming attacker) and authoritatively stamps serverCreated + raisedByUserId from createFrame.userId', async () => {
            const provider = { Authorizations: [], EntityByName: () => undefined, RunView: vi.fn() } as unknown as IMetadataProvider;
            const VICTIM_CONFLICT_ID = '91919191-9191-4919-8919-919191919191';

            // 1. Non-Owner client create of fake Canon Constraint Dispute Review naming themselves as raiser with victim's conflictRequestId -> REFUSED!
            providerSaveSpy.mockClear();
            const forgedDispute = await makeRequest({
                Status: 'Requested',
                OldStatus: null,
                IsSaved: false,
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                ResponseSchema: JSON.stringify({
                    [CANON_GOVERNANCE_SERVER_CREATED_KEY]: true,
                    [CANON_GOVERNANCE_RAISED_BY_USER_KEY]: NON_OWNER_USER.ID,
                    [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: {
                        conflictRequestId: VICTIM_CONFLICT_ID,
                        instanceAgentId: 'aaaa1111-1111-4111-8111-111111111111',
                        ownerUserId: NON_OWNER_USER.ID,
                        constraintKind: 'GraphConcept',
                        constraintId: CONCEPT_ID,
                        graphId: GRAPH_ID,
                    },
                }),
                ContextCurrentUser: NON_OWNER_USER,
                Provider: provider,
            });
            expect(await asHuman(() => forgedDispute.Save())).toBe(false);
            expect(forgedDispute.LatestResult?.Message).toContain('server-authorized Canon governance workflows');
            expect(providerSaveSpy).not.toHaveBeenCalled();

            // 2. Un-scoped create of EVERY Canon governance request type ID (even by Owner) -> REFUSED!
            for (const reqTypeId of CANON_GOVERNANCE_REQUEST_TYPE_IDS) {
                providerSaveSpy.mockClear();
                const req = await makeRequest({
                    Status: 'Requested',
                    OldStatus: null,
                    IsSaved: false,
                    RequestTypeID: reqTypeId,
                    AgentID: REGULAR_AGENT_ID,
                    ContextCurrentUser: OWNER_USER,
                    Provider: provider,
                });
                expect(await req.Save()).toBe(false);
                expect(req.LatestResult?.Message).toContain('server-authorized Canon governance workflows');
                expect(providerSaveSpy).not.toHaveBeenCalled();
            }

            // 3. Inside GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION, server authoritatively overrides caller-supplied raisedByUserId & serverCreated!
            const TRUSTED_RAISER_ID = '72727272-7272-4727-8727-727272727272';
            const scopedReq = await makeRequest({
                Status: 'Requested',
                OldStatus: null,
                IsSaved: false,
                RequestTypeID: CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
                RequestForUserID: null,
                ResponseSchema: JSON.stringify({
                    [CANON_GOVERNANCE_SERVER_CREATED_KEY]: false,
                    [CANON_GOVERNANCE_RAISED_BY_USER_KEY]: NON_OWNER_USER.ID,
                    requestedByUserId: NON_OWNER_USER.ID,
                    [CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY]: { conflictRequestId: VICTIM_CONFLICT_ID },
                }),
                ContextCurrentUser: OWNER_USER,
                Provider: provider,
            });
            const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Requests'],
                    userId: TRUSTED_RAISER_ID,
                },
                () => scopedReq.Save(),
            );
            expect(saved).toBe(true);
            const stamped = JSON.parse(scopedReq.ResponseSchema ?? '{}') as Record<string, unknown>;
            expect(stamped[CANON_GOVERNANCE_SERVER_CREATED_KEY]).toBe(true);
            expect(stamped[CANON_GOVERNANCE_RAISED_BY_USER_KEY]).toBe(TRUSTED_RAISER_ID);
            expect(stamped['requestedByUserId']).toBeUndefined();
        });
    });
});
