import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- Mock CanRun authorization (AIAgentPermissionHelper.HasPermission) ---
const hasPermissionMock = vi.fn<[], Promise<boolean>>();
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: {
        HasPermission: (...args: unknown[]) => hasPermissionMock(...(args as [])),
    },
}));

// --- Mock the client-direct service so CloseSession's run finalization is observable (no DB),
//     plus the channel-plugin host so the start/close lifecycle notifications are observable. ---
const finalizeCoAgentRunMock = vi.fn(async () => undefined);
const keepCoAgentRunAliveMock = vi.fn();
const hostSessionStartedMock = vi.fn(async () => undefined);
const hostSessionClosedMock = vi.fn(async () => undefined);
const mintSnapshotDeleteMock = vi.fn();
vi.mock('@memberjunction/ai-agents', () => ({
    RealtimeClientSessionService: class {
        FinalizeCoAgentRun = finalizeCoAgentRunMock;
        KeepCoAgentRunAlive = keepCoAgentRunAliveMock;
    },
    RealtimeChannelServerHost: {
        get Instance() {
            return {
                OnSessionStarted: hostSessionStartedMock,
                OnSessionClosed: hostSessionClosedMock,
            };
        },
    },
    RealtimeMintSnapshotRegistry: {
        get Instance() {
            return {
                Delete: mintSnapshotDeleteMock,
            };
        },
    },
}));

// --- Mock the recording assembly scheduler so a close's assembly request is observable (#5294) ---
const scheduleAssemblyMock = vi.fn();
vi.mock('../realtimeSessions/RecordingAssemblyScheduler.js', () => ({
    RecordingAssemblyScheduler: {
        get Instance() {
            return { ScheduleAssembly: scheduleAssemblyMock };
        },
    },
}));

// --- Mock RunView.FromMetadataProvider so channel sweeps and run-id lookups are controllable,
//     while leaving the rest of @memberjunction/core intact. RunViews runs each view through runViewMock. ---
const runViewMock = vi.fn();
const logStatusMock = vi.fn();
const logWarningMock = vi.fn();
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: (...args: unknown[]) => logStatusMock(...args),
        LogWarning: (...args: unknown[]) => logWarningMock(...args),
        RunView: {
            FromMetadataProvider: () => ({
                RunView: runViewMock,
                RunViews: (paramsList: unknown[]) => Promise.all(paramsList.map((params) => runViewMock(params))),
            }),
        },
    };
});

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

import { SessionManager, SessionAuthorizationError } from '../agentSessions/SessionManager.js';
import { IsTrustedSessionConfigWriteActive } from '@memberjunction/core-entities-server';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';

/** Minimal fake BaseEntity-shaped record with the fields/methods SessionManager touches. */
interface FakeEntity {
    [key: string]: unknown;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    Load: (id: string) => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
}

function makeUser(): UserInfo {
    return { ID: 'user-1', Email: 'tester@example.com' } as unknown as UserInfo;
}

/** Records the entity instances handed out, keyed by entity name, so tests can assert on them. */
function makeProvider(factory: (entityName: string) => FakeEntity): {
    provider: IMetadataProvider;
    handedOut: FakeEntity[];
} {
    const handedOut: FakeEntity[] = [];
    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            const e = factory(entityName);
            handedOut.push(e);
            return e;
        }),
    } as unknown as IMetadataProvider;
    return { provider, handedOut };
}

function makeSessionEntity(overrides: Partial<FakeEntity> = {}): FakeEntity {
    return {
        ID: 'session-1',
        Status: 'Active',
        ConversationID: null,
        NewRecord: vi.fn(),
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        LatestResult: { CompleteMessage: '' },
        ...overrides,
    };
}

/** Co-agent observability ids as a voice session's Config holds them. */
const CO_RUN_ID = 'a5a5a5a5-0000-4000-8000-0000000000c0';
const PROMPT_RUN_ID = 'a5a5a5a5-0000-4000-8000-0000000000b0';
const RUN_STEP_ID = 'a5a5a5a5-0000-4000-8000-0000000000a0';

/**
 * Makes the given runs records of the session for the run-id lookups: `runIDs` carry the session's
 * id, and `promptRunID` (when given) is the TargetLogID of the co-agent run's Prompt step.
 */
function mockSessionRunRecords(runIDs: string[], promptRunID?: string): void {
    runViewMock.mockImplementation(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: AI Agent Runs') {
            return { Success: true, Results: runIDs.map((ID) => ({ ID })) };
        }
        if (params.EntityName === 'MJ: AI Agent Run Steps') {
            return { Success: true, Results: promptRunID ? [{ ID: RUN_STEP_ID, StepType: 'Prompt', TargetLogID: promptRunID }] : [] };
        }
        return { Success: true, Results: [] };
    });
}

beforeEach(() => {
    hasPermissionMock.mockReset();
    finalizeCoAgentRunMock.mockClear();
    mintSnapshotDeleteMock.mockClear();
    hostSessionStartedMock.mockReset();
    hostSessionStartedMock.mockResolvedValue(undefined);
    hostSessionClosedMock.mockReset();
    hostSessionClosedMock.mockResolvedValue(undefined);
    runViewMock.mockReset();
    runViewMock.mockResolvedValue({ Success: true, Results: [] });
    scheduleAssemblyMock.mockReset();
    logWarningMock.mockReset();
    getSystemUserMock.mockReset();
    getSystemUserMock.mockReturnValue(undefined);
});

