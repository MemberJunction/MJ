/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Bot Framework adapter for each Teams bot record and keeps them up to date.
 */

import { CloudAdapter, ConfigurationBotFrameworkAuthentication, type TurnContext } from 'botbuilder';
import { LogError } from '@memberjunction/core';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { Observable, Subscription } from 'rxjs';
import type { MessagingAdapterSettings } from '../base/types.js';
import { TeamsAdapter } from './TeamsAdapter.js';
import { BuildBotAdapterSettings, ToBotAuthConfig, type BotLogin, type TeamsBotRecord } from './teams-bot-settings.js';

/** Map key of the main bot that runs from the environment login when no main bot record exists. */
export const ENV_MAIN_BOT_ID = 'env-main-bot';

const ENV_MAIN_BOT_NAME = 'MJ Bot (environment settings)';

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
}

export type TeamsBotState = 'Running' | 'Disabled' | 'Failed';

/** State of one bot, for the extension health check. */
export interface TeamsBotStatus {
    Name: string;
    Path: string | null;
    State: TeamsBotState;
    Reason?: string;
}

/** A change that can make bots start, stop or rebuild. */
export type TeamsBotChange = { Kind: 'bots' } | { Kind: 'credential'; CredentialID: string } | { Kind: 'credentials' };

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
    /** Runs the main bot from this login while no main bot record exists. */
    FallbackMainLogin?: BotLogin | null;
    /** Called with the new main bot after it starts, changes or stops (null). */
    OnMainBotChanged(entry: TeamsBotEntry | null): void;
}

/**
 * The map of running Teams bots, keyed by bot ID and found by path. Builds every active bot at
 * start, then rebuilds a bot when its record or credential changes. Updates run one at a time.
 */
export class TeamsBotHost {
    private readonly entries = new UUIDMap<TeamsBotEntry>();
    private readonly failures = new UUIDMap<string>();
    private mainEntry: TeamsBotEntry | null = null;
    private queue: Promise<void> = Promise.resolve();
    private subscription: Subscription | null = null;

    constructor(private readonly options: TeamsBotHostOptions) {}

    /** Builds the active bots and starts to follow changes. */
    public async Start(): Promise<void> {
        await this.enqueue(null);
        this.subscription ??= this.options.Sources.Changes$.subscribe((change) => {
            void this.enqueue(this.forcedBots(change));
        });
    }

