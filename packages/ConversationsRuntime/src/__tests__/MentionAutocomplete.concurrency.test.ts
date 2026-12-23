import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

const hoisted = vi.hoisted(() => ({
    readableAgents: [] as Array<Record<string, unknown>>,
    skills: [] as Array<Record<string, unknown>>,
    hasAgentPermission: vi.fn(),
    getAccessibleSkills: vi.fn(),
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get ReadableAgents() {
                return hoisted.readableAgents;
            },
            get Skills() {
                return hoisted.skills;
            },
            GetAgentConfigurationPresets: vi.fn().mockReturnValue([]),
            GetSkillsForAgent: vi.fn().mockReturnValue([]),
        },
    },
    AIAgentPermissionHelper: {
        HasPermission: (...args: unknown[]) => hoisted.hasAgentPermission(...args),
    },
    AISkillPermissionHelper: {
        GetAccessibleSkills: (...args: unknown[]) => hoisted.getAccessibleSkills(...args),
    },
}));

vi.mock('@memberjunction/core', () => ({
    BaseEntity: { BaseEventCode: 'BaseEntityEvent' },
    Metadata: class {
        public static Provider = { Entities: [] };
        public Entities = [];
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    QueryEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Queries: [],
        },
    },
    UserInfoEngine: {
        Instance: {
            GetSetting: vi.fn().mockReturnValue(undefined),
        },
    },
}));

import { MentionAutocomplete } from '../mentions/MentionAutocomplete';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

const USER_1 = { ID: 'user-1', Name: 'User One', Email: 'u1@example.com' } as UserInfo;
const USER_2 = { ID: 'user-2', Name: 'User Two', Email: 'u2@example.com' } as UserInfo;

const AGENT_A = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Agent A',
    Status: 'Active',
    ParentID: null,
    InvocationMode: 'Any',
    InstantiationMode: 'Optional',
    IsRestricted: false,
};
const AGENT_B = {
    ID: '22222222-2222-2222-2222-222222222222',
    Name: 'Agent B',
    Status: 'Active',
    ParentID: null,
    InvocationMode: 'Any',
    InstantiationMode: 'Optional',
    IsRestricted: false,
};

const SKILL_A = {
    ID: '33333333-3333-3333-3333-333333333333',
    Name: 'Skill A',
    Status: 'Active',
};
const SKILL_B = {
    ID: '44444444-4444-4444-4444-444444444444',
    Name: 'Skill B',
    Status: 'Active',
};

function resetEngine(engine: MentionAutocomplete): void {
    const priv = engine as unknown as {
        isInitialized: boolean;
        initializationPromise: Promise<void> | null;
        agentsCache: unknown[];
        restrictedAgentsCache: unknown[];
        skillsCache: unknown[];
        usersCache: unknown[];
        entitiesCache: unknown[];
        queriesCache: unknown[];
        currentUser: UserInfo | undefined;
        provider: unknown;
        pendingAgentSync: boolean;
        pendingSkillSync: boolean;
    };
    priv.isInitialized = false;
    priv.initializationPromise = null;
    priv.agentsCache = [];
    priv.restrictedAgentsCache = [];
    priv.skillsCache = [];
    priv.usersCache = [];
    priv.entitiesCache = [];
    priv.queriesCache = [];
    priv.currentUser = undefined;
    priv.provider = undefined;
    priv.pendingAgentSync = false;
    priv.pendingSkillSync = false;
}

