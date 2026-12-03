import { describe, expect, it, vi } from 'vitest';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogStatus: vi.fn(), LogWarning: vi.fn(), LogError: vi.fn() };
});

import { LogWarning } from '@memberjunction/core';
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

        const fallback = await ImportMainBotOnce(settings, {}, sources);

        expect(fallback).toBeNull();
        expect(sources.SaveImportedMainBot).toHaveBeenCalledWith({ AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID });
    });

    it('does nothing when a main bot record exists', async () => {
        const sources = new FakeTeamsBotSources();
        sources.Records = [MainBotRecord({ Status: 'Disabled' })];

        expect(await ImportMainBotOnce(settings, {}, sources)).toBeNull();
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('does nothing when no app ID and secret are set', async () => {
        const sources = new FakeTeamsBotSources();
        const empty = { ...settings, MicrosoftAppId: undefined, MicrosoftAppPassword: undefined };

        expect(await ImportMainBotOnce(empty, {}, sources)).toBeNull();
        expect(sources.SaveImportedMainBot).not.toHaveBeenCalled();
    });

    it('returns the env login for this run when the save fails, and warns without the secret', async () => {
        const sources = new FakeTeamsBotSources();
        sources.SaveImportedMainBot.mockRejectedValueOnce(new Error('No encryption key'));

        const fallback = await ImportMainBotOnce(settings, {}, sources);

        expect(fallback).toEqual({ AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID });
        const warning = String(vi.mocked(LogWarning).mock.calls[0][0]);
        expect(warning).toContain('No encryption key');
        expect(warning).not.toContain('env-secret');
    });
});