describe('SessionManager.CreateSession', () => {
    it('denies and creates no session when CanRun is false', async () => {
        hasPermissionMock.mockResolvedValue(false);
        const { provider, handedOut } = makeProvider(() => makeSessionEntity());
        const mgr = new SessionManager();

        await expect(
            mgr.CreateSession({ agentID: 'agent-1', userID: 'user-1' }, makeUser(), provider),
        ).rejects.toBeInstanceOf(SessionAuthorizationError);

        // No entity should have been requested/created on denial.
        expect(handedOut.length).toBe(0);
    });

    it('creates a Conversation when none is passed, then the session', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const conversation = makeSessionEntity({ ID: 'conv-new' });
        const session = makeSessionEntity({ ID: 'session-new' });
        const { provider } = makeProvider((name) =>
            name === 'MJ: Conversations' ? conversation : session,
        );
        const mgr = new SessionManager();

        const result = await mgr.CreateSession(
            { agentID: 'agent-1', userID: 'user-1' },
            makeUser(),
            provider,
        );

        expect(conversation.NewRecord).toHaveBeenCalled();
        expect(conversation.Save).toHaveBeenCalled();
        expect(result.ConversationID).toBe('conv-new');
        expect(result.Status).toBe('Active');
        expect(result.HostInstanceID).toBeTypeOf('string');
    });

    describe('anonymous ExternalID stamp: MagicLinkScope.ResourceID when the token carries one, else mj_sid', () => {
        async function stampFor(anon: Record<string, unknown>): Promise<unknown> {
            hasPermissionMock.mockResolvedValue(true);
            const conversation = makeSessionEntity({ ID: 'conv-anon' });
            const session = makeSessionEntity({ ID: 'session-anon' });
            const { provider } = makeProvider((name) => (name === 'MJ: Conversations' ? conversation : session));
            const anonUser = { ID: 'user-anon', Email: 'anonymous@magic-link.local', IsMagicLinkAnonymous: true, ...anon } as unknown as UserInfo;
            await new SessionManager().CreateSession({ agentID: 'agent-1', userID: 'user-anon' }, anonUser, provider);
            return conversation.ExternalID;
        }

        it('widget guest (ResourceID == mj_sid): stamps the sessionId', async () => {
            expect(await stampFor({ AnonymousVisitorID: 'sid-w', MagicLinkScope: { ResourceID: 'sid-w' } })).toBe('sid-w');
        });

        it('anonymous invite WITH a ResourceID: stamps the ResourceID, so scope RLS ({{ScopeResourceID}}) still finds the row', async () => {
            expect(await stampFor({ AnonymousVisitorID: 'visitor-sid-1', MagicLinkScope: { ResourceID: 'invite-scope-R' } })).toBe('invite-scope-R');
        });

        it('anonymous invite WITHOUT a ResourceID: stamps the per-redemption mj_sid', async () => {
            expect(await stampFor({ AnonymousVisitorID: 'visitor-sid-2' })).toBe('visitor-sid-2');
        });
    });

    it('stamps conversation ExternalID with MagicLinkScope.ResourceID for a non-anonymous scoped principal', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const conversation = makeSessionEntity({ ID: 'conv-scoped' });
        const session = makeSessionEntity({ ID: 'session-scoped' });
        const { provider } = makeProvider((name) =>
            name === 'MJ: Conversations' ? conversation : session,
        );
        const mgr = new SessionManager();
        const scopedUser = {
            ID: 'user-scoped',
            Email: 'scoped@example.com',
            IsMagicLinkAnonymous: false,
            MagicLinkScope: { ResourceID: 'resource-scoped-1' },
        } as unknown as UserInfo;

        await mgr.CreateSession({ agentID: 'agent-1', userID: 'user-scoped' }, scopedUser, provider);

        expect(conversation.ExternalID).toBe('resource-scoped-1');
    });

    it('does not set conversation ExternalID for a named principal without scope', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const conversation = makeSessionEntity({ ID: 'conv-named' });
        const session = makeSessionEntity({ ID: 'session-named' });
        const { provider } = makeProvider((name) =>
            name === 'MJ: Conversations' ? conversation : session,
        );
        const mgr = new SessionManager();

        await mgr.CreateSession({ agentID: 'agent-1', userID: 'user-1' }, makeUser(), provider);

        expect(conversation.ExternalID).toBeUndefined();
    });

    it('reuses a supplied conversation without creating a new one', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const existingConversation = makeSessionEntity({ ID: 'conv-existing', UserID: 'user-1' });
        const session = makeSessionEntity({ ID: 'session-x' });
        const { provider } = makeProvider((name) =>
            name === 'MJ: Conversations' ? existingConversation : session,
        );
        const mgr = new SessionManager();

        await mgr.CreateSession(
            { agentID: 'agent-1', userID: 'user-1', conversationID: 'conv-existing' },
            makeUser(),
            provider,
        );

        // Ownership of the supplied conversation is verified via Load(), without creating/saving a new conversation.
        expect(existingConversation.Load).toHaveBeenCalledWith('conv-existing');
        expect(existingConversation.Save).not.toHaveBeenCalled();
        expect(session.ConversationID).toBe('conv-existing');
    });

    describe('an anonymous caller binding a session to an existing conversation (#4931)', () => {
        const anonUser = { ID: 'user-anon', Email: 'anonymous@magic-link.local', IsMagicLinkAnonymous: true, AnonymousVisitorID: 'sid-a', MagicLinkScope: { ResourceID: 'sid-a' } } as unknown as UserInfo;

        function providerWith(conversation: FakeEntity, session: FakeEntity) {
            return makeProvider((name) => (name === 'MJ: Conversations' ? conversation : session));
        }

        it('refuses another visitor\'s conversation and writes no session row', async () => {
            hasPermissionMock.mockResolvedValue(true);
            const session = makeSessionEntity({ ID: 'session-x' });
            const { provider } = providerWith(makeSessionEntity({ ID: 'conv-b', ExternalID: 'sid-b' }), session);
            await expect(
                new SessionManager().CreateSession({ agentID: 'agent-1', userID: 'user-anon', conversationID: 'conv-b' }, anonUser, provider),
            ).rejects.toBeInstanceOf(SessionAuthorizationError);
            expect(session.Save).not.toHaveBeenCalled();
        });

        it('refuses a conversation it cannot read', async () => {
            hasPermissionMock.mockResolvedValue(true);
            const session = makeSessionEntity({ ID: 'session-x' });
            const { provider } = providerWith(makeSessionEntity({ ID: 'conv-hidden', Load: vi.fn(async () => false) }), session);
            await expect(
                new SessionManager().CreateSession({ agentID: 'agent-1', userID: 'user-anon', conversationID: 'conv-hidden' }, anonUser, provider),
            ).rejects.toBeInstanceOf(SessionAuthorizationError);
            expect(session.Save).not.toHaveBeenCalled();
        });

        it('binds to its own conversation (ExternalID equals its scope identity)', async () => {
            hasPermissionMock.mockResolvedValue(true);
            const session = makeSessionEntity({ ID: 'session-x' });
            const { provider } = providerWith(makeSessionEntity({ ID: 'conv-a', ExternalID: 'sid-a' }), session);
            await new SessionManager().CreateSession({ agentID: 'agent-1', userID: 'user-anon', conversationID: 'conv-a' }, anonUser, provider);
            expect(session.ConversationID).toBe('conv-a');
            expect(session.Save).toHaveBeenCalled();
        });
    });

    it('throws (with the entity error detail) when the Conversation save fails — no session row attempted', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const conversation = makeSessionEntity({
            ID: 'conv-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'conversation insert denied' },
        });
        const { provider, handedOut } = makeProvider(() => conversation);
        const mgr = new SessionManager();

        await expect(
            mgr.CreateSession({ agentID: 'agent-1', userID: 'user-1' }, makeUser(), provider),
        ).rejects.toThrow(/conversation insert denied/);

        expect(handedOut.length).toBe(1); // only the conversation was requested
    });

    it('throws (with the entity error detail) when the session save fails', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const existingConversation = makeSessionEntity({ ID: 'conv-existing', UserID: 'user-1' });
        const session = makeSessionEntity({
            ID: 'session-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'session insert denied' },
        });
        const { provider } = makeProvider((name) =>
            name === 'MJ: Conversations' ? existingConversation : session,
        );
        const mgr = new SessionManager();

        await expect(
            mgr.CreateSession(
                { agentID: 'agent-1', userID: 'user-1', conversationID: 'conv-existing' },
                makeUser(),
                provider,
            ),
        ).rejects.toThrow(/session insert denied/);
    });
});

