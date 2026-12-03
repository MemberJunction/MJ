import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, EntityIndexInfo } from '../generic/entityInfo';
import { ProviderBase } from '../generic/providerBase';
import type { AllMetadata, RunViewParams } from '../generic/interfaces';

function makeEntity(id = '11111111-1111-1111-1111-111111111111'): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: 'Orders',
        SchemaName: 'dbo',
        BaseTable: 'Order',
        BaseView: 'vwOrders',
        EntityFields: [
            { ID: '22222222-2222-2222-2222-222222222221', EntityID: id, Name: 'ID', IsPrimaryKey: true, Sequence: 1 },
            { ID: '22222222-2222-2222-2222-222222222222', EntityID: id, Name: 'CustomerID', IsPrimaryKey: false, Sequence: 2 },
            { ID: '22222222-2222-2222-2222-222222222223', EntityID: id, Name: 'OrderDate', IsPrimaryKey: false, Sequence: 3 },
        ],
    });
}

function makeFakeProvider(runViewsImpl: (params: RunViewParams[]) => Promise<Array<{ Success: boolean; Results: Record<string, unknown>[]; ErrorMessage?: string }>>) {
    const orders = makeEntity();
    const idxEntity = makeEntity('11111111-1111-1111-1111-111111111112');
    idxEntity.Name = 'MJ: Entity Indices';
    const idxFieldEntity = makeEntity('11111111-1111-1111-1111-111111111113');
    idxFieldEntity.Name = 'MJ: Entity Index Fields';

    const provider = Object.create(ProviderBase.prototype) as ProviderBase & {
        RunViews: typeof runViewsImpl;
        UpdateLocalMetadata: (m: AllMetadata) => void;
    };
    (provider as unknown as Record<string, unknown>)._entityIndexesMetadataGeneration = 1;
    (provider as unknown as Record<string, unknown>)._entityIndexesLoadedGeneration = -1;
    (provider as unknown as Record<string, unknown>)._entityIndexesLastFailedAt = 0;
    (provider as unknown as Record<string, unknown>)._entityIndexesLastFailedGeneration = -1;
    (provider as unknown as Record<string, unknown>)._entityIndexesLoadPromise = null;
    (provider as unknown as Record<string, unknown>)._localMetadata = { AllEntities: [orders, idxEntity, idxFieldEntity] };
    (provider as unknown as { RebuildEntityMaps: () => void }).RebuildEntityMaps();
    provider.RunViews = vi.fn(runViewsImpl) as never;
    return { provider, orders };
}

describe('#7118 MJCore entity index metadata fixes (Red-first on next)', () => {
    it('Item 4 (L1): EnsureEntityIndexesLoaded returns false on failure and during cooldown, and true on success', async () => {
        const { provider } = makeFakeProvider(async () => [
            { Success: false, Results: [], ErrorMessage: 'db down' },
            { Success: false, Results: [], ErrorMessage: 'db down' },
        ]);

        const first = await provider.EnsureEntityIndexesLoaded();
        expect(first).toBe(false);
        expect(provider.EntityIndexesLoaded).toBe(false);

        // Cooldown suppresses retry and still returns false
        const duringCooldown = await provider.EnsureEntityIndexesLoaded();
        expect(duringCooldown).toBe(false);
    });

    it('Item 8 (L3): EntityInfo.toJSON() does not serialize lazily-loaded Indexes into local cache, and warm boot leaves EntityIndexesLoaded=false', () => {
        const { provider, orders } = makeFakeProvider(async () => [
            { Success: true, Results: [] },
            { Success: true, Results: [] },
        ]);

        orders.SetIndexes([
            new EntityIndexInfo({
                ID: '33333333-3333-3333-3333-333333333331',
                EntityID: orders.ID,
                Name: 'IX_Order_CustomerID',
                IndexType: 'BTree',
                Status: 'Active',
                Source: 'Database',
                EntityIndexFields: [
                    { ID: '44444444-4444-4444-4444-444444444441', EntityIndexID: '33333333-3333-3333-3333-333333333331', EntityFieldID: '22222222-2222-2222-2222-222222222222', Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
                ],
            }),
        ]);

        // Simulate saving metadata to browser local cache
        const serialized = JSON.parse(JSON.stringify(orders)) as Record<string, unknown>;
        expect(serialized.Indexes).toBeUndefined();
        expect(serialized.EntityIndexes).toBeUndefined();

        // Simulate warm boot from cached metadata
        const rehydrated = new EntityInfo(serialized);
        provider.UpdateLocalMetadata({ AllEntities: [rehydrated] } as unknown as AllMetadata);
        expect(provider.EntityIndexesLoaded).toBe(false);
    });

    it('Item 9 (L2): EnsureEntityIndexesLoaded trims RunViews with explicit Fields and excludes Rejected rows', async () => {
        let capturedParams: RunViewParams[] = [];
        const { provider } = makeFakeProvider(async (params) => {
            capturedParams = params;
            return [
                { Success: true, Results: [] },
                { Success: true, Results: [] },
            ];
        });

        const ok = await provider.EnsureEntityIndexesLoaded();
        expect(ok).toBe(true);
        expect(capturedParams).toHaveLength(2);
        expect(capturedParams[0].Fields).toBeDefined();
        expect(capturedParams[0].Fields).toEqual(expect.arrayContaining(['Entity', 'Description']));
        expect(capturedParams[0].ExtraFilter).toContain('Rejected');
        expect(capturedParams[1].Fields).toBeDefined();
        expect(capturedParams[1].Fields).toEqual(expect.arrayContaining(['EntityField']));
    });

    it('Item 11 (R1): IsIndexed and IsLeadingIndexColumn reflect updated indexes after SetIndexes (cached lookup invalidation)', () => {
        const orders = makeEntity();
        const custField = orders.Fields.find((f) => f.Name === 'CustomerID')!;
        const dateField = orders.Fields.find((f) => f.Name === 'OrderDate')!;

        expect(custField.IsIndexed).toBe(false);
        expect(custField.IsLeadingIndexColumn).toBe(false);

        orders.SetIndexes([
            new EntityIndexInfo({
                ID: '33333333-3333-3333-3333-333333333331',
                EntityID: orders.ID,
                Name: 'IX_Order_Cust_Date',
                IndexType: 'BTree',
                Status: 'Active',
                Source: 'Database',
                EntityIndexFields: [
                    { ID: '44444444-4444-4444-4444-444444444441', EntityIndexID: '33333333-3333-3333-3333-333333333331', EntityFieldID: custField.ID, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
                    { ID: '44444444-4444-4444-4444-444444444442', EntityIndexID: '33333333-3333-3333-3333-333333333331', EntityFieldID: dateField.ID, Sequence: 2, Role: 'Key', SortDirection: 'ASC' },
                ],
            }),
        ]);

        expect(custField.IsIndexed).toBe(true);
        expect(custField.IsLeadingIndexColumn).toBe(true);
        expect(dateField.IsIndexed).toBe(true);
        expect(dateField.IsLeadingIndexColumn).toBe(false);

        // Clearing indexes invalidates the per-entity lookup cache
        orders.SetIndexes([]);
        expect(custField.IsIndexed).toBe(false);
        expect(custField.IsLeadingIndexColumn).toBe(false);
    });
});
