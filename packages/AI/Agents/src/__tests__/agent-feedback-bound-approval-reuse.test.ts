import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            AgentTypes: [],
            AgentCategories: [],
            AgentRequestTypes: [],
            ResolveAgentRequestTypeID: vi.fn(async (name: string) =>
                name === 'Approval' ? 'req-type-approval' : 'req-type-info'
            ),
        },
    },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            GetSystemUser: vi.fn(() => null),
        },
    },
}));

import { AgentFeedbackCoordinator } from '../AgentFeedbackCoordinator';
import { CreateAndStampFeedbackRequest } from '../helpers/AgentApprovalFormBridgeHelper';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const CHAT_STEP_ID = '44444444-4444-4444-8444-444444444444';
const BOUND_REQ_ID = '55555555-5555-4555-8555-555555555555';
const SAMPLE_DIGEST = 'b'.repeat(64);

function makeUser(): UserInfo {
    return {
        ID: USER_ID,
        Name: 'Alice',
        Email: 'alice@northstar.example',
        Type: 'User',
    } as unknown as UserInfo;
}

describe('P2 — AgentFeedbackCoordinator attaches inline approval cards to pending server-bound requests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('reuses the pending bound MJ: AI Agent Requests row from the preceding APPROVAL_REQUIRED action step without creating a duplicate', async () => {
        const existingRow = {
            ID: BOUND_REQ_ID,
            AgentID: AGENT_ID,
            RequestForUserID: USER_ID,
            Status: 'Requested',
            Request: `Approve outbound email (Send) from alice@northstar.example to bob@example.com: Board Update\n\n[approval-binding:${SAMPLE_DIGEST}]`,
            Comments: JSON.stringify({ ApprovalBinding: { Version: 1, Digest: SAMPLE_DIGEST } }),
            ResponseSchema: null as string | null,
            OriginatingAgentRunID: null as string | null,
            OriginatingAgentRunStepID: null as string | null,
            Priority: 50,
            ExpiresAt: null as Date | null,
            HumanTaskProvider: null as string | null,
            Load: vi.fn(async (id: string) => id === BOUND_REQ_ID),
            Save: vi.fn(async () => true),
        };

        const newRowSaves = vi.fn(async () => true);
        let entityCreateCount = 0;
        const provider = {
            GetEntityObject: vi.fn(async () => {
                entityCreateCount++;
                // First call loads existing row; a second call would mean a duplicate was created!
                if (entityCreateCount === 1) {
                    return existingRow;
                }
                return {
                    ID: 'dup-row-should-not-be-created',
                    NewRecord: vi.fn(),
                    Save: newRowSaves,
                };
            }),
        } as unknown as IMetadataProvider;

        const actionStep = {
            ID: 'step-action-1',
            StepType: 'Actions',
            OutputData: JSON.stringify({
                actionResult: {
                    success: true,
                    resultCode: 'APPROVAL_REQUIRED',
                    message: 'Approval is required.',
                    parameters: [
                        { Name: 'ApprovalRequestID', Type: 'Output', Value: BOUND_REQ_ID },
                    ],
                },
            }),
        } as unknown as MJAIAgentRunStepEntityExtended;

        const chatStep = {
            ID: CHAT_STEP_ID,
            StepType: 'Chat',
        } as unknown as MJAIAgentRunStepEntityExtended;

        const agentRun = {
            ID: RUN_ID,
            UserID: USER_ID,
            Steps: [actionStep, chatStep],
        } as unknown as MJAIAgentRunEntityExtended;

        const decision: BaseAgentNextStep = {
            step: 'Chat',
            terminate: true,
            message: 'Please approve sending this email.',
            responseForm: {
                variant: 'approval',
                title: 'Approve Email',
                questions: [],
                approval: {
                    actionLabel: 'Send Email',
                    targetSummary: 'LLM summary',
                },
            },
        };

        const params = {
            agent: { ID: AGENT_ID, Name: 'Pepper', TypeID: null, CategoryID: null, OwnerUserID: USER_ID },
            contextUser: makeUser(),
        } as unknown as ExecuteAgentParams;

        const coordinator = new AgentFeedbackCoordinator();
        const requestId = await CreateAndStampFeedbackRequest(coordinator, {
            Params: params,
            StepEntity: chatStep,
            Decision: decision,
            AgentRun: agentRun,
            Provider: provider,
        });

        expect(requestId).toBe(BOUND_REQ_ID);
        expect(newRowSaves).not.toHaveBeenCalled();
        expect(existingRow.Save).toHaveBeenCalledTimes(1);
        expect(existingRow.OriginatingAgentRunID).toBe(RUN_ID);
        expect(existingRow.OriginatingAgentRunStepID).toBe(CHAT_STEP_ID);
        // Preserves server-bound Request and surfaces server-bound summary to the user on the card
        expect(existingRow.Request).toContain(`[approval-binding:${SAMPLE_DIGEST}]`);
        expect(decision.responseForm?.approval?.agentRequestId).toBe(BOUND_REQ_ID);
        expect(decision.responseForm?.approval?.targetSummary).toContain(
            'Approve outbound email (Send) from alice@northstar.example to bob@example.com: Board Update'
        );
        expect(decision.responseForm?.approval?.targetSummary).not.toContain('[approval-binding:');
    });

    it('does not adopt a pending request belonging to another user, another agent, already linked, or unbound', async () => {
        const badCases: Array<Record<string, unknown>> = [
            {
                ID: BOUND_REQ_ID,
                AgentID: AGENT_ID,
                RequestForUserID: '99999999-9999-4999-8999-999999999999',
                Status: 'Requested',
                Request: `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`,
                OriginatingAgentRunID: null,
            },
            {
                ID: BOUND_REQ_ID,
                AgentID: '88888888-8888-4888-8888-888888888888',
                RequestForUserID: USER_ID,
                Status: 'Requested',
                Request: `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`,
                OriginatingAgentRunID: null,
            },
            {
                ID: BOUND_REQ_ID,
                AgentID: AGENT_ID,
                RequestForUserID: USER_ID,
                Status: 'Requested',
                Request: `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`,
                OriginatingAgentRunID: '77777777-7777-4777-8777-777777777777',
            },
            {
                ID: BOUND_REQ_ID,
                AgentID: AGENT_ID,
                RequestForUserID: USER_ID,
                Status: 'Requested',
                Request: 'Unbound request without digest tag',
                OriginatingAgentRunID: null,
            },
        ];

        for (const candidate of badCases) {
            const candidateSave = vi.fn(async () => true);
            const fallbackRow = {
                ID: 'fresh-fallback-id',
                NewRecord: vi.fn(),
                Save: vi.fn(async () => true),
            };
            let callIndex = 0;
            const provider = {
                GetEntityObject: vi.fn(async () => {
                    callIndex++;
                    if (callIndex === 1) {
                        return {
                            ...candidate,
                            Load: vi.fn(async () => true),
                            Save: candidateSave,
                        };
                    }
                    return fallbackRow;
                }),
            } as unknown as IMetadataProvider;

            const actionStep = {
                ID: 'step-action-1',
                StepType: 'Actions',
                OutputData: JSON.stringify({
                    actionResult: {
                        success: true,
                        resultCode: 'APPROVAL_REQUIRED',
                        parameters: [{ Name: 'ApprovalRequestID', Type: 'Output', Value: BOUND_REQ_ID }],
                    },
                }),
            } as unknown as MJAIAgentRunStepEntityExtended;
            const chatStep = { ID: CHAT_STEP_ID, StepType: 'Chat' } as unknown as MJAIAgentRunStepEntityExtended;
            const agentRun = { ID: RUN_ID, UserID: USER_ID, Steps: [actionStep, chatStep] } as unknown as MJAIAgentRunEntityExtended;
            const decision: BaseAgentNextStep = {
                step: 'Chat',
                terminate: true,
                message: 'Approve?',
                responseForm: { variant: 'approval', title: 'Approve', questions: [] },
            };
            const params = {
                agent: { ID: AGENT_ID, Name: 'Pepper', TypeID: null, CategoryID: null, OwnerUserID: USER_ID },
                contextUser: makeUser(),
            } as unknown as ExecuteAgentParams;

            const requestId = await new AgentFeedbackCoordinator().CreateFeedbackRequest({
                Params: params,
                StepEntity: chatStep,
                Decision: decision,
                AgentRun: agentRun,
                Provider: provider,
            });
            expect(requestId).toBe('fresh-fallback-id');
            expect(candidateSave).not.toHaveBeenCalled();
            expect(fallbackRow.Save).toHaveBeenCalledTimes(1);
        }
    });
});
