import { describe, expect, it, vi } from 'vitest';
import { LogError, type IMetadataProvider, type IRunViewProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import {
    SaveMessagingAppWithCredential,
    type MessagingAppCredentialStore,
    type MessagingAppWrite,
} from '../custom/MessagingApps/messaging-app-store';
import { MJMessagingAppEntityExtended } from '../custom/MessagingApps/MJMessagingAppEntityExtended';
import { MESSAGING_APP_AGENTS_ENTITY, MESSAGING_APPS_ENTITY, TEAMS_PROVIDER_NAME } from '../custom/MessagingApps/messaging-app-rules';

const APP_ID = '11111111-1111-1111-1111-111111111111';
const CRED_ID = '22222222-2222-2222-2222-222222222222';
const PROVIDER_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const AGENT_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const AGENT_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const user = { ID: 'user-1', Email: 'dev@example.com', Name: 'Dev' } as UserInfo;

interface StoredAgentRow {
    ID: string;
    MessagingAppID: string;
    AgentID: string;
    IsDefault: boolean;
}

/**
 * Fake provider enforcing `UQ_MessagingAppAgent_DefaultPerApp` (`IsDefault = true` unique per MessagingAppID)
 * on every Save(), matching the live SQL Server and PostgreSQL filtered unique index.
 */
function createFakeStore(initialAssignments: StoredAgentRow[]) {
    const assignments = new Map<string, StoredAgentRow>(
        initialAssignments.map((row) => [row.ID, { ...row }]),
    );
    let seq = initialAssignments.length + 1;

    const appState = {
        ID: APP_ID,
        Name: 'Sage',
        CommunicationProviderID: PROVIDER_ID,
        ExternalAppID: '33333333-3333-3333-3333-333333333333',
        CredentialID: CRED_ID,
        WebhookPath: 'sage',
        RoutingMode: 'Assigned Agents',
        IsDefault: false,
        Status: 'Active',
        ConfigurationObject: null as unknown,
        IsSaved: true,
        LatestResult: null as { CompleteMessage: string } | null,
        NewRecord: vi.fn(),
        Load: vi.fn(async (id: string) => id === APP_ID),
        Save: vi.fn(async () => true),
    };

    const makeAgentEntity = (backing?: StoredAgentRow) => {
        const state: StoredAgentRow & { IsSaved: boolean } = backing
            ? { ...backing, IsSaved: true }
            : { ID: `row-${seq++}`, MessagingAppID: '', AgentID: '', IsDefault: false, IsSaved: false };

        const entity = {
            get ID() { return state.ID; },
            get MessagingAppID() { return state.MessagingAppID; },
            set MessagingAppID(v: string) { state.MessagingAppID = v; },
            get AgentID() { return state.AgentID; },
            set AgentID(v: string) { state.AgentID = v; },
            get IsDefault() { return state.IsDefault; },
            set IsDefault(v: boolean) { state.IsDefault = v; },
            get IsSaved() { return state.IsSaved; },
            LatestResult: null as { CompleteMessage: string } | null,
            NewRecord: vi.fn(() => { state.IsSaved = false; }),
            Save: vi.fn(async () => {
                if (state.IsDefault) {
                    for (const existing of assignments.values()) {
                        if (existing.MessagingAppID === state.MessagingAppID && existing.ID !== state.ID && existing.IsDefault) {
                            entity.LatestResult = { CompleteMessage: 'Violation of UNIQUE INDEX UQ_MessagingAppAgent_DefaultPerApp' };
                            return false;
                        }
                    }
                }
                state.IsSaved = true;
                assignments.set(state.ID, {
                    ID: state.ID,
                    MessagingAppID: state.MessagingAppID,
                    AgentID: state.AgentID,
                    IsDefault: state.IsDefault,
                });
                return true;
            }),
            Delete: vi.fn(async () => {
                assignments.delete(state.ID);
                return true;
            }),
        };
        return entity;
    };

    const provider = {
        BeginTransaction: vi.fn(async () => undefined),
        CommitTransaction: vi.fn(async () => undefined),
        RollbackTransaction: vi.fn(async () => undefined),
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === MESSAGING_APPS_ENTITY) return appState;
            if (entityName === MESSAGING_APP_AGENTS_ENTITY) return makeAgentEntity();
            throw new Error(`Unexpected entity ${entityName}`);
        }),
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === MESSAGING_APP_AGENTS_ENTITY) {
                return {
                    Success: true,
                    Results: [...assignments.values()].map((row) => makeAgentEntity(row)),
                };
            }
            return { Success: true, Results: [] };
        }),
    } as unknown as IMetadataProvider & IRunViewProvider;

    const credentials: MessagingAppCredentialStore = {
        GetCredentialById: () => ({ ID: CRED_ID, Name: 'Teams app: Sage' }),
        GetCredential: async () => ({
            values: { tenantId: 'botframework.com', clientId: appState.ExternalAppID, clientSecret: 'secret' },
        }),
        StoreCredential: vi.fn(async () => ({ ID: CRED_ID })),
        UpdateCredential: vi.fn(async () => undefined),
    };

    return { provider, credentials, assignments };
}