describe('MentionAutocomplete concurrency and generation guards', () => {
    let engine: MentionAutocomplete;

    beforeEach(() => {
        hoisted.readableAgents = [AGENT_A, AGENT_B];
        hoisted.skills = [SKILL_A, SKILL_B];
        hoisted.hasAgentPermission.mockReset();
        hoisted.getAccessibleSkills.mockReset();
        engine = MentionAutocomplete.Instance;
        resetEngine(engine);
    });

    it('prevents an older initialize() from breaking a newer Refresh() lock or setting isInitialized early', async () => {
        const user1Gate = createDeferred<void>();
        const user2Gate = createDeferred<void>();

        hoisted.hasAgentPermission.mockImplementation(async (agentId: string, user: UserInfo) => {
            if (user.ID === USER_1.ID) {
                await user1Gate.promise;
                return agentId === AGENT_A.ID;
            }
            await user2Gate.promise;
            return agentId === AGENT_B.ID;
        });
        hoisted.getAccessibleSkills.mockImplementation(async (user: UserInfo) =>
            user.ID === USER_1.ID ? [SKILL_A] : [SKILL_B]
        );

        const init1 = engine.initialize(USER_1);
        await Promise.resolve();

        const refresh2 = engine.Refresh(USER_2);
        await Promise.resolve();

        // Older initialize() finishes its own load first while Refresh(USER_2) is still in flight
        user1Gate.resolve();
        await new Promise((r) => setTimeout(r, 0));

        expect(engine.IsInitialized).toBe(false);
        const priv = engine as unknown as { initializationPromise: Promise<void> | null };
        expect(priv.initializationPromise).not.toBeNull();

        user2Gate.resolve();
        await Promise.all([init1, refresh2]);

        expect(engine.IsInitialized).toBe(true);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
        expect(engine.GetSuggestions('', true, '/').map((s) => s.name)).toEqual(['Skill B']);
    });

    it('prevents an older initialize() finishing after a newer Refresh() from overwriting caches', async () => {
        const user1Gate = createDeferred<void>();

        hoisted.hasAgentPermission.mockImplementation(async (agentId: string, user: UserInfo) => {
            if (user.ID === USER_1.ID) {
                await user1Gate.promise;
                return agentId === AGENT_A.ID;
            }
            return agentId === AGENT_B.ID;
        });
        hoisted.getAccessibleSkills.mockImplementation(async (user: UserInfo) =>
            user.ID === USER_1.ID ? [SKILL_A] : [SKILL_B]
        );

        const init1 = engine.initialize(USER_1);
        await Promise.resolve();

        await engine.Refresh(USER_2);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
        expect(engine.GetSuggestions('', true, '/').map((s) => s.name)).toEqual(['Skill B']);

        user1Gate.resolve();
        await init1;

        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
        expect(engine.GetSuggestions('', true, '/').map((s) => s.name)).toEqual(['Skill B']);
    });

    it('prevents a stale flushAutoSync() finishing after Refresh() from overwriting caches', async () => {
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string, user: UserInfo) =>
            user.ID === USER_1.ID ? agentId === AGENT_A.ID : agentId === AGENT_B.ID
        );
        hoisted.getAccessibleSkills.mockImplementation(async (user: UserInfo) =>
            user.ID === USER_1.ID ? [SKILL_A] : [SKILL_B]
        );

        await engine.initialize(USER_1);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent A']);

        const staleAutoSyncGate = createDeferred<void>();
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string, user: UserInfo) => {
            if (user.ID === USER_1.ID) {
                await staleAutoSyncGate.promise;
                return agentId === AGENT_A.ID;
            }
            return agentId === AGENT_B.ID;
        });

        const priv = engine as unknown as {
            pendingAgentSync: boolean;
            flushAutoSync: () => Promise<void>;
        };
        priv.pendingAgentSync = true;
        const staleSync = priv.flushAutoSync();
        await Promise.resolve();

        await engine.Refresh(USER_2);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);

        staleAutoSyncGate.resolve();
        await staleSync;

        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
    });

    it('prevents an older overlapping flushAutoSync() from overwriting a newer flushAutoSync()', async () => {
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string) => agentId === AGENT_A.ID);
        hoisted.getAccessibleSkills.mockResolvedValue([SKILL_A]);

        await engine.initialize(USER_1);

        const sync1Gate = createDeferred<void>();
        let gateFirstCall = true;
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string) => {
            if (gateFirstCall) {
                gateFirstCall = false;
                await sync1Gate.promise;
                return agentId === AGENT_A.ID;
            }
            return agentId === AGENT_B.ID;
        });

        const priv = engine as unknown as {
            pendingAgentSync: boolean;
            flushAutoSync: () => Promise<void>;
        };

        priv.pendingAgentSync = true;
        const sync1 = priv.flushAutoSync();
        await Promise.resolve();

        priv.pendingAgentSync = true;
        const sync2 = priv.flushAutoSync();
        await sync2;
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);

        // Switch mock back to Agent A before releasing sync1 so its remaining checks would produce Agent A
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string) => agentId === AGENT_A.ID);
        sync1Gate.resolve();
        await sync1;
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
    });

    it('does not leave stale prior-user agentsCache when flushAutoSync starts during Refresh() and Refresh() finishes first', async () => {
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string, user: UserInfo) =>
            user.ID === USER_1.ID ? agentId === AGENT_A.ID : agentId === AGENT_B.ID
        );
        hoisted.getAccessibleSkills.mockImplementation(async (user: UserInfo) =>
            user.ID === USER_1.ID ? [SKILL_A] : [SKILL_B]
        );

        await engine.initialize(USER_1);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent A']);

        const refreshGate = createDeferred<void>();
        const autoSyncGate = createDeferred<void>();
        let callCount = 0;
        hoisted.hasAgentPermission.mockImplementation(async (agentId: string) => {
            const idx = callCount++;
            if (idx === 0) {
                await refreshGate.promise;
                return agentId === AGENT_B.ID;
            }
            if (idx === 1) {
                await autoSyncGate.promise;
                return agentId === AGENT_B.ID;
            }
            return agentId === AGENT_B.ID;
        });

        const refresh2 = engine.Refresh(USER_2);
        await Promise.resolve();

        // Auto-sync starts while Refresh(USER_2) is still in flight
        const priv = engine as unknown as {
            pendingAgentSync: boolean;
            flushAutoSync: () => Promise<void>;
        };
        priv.pendingAgentSync = true;
        const autoSync = priv.flushAutoSync();
        await Promise.resolve();

        // Refresh(USER_2) finishes before autoSync
        refreshGate.resolve();
        await refresh2;

        expect(engine.IsInitialized).toBe(true);
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);

        autoSyncGate.resolve();
        await autoSync;
        expect(engine.GetAvailableAgents().map((a) => a.Name)).toEqual(['Agent B']);
    });

    it('initialize() resolves only once agents are loaded when Refresh() supersedes it', async () => {
        const firstGate = createDeferred<void>();
        const refreshGate = createDeferred<void>();
        let gate = firstGate;
        hoisted.hasAgentPermission.mockImplementation(async () => {
            await gate.promise;
            return true;
        });
        hoisted.getAccessibleSkills.mockResolvedValue([SKILL_A]);

        const agentCounts: number[] = [];
        const recordAgentCount = () => agentCounts.push(engine.GetAvailableAgents().length);
        const first = engine.initialize(USER_1).then(recordAgentCount);
        const joined = engine.initialize(USER_1).then(recordAgentCount);
        await new Promise((r) => setTimeout(r, 0));

        gate = refreshGate;
        const refresh = engine.Refresh(USER_1);
        await new Promise((r) => setTimeout(r, 0));

        firstGate.resolve();
        await new Promise((r) => setTimeout(r, 0));
        refreshGate.resolve();
        await Promise.all([first, joined, refresh]);

        expect(agentCounts).toEqual([2, 2]);
    });
});
