import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MessagingNotificationSender } from '../base/MessagingNotificationSender.js';
import { BuildTeamsAppAdapterSettings, ReadTeamsAppLogin, ToTeamsAuthConfig } from '../teams/teams-app-settings.js';
import { TeamsMainRecord, TeamsSageRecord, SLACK_SAGE_AGENT_ID, TEAMS_MAIN_APP_ID, TEAMS_TENANT_ID } from './fakes/slack-app-fakes.js';

describe('MessagingNotificationSender', () => {
    it('sends DMs through the host MainApp and skips inactive users', async () => {
        const sendDM = vi.fn(async () => true);
        const sender = new MessagingNotificationSender('Microsoft Teams', {
            MainApp: { Adapter: { SendDirectMessage: sendDM } },
            FindByAppID: () => undefined,
        });

        expect(await sender.SendNotification({ ID: 'u1', IsActive: false } as UserInfo, { Title: 'Hi', Message: 'Body', TypeName: 'Test' })).toBe(false);
        expect(sendDM).not.toHaveBeenCalled();

        expect(await sender.SendNotification({ ID: 'u1', IsActive: true } as UserInfo, { Title: 'Hi', Message: 'Body', TypeName: 'Test' })).toBe(true);
        expect(sendDM).toHaveBeenCalledWith(expect.objectContaining({ ID: 'u1' }), '**Hi**\n\nBody');
    });

    it('routes channel notifications by MessagingAppID for both Teams (StartChannelThread) and Slack (SendChannelMessage)', async () => {
        const startThread = vi.fn(async () => ({ ExternalThreadID: 'thread-1' }));
        const sendSlackChannel = vi.fn(async () => true);

        const teamsSender = new MessagingNotificationSender('Microsoft Teams', {
            MainApp: null,
            FindByAppID: (id) => (id === 'teams-app-1' ? { Adapter: { StartChannelThread: startThread } } : undefined),
        });
        const slackSender = new MessagingNotificationSender('Slack', {
            MainApp: null,
            FindByAppID: (id) => (id === 'slack-app-1' ? { Adapter: { SendChannelMessage: sendSlackChannel } } : undefined),
        });

        expect(teamsSender.CanSendForApp('teams-app-1')).toBe(true);
        expect(teamsSender.CanSendForApp('slack-app-1')).toBe(false);
        expect(
            await teamsSender.SendChannelNotification(
                { ID: 't1', MessagingAppID: 'teams-app-1', ExternalTargetID: '19:ops@thread.tacv2' },
                { Title: 'Job Failed', Message: 'Sync timed out', TypeName: 'Scheduled Job' },
            ),
        ).toBe(true);
        expect(startThread).toHaveBeenCalledWith('19:ops@thread.tacv2', '**Job Failed**\n\nSync timed out');

        expect(slackSender.CanSendForApp('slack-app-1')).toBe(true);
        expect(
            await slackSender.SendChannelNotification(
                { ID: 't2', MessagingAppID: 'slack-app-1', ExternalTargetID: 'C0OPS' },
                { Title: 'Job Failed', Message: 'Sync timed out', TypeName: 'Scheduled Job' },
            ),
        ).toBe(true);
        expect(sendSlackChannel).toHaveBeenCalledWith('C0OPS', '**Job Failed**\n\nSync timed out');
    });
});

describe('teams-app-settings', () => {
    it('validates Teams App credentials and builds auth config', () => {
        const login = ReadTeamsAppLogin(TEAMS_MAIN_APP_ID, {
            tenantId: TEAMS_TENANT_ID,
            clientId: TEAMS_MAIN_APP_ID,
            clientSecret: 'super-secret',
        });
        expect(ToTeamsAuthConfig(login)).toEqual({
            MicrosoftAppId: TEAMS_MAIN_APP_ID,
            MicrosoftAppPassword: 'super-secret',
            MicrosoftAppType: 'SingleTenant',
            MicrosoftAppTenantId: TEAMS_TENANT_ID,
        });
    });

    it('builds adapter settings for All Agents, single Assigned Agent, and multi Assigned Agents', () => {
        const base = { DefaultAgentName: 'Default', ContextUserEmail: 'bot@example.com' };
        const login = { ExternalAppID: TEAMS_MAIN_APP_ID, Secret: 'sec', TenantID: 'botframework.com' };

        const all = BuildTeamsAppAdapterSettings(base, TeamsMainRecord(), [], null, login);
        expect(all.MicrosoftAppPassword).toBeUndefined();
        expect(all.LockToDefaultAgent).toBeUndefined();

        const single = BuildTeamsAppAdapterSettings(base, TeamsSageRecord(), [SLACK_SAGE_AGENT_ID], 'Sage', login);
        expect(single.LockToDefaultAgent).toBe(true);
        expect(single.DefaultAgentName).toBe('Sage');

        const multi = BuildTeamsAppAdapterSettings(base, TeamsSageRecord(), [SLACK_SAGE_AGENT_ID, 'agent-2'], 'Sage', login);
        expect(multi.LockToDefaultAgent).toBe(false);
        expect(multi.AllowedAgentIDs).toEqual([SLACK_SAGE_AGENT_ID, 'agent-2']);
    });
});
