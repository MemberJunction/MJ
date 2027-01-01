/**
 * Unit tests for TeamsAdapter.
 *
 * Tests Teams-specific behavior: activity mapping, bot mention detection,
 * mention stripping, typing indicator, streaming messages, final messages,
 * and Adaptive Card formatting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ConversationParameters, ConversationReference, TurnContext } from 'botbuilder';
import type { UserInfo } from '@memberjunction/core';
import { TeamsAdapter, TeamsAdapterOptions } from '../teams/TeamsAdapter.js';
import { TeamsConversationReferenceStore } from '../teams/TeamsConversationReferenceStore.js';
import { MessagingAdapterSettings, IncomingMessage, AgentResponseMetadata, DataPreview } from '../base/types.js';
import type { ArtifactFile, ArtifactFileType } from '../base/artifact-file-exporter.js';

// ─── Mock botbuilder ─────────────────────────────────────────────────────────

const mocks = vi.hoisted(() => {
    const sendActivity = vi.fn().mockResolvedValue({ id: 'activity-id-1' });
    const updateActivity = vi.fn().mockResolvedValue({});
    const deleteActivity = vi.fn().mockResolvedValue(undefined);
    const getConversationReference = vi.fn().mockReturnValue({ conversation: { id: 'conv-1' } });
    const getMember = vi.fn().mockResolvedValue({ email: 'bot@company.com', userPrincipalName: 'bot@company.com' });
    return { sendActivity, updateActivity, deleteActivity, getConversationReference, getMember };
});

const aiEngineState = vi.hoisted(() => ({
    agents: [{ ID: 'agent-guid-123', Name: 'Default Agent', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null }] as Array<Record<string, unknown>>,
    permissions: [] as Array<Record<string, unknown>>,
}));

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/ai-engine-base')>();
    const mockInstance = {
        Config: vi.fn().mockResolvedValue(undefined),
        get Agents() { return aiEngineState.agents; },
        get AgentPermissions() { return aiEngineState.permissions; },
    };
    return {
        ...orig,
        AIAgentPermissionHelper: {
            IsDirectlyDiscoverable: orig.AIAgentPermissionHelper.IsDirectlyDiscoverable.bind(orig.AIAgentPermissionHelper),
            ComputeEffectivePermissionsSync: orig.AIAgentPermissionHelper.ComputeEffectivePermissionsSync.bind(orig.AIAgentPermissionHelper),
            GetEffectivePermissions: vi.fn(async (agentId: string, user: unknown) => {
                const agent = aiEngineState.agents.find(
                    a => String(a['ID'] ?? '').toLowerCase() === agentId.toLowerCase()
                );
                if (!agent) {
                    return { canView: false, canRun: false, canEdit: false, canDelete: false, isOwner: false };
                }
                return orig.AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                    agent as never,
                    aiEngineState.agents as never,
                    aiEngineState.permissions as never,
                    user as never
                );
            }),
        },
        AIEngineBase: {
            get Instance() { return mockInstance; },
        },
    };
});

vi.mock('botbuilder', () => {
    return {
        TurnContext: {
            getConversationReference: mocks.getConversationReference
        },
        TeamsInfo: {
            getMember: mocks.getMember
        },
        ActivityTypes: {
            Typing: 'typing',
            Message: 'message'
        },
        CloudAdapter: vi.fn(),
        ConfigurationBotFrameworkAuthentication: vi.fn(),
    };
});

// Mock external MJ dependencies
vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, RunView: vi.fn(), LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/generic-database-provider', () => {
    // Models the real UserCache: BaseSingleton's constructor returns the shared instance, and
    // `Instance` is the only supported accessor (see BaseMessagingAdapter.test.ts for the full
    // note — `new UserCache()` wipes the shared cache and is why this mock must expose Instance).
    const users = [
        { ID: 'fallback', Email: 'bot@company.com', Name: 'Service Account' },
        { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice', IsActive: true },
    ];
    const store: { instance?: MockUserCache } = {};
    class MockUserCache {
        _users = users;
        get Users() { return this._users; }
        UserByEmail(email: string) {
            const normalized = email.trim().toLowerCase();
            return this._users.find((u) => u.Email.toLowerCase() === normalized);
        }
        static get Instance(): MockUserCache {
            if (!store.instance) store.instance = new MockUserCache();
            return store.instance;
        }
    }
    return { UserCache: MockUserCache };
});

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: vi.fn().mockImplementation(() => ({
        RunAgent: vi.fn().mockResolvedValue({ success: true, payload: 'ok', agentRun: { Steps: [] } })
    }))
}));

// ─── Test setup ──────────────────────────────────────────────────────────────

const TRUSTED_TENANT_ID = '11111111-1111-1111-1111-111111111111';
const FOREIGN_TENANT_ID = '22222222-2222-2222-2222-222222222222';
const EXTRA_ALLOWED_TENANT_ID = '33333333-3333-3333-3333-333333333333';

const defaultSettings: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage',
    ContextUserEmail: 'bot@company.com',
    BotToken: '',
    MicrosoftAppId: 'ms-app-id-123',
    MicrosoftAppPassword: 'ms-app-password',
    MicrosoftAppTenantId: TRUSTED_TENANT_ID,
    MaxThreadMessages: 50,
    ShowTypingIndicator: true,
    StreamingUpdateIntervalMs: 1000,
};

function createMockTurnContext(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        activity: {
            id: 'activity-1',
            text: 'Hello Teams bot',
            from: { id: 'user-teams-1', name: 'Test User' },
            channelId: 'msteams',
            conversation: { id: 'conv-1', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
            timestamp: new Date().toISOString(),
            entities: [],
            ...overrides,
        },
        sendActivity: mocks.sendActivity,
        updateActivity: mocks.updateActivity,
        deleteActivity: mocks.deleteActivity,
    };
}

async function createInitializedAdapter(
    settings?: Partial<MessagingAdapterSettings>,
    agents: Array<{ ID: string; Name: string }> = [{ ID: 'agent-guid-123', Name: 'Default Agent' }],
    options?: TeamsAdapterOptions
): Promise<TeamsAdapter> {
    aiEngineState.agents = agents.map(a => ({ ...a, Status: 'Active', InvocationMode: 'Top-Level', ParentID: null }));
    // An agent with no permission rows is open only to its owner, so each agent gets a row
    // that lets every signed-in user view and run it.
    aiEngineState.permissions = agents.map(a => ({
        AgentID: a.ID, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false,
    }));
    const { RunView } = await import('@memberjunction/core');
    vi.mocked(RunView).mockImplementation(() => ({
        RunView: vi.fn().mockResolvedValue({
            Success: true,
            Results: agents
        })
    }) as ReturnType<typeof vi.fn>);

    const adapter = new TeamsAdapter({ ...defaultSettings, ...settings }, options);
    await adapter.Initialize();
    return adapter;
}

/** Keeps references in memory, so two adapter instances can share them like a database. */
class InMemoryReferenceStore implements TeamsConversationReferenceStore {
    private readonly saved: Array<{ UserID: string; Reference: Partial<ConversationReference> }> = [];

    public async Load(user: UserInfo): Promise<Partial<ConversationReference> | null> {
        return this.saved.find((s) => s.UserID === user.ID)?.Reference ?? null;
    }

    public async Save(user: UserInfo, reference: Partial<ConversationReference>): Promise<boolean> {
        this.saved.push({ UserID: user.ID, Reference: reference });
        return true;
    }

    public async Delete(user: UserInfo): Promise<boolean> {
        this.saved.splice(0, this.saved.length, ...this.saved.filter((s) => s.UserID !== user.ID));
        return true;
    }
}

const aliceUser = { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice', IsActive: true } as UserInfo;

/** The reference Bot Framework builds for an incoming DM from Alice. */
const aliceIncomingReference: Partial<ConversationReference> = {
    activityId: 'activity-1',
    channelId: 'msteams',
    serviceUrl: 'https://smba.trafficmanager.net/amer/',
    conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID, isGroup: false, name: '' },
    bot: { id: '28:ms-app-id-123', name: 'MJ' },
    user: { id: '29:alice', name: 'Alice', aadObjectId: 'aad-alice' },
    locale: 'en-US',
};

