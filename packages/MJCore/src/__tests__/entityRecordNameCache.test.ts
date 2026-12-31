/**
 * Tests for EntityRecordNameCache, the record-name cache a single-user (client-side) provider
 * keeps so UI code can show a record's name synchronously, and its coherence rules: epochs,
 * in-flight lookups detached on invalidation, stale names kept on failure, denial drops.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { EntityRecordNameCache, EntityRecordNameFetchOutcome } from '../generic/entityRecordNameCache';
import { CompositeKey } from '../generic/compositeKey';
import { EntityRecordNameInput, EntityRecordNameResult } from '../generic/interfaces';

function keyFor(id: string): CompositeKey {
    return CompositeKey.FromID(id);
}

function answered(input: EntityRecordNameInput, name: string): EntityRecordNameFetchOutcome {
    return { Kind: 'Answered', Result: { EntityName: input.EntityName, CompositeKey: input.CompositeKey, Status: 'success', Success: true, RecordName: name } };
}

function failed(message: string = 'network down'): EntityRecordNameFetchOutcome {
    return { Kind: 'Failed', Error: new Error(message) };
}

/** What the server answers a user it refuses: an ordinary answer with no name. */
function noName(input: EntityRecordNameInput): EntityRecordNameFetchOutcome {
    return { Kind: 'Answered', Result: { EntityName: input.EntityName, CompositeKey: input.CompositeKey, Status: 'NotFound', Success: false } };
}
/** A fetcher that names each record after its key and counts the records it was asked for. */
class CountingFetcher {
    public Requested = 0;
    public Calls = 0;

    public One = (entityName: string, key: CompositeKey) => async (): Promise<EntityRecordNameFetchOutcome> => {
        this.Requested++;
        this.Calls++;
        return answered({ EntityName: entityName, CompositeKey: key }, `${entityName}:${key.ToString()}`);
    };

    public Many = async (inputs: EntityRecordNameInput[]): Promise<EntityRecordNameFetchOutcome[]> => {
        this.Requested += inputs.length;
        this.Calls++;
        return inputs.map(i => answered(i, `${i.EntityName}:${i.CompositeKey.ToString()}`));
    };
}

/** A fetch the test settles by hand, to hold a lookup on the wire across other operations. */
class HeldFetch {
    public Calls = 0;
    private resolveOutcome: ((outcome: EntityRecordNameFetchOutcome) => void) | null = null;

    public Fetch = (): Promise<EntityRecordNameFetchOutcome> => {
        this.Calls++;
        return new Promise<EntityRecordNameFetchOutcome>(resolve => { this.resolveOutcome = resolve; });
    };

    public Settle(outcome: EntityRecordNameFetchOutcome): void {
        if (!this.resolveOutcome) {
            throw new Error('HeldFetch.Settle called before the fetch started');
        }
        this.resolveOutcome(outcome);
    }
}

const ACCOUNT_1: EntityRecordNameInput = { EntityName: 'Accounts', CompositeKey: keyFor('1') };

