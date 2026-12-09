import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerExtensionConfig } from '../config.js';

const state = vi.hoisted(() => ({
    extensions: [] as ServerExtensionConfig[],
    bots: [] as Array<{ ID: string; Platform: string; Name: string; AgentID: string | null; AppID: string; Path: string | null; CredentialID: string }>,
    agents: [] as Array<{ ID: string; Name: string; Status: string; InvocationMode: string }>,
    publisher: null as Record<string, string> | null,
    health: null as { Details?: Record<string, unknown> } | null,
    slackHealth: null as { Details?: Record<string, unknown> } | null,
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: { Instance: { Config: vi.fn(async () => undefined), get Agents() { return state.agents; } } },
    AIAgentPermissionHelper: { IsDirectlyDiscoverable: (agent: { InvocationMode: string }) => agent.InvocationMode !== 'Sub-Agent' },
}));
vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            GetCredentialById: vi.fn((id: string) => (id === 'C1' ? { ID: 'C1', Name: 'Teams app: Sage' } : undefined)),
            GetCredential: vi.fn(async () => ({ values: { tenantId: '22222222-3333-4444-5555-666666666666', clientId: '11111111-2222-3333-4444-555555555555', clientSecret: 'stored-secret' } })),
        },
    },
}));
vi.mock('@memberjunction/teams-app-manifest', () => ({
    BuildMessagingBotAppPackage: vi.fn(async () => ({ FileName: 'sage-1.0.4.zip', Zip: Buffer.from('zip'), Manifest: { version: '1.0.4' } })),
    LoadAgentIcons: vi.fn(async (agentID: string) => (agentID === SAGE_ID ? { Color: new Uint8Array([1, 2, 3]), Outline: new Uint8Array([4]), Source: 'FontAwesome' } : null)),
    DefaultAgentIcons: vi.fn(async () => ({ Color: new Uint8Array([9]), Outline: new Uint8Array([8]), Source: 'MJ' })),
    LoadAgentIconRequest: vi.fn(async (agentID: string) => (agentID === SAGE_ID ? { AgentID: SAGE_ID, AgentName: 'Sage', LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: null } : null)),
    GetAgentColorIcon: vi.fn(async (request: { AgentID: string }, size: number) => ({ Png: new Uint8Array([size % 256, request.AgentID ? 1 : 0]), Source: request.AgentID ? 'FontAwesome' : 'MJ' })),
}));
vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingBotEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get Bots() { return state.bots; },
            get TeamsPublisherDetails() { return state.publisher; },
        },
    },
    SaveMessagingBotWithCredential: vi.fn(async (write: { BotID: string | null; Path: string | null }) => ({ ID: write.BotID ?? 'NEW-BOT-ID', Path: write.Path })),
    DeleteMessagingBotWithCredential: vi.fn(async () => undefined),
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DeleteMessagingBotWithCredential, MessagingBotWriteError, SaveMessagingBotWithCredential, type MessagingBotsSaveInput } from '@memberjunction/core-entities';
import { BuildMessagingBotAppPackage, GetAgentColorIcon } from '@memberjunction/teams-app-manifest';
import { CredentialEngine } from '@memberjunction/credentials';
import {
    MessagingBotsBuildAppPackageServerOperation,
    MessagingBotsCheckLoginServerOperation,
    MessagingBotsDeleteServerOperation,
    MessagingBotsGetIconServerOperation,
    MessagingBotsGetSetupInfoServerOperation,
    MessagingBotsGetSlackManifestServerOperation,
    MessagingBotsSaveServerOperation,
} from '../operations/MessagingBotOperations.js';
import { FindTeamsExtension } from '../operations/messaging-bot-operation-helpers.js';
import { MessagingBotServerContext } from '../operations/messaging-bot-server-context.js';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_APP_ID = '99999999-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const OTHER_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000002';
const user = { ID: 'user-1' } as unknown as UserInfo;
const FULL = { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true };
const READ_ONLY = { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false };
const TEAMS = { DriverClass: 'TeamsMessagingExtension', RootPath: '/webhook/teams', Settings: { ExplorerBaseURL: 'https://mj.example.org' } };
const SLACK = { DriverClass: 'SlackMessagingExtension', RootPath: '/webhook/slack', Settings: {} };
const SLACK_APP_ID = 'A0TESTAPP01';

