import { describe, it, expect } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RecordComparisonCompareServerOperation } from '../operations/RecordComparisonCompareOperation';

describe('RecordComparison.Compare security hardening', () => {
    it('hard-locks ExposureTier to Internal, declares entity:read scope, and extracts EntityName as scope resource', () => {
        const op = new RecordComparisonCompareServerOperation();
        expect(op.ExposureTier).toBe('Internal');
        expect(op.RequiredScope).toBe('entity:read');
        expect(op.GetScopeResourceIds({ EntityName: 'Contacts', Keys: [] })).toEqual(['Contacts']);
        expect(op.GetScopeResourceIds({ EntityName: '   ', Keys: [] })).toEqual([]);
    });

    it('rejects requests exceeding 50 comparison keys', async () => {
        const op = new RecordComparisonCompareServerOperation();
        const keys = Array.from({ length: 51 }, (_, i) => ({
            KeyValuePairs: [{ FieldName: 'ID', Value: `id-${i}` }],
        }));
        const res = await op.ExecuteServer(
            { EntityName: 'Contacts', Keys: keys },
            {
                provider: {} as IMetadataProvider,
                user: { ID: 'u-1' } as UserInfo,
                emitProgress: () => undefined,
            },
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INVALID_INPUT');
        expect(res.ErrorMessage).toContain('50');
    });

    it('rejects malformed non-string EntityName cleanly in GetScopeResourceIds instead of throwing TypeError (M10)', () => {
        const op = new RecordComparisonCompareServerOperation();
        expect(() =>
            op.GetScopeResourceIds({ EntityName: 42 as unknown as string, Keys: [] }),
        ).toThrow('EntityName must be a string');
    });
});
