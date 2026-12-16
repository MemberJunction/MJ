/**
 * Reading a parent's related records from the database — every path, one reader (MJ#7823).
 *
 * THE BUG THIS EXISTS FOR. Three paths fill a `RelatedRecordCollection` from the database:
 * `RelatedRecordCollection.Load()`, `BaseEntity.LoadRelatedRecords()` and the `RunView`
 * `IncludeRelatedRecords` batch loader. None of them passed `IgnoreMaxRows`, so the provider capped
 * each read at the child entity's `UserViewMaxRows` (1000 by default). A parent with more children
 * than the cap got a truncated collection with no error — and the batch loader applied the cap to
 * the children of ALL parents together, so one parent could come back with almost none of its own.
 *
 * A truncated collection is the same silent failure `Load()`'s doc already forbids for an empty
 * one, only partial: a "replace the children" rebuild queues deletes for only the rows it loaded,
 * and the save then trips the child table's unique key on the rows it never saw.
 *
 * The fake provider below therefore models the one provider behaviour that matters here
 * (GenericDatabaseProvider `executeRunViewCore`): with neither `IgnoreMaxRows` nor `MaxRows`, a read
 * is capped at the entity's row limit. Every assertion goes through a public loading interface, so
 * the tests survive any change in how the reader issues its queries.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { LoadRelatedRecordsBatched } from '../generic/relatedRecordBatchLoader';
import { ReadRelatedRecords } from '../generic/relatedRecordReader';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import type { IEntityDataProvider, IRunViewProvider, RunViewResult } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';
import type { UserInfo } from '../generic/securityInfo';
import { ALL_ENTITY_DATA, PRODUCT_ENTITY_ID } from './mocks/MockEntityData';

const MOCK_USER = { ID: 'u-1', Name: 'T', Email: 't@t', UserRoles: [] };

/** The fake entity row limit — stands in for `UserViewMaxRows`, kept small so tests stay small. */
const ROW_CAP = 3;

/** One persisted child row. `Name` is the stand-in foreign key, `Price` the ordinal. */
interface ChildRow {
    ID: string;
    Name: string;
    Price: number;
}

let productEntityInfo: EntityInfo;
/** The fake child table. */
let table: ChildRow[] = [];
/** Every view the provider ran, flattened across RunView and RunViews. */
let viewsRun: RunViewParams[] = [];
/** When set, every read fails with this message. */
let failReadsWith: string | null = null;
/** When set, only reads with this `OrderBy` fail — the others succeed. */
let failOrderBy: string | null = null;
/** The acting user each `RunViews` call received. */
let usersSeen: unknown[] = [];

/** A parent declaring one database-backed collection keyed off `Name`, ordered by `Price`. */
class Parent extends BaseEntity {
    public readonly Lines = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Lines',
        RelatedEntity: 'Products',
        RelatedEntityJoinField: 'Name',
        OrderBy: 'Price ASC',
        OnRemove: 'delete',
    });
    public override CheckPermissions(): boolean {
        return true;
    }
}

/** A parent declaring two collections, to prove several collections load together. */
class ParentWithTwo extends Parent {
    public readonly Charges = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Charges',
        RelatedEntity: 'Products',
        RelatedEntityJoinField: 'Name',
        OrderBy: 'Price DESC',
    });
}

/** Pulls the quoted key values out of `Name = 'x'` / `Name IN ('x','y')`, undoing quote doubling. */
function keysInFilter(filter: string | undefined): string[] {
    return [...(filter ?? '').matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'").toLowerCase());
}

function makeProvider() {
    const provider = {
        CurrentUser: MOCK_USER,
        async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
            return runOne<T>(params);
        },
        async RunViews<T>(params: RunViewParams[], contextUser?: unknown): Promise<RunViewResult<T>[]> {
            usersSeen.push(contextUser);
            return params.map(p => runOne<T>(p));
        },
        SetCachedRecordName(): void { /* no-op */ },
        GetCachedRecordName(): string | undefined { return undefined; },
    };

    /** Filters, orders and — like the real provider — caps unless told not to. */
    function runOne<T>(params: RunViewParams): RunViewResult<T> {
        viewsRun.push(params);
        if (failReadsWith || (failOrderBy && params.OrderBy === failOrderBy)) {
            return { Success: false, ErrorMessage: failReadsWith ?? 'this read failed', Results: [], TotalRowCount: 0 } as unknown as RunViewResult<T>;
        }
        const keys = keysInFilter(params.ExtraFilter);
        const matching = table.filter(r => keys.includes(r.Name.toLowerCase())).sort((a, b) => a.Price - b.Price);
        const limit = params.IgnoreMaxRows ? Infinity : params.MaxRows && params.MaxRows > 0 ? params.MaxRows : ROW_CAP;
        const rows = matching.slice(0, limit).map(r => {
            const child = new BaseEntity(productEntityInfo, provider as unknown as IEntityDataProvider);
            child.LoadFromData({ ...r });
            return child;
        });
        return { Success: true, Results: rows as unknown as T[], TotalRowCount: matching.length } as unknown as RunViewResult<T>;
    }
    return provider;
}

