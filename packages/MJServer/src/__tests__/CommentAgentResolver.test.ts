import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

vi.mock('../config.js', () => ({
    configInfo: {
        apiBasePath: '/',
        cors: { allowedOrigins: ['*'] }
    }
}));

vi.mock('../context.js', () => ({
    getUserPayload: vi.fn(async () => null)
}));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    const decorators = [
        'Resolver',
        'Query',
        'Mutation',
        'Subscription',
        'Arg',
        'Args',
        'ArgsType',
        'Ctx',
        'Root',
        'Info',
        'Field',
        'FieldResolver',
        'ObjectType',
        'InputType',
        'InterfaceType',
        'Authorized',
        'UseMiddleware',
        'Extensions',
        'Directive',
        'PubSub'
    ];
    return {
        ...Object.fromEntries(decorators.map((name) => [name, noopDecorator])),
        Float: class {},
        Int: class {},
        ID: class {},
        PubSubEngine: class {},
        AuthorizationError: class AuthorizationError extends Error {},
        registerEnumType: () => undefined,
        createUnionType: () => class {}
    };
});
import {
    AgentRunner,
    SetArtifactAgentPresenceHook,
    SetArtifactLiveContentReaderHook,
    SetArtifactLiveMutationHook,
    type ArtifactAgentPresenceEvent,
    type ArtifactLiveMutationEvent
} from '@memberjunction/ai-agents';
import {
    CreateAudioMediaProjectSpec,
    GenerateOrderKeySequence,
    MEDIA_YJS_MAX_BYTES
} from '@memberjunction/artifacts-core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { EntityInfo, RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ArtifactPermissionEngine, type ResolvedArtifactPermissions } from '@memberjunction/core-entities';
import { CommentAgentResolver } from '../resolvers/CommentAgentResolver.js';
import { DocumentCollaborationResolver } from '../resolvers/DocumentCollaborationResolver.js';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import type { AppContext, UserPayload } from '../types.js';
import {
    EMPLOYEES_ENTITY_ID,
    EMPLOYEES_ENTITY_NAME,
    EmployeeEntity,
    FullWidthEmployeeRow,
    HRUser,
    Intern,
    SECRET_SALARY
} from './fieldSecurityFixtures.js';

const ARTIFACT_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AGENT_ID = '44444444-4444-4444-8444-444444444444';
const VERSION_ID = '55555555-5555-4555-8555-555555555555';

interface SavedDetailRecord {
    ConversationID: string;
    Role: string;
    AgentID: string | null;
    UserID: string;
    Message: string;
    Status: string;
    MarkedServerAuthored: boolean;
}

interface PublishedMessage {
    topic: string;
    payload: {
        sessionId: string;
        ownerUserId: string;
        message?: string;
    };
}

function makePubSub(): { pubSub: PubSubEngine; published: PublishedMessage[] } {
    const published: PublishedMessage[] = [];
    const pubSub = {
        publish: vi.fn(async (topic: string, payload: PublishedMessage['payload']) => {
            published.push({ topic, payload });
        })
    } as unknown as PubSubEngine;
    return { pubSub, published };
}

function makeUser(overrides: Partial<UserInfo> = {}): UserInfo {
    const user = new UserInfo();
    user.ID = '99999999-9999-4999-8999-999999999999';
    user.Name = 'Alice Reviewer';
    user.Email = 'alice@example.com';
    user.IsActive = true;
    Object.assign(user, overrides);
    return user;
}

