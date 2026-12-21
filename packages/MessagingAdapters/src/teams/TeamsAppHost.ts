/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Bot Framework CloudAdapter and TeamsAdapter for each active Teams MessagingApp.
 */

import { CloudAdapter, ConfigurationBotFrameworkAuthentication, type TurnContext } from 'botbuilder';
import { LogError, type UserInfo } from '@memberjunction/core';
import {
    MessagingAppHost,
    type MessagingAppRecord,
    type MessagingAppState,
    type MessagingAppStatus,
} from '../base/messaging-app-host.js';
import type { MessagingAppSource } from '../base/messaging-app-source.js';
import type { MessagingAdapterSettings } from '../base/types.js';
import { TeamsAdapter } from './TeamsAdapter.js';
import {
    BuildTeamsAppAdapterSettings,
    ReadTeamsAppLogin,
    ToTeamsAuthConfig,
    type TeamsAppLogin,
} from './teams-app-settings.js';

/** One running Teams MessagingApp. A changed app gets a new entry; in-flight turns keep the old one. */
export interface TeamsAppEntry {
    readonly AppID: string;
    readonly Name: string;
    readonly WebhookPath: string | null;
    readonly CloudAdapter: CloudAdapter;
    readonly Adapter: TeamsAdapter;
    readonly Snapshot: string;
    readonly Record: MessagingAppRecord;
}

export type TeamsAppState = MessagingAppState;
export type TeamsAppStatus = MessagingAppStatus;

export interface TeamsAppHostOptions {
    /** Base Teams extension settings from mj.config.cjs. */
    BaseSettings: MessagingAdapterSettings;
    Source: MessagingAppSource;
    /** Server SystemUser context for server-written DM conversation references. */
    SystemUser?: UserInfo;
    /** Called when the default Teams app starts, changes, or stops. */
    OnMainAppChanged?: (entry: TeamsAppEntry | null) => void;
}

/**
 * Map of running Teams MessagingApps, keyed by MessagingApp ID and resolved by webhook path.
 */
export class TeamsAppHost extends MessagingAppHost<TeamsAppEntry> {
    constructor(private readonly options: TeamsAppHostOptions) {
        super(options.Source, 'Microsoft Teams');
    }

    /** Current state of each Teams MessagingApp record. */
    public get Status(): TeamsAppStatus[] {
        return this.AppStatuses();
    }

    protected async BuildEntry(record: MessagingAppRecord): Promise<TeamsAppEntry> {
        const values = await this.options.Source.ReadCredentialValues(record);
        const login = ReadTeamsAppLogin(record.ExternalAppID, values);
        const assignedIDs = record.RoutingMode === 'Assigned Agents' ? this.options.Source.AgentIDsForApp(record.ID) : [];
        const defaultAgentName = assignedIDs.length > 0 ? this.options.Source.AgentName(assignedIDs[0]) : null;
        const settings = BuildTeamsAppAdapterSettings(this.options.BaseSettings, record, assignedIDs, defaultAgentName, login);
        const snapshot = TeamsAppSnapshot(record, assignedIDs);
        const entry = await CreateTeamsAppEntry(record.ID, record.Name, record.WebhookPath, settings, login, snapshot, this.options.SystemUser);
        return { ...entry, Record: record };
    }

    protected Snapshot(record: MessagingAppRecord): string {
        const assignedIDs = record.RoutingMode === 'Assigned Agents' ? this.options.Source.AgentIDsForApp(record.ID) : [];
        return TeamsAppSnapshot(record, assignedIDs);
    }

    protected override OnMainChanged(entry: TeamsAppEntry | null): void {
        this.options.OnMainAppChanged?.(entry);
    }
}

/** Fields whose change triggers rebuilding a Teams MessagingApp entry. */
export function TeamsAppSnapshot(record: MessagingAppRecord, assignedAgentIDs: readonly string[] = []): string {
    const sendsFiles = record.ConfigurationObject?.SendArtifactFiles === true;
    return JSON.stringify([
        record.Name,
        record.ExternalAppID,
        record.CredentialID,
        record.WebhookPath,
        record.RoutingMode,
        record.IsDefault,
        record.Status,
        sendsFiles,
        assignedAgentIDs,
    ]);
}

/** Creates and initializes the CloudAdapter and TeamsAdapter for one Teams MessagingApp. */
export async function CreateTeamsAppEntry(
    appID: string,
    name: string,
    webhookPath: string | null,
    settings: MessagingAdapterSettings,
    login: TeamsAppLogin,
    snapshot: string,
    systemUser?: UserInfo,
): Promise<Omit<TeamsAppEntry, 'Record'>> {
    const cloudAdapter = new CloudAdapter(new ConfigurationBotFrameworkAuthentication({ ...ToTeamsAuthConfig(login) }));
    cloudAdapter.onTurnError = async (context: TurnContext, error: Error) => {
        LogError(`Teams app "${name}" error: ${error.message}`, undefined, error);
        await context.sendActivity('Sorry, an error occurred processing your message.');
    };
    const adapter = new TeamsAdapter(settings, { BotAdapter: cloudAdapter, MessagingAppID: appID, SystemUser: systemUser });
    await adapter.Initialize();
    return { AppID: appID, Name: name, WebhookPath: webhookPath, CloudAdapter: cloudAdapter, Adapter: adapter, Snapshot: snapshot };
}