describe('EntityRecordNameCache', () => {
    let cache: EntityRecordNameCache;
    let fetcher: CountingFetcher;

    beforeEach(() => {
        cache = new EntityRecordNameCache();
        fetcher = new CountingFetcher();
    });

    describe('storage', () => {
        it('returns a name that was set, as current', () => {
            cache.Set('Accounts', keyFor('1'), 'Acme Corp');

            expect(cache.Get('Accounts', keyFor('1'))).toBe('Acme Corp');
            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'Acme Corp', Stale: false });
            expect(cache.Has('Accounts', keyFor('2'))).toBe(false);
        });

        it('ignores an empty name, so it is looked up again', () => {
            cache.Set('Accounts', keyFor('1'), '');
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('Delete removes a name', () => {
            cache.Set('Accounts', keyFor('1'), 'Acme Corp');
            cache.Delete('Accounts', keyFor('1'));
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('is bounded — it stops growing at its maximum size', () => {
            const small = new EntityRecordNameCache(5);
            for (let i = 0; i < 50; i++) {
                small.Set('Accounts', keyFor(String(i)), `Account ${i}`);
            }

            expect(small.Size).toBe(5);
            expect(small.Get('Accounts', keyFor('49'))).toBe('Account 49');
            expect(small.Get('Accounts', keyFor('0'))).toBeUndefined();
        });

        it('evicts the least-recently-used entry once full', () => {
            const small = new EntityRecordNameCache(2);
            small.Set('Accounts', keyFor('1'), 'One');
            small.Set('Accounts', keyFor('2'), 'Two');
            small.Get('Accounts', keyFor('1'));
            small.Set('Accounts', keyFor('3'), 'Three');

            expect(small.Get('Accounts', keyFor('1'))).toBe('One');
            expect(small.Get('Accounts', keyFor('2'))).toBeUndefined();
        });
    });

    describe('KeyOf', () => {
        it('matches entity and field names case-insensitively', () => {
            expect(EntityRecordNameCache.KeyOf(' accounts ', CompositeKey.FromKeyValuePair('id', '1')))
                .toBe(EntityRecordNameCache.KeyOf('Accounts', CompositeKey.FromKeyValuePair('ID', '1')));
        });

        it('matches UUID values case-insensitively', () => {
            const lower = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
            expect(EntityRecordNameCache.KeyOf('Accounts', keyFor(lower)))
                .toBe(EntityRecordNameCache.KeyOf('Accounts', keyFor(lower.toUpperCase())));
        });

        it('keeps non-UUID string values case-sensitive', () => {
            expect(EntityRecordNameCache.KeyOf('Accounts', keyFor('abc')))
                .not.toBe(EntityRecordNameCache.KeyOf('Accounts', keyFor('ABC')));
        });
    });

    describe('GetOrFetch', () => {
        it('fetches a name once and serves repeats from memory', async () => {
            await cache.GetOrFetch('Accounts', keyFor('1'), false, fetcher.One('Accounts', keyFor('1')));
            const second = await cache.GetOrFetch('Accounts', keyFor('1'), false, fetcher.One('Accounts', keyFor('1')));

            expect(second.RecordName).toBe('Accounts:ID=1');
            expect(second.Status).toBe('cached');
            expect(fetcher.Requested).toBe(1);
        });

        it('fetches again when forceRefresh is set', async () => {
            await cache.GetOrFetch('Accounts', keyFor('1'), false, fetcher.One('Accounts', keyFor('1')));
            await cache.GetOrFetch('Accounts', keyFor('1'), true, fetcher.One('Accounts', keyFor('1')));

            expect(fetcher.Requested).toBe(2);
        });

        it('drops the name when the server answers the record has none', async () => {
            cache.Set('Accounts', keyFor('1'), 'Old');
            cache.InvalidateEntities(['Accounts']);

            const result = await cache.GetOrFetch('Accounts', keyFor('1'), false, async () => ({
                Kind: 'Answered',
                Result: { EntityName: 'Accounts', CompositeKey: keyFor('1'), Status: 'not found', Success: false },
            }));

            expect(result.Success).toBe(false);
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('shares one fetch between two callers separated by an await', async () => {
            const held = new HeldFetch();
            const first = cache.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);
            await Promise.resolve();
            const second = cache.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);
            expect(cache.InFlightCount).toBe(1);

            held.Settle(answered(ACCOUNT_1, 'Acme Corp'));

            expect((await first).RecordName).toBe('Acme Corp');
            expect((await second).RecordName).toBe('Acme Corp');
            expect(held.Calls).toBe(1);
            expect(cache.InFlightCount).toBe(0);
        });

        it('does not cache a failure, so the next read fetches again', async () => {
            await expect(cache.GetOrFetch('Accounts', keyFor('1'), false, async () => failed())).rejects.toThrow('network down');

            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
            expect(cache.InFlightCount).toBe(0);
            const retry = await cache.GetOrFetch('Accounts', keyFor('1'), false, fetcher.One('Accounts', keyFor('1')));
            expect(retry.RecordName).toBe('Accounts:ID=1');
        });

        it('settles a fetch that throws as a failure', async () => {
            await expect(cache.GetOrFetch('Accounts', keyFor('1'), false, async () => { throw new Error('boom'); }))
                .rejects.toThrow('boom');
            expect(cache.InFlightCount).toBe(0);
        });
    });

    describe('invalidation', () => {
        it('marks names of the invalidated entity stale and leaves other entities current', () => {
            cache.Set('Accounts', keyFor('1'), 'Acme Corp');
            cache.Set('Contacts', keyFor('1'), 'Ada');

            cache.InvalidateEntities(['accounts']);

            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'Acme Corp', Stale: true });
            expect(cache.Peek('Contacts', keyFor('1'))).toEqual({ Name: 'Ada', Stale: false });
        });

        it('InvalidateAll marks every name stale', () => {
            cache.Set('Accounts', keyFor('1'), 'Acme Corp');
            cache.Set('Contacts', keyFor('1'), 'Ada');

            cache.InvalidateAll();

            expect(cache.Peek('Accounts', keyFor('1'))?.Stale).toBe(true);
            expect(cache.Peek('Contacts', keyFor('1'))?.Stale).toBe(true);
        });

        it('refetches a stale name on read and stores the new one as current', async () => {
            cache.Set('Accounts', keyFor('1'), 'Old');
            cache.InvalidateEntities(['Accounts']);

            const result = await cache.GetOrFetch('Accounts', keyFor('1'), false, async () => answered(ACCOUNT_1, 'New'));

            expect(result.RecordName).toBe('New');
            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'New', Stale: false });
        });

        it('does not store an answer started before an invalidation, on a first fetch with no entry', async () => {
            const held = new HeldFetch();
            const pending = cache.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);

            cache.InvalidateEntities(['Accounts']);
            held.Settle(answered(ACCOUNT_1, 'Pre-save name'));

            expect((await pending).RecordName).toBe('Pre-save name');
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('does not store an answer started before InvalidateAll', async () => {
            const held = new HeldFetch();
            const pending = cache.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);

            cache.InvalidateAll();
            held.Settle(answered(ACCOUNT_1, 'Pre-refresh name'));
            await pending;

            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('does not store a pre-save answer after the entry was evicted', async () => {
            const small = new EntityRecordNameCache(1);
            small.Set('Accounts', keyFor('1'), 'Old');
            small.InvalidateEntities(['Accounts']);
            const held = new HeldFetch();
            const pending = small.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);

            small.Set('Accounts', keyFor('2'), 'Evicts one');
            expect(small.Has('Accounts', keyFor('1'))).toBe(false);
            small.InvalidateEntities(['Accounts']);
            held.Settle(answered(ACCOUNT_1, 'Pre-save name'));
            await pending;

            expect(small.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('starts a new fetch for a caller after the invalidation, and the late pre-save answer does not overwrite it', async () => {
            const before = new HeldFetch();
            const after = new HeldFetch();
            const early = cache.GetOrFetch('Accounts', keyFor('1'), false, before.Fetch);

            cache.InvalidateEntities(['Accounts']);
            expect(cache.InFlightCount).toBe(0);
            const late = cache.GetOrFetch('Accounts', keyFor('1'), false, after.Fetch);
            expect(after.Calls).toBe(1);

            after.Settle(answered(ACCOUNT_1, 'Post-save name'));
            expect((await late).RecordName).toBe('Post-save name');
            before.Settle(answered(ACCOUNT_1, 'Pre-save name'));
            expect((await early).RecordName).toBe('Pre-save name');

            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'Post-save name', Stale: false });
            expect(cache.InFlightCount).toBe(0);
        });

        it('a detached lookup settling first leaves the newer lookup on the wire for later callers to join', async () => {
            const before = new HeldFetch();
            const after = new HeldFetch();
            const early = cache.GetOrFetch('Accounts', keyFor('1'), false, before.Fetch);
            cache.InvalidateEntities(['Accounts']);
            const late = cache.GetOrFetch('Accounts', keyFor('1'), false, after.Fetch);

            before.Settle(answered(ACCOUNT_1, 'Pre-save name'));
            await early;
            expect(cache.InFlightCount).toBe(1);
            const joiner = cache.GetOrFetch('Accounts', keyFor('1'), false, after.Fetch);
            after.Settle(answered(ACCOUNT_1, 'Post-save name'));

            expect((await late).RecordName).toBe('Post-save name');
            expect((await joiner).RecordName).toBe('Post-save name');
            expect(after.Calls).toBe(1);
        });

        it('InvalidateAll detaches lookups on the wire, so a later caller starts a new fetch', async () => {
            const before = new HeldFetch();
            const after = new HeldFetch();
            const early = cache.GetOrFetch('Accounts', keyFor('1'), false, before.Fetch);

            cache.InvalidateAll();
            const late = cache.GetOrFetch('Accounts', keyFor('1'), false, after.Fetch);

            expect(after.Calls).toBe(1);
            after.Settle(answered(ACCOUNT_1, 'Fresh'));
            before.Settle(answered(ACCOUNT_1, 'Old'));
            expect((await late).RecordName).toBe('Fresh');
            await early;
            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'Fresh', Stale: false });
        });

        it('leaves lookups of other entities attached', async () => {
            const held = new HeldFetch();
            const pending = cache.GetOrFetch('Contacts', keyFor('1'), false, held.Fetch);

            cache.InvalidateEntities(['Accounts']);

            expect(cache.InFlightCount).toBe(1);
            held.Settle(answered({ EntityName: 'Contacts', CompositeKey: keyFor('1') }, 'Ada'));
            await pending;
            expect(cache.Peek('Contacts', keyFor('1'))).toEqual({ Name: 'Ada', Stale: false });
        });
    });

    describe('failures on a stale name', () => {
        beforeEach(() => {
            cache.Set('Accounts', keyFor('1'), 'Stale name');
            cache.InvalidateEntities(['Accounts']);
        });

        it('serves and keeps the stale name when the refetch fails', async () => {
            const result = await cache.GetOrFetch('Accounts', keyFor('1'), false, async () => failed());

            expect(result).toMatchObject({ Success: true, RecordName: 'Stale name', Status: 'cached' });
            expect(cache.Peek('Accounts', keyFor('1'))).toEqual({ Name: 'Stale name', Stale: true });
        });

        it('serves and keeps the stale name when the server answers a lookup failure', async () => {
            const result = await cache.GetOrFetch('Accounts', keyFor('1'), false, async () => ({
                Kind: 'Answered',
                Result: { EntityName: 'Accounts', CompositeKey: keyFor('1'), Status: EntityRecordNameResult.ErrorStatus, Success: false },
            }));

            expect(result.RecordName).toBe('Stale name');
            expect(cache.Peek('Accounts', keyFor('1'))?.Stale).toBe(true);
        });

        it('drops the name and answers no name, without rejecting, when the refetch is refused', async () => {
            const result = await cache.GetOrFetch('Accounts', keyFor('1'), false, async () => noName(ACCOUNT_1));

            expect(result.Success).toBe(false);
            expect(EntityRecordNameResult.IsLookupFailure(result)).toBe(false);

            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });
    });

    describe('GetOrFetchMany', () => {
        it('fetches only the uncached records of a batch, in one call, and keeps the input order', async () => {
            cache.Set('Accounts', keyFor('2'), 'Cached Two');
            const info = ['1', '2', '3'].map(id => ({ EntityName: 'Accounts', CompositeKey: keyFor(id) }));

            const results = await cache.GetOrFetchMany(info, false, fetcher.Many);

            expect(results.map(r => r.RecordName)).toEqual(['Accounts:ID=1', 'Cached Two', 'Accounts:ID=3']);
            expect(fetcher.Requested).toBe(2);
            expect(fetcher.Calls).toBe(1);
            expect(cache.Get('Accounts', keyFor('3'))).toBe('Accounts:ID=3');
        });

        it('asks for a record repeated in the batch once', async () => {
            const info = [ACCOUNT_1, { EntityName: 'accounts', CompositeKey: keyFor('1') }];

            const results = await cache.GetOrFetchMany(info, false, fetcher.Many);

            expect(results.map(r => r.RecordName)).toEqual(['Accounts:ID=1', 'Accounts:ID=1']);
            expect(fetcher.Requested).toBe(1);
        });

        it('joins a single lookup already on the wire instead of asking again', async () => {
            const held = new HeldFetch();
            const single = cache.GetOrFetch('Accounts', keyFor('1'), false, held.Fetch);

            const batch = cache.GetOrFetchMany([ACCOUNT_1, { EntityName: 'Accounts', CompositeKey: keyFor('2') }], false, fetcher.Many);
            await Promise.resolve();
            held.Settle(answered(ACCOUNT_1, 'Acme Corp'));

            expect((await batch).map(r => r.RecordName)).toEqual(['Acme Corp', 'Accounts:ID=2']);
            expect((await single).RecordName).toBe('Acme Corp');
            expect(fetcher.Requested).toBe(1);
        });

        it('answers a refused item with no name, and drops the cached one', async () => {
            cache.Set('Accounts', keyFor('1'), 'Old');
            cache.InvalidateEntities(['Accounts']);

            const [result] = await cache.GetOrFetchMany([ACCOUNT_1], false, async () => [noName(ACCOUNT_1)]);

            expect(result).toMatchObject({ Success: false, Status: 'NotFound' });
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });

        it('answers a failed item with the error status, or its stale name, and never throws', async () => {
            cache.Set('Accounts', keyFor('1'), 'Stale');
            cache.InvalidateEntities(['Accounts']);
            const info = [ACCOUNT_1, { EntityName: 'Accounts', CompositeKey: keyFor('2') }];

            const results = await cache.GetOrFetchMany(info, false, async () => { throw new Error('offline'); });

            expect(results[0]).toMatchObject({ Success: true, RecordName: 'Stale' });
            expect(results[1]).toMatchObject({ Success: false, Status: EntityRecordNameResult.ErrorStatus });
            expect(cache.InFlightCount).toBe(0);
        });

        it('settles records the fetch answered no outcome for as failed', async () => {
            const info = [ACCOUNT_1, { EntityName: 'Accounts', CompositeKey: keyFor('2') }];

            const results = await cache.GetOrFetchMany(info, false, async inputs => [answered(inputs[0], 'One')]);

            expect(results[0].RecordName).toBe('One');
            expect(results[1]).toMatchObject({ Success: false, Status: EntityRecordNameResult.ErrorStatus });
            expect(cache.Has('Accounts', keyFor('2'))).toBe(false);
        });

        it('does not store batch answers started before an invalidation', async () => {
            const held = new HeldFetch();
            const pending = cache.GetOrFetchMany([ACCOUNT_1], false, async () => [await held.Fetch()]);
            await Promise.resolve();

            cache.InvalidateEntities(['Accounts']);
            held.Settle(answered(ACCOUNT_1, 'Pre-save'));

            expect((await pending)[0].RecordName).toBe('Pre-save');
            expect(cache.Has('Accounts', keyFor('1'))).toBe(false);
        });
    });

    describe('ResolveBatchOutcome / ResolveSingleOutcome', () => {
        it('a failed single lookup with no stale name throws the error', () => {
            expect(() => EntityRecordNameCache.ResolveSingleOutcome(ACCOUNT_1, failed('down'), undefined)).toThrow('down');
        });

        it('a single lookup the server answered as failed throws without a stale name, and returns the stale one with it', () => {
            const lookupFailed: EntityRecordNameFetchOutcome = {
                Kind: 'Answered',
                Result: { ...ACCOUNT_1, Success: false, Status: EntityRecordNameResult.ErrorStatus },
            };
            expect(() => EntityRecordNameCache.ResolveSingleOutcome(ACCOUNT_1, lookupFailed, undefined)).toThrow(/could not be looked up/);
            expect(EntityRecordNameCache.ResolveSingleOutcome(ACCOUNT_1, lookupFailed, 'Stale').RecordName).toBe('Stale');
        });

        it('a batch item the server answered as failed keeps the failure status and does not throw', () => {
            const result = EntityRecordNameCache.ResolveBatchOutcome(ACCOUNT_1, {
                Kind: 'Answered',
                Result: { ...ACCOUNT_1, Success: false, Status: EntityRecordNameResult.ErrorStatus },
            }, undefined);
            expect(EntityRecordNameResult.IsLookupFailure(result)).toBe(true);
        });

        it('an answered batch item returns the server result', () => {
            expect(EntityRecordNameCache.ResolveBatchOutcome(ACCOUNT_1, answered(ACCOUNT_1, 'Acme'), 'Stale').RecordName).toBe('Acme');
        });
    });
});