function makeContext(user: UserInfo | undefined, provider: IMetadataProvider, sessionId = 'session-test-1'): AppContext {
    const userPayload: UserPayload = {
        userRecord: user as UserInfo,
        email: user?.Email ?? '',
        sessionId,
        isSystemUser: false
    };
    return {
        userPayload,
        providers: [{ type: 'Read-Write', provider }]
    } as unknown as AppContext;
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 12; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

function createMockProvider(options: {
    entities: EntityInfo[];
    conversations: Array<Record<string, unknown>>;
    artifacts?: Array<Record<string, unknown>>;
    recordsByEntity?: Record<string, Array<Record<string, unknown>>>;
    versions?: Array<{ ID: string; VersionNumber: number; Content: string; Configuration: string | null }>;
    savedDetails: SavedDetailRecord[];
    savedVersions?: Array<{ ID: string; Configuration: string | null }>;
}): IMetadataProvider {
    const entityById = new Map<string, EntityInfo>();
    const entityByName = new Map<string, EntityInfo>();
    for (const e of options.entities) {
        entityById.set(e.ID.toLowerCase(), e);
        entityByName.set(e.Name.toLowerCase(), e);
    }

    const provider = {
        Entities: options.entities,
        EntityByID: vi.fn((id: string) => entityById.get(id.toLowerCase())),
        EntityByName: vi.fn((name: string) => entityByName.get(name.toLowerCase())),
        RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: options.conversations };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: options.artifacts ?? [{ ID: ARTIFACT_ID, Name: 'Q4 Strategy', Type: 'Markdown Document' }] };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                const version = options.versions?.[0];
                if (!version) {
                    return { Success: true, Results: [] };
                }
                if (params.ResultType === 'entity_object') {
                    const draft = {
                        ID: version.ID,
                        VersionNumber: version.VersionNumber,
                        Content: version.Content,
                        Configuration: version.Configuration,
                        LatestResult: { CompleteMessage: '' },
                        Save: vi.fn(async function (this: { ID: string; Configuration: string | null }) {
                            version.Configuration = this.Configuration;
                            options.savedVersions?.push({ ID: this.ID, Configuration: this.Configuration });
                            return true;
                        })
                    };
                    return { Success: true, Results: [draft] };
                }
                return { Success: true, Results: [version] };
            }
            const customRows = options.recordsByEntity?.[params.EntityName];
            if (customRows) {
                return { Success: true, Results: customRows };
            }
            return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Conversation Details') {
                let marked = false;
                const draft = {
                    ID: 'detail-generated-1',
                    ConversationID: '',
                    Role: '',
                    AgentID: null as string | null,
                    UserID: '',
                    Message: '',
                    Status: '',
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: vi.fn(),
                    MarkServerAuthoredReply: vi.fn(() => {
                        marked = true;
                    }),
                    Save: vi.fn(async function (this: {
                        ConversationID: string;
                        Role: string;
                        AgentID: string | null;
                        UserID: string;
                        Message: string;
                        Status: string;
                    }) {
                        options.savedDetails.push({
                            ConversationID: this.ConversationID,
                            Role: this.Role,
                            AgentID: this.AgentID,
                            UserID: this.UserID,
                            Message: this.Message,
                            Status: this.Status,
                            MarkedServerAuthored: marked
                        });
                        return true;
                    })
                };
                return draft;
            }
            throw new Error(`Unexpected GetEntityObject(${entityName})`);
        })
    } as unknown as IMetadataProvider;

    return provider;
}

function makeArtifactEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: ARTIFACT_ENTITY_ID,
        Name: 'MJ: Artifacts',
        SchemaName: '__mj',
        BaseTable: 'Artifact',
        BaseView: 'vwArtifacts',
        Fields: [{ ID: 'af-1', EntityID: ARTIFACT_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: Artifacts', Type: 'uniqueidentifier', IsPrimaryKey: true }]
    });
}

