// type-graphql decorators (`@ObjectType`, `@Field`, `@Mutation`) on the resolver call
// `Reflect.getMetadata`, which only exists when this polyfill is loaded first. Vitest does not
// bring it in automatically — this line MUST precede any import that pulls in the resolver file.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- Mock CanRun authorization (AIAgentPermissionHelper.HasPermission) plus the
//     provider-scoped AIEngineBase whose cached metadata serves the resolver's pairing-row
//     and channel-definition reads (the engine replaced the per-call RunViews) ---
const hasPermissionMock = vi.fn<[], Promise<boolean>>();
/** Cached `MJ: AI Agent Co Agents` rows the fake engine serves. */
interface FakeCoAgentRow {
    ID: string;
    CoAgentID: string;
    TargetAgentID: string | null;
    TargetAgentTypeID?: string | null;
    Type: 'CoAgent' | 'Delegate' | 'Fallback' | 'Observer' | 'Peer' | 'Reviewer';
    Status: 'Active' | 'Disabled';
    IsDefault: boolean;
    Sequence: number;
}
/** Cached `MJ: AI Agent Channels` rows the fake engine serves. */
interface FakeChannelRow {
    ID: string;
    Name: string;
    IsActive: boolean;
}
const engineCoAgentsMock = vi.fn((): FakeCoAgentRow[] => []);
const engineChannelsMock = vi.fn((): FakeChannelRow[] => []);
const engineConfigMock = vi.fn(async (): Promise<void> => undefined);
// PARTIAL mock: the engine and the permission helper are stubbed; the pure usage-record functions (read, merge)
// stay real, so the usage relay's details tests assert what is actually stored.
vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    AIAgentPermissionHelper: {
        HasPermission: (...args: unknown[]) => hasPermissionMock(...(args as [])),
    },
    AIEngineBase: {
        GetProviderInstance: vi.fn(() => ({
            Config: engineConfigMock,
            get AgentCoAgents() {
                return engineCoAgentsMock();
            },
            get AgentChannels() {
                return engineChannelsMock();
            },
            get Agents() {
                return agentsMock();
            },
            get AgentTypes() {
                return agentTypesMock();
            },
            get Models() {
                return [];
            },
        })),
    },
}));

import { ArtifactPermissionEngine } from '@memberjunction/core-entities';

// --- Mock AIEngine so the Realtime Co-Agent resolves without DB-backed config ---
/** Minimal cached-agent shape the resolver's co-agent chain reads. */
interface FakeAgent {
    ID: string;
    Name: string;
    Status?: string;
    TypeID?: string | null;
    DefaultCoAgentID?: string | null;
}
interface FakeAgentType {
    ID: string;
    Name: string;
    DefaultCoAgentID?: string | null;
}
const agentsMock = vi.fn((): FakeAgent[] => [{ ID: 'co-agent-1', Name: 'Realtime Co-Agent' }]);
const agentTypesMock = vi.fn((): FakeAgentType[] => []);
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get Agents() {
                return agentsMock();
            },
            get AgentTypes() {
                return agentTypesMock();
            },
        },
    },
}));

// --- Mock the client-direct service (prepare + relayed-tool execution + cancel registry) plus
//     the channel-plugin host (SaveSessionChannelState's pre-persistence normalization hook) ---
const prepareClientSessionMock = vi.fn();
const executeRelayedToolMock = vi.fn();
const refreshClientSessionCredentialMock = vi.fn();
const cancelInFlightMock = vi.fn((_agentSessionID: string, _callID?: string): number => 0);
// Recording-store helpers (module-level exports of ai-agents) — mocked so the recording mutations'
// identity threading is observable without touching MJStorage. vi.hoisted because the factory below
// references them as PLAIN properties (evaluated when the factory runs, unlike the deferred
// class-property/getter references above).
const { resolveStorageMock, storeRecordingMock, writeSegmentMock, deleteSegmentsMock } = vi.hoisted(() => ({
    resolveStorageMock: vi.fn(async (): Promise<string | null> => 'storage-acct-1'),
    storeRecordingMock: vi.fn(async (): Promise<StoreRealtimeRecordingResult> => ({ FileID: 'file-1', ErrorMessage: null, Superseded: false })),
    writeSegmentMock: vi.fn(async (): Promise<boolean> => true),
    deleteSegmentsMock: vi.fn(async (): Promise<number> => 0),
}));
const onChannelStateSaveMock = vi.fn(
    async (_agentSessionID: string, _channelName: string, stateJson: string): Promise<string> => stateJson,
);
const pruneSessionChannelsMock = vi.fn((_agentSessionID: string, _channelNames: ReadonlyArray<string>): string[] => []);
const consumeInitialContextNotesMock = vi.fn(
    (_agentSessionID: string): Array<{
        ChannelName: string;
        Text: string;
        IsServerOnly: boolean;
        Options?: { StateKey?: string; Ephemeral?: boolean; MemoryText?: string };
    }> | null => [],
);
// PARTIAL mock: the service + channel host are stubbed, but the PURE co-agent config module
// (DeepMergeConfigs / ResolveEffectiveRealtimeConfig / EvaluateRuntimeOverrideAuthorization /
// ParseRealtimeTypeConfiguration) stays REAL — the resolver's pairing/override gate is under test.
vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    // The prompt-run persistence methods only use the test-supplied provider + LogError, so forward them to a
    // REAL service instance — the resolver's transcript/usage tests assert their actual load/modify/save effect.
    const RealService = actual.RealtimeClientSessionService as new () => {
        AppendPromptRunMessage: (...a: unknown[]) => Promise<boolean>;
        AccumulatePromptRunUsage: (...a: unknown[]) => Promise<boolean>;
    };
    const realService = new RealService();
    return {
        ...actual,
        RealtimeClientSessionService: class {
            PrepareClientSession = prepareClientSessionMock;
            ExecuteRelayedTool = executeRelayedToolMock;
            RefreshClientSessionCredential = refreshClientSessionCredentialMock;
            CancelInFlightDelegations = cancelInFlightMock;
            AppendPromptRunMessage = (...a: unknown[]) => realService.AppendPromptRunMessage(...a);
            AccumulatePromptRunUsage = (...a: unknown[]) => realService.AccumulatePromptRunUsage(...a);
        },
        RealtimeChannelServerHost: {
            get Instance() {
                return {
                    OnChannelStateSave: onChannelStateSaveMock,
                    PruneSessionChannels: pruneSessionChannelsMock,
                    ConsumeInitialContextNotes: consumeInitialContextNotesMock,
                };
            },
        },
        resolveRecordingStorageAccountID: resolveStorageMock,
        storeRealtimeRecording: storeRecordingMock,
        writeRealtimeRecordingSegment: writeSegmentMock,
        deleteRealtimeRecordingSegments: deleteSegmentsMock,
    };
});

// --- Mock SessionManager (create / close / heartbeat) ---
const createSessionMock = vi.fn();
const closeSessionMock = vi.fn(async () => true);
const heartbeatMock = vi.fn(async () => true);
vi.mock('../agentSessions/index.js', () => ({
    SessionManager: class {
        CreateSession = createSessionMock;
        CloseSession = closeSessionMock;
        Heartbeat = heartbeatMock;
    },
}));

// --- Mock provider helper so the resolver gets a controllable provider ---
let currentProvider: unknown;
vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => currentProvider,
}));

// --- Partial mock: control ONLY UserCache.GetSystemUser (the scoped-anonymous elevation seam,
//     issue #3371); everything else in the data provider stays real ---
const getSystemUserMock = vi.fn<[], UserInfo | undefined>();
vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        UserCache: {
            get Instance() {
                return { GetSystemUser: getSystemUserMock };
            },
        },
    };
});

import { RealtimeClientSessionResolver } from '../resolvers/RealtimeClientSessionResolver.js';
import type { AppContext } from '../types.js';
import type { UserInfo } from '@memberjunction/core';
import type { StoreRealtimeRecordingResult } from '@memberjunction/ai-agents';
import { RealtimeMintSnapshotRegistry } from '@memberjunction/ai-agents';

const USER = { ID: 'user-1', Email: 'tester@example.com' };

/**
 * A pre-granted 'Realtime: Advanced Session Controls' authorization row, shaped like the
 * AuthorizationInfo surface the resolver's gate consumes (Name lookup + UserCanExecute +
 * ParentID hierarchy walk). Attach to a test provider's `Authorizations` to authorize overrides.
 */
const GRANTED_ADVANCED_CONTROLS_AUTH = {
    ID: 'auth-advanced-1',
    Name: 'Realtime: Advanced Session Controls',
    ParentID: null,
    UserCanExecute: () => true,
};

/** The same authorization row, but the caller's roles do NOT grant it. */
const DENIED_ADVANCED_CONTROLS_AUTH = {
    ID: 'auth-advanced-1',
    Name: 'Realtime: Advanced Session Controls',
    ParentID: null,
    UserCanExecute: () => false,
};

/** Build a resolver with GetUserFromPayload stubbed to return our test user. */
function makeResolver(): RealtimeClientSessionResolver {
    const resolver = new RealtimeClientSessionResolver();
    // GetUserFromPayload lives on ResolverBase; stub it to bypass the real auth machinery.
    (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => USER;
    return resolver;
}

/** Minimal AppContext — providers is consumed by the mocked GetReadWriteProvider, so contents are inert. */
function makeCtx(): AppContext {
    return { userPayload: { sessionId: 'pubsub-session-1' }, providers: [] } as unknown as AppContext;
}

/** A controllable PubSubEngine stub whose `publish` calls are asserted. */
function makePubSub(): { publish: ReturnType<typeof vi.fn> } {
    return { publish: vi.fn(async () => undefined) };
}

interface FakeSession {
    [key: string]: unknown;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    Load: (id: string) => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string; Success?: boolean };
    /** Only set on the fakes exercising `describeSaveFailure`'s "no failure detail recorded" branches. */
    ResultHistory?: unknown[];
    /** The fork a conversation-detail fake is written on (null is Main). */
    BranchID?: string | null;
}

/**
 * A `console.error` spy shared by the save-failure-log tests (#4791) below. Assigned with
 * `vi.spyOn(console, 'error').mockImplementation(() => undefined)` inside each test that needs it
 * — restored here so no test leaks a mocked `console.error` into the ones after it.
 */
let errSpy: ReturnType<typeof vi.spyOn> | undefined;

afterEach(() => {
    errSpy?.mockRestore();
    errSpy = undefined;
});

const makeTestUuid = (a: string, b: string) =>
    [a.repeat(8), b.repeat(4), '4' + b.repeat(3), '8' + b.repeat(3), b.repeat(12)].join('-');
const PRIOR_1 = makeTestUuid('1', '1');
const PRIOR_2 = makeTestUuid('2', '2');
const PRIOR_A = makeTestUuid('a', 'a');
const PRIOR_B = makeTestUuid('b', 'b');
const PRIOR_GONE = makeTestUuid('9', '9');

function makeSessionEntity(overrides: Partial<FakeSession> = {}): FakeSession {
    return {
        ID: 'session-1',
        Status: 'Active',
        ConversationID: 'conv-1',
        ExternalID: 'scope-res-1',
        UserID: 'user-1',
        Config_: JSON.stringify({ targetAgentID: 'target-1' }),
        NewRecord: vi.fn(),
        MarkServerAuthoredReply: vi.fn(),
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        LatestResult: { CompleteMessage: '' },
        ...overrides,
    };
}

/** Co-agent observability and paused-run ids, as a voice session's Config holds them. */
const CO_RUN_ID = 'c0c0c0c0-0000-4000-8000-000000000001';
const PROMPT_RUN_ID = 'c0c0c0c0-0000-4000-8000-000000000002';
const PAUSED_RUN_ID = 'c0c0c0c0-0000-4000-8000-000000000003';

/** `RunView`/`RunViews` stubs for a provider. */
interface RunLookups {
    RunView: ReturnType<typeof vi.fn>;
    RunViews: ReturnType<typeof vi.fn>;
}

/**
 * Answers the session run-id lookups: each id in `runIDs` is a run of the session, and
 * `promptRunID` (when given) is the TargetLogID of the co-agent run's Prompt step.
 */
function sessionRunLookups(runIDs: string[], promptRunID?: string): RunLookups {
    const runView = vi.fn(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: AI Agent Runs') {
            return { Success: true, Results: runIDs.map((ID) => ({ ID })) };
        }
        if (params.EntityName === 'MJ: AI Agent Run Steps' && promptRunID) {
            return { Success: true, Results: [{ ID: 'c0c0c0c0-0000-4000-8000-0000000000a1', StepType: 'Prompt', TargetLogID: promptRunID }] };
        }
        return { Success: true, Results: [] };
    });
    const runViews = vi.fn(async (paramsList: Array<{ EntityName?: string }>) => Promise.all(paramsList.map((params) => runView(params))));
    return { RunView: runView, RunViews: runViews };
}

/** Provider whose GetEntityObject returns a fixed entity per entity name, plus optional run-id lookups. */
function makeProvider(factory: (entityName: string) => FakeSession, lookups?: RunLookups): unknown {
    return { GetEntityObject: vi.fn(async (name: string) => factory(name)), ...lookups };
}

beforeEach(() => {
    hasPermissionMock.mockReset();
    // Callers may run the agents in play unless a test says otherwise; relays re-check CanRun on the target.
    hasPermissionMock.mockResolvedValue(true);
    engineCoAgentsMock.mockReset();
    engineCoAgentsMock.mockReturnValue([]);
    engineChannelsMock.mockReset();
    engineChannelsMock.mockReturnValue([]);
    engineConfigMock.mockReset();
    engineConfigMock.mockResolvedValue(undefined);
    prepareClientSessionMock.mockReset();
    executeRelayedToolMock.mockReset();
    // Reset too, or one test's refresh calls count toward the next test's call-count assertions.
    refreshClientSessionCredentialMock.mockReset();
    cancelInFlightMock.mockReset();
    cancelInFlightMock.mockReturnValue(0);
    onChannelStateSaveMock.mockReset();
    onChannelStateSaveMock.mockImplementation(
        async (_agentSessionID: string, _channelName: string, stateJson: string) => stateJson,
    );
    consumeInitialContextNotesMock.mockReset();
    consumeInitialContextNotesMock.mockReturnValue([]);
    createSessionMock.mockReset();
    closeSessionMock.mockClear();
    heartbeatMock.mockClear();
    getSystemUserMock.mockReset();
    getSystemUserMock.mockReturnValue(undefined);
    resolveStorageMock.mockReset();
    resolveStorageMock.mockResolvedValue('storage-acct-1');
    storeRecordingMock.mockReset();
    storeRecordingMock.mockResolvedValue({ FileID: 'file-1', ErrorMessage: null });
    writeSegmentMock.mockReset();
    writeSegmentMock.mockResolvedValue(true);
    deleteSegmentsMock.mockReset();
    deleteSegmentsMock.mockResolvedValue(0);
    agentsMock.mockReturnValue([{ ID: 'co-agent-1', Name: 'Realtime Co-Agent' }]);
    agentTypesMock.mockReturnValue([]);
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession', () => {
    it('denies and creates no session when CanRun on the target is false', async () => {
        hasPermissionMock.mockResolvedValue(false);
        currentProvider = makeProvider(() => makeSessionEntity());
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx()),
        ).rejects.toThrow(/not authorized/i);

        expect(createSessionMock).not.toHaveBeenCalled();
        expect(prepareClientSessionMock).not.toHaveBeenCalled();
    });

    it('returns the ephemeral config and stores targetAgentID + run ids in session config on success', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        const createdSession = makeSessionEntity({ ID: 'session-9', ConversationID: 'conv-9' });
        createSessionMock.mockResolvedValue(createdSession);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            CoAgentRunID: 'co-run-9',
            PromptRunID: 'prompt-run-9',
            CoAgentRunStepID: 'run-step-9',
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_abc',
                ExpiresAt: '2026-01-01T00:00:00Z',
                SessionConfig: { instructions: 'hi' },
            },
        });
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), 'conv-9');

        // CanRun was checked on the TARGET agent.
        expect(hasPermissionMock).toHaveBeenCalledWith('target-1', USER, 'run');
        // Session created under the co-agent, with targetAgentID persisted authoritatively.
        const createArg = createSessionMock.mock.calls[0][0] as { agentID: string; config: string };
        expect(createArg.agentID).toBe('co-agent-1');
        expect(JSON.parse(createArg.config)).toEqual({ targetAgentID: 'target-1' });
        // After prepare, the observability run + run-step ids are written back into the session config + saved.
        expect(JSON.parse(createdSession.Config_ as string)).toEqual({
            targetAgentID: 'target-1', coAgentRunID: 'co-run-9', promptRunID: 'prompt-run-9', coAgentRunStepID: 'run-step-9',
        });
        expect(createdSession.Save).toHaveBeenCalled();
        // Ephemeral config surfaced to the browser.
        expect(result.AgentSessionId).toBe('session-9');
        expect(result.ConversationId).toBe('conv-9');
        expect(result.Provider).toBe('openai');
        expect(result.Model).toBe('gpt-realtime');
        expect(result.EphemeralToken).toBe('ek_abc');
        expect(result.ExpiresAt).toBe('2026-01-01T00:00:00Z');
        expect(JSON.parse(result.SessionConfigJson)).toEqual({ instructions: 'hi' });
    });

    it('rejects StartRealtimeClientSession when conversationId belongs to another user (P1-5 IDOR)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const foreignConversation = makeSessionEntity({ ID: 'conv-foreign', UserID: 'other-user-999' });
        currentProvider = makeProvider((name) => {
            if (name === 'MJ: Conversations') return foreignConversation;
            return makeSessionEntity();
        });
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), 'conv-foreign'),
        ).rejects.toThrow('Access denied: you do not have access to the requested conversation');
        expect(foreignConversation.Load).toHaveBeenCalledWith('conv-foreign');
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('rejects StartRealtimeClientSession when anonymous magic-link visitor ml_B attempts to start on magic-link:ml_A conversation (P0-P3-3 IDOR)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const anonUserB = {
            ID: 'anon-shared-user',
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'ml_B',
        } as UserInfo;
        const foreignAnonConversation = makeSessionEntity({
            ID: 'conv-ml-a',
            UserID: 'anon-shared-user',
            ExternalID: 'magic-link:ml_A',
        });
        currentProvider = makeProvider((name) => {
            if (name === 'MJ: Conversations') return foreignAnonConversation;
            return makeSessionEntity();
        });
        const resolver = makeResolver();
        Reflect.set(resolver, 'GetUserFromPayload', () => anonUserB);

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), 'conv-ml-a'),
        ).rejects.toThrow('Access denied: you do not have access to the requested conversation');
        expect(foreignAnonConversation.Load).toHaveBeenCalledWith('conv-ml-a');
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    describe('recording consent at start (#6010)', () => {
        const RECORDING_SESSION_ID = 'a1a1a1a1-0000-4000-8000-000000000001';
        const STARTED_AT = '2026-10-01T00:00:00.000Z';

        /** A provider that can run the ledger's proc, recording every SQL call; `failSql` makes it throw. */
        function makeSqlProvider(failSql = false) {
            const sqlCalls: { Sql: string; Params: unknown[] }[] = [];
            const provider = {
                ...(makeProvider(() => makeSessionEntity()) as object),
                MJCoreSchemaName: '__mj',
                Dialect: {
                    ProcedureCallSyntax: (schema: string, name: string, params: string[]) => `EXEC [${schema}].[${name}] ${params.join(', ')}`,
                    ParameterPlaceholder: (index: number) => `@p${index}`,
                },
                ExecuteSQL: vi.fn(async (sql: string, params: unknown[]) => {
                    sqlCalls.push({ Sql: sql, Params: params });
                    if (failSql) throw new Error('proc exploded');
                    return [{ RecordingStatus: null }];
                }),
            };
            return { provider, sqlCalls };
        }

        async function startWithConsent(provider: unknown) {
            currentProvider = provider;
            const createdSession = makeSessionEntity({ ID: RECORDING_SESSION_ID });
            createSessionMock.mockResolvedValue(createdSession);
            prepareClientSessionMock.mockResolvedValue({
                Success: true,
                ClientConfig: { Provider: 'openai', Model: 'gpt-realtime', EphemeralToken: 'ek', ExpiresAt: '2026-01-01T00:00:00Z', SessionConfig: {} },
            });
            const result = await makeResolver().StartRealtimeClientSession(
                'target-1', makeCtx(), undefined, undefined, undefined, undefined, undefined, undefined, STARTED_AT, true,
            );
            return { createdSession, result };
        }

        /** The one stamp-proc call the start made, with its positional params. */
        function onlyStamp(sqlCalls: { Sql: string; Params: unknown[] }[]): unknown[] {
            const stamps = sqlCalls.filter((c) => c.Sql.includes('spStampAIAgentSessionRecordingFile'));
            expect(stamps).toHaveLength(1);
            return stamps[0].Params;
        }

        it('saves RecordingStartedAt through the entity and stamps RecordingMedia and t0 through the ledger proc', async () => {
            const { provider, sqlCalls } = makeSqlProvider();
            const { createdSession } = await startWithConsent(provider);

            expect((createdSession.RecordingStartedAt as Date).toISOString()).toBe(STARTED_AT);
            expect(createdSession.Save).toHaveBeenCalled();
            const [sessionID, fileID, media, startedAt] = onlyStamp(sqlCalls);
            expect([sessionID, fileID, media]).toEqual([RECORDING_SESSION_ID, null, 'Audio']);
            expect((startedAt as Date).toISOString()).toBe(STARTED_AT);
            expect(createdSession.RecordingMedia).toBeUndefined();
        });

        it('still stamps t0 through the ledger proc when the entity save fails (the janitor recovers only sessions with a t0)', async () => {
            errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const { provider, sqlCalls } = makeSqlProvider();
            createSessionMock.mockReset();
            const failing = makeSessionEntity({
                ID: RECORDING_SESSION_ID,
                Save: vi.fn(async () => false),
                LatestResult: { CompleteMessage: 'save refused' },
            });
            createSessionMock.mockResolvedValue(failing);
            currentProvider = provider;
            prepareClientSessionMock.mockResolvedValue({
                Success: true,
                ClientConfig: { Provider: 'openai', Model: 'gpt-realtime', EphemeralToken: 'ek', ExpiresAt: '2026-01-01T00:00:00Z', SessionConfig: {} },
            });
            await makeResolver().StartRealtimeClientSession(
                'target-1', makeCtx(), undefined, undefined, undefined, undefined, undefined, undefined, STARTED_AT, true,
            );

            const [, , , startedAt] = onlyStamp(sqlCalls);
            expect((startedAt as Date).toISOString()).toBe(STARTED_AT);
        });

        it('does not fail the session start when the media stamp throws, and logs it with the session id', async () => {
            errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const { provider } = makeSqlProvider(true);
            const { result } = await startWithConsent(provider);

            expect(result.AgentSessionId).toBe(RECORDING_SESSION_ID);
            expect(errSpy?.mock.calls.some((c) => String(c[0]).includes(RECORDING_SESSION_ID) && String(c[0]).includes('proc exploded'))).toBe(true);
        });
    });

    it('threads preferredModelId to the prepare service and surfaces ModelName + narration template', async () => {
        hasPermissionMock.mockResolvedValue(true);
        // Explicit model selection is gated by 'Realtime: Advanced Session Controls' — grant it.
        currentProvider = makeProvider(() => makeSessionEntity());
        (currentProvider as { Authorizations?: unknown }).Authorizations = [GRANTED_ADVANCED_CONTROLS_AUTH];
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-10' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ModelID: 'model-77',
            ModelName: 'GPT Realtime 2',
            NarrationInstructionsTemplate: 'Progress: "{{ progressMessage }}" — narrate it.',
            DesktopControlNoteTemplate: 'Use ControlDesktop with params.operation.',
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime-2',
                EphemeralToken: 'ek_xyz',
                ExpiresAt: '2026-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), 'conv-1', undefined, 'model-77');

        // The explicit model choice is threaded into the prepare input.
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { PreferredModelID?: string };
        expect(prepArg.PreferredModelID).toBe('model-77');
        // The active model name + narration template surface on the result.
        expect(result.ModelName).toBe('GPT Realtime 2');
        expect(result.NarrationInstructionsTemplate).toContain('{{ progressMessage }}');
        expect(result.DesktopControlNoteTemplate).toBe('Use ControlDesktop with params.operation.');
    });

    it('omits preferredModelId from the prepare input when not supplied (nullable result fields)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-11' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_abc',
                ExpiresAt: '2026-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx());

        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { PreferredModelID?: string };
        expect(prepArg.PreferredModelID).toBeUndefined();
        expect(result.ModelName).toBeUndefined();
        expect(result.NarrationInstructionsTemplate).toBeUndefined();
        expect(result.DesktopControlNoteTemplate).toBeUndefined();
        // A direct session says nothing about the transport.
        expect(result.Transport).toBeUndefined();
        expect(result.RelayUrl).toBeUndefined();
    });

    it("returns a relay session's transport and relay URL as minted, with no token, and logs neither", async () => {
        const ticket = '7d1e0c2a-5555-4666-8777-988899990000';
        const relayUrl = `wss://mjapi.example.test/realtime/relay/${ticket}`;
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-relay' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'gemini-enterprise',
                Model: 'gemini-3.8-live',
                EphemeralToken: '',
                ExpiresAt: '2026-01-01T00:00:00Z',
                Transport: 'relay',
                RelayUrl: relayUrl,
                SessionConfig: { model: 'gemini-3.8-live' },
            },
        });
        const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method));

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx());

        expect(result).toMatchObject({ Provider: 'gemini-enterprise', EphemeralToken: '', Transport: 'relay', RelayUrl: relayUrl });
        expect(result.SessionConfigJson).not.toContain(ticket);
        const logged = consoleSpies.flatMap((spy) => spy.mock.calls.map((call: unknown[]) => call.map(String).join(' ')));
        expect(logged.filter((line) => line.includes(ticket))).toEqual([]);
        consoleSpies.forEach((spy) => spy.mockRestore());
    });

    it('propagates the preferred-model failure (and closes the session) — no silent fallback', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        (currentProvider as { Authorizations?: unknown }).Authorizations = [GRANTED_ADVANCED_CONTROLS_AUTH];
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-12' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: false,
            ErrorMessage: "The requested model 'Old Realtime' is not active and cannot be used for a voice session.",
        });
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, undefined, 'model-old'),
        ).rejects.toThrow(/not active/);

        expect(closeSessionMock).toHaveBeenCalledWith('session-12', USER, currentProvider, 'Error');
    });

    it('closes the session and throws when prepare fails (no half-open session)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-bad' }));
        prepareClientSessionMock.mockResolvedValue({ Success: false, ErrorMessage: 'no model' });
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx()),
        ).rejects.toThrow(/no model/);

        expect(closeSessionMock).toHaveBeenCalledWith('session-bad', USER, currentProvider, 'Error');
    });
});

