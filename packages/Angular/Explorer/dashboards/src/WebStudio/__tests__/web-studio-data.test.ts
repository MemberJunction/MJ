import { describe, expect, it } from 'vitest';
import { CompositeKey, EntityInfo, IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { LoadAllWithKeyset, RowsOf, WEB_STUDIO_KEYSET_PAGE_SIZE } from '../web-studio-data';

describe('LoadAllWithKeyset', () => {
    it('iterates multi-page keyset batches using AfterKey until a short/final page', async () => {
        const total = WEB_STUDIO_KEYSET_PAGE_SIZE * 2 + 17;
        const rows = Array.from({ length: total }, (_v, i) => ({
            ID: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
            Name: `Row ${i + 1}`,
        }));
        const calls: RunViewParams[] = [];
        const entityInfo = {
            Name: 'MJ: Visitors',
            PrimaryKeys: [{ Name: 'ID', IsUnique: true }],
            FirstPrimaryKey: { Name: 'ID' },
        };
        const provider = CreateFakeProvider<{ ID: string; Name: string }>({
            entityByName: (name) => (name === 'MJ: Visitors' ? (entityInfo as EntityInfo) : undefined),
            runViewResults: (params: RunViewParams) => {
                calls.push(params);
                const afterID = params.AfterKey?.KeyValuePairs?.[0]?.Value;
                const startIdx = afterID ? rows.findIndex((r) => r.ID === String(afterID)) + 1 : 0;
                return rows.slice(startIdx, startIdx + (params.MaxRows ?? WEB_STUDIO_KEYSET_PAGE_SIZE));
            },
        });

        const loaded = await LoadAllWithKeyset<{ ID: string; Name: string }>(provider, {
            EntityName: 'MJ: Visitors',
            ResultType: 'simple',
        });

        expect(loaded).toHaveLength(total);
        expect(loaded[0]?.ID).toBe(rows[0].ID);
        expect(loaded[loaded.length - 1]?.ID).toBe(rows[rows.length - 1].ID);
        expect(calls).toHaveLength(3);
        expect(calls[0]?.AfterKey).toBeUndefined();
        expect(calls[1]?.AfterKey).toBeInstanceOf(CompositeKey);
        expect(calls[1]?.AfterKey?.KeyValuePairs?.[0]?.Value).toBe(rows[WEB_STUDIO_KEYSET_PAGE_SIZE - 1].ID);
        expect(calls[2]?.AfterKey?.KeyValuePairs?.[0]?.Value).toBe(rows[WEB_STUDIO_KEYSET_PAGE_SIZE * 2 - 1].ID);
    });

    it('stops in one pass when a fake provider ignores MaxRows and returns all rows', async () => {
        const rows = Array.from({ length: WEB_STUDIO_KEYSET_PAGE_SIZE + 50 }, (_v, i) => ({ ID: `id-${i}` }));
        const provider: IMetadataProvider = CreateFakeProvider({ runViewResults: rows });
        const loaded = await LoadAllWithKeyset<{ ID: string }>(provider, { EntityName: 'MJ: Visitors', ResultType: 'simple' });
        expect(loaded).toHaveLength(rows.length);
    });

    it('throws with the entity name when RunView fails', () => {
        expect(() => RowsOf(undefined, 'MJ: Visitors')).toThrow(/MJ: Visitors/);
        const failed: RunViewResult = {
            Success: false,
            ErrorMessage: 'denied',
            Results: [],
            UserViewRunID: '',
            ExecutionTime: 0,
            RowCount: 0,
            TotalRowCount: 0,
        };
        expect(() => RowsOf(failed, 'MJ: Visitors')).toThrow(/denied/);
    });
});
