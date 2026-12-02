/**
 * Unit tests for MJAIAgentRequestEntityServer non-waking Canon proposal settlement
 * (Slice 4.2, §5.3, Findings 413, 415, 424).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntityResult,
    CompositeKey,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    CANON_REVIEWER_AGENT_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    PROPOSAL_LEDGER_ENTITY,
    MJAIAgentRequestEntity,
} from '@memberjunction/core-entities';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';
import { AgentWakeTriggerService } from '../AgentWakeTriggerService';

const GRAPH_ID = '10101010-1010-4010-8010-101010101010';
const PROPOSER_USER_ID = '77777777-7777-4777-8777-777777777777';
const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_ID = '44444444-4444-4444-8444-444444444444';
const REGULAR_AGENT_ID = '99999999-9999-4999-8999-999999999999';
const REGULAR_REQUEST_TYPE_ID = '88888888-8888-4888-8888-888888888888';

const asHuman = <T>(fn: () => Promise<T>): Promise<T> =>
    ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);

function makeRequest(overrides: {
    Status: MJAIAgentRequestEntity['Status'];
    OldStatus?: MJAIAgentRequestEntity['Status'] | null;
    IsSaved?: boolean;
    AgentID?: string;
    Agent?: string | null;
    RequestTypeID?: string | null;
    RequestType?: string | null;
    OriginatingAgentRunID?: string | null;
    ResponseSchema?: string | null;
    ResponseData?: string | null;
    Response?: string | null;
    ContextCurrentUser?: UserInfo | null;
    Provider: IMetadataProvider;
}): MJAIAgentRequestEntityServer {
    const req = Object.create(MJAIAgentRequestEntityServer.prototype) as MJAIAgentRequestEntityServer & {
        GetFieldByName: (name: string) => { OldValue: string | null; Value: string | null; Dirty: boolean };
    };
    const history: BaseEntityResult[] = [];
    Object.defineProperties(req, {
        ID: { value: REQUEST_ID, writable: true, configurable: true },
        Status: { value: overrides.Status, writable: true, configurable: true },
        IsSaved: { value: overrides.IsSaved ?? true, writable: true, configurable: true },
        AgentID: { value: overrides.AgentID ?? CANON_REVIEWER_AGENT_ID, writable: true, configurable: true },
        Agent: { value: overrides.Agent !== undefined ? overrides.Agent : 'Canon Reviewer', writable: true, configurable: true },
        RequestTypeID: { value: overrides.RequestTypeID !== undefined ? overrides.RequestTypeID : LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, writable: true, configurable: true },
        RequestType: { value: overrides.RequestType !== undefined ? overrides.RequestType : null, writable: true, configurable: true },
        OriginatingAgentRunID: { value: overrides.OriginatingAgentRunID ?? null, writable: true, configurable: true },
        ResumingAgentRunID: { value: null, writable: true, configurable: true },
        OriginatingTaskID: { value: null, writable: true, configurable: true },
        HumanTaskProvider: { value: null, writable: true, configurable: true },
        ResponseByUserID: { value: null, writable: true, configurable: true },
        Response: { value: overrides.Response !== undefined ? overrides.Response : 'Rejected by steward', writable: true, configurable: true },
        ResponseSchema: { value: overrides.ResponseSchema ?? null, writable: true, configurable: true },
        ResponseData: { value: overrides.ResponseData ?? null, writable: true, configurable: true },
        ContextCurrentUser: { value: overrides.ContextCurrentUser !== undefined ? overrides.ContextCurrentUser : OWNER_USER, writable: true, configurable: true },
        ProviderToUse: { value: overrides.Provider, writable: true, configurable: true },
        ResultHistory: { get: () => history, configurable: true },
        LatestResult: { get: () => (history.length > 0 ? history[history.length - 1] : null), configurable: true },
        RegisterResultHistoryEntry: { value: (entry: BaseEntityResult) => { history.push(entry); }, configurable: true },
    });
    req.GetFieldByName = (name: string) => ({
        OldValue: name === 'Status' ? (overrides.OldStatus ?? 'Requested') : null,
        Value: name === 'Status' ? overrides.Status : null,
        Dirty: name === 'Status',
    });
    return req;
}

describe('MJAIAgentRequestEntityServer — non-waking Canon proposal settlement (Slice 4.2, Findings 413, 415, 424)', () => {
    let superSaveSpy: ReturnType<typeof vi.spyOn>;
    let wakeResolutionSpy: ReturnType<typeof vi.spyOn>;
    let wakeIncomingSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        superSaveSpy = vi.spyOn(MJAIAgentRequestEntity.prototype, 'Save').mockResolvedValue(true);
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
            EntityByName: () => undefined,
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    return { Success: true, Results: [proposalState], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            GetEntityObject: async (entityName: string) => {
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
        const req = makeRequest({
            Status: 'Rejected',
            OldStatus: 'Requested',
            OriginatingAgentRunID: '55555555-5555-4555-8555-555555555555',
            Provider: provider,
        });
        const resumeSpy = vi.spyOn(req as unknown as { resumeAgent: () => Promise<void> }, 'resumeAgent').mockResolvedValue();

        const saved = await asHuman(() => req.Save());
        expect(saved).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);
        expect(proposalState.Status).toBe('Rejected');
        expect(conceptState.Status).toBe('Rejected');
        expect(resumeSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
        expect(wakeIncomingSpy).not.toHaveBeenCalled();
    });

    it('Finding 413: a non-Canon request carrying canonProposalSettlement in ResponseSchema (or spoofed names) STILL resumes its agent', async () => {
        const runViewSpy = vi.fn();
        const provider = { RunView: runViewSpy } as unknown as IMetadataProvider;
        const req = makeRequest({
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
        const noUserReq = makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            ContextCurrentUser: null,
            Provider: makeTxProvider([]),
        });
        expect(await asHuman(() => noUserReq.Save())).toBe(false);
        expect(noUserReq.LatestResult?.Message).toContain('ContextCurrentUser');
        expect(superSaveSpy).not.toHaveBeenCalled();

        // 2. Outside direct client CRUD boundary (simulating an agent updating its own request, 424) -> false + ResponseByUserID = null
        const agentReq = makeRequest({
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
        const unlinkedReq = makeRequest({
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
        const unmappedReq = makeRequest({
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
        const throwingReq = makeRequest({
            Status: 'Approved',
            OldStatus: 'Requested',
            Provider: makeTxProvider([], true),
        });
        expect(await asHuman(() => throwingReq.Save())).toBe(false);
        expect(commits).toBe(0);
        expect(rollbacks).toBe(1);
        expect(throwingReq.LatestResult?.Message).toContain('DB connection lost');
    });

    it('never triggers incoming wake when creating a new Canon proposal review request', async () => {
        const provider = { RunView: vi.fn() } as unknown as IMetadataProvider;
        const req = makeRequest({
            Status: 'Requested',
            OldStatus: null,
            IsSaved: false,
            Provider: provider,
        });

        const saved = await req.Save();
        expect(saved).toBe(true);
        expect(wakeIncomingSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
    });

    it('never wakes an agent or queries the proposal ledger when answering a D69 Canon Judged Precision Audit request', async () => {
        const runViewSpy = vi.fn();
        const provider = { RunView: runViewSpy } as unknown as IMetadataProvider;
        const req = makeRequest({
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
});
