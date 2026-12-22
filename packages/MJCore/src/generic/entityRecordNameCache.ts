import { IsValidUUID, MJLruCache, NormalizeUUID } from '@memberjunction/global';
import { CompositeKey } from './compositeKey';
import { EntityRecordNameInput, EntityRecordNameResult } from './interfaces';

/**
 * What one record-name lookup came back with, as the cache needs to know it:
 * - `Answered`: the server answered. `Result` may still be a lookup failure
 *   ({@link EntityRecordNameResult.IsLookupFailure}) or a record with no name.
 * - `Failed`: the request itself failed (a transport error, or any throw that is not a denial).
 *   A stale name is kept and served over it.
 * - `Denied`: the server refused the entity to this user. The cached name is dropped.
 */
export type EntityRecordNameFetchOutcome =
    | { Kind: 'Answered'; Result: EntityRecordNameResult }
    | { Kind: 'Failed'; Error: Error }
    | { Kind: 'Denied'; Error: Error };

/** A cached name, and whether a change since it was stored has made it doubtful. */
export interface EntityRecordNameCacheEntry {
    /** The record's name as last fetched or loaded. */
    readonly Name: string;
    /** True once a save, delete or invalidation of the entity (or a source of its name) followed the write. */
    readonly Stale: boolean;
}

/** A stored name stamped with the epochs current when it was written; it is stale once either moves. */
interface StoredRecordName {
    Name: string;
    EntityKey: string;
    EntityEpoch: number;
    GlobalEpoch: number;
}

/** The epochs a fetch saw when it started. Its answer is stored only if both are unchanged. */
interface RecordNameFetchEpochs {
    EntityKey: string;
    Entity: number;
    Global: number;
}

/** A promise with its settle functions, so one fetch can settle lookups other callers are awaiting. */
class RecordNameDeferred {
    public readonly Promise: Promise<EntityRecordNameFetchOutcome>;
    public Resolve!: (outcome: EntityRecordNameFetchOutcome) => void;

    constructor() {
        this.Promise = new Promise<EntityRecordNameFetchOutcome>((resolve) => {
            this.Resolve = resolve;
        });
    }
}

/** One lookup on the wire, shared by every caller that asks for the same record before it settles. */
interface RecordNameFlight {
    Key: string;
    Input: EntityRecordNameInput;
    Epochs: RecordNameFetchEpochs;
    Deferred: RecordNameDeferred;
}

/**
 * An in-memory cache of record display names, keyed by entity and primary key, for a provider
 * that serves one user.
 *
 * It exists so UI code can show a record's name synchronously — a tab title, a breadcrumb, a
 * navigation label — once any lookup or record load has seen it. Entries are not scoped to a
 * user, so only a provider whose every caller is the same identity may keep one: a browser
 * session's provider, or a `GraphQLDataProvider` connection, which the server answers as that
 * connection's user. A provider shared by several users, such as a server's database provider,
 * must not, because field-level security can withhold a name from some of them.
 *
 * **Coherence.** Each entity has an epoch, and so does the cache as a whole. {@link InvalidateEntities}
 * and {@link InvalidateAll} bump them, which makes every name stored under the old epoch stale and
 * detaches the lookups already on the wire, so a later caller starts a fresh one. A lookup
 * captures the epochs when it starts and stores its answer only if they have not moved, so a
 * name read before a save is never stored after it — even when the record had no entry, or
 * its entry was evicted, because the epochs live outside the entries. The callers that were
 * already waiting still get that answer.
 *
 * **Failures.** A stale name is fetched again when read. If that fetch fails, the stale name is
 * returned and kept; if the server denies the entity, the name is dropped. A failure is never
 * stored.
 *
 * **Bounds.** Names are kept in an LRU of `maxSize` entries that expire after `ttlMs`. The epoch
 * map holds one number per entity name seen, so it is bounded by the number of entities. The
 * in-flight map holds only lookups that have not settled.
 */
export class EntityRecordNameCache {
    private readonly _names: MJLruCache<string, StoredRecordName>;
    private readonly _entityEpochs = new Map<string, number>();
    private _globalEpoch = 0;
    private readonly _inFlight = new Map<string, RecordNameFlight>();

