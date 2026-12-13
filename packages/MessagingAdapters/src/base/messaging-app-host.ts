/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one entry for each active MessagingApp record and keeps them up to date.
 */

import { LogError, type EngineDataChangeEvent } from '@memberjunction/core';
import { MJCredentialEntity, type MJMessagingAppEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { Observable, Subscription } from 'rxjs';

/** The `MJ: Messaging Apps` fields used by the adapter runtime. */
export type MessagingAppRecord = Pick<
    MJMessagingAppEntity,
    | 'ID'
    | 'Name'
    | 'CommunicationProviderID'
    | 'ExternalAppID'
    | 'CredentialID'
    | 'WebhookPath'
    | 'RoutingMode'
    | 'IsDefault'
    | 'Status'
    | 'ConfigurationObject'
>;

export type MessagingAppState = 'Running' | 'Disabled' | 'Failed';

/** State of one messaging app, for the extension health check and status operation. */
export interface MessagingAppStatus {
    AppID: string;
    Name: string;
    WebhookPath: string | null;
    State: MessagingAppState;
    Reason?: string;
}

/** A change that can make apps start, stop or rebuild. */
export type MessagingAppChange = { Kind: 'apps' } | { Kind: 'credential'; CredentialID: string } | { Kind: 'credentials' };

/** One credential changed, or (after a reload) all of them may have. */
export function ToCredentialChange(event: EngineDataChangeEvent): MessagingAppChange {
    const credential = event.affectedEntity;
    return event.changeType !== 'refresh' && credential instanceof MJCredentialEntity
        ? { Kind: 'credential', CredentialID: credential.ID }
        : { Kind: 'credentials' };
}

/** Where a host gets app records, agent assignments, and their changes. */
export interface MessagingAppRecordSource {
    /** All app records for this Communication Provider, active and disabled. */
    LoadApps(): MessagingAppRecord[];
    /** Assigned agent IDs for an app, default agent first. */
    AgentIDsForApp(appID: string): string[];
    /** Agent display name for an agent ID, or null when not found. */
    AgentName(agentID: string): string | null;
    /** Emits after app records, agent assignments, or credentials change. */
    readonly Changes$: Observable<MessagingAppChange>;
}

/** Set apart the IDs to rebuild: none forced (null), some, or all. */
type ForcedApps = UUIDSet | 'all' | null;

/**
 * The map of running apps for one Communication Provider, keyed by record ID and found by webhook path.
 * Builds every active app at start, then rebuilds an app when its record, assignments, or credential changes.
 */
export abstract class MessagingAppHost<TEntry extends { Record: MessagingAppRecord }> {
    private readonly entries = new UUIDMap<TEntry>();
    private readonly snapshots = new UUIDMap<string>();
    private readonly failures = new UUIDMap<string>();
    private mainEntry: TEntry | null = null;
    private queue: Promise<void> = Promise.resolve();
    private subscription: Subscription | null = null;

    constructor(private readonly records: MessagingAppRecordSource, private readonly platformLabel: string) {}

    /** Builds the active apps and starts following changes. */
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

    /** Runs one update now, after queued updates. Rebuilds each app whose snapshot changed. */
    public Refresh(): Promise<void> {
        return this.enqueue(null);
    }

    /** Resolves when all queued updates have completed. */
    public WhenIdle(): Promise<void> {
        return this.queue;
    }

    /** Running app for a webhook path (case-insensitive). Null finds the default/main app. */
    public Find(path: string | null): TEntry | undefined {
        if (path === null) {
            return this.mainEntry ?? undefined;
        }
        const wanted = path.toLowerCase();
        return this.Apps.find((entry) => entry.Record.WebhookPath?.toLowerCase() === wanted);
    }

    /** Running app for a MessagingApp record ID. */
    public FindByAppID(appID: string): TEntry | undefined {
        return this.entries.Get(appID);
    }

    /** The running default app (or first All Agents app), or null. */
    public get MainApp(): TEntry | null {
        return this.mainEntry;
    }

    /** All running apps. */
    public get Apps(): TEntry[] {
        return [...this.entries.Values()];
    }

    /** The state of each app record. */
    protected AppStatuses(): MessagingAppStatus[] {
        return this.records.LoadApps().map((record) => this.statusOf(record));
    }

    /** Builds the entry for one active record. Throws when the app cannot start. */
    protected abstract BuildEntry(record: MessagingAppRecord): Promise<TEntry>;

    /** The record fields that make an app rebuild when they change. */
    protected abstract Snapshot(record: MessagingAppRecord): string;

    /** Called with the new default/main app after it starts, changes, or stops (null). */
    protected OnMainChanged(entry: TEntry | null): void {
        void entry;
    }

    /** Called after an entry is replaced or removed. */
    protected DisposeEntry(entry: TEntry): void {
        void entry;
    }

    /** Marks the app as Failed with `reason` until rebuilt or {@link ClearFailed} is called. */
    protected MarkFailed(appID: string, reason: string): void {
        this.failures.Set(appID, reason);
    }

    /** Clears all entries, snapshots, failures, and main app reference. */
    protected ClearApps(): void {
        this.entries.Clear();
        this.snapshots.Clear();
        this.failures.Clear();
        this.mainEntry = null;
    }

    /** Clears the Failed reason of a running app. */
    protected ClearFailed(appID: string): void {
        if (this.entries.Has(appID)) {
            this.failures.Delete(appID);
        }
    }

    private statusOf(record: MessagingAppRecord): MessagingAppStatus {
        const base = { AppID: record.ID, Name: record.Name, WebhookPath: record.WebhookPath };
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
        if (change.Kind === 'apps') {
            return null;
        }
        if (change.Kind === 'credentials') {
            return 'all';
        }
        const apps = this.records.LoadApps().filter((record) => UUIDsEqual(record.CredentialID, change.CredentialID));
        return new UUIDSet(apps.map((record) => record.ID));
    }

    private async sync(forced: ForcedApps): Promise<void> {
        const active = this.records.LoadApps().filter((record) => record.Status === 'Active');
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
        const mainRecord = active.find((record) => record.IsDefault) ?? active.find((record) => record.RoutingMode === 'All Agents');
        const next = (mainRecord ? this.entries.Get(mainRecord.ID) : null) ?? null;
        if (next !== this.mainEntry) {
            this.mainEntry = next;
            this.OnMainChanged(next);
        }
    }
}
