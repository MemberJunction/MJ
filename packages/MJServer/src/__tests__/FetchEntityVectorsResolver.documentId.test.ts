import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { RunViewParams, UserInfo } from '@memberjunction/core';

const { viewParams } = vi.hoisted(() => ({ viewParams: [] as RunViewParams[] }));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return { Resolver: noopDecorator, Query: noopDecorator, Arg: noopDecorator, Ctx: noopDecorator, ObjectType: noopDecorator, Field: noopDecorator, Float: Number, Int: Number };
});

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        protected GetUserFromPayload(payload?: { userRecord?: UserInfo }): UserInfo | undefined {
            return payload?.userRecord;
        }
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView(params: RunViewParams) {
                viewParams.push(params);
                return { Success: true, Results: [] };
            }
        },
    };
});

import { FetchEntityVectorsResolver } from '../resolvers/FetchEntityVectorsResolver.js';
import type { AppContext } from '../types.js';

describe('FetchEntityVectorsResolver entity document lookup', () => {
    it('escapes a quote in the entity document ID', async () => {
        viewParams.length = 0;
        const context = { userPayload: { userRecord: { ID: 'user-1' } } } as unknown as AppContext;

        const result = await new FetchEntityVectorsResolver().FetchEntityVectors("O'Brien", undefined, undefined, context);

        expect(result.Success).toBe(false);
        expect(viewParams).toHaveLength(1);
        expect(viewParams[0].EntityName).toBe('MJ: Entity Documents');
        expect(viewParams[0].ExtraFilter).toBe("ID='O''Brien'");
    });
});