    /** Stops following changes. */
    public Stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }

    /** Runs one update now, after the queued ones. Builds each bot record that changed since its last build. */
    public Refresh(): Promise<void> {
        return this.enqueue(null);
    }

    /** Resolves when all queued updates are done. */
    public WhenIdle(): Promise<void> {
        return this.queue;
    }

    /** The running bot for a path. Null finds the main bot. Case is ignored. */
    public Find(path: string | null): TeamsBotEntry | undefined {
        if (path === null) {
            return this.mainEntry ?? undefined;
        }
        const wanted = path.toLowerCase();
        return this.Bots.find((entry) => entry.Path?.toLowerCase() === wanted);
    }

    /** The running main bot, or null. */
    public get MainBot(): TeamsBotEntry | null {
        return this.mainEntry;
    }

    /** All running bots. */
    public get Bots(): TeamsBotEntry[] {
        return [...this.entries.Values()];
    }

    /** The state of each bot record, and of the environment main bot when it runs. */
    public get Status(): TeamsBotStatus[] {
        const statuses = this.options.Sources.LoadBots().map((record) => this.statusOf(record));
        if (this.entries.Has(ENV_MAIN_BOT_ID)) {
            statuses.push({ Name: ENV_MAIN_BOT_NAME, Path: null, State: 'Running' });
        }
        return statuses;
    }

    private statusOf(record: TeamsBotRecord): TeamsBotStatus {
        const base = { Name: record.Name, Path: record.Path };
        if (record.Status !== 'Active') {
            return { ...base, State: 'Disabled' };
        }
        if (this.entries.Has(record.ID)) {
            return { ...base, State: 'Running' };
        }
        return { ...base, State: 'Failed', Reason: this.failures.Get(record.ID) ?? 'The bot has not started.' };
    }

    private enqueue(forced: UUIDSet | 'all' | null): Promise<void> {
        this.queue = this.queue
            .then(() => this.sync(forced))
            .catch((error: Error) => LogError(`Teams: could not update the bots: ${error.message}`));
        return this.queue;
    }

    private forcedBots(change: TeamsBotChange): UUIDSet | 'all' | null {
        if (change.Kind === 'bots') {
            return null;
        }
        if (change.Kind === 'credentials') {
            return 'all';
        }
        const bots = this.options.Sources.LoadBots().filter((bot) => UUIDsEqual(bot.CredentialID, change.CredentialID));
        return new UUIDSet(bots.map((bot) => bot.ID));
    }

    private async sync(forced: UUIDSet | 'all' | null): Promise<void> {
        const records = this.options.Sources.LoadBots();
        const active = records.filter((record) => record.Status === 'Active');
        this.removeInactive(active);
        for (const record of active) {
            const current = this.entries.Get(record.ID);
            const isForced = forced === 'all' || (forced?.Has(record.ID) ?? false);
            if (!current || current.Snapshot !== BotSnapshot(record) || isForced) {
                await this.build(record);
            }
        }
        await this.syncFallback(records);
        this.updateMainBot(active);
    }

    private removeInactive(active: TeamsBotRecord[]): void {
        const keep = new UUIDSet(active.map((record) => record.ID));
        for (const id of [...this.entries.Keys()]) {
            if (id !== ENV_MAIN_BOT_ID && !keep.Has(id)) {
                this.entries.Delete(id);
            }
        }
        for (const id of [...this.failures.Keys()]) {
            if (!keep.Has(id)) {
                this.failures.Delete(id);
            }
        }
    }

    private async build(record: TeamsBotRecord): Promise<void> {
        try {
            const login = await this.options.Sources.ReadLogin(record);
            const agentName = record.AgentID ? this.options.Sources.AgentName(record.AgentID) : null;
            const settings = BuildBotAdapterSettings(this.options.BaseSettings, record, agentName, login);
            const entry = await CreateTeamsBotEntry(record.ID, record.Name, record.Path, settings, login, BotSnapshot(record));
            this.entries.Set(record.ID, entry);
            this.failures.Delete(record.ID);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.entries.Delete(record.ID);
            this.failures.Set(record.ID, message);
            LogError(`Teams: bot "${record.Name}" did not start: ${message}`);
        }
    }

    private async syncFallback(records: TeamsBotRecord[]): Promise<void> {
        const login = this.options.FallbackMainLogin;
        if (!login || records.some((record) => !record.AgentID)) {
            this.entries.Delete(ENV_MAIN_BOT_ID);
            return;
        }
        if (this.entries.Has(ENV_MAIN_BOT_ID)) {
            return;
        }
        try {
            const settings = BuildBotAdapterSettings(this.options.BaseSettings, null, null, login);
            this.entries.Set(ENV_MAIN_BOT_ID, await CreateTeamsBotEntry(ENV_MAIN_BOT_ID, ENV_MAIN_BOT_NAME, null, settings, login, ''));
        } catch (error) {
            LogError(`Teams: the main bot from the environment settings did not start: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private updateMainBot(active: TeamsBotRecord[]): void {
        const mainRecord = active.find((record) => !record.AgentID);
        const next = (mainRecord ? this.entries.Get(mainRecord.ID) : this.entries.Get(ENV_MAIN_BOT_ID)) ?? null;
        if (next !== this.mainEntry) {
            this.mainEntry = next;
            this.options.OnMainBotChanged(next);
        }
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
): Promise<TeamsBotEntry> {
    const cloudAdapter = new CloudAdapter(new ConfigurationBotFrameworkAuthentication({ ...ToBotAuthConfig(login) }));
    cloudAdapter.onTurnError = async (context: TurnContext, error: Error) => {
        LogError(`Teams bot "${name}" error: ${error.message}`, undefined, error);
        await context.sendActivity('Sorry, an error occurred processing your message.');
    };
    const adapter = new TeamsAdapter(settings, { BotAdapter: cloudAdapter });
    await adapter.Initialize();
    return { BotID: botID, Name: name, Path: path, CloudAdapter: cloudAdapter, Adapter: adapter, Snapshot: snapshot };
}