describe('RealtimeClientSessionResolver — authentication gate', () => {
    /** Resolver whose GetUserFromPayload yields NO user (unauthenticated request). */
    function makeAnonymousResolver(): RealtimeClientSessionResolver {
        const resolver = new RealtimeClientSessionResolver();
        (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => undefined;
        return resolver;
    }

    it('StartRealtimeClientSession throws before touching authorization or session creation', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        const resolver = makeAnonymousResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx()),
        ).rejects.toThrow(/not authenticated/i);

        expect(hasPermissionMock).not.toHaveBeenCalled();
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('ExecuteRealtimeSessionTool throws before any session load or tool execution', async () => {
        const provider = makeProvider(() => makeSessionEntity());
        currentProvider = provider;
        const resolver = makeAnonymousResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'c1', 'x', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/not authenticated/i);

        expect((provider as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject).not.toHaveBeenCalled();
        expect(executeRelayedToolMock).not.toHaveBeenCalled();
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — co-agent resolution chain', () => {
    const REALTIME_TYPE: FakeAgentType = { ID: 'type-realtime', Name: 'Realtime' };
    const LOOP_TYPE: FakeAgentType = { ID: 'type-loop', Name: 'Loop' };
    const GLOBAL_CO: FakeAgent = { ID: 'co-global', Name: 'Realtime Co-Agent', Status: 'Active', TypeID: 'type-realtime' };
    /** The pre-rename legacy seed name — still resolvable as a deprecated fallback. */
    const LEGACY_GLOBAL_CO: FakeAgent = { ID: 'co-global-legacy', Name: 'Voice Co-Agent', Status: 'Active', TypeID: 'type-realtime' };
    /** A valid alternative co-agent (Active + Realtime-type) usable at any chain step. */
    const PERSONA_CO: FakeAgent = { ID: 'co-persona', Name: 'Sales Persona Voice', Status: 'Active', TypeID: 'type-realtime' };
    const TYPE_CO: FakeAgent = { ID: 'co-type-default', Name: 'Loop Default Voice', Status: 'Active', TypeID: 'type-realtime' };

    function setupHappyStart(): void {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-co' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_abc',
                ExpiresAt: '2026-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });
    }

    /** Starts a session and returns the co-agent id the durable session was created under. */
    async function startAndGetCoAgentID(targetAgentId: string, coAgentId?: string): Promise<string> {
        const resolver = makeResolver();
        await resolver.StartRealtimeClientSession(targetAgentId, makeCtx(), undefined, undefined, undefined, undefined, coAgentId);
        const createArg = createSessionMock.mock.calls[0][0] as { agentID: string };
        return createArg.agentID;
    }

    it('runtime coAgentId wins over agent-level AND type-level defaults (step 1 beats 2/3/4)', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, { ...LOOP_TYPE, DefaultCoAgentID: 'co-type-default' }]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: 'co-persona' },
            PERSONA_CO, TYPE_CO, GLOBAL_CO,
            { ID: 'co-explicit', Name: 'Explicit Voice', Status: 'Active', TypeID: 'type-realtime' },
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1', 'co-explicit');
        expect(coAgentID).toBe('co-explicit');
    });

    it('fails LOUD (throws, no session) when the explicit coAgentId does not exist', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE]);
        agentsMock.mockReturnValue([GLOBAL_CO]);
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, undefined, undefined, undefined, 'co-missing'),
        ).rejects.toThrow(/Invalid coAgentId 'co-missing'/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('fails LOUD when the explicit coAgentId is not Active', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE]);
        agentsMock.mockReturnValue([
            GLOBAL_CO,
            { ID: 'co-disabled', Name: 'Disabled Voice', Status: 'Disabled', TypeID: 'type-realtime' },
        ]);
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, undefined, undefined, undefined, 'co-disabled'),
        ).rejects.toThrow(/not Active/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('fails LOUD when the explicit coAgentId is not of the Realtime agent type', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            GLOBAL_CO,
            { ID: 'co-loop', Name: 'Loop Agent', Status: 'Active', TypeID: 'type-loop' },
        ]);
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, undefined, undefined, undefined, 'co-loop'),
        ).rejects.toThrow(/not of the 'Realtime' agent type/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it("uses the target agent's DefaultCoAgentID (step 2 beats 3/4) when no runtime param is given", async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, { ...LOOP_TYPE, DefaultCoAgentID: 'co-type-default' }]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: 'co-persona' },
            PERSONA_CO, TYPE_CO, GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-persona');
    });

    it("uses the agent TYPE's DefaultCoAgentID (step 3 beats 4) when the agent has none", async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        engineCoAgentsMock.mockReturnValue([
            { ID: 'pair-typedef', CoAgentID: 'co-type-default', TargetAgentID: null, TargetAgentTypeID: 'type-loop', Type: 'CoAgent' as const, Status: 'Active' as const, IsDefault: true, Sequence: 0 },
        ]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
            TYPE_CO, GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-type-default');
    });

    it('falls through (warn, no throw) past an INVALID agent-level default to the type default', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        engineCoAgentsMock.mockReturnValue([
            { ID: 'pair-typedef', CoAgentID: 'co-type-default', TargetAgentID: null, TargetAgentTypeID: 'type-loop', Type: 'CoAgent' as const, Status: 'Active' as const, IsDefault: true, Sequence: 0 },
        ]);
        agentsMock.mockReturnValue([
            // Agent-level default points at a Disabled co-agent — tolerated, falls through.
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: 'co-disabled' },
            { ID: 'co-disabled', Name: 'Disabled Voice', Status: 'Disabled', TypeID: 'type-realtime' },
            TYPE_CO, GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-type-default');
    });

    it('falls through past an INVALID type-level default (dangling reference) to the global Realtime Co-Agent', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        engineCoAgentsMock.mockReturnValue([
            { ID: 'pair-typedef', CoAgentID: 'co-deleted', TargetAgentID: null, TargetAgentTypeID: 'type-loop', Type: 'CoAgent' as const, Status: 'Active' as const, IsDefault: true, Sequence: 0 },
        ]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
            GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-global');
    });

    it('falls through past a mis-typed (non-Realtime) agent-level default all the way to global', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: 'co-loop' },
            { ID: 'co-loop', Name: 'Loop Agent', Status: 'Active', TypeID: 'type-loop' },
            GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-global');
    });

    it('resolves the global Realtime Co-Agent by name when no defaults are configured anywhere (step 4)', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
            GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-global');
    });

    it('falls back to the DEPRECATED legacy seed name when no Realtime Co-Agent exists (un-resynced deployment)', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
            LEGACY_GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-global-legacy');
    });

    it('prefers the current Realtime Co-Agent name over the legacy name when BOTH exist', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
            LEGACY_GLOBAL_CO,
            GLOBAL_CO,
        ]);

        const coAgentID = await startAndGetCoAgentID('target-1');
        expect(coAgentID).toBe('co-global');
    });

    it('throws (naming the CURRENT seed name) when the chain exhausts and neither global co-agent name exists', async () => {
        setupHappyStart();
        agentTypesMock.mockReturnValue([REALTIME_TYPE, LOOP_TYPE]);
        agentsMock.mockReturnValue([
            { ID: 'target-1', Name: 'Target', Status: 'Active', TypeID: 'type-loop', DefaultCoAgentID: null },
        ]);
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-1', makeCtx()),
        ).rejects.toThrow(/'Realtime Co-Agent' agent is not configured/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });
});

describe('RealtimeClientSessionResolver.ExecuteRealtimeSessionTool', () => {
    it('enforces ownership — rejects when the caller does not own the session', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'someone-else' }));
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/do not own/i);

        expect(executeRelayedToolMock).not.toHaveBeenCalled();
    });

    it('reads the target + co-agent run id from the session config and returns ResultJson', async () => {
        currentProvider = makeProvider(
            () =>
                makeSessionEntity({
                    Config_: JSON.stringify({ targetAgentID: 'target-from-session', coAgentRunID: CO_RUN_ID }),
                }),
            sessionRunLookups([CO_RUN_ID]),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool(
            'session-1',
            'call-1',
            'invoke-target-agent',
            '{"request":"do it"}',
            makeCtx(),
            makePubSub(),
        );

        expect(out).toBe('{"ok":true}');
        const relayArg = executeRelayedToolMock.mock.calls[0][0] as {
            TargetAgentID: string;
            ParentRunID?: string;
            Call: { CallID: string; ToolName: string; Arguments: string };
        };
        // Target comes from the session, NOT the client.
        expect(relayArg.TargetAgentID).toBe('target-from-session');
        // Delegated run nests under the co-agent observability run from the session config.
        expect(relayArg.ParentRunID).toBe(CO_RUN_ID);
        expect(relayArg.Call).toEqual({ CallID: 'call-1', ToolName: 'invoke-target-agent', Arguments: '{"request":"do it"}' });
        expect(heartbeatMock).toHaveBeenCalledWith('session-1', USER, currentProvider);
    });

    it('rejects a closed session', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Status: 'Closed' }));
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'x', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/closed/i);
    });

    it('publishes significant delegation progress (and drops noise) tagged for this voice session', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        // Invoke the OnProgress callback the resolver builds, capturing what it publishes.
        executeRelayedToolMock.mockImplementation(async (input: { OnProgress: (p: unknown) => void }) => {
            input.OnProgress({ step: 'initialization', message: 'noise' }); // dropped
            input.OnProgress({ step: 'prompt_execution', message: 'thinking', percentage: 42 }); // published
            return { ResultJson: '{"ok":true}', Success: true };
        });
        const pubSub = makePubSub();
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-7', 'invoke-target-agent', '{}', makeCtx(), pubSub);

        // Only the significant step published — exactly one publish.
        expect(pubSub.publish).toHaveBeenCalledTimes(1);
        const [topic, payload] = pubSub.publish.mock.calls[0] as [string, { message: string; sessionId: string }];
        expect(topic).toBe('PUSH_STATUS_UPDATES'); // PUSH_STATUS_UPDATES_TOPIC value
        expect(payload.sessionId).toBe('pubsub-session-1');
        expect(JSON.parse(payload.message)).toMatchObject({
            resolver: 'RealtimeClientSessionResolver',
            type: 'RealtimeDelegationProgress',
            agentSessionID: 'session-1',
            callID: 'call-7',
            step: 'prompt_execution',
            message: 'thinking',
            percentage: 42,
        });
    });

    it('persists pendingFeedbackRunID when a relayed call leaves a run paused (preserving the run/step ids)', async () => {
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: 'co-run-1', coAgentRunStepID: 'run-step-1' }),
        });
        currentProvider = makeProvider(() => session);
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"q":1}', Success: true, PausedRunID: 'paused-1' });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(JSON.parse(session.Config_ as string)).toMatchObject({
            targetAgentID: 'target-1',
            coAgentRunID: 'co-run-1',
            coAgentRunStepID: 'run-step-1',
            pendingFeedbackRunID: 'paused-1',
        });
        expect(session.Save).toHaveBeenCalled();
    });

    it('consumes pendingFeedbackRunID as ResumeRunID and clears it on the next call', async () => {
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1', pendingFeedbackRunID: PAUSED_RUN_ID }),
        });
        currentProvider = makeProvider(() => session, sessionRunLookups([PAUSED_RUN_ID]));
        // Resumed run completes (no new pause).
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"done":1}', Success: true });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-2', 'invoke-target-agent', '{"request":"yes"}', makeCtx(), makePubSub());

        // The paused id was passed in to resume the run...
        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { ResumeRunID?: string };
        expect(relayArg.ResumeRunID).toBe(PAUSED_RUN_ID);
        // ...and cleared from the session config afterward.
        expect(JSON.parse(session.Config_ as string).pendingFeedbackRunID).toBeUndefined();
        expect(session.Save).toHaveBeenCalled();
    });

    it('re-stores a new pendingFeedbackRunID when a resumed run pauses again', async () => {
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1', pendingFeedbackRunID: PAUSED_RUN_ID }),
        });
        currentProvider = makeProvider(() => session, sessionRunLookups([PAUSED_RUN_ID]));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"q":2}', Success: true, PausedRunID: 'paused-2' });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-3', 'invoke-target-agent', '{"request":"yes"}', makeCtx(), makePubSub());

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { ResumeRunID?: string };
        expect(relayArg.ResumeRunID).toBe(PAUSED_RUN_ID);
        expect(JSON.parse(session.Config_ as string).pendingFeedbackRunID).toBe('paused-2');
    });

    it('skips the session save entirely when there was no pending run and the call did not pause (no write storm)', async () => {
        const session = makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1' }) });
        currentProvider = makeProvider(() => session);
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(out).toBe('{"ok":true}');
        expect(session.Save).not.toHaveBeenCalled(); // updatePendingFeedbackRunID no-op path
    });

    it('still returns the tool result when persisting the pendingFeedbackRunID fails (best-effort)', async () => {
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1' }),
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'db down' },
        });
        currentProvider = makeProvider(() => session);
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"q":1}', Success: true, PausedRunID: 'paused-1' });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(out).toBe('{"q":1}');
        expect(heartbeatMock).toHaveBeenCalled(); // the relay flow completed despite the failed save
    });

    it('rejects (no tool execution) when the session config is missing entirely', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Config_: null }));
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'x', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/no target agent configured/i);
        expect(executeRelayedToolMock).not.toHaveBeenCalled();
    });

    it('rejects when the session config is malformed JSON', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Config_: '{not valid json' }));
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'x', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/no target agent configured/i);
    });

    it('rejects when the session config parses but carries no targetAgentID', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Config_: JSON.stringify({ coAgentRunID: 'co-1' }) }));
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'x', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/no target agent configured/i);
    });

    it('logs the session id and "no failure detail recorded" when updatePendingFeedbackRunID\'s save is refused silently (#4791)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1' }),
            Save: vi.fn(async () => false),
            LatestResult: undefined,
            ResultHistory: [],
        });
        currentProvider = makeProvider(() => session);
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"q":1}', Success: true, PausedRunID: 'paused-1' });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        const loggedLines = errSpy.mock.calls.map((call) => String(call[0]));
        const failureLine = loggedLines.find((line) => line.includes('updatePendingFeedbackRunID'));
        expect(failureLine).toBeDefined();
        expect(failureLine).toContain('session-1');
        expect(failureLine).toContain('no failure detail recorded');
        expect(failureLine).not.toContain('unknown error');
    });
});

describe('RealtimeClientSessionResolver.RelayRealtimeTranscript', () => {
    it('persists a Conversation Detail stamped with the session conversation + role mapping', async () => {
        const detail = makeSessionEntity({ ID: 'detail-1' });
        const session = makeSessionEntity({ ConversationID: 'conv-7' });
        currentProvider = makeProvider((name) =>
            name === 'MJ: Conversation Details' ? detail : session,
        );
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeTranscript('session-1', 'user', 'hello there', makeCtx());

        expect(ok).toBe(true);
        expect(detail.NewRecord).toHaveBeenCalled();
        expect(detail.ConversationID).toBe('conv-7');
        expect(detail.Role).toBe('User');
        expect(detail.Message).toBe('hello there');
        expect(detail.AgentSessionID).toBe('session-1');
        expect(detail.UserID).toBe('user-1');
        expect(detail.Save).toHaveBeenCalled();
        expect(heartbeatMock).toHaveBeenCalledWith('session-1', USER, currentProvider);
    });

    it("writes the turn on the session's fork", async () => {
        const detail = makeSessionEntity({ ID: 'detail-t' });
        const session = makeSessionEntity({ ConversationID: 'conv-7', Config_: JSON.stringify({ targetAgentID: 'target-1', conversationBranchID: 'b1' }) });
        currentProvider = makeProvider((name) => (name === 'MJ: Conversation Details' ? detail : session));

        await makeResolver().RelayRealtimeTranscript('session-1', 'user', 'hello', makeCtx());

        expect(detail.BranchID).toBe('b1');
    });

    it('writes the turn on Main when the session has no fork', async () => {
        const detail = makeSessionEntity({ ID: 'detail-m' });
        const session = makeSessionEntity({ ConversationID: 'conv-7' });
        currentProvider = makeProvider((name) => (name === 'MJ: Conversation Details' ? detail : session));

        await makeResolver().RelayRealtimeTranscript('session-1', 'user', 'hello', makeCtx());

        expect(detail.BranchID).toBeNull();
    });

    it("maps a non-user role to 'AI'", async () => {
        const detail = makeSessionEntity({ ID: 'detail-2' });
        const session = makeSessionEntity();
        currentProvider = makeProvider((name) =>
            name === 'MJ: Conversation Details' ? detail : session,
        );
        const resolver = makeResolver();

        await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'response', makeCtx());
        expect(detail.Role).toBe('AI');
        // The agent's side of the transcript is the server's write: unmarked, the reply gate refuses it.
        expect(detail.MarkServerAuthoredReply).toHaveBeenCalled();
    });

    /** A19: the agent's words come from the browser here, so they are stored only in the caller's own conversation. */
    it("does not store the agent's side in a conversation the caller doesn't own, while still mirroring to the prompt run, heartbeating, and storing their own side", async () => {
        const detail = makeSessionEntity({ ID: 'detail-shared' });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        const session = makeSessionEntity({
            ConversationID: 'conv-shared',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const conversation = makeSessionEntity({ ID: 'conv-shared', UserID: 'the-owner' });
        currentProvider = makeProvider(
            (name) => {
                if (name === 'MJ: Conversation Details') return detail;
                if (name === 'MJ: Conversations') return conversation;
                if (name === 'MJ: AI Prompt Runs') return promptRun;
                return session;
            },
            sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        );
        const resolver = makeResolver();

        expect(await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'words the agent never said', makeCtx())).toBe(false);
        expect(await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'a correction', makeCtx(), true)).toBe(false);
        expect(detail.Save).not.toHaveBeenCalled();
        expect(conversation.Load).toHaveBeenCalledWith('conv-shared');
        expect(promptRun.Save).toHaveBeenCalled();
        expect(heartbeatMock).toHaveBeenCalledTimes(2);

        expect(await resolver.RelayRealtimeTranscript('session-1', 'user', 'my own words', makeCtx())).toBe(true);
        expect(detail.Role).toBe('User');
    });

    it("maps role case/whitespace-insensitively (' USER ' → 'User')", async () => {
        const detail = makeSessionEntity({ ID: 'detail-3' });
        const session = makeSessionEntity();
        currentProvider = makeProvider((name) =>
            name === 'MJ: Conversation Details' ? detail : session,
        );
        const resolver = makeResolver();

        await resolver.RelayRealtimeTranscript('session-1', ' USER ', 'hello', makeCtx());
        expect(detail.Role).toBe('User');
    });

    it('returns false WITHOUT heartbeating when the detail save fails', async () => {
        const detail = makeSessionEntity({
            ID: 'detail-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'constraint violation' },
        });
        const session = makeSessionEntity();
        currentProvider = makeProvider((name) =>
            name === 'MJ: Conversation Details' ? detail : session,
        );
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeTranscript('session-1', 'user', 'hello', makeCtx());

        expect(ok).toBe(false);
        expect(heartbeatMock).not.toHaveBeenCalled();
    });

    it('rejects a closed session (transcript relay requires an open session)', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Status: 'Closed' }));
        const resolver = makeResolver();

        await expect(
            resolver.RelayRealtimeTranscript('session-1', 'user', 'hello', makeCtx()),
        ).rejects.toThrow(/closed/i);
    });

    it('enforces ownership — rejects when the caller does not own the session', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'someone-else' }));
        const resolver = makeResolver();

        await expect(
            resolver.RelayRealtimeTranscript('session-1', 'user', 'hello', makeCtx()),
        ).rejects.toThrow(/do not own/i);
        expect(heartbeatMock).not.toHaveBeenCalled();
    });

    describe('replacesPrevious (correction update-in-place)', () => {
        it('UPDATES the most recent same-role turn in place instead of appending', async () => {
            const previous = makeSessionEntity({ ID: 'detail-prev', Message: 'truncated turn that', Role: 'AI' });
            const session = makeSessionEntity();
            currentProvider = makeProvider((name) =>
                name === 'MJ: Conversation Details' ? previous : session,
            );
            // The lookup yields an IDENTIFIER, not something to save through — see the re-load test.
            (currentProvider as { RunView?: unknown }).RunView = vi.fn(async () => ({
                Success: true,
                Results: [{ ID: 'detail-prev' }],
            }));
            const resolver = makeResolver();

            const ok = await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'truncated turn', makeCtx(), true);

            expect(ok).toBe(true);
            expect(previous.Load).toHaveBeenCalledWith('detail-prev');
            expect(previous.Message).toBe('truncated turn'); // corrected IN PLACE
            expect(previous.Save).toHaveBeenCalled();
            expect(previous.NewRecord).not.toHaveBeenCalled(); // no duplicate row
            expect(heartbeatMock).toHaveBeenCalled();
            // the lookup scoped to THIS session + the mapped role, newest first
            const params = (currentProvider as { RunView: ReturnType<typeof vi.fn> }).RunView.mock.calls[0][0] as {
                ExtraFilter: string; OrderBy: string; MaxRows: number;
            };
            expect(params.ExtraFilter).toContain("AgentSessionID='session-1'");
            expect(params.ExtraFilter).toContain("Role='AI'");
            expect(params.OrderBy).toContain('__mj_CreatedAt DESC');
            expect(params.MaxRows).toBe(1);
        });

        it('falls back to a plain INSERT when no prior same-role turn exists (correction never dropped)', async () => {
            const detail = makeSessionEntity({ ID: 'detail-new' });
            const session = makeSessionEntity({ ConversationID: 'conv-9' });
            currentProvider = makeProvider((name) =>
                name === 'MJ: Conversation Details' ? detail : session,
            );
            (currentProvider as { RunView?: unknown }).RunView = vi.fn(async () => ({ Success: true, Results: [] }));
            const resolver = makeResolver();

            const ok = await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'orphan correction', makeCtx(), true);

            expect(ok).toBe(true);
            expect(detail.NewRecord).toHaveBeenCalled();
            expect(detail.Message).toBe('orphan correction');
        });

        it('returns false WITHOUT heartbeating when the in-place save fails', async () => {
            const previous = makeSessionEntity({
                ID: 'detail-prev',
                Save: vi.fn(async () => false),
                LatestResult: { CompleteMessage: 'locked' },
            });
            const session = makeSessionEntity();
            currentProvider = makeProvider((name) =>
                name === 'MJ: Conversation Details' ? previous : session,
            );
            (currentProvider as { RunView?: unknown }).RunView = vi.fn(async () => ({
                Success: true,
                Results: [{ ID: 'detail-prev' }],
            }));
            const resolver = makeResolver();

            const ok = await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'x', makeCtx(), true);

            expect(ok).toBe(false);
            expect(heartbeatMock).not.toHaveBeenCalled();
        });

        it('saves through a PROVIDER-BOUND entity, never the object the lookup returned', async () => {
            // The regression this exists for: `ResultType: 'entity_object'` hands back hydrated
            // entities that carry no context user, so `Save()` on one ran with no principal and
            // failed with an EMPTY message — indistinguishable from a permission denial. Every
            // correction of a streamed utterance was silently dropped, and because providers deliver
            // one utterance as a GROWING series of corrections, the stored turn kept only the words
            // of the first fragment. Measured live: a 114-second answer persisted as 'So I think'.
            const fromLookup = makeSessionEntity({ ID: 'detail-prev', Message: 'stale' });
            const fromProvider = makeSessionEntity({ ID: 'detail-prev', Message: 'stale' });
            const session = makeSessionEntity();
            currentProvider = makeProvider((name) =>
                name === 'MJ: Conversation Details' ? fromProvider : session,
            );
            (currentProvider as { RunView?: unknown }).RunView = vi.fn(async () => ({
                Success: true,
                Results: [fromLookup],
            }));
            const resolver = makeResolver();

            await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'the whole answer', makeCtx(), true);

            expect(fromProvider.Save).toHaveBeenCalled();
            expect(fromProvider.Message).toBe('the whole answer');
            expect(fromLookup.Save).not.toHaveBeenCalled();
        });

        it('reports failure when the re-load cannot find the turn, rather than keeping the shorter text', async () => {
            // A correction that cannot be applied is a truncated transcript, and a truncated
            // transcript is scored as a candidate who barely spoke. It must never pass as success.
            const previous = makeSessionEntity({ ID: 'detail-prev', Load: vi.fn(async () => false) });
            const session = makeSessionEntity();
            currentProvider = makeProvider((name) =>
                name === 'MJ: Conversation Details' ? previous : session,
            );
            (currentProvider as { RunView?: unknown }).RunView = vi.fn(async () => ({
                Success: true,
                Results: [{ ID: 'detail-prev' }],
            }));
            const resolver = makeResolver();

            const ok = await resolver.RelayRealtimeTranscript('session-1', 'assistant', 'x', makeCtx(), true);

            expect(ok).toBe(false);
            expect(previous.Save).not.toHaveBeenCalled();
            expect(heartbeatMock).not.toHaveBeenCalled();
        });
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — clientToolsJson validation', () => {
    const okPrep = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };

    function setupHappyStart(): void {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-ct' }));
        prepareClientSessionMock.mockResolvedValue(okPrep);
    }

    /** Starts a session with `clientToolsJson` and returns the ExtraTools the prepare received. */
    async function startWithClientTools(clientToolsJson?: string): Promise<unknown> {
        const resolver = makeResolver();
        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, undefined, undefined, clientToolsJson);
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ExtraTools?: unknown };
        return prepArg.ExtraTools;
    }

    const validTool = { Name: 'Whiteboard.AddNote', Description: 'Add a sticky note', ParametersSchema: { type: 'object' } };

    it('threads a valid declaration array through as ExtraTools (client-executed UI tools)', async () => {
        setupHappyStart();
        const extraTools = await startWithClientTools(JSON.stringify([validTool]));
        expect(extraTools).toEqual([validTool]);
    });

    it('omits ExtraTools when no clientToolsJson is supplied', async () => {
        setupHappyStart();
        const extraTools = await startWithClientTools(undefined);
        expect(extraTools).toBeUndefined();
    });

    it('tolerantly rejects non-JSON payloads (mints without client tools, never throws)', async () => {
        setupHappyStart();
        const extraTools = await startWithClientTools('not json at all {{{');
        expect(extraTools).toBeUndefined();
    });

    it('rejects non-array JSON payloads', async () => {
        setupHappyStart();
        const extraTools = await startWithClientTools(JSON.stringify({ Name: 'x' }));
        expect(extraTools).toBeUndefined();
    });

    it('rejects a declaration flood beyond the 64-tool cap wholesale', async () => {
        setupHappyStart();
        const flood = Array.from({ length: 65 }, (_, i) => ({ ...validTool, Name: `Tool.${i}` }));
        const extraTools = await startWithClientTools(JSON.stringify(flood));
        expect(extraTools).toBeUndefined();
    });

    it('skips malformed entries (bad Name / Description / ParametersSchema) but keeps valid ones', async () => {
        setupHappyStart();
        const extraTools = await startWithClientTools(JSON.stringify([
            validTool,
            { Name: '', Description: 'no name', ParametersSchema: {} },
            { Name: 'NoDescription', ParametersSchema: {} },
            { Name: 'BadSchema', Description: 'schema is an array', ParametersSchema: [] },
            'not-an-object',
        ]));
        expect(extraTools).toEqual([validTool]);
    });

    it('rejects an oversized declarations payload wholesale', async () => {
        setupHappyStart();
        const huge = JSON.stringify([{ ...validTool, Description: 'x'.repeat(300_000) }]);
        const extraTools = await startWithClientTools(huge);
        expect(extraTools).toBeUndefined();
    });
});

