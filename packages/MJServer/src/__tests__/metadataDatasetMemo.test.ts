// The resolvers carry type-graphql decorators, which need the Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    LocalCacheManager,
    ProviderBase,
    RLSSessionContext,
    WellKnownUserSource,
    type BaseEntityEvent,
    type CacheChangedEvent,
    type DatabaseProviderBase,
    type DatasetItemFilterType,
    type DatasetItemResultType,
    type DatasetResultType,
    type DatasetStatusResultType,
    type UserInfo,
} from '@memberjunction/core';
import { MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import { DashboardEngine } from '@memberjunction/core-entities';
import { DatasetResolverBase, DatasetResolverExtended, DatasetStatusResolver } from '../resolvers/DatasetResolver.js';
import { RouteSharedCacheEvent } from '../sharedCache.js';
import {
    IsMetadataScopeLimitedPrincipal,
    MetadataDatasetMemo,
    MetadataRequestShape,
} from '../resolvers/metadataDatasetMemo.js';
import { GetImpersonationSession, type ImpersonationSessionInfo } from '../auth/impersonationGuard.js';
import type { AppContext } from '../types.js';

// The real guard reads sessions stamped by the API-key middleware; a unit test stamps none, so each
// test says which user (if any) is impersonating.
vi.mock('../auth/impersonationGuard.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../auth/impersonationGuard.js')>();
    return { ...actual, GetImpersonationSession: vi.fn(() => null) };
});

/**
 * MJ-128: one serialized `MJ_Metadata` per process and wire format, rebuilt only when the dataset
 * status changes.
 *
 * Every browser without a local schema downloads `MJ_Metadata` on startup. Without the memo each
 * request re-reads every item, runs `ProtectEncryptedFields`, and serializes the full dataset again.
 * `GenericDatabaseProvider.resolveDatasetItemScope` exempts `MJ_Metadata` from per-user checks, so one
 * serialized copy per wire format serves every caller while the dataset status is unchanged. When any
 * item's entity has encrypted fields, concurrent callers share only the provider read and each runs
 * `ProtectEncryptedFields` with its own user (F-007), without memoizing. An impersonating session's
 * items are blanked per caller, so it neither reads nor fills the memo.
 */
const DATASET = 'MJ_Metadata';
const RECHECK_MS = 5000;

type Row = Record<string, unknown>; // a dataset row is the data boundary
type WireFormat = 'json' | 'columnar';

interface ServedDataset {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    Results: string;
}
interface ParsedItem {
    Code: string;
    Results: Row[] | { Columns: string[]; Rows: unknown[][] };
}
interface Deferred {
    Promise: Promise<void>;
    Resolve: () => void;
}

function Defer(): Deferred {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => {
        resolve = r;
    });
    return { Promise: promise, Resolve: resolve };
}

/** The provider's exact item envelope, with its rows frozen the way the server cache freezes them. */
function ProviderItem(entityName: string, code: string, rows: Row[], success = true): DatasetItemResultType {
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    return { EntityID: `id-${code}`, EntityName: entityName, Code: code, Results: rows, LatestUpdateDate: new Date(0), Success: success };
}

/** Exposes the resolver's serializer so a test can build the uncached response for each format. */
class Encoder extends DatasetResolverBase {
    public Encode(items: DatasetItemResultType[], format: WireFormat): string {
        return this.SerializeDatasetItems(items, format === 'columnar');
    }
}
const encoder = new Encoder();

/**
 * A memo as a fresh process has it: its own singleton (keyed by this class's name), which has never
 * read the dataset and so does not yet know which entities the dataset holds.
 */
class FirstBuildMemo extends MetadataDatasetMemo {
    public static Fresh(): FirstBuildMemo {
        return new FirstBuildMemo();
    }
}

/** The provider as the dataset resolver uses it, counting each read. */
class FakeProvider {
    StatusReads = 0;
    StatusFilterHistory: unknown[] = [];
    StatusReadIdentities: Array<{ ContextUser: UserInfo | undefined; RLSUser: UserInfo | null }> = [];
    DatasetReads: Array<{ Name: string; Filters: unknown; Caller: string; ForceRefresh?: boolean }> = [];
    DatasetReadIdentities: Array<{ ContextUser: UserInfo | undefined; RLSUser: UserInfo | null }> = [];
    StatusSucceeds = true;
    DatasetSucceeds = true;
    FailedItemCode: string | null = null;
    IncludeSystemOnlyItem = false;
    /** Entities with an encrypted field (one the API may return decrypted, so the stock path leaves the rows alone). */
    EncryptedEntities = new Set<string>();
    /** While set, a dataset read does not return until this settles. */
    HoldDatasetRead: Promise<void> | null = null;
    /** While set, the next status read reports the dataset as it was when the read started, and returns only once this settles. */
    HoldNextStatusRead: Promise<void> | null = null;
    Items: DatasetItemResultType[] = [];
    private version = 1;
    private marker = 'first';

    /** `connection` stands for the database the provider reads: providers that share it share a backend. */
    constructor(public readonly InstanceConnectionString: string = 'fake://default') {
        this.Rebuild();
    }

    /** A change to the dataset: the status reports a newer row, and the provider serves new rows. */
    Change(marker: string): void {
        this.version += 1;
        this.marker = marker;
        this.Rebuild();
    }

    /** Rebuilds the provider's items as the server cache would hand them out: new frozen arrays. */
    Rebuild(): void {
        this.Items = [
            ProviderItem('MJ: Entities', 'Entities', [
                { ID: 'ent-1', Name: 'Things', Marker: this.marker },
                { ID: 'ent-2', Name: 'Others', Marker: this.marker },
            ], this.FailedItemCode !== 'Entities'),
            ProviderItem('MJ: Roles', 'Roles', [
                { ID: 'role-1', Name: 'Member' },
                { ID: 'role-2', Name: 'Admin' },
            ], this.FailedItemCode !== 'Roles'),
            ProviderItem('MJ: API Scopes', 'APIScopes', [
                { ID: 'scope-1', Name: 'view:run' },
                { ID: 'scope-2', Name: 'dataset:read' },
            ], this.FailedItemCode !== 'APIScopes'),
            ...ProviderBase.QueryMetadataItemCodes.map((code, index) =>
                ProviderItem(`MJ: ${code}`, code, [{ ID: `q-${index}`, Name: code }], this.FailedItemCode !== code),
            ),
            ...(this.IncludeSystemOnlyItem
                ? [ProviderItem('MJ: Record Access Grants', 'RecordAccessGrants', [{ ID: 'grant-1', Name: 'SecretGrant' }], this.FailedItemCode !== 'RecordAccessGrants')]
                : []),
        ];
    }

    async GetDatasetStatusByName(name: string, filters?: DatasetItemFilterType[], user?: UserInfo): Promise<DatasetStatusResultType> {
        this.StatusReads += 1;
        this.StatusFilterHistory.push(filters);
        this.StatusReadIdentities.push({ ContextUser: user, RLSUser: RLSSessionContext.Instance.GetAmbientUser() });
        const version = this.version;
        const emptyCodes = new Set(
            Array.isArray(filters)
                ? filters.filter((f) => f?.Filter?.trim() === '1=0' && typeof f.ItemCode === 'string').map((f) => f.ItemCode)
                : [],
        );
        const items = this.Items;
        const hold = this.HoldNextStatusRead;
        if (hold) {
            this.HoldNextStatusRead = null;
            await hold;
        }
        return {
            DatasetID: 'ds-1',
            DatasetName: name,
            Success: this.StatusSucceeds,
            Status: '',
            LatestUpdateDate: new Date(0),
            EntityUpdateDates: items.map((item) => ({
                EntityID: item.EntityID,
                EntityName: item.EntityName,
                UpdateDate: emptyCodes.has(item.Code) ? new Date(0) : new Date(Date.UTC(2026, 0, 1, 0, 0, version)),
                RowCount: emptyCodes.has(item.Code) ? 0 : item.Results.length,
            })),
        };
    }

