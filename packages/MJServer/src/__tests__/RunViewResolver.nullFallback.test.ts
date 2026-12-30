import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RunViewResolver } from '../generic/RunViewResolver.js';
import { VIEW_QUERY_FAILED_MESSAGE } from '../generic/viewQueryFailure.js';
import type { AppContext } from '../types.js';

describe('RunViewResolver non-null failure responses', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const fakeContext = {
        providers: [{ type: 'Read-Only', provider: { EntityByName: vi.fn(), EntityByID: vi.fn() } }],
        userPayload: { userRecord: { ID: 'user-1', IsActive: true } },
    } as unknown as AppContext;
    const fakePubSub = {} as never;

    it('returns a structured RunViewResult failure instead of null from RunViewByName, RunViewByID, and RunDynamicView', async () => {
        const resolver = new RunViewResolver();
        const proto = ResolverBase.prototype as unknown as {
            RunViewByNameGeneric: () => Promise<null>;
            RunViewByIDGeneric: () => Promise<null>;
            RunDynamicViewGeneric: () => Promise<null>;
        };
        vi.spyOn(proto, 'RunViewByNameGeneric').mockResolvedValue(null);
        vi.spyOn(proto, 'RunViewByIDGeneric').mockResolvedValue(null);
        vi.spyOn(proto, 'RunDynamicViewGeneric').mockResolvedValue(null);

        const expected = {
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            Success: false,
            ErrorMessage: VIEW_QUERY_FAILED_MESSAGE,
        };

        await expect(resolver.RunViewByName({ ViewName: 'Users' } as never, fakeContext, fakePubSub)).resolves.toEqual(expected);
        await expect(resolver.RunViewByID({ ViewID: 'view-1' } as never, fakeContext, fakePubSub)).resolves.toEqual(expected);
        await expect(resolver.RunDynamicView({ EntityName: 'Users' } as never, fakeContext, fakePubSub)).resolves.toEqual(expected);
    });
});