describe('RealtimeClientSessionResolver.SaveSessionChannelState', () => {
    const CHANNEL_ROW = { ID: 'channel-wb', IsActive: true };

    /**
     * Provider with GetEntityObject (session load + new session-channel rows) and RunView
     * (the session-channel upsert lookup — transactional, deliberately still RunView) under
     * test control. Channel DEFINITIONS come from the mocked engine cache (`channelRows`,
     * served as `MJ: AI Agent Channels` rows named 'Whiteboard').
     */
    function makeChannelProvider(opts: {
        session?: FakeSession;
        channelRows?: Array<{ ID: string; IsActive: boolean }>;
        sessionChannelRows?: FakeSession[];
        newSessionChannel?: FakeSession;
    }): { provider: unknown; runView: ReturnType<typeof vi.fn>; newRow: FakeSession } {
        const newRow = opts.newSessionChannel ?? makeSessionEntity({ ID: 'sc-new' });
        engineChannelsMock.mockReturnValue(
            (opts.channelRows ?? []).map((r) => ({ Name: 'Whiteboard', ...r })),
        );
        const runView = vi.fn(async () => ({ Success: true, Results: opts.sessionChannelRows ?? [] }));
        const provider = {
            GetEntityObject: vi.fn(async (name: string) =>
                name === 'MJ: AI Agent Session Channels' ? newRow : (opts.session ?? makeSessionEntity()),
            ),
            RunView: runView,
        };
        return { provider, runView, newRow };
    }

    it('enforces ownership — rejects when the caller does not own the session', async () => {
        const { provider } = makeChannelProvider({ session: makeSessionEntity({ UserID: 'someone-else' }) });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx()),
        ).rejects.toThrow(/do not own/i);
    });

    it('accepts a CLOSED session (the final on-end flush lands after close)', async () => {
        const { provider, newRow } = makeChannelProvider({
            session: makeSessionEntity({ Status: 'Closed' }),
            channelRows: [CHANNEL_ROW],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{"v":1}', makeCtx());
        expect(ok).toBe(true);
        expect(newRow.Save).toHaveBeenCalled();
    });

    it('returns false gracefully (no throw) when no channel definition row exists', async () => {
        const { provider, newRow } = makeChannelProvider({ channelRows: [] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(false);
        expect(newRow.Save).not.toHaveBeenCalled();
    });

    it('returns false when the channel definition is inactive', async () => {
        const { provider } = makeChannelProvider({ channelRows: [{ ID: 'channel-wb', IsActive: false }] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(false);
    });

    it('creates the session-channel row (Status Connected) and stores the state on first save', async () => {
        const { provider, newRow } = makeChannelProvider({ channelRows: [CHANNEL_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{"items":[]}', makeCtx());

        expect(ok).toBe(true);
        expect(newRow.NewRecord).toHaveBeenCalled();
        expect(newRow.AgentSessionID).toBe('session-1');
        expect(newRow.ChannelID).toBe('channel-wb');
        expect(newRow.Status).toBe('Connected');
        expect(newRow.Config_).toBe('{"items":[]}');
        expect(newRow.LastActiveAt).toBeInstanceOf(Date);
        expect(newRow.Save).toHaveBeenCalled();
    });

    it('updates the EXISTING session-channel row on later saves (no duplicate row)', async () => {
        const existing = makeSessionEntity({ ID: 'sc-existing', Status: 'Connected' });
        const { provider, newRow } = makeChannelProvider({
            channelRows: [CHANNEL_ROW],
            sessionChannelRows: [existing],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{"items":[1]}', makeCtx());

        expect(ok).toBe(true);
        expect(existing.Config_).toBe('{"items":[1]}');
        expect(existing.Save).toHaveBeenCalled();
        // The fresh-row path was never taken.
        expect(newRow.NewRecord).not.toHaveBeenCalled();
        expect(newRow.Save).not.toHaveBeenCalled();
    });

    it('rejects an oversized state blob (false, nothing queried/saved)', async () => {
        const { provider, runView, newRow } = makeChannelProvider({ channelRows: [CHANNEL_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', 'x'.repeat(2_000_001), makeCtx());
        expect(ok).toBe(false);
        expect(runView).not.toHaveBeenCalled();
        expect(newRow.Save).not.toHaveBeenCalled();
    });

    it('returns false (logged, not thrown) when the row save fails', async () => {
        const failingRow = makeSessionEntity({
            ID: 'sc-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'boom' },
        });
        const { provider } = makeChannelProvider({ channelRows: [CHANNEL_ROW], newSessionChannel: failingRow });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(false);
    });

    it('routes the payload through the channel server plugin host and persists its normalization', async () => {
        onChannelStateSaveMock.mockResolvedValue('{"normalized":true}');
        const { provider, newRow } = makeChannelProvider({ channelRows: [CHANNEL_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{ "raw" : true }', makeCtx());

        expect(ok).toBe(true);
        expect(onChannelStateSaveMock).toHaveBeenCalledWith('session-1', 'Whiteboard', '{ "raw" : true }');
        expect(newRow.Config_).toBe('{"normalized":true}');
    });

    it('persists the ORIGINAL payload when the plugin host throws (plugins never block a save)', async () => {
        onChannelStateSaveMock.mockRejectedValue(new Error('plugin boom'));
        const { provider, newRow } = makeChannelProvider({ channelRows: [CHANNEL_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{"orig":1}', makeCtx());

        expect(ok).toBe(true);
        expect(newRow.Config_).toBe('{"orig":1}');
    });

    it('persists the ORIGINAL payload when the plugin returns an oversized replacement', async () => {
        onChannelStateSaveMock.mockResolvedValue('x'.repeat(2_000_001));
        const { provider, newRow } = makeChannelProvider({ channelRows: [CHANNEL_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.SaveSessionChannelState('session-1', 'Whiteboard', '{"orig":2}', makeCtx());

        expect(ok).toBe(true);
        expect(newRow.Config_).toBe('{"orig":2}');
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — prior channel-state restore', () => {
    const okPrep = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };

    /**
     * Provider for the restore path: GetEntityObject serves the PRIOR session (the only entity
     * the start flow loads directly), RunView serves the prior session-channel rows. Pairing
     * rows come from the mocked engine cache (empty by default — universal co-agent, pairing
     * not under test here).
     */
    function makeRestoreProvider(opts: {
        prior?: FakeSession;
        externalId?: string | null;
        rows?: Array<{ Channel: string; Config: string | null }>;
        runViewResult?: { Success: boolean; ErrorMessage?: string; Results?: unknown[] };
    }): { provider: unknown; runView: ReturnType<typeof vi.fn>; prior: FakeSession } {
        const prior = opts.prior ?? makeSessionEntity({ ID: PRIOR_1, UserID: 'user-1' });
        const conversation = makeSessionEntity({ ExternalID: opts.externalId ?? prior.ExternalID ?? 'scope-res-1' });
        const runView = vi.fn(async () => opts.runViewResult ?? { Success: true, Results: opts.rows ?? [] });
        return {
            provider: {
                GetEntityObject: vi.fn(async (name?: string) => (name === 'MJ: Conversations' ? conversation : prior)),
                RunView: runView,
            },
            runView,
            prior,
        };
    }

    function setupHappyStart(): void {
        hasPermissionMock.mockResolvedValue(true);
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-restore' }));
        prepareClientSessionMock.mockResolvedValue(okPrep);
    }

    it('returns the prior session channel states keyed by channel NAME (empty configs skipped)', async () => {
        setupHappyStart();
        const { provider } = makeRestoreProvider({
            rows: [
                { Channel: 'Whiteboard', Config: '{"items":[1,2]}' },
                { Channel: 'EmptyChannel', Config: null },
                { Channel: 'Notes', Config: '{"text":"hi"}' },
            ],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.PriorChannelStatesJson).toBeDefined();
        expect(JSON.parse(result.PriorChannelStatesJson as string)).toEqual({
            Whiteboard: '{"items":[1,2]}',
            Notes: '{"text":"hi"}',
        });
        // lastSessionId still flows into the new durable session record.
        const createArg = createSessionMock.mock.calls[0][0] as { lastSessionID?: string };
        expect(createArg.lastSessionID).toBe(PRIOR_1);
    });

    /** RunView calls that hit the session-channel restore query (the only RunView in the start flow). */
    function restoreQueryCalls(runView: ReturnType<typeof vi.fn>): unknown[] {
        return runView.mock.calls;
    }

    it('omits the field when no lastSessionId is supplied (no restore query at all)', async () => {
        setupHappyStart();
        const { provider, runView } = makeRestoreProvider({ rows: [{ Channel: 'Whiteboard', Config: '{}' }] });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx());

        expect(result.PriorChannelStatesJson).toBeUndefined();
        expect(restoreQueryCalls(runView)).toHaveLength(0);
    });

    it('omits the field (no state leak, no query) when the prior session belongs to ANOTHER user', async () => {
        setupHappyStart();
        const { provider, runView } = makeRestoreProvider({
            prior: makeSessionEntity({ ID: PRIOR_1, UserID: 'someone-else' }),
            rows: [{ Channel: 'Whiteboard', Config: '{"secret":true}' }],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.PriorChannelStatesJson).toBeUndefined();
        expect(restoreQueryCalls(runView)).toHaveLength(0);
    });

    it('skips restore for a second anonymous visitor (same UserID, different AnonymousVisitorID) and allows the matching anonymous visitor', async () => {
        setupHappyStart();
        const anonGuest = (visitorId: string): UserInfo =>
            ({
                ID: 'anon-1',
                Email: 'anonymous@magic-link.local',
                IsMagicLinkAnonymous: true,
                // An unscoped multi-use invite: redemptions are told apart by mj_sid (a resource scope would be shared).
                AnonymousVisitorID: visitorId,
            }) as unknown as UserInfo;
        const makeAnonResolver = (visitorId: string): RealtimeClientSessionResolver => {
            const r = new RealtimeClientSessionResolver();
            (r as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => anonGuest(visitorId);
            return r;
        };

        const { provider: provider2, runView: runView2 } = makeRestoreProvider({
            prior: makeSessionEntity({ ID: PRIOR_1, UserID: 'anon-1', ExternalID: 'visitor-1' }),
            externalId: 'visitor-1',
            rows: [{ Channel: 'Whiteboard', Config: '{"secret":true}' }],
        });
        currentProvider = provider2;
        const refusedResult = await makeAnonResolver('visitor-2').StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
        expect(refusedResult.PriorChannelStatesJson).toBeUndefined();
        expect(restoreQueryCalls(runView2)).toHaveLength(0);

        setupHappyStart();
        const { provider: provider1 } = makeRestoreProvider({
            prior: makeSessionEntity({ ID: PRIOR_1, UserID: 'anon-1', ExternalID: 'visitor-1' }),
            externalId: 'visitor-1',
            rows: [{ Channel: 'Whiteboard', Config: '{"items":[1]}' }],
        });
        currentProvider = provider1;
        const allowedResult = await makeAnonResolver('visitor-1').StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
        expect(allowedResult.PriorChannelStatesJson).toBe(JSON.stringify({ Whiteboard: '{"items":[1]}' }));
    });

    it('omits the field when the prior session does not exist', async () => {
        setupHappyStart();
        const { provider, runView } = makeRestoreProvider({
            prior: makeSessionEntity({ Load: vi.fn(async () => false) }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_GONE);

        expect(result.PriorChannelStatesJson).toBeUndefined();
        expect(restoreQueryCalls(runView)).toHaveLength(0);
    });

    it('omits the field when the prior session has no channel rows / no non-empty configs', async () => {
        setupHappyStart();
        const { provider } = makeRestoreProvider({ rows: [{ Channel: 'Whiteboard', Config: null }] });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
        expect(result.PriorChannelStatesJson).toBeUndefined();
    });

    it('drops an oversized individual state (beyond the 2MB cap) but restores the rest', async () => {
        setupHappyStart();
        const { provider } = makeRestoreProvider({
            rows: [
                { Channel: 'Huge', Config: 'x'.repeat(2_000_001) },
                { Channel: 'Whiteboard', Config: '{"items":[]}' },
            ],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(JSON.parse(result.PriorChannelStatesJson as string)).toEqual({ Whiteboard: '{"items":[]}' });
    });

    it('drops states that would push the ACCUMULATED restore payload past the 2MB cap', async () => {
        setupHappyStart();
        const { provider } = makeRestoreProvider({
            rows: [
                { Channel: 'First', Config: 'a'.repeat(1_500_000) },
                { Channel: 'Second', Config: 'b'.repeat(1_500_000) }, // would exceed the total cap
            ],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        const states = JSON.parse(result.PriorChannelStatesJson as string) as Record<string, string>;
        expect(Object.keys(states)).toEqual(['First']);
    });

    it('merges channel states across a multi-leg LastSessionID chain (newest non-empty state wins, earlier-leg channels preserved)', async () => {
        setupHappyStart();
        const sessionA = makeSessionEntity({ ID: PRIOR_1, UserID: 'user-1', LastSessionID: null });
        const sessionB = makeSessionEntity({ ID: PRIOR_2, UserID: 'user-1', LastSessionID: PRIOR_1 });
        const conversation = makeSessionEntity({ ExternalID: 'scope-res-1' });
        const runView = vi.fn(async () => ({
            Success: true,
            Results: [
                // Returned out of order by DB — resolver must sort newest leg (PRIOR_2) ahead of PRIOR_1.
                { AgentSessionID: PRIOR_1, Channel: 'Remote Browser', Config: '{"url":"https://leg1.example"}' },
                { AgentSessionID: PRIOR_1, Channel: 'ArtifactWorkspace', Config: '{"active":"leg1"}' },
                { AgentSessionID: PRIOR_2, Channel: 'ArtifactWorkspace', Config: '{"active":"leg2"}' },
                { AgentSessionID: PRIOR_2, Channel: 'Media', Config: '{"items":[1]}' },
            ],
        }));
        const resolver = makeResolver();

        currentProvider = {
            GetEntityObject: vi.fn(async (name?: string) => {
                if (name === 'MJ: Conversations') {
                    return conversation;
                }
                const wrapper = makeSessionEntity({ ID: PRIOR_2, UserID: 'user-1', LastSessionID: PRIOR_1 });
                wrapper.Load = vi.fn(async (id: string) => {
                    if (id === PRIOR_2) {
                        Object.assign(wrapper, sessionB);
                        return true;
                    }
                    if (id === PRIOR_1) {
                        Object.assign(wrapper, sessionA);
                        return true;
                    }
                    return false;
                });
                return wrapper;
            }),
            RunView: runView,
        };

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_2);
        expect(JSON.parse(result.PriorChannelStatesJson as string)).toEqual({
            ArtifactWorkspace: '{"active":"leg2"}',
            Media: '{"items":[1]}',
            'Remote Browser': '{"url":"https://leg1.example"}',
        });
    });

    it('synthesizes ArtifactWorkspace restore state from ConversationDetailArtifact when no ArtifactWorkspace channel row was saved', async () => {
        setupHappyStart();
        const permSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'art-doc',
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
        });
        const runView = vi.fn(async (params: { EntityName?: string }) => {
            switch (params.EntityName) {
                case 'MJ: AI Agent Session Channels':
                    return { Success: true, Results: [{ AgentSessionID: PRIOR_1, Channel: 'Media', Config: '{"items":[]}' }] };
                case 'MJ: Conversation Details':
                    return { Success: true, Results: [{ ID: 'det-1' }] };
                case 'MJ: Conversation Detail Artifacts':
                    return { Success: true, Results: [{ ConversationDetailID: 'det-1', ArtifactVersionID: 'ver-doc' }] };
                case 'MJ: Artifact Versions':
                    return { Success: true, Results: [{ ID: 'ver-doc', ArtifactID: 'art-doc', VersionNumber: 2, Name: 'Demo Document' }] };
                case 'MJ: Artifacts':
                    return { Success: true, Results: [{ ID: 'art-doc', Name: 'Demo Document', Type: 'Markdown Document' }] };
                default:
                    return { Success: true, Results: [] };
            }
        });
        const { provider: baseProvider } = makeRestoreProvider({});
        currentProvider = {
            ...(baseProvider as object),
            RunView: runView,
        };
        const resolver = makeResolver();

        try {
            const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
            const parsed = JSON.parse(result.PriorChannelStatesJson as string) as Record<string, string>;
            expect(parsed.Media).toBe('{"items":[]}');
            expect(JSON.parse(parsed.ArtifactWorkspace)).toEqual({
                activeArtifactId: 'art-doc',
                instances: [
                    {
                        ArtifactID: 'art-doc',
                        ArtifactVersionID: 'ver-doc',
                        VersionNumber: 2,
                        Name: 'Demo Document',
                        ArtifactTypeName: 'Markdown Document',
                    },
                ],
            });
        } finally {
            permSpy.mockRestore();
        }
    });

    it('tolerates a failed restore query (start succeeds, field omitted)', async () => {
        setupHappyStart();
        const { provider } = makeRestoreProvider({ runViewResult: { Success: false, ErrorMessage: 'db down' } });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.AgentSessionId).toBe('session-restore');
        expect(result.PriorChannelStatesJson).toBeUndefined();
    });

    it('tolerates a thrown restore failure (start succeeds, field omitted)', async () => {
        setupHappyStart();
        currentProvider = {
            GetEntityObject: vi.fn(async () => {
                throw new Error('provider exploded');
            }),
            RunView: vi.fn(),
        };
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.AgentSessionId).toBe('session-restore');
        expect(result.PriorChannelStatesJson).toBeUndefined();
    });
});

describe('RealtimeClientSessionResolver.SaveSessionChannelArtifact', () => {
    const WHITEBOARD_TYPE_ROW = { ID: 'type-wb', IsEnabled: true };
    const CHANNEL_ROW = { ID: 'channel-wb', IsActive: true };

    /**
     * Provider for the artifact path: GetEntityObject routes by entity name (session / artifact /
     * version / junction), RunView routes by EntityName (artifact types / conversation details /
     * session-channel rows). Channel DEFINITIONS come from the mocked engine cache
     * (`channelRows`, served as `MJ: AI Agent Channels` rows named 'Whiteboard').
     */
    function makeArtifactProvider(opts: {
        session?: FakeSession;
        typeRows?: Array<{ ID: string; IsEnabled: boolean }>;
        detailRows?: Array<{ ID: string }>;
        channelRows?: Array<{ ID: string; IsActive: boolean }>;
        sessionChannelRows?: FakeSession[];
        artifact?: FakeSession;
        version?: FakeSession;
        junction?: FakeSession;
    }): {
        provider: unknown;
        runView: ReturnType<typeof vi.fn>;
        artifact: FakeSession;
        version: FakeSession;
        junction: FakeSession;
    } {
        const artifact = opts.artifact ?? makeSessionEntity({ ID: 'artifact-1', Delete: vi.fn(async () => true) });
        const version = opts.version ?? makeSessionEntity({ ID: 'version-1' });
        const junction = opts.junction ?? makeSessionEntity({ ID: 'junction-1' });
        const session = opts.session ?? makeSessionEntity();
        engineChannelsMock.mockReturnValue(
            (opts.channelRows ?? []).map((r) => ({ Name: 'Whiteboard', ...r })),
        );
        const runView = vi.fn(async (params: { EntityName: string }) => {
            switch (params.EntityName) {
                case 'MJ: Artifact Types':
                    return { Success: true, Results: opts.typeRows ?? [] };
                case 'MJ: Conversation Details':
                    return { Success: true, Results: opts.detailRows ?? [] };
                default: // MJ: AI Agent Session Channels
                    return { Success: true, Results: opts.sessionChannelRows ?? [] };
            }
        });
        const provider = {
            GetEntityObject: vi.fn(async (name: string) => {
                switch (name) {
                    case 'MJ: Artifacts':
                        return artifact;
                    case 'MJ: Artifact Versions':
                        return version;
                    case 'MJ: Conversation Detail Artifacts':
                        return junction;
                    default:
                        return session;
                }
            }),
            RunView: runView,
        };
        return { provider, runView, artifact, version, junction };
    }

    it('enforces ownership — rejects when the caller does not own the session', async () => {
        const { provider, artifact } = makeArtifactProvider({ session: makeSessionEntity({ UserID: 'someone-else' }) });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'My Board', '{}', makeCtx()),
        ).rejects.toThrow(/do not own/i);
        expect(artifact.Save).not.toHaveBeenCalled();
    });

    it('fails gracefully (structured, no throw) when the Whiteboard artifact type is unseeded', async () => {
        const { provider, artifact } = makeArtifactProvider({ typeRows: [] });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'My Board', '{}', makeCtx());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/Whiteboard.*artifact type/i);
        expect(result.ArtifactID).toBeUndefined();
        expect(artifact.Save).not.toHaveBeenCalled();
    });

    it('fails gracefully when the Whiteboard artifact type exists but is disabled', async () => {
        const { provider } = makeArtifactProvider({ typeRows: [{ ID: 'type-wb', IsEnabled: false }] });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'My Board', '{}', makeCtx());
        expect(result.Success).toBe(false);
    });

    it('creates the artifact + v1 version with the right fields and links it into conversation history', async () => {
        const sessionChannelRow = makeSessionEntity({ ID: 'sc-1' });
        const { provider, artifact, version, junction } = makeArtifactProvider({
            session: makeSessionEntity({ ID: 'session-1', ConversationID: 'conv-1' }),
            typeRows: [WHITEBOARD_TYPE_ROW],
            detailRows: [{ ID: 'detail-9' }],
            channelRows: [CHANNEL_ROW],
            sessionChannelRows: [sessionChannelRow],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact(
            'session-1', 'Whiteboard', 'Q3 Planning Board', '{"shapes":[]}', makeCtx(),
        );

        // Structured success with both ids.
        expect(result).toEqual({
            Success: true,
            ArtifactID: 'artifact-1',
            ArtifactVersionID: 'version-1',
            ConversationDetailLinked: true,
        });
        // Artifact header — user-owned, typed, visible, described with session + channel.
        expect(artifact.NewRecord).toHaveBeenCalled();
        expect(artifact.Name).toBe('Q3 Planning Board');
        expect(artifact.TypeID).toBe('type-wb');
        expect(artifact.UserID).toBe('user-1');
        expect(artifact.Visibility).toBe('Always');
        expect(artifact.Description).toContain('session-1');
        expect(artifact.Description).toContain('Whiteboard');
        expect(artifact.Save).toHaveBeenCalled();
        // Version 1 carries the content.
        expect(version.ArtifactID).toBe('artifact-1');
        expect(version.VersionNumber).toBe(1);
        expect(version.Content).toBe('{"shapes":[]}');
        expect(version.UserID).toBe('user-1');
        expect(version.Save).toHaveBeenCalled();
        // Junction against the LATEST session-stamped conversation detail, the way chat links.
        expect(junction.ConversationDetailID).toBe('detail-9');
        expect(junction.ArtifactVersionID).toBe('version-1');
        expect(junction.Direction).toBe('Output');
        expect(junction.Save).toHaveBeenCalled();
        // The session-channel row got its LastActiveAt stamped (saving IS channel activity).
        expect(sessionChannelRow.LastActiveAt).toBeInstanceOf(Date);
        expect(sessionChannelRow.Save).toHaveBeenCalled();
    });

    it('skips the junction silently (still Success) when no conversation detail is stamped with the session', async () => {
        const { provider, junction } = makeArtifactProvider({
            session: makeSessionEntity({ ConversationID: 'conv-1' }),
            typeRows: [WHITEBOARD_TYPE_ROW],
            detailRows: [],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());

        expect(result.Success).toBe(true);
        expect(result.ConversationDetailLinked).toBe(false);
        expect(junction.Save).not.toHaveBeenCalled();
    });

    it('skips the junction (no detail query) when the session has no conversation at all', async () => {
        const { provider, runView, junction } = makeArtifactProvider({
            session: makeSessionEntity({ ConversationID: null }),
            typeRows: [WHITEBOARD_TYPE_ROW],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());

        expect(result.Success).toBe(true);
        expect(result.ConversationDetailLinked).toBe(false);
        expect(junction.Save).not.toHaveBeenCalled();
        const queriedEntities = runView.mock.calls.map((c) => (c[0] as { EntityName: string }).EntityName);
        expect(queriedEntities).not.toContain('MJ: Conversation Details');
    });

    it('still succeeds (linked=false, logged) when the junction save fails — link is best-effort', async () => {
        const failingJunction = makeSessionEntity({
            ID: 'junction-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'fk violation' },
        });
        const { provider } = makeArtifactProvider({
            session: makeSessionEntity({ ConversationID: 'conv-1' }),
            typeRows: [WHITEBOARD_TYPE_ROW],
            detailRows: [{ ID: 'detail-9' }],
            junction: failingJunction,
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());

        expect(result.Success).toBe(true);
        expect(result.ConversationDetailLinked).toBe(false);
    });

    it('rejects oversized content (structured failure, nothing queried or saved)', async () => {
        const { provider, runView, artifact } = makeArtifactProvider({ typeRows: [WHITEBOARD_TYPE_ROW] });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact(
            'session-1', 'Whiteboard', 'Board', 'x'.repeat(2_000_001), makeCtx(),
        );

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/oversized/i);
        expect(runView).not.toHaveBeenCalled();
        expect(artifact.Save).not.toHaveBeenCalled();
    });

    it('returns a structured failure when the artifact header save fails (no version attempted)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const failingArtifact = makeSessionEntity({
            ID: 'artifact-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'db down' },
        });
        const { provider, version } = makeArtifactProvider({
            typeRows: [WHITEBOARD_TYPE_ROW],
            artifact: failingArtifact,
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/artifact save failed/i);
        expect(result.ErrorMessage).toContain('session session-1');
        expect(result.ErrorMessage).toContain('db down');
        expect(errSpy.mock.calls.map((call) => String(call[0]))).toContain(result.ErrorMessage);
        expect(version.Save).not.toHaveBeenCalled();
    });

    it('returns a structured failure and rolls back the orphaned Artifact when the version save fails', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const failingVersion = makeSessionEntity({
            ID: 'version-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'too big' },
        });
        const { provider, artifact, junction } = makeArtifactProvider({
            typeRows: [WHITEBOARD_TYPE_ROW],
            detailRows: [{ ID: 'detail-9' }],
            version: failingVersion,
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());

        expect(result.Success).toBe(false);
        expect(artifact.Delete).toHaveBeenCalledTimes(1);
        expect(result.ArtifactID).toBeUndefined();
        expect(result.ArtifactVersionID).toBeUndefined();
        expect(result.ErrorMessage).toMatch(/artifact version save failed/i);
        expect(result.ErrorMessage).toContain('session session-1');
        expect(result.ErrorMessage).toContain('too big');
        expect(errSpy.mock.calls.map((call) => String(call[0]))).toContain(result.ErrorMessage);
        expect(junction.Save).not.toHaveBeenCalled();
    });

    it('accepts a CLOSED session ("save my board" legitimately lands after the call ends)', async () => {
        const { provider } = makeArtifactProvider({
            session: makeSessionEntity({ Status: 'Closed', ConversationID: null }),
            typeRows: [WHITEBOARD_TYPE_ROW],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());
        expect(result.Success).toBe(true);
    });
});

describe('RealtimeClientSessionResolver.ExecuteRealtimeSessionTool — delegated-artifact history linking', () => {
    /**
     * Provider for the junction-linking path: GetEntityObject routes by entity name (session load /
     * junction rows / the hidden anchor detail), RunView serves the latest session-stamped detail
     * lookup. Collects every created junction + anchor entity for assertion.
     */
    function makeLinkProvider(opts: {
        session?: FakeSession;
        detailRows?: Array<{ ID: string }>;
        detailQueryFails?: boolean;
    }): {
        provider: unknown;
        session: FakeSession;
        junctions: FakeSession[];
        anchors: FakeSession[];
        runView: ReturnType<typeof vi.fn>;
    } {
        const session = opts.session ?? makeSessionEntity();
        const junctions: FakeSession[] = [];
        const anchors: FakeSession[] = [];
        const runView = vi.fn(async () =>
            opts.detailQueryFails
                ? { Success: false, ErrorMessage: 'db down', Results: [] }
                : { Success: true, Results: opts.detailRows ?? [] },
        );
        const provider = {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: AI Agent Sessions') {
                    return session;
                }
                if (name === 'MJ: Conversation Detail Artifacts') {
                    const junction = makeSessionEntity({ ID: `junction-${junctions.length + 1}` });
                    junctions.push(junction);
                    return junction;
                }
                if (name === 'MJ: Conversation Details') {
                    const anchor = makeSessionEntity({ ID: 'anchor-detail-1' });
                    anchors.push(anchor);
                    return anchor;
                }
                return makeSessionEntity();
            }),
            RunView: runView,
        };
        return { provider, session, junctions, anchors, runView };
    }

    const ARTIFACTS = [
        { ArtifactID: 'a-1', ArtifactVersionID: 'av-1', Name: 'Report' },
        { ArtifactID: 'a-2', ArtifactVersionID: 'av-2', Name: 'Chart' },
    ];

    it('junction-links every delegated artifact version to the LATEST session-stamped detail', async () => {
        const { provider, junctions } = makeLinkProvider({ detailRows: [{ ID: 'detail-latest' }] });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true, Artifacts: ARTIFACTS });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(out).toBe('{"ok":true}');
        expect(junctions).toHaveLength(2);
        expect(junctions[0].ConversationDetailID).toBe('detail-latest');
        expect(junctions[0].ArtifactVersionID).toBe('av-1');
        expect(junctions[0].Direction).toBe('Output');
        expect(junctions[0].Save).toHaveBeenCalled();
        expect(junctions[1].ConversationDetailID).toBe('detail-latest');
        expect(junctions[1].ArtifactVersionID).toBe('av-2');
        // The relay still heartbeats afterward.
        expect(heartbeatMock).toHaveBeenCalledWith('session-1', USER, currentProvider);
    });

    it('creates a HIDDEN anchor detail (Role AI, HiddenToUser, session-stamped) when no transcript turn exists yet', async () => {
        const { provider, junctions, anchors } = makeLinkProvider({ detailRows: [] });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true, Artifacts: [ARTIFACTS[0]] });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(anchors).toHaveLength(1);
        const anchor = anchors[0];
        expect(anchor.Role).toBe('AI');
        expect(anchor.HiddenToUser).toBe(true);
        expect(anchor.ConversationID).toBe('conv-1');
        expect(anchor.AgentSessionID).toBe('session-1');
        expect(anchor.UserID).toBe('user-1');
        expect(anchor.Save).toHaveBeenCalled();
        // The junction anchors to the freshly created hidden detail.
        expect(junctions).toHaveLength(1);
        expect(junctions[0].ConversationDetailID).toBe('anchor-detail-1');
        expect(junctions[0].ArtifactVersionID).toBe('av-1');
    });

    it('skips linking entirely (no detail query, no junction) when the session has no conversation', async () => {
        const { provider, junctions, runView } = makeLinkProvider({
            session: makeSessionEntity({ ConversationID: null }),
        });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true, Artifacts: ARTIFACTS });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(out).toBe('{"ok":true}');
        expect(runView).not.toHaveBeenCalled();
        expect(junctions).toHaveLength(0);
    });

    it('skips linking (no detail query) when the relayed result carries no artifacts', async () => {
        const { provider, junctions, runView } = makeLinkProvider({ detailRows: [{ ID: 'detail-1' }] });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(runView).not.toHaveBeenCalled();
        expect(junctions).toHaveLength(0);
    });

    it('tolerates a failed anchor lookup / junction save — the relayed result still returns', async () => {
        const { provider } = makeLinkProvider({ detailQueryFails: true });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true, Artifacts: ARTIFACTS });
        const resolver = makeResolver();

        const out = await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(out).toBe('{"ok":true}');
        expect(heartbeatMock).toHaveBeenCalled();
    });

    it('still enforces ownership before any linking happens', async () => {
        const { provider, junctions } = makeLinkProvider({
            session: makeSessionEntity({ UserID: 'someone-else' }),
            detailRows: [{ ID: 'detail-1' }],
        });
        currentProvider = provider;
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true, Artifacts: ARTIFACTS });
        const resolver = makeResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/do not own/i);
        expect(junctions).toHaveLength(0);
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — prior-transcript hydration', () => {
    const okPrep = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };

    interface ChainRow {
        UserID: string;
        LastSessionID?: string | null;
        ExternalID?: string | null;
    }

    interface DetailQueryRow {
        ID: string;
        Role: string;
        Message: string | null;
        HiddenToUser: boolean;
    }

    /**
     * Provider for the hydration path: GetEntityObject serves prior-session loads from a chain
     * MAP (Load(id) hydrates the entity from the map, false when absent), RunView routes by
     * EntityName — transcript details vs. channel-state rows.
     */
    function makeHydrationProvider(opts: {
        chain: Record<string, ChainRow>;
        detailRows?: DetailQueryRow[];
        detailQueryFails?: boolean;
    }): { provider: unknown; runView: ReturnType<typeof vi.fn> } {
        const runView = vi.fn(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Conversation Details') {
                return opts.detailQueryFails
                    ? { Success: false, ErrorMessage: 'db down', Results: [] }
                    : { Success: true, Results: opts.detailRows ?? [] };
            }
            return { Success: true, Results: [] }; // session-channel restore — none
        });
        const provider = {
            GetEntityObject: vi.fn(async (entityName?: string) => {
                if (entityName === 'MJ: Conversations') {
                    const conv = makeSessionEntity();
                    conv.Load = vi.fn(async (convId: string) => {
                        const row = opts.chain[convId];
                        conv.ExternalID = row?.ExternalID ?? 'scope-res-1';
                        return true;
                    });
                    return conv;
                }
                const entity = makeSessionEntity();
                entity.Load = vi.fn(async (id: string) => {
                    const row = opts.chain[id];
                    if (!row) {
                        return false;
                    }
                    entity.ID = id;
                    entity.ConversationID = id;
                    entity.UserID = row.UserID;
                    entity.LastSessionID = row.LastSessionID ?? null;
                    return true;
                });
                return entity;
            }),
            RunView: runView,
        };
        return { provider, runView };
    }

    function setupHappyStart(): void {
        hasPermissionMock.mockResolvedValue(true);
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-new' }));
        prepareClientSessionMock.mockResolvedValue(okPrep);
    }

    function prepTranscriptArg(): string | undefined {
        return (prepareClientSessionMock.mock.calls[0][0] as { PriorTranscript?: string }).PriorTranscript;
    }

    function turn(role: 'User' | 'AI', message: string, id = 'd-1'): DetailQueryRow {
        return { ID: id, Role: role, Message: message, HiddenToUser: false };
    }

    it('threads the prior leg\'s role-tagged transcript into PrepareClientSession.PriorTranscript', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'user-1' } },
            detailRows: [turn('User', 'hello there'), turn('AI', 'hi! how can I help?')],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(prepTranscriptArg()).toBe('User: hello there\nAssistant: hi! how can I help?');
    });

    it('walks the prior chain through LastSessionID and queries ALL legs\' details at once', async () => {
        setupHappyStart();
        const { provider, runView } = makeHydrationProvider({
            chain: {
                [PRIOR_2]: { UserID: 'user-1', LastSessionID: PRIOR_1 },
                [PRIOR_1]: { UserID: 'user-1' },
            },
            detailRows: [turn('User', 'first leg'), turn('AI', 'second leg')],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_2);

        const detailCall = runView.mock.calls.find(
            (c) => (c[0] as { EntityName: string }).EntityName === 'MJ: Conversation Details',
        );
        expect(detailCall).toBeDefined();
        const filter = (detailCall![0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain(`'${PRIOR_2}'`);
        expect(filter).toContain(`'${PRIOR_1}'`);
        expect(prepTranscriptArg()).toBe('User: first leg\nAssistant: second leg');
    });

    it('NEVER loops on a cyclic prior chain (A→B→A)', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({
            chain: {
                [PRIOR_A]: { UserID: 'user-1', LastSessionID: PRIOR_B },
                [PRIOR_B]: { UserID: 'user-1', LastSessionID: PRIOR_A },
            },
            detailRows: [turn('User', 'looped once')],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_A);

        expect(result.AgentSessionId).toBe('session-new');
        expect(prepTranscriptArg()).toBe('User: looped once');
    });

    it('keeps only the NEWEST 30 turns (oldest dropped)', async () => {
        setupHappyStart();
        const rows = Array.from({ length: 35 }, (_, i) => turn('User', `turn ${i}`, `d-${i}`));
        const { provider } = makeHydrationProvider({ chain: { [PRIOR_1]: { UserID: 'user-1' } }, detailRows: rows });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        const lines = (prepTranscriptArg() ?? '').split('\n');
        expect(lines).toHaveLength(30);
        expect(lines[0]).toBe('User: turn 5');
        expect(lines[29]).toBe('User: turn 34');
    });

    it('caps the transcript at ~8k chars, dropping the OLDEST lines first', async () => {
        setupHappyStart();
        // 10 turns of 1000 chars each — only the newest ~7 fit the 8000-char budget.
        const rows = Array.from({ length: 10 }, (_, i) => turn('User', `${i}`.padEnd(1000, 'x'), `d-${i}`));
        const { provider } = makeHydrationProvider({ chain: { [PRIOR_1]: { UserID: 'user-1' } }, detailRows: rows });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        const transcript = prepTranscriptArg() ?? '';
        expect(transcript.length).toBeLessThanOrEqual(8000);
        const lines = transcript.split('\n');
        expect(lines).toHaveLength(7);
        expect(lines[0].startsWith('User: 3')).toBe(true); // 0–2 dropped, newest 7 kept
        expect(lines[6].startsWith('User: 9')).toBe(true);
    });

    it('skips hidden, error-role, and empty rows', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'user-1' } },
            detailRows: [
                { ID: 'd-1', Role: 'Error', Message: 'boom', HiddenToUser: false },
                { ID: 'd-2', Role: 'AI', Message: 'secret', HiddenToUser: true },
                { ID: 'd-3', Role: 'User', Message: '   ', HiddenToUser: false },
                { ID: 'd-4', Role: 'User', Message: null, HiddenToUser: false },
                { ID: 'd-5', Role: 'User', Message: 'visible', HiddenToUser: false },
            ],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(prepTranscriptArg()).toBe('User: visible');
    });

    it('omits PriorTranscript when no lastSessionId is supplied', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({ chain: {}, detailRows: [turn('User', 'never seen')] });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx());

        expect(prepTranscriptArg()).toBeUndefined();
    });

    it('omits PriorTranscript (no leak) when the prior session belongs to ANOTHER user', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'someone-else' } },
            detailRows: [turn('User', 'their words')],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(prepTranscriptArg()).toBeUndefined();
    });

    it('skips prior legs owned by a different anonymous visitor (same UserID, different AnonymousVisitorID) and allows the matching visitor', async () => {
        setupHappyStart();
        const anonGuest = (visitorId: string): UserInfo =>
            ({
                ID: 'anon-1',
                Email: 'anonymous@magic-link.local',
                IsMagicLinkAnonymous: true,
                // An unscoped multi-use invite: redemptions are told apart by mj_sid (a resource scope would be shared).
                AnonymousVisitorID: visitorId,
            }) as unknown as UserInfo;
        const makeAnonResolver = (visitorId: string): RealtimeClientSessionResolver => {
            const r = new RealtimeClientSessionResolver();
            (r as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => anonGuest(visitorId);
            return r;
        };

        const { provider: provider2 } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'anon-1', ExternalID: 'visitor-1' } },
            detailRows: [turn('User', 'visitor 1 secret')],
        });
        currentProvider = provider2;
        await makeAnonResolver('visitor-2').StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
        expect(prepTranscriptArg()).toBeUndefined();

        prepareClientSessionMock.mockClear();
        setupHappyStart();
        const { provider: provider1 } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'anon-1', ExternalID: 'visitor-1' } },
            detailRows: [turn('User', 'visitor 1 secret')],
        });
        currentProvider = provider1;
        await makeAnonResolver('visitor-1').StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);
        expect(prepTranscriptArg()).toBe('User: visitor 1 secret');
    });

    it('stops the chain walk at the first UNOWNED deeper leg but keeps the owned legs', async () => {
        setupHappyStart();
        const { provider, runView } = makeHydrationProvider({
            chain: {
                [PRIOR_2]: { UserID: 'user-1', LastSessionID: PRIOR_1 },
                [PRIOR_1]: { UserID: 'someone-else' },
            },
            detailRows: [turn('User', 'owned leg only')],
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_2);

        const detailCall = runView.mock.calls.find(
            (c) => (c[0] as { EntityName: string }).EntityName === 'MJ: Conversation Details',
        );
        const filter = (detailCall![0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain(`'${PRIOR_2}'`);
        expect(filter).not.toContain(`'${PRIOR_1}'`);
        expect(prepTranscriptArg()).toBe('User: owned leg only');
    });

    it('tolerates a failed details query (start succeeds, no hydration)', async () => {
        setupHappyStart();
        const { provider } = makeHydrationProvider({
            chain: { [PRIOR_1]: { UserID: 'user-1' } },
            detailQueryFails: true,
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.AgentSessionId).toBe('session-new');
        expect(prepTranscriptArg()).toBeUndefined();
    });

    it('tolerates a thrown hydration failure (start succeeds, no hydration)', async () => {
        setupHappyStart();
        currentProvider = {
            GetEntityObject: vi.fn(async () => {
                throw new Error('provider exploded');
            }),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        };
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx(), undefined, PRIOR_1);

        expect(result.AgentSessionId).toBe('session-new');
        expect(prepTranscriptArg()).toBeUndefined();
    });
});

describe('RealtimeClientSessionResolver.CancelRealtimeSessionTool', () => {
    it('enforces ownership — rejects (no cancel) when the caller does not own the session', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'someone-else' }));
        const resolver = makeResolver();

        await expect(
            resolver.CancelRealtimeSessionTool('session-1', makeCtx(), 'call-1'),
        ).rejects.toThrow(/do not own/i);
        expect(cancelInFlightMock).not.toHaveBeenCalled();
    });

    it('throws before any session load when unauthenticated', async () => {
        const provider = makeProvider(() => makeSessionEntity());
        currentProvider = provider;
        const resolver = new RealtimeClientSessionResolver();
        (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => undefined;

        await expect(resolver.CancelRealtimeSessionTool('session-1', makeCtx())).rejects.toThrow(/not authenticated/i);
        expect((provider as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject).not.toHaveBeenCalled();
        expect(cancelInFlightMock).not.toHaveBeenCalled();
    });

    it('cancels ONE call when callId is supplied and returns the service count in the structured result', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        cancelInFlightMock.mockReturnValue(1);
        const resolver = makeResolver();

        const result = await resolver.CancelRealtimeSessionTool('session-1', makeCtx(), 'call-7');

        expect(result).toEqual({ AbortedCount: 1, Success: true });
        expect(cancelInFlightMock).toHaveBeenCalledWith('session-1', 'call-7');
    });

    it('cancels ALL in-flight delegations when callId is omitted', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        cancelInFlightMock.mockReturnValue(3);
        const resolver = makeResolver();

        const result = await resolver.CancelRealtimeSessionTool('session-1', makeCtx());

        expect(result).toEqual({ AbortedCount: 3, Success: true });
        expect(cancelInFlightMock).toHaveBeenCalledWith('session-1', undefined);
    });

    it('is tolerant — Success with AbortedCount 0 when nothing was in flight (the work may have finished already)', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        cancelInFlightMock.mockReturnValue(0);
        const resolver = makeResolver();

        await expect(resolver.CancelRealtimeSessionTool('session-1', makeCtx(), 'call-gone')).resolves.toEqual({
            AbortedCount: 0,
            Success: true,
        });
    });

    it('accepts a CLOSED session (a cancel can legitimately race teardown)', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Status: 'Closed' }));
        cancelInFlightMock.mockReturnValue(1);
        const resolver = makeResolver();

        await expect(resolver.CancelRealtimeSessionTool('session-1', makeCtx())).resolves.toEqual({
            AbortedCount: 1,
            Success: true,
        });
    });

    it('returns a structured failure (never throws) when the registry abort throws unexpectedly', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        cancelInFlightMock.mockImplementation(() => {
            throw new Error('registry exploded');
        });
        const resolver = makeResolver();

        const result = await resolver.CancelRealtimeSessionTool('session-1', makeCtx(), 'call-1');

        expect(result.Success).toBe(false);
        expect(result.AbortedCount).toBe(0);
        expect(result.ErrorMessage).toContain('registry exploded');
    });
});

