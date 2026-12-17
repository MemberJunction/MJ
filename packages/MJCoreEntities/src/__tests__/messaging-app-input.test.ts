import { describe, expect, it } from 'vitest';
import { CheckMessagingAppInput, type MessagingAppCheckContext, type MessagingAppInputToCheck } from '../custom/MessagingApps/messaging-app-input';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '../custom/MessagingApps/messaging-app-rules';

const TEAMS_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const SLACK_ID = '552ff6bb-15bd-40d2-84d2-99d64ffb995b';

function teamsCtx(overrides: Partial<MessagingAppCheckContext> = {}): MessagingAppCheckContext {
    return {
        Apps: [],
        ProviderID: TEAMS_ID,
        ProviderName: TEAMS_PROVIDER_NAME,
        AgentProblem: null,
        ...overrides,
    };
}

function validTeamsInput(overrides: Partial<MessagingAppInputToCheck> = {}): MessagingAppInputToCheck {
    return {
        Name: 'Sage',
        ExternalAppID: '11111111-2222-3333-4444-555555555555',
        RoutingMode: 'Assigned Agents',
        AgentIDs: ['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'],
        WebhookPath: 'sage',
        TenantID: 'botframework.com',
        ClientSecret: 'secret',
        ...overrides,
    };
}

describe('CheckMessagingAppInput', () => {
    it('accepts a valid new Teams Assigned Agents app', () => {
        expect(CheckMessagingAppInput(validTeamsInput(), teamsCtx())).toEqual([]);
    });

    it('requires at least one agent for Assigned Agents mode', () => {
        const errors = CheckMessagingAppInput(validTeamsInput({ AgentIDs: [] }), teamsCtx());
        expect(errors.map((e) => e.Field)).toEqual(['AgentIDs']);
    });

    it('rejects duplicate Name, ExternalAppID, and WebhookPath within the same provider', () => {
        const existing = {
            ID: '99999999-9999-9999-9999-999999999999',
            Name: 'Sage',
            CommunicationProviderID: TEAMS_ID,
            CommunicationProvider: TEAMS_PROVIDER_NAME,
            ExternalAppID: '11111111-2222-3333-4444-555555555555',
            WebhookPath: 'sage',
            RoutingMode: 'Assigned Agents' as const,
            IsDefault: false,
            Status: 'Active' as const,
        };
        const errors = CheckMessagingAppInput(validTeamsInput(), teamsCtx({ Apps: [existing] }));
        expect(errors.map((e) => e.Field)).toEqual(['Name', 'ExternalAppID', 'WebhookPath']);

        // Updating the same app should not collide with itself, and secret is optional on update
        const updateErrors = CheckMessagingAppInput(
            validTeamsInput({ AppID: existing.ID, ClientSecret: null, TenantID: null }),
            teamsCtx({ Apps: [existing] }),
        );
        expect(updateErrors).toEqual([]);
    });

    it('validates Slack tokens, SocketMode AppToken, and Slack description limits', () => {
        const ctx: MessagingAppCheckContext = {
            Apps: [],
            ProviderID: SLACK_ID,
            ProviderName: SLACK_PROVIDER_NAME,
            AgentProblem: null,
        };
        const errors = CheckMessagingAppInput(
            {
                Name: 'MJ Slack',
                ExternalAppID: 'A0123XYZ',
                RoutingMode: 'All Agents',
                BotToken: 'bad-token',
                SigningSecret: '',
                AppToken: 'wrong',
                Configuration: { SocketMode: true, FullDescription: 'too short' },
            },
            ctx,
        );
        expect(errors.map((e) => e.Field)).toEqual(['BotToken', 'AppToken', 'Configuration.FullDescription']);

        const httpErrors = CheckMessagingAppInput(
            {
                Name: 'MJ Slack HTTP',
                ExternalAppID: 'A0123XYZ',
                RoutingMode: 'All Agents',
                BotToken: 'xoxb-valid',
                SigningSecret: '',
                Configuration: { SocketMode: false },
            },
            ctx,
        );
        expect(httpErrors.map((e) => e.Field)).toEqual(['SigningSecret']);

        const existingSlackApp = {
            ID: 'A1',
            CommunicationProviderID: SLACK_ID,
            CommunicationProvider: SLACK_PROVIDER_NAME,
            Name: 'MJ Slack',
            ExternalAppID: 'A0123XYZ',
            WebhookPath: null,
            RoutingMode: 'All Agents' as const,
            IsDefault: true,
            Status: 'Active' as const,
        };
        const socketUpgradeErrors = CheckMessagingAppInput(
            {
                AppID: 'A1',
                Name: 'MJ Slack',
                ExternalAppID: 'A0123XYZ',
                RoutingMode: 'All Agents',
                Configuration: { SocketMode: true },
            },
            { ...ctx, Apps: [existingSlackApp], HasStoredAppToken: false },
        );
        expect(socketUpgradeErrors.map((e) => e.Field)).toEqual(['AppToken']);

        const httpDowngradeErrors = CheckMessagingAppInput(
            {
                AppID: 'A1',
                Name: 'MJ Slack',
                ExternalAppID: 'A0123XYZ',
                RoutingMode: 'All Agents',
                Configuration: { SocketMode: false },
            },
            { ...ctx, Apps: [existingSlackApp], HasStoredSigningSecret: false },
        );
        expect(httpDowngradeErrors.map((e) => e.Field)).toEqual(['SigningSecret']);
    });

    it('requires a webhook path for non-default apps and allows empty webhook path for the default app', () => {
        const nonDefaultErrors = CheckMessagingAppInput(
            validTeamsInput({ IsDefault: false, WebhookPath: null }),
            teamsCtx(),
        );
        expect(nonDefaultErrors.map((e) => e.Field)).toEqual(['WebhookPath']);

        const defaultErrors = CheckMessagingAppInput(
            validTeamsInput({ RoutingMode: 'All Agents', AgentIDs: [], IsDefault: true, WebhookPath: null }),
            teamsCtx(),
        );
        expect(defaultErrors).toEqual([]);
    });
});
