import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApolloServer } from '@apollo/server';
import { GraphQLError } from 'graphql';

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
    ConfigurePipelineRunOwnerRegistry,
    DEFAULT_PIPELINE_RUN_OWNER_TTL_MS,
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

describe('PipelineProgressResolver.PublishPipelineProgress & projection (F-2, F-6, F-7)', () => {
    beforeEach(() => {
        ResetPipelineRunOwnersForTest();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('rejects unauthenticated callers with coded GraphQLError UNAUTHENTICATED (F-2)', async () => {
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);
        let caught: unknown;
        try {
            await resolver.PublishPipelineProgress(
                RUN_ID,
                'extract',
                1,
                1,
                undefined,
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(undefined, false)
            );
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(GraphQLError);
        expect((caught as GraphQLError).extensions?.code).toBe('UNAUTHENTICATED');
        expect((caught as GraphQLError).message).toMatch(/Authentication required/i);
        expect(publish).not.toHaveBeenCalled();
    });

    it('surfaces UNAUTHENTICATED and FORBIDDEN (never INTERNAL_SERVER_ERROR) through Apollo executeOperation (F-2)', async () => {
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);
        const server = new ApolloServer<AppContext>({
            typeDefs: `
                type Query { _ok: Boolean }
                type Mutation {
                    PublishPipelineProgress(
                        pipelineRunID: String!
                        stage: String!
                        totalItems: Int!
                        processedItems: Int!
                        currentItem: String
                        elapsedMs: Float!
                        estimatedRemainingMs: Float
                    ): Boolean!
                }
            `,
            resolvers: {
                Query: { _ok: () => true },
                Mutation: {
                    PublishPipelineProgress: (
                        _parent: unknown,
                        args: {
                            pipelineRunID: string;
                            stage: string;
                            totalItems: number;
                            processedItems: number;
                            currentItem?: string;
                            elapsedMs: number;
                            estimatedRemainingMs?: number;
                        },
                        ctx: AppContext
                    ) =>
                        resolver.PublishPipelineProgress(
                            args.pipelineRunID,
                            args.stage,
                            args.totalItems,
                            args.processedItems,
                            args.currentItem,
                            args.elapsedMs,
                            args.estimatedRemainingMs,
                            { publish } as unknown as PubSubEngine,
                            ctx
                        ),
                },
            },
        });
        await server.start();
        try {
            const mutation = `
                mutation($id: String!) {
                    PublishPipelineProgress(pipelineRunID: $id, stage: "extract", totalItems: 1, processedItems: 1, elapsedMs: 1)
                }
            `;
            const unauthResp = await server.executeOperation(
                { query: mutation, variables: { id: RUN_ID } },
                { contextValue: makeContext(undefined, false) }
            );
            expect(unauthResp.body.kind).toBe('single');
            if (unauthResp.body.kind === 'single') {
                expect(unauthResp.body.singleResult.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
                expect(unauthResp.body.singleResult.errors?.[0]?.extensions?.code).not.toBe('INTERNAL_SERVER_ERROR');
            }

            RegisterPipelineRunOwner(RUN_ID, OWNER_USER_ID);
            const forbiddenResp = await server.executeOperation(
                { query: mutation, variables: { id: RUN_ID } },
                { contextValue: makeContext(OTHER_USER_ID, false) }
            );
            expect(forbiddenResp.body.kind).toBe('single');
            if (forbiddenResp.body.kind === 'single') {
                expect(forbiddenResp.body.singleResult.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');
                expect(forbiddenResp.body.singleResult.errors?.[0]?.extensions?.code).not.toBe('INTERNAL_SERVER_ERROR');
            }
        } finally {
            await server.stop();
        }
    });

    it('requires StartPipelineRun before PublishPipelineProgress, rejects unregistered attacker-claims-first with FORBIDDEN, and enforces owner isolation (P1 #10b)', async () => {
        const resolver = new PipelineProgressResolver();
        const publish = vi.fn().mockResolvedValue(undefined);

        // Unauthenticated StartPipelineRun fails closed with UNAUTHENTICATED.
        await expect(resolver.StartPipelineRun(makeContext(undefined, false))).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });

        // Attacker-claims-first: non-system User B cannot claim an arbitrary unregistered run ID.
        await expect(
            resolver.PublishPipelineProgress(
                RUN_ID,
                'error',
                1,
                0,
                'claim-first',
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(OTHER_USER_ID)
            )
        ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });
        expect(GetPipelineRunOwner(RUN_ID)).toBeUndefined();
        expect(publish).not.toHaveBeenCalled();

        // System user publishing to an unregistered run succeeds without claiming ownership.
        const sysOk = await resolver.PublishPipelineProgress(
            OTHER_RUN_ID,
            'extract',
            2,
            1,
            undefined,
            10,
            undefined,
            { publish } as unknown as PubSubEngine,
            makeContext(undefined, true)
        );
        expect(sysOk).toBe(true);
        expect(GetPipelineRunOwner(OTHER_RUN_ID)).toBeUndefined();
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish.mock.calls[0][1]).not.toHaveProperty('OwnerUserID');

        // Legitimate owner allocates a server-generated, owner-bound run via StartPipelineRun.
        const started = await resolver.StartPipelineRun(makeContext(OWNER_USER_ID));
        expect(started.Success).toBe(true);
        expect(started.PipelineRunID).toMatch(/^[0-9a-f-]{36}$/i);
        expect(GetPipelineRunOwner(started.PipelineRunID)).toBe(OWNER_USER_ID);

        const ok = await resolver.PublishPipelineProgress(
            started.PipelineRunID,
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
        expect(publish).toHaveBeenLastCalledWith(
            'PIPELINE_PROGRESS',
            expect.objectContaining({
                PipelineRunID: started.PipelineRunID,
                OwnerUserID: OWNER_USER_ID,
                PercentComplete: 50,
            })
        );

        let caught: unknown;
        try {
            await resolver.PublishPipelineProgress(
                started.PipelineRunID.toLowerCase(),
                'error',
                10,
                0,
                'forged',
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(OTHER_USER_ID)
            );
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(GraphQLError);
        expect((caught as GraphQLError).extensions?.code).toBe('FORBIDDEN');
        expect(publish).toHaveBeenCalledTimes(2);
    });

    it('keeps owner entry as a tombstone until TTL expires so User B cannot hijack completed runs (F-6)', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));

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
        // Tombstone remains owned until TTL expires!
        expect(GetPipelineRunOwner(RUN_ID)).toBe(OWNER_USER_ID);
        await expect(
            resolver.PublishPipelineProgress(
                RUN_ID,
                'error',
                1,
                0,
                'hijack',
                10,
                undefined,
                { publish } as unknown as PubSubEngine,
                makeContext(OTHER_USER_ID)
            )
        ).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } });

        // Once TTL elapses, tombstone expires and is evicted.
        vi.advanceTimersByTime(DEFAULT_PIPELINE_RUN_OWNER_TTL_MS + 1);
        expect(GetPipelineRunOwner(RUN_ID)).toBeUndefined();
    });

    it('validates UUID format and enforces configurable per-user and global caps with periodic pruning (F-7)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));

        expect(() => RegisterPipelineRunOwner('not-a-uuid', OWNER_USER_ID)).toThrow(/valid UUID/i);

        ConfigurePipelineRunOwnerRegistry({ TtlMs: 5_000, MaxPerUser: 2, MaxGlobal: 3, PruneIntervalMs: 1_000 });
        const run1 = '00000000-0000-4000-8000-000000000001';
        const run2 = '00000000-0000-4000-8000-000000000002';
        const run3 = '00000000-0000-4000-8000-000000000003';
        const run4 = '00000000-0000-4000-8000-000000000004';

        RegisterPipelineRunOwner(run1, OWNER_USER_ID);
        RegisterPipelineRunOwner(run2, OWNER_USER_ID);
        expect(() => RegisterPipelineRunOwner(run3, OWNER_USER_ID)).toThrow(/maximum number/i);

        RegisterPipelineRunOwner(run3, OTHER_USER_ID);
        expect(() => RegisterPipelineRunOwner(run4, OTHER_USER_ID)).toThrow(/at capacity/i);

        // After TTL expires, periodic prune reclaims slots so new runs register cleanly.
        vi.advanceTimersByTime(6_000);
        RegisterPipelineRunOwner(run4, OWNER_USER_ID);
        expect(GetPipelineRunOwner(run4)).toBe(OWNER_USER_ID);
        expect(GetPipelineRunOwner(run1)).toBeUndefined();
    });

    it('evicts oldest tombstones for server-generated runs at capacity while keeping strict caps on client-supplied IDs (F-4)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-23T00:00:00Z'));

        ConfigurePipelineRunOwnerRegistry({ TtlMs: 60_000, MaxPerUser: 2, MaxGlobal: 2, PruneIntervalMs: 60_000 });
        const run1 = '00000000-0000-4000-8000-000000000011';
        const run2 = '00000000-0000-4000-8000-000000000012';
        const run3 = '00000000-0000-4000-8000-000000000013';
        const run4 = '00000000-0000-4000-8000-000000000014';

        RegisterPipelineRunOwner(run1, OWNER_USER_ID, { ServerGenerated: true });
        ClearPipelineRunOwner(run1);
        vi.advanceTimersByTime(100);
        RegisterPipelineRunOwner(run2, OWNER_USER_ID, { ServerGenerated: true });
        ClearPipelineRunOwner(run2);

        // Client-supplied ID (default) stays strictly capped even though entries are tombstoned.
        expect(() => RegisterPipelineRunOwner(run3, OWNER_USER_ID)).toThrow(/at capacity|maximum number/i);

        // Server-generated run evicts the oldest tombstone (run1) and preserves the newer tombstone (run2).
        RegisterPipelineRunOwner(run3, OWNER_USER_ID, { ServerGenerated: true });
        expect(GetPipelineRunOwner(run1)).toBeUndefined();
        expect(GetPipelineRunOwner(run2)).toBe(OWNER_USER_ID);
        expect(GetPipelineRunOwner(run3)).toBe(OWNER_USER_ID);

        // Active (non-tombstoned) runs still cannot be evicted even by server-generated runs.
        RegisterPipelineRunOwner(run4, OWNER_USER_ID, { ServerGenerated: true });
        expect(GetPipelineRunOwner(run2)).toBeUndefined();
        expect(GetPipelineRunOwner(run3)).toBe(OWNER_USER_ID);
        expect(GetPipelineRunOwner(run4)).toBe(OWNER_USER_ID);
        expect(() => RegisterPipelineRunOwner('00000000-0000-4000-8000-000000000015', OWNER_USER_ID, { ServerGenerated: true })).toThrow(/at capacity|maximum number/i);
    });

    it('strips internal OwnerUserID from the GraphQL subscription output object', () => {
        const resolver = new PipelineProgressResolver();
        const result = resolver.PipelineProgress(makePayload(RUN_ID, OWNER_USER_ID), RUN_ID);
        expect(result).not.toHaveProperty('OwnerUserID');
        expect(result.PipelineRunID).toBe(RUN_ID);
        expect(result.PercentComplete).toBe(25);
    });
});
