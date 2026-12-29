import { describe, expect, it } from 'vitest';
import {
    CredentialNameForApp,
    ExternalAppIDFormatProblem,
    FindAgentsForApp,
    FindAppByPath,
    FindAppForAgent,
    FindDefaultApp,
    IsGuid,
    IsSlackAppID,
    IsValidTeamsTenant,
    IsValidWebhookPath,
    MakeWebhookPath,
    MessagingAppFieldProblems,
    NormalizeMessagingProviderName,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    TrimChar,
} from '../custom/MessagingApps/messaging-app-rules';

const TEAMS_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const SLACK_ID = '552ff6bb-15bd-40d2-84d2-99d64ffb995b';

describe('TrimChar', () => {
    it('strips leading and trailing occurrences in linear time', () => {
        expect(TrimChar('---hello-world---', '-')).toBe('hello-world');
        expect(TrimChar('///path/to/app///', '/')).toBe('path/to/app');
        expect(TrimChar('----', '-')).toBe('');
        expect(TrimChar('clean', '-')).toBe('clean');
    });
});

describe('messaging-app-rules', () => {
    it('normalizes provider names', () => {
        expect(NormalizeMessagingProviderName('Teams')).toBe(TEAMS_PROVIDER_NAME);
        expect(NormalizeMessagingProviderName('Microsoft Teams')).toBe(TEAMS_PROVIDER_NAME);
        expect(NormalizeMessagingProviderName('slack')).toBe(SLACK_PROVIDER_NAME);
        expect(NormalizeMessagingProviderName('SendGrid')).toBeNull();
    });

    it('validates GUIDs, Slack App IDs, and Teams tenants', () => {
        expect(IsGuid('11111111-2222-3333-4444-555555555555')).toBe(true);
        expect(IsGuid('not-a-guid')).toBe(false);
        expect(IsSlackAppID('A0123ABC99')).toBe(true);
        expect(IsSlackAppID('B0123ABC99')).toBe(false);
        expect(IsValidTeamsTenant('botframework.com')).toBe(true);
        expect(IsValidTeamsTenant('11111111-2222-3333-4444-555555555555')).toBe(true);
        expect(IsValidTeamsTenant('contoso.onmicrosoft.com')).toBe(false);
    });

    it('validates ExternalAppID per provider', () => {
        expect(ExternalAppIDFormatProblem('Microsoft Teams', '11111111-2222-3333-4444-555555555555')).toBeNull();
        expect(ExternalAppIDFormatProblem('Microsoft Teams', 'A0123')).toContain('GUID');
        expect(ExternalAppIDFormatProblem('Slack', 'A0123ABC')).toBeNull();
        expect(ExternalAppIDFormatProblem('Slack', '11111111-2222-3333-4444-555555555555')).toContain('Slack App ID');
    });

    it('builds and validates webhook paths without polynomial regexes', () => {
        expect(IsValidWebhookPath('sage-agent')).toBe(true);
        expect(IsValidWebhookPath('Sage')).toBe(false);
        expect(IsValidWebhookPath('sage--agent')).toBe(false);
        expect(IsValidWebhookPath('-sage')).toBe(false);

        expect(MakeWebhookPath('  Sage!! (2026)  ', [])).toBe('sage-2026');
        expect(MakeWebhookPath('Sage', ['sage', 'sage-2'])).toBe('sage-3');
        expect(MakeWebhookPath('---', [])).toBe('agent');
    });

    it('formats credential names cleanly', () => {
        expect(CredentialNameForApp('Microsoft Teams', 'Sage')).toBe('Teams app: Sage');
        expect(CredentialNameForApp('Slack', 'Sage')).toBe('Slack app: Sage');
    });

    it('reports field problems on MessagingApp entity fields', () => {
        expect(
            MessagingAppFieldProblems({
                CommunicationProvider: 'Microsoft Teams',
                ExternalAppID: 'bad',
                WebhookPath: 'INVALID',
            }).map((p) => p.Field),
        ).toEqual(['ExternalAppID', 'WebhookPath']);
        expect(
            MessagingAppFieldProblems({
                CommunicationProvider: 'Slack',
                ExternalAppID: 'A123XYZ',
                WebhookPath: null,
            }),
        ).toEqual([]);
    });

    it('finds default app, app by path, agents for app, and app for agent', () => {
        const apps = [
            { ID: '11111111-1111-1111-1111-111111111111', CommunicationProviderID: TEAMS_ID, WebhookPath: null, RoutingMode: 'All Agents' as const, IsDefault: true },
            { ID: '22222222-2222-2222-2222-222222222222', CommunicationProviderID: TEAMS_ID, WebhookPath: 'sage', RoutingMode: 'Assigned Agents' as const, IsDefault: false },
            { ID: '33333333-3333-3333-3333-333333333333', CommunicationProviderID: SLACK_ID, WebhookPath: 'sage', RoutingMode: 'Assigned Agents' as const, IsDefault: true },
        ];
        const appAgents = [
            { ID: 'a1', MessagingAppID: apps[1].ID, AgentID: 'agent-1', IsDefault: false },
            { ID: 'a2', MessagingAppID: apps[1].ID, AgentID: 'agent-2', IsDefault: true },
        ];

        expect(FindDefaultApp(apps, TEAMS_ID)?.ID).toBe(apps[0].ID);
        expect(FindDefaultApp(apps, SLACK_ID)?.ID).toBe(apps[2].ID);
        expect(FindAppByPath(apps, TEAMS_ID, 'SAGE')?.ID).toBe(apps[1].ID);
        expect(FindAppByPath(apps, SLACK_ID, 'sage')?.ID).toBe(apps[2].ID);
        expect(FindAgentsForApp(appAgents, apps[1].ID).map((r) => r.AgentID)).toEqual(['agent-2', 'agent-1']);
        expect(FindAppForAgent(apps, appAgents, 'agent-1', TEAMS_ID)?.ID).toBe(apps[1].ID);
        expect(FindAppForAgent(apps, appAgents, 'agent-1', SLACK_ID)).toBeUndefined();
    });
});
