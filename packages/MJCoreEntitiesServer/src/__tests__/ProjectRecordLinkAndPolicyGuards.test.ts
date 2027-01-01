import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = {
    isSystem: false,
    activeAgentId: null as string | null,
    effectivePermission: 'Edit' as 'Owner' | 'Edit' | 'View' | 'None',
    policyOwnerById: new Map<string, string>(),
    targetCanRead: true,
    targetRows: [{ ID: 'rec-1' }] as Array<Record<string, unknown>>,
};

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        WellKnownUserSource: {
            Instance: {
                IsSystemUser: () => mockState.isSystem,
            },
        },
        RunView: {
            FromMetadataProvider: () => ({
                RunView: async () => ({
                    Success: true,
                    Results: mockState.targetRows,
                }),
            }),
        },
    };
});

vi.mock('@memberjunction/ai-core-plus', () => ({
    AgentUserPolicyEngine: {
        Instance: {
            GetActiveExecutingAgentID: () => mockState.activeAgentId,
        },
    },
}));

vi.mock('@memberjunction/core-entities', () => {
    class StubLinkEntity {
        public IsSaved = false;
        public ProjectID = 'proj-1';
        public EntityID = 'ent-1';
        public RecordID = 'rec-1';
        public AddedByUserID: string | null = null;
        public ContextCurrentUser: { ID: string; Type?: string } | null = null;
        public ProviderToUse: unknown = null;
        public Fields = new Map<string, { Dirty: boolean; OldValue?: unknown; Value?: unknown }>();
        public Results: Array<{ Success: boolean; Message: string }> = [];
        public SuperSaveCalled = 0;
        public SuperDeleteCalled = 0;

        public GetFieldByName(name: string) {
            return this.Fields.get(name) ?? null;
        }
        public RegisterResultHistoryEntry(entry: { Success: boolean; Message: string }) {
            this.Results.push(entry);
        }
        public get LatestResult() {
            return this.Results[this.Results.length - 1];
        }
        public async Save() {
            this.SuperSaveCalled++;
            return true;
        }
        public async Delete() {
            this.SuperDeleteCalled++;
            return true;
        }
    }

    class StubPolicyProjectEntity {
        public IsSaved = false;
        public AIAgentUserPolicyID = 'pol-1';
        public ProjectID = 'proj-1';
        public ContextCurrentUser: { ID: string; Type?: string } | null = null;
        public ProviderToUse: unknown = null;
        public Fields = new Map<string, { Dirty: boolean; OldValue?: unknown; Value?: unknown }>();
        public Results: Array<{ Success: boolean; Message: string }> = [];
        public SuperSaveCalled = 0;
        public SuperDeleteCalled = 0;

        public GetFieldByName(name: string) {
            return this.Fields.get(name) ?? null;
        }
        public RegisterResultHistoryEntry(entry: { Success: boolean; Message: string }) {
            this.Results.push(entry);
        }
        public get LatestResult() {
            return this.Results[this.Results.length - 1];
        }
        public async Save() {
            this.SuperSaveCalled++;
            return true;
        }
        public async Delete() {
            this.SuperDeleteCalled++;
            return true;
        }
    }

    return {
        MJProjectRecordLinkEntity: StubLinkEntity,
        MJAIAgentUserPolicyProjectEntity: StubPolicyProjectEntity,
        ProjectHubEngine: {
            Instance: {
                GetEffectiveProjectPermission: async () => mockState.effectivePermission,
            },
        },
    };
});

import { MJProjectRecordLinkEntityServer } from '../custom/MJProjectRecordLinkEntityServer.server';
import { MJAIAgentUserPolicyProjectEntityServer } from '../custom/MJAIAgentUserPolicyProjectEntityServer.server';

function makeProvider() {
    return {
        CurrentUser: null,
        Entities: [
            {
                ID: 'ent-1',
                Name: 'MJ: User Views',
                PrimaryKeys: [{ Name: 'ID', NeedsQuotes: true }],
                FirstPrimaryKey: { Name: 'ID', NeedsQuotes: true },
                GetUserPermisions: () => ({ CanRead: mockState.targetCanRead }),
            },
        ],
        GetEntityObject: async (entityName: string) => {
            if (entityName === 'MJ: Projects') {
                return {
                    ID: '',
                    Load: async (id: string) => {
                        return id === 'proj-1' || id === 'proj-2';
                    },
                };
            }
            if (entityName === 'MJ: AI Agent User Policies') {
                return {
                    UserID: '',
                    async Load(id: string) {
                        const owner = mockState.policyOwnerById.get(id);
                        if (!owner) return false;
                        this.UserID = owner;
                        return true;
                    },
                };
            }
            throw new Error(`Unexpected entity ${entityName}`);
        },
    };
}

