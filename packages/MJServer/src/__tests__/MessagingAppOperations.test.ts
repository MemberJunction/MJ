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
import { MessagingAppsGetStatusOperationServer } from '../operations/MessagingAppOperations.js';

const TEAMS_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const SLACK_ID = '552ff6bb-15bd-40d2-84d2-99d64ffb995b';

const engineState = vi.hoisted(() => ({
    providers: [
        { ID: 'ab106cdc-7805-486c-a13c-35a32b5a67aa', Name: 'Microsoft Teams' },
        { ID: '552ff6bb-15bd-40d2-84d2-99d64ffb995b', Name: 'Slack' },
    ],
    publisher: null as Record<string, string> | null,
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core-entities')>()),
    MessagingAppEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            get MessagingProviders() { return engineState.providers; },
            get TeamsPublisherDetails() { return engineState.publisher; },
            get Apps() { return []; },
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
});
