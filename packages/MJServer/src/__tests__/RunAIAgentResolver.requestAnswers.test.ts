/**
 * @fileoverview The two resolver paths a person answers an agent request through.
 *
 * `MJAIAgentRequestEntityServer` records a request's responder only for a save that is the user's own
 * client request, so both paths save inside a client CRUD boundary: `RespondToAgentRequest`, and the
 * conversation reply sync (`syncFeedbackRequestFromConversation`). The sync also never answers a
 * workflow step's request: the graph's own run is that request's provenance, so a follow-up message
 * to the run is not an answer to it.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root',
        'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized',
        'UseMiddleware', 'Extensions', 'Directive', 'ID', 'Int', 'Float', 'GraphQLISODateTime',
        'GraphQLTimestamp', 'registerEnumType', 'createMethodDecorator', 'createParamDecorator',
        'buildSchema', 'buildSchemaSync', 'PubSub',
    ];
    return Object.fromEntries(exportNames.map((name) => [name, decoratorFactory]));
});

const hoisted = vi.hoisted(() => ({
    runAgentInConversation: vi.fn(),
}));

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        RunAgentInConversation(...args: unknown[]) {
            return hoisted.runAgentInConversation(...args);
        }
        CreateAgentReplyDetail() {
            return Promise.resolve({ ID: 'reply-detail-1', __mj_CreatedAt: new Date() });
        }
    },
    ArtifactToolManager: class {},
    CanAgentOwnSubAgentConsults: () => false,
    LoadOpenSubAgentConsults: async () => [],
}));

vi.mock('../realtimeWidget/widgetGuestElevation.js', () => ({
    ResolveWidgetGuestRunContext: vi.fn().mockResolvedValue(null),
    ElevateUserPayload: vi.fn(),
}));

import { RunView, ServerOperationScopeManager } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import type { PubSubEngine } from 'type-graphql';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const USER = { ID: '44444444-4444-4444-8444-444444444444', Email: 'person@example.com' } as unknown as UserInfo;
const LAST_RUN_ID = '33333333-3333-4333-8333-333333333333';
const CONV_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const PRIOR_CHAT_RUN_ID = '55555555-5555-4555-8555-555555555555';
const NEW_RUN_ID = '66666666-6666-4666-8666-666666666666';
const INLINE_APPROVAL_ID = '77777777-7777-4777-8777-777777777777';

/** A request row whose save records whether it ran as the caller's own client request. */
function recordingRequest(seen: { client?: boolean }): Record<string, unknown> {
    return {
        ID: 'req-1',
        Status: 'Requested',
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn(async () => {
            seen.client = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
            return true;
        }),
    };
}

interface SyncCallable {
    syncFeedbackRequestFromConversation(
        lastRunId: string, newRunId: string, userMessage: string | undefined, contextUser: UserInfo, provider: IMetadataProvider,
    ): Promise<void>;
}

