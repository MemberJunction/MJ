/**
 * The related-record reader driven through a real `ProviderBase` (PR #7843 adversarial review).
 *
 * `relatedRecordReader.test.ts` uses a plain-object fake provider, which cannot show what
 * `ProviderBase.RunViews()` itself does to a read: it keeps each resolved result for
 * `DedupLingerMs` and hands the SAME `BaseEntity` instances to the next identical call. A
 * `Source: 'database'` collection promises a fresh read whose children the collection may mutate,
 * so a replay breaks `Load(true)` (it would hand back the very instances it was meant to discard).
 *
 * The provider here runs in server mode (`TrustLocalCacheCompletely`) with a case-sensitive child
 * table, so key matching is exactly what the rows say — no folding the database did not do.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { LoadRelatedRecordsBatched } from '../generic/relatedRecordBatchLoader';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import type { IEntityDataProvider, IRunViewProvider, RunViewResult } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';
import type { UserInfo } from '../generic/securityInfo';
import { ALL_ENTITY_DATA, PRODUCT_ENTITY_ID } from './mocks/MockEntityData';

const MOCK_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'T', Email: 't@t', UserRoles: [] } as unknown as UserInfo;

interface ChildRow {
    ID: string;
    Name: string;
    Price: number;
}

/** A server-mode provider over an in-memory, case-sensitive child table. */
class ServerProvider extends ProviderBase {
    public Rows: ChildRow[] = [];
    /** A case-insensitive collation (SQL Server's default) instead of a case-sensitive one. */
    public CaseInsensitive = false;

    constructor(private readonly entities: EntityInfo[]) {
        super();
    }

    public override get Entities(): EntityInfo[] {
        return this.entities;
    }
    public override get CurrentUser(): UserInfo {
        return MOCK_USER;
    }
    protected override get TrustLocalCacheCompletely(): boolean {
        return true;
    }
    protected override get AllowRefresh(): boolean {
        return false;
    }
    public override get InstanceConnectionString(): string {
        return 'reader-test';
    }
    protected override IsServerCacheAllowedForEntity(): boolean {
        return false;
    }

    public async GetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
        return new BaseEntity(this.EntityByName(entityName)!, this as unknown as IEntityDataProvider) as unknown as T;
    }

    protected override async InternalRunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        const keys = [...String(params.ExtraFilter ?? '').matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
        const fold = (v: string) => (this.CaseInsensitive ? v.toLowerCase() : v);
        const wanted = keys.map(fold);
        const rows = this.Rows.filter(r => wanted.includes(fold(r.Name)))
            .sort((a, b) => a.Price - b.Price)
            .map(r => ({ ...r }));
        return {
            Success: true,
            Results: rows as unknown as T[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            UserViewRunID: '',
            ErrorMessage: '',
        };
    }

    protected override async InternalRunViews<T>(params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return Promise.all(params.map(p => this.InternalRunView<T>(p)));
    }
}

/** A parent whose `Lines` are re-sequenced on `Remove`, so a removal mutates the survivors. */
class Parent extends BaseEntity {
    public readonly Lines = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Lines',
        RelatedEntity: 'Products',
        RelatedEntityJoinField: 'Name',
        OrderBy: 'Price ASC',
        OnRemove: 'delete',
        Sequence: { Field: 'Price', From: 1 },
    });
    public override CheckPermissions(): boolean {
        return true;
    }
}

let entities: EntityInfo[];
let productEntity: EntityInfo;

async function makeParent(provider: ServerProvider, id: string): Promise<Parent> {
    const parent = new Parent(productEntity, provider as unknown as IEntityDataProvider);
    await parent.LoadFromData({ ID: id, Name: `parent ${id}`, Price: 0 });
    return parent;
}

