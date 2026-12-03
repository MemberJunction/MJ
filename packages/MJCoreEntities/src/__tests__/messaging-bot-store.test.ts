import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '../generated/entity_subclasses';
import type { MJMessagingBotEntityExtended } from '../custom/MessagingBots/MJMessagingBotEntityExtended';
import { DeleteMessagingBotWithCredential, SaveMessagingBotWithCredential, type MessagingBotWrite } from '../custom/MessagingBots/messaging-bot-store';

const user = { ID: 'user-1' } as unknown as UserInfo;
const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';

interface FakeRecord {
    ID: string;
    IsSaved: boolean;
    Values?: string | null;
    CredentialID?: string;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    NewRecord: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string };
    [field: string]: unknown;
}

function fakeRecord(id: string, saveResult = true): FakeRecord {
    const record: FakeRecord = {
        ID: '',
        IsSaved: false,
        Save: vi.fn(async () => { if (saveResult) { record.ID ||= id; record.IsSaved = true; } return saveResult; }),
        Delete: vi.fn(async () => true),
        Load: vi.fn(async () => { record.ID = id; record.IsSaved = true; return true; }),
        NewRecord: vi.fn(() => true),
        LatestResult: { CompleteMessage: 'save failed' },
    };
    return record;
}

function fakeProvider(bot: FakeRecord, credential: FakeRecord, otherCredentials: Array<{ ID: string; Name: string }> = []) {
    const scope = { IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) };
    const provider = {
        SupportsEntityTransactions: true,
        RunView: vi.fn(async () => ({ Success: true, Results: otherCredentials })),
        BeginEntityTransaction: vi.fn(async () => scope),
        GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Credentials' ? credential : bot)),
    } as unknown as IMetadataProvider;
    return { provider, scope };
}

function write(overrides: Partial<MessagingBotWrite> = {}): MessagingBotWrite {
    return {
        BotID: null, Platform: 'Teams', Name: 'Sage', AgentID: 'AAAAAAAA-0000-0000-0000-000000000001', Path: 'sage',
        AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'new-secret', AppSettings: null, CredentialTypeID: 'type-1', ...overrides,
    };
}

describe('SaveMessagingBotWithCredential', () => {
    it('rolls back and throws when the bot save fails, so no credential is left', async () => {
        const bot = fakeRecord('bot-1', false);
        const credential = fakeRecord('cred-1');
        const { provider, scope } = fakeProvider(bot, credential);

        await expect(SaveMessagingBotWithCredential(write(), provider, user)).rejects.toThrow('save failed');

        expect(credential.Save).toHaveBeenCalled();
        expect(scope.Rollback).toHaveBeenCalled();
        expect(scope.Commit).not.toHaveBeenCalled();
    });

    it('stores the tenant, App ID and secret in the credential and links the bot to it', async () => {
        const bot = fakeRecord('bot-1');
        const credential = fakeRecord('cred-1');
        const { provider, scope } = fakeProvider(bot, credential);

        await SaveMessagingBotWithCredential(write(), provider, user);

        expect(JSON.parse(String(credential.Values))).toEqual({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'new-secret' });
        expect(credential.Name).toBe('Teams bot: Sage');
        expect(bot.CredentialID).toBe('cred-1');
        expect(scope.Commit).toHaveBeenCalled();
    });

    it('keeps the stored secret and tenant when an update leaves them empty', async () => {
        const bot = fakeRecord('bot-1');
        bot.CredentialID = 'cred-1';
        const credential = fakeRecord('cred-1');
        credential.Load.mockImplementation(async () => {
            credential.ID = 'cred-1';
            credential.IsSaved = true;
            credential.Values = JSON.stringify({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'old-secret' });
            return true;
        });
        const { provider } = fakeProvider(bot, credential);

        await SaveMessagingBotWithCredential(write({ BotID: 'bot-1', ClientSecret: '', TenantID: '' }), provider, user);

        expect(JSON.parse(String(credential.Values))).toEqual({ tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'old-secret' });
    });

    it('stores the trimmed App ID and tenant, with the multi-tenant value in lower case', async () => {
        const bot = fakeRecord('bot-1');
        const credential = fakeRecord('cred-1');
        const { provider } = fakeProvider(bot, credential);

        await SaveMessagingBotWithCredential(write({ AppID: ` ${APP_ID} `, TenantID: ' BotFramework.com ' }), provider, user);

        expect(JSON.parse(String(credential.Values))).toMatchObject({ tenantId: 'botframework.com', clientId: APP_ID });
        expect(bot.AppID).toBe(APP_ID);
    });

    it('throws a Name error when another credential of the type has the bot credential name', async () => {
        const credential = fakeRecord('cred-1');
        const { provider, scope } = fakeProvider(fakeRecord('bot-1'), credential, [{ ID: 'cred-9', Name: 'teams bot: SAGE' }]);

        await expect(SaveMessagingBotWithCredential(write(), provider, user)).rejects.toMatchObject({
            Field: 'Name',
            message: 'A credential named "Teams bot: Sage" already exists. Rename the bot, or delete that credential in Credentials.',
        });
        expect(credential.Save).not.toHaveBeenCalled();
        expect(scope.Commit).not.toHaveBeenCalled();
    });

    it('throws a ClientSecret error when a new bot has no secret', async () => {
        const { provider } = fakeProvider(fakeRecord('bot-1'), fakeRecord('cred-1'));
        await expect(SaveMessagingBotWithCredential(write({ ClientSecret: '' }), provider, user)).rejects.toMatchObject({ Field: 'ClientSecret' });
    });
});

describe('DeleteMessagingBotWithCredential', () => {
    it('deletes the bot, then its credential, in one transaction', async () => {
        const order: string[] = [];
        const bot = fakeRecord('bot-1');
        bot.CredentialID = 'cred-1';
        bot.Delete.mockImplementation(async () => { order.push('bot'); return true; });
        const credential = fakeRecord('cred-1');
        credential.Delete.mockImplementation(async () => { order.push('credential'); return true; });
        const { provider, scope } = fakeProvider(bot, credential);

        await DeleteMessagingBotWithCredential('bot-1', provider, user);

        expect(order).toEqual(['bot', 'credential']);
        expect(scope.Commit).toHaveBeenCalled();
    });
});

// The fakes stand in for the entity classes.
export type { MJCredentialEntity, MJMessagingBotEntityExtended };
