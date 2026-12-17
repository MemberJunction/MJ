import { describe, expect, it, vi } from 'vitest';
import { MessagingAppEngine } from '../engines/MessagingAppEngine';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '../custom/MessagingApps/messaging-app-rules';

const TEAMS_ID = 'ab106cdc-7805-486c-a13c-35a32b5a67aa';
const SLACK_ID = '552ff6bb-15bd-40d2-84d2-99d64ffb995b';
const SENDGRID_ID = '99999999-9999-9999-9999-999999999999';
const MESSAGING_BASE_ID = 'f10102bc-de78-4b52-8a93-b1e41d4aac11';
const EMAIL_BASE_ID = 'e10102bc-de78-4b52-8a93-b1e41d4aac11';

function createEngineWithData(): MessagingAppEngine {
    const engine = Object.create(MessagingAppEngine.prototype) as MessagingAppEngine;
    const data: Record<string, unknown[]> = {
        _apps: [
            {
                ID: '11111111-1111-1111-1111-111111111111',
                Name: 'MJ Teams',
                CommunicationProviderID: TEAMS_ID,
                ExternalAppID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                WebhookPath: null,
                RoutingMode: 'All Agents',
                IsDefault: true,
                Status: 'Active',
            },
            {
                ID: '22222222-2222-2222-2222-222222222222',
                Name: 'Sage Teams',
                CommunicationProviderID: TEAMS_ID,
                ExternalAppID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
                WebhookPath: 'sage',
                RoutingMode: 'Assigned Agents',
                IsDefault: false,
                Status: 'Active',
            },
            {
                ID: '33333333-3333-3333-3333-333333333333',
                Name: 'MJ Slack',
                CommunicationProviderID: SLACK_ID,
                ExternalAppID: 'A0123456',
                WebhookPath: 'mj',
                RoutingMode: 'All Agents',
                IsDefault: true,
                Status: 'Disabled',
            },
        ],
        _appAgents: [
            { ID: 'aa1', MessagingAppID: '22222222-2222-2222-2222-222222222222', AgentID: 'agent-sage', IsDefault: true },
        ],
        _providers: [
            { ID: TEAMS_ID, Name: TEAMS_PROVIDER_NAME },
            { ID: SLACK_ID, Name: SLACK_PROVIDER_NAME },
            { ID: SENDGRID_ID, Name: 'SendGrid' },
        ],
        _providerMessageTypes: [
            { CommunicationProviderID: TEAMS_ID, CommunicationBaseMessageTypeID: MESSAGING_BASE_ID, Status: 'Active' },
            { CommunicationProviderID: SLACK_ID, CommunicationBaseMessageTypeID: MESSAGING_BASE_ID, Status: 'Active' },
            { CommunicationProviderID: SENDGRID_ID, CommunicationBaseMessageTypeID: EMAIL_BASE_ID, Status: 'Active' },
        ],
        _baseMessageTypes: [
            { ID: MESSAGING_BASE_ID, Type: 'Messaging' },
            { ID: EMAIL_BASE_ID, Type: 'Email' },
        ],
    };
    vi.spyOn(engine as unknown as { GetConfigData: (key: string) => unknown[] }, 'GetConfigData').mockImplementation((key) => data[key] ?? []);
    return engine;
}

describe('MessagingAppEngine', () => {
    it('filters MessagingProviders to providers supporting the Messaging base message type', () => {
        const engine = createEngineWithData();
        expect(engine.MessagingProviders.map((p) => p.Name)).toEqual([TEAMS_PROVIDER_NAME, SLACK_PROVIDER_NAME]);
        expect(engine.IsMessagingProvider(TEAMS_ID)).toBe(true);
        expect(engine.IsMessagingProvider(SLACK_ID)).toBe(true);
        expect(engine.IsMessagingProvider(SENDGRID_ID)).toBe(false);
    });

    it('resolves apps by provider alias, default, path, and assigned agent', () => {
        const engine = createEngineWithData();
        expect(engine.HasActiveMessagingApp).toBe(true);
        expect(engine.AppsForProvider('Teams')).toHaveLength(2);
        expect(engine.AppsForProvider('Microsoft Teams')).toHaveLength(2);
        expect(engine.AppsForProvider('Slack')).toHaveLength(1);
        expect(engine.DefaultApp('Teams')?.Name).toBe('MJ Teams');
        expect(engine.AppByPath('Teams', 'sage')?.Name).toBe('Sage Teams');
        expect(engine.AppForAgent('agent-sage', 'Teams')?.Name).toBe('Sage Teams');
        expect(engine.AgentsForApp('22222222-2222-2222-2222-222222222222')).toHaveLength(1);
    });
});