    /**
     * @param maxSize Maximum number of names kept.
     * @param ttlMs How long a name is kept after it was stored.
     */
    constructor(maxSize: number = 10000, ttlMs: number = 60 * 60 * 1000) {
        this._names = new MJLruCache<string, StoredRecordName>({ maxSize, ttlMs });
    }

    /**
     * The key a record's name is stored under: the entity name and key field names compared
     * case-insensitively, UUID values compared case-insensitively, and every other key value
     * compared exactly (a case-sensitive string key stays case-sensitive).
     */
    public static KeyOf(entityName: string, compositeKey: CompositeKey): string {
        const pairs = (compositeKey?.KeyValuePairs ?? []).map((kv) => {
            const raw = kv.Value == null ? '' : String(kv.Value);
            const value = IsValidUUID(raw) ? NormalizeUUID(raw) : raw;
            return `${(kv.FieldName ?? '').trim().toLowerCase()}|${value}`;
        });
        return `${EntityRecordNameCache.entityKeyOf(entityName)}:::${pairs.join('||')}`;
    }

    /**
     * What a single lookup answers for `outcome`: the server's result, or `staleName` when the
     * lookup failed and a stale name is held. Throws when the lookup was denied, or failed (its
     * request did, or the server answered that its own query did) with no stale name to fall back on.
     */
    public static ResolveSingleOutcome(input: EntityRecordNameInput, outcome: EntityRecordNameFetchOutcome, staleName: string | undefined): EntityRecordNameResult {
        if (outcome.Kind === 'Answered' && !EntityRecordNameResult.IsLookupFailure(outcome.Result)) {
            return outcome.Result;
        }
        if (outcome.Kind !== 'Denied' && staleName) {
            return EntityRecordNameCache.cachedResult(input, staleName);
        }
        throw outcome.Kind === 'Answered' ? EntityRecordNameResult.LookupFailureError(input.EntityName) : outcome.Error;
    }

    /**
     * What one item of a batch answers for `outcome`. A batch never throws: a denied entity answers
     * `Success: false` with the denial as its status, and a failed request answers the failure
     * status ({@link EntityRecordNameResult.ErrorStatus}) unless a stale name is held.
     */
    public static ResolveBatchOutcome(input: EntityRecordNameInput, outcome: EntityRecordNameFetchOutcome, staleName: string | undefined): EntityRecordNameResult {
        if (outcome.Kind === 'Denied') {
            return { EntityName: input.EntityName, CompositeKey: input.CompositeKey, Success: false, Status: outcome.Error.message };
        }
        if (outcome.Kind === 'Failed') {
            return staleName
                ? EntityRecordNameCache.cachedResult(input, staleName)
                : { EntityName: input.EntityName, CompositeKey: input.CompositeKey, Success: false, Status: EntityRecordNameResult.ErrorStatus };
        }
        return EntityRecordNameResult.IsLookupFailure(outcome.Result) && staleName
            ? EntityRecordNameCache.cachedResult(input, staleName)
            : outcome.Result;
    }

    /** The cached entry for a record, stale or not, or `undefined` when none is cached. */
    public Peek(entityName: string, compositeKey: CompositeKey): EntityRecordNameCacheEntry | undefined {
        const stored = this._names.Get(EntityRecordNameCache.KeyOf(entityName, compositeKey));
        return stored ? { Name: stored.Name, Stale: this.isStale(stored) } : undefined;
    }

    /** The cached name for a record, stale or not, or `undefined` when none is cached. */
    public Get(entityName: string, compositeKey: CompositeKey): string | undefined {
        return this.Peek(entityName, compositeKey)?.Name;
    }

    /** Whether a name, stale or not, is cached for a record. */
    public Has(entityName: string, compositeKey: CompositeKey): boolean {
        return this.Get(entityName, compositeKey) !== undefined;
    }

    /**
     * Stores a record's name, as current. An empty name is ignored, so it is looked up again next
     * time. For names read from a loaded or saved record, which are current by construction.
     */
    public Set(entityName: string, compositeKey: CompositeKey, recordName: string): void {
        if (recordName) {
            this.store(EntityRecordNameCache.KeyOf(entityName, compositeKey), recordName, this.captureEpochs(entityName));
        }
    }

    /** Removes a record's cached name. */
    public Delete(entityName: string, compositeKey: CompositeKey): void {
        this._names.Delete(EntityRecordNameCache.KeyOf(entityName, compositeKey));
    }

