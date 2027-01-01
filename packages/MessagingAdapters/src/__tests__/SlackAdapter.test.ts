/**
 * Unit tests for SlackAdapter.
 *
 * Tests Slack-specific behavior: event mapping, @mention parsing,
 * typing indicator, streaming message reuse, and bot mention stripping.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { SlackAdapter } from '../slack/SlackAdapter.js';
import { MessagingAdapterSettings, AgentResponseMetadata } from '../base/types.js';

// ─── Mock Slack Web API ──────────────────────────────────────────────────────

// Use vi.hoisted so the mock fns exist when vi.mock factory runs
const mocks = vi.hoisted(() => {
    const postMessage = vi.fn();
    const chatUpdate = vi.fn();
    const conversationsReplies = vi.fn();
    const usersInfo = vi.fn();
    const authTest = vi.fn();
    return { postMessage, chatUpdate, conversationsReplies, usersInfo, authTest };
});

vi.mock('@slack/web-api', () => {
    return {
        WebClient: class MockWebClient {
            auth = { test: mocks.authTest };
            chat = { postMessage: mocks.postMessage, update: mocks.chatUpdate };
            conversations = { replies: mocks.conversationsReplies };
            users = { info: mocks.usersInfo };
        }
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
        { ID: 'u-test', Email: 'test@example.com', Name: 'Test User' },
    ];
    const store: { instance?: MockUserCache } = {};
    class MockUserCache {
        _users = users;
        get Users() { return this._users; }
        static get Instance(): MockUserCache {
            if (!store.instance) store.instance = new MockUserCache();
            return store.instance;
        }
    }
    return { UserCache: MockUserCache };
});

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/ai-engine-base')>();
    const agents = [
        { ID: 'sage-id', Name: 'Sage', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
        { ID: 'research-id', Name: 'Research Agent', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
        { ID: 'research-bot-id', Name: 'ResearchBot', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
        { ID: 'skip-id', Name: 'Skip', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
        { ID: 'codesmith-id', Name: 'Codesmith Agent', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
        { ID: 'agent-guid-123', Name: 'Default Agent', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null },
    ];
    // An agent with no permission rows is open only to its owner, so each agent gets a row
    // that lets every signed-in user view and run it.
    const permissions = agents.map(a => ({
        AgentID: a.ID, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false,
    }));
    const mockInstance = {
        Config: vi.fn().mockResolvedValue(undefined),
        Agents: agents,
        AgentPermissions: permissions,
    };
    return {
        ...orig,
        AIAgentPermissionHelper: {
            IsDirectlyDiscoverable: orig.AIAgentPermissionHelper.IsDirectlyDiscoverable.bind(orig.AIAgentPermissionHelper),
            ComputeEffectivePermissionsSync: orig.AIAgentPermissionHelper.ComputeEffectivePermissionsSync.bind(orig.AIAgentPermissionHelper),
            GetEffectivePermissions: vi.fn(async (agentId: string, user: unknown) => {
                const agent = agents.find(a => a.ID.toLowerCase() === agentId.toLowerCase());
                if (!agent) {
                    return { canView: false, canRun: false, canEdit: false, canDelete: false, isOwner: false };
                }
                return orig.AIAgentPermissionHelper.ComputeEffectivePermissionsSync(
                    agent as never,
                    agents as never,
                    permissions as never,
                    user as never
                );
            }),
        },
        AIEngineBase: {
            get Instance() { return mockInstance; },
        },
    };
});

const botEngineMocks = vi.hoisted(() => ({
    Config: vi.fn(),
    publisherDetails: { value: null as { AccentColor?: string | null } | null },
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...orig,
        MessagingAppEngine: {
            Instance: {
                Config: botEngineMocks.Config,
                get TeamsPublisherDetails() { return botEngineMocks.publisherDetails.value; },
            },
        },
    };
});

vi.mock('@memberjunction/ai-core-plus', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/ai-core-plus')>();
    return {
        ...orig,
        AgentUserPolicyEngine: {
            get Instance() {
                return {
                    ResolvePolicyForAgentAndUser: vi.fn().mockResolvedValue({ status: 'none', policy: null }),
                    ClearCache: vi.fn(),
                };
            },
        },
        LoadAndResolveEffectiveChannelPolicy: vi.fn().mockResolvedValue({ Mode: 'Reply Autonomous', Settings: null }),
    };
});

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: vi.fn().mockImplementation(() => ({
        RunAgent: vi.fn().mockResolvedValue({ success: true, payload: 'ok', agentRun: { Steps: [] } }),
        RunAgentInConversation: vi.fn().mockResolvedValue({
            agentResult: { success: true, payload: 'ok', agentRun: { Steps: [] } },
            conversationId: 'slack-convo-1',
            userMessageDetailId: 'u-1',
            agentResponseDetailId: 'a-1',
        }),
        FollowHandoffs: vi.fn().mockResolvedValue([]),
    })),
    ResolveOrCreateHomeConversation: vi.fn().mockResolvedValue({ conversationId: '' }),
    ResolveHandoffTarget: vi.fn(),
}));

// ─── Test setup ──────────────────────────────────────────────────────────────

const defaultSettings: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage',
    ContextUserEmail: 'bot@company.com',
    BotToken: 'xoxb-test-token',
    MaxThreadMessages: 50,
    ShowTypingIndicator: true,
    StreamingUpdateIntervalMs: 1000,
};

async function createInitializedAdapter(): Promise<SlackAdapter> {
    const { RunView } = await import('@memberjunction/core');
    const callCount = { n: 0 };
    vi.mocked(RunView).mockImplementation(() => ({
        RunView: vi.fn().mockImplementation(() => {
            callCount.n++;
            if (callCount.n === 1) {
                // loadDefaultAgent
                return { Success: true, Results: [{ ID: 'agent-guid-123', Name: 'Default Agent' }] };
            }
            // loadAvailableAgents
            return {
                Success: true,
                Results: [
                    { ID: 'sage-id', Name: 'Sage' },
                    { ID: 'research-id', Name: 'Research Agent' },
                    { ID: 'research-bot-id', Name: 'ResearchBot' },
                    { ID: 'skip-id', Name: 'Skip' },
                    { ID: 'codesmith-id', Name: 'Codesmith Agent' },
                    { ID: 'agent-guid-123', Name: 'Default Agent' }
                ]
            };
        })
    }) as ReturnType<typeof vi.fn>);

    const adapter = new SlackAdapter(defaultSettings);
    await adapter.Initialize();
    return adapter;
}

describe('SlackAdapter', () => {
    beforeEach(() => {
        mocks.authTest.mockReset().mockResolvedValue({ user_id: 'UBOTID123', bot_id: 'BBOTID456' });
        mocks.postMessage.mockReset().mockResolvedValue({ ts: 'posted-ts-1' });
        mocks.chatUpdate.mockReset().mockResolvedValue({ ok: true });
        mocks.conversationsReplies.mockReset().mockResolvedValue({ messages: [] });
        mocks.usersInfo.mockReset().mockResolvedValue({ user: { profile: { email: 'test@example.com' } } });
        // No agent user policy applies; MessagingChannelPolicy.test.ts covers the policy check.
        vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser').mockResolvedValue({ status: 'none' });
    });

    afterEach(() => {
        vi.mocked(AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser).mockRestore();
    });

    describe('MapSlackEvent', () => {
        let adapter: SlackAdapter;

        beforeEach(async () => {
            adapter = await createInitializedAdapter();
        });

        it('should map a DM event correctly', () => {
            const event = {
                ts: '1234567890.123456',
                text: 'Hello bot',
                user: 'U_SENDER',
                channel: 'D_DM_CHANNEL',
                channel_type: 'im',
                type: 'message'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MessageID).toBe('1234567890.123456');
            expect(msg.Text).toBe('Hello bot');
            expect(msg.SenderID).toBe('U_SENDER');
            expect(msg.ChannelID).toBe('D_DM_CHANNEL');
            expect(msg.IsDirectMessage).toBe(true);
            expect(msg.IsBotMention).toBe(false);
            expect(msg.ThreadID).toBeNull();
        });

        it('should map an app_mention event correctly', () => {
            const event = {
                ts: '1234567890.654321',
                text: '<@UBOTID123> what is the status?',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                channel_type: 'channel',
                type: 'app_mention',
                thread_ts: '1234567890.000001'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.IsBotMention).toBe(true);
            expect(msg.IsDirectMessage).toBe(false);
            expect(msg.ThreadID).toBe('1234567890.000001');
        });

        it('should parse single-word agent @mentions from message text', () => {
            const event = {
                ts: '1234567890.111111',
                text: '<@UBOTID123> ask @Sage about the project',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toContain('Sage');
        });

        it('should parse multi-word agent @mentions', () => {
            const event = {
                ts: '1234567890.222222',
                text: '<@UBOTID123> ask @Research Agent about quantum computing',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toContain('Research Agent');
        });

        it('should parse multiple agent @mentions', () => {
            const event = {
                ts: '1234567890.222223',
                text: '<@UBOTID123> ask @Sage and @ResearchBot for help',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toContain('Sage');
            expect(msg.MentionedAgentNames).toContain('ResearchBot');
        });

        it('should return empty MentionedAgentNames when no agents mentioned', () => {
            const event = {
                ts: '1234567890.333333',
                text: '<@UBOTID123> hello!',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toEqual([]);
        });

        it('should match agent by first-word prefix (e.g., @Codesmith → Codesmith Agent)', () => {
            const event = {
                ts: '1234567890.555555',
                text: '<@UBOTID123> @Codesmith render a circle',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toContain('Codesmith Agent');
        });

        it('should match agent by first-word prefix case-insensitively', () => {
            const event = {
                ts: '1234567890.555556',
                text: '<@UBOTID123> @codesmith do something cool',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).toContain('Codesmith Agent');
        });

        it('should not treat Slack user mentions <@U...> as agent mentions', () => {
            const event = {
                ts: '1234567890.444444',
                text: '<@UBOTID123> tell <@U_OTHER_USER> about it',
                user: 'U_SENDER',
                channel: 'C_CHANNEL',
                type: 'app_mention'
            };

            const msg = adapter.MapSlackEvent(event);
            expect(msg.MentionedAgentNames).not.toContain('U_OTHER_USER');
        });
    });

    describe('typing indicator', () => {
        it('should post a Thinking message as typing indicator', async () => {
            const adapter = await createInitializedAdapter();
            const msg = adapter.MapSlackEvent({
                ts: '1234567890.100000',
                text: 'hello',
                user: 'U_SENDER',
                channel: 'D_DM',
                channel_type: 'im',
                type: 'message'
            });

            await adapter.HandleMessage(msg);

            const thinkingCall = mocks.postMessage.mock.calls.find(
                (call: Record<string, unknown>[]) => (call[0] as Record<string, unknown>).text === '_Thinking..._'
            );
            expect(thinkingCall).toBeDefined();
        });

        it('should reuse Thinking message for final response when no streaming occurred', async () => {
            const adapter = await createInitializedAdapter();
            // Override so the thinking message has a known ts
            mocks.postMessage.mockResolvedValueOnce({ ts: 'thinking-ts' });

            const msg = adapter.MapSlackEvent({
                ts: '1234567890.200000',
                text: 'hello',
                user: 'U_SENDER',
                channel: 'D_DM',
                channel_type: 'im',
                type: 'message'
            });

            await adapter.HandleMessage(msg);

            // The thinking message should have been updated in-place
            const updateCall = mocks.chatUpdate.mock.calls.find(
                (call: Record<string, unknown>[]) => (call[0] as Record<string, unknown>).ts === 'thinking-ts'
            );
            expect(updateCall).toBeDefined();
        });
    });

    describe('thinking message TTL sweep', () => {
        // storeThinkingMessageId (private) is the TTL/max-size-swept idiom mirroring
        // TeamsAdapter.storeConversationRef — verifies an entry orphaned by an exception between
        // the typing indicator and its consumption doesn't survive indefinitely.
        type ThinkingMap = Map<string, { ts: string; timestamp: number }>;
        const getMap = (a: SlackAdapter): ThinkingMap =>
            (a as unknown as { thinkingMessageIds: ThinkingMap }).thinkingMessageIds;
        const store = (a: SlackAdapter, key: string, ts: string): void =>
            (a as unknown as { storeThinkingMessageId(key: string, ts: string): void }).storeThinkingMessageId(key, ts);

        afterEach(() => {
            vi.useRealTimers();
        });

        it('keeps an entry that is still within the TTL', async () => {
            const adapter = await createInitializedAdapter();
            vi.useFakeTimers();
            store(adapter, 'C1:t1', 'ts-1');

            vi.advanceTimersByTime(30 * 60 * 1000); // +30 min, TTL is 1 hour
            store(adapter, 'C2:t2', 'ts-2'); // storing again re-runs the sweep

            expect(getMap(adapter).get('C1:t1')?.ts).toBe('ts-1');
        });

        it('sweeps an entry that was never consumed past the TTL', async () => {
            const adapter = await createInitializedAdapter();
            vi.useFakeTimers();
            store(adapter, 'C1:t1', 'ts-1');

            vi.advanceTimersByTime(61 * 60 * 1000); // past the 1-hour TTL
            store(adapter, 'C2:t2', 'ts-2'); // storing again re-runs the sweep

            expect(getMap(adapter).has('C1:t1')).toBe(false);
        });

        it('only sweeps the stale entry, leaving an unrelated fresh entry intact', async () => {
            const adapter = await createInitializedAdapter();
            vi.useFakeTimers();
            store(adapter, 'STALE:t1', 'ts-stale');

            vi.advanceTimersByTime(61 * 60 * 1000);
            store(adapter, 'FRESH:t2', 'ts-fresh');

            const map = getMap(adapter);
            expect(map.has('STALE:t1')).toBe(false);
            expect(map.get('FRESH:t2')?.ts).toBe('ts-fresh');
        });
    });

    describe('user email lookup', () => {
        it('should call users.info to look up email', async () => {
            const adapter = await createInitializedAdapter();

            const msg = adapter.MapSlackEvent({
                ts: '1234567890.300000',
                text: 'hello',
                user: 'U_ALICE',
                channel: 'D_DM',
                channel_type: 'im',
                type: 'message'
            });

            await adapter.HandleMessage(msg);

            expect(mocks.usersInfo).toHaveBeenCalledWith({ user: 'U_ALICE' });
        });
    });

    describe('self-identification (bot_id vs user_id)', () => {
        // Slack returns TWO identifiers for one bot, and which one appears in history depends on
        // how the message was posted. `chat:write.customize` — required for per-agent identity,
        // and used on every agent reply — makes the post come back as `subtype: 'bot_message'`
        // with a `bot_id` and NO `user`, so fetchThreadHistory records the B… id. Comparing only
        // against auth.test()'s U… id therefore never matched this adapter's own replies.
        const self = (a: SlackAdapter, id: string | null | undefined): boolean =>
            (a as unknown as { isSelf(s: string | null | undefined): boolean }).isSelf(id);

        it('recognises its own reply posted under a username override', async () => {
            const adapter = await createInitializedAdapter();
            // The identity fetchThreadHistory actually produces for this adapter's own replies.
            expect(self(adapter, 'BBOTID456')).toBe(true);
        });

        it('still recognises the plain user_id identity', async () => {
            const adapter = await createInitializedAdapter();
            expect(self(adapter, 'UBOTID123')).toBe(true);
        });

        it('does not mistake another bot or a user for itself', async () => {
            const adapter = await createInitializedAdapter();
            expect(self(adapter, 'BOTHERBOT')).toBe(false);
            expect(self(adapter, 'UHUMAN001')).toBe(false);
            expect(self(adapter, '')).toBe(false);
            expect(self(adapter, undefined)).toBe(false);
        });
    });

    describe('agent icons', () => {
        const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

        async function sentIdentity(adapter: SlackAdapter, logoURL: string | null): Promise<Record<string, unknown>> {
            const agent = { ID: SAGE_ID, Name: 'Sage', LogoURL: logoURL, IconClass: 'fa-solid fa-brain' };
            const show = (adapter as unknown as {
                showTypingIndicator(message: unknown, agent: unknown): Promise<void>
            }).showTypingIndicator.bind(adapter);
            await show({ ChannelID: 'C1', MessageID: 'm1', ThreadID: null }, agent);
            return mocks.postMessage.mock.calls[mocks.postMessage.mock.calls.length - 1][0] as Record<string, unknown>;
        }

        beforeEach(() => {
            botEngineMocks.Config.mockReset().mockResolvedValue(undefined);
            botEngineMocks.publisherDetails.value = null;
        });

        it('sends the icon route URL when the route is in use', async () => {
            const adapter = await createInitializedAdapter();
            await adapter.UseAgentIconRoute('https://mj.example.org/webhook/slack/agent-icons');

            const params = await sentIdentity(adapter, null);

            expect(params.username).toBe('Sage');
            expect(params.icon_url).toMatch(new RegExp(`^https://mj\\.example\\.org/webhook/slack/agent-icons/${SAGE_ID}\\.png\\?v=[0-9a-f]{16}$`));
        });

        it('sends the https logo when the route is not in use', async () => {
            const adapter = await createInitializedAdapter();
            await adapter.UseAgentIconRoute(null);

            const params = await sentIdentity(adapter, 'https://cdn.example.org/sage.png');

            expect(params.icon_url).toBe('https://cdn.example.org/sage.png');
        });

        it('sends no icon for an http logo when the route is not in use', async () => {
            const adapter = await createInitializedAdapter();
            await adapter.UseAgentIconRoute(null);

            const params = await sentIdentity(adapter, 'http://cdn.example.org/sage.png');

            expect(params.username).toBe('Sage');
            expect(params).not.toHaveProperty('icon_url');
        });
    });

    describe('report artifacts', () => {
        it('names the report in the reply and links to it with "Open report in MJ Explorer"', async () => {
            const adapter = Object.create(SlackAdapter.prototype) as SlackAdapter;
            (adapter as unknown as { settings: Partial<MessagingAdapterSettings> }).settings = { ExplorerBaseURL: 'https://explorer.example.com' };
            const format = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await format(
                { success: true },
                { Name: 'Sage', LogoURL: null },
                'Here is your report.',
                { ArtifactId: 'art-1', Report: { Title: 'Sales by Region', Description: null } }
            );

            const blocks = JSON.stringify(response.RichPayload.blocks);
            expect(blocks).toContain('Sales by Region');
            expect(blocks).toContain('Open report in MJ Explorer');
        });
    });

    describe('data previews', () => {
        it('shows a data preview as a table block in the reply', async () => {
            const adapter = Object.create(SlackAdapter.prototype) as SlackAdapter;
            (adapter as unknown as { settings: Partial<MessagingAdapterSettings> }).settings = { ExplorerBaseURL: 'https://explorer.example.com' };
            const format = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await format(
                { success: true },
                { Name: 'Query Builder', LogoURL: null },
                'Identified 361 actions.',
                {
                    ArtifactId: 'art-1',
                    Preview: {
                        Kind: 'data', Title: 'Actions', TotalRowCount: 361, SQL: null,
                        Columns: ['Action'], Rows: [['Action 1']], MoreTableCount: 0,
                    },
                }
            );

            const blocks = JSON.stringify(response.RichPayload.blocks);
            expect(blocks).toContain('"type":"table"');
            expect(blocks).toContain('Action 1');
        });

        it('shows a summary preview with its items', async () => {
            const adapter = Object.create(SlackAdapter.prototype) as SlackAdapter;
            (adapter as unknown as { settings: Partial<MessagingAdapterSettings> }).settings = { ExplorerBaseURL: 'https://explorer.example.com' };
            const format = (adapter as unknown as {
                formatResponse(result: unknown, agent: unknown, text: string, metadata: AgentResponseMetadata): Promise<{ RichPayload: Record<string, unknown> }>
            }).formatResponse.bind(adapter);

            const response = await format(
                { success: true },
                { Name: 'Deck Builder', LogoURL: null },
                'Here is the deck.',
                { ArtifactId: 'art-1', Preview: { Kind: 'summary', Title: 'Board deck', Facts: ['12 slides'], Items: ['Welcome'], Note: null } }
            );

            const blocks = JSON.stringify(response.RichPayload.blocks);
            expect(blocks).toContain(':paperclip: *Board deck*');
            expect(blocks).toContain('• Welcome');
        });
    });

    describe('uploadMediaOutputs', () => {
        // Slack's image blocks require a public https URL, so base64 output (every generated
        // image, and files inlined as data: URIs) was silently dropped. These upload instead.
        const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

        function uploaderHarness() {
            const uploads: Record<string, unknown>[] = [];
            const harness = Object.create(SlackAdapter.prototype) as SlackAdapter & {
                client: unknown;
                uploadMediaOutputs: (m: unknown, f: unknown[]) => Promise<void>;
            };
            (harness as { client: unknown }).client = {
                files: { uploadV2: async (args: Record<string, unknown>) => { uploads.push(args); return { ok: true }; } },
            };
            return { harness, uploads };
        }

        it('gives a .docx the correct extension, not the MIME subtype', async () => {
            const { harness, uploads } = uploaderHarness();
            await harness.uploadMediaOutputs({ ChannelID: 'C1', MessageID: 'm1' } as never, [
                { modality: 'file', mimeType: DOCX, data: Buffer.from('doc').toString('base64'), label: 'Download Document' },
            ]);
            expect(uploads).toHaveLength(1);
            expect(uploads[0].filename).toBe('Download_Document.docx');
            expect((uploads[0].file as Buffer).toString()).toBe('doc');
        });

        it('prefers an explicit fileName and keeps its existing extension', async () => {
            const { harness, uploads } = uploaderHarness();
            await harness.uploadMediaOutputs({ ChannelID: 'C1', MessageID: 'm1' } as never, [
                { modality: 'file', mimeType: DOCX, data: 'ZG9j', fileName: 'MemberJunction Overview.docx' },
            ]);
            expect(uploads[0].filename).toBe('MemberJunction_Overview.docx');
        });

        it('threads uploads under the reply and skips entries with no data', async () => {
            const { harness, uploads } = uploaderHarness();
            await harness.uploadMediaOutputs({ ChannelID: 'C1', MessageID: 'm1', ThreadID: 't7' } as never, [
                { modality: 'image', mimeType: 'image/png', data: 'aW1n', label: 'Generated image 1' },
                { modality: 'image', mimeType: 'image/png', data: '' },
                { modality: 'image', mimeType: 'image/png' },
            ]);
            expect(uploads).toHaveLength(1);
            expect(uploads[0].thread_ts).toBe('t7');
            expect(uploads[0].filename).toBe('Generated_image_1.png');
        });
    });


    describe('message text length (msg_too_long)', () => {
        // Slack rejects a message whose `text` exceeds ~4,000 characters. The limit here was set
        // to 39,000 — the figure for a message's total BLOCK payload — so truncation never
        // engaged before Slack refused the call: every streaming update for a long output failed,
        // the progress placeholder froze mid-run, and the log filled with msg_too_long.
        const SLACK_TEXT_LIMIT = 4000;

        function streamingHarness() {
            const sent: Record<string, unknown>[] = [];
            const harness = Object.create(SlackAdapter.prototype) as SlackAdapter & {
                client: unknown;
                thinkingMessageIds: Map<string, { ts: string; timestamp: number }>;
                sendOrUpdateStreamingMessage: (m: unknown, c: string, id: string | null, a?: unknown) => Promise<string>;
            };
            (harness as { client: unknown }).client = {
                chat: {
                    update: async (args: Record<string, unknown>) => { sent.push(args); return { ok: true, ts: 'ts-1' }; },
                    postMessage: async (args: Record<string, unknown>) => { sent.push(args); return { ok: true, ts: 'ts-1' }; },
                },
            };
            (harness as { thinkingMessageIds: Map<string, { ts: string; timestamp: number }> }).thinkingMessageIds = new Map();
            return { harness, sent };
        }

        it('keeps a streaming update under Slack\'s text limit', async () => {
            const { harness, sent } = streamingHarness();
            const huge = 'x'.repeat(50_000);
            await harness.sendOrUpdateStreamingMessage({ ChannelID: 'C1', MessageID: 'm1' } as never, huge, 'ts-1');
            expect(sent).toHaveLength(1);
            expect((sent[0].text as string).length).toBeLessThanOrEqual(SLACK_TEXT_LIMIT);
        });

        it('keeps a new streaming message under the limit too', async () => {
            const { harness, sent } = streamingHarness();
            await harness.sendOrUpdateStreamingMessage({ ChannelID: 'C1', MessageID: 'm1' } as never, 'y'.repeat(50_000), null);
            expect((sent[0].text as string).length).toBeLessThanOrEqual(SLACK_TEXT_LIMIT);
        });

        it('leaves short content untouched', async () => {
            const { harness, sent } = streamingHarness();
            await harness.sendOrUpdateStreamingMessage({ ChannelID: 'C1', MessageID: 'm1' } as never, 'short answer', 'ts-1');
            expect(sent[0].text).toBe('short answer ...');
        });
    });

});