    async GetDatasetByName(name: string, filters: unknown, user: UserInfo, _providerToUse?: unknown, forceRefresh?: boolean): Promise<DatasetResultType> {
        this.DatasetReads.push({ Name: name, Filters: filters, Caller: user.Email, ...(forceRefresh === true ? { ForceRefresh: true } : {}) });
        this.DatasetReadIdentities.push({ ContextUser: user, RLSUser: RLSSessionContext.Instance.GetAmbientUser() });
        const emptyCodes = new Set(
            Array.isArray(filters)
                ? (filters as Array<{ ItemCode?: string; Filter?: string }>)
                    .filter((f) => f?.Filter?.trim() === '1=0' && typeof f.ItemCode === 'string')
                    .map((f) => f.ItemCode as string)
                : [],
        );
        const isSystemCaller = WellKnownUserSource.Instance.IsSystemUser(user);
        const items = this.Items.map((item) => {
            if (!isSystemCaller && GenericDatabaseProvider.IsSystemOnlyDatasetEntity(item.EntityName)) {
                return ProviderItem(item.EntityName, item.Code, [], false);
            }
            if (emptyCodes.has(item.Code)) {
                return ProviderItem(item.EntityName, item.Code, [], item.Success);
            }
            return item;
        });
        if (this.HoldDatasetRead) await this.HoldDatasetRead;
        return {
            DatasetID: 'ds-1',
            DatasetName: name,
            Success: this.DatasetSucceeds,
            Status: '',
            LatestUpdateDate: new Date(0),
            Results: items,
        };
    }

    async GetDatasetItemsByCode(name: string, _codes: string[], filters: unknown, user: UserInfo): Promise<DatasetResultType> {
        return this.GetDatasetByName(name, filters, user);
    }

    EntityByName(name: string): { Name: string; EncryptedFields: Array<{ Name: string; AllowDecryptInAPI: boolean }> } {
        return {
            Name: name,
            EncryptedFields: this.EncryptedEntities.has(name) ? [{ Name: 'Secret', AllowDecryptInAPI: true }] : [],
        };
    }
}

const ALICE = { ID: '11111111-1111-4111-8111-111111111111', Email: 'alice@example.org' } as UserInfo;
const BOB = { ID: '22222222-2222-4222-8222-222222222222', Email: 'bob@example.org' } as UserInfo;
const SYSTEM_USER = { ID: '33333333-3333-4333-8333-333333333333', Email: 'system@example.org', Name: 'System' } as UserInfo;

const IMPERSONATION: ImpersonationSessionInfo = {
    isImpersonating: true,
    apiKeyId: 'key-1',
    mode: 'ViewAs',
    readOnly: true,
    actorUserId: BOB.ID,
    targetUserId: ALICE.ID,
};

function Context(provider: FakeProvider, user: UserInfo | null): AppContext {
    return {
        providers: [{ type: 'Read-Write', provider }],
        userPayload: { userRecord: user, email: user?.Email ?? '', sessionId: 's' },
    } as unknown as AppContext;
}

/** A provider an entity was saved through, with whatever transaction it still has open. */
interface FakeWriter {
    TransactionDepth: number;
}

/** Raises a BaseEntity event on the live bus, as `BaseEntity` does after a write. */
function RaiseEntityEvent(type: BaseEntityEvent['type'], entityName: string, writer: FakeWriter = { TransactionDepth: 0 }): void {
    const args = {
        type,
        entityName,
        payload: null,
        baseEntity: { EntityInfo: { Name: entityName }, ProviderToUse: writer },
    } as unknown as BaseEntityEvent;
    MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args, component: null });
}

/** The process's metadata provider as `RouteSharedCacheEvent` sees it: only the timestamps key is a change notice. */
const TIMESTAMPS_KEY = 'fake:___MJCore_Metadata_Timestamps';
const metadataNoticeProvider = {
    IsMetadataChangeNotice: (event: CacheChangedEvent): boolean => event.CacheKey === TIMESTAMPS_KEY && (event.Action === 'set' || event.Action === 'removed'),
    HandlePeerMetadataNotice: (event: CacheChangedEvent): boolean => event.CacheKey === TIMESTAMPS_KEY,
} as unknown as ProviderBase;

function Items(served: ServedDataset): ParsedItem[] {
    return JSON.parse(served.Results) as ParsedItem[];
}

function RowsOf(served: ServedDataset, code: string): Row[] {
    const results = Items(served).find((i) => i.Code === code)?.Results;
    if (!Array.isArray(results)) {
        throw new Error(`item ${code} was not served in the JSON row format`);
    }
    return results;
}

