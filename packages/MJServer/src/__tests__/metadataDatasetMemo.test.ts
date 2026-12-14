// The resolvers carry type-graphql decorators, which need the Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseProviderBase, DatasetItemResultType, UserInfo } from '@memberjunction/core';
import { DatasetResolverExtended } from '../resolvers/DatasetResolver.js';
import { METADATA_DERIVED_COLLECTIONS, MetadataDatasetMemo } from '../resolvers/metadataDatasetMemo.js';
import type { AppContext } from '../types.js';

/**
 * MJ-128: one serialized `MJ_Metadata` per process, rebuilt only when the dataset status changes.
 *
 * Every browser without a local schema downloads `MJ_Metadata` on startup. Previously each request
 * re-read every item from the cache, ran `ProtectEncryptedFields`, and `JSON.stringify`'d the full
 * dataset again. Because `GenericDatabaseProvider.resolveDatasetItemScope` exempts `MJ_Metadata` from
 * per-user checks, one serialized copy per process serves every caller while the dataset status is
 * unchanged, leaving out derived child collections (`ProviderBase.PostProcessEntityMetadata` and
 * `GetAllMetadata`). When any item's entity has encrypted fields, concurrent callers share only the
 * provider read and each runs `ProtectEncryptedFields` with its own user (F-007), without memoizing.
 */
const DATASET = 'MJ_Metadata';
const RECHECK_MS = 5000;

type Row = Record<string, unknown>; // a dataset row is the data boundary

interface FakeItem {
    Code: string;
    EntityName: string;
    EntityID: string;
    Success: boolean;
    Status: string;
    Results: Row[];
}
interface FakeStatus {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    EntityUpdateDates: Array<{ EntityID: string; EntityName: string; UpdateDate: Date; RowCount: number }>;
}
interface FakeDataset {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    Results: FakeItem[];
}
interface ServedDataset {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    Results: string;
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

let datasetSeq = 0;

/** The provider as the dataset resolver uses it, counting each read. */
class FakeProvider {
    StatusReads = 0;
    DatasetReads: Array<{ Name: string; Filters: unknown; Caller: string }> = [];
    StatusSucceeds = true;
    DatasetSucceeds = true;
    /** Entities with an encrypted field (one the API may return decrypted, so the stock path leaves the rows alone). */
    EncryptedEntities = new Set<string>();
    /** While set, a dataset read does not return until this settles. */
    HoldDatasetRead: Promise<void> | null = null;
    Items: FakeItem[];
    private readonly id: number;
    private version = 1;

    constructor() {
        datasetSeq += 1;
        this.id = datasetSeq;
        this.Items = [
            {
                Code: 'Entities',
                EntityName: 'MJ: Entities',
                EntityID: 'e-1',
                Success: true,
                Status: '',
                Results: [
                    {
                        ID: 'ent-1',
                        Name: 'Things',
                        Marker: `dataset-${this.id}`,
                        EntityFields: [{ ID: 'f-1' }],
                        EntityPermissions: [{ ID: 'p-1' }],
                        EntityRelationships: [],
                        EntitySettings: [],
                        EntityOrganicKeys: [],
                        EntityAlternateBaseViews: [],
                    },
                ],
            },
            {
                Code: 'EntityFields',
                EntityName: 'MJ: Entity Fields',
                EntityID: 'e-2',
                Success: true,
                Status: '',
                Results: [
                    {
                        ID: 'f-1',
                        EntityID: 'ent-1',
                        Name: 'ID',
                        EntityFieldValues: [{ ID: 'v-1' }],
                        EntityFieldPermissions: [],
                    },
                ],
            },
            {
                Code: 'Applications',
                EntityName: 'MJ: Applications',
                EntityID: 'e-3',
                Success: true,
                Status: '',
                Results: [
                    {
                        ID: 'a-1',
                        Name: 'App',
                        ApplicationEntities: [{ ID: 'ae-1' }],
                        ApplicationSettings: [],
                    },
                ],
            },
            {
                Code: 'EntityOrganicKeys',
                EntityName: 'MJ: Entity Organic Keys',
                EntityID: 'e-4',
                Success: true,
                Status: '',
                Results: [{ ID: 'k-1', EntityOrganicKeyRelatedEntities: [{ ID: 'r-1' }] }],
            },
            {
                Code: 'Roles',
                EntityName: 'MJ: Roles',
                EntityID: 'e-5',
                Success: true,
                Status: '',
                Results: [{ ID: 'role-1', Name: 'Member' }],
            },
        ];
    }

