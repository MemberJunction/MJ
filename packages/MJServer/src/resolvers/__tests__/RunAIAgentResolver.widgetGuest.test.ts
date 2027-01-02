/**
 * @fileoverview Wave C M6 / P0-5 runtime security regression tests for widget-guest elevation
 * and `RunAIAgentResolver` guest cross-scope sanitization + FLS recipient projection.
 */

import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ANONYMOUS_USER_ID, SYSTEM_USER_ID, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import type { PubSubEngine } from 'type-graphql';
import { EDGE_PRE_DISCOVERY_DATA_KEY, type ExecuteAgentResult, type MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { ElevateUserPayload, IsElevatedWidgetGuestPayload } from '../../realtimeWidget/widgetGuestElevation.js';
import type { UserPayload } from '../../types.js';

const hoisted = vi.hoisted(() => ({
    runAgentInConversationMock: vi.fn(),
    followHandoffsMock: vi.fn(),
    projectEntityObjectForCallerMock: vi.fn(),
    publishFinalMock: vi.fn(),
    publishFailureMock: vi.fn(),
    disposeMock: vi.fn(),
    agentByIdMock: vi.fn(),
    canUserRunAgentMock: vi.fn(),
    agentsList: [] as MJAIAgentEntityExtended[],
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    const passthrough = () => (target: unknown) => target;
    return {
        Resolver: passthrough,
        Mutation: noop,
        Query: noop,
        Subscription: noop,
        Arg: noop,
        Args: noop,
        Ctx: noop,
        Root: noop,
        PubSub: noop,
        ObjectType: passthrough,
        InputType: passthrough,
        ArgsType: passthrough,
        Field: noop,
        Directive: noop,
        UseMiddleware: noop,
        registerEnumType: () => undefined,
        Float: Number,
        Int: Number,
        ID: String,
    };
});

vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-agents')>();
    class MockAgentRunner {
        public RunAgentInConversation = (...args: unknown[]) => hoisted.runAgentInConversationMock(...args);
        public FollowHandoffs = (...args: unknown[]) => hoisted.followHandoffsMock(...args);
    }
    return {
        ...actual,
        AgentRunner: MockAgentRunner,
        FormatUserFacingPauseMessage: () => 'Paused',
    };
});

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/aiengine')>();
    return {
        ...actual,
        AIEngine: {
            Instance: {
                Config: vi.fn().mockResolvedValue(undefined),
                GetAgentByID: (id: string) => hoisted.agentByIdMock(id),
                CanUserRunAgent: (id: string, user: UserInfo) => hoisted.canUserRunAgentMock(id, user),
                get Agents() {
                    return hoisted.agentsList;
                },
            },
        },
    };
});

vi.mock('../../generic/fieldSecurityTransport.js', () => ({
    ProjectEntityObjectForCaller: (entity: unknown, recipient?: UserInfo) =>
        hoisted.projectEntityObjectForCallerMock(entity, recipient),
}));

vi.mock('../AgentRunStatusPublisher.js', () => ({
    AgentRunStatusPublisher: class {
        public OnProgress = vi.fn();
        public OnStreaming = vi.fn();
        public PublishFinal = (...args: unknown[]) => hoisted.publishFinalMock(...args);
        public PublishFailure = (...args: unknown[]) => hoisted.publishFailureMock(...args);
        public Dispose = (...args: unknown[]) => hoisted.disposeMock(...args);
    },
}));

vi.mock('../../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        protected GetUserFromPayload(userPayload: UserPayload): UserInfo | undefined {
            return userPayload.userRecord;
        }
    },
}));

import { RunAIAgentResolver } from '../RunAIAgentResolver.js';

const SYSTEM_USER = {
    ID: SYSTEM_USER_ID,
    Email: 'not.set@nowhere.com',
    Type: 'Owner',
    UserRoles: [],
} as Partial<UserInfo> as UserInfo;

const WIDGET_GUEST = {
    ID: ANONYMOUS_USER_ID,
    Email: 'anonymous@magic-link.local',
    IsMagicLinkAnonymous: true,
    AnonymousVisitorID: 'visitor-sid-1',
    MagicLinkScope: { ResourceID: 'visitor-sid-1' } as UserInfo['MagicLinkScope'],
    WidgetGuestContext: { WidgetID: 'widget-1' } as UserInfo['WidgetGuestContext'],
    UserRoles: [],
} as Partial<UserInfo> as UserInfo;

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const GUEST_CONV_ID = '22222222-2222-4222-8222-222222222222';
const GUEST_DETAIL_ID = '33333333-3333-4333-8333-333333333333';
const VICTIM_CONV_ID = '44444444-4444-4444-8444-444444444444';
const VICTIM_DETAIL_ID = '55555555-5555-4555-8555-555555555555';

