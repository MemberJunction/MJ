import { describe, expect, it } from 'vitest';
import type { MessagingAdapterSettings } from '../base/types.js';
import { BuildBotAdapterSettings, ReadBotLogin, ReadEnvBotLogin, ToBotAuthConfig, type TeamsBotRecord } from '../teams/teams-bot-settings.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

const base: MessagingAdapterSettings = {
    DefaultAgentName: 'Sage Main',
    ContextUserEmail: 'bot@company.com',
    BotToken: '',
    AllowedAgentIDs: [AGENT_ID],
    DisableDelegation: true,
    JobAlertChannelID: '19:alerts@thread.tacv2',
    MicrosoftAppId: 'env-app-id',
    MicrosoftAppPassword: 'env-secret',
};

function bot(overrides: Partial<TeamsBotRecord> = {}): TeamsBotRecord {
    return { ID: 'B1', Name: 'Sage', AgentID: AGENT_ID, AppID: APP_ID, CredentialID: 'C1', Path: 'sage', Status: 'Active', ...overrides };
}

describe('ReadBotLogin', () => {
    it('reads the login from Azure Service Principal values', () => {
        expect(ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: APP_ID.toLowerCase(), clientSecret: 's' })).toEqual({ AppID: APP_ID, Secret: 's', TenantID: TENANT_ID });
    });
    it('refuses a clientId that is not the bot AppID', () => {
        expect(() => ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: TENANT_ID, clientSecret: 's' })).toThrow(/clientId/);
    });
    it('refuses missing values without naming the secret value', () => {
        expect(() => ReadBotLogin(APP_ID, { tenantId: TENANT_ID, clientId: APP_ID })).toThrow(/clientSecret/);
    });
});

describe('ToBotAuthConfig', () => {
    it('logs in a botframework.com bot as multi-tenant with no tenant', () => {
        expect(ToBotAuthConfig({ AppID: APP_ID, Secret: 's', TenantID: 'botframework.com' })).toEqual({
            MicrosoftAppId: APP_ID, MicrosoftAppPassword: 's', MicrosoftAppType: 'MultiTenant', MicrosoftAppTenantId: '',
        });
    });
    it('logs in a tenant bot as single-tenant', () => {
        expect(ToBotAuthConfig({ AppID: APP_ID, Secret: 's', TenantID: TENANT_ID }).MicrosoftAppType).toBe('SingleTenant');
    });
});

describe('ReadEnvBotLogin', () => {
    it('uses the settings first, then the environment', () => {
        const login = ReadEnvBotLogin({ ...base, MicrosoftAppTenantId: TENANT_ID }, { MICROSOFT_APP_ID: 'other', MICROSOFT_APP_PASSWORD: 'other' });
        expect(login).toEqual({ AppID: 'env-app-id', Secret: 'env-secret', TenantID: TENANT_ID });
        const fromEnv = ReadEnvBotLogin({ ...base, MicrosoftAppId: undefined, MicrosoftAppPassword: undefined }, {
            MICROSOFT_APP_ID: APP_ID, MICROSOFT_APP_PASSWORD: 'e', MICROSOFT_APP_TENANT_ID: TENANT_ID,
        });
        expect(fromEnv).toEqual({ AppID: APP_ID, Secret: 'e', TenantID: TENANT_ID });
    });
    it('uses botframework.com when the app type is MultiTenant or no tenant is set', () => {
        expect(ReadEnvBotLogin(base, {})?.TenantID).toBe('botframework.com');
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppTenantId: TENANT_ID, MicrosoftAppType: 'MultiTenant' }, {})?.TenantID).toBe('botframework.com');
    });
    it('returns null without an app ID or a secret', () => {
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppId: undefined }, {})).toBeNull();
        expect(ReadEnvBotLogin({ ...base, MicrosoftAppPassword: undefined }, {})).toBeNull();
    });
});

describe('BuildBotAdapterSettings', () => {
    const login = { AppID: APP_ID, Secret: 's', TenantID: TENANT_ID };

    it('gives the main bot the extension settings with its own app ID and tenant, and no secret', () => {
        const settings = BuildBotAdapterSettings(base, bot({ AgentID: null, Path: null }), null, login);
        expect(settings.DefaultAgentName).toBe('Sage Main');
        expect(settings.AllowedAgentIDs).toEqual([AGENT_ID]);
        expect(settings.JobAlertChannelID).toBe('19:alerts@thread.tacv2');
        expect(settings.MicrosoftAppId).toBe(APP_ID);
        expect(settings.MicrosoftAppTenantId).toBe(TENANT_ID);
        expect(settings.MicrosoftAppPassword).toBeUndefined();
        expect(settings.LockToDefaultAgent).toBeUndefined();
    });
    it('locks an agent bot to its agent, with no allow-list and with delegation on', () => {
        const settings = BuildBotAdapterSettings(base, bot(), 'Sage', { ...login, TenantID: 'botframework.com' });
        expect(settings.DefaultAgentName).toBe('Sage');
        expect(settings.LockToDefaultAgent).toBe(true);
        expect(settings.AllowedAgentIDs).toBeUndefined();
        expect(settings.DisableDelegation).toBe(false);
        expect(settings.JobAlertChannelID).toBeUndefined();
        expect(settings.MicrosoftAppTenantId).toBe('');
        expect(settings.MicrosoftAppPassword).toBeUndefined();
    });
    it('refuses an agent bot whose agent was not found', () => {
        expect(() => BuildBotAdapterSettings(base, bot(), null, login)).toThrow(/agent/i);
    });
    it('sends artifact files only when the bot record turns them on, whatever the config says', () => {
        const configOn = { ...base, SendArtifactFiles: true };
        const on = bot({ AppSettingsObject: { SendArtifactFiles: true } });
        expect(BuildBotAdapterSettings({ ...base, SendArtifactFiles: false }, on, 'Sage', login).SendArtifactFiles).toBe(true);
        expect(BuildBotAdapterSettings(configOn, bot({ AppSettingsObject: { SendArtifactFiles: false } }), 'Sage', login).SendArtifactFiles).toBe(false);
        expect(BuildBotAdapterSettings(configOn, bot({ AppSettingsObject: null }), 'Sage', login).SendArtifactFiles).toBe(false);
        expect(BuildBotAdapterSettings(configOn, null, null, login).SendArtifactFiles).toBe(false);
    });
});