    /** A change to the dataset: the status reports a newer row. */
    Change(marker: string): void {
        this.version += 1;
        this.Items[0].Results[0]['Marker'] = marker;
    }

    async GetDatasetStatusByName(name: string): Promise<FakeStatus> {
        this.StatusReads += 1;
        return {
            DatasetID: 'ds-1',
            DatasetName: name,
            Success: this.StatusSucceeds,
            Status: '',
            LatestUpdateDate: new Date(0),
            EntityUpdateDates: this.Items.map((item) => ({
                EntityID: item.EntityID,
                EntityName: item.EntityName,
                UpdateDate: new Date(Date.UTC(2026, 0, this.id, 0, 0, this.version)),
                RowCount: item.Results.length,
            })),
        };
    }

    async GetDatasetByName(name: string, filters: unknown, user: UserInfo): Promise<FakeDataset> {
        this.DatasetReads.push({ Name: name, Filters: filters, Caller: user.Email });
        if (this.HoldDatasetRead) await this.HoldDatasetRead;
        return {
            DatasetID: 'ds-1',
            DatasetName: name,
            Success: this.DatasetSucceeds,
            Status: '',
            LatestUpdateDate: new Date(0),
            Results: this.Items,
        };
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

function Context(provider: FakeProvider, user: UserInfo | null): AppContext {
    return {
        providers: [{ type: 'Read-Write', provider }],
        userPayload: { userRecord: user, email: user?.Email ?? '', sessionId: 's' },
    } as unknown as AppContext;
}

function Items(served: ServedDataset): FakeItem[] {
    return JSON.parse(served.Results) as FakeItem[];
}

describe('MJ-128: one serialized MJ_Metadata per process', () => {
    const resolver = new DatasetResolverExtended();
    let clock = Date.UTC(2027, 0, 1);
    let provider: FakeProvider;

    const Get = (user: UserInfo | null = ALICE, name = DATASET): Promise<ServedDataset> =>
        resolver.GetDatasetByName(name, Context(provider, user));
    const Advance = (ms: number): void => {
        clock += ms;
        vi.setSystemTime(clock);
    };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        Advance(60_000);
        MetadataDatasetMemo.Instance.Clear();
        provider = new FakeProvider();
    });
    afterEach(() => {
        MetadataDatasetMemo.Instance.Clear();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('builds the dataset once and serves every caller from that build', async () => {
        const first = await Get(ALICE);
        const second = await Get(BOB);
        Advance(RECHECK_MS);
        const third = await Get(BOB);

        expect(provider.DatasetReads).toEqual([{ Name: DATASET, Filters: undefined, Caller: ALICE.Email }]);
        expect(provider.StatusReads).toBe(1);
        expect(second.Results).toBe(first.Results);
        expect(third.Results).toBe(first.Results);
        expect(first).toMatchObject({ DatasetID: 'ds-1', DatasetName: DATASET, Success: true });
        expect(Items(first).map((i) => i.Code)).toEqual(['Entities', 'EntityFields', 'Applications', 'EntityOrganicKeys', 'Roles']);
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
        expect(Items(changed)[0].Results[0]['Marker']).toBe('after the change');
    });

    it("leaves the provider's child collections out of the rows, and the provider's own rows as they were", async () => {
        const served = Items(await Get());
        const byCode = new Map(served.map((i) => [i.Code, i.Results[0]]));

        expect(byCode.get('Entities')).toEqual({ ID: 'ent-1', Name: 'Things', Marker: expect.stringMatching(/^dataset-/) });
        expect(byCode.get('EntityFields')).toEqual({ ID: 'f-1', EntityID: 'ent-1', Name: 'ID' });
        expect(byCode.get('Applications')).toEqual({ ID: 'a-1', Name: 'App' });
        expect(byCode.get('EntityOrganicKeys')).toEqual({ ID: 'k-1' });
        expect(byCode.get('Roles')).toEqual({ ID: 'role-1', Name: 'Member' });

        // The provider builds its own metadata from these rows: they keep what it attached.
        expect(provider.Items[0].Results[0]['EntityFields']).toEqual([{ ID: 'f-1' }]);
        expect(provider.Items[1].Results[0]['EntityFieldValues']).toEqual([{ ID: 'v-1' }]);
        expect(provider.Items[2].Results[0]['ApplicationEntities']).toEqual([{ ID: 'ae-1' }]);
        expect(provider.Items[3].Results[0]['EntityOrganicKeyRelatedEntities']).toEqual([{ ID: 'r-1' }]);
    });

    it('finds a child collection that only a later row carries', async () => {
        provider.Items[0].Results.unshift({ ID: 'ent-0', Name: 'Bare' });
        const entities = Items(await Get())[0].Results;

        expect(entities).toEqual([
            { ID: 'ent-0', Name: 'Bare' },
            { ID: 'ent-1', Name: 'Things', Marker: expect.stringMatching(/^dataset-/) },
        ]);
    });

    it('every derived collection name is an MJ_Metadata item the provider folds into rows', () => {
        const providerBasePath = path.resolve(__dirname, '../../../MJCore/src/generic/providerBase.ts');
        const source = fs.readFileSync(providerBasePath, 'utf-8');

        // Extract PostProcessEntityMetadata body and GetAllMetadata Applications mapping
        const postProcessStart = source.indexOf('protected PostProcessEntityMetadata(');
        const postProcessEnd = source.indexOf('\n    /**\n     * Gets the configuration data', postProcessStart);
        expect(postProcessStart).toBeGreaterThan(-1);
        expect(postProcessEnd).toBeGreaterThan(postProcessStart);
        const postProcessBody = source.slice(postProcessStart, postProcessEnd);

        const getAllStart = source.indexOf('simpleMetadata.AllEntities = this.PostProcessEntityMetadata(');
        const getAllEnd = source.indexOf('MetadataFromSimpleObjectWithoutUser', getAllStart);
        expect(getAllStart).toBeGreaterThan(-1);
        expect(getAllEnd).toBeGreaterThan(getAllStart);
        const getAllBody = source.slice(getAllStart, getAllEnd);

        const captureProps = (body: string, varName: string): string[] => {
            const matches = [...body.matchAll(new RegExp(`\\b${varName}\\.([A-Za-z0-9_]+)\\s*=[^=]`, 'g'))];
            return [...new Set(matches.map((m) => m[1]))];
        };

        const fromProvider: Record<string, string[]> = {
            Entities: captureProps(postProcessBody, 'e'),
            EntityFields: captureProps(postProcessBody, 'f'),
            Applications: captureProps(getAllBody, 'a'),
            EntityOrganicKeys: captureProps(postProcessBody, 'ok'),
        };

        expect(Object.keys(METADATA_DERIVED_COLLECTIONS).sort()).toEqual(Object.keys(fromProvider).sort());
        for (const [itemCode, derived] of Object.entries(METADATA_DERIVED_COLLECTIONS)) {
            expect([...derived].sort()).toEqual([...fromProvider[itemCode]].sort());
            // Both the parent item code and each folded collection are read from simpleMetadata.<Code> in GetAllMetadata.
            expect(getAllBody).toContain(`simpleMetadata.${itemCode}`);
            for (const collectionName of derived) {
                expect(getAllBody).toContain(`simpleMetadata.${collectionName}`);
            }
        }
    });

    it.each<[string, (p: FakeProvider) => void]>([
        ['the status read failed', (p) => { p.StatusSucceeds = false; }],
        ['the dataset read reported a failure', (p) => { p.DatasetSucceeds = false; }],
        ['an item failed', (p) => { p.Items[4].Success = false; }],
        ['an item holds an encrypted field, which the API serves per caller', (p) => { p.EncryptedEntities.add('MJ: Roles'); }],
    ])('keeps no copy when %s', async (_why, arrange) => {
        arrange(provider);
        await Get(ALICE);
        await Get(BOB);

        expect(provider.DatasetReads.map((r) => r.Caller)).toEqual([ALICE.Email, BOB.Email]);
    });

    it('two concurrent callers with different users and an encrypted field: one provider read, and each gets ProtectEncryptedFields run with its own user', async () => {
        provider.EncryptedEntities.add('MJ: Roles');
        const hold = Defer();
        provider.HoldDatasetRead = hold.Promise;

        const protectSpy = vi
            .spyOn(resolver as unknown as { ProtectEncryptedFields: (items: DatasetItemResultType[], md: DatabaseProviderBase, user: UserInfo) => Promise<DatasetItemResultType[]> }, 'ProtectEncryptedFields')
            .mockImplementation(async (items, _md, user) =>
                items.map((item) =>
                    item.EntityName === 'MJ: Roles'
                        ? { ...item, Results: item.Results.map((row: Record<string, unknown>) => ({ ...row, Secret: `for:${user.Email}` })) }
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

        const aliceRoles = Items(aliceServed).find((i) => i.Code === 'Roles')?.Results;
        const bobRoles = Items(bobServed).find((i) => i.Code === 'Roles')?.Results;
        expect(aliceRoles).toEqual([{ ID: 'role-1', Name: 'Member', Secret: `for:${ALICE.Email}` }]);
        expect(bobRoles).toEqual([{ ID: 'role-1', Name: 'Member', Secret: `for:${BOB.Email}` }]);

        // Nothing was memoised: a third request reads from the provider again.
        await Get(ALICE);
        expect(provider.DatasetReads).toHaveLength(2);
    });

    it('does not serve an earlier copy once the status can no longer be read', async () => {
        await Get();
        provider.StatusSucceeds = false;
        provider.Change('read while the status was failing');
        Advance(RECHECK_MS + 1);
        const served = await Get();

        expect(provider.DatasetReads).toHaveLength(2);
        expect(Items(served)[0].Results[0]['Marker']).toBe('read while the status was failing');
    });

    it('reports a failed build to the callers waiting on it, and builds again for the next one', async () => {
        vi.spyOn(provider, 'GetDatasetByName').mockRejectedValueOnce(new Error('connection lost'));
        const failed = await Promise.allSettled([Get(ALICE), Get(BOB)]);
        expect(failed.map((f) => f.status)).toEqual(['rejected', 'rejected']);

        const served = await Get();
        expect(Items(served)).toHaveLength(5);
    });

    it('still refuses a session that resolves to no user', async () => {
        await Get(ALICE);
        await expect(Get(null)).rejects.toThrow(/resolves to no user/);
    });

    it('a filtered MJ_Metadata request and other datasets call md.GetDatasetByName every time', async () => {
        await Get(ALICE, 'Other');
        await Get(BOB, 'Other');
        expect(provider.DatasetReads).toEqual([
            { Name: 'Other', Filters: undefined, Caller: ALICE.Email },
            { Name: 'Other', Filters: undefined, Caller: BOB.Email },
        ]);
        expect(provider.StatusReads).toBe(0);

        const filters = [{ ItemCode: 'Roles', Filter: "Name = 'Member'" }];
        // The filter screen needs a real provider's SQL parser; what it returns is what reaches the provider.
        vi.spyOn(resolver as unknown as { ScreenItemFilters: () => typeof filters }, 'ScreenItemFilters').mockReturnValue(filters);
        const filtered = await resolver.GetDatasetByName(DATASET, Context(provider, ALICE), filters);
        await resolver.GetDatasetByName(DATASET, Context(provider, ALICE), filters);
        expect(provider.DatasetReads.slice(2)).toEqual([
            { Name: DATASET, Filters: filters, Caller: ALICE.Email },
            { Name: DATASET, Filters: filters, Caller: ALICE.Email },
        ]);
        // The stock path serialises the provider's rows as they are.
        expect(Items(filtered)[0].Results[0]['EntityFields']).toEqual([{ ID: 'f-1' }]);
    });
});
