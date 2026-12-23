import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator,
        Mutation: noopDecorator,
        Query: noopDecorator,
        Subscription: noopDecorator,
        ObjectType: noopDecorator,
        InputType: noopDecorator,
        Field: noopDecorator,
        Arg: noopDecorator,
        Args: noopDecorator,
        Ctx: noopDecorator,
        PubSub: noopDecorator,
        Root: noopDecorator,
        Float: class {},
        Int: class {},
        ID: class {},
    };
});

import type { PubSubEngine } from 'type-graphql';
import type { UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';
import {
    ClearPipelineRunOwner,
    GetPipelineRunOwner,
    PipelineProgressFilter,
    PipelineProgressResolver,
    RegisterPipelineRunOwner,
    ResetPipelineRunOwnersForTest,
    type PipelineProgressTopicPayload,
} from '../resolvers/PipelineProgressResolver';

const RUN_ID = 'AA11BB22-0000-4000-8000-000000000001';
const OTHER_RUN_ID = 'CC33DD44-0000-4000-8000-000000000002';
const OWNER_USER_ID = '11111111-0000-4000-8000-000000000001';
const OTHER_USER_ID = '22222222-0000-4000-8000-000000000002';

function makePayload(
    pipelineRunID: string,
    ownerUserID?: string
): PipelineProgressTopicPayload {
    return {
        PipelineRunID: pipelineRunID,
        Stage: 'extract',
        TotalItems: 100,
        ProcessedItems: 25,
        ElapsedMs: 500,
        PercentComplete: 25,
        ...(ownerUserID !== undefined ? { OwnerUserID: ownerUserID } : {}),
    };
}

function makeContext(userId?: string, isSystemUser = false): AppContext {
    const userPayload: Partial<UserPayload> = {
        isSystemUser,
        ...(userId !== undefined ? { userRecord: { ID: userId } as UserInfo } : {}),
    };
    return { userPayload } as AppContext;
}

describe('PipelineProgressFilter (F-11)', () => {
    it('delivers when PipelineRunID and OwnerUserID match exactly', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(OWNER_USER_ID),
            })
        ).toBe(true);
    });

    it('delivers when PipelineRunID and OwnerUserID differ only in UUID casing', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID.toUpperCase(), OWNER_USER_ID.toUpperCase()),
                args: { pipelineRunID: RUN_ID.toLowerCase() },
                context: makeContext(OWNER_USER_ID.toLowerCase()),
            })
        ).toBe(true);
    });

    it('rejects notifications for a different pipeline run', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(OTHER_RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(OWNER_USER_ID),
            })
        ).toBe(false);
    });

    it('rejects cross-user subscribers even when PipelineRunID matches', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(OTHER_USER_ID),
            })
        ).toBe(false);
    });

    it('fails closed when subscriber is unauthenticated', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: undefined,
            })
        ).toBe(false);
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(undefined, false),
            })
        ).toBe(false);
    });

    it('fails closed when OwnerUserID is missing for a non-system user', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(OWNER_USER_ID),
            })
        ).toBe(false);
    });

    it('allows system users to receive matching pipeline runs with or without OwnerUserID', () => {
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(undefined, true),
            })
        ).toBe(true);
        expect(
            PipelineProgressFilter({
                payload: makePayload(RUN_ID, OWNER_USER_ID),
                args: { pipelineRunID: RUN_ID },
                context: makeContext(OTHER_USER_ID, true),
            })
        ).toBe(true);
    });
});

describe('PipelineProgressResolver.PublishPipelineProgress & projection (F-11)', () => {
    beforeEach(() => {
        ResetPipelineRunOwnersForTest();
    });

    it('rejects unauthenticated callers explicitly', async () => {
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);
        await expect(
            resolver.PublishPipelineProgress(
                RUN_ID,
                'extract',
                1,
                1,
                undefined,
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(undefined, false)
            )
        ).rejects.toThrow(/Authentication required/i);
        expect(publish).not.toHaveBeenCalled();
    });

    it('registers owner on first publish, stamps OwnerUserID, and rejects cross-user publish', async () => {
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);

        const ok = await resolver.PublishPipelineProgress(
            RUN_ID,
            'extract',
            10,
            5,
            'item-5',
            100,
            100,
            { publish } as unknown as PubSubEngine,
            makeContext(OWNER_USER_ID)
        );
        expect(ok).toBe(true);
        expect(GetPipelineRunOwner(RUN_ID)).toBe(OWNER_USER_ID);
        expect(publish).toHaveBeenCalledWith(
            'PIPELINE_PROGRESS',
            expect.objectContaining({
                PipelineRunID: RUN_ID,
                OwnerUserID: OWNER_USER_ID,
                PercentComplete: 50,
            })
        );

        await expect(
            resolver.PublishPipelineProgress(
                RUN_ID.toLowerCase(),
                'error',
                10,
                0,
                'forged',
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(OTHER_USER_ID)
            )
        ).rejects.toThrow(/Forbidden/i);
        expect(publish).toHaveBeenCalledTimes(1);
    });

    it('allows system user to publish to an owned run while preserving the registered OwnerUserID', async () => {
        RegisterPipelineRunOwner(RUN_ID, OWNER_USER_ID);
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);

        const ok = await resolver.PublishPipelineProgress(
            RUN_ID,
            'complete',
            10,
            10,
            undefined,
            200,
            0,
            { publish } as unknown as PubSubEngine,
            makeContext(OTHER_USER_ID, true)
        );
        expect(ok).toBe(true);
        expect(publish).toHaveBeenCalledWith(
            'PIPELINE_PROGRESS',
            expect.objectContaining({
                PipelineRunID: RUN_ID,
                OwnerUserID: OWNER_USER_ID,
            })
        );

        ClearPipelineRunOwner(RUN_ID);
        expect(GetPipelineRunOwner(RUN_ID)).toBeUndefined();
    });

    it('strips internal OwnerUserID from the GraphQL subscription output object', () => {
        const resolver = new PipelineProgressResolver();
        const result = resolver.PipelineProgress(makePayload(RUN_ID, OWNER_USER_ID), RUN_ID);
        expect(result).not.toHaveProperty('OwnerUserID');
        expect(result.PipelineRunID).toBe(RUN_ID);
        expect(result.PercentComplete).toBe(25);
    });
});
