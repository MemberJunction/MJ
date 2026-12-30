import 'reflect-metadata';
import { ActionEngineServer } from '@memberjunction/actions';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator,
        Subscription: noopDecorator, ObjectType: noopDecorator, InputType: noopDecorator,
        Field: noopDecorator, Arg: noopDecorator, Args: noopDecorator,
        Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Float: class {}, Int: class {}, ID: class {},
    };
});

import type { UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';
import { AutotagPipelineResolver } from '../resolvers/AutotagPipelineResolver.js';

const USER_ID = '11111111-0000-4000-8000-000000000001';
const ACTIVE_RUN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

function makeContext(): AppContext {
    const userPayload: Partial<UserPayload> = {
        userRecord: { ID: USER_ID, Email: 'tester@example.com' } as UserInfo,
    };
    return { userPayload } as AppContext;
}

describe('AutotagPipelineResolver authorization', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('refuses RunAutotagPipeline before launching the background action', async () => {
        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue();
        vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ Name: 'Autotag and Vectorize Content', ID: ACTIVE_RUN_ID } as MJActionEntityExtended]);
        vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue({ ActionID: ACTIVE_RUN_ID, Reason: 'denied' });
        const run = vi.spyOn(engine, 'RunAction');
        const result = await new AutotagPipelineResolver().RunAutotagPipeline(undefined, undefined, makeContext());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/not permitted/);
        expect(run).not.toHaveBeenCalled();
    });
});