interface TestableResolver {
    handoffEligiblePayloads: WeakSet<object>;
    stripCrossScopeIdsFromGuestData(
        data: Record<string, unknown> | undefined,
        allowedConversationId: string | undefined,
        allowedConversationDetailId: string | undefined
    ): Record<string, unknown> | undefined;
    executeAIAgent(
        p: DatabaseProviderBase,
        dataSource: unknown,
        agentId: string,
        userPayload: UserPayload,
        messagesJson: string,
        sessionId: string,
        pubSub: PubSubEngine,
        data?: string,
        payload?: string,
        templateData?: string,
        lastRunId?: string,
        autoPopulateLastRunPayload?: boolean,
        configurationId?: string,
        conversationDetailId?: string,
        createArtifacts?: boolean,
        createNotification?: boolean,
        sourceArtifactId?: string,
        sourceArtifactVersionId?: string,
        conversationId?: string,
        runRef?: { current: unknown },
        planMode?: boolean,
        requestedSkillIDs?: string[],
        taskGraphDebug?: string,
        conversationHistoryFrom?: Date,
        trustReservedRunData?: boolean,
        conversationBranchId?: string | null,
        replyDetail?: unknown,
        followHandoffs?: boolean
    ): Promise<{ success: boolean; result: string; errorMessage?: string }>;
}

function makeAgentRunStub(id: string) {
    return {
        ID: id,
        Status: 'Completed',
        ConversationDetailID: GUEST_DETAIL_ID,
        GetAll: () => ({ ID: id, Status: 'Completed', SecretAdminField: 'REDACTED_FOR_GUEST' }),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    const widgetAgent = { ID: AGENT_ID, Name: 'Public Widget Agent', Status: 'Active' } as MJAIAgentEntityExtended;
    hoisted.agentsList = [widgetAgent];
    hoisted.agentByIdMock.mockReturnValue(widgetAgent);
    hoisted.canUserRunAgentMock.mockResolvedValue(true);
    hoisted.projectEntityObjectForCallerMock.mockImplementation((entity: { GetAll: () => Record<string, unknown> }) =>
        entity.GetAll()
    );
});

describe('Wave C — M6: widgetGuestElevation invariants', () => {
    it('preserves ElevatedFrom as the guest principal and detects elevated payloads', () => {
        const guestPayload: UserPayload = {
            email: WIDGET_GUEST.Email,
            userRecord: WIDGET_GUEST,
            sessionId: 'sess-widget-1',
        };
        expect(IsElevatedWidgetGuestPayload(guestPayload)).toBe(false);

        const elevated = ElevateUserPayload(guestPayload, SYSTEM_USER);
        expect(IsElevatedWidgetGuestPayload(elevated)).toBe(true);
        expect(elevated.ElevatedFrom).toBe(WIDGET_GUEST);
        expect(elevated.userRecord).toBe(SYSTEM_USER);
        expect(elevated.sessionId).toBe('sess-widget-1');
    });

    it('refuses to elevate a payload that has no source guest userRecord (fail closed)', () => {
        const emptyPayload: UserPayload = {
            email: '',
            userRecord: undefined,
            sessionId: 'sess-bad',
        };
        expect(() => ElevateUserPayload(emptyPayload, SYSTEM_USER)).toThrow(/without a source guest userRecord/i);
    });
});