describe('RunAIAgentResolver: a person answering an agent request', () => {
    let runViewMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        runViewMock = vi.fn();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);
    });

    it("the conversation reply sync skips workflow steps' requests and saves as the person's own request", async () => {
        const seen: { client?: boolean } = {};
        runViewMock.mockResolvedValue({ Success: true, Results: [recordingRequest(seen)] });
        const resolver = new RunAIAgentResolver() as unknown as SyncCallable;

        await resolver.syncFeedbackRequestFromConversation(LAST_RUN_ID, 'new-run', 'yes, go ahead', USER, {} as IMetadataProvider);

        const filter = (runViewMock.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain(`OriginatingAgentRunID='${LAST_RUN_ID}'`);
        expect(filter).toContain('OriginatingTaskID IS NULL');
        expect(seen.client).toBe(true);
    });

    it("RespondToAgentRequest saves the answer as the caller's own request", async () => {
        const seen: { client?: boolean } = {};
        const request = recordingRequest(seen);
        const provider = { GetEntityObject: vi.fn().mockResolvedValue(request) };
        const resolver = new RunAIAgentResolver();
        vi.spyOn(resolver as unknown as { GetUserFromPayload(): UserInfo }, 'GetUserFromPayload').mockReturnValue(USER);
        const ctx = { userPayload: {}, providers: [{ provider, type: 'Read-Write' }], dataSource: {} } as unknown as AppContext;

        const result = await resolver.RespondToAgentRequest('req-1', 'Approved', ctx);

        expect(result.success).toBe(true);
        expect(seen.client).toBe(true);
    });

    it('conversation reply sync preserves Status=Approved for inline approval cards while linking ResumingAgentRunID', async () => {
        const seen: { client?: boolean } = {};
        const preApproved = {
            ID: 'req-inline-approved',
            Status: 'Approved',
            ResponseSource: 'Conversation',
            Response: 'Approved',
            ResponseData: '{"decision":"approve"}',
            ResumingAgentRunID: null as string | null,
            Save: vi.fn(async () => {
                seen.client = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
                return true;
            }),
        };
        runViewMock.mockResolvedValue({ Success: true, Results: [preApproved] });
        const resolver = new RunAIAgentResolver() as unknown as SyncCallable;

        await resolver.syncFeedbackRequestFromConversation(
            LAST_RUN_ID,
            'new-resumed-run',
            '@{...}',
            USER,
            {} as IMetadataProvider,
        );

        expect(preApproved.Status).toBe('Approved');
        expect(preApproved.Response).toBe('Approved');
        expect(preApproved.ResumingAgentRunID).toBe('new-resumed-run');
        expect(preApproved.Save).toHaveBeenCalledTimes(1);
        expect(seen.client).toBe(true);
    });

    it('end-to-end RunAIAgentFromConversationDetail with lastRunId=undefined links ResumingAgentRunID for inline ConfirmedApprovalRequestID on normal FinalStep=Chat turns', async () => {
        const seen: { client?: boolean } = {};
        const preApproved = {
            ID: INLINE_APPROVAL_ID,
            OriginatingAgentRunID: PRIOR_CHAT_RUN_ID,
            Status: 'Approved',
            ResponseSource: 'Conversation',
            Response: 'Approved',
            ResumingAgentRunID: null as string | null,
            Save: vi.fn(async () => {
                seen.client = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
                return true;
            }),
        };
        const approvalFormMessage = ConversationUtility.CreateFormResponse(
            'formSubmit',
            [{ name: 'decision', value: 'approve', label: 'Decision', displayValue: 'Approve & Enable' }],
            'Enable Briefing',
            { decision: 'approve', ConfirmedApprovalRequestID: INLINE_APPROVAL_ID }
        );

        runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Agent Runs') {
                return {
                    Success: true,
                    Results: [{ ID: PRIOR_CHAT_RUN_ID, Status: 'AwaitingFeedback', CancellationReason: null, FinalStep: 'Chat' }],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests' && params.ExtraFilter?.includes(INLINE_APPROVAL_ID)) {
                return { Success: true, Results: [preApproved] };
            }
            return { Success: true, Results: [] };
        });

        let capturedSourceParams: { lastRunId?: string; autoPopulateLastRunPayload?: boolean } = {};
        hoisted.runAgentInConversation.mockImplementationOnce(async (sourceParams: { lastRunId?: string; autoPopulateLastRunPayload?: boolean }) => {
            capturedSourceParams = sourceParams;
            return {
                agentResult: {
                    success: true,
                    agentRun: { ID: NEW_RUN_ID, AgentID: AGENT_ID, ConversationDetailID: 'reply-detail-1' },
                },
                conversationId: CONV_ID,
            };
        });

        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue({
                ConversationID: CONV_ID,
                BranchID: null,
                Sequence: 2,
                Load: vi.fn().mockResolvedValue(true),
            }),
        };
        const resolver = new RunAIAgentResolver();
        const resolverInternal = resolver as unknown as {
            CheckAPIKeyScopeAuthorization: ReturnType<typeof vi.fn>;
            GetUserFromPayload: ReturnType<typeof vi.fn>;
            loadConversationHistoryWithAttachments: ReturnType<typeof vi.fn>;
            validateAgent: ReturnType<typeof vi.fn>;
        };
        resolverInternal.CheckAPIKeyScopeAuthorization = vi.fn().mockResolvedValue(undefined);
        resolverInternal.GetUserFromPayload = vi.fn().mockReturnValue(USER);
        resolverInternal.loadConversationHistoryWithAttachments = vi.fn().mockResolvedValue([
            { role: 'user', content: approvalFormMessage },
        ]);
        resolverInternal.validateAgent = vi.fn().mockResolvedValue({ ID: AGENT_ID, Name: 'Chief of Staff', Status: 'Active' });

        const ctx = {
            userPayload: { sessionId: 'session-1', userRecord: USER } as unknown as UserPayload,
            providers: [{ type: 'Read-Write', provider }],
            dataSource: {},
        } as unknown as AppContext;
        const pubSub = { publish: vi.fn() } as unknown as PubSubEngine;

        const res = await resolver.RunAIAgentFromConversationDetail('detail-user-2', AGENT_ID, ctx, 'session-1', pubSub);

        expect(res.success).toBe(true);
        // Normal Chat turn stays unchained on LastRunID / autoPopulateLastRunPayload
        expect(capturedSourceParams.lastRunId).toBeUndefined();
        expect(capturedSourceParams.autoPopulateLastRunPayload).toBeUndefined();
        // Yet ResumingAgentRunID IS stamped on the inline approval request inside a client CRUD boundary
        expect(preApproved.Status).toBe('Approved');
        expect(preApproved.ResumingAgentRunID).toBe(NEW_RUN_ID);
        expect(preApproved.Save).toHaveBeenCalledTimes(1);
        expect(seen.client).toBe(true);
    });

    it('end-to-end RunAIAgentFromConversationDetail with lastRunId=undefined links prior FinalStep=Chat request for rejections and plain replies', async () => {
        const preRejected = {
            ID: '88888888-8888-4888-8888-888888888888',
            OriginatingAgentRunID: PRIOR_CHAT_RUN_ID,
            Status: 'Rejected',
            ResponseSource: 'Conversation',
            Response: 'Not today',
            ResumingAgentRunID: null as string | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const rejectFormMessage = ConversationUtility.CreateFormResponse(
            'formSubmit',
            [{ name: 'decision', value: 'reject', label: 'Decision', displayValue: 'Decline' }],
            'Enable Briefing',
            { decision: 'reject' }
        );

        runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Agent Runs') {
                return {
                    Success: true,
                    Results: [{ ID: PRIOR_CHAT_RUN_ID, Status: 'AwaitingFeedback', CancellationReason: null, FinalStep: 'Chat' }],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests' && params.ExtraFilter?.includes(`OriginatingAgentRunID='${PRIOR_CHAT_RUN_ID}'`)) {
                return { Success: true, Results: [preRejected] };
            }
            return { Success: true, Results: [] };
        });

        hoisted.runAgentInConversation.mockResolvedValueOnce({
            agentResult: {
                success: true,
                agentRun: { ID: NEW_RUN_ID, AgentID: AGENT_ID, ConversationDetailID: 'reply-detail-1' },
            },
            conversationId: CONV_ID,
        });

        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue({
                ConversationID: CONV_ID,
                BranchID: null,
                Sequence: 2,
                Load: vi.fn().mockResolvedValue(true),
            }),
        };
        const resolver = new RunAIAgentResolver();
        const resolverInternal = resolver as unknown as {
            CheckAPIKeyScopeAuthorization: ReturnType<typeof vi.fn>;
            GetUserFromPayload: ReturnType<typeof vi.fn>;
            loadConversationHistoryWithAttachments: ReturnType<typeof vi.fn>;
            validateAgent: ReturnType<typeof vi.fn>;
        };
        resolverInternal.CheckAPIKeyScopeAuthorization = vi.fn().mockResolvedValue(undefined);
        resolverInternal.GetUserFromPayload = vi.fn().mockReturnValue(USER);
        resolverInternal.loadConversationHistoryWithAttachments = vi.fn().mockResolvedValue([
            { role: 'user', content: rejectFormMessage },
        ]);
        resolverInternal.validateAgent = vi.fn().mockResolvedValue({ ID: AGENT_ID, Name: 'Chief of Staff', Status: 'Active' });

        const ctx = {
            userPayload: { sessionId: 'session-1', userRecord: USER } as unknown as UserPayload,
            providers: [{ type: 'Read-Write', provider }],
            dataSource: {},
        } as unknown as AppContext;
        const pubSub = { publish: vi.fn() } as unknown as PubSubEngine;

        const res = await resolver.RunAIAgentFromConversationDetail('detail-user-3', AGENT_ID, ctx, 'session-1', pubSub);

        expect(res.success).toBe(true);
        const runLookupCall = runViewMock.mock.calls.find(
            (call) =>
                (call[0] as { EntityName: string; ExtraFilter?: string }).EntityName === 'MJ: AI Agent Runs' &&
                (call[0] as { ExtraFilter?: string }).ExtraFilter?.includes(`ID <> '${NEW_RUN_ID}'`)
        );
        expect(runLookupCall).toBeDefined();
        expect(preRejected.Status).toBe('Rejected');
        expect(preRejected.ResumingAgentRunID).toBe(NEW_RUN_ID);
        expect(preRejected.Save).toHaveBeenCalledTimes(1);
    });

    it('does not link ResumingAgentRunID when ConfirmedApprovalRequestID originates from a different conversation', async () => {
        const OTHER_CONV_RUN_ID = '99999999-9999-4999-8999-999999999999';
        const foreignRequest = {
            ID: INLINE_APPROVAL_ID,
            OriginatingAgentRunID: OTHER_CONV_RUN_ID,
            Status: 'Approved',
            ResponseSource: 'Conversation',
            Response: 'Approved',
            ResumingAgentRunID: null as string | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const approvalFormMessage = ConversationUtility.CreateFormResponse(
            'formSubmit',
            [{ name: 'decision', value: 'approve', label: 'Decision', displayValue: 'Approve' }],
            'Enable Briefing',
            { decision: 'approve', ConfirmedApprovalRequestID: INLINE_APPROVAL_ID }
        );

        runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Agent Runs') {
                if (params.ExtraFilter?.includes(OTHER_CONV_RUN_ID) && params.ExtraFilter?.includes(CONV_ID)) {
                    return { Success: true, Results: [] };
                }
                return {
                    Success: true,
                    Results: [{ ID: PRIOR_CHAT_RUN_ID, Status: 'AwaitingFeedback', CancellationReason: null, FinalStep: 'Chat' }],
                };
            }
            if (params.EntityName === 'MJ: AI Agent Requests' && params.ExtraFilter?.includes(INLINE_APPROVAL_ID)) {
                return { Success: true, Results: [foreignRequest] };
            }
            return { Success: true, Results: [] };
        });

        hoisted.runAgentInConversation.mockResolvedValueOnce({
            agentResult: {
                success: true,
                agentRun: { ID: NEW_RUN_ID, AgentID: AGENT_ID, ConversationDetailID: 'reply-detail-1' },
            },
            conversationId: CONV_ID,
        });

        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue({
                ConversationID: CONV_ID,
                BranchID: null,
                Sequence: 2,
                Load: vi.fn().mockResolvedValue(true),
            }),
        };
        const resolver = new RunAIAgentResolver();
        const resolverInternal = resolver as unknown as {
            CheckAPIKeyScopeAuthorization: ReturnType<typeof vi.fn>;
            GetUserFromPayload: ReturnType<typeof vi.fn>;
            loadConversationHistoryWithAttachments: ReturnType<typeof vi.fn>;
            validateAgent: ReturnType<typeof vi.fn>;
        };
        resolverInternal.CheckAPIKeyScopeAuthorization = vi.fn().mockResolvedValue(undefined);
        resolverInternal.GetUserFromPayload = vi.fn().mockReturnValue(USER);
        resolverInternal.loadConversationHistoryWithAttachments = vi.fn().mockResolvedValue([
            { role: 'user', content: approvalFormMessage },
        ]);
        resolverInternal.validateAgent = vi.fn().mockResolvedValue({ ID: AGENT_ID, Name: 'Chief of Staff', Status: 'Active' });

        const ctx = {
            userPayload: { sessionId: 'session-1', userRecord: USER } as unknown as UserPayload,
            providers: [{ type: 'Read-Write', provider }],
            dataSource: {},
        } as unknown as AppContext;
        const pubSub = { publish: vi.fn() } as unknown as PubSubEngine;

        const res = await resolver.RunAIAgentFromConversationDetail('detail-user-4', AGENT_ID, ctx, 'session-1', pubSub);

        expect(res.success).toBe(true);
        expect(foreignRequest.ResumingAgentRunID).toBeNull();
        expect(foreignRequest.Save).not.toHaveBeenCalled();
    });
});