describe('SessionManager.CloseSession', () => {
    // The session entity refuses a server-only CloseReason (TimeLimit, Idle, Janitor, Shutdown) from an untrusted save,
    // so the one server path that stamps it must save inside the trusted session-write scope.
    it('stamps the close reason inside the trusted session-write scope', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        let trustedAtSave: boolean | null = null;
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        session.Save = vi.fn(async () => {
            trustedAtSave = IsTrustedSessionConfigWriteActive();
            return true;
        });
        const { provider } = makeProvider(() => session);

        expect(await new SessionManager().CloseSession('session-1', makeUser(), provider, 'Janitor')).toBe(true);

        expect(session.CloseReason).toBe('Janitor');
        expect(trustedAtSave).toBe(true);
    });

    it('sets Closed + ClosedAt, disconnects channels', async () => {
        const channel = makeSessionEntity({ ID: 'chan-1', Status: 'Connected' });
        runViewMock.mockResolvedValue({ Success: true, Results: [channel] });
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-1', makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.Status).toBe('Closed');
        expect(session.ClosedAt).toBeInstanceOf(Date);
        // No reason supplied → the default stamps the common user-initiated case.
        expect(session.CloseReason).toBe('Explicit');
        expect(channel.Status).toBe('Disconnected');
        expect(channel.DisconnectedAt).toBeInstanceOf(Date);
        // No observability run ids in this session's config — finalize is not invoked.
        expect(finalizeCoAgentRunMock).not.toHaveBeenCalled();
    });

    it('finalizes the co-agent observability runs when the session config carries their ids', async () => {
        const session = makeSessionEntity({
            ID: 'session-voice',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();
        const user = makeUser();

        const ok = await mgr.CloseSession('session-voice', user, provider);

        expect(ok).toBe(true);
        expect(finalizeCoAgentRunMock).toHaveBeenCalledTimes(1);
        expect(finalizeCoAgentRunMock).toHaveBeenCalledWith(CO_RUN_ID, PROMPT_RUN_ID, user, provider, true, null);
    });

    it('threads the co-agent run-step id into finalize when the session config carries it', async () => {
        const session = makeSessionEntity({
            ID: 'session-voice-step',
            Status: 'Active',
            Config_: JSON.stringify({
                targetAgentID: 't1',
                coAgentRunID: CO_RUN_ID,
                promptRunID: PROMPT_RUN_ID,
                coAgentRunStepID: RUN_STEP_ID,
            }),
        });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();
        const user = makeUser();

        const ok = await mgr.CloseSession('session-voice-step', user, provider);

        expect(ok).toBe(true);
        expect(finalizeCoAgentRunMock).toHaveBeenCalledWith(CO_RUN_ID, PROMPT_RUN_ID, user, provider, true, RUN_STEP_ID);
    });

    it('finalizes as the SYSTEM user when a scoped anonymous owner closes their session (issue #3371)', async () => {
        const systemUser = { ID: 'system-1', Email: 'system@system.org' } as unknown as UserInfo;
        getSystemUserMock.mockReturnValue(systemUser);
        const anonUser = {
            ID: 'anon-1',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'res-1' },
        } as unknown as UserInfo;
        const session = makeSessionEntity({
            ID: 'session-anon',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-anon', anonUser, provider);

        expect(ok).toBe(true);
        // The session-close writes themselves stay on the caller — only finalize elevates.
        expect(session.Status).toBe('Closed');
        expect(finalizeCoAgentRunMock).toHaveBeenCalledWith(CO_RUN_ID, PROMPT_RUN_ID, systemUser, provider, true, null);
    });

    it('FAILS CLOSED — finalizes as the anonymous caller when no system user is available', async () => {
        getSystemUserMock.mockReturnValue(undefined);
        const anonUser = {
            ID: 'anon-1',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'res-1' },
        } as unknown as UserInfo;
        const session = makeSessionEntity({
            ID: 'session-anon-2',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: null }),
        });
        mockSessionRunRecords([CO_RUN_ID]);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.CloseSession('session-anon-2', anonUser, provider);

        expect(finalizeCoAgentRunMock).toHaveBeenCalledWith(CO_RUN_ID, null, anonUser, provider, true, null);
    });

    it('does not finalize when the session config has no run ids (target only)', async () => {
        const session = makeSessionEntity({
            ID: 'session-no-runs',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1' }),
        });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.CloseSession('session-no-runs', makeUser(), provider);

        expect(finalizeCoAgentRunMock).not.toHaveBeenCalled();
    });

    it('finalizes through an INJECTED RealtimeClientSessionService instance, not the default one', async () => {
        // Regression test for the wrong-instance leak: a caller (e.g. RealtimeClientSessionResolver)
        // that created the session's co-agent AIPromptRun through its OWN RealtimeClientSessionService
        // must have CloseSession finalize through that SAME instance — otherwise the service's internal
        // per-run write-chain cleanup (finalizePromptRun -> promptRunWriteChains.Delete) silently no-ops
        // on a throwaway instance while the real accumulated state on the caller's instance never clears.
        const injectedFinalizeMock = vi.fn(async () => undefined);
        const injectedService = { FinalizeCoAgentRun: injectedFinalizeMock } as unknown as ConstructorParameters<
            typeof SessionManager
        >[0];
        const session = makeSessionEntity({
            ID: 'session-injected',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager(injectedService);
        const user = makeUser();

        const ok = await mgr.CloseSession('session-injected', user, provider);

        expect(ok).toBe(true);
        // The finalize call landed on the INJECTED instance, never the module-default one.
        expect(injectedFinalizeMock).toHaveBeenCalledTimes(1);
        expect(injectedFinalizeMock).toHaveBeenCalledWith(CO_RUN_ID, PROMPT_RUN_ID, user, provider, true, null);
        expect(finalizeCoAgentRunMock).not.toHaveBeenCalled();
    });

    it('defaults to its own RealtimeClientSessionService instance when none is injected (back-compat)', async () => {
        const session = makeSessionEntity({
            ID: 'session-default-svc',
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
        });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager(); // no injection — e.g. SessionJanitor, telephony services
        const user = makeUser();

        const ok = await mgr.CloseSession('session-default-svc', user, provider);

        expect(ok).toBe(true);
        expect(finalizeCoAgentRunMock).toHaveBeenCalledWith(CO_RUN_ID, PROMPT_RUN_ID, user, provider, true, null);
    });

    it('stamps CloseReason = Explicit by default (untouched call sites get the right reason)', async () => {
        const session = makeSessionEntity({ ID: 'session-default', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-default', makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.CloseReason).toBe('Explicit');
        expect(mintSnapshotDeleteMock).toHaveBeenCalledWith('session-default');
    });

    it.each(['Janitor', 'Shutdown', 'Error', 'Explicit'] as const)(
        'stamps the supplied closeReason: %s',
        async (reason) => {
            const session = makeSessionEntity({ ID: `session-${reason}`, Status: 'Active' });
            const { provider } = makeProvider(() => session);
            const mgr = new SessionManager();

            const ok = await mgr.CloseSession(`session-${reason}`, makeUser(), provider, reason);

            expect(ok).toBe(true);
            expect(session.Status).toBe('Closed');
            expect(session.CloseReason).toBe(reason);
        },
    );

    describe('a TimeLimit close is verified against the stored deadline', () => {
        beforeEach(() => logStatusMock.mockClear());

        it('is downgraded to Explicit and logged when the stored deadline is far away', async () => {
            const deadline = new Date(Date.now() + 10 * 60_000).toISOString();
            const session = makeSessionEntity({ ID: 'session-far', Status: 'Active', Config_: JSON.stringify({ maxSessionDeadlineIso: deadline }) });
            const { provider } = makeProvider(() => session);

            const ok = await new SessionManager().CloseSession('session-far', makeUser(), provider, 'TimeLimit');

            expect(ok).toBe(true);
            expect(session.CloseReason).toBe('Explicit');
            const logged = logStatusMock.mock.calls.map((c) => String(c[0])).join('\n');
            expect(logged).toContain('session-far');
            expect(logged).toContain(deadline);
        });

        it('is stamped TimeLimit when the stored deadline has passed', async () => {
            const deadline = new Date(Date.now() - 1_000).toISOString();
            const session = makeSessionEntity({ ID: 'session-due', Status: 'Active', Config_: JSON.stringify({ maxSessionDeadlineIso: deadline }) });
            const { provider } = makeProvider(() => session);

            await new SessionManager().CloseSession('session-due', makeUser(), provider, 'TimeLimit');

            expect(session.CloseReason).toBe('TimeLimit');
            expect(logStatusMock).not.toHaveBeenCalled();
        });

        it('tells channel plugins the verified reason: Explicit for a downgraded claim, TimeLimit for a backed one', async () => {
            const far = makeSessionEntity({ ID: 'session-far2', Status: 'Active', Config_: JSON.stringify({ maxSessionDeadlineIso: new Date(Date.now() + 10 * 60_000).toISOString() }) });
            await new SessionManager().CloseSession('session-far2', makeUser(), makeProvider(() => far).provider, 'TimeLimit');
            expect(hostSessionClosedMock).toHaveBeenLastCalledWith('session-far2', 'Explicit');

            const due = makeSessionEntity({ ID: 'session-due2', Status: 'Active', Config_: JSON.stringify({ maxSessionDeadlineIso: new Date(Date.now() - 1_000).toISOString() }) });
            await new SessionManager().CloseSession('session-due2', makeUser(), makeProvider(() => due).provider, 'TimeLimit');
            expect(hostSessionClosedMock).toHaveBeenLastCalledWith('session-due2', 'TimeLimit');
        });

        it('is downgraded to Explicit when the session stores no deadline', async () => {
            const session = makeSessionEntity({ ID: 'session-none', Status: 'Active', Config_: null });
            const { provider } = makeProvider(() => session);

            await new SessionManager().CloseSession('session-none', makeUser(), provider, 'TimeLimit');

            expect(session.CloseReason).toBe('Explicit');
        });
    });

    it('does not overwrite the original CloseReason on an idempotent re-close', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Closed', CloseReason: 'Janitor' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-1', makeUser(), provider, 'Explicit');

        expect(ok).toBe(true);
        expect(session.CloseReason).toBe('Janitor'); // untouched — no save happened
        expect(session.Save).not.toHaveBeenCalled();
    });

    it('is idempotent — closing an already-Closed session is a no-op returning true', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Closed' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-1', makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.Save).not.toHaveBeenCalled();
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('returns false when the session cannot be loaded', async () => {
        const session = makeSessionEntity({ ID: 'missing', Load: vi.fn(async () => false) });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('missing', makeUser(), provider);
        expect(ok).toBe(false);
    });

    // #6462 review #37: a page-close beacon can land while the End mutation's close of the same session is still in
    // flight, through a DIFFERENT SessionManager instance (each resolver owns one). Both loads see `Active`, so before
    // the fix both ran the full close work and the later save overwrote CloseReason/ClosedAt.
    describe('overlapping closes of one session share a single close', () => {
        function makeVoiceSession(): FakeEntity {
            return makeSessionEntity({
                ID: 'session-overlap',
                Status: 'Active',
                Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }),
            });
        }

        it('runs the close work once and keeps the first close reason', async () => {
            mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
            // Each load hands out its own entity, as two requests reading the row do.
            const { provider, handedOut } = makeProvider(() => makeVoiceSession());

            const [first, second] = await Promise.all([
                new SessionManager().CloseSession('session-overlap', makeUser(), provider, 'Janitor'),
                new SessionManager().CloseSession('SESSION-OVERLAP', makeUser(), provider, 'Explicit'),
            ]);

            expect(first).toBe(true);
            expect(second).toBe(true);
            const saves = handedOut.filter((e) => (e.Save as ReturnType<typeof vi.fn>).mock.calls.length > 0);
            expect(saves).toHaveLength(1);
            expect(saves[0].CloseReason).toBe('Janitor');
            expect(finalizeCoAgentRunMock).toHaveBeenCalledTimes(1);
            expect(hostSessionClosedMock).toHaveBeenCalledTimes(1);
            expect(hostSessionClosedMock).toHaveBeenCalledWith('session-overlap', 'Janitor');
        });

        it('shares one close across spellings of the session ID that differ in case or padding', async () => {
            mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
            const { provider, handedOut } = makeProvider(() => makeVoiceSession());

            const results = await Promise.all([
                new SessionManager().CloseSession('session-overlap', makeUser(), provider, 'Janitor'),
                new SessionManager().CloseSession('  SESSION-OVERLAP ', makeUser(), provider, 'Explicit'),
            ]);

            expect(results).toEqual([true, true]);
            expect(handedOut.filter((e) => (e.Save as ReturnType<typeof vi.fn>).mock.calls.length > 0)).toHaveLength(1);
            expect(finalizeCoAgentRunMock).toHaveBeenCalledTimes(1);
        });

        it('a joined caller sees the shared close fail, and a later close runs afresh', async () => {
            const failing = makeSessionEntity({ ID: 'session-overlap', Status: 'Active', Save: vi.fn(async () => false) });
            const { provider: failingProvider } = makeProvider(() => failing);

            const results = await Promise.all([
                new SessionManager().CloseSession('session-overlap', makeUser(), failingProvider),
                new SessionManager().CloseSession('session-overlap', makeUser(), failingProvider),
            ]);
            expect(results).toEqual([false, false]);
            expect(failing.Save).toHaveBeenCalledTimes(1);

            // The finished close leaves nothing behind: the next close loads and saves again.
            const retry = makeSessionEntity({ ID: 'session-overlap', Status: 'Active' });
            const { provider } = makeProvider(() => retry);
            expect(await new SessionManager().CloseSession('session-overlap', makeUser(), provider)).toBe(true);
            expect(retry.Save).toHaveBeenCalledTimes(1);
        });
    });
});