function updateWrite(agentIDs: string[], defaultAgentID?: string | null): MessagingAppWrite {
    return {
        AppID: APP_ID,
        CommunicationProviderID: PROVIDER_ID,
        ProviderName: TEAMS_PROVIDER_NAME,
        Name: 'Sage',
        ExternalAppID: '33333333-3333-3333-3333-333333333333',
        WebhookPath: 'sage',
        RoutingMode: 'Assigned Agents',
        AgentIDs: agentIDs,
        DefaultAgentID: defaultAgentID,
        IsDefault: false,
        Status: 'Active',
        Login: { tenantId: null, clientId: '33333333-3333-3333-3333-333333333333', clientSecret: null },
        Configuration: null,
    };
}

describe('SaveMessagingAppWithCredential agent default transitions', () => {
    it('clears the old default before setting a different already-assigned agent as default', async () => {
        const { provider, credentials, assignments } = createFakeStore([
            { ID: 'row-a', MessagingAppID: APP_ID, AgentID: AGENT_A, IsDefault: true },
            { ID: 'row-b', MessagingAppID: APP_ID, AgentID: AGENT_B, IsDefault: false },
        ]);

        await SaveMessagingAppWithCredential(updateWrite([AGENT_B, AGENT_A]), provider, user, credentials);

        const rows = [...assignments.values()];
        expect(rows.find((r) => r.AgentID === AGENT_B)?.IsDefault).toBe(true);
        expect(rows.find((r) => r.AgentID === AGENT_A)?.IsDefault).toBe(false);
    });

    it('clears the old default before inserting a newly assigned agent as default', async () => {
        const { provider, credentials, assignments } = createFakeStore([
            { ID: 'row-a', MessagingAppID: APP_ID, AgentID: AGENT_A, IsDefault: true },
        ]);

        await SaveMessagingAppWithCredential(updateWrite([AGENT_B, AGENT_A]), provider, user, credentials);

        const rows = [...assignments.values()];
        expect(rows.find((r) => r.AgentID === AGENT_B)?.IsDefault).toBe(true);
        expect(rows.find((r) => r.AgentID === AGENT_A)?.IsDefault).toBe(false);
    });
});

describe('MJMessagingAppEntityExtended credential cleanup', () => {
    it('logs an error when deleting the unreferenced credential fails', async () => {
        const logErrorSpy = vi.spyOn(await import('@memberjunction/core'), 'LogError').mockImplementation(() => undefined);
        try {
            const credEntity = {
                Load: vi.fn(async () => true),
                Delete: vi.fn(async () => false),
                LatestResult: { CompleteMessage: 'FK prevented delete' },
            };
            const provider = {
                RunView: vi.fn(async () => ({ Success: true, Results: [] })),
                GetEntityObject: vi.fn(async () => credEntity),
            } as unknown as IMetadataProvider & IRunViewProvider;

            const proto = MJMessagingAppEntityExtended.prototype as unknown as {
                cleanupUnreferencedCredential(credentialID: string): Promise<void>;
            };
            await proto.cleanupUnreferencedCredential.call(
                { ID: APP_ID, Name: 'Sage', ProviderToUse: provider, ContextCurrentUser: user },
                CRED_ID,
            );

            expect(credEntity.Delete).toHaveBeenCalledTimes(1);
            expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining(CRED_ID));
            expect(LogError).toBeDefined();
        } finally {
            logErrorSpy.mockRestore();
        }
    });
});
