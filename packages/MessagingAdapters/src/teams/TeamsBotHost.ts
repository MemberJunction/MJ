/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Bot Framework adapter for each Teams bot record and keeps them up to date.
 */

import { CloudAdapter, ConfigurationBotFrameworkAuthentication, type TurnContext } from 'botbuilder';
import { LogError } from '@memberjunction/core';
import type { Observable } from 'rxjs';
import { MessagingAppHost, type MessagingAppChange, type MessagingAppState, type MessagingAppStatus } from '../base/messaging-app-host.js';
import type { MessagingAdapterSettings } from '../base/types.js';
import { TeamsAdapter } from './TeamsAdapter.js';
import { BuildBotAdapterSettings, ToBotAuthConfig, type BotLogin, type TeamsBotRecord } from './teams-bot-settings.js';

/** One running bot. A changed bot gets a new entry; requests in progress keep the old one. */
export interface TeamsBotEntry {
    readonly BotID: string;
    readonly Name: string;
    /** Null for the main bot. */
    readonly Path: string | null;
    readonly CloudAdapter: CloudAdapter;
    readonly Adapter: TeamsAdapter;
    /** The record fields the entry was built from. */
    readonly Snapshot: string;
    /** The record the entry was built from. */
    readonly Record: TeamsBotRecord;
}

export type TeamsBotState = MessagingAppState;

/** State of one bot, for the extension health check. */
export type TeamsBotStatus = Omit<MessagingAppStatus, 'BotID'>;

/** A change that can make bots start, stop or rebuild. */
export type TeamsBotChange = MessagingAppChange;

/** Where the host gets bot records, logins and agent names. */
export interface TeamsBotSources {
    /** All Teams bot records, active and disabled. */
    LoadBots(): TeamsBotRecord[];
    /** The bot's login from its credential. Throws when it is missing or does not match the bot. */
    ReadLogin(bot: TeamsBotRecord): Promise<BotLogin>;
    /** The agent's name, or null when it was not found. */
    AgentName(agentID: string): string | null;
    /** Emits after bot records or credentials change, in this server or another one. */
    readonly Changes$: Observable<TeamsBotChange>;
    /** Saves the main bot record and its credential from the environment login. */
    SaveImportedMainBot(login: BotLogin): Promise<void>;
}

export interface TeamsBotHostOptions {
    /** The Teams extension settings from mj.config.cjs. */
    BaseSettings: MessagingAdapterSettings;
    Sources: TeamsBotSources;
    /** Called with the new main bot after it starts, changes or stops (null). */
    OnMainBotChanged(entry: TeamsBotEntry | null): void;
}

/**
 * The map of running Teams bots, keyed by bot ID and found by path. Builds every active bot at
 * start, then rebuilds a bot when its record or credential changes. Updates run one at a time.
 */
export class TeamsBotHost extends MessagingAppHost<TeamsBotEntry> {
    constructor(private readonly options: TeamsBotHostOptions) {
        super(options.Sources, 'Teams');
    }

    /** The running main bot, or null. */
    public get MainBot(): TeamsBotEntry | null {
        return this.MainApp;
    }

    /** All running bots. */
    public get Bots(): TeamsBotEntry[] {
        return this.Apps;
    }

    /** The state of each bot record. */
    public get Status(): TeamsBotStatus[] {
        return this.AppStatuses().map(({ Name, Path, State, Reason }) => (Reason === undefined ? { Name, Path, State } : { Name, Path, State, Reason }));
    }

    protected async BuildEntry(record: TeamsBotRecord): Promise<TeamsBotEntry> {
        const login = await this.options.Sources.ReadLogin(record);
        const agentName = record.AgentID ? this.options.Sources.AgentName(record.AgentID) : null;
        const settings = BuildBotAdapterSettings(this.options.BaseSettings, record, agentName, login);
        const entry = await CreateTeamsBotEntry(record.ID, record.Name, record.Path, settings, login, BotSnapshot(record));
        return { ...entry, Record: record };
    }

    protected Snapshot(record: TeamsBotRecord): string {
        return BotSnapshot(record);
    }

    protected override OnMainChanged(entry: TeamsBotEntry | null): void {
        this.options.OnMainBotChanged(entry);
    }
}

/** The record fields that make a bot rebuild when they change. */
export function BotSnapshot(record: TeamsBotRecord): string {
    const sendsFiles = record.AppSettingsObject?.SendArtifactFiles === true;
    return JSON.stringify([record.Name, record.AgentID, record.AppID, record.CredentialID, record.Path, record.Status, sendsFiles]);
}

/** Makes and starts the Bot Framework adapter and the Teams adapter of one bot. */
export async function CreateTeamsBotEntry(
    botID: string,
    name: string,
    path: string | null,
    settings: MessagingAdapterSettings,
    login: BotLogin,
    snapshot: string,
): Promise<Omit<TeamsBotEntry, 'Record'>> {
    const cloudAdapter = new CloudAdapter(new ConfigurationBotFrameworkAuthentication({ ...ToBotAuthConfig(login) }));
    cloudAdapter.onTurnError = async (context: TurnContext, error: Error) => {
        LogError(`Teams bot "${name}" error: ${error.message}`, undefined, error);
        await context.sendActivity('Sorry, an error occurred processing your message.');
    };
    const adapter = new TeamsAdapter(settings, { BotAdapter: cloudAdapter });
    await adapter.Initialize();
    return { BotID: botID, Name: name, Path: path, CloudAdapter: cloudAdapter, Adapter: adapter, Snapshot: snapshot };
}