describe('RealtimeClientSessionResolver.RelayRealtimeUsage', () => {
    /** Provider routing the session and the co-agent prompt run by entity name. */
    function makeUsageProvider(opts: {
        session?: FakeSession;
        promptRun?: FakeSession;
    }): { provider: unknown; promptRun: FakeSession } {
        const session =
            opts.session ??
            makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }) });
        const promptRun = opts.promptRun ?? makeSessionEntity({ ID: PROMPT_RUN_ID, TokensPrompt: null, TokensCompletion: null, TokensUsed: null });
        const provider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Prompt Runs' ? promptRun : session)),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        return { provider, promptRun };
    }

    it('enforces ownership — rejects when the caller does not own the session', async () => {
        const { provider, promptRun } = makeUsageProvider({ session: makeSessionEntity({ UserID: 'someone-else' }) });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.RelayRealtimeUsage('session-1', 100, 25, makeCtx()),
        ).rejects.toThrow(/do not own/i);
        expect(promptRun.Save).not.toHaveBeenCalled();
    });

    it('ACCUMULATES the relayed deltas onto TokensPrompt/TokensCompletion and recomputes TokensUsed', async () => {
        const { provider, promptRun } = makeUsageProvider({
            promptRun: makeSessionEntity({ ID: 'prompt-run-1', TokensPrompt: 100, TokensCompletion: 40, TokensUsed: 140 }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeUsage('session-1', 30, 5, makeCtx());

        expect(ok).toBe(true);
        expect(promptRun.Load).toHaveBeenCalledWith(PROMPT_RUN_ID);
        expect(promptRun.TokensPrompt).toBe(130);
        expect(promptRun.TokensCompletion).toBe(45);
        expect(promptRun.TokensUsed).toBe(175);
        expect(promptRun.Save).toHaveBeenCalled();
    });

    it('treats null token columns as 0 on first accumulation', async () => {
        const { provider, promptRun } = makeUsageProvider({});
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeUsage('session-1', 120, 45, makeCtx());

        expect(ok).toBe(true);
        expect(promptRun.TokensPrompt).toBe(120);
        expect(promptRun.TokensCompletion).toBe(45);
        expect(promptRun.TokensUsed).toBe(165);
    });

    it('is a successful no-op (no prompt-run load) when both deltas are zero/negative/non-finite', async () => {
        const { provider, promptRun } = makeUsageProvider({});
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.RelayRealtimeUsage('session-1', 0, 0, makeCtx())).resolves.toBe(true);
        await expect(resolver.RelayRealtimeUsage('session-1', -5, -1, makeCtx())).resolves.toBe(true);
        await expect(resolver.RelayRealtimeUsage('session-1', Number.NaN, 0, makeCtx())).resolves.toBe(true);
        expect(promptRun.Load).not.toHaveBeenCalled();
        expect(promptRun.Save).not.toHaveBeenCalled();
    });

    it('clamps a negative delta to 0 while accumulating the positive one', async () => {
        const { provider, promptRun } = makeUsageProvider({
            promptRun: makeSessionEntity({ ID: 'prompt-run-1', TokensPrompt: 10, TokensCompletion: 10, TokensUsed: 20 }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeUsage('session-1', -50, 7, makeCtx());

        expect(ok).toBe(true);
        expect(promptRun.TokensPrompt).toBe(10);
        expect(promptRun.TokensCompletion).toBe(17);
        expect(promptRun.TokensUsed).toBe(27);
    });

    it('returns false (tolerant) when the session config carries no promptRunID', async () => {
        const { provider, promptRun } = makeUsageProvider({
            session: makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1' }) }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.RelayRealtimeUsage('session-1', 10, 5, makeCtx())).resolves.toBe(false);
        expect(promptRun.Save).not.toHaveBeenCalled();
    });

    it('logs a missing co-agent promptRunID once per session, not once per relay', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const missingRunLines = (): string[] =>
            (errSpy?.mock.calls ?? []).map((c) => c.map(String).join(' ')).filter((m) => m.includes('has no co-agent promptRunID'));
        const resolver = makeResolver();

        for (const sessionID of ['session-no-run-a', 'session-no-run-b']) {
            const { provider } = makeUsageProvider({
                session: makeSessionEntity({ ID: sessionID, Config_: JSON.stringify({ targetAgentID: 'target-1' }) }),
            });
            currentProvider = provider;
            for (let i = 0; i < 3; i++) {
                await expect(resolver.RelayRealtimeUsage(sessionID, 10, 5, makeCtx())).resolves.toBe(false);
            }
        }

        const lines = missingRunLines();
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('session-no-run-a');
        expect(lines[1]).toContain('session-no-run-b');
    });

    it('returns false (tolerant, no throw) when the session config is missing/malformed', async () => {
        const { provider } = makeUsageProvider({ session: makeSessionEntity({ Config_: '{broken json' }) });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.RelayRealtimeUsage('session-1', 10, 5, makeCtx())).resolves.toBe(false);
    });

    it('returns false when the co-agent prompt run cannot be loaded', async () => {
        const { provider, promptRun } = makeUsageProvider({
            promptRun: makeSessionEntity({ ID: 'prompt-run-1', Load: vi.fn(async () => false) }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.RelayRealtimeUsage('session-1', 10, 5, makeCtx())).resolves.toBe(false);
        expect(promptRun.Save).not.toHaveBeenCalled();
    });

    it('returns false (logged) when the prompt-run save fails', async () => {
        const { provider } = makeUsageProvider({
            promptRun: makeSessionEntity({
                ID: 'prompt-run-1',
                TokensPrompt: null,
                TokensCompletion: null,
                Save: vi.fn(async () => false),
                LatestResult: { CompleteMessage: 'db down' },
            }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.RelayRealtimeUsage('session-1', 10, 5, makeCtx())).resolves.toBe(false);
    });

    it('accepts a CLOSED session (the final teardown flush lands after CloseAgentSession)', async () => {
        const { provider, promptRun } = makeUsageProvider({
            session: makeSessionEntity({
                Status: 'Closed',
                Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
            }),
        });
        currentProvider = provider;
        const resolver = makeResolver();

        const ok = await resolver.RelayRealtimeUsage('session-1', 9, 3, makeCtx());

        expect(ok).toBe(true);
        expect(promptRun.TokensPrompt).toBe(9);
        expect(promptRun.TokensCompletion).toBe(3);
        expect(promptRun.TokensUsed).toBe(12);
    });

    describe('per-modality details (usageDetailsJson)', () => {
        /** The usage record the run's details hold after the relay. */
        function storedRecord(promptRun: FakeSession): unknown {
            const details = promptRun['ModelSpecificResponseDetails'];
            return typeof details === 'string' ? (JSON.parse(details) as Record<string, unknown>)['RealtimeUsage'] : undefined;
        }

        it('adds the relayed blocks into the usage record on the prompt run', async () => {
            const { provider, promptRun } = makeUsageProvider({});
            currentProvider = provider;
            const details = JSON.stringify({ Input: { TextTokens: 60, AudioTokens: 40 }, Output: { AudioTokens: 100, VideoTokens: 6192, VideoSeconds: 1.5 } });

            const ok = await makeResolver().RelayRealtimeUsage('session-1', 100, 6292, makeCtx(), details);

            expect(ok).toBe(true);
            expect(promptRun.TokensCompletion).toBe(6292);
            expect(storedRecord(promptRun)).toEqual({ Input: { TextTokens: 60, AudioTokens: 40 }, Output: { AudioTokens: 100, VideoTokens: 6192, VideoSeconds: 1.5 } });
        });

        it('stores a relay that carries only avatar video seconds, rather than treating it as a no-op', async () => {
            const { provider, promptRun } = makeUsageProvider({});
            currentProvider = provider;

            const ok = await makeResolver().RelayRealtimeUsage('session-1', 0, 0, makeCtx(), JSON.stringify({ Output: { VideoSeconds: 2.25 } }));

            expect(ok).toBe(true);
            expect(promptRun.Save).toHaveBeenCalled();
            expect(storedRecord(promptRun)).toEqual({ Output: { VideoSeconds: 2.25 } });
        });

        it('is a no-op for details with nothing in them and no tokens', async () => {
            const { provider, promptRun } = makeUsageProvider({});
            currentProvider = provider;

            for (const details of ['{"Output":{"VideoSeconds":0}}', '{broken', '{"Output":{"Bogus":5}}']) {
                await expect(makeResolver().RelayRealtimeUsage('session-1', 0, 0, makeCtx(), details)).resolves.toBe(true);
            }
            expect(promptRun.Load).not.toHaveBeenCalled();
        });

        it('drops details longer than a relay ever needs, and still stores the tokens', async () => {
            const { provider, promptRun } = makeUsageProvider({});
            currentProvider = provider;
            const oversized = JSON.stringify({ Output: { VideoSeconds: 2 }, Padding: 'x'.repeat(5000) });

            const ok = await makeResolver().RelayRealtimeUsage('session-1', 10, 5, makeCtx(), oversized);

            expect(ok).toBe(true);
            expect(promptRun.TokensPrompt).toBe(10);
            expect(storedRecord(promptRun)).toBeUndefined();
        });

        it('keeps only the fields a block defines, with usable values', async () => {
            const { provider, promptRun } = makeUsageProvider({});
            currentProvider = provider;
            const details = JSON.stringify({ Output: { VideoSeconds: -3, AudioTokens: 'lots', VideoTokens: 12, Injected: 1 }, Other: { TextTokens: 1 } });

            await makeResolver().RelayRealtimeUsage('session-1', 1, 1, makeCtx(), details);

            expect(storedRecord(promptRun)).toEqual({ Output: { VideoTokens: 12 } });
        });
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — pairing constraints (MJ: AI Agent Co Agents)', () => {
    const okPrep = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };

    /**
     * Seeds the mocked engine cache with pairing rows for the resolved co-agent ('co-agent-1')
     * — the resolver filters the cached `AgentCoAgents` by `CoAgentID`, relationship Type
     * ('CoAgent'), Status ('Active') and agent-target presence itself, so the rows carry the
     * full new-entity shape (plus stray rows — another co-agent's, a Disabled row, a reserved
     * Peer-type row, and a type-level row — to prove every filter). `failPairingQuery` makes
     * the engine load reject, exercising the degrade-to-universal path.
     */
    function makePairingProvider(
        pairingRows: Array<{ TargetAgentID: string; IsDefault: boolean; Sequence: number }>,
        opts: { failPairingQuery?: boolean } = {},
    ): { provider: unknown } {
        if (opts.failPairingQuery) {
            engineConfigMock.mockRejectedValue(new Error('db down'));
        } else {
            engineCoAgentsMock.mockReturnValue([
                ...pairingRows.map((r, i) => ({ ID: `pair-${i}`, CoAgentID: 'co-agent-1', Type: 'CoAgent' as const, Status: 'Active' as const, ...r })),
                // Another co-agent's pairing — must never constrain THIS co-agent.
                { ID: 'pair-other', CoAgentID: 'co-agent-other', TargetAgentID: 'target-elsewhere', Type: 'CoAgent' as const, Status: 'Active' as const, IsDefault: true, Sequence: 0 },
                // Disabled row for THIS co-agent — must be ignored by resolution.
                { ID: 'pair-disabled', CoAgentID: 'co-agent-1', TargetAgentID: 'target-disabled', Type: 'CoAgent' as const, Status: 'Disabled' as const, IsDefault: false, Sequence: 99 },
                // Reserved relationship type — must be ignored until its feature ships.
                { ID: 'pair-peer', CoAgentID: 'co-agent-1', TargetAgentID: 'target-peer-only', Type: 'Peer' as const, Status: 'Active' as const, IsDefault: false, Sequence: 0 },
                // Type-level row — expresses the type default, never a target restriction.
                { ID: 'pair-type', CoAgentID: 'co-agent-1', TargetAgentID: null, TargetAgentTypeID: 'type-loop', Type: 'CoAgent' as const, Status: 'Active' as const, IsDefault: false, Sequence: 0 },
            ]);
        }
        return { provider: { GetEntityObject: vi.fn(async () => makeSessionEntity()), RunView: vi.fn(async () => ({ Success: true, Results: [] })) } };
    }

    function setupHappyStart(): void {
        hasPermissionMock.mockResolvedValue(true);
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-pair' }));
        prepareClientSessionMock.mockResolvedValue(okPrep);
    }

    it('zero pairing rows (universal) — behaves exactly as today with a runtime target', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([]);
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx());

        expect(result.AgentSessionId).toBe('session-pair');
        expect(hasPermissionMock).toHaveBeenCalledWith('target-1', USER, 'run');
        const createArg = createSessionMock.mock.calls[0][0] as { config: string };
        expect(JSON.parse(createArg.config).targetAgentID).toBe('target-1');
    });

    it('zero pairing rows + NO runtime target — clear error, no session created', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([]);
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession(undefined, makeCtx()),
        ).rejects.toThrow(/targetAgentId is required/i);
        expect(createSessionMock).not.toHaveBeenCalled();
        expect(hasPermissionMock).not.toHaveBeenCalled();
    });

    it('pairing rows RESTRICT: a runtime target inside the list is accepted', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([
            { TargetAgentID: 'target-a', IsDefault: false, Sequence: 0 },
            { TargetAgentID: 'target-b', IsDefault: true, Sequence: 1 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('target-a', makeCtx());

        const createArg = createSessionMock.mock.calls[0][0] as { config: string };
        expect(JSON.parse(createArg.config).targetAgentID).toBe('target-a');
    });

    it('pairing rows RESTRICT: a runtime target OUTSIDE the list is a structured error (no session)', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([
            { TargetAgentID: 'target-a', IsDefault: true, Sequence: 0 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession('target-rogue', makeCtx()),
        ).rejects.toThrow(/not in it/i);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('matches paired targets UUID-case-insensitively and uses the canonical row casing', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([
            { TargetAgentID: 'ABCDEF00-0000-0000-0000-000000000001', IsDefault: false, Sequence: 0 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession('abcdef00-0000-0000-0000-000000000001', makeCtx());

        const createArg = createSessionMock.mock.calls[0][0] as { config: string };
        // Canonical casing from the pairing row, not the caller's.
        expect(JSON.parse(createArg.config).targetAgentID).toBe('ABCDEF00-0000-0000-0000-000000000001');
    });

    it('no runtime target + IsDefault row — the default pairing stands in (and CanRun gates IT)', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([
            { TargetAgentID: 'target-a', IsDefault: false, Sequence: 0 },
            { TargetAgentID: 'target-default', IsDefault: true, Sequence: 1 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession(undefined, makeCtx());

        expect(hasPermissionMock).toHaveBeenCalledWith('target-default', USER, 'run');
        const createArg = createSessionMock.mock.calls[0][0] as { config: string };
        expect(JSON.parse(createArg.config).targetAgentID).toBe('target-default');
    });

    it('no runtime target + NO IsDefault row — clear error asking for an explicit target', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([
            { TargetAgentID: 'target-a', IsDefault: false, Sequence: 0 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(
            resolver.StartRealtimeClientSession(undefined, makeCtx()),
        ).rejects.toThrow(/no pairing is marked IsDefault/i);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('a failed pairing query degrades to universal (logged, CanRun still gates) — never breaks starts', async () => {
        setupHappyStart();
        const { provider } = makePairingProvider([], { failPairingQuery: true });
        currentProvider = provider;
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx());
        expect(result.AgentSessionId).toBe('session-pair');
        expect(hasPermissionMock).toHaveBeenCalledWith('target-1', USER, 'run');
    });

    it('CanRun is enforced on the pairing-resolved target (denial throws, no session)', async () => {
        setupHappyStart();
        hasPermissionMock.mockResolvedValue(false);
        const { provider } = makePairingProvider([
            { TargetAgentID: 'target-default', IsDefault: true, Sequence: 0 },
        ]);
        currentProvider = provider;
        const resolver = makeResolver();

        await expect(resolver.StartRealtimeClientSession(undefined, makeCtx())).rejects.toThrow(/not authorized/i);
        expect(createSessionMock).not.toHaveBeenCalled();
    });
});

describe('RealtimeClientSessionResolver.StartRealtimeClientSession — runtime-override authorization gate', () => {
    const okPrep = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };
    const OVERRIDES = JSON.stringify({ realtime: { narration: { paceMs: 3000 } } });

    /** Sets up a happy start whose provider carries the given Authorizations rows. */
    function setupWithAuthorizations(authorizations: unknown[] | undefined): void {
        hasPermissionMock.mockResolvedValue(true);
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-ovr' }));
        prepareClientSessionMock.mockResolvedValue(okPrep);
        const provider = makeProvider(() => makeSessionEntity()) as { Authorizations?: unknown };
        provider.Authorizations = authorizations;
        currentProvider = provider;
    }

    /** Positional helper: start with configOverridesJson (the 8th arg) and optional model. */
    async function start(opts: { overrides?: string; model?: string } = {}): Promise<unknown> {
        const resolver = makeResolver();
        return resolver.StartRealtimeClientSession(
            'target-1', makeCtx(), undefined, undefined, opts.model, undefined, undefined, opts.overrides,
        );
    }

    it('REJECTS configOverridesJson without the authorization (structured, names the authorization, no session)', async () => {
        setupWithAuthorizations([DENIED_ADVANCED_CONTROLS_AUTH]);

        await expect(start({ overrides: OVERRIDES })).rejects.toThrow(/Advanced Session Controls/);
        expect(createSessionMock).not.toHaveBeenCalled();
        expect(prepareClientSessionMock).not.toHaveBeenCalled();
    });

    it('REJECTS configOverridesJson when the authorization row is absent from metadata (fail closed)', async () => {
        setupWithAuthorizations([]); // un-synced seed
        await expect(start({ overrides: OVERRIDES })).rejects.toThrow(/Advanced Session Controls/);
    });

    it('threads configOverridesJson to the prepare service for an AUTHORIZED caller', async () => {
        setupWithAuthorizations([GRANTED_ADVANCED_CONTROLS_AUTH]);

        await start({ overrides: OVERRIDES });

        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ConfigOverridesJson?: string };
        expect(prepArg.ConfigOverridesJson).toBe(OVERRIDES);
    });

    it('REJECTS malformed configOverridesJson (not a JSON object) even for authorized callers', async () => {
        setupWithAuthorizations([GRANTED_ADVANCED_CONTROLS_AUTH]);
        await expect(start({ overrides: '[1,2,3]' })).rejects.toThrow(/expected a JSON object/i);
        await expect(start({ overrides: '{broken' })).rejects.toThrow(/expected a JSON object/i);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('REJECTS an explicit preferredModelId for an unauthorized caller (deviating model)', async () => {
        setupWithAuthorizations([DENIED_ADVANCED_CONTROLS_AUTH]);
        await expect(start({ model: 'model-77' })).rejects.toThrow(/Advanced Session Controls/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('ALLOWS an explicit preferredModelId equal to the co-agent metadata preference (no deviation), unauthorized', async () => {
        setupWithAuthorizations([DENIED_ADVANCED_CONTROLS_AUTH]);
        // The co-agent's TypeConfiguration prefers model-77 — requesting exactly it is not a deviation.
        agentsMock.mockReturnValue([
            {
                ID: 'co-agent-1',
                Name: 'Realtime Co-Agent',
                TypeConfiguration: JSON.stringify({ realtime: { modelPreference: 'model-77' } }),
            } as never,
        ]);

        await start({ model: 'model-77' });

        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { PreferredModelID?: string };
        expect(prepArg.PreferredModelID).toBe('model-77');
    });

    it('REJECTS a deviating preferredModelId for an AUTHORIZED caller when allowUserModelOverride=false', async () => {
        setupWithAuthorizations([GRANTED_ADVANCED_CONTROLS_AUTH]);
        agentsMock.mockReturnValue([
            {
                ID: 'co-agent-1',
                Name: 'Realtime Co-Agent',
                TypeConfiguration: JSON.stringify({
                    realtime: { modelPreference: 'model-77', allowUserModelOverride: false },
                }),
            } as never,
        ]);

        await expect(start({ model: 'model-other' })).rejects.toThrow(/allowUserModelOverride/);
        expect(createSessionMock).not.toHaveBeenCalled();
    });

    it('ALLOWS a deviating preferredModelId for an AUTHORIZED caller when the policy permits', async () => {
        setupWithAuthorizations([GRANTED_ADVANCED_CONTROLS_AUTH]);
        await start({ model: 'model-77' });
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { PreferredModelID?: string };
        expect(prepArg.PreferredModelID).toBe('model-77');
    });

    it('a plain start (no overrides, no model) never consults the authorization at all', async () => {
        setupWithAuthorizations(undefined); // provider has no Authorizations surface
        const result = (await start()) as { AgentSessionId: string };
        expect(result.AgentSessionId).toBe('session-ovr');
    });

    it('surfaces NarrationPaceMs and EffectiveConfigJson from the prepare result', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-cfg' }));
        prepareClientSessionMock.mockResolvedValue({
            ...okPrep,
            NarrationPaceMs: 4500,
            EffectiveConfig: { realtime: { narration: { paceMs: 4500 } } },
        });
        const resolver = makeResolver();

        const result = await resolver.StartRealtimeClientSession('target-1', makeCtx());

        expect(result.NarrationPaceMs).toBe(4500);
        expect(JSON.parse(result.EffectiveConfigJson as string)).toEqual({ realtime: { narration: { paceMs: 4500 } } });
    });

    it('omits NarrationPaceMs / EffectiveConfigJson when the prepare result carries none (back-compat)', async () => {
        setupWithAuthorizations(undefined);
        const result = (await start()) as { NarrationPaceMs?: number; EffectiveConfigJson?: string };
        expect(result.NarrationPaceMs).toBeUndefined();
        expect(result.EffectiveConfigJson).toBeUndefined();
    });
});

describe('RealtimeClientSessionResolver — app awareness (applicationId / appContext / allowedAgents)', () => {
    it('forwards applicationId + parsed appContext to PrepareClientSession and persists the allowed union', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        const createdSession = makeSessionEntity({ ID: 'session-app', ConversationID: 'conv-1' });
        createSessionMock.mockResolvedValue(createdSession);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: { Provider: 'openai', Model: 'm', EphemeralToken: 'ek', ExpiresAt: '2099-01-01T00:00:00Z', SessionConfig: {} },
            // Effective config carries the union-accumulated allowed agents (from the app's RelevantAgents).
            EffectiveConfig: { realtime: { allowedAgents: [{ agentId: 'skip-1', label: 'Skip' }] } },
        });
        const resolver = makeResolver();
        const appContext = { App: { Name: 'Data Explorer', Description: '' }, ActiveNavItem: { Name: 'Queries' }, OtherNavItems: [], User: { Name: 'A', Roles: [] } };

        await resolver.StartRealtimeClientSession(
            'target-1', makeCtx(),
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            'app-9', JSON.stringify(appContext),
        );

        // App context reached the prepare service.
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ApplicationID?: string; AppContext?: { App?: { Name?: string } } };
        expect(prepArg.ApplicationID).toBe('app-9');
        expect(prepArg.AppContext?.App?.Name).toBe('Data Explorer');

        // The allowed union + applicationID were persisted onto the session config for relayed-call validation.
        const persisted = JSON.parse(createdSession.Config_ as string) as { applicationID?: string; allowedAgents?: Array<{ agentId: string }> };
        expect(persisted.applicationID).toBe('app-9');
        expect(persisted.allowedAgents?.map(a => a.agentId)).toEqual(['skip-1']);
    });

    it('tolerates a malformed appContextJson (no app context, never fails the start)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-bad' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true, ClientConfig: { Provider: 'o', Model: 'm', EphemeralToken: 'ek', ExpiresAt: '2099-01-01T00:00:00Z', SessionConfig: {} },
        });
        const resolver = makeResolver();

        await resolver.StartRealtimeClientSession(
            'target-1', makeCtx(),
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            'app-9', 'not-json',
        );
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ApplicationID?: string; AppContext?: unknown };
        expect(prepArg.ApplicationID).toBe('app-9');
        expect(prepArg.AppContext).toBeUndefined();
    });

    it('passes the persisted allowedAgents from the session config into ExecuteRelayedTool', async () => {
        currentProvider = makeProvider(() =>
            makeSessionEntity({
                Config_: JSON.stringify({ targetAgentID: 'lead-1', allowedAgents: [{ agentId: 'skip-1', label: 'Skip' }] }),
            }),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        // The union is CanRun-gated against the caller before dispatch — grant it here so this test
        // covers the pass-through, not the gate (which has its own describe block).
        hasPermissionMock.mockResolvedValue(true);
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{"agent":"Skip","request":"x"}', makeCtx(), makePubSub(),
        );

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { AllowedAgents?: Array<{ agentId: string }> };
        expect(relayArg.AllowedAgents?.map(a => a.agentId)).toEqual(['skip-1']);
    });

    it('does not pass the directActions stored in the session config into ExecuteRelayedTool', async () => {
        currentProvider = makeProvider(() =>
            makeSessionEntity({
                Config_: JSON.stringify({
                    targetAgentID: 'lead-1',
                    directActions: { enabled: true, actionNames: ['SendEmail'] },
                }),
            }),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'SendEmail', '{"To":"user@test.com"}', makeCtx(), makePubSub(),
        );

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { DirectActions?: { enabled: boolean; actionNames: string[] } };
        // The owner can edit Config, so the service takes direct actions from server-side state instead.
        expect(relayArg.DirectActions).toBeUndefined();
    });
});

describe('RealtimeClientSessionResolver — delegated runs get the browser session and app context', () => {
    const appContext = {
        App: { Name: 'Dashboards', Description: '' },
        ActiveNavItem: { Name: 'Sales Overview' },
        OtherNavItems: [],
        User: { Name: 'A', Roles: [] },
        Capabilities: { Tools: [{ Name: 'AddPanel', Description: 'Adds a panel', InputSchema: {} }] },
    };
    /** Mirrors the resolver's MAX_CLIENT_TOOLS_JSON_CHARS, the cap on a stored app-context snapshot. */
    const APP_CONTEXT_CAP_CHARS = 256_000;

    beforeEach(() => {
        // The resolver logs each relayed tool dispatch to the console; keep test output clean.
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
    });

    /** Starts a session whose browser sent `appContextJson` and returns the created session entity. */
    async function startWithAppContext(appContextJson: string): Promise<FakeSession> {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        const createdSession = makeSessionEntity({ ID: 'session-app' });
        createSessionMock.mockResolvedValue(createdSession);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: { Provider: 'openai', Model: 'm', EphemeralToken: 'ek', ExpiresAt: '2099-01-01T00:00:00Z', SessionConfig: {} },
        });
        await makeResolver().StartRealtimeClientSession(
            'target-1', makeCtx(),
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            'app-9', appContextJson,
        );
        return createdSession;
    }

    /** An app-context snapshot whose JSON is exactly `chars` long, padded through AdditionalContext. */
    function snapshotOfLength(chars: number): typeof appContext & { AdditionalContext: { Padding: string } } {
        const unpadded = { ...appContext, AdditionalContext: { Padding: '' } };
        return { ...appContext, AdditionalContext: { Padding: 'x'.repeat(chars - JSON.stringify(unpadded).length) } };
    }

    it('stores the parsed appContext on the session config in the post-prepare write', async () => {
        const session = await startWithAppContext(JSON.stringify(appContext));

        expect(JSON.parse(session.Config_ as string).appContext).toEqual(appContext);
    });

    it('stores an appContext whose JSON is exactly at the size cap', async () => {
        const atCap = snapshotOfLength(APP_CONTEXT_CAP_CHARS);
        expect(JSON.stringify(atCap)).toHaveLength(APP_CONTEXT_CAP_CHARS);

        const session = await startWithAppContext(JSON.stringify(atCap));

        expect(JSON.parse(session.Config_ as string).appContext).toEqual(atCap);
    });

    it('stores no appContext over the size cap and logs a warning', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const session = await startWithAppContext(JSON.stringify(snapshotOfLength(APP_CONTEXT_CAP_CHARS + 1)));

        const persisted = JSON.parse(session.Config_ as string) as { targetAgentID?: string; appContext?: unknown };
        expect(persisted.targetAgentID).toBe('target-1');
        expect(persisted.appContext).toBeUndefined();
        const warning = errSpy.mock.calls.map((call) => String(call[0])).find((line) => line.includes('app context'));
        expect(warning).toContain('[WARNING]');
        expect(warning).toContain('session-app');
        expect(warning).toContain(String(APP_CONTEXT_CAP_CHARS));
    });

    it('passes the browser session id and the stored appContext into ExecuteRelayedTool', async () => {
        currentProvider = makeProvider(() =>
            makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1', appContext }) }),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });

        await makeResolver().ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{"request":"x"}', makeCtx(), makePubSub(),
        );

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { BrowserSessionID?: string; AppContext?: unknown };
        // The client-tool channel is keyed on the caller's GraphQL session id (x-session-id).
        expect(relayArg.BrowserSessionID).toBe('pubsub-session-1');
        expect(relayArg.AppContext).toEqual(appContext);
    });

    it('passes no AppContext when the session config has none', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1' }) }));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });

        await makeResolver().ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { BrowserSessionID?: string; AppContext?: unknown };
        expect(relayArg.AppContext).toBeUndefined();
        expect(relayArg.BrowserSessionID).toBe('pubsub-session-1');
    });

    it('ignores a stored appContext that is not an object', async () => {
        currentProvider = makeProvider(() =>
            makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 'target-1', appContext: 'not-an-object' }) }),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });

        await makeResolver().ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { AppContext?: unknown };
        expect(relayArg.AppContext).toBeUndefined();
    });

    it('passes no AppContext when the run is elevated to the system user for a scoped-anonymous caller', async () => {
        const systemUser = { ID: 'system-1', Email: 'system@system.org' } as UserInfo;
        const anonymousCaller = {
            ID: 'anon-1',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'scope-res-1',
            MagicLinkScope: { ResourceID: 'scope-res-1' },
        } as UserInfo;
        /** A resolver whose caller is a scoped anonymous magic-link visitor. */
        class AnonymousCallerResolver extends RealtimeClientSessionResolver {
            protected override GetUserFromPayload(): UserInfo | undefined {
                return anonymousCaller;
            }
        }
        getSystemUserMock.mockReturnValue(systemUser);
        currentProvider = makeProvider(() =>
            makeSessionEntity({ UserID: 'anon-1', Config_: JSON.stringify({ targetAgentID: 'target-1', appContext }) }),
        );
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });

        await new AnonymousCallerResolver().ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(systemUser);
        const relayArg = executeRelayedToolMock.mock.calls[0][0] as { BrowserSessionID?: string; AppContext?: unknown };
        expect(relayArg.AppContext).toBeUndefined();
        expect(relayArg.BrowserSessionID).toBe('pubsub-session-1');
    });

    it('keeps appContext and directActions when a paused run rewrites the session config', async () => {
        const directActions = { enabled: true, actionNames: ['SendEmail'] };
        const session = makeSessionEntity({
            Config_: JSON.stringify({ targetAgentID: 'target-1', appContext, directActions }),
        });
        currentProvider = makeProvider(() => session);
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"q":1}', Success: true, PausedRunID: 'paused-1' });

        await makeResolver().ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        const persisted = JSON.parse(session.Config_ as string) as {
            pendingFeedbackRunID?: string;
            appContext?: unknown;
            directActions?: unknown;
        };
        expect(persisted.pendingFeedbackRunID).toBe('paused-1');
        expect(persisted.appContext).toEqual(appContext);
        expect(persisted.directActions).toEqual(directActions);
    });
});

