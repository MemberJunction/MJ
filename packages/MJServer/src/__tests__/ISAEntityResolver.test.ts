import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    getReadOnlyProvider: vi.fn(),
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Arg: noop,
        Ctx: noop,
        Field: noop,
        ObjectType: noop,
    };
});

vi.mock('../util.js', () => ({
    GetReadOnlyProvider: h.getReadOnlyProvider,
}));

import { ISAEntityResolver } from '../resolvers/ISAEntityResolver.js';

describe('ISAEntityResolver', () => {
    let resolver: ISAEntityResolver;
    const user = { ID: 'user-1' };
    const ctx = { providers: [], userPayload: { email: 'u@example.com', sessionId: 's1', userRecord: user } } as unknown as AppContext;

    beforeEach(() => {
        resolver = new ISAEntityResolver();
        vi.clearAllMocks();
    });

    it('fails closed when caller is unauthenticated', async () => {
        const unauth = { providers: [] } as unknown as AppContext;
        expect(await resolver.FindISAChildEntity('Products', 'p1', unauth)).toEqual({
            Success: false,
            ErrorMessage: 'User is not authenticated',
        });
        expect(await resolver.FindISAChildEntities('Products', 'p1', unauth)).toEqual({
            Success: false,
            ErrorMessage: 'User is not authenticated',
        });
        expect(h.getReadOnlyProvider).not.toHaveBeenCalled();
    });

    it('uses EntityByName and handles missing and non-parent entities', async () => {
        const entityByName = vi.fn((name: string) =>
            name === 'NonParent' ? { Name: 'NonParent', IsParentType: false } : undefined
        );
        h.getReadOnlyProvider.mockReturnValue({ EntityByName: entityByName });

        expect(await resolver.FindISAChildEntity('Unknown', 'r1', ctx)).toEqual({
            Success: false,
            ErrorMessage: "Entity 'Unknown' not found",
        });
        expect(await resolver.FindISAChildEntity('NonParent', 'r1', ctx)).toEqual({ Success: true });
        expect(await resolver.FindISAChildEntities('NonParent', 'r1', ctx)).toEqual({ Success: true, ChildEntityNames: [] });
        expect(entityByName).toHaveBeenCalledTimes(3);
    });

    it('returns child entity name(s) and handles unsupported providers', async () => {
        const parentEntity = { Name: 'Products', IsParentType: true };
        const findOne = vi.fn(async () => ({ ChildEntityName: 'Books' }));
        const findMany = vi.fn(async () => [{ ChildEntityName: 'Books' }, { ChildEntityName: 'Ebooks' }]);

        h.getReadOnlyProvider.mockReturnValue({
            EntityByName: () => parentEntity,
            FindISAChildEntity: findOne,
            FindISAChildEntities: findMany,
        });

        expect(await resolver.FindISAChildEntity('Products', 'p1', ctx)).toEqual({
            Success: true,
            ChildEntityName: 'Books',
        });
        expect(findOne).toHaveBeenCalledWith(parentEntity, 'p1', user);

        expect(await resolver.FindISAChildEntities('Products', 'p1', ctx)).toEqual({
            Success: true,
            ChildEntityNames: ['Books', 'Ebooks'],
        });
        expect(findMany).toHaveBeenCalledWith(parentEntity, 'p1', user);

        h.getReadOnlyProvider.mockReturnValueOnce({ EntityByName: () => parentEntity });
        expect((await resolver.FindISAChildEntity('Products', 'p1', ctx)).Success).toBe(false);
    });
});