describe('CommentAgentResolver', () => {
    const defaultAgent = {
        ID: AGENT_ID,
        Name: 'EditorAgent',
        Status: 'Active'
    };

    let mockCanUserRunAgent: ReturnType<typeof vi.fn>;
    let mockResolvePermissions: ReturnType<typeof vi.fn>;
    let mockRunAgent: ReturnType<typeof vi.fn>;
    let origRunViewFromProvider: typeof RunView.FromMetadataProvider;

    beforeEach(() => {
        mockCanUserRunAgent = vi.fn().mockResolvedValue(true);
        mockResolvePermissions = vi.fn().mockResolvedValue({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
            Reason: 'Owner'
        } satisfies ResolvedArtifactPermissions);
        mockRunAgent = vi.fn();

        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [defaultAgent],
            CanUserRunAgent: mockCanUserRunAgent
        } as unknown as AIEngineBase);

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            (...args) => mockResolvePermissions(...args)
        );
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockImplementation((...args) => mockRunAgent(...args));

        origRunViewFromProvider = RunView.FromMetadataProvider;
        RunView.FromMetadataProvider = ((provider: IMetadataProvider) => ({
            RunView: (params: unknown, user?: UserInfo) => provider.RunView(params as never, user),
            RunViews: (paramsList: unknown[], user?: UserInfo) =>
                Promise.all(paramsList.map((p) => provider.RunView(p as never, user)))
        })) as typeof RunView.FromMetadataProvider;
    });

    afterEach(() => {
        SetArtifactAgentPresenceHook(null);
        SetArtifactLiveContentReaderHook(null);
        SetArtifactLiveMutationHook(null);
        RunView.FromMetadataProvider = origRunViewFromProvider;
        vi.restoreAllMocks();
    });

    it('refuses anonymous/missing users and Magic Link sessions', async () => {
        const resolver = new CommentAgentResolver();
        const { pubSub } = makePubSub();
        const provider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            conversations: [],
            savedDetails: []
        });

        const unauth = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            '@EditorAgent tighten this',
            makeContext(undefined, provider),
            pubSub,
            AGENT_ID
        );
        expect(unauth.Success).toBe(false);
        expect(unauth.Status).toBe('Error');

        const magicUser = makeUser({ IsMagicLinkAnonymous: true });
        const magicRes = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            '@EditorAgent tighten this',
            makeContext(magicUser, provider),
            pubSub,
            AGENT_ID
        );
        expect(magicRes.Success).toBe(false);
        expect(magicRes.ErrorMessage).toMatch(/Magic Link/i);
    });

    it('refuses missing agent, denied CanUserRunAgent, and read-only user in edit mode', async () => {
        const resolver = new CommentAgentResolver();
        const { pubSub } = makePubSub();
        const user = makeUser();
        const provider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'DocBlock',
                    AnchorMetadata: JSON.stringify({ BlockID: 'blk-1' })
                }
            ],
            savedDetails: []
        });

        const missingAgent = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            'help',
            makeContext(user, provider),
            pubSub,
            undefined,
            'NoSuchAgent'
        );
        expect(missingAgent.Success).toBe(false);
        expect(missingAgent.Status).toBe('Error');

        mockCanUserRunAgent.mockResolvedValueOnce(false);
        const deniedAgent = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            'help',
            makeContext(user, provider),
            pubSub,
            AGENT_ID
        );
        expect(deniedAgent.Success).toBe(false);
        expect(deniedAgent.ErrorMessage).toMatch(/permission to run/i);

        mockResolvePermissions.mockResolvedValueOnce({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Shared',
            Reason: 'Read-only'
        } satisfies ResolvedArtifactPermissions);
        const readOnlyEdit = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            'rewrite this',
            makeContext(user, provider),
            pubSub,
            AGENT_ID,
            undefined,
            'edit'
        );
        expect(readOnlyEdit.Success).toBe(false);
        expect(readOnlyEdit.ErrorMessage).toMatch(/CanEdit/i);
    });

    it('returns Status Started immediately, writes ZERO intermediate rows, emits presence lifecycle, and saves ONE final server-authored reply', async () => {
        const resolver = new CommentAgentResolver();
        const { pubSub, published } = makePubSub();
        const user = makeUser();
        const savedDetails: SavedDetailRecord[] = [];
        const presenceEvents: ArtifactAgentPresenceEvent[] = [];

        SetArtifactAgentPresenceHook((evt) => {
            presenceEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: '# Live Strategy\nDraft paragraph.',
            VersionNumber: 3,
            VersionID: VERSION_ID
        }));

        let resolveRun!: (value: unknown) => void;
        let capturedProgressCb: ((p: { step: string; message: string; metadata?: Record<string, unknown> }) => void) | undefined;
        let capturedInputArtifacts: Array<{ content: string | Buffer }> | undefined;

        mockRunAgent.mockImplementationOnce(
            (params: {
                onProgress?: (p: { step: string; message: string; metadata?: Record<string, unknown> }) => void;
                inputArtifacts?: Array<{ content: string | Buffer }>;
            }) => {
                capturedProgressCb = params.onProgress;
                capturedInputArtifacts = params.inputArtifacts;
                return new Promise((resolve) => {
                    resolveRun = resolve;
                });
            }
        );

        const provider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'DocBlock',
                    AnchorMetadata: JSON.stringify({ BlockID: 'blk-42' })
                }
            ],
            savedDetails
        });

        const startRes = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            '@EditorAgent tighten intro',
            makeContext(user, provider),
            pubSub,
            AGENT_ID,
            undefined,
            'suggest',
            undefined,
            undefined,
            'DocBlock',
            'blk-42',
            'Draft paragraph.',
            'session-calm-1'
        );

        expect(startRes).toEqual({
            Success: true,
            SessionID: 'session-calm-1',
            ConversationID: CONVERSATION_ID,
            AgentID: AGENT_ID,
            AgentName: 'EditorAgent',
            Status: 'Started'
        });

        await flushMicrotasks();
        expect(capturedInputArtifacts?.[0]?.content).toBe('# Live Strategy\nDraft paragraph.');

        // Emit multiple intermediate progress steps — ZERO rows written to MJ: Conversation Details!
        capturedProgressCb?.({
            step: 'prompt_execution',
            message: 'Reading document context',
            metadata: { agentRun: { ID: 'run-1', Status: 'Running', AgentID: AGENT_ID } }
        });
        capturedProgressCb?.({
            step: 'action_execution',
            message: 'Calling propose_suggestion',
            metadata: { agentRun: { ID: 'run-1', Status: 'Running', AgentID: AGENT_ID } }
        });
        await flushMicrotasks();
        expect(savedDetails).toHaveLength(0);
        expect(published.some((m) => (m.payload.message ?? '').includes('ExecutionProgress'))).toBe(true);

        // Complete the agent run
        resolveRun({
            success: true,
            payload: { reply: 'Proposed a tighter opening line.' },
            agentRun: { ID: 'run-1', Status: 'Completed', Message: 'Proposed a tighter opening line.' }
        });
        await flushMicrotasks();

        expect(savedDetails).toHaveLength(1);
        expect(savedDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            AgentID: AGENT_ID,
            UserID: user.ID,
            Message: 'Proposed a tighter opening line.',
            Status: 'Complete',
            MarkedServerAuthored: true
        });

        const phases = presenceEvents.map((e) => e.Phase);
        expect(phases[0]).toBe('enter');
        expect(phases).toContain('working');
        expect(phases[phases.length - 2]).toBe('settled');
        expect(phases[phases.length - 1]).toBe('exit');
        expect(presenceEvents[0].Location).toMatchObject({ Domain: 'document', BlockID: 'blk-42' });
    });

    it('projects entity record data through ProjectEntityValuesForUser so restricted fields never leak to the agent prompt', async () => {
        const resolver = new CommentAgentResolver();
        const { pubSub } = makePubSub();
        const employeesEntity = EmployeeEntity(true);
        const intern = Intern();
        const hrUser = HRUser();
        const capturedPrompts: string[] = [];

        mockRunAgent.mockImplementation(async (params: { conversationMessages: Array<{ content: string }> }) => {
            capturedPrompts.push(String(params.conversationMessages[0]?.content ?? ''));
            return {
                success: true,
                payload: 'Reviewed record.',
                agentRun: { ID: 'run-fls', Status: 'Completed' }
            };
        });

        const provider = createMockProvider({
            entities: [employeesEntity],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: EMPLOYEES_ENTITY_ID,
                    LinkedRecordID: 'emp-1',
                    AnchorType: 'Field',
                    AnchorMetadata: null
                }
            ],
            recordsByEntity: {
                [EMPLOYEES_ENTITY_NAME]: [FullWidthEmployeeRow()]
            },
            savedDetails: []
        });

        // Intern must NEVER see SECRET_SALARY in the prompt context
        const internRes = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            'check this employee',
            makeContext(intern, provider),
            pubSub,
            AGENT_ID,
            undefined,
            'suggest'
        );
        expect(internRes.Success).toBe(true);
        await flushMicrotasks();
        expect(capturedPrompts[0]).toBeDefined();
        expect(capturedPrompts[0]).not.toContain(String(SECRET_SALARY));
        expect(capturedPrompts[0]).toContain('Ada');
        expect(capturedPrompts[0]).toContain('Suggest Field Change');

        // HR user DOES still receive SECRET_SALARY
        const hrRes = await resolver.InvokeAgentInCommentThread(
            CONVERSATION_ID,
            'check this employee',
            makeContext(hrUser, provider),
            pubSub,
            AGENT_ID,
            undefined,
            'suggest'
        );
        expect(hrRes.Success).toBe(true);
        await flushMicrotasks();
        expect(capturedPrompts[1]).toContain(String(SECRET_SALARY));
    });
});