describe('RealtimeClientSessionResolver — scoped-anonymous elevation (issue #3371)', () => {
    /** A scoped anonymous magic-link caller (no widget context) — the elevation-eligible shape. */
    const ANON_USER = {
        ID: 'anon-1',
        Email: 'anonymous@magic-link.local',
        IsMagicLinkAnonymous: true,
        AnonymousVisitorID: 'scope-res-1',
        MagicLinkScope: { ResourceID: 'scope-res-1' },
    };
    const SYSTEM_USER = { ID: 'system-1', Email: 'system@system.org' } as UserInfo;

    /** Resolver whose caller is the scoped anonymous visitor. */
    function makeAnonResolver(): RealtimeClientSessionResolver {
        const resolver = new RealtimeClientSessionResolver();
        (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => ANON_USER;
        return resolver;
    }

    /** The provider's GetEntityObject spy, typed for call-args assertions. */
    function getEntityObjectSpy(): ReturnType<typeof vi.fn> {
        return (currentProvider as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject;
    }

    beforeEach(() => {
        getSystemUserMock.mockReturnValue(SYSTEM_USER);
    });

    it('dispatches the relayed tool as the SYSTEM user while the ownership gate stays on the caller', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'anon-1' }));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeAnonResolver();

        const out = await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        expect(out).toBe('{"ok":true}');
        // The session load (ownership gate) ran as the CALLER…
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agent Sessions', ANON_USER);
        // …the delegated dispatch ran as the SYSTEM user…
        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(SYSTEM_USER);
        // …and the heartbeat (a session write the anon role holds) stayed on the caller.
        expect(heartbeatMock).toHaveBeenCalledWith('session-1', ANON_USER, currentProvider);
    });

    it('attributes the delegated run to the VISITOR even though it executes as the system user', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'anon-1' }));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeAnonResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        // Executes as system (the run entities are outside the anon role)…
        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(SYSTEM_USER);
        // …but the run row and its context-memory scope stay the visitor's.
        expect(executeRelayedToolMock.mock.calls[0][0].AttributionUserID).toBe('anon-1');
        // …and client-tool session/request ownership stays on the pre-elevation principal, NEVER SYSTEM_USER.
        expect(executeRelayedToolMock.mock.calls[0][0].ClientToolOwnerUser).toBe(ANON_USER);
        expect(executeRelayedToolMock.mock.calls[0][0].ClientToolOwnerUser).not.toBe(SYSTEM_USER);
    });

    it('uses userPayload.ElevatedFrom as ClientToolOwnerUser when already elevated', async () => {
        const ORIGINAL_GUEST = {
            ID: 'anon-1',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'scope-origin-1',
            MagicLinkScope: { ResourceID: 'scope-origin-1' },
        } as unknown as UserInfo;
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'anon-1' }));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeAnonResolver();
        const elevatedCtx = {
            userPayload: { sessionId: 'pubsub-session-1', ElevatedFrom: ORIGINAL_GUEST },
            providers: [],
        } as unknown as AppContext;

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', elevatedCtx, makePubSub());

        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(SYSTEM_USER);
        expect(executeRelayedToolMock.mock.calls[0][0].ClientToolOwnerUser).toBe(ORIGINAL_GUEST);
        expect(executeRelayedToolMock.mock.calls[0][0].ClientToolOwnerUser).not.toBe(SYSTEM_USER);
    });

    it('still rejects a non-owned session for a scoped anonymous caller before any elevated work', async () => {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'someone-else' }));
        const resolver = makeAnonResolver();

        await expect(
            resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub()),
        ).rejects.toThrow(/do not own/i);
        expect(executeRelayedToolMock).not.toHaveBeenCalled();
    });

    it('dispatches as the caller unchanged for a normal authenticated user', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(USER);
        expect(getSystemUserMock).not.toHaveBeenCalled();
    });

    it('FAILS CLOSED — dispatches as the anonymous caller when no system user is available', async () => {
        getSystemUserMock.mockReturnValue(undefined);
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'anon-1' }));
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        const resolver = makeAnonResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        expect(executeRelayedToolMock.mock.calls[0][1]).toBe(ANON_USER);
    });

    it('refuses a direct action from a scoped anonymous caller without dispatching it or writing a turn as the system user (#4791)', async () => {
        const detail = makeSessionEntity({ ID: 'detail-1' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) =>
                name === 'MJ: Conversation Details' ? detail : makeSessionEntity({ UserID: 'anon-1' }),
            ),
        };
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"success":true}', Success: true });
        const resolver = makeAnonResolver();

        const out = await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'Some Direct Action', '{}', makeCtx(), makePubSub(),
        );

        // Scope-limited callers get no direct actions, so nothing is dispatched, elevated or not…
        expect(JSON.parse(out)).toMatchObject({ success: false });
        expect(executeRelayedToolMock).not.toHaveBeenCalled();
        // …and no hidden Conversation Detail turn is written, least of all as the system user.
        expect(getEntityObjectSpy()).not.toHaveBeenCalledWith('MJ: Conversation Details', SYSTEM_USER);
        expect(detail.Save).not.toHaveBeenCalled();
    });

    it('writes the direct-action tool turn as the caller unchanged for a normal authenticated user', async () => {
        const detail = makeSessionEntity({ ID: 'detail-2' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Conversation Details' ? detail : makeSessionEntity())),
        };
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"success":true}', Success: true });
        const resolver = makeResolver();

        await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'Some Direct Action', '{}', makeCtx(), makePubSub(),
        );

        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: Conversation Details', USER);
    });

    it('accumulates relayed usage onto the prompt run under the SYSTEM user', async () => {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, TokensPrompt: null, TokensCompletion: null, TokensUsed: null });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Prompt Runs' ? promptRun : session)),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        const resolver = makeAnonResolver();

        const ok = await resolver.RelayRealtimeUsage('session-1', 100, 25, makeCtx());

        expect(ok).toBe(true);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agent Sessions', ANON_USER);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Prompt Runs', SYSTEM_USER);
        expect(promptRun.Save).toHaveBeenCalled();
    });

    it('mirrors the transcript turn onto the prompt run as SYSTEM while the Conversation Detail stays the caller', async () => {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        const detail = makeSessionEntity({ ID: 'detail-1' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: AI Prompt Runs') return promptRun;
                if (name === 'MJ: Conversation Details') return detail;
                return session;
            }),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        const resolver = makeAnonResolver();

        const ok = await resolver.RelayRealtimeTranscript('session-1', 'User', 'hello there', makeCtx());

        expect(ok).toBe(true);
        // The visible chat turn is written as the CALLER (the anon role holds Conversation Details)…
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: Conversation Details', ANON_USER);
        // …the co-agent prompt-run mirror is written as the SYSTEM user.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Prompt Runs', SYSTEM_USER);
        expect(promptRun.Save).toHaveBeenCalled();
    });

    it('records the co-agent tool turn (RelayRealtimeToolTurn) under the SYSTEM user', async () => {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Prompt Runs' ? promptRun : session)),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        const resolver = makeAnonResolver();

        const ok = await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{"url":"x"}');

        expect(ok).toBe(true);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Prompt Runs', SYSTEM_USER);
    });

    it('writes the hidden co-agent tool turn (RelayRealtimeToolTurn) as the CALLER (#4791)', async () => {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        const detail = makeSessionEntity({ ID: 'detail-3' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: AI Prompt Runs') return promptRun;
                if (name === 'MJ: Conversation Details') return detail;
                return session;
            }),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        const resolver = makeAnonResolver();

        const ok = await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{"url":"x"}');

        expect(ok).toBe(true);
        // The co-agent run mirror stays SYSTEM…
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Prompt Runs', SYSTEM_USER);
        // …but the hidden Conversation Detail tool-turn is written as the CALLER, never SYSTEM.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: Conversation Details', ANON_USER);
        expect(getEntityObjectSpy()).not.toHaveBeenCalledWith('MJ: Conversation Details', SYSTEM_USER);
    });

    it("does not write a hidden tool-turn Conversation Detail in a conversation the caller doesn't own, while still mirroring to the prompt run", async () => {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            ConversationID: 'conv-shared',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const conversation = makeSessionEntity({ ID: 'conv-shared', UserID: 'someone-else' });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        const detail = makeSessionEntity({ ID: 'detail-shared-tool' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: AI Prompt Runs') return promptRun;
                if (name === 'MJ: Conversations') return conversation;
                if (name === 'MJ: Conversation Details') return detail;
                return session;
            }),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
        const resolver = makeAnonResolver();

        const ok = await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{"url":"x"}');

        expect(ok).toBe(true);
        expect(promptRun.Save).toHaveBeenCalled();
        expect(detail.Save).not.toHaveBeenCalled();
    });

    it('prepares the session with observability under the SYSTEM user while UserID stays the visitor', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: 'anon-1' }));
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-anon', UserID: 'anon-1' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_abc',
                ExpiresAt: '2026-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });
        const resolver = makeAnonResolver();

        await resolver.StartRealtimeClientSession('target-1', makeCtx());

        // CanRun stays gated on the CALLER — elevation never widens who can start a session.
        expect(hasPermissionMock).toHaveBeenCalledWith('target-1', ANON_USER, 'run');
        const [prepInput, prepUser] = prepareClientSessionMock.mock.calls[0] as [
            { UserID?: string }, unknown,
        ];
        // Observability creation runs as the SYSTEM user…
        expect(prepUser).toBe(SYSTEM_USER);
        // …but run attribution + memory scope stay the visitor's.
        expect(prepInput.UserID).toBe('anon-1');
    });

    /** Starts a session as `resolver`'s caller and returns the input the prepare service received. */
    async function startAndCapturePrepInput(resolver: RealtimeClientSessionResolver, userID: string): Promise<{ ExcludeDirectActions?: boolean }> {
        currentProvider = makeProvider(() => makeSessionEntity({ UserID: userID }));
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-start', UserID: userID }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: { Provider: 'openai', Model: 'gpt-realtime', EphemeralToken: 'ek_abc', ExpiresAt: '2026-01-01T00:00:00Z', SessionConfig: {} },
        });
        await resolver.StartRealtimeClientSession('target-1', makeCtx());
        return prepareClientSessionMock.mock.calls[0][0] as { ExcludeDirectActions?: boolean };
    }

    it('prepares a scope-limited caller\'s session with no direct actions', async () => {
        const prepInput = await startAndCapturePrepInput(makeAnonResolver(), 'anon-1');

        expect(prepInput.ExcludeDirectActions).toBe(true);
    });

    it('prepares a caller that is not scope-limited with direct actions', async () => {
        const prepInput = await startAndCapturePrepInput(makeResolver(), 'user-1');

        expect(prepInput.ExcludeDirectActions).toBe(false);
    });

    it('junction-links delegated artifacts under the SYSTEM user and stamps the hidden anchor with the SESSION owner', async () => {
        const session = makeSessionEntity({ UserID: 'anon-1' });
        const junctions: FakeSession[] = [];
        const anchors: FakeSession[] = [];
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Conversation Detail Artifacts') {
                    const junction = makeSessionEntity({ ID: `junction-${junctions.length + 1}` });
                    junctions.push(junction);
                    return junction;
                }
                if (name === 'MJ: Conversation Details') {
                    const anchor = makeSessionEntity({ ID: 'anchor-detail-1' });
                    anchors.push(anchor);
                    return anchor;
                }
                return session;
            }),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        };
        executeRelayedToolMock.mockResolvedValue({
            ResultJson: '{"ok":true}',
            Success: true,
            Artifacts: [{ ArtifactID: 'a-1', ArtifactVersionID: 'av-1', Name: 'Report' }],
        });
        const resolver = makeAnonResolver();

        await resolver.ExecuteRealtimeSessionTool('session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub());

        // The junction write (an entity the anon role does NOT hold) runs as the SYSTEM user.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: Conversation Detail Artifacts', SYSTEM_USER);
        expect(junctions).toHaveLength(1);
        // The hidden anchor `Conversation Detail` is written as the CALLER (#4791) — like every
        // other `MJ: Conversation Details` write, the System user is refused as not the owner.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: Conversation Details', ANON_USER);
        expect(getEntityObjectSpy()).not.toHaveBeenCalledWith('MJ: Conversation Details', SYSTEM_USER);
        // The hidden anchor is attributed to the SESSION owner, not the elevated principal.
        expect(anchors).toHaveLength(1);
        expect(anchors[0].UserID).toBe('anon-1');
    });

    /** Provider routing the session (ownership) and the co-agent (recording storage resolution). */
    function makeRecordingProvider(): unknown {
        const session = makeSessionEntity({ UserID: 'anon-1', RecordingStartedAt: new Date('2026-01-01T00:00:00Z') });
        const agent = makeSessionEntity({ ID: 'co-agent-1' });
        return {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agents' ? agent : session)),
        };
    }
    const AUDIO_B64 = Buffer.from('abc').toString('base64');

    it('stores the consolidated recording under the SYSTEM user (ownership + consent stay caller-gated)', async () => {
        currentProvider = makeRecordingProvider();
        const resolver = makeAnonResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, true);

        expect(result.Success).toBe(true);
        // Ownership ran as the CALLER; the agent read (an entity the anon role does not hold) as SYSTEM.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agent Sessions', ANON_USER);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agents', SYSTEM_USER);
        // Storage-account resolution, the MJ: Files write, and the shard cleanup all run as SYSTEM.
        expect(resolveStorageMock.mock.calls[0][1]).toBe(SYSTEM_USER);
        expect((storeRecordingMock.mock.calls[0][0] as { ContextUser: unknown }).ContextUser).toBe(SYSTEM_USER);
        expect(deleteSegmentsMock).toHaveBeenCalledWith('session-1', 'storage-acct-1', SYSTEM_USER);
    });

    it('reports the storage layer’s own reason instead of the generic upload failure', async () => {
        // The live defect: Google Drive refused the write with "Service Accounts do not have storage
        // quota...", and the client was told only "Storage upload failed." — no layer named the cause.
        currentProvider = makeRecordingProvider();
        storeRecordingMock.mockResolvedValue({
            FileID: null,
            ErrorMessage: 'Service Accounts do not have storage quota. Leverage shared drives instead.',
        });
        const resolver = makeAnonResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, true);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Service Accounts do not have storage quota');
        // The shards survive a failed consolidation — there is nothing consolidated to replace them.
        expect(deleteSegmentsMock).not.toHaveBeenCalled();
    });

    it('reports a file that uploaded but was not stamped on the session as a failure and keeps the shards', async () => {
        // The store returns the uploaded file id together with the stamp failure (#6010): the session does not
        // point at the file, so the crash-recovery shards are the only copy the janitor can still recover.
        currentProvider = makeRecordingProvider();
        storeRecordingMock.mockResolvedValue({
            FileID: 'file-unstamped',
            ErrorMessage: 'file file-unstamped uploaded and linked, but not stamped on session session-1: proc missing',
        });
        const resolver = makeAnonResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, true);

        expect(result.Success).toBe(false);
        expect(result.FileID).toBe('file-unstamped');
        expect(result.ErrorMessage).toContain('not stamped on session session-1');
        expect(deleteSegmentsMock).not.toHaveBeenCalled();
    });

    it('falls back to the generic message only when no layer supplied a reason', async () => {
        currentProvider = makeRecordingProvider();
        storeRecordingMock.mockResolvedValue({ FileID: null, ErrorMessage: null });
        const resolver = makeAnonResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, true);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('Storage upload failed.');
    });

    it('still refuses a consent-less recording upload BEFORE any elevated work', async () => {
        currentProvider = makeRecordingProvider();
        const resolver = makeAnonResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, false);

        expect(result.Success).toBe(false);
        expect(storeRecordingMock).not.toHaveBeenCalled();
    });

    it('stores a crash-recovery recording segment under the SYSTEM user', async () => {
        currentProvider = makeRecordingProvider();
        const resolver = makeAnonResolver();

        const ok = await resolver.UploadRealtimeRecordingSegment('session-1', 0, AUDIO_B64, 'audio/wav', makeCtx());

        expect(ok).toBe(true);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agent Sessions', ANON_USER);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agents', SYSTEM_USER);
        expect((writeSegmentMock.mock.calls[0][0] as { ContextUser: unknown }).ContextUser).toBe(SYSTEM_USER);
    });

    it('refuses a crash-recovery segment once the session has its consolidated recording (no orphan shard) (#5197)', async () => {
        // A shard upload still on the wire at hang-up can land after UploadRealtimeRecording stored the
        // file and deleted the shards; nothing deletes a shard written after that.
        const session = makeSessionEntity({ UserID: 'anon-1', RecordingFileID: 'file-1' });
        const agent = makeSessionEntity({ ID: 'co-agent-1' });
        currentProvider = { GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agents' ? agent : session)) };
        const resolver = makeAnonResolver();

        const ok = await resolver.UploadRealtimeRecordingSegment('session-1', 3, AUDIO_B64, 'audio/L16;rate=24000', makeCtx());

        expect(ok).toBe(false);
        expect(writeSegmentMock).not.toHaveBeenCalled();
    });

    it('a normal authenticated owner’s recording store runs as the SYSTEM user; ownership stays on the caller (#5195)', async () => {
        currentProvider = makeRecordingProvider();
        // A named caller owning the session (the recording provider stamps UserID 'anon-1', so re-stamp).
        const session = makeSessionEntity({ UserID: 'user-1', RecordingStartedAt: new Date('2026-01-01T00:00:00Z') });
        const agent = makeSessionEntity({ ID: 'co-agent-1' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agents' ? agent : session)),
        };
        const resolver = makeResolver();

        const result = await resolver.UploadRealtimeRecording('session-1', AUDIO_B64, 'audio/wav', makeCtx(), 1000, true);

        expect(result.Success).toBe(true);
        // Ownership is proven as the CALLER; the store (MJ: Files, the file link and the session stamp —
        // entities the stock UI role cannot create/update) runs as SYSTEM.
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agent Sessions', USER);
        expect(getEntityObjectSpy()).toHaveBeenCalledWith('MJ: AI Agents', SYSTEM_USER);
        expect(resolveStorageMock.mock.calls[0][1]).toBe(SYSTEM_USER);
        expect((storeRecordingMock.mock.calls[0][0] as { ContextUser: unknown }).ContextUser).toBe(SYSTEM_USER);
        expect(deleteSegmentsMock).toHaveBeenCalledWith('session-1', 'storage-acct-1', SYSTEM_USER);
    });

    /** Provider routing a hidden-tool-turn RelayRealtimeToolTurn call: session, prompt run, detail. */
    function makeToolTurnProvider(detail: FakeSession): unknown {
        const session = makeSessionEntity({
            UserID: 'anon-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        const promptRun = makeSessionEntity({ ID: PROMPT_RUN_ID, Messages: null });
        return {
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: AI Prompt Runs') return promptRun;
                if (name === 'MJ: Conversation Details') return detail;
                return session;
            }),
            ...sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID),
        };
    }

    it('logs the session id, write user id and "no failure detail recorded" when a hidden tool turn save is refused without a LatestResult (#4791)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const detail = makeSessionEntity({
            ID: 'detail-1',
            Save: vi.fn(async () => false),
            LatestResult: undefined,
            ResultHistory: [],
        });
        currentProvider = makeToolTurnProvider(detail);
        const resolver = makeAnonResolver();

        await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{}');

        const loggedLines = errSpy.mock.calls.map((call) => String(call[0]));
        const failureLine = loggedLines.find((line) => line.includes('persistDirectActionTurn'));
        expect(failureLine).toBeDefined();
        // Exact substrings: 'anon-1' alone is the caller, session.UserID AND detail.UserID at once,
        // so only the labelled form proves the WRITE user is what got logged.
        expect(failureLine).toContain('session session-1');
        expect(failureLine).toContain('write user anon-1');
        expect(failureLine).toContain('no failure detail recorded (LatestResult null; ResultHistory length 0)');
        expect(failureLine).toContain('the write was refused before reaching the provider');
        expect(failureLine).not.toContain('unknown error');
    });

    it('does not claim WHERE the write was refused when a result was registered with an empty message (#4791)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const detail = makeSessionEntity({
            ID: 'detail-1',
            Save: vi.fn(async () => false),
            LatestResult: { Success: false, CompleteMessage: '   ' },
            ResultHistory: [{}],
        });
        currentProvider = makeToolTurnProvider(detail);
        const resolver = makeAnonResolver();

        await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{}');

        const loggedLines = errSpy.mock.calls.map((call) => String(call[0]));
        const failureLine = loggedLines.find((line) => line.includes('persistDirectActionTurn'));
        expect(failureLine).toBeDefined();
        expect(failureLine).toContain('no failure detail recorded (LatestResult empty; ResultHistory length 1)');
        expect(failureLine).not.toContain('refused before reaching the provider');
    });

    it('never logs a PRIOR SUCCESS entry\'s text as the failure reason when the refusal registered nothing (#4791)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const detail = makeSessionEntity({
            ID: 'detail-1',
            Save: vi.fn(async () => false),
            LatestResult: { Success: true, CompleteMessage: 'previous save ok' },
            ResultHistory: [{}, {}],
        });
        currentProvider = makeToolTurnProvider(detail);
        const resolver = makeAnonResolver();

        await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{}');

        const loggedLines = errSpy.mock.calls.map((call) => String(call[0]));
        const failureLine = loggedLines.find((line) => line.includes('persistDirectActionTurn'));
        expect(failureLine).toBeDefined();
        expect(failureLine).toContain(
            'no failure detail recorded (latest result entry is a prior success; ResultHistory length 2)',
        );
        expect(failureLine).not.toContain('previous save ok');
    });

    it('logs the real CompleteMessage when present (#4791)', async () => {
        errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const detail = makeSessionEntity({
            ID: 'detail-1',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'You do not have access to this conversation.' },
        });
        currentProvider = makeToolTurnProvider(detail);
        const resolver = makeAnonResolver();

        await resolver.RelayRealtimeToolTurn('session-1', 'browser_navigate', makeCtx(), '{}');

        const loggedLines = errSpy.mock.calls.map((call) => String(call[0]));
        const failureLine = loggedLines.find((line) => line.includes('persistDirectActionTurn'));
        expect(failureLine).toBeDefined();
        expect(failureLine).toContain('You do not have access to this conversation.');
    });
});

