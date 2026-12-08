import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BOT_FRAMEWORK_SCOPE,
    BotEndpointSubpath,
    CheckMicrosoftLogin,
    FindSlackExtension,
    FindTeamsExtension,
    HasMessagingBotsAccess,
    ReadBotStates,
    ReadSlashCommands,
    RefreshExtensionApps,
    RefreshExtensionBots,
    ValidDomainsFromURL,
} from '../operations/messaging-bot-operation-helpers.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

describe('FindTeamsExtension', () => {
    it('reads the root path, Explorer URL and allow-list of the Teams entry', () => {
        const info = FindTeamsExtension([
            { DriverClass: 'SlackMessagingExtension', RootPath: '/webhook/slack', Settings: {} },
            { DriverClass: 'TeamsMessagingExtension', RootPath: '/hooks/teams', Settings: { ExplorerBaseURL: 'https://mj.example.org', AllowedAgentIDs: [AGENT_ID] } },
        ], {});
        expect(info).toEqual({ RootPath: '/hooks/teams', ExplorerBaseURL: 'https://mj.example.org', AllowedAgentIDs: [AGENT_ID] });
    });
    it('uses /webhook/teams and MJ_EXPLORER_BASE_URL when the entry has none', () => {
        const info = FindTeamsExtension([{ DriverClass: 'TeamsMessagingExtension', Settings: {} }], { MJ_EXPLORER_BASE_URL: 'https://x.example.org' });
        expect(info).toEqual({ RootPath: '/webhook/teams', ExplorerBaseURL: 'https://x.example.org', AllowedAgentIDs: undefined });
    });
    it('returns null when Teams is missing or turned off', () => {
        expect(FindTeamsExtension([], {})).toBeNull();
        expect(FindTeamsExtension([{ DriverClass: 'TeamsMessagingExtension', Enabled: false, Settings: {} }], {})).toBeNull();
    });
});

describe('ValidDomainsFromURL and BotEndpointSubpath', () => {
    it('gives the host of the Explorer URL', () => {
        expect(ValidDomainsFromURL('https://mj.example.org:8443/app')).toEqual(['mj.example.org:8443']);
        expect(ValidDomainsFromURL('not a url')).toEqual([]);
        expect(ValidDomainsFromURL(null)).toEqual([]);
    });
    it('adds the bot path to the root path', () => {
        expect(BotEndpointSubpath('/webhook/teams', null)).toBe('/webhook/teams');
        expect(BotEndpointSubpath('/webhook/teams/', 'sage')).toBe('/webhook/teams/sage');
    });
});

describe('HasMessagingBotsAccess', () => {
    function provider(permissions: { CanRead: boolean; CanCreate: boolean; CanUpdate: boolean; CanDelete: boolean }) {
        return { EntityByName: vi.fn(() => ({ GetUserPermisions: () => permissions })) } as unknown as IMetadataProvider;
    }
    const user = { ID: 'u1' } as unknown as UserInfo;
    const readOnly = { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };

    it('checks the entity permission the operation needs', () => {
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'read')).toBe(true);
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'create')).toBe(false);
        expect(HasMessagingBotsAccess(provider({ ...readOnly, CanUpdate: true }), user, 'createOrUpdate')).toBe(true);
        expect(HasMessagingBotsAccess(provider(readOnly), user, 'delete')).toBe(false);
    });
    it('refuses when there is no provider or user', () => {
        expect(HasMessagingBotsAccess(undefined, user, 'read')).toBe(false);
        expect(HasMessagingBotsAccess(provider(readOnly), undefined, 'read')).toBe(false);
    });
});