function provider(permissions = FULL, entities: Record<string, unknown> = {}) {
    return {
        EntityByName: vi.fn(() => ({ GetUserPermisions: () => permissions })),
        GetEntityObject: vi.fn(async (name: string) => entities[name]),
    } as unknown as IMetadataProvider;
}

function context(permissions = FULL, entities: Record<string, unknown> = {}) {
    return { provider: provider(permissions, entities), user, emitProgress: vi.fn() };
}

function saveInput(overrides: Partial<MessagingBotsSaveInput> = {}): MessagingBotsSaveInput {
    return { BotID: null, AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, TenantID: TENANT_ID, ClientSecret: 'the-secret', AppSettings: null, ...overrides };
}

function slackSaveInput(overrides: Partial<MessagingBotsSaveInput> = {}): MessagingBotsSaveInput {
    return {
        Platform: 'Slack', BotID: null, AgentID: SAGE_ID, Name: 'Sage', AppID: SLACK_APP_ID, Path: 'sage',
        BotToken: 'xoxb-test', SigningSecret: 'test-secret', AppToken: null, AppSettings: null, ...overrides,
    };
}

function configureContext(baseURL = 'https://api.example.org/api'): void {
    MessagingBotServerContext.Instance.Configure({
        GetTeamsExtension: () => FindTeamsExtension(state.extensions, {}),
        GetSlackExtension: () => (state.extensions.some((entry) => entry.DriverClass === SLACK.DriverClass) ? { RootPath: SLACK.RootPath } : null),
        EndpointURL: (subpath) => `${baseURL}${subpath}`,
        GetTeamsHealth: async () => state.health,
        GetSlackHealth: async () => state.slackHealth,
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    configureContext();
    state.extensions = [TEAMS];
    state.bots = [];
    state.agents = [
        { ID: SAGE_ID, Name: 'Sage', Status: 'Active', InvocationMode: 'Any' },
        { ID: OTHER_AGENT_ID, Name: 'Helper', Status: 'Active', InvocationMode: 'Sub-Agent' },
    ];
    state.publisher = null;
    state.health = null;
    state.slackHealth = null;
});

describe('MessagingBots.GetSetupInfo', () => {
    it('builds the endpoint URL with the API base path and names the missing publisher fields', async () => {
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output).toEqual({
            Platforms: [
                { Platform: 'Teams', Enabled: true, EndpointBaseURL: 'https://api.example.org/api/webhook/teams', States: [] },
                { Platform: 'Slack', Enabled: false, EndpointBaseURL: null, States: [] },
            ],
            PublisherDetails: null,
            MissingPublisherFields: ['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL'],
        });
    });

    it('returns the live bot states from the Teams health check', async () => {
        state.health = { Details: { bots: [{ Name: 'Sage', Path: 'sage', State: 'Failed', Reason: 'The login failed.' }] } };
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output?.Platforms[0].States).toEqual([{ Path: 'sage', State: 'Failed', Reason: 'The login failed.' }]);
    });

    it('returns no bot states when the health check fails', async () => {
        MessagingBotServerContext.Instance.Configure({
            GetTeamsExtension: () => FindTeamsExtension(state.extensions, {}),
            EndpointURL: (subpath) => `https://api.example.org/api${subpath}`,
            GetTeamsHealth: async () => { throw new Error('down'); },
        });
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output?.Platforms[0].States).toEqual([]);
    });

    it('reports Teams off when the extension is not set up', async () => {
        state.extensions = [];
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output?.Platforms[0]).toMatchObject({ Platform: 'Teams', Enabled: false, EndpointBaseURL: null });
    });

    it('returns the Slack entry from the Slack extension and its health check', async () => {
        state.extensions = [TEAMS, SLACK];
        state.slackHealth = { Details: { bots: [{ Path: null, State: 'Running', BotID: 'B1' }], SlashCommands: [] } };
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context());
        expect(result.Output?.Platforms[1]).toEqual({
            Platform: 'Slack', Enabled: true, EndpointBaseURL: 'https://api.example.org/api/webhook/slack', States: [{ Path: null, State: 'Running', Reason: null }],
        });
    });

    it('refuses a caller without read permission', async () => {
        const result = await new MessagingBotsGetSetupInfoServerOperation().ExecuteServer({}, context({ ...READ_ONLY, CanRead: false }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Save', () => {
    it('saves a new agent bot with a path made from the agent name', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());

        expect(result.Output).toEqual({
            Success: true, Errors: [], BotID: 'NEW-BOT-ID', Path: 'sage', EndpointURL: 'https://api.example.org/api/webhook/teams/sage',
        });
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(
            expect.objectContaining({
                Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, Path: 'sage',
                Login: { tenantId: TENANT_ID, clientId: APP_ID, clientSecret: 'the-secret' },
            }),
            expect.anything(),
            user,
            CredentialEngine.Instance,
        );
    });

    it('adds -2 when the path is taken', async () => {
        state.bots = [{ ID: 'B9', Platform: 'Teams', Name: 'Helper', AgentID: OTHER_AGENT_ID, AppID: OTHER_APP_ID, Path: 'sage', CredentialID: 'C9' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(result.Output?.Path).toBe('sage-2');
    });

    it('keeps the path of an existing bot and passes an empty secret through', async () => {
        state.bots = [{ ID: 'B1', Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, AppID: APP_ID, Path: 'my-sage', CredentialID: 'C1' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ BotID: 'B1', ClientSecret: '' }), context());

        expect(result.Output?.Path).toBe('my-sage');
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(expect.objectContaining({ BotID: 'B1', Login: expect.objectContaining({ clientSecret: '' }), Path: 'my-sage' }), expect.anything(), user, CredentialEngine.Instance);
    });

    it('returns a message for each failed check and saves nothing', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AppID: 'abc', TenantID: 'contoso.com' }), context());

        expect(result.Output?.Success).toBe(false);
        expect(result.Output?.Errors.map((error) => error.Field)).toEqual(['AppID', 'TenantID']);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('refuses an agent that cannot be run directly', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AgentID: OTHER_AGENT_ID, Name: 'Helper' }), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'AgentID', Message: 'The agent cannot be run directly, so it cannot have its own app.' }]);
    });

    it('turns a store field error into a field message', async () => {
        vi.mocked(SaveMessagingBotWithCredential).mockRejectedValueOnce(new MessagingBotWriteError('TenantID', 'Enter the tenant ID.'));
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'TenantID', Message: 'Enter the tenant ID.' }]);
    });

    it('never returns the secret', async () => {
        const ok = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        const failed = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ AppID: 'abc' }), context());
        expect(JSON.stringify([ok, failed])).not.toContain('the-secret');
    });

    it('refuses a new bot without create permission', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context({ ...READ_ONLY, CanUpdate: true }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Save Teams refresh', () => {
    function configureRefresh(refresh: () => Promise<void>): void {
        MessagingBotServerContext.Instance.Configure({
            GetTeamsExtension: () => FindTeamsExtension(state.extensions, {}),
            EndpointURL: (subpath) => `https://api.example.org/api${subpath}`,
            GetTeamsHealth: async () => state.health,
            RefreshTeamsBots: refresh,
        });
    }

    it('waits for the Teams bots to load the saved bot before it returns', async () => {
        let refreshed = false;
        configureRefresh(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            refreshed = true;
        });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(result.Output?.Success).toBe(true);
        expect(refreshed).toBe(true);
    });

    it('returns the saved bot when the refresh fails', async () => {
        const refresh = vi.fn(async () => { throw new Error('host down'); });
        configureRefresh(refresh);
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput(), context());
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(result.Output).toMatchObject({ Success: true, BotID: 'NEW-BOT-ID' });
    });
});