describe('RealtimeClientSessionResolver — colleague authorization (allowedAgents)', () => {
    /** A two-colleague session config: the lead plus a restricted and an open colleague. */
    function makeMultiTargetSession(userID: string): FakeSession {
        return makeSessionEntity({
            UserID: userID,
            Config_: JSON.stringify({
                targetAgentID: 'target-1',
                allowedAgents: [
                    { agentId: 'colleague-open', label: 'Open Colleague' },
                    { agentId: 'colleague-restricted', label: 'Restricted Colleague' },
                ],
            }),
        });
    }

    /** CanRun: everything except `colleague-restricted`. */
    function grantAllExceptRestricted(): void {
        hasPermissionMock.mockImplementation((...args: unknown[]) =>
            Promise.resolve(args[0] !== 'colleague-restricted'),
        );
    }

    /** The `AllowedAgents` union the resolver actually handed to the delegation layer. */
    function dispatchedAgentIDs(): string[] {
        const input = executeRelayedToolMock.mock.calls[0][0] as { AllowedAgents?: { agentId: string }[] };
        return (input.AllowedAgents ?? []).map((a) => a.agentId);
    }

    beforeEach(() => {
        executeRelayedToolMock.mockResolvedValue({ ResultJson: '{"ok":true}', Success: true });
        getSystemUserMock.mockReturnValue({ ID: 'system-1', Email: 'system@system.org' } as UserInfo);
    });

    it('drops colleagues the AUTHENTICATED caller cannot run', async () => {
        currentProvider = makeProvider(() => makeMultiTargetSession('user-1'));
        grantAllExceptRestricted();

        await makeResolver().ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        expect(dispatchedAgentIDs()).toEqual(['colleague-open']);
    });

    it('gates the union against the CALLER, not the elevated system user (issue #3371)', async () => {
        const anonUser = {
            ID: 'anon-1',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'scope-res-1',
            MagicLinkScope: { ResourceID: 'scope-res-1' },
        };
        currentProvider = makeProvider(() => makeMultiTargetSession('anon-1'));
        grantAllExceptRestricted();
        const resolver = new RealtimeClientSessionResolver();
        (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => anonUser;

        await resolver.ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        // Elevation must never widen agent authority: the restricted colleague is still gone…
        expect(dispatchedAgentIDs()).toEqual(['colleague-open']);
        // …and every CanRun verdict was asked about the visitor, never the system user.
        for (const call of hasPermissionMock.mock.calls) {
            expect((call as unknown[])[1]).toBe(anonUser);
        }
    });

    it('excludes every colleague when the caller can run none of them', async () => {
        currentProvider = makeProvider(() => makeMultiTargetSession('user-1'));
        // The caller can run the lead target, and none of the colleagues.
        hasPermissionMock.mockImplementation((...args: unknown[]) => Promise.resolve(args[0] === 'target-1'));

        await makeResolver().ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        expect(dispatchedAgentIDs()).toEqual([]);
    });

    it('passes a single-target session through with only the target permission check', async () => {
        currentProvider = makeProvider(() => makeSessionEntity());
        hasPermissionMock.mockResolvedValue(true);

        await makeResolver().ExecuteRealtimeSessionTool(
            'session-1', 'call-1', 'invoke-target-agent', '{}', makeCtx(), makePubSub(),
        );

        const input = executeRelayedToolMock.mock.calls[0][0] as { AllowedAgents?: unknown };
        expect(input.AllowedAgents).toBeUndefined();
        expect(hasPermissionMock).toHaveBeenCalledTimes(1);
        expect((hasPermissionMock.mock.calls[0] as unknown[])[0]).toBe('target-1');
    });
});

/**
 * The other half of the voice/text context flow.
 *
 * Voice turns were always persisted as `MJ: Conversation Details`, so anything SAID reached a later
 * typed turn. Nothing TYPED reached a voice session: `ConversationMessages` was a hardcoded `[]`
 * with an MVP note. A call started mid-thread therefore opened with no idea what the thread was
 * about — and the symptom is not an error, it is the agent asking the user to repeat something they
 * just wrote.
 */
describe('RealtimeClientSessionResolver — conversation-history hydration', () => {
    /** A `MJ: Conversation Details` row as the history query reads it. */
    interface HistoryRow {
        ID: string;
        Role: string;
        Message: string | null;
        HiddenToUser: boolean;
        AgentSessionID: string | null;
    }

    function row(
        role: 'User' | 'AI' | 'Error',
        message: string | null,
        over: Partial<HistoryRow> = {},
    ): HistoryRow {
        return { ID: `h-${message ?? 'x'}`, Role: role, Message: message, HiddenToUser: false, AgentSessionID: null, ...over };
    }

    /** A `MJ: Conversation Branches` row as the branch-path read selects it. */
    interface BranchRow {
        ID: string;
        ConversationID: string;
        ParentBranchID: string | null;
        ForkFromSequence: number | null;
        Name: string | null;
    }

    /**
     * Provider that answers BOTH Conversation Details queries separately: the prior-leg transcript
     * (filtered by `AgentSessionID IN (…)`) and the conversation history (the session's path filter).
     * Routing on the filter is what keeps the two from being confused for one another. It also
     * serves the conversation's branch rows, which the start reads to check the named fork and
     * to build its path.
     */
    function makeProvider(opts: {
        chain?: Record<string, { UserID: string; LastSessionID?: string | null }>;
        legRows?: Array<{ ID: string; Role: string; Message: string | null; HiddenToUser: boolean }>;
        historyRows?: HistoryRow[];
        historyFails?: boolean;
        branchRows?: BranchRow[];
        branchesFail?: boolean;
    }): { provider: unknown; runView: ReturnType<typeof vi.fn> } {
        const runView = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Conversation Branches') {
                return opts.branchesFail
                    ? { Success: false, ErrorMessage: 'db down', Results: [] }
                    : { Success: true, Results: opts.branchRows ?? [] };
            }
            if (params.EntityName === 'MJ: Conversation Details') {
                if (params.ExtraFilter?.startsWith('AgentSessionID IN')) {
                    return { Success: true, Results: opts.legRows ?? [] };
                }
                return opts.historyFails
                    ? { Success: false, ErrorMessage: 'db down', Results: [] }
                    : { Success: true, Results: opts.historyRows ?? [] };
            }
            return { Success: true, Results: [] };
        });
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return makeSessionEntity();
                }
                const entity = makeSessionEntity();
                entity.Load = vi.fn(async (id: string) => {
                    const r = opts.chain?.[id];
                    if (!r) return false;
                    entity.ID = id;
                    entity.UserID = r.UserID;
                    entity.LastSessionID = r.LastSessionID ?? null;
                    return true;
                });
                return entity;
            }),
            RunView: runView,
        };
        return { provider, runView };
    }

    /** The history read: the Conversation Details query that is not the prior-leg lookup. */
    function historyCall(runView: ReturnType<typeof vi.fn>): { ExtraFilter: string; OrderBy: string } | undefined {
        const call = runView.mock.calls.find((c) => {
            const params = c[0] as { EntityName: string; ExtraFilter?: string };
            return params.EntityName === 'MJ: Conversation Details' && !params.ExtraFilter?.startsWith('AgentSessionID IN');
        });
        return call?.[0] as { ExtraFilter: string; OrderBy: string } | undefined;
    }

    function historyArg(): Array<{ role: string; content: unknown }> {
        return (prepareClientSessionMock.mock.calls[0][0] as { ConversationMessages: Array<{ role: string; content: unknown }> })
            .ConversationMessages;
    }

    /** A successful prepare, so the start reaches the point where the history is threaded. */
    const prepOk = {
        Success: true,
        ClientConfig: {
            Provider: 'openai',
            Model: 'gpt-realtime',
            EphemeralToken: 'ek_abc',
            ExpiresAt: '2026-01-01T00:00:00Z',
            SessionConfig: {},
        },
    };

    beforeEach(() => {
        hasPermissionMock.mockResolvedValue(true);
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-new' }));
        prepareClientSessionMock.mockResolvedValue(prepOk);
    });

    it('hydrates the typed conversation as role-mapped chat messages', async () => {
        const { provider } = makeProvider({
            historyRows: [row('User', 'what does my pipeline look like'), row('AI', 'eleven open deals')],
        });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        expect(historyArg()).toEqual([
            { role: 'user', content: 'what does my pipeline look like' },
            { role: 'assistant', content: 'eleven open deals' },
        ]);
    });

    /** Starts a session on `conversationId`, optionally on a fork (the mutation's last argument). */
    function start(conversationId: string, forkId?: string): Promise<{ AgentSessionId: string }> {
        return makeResolver().StartRealtimeClientSession(
            'target-1', makeCtx(), conversationId,
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            undefined, undefined, forkId,
        );
    }

    it('reads Main when the start names no fork, with the apostrophe doubled once', async () => {
        const { provider, runView } = makeProvider({ historyRows: [row('User', 'hi')] });
        currentProvider = provider;

        await start("conv-o'brien");

        expect(historyCall(runView)).toMatchObject({ ExtraFilter: "[ConversationID]='conv-o''brien' AND [BranchID] IS NULL AND [ReplacedAt] IS NULL", OrderBy: 'Sequence ASC' });
        expect(runView.mock.calls.some((c) => (c[0] as { EntityName: string }).EntityName === 'MJ: Conversation Branches')).toBe(false);
        expect(historyArg()).toEqual([{ role: 'user', content: 'hi' }]);
    });

    it('reads the path of the fork the start names, and stores the fork on the session', async () => {
        const { provider, runView } = makeProvider({
            historyRows: [row('User', 'in the fork')],
            branchRows: [{ ID: 'b1', ConversationID: 'conv-1', ParentBranchID: null, ForkFromSequence: 4, Name: null }],
        });
        currentProvider = provider;

        await start('conv-1', 'B1');

        expect(historyCall(runView)).toMatchObject({
            ExtraFilter: "[ConversationID]='conv-1' AND ([BranchID]='b1' OR ([BranchID] IS NULL AND [Sequence] <= 4)) AND [ReplacedAt] IS NULL",
            OrderBy: 'Sequence ASC',
        });
        const config = JSON.parse((createSessionMock.mock.calls.at(-1)![0] as { config: string }).config) as { conversationBranchID?: string };
        expect(config.conversationBranchID).toBe('b1');
    });

    it.each([
        ['the fork is not a fork of the conversation', { branchRows: [] }],
        ['the fork rows cannot be read', { branchesFail: true }],
    ])('refuses the start when %s', async (_label, opts) => {
        const { provider } = makeProvider({ historyRows: [row('User', 'never read')], ...opts });
        currentProvider = provider;
        const sessionsBefore = createSessionMock.mock.calls.length;

        await expect(start('conv-1', 'b1')).rejects.toThrow(/fork b1/);
        expect(createSessionMock.mock.calls.length).toBe(sessionsBefore);
    });

    it('refuses a fork without a conversation', async () => {
        const { provider } = makeProvider({});
        currentProvider = provider;

        await expect(makeResolver().StartRealtimeClientSession(
            'target-1', makeCtx(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'b1',
        )).rejects.toThrow(/needs a conversation/);
    });

    it('skips hidden rows, error rows, and empty messages', async () => {
        const { provider } = makeProvider({
            historyRows: [
                row('User', 'kept'),
                row('User', 'system anchor', { HiddenToUser: true }),
                row('Error', 'the agent blew up'),
                row('AI', '   '),
                row('AI', null),
            ],
        });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        expect(historyArg()).toEqual([{ role: 'user', content: 'kept' }]);
    });

    it('KEEPS turns from an earlier voice call that is not being resumed', async () => {
        // A call the user had last week is part of this conversation. The model should know it —
        // only the legs framed as the resumed transcript are removed, and there are none here.
        const { provider } = makeProvider({
            historyRows: [row('User', 'said last week', { AgentSessionID: 'sess-old' }), row('User', 'typed today')],
        });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        expect(historyArg().map((m) => m.content)).toEqual(['said last week', 'typed today']);
    });

    it('DROPS turns the resumed transcript already framed, so the prompt carries one account of them', async () => {
        // The whole reason the leg ids travel with the prior transcript. A voice turn is an ordinary
        // Conversation Detail, so without this the resumed leg arrives twice in one prompt.
        const prior1 = '00000000-0000-0000-0000-000000000501';
        const { provider } = makeProvider({
            chain: { [prior1]: { UserID: 'user-1' } },
            legRows: [{ ID: 'l-1', Role: 'User', Message: 'said on the last call', HiddenToUser: false }],
            historyRows: [
                row('User', 'said on the last call', { AgentSessionID: prior1 }),
                row('User', 'typed afterwards'),
            ],
        });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1', prior1);

        expect(historyArg().map((m) => m.content)).toEqual(['typed afterwards']);
        const prior = (prepareClientSessionMock.mock.calls[0][0] as { PriorTranscript?: string }).PriorTranscript;
        expect(prior).toBe('User: said on the last call');
    });

    it('matches covered session ids case-insensitively', async () => {
        // SQL Server returns uppercase ids and PostgreSQL lowercase; a case-sensitive compare would
        // double-inject the resumed leg on one of the two.
        const prior1Lower = '00000000-0000-0000-0000-000000000501';
        const prior1Upper = prior1Lower.toUpperCase();
        const { provider } = makeProvider({
            chain: { [prior1Upper]: { UserID: 'user-1' } },
            legRows: [{ ID: 'l-1', Role: 'User', Message: 'said on the last call', HiddenToUser: false }],
            historyRows: [row('User', 'said on the last call', { AgentSessionID: prior1Lower })],
        });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1', prior1Upper);

        expect(historyArg()).toEqual([]);
    });

    it('keeps only the NEWEST turns when the conversation is long', async () => {
        const many = Array.from({ length: 45 }, (_, i) => row('User', `turn ${i}`, { ID: `h-${i}` }));
        const { provider } = makeProvider({ historyRows: many });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        const history = historyArg();
        expect(history).toHaveLength(30);
        expect(history[0].content).toBe('turn 15');
        expect(history[29].content).toBe('turn 44');
    });

    it('drops the OLDEST turns first when the character budget is exceeded', async () => {
        // 5 turns x 3000 chars = 15000, over the 8000 budget: the freshest context is what survives.
        const big = Array.from({ length: 5 }, (_, i) => row('User', `${i}`.repeat(3000), { ID: `h-${i}` }));
        const { provider } = makeProvider({ historyRows: big });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        const history = historyArg();
        expect(history).toHaveLength(2);
        expect(String(history[1].content).startsWith('4')).toBe(true);
    });

    it('starts the session COLD rather than failing when the history read fails', async () => {
        const { provider } = makeProvider({ historyFails: true });
        currentProvider = provider;

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-1');

        expect(result.AgentSessionId).toBe('session-new');
        expect(historyArg()).toEqual([]);
    });

    it('passes an empty history, and runs no query, when the session has no conversation', async () => {
        const { provider, runView } = makeProvider({ historyRows: [row('User', 'should never be read')] });
        currentProvider = provider;

        await makeResolver().StartRealtimeClientSession('target-1', makeCtx());

        expect(historyArg()).toEqual([]);
        expect(historyCall(runView)).toBeUndefined();
        expect(runView.mock.calls.some((c) => (c[0] as { EntityName: string }).EntityName === 'MJ: Conversations')).toBe(false);
    });
});