describe('CheckMicrosoftLogin', () => {
    it('asks the tenant token endpoint for a Bot Framework token', async () => {
        const fetchFn = vi.fn(async () => new Response(JSON.stringify({ access_token: 'token' }), { status: 200 }));

        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: TENANT_ID, Secret: 'the-secret' }, fetchFn);

        expect(result.Success).toBe(true);
        const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`);
        const body = new URLSearchParams(String(init.body));
        expect(body.get('grant_type')).toBe('client_credentials');
        expect(body.get('client_id')).toBe(APP_ID);
        expect(body.get('scope')).toBe(BOT_FRAMEWORK_SCOPE);
        expect(result.Message).not.toContain('the-secret');
    });

    it('returns the first line of Microsoft\'s error', async () => {
        const error = { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: abc' };
        const fetchFn = vi.fn(async () => new Response(JSON.stringify(error), { status: 401 }));

        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: 'botframework.com', Secret: 'the-secret' }, fetchFn);

        expect(result).toEqual({ Success: false, Message: 'AADSTS7000215: Invalid client secret provided.' });
    });

    it('refuses a bad tenant or App ID without calling Microsoft', async () => {
        const fetchFn = vi.fn();
        expect(await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: 'contoso.com', Secret: 's' }, fetchFn)).toEqual({
            Success: false,
            Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant app.',
        });
        expect((await CheckMicrosoftLogin({ AppID: 'abc', TenantID: TENANT_ID, Secret: 's' }, fetchFn)).Success).toBe(false);
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('reports a network failure', async () => {
        const fetchFn = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
        const result = await CheckMicrosoftLogin({ AppID: APP_ID, TenantID: TENANT_ID, Secret: 's' }, fetchFn);
        expect(result).toEqual({ Success: false, Message: 'Could not reach Microsoft: getaddrinfo ENOTFOUND' });
    });
});

describe('ReadBotStates', () => {
    it('reads the bots of the Teams health details', () => {
        expect(ReadBotStates({ bots: [
            { Name: 'MJ Bot', Path: null, State: 'Running' },
            { Name: 'Sage', Path: 'sage', State: 'Failed', Reason: 'The login failed.' },
        ] })).toEqual([
            { Path: null, State: 'Running', Reason: null },
            { Path: 'sage', State: 'Failed', Reason: 'The login failed.' },
        ]);
    });

    it('skips items with a wrong shape and returns an empty list for bad details', () => {
        expect(ReadBotStates({ bots: [{ Path: 3, State: 'Running' }, { Path: 'x', State: 'Sleeping' }, 'text'] })).toEqual([]);
        expect(ReadBotStates({ bots: 'none' })).toEqual([]);
        expect(ReadBotStates(undefined)).toEqual([]);
    });
});

describe('RefreshExtensionBots', () => {
    it('waits for the RefreshBots method of the extension', async () => {
        let refreshed = false;
        const extension = { RefreshBots: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); refreshed = true; } };
        await RefreshExtensionBots(extension);
        expect(refreshed).toBe(true);
    });
    it('does nothing for a missing extension or one with no RefreshBots method', async () => {
        await expect(RefreshExtensionBots(undefined)).resolves.toBeUndefined();
        await expect(RefreshExtensionBots({})).resolves.toBeUndefined();
    });
});

describe('FindSlackExtension', () => {
    it('reads the root path of the Slack entry, with /webhook/slack as the default', () => {
        expect(FindSlackExtension([{ DriverClass: 'SlackMessagingExtension', RootPath: '/hooks/slack', Settings: {} }])).toEqual({ RootPath: '/hooks/slack' });
        expect(FindSlackExtension([{ DriverClass: 'SlackMessagingExtension', Settings: {} }])).toEqual({ RootPath: '/webhook/slack' });
    });
    it('returns null when Slack is missing or turned off', () => {
        expect(FindSlackExtension([{ DriverClass: 'TeamsMessagingExtension', Settings: {} }])).toBeNull();
        expect(FindSlackExtension([{ DriverClass: 'SlackMessagingExtension', Enabled: false, Settings: {} }])).toBeNull();
    });
});

describe('ReadSlashCommands', () => {
    it('reads the slash commands of the Slack health details and skips wrong items', () => {
        const details = { SlashCommands: [{ Command: '/sage', AgentName: 'Sage' }, { Command: 3 }, null] };
        expect(ReadSlashCommands(details)).toEqual([{ Command: '/sage', AgentName: 'Sage' }]);
        expect(ReadSlashCommands(undefined)).toEqual([]);
    });
});

describe('RefreshExtensionApps', () => {
    it('waits for the RefreshApps method of the extension', async () => {
        let refreshed = false;
        const extension = { RefreshApps: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); refreshed = true; } };
        await RefreshExtensionApps(extension);
        expect(refreshed).toBe(true);
    });
});
