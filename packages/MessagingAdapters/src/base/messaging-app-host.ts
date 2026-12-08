/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one entry for each active chat app record and keeps them up to date.
 */

import { LogError, type EngineDataChangeEvent } from '@memberjunction/core';
import { MJCredentialEntity, type MJMessagingBotEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { Observable, Subscription } from 'rxjs';

/** The `MJ: Messaging Bots` fields that the runtime uses. */
export type MessagingAppRecord = Pick<MJMessagingBotEntity, 'ID' | 'Name' | 'AgentID' | 'AppID' | 'CredentialID' | 'Path' | 'Status' | 'AppSettingsObject'>;

export type MessagingAppState = 'Running' | 'Disabled' | 'Failed';

/** State of one app, for the extension health check. */
export interface MessagingAppStatus {
    BotID: string;
    Name: string;
    Path: string | null;
    State: MessagingAppState;
    Reason?: string;
}

/** A change that can make apps start, stop or rebuild. */
export type MessagingAppChange = { Kind: 'bots' } | { Kind: 'credential'; CredentialID: string } | { Kind: 'credentials' };

/** One credential changed, or (after a reload) all of them may have. */
export function ToCredentialChange(event: EngineDataChangeEvent): MessagingAppChange {
    const credential = event.affectedEntity;
    return event.changeType !== 'refresh' && credential instanceof MJCredentialEntity
        ? { Kind: 'credential', CredentialID: credential.ID }
        : { Kind: 'credentials' };
}

/** Where a host gets app records and their changes. */
export interface MessagingAppRecordSource {
    /** All app records of the platform, active and disabled. */
    LoadBots(): MessagingAppRecord[];
    /** Emits after app records or credentials change, in this server or another one. */
    readonly Changes$: Observable<MessagingAppChange>;
}

/** Set apart the IDs to rebuild: none forced (null), some, or all. */
type ForcedApps = UUIDSet | 'all' | null;

/**
 * The map of running apps of one platform, keyed by record ID and found by path. Builds every
 * active app at start, then rebuilds an app when its record or credential changes. Updates run one at a time.
 */
export abstract class MessagingAppHost<TEntry extends { Record: MessagingAppRecord }> {
    private readonly entries = new UUIDMap<TEntry>();
    private readonly snapshots = new UUIDMap<string>();
    private readonly failures = new UUIDMap<string>();
    private mainEntry: TEntry | null = null;
    private queue: Promise<void> = Promise.resolve();
    private subscription: Subscription | null = null;

    /**
     * @param records Where the app records and changes come from.
     * @param platformLabel The platform name in log lines, for example `Teams`.
     */
    constructor(private readonly records: MessagingAppRecordSource, private readonly platformLabel: string) {}

    /** Builds the active apps and starts to follow changes. */
    public async Start(): Promise<void> {
        await this.enqueue(null);
        this.subscription ??= this.records.Changes$.subscribe((change) => {
            void this.enqueue(this.forcedApps(change));
        });
    }

    /** Stops following changes. */
    public Stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }

    /** Runs one update now, after the queued ones. Builds each app record that changed since its last build. */
    public Refresh(): Promise<void> {
        return this.enqueue(null);
    }

    /** Resolves when all queued updates are done. */
    public WhenIdle(): Promise<void> {
        return this.queue;
    }

    /** The running app for a path. Null finds the main app. Case is ignored. */
    public Find(path: string | null): TEntry | undefined {
        if (path === null) {
            return this.mainEntry ?? undefined;
        }
        const wanted = path.toLowerCase();
        return this.Apps.find((entry) => entry.Record.Path?.toLowerCase() === wanted);
    }

    /** The running main app (no agent), or null. */
    public get MainApp(): TEntry | null {
        return this.mainEntry;
    }

    /** All running apps. */
    public get Apps(): TEntry[] {
        return [...this.entries.Values()];
    }

    /** The state of each app record. Subclasses show it as `Status`. */
    protected AppStatuses(): MessagingAppStatus[] {
        return this.records.LoadBots().map((record) => this.statusOf(record));
    }

    /** Builds the entry of one active record. Throws when the app cannot start. */
    protected abstract BuildEntry(record: MessagingAppRecord): Promise<TEntry>;

    /** The record fields that make an app rebuild when they change. */
    protected abstract Snapshot(record: MessagingAppRecord): string;

    /** Called with the new main app after it starts, changes or stops (null). */
    protected OnMainChanged(entry: TEntry | null): void {
        void entry;
    }

    /** Called after an entry is replaced or removed. */
    protected DisposeEntry(entry: TEntry): void {
        void entry;
    }

    /** Shows the app as Failed with `reason` until it is rebuilt or {@link ClearFailed} is called. */
    protected MarkFailed(botID: string, reason: string): void {
        this.failures.Set(botID, reason);
    }

    /** Forgets every app, snapshot and failure without disposing the entries, and clears the main app. */
    protected ClearApps(): void {
        this.entries.Clear();
        this.snapshots.Clear();
        this.failures.Clear();
        this.mainEntry = null;
    }

    /** Removes the Failed reason of a running app. */
    protected ClearFailed(botID: string): void {
        if (this.entries.Has(botID)) {
            this.failures.Delete(botID);
        }
    }

    private statusOf(record: MessagingAppRecord): MessagingAppStatus {
        const base = { BotID: record.ID, Name: record.Name, Path: record.Path };
        if (record.Status !== 'Active') {
            return { ...base, State: 'Disabled' };
        }
        const failure = this.failures.Get(record.ID);
        if (failure === undefined && this.entries.Has(record.ID)) {
            return { ...base, State: 'Running' };
        }
        return { ...base, State: 'Failed', Reason: failure ?? 'The app has not started.' };
    }

    private enqueue(forced: ForcedApps): Promise<void> {
        this.queue = this.queue
            .then(() => this.sync(forced))
            .catch((error: Error) => LogError(`${this.platformLabel}: could not update the apps: ${error.message}`));
        return this.queue;
    }

    private forcedApps(change: MessagingAppChange): ForcedApps {
        if (change.Kind === 'bots') {
            return null;
        }
        if (change.Kind === 'credentials') {
            return 'all';
        }
        const apps = this.records.LoadBots().filter((record) => UUIDsEqual(record.CredentialID, change.CredentialID));
        return new UUIDSet(apps.map((record) => record.ID));
    }

    private async sync(forced: ForcedApps): Promise<void> {
        const active = this.records.LoadBots().filter((record) => record.Status === 'Active');
        this.removeInactive(active);
        for (const record of active) {
            const isForced = forced === 'all' || (forced?.Has(record.ID) ?? false);
            if (!this.entries.Has(record.ID) || this.snapshots.Get(record.ID) !== this.Snapshot(record) || isForced) {
                await this.build(record);
            }
        }
        this.updateMainApp(active);
    }

    private removeInactive(active: MessagingAppRecord[]): void {
        const keep = new UUIDSet(active.map((record) => record.ID));
        for (const id of [...this.entries.Keys()]) {
            if (!keep.Has(id)) {
                this.removeEntry(id);
            }
        }
        for (const id of [...this.failures.Keys()]) {
            if (!keep.Has(id)) {
                this.failures.Delete(id);
            }
        }
    }

    private async build(record: MessagingAppRecord): Promise<void> {
        try {
            const entry = await this.BuildEntry(record);
            this.removeEntry(record.ID);
            this.entries.Set(record.ID, entry);
            this.snapshots.Set(record.ID, this.Snapshot(record));
            this.failures.Delete(record.ID);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.removeEntry(record.ID);
            this.failures.Set(record.ID, message);
            LogError(`${this.platformLabel}: app "${record.Name}" did not start: ${message}`);
        }
    }

    private removeEntry(id: string): void {
        const entry = this.entries.Get(id);
        this.entries.Delete(id);
        this.snapshots.Delete(id);
        if (entry) {
            this.DisposeEntry(entry);
        }
    }

    private updateMainApp(active: MessagingAppRecord[]): void {
        const mainRecord = active.find((record) => !record.AgentID);
        const next = (mainRecord ? this.entries.Get(mainRecord.ID) : null) ?? null;
        if (next !== this.mainEntry) {
            this.mainEntry = next;
            this.OnMainChanged(next);
        }
    }
}
