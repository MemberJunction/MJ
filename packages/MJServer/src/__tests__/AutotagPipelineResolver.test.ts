import 'reflect-metadata';
import { ActionEngineServer } from '@memberjunction/actions';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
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

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import type { AppContext, UserPayload } from '../types.js';
import { AutotagPipelineResolver } from '../resolvers/AutotagPipelineResolver.js';
import {
    ConfigurePipelineRunOwnerRegistry,
    RegisterPipelineRunOwner,
    ResetPipelineRunOwnersForTest,
} from '../resolvers/PipelineProgressResolver.js';

const USER_ID = '11111111-0000-4000-8000-000000000001';
const PROCESS_RUN_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const ACTIVE_RUN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

function makeContext(): AppContext {
    const userPayload: Partial<UserPayload> = {
        userRecord: { ID: USER_ID, Email: 'tester@example.com' } as UserInfo,
    };
    return { userPayload } as AppContext;
}

describe('AutotagPipelineResolver.ResumeClassificationPipeline (F-3)', () => {
    beforeEach(() => {
        ResetPipelineRunOwnersForTest();
        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue();
        vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ Name: 'Autotag and Vectorize Content', ID: ACTIVE_RUN_ID } as MJActionEntityExtended]);
        vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
    });

    it('returns an error and leaves the process run Paused without calling Save when owner registry is at capacity', async () => {
        ConfigurePipelineRunOwnerRegistry({ TtlMs: 60_000, MaxPerUser: 1, MaxGlobal: 10, PruneIntervalMs: 60_000 });
        // Fill the user's single slot with an ACTIVE (non-tombstoned) run.
        RegisterPipelineRunOwner(ACTIVE_RUN_ID, USER_ID);

        const saveSpy = vi.fn().mockResolvedValue(true);
        const mockRun = {
            ID: PROCESS_RUN_ID,
            Status: 'Paused',
            CancellationRequested: true,
            LastProcessedOffset: 42,
            Load: vi.fn().mockResolvedValue(true),
            Save: saveSpy,
        };
        const mockProvider = {
            GetEntityObject: vi.fn().mockResolvedValue(mockRun),
        } as unknown as IMetadataProvider;

        const resolver = new AutotagPipelineResolver();
        const context = {
            ...makeContext(),
            providers: [{ type: 'Read-Write', provider: mockProvider }],
        } as unknown as AppContext;

        const result = await resolver.ResumeClassificationPipeline(PROCESS_RUN_ID, context);

        expect(result.Success).toBe(false);
        expect(result.Status).toBe('Error');
        expect(result.ErrorMessage).toMatch(/maximum number/i);
        expect(mockRun.Status).toBe('Paused');
        expect(mockRun.CancellationRequested).toBe(true);
        expect(saveSpy).not.toHaveBeenCalled();
    });

    it('clears the registered owner and returns an error without starting the background pipeline when Save resolves false', async () => {
        ConfigurePipelineRunOwnerRegistry({ TtlMs: 60_000, MaxPerUser: 5, MaxGlobal: 10, PruneIntervalMs: 60_000 });

        const saveSpy = vi.fn().mockResolvedValue(false);
        const mockRun = {
            ID: PROCESS_RUN_ID,
            Status: 'Paused',
            CancellationRequested: true,
            LastProcessedOffset: 42,
            LatestResult: { CompleteMessage: 'Update blocked by validation' },
            Load: vi.fn().mockResolvedValue(true),
            Save: saveSpy,
        };
        const mockProvider = {
            GetEntityObject: vi.fn().mockResolvedValue(mockRun),
        } as unknown as IMetadataProvider;

        const resolver = new AutotagPipelineResolver();
        const runBackgroundSpy = vi
            .spyOn(
                resolver as unknown as { runPipelineInBackground: (...args: unknown[]) => Promise<void> },
                'runPipelineInBackground'
            )
            .mockResolvedValue(undefined);
        const context = {
            ...makeContext(),
            providers: [{ type: 'Read-Write', provider: mockProvider }],
        } as unknown as AppContext;

        const result = await resolver.ResumeClassificationPipeline(PROCESS_RUN_ID, context);

        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(runBackgroundSpy).not.toHaveBeenCalled();
        expect(result).toEqual({
            Success: false,
            Status: 'Error',
            ErrorMessage: 'Update blocked by validation',
        });

        const ownersMap = GetGlobalObjectStore()['___PipelineProgressRunOwners'] as Map<
            string,
            { OwnerUserID: string; Tombstoned?: boolean }
        >;
        expect(ownersMap.size).toBe(1);
        const entry = Array.from(ownersMap.values())[0];
        expect(entry.OwnerUserID).toBe(USER_ID);
        expect(entry.Tombstoned).toBe(true);
    });

    it('uses the default error message when Save resolves false without LatestResult.CompleteMessage', async () => {
        ConfigurePipelineRunOwnerRegistry({ TtlMs: 60_000, MaxPerUser: 5, MaxGlobal: 10, PruneIntervalMs: 60_000 });

        const mockRun = {
            ID: PROCESS_RUN_ID,
            Status: 'Paused',
            CancellationRequested: true,
            LastProcessedOffset: 0,
            LatestResult: undefined,
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(false),
        };
        const mockProvider = {
            GetEntityObject: vi.fn().mockResolvedValue(mockRun),
        } as unknown as IMetadataProvider;

        const resolver = new AutotagPipelineResolver();
        const runBackgroundSpy = vi
            .spyOn(
                resolver as unknown as { runPipelineInBackground: (...args: unknown[]) => Promise<void> },
                'runPipelineInBackground'
            )
            .mockResolvedValue(undefined);
        const context = {
            ...makeContext(),
            providers: [{ type: 'Read-Write', provider: mockProvider }],
        } as unknown as AppContext;

        const result = await resolver.ResumeClassificationPipeline(PROCESS_RUN_ID, context);

        expect(runBackgroundSpy).not.toHaveBeenCalled();
        expect(result).toEqual({
            Success: false,
            Status: 'Error',
            ErrorMessage: 'Failed to update pipeline run status',
        });
    });
});

it('refuses before registering or launching the background action', async () => {
    const engine = ActionEngineServer.Instance;
    vi.spyOn(engine, 'Config').mockResolvedValue();
    vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ Name: 'Autotag and Vectorize Content', ID: ACTIVE_RUN_ID } as MJActionEntityExtended]);
    vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue({ ActionID: ACTIVE_RUN_ID, Reason: 'denied' });
    const run = vi.spyOn(engine, 'RunAction');
    const result = await new AutotagPipelineResolver().RunAutotagPipeline(undefined, undefined, undefined, makeContext());
    expect(result.ErrorMessage).toMatch(/not permitted/);
    expect(run).not.toHaveBeenCalled();
});
