import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJMessagingBotEntityExtended } from '../custom/MessagingBots/MJMessagingBotEntityExtended';
import {
    DeleteMessagingBotWithCredential,
    ReadMessagingBotLogin,
    SaveMessagingBotWithCredential,
    type MessagingBotCredentialStore,
    type MessagingBotWrite,
} from '../custom/MessagingBots/messaging-bot-store';

const user = { ID: 'user-1' } as unknown as UserInfo;
const APP_ID = '11111111-2222-3333-4444-555555555555';
const BOT_ID = 'BOT-1';
const CRED_ID = 'CRED-0';

interface FakeRecord {
    ID: string;
    IsSaved: boolean;
    CredentialID?: string;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    NewRecord: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string };
    [field: string]: unknown;
}

function fakeRecord(id: string, saveResult = true, fields: Record<string, unknown> = {}): FakeRecord {
    const record: FakeRecord = {
        ID: '',
        IsSaved: false,
        Save: vi.fn(async () => { if (saveResult) { record.ID ||= id; record.IsSaved = true; } return saveResult; }),
        Delete: vi.fn(async () => true),
        Load: vi.fn(async () => { Object.assign(record, fields, { ID: id, IsSaved: true }); return true; }),
        NewRecord: vi.fn(() => true),
        LatestResult: { CompleteMessage: 'save failed' },
    };
    return record;
}

function fakeProvider(bot: FakeRecord, credential: FakeRecord = fakeRecord(CRED_ID), otherCredentials: Array<{ ID: string; Name: string }> = []) {
    const scope = { IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) };
    const provider = {
        SupportsEntityTransactions: true,
        RunView: vi.fn(async () => ({ Success: true, Results: otherCredentials })),
        BeginEntityTransaction: vi.fn(async () => scope),
        GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Credentials' ? credential : bot)),
    } as unknown as IMetadataProvider;
    return { provider, scope };
}

/** A credential store that records calls. It holds one credential, `CRED_ID`, when `stored` is given. */
function fakeCredentialStore(stored?: { name?: string; values: Record<string, string> }) {
    return {
        GetCredentialById: vi.fn((id: string) => (stored && id === CRED_ID ? { ID: CRED_ID, Name: stored.name ?? 'Teams app: Sage' } : undefined)),
        GetCredential: vi.fn(async () => ({ values: { ...(stored?.values ?? {}) } })),
        StoreCredential: vi.fn(async () => ({ ID: 'CRED-1' })),
        UpdateCredential: vi.fn(async () => undefined),
    } satisfies MessagingBotCredentialStore;
}

function savedBot(saveResult = true): FakeRecord {
    return fakeRecord(BOT_ID, saveResult, { CredentialID: CRED_ID, AppID: APP_ID });
}

function teamsWrite(overrides: Partial<MessagingBotWrite> = {}): MessagingBotWrite {
    return {
        BotID: null, Platform: 'Teams', Name: 'Sage', AgentID: 'AAAAAAAA-0000-0000-0000-000000000001', Path: 'sage',
        AppID: APP_ID, Login: { tenantId: 'TENANT', clientId: APP_ID, clientSecret: 'SECRET' }, AppSettings: null, ...overrides,
    };
}