describe('MessagingBots.CheckLogin', () => {
    it('uses the stored tenant and secret of a bot when the input leaves them empty', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const bot = { AppID: APP_ID, CredentialID: 'C1', Load: vi.fn(async () => true) };

        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ BotID: 'B1' }, context(FULL, { 'MJ: Messaging Bots': bot }));

        expect(result.Output?.Success).toBe(true);
        expect(CredentialEngine.Instance.GetCredential).toHaveBeenCalledWith('Teams app: Sage', { credentialId: 'C1', contextUser: user, subsystem: 'Agent Relay' });
        const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
        expect(body.get('client_secret')).toBe('stored-secret');
        expect(JSON.stringify(result)).not.toContain('stored-secret');
        vi.unstubAllGlobals();
    });
    it('says that the app was not found for an unknown bot ID', async () => {
        const bot = { AppID: APP_ID, CredentialID: 'C1', Load: vi.fn(async () => false) };
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ BotID: 'B1' }, context(FULL, { 'MJ: Messaging Bots': bot }));
        expect(result.Output).toEqual({ Success: false, Message: 'The app was not found.' });
    });
    it('needs update permission to check the stored login of a bot', async () => {
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ BotID: 'B1' }, context({ ...READ_ONLY, CanCreate: true }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.BuildAppPackage', () => {
    it('passes the Explorer host as the valid domain and returns the zip as base64', async () => {
        const result = await new MessagingBotsBuildAppPackageServerOperation().ExecuteServer({ BotID: 'B1' }, context());

        expect(result.Output).toEqual({ FileName: 'sage-1.0.4.zip', ZipBase64: Buffer.from('zip').toString('base64'), AppVersion: '1.0.4' });
        expect(BuildMessagingBotAppPackage).toHaveBeenCalledWith('B1', user, expect.anything(), { ValidDomains: ['mj.example.org'], AllowedAgentIDs: undefined });
    });

    it('refuses a caller without update permission', async () => {
        const result = await new MessagingBotsBuildAppPackageServerOperation().ExecuteServer({ BotID: 'B1' }, context(READ_ONLY));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.GetIcon', () => {
    it('returns the agent color icon and its source', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: SAGE_ID }, context(READ_ONLY));
        expect(result.Output).toEqual({ PngBase64: Buffer.from([1, 2, 3]).toString('base64'), Source: 'FontAwesome' });
    });

    it('returns the MJ icon when no agent is given', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({}, context(READ_ONLY));
        expect(result.Output).toEqual({ PngBase64: Buffer.from([9]).toString('base64'), Source: 'MJ' });
    });

    it('refuses an unknown agent', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: OTHER_APP_ID }, context(READ_ONLY));
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('The agent was not found.');
    });

    it('refuses a caller without read permission', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: SAGE_ID }, context({ ...READ_ONLY, CanRead: false }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Delete', () => {
    it('deletes the bot with its credential', async () => {
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'B1' }, context());
        expect(result.Output).toEqual({ Deleted: true });
        expect(DeleteMessagingBotWithCredential).toHaveBeenCalledWith('B1', expect.anything(), user);
    });

    it('returns Deleted false for an unknown bot', async () => {
        vi.mocked(DeleteMessagingBotWithCredential).mockRejectedValueOnce(new MessagingBotWriteError('BotID', 'The app was not found.'));
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'nope' }, context());
        expect(result.Output).toEqual({ Deleted: false });
    });

    it('refuses a caller without delete permission', async () => {
        const result = await new MessagingBotsDeleteServerOperation().ExecuteServer({ BotID: 'B1' }, context(READ_ONLY));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots.Save input rules', () => {
    const SAGE_BOT = { ID: 'B1', Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, AppID: APP_ID, Path: 'sage', CredentialID: 'C1' };

    it('returns a Name error when the name is not a string', async () => {
        const wireInput = { ...saveInput(), Name: 42 } as unknown as MessagingBotsSaveInput;
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(wireInput, context());

        expect(result.ResultCode).toBe('SUCCESS');
        expect(result.Output?.Success).toBe(false);
        expect(result.Output?.Errors).toContainEqual({ Field: 'Name', Message: 'Enter a name.' });
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('refuses a whitespace-only secret on create', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ ClientSecret: '   ' }), context());

        expect(result.Output?.Errors).toEqual([{ Field: 'ClientSecret', Message: 'Enter the client secret.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('refuses a whitespace-only secret on update', async () => {
        state.bots = [SAGE_BOT];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ BotID: 'B1', ClientSecret: '   ' }), context());

        expect(result.Output?.Errors).toEqual([{ Field: 'ClientSecret', Message: 'Enter the client secret.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('returns only a BotID error for an unknown bot and does not call the store', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ BotID: 'NOPE', AppID: 'abc', ClientSecret: '   ' }), context());

        expect(result.Output?.Success).toBe(false);
        expect(result.Output?.Errors).toEqual([{ Field: 'BotID', Message: 'The app was not found.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('asks for the secret when an update changes the App ID', async () => {
        state.bots = [SAGE_BOT];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(saveInput({ BotID: 'B1', AppID: OTHER_APP_ID, ClientSecret: '' }), context());

        expect(result.Output?.Errors).toEqual([{ Field: 'ClientSecret', Message: 'Enter the client secret of the new app ID.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });
});

describe('MessagingBots.Save for Slack', () => {
    const SLACK_BOT = { ID: 'S1', Platform: 'Slack', Name: 'Helper', AgentID: OTHER_AGENT_ID, AppID: SLACK_APP_ID, Path: 'sage', CredentialID: 'C9' };

    beforeEach(() => {
        state.extensions = [TEAMS, SLACK];
    });

    it('saves a new Slack app with its path and Slack login values', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput(), context());

        expect(result.Output).toEqual({
            Success: true, Errors: [], BotID: 'NEW-BOT-ID', Path: 'sage', EndpointURL: 'https://api.example.org/api/webhook/slack/apps/sage',
        });
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(
            expect.objectContaining({ Platform: 'Slack', AppID: SLACK_APP_ID, Path: 'sage', Login: { botToken: 'xoxb-test', signingSecret: 'test-secret' } }),
            expect.anything(),
            user,
            CredentialEngine.Instance,
        );
    });

    it('passes the app-level token with Socket Mode and returns no request URL', async () => {
        const input = slackSaveInput({ AppToken: 'xapp-1', AppSettings: { SocketMode: true } });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(input, context());
        expect(result.Output?.EndpointURL).toBeNull();
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(
            expect.objectContaining({ Login: { botToken: 'xoxb-test', signingSecret: 'test-secret', appToken: 'xapp-1' } }), expect.anything(), user, CredentialEngine.Instance,
        );
    });

    it('refuses an App ID that is not a Slack App ID', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ AppID: APP_ID }), context());
        expect(result.Output?.Errors.map((error) => error.Field)).toEqual(['AppID']);
    });

    it('refuses an App ID that another Slack app uses', async () => {
        state.bots = [{ ...SLACK_BOT, Path: 'helper' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput(), context());
        expect(result.Output?.Errors.map((error) => error.Field)).toEqual(['AppID']);
    });

    it('Save refuses a Slack bot token that is not xoxb-', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ BotToken: 'xapp-1' }), context());
        expect(result.Output?.Errors).toContainEqual({ Field: 'BotToken', Message: expect.any(String) });
    });

    it('refuses an app-level token that is not xapp- with Socket Mode', async () => {
        const input = slackSaveInput({ AppToken: 'xoxb-2', AppSettings: { SocketMode: true } });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(input, context());
        expect(result.Output?.Errors).toContainEqual({ Field: 'AppToken', Message: expect.any(String) });
    });

    it('checks the texts against the Slack limits', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ AppSettings: { ShortName: 'x'.repeat(36) } }), context());
        expect(result.Output?.Errors.map((error) => error.Field)).toEqual(['AppSettings.ShortName']);
    });

    it('refuses a path that another Slack app has', async () => {
        state.bots = [{ ...SLACK_BOT, AppID: 'A0OTHERAPP1' }];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput(), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'Path', Message: 'The path is taken. Make the manifest again.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('refuses a new agent app without a valid path', async () => {
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ Path: 'Not A Path' }), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'Path', Message: 'The path is taken. Make the manifest again.' }]);
    });

    it('refreshes the Slack apps after a Slack save', async () => {
        const refreshSlack = vi.fn(async () => undefined);
        const refreshTeams = vi.fn(async () => undefined);
        MessagingBotServerContext.Instance.Configure({
            GetTeamsExtension: () => FindTeamsExtension(state.extensions, {}),
            GetSlackExtension: () => ({ RootPath: SLACK.RootPath }),
            EndpointURL: (subpath) => `https://api.example.org/api${subpath}`,
            RefreshTeamsBots: refreshTeams,
            RefreshSlackApps: refreshSlack,
        });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput(), context());
        expect(result.Output?.Success).toBe(true);
        expect(refreshSlack).toHaveBeenCalledTimes(1);
        expect(refreshTeams).not.toHaveBeenCalled();
    });
});

