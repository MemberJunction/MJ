import { vi } from 'vitest';
import { Subject, type Observable } from 'rxjs';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MessagingAppChange, MessagingAppRecord } from '../../base/messaging-app-host.js';
import type { ImportedDefaultMessagingApp, MessagingAppSource } from '../../base/messaging-app-source.js';
import type { SlackSocketClient, SlackSocketEventArgs } from '../../slack/SlackAppHost.js';

export const SLACK_PROVIDER_ID = '552FF6BB-15BD-40D2-84D2-99D64FFB995B';
export const TEAMS_PROVIDER_ID = 'AB106CDC-7805-486C-A13C-35A32B5A67AA';

export const SLACK_MAIN_ID = 'B1000000-0000-0000-0000-000000000001';
export const SLACK_SAGE_ID = 'B1000000-0000-0000-0000-000000000002';
export const SLACK_SAGE_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

export const TEAMS_MAIN_ID = 'C1000000-0000-0000-0000-000000000001';
export const TEAMS_SAGE_ID = 'C1000000-0000-0000-0000-000000000002';
export const TEAMS_MAIN_APP_ID = '11111111-1111-1111-1111-111111111111';
export const TEAMS_SAGE_APP_ID = '22222222-2222-2222-2222-222222222222';
export const TEAMS_TENANT_ID = '33333333-3333-3333-3333-333333333333';

export function SlackMainRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return {
        ID: SLACK_MAIN_ID,
        Name: 'MJ',
        CommunicationProviderID: SLACK_PROVIDER_ID,
        ExternalAppID: 'A0MAIN',
        CredentialID: 'D1000000-0000-0000-0000-000000000001',
        WebhookPath: null,
        RoutingMode: 'All Agents',
        IsDefault: true,
        Status: 'Active',
        ConfigurationObject: null,
        ...overrides,
    };
}

export function SlackSageRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return {
        ID: SLACK_SAGE_ID,
        Name: 'Sage',
        CommunicationProviderID: SLACK_PROVIDER_ID,
        ExternalAppID: 'A0SAGE',
        CredentialID: 'D1000000-0000-0000-0000-000000000002',
        WebhookPath: 'sage',
        RoutingMode: 'Assigned Agents',
        IsDefault: false,
        Status: 'Active',
        ConfigurationObject: null,
        ...overrides,
    };
}

export function TeamsMainRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return {
        ID: TEAMS_MAIN_ID,
        Name: 'MJ',
        CommunicationProviderID: TEAMS_PROVIDER_ID,
        ExternalAppID: TEAMS_MAIN_APP_ID,
        CredentialID: 'E1000000-0000-0000-0000-000000000001',
        WebhookPath: null,
        RoutingMode: 'All Agents',
        IsDefault: true,
        Status: 'Active',
        ConfigurationObject: null,
        ...overrides,
    };
}

export function TeamsSageRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return {
        ID: TEAMS_SAGE_ID,
        Name: 'Sage',
        CommunicationProviderID: TEAMS_PROVIDER_ID,
        ExternalAppID: TEAMS_SAGE_APP_ID,
        CredentialID: 'E1000000-0000-0000-0000-000000000002',
        WebhookPath: 'sage',
        RoutingMode: 'Assigned Agents',
        IsDefault: false,
        Status: 'Active',
        ConfigurationObject: null,
        ...overrides,
    };
}

/** In-memory MessagingAppSource for Slack and Teams unit tests. */
export class FakeMessagingAppSource implements MessagingAppSource {
    public Records: MessagingAppRecord[] = [];
    public readonly Credentials = new UUIDMap<Record<string, string> | Error>();
    public readonly AppAgents = new UUIDMap<string[]>();
    public readonly Changes = new Subject<MessagingAppChange>();
    public readonly SaveImportedDefaultApp = vi.fn(async (imported: ImportedDefaultMessagingApp): Promise<void> => {
        const isSlack = imported.ExternalAppID.startsWith('A');
        const record = isSlack
            ? SlackMainRecord({ ExternalAppID: imported.ExternalAppID, ConfigurationObject: imported.Configuration ?? null })
            : TeamsMainRecord({ ExternalAppID: imported.ExternalAppID, ConfigurationObject: imported.Configuration ?? null });
        this.Records.push(record);
        const creds: Record<string, string> = {};
        for (const [k, v] of Object.entries(imported.Login)) {
            if (v) creds[k] = v;
        }
        this.Credentials.Set(record.ID, creds);
    });

    public get Changes$(): Observable<MessagingAppChange> {
        return this.Changes.asObservable();
    }

    public LoadApps(): MessagingAppRecord[] {
        return this.Records;
    }

    public AgentIDsForApp(appID: string): string[] {
        return this.AppAgents.Get(appID) ?? [];
    }

    public async ReadCredentialValues(app: MessagingAppRecord): Promise<Record<string, string>> {
        const value = this.Credentials.Get(app.ID);
        if (!value) {
            return {};
        }
        if (value instanceof Error) {
            throw value;
        }
        return value;
    }

    public AgentName(agentID: string): string | null {
        return UUIDsEqual(agentID, SLACK_SAGE_AGENT_ID) ? 'Sage' : null;
    }

    public WithSlackMainAndSage(): this {
        this.Records = [SlackMainRecord(), SlackSageRecord()];
        this.Credentials.Set(SLACK_MAIN_ID, { botToken: 'xoxb-main', signingSecret: 'main-secret' });
        this.Credentials.Set(SLACK_SAGE_ID, { botToken: 'xoxb-sage', signingSecret: 'sage-secret' });
        this.AppAgents.Set(SLACK_SAGE_ID, [SLACK_SAGE_AGENT_ID]);
        return this;
    }

    public WithTeamsMainAndSage(): this {
        this.Records = [TeamsMainRecord(), TeamsSageRecord()];
        this.Credentials.Set(TEAMS_MAIN_ID, { tenantId: TEAMS_TENANT_ID, clientId: TEAMS_MAIN_APP_ID, clientSecret: 'main-secret' });
        this.Credentials.Set(TEAMS_SAGE_ID, { tenantId: TEAMS_TENANT_ID, clientId: TEAMS_SAGE_APP_ID, clientSecret: 'sage-secret' });
        this.AppAgents.Set(TEAMS_SAGE_ID, [SLACK_SAGE_AGENT_ID]);
        return this;
    }
}

export class FakeSocketClient implements SlackSocketClient {
    public readonly Listeners = new Map<string, (args: SlackSocketEventArgs) => Promise<void>>();
    public readonly start = vi.fn(async (): Promise<void> => undefined);
    public readonly disconnect = vi.fn(async (): Promise<void> => undefined);

    public on(event: string, listener: (args: SlackSocketEventArgs) => Promise<void>): this {
        this.Listeners.set(event, listener);
        return this;
    }
}