describe('SessionManager.CloseSessionForEndedBridge (a bridged agent left its room)', () => {
    it.each([
        ['Explicit', 'Explicit'],
        ['HostEnded', 'Explicit'],
        ['Error', 'Error'],
        ['Janitor', 'Janitor'],
        ['Shutdown', 'Shutdown'],
    ] as const)('closes the session when its bridge ended with %s, stamping %s', async (bridgeReason, sessionReason) => {
        const session = makeSessionEntity({ ID: 'session-bridged', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSessionForEndedBridge('session-bridged', bridgeReason, makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.Status).toBe('Closed');
        expect(session.ClosedAt).toBeInstanceOf(Date);
        expect(session.CloseReason).toBe(sessionReason);
        // The same close the janitor runs: the channel plugins hear about it too.
        expect(hostSessionClosedMock).toHaveBeenCalledWith('session-bridged', sessionReason);
    });

    it('keeps the reason of a session something else closed first (the janitor, the user)', async () => {
        const session = makeSessionEntity({ ID: 'session-bridged', Status: 'Closed', CloseReason: 'Janitor' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSessionForEndedBridge('session-bridged', 'Explicit', makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.CloseReason).toBe('Janitor');
        expect(session.Save).not.toHaveBeenCalled();
    });

    it('never throws: a close that fails is reported as not closed, leaving the session to the janitor', async () => {
        const provider = {
            GetEntityObject: vi.fn(async () => {
                throw new Error('database unreachable');
            }),
        } as unknown as IMetadataProvider;
        const mgr = new SessionManager();

        await expect(mgr.CloseSessionForEndedBridge('session-bridged', 'Explicit', makeUser(), provider)).resolves.toBe(false);
    });
});

describe('SessionManager.CloseSessionForFailedStart (an agent that never joined its room)', () => {
    it('closes the session as Error, through the close the janitor runs', async () => {
        const session = makeSessionEntity({ ID: 'session-unstarted', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSessionForFailedStart('session-unstarted', makeUser(), provider);

        expect(ok).toBe(true);
        expect(session.Status).toBe('Closed');
        expect(session.ClosedAt).toBeInstanceOf(Date);
        expect(session.CloseReason).toBe('Error');
        expect(hostSessionClosedMock).toHaveBeenCalledWith('session-unstarted', 'Error');
    });

    it('never throws: a close that fails is reported as not closed, leaving the session to the janitor', async () => {
        const provider = {
            GetEntityObject: vi.fn(async () => {
                throw new Error('database unreachable');
            }),
        } as unknown as IMetadataProvider;
        const mgr = new SessionManager();

        await expect(mgr.CloseSessionForFailedStart('session-unstarted', makeUser(), provider)).resolves.toBe(false);
    });
});

describe('SessionManager.Heartbeat', () => {
    it('coalesces writes within the min interval (one write, not two)', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();
        const user = makeUser();

        const first = await mgr.Heartbeat('session-1', user, provider);
        const second = await mgr.Heartbeat('session-1', user, provider);

        expect(first).toBe(true);
        expect(second).toBe(true);
        // First call forces a write (no cached timestamp); second is coalesced.
        expect(session.Save).toHaveBeenCalledTimes(1);
    });

    it('reactivates an Idle session to Active on the first heartbeat', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Idle' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.Heartbeat('session-1', makeUser(), provider);
        expect(session.Status).toBe('Active');
    });

    it('does not reactivate a Closed session (returns false)', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Closed' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.Heartbeat('session-1', makeUser(), provider);
        expect(ok).toBe(false);
        expect(session.Save).not.toHaveBeenCalled();
    });
});

describe('SessionManager.CloseSession — recording assembly (#5294)', () => {
    it('CloseSession of a recorded session asks for its assembly now (the hidden-tab deferral ends with the call)', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active', RecordingStartedAt: new Date(0) });
        const { provider } = makeProvider(() => session);
        await new SessionManager().CloseSession('session-1', makeUser(), provider);
        expect(scheduleAssemblyMock).toHaveBeenCalledWith('session-1', 0, false);
    });

    it('CloseSession of a session that was not recorded asks for no assembly', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active', RecordingStartedAt: null });
        const { provider } = makeProvider(() => session);
        await new SessionManager().CloseSession('session-1', makeUser(), provider);
        expect(scheduleAssemblyMock).not.toHaveBeenCalled();
    });
});

describe('SessionManager.Heartbeat — the session\'s co-agent run stays alive', () => {
    beforeEach(() => {
        keepCoAgentRunAliveMock.mockClear();
    });

    it('keeps the co-agent run alive for the run watchdog on each persisted heartbeat', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active', Config_: JSON.stringify({ coAgentRunID: CO_RUN_ID, promptRunID: PROMPT_RUN_ID }) });
        mockSessionRunRecords([CO_RUN_ID], PROMPT_RUN_ID);
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.Heartbeat('session-1', makeUser(), provider);
        await mgr.Heartbeat('session-1', makeUser(), provider); // coalesced: no write, no re-registration

        expect(keepCoAgentRunAliveMock).toHaveBeenCalledOnce();
        expect(keepCoAgentRunAliveMock.mock.calls[0][0]).toBe(CO_RUN_ID);
        expect(keepCoAgentRunAliveMock.mock.calls[0][1]).toBe(provider);
    });

    it('does nothing for a closed session, and passes no run for a session without one', async () => {
        const closed = makeSessionEntity({ ID: 'session-closed', Status: 'Closed', Config_: JSON.stringify({ coAgentRunID: 'co-run-1' }) });
        await new SessionManager().Heartbeat('session-closed', makeUser(), makeProvider(() => closed).provider);
        expect(keepCoAgentRunAliveMock).not.toHaveBeenCalled();

        const workspace = makeSessionEntity({ ID: 'session-2', Status: 'Active', Config_: null });
        await new SessionManager().Heartbeat('session-2', makeUser(), makeProvider(() => workspace).provider);
        expect(keepCoAgentRunAliveMock.mock.calls[0][0]).toBeUndefined();
    });
});