describe('MessagingBots.CheckLogin for Slack', () => {
    function slackFetch(authReply: Record<string, unknown>, appID = SLACK_APP_ID) {
        return vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('auth.test') ? authReply : { ok: true, bot: { app_id: appID } })));
    }

    it('accepts a token of the app', async () => {
        vi.stubGlobal('fetch', slackFetch({ ok: true, bot_id: 'B1', team: 'Acme' }));
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ Platform: 'Slack', AppID: SLACK_APP_ID, BotToken: 'xoxb-1' }, context());
        expect(result.Output?.Success).toBe(true);
        expect(JSON.stringify(result)).not.toContain('xoxb-1');
        vi.unstubAllGlobals();
    });

    it("returns Slack's error code", async () => {
        vi.stubGlobal('fetch', slackFetch({ ok: false, error: 'invalid_auth' }));
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ Platform: 'Slack', AppID: SLACK_APP_ID, BotToken: 'xoxb-1' }, context());
        expect(result.Output).toEqual({ Success: false, Message: 'invalid_auth' });
        vi.unstubAllGlobals();
    });

    it('refuses a token of another app', async () => {
        vi.stubGlobal('fetch', slackFetch({ ok: true, bot_id: 'B1' }, 'A0OTHERAPP1'));
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ Platform: 'Slack', AppID: SLACK_APP_ID, BotToken: 'xoxb-1' }, context());
        expect(result.Output).toEqual({ Success: false, Message: 'The token belongs to another Slack app.' });
        vi.unstubAllGlobals();
    });

    it('uses the stored token of an app', async () => {
        vi.mocked(CredentialEngine.Instance.GetCredential).mockResolvedValueOnce({ values: { botToken: 'xoxb-stored', signingSecret: 's' } } as never);
        const fetchMock = slackFetch({ ok: true, bot_id: 'B1' });
        vi.stubGlobal('fetch', fetchMock);
        const bot = { AppID: SLACK_APP_ID, CredentialID: 'C1', Platform: 'Slack', Load: vi.fn(async () => true) };
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ Platform: 'Slack', BotID: 'S1' }, context(FULL, { 'MJ: Messaging Bots': bot }));
        expect(result.Output?.Success).toBe(true);
        const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer xoxb-stored');
        vi.unstubAllGlobals();
    });
});

