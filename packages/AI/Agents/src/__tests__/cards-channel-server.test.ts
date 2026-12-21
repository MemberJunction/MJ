import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    CARDS_CHANNEL_KEY,
    CARDS_CHANNEL_SERVER_PLUGIN_CLASS,
    CreateEmptyCardsChannelState,
    UpsertRealtimeCard,
} from '@memberjunction/ai-core-plus';
import { RunView, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CardsChannelServer,
    LoadCardsChannelServer,
    ValidateRealtimeCardEntityLinks,
} from '../realtime/cards-channel-server';
import { RealtimeSessionProvenanceRegistry } from '../realtime/realtime-session-provenance';

function makeMockEntityInfo(name: string, canRead: boolean, pkFieldName = 'ID'): EntityInfo {
    const pkField = {
        Name: pkFieldName,
        NeedsQuotes: true,
        Type: 'uniqueidentifier',
    };
    return {
        Name: name,
        PrimaryKeys: [pkField],
        FirstPrimaryKey: pkField,
        GetUserPermisions: vi.fn(() => ({
            CanRead: canRead,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        })),
    } as unknown as EntityInfo;
}

function makeMockProvider(entities: Record<string, EntityInfo>): IMetadataProvider {
    return {
        EntityByName: vi.fn((name: string) => {
            const key = name.trim().toLowerCase();
            return Object.entries(entities).find(([k]) => k.toLowerCase() === key)?.[1];
        }),
    } as unknown as IMetadataProvider;
}

const mockUser = { ID: 'user-1111', Name: 'Alice', Email: 'alice@example.com' } as unknown as UserInfo;

