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
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    GenerateOrderKeySequence,
    MEDIA_YJS_MAX_BYTES,
    NormalizeMediaSuggestion,
    type ArtifactSuggestionRecord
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
        expect(svgRes.ReplyBody).toBe('Added SVG diagram badge.');
        expect(svgSavedVersions).toHaveLength(0);
        expect(svgMutationEvents).toHaveLength(0);
        // F-1: Agent reply is still persisted even when only the suggestion is rejected
        expect(svgSavedDetails).toHaveLength(1);
        expect(svgSavedDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            Message: 'Added SVG diagram badge.',
            MarkedServerAuthored: true
        });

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
        expect(capRes.ReplyBody).toBe('Expanded Q3 mobility analysis.');
        expect(capSavedVersions).toHaveLength(0);
        expect(capMutationEvents).toHaveLength(0);
        // F-1: Agent reply is still persisted even when only the suggestion is rejected
        expect(capSavedDetails).toHaveLength(1);
        expect(capSavedDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            Message: 'Expanded Q3 mobility analysis.',
            MarkedServerAuthored: true
        });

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
            suggestions?: Array<ArtifactSuggestionRecord>;
        };
        expect(savedCfg.suggestions).toHaveLength(1);
        expect(savedCfg.suggestions?.[0]?.SuggestionID).not.toBe('sug-poison-wt');
        expect(savedCfg.suggestions?.[0]?.Domain).toBe('media');
        expect(savedCfg.suggestions?.[0]?.ProposedReplacement).toBe('Welcome to the Q3 ICF regional mobility briefing.');
        const normalizedValid = NormalizeMediaSuggestion(savedCfg.suggestions![0]);
        expect(normalizedValid).not.toBeNull();
        expect(normalizedValid).toMatchObject({
            TargetKind: 'narration-line',
            MediaKind: 'audio',
            BeatID: 'beat-1',
            LineID: 'line-1',
            ProposedValue: 'Welcome to the Q3 ICF regional mobility briefing.',
            IsAgent: true
        });
        expect(Buffer.byteLength(validSavedVersions[0].Configuration ?? '', 'utf8')).toBeLessThan(MEDIA_YJS_MAX_BYTES);
        expect(validMutationEvents).toHaveLength(1);
    });

    it('accepts a small valid suggestion and saves both suggestion and reply on a legacy Video Production 1.0 artifact over 512 KiB (F-1)', async () => {
        const legacyVideoOver512KiB = JSON.stringify({
            SpecVersion: '1.0',
            Status: 'Delivered',
            Archetype: { Name: 'KPI Briefing' },
            Film: {
                OneSentence: 'ICF Q3 corridor briefing highlights regional bus rapid transit gains.',
                Audience: 'ICF Directors',
                Purpose: 'Executive quarterly review',
                DurationSeconds: 45,
                Formats: ['16:9'],
                Language: 'en-US'
            },
            Assets: { Approved: [], Required: [], GenerationRequests: [], NeverInvent: [] },
            Style: { Palette: { Primary: '#1e3a8a', Accent: '#0f766e', Background: '#ffffff', Text: '#111827' } },
            Beats: [
                {
                    BeatID: 'beat-1',
                    Label: 'Opening',
                    StartSec: 0,
                    EndSec: 12,
                    Purpose: 'Set Q3 ridership headline'
                }
            ],
            DataBindings: [],
            Audio: {
                CaptionsMode: 'Sidecar',
                NarrationLines: [
                    { LineID: 'line-1', BeatID: 'beat-1', Text: 'ICF regional transit ridership grew 18 percent.' }
                ]
            },
            Render: { Renderer: 'HyperFrames', Fps: 30, Seed: 1, Quality: 'Standard' },
            Interaction: { Mode: 'HumanReview', MaxRepairRounds: 2 },
            Deliverables: { Formats: ['16:9'], Poster: true, ContactSheets: true, SourceBundle: false, Captions: true },
            Review: { Gates: [], Rounds: [] },
            // Legacy Video Studio 1.0 inline base64 MP4 fallback payload (>512 KiB)
            OutputManifest: {
                Videos: {
                    '16:9': {
                        Format: '16:9',
                        InlineBase64: 'A'.repeat(620_000)
                    }
                }
            }
        });
        expect(Buffer.byteLength(legacyVideoOver512KiB, 'utf8')).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);

        const resolver = new DocumentCollaborationResolver();
        const user = makeUser({ Name: 'Claire Dubois', Email: 'claire.dubois@icf.example' });
        const savedDetails: SavedDetailRecord[] = [];
        const savedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const mutationEvents: ArtifactLiveMutationEvent[] = [];

        SetArtifactLiveMutationHook((evt) => {
            mutationEvents.push(evt);
        });
        SetArtifactLiveContentReaderHook(async () => ({
            Content: legacyVideoOver512KiB,
            VersionNumber: 2,
            VersionID: VERSION_ID
        }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(legacyVideoOver512KiB);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {
                reply: 'Tightened the opening ridership stat for executive clarity.',
                replacement: 'ICF regional transit ridership rose 18 percent across 14 corridors.'
            },
            agentRun: { ID: 'run-legacy-video-suggest', Status: 'Completed' }
        } as never);

        const provider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Legacy Q3 Video', Type: 'Video Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-1',
                        LineID: 'line-1',
                        StartOffsetTicks: 0,
                        EndOffsetTicks: 4_500,
                        QuotedText: 'ICF regional transit ridership grew 18 percent.'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 2, Content: legacyVideoOver512KiB, Configuration: null }],
            savedDetails,
            savedVersions
        });

        const res = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent tighten ridership line',
            'ICF regional transit ridership grew 18 percent.',
            makeContext(user, provider),
            CONVERSATION_ID
        );

        expect(res.Success).toBe(true);
        expect(res.ReplyBody).toBe('Tightened the opening ridership stat for executive clarity.');
        expect(savedDetails).toHaveLength(1);
        expect(savedDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            Message: 'Tightened the opening ridership stat for executive clarity.',
            MarkedServerAuthored: true
        });
        expect(savedVersions).toHaveLength(1);
        expect(mutationEvents).toHaveLength(1);

        const parsedCfg = JSON.parse(savedVersions[0].Configuration ?? '{}') as {
            suggestions?: ArtifactSuggestionRecord[];
        };
        expect(parsedCfg.suggestions).toHaveLength(1);
        const normalized = NormalizeMediaSuggestion(parsedCfg.suggestions![0]);
        expect(normalized).not.toBeNull();
        expect(normalized).toMatchObject({
            TargetKind: 'narration-line',
            MediaKind: 'video',
            BeatID: 'beat-1',
            LineID: 'line-1',
            StartOffsetTicks: 0,
            EndOffsetTicks: 4_500,
            ProposedValue: 'ICF regional transit ridership rose 18 percent across 14 corridors.',
            IsAgent: true
        });

        // HTML/SVG suggestion on the same >512 KiB legacy Video artifact is still rejected, while reply is persisted
        const svgDetails: SavedDetailRecord[] = [];
        const svgVersions: Array<{ ID: string; Configuration: string | null }> = [];
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Avoid inline SVG in legacy narration suggestions.',
                replacement: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
            },
            agentRun: { ID: 'run-legacy-video-svg', Status: 'Completed' }
        } as never);
        const svgProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Legacy Q3 Video', Type: 'Video Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        BeatID: 'beat-1',
                        LineID: 'line-1',
                        StartOffsetTicks: 0,
                        EndOffsetTicks: 4_500
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 2, Content: legacyVideoOver512KiB, Configuration: null }],
            savedDetails: svgDetails,
            savedVersions: svgVersions
        });
        const svgRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent add graphic',
            'ICF regional transit ridership grew 18 percent.',
            makeContext(user, svgProvider),
            CONVERSATION_ID
        );
        expect(svgRes.Success).toBe(false);
        expect(svgRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(svgVersions).toHaveLength(0);
        expect(svgDetails).toHaveLength(1);
        expect(svgDetails[0].Message).toBe('Avoid inline SVG in legacy narration suggestions.');
    });

    it('persists Domain "media" with Media anchor fields that round-trip cleanly through NormalizeMediaSuggestion for beat-slot, narration-line, and image-prompt (F-2)', async () => {
        const resolver = new DocumentCollaborationResolver();
        const user = makeUser({ Name: 'Claire Dubois', Email: 'claire.dubois@icf.example' });
        const [orderKey] = GenerateOrderKeySequence(1);

        const videoSpec = CreateVideoMediaProjectSpec(
            'icf-video-f2',
            'ICF Annual Forum Video',
            {
                OneSentence: 'ICF Annual Forum keynote highlights.',
                Audience: 'ICF Members',
                Purpose: 'Member briefing',
                TargetDurationTicks: 30_000,
                Formats: ['16:9'],
                Language: 'en-US'
            },
            { CreatedAt: '2026-10-10T09:00:00.000Z' }
        );
        videoSpec.Video.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: orderKey, Label: 'KPI Reveal', DurationTicks: 8_000 };
        videoSpec.Video.NarrationLinesById['line-2'] = 'Regional bus corridors expanded.';
        videoSpec.Video.LineMetaById['line-2'] = { LineID: 'line-2', BeatID: 'beat-2', OrderKey: orderKey, DurationTicks: 7_000 };
        const videoJson = JSON.stringify(videoSpec);

        const imageSpec = CreateImageMediaProjectSpec(
            'icf-image-f2',
            'ICF Civic Plaza Hero',
            {
                Objective: 'Cover visual for ICF Mobility Report',
                Audience: 'ICF Board',
                Subject: 'Sunlit pedestrian transit plaza with electric tram',
                StylePreset: 'editorial',
                AspectRatio: '16:9',
                OutputFormat: 'webp'
            },
            { CreatedAt: '2026-10-10T09:00:00.000Z' }
        );
        imageSpec.Image.IterationsById['iter-1'] = {
            IterationID: 'iter-1',
            OrderKey: orderKey,
            Prompt: 'Sunlit civic transit plaza at golden hour',
            EditMode: 'generate',
            CreatedAt: '2026-10-10T09:00:00.000Z'
        };
        imageSpec.Image.VariantsById['var-1a'] = {
            VariantID: 'var-1a',
            IterationID: 'iter-1',
            FileID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Width: 1920,
            Height: 1080,
            Format: 'webp',
            IsSelected: true,
            IsPublished: false
        };
        const imageJson = JSON.stringify(imageSpec);

        // 1. Video beat-slot suggestion
        const slotVersions: Array<{ ID: string; Configuration: string | null }> = [];
        SetArtifactLiveContentReaderHook(async () => ({ Content: videoJson, VersionNumber: 1, VersionID: VERSION_ID }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(videoJson);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Cite exact ICF ridership metric in beat headline slot.',
                replacement: 'ICF Q3 Civic Transit Ridership +18%'
            },
            agentRun: { ID: 'run-f2-slot', Status: 'Completed' }
        } as never);
        const slotProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Annual Forum Video', Type: 'Video Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        BeatID: 'beat-2',
                        SlotKey: 'headline',
                        StartOffsetTicks: 500,
                        EndOffsetTicks: 3_500,
                        QuotedText: 'Q3 Growth'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: videoJson, Configuration: null }],
            savedDetails: [],
            savedVersions: slotVersions
        });
        const slotRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent sharpen headline slot',
            'Q3 Growth',
            makeContext(user, slotProvider),
            CONVERSATION_ID
        );
        expect(slotRes.Success).toBe(true);
        const slotPersisted = (JSON.parse(slotVersions[0].Configuration ?? '{}') as { suggestions: ArtifactSuggestionRecord[] })
            .suggestions[0];
        expect(slotPersisted.Domain).toBe('media');
        const slotNormalized = NormalizeMediaSuggestion(slotPersisted);
        expect(slotNormalized).not.toBeNull();
        expect(slotNormalized).toMatchObject({
            TargetKind: 'beat-slot',
            MediaKind: 'video',
            BeatID: 'beat-2',
            SlotKey: 'headline',
            StartOffsetTicks: 500,
            EndOffsetTicks: 3_500,
            OriginalValue: 'Q3 Growth',
            ProposedValue: 'ICF Q3 Civic Transit Ridership +18%',
            IsAgent: true
        });

        // 2. Video/Audio narration-line suggestion with explicit LineID and time range
        const lineVersions: Array<{ ID: string; Configuration: string | null }> = [];
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Clarify corridor scope in voiceover.',
                replacement: 'Regional bus corridors expanded across 14 partner municipalities.'
            },
            agentRun: { ID: 'run-f2-line', Status: 'Completed' }
        } as never);
        const lineProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Annual Forum Video', Type: 'Video Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-2',
                        LineID: 'line-2',
                        StartOffsetTicks: 1_000,
                        EndOffsetTicks: 5_000
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: videoJson, Configuration: null }],
            savedDetails: [],
            savedVersions: lineVersions
        });
        const lineRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent tighten narration line',
            'Regional bus corridors expanded.',
            makeContext(user, lineProvider),
            CONVERSATION_ID
        );
        expect(lineRes.Success).toBe(true);
        const linePersisted = (JSON.parse(lineVersions[0].Configuration ?? '{}') as { suggestions: ArtifactSuggestionRecord[] })
            .suggestions[0];
        expect(linePersisted.Domain).toBe('media');
        const lineNormalized = NormalizeMediaSuggestion(linePersisted);
        expect(lineNormalized).not.toBeNull();
        expect(lineNormalized).toMatchObject({
            TargetKind: 'narration-line',
            MediaKind: 'video',
            BeatID: 'beat-2',
            LineID: 'line-2',
            StartOffsetTicks: 1_000,
            EndOffsetTicks: 5_000,
            ProposedValue: 'Regional bus corridors expanded across 14 partner municipalities.',
            IsAgent: true
        });

        // 3. Image Production ImageRegion suggestion carrying VariantID, enriched IterationID, and normalized [0..1] box
        const imgVersions: Array<{ ID: string; Configuration: string | null }> = [];
        SetArtifactLiveContentReaderHook(async () => ({ Content: imageJson, VersionNumber: 1, VersionID: VERSION_ID }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(imageJson);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Improve WCAG AA contrast in the lower-right logo safe zone.',
                replacement: 'Soften lower-right stone floor shadows for ICF logo legibility'
            },
            agentRun: { ID: 'run-f2-img', Status: 'Completed' }
        } as never);
        const imgProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Civic Plaza Hero', Type: 'Image Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'ImageRegion',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'ImageRegion',
                        VariantID: 'var-1a',
                        X: 0.7,
                        Y: 0.75,
                        Width: 0.25,
                        Height: 0.2,
                        Label: 'Logo safe area'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: imageJson, Configuration: null }],
            savedDetails: [],
            savedVersions: imgVersions
        });
        const imgRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent fix logo contrast',
            'Sunlit stone floor in lower right',
            makeContext(user, imgProvider),
            CONVERSATION_ID
        );
        expect(imgRes.Success).toBe(true);
        const imgPersisted = (JSON.parse(imgVersions[0].Configuration ?? '{}') as { suggestions: ArtifactSuggestionRecord[] })
            .suggestions[0];
        expect(imgPersisted.Domain).toBe('media');
        const imgNormalized = NormalizeMediaSuggestion(imgPersisted);
        expect(imgNormalized).not.toBeNull();
        expect(imgNormalized).toMatchObject({
            TargetKind: 'image-prompt',
            MediaKind: 'image',
            IterationID: 'iter-1',
            VariantID: 'var-1a',
            RegionX: 0.7,
            RegionY: 0.75,
            RegionWidth: 0.25,
            RegionHeight: 0.2,
            OriginalValue: 'Sunlit stone floor in lower right',
            ProposedValue: 'Soften lower-right stone floor shadows for ICF logo legibility',
            IsAgent: true
        });
    });

    it('refuses to save beat-only Media suggestions whose target cannot be resolved (two lines with non-matching/ambiguous quote, or beat with no active lines) while still persisting the agent reply (F-2)', async () => {
        const resolver = new DocumentCollaborationResolver();
        const user = makeUser({ Name: 'Claire Dubois', Email: 'claire.dubois@icf.example' });
        const [beat1Key, beat2Key] = GenerateOrderKeySequence(2);
        const [line1Key, line2Key, deletedLineKey] = GenerateOrderKeySequence(3);

        const audioSpec = CreateAudioMediaProjectSpec(
            'icf-audio-f2-unresolvable',
            'ICF Regional Rail Briefing',
            {
                Objective: 'Quarterly rail reliability summary',
                Audience: 'ICF Leadership',
                FormatStyle: 'briefing',
                Language: 'en-US'
            },
            { CreatedAt: '2026-10-12T09:00:00.000Z' }
        );
        audioSpec.Audio.BeatsById['beat-multi'] = {
            BeatID: 'beat-multi',
            OrderKey: beat1Key,
            Label: 'Corridor Metrics',
            DurationTicks: 15_000
        };
        audioSpec.Audio.BeatsById['beat-empty'] = {
            BeatID: 'beat-empty',
            OrderKey: beat2Key,
            Label: 'Musical Interlude',
            DurationTicks: 5_000
        };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'ICF northern rail reliability rose to 94 percent.';
        audioSpec.Audio.NarrationLinesById['line-2'] = 'ICF southern commuter rail added four express trains.';
        audioSpec.Audio.NarrationLinesById['line-tombstone'] = 'Deprecated draft line.';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-multi',
            OrderKey: line1Key,
            DurationTicks: 7_000
        };
        audioSpec.Audio.LineMetaById['line-2'] = {
            LineID: 'line-2',
            BeatID: 'beat-multi',
            OrderKey: line2Key,
            DurationTicks: 7_000
        };
        audioSpec.Audio.LineMetaById['line-tombstone'] = {
            LineID: 'line-tombstone',
            BeatID: 'beat-empty',
            OrderKey: deletedLineKey,
            DurationTicks: 3_000,
            DeletedAt: '2026-10-12T09:05:00.000Z'
        };
        const audioJson = JSON.stringify(audioSpec);

        SetArtifactLiveContentReaderHook(async () => ({ Content: audioJson, VersionNumber: 1, VersionID: VERSION_ID }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(audioJson);

        // Case 1: Beat with two active lines and a non-matching quote -> refused, nothing saved to Version.Configuration, reply still persisted
        const multiDetails: SavedDetailRecord[] = [];
        const multiVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const multiMutations: ArtifactLiveMutationEvent[] = [];
        SetArtifactLiveMutationHook((evt) => {
            multiMutations.push(evt);
        });
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Clarify corridor ridership percentage in beat-multi.',
                replacement: 'ICF corridor on-time performance reached 95 percent.'
            },
            agentRun: { ID: 'run-f2-multi-nomatch', Status: 'Completed' }
        } as never);

        const multiProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Regional Rail Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-multi',
                        StartOffsetTicks: 0,
                        EndOffsetTicks: 5_000,
                        QuotedText: 'Quote that does not appear in either narration line'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: multiDetails,
            savedVersions: multiVersions
        });

        const multiRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent tighten corridor metric',
            'Quote that does not appear in either narration line',
            makeContext(user, multiProvider),
            CONVERSATION_ID
        );
        expect(multiRes.Success).toBe(false);
        expect(multiRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(multiRes.ErrorMessage).toMatch(/beat-multi/);
        expect(multiRes.ErrorMessage).toMatch(/LineID or SlotKey/i);
        expect(multiRes.ReplyBody).toBe('Clarify corridor ridership percentage in beat-multi.');
        expect(multiVersions).toHaveLength(0);
        expect(multiMutations).toHaveLength(0);
        expect(multiDetails).toHaveLength(1);
        expect(multiDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            Message: 'Clarify corridor ridership percentage in beat-multi.',
            MarkedServerAuthored: true
        });

        // Case 2: Beat with two active lines and an ambiguous substring quote matching BOTH lines -> refused
        const ambiguousVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const ambiguousDetails: SavedDetailRecord[] = [];
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Use full ICF name.',
                replacement: 'International Civic Forum'
            },
            agentRun: { ID: 'run-f2-multi-ambig', Status: 'Completed' }
        } as never);
        const ambiguousProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Regional Rail Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-multi',
                        QuotedText: 'ICF'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: ambiguousDetails,
            savedVersions: ambiguousVersions
        });
        const ambiguousRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent spell out ICF',
            'ICF',
            makeContext(user, ambiguousProvider),
            CONVERSATION_ID
        );
        expect(ambiguousRes.Success).toBe(false);
        expect(ambiguousRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(ambiguousRes.ErrorMessage).toMatch(/beat-multi/);
        expect(ambiguousVersions).toHaveLength(0);
        expect(ambiguousDetails).toHaveLength(1);

        // Case 3: Beat with no active lines (only a DeletedAt tombstoned line) -> refused, reply still persisted
        const emptyDetails: SavedDetailRecord[] = [];
        const emptyVersions: Array<{ ID: string; Configuration: string | null }> = [];
        const emptyMutations: ArtifactLiveMutationEvent[] = [];
        SetArtifactLiveMutationHook((evt) => {
            emptyMutations.push(evt);
        });
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Add a short transition line for the musical interlude.',
                replacement: 'Next, let us review Q4 capital investments.'
            },
            agentRun: { ID: 'run-f2-empty-beat', Status: 'Completed' }
        } as never);

        const emptyProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Regional Rail Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-empty',
                        StartOffsetTicks: 0,
                        EndOffsetTicks: 5_000,
                        QuotedText: 'Musical Interlude'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: emptyDetails,
            savedVersions: emptyVersions
        });

        const emptyRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent draft transition line',
            'Musical Interlude',
            makeContext(user, emptyProvider),
            CONVERSATION_ID
        );
        expect(emptyRes.Success).toBe(false);
        expect(emptyRes.ErrorMessage).toMatch(/Media suggestion rejected/i);
        expect(emptyRes.ErrorMessage).toMatch(/beat-empty/);
        expect(emptyRes.ErrorMessage).toMatch(/no active narration lines/i);
        expect(emptyRes.ReplyBody).toBe('Add a short transition line for the musical interlude.');
        expect(emptyVersions).toHaveLength(0);
        expect(emptyMutations).toHaveLength(0);
        expect(emptyDetails).toHaveLength(1);
        expect(emptyDetails[0]).toMatchObject({
            ConversationID: CONVERSATION_ID,
            Role: 'AI',
            Message: 'Add a short transition line for the musical interlude.',
            MarkedServerAuthored: true
        });

        // Positive control: beat-multi WITH a quote uniquely matching line-2 resolves and normalizes cleanly
        const matchedVersions: Array<{ ID: string; Configuration: string | null }> = [];
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Mention peak-hour frequency.',
                replacement: 'ICF southern commuter rail added four peak-hour express trains.'
            },
            agentRun: { ID: 'run-f2-multi-match', Status: 'Completed' }
        } as never);
        const matchedProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Regional Rail Briefing', Type: 'Audio Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'TimelineRange',
                    AnchorMetadata: JSON.stringify({
                        AnchorType: 'TimelineRange',
                        BeatID: 'beat-multi',
                        QuotedText: 'southern commuter rail'
                    })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: audioJson, Configuration: null }],
            savedDetails: [],
            savedVersions: matchedVersions
        });
        const matchedRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent clarify express schedule',
            'southern commuter rail',
            makeContext(user, matchedProvider),
            CONVERSATION_ID
        );
        expect(matchedRes.Success).toBe(true);
        expect(matchedVersions).toHaveLength(1);
        const persistedMatched = (JSON.parse(matchedVersions[0].Configuration ?? '{}') as { suggestions: ArtifactSuggestionRecord[] })
            .suggestions[0];
        const normalizedMatched = NormalizeMediaSuggestion(persistedMatched);
        expect(normalizedMatched).not.toBeNull();
        expect(normalizedMatched).toMatchObject({
            TargetKind: 'narration-line',
            MediaKind: 'audio',
            BeatID: 'beat-multi',
            LineID: 'line-2',
            ProposedValue: 'ICF southern commuter rail added four peak-hour express trains.',
            IsAgent: true
        });
    });

    it('refuses explicit Media suggestions targeting a soft-deleted line, a deleted/unknown beat, or an unknown/deleted variant or iteration while persisting the agent reply (Cycle 4 F-3)', async () => {
        const resolver = new DocumentCollaborationResolver();
        const user = makeUser({ Name: 'Claire Dubois', Email: 'claire.dubois@icf.example' });
        const [beat1Key, beatDeletedKey] = GenerateOrderKeySequence(2);
        const [line1Key, lineDeletedKey, lineInDeletedBeatKey] = GenerateOrderKeySequence(3);

        const videoSpec = CreateVideoMediaProjectSpec(
            'icf-video-f3-targets',
            'ICF Corridor Upgrade Briefing',
            {
                OneSentence: 'Regional transit corridor summary.',
                Audience: 'ICF Executive Committee',
                Purpose: 'Board update',
                TargetDurationTicks: 30_000,
                Formats: ['16:9'],
                Language: 'en-US'
            },
            { CreatedAt: '2026-10-12T09:00:00.000Z' }
        );
        videoSpec.Video.BeatsById['beat-active'] = {
            BeatID: 'beat-active',
            OrderKey: beat1Key,
            Label: 'Active Opening',
            DurationTicks: 10_000
        };
        videoSpec.Video.BeatsById['beat-deleted'] = {
            BeatID: 'beat-deleted',
            OrderKey: beatDeletedKey,
            Label: 'Removed Section',
            DurationTicks: 8_000,
            DeletedAt: '2026-10-12T10:00:00.000Z'
        };
        videoSpec.Video.NarrationLinesById['line-active'] = 'ICF regional transit ridership rose 18 percent.';
        videoSpec.Video.NarrationLinesById['line-deleted'] = 'Draft line removed during review.';
        videoSpec.Video.NarrationLinesById['line-in-deleted-beat'] = 'Line whose owning beat was deleted.';
        videoSpec.Video.LineMetaById['line-active'] = {
            LineID: 'line-active',
            BeatID: 'beat-active',
            OrderKey: line1Key,
            DurationTicks: 5_000
        };
        videoSpec.Video.LineMetaById['line-deleted'] = {
            LineID: 'line-deleted',
            BeatID: 'beat-active',
            OrderKey: lineDeletedKey,
            DurationTicks: 4_000,
            DeletedAt: '2026-10-12T10:05:00.000Z'
        };
        videoSpec.Video.LineMetaById['line-in-deleted-beat'] = {
            LineID: 'line-in-deleted-beat',
            BeatID: 'beat-deleted',
            OrderKey: lineInDeletedBeatKey,
            DurationTicks: 4_000
        };
        const videoJson = JSON.stringify(videoSpec);

        const imageSpec = CreateImageMediaProjectSpec(
            'icf-image-f3-targets',
            'ICF Transit Hub Concept',
            {
                Objective: 'Cover visual for ICF Q4 board deck',
                Audience: 'ICF Board',
                Subject: 'Electric tram station plaza',
                StylePreset: 'editorial',
                AspectRatio: '16:9',
                OutputFormat: 'webp'
            },
            { CreatedAt: '2026-10-12T09:00:00.000Z' }
        );
        const [iter1Key, iterDeletedKey] = GenerateOrderKeySequence(2);
        imageSpec.Image.IterationsById['iter-active'] = {
            IterationID: 'iter-active',
            OrderKey: iter1Key,
            Prompt: 'Sunlit electric tram station plaza',
            EditMode: 'generate',
            CreatedAt: '2026-10-12T09:00:00.000Z'
        };
        imageSpec.Image.IterationsById['iter-deleted'] = {
            IterationID: 'iter-deleted',
            OrderKey: iterDeletedKey,
            Prompt: 'Superseded night concept',
            EditMode: 'restyle',
            CreatedAt: '2026-10-12T09:15:00.000Z',
            DeletedAt: '2026-10-12T10:00:00.000Z'
        };
        imageSpec.Image.VariantsById['var-active'] = {
            VariantID: 'var-active',
            IterationID: 'iter-active',
            FileID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Width: 1920,
            Height: 1080,
            Format: 'webp',
            IsSelected: true,
            IsPublished: false
        };
        imageSpec.Image.VariantsById['var-deleted'] = {
            VariantID: 'var-deleted',
            IterationID: 'iter-active',
            FileID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            Width: 1920,
            Height: 1080,
            Format: 'webp',
            IsSelected: false,
            IsPublished: false,
            DeletedAt: '2026-10-12T10:10:00.000Z'
        };
        imageSpec.Image.VariantsById['var-in-deleted-iter'] = {
            VariantID: 'var-in-deleted-iter',
            IterationID: 'iter-deleted',
            FileID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            Width: 1920,
            Height: 1080,
            Format: 'webp',
            IsSelected: false,
            IsPublished: false
        };
        const imageJson = JSON.stringify(imageSpec);

        const rejectionCases: Array<{
            Name: string;
            ArtifactType: string;
            Content: string;
            AnchorType: string;
            AnchorMetadata: Record<string, unknown>;
            Quote: string;
            ExpectedPattern: RegExp;
        }> = [
            {
                Name: 'explicit soft-deleted LineID',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-active', LineID: 'line-deleted' },
                Quote: 'Draft line removed during review.',
                ExpectedPattern: /narration line "line-deleted" has been deleted/i
            },
            {
                Name: 'explicit unknown LineID',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-active', LineID: 'line-unknown' },
                Quote: 'Non-existent line.',
                ExpectedPattern: /narration line "line-unknown" does not exist/i
            },
            {
                Name: 'active LineID whose owning beat is soft-deleted',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-deleted', LineID: 'line-in-deleted-beat' },
                Quote: 'Line whose owning beat was deleted.',
                ExpectedPattern: /owning beat "beat-deleted" for narration line "line-in-deleted-beat" has been deleted/i
            },
            {
                Name: 'beat-only anchor targeting soft-deleted beat (even with non-deleted child line)',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-deleted' },
                Quote: 'Line whose owning beat was deleted.',
                ExpectedPattern: /beat "beat-deleted" has been deleted/i
            },
            {
                Name: 'beat-slot anchor targeting soft-deleted beat',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-deleted', SlotKey: 'headline' },
                Quote: 'Old headline',
                ExpectedPattern: /beat "beat-deleted" has been deleted/i
            },
            {
                Name: 'beat-slot anchor targeting unknown beat',
                ArtifactType: 'Video Production',
                Content: videoJson,
                AnchorType: 'TimelineRange',
                AnchorMetadata: { AnchorType: 'TimelineRange', BeatID: 'beat-missing', SlotKey: 'headline' },
                Quote: 'Missing beat headline',
                ExpectedPattern: /beat "beat-missing" does not exist/i
            },
            {
                Name: 'ImageRegion anchor targeting unknown VariantID',
                ArtifactType: 'Image Production',
                Content: imageJson,
                AnchorType: 'ImageRegion',
                AnchorMetadata: { AnchorType: 'ImageRegion', VariantID: 'var-unknown', X: 0.2, Y: 0.2 },
                Quote: 'Sky reflection',
                ExpectedPattern: /image variant "var-unknown" does not exist/i
            },
            {
                Name: 'ImageRegion anchor targeting soft-deleted VariantID',
                ArtifactType: 'Image Production',
                Content: imageJson,
                AnchorType: 'ImageRegion',
                AnchorMetadata: { AnchorType: 'ImageRegion', VariantID: 'var-deleted', X: 0.2, Y: 0.2 },
                Quote: 'Deleted variant region',
                ExpectedPattern: /image variant "var-deleted" has been deleted/i
            },
            {
                Name: 'ImageRegion anchor targeting variant whose owning iteration is soft-deleted',
                ArtifactType: 'Image Production',
                Content: imageJson,
                AnchorType: 'ImageRegion',
                AnchorMetadata: { AnchorType: 'ImageRegion', VariantID: 'var-in-deleted-iter', X: 0.2, Y: 0.2 },
                Quote: 'Night sky',
                ExpectedPattern: /owning iteration "iter-deleted" for image variant "var-in-deleted-iter" has been deleted/i
            },
            {
                Name: 'Image anchor targeting soft-deleted IterationID',
                ArtifactType: 'Image Production',
                Content: imageJson,
                AnchorType: 'ImageRegion',
                AnchorMetadata: { AnchorType: 'ImageRegion', IterationID: 'iter-deleted' },
                Quote: 'Superseded night concept',
                ExpectedPattern: /image iteration "iter-deleted" has been deleted/i
            }
        ];

        for (const testCase of rejectionCases) {
            const savedDetails: SavedDetailRecord[] = [];
            const savedVersions: Array<{ ID: string; Configuration: string | null }> = [];
            const mutations: ArtifactLiveMutationEvent[] = [];

            SetArtifactLiveMutationHook((evt) => {
                mutations.push(evt);
            });
            SetArtifactLiveContentReaderHook(async () => ({
                Content: testCase.Content,
                VersionNumber: 1,
                VersionID: VERSION_ID
            }));
            vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(testCase.Content);
            vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
                success: true,
                payload: {
                    reply: `Reviewed ${testCase.Name}.`,
                    replacement: 'Proposed refined ICF copy.'
                },
                agentRun: { ID: `run-f3-${testCase.Name.slice(0, 16)}`, Status: 'Completed' }
            } as never);

            const provider = createMockProvider({
                entities: [makeArtifactEntityInfo()],
                artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF F-3 Target Validation Artifact', Type: testCase.ArtifactType }],
                conversations: [
                    {
                        ID: CONVERSATION_ID,
                        LinkedEntityID: ARTIFACT_ENTITY_ID,
                        LinkedRecordID: ARTIFACT_ID,
                        AnchorType: testCase.AnchorType,
                        AnchorMetadata: JSON.stringify(testCase.AnchorMetadata)
                    }
                ],
                versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: testCase.Content, Configuration: null }],
                savedDetails,
                savedVersions
            });

            const res = await resolver.ExecuteAnchoredCommentAgentMention(
                ARTIFACT_ID,
                'EditorAgent',
                'suggest',
                '@EditorAgent suggest refinement',
                testCase.Quote,
                makeContext(user, provider),
                CONVERSATION_ID
            );

            expect(res.Success, `${testCase.Name} must be rejected`).toBe(false);
            expect(res.ErrorMessage, `${testCase.Name} error message`).toMatch(/Media suggestion rejected/i);
            expect(res.ErrorMessage, `${testCase.Name} specific reason`).toMatch(testCase.ExpectedPattern);
            expect(res.ReplyBody).toBe(`Reviewed ${testCase.Name}.`);
            expect(savedVersions, `${testCase.Name} must not save a suggestion version`).toHaveLength(0);
            expect(mutations, `${testCase.Name} must not emit live mutation`).toHaveLength(0);
            expect(savedDetails, `${testCase.Name} must still persist AI reply`).toHaveLength(1);
            expect(savedDetails[0]).toMatchObject({
                ConversationID: CONVERSATION_ID,
                Role: 'AI',
                Message: `Reviewed ${testCase.Name}.`,
                MarkedServerAuthored: true
            });
        }

        // Positive control: active variant with active iteration succeeds cleanly
        const okVersions: Array<{ ID: string; Configuration: string | null }> = [];
        SetArtifactLiveContentReaderHook(async () => ({ Content: imageJson, VersionNumber: 1, VersionID: VERSION_ID }));
        vi.spyOn(ArtifactCollaborationServer.Instance, 'GetRoomContent').mockResolvedValue(imageJson);
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValueOnce({
            success: true,
            payload: {
                reply: 'Brighten sunlit plaza foreground.',
                replacement: 'Add warmer morning sunlight across the ICF tram platform.'
            },
            agentRun: { ID: 'run-f3-ok', Status: 'Completed' }
        } as never);
        const okProvider = createMockProvider({
            entities: [makeArtifactEntityInfo()],
            artifacts: [{ ID: ARTIFACT_ID, Name: 'ICF Transit Hub Concept', Type: 'Image Production' }],
            conversations: [
                {
                    ID: CONVERSATION_ID,
                    LinkedEntityID: ARTIFACT_ENTITY_ID,
                    LinkedRecordID: ARTIFACT_ID,
                    AnchorType: 'ImageRegion',
                    AnchorMetadata: JSON.stringify({ AnchorType: 'ImageRegion', VariantID: 'var-active', X: 0.4, Y: 0.5 })
                }
            ],
            versions: [{ ID: VERSION_ID, VersionNumber: 1, Content: imageJson, Configuration: null }],
            savedDetails: [],
            savedVersions: okVersions
        });
        const okRes = await resolver.ExecuteAnchoredCommentAgentMention(
            ARTIFACT_ID,
            'EditorAgent',
            'suggest',
            '@EditorAgent brighten foreground',
            'Tram platform',
            makeContext(user, okProvider),
            CONVERSATION_ID
        );
        expect(okRes.Success).toBe(true);
        expect(okVersions).toHaveLength(1);
    });
});
