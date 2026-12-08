import { describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
    GetCredentialById: vi.fn(() => undefined),
    GetCredential: vi.fn(async () => ({ values: {} })),
    StoreCredential: vi.fn(async () => ({ ID: 'C1000000-0000-0000-0000-000000000009' })),
    UpdateCredential: vi.fn(async () => undefined),
}));

vi.mock('@memberjunction/credentials', () => ({ CredentialEngine: { Instance: store } }));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIEngineBase: { Instance: { Agents: [] } } }));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EngineSlackAppSources } from '../slack/slack-app-sources.js';

const user = { ID: 'user-1' } as unknown as UserInfo;

/** A provider with entity transactions and one new app record. */
function fakeProvider(): { provider: IMetadataProvider; bot: Record<string, unknown> } {
    const bot: Record<string, unknown> = {
        IsSaved: false,
        NewRecord: vi.fn(() => true),
        Save: vi.fn(async () => true),
        LatestResult: { CompleteMessage: '' },
    };
    const scope = { IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) };
    const provider = {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: vi.fn(async () => scope),
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        GetEntityObject: vi.fn(async () => bot),
    } as unknown as IMetadataProvider;
    return { provider, bot };
}

describe('EngineSlackAppSources.SaveImportedMainApp', () => {
    it('saves a Request URL All agents app with no app-level token', async () => {
        const { provider, bot } = fakeProvider();

        await new EngineSlackAppSources(user, provider).SaveImportedMainApp({
            AppID: 'A0IMPORT', BotToken: 'xoxb-1', SigningSecret: 'signing-1', AppToken: null, SocketMode: false,
        });

        expect(store.StoreCredential).toHaveBeenCalledWith('Slack App', 'Slack app: MJ', { botToken: 'xoxb-1', signingSecret: 'signing-1' }, { provider }, user);
        expect(bot.Save).toHaveBeenCalled();
        expect(bot.AppID).toBe('A0IMPORT');
    });
});
