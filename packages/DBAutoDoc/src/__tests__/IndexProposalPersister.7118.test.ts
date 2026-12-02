import { describe, it, expect, vi } from 'vitest';
import { CompositeKey, EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { PersistIndexProposalsToMJMetadata } from '../plugins/index-advisor/IndexProposalPersister.js';
import type { IndexProposal } from '../plugins/index-advisor/IndexAdvisorTypes.js';

const ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const FIELD_A = '22222222-2222-2222-2222-222222222221';

function makeProposal(): IndexProposal {
    return {
        SchemaName: 'dbo',
        TableName: 'Order',
        Columns: ['CustomerID'],
        IncludeColumns: [],
        Reason: 'FK lookup',
        Evidence: { Source: 'ForeignKey', Confidence: 100 },
        EstimatedRowCount: 10000,
    };
}

function makeMockProvider(opts: {
    providerDatabase?: string;
    ensureLoadedResult?: boolean;
    fieldSaveResult?: boolean;
} = {}) {
    const orders = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'Orders',
        SchemaName: 'dbo',
        BaseTable: 'Order',
        BaseView: 'vwOrders',
        EntityFields: [
            { ID: FIELD_A, EntityID: ENTITY_ID, Name: 'CustomerID', IsPrimaryKey: false, Sequence: 2 },
        ],
    });
    const idxMeta = new EntityInfo({ ID: 'e-idx', Name: 'MJ: Entity Indices', SchemaName: '__mj', BaseTable: 'EntityIndex' });
    const fldMeta = new EntityInfo({ ID: 'e-fld', Name: 'MJ: Entity Index Fields', SchemaName: '__mj', BaseTable: 'EntityIndexField' });

    const beginTx = vi.fn().mockResolvedValue(undefined);
    const commitTx = vi.fn().mockResolvedValue(undefined);
    const rollbackTx = vi.fn().mockResolvedValue(undefined);

    const provider = {
        Entities: [orders, idxMeta, fldMeta],
        EntityIndexesLoaded: opts.ensureLoadedResult ?? true,
        EntityByName: (name: string) => [orders, idxMeta, fldMeta].find((e) => e.Name === name),
        EnsureEntityIndexesLoaded: vi.fn().mockResolvedValue(opts.ensureLoadedResult ?? true),
        BeginTransaction: beginTx,
        CommitTransaction: commitTx,
        RollbackTransaction: rollbackTx,
        ExecuteSQL: vi.fn().mockResolvedValue([{ DatabaseName: opts.providerDatabase ?? 'MJ_Dev' }]),
        GetEntityObject: vi.fn(async (entityName: string) => {
            const isHeader = entityName === 'MJ: Entity Indices';
            const data: Record<string, unknown> = {};
            return {
                PrimaryKey: CompositeKey.FromID(isHeader ? 'idx-1' : 'fld-1'),
                NewRecord: vi.fn(),
                LoadFromData: vi.fn(async (d: Record<string, unknown>) => Object.assign(data, d)),
                Save: vi.fn().mockResolvedValue(isHeader ? true : (opts.fieldSaveResult ?? true)),
                Delete: vi.fn().mockResolvedValue(true),
                LatestResult: { CompleteMessage: isHeader ? '' : 'Simulated field save failure' },
                data,
            };
        }),
    };

    return { provider: provider as unknown as IMetadataProvider, beginTx, commitTx, rollbackTx };
}

describe('#7118 IndexProposalPersister fixes (Red-first on next)', () => {
    const user = { ID: 'u-1', Email: 'admin@test.com' } as UserInfo;

    it('Item 1 (P2): skips persistence with a clear message when analyzed database does not match MJ provider database', async () => {
        const { provider } = makeMockProvider({ providerDatabase: 'MJ_Prod' });
        const logs: string[] = [];

        const res = await PersistIndexProposalsToMJMetadata([makeProposal()], {
            Provider: provider,
            ContextUser: user,
            AnalyzedDatabase: { Database: 'OtherClientDB' },
            Log: (m) => logs.push(m),
        } as never);

        expect(res.Persisted).toBe(0);
        expect(res.Skipped).toBe(1);
        expect(res.SkippedReason).toMatch(/OtherClientDB.*MJ_Prod|does not match/i);
        expect(logs.some((l) => /does not match/i.test(l))).toBe(true);
    });

    it('Item 4 (L1): aborts persistence when EnsureEntityIndexesLoaded returns false (prevents duplicate proposals)', async () => {
        const { provider } = makeMockProvider({ providerDatabase: 'MJ_Dev', ensureLoadedResult: false });

        const res = await PersistIndexProposalsToMJMetadata([makeProposal()], {
            Provider: provider,
            ContextUser: user,
            AnalyzedDatabase: { Database: 'MJ_Dev' },
        } as never);

        expect(res.Persisted).toBe(0);
        expect(res.Errors.length).toBeGreaterThan(0);
    });

    it('Item 7 (P3): wraps header + field saves in a transaction and rolls back on field save failure', async () => {
        const { provider, beginTx, commitTx, rollbackTx } = makeMockProvider({
            providerDatabase: 'MJ_Dev',
            fieldSaveResult: false,
        });

        const res = await PersistIndexProposalsToMJMetadata([makeProposal()], {
            Provider: provider,
            ContextUser: user,
            AnalyzedDatabase: { Database: 'MJ_Dev' },
        } as never);

        expect(res.Persisted).toBe(0);
        expect(res.Errors.length).toBeGreaterThan(0);
        expect(beginTx).toHaveBeenCalledTimes(1);
        expect(rollbackTx).toHaveBeenCalledTimes(1);
        expect(commitTx).not.toHaveBeenCalled();
    });
});
