import { describe, expect, it, vi } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import type { IRunViewProvider, RunViewResult } from '../generic/interfaces';
import type { RunViewParams } from '../views/runView';

const entityId = '685c6432-94ab-46cb-97b8-567ba5ad4f04';
function metadata(parentField: string) {
    return new EntityInfo({
        ID: entityId, Name: 'Test Categories', BaseTable: 'TestCategory', BaseView: 'vwTestCategories', Status: 'Active',
        Fields: [
            { ID: 'id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
            { ID: 'parent', Name: parentField, Type: 'uniqueidentifier', RelatedEntityID: entityId,
                RelatedEntity: 'Test Categories', AllowsNull: true, Status: 'Active' }
        ]
    });
}

function key(index: number) {
    return 'adefecca-cdcd-4bac-aace-' + String(index).padStart(12, '0');
}

async function hierarchy(parents: number[], hidden?: number, failAt?: number, field = 'ParentID') {
    const info = metadata(field);
    const actor = new UserInfo();
    const reads: string[] = [];
    const provider: IRunViewProvider = {
        Config: vi.fn(), RunViews: vi.fn(), RunView: vi.fn(), FullTextSearch: vi.fn(), SearchEntity: vi.fn(), SearchEntities: vi.fn()
    };
    class Category extends BaseEntity {
        public override get RunViewProviderToUse() { return provider; }
    }
    const nodes = await Promise.all(parents.map(async (parent, index) => {
        const record = new Category(info);
        await record.LoadFromData({ ID: key(index), [field]: parent < 0 ? null : key(parent).toUpperCase() });
        record.ContextCurrentUser = actor;
        return record;
    }));
    const read = async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult<Category>> => {
        expect(user).toBe(actor);
        expect(params.EntityName).toBe(info.Name);
        const predicate = params.ExtraFilter;
        const filter = typeof predicate === 'string' ? predicate : predicate?.default ?? '';
        reads.push(filter);
        expect(reads.length).toBeLessThanOrEqual(nodes.length);
        const legacy = filter.includes('Root' + field);
        const quoted = filter.replace(/["\[\]]/g, '');
        expect(quoted).toMatch(new RegExp('^(?:Root)?' + field + '\\s*(?:=|IN\\s*\\()', 'i'));
        const keys = filter.match(/[a-f\d-]{36}/ig) ?? [];
        expect(keys.length).toBeGreaterThan(0);
        const failed = failAt !== undefined && keys.some(id => UUIDsEqual(id, key(failAt)));
        const results = failed ? [] : nodes.filter((_, index) => {
            if (index === hidden || parents[index] < 0) return false;
            let lookup = parents[index];
            if (legacy) {
                // Computed RootParentID stores the topmost ancestor, even on intermediate records.
                const seen = new Set<number>();
                while (parents[lookup] >= 0) {
                    if (seen.has(lookup)) return false;
                    seen.add(lookup);
                    lookup = parents[lookup];
                }
            }
            return keys.some(id => UUIDsEqual(id, key(lookup)));
        });
        return { Success: !failed, Results: results, RowCount: results.length,
            ExecutionTime: 0, ErrorMessage: failed ? 'Descendant query failed' : '' };
    };
    vi.spyOn(provider, 'RunView').mockImplementation(read);
    const unsaved = new Category(info);
    unsaved.ContextCurrentUser = actor;
    return { nodes, reads, unsaved };
}

describe('BaseEntity.GetDescendants', () => {
    it('traverses visible children of an intermediate record without its parent, siblings or itself', async () => {
        const { nodes } = await hierarchy([-1, 0, 0, 1, 2]);
        const result = await nodes[1].GetDescendants();
        expect(result.map(row => nodes.indexOf(row)), 'Intermediate hierarchy must contain its visible child').toEqual([3]);
    });

    it('keeps the visible child level ahead of both grandchildren and the deeper branch below a middle record', async () => {
        // Deliberately interleave depths and a cousin in provider order.
        const { nodes } = await hierarchy([-1, 0, 1, 2, 1, 0, 5, 4, 3]);
        const result = await nodes[1].GetDescendants();
        expect(result.map(row => nodes.indexOf(row))).toEqual([2, 4, 3, 7, 8]);
    });

    it('returns no descendants for a persisted leaf even when a sibling has children', async () => {
        const { nodes } = await hierarchy([-1, 0, 0, 1]);
        expect(await nodes[2].GetDescendants()).toEqual([]);
    });

    it('returns no descendants when the starting record has no primary key', async () => {
        const { unsaved } = await hierarchy([-1, 0]);
        expect(await unsaved.GetDescendants()).toEqual([]);
    });

    it('batches siblings into a single indexed parent lookup per depth', async () => {
        const { nodes, reads } = await hierarchy([-1, 0, 0, 1, 2]);
        const result = await nodes[0].GetDescendants();
        expect(reads.join(' '), 'Descendants must use indexed direct parent lookups').not.toMatch(/RootParentID|ParentID(?:Depth|Path)/i);
        expect(reads).toHaveLength(3);
        expect(result).toHaveLength(4);
    });

    it('uses the selected recursive field rather than assuming ParentID', async () => {
        const { nodes } = await hierarchy([-1, 0, 1], undefined, undefined, 'ManagerID');
        expect(await nodes[1].GetDescendants({ parentFieldName: 'managerid' })).toEqual([nodes[2]]);
    });

    it('returns root descendants by depth, including mixed-case parent references', async () => {
        const { nodes } = await hierarchy([-1, 0, 0, 1]);
        const result = await nodes[0].GetDescendants();
        expect(result.map(row => nodes.indexOf(row))).toEqual([1, 2, 3]);
    });

    it('honors relative depth with numeric and object arguments', async () => {
        const { nodes } = await hierarchy([-1, 0, 1, 2, 3]);
        expect(await nodes[1].GetDescendants(0)).toEqual([]);
        expect(await nodes[1].GetDescendants(1)).toEqual([nodes[2]]);
        expect(await nodes[1].GetDescendants({ maxDepth: 2, parentFieldName: 'parentid' })).toEqual([nodes[2], nodes[3]]);
    });

    it('does not traverse through an inaccessible record', async () => {
        const { nodes } = await hierarchy([-1, 0, 1, 2, 1], 2);
        expect(await nodes[1].GetDescendants()).toEqual([nodes[4]]);
    });

    it('terminates on a cycle without returning the starting record', async () => {
        const { nodes } = await hierarchy([2, 0, 1]);
        expect(await nodes[0].GetDescendants()).toEqual([nodes[1], nodes[2]]);
    });

    it('reports a failed later query instead of returning incomplete results', async () => {
        const { nodes } = await hierarchy([-1, 0, 1], undefined, 1);
        await expect(nodes[0].GetDescendants()).rejects.toThrow(/Descendant query failed/);
    });
});
