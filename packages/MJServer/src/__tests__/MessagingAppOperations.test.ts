import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import {
    CheckMicrosoftLogin,
    FindSlackExtension,
    FindTeamsExtension,
    HasMessagingAppsAccess,
    ReadAppStates,
    SlackAppEndpointSubpath,
    TeamsAppEndpointSubpath,
} from '../operations/messaging-app-operation-helpers.js';
import { MessagingAppServerContext } from '../operations/messaging-app-server-context.js';
import {
    MessagingAppsGetStatusOperationServer,
    MessagingAppsSaveOperationServer,
    MessagingAppsVerifyCredentialsOperationServer,
} from '../operations/MessagingAppOperations.js';

const TEAMS_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const SLACK_ID = '552ff6bb-15bd-40d2-84d2-99d64ffb995b';

const engineState = vi.hoisted(() => ({
    providers: [
        { ID: 'ab106cdc-7805-486c-a13c-35a32b5a67aa', Name: 'Microsoft Teams' },
        { ID: '552ff6bb-15bd-40d2-84d2-99d64ffb995b', Name: 'Slack' },
    ],
    publisher: null as Record<string, string> | null,
    apps: [] as Array<Record<string, unknown>>,
    storedCreds: {} as Record<string, string>,
    savedWrite: null as Record<string, unknown> | null,
    slackLoginResult: { Success: true, AppID: 'A0OTHER', TeamName: 'Acme' } as { Success: true; AppID: string; TeamName: string } | { Success: false; Message: string },
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingAppEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get MessagingProviders() { return engineState.providers; },
            get TeamsPublisherDetails() { return engineState.publisher; },
            get Apps() { return engineState.apps; },
            AppsForProvider: (providerID: string) => engineState.apps.filter((a) => a.CommunicationProviderID === providerID),
            ProviderByID: (id: string) => engineState.providers.find((p) => p.ID.toLowerCase() === id.toLowerCase()),
            ProviderByName: (name: string) => engineState.providers.find((p) => p.Name.toLowerCase() === name.toLowerCase()),
            IsMessagingProvider: (id: string) => engineState.providers.some((p) => p.ID.toLowerCase() === id.toLowerCase()),
            DefaultApp: () => undefined,
        },
    },
    ReadMessagingAppLogin: vi.fn(async () => engineState.storedCreds),
    ReadSlackAppLogin: vi.fn(async () => engineState.slackLoginResult),
    SaveMessagingAppWithCredential: vi.fn(async (write: Record<string, unknown>) => {
        engineState.savedWrite = write;
        return { ID: write.AppID ?? 'saved-id', WebhookPath: write.WebhookPath ?? null, ConfigurationObject: write.Configuration ?? null };
    }),
}));

vi.mock('@memberjunction/credentials', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/credentials')>()),
    CredentialEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
        },
    },
}));

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/ai-engine-base')>()),
    AIEngineBase: {
        Instance: {
            Config: vi.fn(async () => undefined),
            Agents: [],
        },
    },
}));