describe('SessionManager.Heartbeat — bounded heartbeatLastWrite (Round 11 memory-leak fix)', () => {
    // Regression coverage: heartbeatLastWrite used to be a plain, unbounded `Map`. SessionManager
    // is constructed fresh by every resolver that needs one (AgentSessionResolver,
    // RealtimeClientSessionResolver, RealtimeBridgeResolver) plus SessionJanitor's own instance, so
    // each is itself a process-lifetime singleton with its own copy of the map. A session's
    // heartbeats land through one resolver's instance, but the overwhelmingly common close path —
    // a crashed tab, a dropped connection, anything that never round-trips an explicit close
    // mutation — is reconciled by SessionJanitor's sweeps through ITS OWN SessionManager, which
    // never touches the originating instance's map, so the entry was never deleted. The fix bounds
    // the map with MJLruCache(maxSize 5_000, ttlMs 4h) so that scenario is capped instead of
    // growing forever.

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('forces a fresh write once the 4h TTL elapses, even though CloseSession never ran on this instance', async () => {
        const session = makeSessionEntity({ ID: 'session-ttl', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();
        const user = makeUser();

        const first = await mgr.Heartbeat('session-ttl', user, provider);
        expect(first).toBe(true);
        expect(session.Save).toHaveBeenCalledTimes(1);

        // Still within the coalescing window — no second write.
        const second = await mgr.Heartbeat('session-ttl', user, provider);
        expect(second).toBe(true);
        expect(session.Save).toHaveBeenCalledTimes(1);

        // Advance past the cache's 4h TTL backstop (well beyond the 3s coalescing window too).
        vi.advanceTimersByTime(4 * 60 * 60 * 1000 + 1);

        const third = await mgr.Heartbeat('session-ttl', user, provider);
        expect(third).toBe(true);
        // The TTL-expired entry forces a write again, exactly as a never-before-seen session would —
        // proving the cache entry does not live forever when nothing on this instance ever calls
        // CloseSession for it.
        expect(session.Save).toHaveBeenCalledTimes(2);
    });

    it('is backed by a bounded MJLruCache, not a plain unbounded Map (structural regression guard)', () => {
        const mgr = new SessionManager();
        const internal = (mgr as unknown as { heartbeatLastWrite: { MaxSize: number; Size: number } })
            .heartbeatLastWrite;
        expect(internal.MaxSize).toBe(5_000);
        expect(internal.Size).toBe(0);
    });
});

describe('SessionManager.MarkIdle', () => {
    it('transitions Active → Idle', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.MarkIdle('session-1', makeUser(), provider);
        expect(ok).toBe(true);
        expect(session.Status).toBe('Idle');
    });

    it('is a no-op for an already-Idle session', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Idle' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.MarkIdle('session-1', makeUser(), provider);
        expect(ok).toBe(true);
        expect(session.Save).not.toHaveBeenCalled();
    });
});