describe('RealtimeSessionProvenanceRegistry & CardsChannelServer', () => {
    const sessionID = '11111111-2222-3333-4444-555555555555';

    beforeEach(() => {
        LoadCardsChannelServer();
        RealtimeSessionProvenanceRegistry.Instance.ClearSession(sessionID);
    });

    afterEach(() => {
        RealtimeSessionProvenanceRegistry.Instance.ClearSession(sessionID);
        vi.restoreAllMocks();
    });

    it('tracks provenance from AppContext, tool outputs, and clears deterministically on Dispose', () => {
        const reg = RealtimeSessionProvenanceRegistry.Instance;
        reg.RecordFromAppContext(sessionID, {
            App: { Name: 'CRM', Description: 'CRM' },
            ActiveNavItem: { Name: 'Accounts' },
            OtherNavItems: [],
            User: { Name: 'Alice', Roles: ['User'] },
            View: {
                Selection: {
                    EntityName: 'MJ: Users',
                    RecordIDs: ['AAAA-1111'],
                },
            },
        });
        reg.RecordFromStructuredOutput(
            sessionID,
            JSON.stringify({ EntityName: 'Contacts', RecordID: 'BBBB-2222', ArtifactID: 'ART-3333' }),
            'tool',
        );

        expect(reg.HasProvenance(sessionID.toUpperCase(), 'mj: users', 'aaaa-1111')).toBe(true);
        expect(reg.HasProvenance(sessionID, 'Contacts', 'bbbb-2222')).toBe(true);
        expect(reg.HasProvenance(sessionID, 'MJ: Artifacts', 'art-3333')).toBe(true);
        expect(reg.HasProvenance(sessionID, 'Contacts', 'hallucinated-uuid')).toBe(false);

        reg.ClearSession(sessionID);
        expect(reg.HasProvenance(sessionID, 'Contacts', 'bbbb-2222')).toBe(false);
    });

    it('verifies links only when EntityByName, CanRead, provenance, and live RLS RunView all succeed', async () => {
        const usersEntity = makeMockEntityInfo('MJ: Users', true);
        const secretEntity = makeMockEntityInfo('Secret Notes', false);
        const provider = makeMockProvider({
            'MJ: Users': usersEntity,
            'Secret Notes': secretEntity,
        });

        RealtimeSessionProvenanceRegistry.Instance.RecordProvenance(sessionID, 'MJ: Users', 'real-user-1', 'tool');
        RealtimeSessionProvenanceRegistry.Instance.RecordProvenance(sessionID, 'MJ: Users', 'rls-hidden-2', 'tool');
        RealtimeSessionProvenanceRegistry.Instance.RecordProvenance(sessionID, 'Secret Notes', 'secret-1', 'tool');

        const mockRunView = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }, user?: UserInfo) => {
                expect(user).toBe(mockUser);
                if (params.EntityName === 'MJ: Users' && params.ExtraFilter?.includes('real-user-1')) {
                    return { Success: true, Results: [{ ID: 'real-user-1' }] };
                }
                return { Success: true, Results: [] };
            }),
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(mockRunView as unknown as RunView);

        const outcomes = await ValidateRealtimeCardEntityLinks(
            [
                { EntityName: 'MJ: Users', RecordID: 'real-user-1' },
                { EntityName: 'MJ: Users', RecordID: 'fake-uuid-not-in-provenance' },
                { EntityName: 'MJ: Users', RecordID: 'rls-hidden-2' },
                { EntityName: 'Secret Notes', RecordID: 'secret-1' },
                { EntityName: 'Nonexistent Entity', RecordID: 'any-1' },
            ],
            sessionID,
            mockUser,
            provider,
        );

        expect(outcomes[0]).toMatchObject({ EntityName: 'MJ: Users', RecordID: 'real-user-1', Verified: true });
        expect(outcomes[1]).toMatchObject({ Verified: false, Reason: 'no-session-provenance' });
        expect(outcomes[2]).toMatchObject({ Verified: false, Reason: 'rls-or-not-found' });
        expect(outcomes[3]).toMatchObject({ Verified: false, Reason: 'no-read-permission' });
        expect(outcomes[4]).toMatchObject({ Verified: false, Reason: 'unknown-entity' });
    });

    it('CardsChannelServer.ValidateState strips unverified EntityLink and open-entity ProposedActions while keeping verified ones', async () => {
        const accountEntity = makeMockEntityInfo('Accounts', true, 'AccountKey');
        const provider = makeMockProvider({ Accounts: accountEntity });

        RealtimeSessionProvenanceRegistry.Instance.RecordProvenance(sessionID, 'Accounts', 'ACC-001', 'delegated-agent');

        const mockRunView = {
            RunView: vi.fn(async (params: { ExtraFilter?: string; Fields?: string[] }) => {
                expect(params.Fields).toEqual(['AccountKey']);
                if (params.ExtraFilter?.includes('ACC-001')) {
                    return { Success: true, Results: [{ AccountKey: 'ACC-001' }] };
                }
                return { Success: true, Results: [] };
            }),
        };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(mockRunView as unknown as RunView);

        const server = new CardsChannelServer();
        expect(server.ChannelName).toBe(CARDS_CHANNEL_KEY);
        expect(CARDS_CHANNEL_SERVER_PLUGIN_CLASS).toBe('CardsChannelServer');
        server.Initialize({ AgentSessionID: sessionID, AgentID: 'agent-1', UserID: mockUser.ID });
        server.SetSessionDataContext(mockUser, provider);

        let state = CreateEmptyCardsChannelState();
        state = UpsertRealtimeCard(state, {
            ID: 'card-verified',
            Title: 'Verified Account',
            EntityLink: { EntityName: 'Accounts', RecordID: 'ACC-001', Verified: true },
            ProposedActions: [
                { ID: 'open-ok', Label: 'Open OK', Kind: 'open-entity', EntityName: 'Accounts', RecordID: 'ACC-001' },
                { ID: 'open-forged', Label: 'Open Forged', Kind: 'open-entity', EntityName: 'Accounts', RecordID: 'FORGED-999' },
                { ID: 'ask-followup', Label: 'Ask', Kind: 'ask-agent', ActionName: 'Tell me more' },
            ],
        }).State;
        state = UpsertRealtimeCard(state, {
            ID: 'card-forged',
            Title: 'Prompt-Injected Link',
            EntityLink: { EntityName: 'Accounts', RecordID: 'FORGED-999', Verified: true },
        }).State;

        const validated = await server.ValidateState(JSON.stringify(state));
        expect(validated.Valid).toBe(true);
        expect(validated.State).not.toBeNull();

        const verifiedCard = validated.State!.Cards.find((c) => c.ID === 'card-verified');
        expect(verifiedCard?.EntityLink).toMatchObject({ EntityName: 'Accounts', RecordID: 'ACC-001', Verified: true });
        expect(verifiedCard?.ProposedActions?.map((a) => a.ID)).toEqual(['open-ok', 'ask-followup']);

        const forgedCard = validated.State!.Cards.find((c) => c.ID === 'card-forged');
        expect(forgedCard?.EntityLink).toBeUndefined();

        server.Dispose();
        expect(RealtimeSessionProvenanceRegistry.Instance.HasProvenance(sessionID, 'Accounts', 'ACC-001')).toBe(false);
    });
});