function aliceDirectMessageTurn(): TurnContext {
    return createMockTurnContext({
        from: { id: '29:alice', name: 'Alice', aadObjectId: 'aad-alice' },
        conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
    }) as unknown as TurnContext;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('TeamsAdapter', () => {
    beforeEach(() => {
        mocks.sendActivity.mockReset().mockResolvedValue({ id: 'activity-id-1' });
        mocks.updateActivity.mockReset().mockResolvedValue({});
        mocks.deleteActivity.mockReset().mockResolvedValue(undefined);
        mocks.getConversationReference.mockReset().mockReturnValue({ conversation: { id: 'conv-1' } });
        mocks.getMember.mockReset().mockResolvedValue({ email: 'bot@company.com', userPrincipalName: 'bot@company.com' });
    });

    describe('MapTeamsActivity', () => {
        let adapter: TeamsAdapter;

        beforeEach(async () => {
            adapter = await createInitializedAdapter();
        });

        it('should map a personal (DM) activity correctly', () => {
            const turnContext = createMockTurnContext();
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.MessageID).toBe('activity-1');
            expect(msg.Text).toBe('Hello Teams bot');
            expect(msg.SenderID).toBe('user-teams-1');
            expect(msg.SenderName).toBe('Test User');
            expect(msg.ChannelID).toBe('msteams');
            expect(msg.ThreadID).toBe('conv-1');
            expect(msg.IsDirectMessage).toBe(true);
            expect(msg.IsBotMention).toBe(false);
        });

        it('should map a channel activity correctly', () => {
            const turnContext = createMockTurnContext({
                conversation: { id: 'conv-channel', conversationType: 'channel' },
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsDirectMessage).toBe(false);
        });

        it('should map a group chat activity correctly', () => {
            const turnContext = createMockTurnContext({
                conversation: { id: 'conv-group', conversationType: 'groupChat' },
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsDirectMessage).toBe(false);
            expect(msg.ThreadID).toBe('conv-group');
        });

        // Regression: Teams used to leave MentionedAgentNames unset, so `resolveAgent` fell
        // straight through to the default agent and no other agent was reachable from Teams
        // at all. These assert the field is POPULATED — the routing decision itself is
        // BaseMessagingAdapter's and is covered there.
        it('should extract a mentioned agent name so Teams can route past the default', async () => {
            const multi = await createInitializedAdapter(undefined, [
                { ID: 'agent-guid-123', Name: 'Default Agent' },
                { ID: 'agent-guid-456', Name: 'Sage' },
            ]);
            const turnContext = createMockTurnContext({ text: '@Sage hi' });
            const msg = multi.MapTeamsActivity(turnContext as never);

            expect(msg.MentionedAgentNames).toEqual(['Sage']);
        });

        it('should extract no agent names when none is mentioned', () => {
            const turnContext = createMockTurnContext({ text: 'Hello Teams bot' });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.MentionedAgentNames).toEqual([]);
        });

        // The bot's own Teams mention arrives as `<at>Name</at>`. If that were matched as an
        // agent mention, every addressed message would "name" an agent and thread affinity
        // would key off the bot instead of the human's choice.
        it('should not treat the bot\'s own <at> mention as an agent mention', async () => {
            const multi = await createInitializedAdapter(undefined, [
                { ID: 'agent-guid-123', Name: 'Default Agent' },
                { ID: 'agent-guid-456', Name: 'Sage' },
            ]);
            const turnContext = createMockTurnContext({ text: '<at>Sage</at> what is the status' });
            const msg = multi.MapTeamsActivity(turnContext as never);

            expect(msg.MentionedAgentNames).toEqual([]);
        });

        it('should extract sender email when available', () => {
            const turnContext = createMockTurnContext({
                from: { id: 'user-1', name: 'Alice', email: 'alice@example.com' },
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.SenderEmail).toBe('alice@example.com');
        });

        it('should handle missing sender email gracefully', () => {
            const turnContext = createMockTurnContext({
                from: { id: 'user-1', name: 'Bob' },
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.SenderEmail).toBeUndefined();
        });

        it('should handle missing activity id', () => {
            const turnContext = createMockTurnContext({ id: undefined });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.MessageID).toBe('');
        });

        it('should handle missing text', () => {
            const turnContext = createMockTurnContext({ text: undefined });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.Text).toBe('');
        });

        it('should store conversation reference', () => {
            const turnContext = createMockTurnContext();
            adapter.MapTeamsActivity(turnContext as never);

            expect(mocks.getConversationReference).toHaveBeenCalled();
        });

        it('should set RawEvent with activity and turnContext', () => {
            const turnContext = createMockTurnContext();
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.RawEvent).toBeDefined();
            expect((msg.RawEvent as Record<string, unknown>)['turnContext']).toBe(turnContext);
        });

        it('should use current date when activity has no timestamp', () => {
            const before = Date.now();
            const turnContext = createMockTurnContext({ timestamp: undefined });
            const msg = adapter.MapTeamsActivity(turnContext as never);
            const after = Date.now();

            expect(msg.Timestamp.getTime()).toBeGreaterThanOrEqual(before);
            expect(msg.Timestamp.getTime()).toBeLessThanOrEqual(after);
        });
    });

    describe('hasBotMention (via MapTeamsActivity)', () => {
        let adapter: TeamsAdapter;

        beforeEach(async () => {
            adapter = await createInitializedAdapter();
        });

        it('should detect bot mention when bot ID matches entity', () => {
            const turnContext = createMockTurnContext({
                entities: [
                    {
                        type: 'mention',
                        mentioned: { id: 'ms-app-id-123', name: 'TestBot' }
                    }
                ]
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(true);
        });

        it('should not detect mention when mentioned ID does not match bot', () => {
            const turnContext = createMockTurnContext({
                entities: [
                    {
                        type: 'mention',
                        mentioned: { id: 'other-user-id', name: 'OtherUser' }
                    }
                ]
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(false);
        });

        it('should not detect mention when entity type is not mention', () => {
            const turnContext = createMockTurnContext({
                entities: [
                    { type: 'clientInfo', locale: 'en-US' }
                ]
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(false);
        });

        it('should not detect mention when entities array is empty', () => {
            const turnContext = createMockTurnContext({ entities: [] });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(false);
        });

        it('should not detect mention when entities is undefined', () => {
            const turnContext = createMockTurnContext({ entities: undefined });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(false);
        });

        it('should detect bot mention among multiple entities', () => {
            const turnContext = createMockTurnContext({
                entities: [
                    { type: 'clientInfo', locale: 'en-US' },
                    { type: 'mention', mentioned: { id: 'other-user', name: 'User' } },
                    { type: 'mention', mentioned: { id: 'ms-app-id-123', name: 'Bot' } },
                ]
            });
            const msg = adapter.MapTeamsActivity(turnContext as never);

            expect(msg.IsBotMention).toBe(true);
        });
    });

    describe('stripBotMention (via HandleMessage text processing)', () => {
        let adapter: TeamsAdapter;

        beforeEach(async () => {
            adapter = await createInitializedAdapter();
        });

        it('should strip <at>BotName</at> from text', () => {
            // Access the protected method via a typed cast
            const result = (adapter as unknown as { stripBotMention(text: string): string }).stripBotMention(
                '<at>TestBot</at> what is the weather?'
            );
            expect(result).toBe('what is the weather?');
        });

        it('should handle multiple <at> mentions', () => {
            const result = (adapter as unknown as { stripBotMention(text: string): string }).stripBotMention(
                '<at>Bot1</at> hello <at>Bot2</at> world'
            );
            expect(result).toBe('hello  world');
        });

        it('should return original text when no mentions present', () => {
            const result = (adapter as unknown as { stripBotMention(text: string): string }).stripBotMention(
                'just a regular message'
            );
            expect(result).toBe('just a regular message');
        });

        it('should handle empty string', () => {
            const result = (adapter as unknown as { stripBotMention(text: string): string }).stripBotMention('');
            expect(result).toBe('');
        });
    });

    describe('showTypingIndicator', () => {
        it('should send a Typing activity', async () => {
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext();
            const msg = adapter.MapTeamsActivity(turnContext as never);

            // Invoke HandleMessage which triggers typing indicator
            await adapter.HandleMessage(msg);

            const typingCall = mocks.sendActivity.mock.calls.find(
                (call: Record<string, unknown>[]) => (call[0] as Record<string, unknown>).type === 'typing'
            );
            expect(typingCall).toBeDefined();
        });

        it('should not send typing when disabled', async () => {
            const adapter = await createInitializedAdapter({ ShowTypingIndicator: false });
            const turnContext = createMockTurnContext();
            const msg = adapter.MapTeamsActivity(turnContext as never);

            await adapter.HandleMessage(msg);

            const typingCall = mocks.sendActivity.mock.calls.find(
                (call: Record<string, unknown>[]) => (call[0] as Record<string, unknown>).type === 'typing'
            );
            expect(typingCall).toBeUndefined();
        });
    });

    describe('sendOrUpdateStreamingMessage', () => {
        let adapter: TeamsAdapter;

        beforeEach(async () => {
            adapter = await createInitializedAdapter();
        });

        it('should send a new message when no existing message ID', async () => {
            const turnContext = createMockTurnContext();
            const msg: IncomingMessage = {
                MessageID: 'act-1',
                Text: 'hello',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext }
            };

            const sendOrUpdate = (adapter as unknown as {
                sendOrUpdateStreamingMessage(msg: IncomingMessage, content: string, existingId: string | null): Promise<string>
            }).sendOrUpdateStreamingMessage.bind(adapter);

            const result = await sendOrUpdate(msg, 'streaming content', null);

            expect(mocks.sendActivity).toHaveBeenCalledWith('streaming content ...');
            expect(result).toBe('activity-id-1');
        });

        it('should update existing message when message ID provided', async () => {
            const turnContext = createMockTurnContext();
            const msg: IncomingMessage = {
                MessageID: 'act-1',
                Text: 'hello',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext }
            };

            const sendOrUpdate = (adapter as unknown as {
                sendOrUpdateStreamingMessage(msg: IncomingMessage, content: string, existingId: string | null): Promise<string>
            }).sendOrUpdateStreamingMessage.bind(adapter);

            const result = await sendOrUpdate(msg, 'updated content', 'existing-msg-id');

            expect(mocks.updateActivity).toHaveBeenCalledWith(expect.objectContaining({
                id: 'existing-msg-id',
                text: 'updated content ...'
            }));
            expect(result).toBe('existing-msg-id');
        });
    });

    describe('sendFinalMessage', () => {
        it('should send message with Adaptive Card attachment', async () => {
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext();
            const msg: IncomingMessage = {
                MessageID: 'act-1',
                Text: 'hello',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext }
            };

            const sendFinal = (adapter as unknown as {
                sendFinalMessage(msg: IncomingMessage, response: { PlainText: string; RichPayload: Record<string, unknown> }): Promise<void>
            }).sendFinalMessage.bind(adapter);

            await sendFinal(msg, {
                PlainText: 'Hello world',
                RichPayload: { type: 'AdaptiveCard', body: [] }
            });

            expect(mocks.sendActivity).toHaveBeenCalledWith(expect.objectContaining({
                type: 'message',
                attachments: [
                    {
                        contentType: 'application/vnd.microsoft.card.adaptive',
                        content: { type: 'AdaptiveCard', body: [] }
                    }
                ]
            }));
            // text should NOT be present — it causes duplicate content in Web Chat/Teams
            const sentActivity = mocks.sendActivity.mock.calls[0][0] as Record<string, unknown>;
            expect(sentActivity.text).toBeUndefined();
        });
    });

    describe('updateFinalMessage', () => {
        it('should update message with Adaptive Card attachment', async () => {
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext();
            const msg: IncomingMessage = {
                MessageID: 'act-1',
                Text: 'hello',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext }
            };

            const updateFinal = (adapter as unknown as {
                updateFinalMessage(msg: IncomingMessage, msgId: string, response: { PlainText: string; RichPayload: Record<string, unknown> }): Promise<void>
            }).updateFinalMessage.bind(adapter);

            await updateFinal(msg, 'msg-to-update', {
                PlainText: 'Final response',
                RichPayload: { type: 'AdaptiveCard', body: [] }
            });

            expect(mocks.updateActivity).toHaveBeenCalledWith(expect.objectContaining({
                id: 'msg-to-update',
                type: 'message',
                attachments: [
                    {
                        contentType: 'application/vnd.microsoft.card.adaptive',
                        content: { type: 'AdaptiveCard', body: [] }
                    }
                ]
            }));
        });
    });

    describe('formatResponse', () => {
        it('should return PlainText and Adaptive Card RichPayload', async () => {
            const adapter = await createInitializedAdapter();
            const formatResp = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string): Promise<{ PlainText: string; RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const mockAgent = { Name: 'TestBot', LogoURL: null };
            const result = await formatResp(null, mockAgent, '# Hello\n\nThis is **bold**.');

            expect(result.PlainText).toBe('# Hello\n\nThis is **bold**.');
            expect(result.RichPayload).toHaveProperty('type', 'AdaptiveCard');
            expect(result.RichPayload).toHaveProperty('version', '1.4');
            expect(result.RichPayload).toHaveProperty('body');
            expect(Array.isArray(result.RichPayload.body)).toBe(true);
        });
    });

    describe('report artifacts', () => {
        function directMessage(): IncomingMessage {
            return {
                MessageID: 'act-1',
                Text: 'show me sales by region',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext: createMockTurnContext() },
            };
        }

        it('names the report in the card and opens it with "Open report"', async () => {
            const adapter = await createInitializedAdapter({ ExplorerBaseURL: 'https://explorer.example.com' });
            const formatResp = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await formatResp(
                { success: true },
                { Name: 'Sage', LogoURL: null },
                'Here is your report.',
                { ArtifactId: 'art-1', Report: { Title: 'Sales by Region', Description: null } }
            );

            expect(JSON.stringify(response.RichPayload.body)).toContain('Sales by Region');
            expect(response.RichPayload.actions).toContainEqual(expect.objectContaining({ title: 'Open report' }));
        });

        it('sends the report picture as an inline image', async () => {
            const adapter = await createInitializedAdapter();
            const sendImage = (adapter as unknown as {
                SendReportImage(message: IncomingMessage, image: Record<string, string>): Promise<void>
            }).SendReportImage.bind(adapter);

            await sendImage(directMessage(), {
                modality: 'image',
                mimeType: 'image/png',
                data: 'cG5n',
                fileName: 'Sales by Region.png',
                label: 'Sales by Region',
            });

            expect(mocks.sendActivity).toHaveBeenCalledWith(expect.objectContaining({
                type: 'message',
                attachments: [{ contentType: 'image/png', contentUrl: 'data:image/png;base64,cG5n', name: 'Sales by Region.png' }],
            }));
        });

        it('sends the picture title as plain text, so an agent-written title cannot add a link', async () => {
            const adapter = await createInitializedAdapter();
            const sendImage = (adapter as unknown as {
                SendReportImage(message: IncomingMessage, image: Record<string, string>): Promise<void>
            }).SendReportImage.bind(adapter);

            await sendImage(directMessage(), { mimeType: 'image/png', data: 'cG5n', label: 'Sales [click](https://evil.example)' });

            expect(mocks.sendActivity).toHaveBeenCalledWith(expect.objectContaining({ textFormat: 'plain' }));
        });
    });

    describe('data previews', () => {
        const preview: DataPreview = {
            Kind: 'data', Title: 'Actions', TotalRowCount: 361, SQL: null,
            Columns: ['Action'], Rows: [['Action 1']], MoreTableCount: 0,
        };

        it('names the data in the card and leaves the rows to a separate message', async () => {
            const adapter = await createInitializedAdapter({ ExplorerBaseURL: 'https://explorer.example.com' });
            const formatResp = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await formatResp(
                { success: true },
                { Name: 'Query Builder', LogoURL: null },
                'Identified 361 actions.',
                { ArtifactId: 'art-1', Preview: preview }
            );

            const body = JSON.stringify(response.RichPayload.body);
            expect(body).toContain('Actions · 361 rows');
            expect(body).not.toContain('"type":"Table"');
        });

        it('shows a code preview in a Teams CodeBlock', async () => {
            const adapter = await createInitializedAdapter({ ExplorerBaseURL: 'https://explorer.example.com' });
            const formatResp = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await formatResp(
                { success: true },
                { Name: 'Query Builder', LogoURL: null },
                'Here is the query.',
                { ArtifactId: 'art-1', Preview: { Kind: 'text', Title: 'Active users', Format: 'code', Language: 'SQL', Text: 'SELECT 1', Note: null } }
            );

            expect(JSON.stringify(response.RichPayload.body)).toContain('"type":"CodeBlock","codeSnippet":"SELECT 1","language":"SQL"');
        });

        it('sends the rows as a Markdown table, which Teams lets the reader scroll sideways', async () => {
            const adapter = await createInitializedAdapter();
            const sendTable = (adapter as unknown as {
                SendDataTable(message: IncomingMessage, preview: DataPreview): Promise<void>
            }).SendDataTable.bind(adapter);

            await sendTable({
                MessageID: 'act-1',
                Text: 'query-builder actions with more than 7 parameters',
                SenderID: 'user-1',
                SenderName: 'User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: true,
                IsBotMention: false,
                Timestamp: new Date(),
                RawEvent: { turnContext: createMockTurnContext() },
            }, preview);

            expect(mocks.sendActivity).toHaveBeenCalledWith(expect.objectContaining({
                type: 'message',
                textFormat: 'extendedmarkdown',
                text: expect.stringContaining('| Action 1 |'),
            }));
        });
    });

    describe('artifact files', () => {
        const file: ArtifactFile = {
            FileName: 'Actions.csv',
            Data: new TextEncoder().encode('Action,Parameters\r\nA,1\r\nB,2\r\nC,3'),
            Description: '3 rows in CSV format.',
        };
        const dataFileTypes: ArtifactFileType[] = [{ Key: 'excel', Name: 'Excel' }, { Key: 'csv', Name: 'CSV' }, { Key: 'json', Name: 'JSON' }];
        const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date('2026-12-02T05:24:44Z'));
        });

        afterEach(() => {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        });

        /** The parts of the adapter these tests call. */
        type FileAdapter = {
            LoadArtifactFileTypes(message: IncomingMessage, artifactId: string, contextUser: UserInfo): Promise<ArtifactFileType[]>;
            ListArtifactFileTypes(artifactId: string, contextUser: UserInfo): Promise<ArtifactFileType[]>;
            BuildArtifactFile(artifactId: string, fileTypeKey: string, contextUser: UserInfo): Promise<ArtifactFile | null>;
            resolveContextUser(message: IncomingMessage): Promise<UserInfo | null>;
            formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>;
        };

        async function fileAdapter(
            options?: TeamsAdapterOptions,
            clicker: UserInfo | null = sender,
        ): Promise<{ adapter: TeamsAdapter; files: FileAdapter; build: ReturnType<typeof vi.fn> }> {
            const adapter = await createInitializedAdapter({ SendArtifactFiles: true }, undefined, options);
            const files = adapter as unknown as FileAdapter;
            files.ListArtifactFileTypes = vi.fn(async () => dataFileTypes);
            files.resolveContextUser = vi.fn(async () => clicker);
            const build = vi.fn(async () => file);
            files.BuildArtifactFile = build;
            mocks.sendActivity.mockImplementation(async (activity: { attachments?: Array<{ contentType: string }> }) =>
                ({ id: activity.attachments?.[0]?.contentType === 'application/vnd.microsoft.teams.card.file.consent' ? 'upload-card-1' : 'activity-id-1' }));
            return { adapter, files, build };
        }

        function chatMessage(isDirectMessage: boolean): IncomingMessage {
            return {
                MessageID: 'act-1',
                Text: 'query-builder actions with more than 7 parameters',
                SenderID: 'user-teams-1',
                SenderName: 'Test User',
                ChannelID: 'msteams',
                ThreadID: null,
                IsDirectMessage: isDirectMessage,
                IsBotMention: !isDirectMessage,
                Timestamp: new Date(),
                RawEvent: { turnContext: createMockTurnContext() },
            };
        }

        /** The attachments of every message the adapter sent, in order. */
        function sentAttachments(): Array<Record<string, unknown>> {
            return mocks.sendActivity.mock.calls.flatMap(([activity]) =>
                ((activity as { attachments?: Array<Record<string, unknown>> }).attachments ?? []));
        }

        /** The message Teams sends when the user clicks a file button on the reply card. */
        function fileButtonClick(fileTypeKey: string, conversationType = 'personal'): TurnContext {
            return createMockTurnContext({
                type: 'message',
                text: undefined,
                value: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: fileTypeKey },
                localTimezone: 'America/Chicago',
                replyToId: 'reply-card-1',
                conversation: { id: 'conv-1', conversationType, tenantId: TRUSTED_TENANT_ID },
            }) as unknown as TurnContext;
        }

        /** The ID of the pending file that the upload card carries. */
        function uploadCardFileId(): string {
            const card = sentAttachments().find((a) => a.contentType === 'application/vnd.microsoft.teams.card.file.consent');
            return (card!.content as { acceptContext: { mjFileId: string } }).acceptContext.mjFileId;
        }

        /** The invoke Teams sends when a user clicks Allow or Decline on the upload card. */
        function uploadClick(action: 'accept' | 'decline', fileId: string, fromId = 'user-teams-1'): TurnContext {
            return createMockTurnContext({
                type: 'invoke',
                name: 'fileConsent/invoke',
                from: { id: fromId, name: 'Test User' },
                replyToId: 'upload-card-1',
                value: {
                    type: 'fileUpload',
                    action,
                    context: { mjFileId: fileId },
                    uploadInfo: {
                        name: 'Actions.csv',
                        uploadUrl: 'https://contoso-my.sharepoint.com/personal/alice/_api/v2.0/drives/1/items/2/uploadSession',
                        contentUrl: 'https://contoso-my.sharepoint.com/Actions.csv',
                        uniqueId: 'unique-1',
                        fileType: 'csv',
                    },
                },
            }) as unknown as TurnContext;
        }

        /** The card that shows the uploaded file in the chat. */
        const fileInfoCard = {
            contentType: 'application/vnd.microsoft.teams.card.file.info',
            contentUrl: 'https://contoso-my.sharepoint.com/Actions.csv',
            name: 'Actions.csv',
            content: { uniqueId: 'unique-1', fileType: 'csv' },
        };

        /** Clicks the CSV button and returns the ID of the file on the upload card. */
        async function clickCsv(adapter: TeamsAdapter): Promise<string> {
            await adapter.HandleFileOfferClick(fileButtonClick('csv'));
            return uploadCardFileId();
        }

        it('in a 1:1 chat, puts a button for each file type of the artifact on the reply card', async () => {
            const { files } = await fileAdapter();

            const fileTypes = await files.LoadArtifactFileTypes(chatMessage(true), 'art-1', sender);
            const reply = await files.formatResponse({ success: true }, { Name: 'Sage', LogoURL: null }, 'Here is the data.', { ArtifactId: 'art-1', FileTypes: fileTypes });

            const buttons = (reply.RichPayload.actions as Array<{ type: string; title: string; data?: Record<string, string> }>)
                .filter((action) => action.type === 'Action.Submit');
            expect(buttons).toEqual([
                { type: 'Action.Submit', title: 'Excel file', data: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: 'excel' } },
                { type: 'Action.Submit', title: 'CSV file', data: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: 'csv' } },
                { type: 'Action.Submit', title: 'JSON file', data: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: 'json' } },
            ]);
            expect(mocks.sendActivity).not.toHaveBeenCalled();
        });

        it('in a channel, also puts a button for each file type on the reply card', async () => {
            const { files } = await fileAdapter();

            expect(await files.LoadArtifactFileTypes(chatMessage(false), 'art-1', sender)).toEqual(dataFileTypes);
        });

        it('on a file button, makes the file as the user who clicks and asks to upload it, with no other message', async () => {
            const { adapter, build } = await fileAdapter();

            await adapter.HandleFileOfferClick(fileButtonClick('csv'));

            expect(build).toHaveBeenCalledWith('art-1', 'csv', sender);
            expect(mocks.updateActivity).not.toHaveBeenCalled();
            expect(mocks.sendActivity.mock.calls.map(([activity]) => (activity as { type: string }).type)).toEqual(['typing', 'message']);
            expect(sentAttachments()).toEqual([expect.objectContaining({
                contentType: 'application/vnd.microsoft.teams.card.file.consent',
                name: 'Actions 2026-12-01.csv',
                content: expect.objectContaining({ sizeInBytes: file.Data.length, description: '3 rows in CSV format.' }),
            })]);
        });

        it('adds a counter to the name of a second file with the same name on the same day', async () => {
            const { adapter } = await fileAdapter();

            await adapter.HandleFileOfferClick(fileButtonClick('csv'));
            await adapter.HandleFileOfferClick(fileButtonClick('csv'));

            const names = sentAttachments()
                .filter((a) => a.contentType === 'application/vnd.microsoft.teams.card.file.consent')
                .map((a) => a.name);
            expect(names).toEqual(['Actions 2026-12-01.csv', 'Actions 2026-12-01 (2).csv']);
        });

        it('makes the file after the turn of the click has ended', async () => {
            // Bot Framework revokes a turn's context when the turn ends, before the new turn runs.
            let newTurn: Promise<void> = Promise.resolve();
            const botAdapter = {
                continueConversationAsync: vi.fn((_botId: string, _reference: unknown, logic: (context: TurnContext) => Promise<void>) => {
                    newTurn = Promise.resolve().then(() => {
                        revoke();
                        return logic(createMockTurnContext() as unknown as TurnContext);
                    });
                    return newTurn;
                }),
                createConversationAsync: vi.fn(),
            };
            const { adapter, build } = await fileAdapter({ BotAdapter: botAdapter });
            const { proxy: clickContext, revoke } = Proxy.revocable(fileButtonClick('csv') as object, {});

            await adapter.HandleFileOfferClick(clickContext as TurnContext);
            await newTurn.catch(() => undefined);

            expect(build).toHaveBeenCalledWith('art-1', 'csv', sender);
            expect(sentAttachments().some((a) => a.contentType === 'application/vnd.microsoft.teams.card.file.consent')).toBe(true);
        });

        describe('a click in a channel', () => {
            /** Alice's click on a file button of a reply in a channel thread. */
            function aliceChannelClick(): TurnContext {
                return createMockTurnContext({
                    type: 'message',
                    text: undefined,
                    value: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: 'csv' },
                    localTimezone: 'America/Chicago',
                    replyToId: 'reply-card-1',
                    from: { id: '29:alice', name: 'Alice', email: 'alice@example.com' },
                    recipient: { id: '28:ms-app-id-123', name: 'Query Builder' },
                    conversation: { id: '19:general@thread.tacv2;messageid=root-1', conversationType: 'channel', tenantId: TRUSTED_TENANT_ID },
                }) as unknown as TurnContext;
            }

            /** A bot adapter whose new turns run on a 1:1 chat context with its own send. */
            function directMessageBotAdapter() {
                const dmSend = vi.fn(async (activity: { attachments?: Array<{ contentType: string }> }) =>
                    ({ id: activity.attachments?.length ? 'upload-card-1' : 'typing-1' }));
                let newTurn: Promise<void> = Promise.resolve();
                const continueConversationAsync = vi.fn((_botId: string, _reference: unknown, logic: (context: TurnContext) => Promise<void>) => {
                    newTurn = logic({ ...createMockTurnContext(), sendActivity: dmSend } as unknown as TurnContext);
                    return newTurn;
                });
                const botAdapter = { continueConversationAsync, createConversationAsync: vi.fn() } as unknown as TeamsAdapterOptions['BotAdapter'];
                return { botAdapter, continueConversationAsync, dmSend, settled: () => newTurn };
            }

            it('makes the file as the user who clicks and sends the upload card to their 1:1 chat with the bot', async () => {
                const store = new InMemoryReferenceStore();
                await store.Save(aliceUser, aliceIncomingReference);
                const dm = directMessageBotAdapter();
                const { adapter, build } = await fileAdapter({ ReferenceStore: store, BotAdapter: dm.botAdapter }, null);

                await adapter.HandleFileOfferClick(aliceChannelClick());
                await dm.settled();

                expect(dm.continueConversationAsync).toHaveBeenCalledWith('ms-app-id-123', aliceIncomingReference, expect.any(Function));
                expect(build).toHaveBeenCalledWith('art-1', 'csv', expect.objectContaining({ ID: 'user-alice' }));
                const dmAttachments = dm.dmSend.mock.calls.flatMap(([activity]) => activity.attachments ?? []);
                expect(dmAttachments).toEqual([expect.objectContaining({ contentType: 'application/vnd.microsoft.teams.card.file.consent' })]);
                expect(mocks.sendActivity).not.toHaveBeenCalled();
            });

            it('tells the user in the thread to open a 1:1 chat with the bot when it has no 1:1 chat with them', async () => {
                const dm = directMessageBotAdapter();
                const { adapter, build } = await fileAdapter({ ReferenceStore: new InMemoryReferenceStore(), BotAdapter: dm.botAdapter }, null);

                await adapter.HandleFileOfferClick(aliceChannelClick());

                expect(build).not.toHaveBeenCalled();
                expect(dm.continueConversationAsync).not.toHaveBeenCalled();
                expect(mocks.sendActivity).toHaveBeenCalledTimes(1);
                const reply = String(mocks.sendActivity.mock.calls[0][0]);
                expect(reply).toContain('Alice');
                expect(reply).toContain('1:1 chat with Query Builder');
            });

            it('refuses to send a file offer in 1:1 chat when the stored DM reference has an untrusted serviceUrl', async () => {
                const store = new InMemoryReferenceStore();
                await store.Save(aliceUser, { ...aliceIncomingReference, serviceUrl: 'https://evil.example/amer/' });
                const dm = directMessageBotAdapter();
                const { adapter, build } = await fileAdapter({ ReferenceStore: store, BotAdapter: dm.botAdapter }, null);

                await adapter.HandleFileOfferClick(aliceChannelClick());

                expect(dm.continueConversationAsync).not.toHaveBeenCalled();
                expect(build).not.toHaveBeenCalled();
            });

            it('tells the user in the thread when their Teams account is not an MJ user', async () => {
                const dm = directMessageBotAdapter();
                const { adapter, build } = await fileAdapter({ ReferenceStore: new InMemoryReferenceStore(), BotAdapter: dm.botAdapter }, null);
                const click = aliceChannelClick();
                click.activity.from = { id: '29:mallory', name: 'Mallory', email: 'mallory@example.com' } as TurnContext['activity']['from'];

                await adapter.HandleFileOfferClick(click);

                expect(build).not.toHaveBeenCalled();
                expect(String(mocks.sendActivity.mock.calls[0][0])).toContain('Mallory');
                expect(String(mocks.sendActivity.mock.calls[0][0])).toContain('MemberJunction user');
            });
        });

        it('makes no file when the user who clicks is not an MJ user', async () => {
            const { adapter, build } = await fileAdapter(undefined, null);

            await adapter.HandleFileOfferClick(fileButtonClick('csv'));

            expect(build).not.toHaveBeenCalled();
        });

        it('on Allow, uploads the file and changes the upload card into the file card', async () => {
            const upload = vi.fn(async () => new Response(null, { status: 201 }));
            vi.stubGlobal('fetch', upload);
            const { adapter } = await fileAdapter();
            const fileId = await clickCsv(adapter);

            await adapter.HandleFileConsent(uploadClick('accept', fileId));

            expect(upload).toHaveBeenCalledWith('https://contoso-my.sharepoint.com/personal/alice/_api/v2.0/drives/1/items/2/uploadSession', expect.objectContaining({
                method: 'PUT',
                headers: expect.objectContaining({ 'Content-Range': `bytes 0-${file.Data.length - 1}/${file.Data.length}` }),
                body: file.Data,
            }));
            expect(mocks.updateActivity).toHaveBeenCalledWith(expect.objectContaining({ id: 'upload-card-1', attachments: [fileInfoCard] }));
            expect(sentAttachments().some((a) => a.contentType === fileInfoCard.contentType)).toBe(false);
        });

        it('posts the file card and deletes the upload card when Teams does not change the upload card', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 201 })));
            const { adapter } = await fileAdapter();
            const fileId = await clickCsv(adapter);
            mocks.updateActivity.mockRejectedValueOnce(new Error('Bad request'));

            await adapter.HandleFileConsent(uploadClick('accept', fileId));

            expect(mocks.sendActivity).toHaveBeenCalledWith(expect.objectContaining({ attachments: [fileInfoCard] }));
            expect(mocks.deleteActivity).toHaveBeenCalledWith('upload-card-1');
        });

        it('does not show an older file with the same name that OneDrive kept instead of the new file', async () => {
            // OneDrive keeps the file it already has with the name, and answers with that file.
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ createdDateTime: '2026-12-02T04:09:14Z' }), { status: 200 })));
            const { adapter } = await fileAdapter();
            const fileId = await clickCsv(adapter);

            await adapter.HandleFileConsent(uploadClick('accept', fileId));

            expect(mocks.updateActivity).toHaveBeenCalledWith(expect.objectContaining({
                id: 'upload-card-1',
                text: expect.stringContaining('Your OneDrive already has a file named Actions.csv'),
            }));
            const shown = [...mocks.updateActivity.mock.calls, ...mocks.sendActivity.mock.calls].flatMap(([activity]) =>
                ((activity as { attachments?: Array<{ contentType: string }> }).attachments ?? []));
            expect(shown.some((a) => a.contentType === fileInfoCard.contentType)).toBe(false);
        });

        it('uploads nothing when someone other than the user who asked clicks Allow', async () => {
            const upload = vi.fn(async () => new Response(null, { status: 201 }));
            vi.stubGlobal('fetch', upload);
            const { adapter } = await fileAdapter();
            const fileId = await clickCsv(adapter);

            await adapter.HandleFileConsent(uploadClick('accept', fileId, 'user-teams-other'));

            expect(upload).not.toHaveBeenCalled();
        });

        it('on Decline, deletes the upload card and forgets the file', async () => {
            const upload = vi.fn(async () => new Response(null, { status: 201 }));
            vi.stubGlobal('fetch', upload);
            const { adapter } = await fileAdapter();
            const fileId = await clickCsv(adapter);

            await adapter.HandleFileConsent(uploadClick('decline', fileId));
            await adapter.HandleFileConsent(uploadClick('accept', fileId));

            expect(mocks.deleteActivity).toHaveBeenCalledWith('upload-card-1');
            expect(upload).not.toHaveBeenCalled();
        });
    });

    describe('fetchThreadHistory', () => {
        it('should return empty array (history is loaded from MJ: Conversation Details)', async () => {
            const adapter = await createInitializedAdapter();
            const fetchHistory = (adapter as unknown as {
                fetchThreadHistory(channelId: string, threadId: string): Promise<IncomingMessage[]>
            }).fetchThreadHistory.bind(adapter);

            const result = await fetchHistory('channel-1', 'thread-1');
            expect(result).toEqual([]);
        });

        it('should opt into MJ: Conversation Details history and classify personal/groupChat as rolling conversations', async () => {
            const adapter = await createInitializedAdapter();
            const hooks = adapter as unknown as {
                UsesMJConversationHistory(): boolean;
                IsRollingConversation(msg: IncomingMessage): boolean;
            };

            expect(hooks.UsesMJConversationHistory()).toBe(true);
            expect(hooks.IsRollingConversation(adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: 'dm-1', conversationType: 'personal' },
            }) as never))).toBe(true);
            expect(hooks.IsRollingConversation(adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: 'grp-1', conversationType: 'groupChat' },
            }) as never))).toBe(true);
            expect(hooks.IsRollingConversation(adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: 'ch-1;messageid=123', conversationType: 'channel' },
            }) as never))).toBe(false);
        });
    });

    describe('lookupUserEmail', () => {
        it('should resolve email via TeamsInfo.getMember on msteams channel and cache it', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'alice@example.com', userPrincipalName: 'alice@corp.onmicrosoft.com' });
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext({ channelId: 'msteams' });
            const msg = adapter.MapTeamsActivity(turnContext as never);
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            const first = await lookup('user-teams-1', msg);
            const second = await lookup('user-teams-1', msg);

            expect(first).toBe('alice@example.com');
            expect(second).toBe('alice@example.com');
            expect(mocks.getMember).toHaveBeenCalledTimes(1);
            expect(mocks.getMember).toHaveBeenCalledWith(turnContext, 'user-teams-1');
        });

        it('should fall back to userPrincipalName when member.email is absent', async () => {
            mocks.getMember.mockResolvedValueOnce({ userPrincipalName: 'upn@example.com' });
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext({ channelId: 'msteams' });
            const msg = adapter.MapTeamsActivity(turnContext as never);
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            const result = await lookup('user-upn-1', msg);
            expect(result).toBe('upn@example.com');
        });

        it('should return null without calling TeamsInfo.getMember on non-Teams channels or without turnContext', async () => {
            const adapter = await createInitializedAdapter();
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            expect(await lookup('user-teams-1')).toBeNull();

            const webchatCtx = createMockTurnContext({ channelId: 'webchat' });
            const webchatMsg = adapter.MapTeamsActivity(webchatCtx as never);
            expect(await lookup('user-teams-2', webchatMsg)).toBeNull();
            expect(mocks.getMember).not.toHaveBeenCalled();
        });

        it('should return null when TeamsInfo.getMember throws', async () => {
            mocks.getMember.mockRejectedValueOnce(new Error('Bot Framework roster error'));
            const adapter = await createInitializedAdapter();
            const turnContext = createMockTurnContext({ channelId: 'msteams' });
            const msg = adapter.MapTeamsActivity(turnContext as never);
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            const result = await lookup('user-err-1', msg);
            expect(result).toBeNull();
        });
    });

    describe('tenant verification (fail closed)', () => {
        it('refuses a foreign-tenant activity even when TeamsInfo.getMember email matches an active MJ user', async () => {
            mocks.getMember.mockResolvedValue({ email: 'bot@company.com', userPrincipalName: 'bot@company.com' });
            const adapter = await createInitializedAdapter({ AllowFallbackUser: true });
            const foreignCtx = createMockTurnContext({
                from: { id: 'attacker-1', name: 'Attacker', email: 'bot@company.com' },
                conversation: { id: 'conv-foreign', conversationType: 'personal', tenantId: FOREIGN_TENANT_ID },
            });

            const msg = adapter.MapTeamsActivity(foreignCtx as never);
            // MapTeamsActivity must not trust activity.from.email on a foreign tenant
            expect(msg.SenderEmail).toBeUndefined();

            // lookupUserEmail must fail closed without calling TeamsInfo.getMember
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);
            expect(await lookup('attacker-1', msg)).toBeNull();
            expect(mocks.getMember).not.toHaveBeenCalled();

            // HandleMessage must refuse the foreign-tenant activity (even with AllowFallbackUser: true)
            await adapter.HandleMessage(msg);
            const typingCall = mocks.sendActivity.mock.calls.find(
                (call: Record<string, unknown>[]) => (call[0] as Record<string, unknown>).type === 'typing'
            );
            expect(typingCall).toBeUndefined();
            expect(mocks.getMember).not.toHaveBeenCalled();
            expect(mocks.sendActivity).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(mocks.sendActivity.mock.calls[0][0])).toContain('This bot is not authorized for your tenant.');
        });

        it('does not save the DM conversation of a sender in another tenant', async () => {
            const store = new InMemoryReferenceStore();
            const adapter = await createInitializedAdapter({}, undefined, { ReferenceStore: store });
            const foreignCtx = createMockTurnContext({
                from: { id: '29:mallory', name: 'Mallory', email: 'alice@example.com' },
                channelData: { tenant: { id: FOREIGN_TENANT_ID } },
                conversation: { id: 'a:dm-mallory', conversationType: 'personal', tenantId: FOREIGN_TENANT_ID },
            });

            await adapter.RememberConversation(foreignCtx as unknown as TurnContext);

            expect(await store.Load(aliceUser)).toBeNull();
        });

        it('fails closed when neither MicrosoftAppTenantId nor AllowedTenantIDs is configured', async () => {
            const origTenantEnv = process.env.MICROSOFT_APP_TENANT_ID;
            delete process.env.MICROSOFT_APP_TENANT_ID;
            try {
                const adapter = await createInitializedAdapter({
                    MicrosoftAppTenantId: undefined,
                    AllowedTenantIDs: undefined,
                });
                const ctx = createMockTurnContext({
                    conversation: { id: 'conv-1', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
                });
                const msg = adapter.MapTeamsActivity(ctx as never);

                const lookup = (adapter as unknown as {
                    lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
                }).lookupUserEmail.bind(adapter);
                expect(await lookup('user-teams-1', msg)).toBeNull();
                expect(mocks.getMember).not.toHaveBeenCalled();

                await adapter.HandleMessage(msg);
                expect(mocks.sendActivity).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(mocks.sendActivity.mock.calls[0][0])).toContain('This bot is not authorized for your tenant.');
            } finally {
                if (origTenantEnv !== undefined) {
                    process.env.MICROSOFT_APP_TENANT_ID = origTenantEnv;
                }
            }
        });

        it('accepts channelData.tenant.id when present in AllowedTenantIDs and refuses foreign member.tenantId', async () => {
            const adapter = await createInitializedAdapter({
                AllowedTenantIDs: [EXTRA_ALLOWED_TENANT_ID],
            });
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            // Allowed via channelData.tenant.id + AllowedTenantIDs
            mocks.getMember.mockResolvedValueOnce({
                email: 'partner@allowed.com',
                tenantId: EXTRA_ALLOWED_TENANT_ID,
            });
            const allowedCtx = createMockTurnContext({
                conversation: { id: 'conv-extra', conversationType: 'personal' },
                channelData: { tenant: { id: EXTRA_ALLOWED_TENANT_ID.toUpperCase() } },
            });
            const allowedMsg = adapter.MapTeamsActivity(allowedCtx as never);
            expect(await lookup('partner-1', allowedMsg)).toBe('partner@allowed.com');

            // Federated/external guest whose member.tenantId is foreign inside a trusted conversation
            mocks.getMember.mockResolvedValueOnce({
                email: 'bot@company.com',
                tenantId: FOREIGN_TENANT_ID,
            });
            const sharedCtx = createMockTurnContext({
                conversation: { id: 'conv-shared', conversationType: 'channel', tenantId: TRUSTED_TENANT_ID },
            });
            const sharedMsg = adapter.MapTeamsActivity(sharedCtx as never);
            expect(await lookup('external-guest-1', sharedMsg)).toBeNull();
        });

        it('refuses msteams activities missing any tenantId when MicrosoftAppTenantId is configured', async () => {
            const adapter = await createInitializedAdapter();
            const missingTenantCtx = createMockTurnContext({
                from: { id: 'user-no-tenant', name: 'No Tenant', email: 'bot@company.com' },
                conversation: { id: 'conv-no-tenant', conversationType: 'personal' },
                channelData: undefined,
            });
            const msg = adapter.MapTeamsActivity(missingTenantCtx as never);
            expect(msg.SenderEmail).toBeUndefined();

            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);
            expect(await lookup('user-no-tenant', msg)).toBeNull();
            expect(mocks.getMember).not.toHaveBeenCalled();

            await adapter.HandleMessage(msg);
            expect(mocks.sendActivity).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(mocks.sendActivity.mock.calls[0][0])).toContain('This bot is not authorized for your tenant.');
        });

        it('scopes userEmailCache entries by tenantId when multiple tenants are allowed', async () => {
            const adapter = await createInitializedAdapter({
                AllowedTenantIDs: [EXTRA_ALLOWED_TENANT_ID],
            });
            const lookup = (adapter as unknown as {
                lookupUserEmail(userId: string, message?: IncomingMessage): Promise<string | null>
            }).lookupUserEmail.bind(adapter);

            mocks.getMember
                .mockResolvedValueOnce({ email: 'alice@tenant1.com', tenantId: TRUSTED_TENANT_ID })
                .mockResolvedValueOnce({ email: 'bob@tenant2.com', tenantId: EXTRA_ALLOWED_TENANT_ID });

            const t1Msg = adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: 'conv-t1', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
            }) as never);
            const t2Msg = adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: 'conv-t2', conversationType: 'personal', tenantId: EXTRA_ALLOWED_TENANT_ID },
            }) as never);

            expect(await lookup('shared-platform-uid', t1Msg)).toBe('alice@tenant1.com');
            expect(await lookup('shared-platform-uid', t2Msg)).toBe('bob@tenant2.com');
            expect(mocks.getMember).toHaveBeenCalledTimes(2);
        });

        it('does not trust client-supplied from.email on non-msteams Bot Framework channels even with a trusted tenantId', async () => {
            const adapter = await createInitializedAdapter();
            // Include TRUSTED_TENANT_ID so checkActivityTenant passes and ONLY the channelId === 'msteams' guard blocks from.email
            const webchatCtx = createMockTurnContext({
                channelId: 'webchat',
                from: { id: 'wc-user-1', name: 'Web Chat User', email: 'bot@company.com' },
                conversation: { id: 'conv-wc', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
            });
            const webchatMsg = adapter.MapTeamsActivity(webchatCtx as never);
            expect(webchatMsg.SenderEmail).toBeUndefined();

            // Control: msteams with the same trusted tenantId DOES preserve from.email
            const teamsCtx = createMockTurnContext({
                channelId: 'msteams',
                from: { id: 'ms-user-1', name: 'Teams User', email: 'alice@company.com' },
                conversation: { id: 'conv-ms', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
            });
            const teamsMsg = adapter.MapTeamsActivity(teamsCtx as never);
            expect(teamsMsg.SenderEmail).toBe('alice@company.com');

            // Control: msteams with an untrusted tenantId strips from.email
            const untrustedCtx = createMockTurnContext({
                channelId: 'msteams',
                from: { id: 'ext-user-1', name: 'External User', email: 'bot@company.com' },
                conversation: { id: 'conv-ext', conversationType: 'personal', tenantId: 'untrusted-tenant-id' },
            });
            const untrustedMsg = adapter.MapTeamsActivity(untrustedCtx as never);
            expect(untrustedMsg.SenderEmail).toBeUndefined();
        });

        it('strips client-supplied from.email in HandleFormSubmit on non-msteams channels even with a trusted tenantId', async () => {
            const adapter = await createInitializedAdapter();
            const captured: IncomingMessage[] = [];
            const handleSpy = vi.spyOn(adapter, 'HandleMessage').mockImplementation(async (msg: IncomingMessage) => {
                captured.push(msg);
            });

            try {
                // Non-msteams channel (webchat) carrying TRUSTED_TENANT_ID + spoofed from.email -> SenderEmail must be stripped
                const webchatSubmit = createMockTurnContext({
                    id: 'form-act-webchat-1',
                    channelId: 'webchat',
                    from: { id: 'wc-user-1', name: 'Web Chat User', email: 'bot@company.com' },
                    conversation: { id: 'conv-wc-form', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
                    value: { action: 'mj:form_submit', mj_form_q1: 'answer-1' },
                });
                await adapter.HandleFormSubmit(webchatSubmit as never);

                // Untrusted tenant on msteams -> SenderEmail must be stripped
                const untrustedSubmit = createMockTurnContext({
                    id: 'form-act-untrusted-1',
                    channelId: 'msteams',
                    from: { id: 'ext-user-1', name: 'External User', email: 'bot@company.com' },
                    conversation: { id: 'conv-ext-form', conversationType: 'personal', tenantId: 'untrusted-tenant-id' },
                    value: { action: 'mj:form_submit', mj_form_q1: 'answer-2' },
                });
                await adapter.HandleFormSubmit(untrustedSubmit as never);

                // Trusted msteams tenant -> SenderEmail is preserved
                const trustedSubmit = createMockTurnContext({
                    id: 'form-act-trusted-1',
                    channelId: 'msteams',
                    from: { id: 'ms-user-1', name: 'Teams User', email: 'alice@company.com' },
                    conversation: { id: 'conv-ms-form', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID },
                    value: { action: 'mj:form_submit', mj_form_q1: 'answer-3' },
                });
                await adapter.HandleFormSubmit(trustedSubmit as never);

                expect(captured).toHaveLength(3);
                expect(captured[0].SenderEmail).toBeUndefined();
                expect(captured[1].SenderEmail).toBeUndefined();
                expect(captured[2].SenderEmail).toBe('alice@company.com');
            } finally {
                handleSpy.mockRestore();
            }
        });

        it('logs a startup warning and reports HasConfiguredTenants=false when no tenant ID is configured', async () => {
            const { LogError } = await import('@memberjunction/core');
            vi.mocked(LogError).mockClear();
            const origTenantEnv = process.env.MICROSOFT_APP_TENANT_ID;
            delete process.env.MICROSOFT_APP_TENANT_ID;
            try {
                const adapter = await createInitializedAdapter({
                    MicrosoftAppTenantId: undefined,
                    AllowedTenantIDs: undefined,
                });
                expect(adapter.HasConfiguredTenants).toBe(false);
                const logged = vi.mocked(LogError).mock.calls.map(c => String(c[0]));
                expect(logged.some(m => m.includes('MicrosoftAppTenantId') && m.includes('fail closed'))).toBe(true);
            } finally {
                if (origTenantEnv !== undefined) {
                    process.env.MICROSOFT_APP_TENANT_ID = origTenantEnv;
                }
            }
        });
    });

    describe('private messages', () => {
        // Teams sends a private (targeted) message only when the app manifest sets
        // `supportsTargetedMessages`, and it refuses every reply to one.
        it('ignores a private message and sends nothing', async () => {
            const adapter = await createInitializedAdapter();
            const msg = adapter.MapTeamsActivity(createMockTurnContext({
                text: '<at>/MJ Bot</at> query-builder list the actions',
                recipient: { id: '28:ms-app-id-123', name: 'MJ Bot', isTargeted: true },
                conversation: { id: '19:channel@thread.tacv2;messageid=1796062830041', conversationType: 'channel', tenantId: TRUSTED_TENANT_ID },
            }) as never);

            await adapter.HandleMessage(msg);

            expect(mocks.sendActivity).not.toHaveBeenCalled();
        });
    });

    describe('getBotUserId', () => {
        it('should return the MicrosoftAppId', async () => {
            const adapter = await createInitializedAdapter();
            const getBotId = (adapter as unknown as {
                getBotUserId(): string
            }).getBotUserId.bind(adapter);

            expect(getBotId()).toBe('ms-app-id-123');
        });

        it('should fall back to env variable when setting not provided', async () => {
            const origEnv = process.env.MICROSOFT_APP_ID;
            process.env.MICROSOFT_APP_ID = 'env-app-id';

            const adapter = await createInitializedAdapter({ MicrosoftAppId: undefined });
            const getBotId = (adapter as unknown as {
                getBotUserId(): string
            }).getBotUserId.bind(adapter);

            expect(getBotId()).toBe('env-app-id');
            process.env.MICROSOFT_APP_ID = origEnv;
        });
    });

    describe('direct messages', () => {
        it('saves the DM reference for the MJ user whose Teams email matches the sender', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'Alice@Example.com', userPrincipalName: 'alice@example.com' });
            mocks.getConversationReference.mockReturnValueOnce(aliceIncomingReference);
            const store = new InMemoryReferenceStore();
            const adapter = await createInitializedAdapter({}, undefined, { ReferenceStore: store });

            await adapter.RememberConversation(aliceDirectMessageTurn());

            expect(await store.Load(aliceUser)).toEqual({
                channelId: 'msteams',
                serviceUrl: 'https://smba.trafficmanager.net/amer/',
                conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId: TRUSTED_TENANT_ID, isGroup: false, name: '' },
                bot: { id: '28:ms-app-id-123', name: 'MJ' },
                user: { id: '29:alice', name: 'Alice', aadObjectId: 'aad-alice' },
            });
        });

        it('sends from a new adapter instance to the conversation an earlier instance saved', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'alice@example.com' });
            mocks.getConversationReference.mockReturnValueOnce(aliceIncomingReference);
            const store = new InMemoryReferenceStore();
            const before = await createInitializedAdapter({}, undefined, { ReferenceStore: store });
            await before.RememberConversation(aliceDirectMessageTurn());

            const continueConversationAsync = vi.fn(
                async (_appId: string, _ref: Partial<ConversationReference>, logic: (context: TurnContext) => Promise<void>) => {
                    await logic({ sendActivity: mocks.sendActivity } as unknown as TurnContext);
                }
            );
            const after = await createInitializedAdapter({}, undefined, {
                ReferenceStore: store,
                BotAdapter: { continueConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'],
            });

            const sent = await after.SendDirectMessage(aliceUser, '**Job failed:** Nightly sync');

            expect(sent).toBe(true);
            expect(continueConversationAsync).toHaveBeenCalledWith('ms-app-id-123', await store.Load(aliceUser), expect.any(Function));
            const activity = mocks.sendActivity.mock.calls[0][0] as { attachments: Array<{ contentType: string; content: unknown }> };
            expect(activity.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
            expect(JSON.stringify(activity.attachments[0].content)).toContain('Nightly sync');
        });

        it('removes the saved DM only when Teams says the user blocked or removed the app', async () => {
            const store = new InMemoryReferenceStore();
            await store.Save(aliceUser, aliceIncomingReference);
            const unavailable = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
            const blocked = Object.assign(new Error('Forbidden'), {
                statusCode: 403,
                response: { bodyAsText: '{"errorCode":209,"message":"{\\n  \\"subCode\\": \\"MessageWritesBlocked\\"\\n}"}' },
            });
            const continueConversationAsync = vi.fn().mockRejectedValueOnce(unavailable).mockRejectedValueOnce(blocked);
            const adapter = await createInitializedAdapter({}, undefined, {
                ReferenceStore: store,
                BotAdapter: { continueConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'],
            });

            expect(await adapter.SendDirectMessage(aliceUser, 'Job failed')).toBe(false);
            expect(await store.Load(aliceUser)).not.toBeNull();
            expect(await adapter.SendDirectMessage(aliceUser, 'Job failed')).toBe(false);
            expect(await store.Load(aliceUser)).toBeNull();
        });

        it('removes the saved DM when the user removes the app', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'alice@example.com' });
            const store = new InMemoryReferenceStore();
            await store.Save(aliceUser, aliceIncomingReference);
            const adapter = await createInitializedAdapter({}, undefined, { ReferenceStore: store });
            const removeTurn = aliceDirectMessageTurn();
            Object.assign(removeTurn.activity, { type: 'installationUpdate', action: 'remove' });

            await adapter.ForgetConversation(removeTurn);

            expect(await store.Load(aliceUser)).toBeNull();
        });

        it('returns false and sends nothing when the user has no saved conversation', async () => {
            const continueConversationAsync = vi.fn();
            const adapter = await createInitializedAdapter({}, undefined, {
                ReferenceStore: new InMemoryReferenceStore(),
                BotAdapter: { continueConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'],
            });

            const sent = await adapter.SendDirectMessage(aliceUser, 'Job failed');

            expect(sent).toBe(false);
            expect(continueConversationAsync).not.toHaveBeenCalled();
        });

        it('refuses to save or send a conversation reference with an untrusted serviceUrl', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'alice@example.com' });
            mocks.getConversationReference.mockReturnValueOnce({
                ...aliceIncomingReference,
                serviceUrl: 'https://evil.example/bot/',
            });
            const store = new InMemoryReferenceStore();
            const continueConversationAsync = vi.fn();
            const adapter = await createInitializedAdapter({}, undefined, {
                ReferenceStore: store,
                BotAdapter: { continueConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'],
            });

            await adapter.RememberConversation(aliceDirectMessageTurn());
            expect(await store.Load(aliceUser)).toBeNull();

            // Even if a stored row holds an untrusted serviceUrl, SendDirectMessage refuses to use it.
            await store.Save(aliceUser, { ...aliceIncomingReference, serviceUrl: 'http://smba.trafficmanager.net/amer/' });
            const sent = await adapter.SendDirectMessage(aliceUser, 'Job failed');
            expect(sent).toBe(false);
            expect(continueConversationAsync).not.toHaveBeenCalled();
        });
    });

    describe('channel threads', () => {
        const alertChannelId = '19:alerts@thread.tacv2';
        const newThreadId = `${alertChannelId};messageid=1700000000001`;

        /** Stands in for CloudAdapter: Teams creates the thread and returns its conversation ID. */
        function fakeBotAdapter(createResult?: Error) {
            const createConversationAsync = vi.fn(
                async (
                    _appId: string,
                    _channelId: string,
                    _serviceUrl: string,
                    _audience: string,
                    _params: ConversationParameters,
                    logic: (context: TurnContext) => Promise<void>
                ) => {
                    if (createResult) {
                        throw createResult;
                    }
                    await logic({ activity: { conversation: { id: newThreadId } } } as unknown as TurnContext);
                }
            );
            return { createConversationAsync, BotAdapter: { createConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'] };
        }

        /** The adapter's protected thread-context hook. */
        function threadContextOf(adapter: TeamsAdapter) {
            return (adapter as unknown as {
                LoadThreadContext(message: IncomingMessage): Promise<Array<{ role: string; content: string }>>;
            }).LoadThreadContext.bind(adapter);
        }

        it('starts a new thread in the channel and returns the IDs that replies in the thread carry', async () => {
            const { createConversationAsync, BotAdapter } = fakeBotAdapter();
            const adapter = await createInitializedAdapter({ MicrosoftAppTenantId: 'tenant-1' }, undefined, { BotAdapter });

            const post = await adapter.StartChannelThread(alertChannelId, '**Job failed:** Nightly sync');

            expect(post).toEqual({ ThreadID: newThreadId, MessageID: '1700000000001' });
            const [appId, platform, serviceUrl, , params] = createConversationAsync.mock.calls[0];
            expect(appId).toBe('ms-app-id-123');
            expect(platform).toBe('msteams');
            expect(serviceUrl).toBe('https://smba.trafficmanager.net/teams/');
            expect(params).toMatchObject({
                isGroup: true,
                tenantId: 'tenant-1',
                channelData: { channel: { id: alertChannelId }, tenant: { id: 'tenant-1' } },
            });
            const card = params.activity?.attachments?.[0];
            expect(card?.contentType).toBe('application/vnd.microsoft.card.adaptive');
            expect(JSON.stringify(card?.content)).toContain('Nightly sync');
        });

        it('uses the configured Teams service URL', async () => {
            const { createConversationAsync, BotAdapter } = fakeBotAdapter();
            const adapter = await createInitializedAdapter(
                { MicrosoftAppTenantId: 'tenant-1', TeamsServiceUrl: 'https://smba.infra.gcc.teams.microsoft.com/teams' },
                undefined,
                { BotAdapter }
            );

            await adapter.StartChannelThread(alertChannelId, 'Job failed');

            expect(createConversationAsync.mock.calls[0][2]).toBe('https://smba.infra.gcc.teams.microsoft.com/teams');
        });

        it('gives the agent the message that started a thread the bot posted', async () => {
            const adapter = await createInitializedAdapter();
            const conversationLookup = vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'alert-convo-1', Description: '**Job failed:** Nightly sync' }],
            });
            const { RunView } = await import('@memberjunction/core');
            vi.mocked(RunView).mockImplementation(() => ({ RunView: conversationLookup }) as ReturnType<typeof vi.fn>);
            const reply = adapter.MapTeamsActivity(createMockTurnContext({
                conversation: { id: newThreadId, conversationType: 'channel' },
            }) as unknown as TurnContext);

            const context = await threadContextOf(adapter)(reply);

            expect(context).toEqual([{ role: 'assistant', content: '**Job failed:** Nightly sync' }]);
            const [params, user] = conversationLookup.mock.calls[0] as [{ EntityName: string; ExtraFilter: string }, UserInfo];
            expect(params.EntityName).toBe('MJ: Conversations');
            expect(params.ExtraFilter).toContain(`ExternalID='${newThreadId}'`);
            expect(params.ExtraFilter).toContain("UserID='fallback'");
            expect(user.Email).toBe('bot@company.com');
        });

        it('gives no thread context in a DM', async () => {
            const adapter = await createInitializedAdapter();
            const conversationLookup = vi.fn();
            const { RunView } = await import('@memberjunction/core');
            vi.mocked(RunView).mockImplementation(() => ({ RunView: conversationLookup }) as ReturnType<typeof vi.fn>);

            const context = await threadContextOf(adapter)(adapter.MapTeamsActivity(aliceDirectMessageTurn()));

            expect(context).toEqual([]);
            expect(conversationLookup).not.toHaveBeenCalled();
        });

        it('returns null when Teams refuses the post', async () => {
            const { BotAdapter } = fakeBotAdapter(new Error('Forbidden: the bot is not installed in this team'));
            const adapter = await createInitializedAdapter({ MicrosoftAppTenantId: 'tenant-1' }, undefined, { BotAdapter });

            const post = await adapter.StartChannelThread(alertChannelId, 'Job failed');

            expect(post).toBeNull();
        });
    });

    describe('form submits', () => {
        // Teams waits only a few seconds for the bot to answer a card button. The agent run that a
        // form answer starts can take minutes, so it must not hold the webhook request.

        /** A form answer from a channel thread. Teams puts no email in `from` there. */
        function formSubmitTurn(): TurnContext {
            return createMockTurnContext({
                id: 'submit-1',
                text: undefined,
                value: { action: 'mj:form_submit', mj_agent: 'Default Agent', mj_form_decision: 'proceed' },
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: '19:channel@thread.tacv2;messageid=1', conversationType: 'channel', tenantId: TRUSTED_TENANT_ID },
            }) as unknown as TurnContext;
        }

        /** A bot adapter that keeps each new turn, so the test decides when it runs. */
        function botAdapterThatHoldsTurns() {
            const turns: Array<(context: TurnContext) => Promise<void>> = [];
            const continueConversationAsync = vi.fn(
                async (_appId: string, _reference: Partial<ConversationReference>, logic: (context: TurnContext) => Promise<void>) => {
                    turns.push(logic);
                }
            );
            return { turns, continueConversationAsync, BotAdapter: { continueConversationAsync } as unknown as TeamsAdapterOptions['BotAdapter'] };
        }

        const replyTurn = { activity: { type: 'event', name: 'ContinueConversation' } } as unknown as TurnContext;

        it('answers the submit before the agent runs, then runs the agent in a new turn on the same conversation', async () => {
            const { turns, continueConversationAsync, BotAdapter } = botAdapterThatHoldsTurns();
            const adapter = await createInitializedAdapter(undefined, undefined, { BotAdapter });
            const handle = vi.spyOn(adapter, 'HandleMessage').mockResolvedValue(undefined);

            await adapter.HandleFormSubmit(formSubmitTurn());

            expect(handle).not.toHaveBeenCalled();
            expect(continueConversationAsync).toHaveBeenCalledWith('ms-app-id-123', { conversation: { id: 'conv-1' } }, expect.any(Function));

            await turns[0](replyTurn);

            expect(handle).toHaveBeenCalledTimes(1);
            const message = handle.mock.calls[0][0];
            expect((message.RawEvent as Record<string, unknown>)['turnContext']).toBe(replyTurn);
            expect(message.MentionedAgentNames).toEqual(['Default Agent']);
        });

        it('finds the sender email in the original turn, while the Teams activity can still be checked', async () => {
            mocks.getMember.mockResolvedValueOnce({ email: 'alice@example.com' });
            const { turns, BotAdapter } = botAdapterThatHoldsTurns();
            const adapter = await createInitializedAdapter(undefined, undefined, { BotAdapter });
            const handle = vi.spyOn(adapter, 'HandleMessage').mockResolvedValue(undefined);

            await adapter.HandleFormSubmit(formSubmitTurn());
            for (const turn of turns) {
                await turn(replyTurn);
            }

            expect(handle.mock.calls[0][0].SenderEmail).toBe('alice@example.com');
        });
    });
});
