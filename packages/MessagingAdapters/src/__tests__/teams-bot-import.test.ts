import { describe, expect, it, vi } from 'vitest';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogStatus: vi.fn(), LogWarning: vi.fn(), LogError: vi.fn() };
});

import { LogError } from '@memberjunction/core';
import type { MessagingAdapterSettings } from '../base/types.js';
import { ImportMainBotOnce } from '../teams/teams-bot-import.js';
import { FakeTeamsBotSources, MAIN_APP_ID, MainBotRecord, SageBotRecord, TENANT_ID } from './fakes/teams-bot-fakes.js';

const settings: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: '',
    MicrosoftAppId: MAIN_APP_ID, MicrosoftAppPassword: 'env-secret', MicrosoftAppTenantId: TENANT_ID,
};

describe('ImportMainBotOnce', () => {
    it('saves the main bot from the settings when no main bot exists', async () => {
        const sources = new FakeTeamsBotSources();
        sources.Records = [SageBotRecord()];

        await ImportMainBotOnce(settings, {}, sources);

        expect(sources.SaveImportedMainBot).toHaveBeenCalledWith({ AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID });
    });

    it('does nothing when a main bot record exists', async () => {
        const sources = new FakeTeamsBotSources();
        sources.Records = [MainBotRecord({ Status: 'Disabled' })];

        await ImportMainBotOnce(settings, {}, sources);
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('does nothing when no app ID and secret are set', async () => {
        const sources = new FakeTeamsBotSources();
        const empty = { ...settings, MicrosoftAppId: undefined, MicrosoftAppPassword: undefined };

        await ImportMainBotOnce(empty, {}, sources);
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('logs an error without the secret and returns nothing when the save fails', async () => {
        const sources = new FakeTeamsBotSources();
        sources.SaveImportedMainBot.mockRejectedValueOnce(new Error('No encryption key'));

        const result = await ImportMainBotOnce(settings, {}, sources);

        expect(result).toBeUndefined();
        const error = String(vi.mocked(LogError).mock.calls[0][0]);
        expect(error).toContain('No encryption key');
        expect(error).not.toContain('env-secret');
    });
});