describe('RealtimeClientSessionResolver — channel scoping at mint (Realtime Channels v2)', () => {
    const okConfig = { Provider: 'openai', Model: 'm', EphemeralToken: 'ek', ExpiresAt: '2099-01-01T00:00:00Z', SessionConfig: {} };
    const CANDIDATE = {
        Key: 'Whiteboard',
        DefaultAvailability: 'all-sessions',
        DisplayPolicy: 'open-on-start',
        MaxExposure: 'pixels',
        ToolNamePrefix: 'Whiteboard_',
        Tools: [{ Name: 'Whiteboard_AddNote', Description: 'Add a note', ParametersSchema: { type: 'object' } }],
    };
    const POLICY = {
        Version: 1,
        Channels: [{ Key: 'Whiteboard', DisplayPolicy: 'open-on-start', MaxExposure: 'pixels', Source: 'default' }],
        ExcludedChannels: [{ Key: 'RemoteBrowser', Reason: 'excluded-by-config' }],
    };

    function setupStart(prepOverrides: Record<string, unknown> = {}): { created: FakeSession } {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        const created = makeSessionEntity({ ID: 'session-ch' });
        createSessionMock.mockResolvedValue(created);
        prepareClientSessionMock.mockResolvedValue({ Success: true, ClientConfig: okConfig, ...prepOverrides });
        pruneSessionChannelsMock.mockClear();
        return { created };
    }

    async function start(channelCandidatesJson?: string) {
        const resolver = makeResolver();
        return resolver.StartRealtimeClientSession(
            'target-1', makeCtx(),
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            undefined, undefined, channelCandidatesJson,
        );
    }

    it('threads valid candidates to PrepareClientSession and returns the resolved policy as ClientPolicyJson', async () => {
        setupStart({ ClientPolicy: POLICY });
        const result = await start(JSON.stringify([CANDIDATE]));
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ChannelCandidates?: Array<{ Key: string }> };
        expect(prepArg.ChannelCandidates?.map((c) => c.Key)).toEqual(['Whiteboard']);
        expect(JSON.parse(result.ClientPolicyJson ?? 'null')).toEqual(POLICY);
    });

    it('returns the avatar status as AvatarStatusJson, and none when the prepare reported none', async () => {
        setupStart({ AvatarStatus: { Requested: true, Granted: false, Reason: 'endpoint' } });
        const result = await start(undefined);
        expect(JSON.parse(result.AvatarStatusJson ?? 'null')).toEqual({ Requested: true, Granted: false, Reason: 'endpoint' });

        setupStart();
        const none = await start(undefined);
        expect(none.AvatarStatusJson).toBeUndefined();
    });

    it("threads an app's showsAgentVideo: false to PrepareClientSession, and nothing when the app did not say", async () => {
        const startWith = (showsAgentVideo?: boolean | null) =>
            makeResolver().StartRealtimeClientSession(
                'target-1', makeCtx(),
                undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
                undefined, undefined, undefined, showsAgentVideo as boolean | undefined,
            );
        setupStart({ AvatarStatus: { Requested: true, Granted: false, Reason: 'host' } });
        const result = await startWith(false);
        expect((prepareClientSessionMock.mock.calls[0][0] as { ShowsAgentVideo?: boolean }).ShowsAgentVideo).toBe(false);
        expect(JSON.parse(result.AvatarStatusJson ?? 'null')).toEqual({ Requested: true, Granted: false, Reason: 'host' });

        for (const unstated of [undefined, null]) {
            prepareClientSessionMock.mockClear();
            setupStart();
            await startWith(unstated);
            expect((prepareClientSessionMock.mock.calls[0][0] as { ShowsAgentVideo?: boolean }).ShowsAgentVideo).toBeUndefined();
        }
    });

    it('sends no candidates and returns no policy when the caller reported none (a client that predates scoping)', async () => {
        setupStart();
        const result = await start(undefined);
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ChannelCandidates?: unknown };
        expect(prepArg.ChannelCandidates).toBeUndefined();
        expect(result.ClientPolicyJson).toBeUndefined();
    });

    it('persists the in-scope channel keys on the session config, preserving what was stamped at start', async () => {
        const { created } = setupStart({ ClientPolicy: POLICY });
        await start(JSON.stringify([CANDIDATE]));
        const persisted = JSON.parse(created.Config_ as string) as { channels?: string[]; targetAgentID: string };
        expect(persisted.channels).toEqual(['Whiteboard']);
        expect(persisted.targetAgentID).toBe('target-1');
    });

    it('carries the config stamped at session start (the media-kit override) through the run-id rewrite', async () => {
        const { created } = setupStart({ CoAgentRunID: 'run-1' });
        const resolver = makeResolver();
        // The create call receives the initial config; emulate the stored value the rewrite reads back.
        createSessionMock.mockImplementation(async (arg: { config: string }) => {
            created.Config_ = arg.config;
            return created;
        });
        await resolver.StartRealtimeClientSession(
            'target-1', makeCtx(),
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            '11111111-1111-4111-8111-111111111111',
        );
        const persisted = JSON.parse(created.Config_ as string) as { mediaCollectionID?: string; coAgentRunID?: string };
        expect(persisted.mediaCollectionID).toBe('11111111-1111-4111-8111-111111111111');
        expect(persisted.coAgentRunID).toBe('run-1');
    });

    it('prunes the server plugins of channels the scope excluded', async () => {
        setupStart({ ClientPolicy: POLICY });
        await start(JSON.stringify([CANDIDATE]));
        expect(pruneSessionChannelsMock).toHaveBeenCalledWith('session-ch', ['RemoteBrowser']);
    });

    it('does not touch server plugins when nothing was excluded', async () => {
        setupStart({ ClientPolicy: { Version: 1, Channels: POLICY.Channels } });
        await start(JSON.stringify([CANDIDATE]));
        expect(pruneSessionChannelsMock).not.toHaveBeenCalled();
    });

    it('tolerantly drops malformed, oversized and flooded candidate payloads (the session still starts)', async () => {
        for (const payload of ['{not json', JSON.stringify({ not: 'an array' }), JSON.stringify(Array.from({ length: 33 }, (_, i) => ({ ...CANDIDATE, Key: `C${i}` }))), 'x'.repeat(300_000)]) {
            setupStart();
            await start(payload);
            const prepArg = prepareClientSessionMock.mock.calls.at(-1)?.[0] as { ChannelCandidates?: unknown };
            expect(prepArg.ChannelCandidates).toBeUndefined();
            prepareClientSessionMock.mockClear();
        }
    });

    it('skips an invalid candidate but keeps the valid ones', async () => {
        setupStart();
        await start(JSON.stringify([CANDIDATE, { Key: 'Broken', DefaultAvailability: 'sometimes' }]));
        const prepArg = prepareClientSessionMock.mock.calls[0][0] as { ChannelCandidates?: Array<{ Key: string }> };
        expect(prepArg.ChannelCandidates?.map((c) => c.Key)).toEqual(['Whiteboard']);
    });
});

describe('RealtimeClientSessionResolver — save endpoints honor the session\'s resolved channel scope', () => {
    const CHANNEL_ROW = { ID: 'channel-wb', IsActive: true };

    function provider(session: FakeSession) {
        engineChannelsMock.mockReturnValue([{ Name: 'Whiteboard', ...CHANNEL_ROW }]);
        const newRow = makeSessionEntity({ ID: 'sc-new' });
        return {
            newRow,
            provider: {
                GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agent Session Channels' ? newRow : session)),
                RunView: vi.fn(async () => ({ Success: true, Results: [] })),
            },
        };
    }

    it('refuses to save state for a channel the session\'s scope excluded', async () => {
        const session = makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 't', channels: ['Media'] }) });
        const p = provider(session);
        currentProvider = p.provider;
        const ok = await makeResolver().SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(false);
        expect(p.newRow.Save).not.toHaveBeenCalled();
    });

    it('saves state for an in-scope channel (case-insensitively)', async () => {
        const session = makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 't', channels: ['whiteboard'] }) });
        const p = provider(session);
        currentProvider = p.provider;
        const ok = await makeResolver().SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(true);
    });

    it('an unscoped session (no persisted channels) allows any channel, as before', async () => {
        const session = makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 't' }) });
        const p = provider(session);
        currentProvider = p.provider;
        const ok = await makeResolver().SaveSessionChannelState('session-1', 'Whiteboard', '{}', makeCtx());
        expect(ok).toBe(true);
    });

    it('refuses to save an artifact for an out-of-scope channel with a structured failure', async () => {
        const session = makeSessionEntity({ Config_: JSON.stringify({ targetAgentID: 't', channels: ['Media'] }) });
        const p = provider(session);
        currentProvider = p.provider;
        const result = await makeResolver().SaveSessionChannelArtifact('session-1', 'Whiteboard', 'Board', '{}', makeCtx());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('not in session');
    });
});

/** A persisted mint snapshot with no known connection length, naming the target the session was minted for. */
const MINT_SNAPSHOT_FOR_TARGET_1 = {
    coAgentID: 'co-agent-1',
    targetAgentID: 'target-1',
    modelID: 'm-1',
    driverClass: 'OpenAIRealtime',
    credentialScope: 'Any',
    sessionParams: { Model: 'gpt-realtime', SystemPrompt: 'prompt' },
};