    /** Number of names currently cached. */
    public get Size(): number {
        return this._names.Size;
    }

    /** Number of lookups on the wire that a new caller would still join. */
    public get InFlightCount(): number {
        return this._inFlight.size;
    }

    /**
     * Marks every name of the given entities stale and detaches their lookups on the wire, so
     * the next read of any of them fetches again and no answer started before now is stored.
     */
    public InvalidateEntities(entityNames: readonly string[]): void {
        const keys = new Set(entityNames.map((name) => EntityRecordNameCache.entityKeyOf(name)));
        for (const key of keys) {
            this._entityEpochs.set(key, (this._entityEpochs.get(key) ?? 0) + 1);
        }
        for (const [lookupKey, flight] of this._inFlight) {
            if (keys.has(flight.Epochs.EntityKey)) {
                this._inFlight.delete(lookupKey);
            }
        }
    }

    /** Marks every cached name stale and detaches every lookup on the wire. */
    public InvalidateAll(): void {
        this._globalEpoch++;
        this._inFlight.clear();
    }

    /**
     * Returns a record's name: from the cache when a current one is held, otherwise from the
     * lookup already on the wire for it, otherwise from `fetch`.
     *
     * @param forceRefresh Skip a current cached name (an unsettled lookup is still joined).
     * @param fetch Looks the name up. Called at most once, and only when no lookup is on the wire.
     * @throws The lookup's error when the entity was denied, or when the lookup failed and no
     *   stale name is held.
     */
    public async GetOrFetch(
        entityName: string,
        compositeKey: CompositeKey,
        forceRefresh: boolean,
        fetch: () => Promise<EntityRecordNameFetchOutcome>
    ): Promise<EntityRecordNameResult> {
        const input: EntityRecordNameInput = { EntityName: entityName, CompositeKey: compositeKey };
        const key = EntityRecordNameCache.KeyOf(entityName, compositeKey);
        const current = forceRefresh ? undefined : this.currentResult(key, input);
        if (current) {
            return current;
        }
        let flight = this._inFlight.get(key);
        if (!flight) {
            flight = this.startFlight(key, input);
            await this.completeFlights([flight], async () => [await fetch()]);
        }
        const outcome = await flight.Deferred.Promise;
        return EntityRecordNameCache.ResolveSingleOutcome(input, outcome, this._names.Get(key)?.Name);
    }

    /**
     * Returns the names for a batch of records in input order. Current cached names are served
     * from memory, records already being looked up join those lookups, and the rest go to ONE
     * call of `fetchMany` (each record once, however often it appears). Never throws; see
     * {@link ResolveBatchOutcome}.
     *
     * @param forceRefresh Skip current cached names (unsettled lookups are still joined).
     * @param fetchMany Looks up the records it is given and answers one outcome each, in order.
     */
    public async GetOrFetchMany(
        info: EntityRecordNameInput[],
        forceRefresh: boolean,
        fetchMany: (inputs: EntityRecordNameInput[]) => Promise<EntityRecordNameFetchOutcome[]>
    ): Promise<EntityRecordNameResult[]> {
        const keys = info.map((item) => EntityRecordNameCache.KeyOf(item.EntityName, item.CompositeKey));
        const flights: Array<RecordNameFlight | null> = new Array(info.length).fill(null);
        const results: Array<EntityRecordNameResult | null> = info.map((item, i) => (forceRefresh ? null : this.currentResult(keys[i], item)));
        const started = new Map<string, RecordNameFlight>();
        info.forEach((item, i) => {
            if (results[i]) {
                return;
            }
            const joined = this._inFlight.get(keys[i]);
            if (joined) {
                flights[i] = joined;
                return;
            }
            const flight = this.startFlight(keys[i], item);
            started.set(keys[i], flight);
            flights[i] = flight;
        });
        if (started.size > 0) {
            const mine = Array.from(started.values());
            await this.completeFlights(mine, () => fetchMany(mine.map((f) => f.Input)));
        }
        return Promise.all(info.map(async (item, i) => results[i] ?? this.resolveBatchItem(item, keys[i], flights[i]!)));
    }

