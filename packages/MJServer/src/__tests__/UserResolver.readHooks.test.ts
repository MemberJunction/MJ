// ResolverBase transitively pulls in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ClearAllDataHooks,
    IMetadataProvider,
    PostRunViewHook,
    RegisterDataHook,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';

// The resolver's import chain reaches the generated GraphQL schema and the type-graphql decorators;
// neither is under test here, so neutralize them and give the resolver the real ResolverBase.
vi.mock('@memberjunction/server', () => {
    const noopDecorator = () => () => undefined;
    return {
        Arg: noopDecorator, Ctx: noopDecorator, Field: noopDecorator, FieldResolver: noopDecorator, ObjectType: noopDecorator,
        PubSub: noopDecorator, Query: noopDecorator, Resolver: noopDecorator, Root: noopDecorator, Int: {},
    };
});
vi.mock('../generated/generated.js', async () => {
    const { ResolverBase } = await vi.importActual<typeof import('../generic/ResolverBase.js')>('../generic/ResolverBase.js');
    return { MJUser_: class {}, MJUserRole_: class {}, MJUserResolverBase: class extends ResolverBase {} };
});

import { UserResolver } from '../resolvers/UserResolver.js';
import type { AppContext } from '../types.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const EMAIL = 'signed-in@example.com';

function fakeProvider(): IMetadataProvider {
    return {
        EntityByName: (name: string) =>
            name === 'MJ: Users'
                ? {
                      Name: 'MJ: Users',
                      Fields: [{ Name: 'ID', CodeName: 'ID' }, { Name: 'Email', CodeName: 'Email' }, { Name: 'Name', CodeName: 'Name' }],
                      EncryptedFields: [],
                  }
                : undefined,
    } as unknown as IMetadataProvider;
}

function signedInUser(): UserInfo {
    return new UserInfo(null, { ID: USER_ID, Email: EMAIL, Name: 'Signed In', IsActive: true, UserRoles: [] });
}

function contextFor(userRecord: UserInfo | undefined): AppContext {
    return {
        userPayload: { email: EMAIL, userRecord, sessionId: 's-1' },
        providers: [{ type: 'Read-Write', provider: fakeProvider() }],
    } as unknown as AppContext;
}

/** A read hook that keeps rows only for reads made on behalf of a user. */
const rowsForUserReadsOnly: PostRunViewHook = async (_params: RunViewParams, results: RunViewResult, user?: UserInfo): Promise<RunViewResult> =>
    user ? results : { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };

describe('UserResolver user row mapping under read hooks', () => {
    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
    });

    it('CurrentUser maps the signed-in user row on behalf of that user', async () => {
        RegisterDataHook('PostRunView', rowsForUserReadsOnly);

        const result = await new UserResolver().CurrentUser(contextFor(signedInUser()));

        expect(result).not.toBeNull();
        expect((result as { ID: string }).ID).toBe(USER_ID);
    });

    it.each(['UserByID', 'UserByEmployeeID', 'UserByEmail'] as const)('%s maps the found row on behalf of the caller', async (method) => {
        RegisterDataHook('PostRunView', rowsForUserReadsOnly);
        const resolver = new UserResolver();
        vi.spyOn(resolver as unknown as { findBy: () => Promise<unknown[]> }, 'findBy').mockResolvedValue([
            { ID: USER_ID, Email: EMAIL, Name: 'Signed In' },
        ]);
        const ctx = contextFor(signedInUser());

        const result =
            method === 'UserByEmail' ? await resolver.UserByEmail(EMAIL, ctx) : await resolver[method](1, ctx);

        expect(result).not.toBeNull();
        expect((result as { ID: string }).ID).toBe(USER_ID);
    });
});
