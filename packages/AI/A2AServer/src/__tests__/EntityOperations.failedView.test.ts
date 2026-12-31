/**
 * A2A queryEntity answers a failed view query with a fixed message; the provider's own message is
 * written to the server log.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';

const PROVIDER_DETAIL = 'provider detail 7f3a';

const { state, logError } = vi.hoisted(() => ({
    state: { mode: 'returned' as 'returned' | 'thrown' },
    logError: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: logError,
        RunView: class {
            async RunView() {
                if (state.mode === 'thrown') throw new Error(PROVIDER_DETAIL);
                return { Success: false, Results: [{ detail: PROVIDER_DETAIL }], RenderedSQL: PROVIDER_DETAIL, RowCount: 0, TotalRowCount: 0, ErrorMessage: PROVIDER_DETAIL };
            }
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return { ...actual, UserCache: { Instance: { get Users() { return [caller]; } } } };
});

vi.mock('../config.js', () => ({ a2aServerSettings: {} }));

import { EntityOperations } from '../EntityOperations';
import { VIEW_QUERY_FAILED_MESSAGE } from '../viewQueryFailure';

const ENTITY_ID = 'B0000000-0000-4000-8000-000000000005';

function itemsEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID, Name: 'Items', ClassName: 'Items', SchemaName: 'dbo', BaseTable: 'Item', BaseView: 'vwItems',
        Fields: [{ ID: 'i-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Items', Type: 'nvarchar', IsPrimaryKey: true }],
    });
}

function provider(): IMetadataProvider {
    const entity = itemsEntity();
    return { Entities: [entity], EntityByID: (id: string) => (id === ENTITY_ID ? entity : undefined) } as Partial<IMetadataProvider> as IMetadataProvider;
}

const caller: UserInfo = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });

describe.each(['returned', 'thrown'] as const)('A2A queryEntity — failed view query (%s by the provider)', (mode) => {
    beforeEach(() => {
        state.mode = mode;
        logError.mockClear();
    });

    it('returns the fixed message and logs the provider message', async () => {
        const out = await new EntityOperations(provider()).queryEntity('Items', {});

        expect(JSON.stringify(out)).not.toContain(PROVIDER_DETAIL);
        expect(JSON.stringify(out)).toContain(VIEW_QUERY_FAILED_MESSAGE);
        expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
    });
});