describe('SaveMessagingBotWithCredential', () => {
    it('stores a new login through the credential store, in the save transaction', async () => {
        const store = fakeCredentialStore();
        const { provider } = fakeProvider(fakeRecord(BOT_ID));

        const bot = await SaveMessagingBotWithCredential(teamsWrite({ BotID: null }), provider, user, store);

        expect(store.StoreCredential).toHaveBeenCalledWith('Teams App', 'Teams app: Sage',
            { tenantId: 'TENANT', clientId: APP_ID, clientSecret: 'SECRET' }, { provider }, user);
        expect(bot.CredentialID).toBe('CRED-1');
    });

    it('an update with an empty secret keeps the stored secret and renames the credential', async () => {
        const store = fakeCredentialStore({ values: { tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' } });
        const { provider } = fakeProvider(savedBot());

        await SaveMessagingBotWithCredential(teamsWrite({ BotID: BOT_ID, Name: 'Sage 2', Login: { tenantId: 'T0', clientId: APP_ID, clientSecret: '' } }), provider, user, store);

        expect(store.GetCredential).toHaveBeenCalledWith('Teams app: Sage', { credentialId: CRED_ID, contextUser: user, subsystem: 'Agent Relay' });
        expect(store.UpdateCredential).toHaveBeenCalledWith(CRED_ID, { tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' }, user, { provider, name: 'Teams app: Sage 2' });
        expect(store.StoreCredential).not.toHaveBeenCalled();
    });

    it('a failed bot save rolls back: the error propagates from inside the transaction', async () => {
        const store = fakeCredentialStore();
        const { provider, scope } = fakeProvider(fakeRecord(BOT_ID, false));

        await expect(SaveMessagingBotWithCredential(teamsWrite(), provider, user, store)).rejects.toThrow('Could not save the app: save failed');

        expect(store.StoreCredential).toHaveBeenCalled();
        expect(scope.Rollback).toHaveBeenCalled();
        expect(scope.Commit).not.toHaveBeenCalled();
    });

    it('stores the trimmed App ID and tenant, with the multi-tenant value in lower case', async () => {
        const store = fakeCredentialStore();
        const bot = fakeRecord(BOT_ID);
        const { provider } = fakeProvider(bot);

        await SaveMessagingBotWithCredential(teamsWrite({ AppID: ` ${APP_ID} `, Login: { tenantId: ' BotFramework.com ', clientId: ` ${APP_ID} `, clientSecret: 'S' } }), provider, user, store);

        expect(store.StoreCredential).toHaveBeenCalledWith('Teams App', 'Teams app: Sage',
            { tenantId: 'botframework.com', clientId: APP_ID, clientSecret: 'S' }, { provider }, user);
        expect(bot.AppID).toBe(APP_ID);
    });

    it('throws a Name error when another credential of the type has the app credential name', async () => {
        const store = fakeCredentialStore();
        const { provider, scope } = fakeProvider(fakeRecord(BOT_ID), fakeRecord(CRED_ID), [{ ID: 'cred-9', Name: 'teams app: SAGE' }]);

        await expect(SaveMessagingBotWithCredential(teamsWrite(), provider, user, store)).rejects.toMatchObject({
            Field: 'Name',
            message: 'A credential named "Teams app: Sage" already exists. Rename the app, or delete that credential in Credentials.',
        });
        expect(store.StoreCredential).not.toHaveBeenCalled();
        expect(scope.Commit).not.toHaveBeenCalled();
    });

    it('throws a ClientSecret error when a new app has no secret', async () => {
        const store = fakeCredentialStore();
        const { provider } = fakeProvider(fakeRecord(BOT_ID));
        await expect(SaveMessagingBotWithCredential(teamsWrite({ Login: { tenantId: 'T', clientId: APP_ID, clientSecret: '' } }), provider, user, store))
            .rejects.toMatchObject({ Field: 'ClientSecret' });
    });
});

describe('ReadMessagingBotLogin', () => {
    it('reads the login values through the credential store with the Agent Relay subsystem', async () => {
        const store = fakeCredentialStore({ values: { tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' } });

        const values = await ReadMessagingBotLogin({ CredentialID: CRED_ID }, user, store);

        expect(values).toEqual({ tenantId: 'T0', clientId: APP_ID, clientSecret: 'OLD' });
        expect(store.GetCredential).toHaveBeenCalledWith('Teams app: Sage', { credentialId: CRED_ID, contextUser: user, subsystem: 'Agent Relay' });
    });
});

describe('DeleteMessagingBotWithCredential', () => {
    it('deletes the bot, then its credential, in one transaction', async () => {
        const order: string[] = [];
        const bot = fakeRecord(BOT_ID);
        bot.CredentialID = CRED_ID;
        bot.Delete.mockImplementation(async () => { order.push('bot'); return true; });
        const credential = fakeRecord(CRED_ID);
        credential.Delete.mockImplementation(async () => { order.push('credential'); return true; });
        const { provider, scope } = fakeProvider(bot, credential);

        await DeleteMessagingBotWithCredential(BOT_ID, provider, user);

        expect(order).toEqual(['bot', 'credential']);
        expect(scope.Commit).toHaveBeenCalled();
    });
    it('throws a BotID error that says the app was not found', async () => {
        const bot = fakeRecord(BOT_ID);
        bot.Load.mockImplementation(async () => false);
        const { provider } = fakeProvider(bot);

        await expect(DeleteMessagingBotWithCredential(BOT_ID, provider, user)).rejects.toMatchObject({ Field: 'BotID', message: 'The app was not found.' });
    });
});

describe('credential values', () => {
    const repoRoot = resolve(__dirname, '../../../..');
    const sourceTrees = ['packages/MJCoreEntities/src/custom/MessagingBots', 'packages/MJServer/src/operations', 'packages/MessagingAdapters/src'];
    /** Sets or parses the `Values` of an `MJ: Credentials` entity. */
    const valuesAccess = [/\bcred\w*\.Values\s*=(?!=)/i, /\.Values\s*=\s*JSON\.stringify/, /JSON\.parse\([^)]*\.Values\b/, /\bcred\w*\.Values\b/i];

    function sourceFiles(dir: string): string[] {
        return readdirSync(dir).flatMap((entry) => {
            const path = join(dir, entry);
            if (statSync(path).isDirectory()) {
                return entry === '__tests__' ? [] : sourceFiles(path);
            }
            return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
        });
    }

    it('no code outside packages/Credentials sets or parses MJ: Credentials Values', () => {
        const hits = sourceTrees
            .flatMap((tree) => sourceFiles(join(repoRoot, tree)))
            .flatMap((file) => readFileSync(file, 'utf8').split('\n').map((line, index) => ({ file, line, index })))
            .filter(({ line }) => valuesAccess.some((pattern) => pattern.test(line)))
            .map(({ file, index }) => `${file.slice(repoRoot.length + 1)}:${index + 1}`);
        expect(hits).toEqual([]);
    });
});

// The fakes stand in for the entity class.
export type { MJMessagingBotEntityExtended };
