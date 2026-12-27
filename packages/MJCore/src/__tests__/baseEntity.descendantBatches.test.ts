import { describe, expect, it, vi } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import type { IRunViewProvider, RunViewResult } from '../generic/interfaces';

function fixture(type = 'int') {
    const id = '685c6432-94ab-46cb-97b8-567ba5ad4f04';
    const info = new EntityInfo({
        ID: id, Name: 'Test Categories', BaseTable: 'TestCategory', BaseView: 'vwTestCategories', Status: 'Active',
        Fields: [
            { ID: 'key', Name: 'CategoryKey', Type: type, IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
            { ID: 'parent', Name: 'ParentID', Type: type, RelatedEntityID: id, RelatedEntity: 'Test Categories',
                AllowsNull: true, Status: 'Active' }
        ]
    });
    const actor = new UserInfo();
    const provider: IRunViewProvider = {
        Config: vi.fn(), RunViews: vi.fn(), RunView: vi.fn(), FullTextSearch: vi.fn(), SearchEntity: vi.fn(), SearchEntities: vi.fn()
    };
    class Category extends BaseEntity {
        public override get RunViewProviderToUse() { return provider; }
        public static get BatchSize() { return BaseEntity.ISABatchChunkSize; }
    }
    async function node(key: number | string, parent: number | string | null) {
        const record = new Category(info);
        await record.LoadFromData({ CategoryKey: key, ParentID: parent });
        record.ContextCurrentUser = actor;
        return record;
    }
    return { node, actor, provider, width: Category.BatchSize + 1 };
}

function result(rows: BaseEntity[]): RunViewResult<BaseEntity> {
    return { Success: true, Results: rows, RowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
}

async function wideTree() {
    const { node, provider, actor, width } = fixture();
    const root = await node(0, null);
    const keys = Array.from({ length: width }, (_, index) => index + 1);
    const children = await Promise.all(keys.map(key => node(key, 0)));
    const first = await node(width + 1, 1);
    const last = await node(width + 2, width);
    vi.mocked(provider.RunView).mockResolvedValue(result(children));
    return { root, keys, children, first, last, provider, actor };
}

describe('BaseEntity.GetDescendants batched reads', () => {
    it('starts at zero and queries every visible parent across both chunks with the same user', async () => {
        const { root, keys, children, first, last, provider, actor } = await wideTree();
        vi.mocked(provider.RunViews).mockResolvedValue([result([first]), result([last])]);
        const rows = await root.GetDescendants(2);
        expect(rows).toEqual([...children, first, last]);
        expect(provider.RunView).toHaveBeenCalledWith(expect.objectContaining({ ExtraFilter: 'ParentID IN (0)' }), actor);
        expect(provider.RunViews).toHaveBeenCalledOnce();
        const [queries, user] = vi.mocked(provider.RunViews).mock.calls[0];
        expect(user).toBe(actor);
        expect(queries).toHaveLength(2);
        for (const query of queries) {
            expect(query).toMatchObject({ EntityName: 'Test Categories', ResultType: 'entity_object', IgnoreMaxRows: true });
            expect(query.ExtraFilter).toMatch(/^ParentID IN \(/);
        }
        expect(queries.flatMap(q => String(q.ExtraFilter).match(/\d+/g)?.map(Number) ?? [])).toEqual(keys);
    });

    it.each([
        ['missing', /missing/i],
        ['truncated', /incomplete/i],
        ['lower bound', /incomplete/i],
        ['failed', /batch failed/i]
    ] as const)('rejects a %s second chunk instead of returning a partial tree', async (condition, error) => {
        const { root, first, provider } = await wideTree();
        const batches = [result([first])];
        if (condition === 'truncated') batches.push({ ...result([]), TotalRowCount: 1 });
        if (condition === 'lower bound') batches.push({ ...result([]), TotalRowCountIsLowerBound: true });
        if (condition === 'failed') batches.push({ ...result([]), Success: false, ErrorMessage: 'batch failed' });
        vi.mocked(provider.RunViews).mockResolvedValue(batches);
        await expect(root.GetDescendants(2)).rejects.toThrow(error);
    });

    it('escapes quotes in text keys at every level', async () => {
        const { node, provider, actor } = fixture('nvarchar');
        const root = await node("a'b", null);
        const child = await node("c'd", "a'b");
        vi.mocked(provider.RunView).mockResolvedValueOnce(result([child])).mockResolvedValueOnce(result([]));
        expect(await root.GetDescendants()).toEqual([child]);
        expect(provider.RunView).toHaveBeenNthCalledWith(1, expect.objectContaining({ ExtraFilter: "ParentID IN ('a''b')" }), actor);
        expect(provider.RunView).toHaveBeenNthCalledWith(2, expect.objectContaining({ ExtraFilter: "ParentID IN ('c''d')" }), actor);
    });
});
