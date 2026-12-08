import { vi } from 'vitest';
import { Subject, type Observable } from 'rxjs';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MessagingAppChange, MessagingAppRecord } from '../../base/messaging-app-host.js';
import type { ImportedSlackApp, SlackAppSources, SlackLogin, SlackSocketClient } from '../../slack/SlackAppHost.js';

export const SLACK_MAIN_ID = 'B1000000-0000-0000-0000-000000000001';
export const SLACK_SAGE_ID = 'B1000000-0000-0000-0000-000000000002';
export const SLACK_SAGE_AGENT_ID = 'AAAAAAAA-0000-0000-0000-000000000001';

export function SlackMainRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return { ID: SLACK_MAIN_ID, Name: 'MJ', AgentID: null, AppID: 'A0MAIN', CredentialID: 'C1000000-0000-0000-0000-000000000001', Path: null, Status: 'Active', AppSettingsObject: null, ...overrides };
}

export function SlackSageRecord(overrides: Partial<MessagingAppRecord> = {}): MessagingAppRecord {
    return { ID: SLACK_SAGE_ID, Name: 'Sage', AgentID: SLACK_SAGE_AGENT_ID, AppID: 'A0SAGE', CredentialID: 'C1000000-0000-0000-0000-000000000002', Path: 'sage', Status: 'Active', AppSettingsObject: null, ...overrides };
}

/** In-memory Slack app records and logins. */
export class FakeSlackAppSources implements SlackAppSources {
    public Records: MessagingAppRecord[] = [];
    public readonly Logins = new UUIDMap<SlackLogin | Error>();
    public readonly Changes = new Subject<MessagingAppChange>();
    public readonly SaveImportedMainApp = vi.fn(async (app: ImportedSlackApp): Promise<void> => {
        this.Records.push(SlackMainRecord({ AppID: app.AppID }));
    });

    public get Changes$(): Observable<MessagingAppChange> {
        return this.Changes.asObservable();
    }

    public LoadBots(): MessagingAppRecord[] {
        return this.Records;
    }

    public async ReadLogin(bot: MessagingAppRecord): Promise<SlackLogin> {
        const login = this.Logins.Get(bot.ID);
        if (!login) {
            throw new Error('The credential was not found');
        }
        if (login instanceof Error) {
            throw login;
        }
        return login;
    }

    public AgentName(agentID: string): string | null {
        return UUIDsEqual(agentID, SLACK_SAGE_AGENT_ID) ? 'Sage' : null;
    }

    /** Adds the All agents app and the Sage app with their logins. */
    public WithMainAndSage(): this {
        this.Records = [SlackMainRecord(), SlackSageRecord()];
        this.Logins.Set(SLACK_MAIN_ID, { BotToken: 'xoxb-main', SigningSecret: 'main-secret', AppToken: null });
        this.Logins.Set(SLACK_SAGE_ID, { BotToken: 'xoxb-sage', SigningSecret: 'sage-secret', AppToken: null });
        return this;
    }
}

/** A Socket Mode client that records its listeners and calls. */
export class FakeSocketClient implements SlackSocketClient {
    public readonly Listeners = new Map<string, (args: { event?: Record<string, unknown>; body?: Record<string, unknown>; ack: () => Promise<void> }) => Promise<void>>();
    public readonly start = vi.fn(async (): Promise<void> => undefined);
    public readonly disconnect = vi.fn(async (): Promise<void> => undefined);

    public on(event: string, listener: (args: { event?: Record<string, unknown>; body?: Record<string, unknown>; ack: () => Promise<void> }) => Promise<void>): this {
        this.Listeners.set(event, listener);
        return this;
    }
}
