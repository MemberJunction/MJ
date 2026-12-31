import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { ExcelAddinEvaluateCustomFunctionServerOperation } from '../operations';

describe('ExcelAddin.EvaluateCustomFunction scope enforcement', () => {
    it('hard-locks ExposureTier to Internal', () => {
        const op = new ExcelAddinEvaluateCustomFunctionServerOperation();
        expect(op.ExposureTier).toBe('Internal');
    });

    it('strictly requires query:run (never view:run) when Kind === Query', async () => {
        const op = new ExcelAddinEvaluateCustomFunctionServerOperation();
        const fakeEngine = {
            Config: vi.fn().mockResolvedValue(undefined),
            FindQueryByID: vi.fn().mockReturnValue(undefined),
            FindQueryByName: vi.fn().mockReturnValue({ ID: 'query-uuid-1', Name: 'Revenue By Quarter' }),
        };
        const spy = vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue(fakeEngine as unknown as QueryEngine);

        try {
            const scopes = await op.GetRequiredScopes(
                { Kind: 'Query', Target: 'Revenue By Quarter' },
                { provider: {} as IMetadataProvider, user: { ID: 'u-1' } as UserInfo },
            );
            expect(scopes).toEqual([{ Scope: 'query:run', ResourceIds: ['query-uuid-1'] }]);
        } finally {
            spy.mockRestore();
        }
    });

    it('requires view:run scoped to the target entity name when Kind === View', async () => {
        const op = new ExcelAddinEvaluateCustomFunctionServerOperation();
        const provider = {
            Entities: [{ ID: 'ent-1', Name: 'Contacts' } as unknown as EntityInfo],
        } as unknown as IMetadataProvider;

        const scopes = await op.GetRequiredScopes(
            { Kind: 'View', Target: 'Contacts' },
            { provider, user: { ID: 'u-1' } as UserInfo },
        );
        expect(scopes).toEqual([{ Scope: 'view:run', ResourceIds: ['Contacts'] }]);
    });
});