beforeAll(() => {
    entities = ALL_ENTITY_DATA.map(d => new EntityInfo(d));
    productEntity = entities.find(e => e.ID === PRODUCT_ENTITY_ID)!;
    Metadata.Provider = { Entities: entities, CurrentUser: MOCK_USER } as unknown as ProviderBase;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('ReadRelatedRecords through a real ProviderBase', () => {
    it('Load(true) discards in-memory changes to the children instead of replaying the same instances', async () => {
        const provider = new ServerProvider(entities);
        provider.Rows = [
            { ID: 'c1', Name: 'p1', Price: 1 },
            { ID: 'c2', Name: 'p1', Price: 2 },
        ];
        const parent = await makeParent(provider, 'p1');

        await parent.Lines.Load();
        parent.Lines.Remove(0); // re-sequences c2 from 2 to 1, in place
        await parent.Lines.Load(true);

        expect(parent.Lines.Items.map(i => i.Get('Price'))).toEqual([1, 2]);
        expect(parent.Dirty).toBe(false);
    });

    it('Load(true) sees a row written since the last read, inside the dedup window', async () => {
        const provider = new ServerProvider(entities);
        provider.Rows = [{ ID: 'c1', Name: 'p1', Price: 1 }];
        const parent = await makeParent(provider, 'p1');

        await parent.Lines.Load();
        provider.Rows.push({ ID: 'c2', Name: 'p1', Price: 2 });
        await parent.Lines.Load(true);

        expect(parent.Lines.Count).toBe(2);
    });

    it('two instances of one parent in a batch get their own child instances', async () => {
        const provider = new ServerProvider(entities);
        provider.Rows = [{ ID: 'c1', Name: 'p1', Price: 1 }];
        const first = await makeParent(provider, 'p1');
        const second = await makeParent(provider, 'p1');

        await LoadRelatedRecordsBatched([first, second], ['Lines'], provider as unknown as IRunViewProvider, MOCK_USER);

        expect(first.Lines.Items.map(i => i.Get('ID'))).toEqual(['c1']);
        expect(second.Lines.Items.map(i => i.Get('ID'))).toEqual(['c1']);
        expect(first.Lines.Items[0]).not.toBe(second.Lines.Items[0]);
    });

    it('keeps non-UUID keys that differ only in case apart', async () => {
        const provider = new ServerProvider(entities);
        provider.Rows = [
            { ID: 'c-upper', Name: '001xx000003DGbY', Price: 1 },
            { ID: 'c-lower', Name: '001xx000003DGby', Price: 2 },
        ];
        const upper = await makeParent(provider, '001xx000003DGbY');
        const lower = await makeParent(provider, '001xx000003DGby');

        await LoadRelatedRecordsBatched([upper, lower], ['Lines'], provider as unknown as IRunViewProvider, MOCK_USER);

        expect(upper.Lines.Items.map(i => i.Get('ID'))).toEqual(['c-upper']);
        expect(lower.Lines.Items.map(i => i.Get('ID'))).toEqual(['c-lower']);
    });

    it('still matches a UUID key whose case changed on the way back', async () => {
        const provider = new ServerProvider(entities);
        const parentId = 'a1b2c3d4-0000-4000-8000-00000000abcd';
        // The child's foreign key comes back upper-cased, as SQL Server returns UUIDs.
        provider.CaseInsensitive = true;
        provider.Rows = [{ ID: 'c1', Name: parentId.toUpperCase(), Price: 1 }];
        const parent = await makeParent(provider, parentId);

        await LoadRelatedRecordsBatched([parent], ['Lines'], provider as unknown as IRunViewProvider, MOCK_USER);

        expect(parent.Lines.Items.map(i => i.Get('ID'))).toEqual(['c1']);
    });

    describe('a case-insensitive database with non-UUID keys (PR #7843 review)', () => {
        /** One parent `ACME-01`, and children whose foreign key differs from it only in case. */
        async function seedAcme(provider: ServerProvider): Promise<Parent> {
            provider.CaseInsensitive = true;
            provider.Rows = [
                { ID: 'c1', Name: 'ACME-01', Price: 1 },
                { ID: 'c2', Name: 'Acme-01', Price: 2 },
                { ID: 'c3', Name: 'acme-01', Price: 3 },
            ];
            return makeParent(provider, 'ACME-01');
        }

        it('Load(true) keeps every child the database returned', async () => {
            const provider = new ServerProvider(entities);
            const parent = await seedAcme(provider);

            await parent.Lines.Load(true);

            expect(parent.Lines.Items.map(i => i.Get('ID'))).toEqual(['c1', 'c2', 'c3']);
        });

        it('LoadRelatedRecords() keeps every child the database returned', async () => {
            const provider = new ServerProvider(entities);
            const parent = await seedAcme(provider);

            await parent.LoadRelatedRecords();

            expect(parent.Lines.Count).toBe(3);
        });

        it('the batch loader keeps every child the database returned', async () => {
            const provider = new ServerProvider(entities);
            const parent = await seedAcme(provider);

            await LoadRelatedRecordsBatched([parent], ['Lines'], provider as unknown as IRunViewProvider, MOCK_USER);

            expect(parent.Lines.Count).toBe(3);
        });

        it('throws rather than guess when a child fits two parents only by ignoring case', async () => {
            const provider = new ServerProvider(entities);
            provider.CaseInsensitive = true;
            provider.Rows = [{ ID: 'c1', Name: '001XX000003DGBY', Price: 1 }];
            const upper = await makeParent(provider, '001xx000003DGbY');
            const lower = await makeParent(provider, '001xx000003DGby');

            await expect(
                LoadRelatedRecordsBatched([upper, lower], ['Lines'], provider as unknown as IRunViewProvider, MOCK_USER),
            ).rejects.toThrow(/Lines[\s\S]*001XX000003DGBY/);
            expect(upper.Lines.IsLoaded).toBe(false);
            expect(lower.Lines.IsLoaded).toBe(false);
        });
    });
});