describe('DocumentCollaborationResolver A19 & structured suggestions', () => {
    let origRunViewFromProvider: typeof RunView.FromMetadataProvider;

    beforeEach(() => {
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Agents: [{ ID: AGENT_ID, Name: 'EditorAgent', Status: 'Active' }],
            CanUserRunAgent: vi.fn().mockResolvedValue(true)
        } as unknown as AIEngineBase);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
            Reason: 'Owner'
        } satisfies ResolvedArtifactPermissions);

        origRunViewFromProvider = RunView.FromMetadataProvider;
        RunView.FromMetadataProvider = ((provider: IMetadataProvider) => ({
            RunView: (params: unknown, user?: UserInfo) => provider.RunView(params as never, user),
            RunViews: (paramsList: unknown[], user?: UserInfo) =>
                Promise.all(paramsList.map((p) => provider.RunView(p as never, user)))
        })) as typeof RunView.FromMetadataProvider;
    });

    afterEach(() => {
        SetArtifactLiveMutationHook(null);
        SetArtifactLiveContentReaderHook(null);
        RunView.FromMetadataProvider = origRunViewFromProvider;
        vi.restoreAllMocks();
    });

    it('calls MarkServerAuthoredReply() before Save() and persists structured suggestion in suggest mode', async () => {
        const resolver = new DocumentCollaborationResolver();
        const user = makeUser();
        const savedDetails: SavedDetailRecord[] = [];
        const savedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const mutationEvents: ArtifactLiveMutationEvent[] = [];

        SetArtifactLiveMutationHook((evt) => {
            mutationEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: '# Heading\n\nOriginal sentence here.',
            VersionNumber: 1,
            VersionID: VERSION_ID
        }));

        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(
            '# Heading\n\nOriginal sentence here.'
        );
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {
                reply: 'Tightened phrasing for clarity.',
                replacement: 'Clearer sentence here.'
            },
            agentRun: { ID: 'run-legacy-1', Status: 'Completed' }
        } as never);

        const provider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'DocBlock',
                    AnchorMetadata: JSON.stringify({ BlockID: 'blk-intro', quote: 'Original sentence here.' })
                }
            ],
            versions: [
                {
                    ID: VERSION_ID,
                    VersionNumber: 1,
                    Content: '# Heading\n\nOriginal sentence here.',
                    Configuration: JSON.stringify({ ThumbnailDataUrl: 'data:image/png;base64,abc' })
                }
            ],
            savedDetails,
            savedVersions
        });

        const result = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent tighten this',
            'Original sentence here.',
            makeContext(user, provider),
            CONVERSATION_ID
        );

        expect(result.Success).toBe(true);
        expect(result.UpdatedContent).toBe('Clearer sentence here.');
        expect(result.ReplyBody).toBe('Tightened phrasing for clarity.');

        // A19: MarkServerAuthoredReply MUST have been called before Save()
        expect(savedDetails).toHaveLength(1);
        expect(savedDetails[0].Role).toBe('AI');
        expect(savedDetails[0].MarkedServerAuthored).toBe(true);

        // Structured suggestion persisted in Version.Configuration AND sent to live room hook
        expect(savedVersions).toHaveLength(1);
        const parsedCfg = JSON.parse(savedVersions[0].Configuration ?? '{}') as {
            ThumbnailDataUrl?: string;
            suggestions?: Array<Record<string, unknown>>;
        };
        expect(parsedCfg.ThumbnailDataUrl).toBe('data:image/png;base64,abc');
        expect(parsedCfg.suggestions).toHaveLength(1);
        expect(parsedCfg.suggestions?.[0]).toMatchObject({
            Domain: 'document',
            ArtifactID: ARTIFACT_ID,
            OriginalSlice: 'Original sentence here.',
            ProposedReplacement: 'Clearer sentence here.',
            Rationale: 'Tightened phrasing for clarity.',
            OriginalMarkdown: 'Original sentence here.',
            ProposedMarkdown: 'Clearer sentence here.',
            BlockID: 'blk-intro',
            Status: 'Pending'
        });

        expect(mutationEvents).toHaveLength(1);
        expect(mutationEvents[0].tool).toBe('propose_suggestion');
        expect(Array.isArray(mutationEvents[0].configurationPatch?.suggestions)).toBe(true);
    });

    it('rejects SVG and over-512-KiB Media suggestions in persistStructuredSuggestion before saving Configuration (F-1)', async () => {
        const audioSpec = CreateAudioMediaProjectSpec(
            'icf-audio-mention',
            'ICF Q3 Civic Mobility Briefing',
            {
                Objective: 'Executive mobility briefing',
                Audience: 'ICF Directors',
                FormatStyle: 'briefing',
                Language: 'en-US'
            },
            { CreatedAt: '2026-10-10T09:00:00.000Z' }
        );
        const [beatKey] = GenerateOrderKeySequence(1);
        const [lineKey] = GenerateOrderKeySequence(1);
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: beatKey, Label: 'Opening', DurationTicks: 10_000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Welcome to the ICF briefing.';
        audioSpec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: lineKey, DurationTicks: 8_000 };
        const audioJson = JSON.stringify(audioSpec);

        const resolver = new DocumentCollaborationResolver();
        const user = makeUser({ Name: 'Claire Dubois', Email: 'claire.dubois@icf.example' });

        // 1. SVG proposedReplacement must be rejected BEFORE saving Configuration or invoking liveMutationHook
        const svgSavedDetails: SavedDetailRecord[] = [];
        const svgSavedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const svgMutationEvents: ArtifactLiveMutationEvent[] = [];
        SetArtifactLiveMutationHook((evt) => {
            svgMutationEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: audioJson,
            VersionNumber: 1,
            VersionID: VERSION_ID
        }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(audioJson);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {
                reply: 'Added SVG diagram badge.',
                replacement: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>'
            },
            agentRun: { ID: 'run-media-svg', Status: 'Completed' }
        } as never);

        const svgProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Audio Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({ BeatID: 'beat-1', quote: 'Welcome to the ICF briefing.' })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: svgSavedDetails,
            savedVersions: svgSavedVersions
        });

        const svgRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent add visual',
            'Welcome to the ICF briefing.',
            makeContext(user, svgProvider),
            CONVERSATION_ID
        );
        expect(svgRes.Success).toBe(false);
        expect(svgRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(svgSavedVersions).toHaveLength(0);
        expect(svgMutationEvents).toHaveLength(0);

        // 2. Over-512-KiB suggestion (existing 51 x 10 KB + new 10 KB replacement) must be rejected BEFORE saving Configuration
        const existingFiftyOne = Array.from({ length: 51 }, (_, idx) => ({
            SuggestionID: `sug-existing-${String(idx + 1).padStart(2, '0')}`,
            Domain: 'audio',
            ProposedValue: 'ICF regional transit benchmark summary. '.repeat(255),
            Status: 'Pending'
        }));
        const capSavedDetails: SavedDetailRecord[] = [];
        const capSavedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const capMutationEvents: ArtifactLiveMutationEvent[] = [];
        SetArtifactLiveMutationHook((evt) => {
            capMutationEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: audioJson,
            Configuration: JSON.stringify({ suggestions: existingFiftyOne }),
            VersionNumber: 1,
            VersionID: VERSION_ID
        }));
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {
                reply: 'Expanded Q3 mobility analysis.',
                replacement: 'ICF regional transit benchmark summary. '.repeat(260)
            },
            agentRun: { ID: 'run-media-cap', Status: 'Completed' }
        } as never);

        const capProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Audio Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({ BeatID: 'beat-1', quote: 'Welcome to the ICF briefing.' })
                }
            ],
            versions: [
                {
                    ID: VERSION_ID,
                    VersionNumber: 1,
                    Content: audioJson,
                    Configuration: JSON.stringify({ suggestions: existingFiftyOne })
                }
            ],
            savedDetails: capSavedDetails,
            savedVersions: capSavedVersions
        });

        const capRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent expand briefing',
            'Welcome to the ICF briefing.',
            makeContext(user, capProvider),
            CONVERSATION_ID
        );
        expect(capRes.Success).toBe(false);
        expect(capRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(capSavedVersions).toHaveLength(0);
        expect(capMutationEvents).toHaveLength(0);

        // 3. Valid Media suggestion alongside a pre-existing poisoned WordTimings entry strips ONLY the WordTimings entry and saves the clean suggestion
        const validSavedDetails: SavedDetailRecord[] = [];
        const validSavedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const validMutationEvents: ArtifactLiveMutationEvent[] = [];
        SetArtifactLiveMutationHook((evt) => {
            validMutationEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: audioJson,
            Configuration: JSON.stringify({
                suggestions: [
                    {
                        SuggestionID: 'sug-poison-wt',
                        Domain: 'audio',
                        ProposedValue: 'Old suggestion',
                        WordTimings: [{ word: 'Old', start: 0, end: 0.2 }],
                        Status: 'Pending'
                    }
                ]
            }),
            VersionNumber: 1,
            VersionID: VERSION_ID
        }));
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {
                reply: 'Tightened opening phrase.',
                replacement: 'Welcome to the Q3 ICF regional mobility briefing.'
            },
            agentRun: { ID: 'run-media-valid', Status: 'Completed' }
        } as never);

        const validProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Audio Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({ BeatID: 'beat-1', quote: 'Welcome to the ICF briefing.' })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: validSavedDetails,
            savedVersions: validSavedVersions
        });

        const validRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent tighten opener',
            'Welcome to the ICF briefing.',
            makeContext(user, validProvider),
            CONVERSATION_ID
        );
        expect(validRes.Success).toBe(true);
        expect(validSavedVersions).toHaveLength(1);
        const savedCfg = JSON.parse(validSavedVersions[0].Configuration ?? '{}') as {
            suggestions?: Array<Record<string, unknown>>;
        };
        expect(savedCfg.suggestions).toHaveLength(1);
        expect(savedCfg.suggestions?.[0]?.['SuggestionID']).not.toBe('sug-poison-wt');
        expect(savedCfg.suggestions?.[0]?.['ProposedReplacement']).toBe('Welcome to the Q3 ICF regional mobility briefing.');
        expect(Buffer.byteLength(validSavedVersions[0].Configuration ?? '', 'utf8')).toBeLessThan(MEDIA_YJS_MAX_BYTES);
        expect(validMutationEvents).toHaveLength(1);
    });
});