    /** Settles one batch item from the lookup it waited on, falling back on a stale name. */
    private async resolveBatchItem(item: EntityRecordNameInput, key: string, flight: RecordNameFlight): Promise<EntityRecordNameResult> {
        const outcome = await flight.Deferred.Promise;
        return EntityRecordNameCache.ResolveBatchOutcome(item, outcome, this._names.Get(key)?.Name);
    }

    /** Registers a new lookup on the wire for `key`, capturing the epochs it must still match to be stored. */
    private startFlight(key: string, input: EntityRecordNameInput): RecordNameFlight {
        const flight: RecordNameFlight = { Key: key, Input: input, Epochs: this.captureEpochs(input.EntityName), Deferred: new RecordNameDeferred() };
        this._inFlight.set(key, flight);
        return flight;
    }

    /**
     * Runs `fetch` for `flights`, applies each outcome to the cache and settles each flight. A
     * throw from `fetch`, or a missing outcome, settles the flights it covers as failed.
     */
    private async completeFlights(flights: RecordNameFlight[], fetch: () => Promise<EntityRecordNameFetchOutcome[]>): Promise<void> {
        let outcomes: EntityRecordNameFetchOutcome[];
        try {
            outcomes = await fetch();
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            outcomes = flights.map((): EntityRecordNameFetchOutcome => ({ Kind: 'Failed', Error: error }));
        }
        flights.forEach((flight, i) => {
            const outcome: EntityRecordNameFetchOutcome = outcomes[i]
                ?? { Kind: 'Failed', Error: new Error(`Record-name lookup answered ${outcomes.length} of ${flights.length} records`) };
            this.applyOutcome(flight, outcome);
            if (this._inFlight.get(flight.Key) === flight) {
                this._inFlight.delete(flight.Key);
            }
            flight.Deferred.Resolve(outcome);
        });
    }

    /**
     * Applies a settled lookup to the cache. A denial drops the name. An answer is stored (or, when
     * it says the record has no name, the name is dropped) only if neither epoch moved while the
     * lookup ran. A failure changes nothing, so a stale name survives it.
     */
    private applyOutcome(flight: RecordNameFlight, outcome: EntityRecordNameFetchOutcome): void {
        if (outcome.Kind === 'Denied') {
            this._names.Delete(flight.Key);
            return;
        }
        if (outcome.Kind === 'Failed' || EntityRecordNameResult.IsLookupFailure(outcome.Result) || !this.epochsUnchanged(flight.Epochs)) {
            return;
        }
        if (outcome.Result.Success && outcome.Result.RecordName) {
            this.store(flight.Key, outcome.Result.RecordName, flight.Epochs);
        } else {
            this._names.Delete(flight.Key);
        }
    }

    /** The cached answer for a record when a current (not stale) name is held. */
    private currentResult(key: string, input: EntityRecordNameInput): EntityRecordNameResult | null {
        const stored = this._names.Get(key);
        return stored && !this.isStale(stored) ? EntityRecordNameCache.cachedResult(input, stored.Name) : null;
    }

    private store(key: string, name: string, epochs: RecordNameFetchEpochs): void {
        this._names.Set(key, { Name: name, EntityKey: epochs.EntityKey, EntityEpoch: epochs.Entity, GlobalEpoch: epochs.Global });
    }

    private isStale(stored: StoredRecordName): boolean {
        return stored.GlobalEpoch !== this._globalEpoch || stored.EntityEpoch !== (this._entityEpochs.get(stored.EntityKey) ?? 0);
    }

    private captureEpochs(entityName: string): RecordNameFetchEpochs {
        const entityKey = EntityRecordNameCache.entityKeyOf(entityName);
        return { EntityKey: entityKey, Entity: this._entityEpochs.get(entityKey) ?? 0, Global: this._globalEpoch };
    }

    private epochsUnchanged(epochs: RecordNameFetchEpochs): boolean {
        return epochs.Global === this._globalEpoch && epochs.Entity === (this._entityEpochs.get(epochs.EntityKey) ?? 0);
    }

    private static entityKeyOf(entityName: string): string {
        return (entityName ?? '').trim().toLowerCase();
    }

    private static cachedResult(input: EntityRecordNameInput, name: string): EntityRecordNameResult {
        return { EntityName: input.EntityName, CompositeKey: input.CompositeKey, Status: 'cached', Success: true, RecordName: name };
    }
}