describe('MessagingBots.GetSlackManifest', () => {
    const manifestInput = { AgentID: SAGE_ID, Name: 'Sage', ShortDescription: 'Ask Sage.' };

    beforeEach(() => {
        state.extensions = [TEAMS, SLACK];
    });

    function parsed(output: { ManifestJSON: string } | undefined) {
        return JSON.parse(output?.ManifestJSON ?? '{}');
    }

    it('gives a new agent app a free path and its request URLs', async () => {
        state.bots = [{ ID: 'S9', Platform: 'Slack', Name: 'Other', AgentID: OTHER_AGENT_ID, AppID: 'A0OTHERAPP1', Path: 'sage', CredentialID: 'C9' }];
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer(manifestInput, context());
        expect(result.Output?.Path).toBe('sage-2');
        const manifest = parsed(result.Output);
        expect(manifest.settings.event_subscriptions.request_url).toBe('https://api.example.org/api/webhook/slack/apps/sage-2');
        expect(manifest.settings.interactivity.request_url).toBe('https://api.example.org/api/webhook/slack/apps/sage-2/interact');
        expect(manifest.display_information.background_color).toBe('#0076B6');
        expect(result.Output?.CreateAppURL).toContain('https://api.slack.com/apps?new_app=1&manifest_json=');
    });

    it('keeps the path of an existing app', async () => {
        state.bots = [{ ID: 'S1', Platform: 'Slack', Name: 'Sage', AgentID: SAGE_ID, AppID: SLACK_APP_ID, Path: 'my-sage', CredentialID: 'C1' }];
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer({ ...manifestInput, BotID: 'S1' }, context());
        expect(result.Output?.Path).toBe('my-sage');
    });

    it('gives the All agents app the slash commands and the App listing accent color', async () => {
        state.publisher = { AccentColor: '#112233' };
        state.slackHealth = { Details: { bots: [], SlashCommands: [{ Command: '/sage', AgentName: 'Sage' }] } };
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer({ Name: 'MJ', ShortDescription: 'Ask MJ.' }, context());
        expect(result.Output?.Path).toBeNull();
        const manifest = parsed(result.Output);
        expect(manifest.features.slash_commands).toEqual([
            { command: '/sage', url: 'https://api.example.org/api/webhook/slack/slash', description: 'Ask Sage', should_escape: false },
        ]);
        expect(manifest.settings.event_subscriptions.request_url).toBe('https://api.example.org/api/webhook/slack');
        expect(manifest.display_information.background_color).toBe('#112233');
    });

    it('needs no public HTTPS address with Socket Mode', async () => {
        configureContext('http://localhost:4001');
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer({ ...manifestInput, SocketMode: true }, context());
        expect(parsed(result.Output).settings.socket_mode_enabled).toBe(true);
    });

    it('gives the All agents app in Socket Mode slash commands without a url', async () => {
        configureContext('http://localhost:4001');
        state.slackHealth = { Details: { bots: [], SlashCommands: [{ Command: '/sage', AgentName: 'Sage' }] } };
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer({ Name: 'MJ', ShortDescription: 'Ask MJ.', SocketMode: true }, context());
        expect(parsed(result.Output).features.slash_commands).toEqual([{ command: '/sage', description: 'Ask Sage', should_escape: false }]);
    });

    it('refuses Request URL mode without a public HTTPS address', async () => {
        configureContext('http://localhost:4001');
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer(manifestInput, context());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('MJAPI has no public HTTPS address. Use Socket Mode, or set MJAPI_PUBLIC_URL.');
    });

    it('refuses a new app without create permission', async () => {
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer(manifestInput, context({ ...READ_ONLY, CanUpdate: true }));
        expect(result.ResultCode).toBe('FORBIDDEN');
    });
});