describe('MJProjectRecordLinkEntityServer security guard', () => {
    beforeEach(() => {
        mockState.isSystem = false;
        mockState.activeAgentId = null;
        mockState.effectivePermission = 'Edit';
        mockState.targetCanRead = true;
        mockState.targetRows = [{ ID: 'rec-1' }];
    });

    it('fails closed when contextUser or provider is missing', async () => {
        const entity = new MJProjectRecordLinkEntityServer();
        expect(await entity.Save()).toBe(false);
        expect(await entity.Delete()).toBe(false);
        expect((entity as unknown as { SuperSaveCalled: number }).SuperSaveCalled).toBe(0);
    });

    it('forces AddedByUserID to contextUser.ID on create and rejects mutation on update', async () => {
        const entity = new MJProjectRecordLinkEntityServer();
        const stub = entity as unknown as {
            IsSaved: boolean;
            ContextCurrentUser: { ID: string; Type: string };
            ProviderToUse: unknown;
            Fields: Map<string, { Dirty: boolean; OldValue?: unknown; Value?: unknown }>;
            AddedByUserID: string | null;
        };
        stub.ContextCurrentUser = { ID: 'user-a', Type: 'User' };
        stub.ProviderToUse = makeProvider();
        stub.AddedByUserID = 'spoofed-user';

        expect(await entity.Save()).toBe(true);
        expect(stub.AddedByUserID).toBe('user-a');

        stub.IsSaved = true;
        stub.AddedByUserID = 'user-b';
        stub.Fields.set('AddedByUserID', { Dirty: true, OldValue: 'user-a', Value: 'user-b' });
        expect(await entity.Save()).toBe(false);
    });

    it('denies Save and Delete when caller only has View access to the project', async () => {
        mockState.effectivePermission = 'View';
        const entity = new MJProjectRecordLinkEntityServer();
        const stub = entity as unknown as {
            ContextCurrentUser: { ID: string; Type: string };
            ProviderToUse: unknown;
        };
        stub.ContextCurrentUser = { ID: 'user-a', Type: 'User' };
        stub.ProviderToUse = makeProvider();

        expect(await entity.Save()).toBe(false);
        expect(await entity.Delete()).toBe(false);
    });

    it('denies Save when caller cannot read the target record', async () => {
        mockState.targetRows = [];
        const entity = new MJProjectRecordLinkEntityServer();
        const stub = entity as unknown as {
            ContextCurrentUser: { ID: string; Type: string };
            ProviderToUse: unknown;
        };
        stub.ContextCurrentUser = { ID: 'user-a', Type: 'User' };
        stub.ProviderToUse = makeProvider();

        expect(await entity.Save()).toBe(false);
    });

    it('allows System user to bypass interactive user checks', async () => {
        mockState.isSystem = true;
        const entity = new MJProjectRecordLinkEntityServer();
        expect(await entity.Save()).toBe(true);
        expect(await entity.Delete()).toBe(true);
    });
});

describe('MJAIAgentUserPolicyProjectEntityServer security guard', () => {
    beforeEach(() => {
        mockState.isSystem = false;
        mockState.activeAgentId = null;
        mockState.policyOwnerById = new Map([
            ['pol-1', 'user-a'],
            ['pol-2', 'user-b'],
        ]);
    });

    it('fails closed when contextUser or provider is missing', async () => {
        const entity = new MJAIAgentUserPolicyProjectEntityServer();
        expect(await entity.Save()).toBe(false);
        expect(await entity.Delete()).toBe(false);
    });

    it('blocks executing agents from mutating or deleting their own project scope rows', async () => {
        mockState.activeAgentId = 'agent-cos';
        const entity = new MJAIAgentUserPolicyProjectEntityServer();
        const stub = entity as unknown as {
            ContextCurrentUser: { ID: string; Type: string };
            ProviderToUse: unknown;
        };
        stub.ContextCurrentUser = { ID: 'user-a', Type: 'User' };
        stub.ProviderToUse = makeProvider();

        expect(await entity.Save()).toBe(false);
        expect(await entity.Delete()).toBe(false);
    });

    it('allows owning user and denies another user modifying policy project rows', async () => {
        const entity = new MJAIAgentUserPolicyProjectEntityServer();
        const stub = entity as unknown as {
            AIAgentUserPolicyID: string;
            ContextCurrentUser: { ID: string; Type: string };
            ProviderToUse: unknown;
        };
        stub.ProviderToUse = makeProvider();
        stub.AIAgentUserPolicyID = 'pol-1';

        stub.ContextCurrentUser = { ID: 'user-a', Type: 'User' };
        expect(await entity.Save()).toBe(true);
        expect(await entity.Delete()).toBe(true);

        stub.ContextCurrentUser = { ID: 'user-b', Type: 'User' };
        expect(await entity.Save()).toBe(false);
        expect(await entity.Delete()).toBe(false);
    });
});
