import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { RunViewParams } from '@memberjunction/core';

const { viewParams } = vi.hoisted(() => ({ viewParams: [] as RunViewParams[] }));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Arg: noopDecorator,
        Ctx: noopDecorator,
        Field: noopDecorator,
        InputType: noopDecorator,
        Mutation: noopDecorator,
        ObjectType: noopDecorator,
        Resolver: noopDecorator,
        PubSub: noopDecorator,
        registerEnumType: () => undefined,
    };
});

vi.mock('../generated/generated.js', () => {
    class Stub {}
    return {
        MJQueryResolver: class {
            async CheckAPIKeyScopeAuthorization(): Promise<void> {}
        },
        MJQuery_: Stub,
        MJQueryField_: Stub,
        MJQueryParameter_: Stub,
        MJQueryEntity_: Stub,
        MJQueryPermission_: Stub,
    };
});

vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => ({
        GetEntityObject: async () => ({ Load: async () => true }),
        RunView: async (params: RunViewParams) => {
            viewParams.push(params);
            return { Success: true, Results: [{ ID: 'existing' }] };
        },
    }),
}));

import { MJQueryResolverExtended } from '../resolvers/QuerySystemUserResolver.js';
import type { AppContext } from '../types.js';

describe('MJQueryResolverExtended.UpdateQueryExtended name check', () => {
    it('escapes quotes in the name and category ID', async () => {
        viewParams.length = 0;
        const context = { providers: [], userPayload: { userRecord: { ID: 'user-1' } } } as unknown as AppContext;
        const input = { ID: 'query-1', Name: "O'Brien report", CategoryID: "cat'1" };

        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input as never, context, {} as never);

        expect(result.Success).toBe(false);
        expect(viewParams).toHaveLength(1);
        expect(viewParams[0].ExtraFilter).toBe("Name='O''Brien report' AND CategoryID='cat''1'");
    });
});