describe('SessionManager — server-side channel plugin lifecycle notifications', () => {
    it('CreateSession without CollectInitialContextNotes omits SendContextNote so plugins accurately see no sink and missing-sink diagnostics fire', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const session = makeSessionEntity({ ID: 'session-new', AgentID: 'agent-1', UserID: 'user-1' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.CreateSession(
            { agentID: 'agent-1', userID: 'user-1', conversationID: 'conv-existing' },
            makeUser(),
            provider,
        );

        expect(hostSessionStartedMock).toHaveBeenCalledTimes(1);
        const [ctx, user, prov] = hostSessionStartedMock.mock.calls[0] as unknown[];
        expect(ctx).toEqual({
            AgentSessionID: 'session-new',
            AgentID: 'agent-1',
            UserID: 'user-1',
            ConversationID: 'conv-existing',
            // Verbatim per-session config blob handed to data-aware channels; null when unset.
            AgentSessionConfig: null,
        });
        expect((ctx as { SendContextNote?: unknown }).SendContextNote).toBeUndefined();
        expect((user as { ID: string }).ID).toBe('user-1');
        expect(prov).toBe(provider);
    });

    it('CreateSession with CollectInitialContextNotes wires a startup-only SendContextNote sink that warns if invoked after startup finishes', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const session = makeSessionEntity({ ID: 'session-media', AgentID: 'agent-media-1', UserID: 'user-1' });
        const { provider } = makeProvider(() => session);
        let capturedSink: ((text: string, options?: { StateKey?: string }) => void) | undefined;
        hostSessionStartedMock.mockImplementationOnce(async (ctx: { SendContextNote?: (text: string, options?: { StateKey?: string }) => void }) => {
            capturedSink = ctx.SendContextNote;
            // Accepted cleanly while OnSessionStarted is running (collected by RealtimeChannelServerHost).
            capturedSink?.('[media-library] 1. "Architecture Diagram" (image) fileId: file-123', { StateKey: 'agent-media-kit' });
        });
        const mgr = new SessionManager();

        await mgr.CreateSession(
            {
                agentID: 'agent-media-1',
                userID: 'user-1',
                conversationID: 'conv-existing',
                CollectInitialContextNotes: true,
            },
            makeUser(),
            provider,
        );

        expect(capturedSink).toBeTypeOf('function');
        expect(logWarningMock).not.toHaveBeenCalled();

        // Any call AFTER OnSessionStarted returned must emit a clear diagnostic warning naming session + agent.
        capturedSink?.('[late] mid-session update');
        expect(logWarningMock).toHaveBeenCalledTimes(1);
        const warningMessage = String(logWarningMock.mock.calls[0]?.[0] ?? '');
        expect(warningMessage).toContain('session-media');
        expect(warningMessage).toContain('agent-media-1');
        expect(warningMessage).toContain('SendContextNote');
    });

    it('CreateSession does NOT notify the host when the session save fails (no half-open plugins)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        const session = makeSessionEntity({ UserID: 'user-1', Save: vi.fn(async () => false) });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await expect(
            mgr.CreateSession({ agentID: 'agent-1', userID: 'user-1', conversationID: 'conv-1' }, makeUser(), provider),
        ).rejects.toThrow();
        expect(hostSessionStartedMock).not.toHaveBeenCalled();
    });

    it('a throwing host start notification never breaks session creation (best-effort)', async () => {
        hasPermissionMock.mockResolvedValue(true);
        hostSessionStartedMock.mockRejectedValue(new Error('plugin layer boom'));
        const session = makeSessionEntity({ ID: 'session-new', UserID: 'user-1' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const result = await mgr.CreateSession(
            { agentID: 'agent-1', userID: 'user-1', conversationID: 'conv-1' },
            makeUser(),
            provider,
        );
        expect(result.ID).toBe('session-new');
    });

    it('CloseSession notifies the host with the stamped close reason (janitor provenance included)', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        await mgr.CloseSession('session-1', makeUser(), provider, 'Janitor');

        expect(hostSessionClosedMock).toHaveBeenCalledTimes(1);
        expect(hostSessionClosedMock).toHaveBeenCalledWith('session-1', 'Janitor');
    });

    it('an idempotent re-close still notifies the host with the ORIGINAL close reason (race cleanup)', async () => {
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Closed', CloseReason: 'Explicit' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-1', makeUser(), provider, 'Janitor');

        expect(ok).toBe(true);
        expect(session.Save).not.toHaveBeenCalled(); // still a DB no-op
        expect(hostSessionClosedMock).toHaveBeenCalledWith('session-1', 'Explicit');
    });

    it('a throwing host close notification never breaks session close (best-effort)', async () => {
        hostSessionClosedMock.mockRejectedValue(new Error('plugin layer boom'));
        const session = makeSessionEntity({ ID: 'session-1', Status: 'Active' });
        const { provider } = makeProvider(() => session);
        const mgr = new SessionManager();

        const ok = await mgr.CloseSession('session-1', makeUser(), provider);
        expect(ok).toBe(true);
        expect(session.Status).toBe('Closed');
    });
});