describe('MessagingBots Slack app package and icon', () => {
    it('BuildAppPackage refuses a Slack app', async () => {
        state.bots = [{ ID: 'S1', Platform: 'Slack', Name: 'Sage', AgentID: SAGE_ID, AppID: SLACK_APP_ID, Path: 'sage', CredentialID: 'C1' }];
        const result = await new MessagingBotsBuildAppPackageServerOperation().ExecuteServer({ BotID: 'S1' }, context());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('Slack apps have no app package. Use the manifest.');
        expect(BuildMessagingBotAppPackage).not.toHaveBeenCalled();
    });

    it('GetIcon returns the 512 px icon for Size 512', async () => {
        const result = await new MessagingBotsGetIconServerOperation().ExecuteServer({ AgentID: SAGE_ID, Size: 512 }, context(READ_ONLY));
        expect(result.Output).toEqual({ PngBase64: Buffer.from([512 % 256, 1]).toString('base64'), Source: 'FontAwesome' });
        expect(GetAgentColorIcon).toHaveBeenCalledWith(expect.objectContaining({ AgentID: SAGE_ID, AgentName: 'Sage' }), 512);
    });
});

describe('MessagingBots platform of an existing app', () => {
    const TEAMS_BOT = { ID: 'B1', Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, AppID: APP_ID, Path: 'sage', CredentialID: 'C1' };
    const SLACK_BOT = { ID: 'S1', Platform: 'Slack', Name: 'Sage', AgentID: SAGE_ID, AppID: SLACK_APP_ID, Path: 'sage', CredentialID: 'C9' };

    beforeEach(() => {
        state.extensions = [TEAMS, SLACK];
    });

    it('Save refuses an update that moves an app to another platform', async () => {
        state.bots = [TEAMS_BOT];
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(slackSaveInput({ BotID: 'B1' }), context());
        expect(result.Output?.Errors).toEqual([{ Field: 'Platform', Message: 'An app cannot move to another platform.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('Save keeps the platform of the app when the update has no Platform', async () => {
        state.bots = [SLACK_BOT];
        const input = slackSaveInput({ BotID: 'S1', Platform: undefined, BotToken: '', SigningSecret: '' });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(input, context());
        expect(result.Output?.Success).toBe(true);
        expect(SaveMessagingBotWithCredential).toHaveBeenCalledWith(expect.objectContaining({ Platform: 'Slack' }), expect.anything(), user, CredentialEngine.Instance);
    });

    it('CheckLogin with a BotID uses the platform of the app', async () => {
        vi.mocked(CredentialEngine.Instance.GetCredential).mockResolvedValueOnce({ values: { botToken: 'xoxb-stored', signingSecret: 's' } } as never);
        const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('auth.test') ? { ok: true, bot_id: 'B1' } : { ok: true, bot: { app_id: SLACK_APP_ID } })));
        vi.stubGlobal('fetch', fetchMock);
        const bot = { AppID: SLACK_APP_ID, CredentialID: 'C1', Platform: 'Slack', Load: vi.fn(async () => true) };
        const result = await new MessagingBotsCheckLoginServerOperation().ExecuteServer({ BotID: 'S1' }, context(FULL, { 'MJ: Messaging Bots': bot }));
        expect(result.Output?.Success).toBe(true);
        expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toContain('slack.com');
        vi.unstubAllGlobals();
    });

    it('GetSlackManifest refuses an app that is not a Slack app', async () => {
        state.bots = [TEAMS_BOT];
        const result = await new MessagingBotsGetSlackManifestServerOperation().ExecuteServer({ BotID: 'B1', Name: 'Sage', ShortDescription: 'Ask Sage.' }, context());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('This app is not a Slack app.');
    });
});