/** A saved parent (loaded from data, so `IsSaved` is true) whose key is `id`. */
function makeSavedParent(provider: ReturnType<typeof makeProvider>, id: string, cls: typeof Parent = Parent): Parent {
    const parent = new cls(productEntityInfo, provider as unknown as IEntityDataProvider);
    parent.LoadFromData({ ID: id, Name: `parent ${id}`, Price: 0 });
    return parent;
}

/** Puts `count` children of `parentId` into the fake table. */
function seedChildren(parentId: string, count: number): void {
    for (let i = 1; i <= count; i++) {
        table.push({ ID: `${parentId}-c${i}`, Name: parentId, Price: i });
    }
}

function ordinals(parent: Parent, collection: 'Lines' | 'Charges' = 'Lines'): unknown[] {
    const target = collection === 'Lines' ? parent.Lines : (parent as ParentWithTwo).Charges;
    return target.Items.map(c => c.Get('Price'));
}

beforeAll(() => {
    const entities = ALL_ENTITY_DATA.map(d => new EntityInfo(d));
    productEntityInfo = entities.find(e => e.ID === PRODUCT_ENTITY_ID)!;
    Metadata.Provider = { Entities: entities, CurrentUser: MOCK_USER } as unknown as ProviderBase;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

beforeEach(() => {
    table = [];
    viewsRun = [];
    failReadsWith = null;
    failOrderBy = null;
    usersSeen = [];
});

describe('a parent with more children than the entity row cap (MJ#7823)', () => {
    it('Load() returns every child, in order', async () => {
        const provider = makeProvider();
        seedChildren('p1', ROW_CAP + 2);
        const parent = makeSavedParent(provider, 'p1');

        await parent.Lines.Load(true);

        expect(parent.Lines.Count).toBe(ROW_CAP + 2);
        expect(ordinals(parent)).toEqual([1, 2, 3, 4, 5]);
    });

    it('LoadRelatedRecords() returns every child', async () => {
        const provider = makeProvider();
        seedChildren('p1', ROW_CAP + 2);
        const parent = makeSavedParent(provider, 'p1');

        await parent.LoadRelatedRecords();

        expect(parent.Lines.Count).toBe(ROW_CAP + 2);
    });

    it('the IncludeRelatedRecords batch gives each parent all of its own children when together they exceed the cap', async () => {
        const provider = makeProvider();
        const ids = ['p1', 'p2', 'p3'];
        ids.forEach(id => seedChildren(id, ROW_CAP)); // 9 rows across 3 parents, cap 3
        const parents = ids.map(id => makeSavedParent(provider, id));

        await LoadRelatedRecordsBatched(parents, ['Lines'], provider as unknown as IRunViewProvider);

        expect(parents.map(p => p.Lines.Count)).toEqual([ROW_CAP, ROW_CAP, ROW_CAP]);
    });

    it('replace-children queues a delete for EVERY persisted child, so re-adding the same keys cannot collide', async () => {
        const provider = makeProvider();
        seedChildren('p1', ROW_CAP + 2);
        const parent = makeSavedParent(provider, 'p1');

        await parent.Lines.Load(true);
        parent.Lines.Clear();

        expect(parent.Lines.Removed.map(c => c.Get('ID')).sort()).toEqual(table.map(r => r.ID).sort());
    });
});

describe('loading through one reader', () => {
    it('LoadRelatedRecords() throws when the read fails, rather than leaving the collection silently unloaded', async () => {
        const provider = makeProvider();
        const parent = makeSavedParent(provider, 'p1');
        failReadsWith = 'database is down';

        await expect(parent.LoadRelatedRecords()).rejects.toThrow(/Lines[\s\S]*database is down/);
        expect(parent.Lines.IsLoaded).toBe(false);
    });

    it('LoadRelatedRecords() loads several collections in one round trip, each with its own ordering', async () => {
        const provider = makeProvider();
        seedChildren('p1', 2);
        const parent = makeSavedParent(provider, 'p1', ParentWithTwo);

        await parent.LoadRelatedRecords();

        expect(ordinals(parent, 'Lines')).toEqual([1, 2]);
        expect(parent.Lines.IsLoaded && (parent as ParentWithTwo).Charges.IsLoaded).toBe(true);
        expect(viewsRun.map(v => v.OrderBy)).toEqual(['Price ASC', 'Price DESC']);
    });

    it('Load() marks a parent with no children loaded and empty', async () => {
        const provider = makeProvider();
        const parent = makeSavedParent(provider, 'p1');

        await parent.Lines.Load();

        expect(parent.Lines.IsLoaded).toBe(true);
        expect(parent.Lines.Count).toBe(0);
    });

    it("Load() matches a parent key holding a quote (o'brien)", async () => {
        const provider = makeProvider();
        seedChildren("o'brien", 2);
        const parent = makeSavedParent(provider, "o'brien");

        await parent.Lines.Load();

        expect(parent.Lines.Count).toBe(2);
    });

    it('Load() throws when the read fails, naming the collection', async () => {
        const provider = makeProvider();
        const parent = makeSavedParent(provider, 'p1');
        failReadsWith = 'database is down';

        await expect(parent.Lines.Load()).rejects.toThrow(/Lines[\s\S]*database is down/);
        expect(parent.Lines.IsLoaded).toBe(false);
    });

    it('Load() on an unsaved parent issues no query', async () => {
        const provider = makeProvider();
        const parent = new Parent(productEntityInfo, provider as unknown as IEntityDataProvider);
        parent.NewRecord();

        await parent.Lines.Load();

        expect(viewsRun).toHaveLength(0);
    });

    it('a failed batch names a few parent keys and counts the rest, never every key', async () => {
        const provider = makeProvider();
        const parents = Array.from({ length: 12 }, (_, i) => makeSavedParent(provider, `key-${i + 1}`));
        failReadsWith = 'database is down';

        const error = await LoadRelatedRecordsBatched(parents, ['Lines'], provider as unknown as IRunViewProvider, undefined).then(
            () => null,
            (e: Error) => e,
        );

        expect(error?.message).toMatch(/key-1, key-2, key-3, key-4, key-5 \(\+7 more\)/);
        expect(error?.message).not.toContain('key-12');
        expect(error?.message).toContain('database is down');
    });

    it('refuses with a clear error when there is no provider to read with', async () => {
        const provider = makeProvider();
        const parent = makeSavedParent(provider, 'p1');

        await expect(ReadRelatedRecords([parent.Lines], undefined as unknown as IRunViewProvider)).rejects.toThrow(
            /Lines[\s\S]*no provider/,
        );
    });

    it('passes the acting user to the read, so row- and field-level security apply', async () => {
        const provider = makeProvider();
        const parent = makeSavedParent(provider, 'p1');
        const actingUser = { ID: 'acting-user', Name: 'Acting' } as unknown as UserInfo;

        await ReadRelatedRecords([parent.Lines], provider as unknown as IRunViewProvider, actingUser);

        expect(usersSeen).toEqual([actingUser]);
    });

    it('changes no collection when only some of the reads fail', async () => {
        const provider = makeProvider();
        seedChildren('p1', 2);
        const parent = makeSavedParent(provider, 'p1', ParentWithTwo) as ParentWithTwo;
        failOrderBy = 'Price DESC'; // Charges fails, Lines succeeds

        await expect(parent.LoadRelatedRecords()).rejects.toThrow(/Charges/);

        expect(parent.Lines.IsLoaded).toBe(false);
        expect(parent.Charges.IsLoaded).toBe(false);
    });
});