describe('MJ-128: one serialized MJ_Metadata per process and wire format', () => {
    const resolver = new DatasetResolverExtended();
    let clock = Date.UTC(2027, 0, 1);
    let provider: FakeProvider;

    const Get = (user: UserInfo | null = ALICE, format: WireFormat = 'json', name = DATASET): Promise<ServedDataset> =>
        resolver.GetDatasetByName(name, Context(provider, user), undefined, format === 'columnar' ? 'columnar' : undefined);
    // Only Date.now is driven: faking the Date class would give every `new Date()` a prototype other
    // than the global Date's, which the columnar serializer refuses, hiding the columnar format.
    const Advance = (ms: number): void => {
        clock += ms;
    };
    /** What the resolver returns for `format` without a memo: the provider's current items, serialized. */
    const Uncached = (format: WireFormat): string => encoder.Encode(provider.Items, format);

    beforeEach(() => {
        vi.spyOn(Date, 'now').mockImplementation(() => clock);
        Advance(60_000);
        MetadataDatasetMemo.Instance.Clear();
        vi.mocked(GetImpersonationSession).mockReturnValue(null);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u?.ID && UUIDsEqual(u.ID, SYSTEM_USER.ID)),
        );
        provider = new FakeProvider('fake://main');
    });
    afterEach(() => {
        MetadataDatasetMemo.Instance.Clear();
        MetadataDatasetMemo.Instance.Configure(undefined);
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const Status = (p: FakeProvider = provider) => new DatasetStatusResolver().GetDatasetStatusByName(DATASET, Context(p, ALICE));
    const Marker = (served: ServedDataset): unknown => RowsOf(served, 'Entities')[0]['Marker'];
    const Flush = async (): Promise<void> => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
    };

    it('gets the metadata of the selected backend', async () => {
        await Get();
        const other = new FakeProvider();
        other.Change('other-backend');
        const result = await resolver.GetDatasetByName(DATASET, Context(other, ALICE));
        expect(RowsOf(result, 'Entities')[0]['Marker']).toBe('other-backend');
    });

    it('honors a newer live status inside the recheck window', async () => {
        await Get();
        provider.Change('after-write');
        await new DatasetStatusResolver().GetDatasetStatusByName(DATASET, Context(provider, ALICE));
        expect(RowsOf(await Get(), 'Entities')[0]['Marker']).toBe('after-write');
    });

    /** A second process's memo, as another MJAPI replica behind the same load balancer has it. */
    class Replica extends MetadataDatasetMemo {
        public static Make(): Replica {
            return new Replica();
        }
    }
    /** The client's retry after it saw rows older than a live status: the same request, asking the server to bypass its caches. */
    const GetBypassing = (filters?: DatasetItemFilterType[]): Promise<ServedDataset> =>
        resolver.GetDatasetByName(DATASET, Context(provider, ALICE), filters, undefined, true);
    const CanonicalFilters = (): DatasetItemFilterType[] => ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));

    it('recovers on retry when status was served by B and data by A', async () => {
        const a = MetadataDatasetMemo.Instance;
        const b = Replica.Make();
        const current = vi.spyOn(MetadataDatasetMemo, 'Instance', 'get');
        current.mockReturnValue(a);
        await Get();
        provider.Change('after-write');
        current.mockReturnValue(b);
        await Status();
        current.mockReturnValue(a);
        // The first read on A is inside the recheck window and gets A's copy; the client's retry asks to bypass.
        expect([Marker(await Get()), Marker(await GetBypassing())]).toContain('after-write');
    });

    it('recovers on retry when another caller forced a read on A just before the change', async () => {
        const a = MetadataDatasetMemo.Instance;
        const b = Replica.Make();
        const current = vi.spyOn(MetadataDatasetMemo, 'Instance', 'get');
        current.mockReturnValue(a);
        await GetBypassing(); // the forced read that starts the interval
        provider.Change('after-write');
        current.mockReturnValue(b);
        await Status();
        current.mockReturnValue(a);
        expect([Marker(await Get()), Marker(await GetBypassing())]).toContain('after-write');
    });

    it('a bypass suppressed by the interval reuses the copy, without a data read, while the status is unchanged', async () => {
        await GetBypassing();
        const reads = provider.DatasetReads.length;
        const statusReads = provider.StatusReads;
        expect(Marker(await GetBypassing())).toBe(Marker(await Get()));
        expect(provider.DatasetReads).toHaveLength(reads);
        expect(provider.StatusReads).toBe(statusReads + 1); // the suppressed bypass checked the status; the plain read trusted the copy
    });

    it('a bypassing retry with the canonical filters gets the newer rows too', async () => {
        const canonical = CanonicalFilters();
        await resolver.GetDatasetByName(DATASET, Context(provider, ALICE), canonical);
        provider.Change('after-write');
        const served = await GetBypassing(canonical);
        expect(Marker(served)).toBe('after-write');
    });

    it('a bypassing read asks the provider to skip its own caches and stores the fresh copy for everyone', async () => {
        await Get();
        provider.Change('after-write');
        await GetBypassing();
        expect(provider.DatasetReads.at(-1)?.ForceRefresh).toBe(true);
        expect(Marker(await Get(BOB))).toBe('after-write');
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('an older build that completes late neither answers the bypassing retry nor overwrites its copy', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const stale = Get();
        await Flush();
        provider.HoldDatasetRead = null;
        provider.Change('after-write');
        const retried = await GetBypassing();
        hold.Resolve();
        await stale;
        expect(Marker(retried)).toBe('after-write');
        expect(Marker(await Get())).toBe('after-write');
    });

    it('concurrent bypassing retries share one forced build', async () => {
        await Get();
        provider.Change('after-write');
        const served = await Promise.all([GetBypassing(), GetBypassing(), GetBypassing()]);
        expect(served.map(Marker)).toEqual(['after-write', 'after-write', 'after-write']);
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('the interval counts from the end of the forced read, so a loop slower than the interval is still limited', async () => {
        await Get();
        provider.Change('after-write');
        const forcedReads = (): number => provider.DatasetReads.filter((r) => r.ForceRefresh === true).length;
        const readMs = 1500; // the forced read itself takes this long
        const read = provider.GetDatasetByName.bind(provider);
        vi.spyOn(provider, 'GetDatasetByName').mockImplementation(async (...args: Parameters<FakeProvider['GetDatasetByName']>) => {
            vi.setSystemTime(Date.now() + readMs);
            return read(...args);
        });
        const start = Date.now();
        vi.useFakeTimers({ toFake: ['Date'], now: start });
        try {
            expect(Marker(await GetBypassing())).toBe('after-write');
            // The next call arrives longer after the first one STARTED than the interval, but sooner after it ended.
            vi.setSystemTime(start + readMs + MetadataDatasetMemo.MinBypassIntervalMs - 1);
            expect(start + readMs + MetadataDatasetMemo.MinBypassIntervalMs - 1 - start).toBeGreaterThan(MetadataDatasetMemo.MinBypassIntervalMs);
            await GetBypassing();
            expect(forcedReads()).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a client calling BypassCache in a loop gets one forced read per interval', async () => {
        await Get();
        provider.Change('after-write');
        const forcedReads = (): number => provider.DatasetReads.filter((r) => r.ForceRefresh === true).length;
        for (let i = 0; i < 5; i++) {
            expect(Marker(await GetBypassing())).toBe('after-write');
        }
        expect(forcedReads()).toBe(1);
        expect(provider.DatasetReads).toHaveLength(2); // the warm-up and the one forced read

        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + MetadataDatasetMemo.MinBypassIntervalMs });
        try {
            provider.Change('later');
            expect(Marker(await GetBypassing())).toBe('later');
            expect(forcedReads()).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('distinguishes two core schemas on one database', async () => {
        Object.assign(provider, { MJCoreSchemaName: 'one' });
        await Get();
        const other = Object.assign(new FakeProvider(provider.InstanceConnectionString), { MJCoreSchemaName: 'two' });
        other.Change('second-schema');
        const result = await resolver.GetDatasetByName(DATASET, Context(other, ALICE));
        expect(Marker(result)).toBe('second-schema');
    });

    it('a status read for one core schema does not supersede the other schema on the same database', async () => {
        Object.assign(provider, { MJCoreSchemaName: 'one' });
        await Get();
        const other = Object.assign(new FakeProvider(provider.InstanceConnectionString), { MJCoreSchemaName: 'two' });
        other.Change('second-schema');
        await Status(other);
        await Get();
        expect(provider.DatasetReads).toHaveLength(1);
    });

    it('respects a provider configured to verify every check', async () => {
        Object.assign(provider, { ServerCacheVerificationTTL: 0 });
        await Get();
        provider.Change('after-write');
        expect(Marker(await Get())).toBe('after-write');
    });

    it('a provider verifying every check still reuses the copy while the status is unchanged', async () => {
        Object.assign(provider, { ServerCacheVerificationTTL: 0 });
        await Get();
        await Get();
        await Get();
        expect(provider.DatasetReads).toHaveLength(1);
        expect(provider.StatusReads).toBe(3);
    });

    it('reads a healthy dataset if the status probe rejects', async () => {
        vi.spyOn(provider, 'GetDatasetStatusByName').mockRejectedValueOnce(new Error('status timeout'));
        expect((await Get()).Results).toBe(Uncached('json'));
        await Get();
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('overlapping reads for two backends do not share a build', async () => {
        const other = new FakeProvider('fake://other');
        other.Change('other-backend');
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pendingMain = Get();
        await Flush();
        const otherServed = await resolver.GetDatasetByName(DATASET, Context(other, ALICE));
        hold.Resolve();
        const mainServed = await pendingMain;

        expect(Marker(mainServed)).toBe('first');
        expect(Marker(otherServed)).toBe('other-backend');
        expect(provider.DatasetReads).toHaveLength(1);
        expect(other.DatasetReads).toHaveLength(1);
    });

    it('two providers on one backend share one copy', async () => {
        const sibling = new FakeProvider('fake://main');
        const first = await Get();
        const second = await resolver.GetDatasetByName(DATASET, Context(sibling, BOB));

        expect(provider.DatasetReads.length + sibling.DatasetReads.length).toBe(1);
        expect(second.Results).toBe(first.Results);
    });

    it('a local save of a member entity drops the copy', async () => {
        await Get();
        RaiseEntityEvent('save', 'MJ: Entities');
        await Get();
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it("a save during a fresh process's first build is not lost: that build is not kept", async () => {
        // A fresh process has never read the dataset, so it does not yet know which entities the
        // dataset holds. A save that lands while its first build reads must still invalidate it.
        const memo = FirstBuildMemo.Fresh();
        const serve = (): Promise<ServedDataset> =>
            memo.Serve(
                provider as unknown as DatabaseProviderBase,
                ALICE,
                'json',
                'unfiltered',
                async (items) => items,
                (items) => encoder.Encode(items, 'json'),
            );
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const first = serve();
        await Flush();
        RaiseEntityEvent('save', 'MJ: Entities');
        provider.Change('saved during the first build');
        hold.Resolve();
        await first;
        provider.HoldDatasetRead = null;

        const next = await serve();
        expect(Marker(next)).toBe('saved during the first build');
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('an event for an entity the dataset does not hold keeps the copy', async () => {
        await Get();
        RaiseEntityEvent('save', 'MJ: Conversations');
        RaiseEntityEvent('load_complete', 'MJ: Entities');
        await Get();
        expect(provider.DatasetReads).toHaveLength(1);
    });

    it('a peer metadata notice drops every slot and detaches pending builds', async () => {
        await Get(ALICE, 'columnar');
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pending = Get();
        await Flush();
        RouteSharedCacheEvent(
            { CacheKey: TIMESTAMPS_KEY, Category: 'Default', Action: 'set', Timestamp: Date.now(), SourceServerId: 'peer-1' },
            metadataNoticeProvider,
        );
        provider.Change('after the peer write');
        hold.Resolve();
        expect(Marker(await pending)).toBe('first');
        provider.HoldDatasetRead = null;

        const next = await Get();
        expect(Marker(next)).toBe('after the peer write');
        await Get(ALICE, 'columnar');
        expect(provider.DatasetReads).toHaveLength(4);
    });

    it('concurrent status-then-dataset callers with an unchanged signature make one data read', async () => {
        const callers = Array.from({ length: 5 }, async () => {
            await Status();
            return Get();
        });
        const served = await Promise.all(callers);

        expect(provider.DatasetReads).toHaveLength(1);
        expect(new Set(served.map((s) => s.Results)).size).toBe(1);
    });

    it("a newer status noted before the build's own status read returns keeps that build from being stored", async () => {
        const hold = Defer();
        provider.HoldNextStatusRead = hold.Promise;
        const pending = Get();
        await Flush();
        provider.Change('newer');
        await Status();
        hold.Resolve();
        await pending;

        const next = await Get();
        expect(provider.DatasetReads).toHaveLength(2);
        expect(Marker(next)).toBe('newer');
    });

    it('a newer status detaches a build already in flight', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const b1 = Get();
        await Flush();
        provider.Change('newer');
        await Status();
        hold.Resolve();
        expect(Marker(await b1)).toBe('first');
        provider.HoldDatasetRead = null;

        const next = await Get();
        expect(provider.DatasetReads).toHaveLength(2);
        expect(Marker(next)).toBe('newer');
    });

    it('a failed status result does not evict the copy', async () => {
        const first = await Get();
        provider.StatusSucceeds = false;
        provider.Change('unconfirmed');
        await Status();
        const again = await Get();

        expect(provider.DatasetReads).toHaveLength(1);
        expect(again.Results).toBe(first.Results);
    });

    it('a status read that matches the copy keeps it', async () => {
        const first = await Get();
        await Status();
        expect((await Get()).Results).toBe(first.Results);
        expect(provider.DatasetReads).toHaveLength(1);
    });

    it('a save inside an open transaction clears again when it commits', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await Get();
        const writer: FakeWriter = { TransactionDepth: 1 };
        RaiseEntityEvent('save', 'MJ: Entities', writer);
        // A caller inside the open transaction rebuilds from rows the commit has not settled yet.
        await Get();
        expect(provider.DatasetReads).toHaveLength(2);

        writer.TransactionDepth = 0;
        provider.Change('committed');
        await vi.advanceTimersByTimeAsync(UserCache.TransactionWaitMs);
        const afterCommit = await Get();
        expect(provider.DatasetReads).toHaveLength(3);
        expect(Marker(afterCommit)).toBe('committed');
    });

    it('a transaction that never settles stops being watched after MaxTransactionWaits, with one last clear', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await Get();
        RaiseEntityEvent('save', 'MJ: Entities', { TransactionDepth: 1 });
        await Get();
        await vi.advanceTimersByTimeAsync(UserCache.TransactionWaitMs * UserCache.MaxTransactionWaits);
        await Get();
        expect(provider.DatasetReads).toHaveLength(3);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('the bus subscription survives MJGlobal reset', async () => {
        await Get();
        MJGlobal.Instance.Reset();
        await Get();
        RaiseEntityEvent('delete', 'MJ: Roles');
        await Get();
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('the batch status path also supersedes the copy', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const b1 = Get();
        await Flush();
        provider.Change('newer');
        await new DatasetStatusResolver().GetMultipleDatasetStatusByName([DATASET], Context(provider, ALICE));
        hold.Resolve();
        expect(Marker(await b1)).toBe('first');
        provider.HoldDatasetRead = null;

        const next = await Get();
        expect(provider.DatasetReads).toHaveLength(2);
        expect(Marker(next)).toBe('newer');
    });

    it('the batch status path also drops a stored copy', async () => {
        await Get();
        provider.Change('newer');
        await new DatasetStatusResolver().GetMultipleDatasetStatusByName([DATASET], Context(provider, ALICE));
        expect(Marker(await Get())).toBe('newer');
    });

    it('a rejected status probe reads the dataset and a failed data read still rejects', async () => {
        vi.spyOn(provider, 'GetDatasetStatusByName').mockRejectedValueOnce(new Error('status timeout'));
        vi.spyOn(provider, 'GetDatasetByName').mockRejectedValueOnce(new Error('connection lost'));
        await expect(Get()).rejects.toThrow(/Error retrieving Dataset/);
        expect((await Get()).Results).toBe(Uncached('json'));
    });

    it('the two wire formats of the fixture differ, so a cross-served copy would be caught', () => {
        expect(Uncached('columnar')).not.toBe(Uncached('json'));
        expect(Uncached('columnar')).toContain('"Columns"');
        expect(Uncached('json')).not.toContain('"Columns"');
    });

    it('builds the dataset once and serves every caller from that build', async () => {
        const first = await Get(ALICE);
        const second = await Get(BOB);
        Advance(RECHECK_MS);
        const third = await Get(BOB);

        expect(provider.DatasetReads).toEqual([{ Name: DATASET, Filters: undefined, Caller: SYSTEM_USER.Email }]);
        expect(provider.StatusReads).toBe(1);
        expect(second.Results).toBe(first.Results);
        expect(third.Results).toBe(first.Results);
        expect(first).toMatchObject({ DatasetID: 'ds-1', DatasetName: DATASET, Success: true });
        expect(first.Results).toBe(Uncached('json'));
    });

    it('lets callers that arrive during the build share it', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pending = [Get(ALICE), Get(BOB), Get(ALICE), Get(BOB)];
        await Promise.resolve();
        hold.Resolve();
        const served = await Promise.all(pending);

        expect(provider.DatasetReads).toHaveLength(1);
        expect(provider.StatusReads).toBe(1);
        expect(new Set(served.map((s) => s.Results)).size).toBe(1);
    });

    it('concurrent requests of one format share one provider read', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pending = [Get(ALICE, 'columnar'), Get(BOB, 'columnar'), Get(ALICE, 'columnar')];
        await Promise.resolve();
        hold.Resolve();
        const served = await Promise.all(pending);

        expect(provider.DatasetReads).toHaveLength(1);
        expect(provider.StatusReads).toBe(1);
        for (const s of served) {
            expect(s.Results).toBe(Uncached('columnar'));
        }
    });

    it('a columnar request is served from its own copy, never the JSON one, and each equals the uncached response for that format', async () => {
        const json = await Get(ALICE, 'json');
        const columnar = await Get(BOB, 'columnar');
        const jsonAgain = await Get(BOB, 'json');
        const columnarAgain = await Get(ALICE, 'columnar');

        expect(json.Results).toBe(Uncached('json'));
        expect(columnar.Results).toBe(Uncached('columnar'));
        expect(jsonAgain.Results).toBe(Uncached('json'));
        expect(columnarAgain.Results).toBe(Uncached('columnar'));
        // Each format read the provider once, and its second caller was served from that format's copy.
        expect(provider.DatasetReads).toHaveLength(2);
        expect(provider.StatusReads).toBe(2);
    });

    it('a JSON and a columnar request on a cold memo in one tick each get their own format', async () => {
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pendingJson = Get(ALICE, 'json');
        const pendingColumnar = Get(BOB, 'columnar');
        await Promise.resolve();
        hold.Resolve();
        const [json, columnar] = await Promise.all([pendingJson, pendingColumnar]);

        expect(json.Results).toBe(Uncached('json'));
        expect(columnar.Results).toBe(Uncached('columnar'));
        // Bounded at one read per format: sharing a read across formats would mean holding the unserialized items.
        expect(provider.DatasetReads).toHaveLength(2);

        // Both copies are now warm, each in its own format.
        expect((await Get(BOB, 'json')).Results).toBe(Uncached('json'));
        expect((await Get(ALICE, 'columnar')).Results).toBe(Uncached('columnar'));
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('the same holds across a RecheckMs expiry whose status signature changed', async () => {
        await Get(ALICE, 'json');
        await Get(ALICE, 'columnar');
        expect(provider.DatasetReads).toHaveLength(2);

        provider.Change('after the change');
        Advance(RECHECK_MS + 1);
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pending = [Get(BOB, 'columnar'), Get(ALICE, 'json'), Get(ALICE, 'columnar'), Get(BOB, 'json')];
        // Let both status reads finish and both dataset reads start before the provider answers.
        for (let i = 0; i < 10; i++) await Promise.resolve();
        hold.Resolve();
        const [columnar, json, columnar2, json2] = await Promise.all(pending);

        expect(provider.StatusReads).toBe(4);
        expect(provider.DatasetReads).toHaveLength(4);
        expect(json.Results).toBe(Uncached('json'));
        expect(json2.Results).toBe(Uncached('json'));
        expect(columnar.Results).toBe(Uncached('columnar'));
        expect(columnar2.Results).toBe(Uncached('columnar'));
        expect(RowsOf(json, 'Entities')[0]['Marker']).toBe('after the change');
    });

    it('after the recheck window reads the status again, and rebuilds only when the dataset changed', async () => {
        const first = await Get();
        Advance(RECHECK_MS + 1);
        const unchanged = await Get();
        expect(provider.StatusReads).toBe(2);
        expect(provider.DatasetReads).toHaveLength(1);
        expect(unchanged.Results).toBe(first.Results);

        // The status read above restarted the window: a caller inside it costs nothing.
        Advance(RECHECK_MS);
        await Get();
        expect(provider.StatusReads).toBe(2);

        provider.Change('after the change');
        Advance(1);
        const changed = await Get();
        expect(provider.StatusReads).toBe(3);
        expect(provider.DatasetReads).toHaveLength(2);
        expect(RowsOf(changed, 'Entities')[0]['Marker']).toBe('after the change');
    });

    it("the memo passes the provider's items through unmodified: the Results arrays served to the columnar serializer are the provider's frozen arrays", async () => {
        const serialize = vi.spyOn(
            resolver as unknown as { SerializeDatasetItems: (items: DatasetItemResultType[], columnar?: boolean) => string },
            'SerializeDatasetItems',
        );
        await Get(ALICE, 'columnar');

        expect(serialize).toHaveBeenCalledTimes(1);
        const [items, columnar] = serialize.mock.calls[0];
        expect(columnar).toBe(true);
        expect(items).toHaveLength(provider.Items.length);
        items.forEach((item, index) => {
            expect(item.Results).toBe(provider.Items[index].Results);
            expect(LocalCacheManager.IsFullyFrozenResultArray(item.Results)).toBe(true);
        });
    });

    it.each<[string, (p: FakeProvider) => void]>([
        ['the status read failed', (p) => { p.StatusSucceeds = false; }],
        ['the dataset read reported a failure', (p) => { p.DatasetSucceeds = false; }],
        ['an item failed', (p) => { p.FailedItemCode = 'Roles'; p.Rebuild(); }],
        ['an item holds an encrypted field, which the API serves per caller', (p) => { p.EncryptedEntities.add('MJ: Roles'); }],
    ])('keeps no copy when %s', async (_why, arrange) => {
        arrange(provider);
        await Get(ALICE);
        await Get(BOB);
        await Get(ALICE, 'columnar');
        await Get(BOB, 'columnar');

        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([
            SYSTEM_USER.Email,
            SYSTEM_USER.Email,
            SYSTEM_USER.Email,
            SYSTEM_USER.Email,
        ]);
    });

    it('two concurrent callers with different users and an encrypted field: one provider read, and each gets ProtectEncryptedFields run with its own user', async () => {
        provider.EncryptedEntities.add('MJ: Roles');
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;

        const protectSpy = vi
            .spyOn(
                resolver as unknown as {
                    ProtectEncryptedFields: (items: DatasetItemResultType[], md: DatabaseProviderBase, user: UserInfo, datasetName?: string) => Promise<DatasetItemResultType[]>;
                },
                'ProtectEncryptedFields',
            )
            .mockImplementation(async (items, _md, user) =>
                items.map((item) =>
                    item.EntityName === 'MJ: Roles'
                        ? { ...item, Results: item.Results.map((row: Row) => ({ ...row, Secret: `for:${user.Email}` })) }
                        : item,
                ),
            );

        const pendingAlice = Get(ALICE);
        const pendingBob = Get(BOB);
        await Promise.resolve();
        hold.Resolve();
        const [aliceServed, bobServed] = await Promise.all([pendingAlice, pendingBob]);

        expect(provider.StatusReads).toBe(1);
        expect(provider.DatasetReads).toHaveLength(1);
        expect(protectSpy).toHaveBeenCalledTimes(2);
        expect(protectSpy.mock.calls.map((c) => c[2])).toEqual([ALICE, BOB]);

        expect(RowsOf(aliceServed, 'Roles')).toEqual([
            { ID: 'role-1', Name: 'Member', Secret: `for:${ALICE.Email}` },
            { ID: 'role-2', Name: 'Admin', Secret: `for:${ALICE.Email}` },
        ]);
        expect(RowsOf(bobServed, 'Roles')).toEqual([
            { ID: 'role-1', Name: 'Member', Secret: `for:${BOB.Email}` },
            { ID: 'role-2', Name: 'Admin', Secret: `for:${BOB.Email}` },
        ]);

        // Nothing was memoised: a third request reads from the provider again.
        await Get(ALICE);
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('an impersonating session neither reads nor fills the memo', async () => {
        vi.mocked(GetImpersonationSession).mockImplementation((subject) => (subject === ALICE ? IMPERSONATION : null));

        // Cold memo: the impersonating caller reads the provider and its forbidden item is blanked for it alone.
        const impersonated = await Get(ALICE);
        expect(RowsOf(impersonated, 'APIScopes')).toEqual([]);
        expect(provider.StatusReads).toBe(0);

        // It filled nothing: the next ordinary caller reads the provider (as System) and gets every row.
        const ordinary = await Get(BOB);
        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([ALICE.Email, SYSTEM_USER.Email]);
        expect(RowsOf(ordinary, 'APIScopes')).toHaveLength(2);
        expect(ordinary.Results).toBe(Uncached('json'));

        // Warm memo: the impersonating caller does not read it, in either format.
        await Get(ALICE);
        await Get(ALICE, 'columnar');
        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([ALICE.Email, SYSTEM_USER.Email, ALICE.Email, ALICE.Email]);
        expect(provider.StatusReads).toBe(1);
        expect((await Get(BOB)).Results).toBe(ordinary.Results);
    });

    it('does not serve an earlier copy once the status can no longer be read', async () => {
        await Get();
        provider.StatusSucceeds = false;
        provider.Change('read while the status was failing');
        Advance(RECHECK_MS + 1);
        const served = await Get();

        expect(provider.DatasetReads).toHaveLength(2);
        expect(RowsOf(served, 'Entities')[0]['Marker']).toBe('read while the status was failing');
    });

    it('reports a failed build to the callers waiting on it, and builds again for the next one', async () => {
        vi.spyOn(provider, 'GetDatasetByName').mockRejectedValueOnce(new Error('connection lost'));
        const failed = await Promise.allSettled([Get(ALICE), Get(BOB)]);
        expect(failed.map((f) => f.status)).toEqual(['rejected', 'rejected']);

        const served = await Get();
        expect(served.Results).toBe(Uncached('json'));
    });

    it('Clear resets every format, and a load that started before it fills nothing', async () => {
        await Get(ALICE, 'json');
        await Get(ALICE, 'columnar');
        MetadataDatasetMemo.Instance.Clear();
        await Get(ALICE, 'json');
        await Get(ALICE, 'columnar');
        expect(provider.DatasetReads).toHaveLength(4);

        MetadataDatasetMemo.Instance.Clear();
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const pending = Get(ALICE, 'columnar');
        for (let i = 0; i < 10; i++) await Promise.resolve();
        MetadataDatasetMemo.Instance.Clear();
        hold.Resolve();
        expect((await pending).Results).toBe(Uncached('columnar'));
        provider.HoldDatasetRead = null;

        await Get(BOB, 'columnar');
        expect(provider.DatasetReads).toHaveLength(6);
    });

    it('still refuses a session that resolves to no user', async () => {
        await Get(ALICE);
        await expect(Get(null)).rejects.toThrow(/resolves to no user/);
    });

    it('a filtered request, GetDatasetItemsByCode and other datasets call md.GetDatasetByName every time', async () => {
        await Get(ALICE, 'json', 'Other');
        await Get(BOB, 'columnar', 'Other');
        expect(provider.DatasetReads).toEqual([
            { Name: 'Other', Filters: undefined, Caller: ALICE.Email },
            { Name: 'Other', Filters: undefined, Caller: BOB.Email },
        ]);
        expect(provider.StatusReads).toBe(0);

        const itemsByCode = vi.spyOn(provider, 'GetDatasetItemsByCode');
        await resolver.GetDatasetItemsByCode(DATASET, ['Roles'], Context(provider, ALICE));
        await resolver.GetDatasetItemsByCode(DATASET, ['Roles'], Context(provider, BOB), undefined, 'columnar');
        expect(itemsByCode).toHaveBeenCalledTimes(2);
        expect(provider.StatusReads).toBe(0);

        const filters = [{ ItemCode: 'Roles', Filter: "Name = 'Member'" }];
        // The filter screen needs a real provider's SQL parser; what it returns is what reaches the provider.
        vi.spyOn(resolver as unknown as { ScreenItemFilters: () => typeof filters }, 'ScreenItemFilters').mockReturnValue(filters);
        const filtered = await resolver.GetDatasetByName(DATASET, Context(provider, ALICE), filters);
        await resolver.GetDatasetByName(DATASET, Context(provider, ALICE), filters, 'columnar');
        expect(provider.DatasetReads.slice(4)).toEqual([
            { Name: DATASET, Filters: filters, Caller: ALICE.Email },
            { Name: DATASET, Filters: filters, Caller: ALICE.Email },
        ]);
        expect(provider.StatusReads).toBe(0);
        expect(filtered.Results).toBe(Uncached('json'));
    });

    it('budget 0 retains nothing but still coalesces concurrent callers', async () => {
        MetadataDatasetMemo.Instance.Configure(0);
        const first = await Get(ALICE);
        const second = await Get(BOB);
        expect(provider.DatasetReads).toHaveLength(2);
        expect(first.Results).toBe(Uncached('json'));
        expect(second.Results).toBe(Uncached('json'));

        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;
        const concurrent = Promise.all([Get(ALICE), Get(BOB)]);
        await Flush();
        hold.Resolve();
        const [a, b] = await concurrent;
        expect(provider.DatasetReads).toHaveLength(3);
        expect(a.Results).toBe(Uncached('json'));
        expect(b.Results).toBe(Uncached('json'));
    });

    it('a body larger than the budget is served but not kept', async () => {
        const oneKiB = 1024;
        const bytesPerMiB = 1024 * 1024;
        MetadataDatasetMemo.Instance.Configure(oneKiB / bytesPerMiB);
        provider.Change('x'.repeat(600));
        expect(Uncached('json').length * 2).toBeGreaterThan(oneKiB);

        const served = await Get(ALICE);
        expect(served.Results).toBe(Uncached('json'));
        await Get(BOB);
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('both formats warm stay within the budget', async () => {
        const bytesPerMiB = 1024 * 1024;
        const jsonBytes = Uncached('json').length * 2;
        const columnarBytes = Uncached('columnar').length * 2;
        const oneBodyBudgetMiB = Math.max(jsonBytes, columnarBytes) / bytesPerMiB;
        MetadataDatasetMemo.Instance.Configure(oneBodyBudgetMiB);

        await Get(ALICE, 'json');
        await Get(BOB, 'json');
        expect(provider.DatasetReads).toHaveLength(1);

        const col = await Get(ALICE, 'columnar');
        expect(col.Results).toBe(Uncached('columnar'));
        expect(provider.DatasetReads).toHaveLength(2);

        // Columnar did not fit alongside JSON, so it was not retained and reads again.
        await Get(BOB, 'columnar');
        expect(provider.DatasetReads).toHaveLength(3);

        // JSON was not evicted by the oversized columnar admission.
        await Get(ALICE, 'json');
        expect(provider.DatasetReads).toHaveLength(3);
    });

    it('invalidation releases the charge', async () => {
        const bytesPerMiB = 1024 * 1024;
        const jsonBytes = Uncached('json').length * 2;
        const columnarBytes = Uncached('columnar').length * 2;
        MetadataDatasetMemo.Instance.Configure(Math.max(jsonBytes, columnarBytes) / bytesPerMiB);

        await Get(ALICE, 'json');
        await Get(ALICE, 'columnar');
        await Get(BOB, 'columnar');
        expect(provider.DatasetReads).toHaveLength(3);

        MetadataDatasetMemo.Instance.Clear();
        await Get(ALICE, 'columnar');
        await Get(BOB, 'columnar');
        expect(provider.DatasetReads).toHaveLength(4);

        // Local entity write invalidation also releases the charge so another slot can retain.
        RaiseEntityEvent('save', 'MJ: Entities');
        await Get(ALICE, 'json');
        await Get(BOB, 'json');
        expect(provider.DatasetReads).toHaveLength(5);

        // Live status invalidation also releases the charge.
        provider.Change('next1');
        await Status();
        await Get(ALICE, 'columnar');
        await Get(BOB, 'columnar');
        expect(provider.DatasetReads).toHaveLength(6);
    });

    it('a rebuild of the same slot fits within a budget that holds exactly one body', async () => {
        const bytesPerMiB = 1024 * 1024;
        const exactBytes = Uncached('json').length * 2;
        MetadataDatasetMemo.Instance.Configure(exactBytes / bytesPerMiB);

        await Get(ALICE, 'json');
        expect(provider.DatasetReads).toHaveLength(1);

        provider.Change('next1');
        expect(Uncached('json').length * 2).toBe(exactBytes);
        Advance(RECHECK_MS + 1);

        const rebuilt = await Get(ALICE, 'json');
        expect(Marker(rebuilt)).toBe('next1');
        expect(provider.DatasetReads).toHaveLength(2);

        const hit = await Get(BOB, 'json');
        expect(Marker(hit)).toBe('next1');
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('coalesces the canonical metadata query shape', async () => {
        const filters = ProviderBase.QueryMetadataItemCodes.map(ItemCode => ({ ItemCode, Filter: '1=0' }));
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters() { return filters; }
        }
        const stock = new TestResolver();
        const load = () => stock.GetDatasetByName(DATASET, Context(provider, ALICE), filters);
        await Promise.all([load(), load()]);
        expect(provider.DatasetReads).toHaveLength(1);
        expect(provider.DatasetReads[0].Filters).toEqual(filters);
    });

    it('the canonical filter set matches in any order', async () => {
        const canonical = ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));
        const reversed = [...canonical].reverse();
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();
        const first = await stock.GetDatasetByName(DATASET, Context(provider, ALICE), canonical);
        const second = await stock.GetDatasetByName(DATASET, Context(provider, BOB), reversed);

        expect(provider.DatasetReads).toHaveLength(1);
        expect(second.Results).toBe(first.Results);
    });

    it('a canonical copy is never served to an unfiltered request, or the reverse', async () => {
        const canonical = ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();

        const canonFirst = await stock.GetDatasetByName(DATASET, Context(provider, ALICE), canonical);
        const unfiltFirst = await stock.GetDatasetByName(DATASET, Context(provider, BOB));
        expect(provider.DatasetReads).toHaveLength(2);
        expect(RowsOf(canonFirst, 'Queries')).toEqual([]);
        expect(RowsOf(unfiltFirst, 'Queries')).toHaveLength(1);

        MetadataDatasetMemo.Instance.Clear();
        const unfiltSecond = await stock.GetDatasetByName(DATASET, Context(provider, ALICE));
        const canonSecond = await stock.GetDatasetByName(DATASET, Context(provider, BOB), canonical);
        expect(provider.DatasetReads).toHaveLength(4);
        expect(RowsOf(unfiltSecond, 'Queries')).toHaveLength(1);
        expect(RowsOf(canonSecond, 'Queries')).toEqual([]);
    });

    it('canonical responses equal the uncached response in json and columnar', async () => {
        const canonical = ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));
        const canonicalCodes = new Set(ProviderBase.QueryMetadataItemCodes);
        const expectedItems = provider.Items.map((item) =>
            canonicalCodes.has(item.Code) ? ProviderItem(item.EntityName, item.Code, []) : item,
        );
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();

        const json = await stock.GetDatasetByName(DATASET, Context(provider, ALICE), canonical);
        const jsonAgain = await stock.GetDatasetByName(DATASET, Context(provider, BOB), canonical);
        const columnar = await stock.GetDatasetByName(DATASET, Context(provider, ALICE), canonical, 'columnar');
        const columnarAgain = await stock.GetDatasetByName(DATASET, Context(provider, BOB), canonical, 'columnar');

        expect(json.Results).toBe(encoder.Encode(expectedItems, 'json'));
        expect(jsonAgain.Results).toBe(json.Results);
        expect(columnar.Results).toBe(encoder.Encode(expectedItems, 'columnar'));
        expect(columnarAgain.Results).toBe(columnar.Results);
        expect(provider.DatasetReads).toHaveLength(2);
        expect(provider.StatusFilterHistory).toEqual([canonical, canonical]);
    });

    it('one extra or one missing code takes the normal path', async () => {
        const canonical = ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));
        const withExtra = [...canonical, { ItemCode: 'Entities', Filter: '1=0' }];
        const withMissing = canonical.slice(0, -1);
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();

        await stock.GetDatasetByName(DATASET, Context(provider, ALICE), withExtra);
        await stock.GetDatasetByName(DATASET, Context(provider, BOB), withExtra);
        await stock.GetDatasetByName(DATASET, Context(provider, ALICE), withMissing);
        await stock.GetDatasetByName(DATASET, Context(provider, BOB), withMissing);

        expect(provider.DatasetReads).toHaveLength(4);
        expect(provider.StatusReads).toBe(0);
    });

    it('a duplicated code with a different filter takes the normal path', async () => {
        const codes = ProviderBase.QueryMetadataItemCodes;
        const duplicated = [
            { ItemCode: codes[0], Filter: '1=0' },
            { ItemCode: codes[0], Filter: '1=1' },
            ...codes.slice(2).map((ItemCode) => ({ ItemCode, Filter: '1=0' })),
        ];
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();

        await stock.GetDatasetByName(DATASET, Context(provider, ALICE), duplicated);
        await stock.GetDatasetByName(DATASET, Context(provider, BOB), duplicated);

        expect(provider.DatasetReads).toHaveLength(2);
        expect(provider.StatusReads).toBe(0);
    });

    it('honors a newer live canonical status inside the recheck window', async () => {
        const canonical = ProviderBase.QueryMetadataItemCodes.map((ItemCode) => ({ ItemCode, Filter: '1=0' }));
        class TestResolver extends DatasetResolverExtended {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        class TestStatusResolver extends DatasetStatusResolver {
            protected override ScreenItemFilters(itemFilters: DatasetItemFilterType[] | undefined) {
                return itemFilters;
            }
        }
        const stock = new TestResolver();
        const statusResolver = new TestStatusResolver();

        await stock.GetDatasetByName(DATASET, Context(provider, ALICE), canonical);
        await stock.GetDatasetByName(DATASET, Context(provider, BOB), canonical);
        expect(provider.DatasetReads).toHaveLength(1);

        provider.Change('after-canonical-write');
        await statusResolver.GetDatasetStatusByName(DATASET, Context(provider, ALICE), canonical);
        expect(Marker(await stock.GetDatasetByName(DATASET, Context(provider, BOB), canonical))).toBe('after-canonical-write');
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('MetadataRequestShape classifies unfiltered, canonical, and non-canonical shapes', () => {
        const codes = ProviderBase.QueryMetadataItemCodes;
        expect(MetadataRequestShape(undefined)).toBe('unfiltered');
        expect(MetadataRequestShape(null)).toBe('unfiltered');
        expect(MetadataRequestShape([])).toBe('unfiltered');

        const padded = codes.map((ItemCode) => ({ ItemCode, Filter: ' 1=0 ' }));
        expect(MetadataRequestShape([...padded].reverse())).toBe('canonical');

        const duplicateSameFilter = [
            { ItemCode: codes[0], Filter: '1=0' },
            { ItemCode: codes[0], Filter: '1=0' },
            ...codes.slice(2).map((ItemCode) => ({ ItemCode, Filter: '1=0' })),
        ];
        expect(MetadataRequestShape(duplicateSameFilter)).toBeNull();

        const unknownCode = [
            { ItemCode: 'NotACanonicalCode', Filter: '1=0' },
            ...codes.slice(1).map((ItemCode) => ({ ItemCode, Filter: '1=0' })),
        ];
        expect(MetadataRequestShape(unknownCode)).toBeNull();
    });

    it('the shared copy is read as the System user even when a restricted user asks first', async () => {
        const served = await RLSSessionContext.Instance.RunWithUser(ALICE, async () => {
            const res = await Get(ALICE);
            expect(RLSSessionContext.Instance.GetAmbientUser()).toBe(ALICE);
            return res;
        });

        expect(RLSSessionContext.Instance.GetAmbientUser()).toBeNull();
        expect(provider.StatusReadIdentities).toEqual([{ ContextUser: SYSTEM_USER, RLSUser: SYSTEM_USER }]);
        expect(provider.DatasetReadIdentities).toEqual([{ ContextUser: SYSTEM_USER, RLSUser: SYSTEM_USER }]);
        expect((await Get(BOB)).Results).toBe(served.Results);
        expect(provider.DatasetReadIdentities).toHaveLength(1);
    });

    it('a system-only entity in the dataset is never shared with a non-system caller', async () => {
        expect(GenericDatabaseProvider.IsSystemOnlyDatasetEntity('MJ: Record Access Grants')).toBe(true);
        expect(GenericDatabaseProvider.IsSystemOnlyDatasetEntity('MJ: Entities')).toBe(false);
        provider.IncludeSystemOnlyItem = true;
        provider.Rebuild();

        // Cold: non-system callers never receive the system-only rows.
        const aliceCold = await Get(ALICE);
        const bobCold = await Get(BOB);
        expect(RowsOf(aliceCold, 'RecordAccessGrants')).toEqual([]);
        expect(RowsOf(bobCold, 'RecordAccessGrants')).toEqual([]);
        expect(provider.DatasetReads.map((r) => r.Caller)).toContain(ALICE.Email);
        expect(provider.DatasetReads.map((r) => r.Caller)).toContain(BOB.Email);

        // Warm: System user warms the memo; a non-system caller still takes the per-caller path.
        MetadataDatasetMemo.Instance.Clear();
        provider.DatasetReads = [];
        const sysWarm = await Get(SYSTEM_USER);
        expect(RowsOf(sysWarm, 'RecordAccessGrants')).toEqual([{ ID: 'grant-1', Name: 'SecretGrant' }]);
        expect((await Get(SYSTEM_USER)).Results).toBe(sysWarm.Results);
        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([SYSTEM_USER.Email]);

        const aliceWarm = await Get(ALICE);
        expect(RowsOf(aliceWarm, 'RecordAccessGrants')).toEqual([]);
        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([SYSTEM_USER.Email, ALICE.Email]);

        // Revalidation expiry: non-system caller still takes the per-caller path even when status matches.
        Advance(RECHECK_MS + 1);
        const bobRevalidated = await Get(BOB);
        expect(RowsOf(bobRevalidated, 'RecordAccessGrants')).toEqual([]);

        // System-only check also runs before encrypted-field sharing, so non-system callers never see System's rows.
        MetadataDatasetMemo.Instance.Clear();
        provider.EncryptedEntities.add('MJ: Roles');
        const aliceWithEncrypted = await Get(ALICE);
        expect(RowsOf(aliceWithEncrypted, 'RecordAccessGrants')).toEqual([]);
    });

    it('no System user means no shared copy', async () => {
        vi.mocked(WellKnownUserSource.Instance.GetSystemUser).mockResolvedValue(null);

        const first = await Get(ALICE);
        const second = await Get(BOB);

        expect(provider.StatusReads).toBe(0);
        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([ALICE.Email, BOB.Email]);
        expect(first.Results).toBe(Uncached('json'));
        expect(second.Results).toBe(Uncached('json'));

        // Nothing was stored: restoring a System user still reads fresh rather than serving a memo.
        vi.mocked(WellKnownUserSource.Instance.GetSystemUser).mockResolvedValue(SYSTEM_USER);
        await Get(ALICE);
        expect(provider.DatasetReads).toHaveLength(3);
    });

    describe('M11: per-user MJ: Dashboards filtering, shared base caching & scope-limited omission', () => {
        const DASH_ALICE = 'aaaaaaaa-0000-4000-8000-000000000001';
        const DASH_BOB_PRIVATE = 'bbbbbbbb-0000-4000-8000-000000000002';
        const DASH_BOB_GRANTED = 'bbbbbbbb-0000-4000-8000-000000000003';
        const DASH_CAT_GRANTED = 'bbbbbbbb-0000-4000-8000-000000000004';
        const DASH_SYSTEM = 'cccccccc-0000-4000-8000-000000000005';
        const DASH_CODE_BUILTIN = 'dddddddd-0000-4000-8000-000000000006';
        const DASH_OWNED_CAT = 'eeeeeeee-0000-4000-8000-000000000007';
        const CAT_SHARED_ID = 'ffffffff-0000-4000-8000-000000000008';
        const CAT_ALICE_OWNED_ID = 'ffffffff-0000-4000-8000-000000000009';
        const OWNER_USER = {
            ID: '44444444-4444-4444-8444-444444444444',
            Email: 'owner@example.org',
            Type: 'Owner',
        } as UserInfo;

        function addDashboardsItem(p: FakeProvider): void {
            p.Items.push(
                ProviderItem('MJ: Dashboards', 'Dashboards', [
                    { ID: DASH_ALICE, Name: 'Alice Private', UserID: ALICE.ID, CategoryID: null, Type: 'Config', Scope: 'Global' },
                    { ID: DASH_BOB_PRIVATE, Name: 'Bob Private (default Global scope)', UserID: BOB.ID, CategoryID: null, Type: 'Config', Scope: 'Global' },
                    { ID: DASH_BOB_GRANTED, Name: 'Bob Granted Directly', UserID: BOB.ID, CategoryID: null, Type: 'Config', Scope: 'Global' },
                    { ID: DASH_CAT_GRANTED, Name: 'Bob Category Granted', UserID: BOB.ID, CategoryID: CAT_SHARED_ID, Type: 'Config', Scope: 'Global' },
                    { ID: DASH_SYSTEM, Name: 'System Dashboard', UserID: SYSTEM_USER.ID, CategoryID: null, Type: 'Config', Scope: 'Global' },
                    { ID: DASH_CODE_BUILTIN, Name: 'Code Builtin', UserID: null, CategoryID: null, Type: 'Code', Scope: 'Global' },
                    { ID: DASH_OWNED_CAT, Name: 'In Alice Owned Category', UserID: BOB.ID, CategoryID: CAT_ALICE_OWNED_ID, Type: 'Config', Scope: 'Global' },
                ]),
            );
            p.Items.push(
                ProviderItem('MJ: Query SQLs', 'QuerySQLs', [
                    { ID: 'qsql-1', SQL: 'SELECT * FROM ConfidentialTable' },
                ]),
            );
        }

        function columnarRowsOf(served: ServedDataset, code: string): Row[] {
            const item = Items(served).find((i) => i.Code === code);
            if (!item || Array.isArray(item.Results)) {
                throw new Error(`item ${code} was not served in columnar format`);
            }
            const { Columns, Rows } = item.Results;
            return Rows.map((tuple) => {
                const obj: Row = {};
                Columns.forEach((col, idx) => {
                    obj[col] = tuple[idx];
                });
                return obj;
            });
        }

        it('caches the shared MJ_Metadata base across users while filtering MJ: Dashboards per caller in both JSON and columnar formats', async () => {
            addDashboardsItem(provider);
            vi.spyOn(DashboardEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(DashboardEngine.Instance, 'DashboardPermissions', 'get').mockReturnValue([
                { DashboardID: DASH_BOB_GRANTED, UserID: ALICE.ID, CanRead: true } as never,
            ]);
            vi.spyOn(DashboardEngine.Instance, 'DashboardCategoryPermissions', 'get').mockReturnValue([
                { DashboardCategoryID: CAT_SHARED_ID, UserID: ALICE.ID, CanRead: true } as never,
            ]);
            vi.spyOn(DashboardEngine.Instance, 'DashboardCategories', 'get').mockReturnValue([
                { ID: CAT_ALICE_OWNED_ID, UserID: ALICE.ID } as never,
            ]);

            const aliceRes = await Get(ALICE, 'json');
            const aliceDashIds = RowsOf(aliceRes, 'Dashboards').map((r) => r['ID']);
            expect(aliceDashIds).toEqual([
                DASH_ALICE,
                DASH_BOB_GRANTED,
                DASH_CAT_GRANTED,
                DASH_SYSTEM,
                DASH_CODE_BUILTIN,
                DASH_OWNED_CAT,
            ]);
            expect(aliceDashIds).not.toContain(DASH_BOB_PRIVATE);

            // Bob does NOT see Alice's private dashboard — served from the SAME single DB read!
            const bobRes = await Get(BOB, 'json');
            const bobDashIds = RowsOf(bobRes, 'Dashboards').map((r) => r['ID']);
            expect(bobDashIds).toContain(DASH_BOB_PRIVATE);
            expect(bobDashIds).not.toContain(DASH_ALICE);

            // Owner and System users receive all dashboards unmodified — still from the SAME single DB read!
            const ownerRes = await Get(OWNER_USER, 'json');
            expect(RowsOf(ownerRes, 'Dashboards')).toHaveLength(7);
            const sysRes = await Get(SYSTEM_USER, 'json');
            expect(RowsOf(sysRes, 'Dashboards')).toHaveLength(7);

            // Shared DB read was reused across Alice, Bob, Owner, and System (P1-5 caching fix!)
            expect(provider.DatasetReads).toHaveLength(1);
            expect(provider.DatasetReads[0].Caller).toBe(SYSTEM_USER.Email);

            // Columnar format also reuses ONE shared DB read across all callers with per-user Dashboards filtering
            const aliceCol = await Get(ALICE, 'columnar');
            const bobCol = await Get(BOB, 'columnar');
            const sysCol = await Get(SYSTEM_USER, 'columnar');
            expect(columnarRowsOf(aliceCol, 'Dashboards').map((r) => r['ID'])).toEqual(aliceDashIds);
            expect(columnarRowsOf(bobCol, 'Dashboards').map((r) => r['ID'])).not.toContain(DASH_ALICE);
            expect(columnarRowsOf(bobCol, 'Dashboards').map((r) => r['ID'])).toContain(DASH_BOB_PRIVATE);
            expect(columnarRowsOf(sysCol, 'Dashboards')).toHaveLength(7);
            expect(provider.DatasetReads).toHaveLength(2);
        });

        it('strips MJ: Dashboards and MJ: Queries / MJ: Query SQLs for scope-limited principals without poisoning normal users', async () => {
            addDashboardsItem(provider);
            vi.spyOn(DashboardEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
            vi.spyOn(DashboardEngine.Instance, 'DashboardPermissions', 'get').mockReturnValue([]);
            vi.spyOn(DashboardEngine.Instance, 'DashboardCategoryPermissions', 'get').mockReturnValue([]);
            vi.spyOn(DashboardEngine.Instance, 'DashboardCategories', 'get').mockReturnValue([]);

            const scopeLimitedPrincipals: Array<[string, UserInfo]> = [
                ['IsMagicLinkAnonymous', { ...ALICE, IsMagicLinkAnonymous: true } as UserInfo],
                ['MagicLinkScope', { ...ALICE, MagicLinkScope: { ResourceID: 'res-1' } } as UserInfo],
                ['WidgetGuestContext', { ...ALICE, WidgetGuestContext: { SessionID: 'w-1' } as never } as UserInfo],
                ['APIKeyRowFilters', { ...ALICE, APIKeyRowFilters: [{ EntityName: 'Contacts', Filter: '1=0' }] as never } as UserInfo],
                ['APIKeyActingContext', { ...ALICE, APIKeyActingContext: { AgentID: 'a-1' } as never } as UserInfo],
                ['PublicAnonymous', { ...ALICE, AuthMethod: 'PublicAnonymous' } as UserInfo],
            ];

            expect(IsMetadataScopeLimitedPrincipal(ALICE)).toBe(false);
            expect(IsMetadataScopeLimitedPrincipal(SYSTEM_USER)).toBe(false);

            for (const [_label, principal] of scopeLimitedPrincipals) {
                expect(IsMetadataScopeLimitedPrincipal(principal)).toBe(true);
                const served = await Get(principal);
                expect(RowsOf(served, 'Dashboards')).toEqual([]);
                expect(RowsOf(served, 'QuerySQLs')).toEqual([]);
                for (const queryCode of ProviderBase.QueryMetadataItemCodes) {
                    expect(RowsOf(served, queryCode)).toEqual([]);
                }
                // Non-sensitive core metadata remains intact
                expect(RowsOf(served, 'Entities')).toHaveLength(2);
            }

            // Ordinary user still receives Queries and their own Dashboards (scope-limited slot did NOT poison normal slot)
            const aliceNormal = await Get(ALICE);
            expect(RowsOf(aliceNormal, 'Queries')).toHaveLength(1);
            expect(RowsOf(aliceNormal, 'QuerySQLs')).toHaveLength(1);
            expect(RowsOf(aliceNormal, 'Dashboards').map((r) => r['ID'])).toContain(DASH_ALICE);
            expect(RowsOf(aliceNormal, 'Dashboards').map((r) => r['ID'])).not.toContain(DASH_BOB_PRIVATE);
        });
    });
});