describe('messaging-app-operation-helpers', () => {
    it('builds Teams and Slack webhook subpaths cleanly without regex backtracking', () => {
        expect(TeamsAppEndpointSubpath('/webhook/teams///', null)).toBe('/webhook/teams');
        expect(TeamsAppEndpointSubpath('/webhook/teams/', 'sage')).toBe('/webhook/teams/sage');
        expect(SlackAppEndpointSubpath('/webhook/slack///', null)).toBe('/webhook/slack');
        expect(SlackAppEndpointSubpath('/webhook/slack/', 'sage')).toBe('/webhook/slack/apps/sage');
    });

    it('reads live app states from extension health details', () => {
        expect(
            ReadAppStates({
                apps: [
                    { AppID: 'a1', WebhookPath: null, State: 'Running' },
                    { AppID: 'a2', WebhookPath: 'sage', State: 'Failed', Reason: 'Bad secret' },
                    { bad: true },
                ],
            }),
        ).toEqual([
            { AppID: 'a1', WebhookPath: null, State: 'Running', Reason: null },
            { AppID: 'a2', WebhookPath: 'sage', State: 'Failed', Reason: 'Bad secret' },
        ]);
    });

    it('finds enabled Teams and Slack extensions', () => {
        expect(FindTeamsExtension([{ Enabled: true, DriverClass: 'TeamsMessagingExtension', RootPath: '/t' }], {})).toEqual({
            RootPath: '/t',
            ExplorerBaseURL: null,
            AllowedAgentIDs: undefined,
        });
        expect(FindSlackExtension([{ Enabled: false, DriverClass: 'SlackMessagingExtension' }])).toBeNull();
    });

    it('checks entity permissions on MJ: Messaging Apps', () => {
        const provider = {
            EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: true, CanDelete: false }) }),
        } as unknown as IMetadataProvider;
        const user = { ID: 'u1' } as UserInfo;
        expect(HasMessagingAppsAccess(provider, user, 'read')).toBe(true);
        expect(HasMessagingAppsAccess(provider, user, 'create')).toBe(false);
        expect(HasMessagingAppsAccess(provider, user, 'createOrUpdate')).toBe(true);
    });

    it('validates GUID and tenant before calling Microsoft OAuth', async () => {
        const res = await CheckMicrosoftLogin({ ExternalAppID: 'not-a-guid', TenantID: 'botframework.com', Secret: 'x' });
        expect(res.Success).toBe(false);
        expect(res.Message).toContain('GUID');
    });
});

describe('MessagingAppsGetStatusOperationServer', () => {
    beforeEach(() => {
        MessagingAppServerContext.Instance.Configure({
            GetTeamsExtension: () => ({ RootPath: '/webhook/teams', ExplorerBaseURL: 'https://mj.example.org', AllowedAgentIDs: undefined }),
            GetSlackExtension: () => ({ RootPath: '/webhook/slack' }),
            EndpointURL: (subpath) => `https://api.example.org${subpath}`,
            GetTeamsHealth: async () => ({ Details: { apps: [{ AppID: 't1', WebhookPath: null, State: 'Running' }] } }),
            GetSlackHealth: async () => ({ Details: { apps: [] } }),
        });
    });

    it('returns provider status, endpoint base URLs, live states, and missing publisher fields', async () => {
        const op = new MessagingAppsGetStatusOperationServer();
        const user = { ID: 'u1' } as UserInfo;
        const provider = {
            EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }) }),
        } as unknown as IMetadataProvider;
        const ctx: RemoteOpServerContext = { provider };
        const out = await (
            op as unknown as {
                InternalExecute(
                    i: Record<string, never>,
                    p: IMetadataProvider,
                    u: UserInfo,
                    c: RemoteOpServerContext,
                ): Promise<Record<string, unknown>>;
            }
        ).InternalExecute({}, provider, user, ctx);
        expect(out.MissingPublisherFields).toEqual(['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL']);
        expect(out.Providers).toEqual([
            {
                ProviderID: TEAMS_ID,
                ProviderName: 'Microsoft Teams',
                Enabled: true,
                EndpointBaseURL: 'https://api.example.org/webhook/teams',
                States: [{ AppID: 't1', WebhookPath: null, State: 'Running', Reason: null }],
            },
            {
                ProviderID: SLACK_ID,
                ProviderName: 'Slack',
                Enabled: true,
                EndpointBaseURL: 'https://api.example.org/webhook/slack',
                States: [],
            },
        ]);
    });

    it('denies Authorize when the user lacks permission on MJ: Messaging Apps', async () => {
        const op = new MessagingAppsGetStatusOperationServer();
        const user = { ID: 'u-no-access' } as UserInfo;
        const provider = {
            EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false }) }),
        } as unknown as IMetadataProvider;
        const allowed = await (
            op as unknown as { Authorize(i: Record<string, never>, u: UserInfo, c: RemoteOpServerContext): Promise<boolean> }
        ).Authorize({}, user, { provider });
        expect(allowed).toBe(false);
    });
});