// A session's Config is writable by its owner (generic CRUD on MJ: AI Agent Sessions), so the run
// ids in it are acted on only when they are UUIDs of records that belong to the session.
describe('SessionManager — run ids in the owner-writable session Config', () => {
    const SESSION_ID = 'c3c3c3c3-1000-4000-8000-000000000001';
    const FOREIGN_RUN_ID = 'c3c3c3c3-1000-4000-8000-0000000000f1';
    const FOREIGN_PROMPT_RUN_ID = 'c3c3c3c3-1000-4000-8000-0000000000f2';
    const FOREIGN_STEP_ID = 'c3c3c3c3-1000-4000-8000-0000000000f3';
    /** Harmless text that is not a UUID and would change the meaning of a quoted filter. */
    const NOT_A_UUID = "x' OR '1'='1";

    function issuedFilters(): string[] {
        return runViewMock.mock.calls.map(([params]) => (params as { ExtraFilter?: string }).ExtraFilter ?? '');
    }

    beforeEach(() => {
        keepCoAgentRunAliveMock.mockClear();
    });

    it('CloseSession does not finalize run ids that are not records of the session', async () => {
        const session = makeSessionEntity({
            ID: SESSION_ID,
            Status: 'Active',
            Config_: JSON.stringify({
                targetAgentID: 't1',
                coAgentRunID: FOREIGN_RUN_ID,
                promptRunID: FOREIGN_PROMPT_RUN_ID,
                coAgentRunStepID: FOREIGN_STEP_ID,
            }),
        });
        const { provider } = makeProvider(() => session);

        await new SessionManager().CloseSession(SESSION_ID, makeUser(), provider);

        expect(finalizeCoAgentRunMock).not.toHaveBeenCalled();
    });

    it('CloseSession does not finalize run ids that are not UUIDs, and never puts them in a filter', async () => {
        const session = makeSessionEntity({
            ID: SESSION_ID,
            Status: 'Active',
            Config_: JSON.stringify({ targetAgentID: 't1', coAgentRunID: NOT_A_UUID, promptRunID: NOT_A_UUID }),
        });
        const { provider } = makeProvider(() => session);

        await new SessionManager().CloseSession(SESSION_ID, makeUser(), provider);

        expect(finalizeCoAgentRunMock).not.toHaveBeenCalled();
        expect(issuedFilters().filter((f) => f.includes(NOT_A_UUID))).toEqual([]);
    });

    it('Heartbeat does not keep alive a run that is not a record of the session', async () => {
        const session = makeSessionEntity({ ID: SESSION_ID, Status: 'Active', Config_: JSON.stringify({ coAgentRunID: FOREIGN_RUN_ID }) });
        const { provider } = makeProvider(() => session);

        await new SessionManager().Heartbeat(SESSION_ID, makeUser(), provider);

        expect(keepCoAgentRunAliveMock).toHaveBeenCalledOnce();
        expect(keepCoAgentRunAliveMock.mock.calls[0][0]).toBeUndefined();
    });
});