describe('Wave C — M6 / P0-5: RunAIAgentResolver runtime widget-guest isolation and FLS projection', () => {
    it('strips ChannelID, AgentChannelID, LastRunID, and cross-scope ConversationID/ConversationDetailID while preserving same-scope IDs', () => {
        const resolver = new RunAIAgentResolver() as unknown as TestableResolver;

        const crossScopeCleaned = resolver.stripCrossScopeIdsFromGuestData(
            {
                ChannelID: 'chan-victim-1',
                AgentChannelID: 'chan-victim-2',
                LastRunID: 'run-victim-1',
                ConversationID: VICTIM_CONV_ID,
                ConversationDetailID: VICTIM_DETAIL_ID,
                theme: 'light',
            },
            GUEST_CONV_ID,
            GUEST_DETAIL_ID
        );
        expect(crossScopeCleaned).toEqual({ theme: 'light' });

        const sameScopeCleaned = resolver.stripCrossScopeIdsFromGuestData(
            {
                ConversationID: GUEST_CONV_ID,
                ConversationDetailID: GUEST_DETAIL_ID,
                locale: 'en-US',
            },
            GUEST_CONV_ID,
            GUEST_DETAIL_ID
        );
        expect(sameScopeCleaned).toEqual({
            ConversationID: GUEST_CONV_ID,
            ConversationDetailID: GUEST_DETAIL_ID,
            locale: 'en-US',
        });
    });

    it('executes elevated widget-guest runs with guest clientToolOwnerUser/ConversationWriter, stripped data, disabled handoffChain, and projects agentRun for ElevatedFrom (never SYSTEM_USER)', async () => {
        const resolver = new RunAIAgentResolver() as unknown as TestableResolver;
        const elevatedPayload = ElevateUserPayload(
            { email: WIDGET_GUEST.Email, userRecord: WIDGET_GUEST, sessionId: 'sess-widget-1' },
            SYSTEM_USER
        );
        // Even if payload is marked handoff-eligible, widget-guest runs without HostAllowedAgentIDs must disable handoffs
        resolver.handoffEligiblePayloads.add(elevatedPayload);

        hoisted.runAgentInConversationMock.mockResolvedValue({
            conversationId: GUEST_CONV_ID,
            agentResponseDetailId: GUEST_DETAIL_ID,
            agentResult: {
                success: true,
                payload: { reply: 'Hello visitor' },
                agentRun: makeAgentRunStub('run-guest-1'),
            } as unknown as ExecuteAgentResult,
        });

        const res = await resolver.executeAIAgent(
            {} as DatabaseProviderBase,
            {},
            AGENT_ID,
            elevatedPayload,
            JSON.stringify([{ role: 'user', content: 'Hi' }]),
            'sess-widget-1',
            {} as PubSubEngine,
            JSON.stringify({
                ChannelID: 'chan-victim-999',
                LastRunID: 'run-victim-999',
                ConversationID: VICTIM_CONV_ID,
                safeKey: 'kept',
            }),
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            GUEST_DETAIL_ID,
            false,
            false,
            undefined,
            undefined,
            GUEST_CONV_ID
        );

        expect(res.success).toBe(true);
        expect(hoisted.runAgentInConversationMock).toHaveBeenCalledTimes(1);
        const [sourceParams, convOpts] = hoisted.runAgentInConversationMock.mock.calls[0] as [
            Record<string, unknown>,
            Record<string, unknown>,
        ];
        expect(sourceParams['clientToolOwnerUser']).toBe(WIDGET_GUEST);
        expect(sourceParams['handoffChain']).toBeUndefined();
        expect(sourceParams['data']).toEqual({ safeKey: 'kept' });
        expect(convOpts['ConversationWriter']).toBe(WIDGET_GUEST);

        // P0-5: sanitizeAgentResult MUST pass ElevatedFrom (WIDGET_GUEST), NEVER SYSTEM_USER, to ProjectEntityObjectForCaller!
        expect(hoisted.projectEntityObjectForCallerMock).toHaveBeenCalledTimes(1);
        expect(hoisted.projectEntityObjectForCallerMock.mock.calls[0][1]).toBe(WIDGET_GUEST);
    });

    it('P0-5: passes ElevatedFrom (WIDGET_GUEST) to sanitizeAgentResult across ALL handoff hop projection call sites', async () => {
        const resolver = new RunAIAgentResolver() as unknown as TestableResolver;
        const elevatedPayload = ElevateUserPayload(
            { email: WIDGET_GUEST.Email, userRecord: WIDGET_GUEST, sessionId: 'sess-widget-handoff' },
            SYSTEM_USER
        );
        resolver.handoffEligiblePayloads.add(elevatedPayload);

        const sourceResult = {
            success: true,
            payload: {},
            handoff: { targetAgentId: 'agent-2', targetAgentName: 'Specialist', brief: 'Help guest' },
            agentRun: makeAgentRunStub('run-hop-0'),
        } as unknown as ExecuteAgentResult;

        const targetResult = {
            success: true,
            payload: {},
            agentRun: makeAgentRunStub('run-hop-1'),
        } as unknown as ExecuteAgentResult;

        hoisted.runAgentInConversationMock.mockResolvedValue({
            conversationId: GUEST_CONV_ID,
            agentResponseDetailId: GUEST_DETAIL_ID,
            agentResult: sourceResult,
        });

        hoisted.followHandoffsMock.mockImplementation(
            async (input: {
                hooks?: {
                    OnHopStart?: (
                        hop: { targetConversationDetailId: string },
                        prev: { agentResult: ExecuteAgentResult; conversationDetailId: string }
                    ) => void;
                };
            }) => {
                input.hooks?.OnHopStart?.(
                    { targetConversationDetailId: 'detail-hop-1' },
                    { agentResult: sourceResult, conversationDetailId: GUEST_DETAIL_ID }
                );
                return [
                    {
                        hopIndex: 0,
                        targetConversationDetailId: 'detail-hop-1',
                        agentResult: targetResult,
                    },
                ];
            }
        );

        const res = await resolver.executeAIAgent(
            {} as DatabaseProviderBase,
            {},
            AGENT_ID,
            elevatedPayload,
            JSON.stringify([{ role: 'user', content: 'Escalate' }]),
            'sess-widget-handoff',
            {} as PubSubEngine,
            JSON.stringify({ ALL_AVAILABLE_AGENTS: [{ ID: AGENT_ID }, { ID: 'agent-2' }] }),
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            GUEST_DETAIL_ID,
            false,
            false,
            undefined,
            undefined,
            GUEST_CONV_ID,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            true // trustReservedRunData so host-allowlisted handoff runs
        );

        expect(res.success).toBe(true);
        // All 3 sanitizeAgentResult call sites (OnHopStart, lastOutcome, final source return) MUST project for WIDGET_GUEST!
        expect(hoisted.projectEntityObjectForCallerMock).toHaveBeenCalledTimes(3);
        for (const call of hoisted.projectEntityObjectForCallerMock.mock.calls) {
            expect(call[1]).toBe(WIDGET_GUEST);
        }
    });

    it('P1-2: sanitizes EdgePreDiscoveryHint under ElevatedFrom (WIDGET_GUEST), stripping private agents accessible only to SYSTEM_USER', async () => {
        const INTERNAL_AGENT_ID = '66666666-6666-4666-8666-666666666666';
        const widgetAgent = { ID: AGENT_ID, Name: 'Public Widget Agent', Status: 'Active', InvocationMode: 'Any', ParentID: null } as MJAIAgentEntityExtended;
        const internalAgent = { ID: INTERNAL_AGENT_ID, Name: 'Internal Finance Agent', Status: 'Active', InvocationMode: 'Any', ParentID: null } as MJAIAgentEntityExtended;
        hoisted.agentsList = [widgetAgent, internalAgent];

        const filterSpy = vi
            .spyOn(AIAgentPermissionHelper, 'FilterRunnableAgents')
            .mockImplementation(async (agents, user) =>
                user.ID === SYSTEM_USER_ID ? agents : agents.filter((a) => a.ID === AGENT_ID)
            );

        const resolver = new RunAIAgentResolver() as unknown as TestableResolver;
        const elevatedPayload = ElevateUserPayload(
            { email: WIDGET_GUEST.Email, userRecord: WIDGET_GUEST, sessionId: 'sess-widget-edge' },
            SYSTEM_USER
        );

        hoisted.runAgentInConversationMock.mockResolvedValue({
            conversationId: GUEST_CONV_ID,
            agentResponseDetailId: GUEST_DETAIL_ID,
            agentResult: {
                success: true,
                payload: {},
                agentRun: makeAgentRunStub('run-guest-edge'),
            } as unknown as ExecuteAgentResult,
        });

        try {
            const res = await resolver.executeAIAgent(
                {} as DatabaseProviderBase,
                {},
                AGENT_ID,
                elevatedPayload,
                JSON.stringify([{ role: 'user', content: 'Show payroll' }]),
                'sess-widget-edge',
                {} as PubSubEngine,
                JSON.stringify({
                    [EDGE_PRE_DISCOVERY_DATA_KEY]: {
                        agentId: INTERNAL_AGENT_ID,
                        agentName: 'Internal Finance Agent',
                        confidence: 0.99,
                    },
                    safeKey: 'kept',
                }),
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                GUEST_DETAIL_ID,
                false,
                false,
                undefined,
                undefined,
                GUEST_CONV_ID
            );

            expect(res.success).toBe(true);
            expect(filterSpy).toHaveBeenCalledWith([widgetAgent, internalAgent], WIDGET_GUEST);
            const [sourceParams] = hoisted.runAgentInConversationMock.mock.calls[0] as [Record<string, unknown>];
            expect(sourceParams['data']).toEqual({ safeKey: 'kept' });
        } finally {
            filterSpy.mockRestore();
        }
    });
});