describe('MessagingAppsVerifyCredentialsOperationServer & MessagingAppsSaveOperationServer', () => {
    const user = { ID: 'u1' } as UserInfo;
    const provider = {
        EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }) }),
    } as unknown as IMetadataProvider;
    const ctx: RemoteOpServerContext = { provider };

    beforeEach(() => {
        engineState.apps = [];
        engineState.storedCreds = {};
        engineState.savedWrite = null;
        engineState.slackLoginResult = { Success: true, AppID: 'A0OTHER', TeamName: 'Acme' };
        MessagingAppServerContext.Instance.Configure({
            GetTeamsExtension: () => ({ RootPath: '/webhook/teams', ExplorerBaseURL: null, AllowedAgentIDs: undefined }),
            GetSlackExtension: () => ({ RootPath: '/webhook/slack' }),
            EndpointURL: (subpath) => `https://api.example.org${subpath}`,
            RefreshTeamsApps: async () => undefined,
            RefreshSlackApps: async () => undefined,
        });
    });

    it('rejects a Slack bot token belonging to a different Slack app', async () => {
        const op = new MessagingAppsVerifyCredentialsOperationServer();
        const out = await (
            op as unknown as {
                InternalExecute(i: Record<string, unknown>, p: IMetadataProvider, u: UserInfo, c: RemoteOpServerContext): Promise<{ Success: boolean; Message: string }>;
            }
        ).InternalExecute(
            { ProviderName: 'Slack', ExternalAppID: 'A0EXPECTED', BotToken: 'xoxb-wrong-app' },
            provider,
            user,
            ctx,
        );

        expect(out.Success).toBe(false);
        expect(out.Message).toBe('The token belongs to another Slack app.');
    });

    it('ignores AppVersion on MessagingApps.Save so saving cannot roll back a package version bump', async () => {
        engineState.apps = [
            {
                ID: 'app-1',
                CommunicationProviderID: TEAMS_ID,
                Name: 'MJ',
                ExternalAppID: '11111111-1111-1111-1111-111111111111',
                WebhookPath: null,
                RoutingMode: 'All Agents',
                IsDefault: true,
                Status: 'Active',
                ConfigurationObject: { AppVersion: '1.0.2', ShortName: 'MJ' },
            },
        ];
        const op = new MessagingAppsSaveOperationServer();
        const out = await (
            op as unknown as {
                InternalExecute(i: Record<string, unknown>, p: IMetadataProvider, u: UserInfo, c: RemoteOpServerContext): Promise<{ Success: boolean; Errors: unknown[] }>;
            }
        ).InternalExecute(
            {
                AppID: 'app-1',
                ProviderName: 'Microsoft Teams',
                Name: 'MJ',
                ExternalAppID: '11111111-1111-1111-1111-111111111111',
                RoutingMode: 'All Agents',
                Configuration: { AppVersion: '1.0.1', ShortName: 'MJ Updated' },
            },
            provider,
            user,
            ctx,
        );

        expect(out.Success).toBe(true);
        expect((engineState.savedWrite?.Configuration as Record<string, unknown>)?.AppVersion).toBe('1.0.2');
        expect((engineState.savedWrite?.Configuration as Record<string, unknown>)?.ShortName).toBe('MJ Updated');
    });

    it('rejects enabling Socket Mode on a saved Slack app that has no stored app token', async () => {
        engineState.apps = [
            {
                ID: 'slack-1',
                CommunicationProviderID: SLACK_ID,
                Name: 'MJ Slack',
                ExternalAppID: 'A0123XYZ',
                WebhookPath: null,
                RoutingMode: 'All Agents',
                IsDefault: true,
                Status: 'Active',
                ConfigurationObject: { SocketMode: false },
            },
        ];
        engineState.storedCreds = { botToken: 'xoxb-1', signingSecret: 'sec-1' };
        const op = new MessagingAppsSaveOperationServer();
        const out = await (
            op as unknown as {
                InternalExecute(i: Record<string, unknown>, p: IMetadataProvider, u: UserInfo, c: RemoteOpServerContext): Promise<{ Success: boolean; Errors: Array<{ Field: string }> }>;
            }
        ).InternalExecute(
            {
                AppID: 'slack-1',
                ProviderName: 'Slack',
                Name: 'MJ Slack',
                ExternalAppID: 'A0123XYZ',
                RoutingMode: 'All Agents',
                Configuration: { SocketMode: true },
            },
            provider,
            user,
            ctx,
        );

        expect(out.Success).toBe(false);
        expect(out.Errors.map((e) => e.Field)).toContain('AppToken');
    });
});
