/**
 * Unit tests for MJAIAgentRequestEntityServer non-waking Canon proposal settlement (Slice 4.2, §5.3).
 *
 * Verifies:
 * 1. Answering a Learning Cycle Proposal Approval or Canon Source Retraction Review request
 *    synchronously settles the linked proposal (e.g. Reject -> linked Graph Concept becomes Rejected)
 *    and NEVER calls resumeAgent() or AgentWakeTriggerService.
 * 2. Even if OriginatingAgentRunID were erroneously populated on a Canon governance request,
 *    MJAIAgentRequestEntityServer STILL never wakes or re-runs an agent.
 * 3. Creating a new Canon governance request with Status = 'Requested' never triggers incoming
 *    inter-agent wakes.
 * 4. Answering a D69 Canon Judged Precision Audit request never wakes/resumes an agent and never
 *    queries the proposal ledger.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CompositeKey, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import {
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_REVIEWER_AGENT_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    PROPOSAL_LEDGER_ENTITY,
    MJAIAgentRequestEntity,
} from '@memberjunction/core-entities';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';
import { AgentWakeTriggerService } from '../AgentWakeTriggerService';

const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Steward', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const REQUEST_ID = '22222222-2222-4222-8222-222222222222';
const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_ID = '44444444-4444-4444-8444-444444444444';

function makeRequest(overrides: {
    Status: MJAIAgentRequestEntity['Status'];
    OldStatus?: MJAIAgentRequestEntity['Status'] | null;
    IsSaved?: boolean;
    AgentID?: string;
    RequestTypeID?: string | null;
    OriginatingAgentRunID?: string | null;
    ResponseSchema?: string | null;
    Provider: IMetadataProvider;
}): MJAIAgentRequestEntityServer {
    const req = Object.create(MJAIAgentRequestEntityServer.prototype) as MJAIAgentRequestEntityServer & {
        GetFieldByName: (name: string) => { OldValue: string | null; Value: string | null; Dirty: boolean };
    };
    Object.defineProperties(req, {
        ID: { value: REQUEST_ID, writable: true, configurable: true },
        Status: { value: overrides.Status, writable: true, configurable: true },
        IsSaved: { value: overrides.IsSaved ?? true, writable: true, configurable: true },
        AgentID: { value: overrides.AgentID ?? CANON_REVIEWER_AGENT_ID, writable: true, configurable: true },
        Agent: { value: 'Canon Reviewer', writable: true, configurable: true },
        RequestTypeID: { value: overrides.RequestTypeID ?? LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID, writable: true, configurable: true },
        RequestType: { value: null, writable: true, configurable: true },
        OriginatingAgentRunID: { value: overrides.OriginatingAgentRunID ?? null, writable: true, configurable: true },
        ResumingAgentRunID: { value: null, writable: true, configurable: true },
        OriginatingTaskID: { value: null, writable: true, configurable: true },
        HumanTaskProvider: { value: null, writable: true, configurable: true },
        ResponseByUserID: { value: null, writable: true, configurable: true },
        Response: { value: 'Rejected by steward', writable: true, configurable: true },
        ResponseSchema: { value: overrides.ResponseSchema ?? null, writable: true, configurable: true },
        ResponseData: { value: null, writable: true, configurable: true },
        ContextCurrentUser: { value: OWNER_USER, writable: true, configurable: true },
        ProviderToUse: { value: overrides.Provider, writable: true, configurable: true },
    });
    req.GetFieldByName = (name: string) => ({
        OldValue: name === 'Status' ? (overrides.OldStatus ?? 'Requested') : null,
        Value: name === 'Status' ? overrides.Status : null,
        Dirty: name === 'Status',
    });
    return req;
}

describe('MJAIAgentRequestEntityServer — non-waking Canon proposal settlement (Slice 4.2)', () => {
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
        const conceptState = { ID: CONCEPT_ID, Status: 'Proposed' as string };
        const proposalState = {
            ID: PROPOSAL_ID,
            ProposalType: 'Create Canon Concept',
            Status: 'Awaiting Approval' as string,
            ApprovalRequestID: REQUEST_ID,
            AppliedGraphConceptID: CONCEPT_ID,
            AppliedGraphEdgeID: null,
            ProposedPayload: '{}',
            HumanOverruleReason: null as string | null,
            Save: async () => true,
        };
        const provider = {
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

        const saved = await req.Save();
        expect(saved).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);
        expect(proposalState.Status).toBe('Rejected');
        expect(conceptState.Status).toBe('Rejected');
        expect(resumeSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
        expect(wakeIncomingSpy).not.toHaveBeenCalled();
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

        const saved = await req.Save();
        expect(saved).toBe(true);
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(resumeSpy).not.toHaveBeenCalled();
        expect(wakeResolutionSpy).not.toHaveBeenCalled();
    });
});