describe('MessagingBots.Save for Slack with a new App ID', () => {
    const SLACK_BOT = { ID: 'S1', Platform: 'Slack', Name: 'Sage', AgentID: SAGE_ID, AppID: SLACK_APP_ID, Path: 'sage', CredentialID: 'C9' };

    beforeEach(() => {
        state.extensions = [TEAMS, SLACK];
        state.bots = [SLACK_BOT];
    });

    it('needs the bot token and the signing secret of the new app', async () => {
        const input = slackSaveInput({ BotID: 'S1', AppID: 'A0NEWAPP01', BotToken: '', SigningSecret: '' });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(input, context());
        expect(result.Output?.Errors.map((error) => error.Field).sort()).toEqual(['BotToken', 'SigningSecret']);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });

    it('also needs the app-level token with Socket Mode', async () => {
        const input = slackSaveInput({ BotID: 'S1', AppID: 'A0NEWAPP01', BotToken: 'xoxb-new', SigningSecret: 'new-secret', AppToken: null, AppSettings: { SocketMode: true } });
        const result = await new MessagingBotsSaveServerOperation().ExecuteServer(input, context());
        expect(result.Output?.Errors).toEqual([{ Field: 'AppToken', Message: 'Socket Mode needs the app-level token. It starts with xapp-.' }]);
        expect(SaveMessagingBotWithCredential).not.toHaveBeenCalled();
    });
});