describe('RealtimeClientSessionResolver.RefreshRealtimeClientSessionToken', () => {
    it('enforces session ownership and active status before refreshing', async () => {
        const closedSession = makeSessionEntity({ ID: 'session-closed-1', Status: 'Closed' });
        currentProvider = makeProvider(() => closedSession);

        await expect(
            makeResolver().RefreshRealtimeClientSessionToken('session-closed-1', makeCtx()),
        ).rejects.toThrow(/closed/i);

        expect(refreshClientSessionCredentialMock).not.toHaveBeenCalled();
    });

    it('closes the session with TimeLimit and refuses refresh when maxSessionDeadlineIso has elapsed', async () => {
        const pastIso = new Date(Date.now() - 5_000).toISOString();
        const session = makeSessionEntity({
            ID: '11111111-0000-4000-8000-000000000001',
            AgentID: 'co-agent-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', maxSessionDeadlineIso: pastIso }),
        });
        currentProvider = makeProvider(() => session);

        const result = await makeResolver().RefreshRealtimeClientSessionToken(session.ID as string, makeCtx());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('time limit');
        expect(closeSessionMock).toHaveBeenCalledWith(session.ID, USER, currentProvider, 'TimeLimit');
        expect(refreshClientSessionCredentialMock).not.toHaveBeenCalled();
    });

    it('re-checks CanRun on the minted target, forwards persisted mint snapshot, passes remaining seconds, and heartbeats on success', async () => {
        const futureIso = new Date(Date.now() + 900_000).toISOString();
        const sessionId = '22222222-0000-4000-8000-000000000002';
        const mintSnapshot = {
            coAgentID: 'co-agent-1',
            targetAgentID: 'target-1',
            modelID: 'm-1',
            driverClass: 'OpenAIRealtime',
            credentialScope: 'Any' as const,
            sessionParams: { Model: 'gpt-realtime', SystemPrompt: 'prompt' },
        };
        const session = makeSessionEntity({
            ID: sessionId,
            AgentID: 'co-agent-1',
            Config_: JSON.stringify({
                targetAgentID: 'target-1',
                coAgentRunID: CO_RUN_ID,
                maxSessionDeadlineIso: futureIso,
                realtimeMintSnapshot: mintSnapshot,
            }),
        });
        currentProvider = makeProvider(() => session, sessionRunLookups([CO_RUN_ID], PROMPT_RUN_ID));
        refreshClientSessionCredentialMock.mockResolvedValue({
            Success: true,
            Kind: 'token',
            EphemeralToken: 'ek_fresh_123',
            ExpiresAt: '2026-12-01T00:00:00Z',
            SessionConfigJson: '{"voice":"alloy"}',
        });

        const result = await makeResolver().RefreshRealtimeClientSessionToken(sessionId, makeCtx());

        expect(hasPermissionMock).toHaveBeenCalledWith('target-1', USER, 'run');
        expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(1);
        const [refreshInput] = refreshClientSessionCredentialMock.mock.calls[0] as [
            {
                AgentSessionID: string;
                CoAgentID: string;
                PersistedMintSnapshot?: unknown;
                RemainingSessionSeconds?: number;
            },
        ];
        expect(refreshInput.AgentSessionID).toBe(sessionId);
        expect(refreshInput.CoAgentID).toBe('co-agent-1');
        expect(refreshInput.PersistedMintSnapshot).toEqual(mintSnapshot);
        expect(refreshInput.RemainingSessionSeconds).toBeGreaterThan(800);
        expect(heartbeatMock).toHaveBeenCalledWith(sessionId, USER, currentProvider);
        expect(result).toEqual({
            Success: true,
            Kind: 'token',
            EphemeralToken: 'ek_fresh_123',
            ExpiresAt: '2026-12-01T00:00:00Z',
            SessionConfigJson: '{"voice":"alloy"}',
        });
    });

    describe('authorizes against the target the session was minted for, not the owner-editable Config.targetAgentID', () => {
        const MINTED_TARGET = 'aaaaaaaa-0000-4000-8000-00000000000a';
        const OWNER_PICKED_TARGET = 'bbbbbbbb-0000-4000-8000-00000000000b';

        // The owner lost CanRun on the minted target...
        beforeEach(() => {
            hasPermissionMock.mockImplementation(async (...args: unknown[]) => args[0] !== MINTED_TARGET);
        });

        /** ...and rewrote Config.targetAgentID to an agent they can still run. */
        function tamperedSession(sessionId: string, persistedSnapshot?: object) {
            return makeSessionEntity({
                ID: sessionId,
                AgentID: 'co-agent-1',
                Config_: JSON.stringify({
                    targetAgentID: OWNER_PICKED_TARGET,
                    ...(persistedSnapshot ? { realtimeMintSnapshot: persistedSnapshot } : {}),
                }),
            });
        }

        it('refuses the refresh when the caller can no longer run the target in the persisted mint snapshot', async () => {
            const sessionId = '22222222-0000-4000-8000-0000000000a1';
            currentProvider = makeProvider(() => tamperedSession(sessionId, { ...MINT_SNAPSHOT_FOR_TARGET_1, targetAgentID: MINTED_TARGET }));

            await expect(makeResolver().RefreshRealtimeClientSessionToken(sessionId, makeCtx())).rejects.toThrow(/Not authorized/);

            expect(hasPermissionMock).toHaveBeenCalledWith(MINTED_TARGET, USER, 'run');
            expect(hasPermissionMock).not.toHaveBeenCalledWith(OWNER_PICKED_TARGET, expect.anything(), expect.anything());
            expect(refreshClientSessionCredentialMock).not.toHaveBeenCalled();
        });

        it('reads the target from this instance\'s mint snapshot first', async () => {
            const sessionId = '22222222-0000-4000-8000-0000000000a2';
            currentProvider = makeProvider(() => tamperedSession(sessionId));
            RealtimeMintSnapshotRegistry.Instance.Set(sessionId, {
                ...MINT_SNAPSHOT_FOR_TARGET_1,
                credentialScope: 'Any',
                targetAgentID: MINTED_TARGET,
            });
            try {
                await expect(makeResolver().RefreshRealtimeClientSessionToken(sessionId, makeCtx())).rejects.toThrow(/Not authorized/);
            } finally {
                RealtimeMintSnapshotRegistry.Instance.Delete(sessionId);
            }

            expect(hasPermissionMock).toHaveBeenCalledWith(MINTED_TARGET, USER, 'run');
            expect(refreshClientSessionCredentialMock).not.toHaveBeenCalled();
        });

        it('refuses the refresh when no server-written snapshot names a target', async () => {
            const sessionId = '22222222-0000-4000-8000-0000000000a3';
            currentProvider = makeProvider(() => tamperedSession(sessionId));

            await expect(makeResolver().RefreshRealtimeClientSessionToken(sessionId, makeCtx())).rejects.toThrow(
                /no server-recorded target agent/,
            );
            expect(refreshClientSessionCredentialMock).not.toHaveBeenCalled();
        });
    });

    it('enforces the per-session rate limit (8 mints per 10m window with no known connection length, scaled upward for short ConnectionMaxSeconds)', async () => {
        const sessionId = '33333333-0000-4000-8000-000000000003';
        const session = makeSessionEntity({
            ID: sessionId,
            AgentID: 'co-agent-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', realtimeMintSnapshot: MINT_SNAPSHOT_FOR_TARGET_1 }),
        });
        currentProvider = makeProvider(() => session);
        refreshClientSessionCredentialMock.mockResolvedValue({
            Success: true,
            EphemeralToken: 'ek_rate',
            ExpiresAt: '2026-12-01T00:00:00Z',
        });
        const resolver = makeResolver();

        for (let i = 0; i < 8; i++) {
            const ok = await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx());
            expect(ok.Success).toBe(true);
        }

        const ninth = await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx());
        expect(ninth.Success).toBe(false);
        expect(ninth.ErrorMessage).toMatch(/rate limit/i);
        expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(8);

        // With a 45 s ConnectionMaxSeconds test override, 10 refreshes within 10 minutes are allowed (#10):
        const shortSessionId = '33333333-0000-4000-8000-000000000045';
        const shortSession = makeSessionEntity({
            ID: shortSessionId,
            AgentID: 'co-agent-1',
            Config_: JSON.stringify({
                targetAgentID: 'target-1',
                realtimeMintSnapshot: { ...MINT_SNAPSHOT_FOR_TARGET_1, connectionMaxSeconds: 45 },
            }),
        });
        currentProvider = makeProvider(() => shortSession);
        for (let i = 0; i < 10; i++) {
            const ok = await resolver.RefreshRealtimeClientSessionToken(shortSessionId, makeCtx());
            expect(ok.Success).toBe(true);
        }
    });

    describe('refresh rate limit sizing (F13)', () => {
        /** A session whose mint snapshot carries `connectionMaxSeconds` (omitted when undefined). */
        function sessionWithConnection(id: string, connectionMaxSeconds: number | undefined) {
            return makeSessionEntity({
                ID: id,
                AgentID: 'co-agent-1',
                Config_: JSON.stringify({
                    targetAgentID: 'target-1',
                    realtimeMintSnapshot: {
                        ...MINT_SNAPSHOT_FOR_TARGET_1,
                        ...(connectionMaxSeconds !== undefined ? { connectionMaxSeconds } : {}),
                    },
                }),
            });
        }

        async function refreshTimes(sessionId: string, times: number): Promise<boolean[]> {
            const resolver = makeResolver();
            const results: boolean[] = [];
            for (let i = 0; i < times; i++) {
                results.push((await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx())).Success);
            }
            return results;
        }

        it('allows every planned move of a short connection: a 45 s connection moves at its soft window (~every 29 s), 21 times in 10 minutes', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1301';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 45));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek', ExpiresAt: '2026-12-01T00:00:00Z' });

            // 20 soft-window moves (OpenAI/xAI mint a fresh token on each) plus one connection drop.
            const results = await refreshTimes(sessionId, 21);

            expect(results.filter((ok) => !ok)).toHaveLength(0);
        });

        it('allows several connection drops in 10 minutes on a long OpenAI/xAI connection (each drop mints a token)', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1302';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 7200));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek', ExpiresAt: '2026-12-01T00:00:00Z' });

            // One proactive refresh, one planned move, and six drops (more than one burst the client's rapid-reconnect breaker allows).
            const results = await refreshTimes(sessionId, 8);

            expect(results.filter((ok) => !ok)).toHaveLength(0);
        });

        it('does not spend the budget on failed refreshes: a refresh retried through a provider mint outage succeeds once the provider recovers', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1303';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 3600));
            // An 85 s planned-move recovery window retries every 5 s: about 17 failed mints before the provider is back.
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: false, ErrorMessage: 'provider mint failed (503)' });
            const resolver = makeResolver();
            for (let i = 0; i < 17; i++) {
                const failed = await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx());
                expect(failed.ErrorMessage).toBe('provider mint failed (503)');
            }

            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek_back', ExpiresAt: '2026-12-01T00:00:00Z' });
            const recovered = await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx());

            expect(recovered.ErrorMessage).toBeUndefined();
            expect(recovered.Success).toBe(true);
        });

        it('a refresh that throws does not spend the mint budget either', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1304';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 3600));
            refreshClientSessionCredentialMock.mockRejectedValue(new Error('mint transport error'));
            const resolver = makeResolver();
            for (let i = 0; i < 12; i++) {
                await expect(resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx())).rejects.toThrow('mint transport error');
            }

            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek_back', ExpiresAt: '2026-12-01T00:00:00Z' });
            expect((await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx())).Success).toBe(true);
        });

        it('still refuses a runaway client minting tokens in a loop', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1305';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 7200));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek', ExpiresAt: '2026-12-01T00:00:00Z' });

            const results = await refreshTimes(sessionId, 60);

            const firstRefusal = results.indexOf(false);
            expect(firstRefusal).toBeGreaterThan(0);
            expect(firstRefusal).toBeLessThan(15);
            expect(results.slice(firstRefusal).every((ok) => !ok)).toBe(true);
            expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(firstRefusal);
        });

        it('caps the mint limit for a very short catalog connection: a 1 s connection does not allow ~1200 mints in 10 minutes', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1307';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 1));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: true, EphemeralToken: 'ek', ExpiresAt: '2026-12-01T00:00:00Z' });

            const results = await refreshTimes(sessionId, 100);

            // The cap is the limit of a 30 s connection: 40 planned moves plus the 8 drop allowance.
            expect(results.indexOf(false)).toBe(48);
            expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(48);
        });

        it('still refuses a runaway client whose refreshes keep failing, before it reaches the provider without bound', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1306';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 7200));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: false, ErrorMessage: 'provider mint failed (400)' });

            const resolver = makeResolver();
            let refusedAt = -1;
            for (let i = 0; i < 200 && refusedAt < 0; i++) {
                const result = await resolver.RefreshRealtimeClientSessionToken(sessionId, makeCtx());
                if (result.ErrorMessage?.match(/rate limit/i)) {
                    refusedAt = i;
                }
            }

            expect(refusedAt).toBeGreaterThan(17);
            expect(refusedAt).toBeLessThan(100);
            expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(refusedAt);
        });

        it('bounds failed refreshes by the server-owned allowance: the mint limit (9 for a 2 h connection) plus 40 calls', async () => {
            const sessionId = '33333333-0000-4000-8000-0000000f1308';
            currentProvider = makeProvider(() => sessionWithConnection(sessionId, 7200));
            refreshClientSessionCredentialMock.mockResolvedValue({ Success: false, ErrorMessage: 'provider mint failed (400)' });

            const results = await refreshTimes(sessionId, 60);

            expect(results.every((ok) => !ok)).toBe(true);
            expect(refreshClientSessionCredentialMock).toHaveBeenCalledTimes(49);
        });
    });

    it('Caliber zero-change compatibility: preserves a single stable AgentSessionId across multiple token refreshes and transcript/tool relays', async () => {
        const caliberSessionId = 'ca11be20-0000-4000-8000-000000000001';
        const createdSession = makeSessionEntity({
            ID: caliberSessionId,
            AgentID: 'co-agent-1',
            ConversationID: 'conv-caliber-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1' }),
        });
        const conversation = makeSessionEntity({ ID: 'conv-caliber-1', UserID: USER.ID });
        const detail = makeSessionEntity({ ID: 'detail-1' });
        currentProvider = makeProvider((name: string) => {
            if (name === 'MJ: Conversations') return conversation;
            if (name === 'MJ: Conversation Details') return detail;
            return createdSession;
        });
        createSessionMock.mockResolvedValue(createdSession);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            CoAgentRunID: CO_RUN_ID,
            PromptRunID: PROMPT_RUN_ID,
            CoAgentRunStepID: 'c0c0c0c0-0000-4000-8000-0000000000a1',
            ClientConfig: {
                Provider: 'gemini-enterprise',
                Model: 'gemini-live-2.5-flash-native-audio',
                EphemeralToken: '',
                ExpiresAt: '2026-12-01T00:15:00Z',
                Transport: 'relay',
                RelayUrl: 'wss://mjapi.example.test/realtime/relay/ticket-caliber-1',
                SessionConfig: { model: 'gemini-live-2.5-flash-native-audio', connectionMaxSeconds: 600 },
            },
            MintSnapshot: {
                coAgentID: 'co-agent-1',
                targetAgentID: 'target-1',
                modelID: 'm-1',
                driverClass: 'GeminiEnterpriseRealtime',
                credentialScope: 'Any',
                transport: 'relay',
            },
        });
        refreshClientSessionCredentialMock.mockResolvedValue({
            Success: true,
            EphemeralToken: '',
            ExpiresAt: '2026-12-01T00:30:00Z',
            RelayUrl: 'wss://mjapi.example.test/realtime/relay/ticket-caliber-1',
        });

        const resolver = makeResolver();
        const started = await resolver.StartRealtimeClientSession('target-1', makeCtx(), 'conv-caliber-1');
        expect(started.AgentSessionId).toBe(caliberSessionId);
        expect(createSessionMock).toHaveBeenCalledTimes(1);

        // Two mid-call reconnects refresh credentials against the SAME AgentSessionId:
        const refresh1 = await resolver.RefreshRealtimeClientSessionToken(started.AgentSessionId, makeCtx());
        const refresh2 = await resolver.RefreshRealtimeClientSessionToken(started.AgentSessionId, makeCtx());
        expect(refresh1.Success).toBe(true);
        expect(refresh2.Success).toBe(true);
        expect(createSessionMock).toHaveBeenCalledTimes(1); // No new AIAgentSession rows created!

        // Post-reconnect transcript relays still stamp the original AgentSessionId:
        const relayed = await resolver.RelayRealtimeTranscript(
            started.AgentSessionId,
            'user',
            'Answer after second reconnect',
            makeCtx(),
        );
        expect(relayed).toBe(true);
        expect(detail.AgentSessionID).toBe(caliberSessionId);
    });
});


describe('RealtimeClientSessionResolver — catalog timing reaches the browser (F1)', () => {
    const TIMING = { ConnectionMaxSeconds: 45, SessionMaxSeconds: 1200, ReconnectBufferSeconds: 7, TrustNativeResumption: false };

    it('returns the typed ClientConfig timing fields on the StartRealtimeClientSession result', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-f1', ConversationID: 'conv-f1' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'gemini', Model: 'gemini-live', EphemeralToken: 'ek', ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {}, ...TIMING,
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-f1');

        expect(result.ConnectionMaxSeconds).toBe(45);
        expect(result.SessionMaxSeconds).toBe(1200);
        expect(result.ReconnectBufferSeconds).toBe(7);
        expect(result.TrustNativeResumption).toBe(false);
    });

    it('returns the timing fields on the RefreshRealtimeClientSessionToken result', async () => {
        const sessionId = 'f1f1f1f1-0000-4000-8000-0000000000f1';
        const session = makeSessionEntity({
            ID: sessionId,
            AgentID: 'co-agent-1',
            Config_: JSON.stringify({ targetAgentID: 'target-1', realtimeMintSnapshot: MINT_SNAPSHOT_FOR_TARGET_1 }),
        });
        currentProvider = makeProvider(() => session);
        hasPermissionMock.mockResolvedValue(true);
        refreshClientSessionCredentialMock.mockResolvedValue({
            Success: true, Kind: 'token', EphemeralToken: 'ek2', ExpiresAt: '2099-01-01T00:00:00Z', SessionConfigJson: '{}',
            ...TIMING,
        });

        const result = await makeResolver().RefreshRealtimeClientSessionToken(sessionId, makeCtx());

        expect(result).toMatchObject({ Success: true, ...TIMING });
    });
});

describe('RealtimeClientSessionResolver — conversation artifact hydration', () => {
    it('hydrates deduplicated latest ConversationArtifacts from branch details into PrepareClientSession', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const permSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'art-1',
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
        });
        const runViewMock = vi.fn(async (params: { EntityName?: string }) => {
            switch (params.EntityName) {
                case 'MJ: Conversation Details':
                    return {
                        Success: true,
                        Results: [
                            { ID: 'cd-1', Role: 'User', Message: 'Write a Diffusion doc', HiddenToUser: false, AgentSessionID: null },
                            { ID: 'cd-2', Role: 'AI', Message: 'Created doc v1 and v2', HiddenToUser: false, AgentSessionID: null },
                        ],
                    };
                case 'MJ: Conversation Detail Artifacts':
                    return {
                        Success: true,
                        Results: [
                            { ConversationDetailID: 'cd-2', ArtifactVersionID: 'ver-1' },
                            { ConversationDetailID: 'cd-2', ArtifactVersionID: 'ver-2' },
                        ],
                    };
                case 'MJ: Artifact Versions':
                    return {
                        Success: true,
                        Results: [
                            { ID: 'ver-1', ArtifactID: 'art-1', VersionNumber: 1, Name: 'Diffusion Doc' },
                            { ID: 'ver-2', ArtifactID: 'art-1', VersionNumber: 2, Name: 'Diffusion Doc' },
                        ],
                    };
                case 'MJ: Artifacts':
                    return {
                        Success: true,
                        Results: [
                            { ID: 'art-1', Name: 'Diffusion Doc', Type: 'Markdown Document' },
                        ],
                    };
                default:
                    return { Success: true, Results: [] };
            }
        });
        const runViewsMock = vi.fn(async (list: Array<{ EntityName?: string }>) => Promise.all(list.map((p) => runViewMock(p))));
        currentProvider = makeProvider(() => makeSessionEntity(), { RunView: runViewMock, RunViews: runViewsMock });
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-art-1', ConversationID: 'conv-art-1' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'gemini',
                Model: 'gemini-live',
                EphemeralToken: 'ek',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        try {
            await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-art-1');

            expect(prepareClientSessionMock).toHaveBeenCalledTimes(1);
            const prepArg = prepareClientSessionMock.mock.calls[0][0] as {
                ConversationMessages?: Array<{ role: string; content: string }>;
                ConversationArtifacts?: Array<{
                    ArtifactID: string;
                    Name: string;
                    Type?: string;
                    LatestVersionID?: string;
                    LatestVersionNumber?: number;
                }>;
            };
            expect(prepArg.ConversationMessages).toHaveLength(2);
            expect(prepArg.ConversationArtifacts).toEqual([
                {
                    ArtifactID: 'art-1',
                    Name: 'Diffusion Doc',
                    Type: 'Markdown Document',
                    LatestVersionID: 'ver-2',
                    LatestVersionNumber: 2,
                },
            ]);
        } finally {
            permSpy.mockRestore();
        }
    });

    it('P1-5: filters out ConversationArtifacts where ArtifactPermissionEngine denies CanRead', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const permSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_p, artId) => ({
                ArtifactID: artId,
                CanRead: artId === 'art-allow',
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: artId === 'art-allow' ? 'Owner' : 'None',
            }),
        );
        const runViewMock = vi.fn(async (params: { EntityName?: string; ExtraFilter?: string }) => {
            switch (params.EntityName) {
                case 'MJ: Conversation Details':
                    return {
                        Success: true,
                        Results: [{ ID: 'cd-1', Role: 'AI', Message: 'Artifacts created', HiddenToUser: false, AgentSessionID: null }],
                    };
                case 'MJ: Conversation Detail Artifacts':
                    return {
                        Success: true,
                        Results: [
                            { ConversationDetailID: 'cd-1', ArtifactVersionID: 'ver-allow' },
                            { ConversationDetailID: 'cd-1', ArtifactVersionID: 'ver-deny' },
                        ],
                    };
                case 'MJ: Artifact Versions':
                    return {
                        Success: true,
                        Results: [
                            { ID: 'ver-allow', ArtifactID: 'art-allow', VersionNumber: 1, Name: 'Allowed Doc' },
                            { ID: 'ver-deny', ArtifactID: 'art-deny', VersionNumber: 1, Name: 'Denied Doc' },
                        ],
                    };
                case 'MJ: Artifacts': {
                    const allArts = [
                        { ID: 'art-allow', Name: 'Allowed Doc', Type: 'Markdown Document' },
                        { ID: 'art-deny', Name: 'Denied Doc', Type: 'Markdown Document' },
                    ];
                    const filter = params.ExtraFilter ?? '';
                    return {
                        Success: true,
                        Results: filter ? allArts.filter((a) => filter.includes(a.ID)) : allArts,
                    };
                }
                default:
                    return { Success: true, Results: [] };
            }
        });
        const runViewsMock = vi.fn(async (list: Array<{ EntityName?: string }>) => Promise.all(list.map((p) => runViewMock(p))));
        currentProvider = makeProvider(() => makeSessionEntity(), { RunView: runViewMock, RunViews: runViewsMock });
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-art-acl', ConversationID: 'conv-acl' }));
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientConfig: {
                Provider: 'gemini',
                Model: 'gemini-live',
                EphemeralToken: 'ek',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });
        try {
            await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-acl');
            const prepArg = prepareClientSessionMock.mock.calls[0][0] as {
                ConversationArtifacts?: Array<{ ArtifactID: string }>;
            };
            expect(prepArg.ConversationArtifacts).toHaveLength(1);
            expect(prepArg.ConversationArtifacts?.[0]?.ArtifactID).toBe('art-allow');
        } finally {
            permSpy.mockRestore();
        }
    });

    it('P1-5: rejects UploadRealtimeRecording and UploadRealtimeRecordingSegment when RecordingStartedAt is null or MIME is disallowed', async () => {
        const audioB64 = Buffer.from([1, 2, 3, 4]).toString('base64');
        const noRecordingSession = makeSessionEntity({ UserID: 'user-1', RecordingStartedAt: null });
        const agent = makeSessionEntity({ ID: 'co-agent-1' });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agents' ? agent : noRecordingSession)),
        };

        const noStartUpload = await makeResolver().UploadRealtimeRecording('session-1', audioB64, 'audio/wav', makeCtx(), 1000, true);
        expect(noStartUpload.Success).toBe(false);
        expect(noStartUpload.ErrorMessage).toMatch(/not been started/i);

        const noStartSeg = await makeResolver().UploadRealtimeRecordingSegment('session-1', 0, audioB64, 'audio/wav', makeCtx());
        expect(noStartSeg).toBe(false);

        const startedSession = makeSessionEntity({ UserID: 'user-1', RecordingStartedAt: new Date('2026-01-01T00:00:00Z') });
        currentProvider = {
            GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: AI Agents' ? agent : startedSession)),
        };
        const badMimeUpload = await makeResolver().UploadRealtimeRecording('session-1', audioB64, 'text/html', makeCtx(), 1000, true);
        expect(badMimeUpload.Success).toBe(false);
        expect(badMimeUpload.ErrorMessage).toMatch(/unsupported recording mime/i);
    });

    it('surfaces structured initial context notes with options from RealtimeChannelServerHost when the emitting client-surface channel is in ClientPolicy.Channels', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        const mediaNote = '[media-library] 1. "Product Brochure" (pdf) fileId: f-brochure';
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-media-notes', ConversationID: 'conv-media' }));
        consumeInitialContextNotesMock.mockReturnValue([
            {
                ChannelName: 'Media',
                Text: mediaNote,
                IsServerOnly: false,
                Options: { StateKey: 'agent-media-kit', Ephemeral: false, MemoryText: '[media-library] full' },
            },
        ]);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientPolicy: {
                Version: 1,
                Channels: [{ Key: 'Media', DisplayPolicy: 'open-on-start', MaxExposure: 'state', Source: 'default' }],
                ExcludedChannels: [],
            },
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_media',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-media');

        expect(createSessionMock).toHaveBeenCalledWith(
            expect.objectContaining({ CollectInitialContextNotes: true }),
            USER,
            currentProvider,
        );
        expect(consumeInitialContextNotesMock).toHaveBeenCalledWith('session-media-notes');
        expect(result.InitialContextNotes).toEqual([
            {
                ChannelName: 'Media',
                Text: mediaNote,
                IsServerOnly: false,
                StateKey: 'agent-media-kit',
                Ephemeral: false,
                MemoryText: '[media-library] full',
            },
        ]);
    });

    it('drops Media startup note on narrow/mobile viewports when candidates are reported without Media and Media is not in ExcludedChannels (F-1)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-mobile', ConversationID: 'conv-mobile' }));
        consumeInitialContextNotesMock.mockReturnValue([
            {
                ChannelName: 'Media',
                Text: '[media-library] 1. "Preload Deck" (pdf) fileId: f-1 [PRELOAD: show at the start of the call]',
                IsServerOnly: false,
                Options: { StateKey: 'agent-media-kit' },
            },
        ]);
        // Mobile viewport reported ClientContextChannel + Camera only — Media is absent from BOTH Channels and ExcludedChannels.
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientPolicy: {
                Version: 1,
                Channels: [
                    { Key: 'ClientContextChannel', DisplayPolicy: 'headless', MaxExposure: 'state', Source: 'default' },
                    { Key: 'Camera', DisplayPolicy: 'on-demand', MaxExposure: 'pixels', Source: 'host' },
                ],
                ExcludedChannels: [],
            },
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_mobile',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-mobile');

        expect(result.InitialContextNotes).toBeUndefined();
    });

    it('drops client-surface notes when ClientPolicy is undefined (no candidates reported) while delivering server-only notes (F-1)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-no-policy', ConversationID: 'conv-np' }));
        consumeInitialContextNotesMock.mockReturnValue([
            {
                ChannelName: 'Media',
                Text: '[media-library] 1. "Unusable Asset" (image) fileId: f-1',
                IsServerOnly: false,
                Options: { StateKey: 'agent-media-kit' },
            },
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] session context ready',
                IsServerOnly: true,
                Options: { Ephemeral: true },
            },
        ]);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            // No ClientPolicy because client reported no candidates.
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_np',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-np');

        expect(result.InitialContextNotes).toEqual([
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] session context ready',
                IsServerOnly: true,
                Ephemeral: true,
            },
        ]);
    });

    it('drops excluded non-Media custom channel startup notes while keeping in-scope sibling notes (F-2)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-pruned-crm', ConversationID: 'conv-crm' }));
        // Simulate host notes even before/alongside pruning to verify resolver-side generic policy enforcement.
        consumeInitialContextNotesMock.mockReturnValue([
            {
                ChannelName: 'CRM',
                Text: '[crm] confidential account summary',
                IsServerOnly: false,
                Options: { StateKey: 'crm-context' },
            },
            {
                ChannelName: 'Media',
                Text: '[media-library] 1. "Public Overview" (pdf) fileId: f-pub',
                IsServerOnly: false,
                Options: { StateKey: 'agent-media-kit' },
            },
        ]);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            ClientPolicy: {
                Version: 1,
                Channels: [{ Key: 'Media', DisplayPolicy: 'open-on-start', MaxExposure: 'state', Source: 'default' }],
                ExcludedChannels: [{ Key: 'CRM', Reason: 'excluded-by-config' }],
            },
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_crm',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-crm');

        expect(pruneSessionChannelsMock).toHaveBeenCalledWith('session-pruned-crm', ['CRM']);
        expect(result.InitialContextNotes).toEqual([
            {
                ChannelName: 'Media',
                Text: '[media-library] 1. "Public Overview" (pdf) fileId: f-pub',
                IsServerOnly: false,
                StateKey: 'agent-media-kit',
            },
        ]);
    });

    it('drops server-only channel notes when excluded by EffectiveConfig or narrowed out by HostNarrowing', async () => {
        hasPermissionMock.mockResolvedValue(true);
        currentProvider = makeProvider(() => makeSessionEntity());
        createSessionMock.mockResolvedValue(makeSessionEntity({ ID: 'session-so-excl', ConversationID: 'conv-so' }));
        consumeInitialContextNotesMock.mockReturnValue([
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] should be dropped by config exclude',
                IsServerOnly: true,
            },
            {
                ChannelName: 'ServerAudit',
                Text: '[audit] should be dropped by host Only narrowing',
                IsServerOnly: true,
            },
        ]);
        prepareClientSessionMock.mockResolvedValue({
            Success: true,
            EffectiveConfig: { realtime: { channels: { exclude: ['ServerInsights'] } } },
            HostNarrowing: { Channels: { Only: ['ClientContextChannel'] } },
            ClientConfig: {
                Provider: 'openai',
                Model: 'gpt-realtime',
                EphemeralToken: 'ek_so',
                ExpiresAt: '2099-01-01T00:00:00Z',
                SessionConfig: {},
            },
        });

        const result = await makeResolver().StartRealtimeClientSession('target-1', makeCtx(), 'conv-so');

        expect(result.InitialContextNotes).toBeUndefined();
    });
});
