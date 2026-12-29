import { describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ShutdownRegistry } from '@memberjunction/global';
import { TaskGraphDispatcher, type ProviderFactory, type TaskAgentRunner } from '@memberjunction/task-graph';

vi.mock('../config.js', () => ({
  mj_core_schema: '__mj',
}));

import {
  CreateTaskGraphProviderFactory,
  IsSQLServerConnectionPool,
  TaskGraphProviderFactory,
  IsTaskGraphDispatcherSupported,
} from '../services/TaskGraphProviderFactory.js';
import { MJServerWorkQueueProviderSource } from '../services/WorkQueueHostService.js';
import { TaskGraphContinuationDeliverer } from '../services/TaskGraphContinuationDeliverer.js';

describe('TaskGraphProviderFactory PostgreSQL parity (PG-PARITY-01)', () => {
  it('mints independent providers via CreateIndependentInstance for a PostgreSQL DatabaseProviderBase', async () => {
    const mintedA = { PlatformKey: 'postgresql', ReleaseIndependentInstance: vi.fn(async () => undefined) } as unknown as DatabaseProviderBase;
    const mintedB = { PlatformKey: 'postgresql', ReleaseIndependentInstance: vi.fn(async () => undefined) } as unknown as DatabaseProviderBase;
    const createIndependent = vi.fn<() => Promise<DatabaseProviderBase>>()
      .mockResolvedValueOnce(mintedA)
      .mockResolvedValueOnce(mintedB);
    const pgProvider = {
      PlatformKey: 'postgresql',
      CreateIndependentInstance: createIndependent,
    } as unknown as DatabaseProviderBase;

    const factory = CreateTaskGraphProviderFactory(pgProvider);
    expect(factory).toBeInstanceOf(TaskGraphProviderFactory);

    const p1 = await factory.CreateProvider();
    const p2 = await factory.CreateProvider();
    expect(p1).toBe(mintedA);
    expect(p2).toBe(mintedB);
    expect(createIndependent).toHaveBeenCalledTimes(2);

    await factory.ReleaseProvider?.(p1);
    expect((mintedA as unknown as { ReleaseIndependentInstance: ReturnType<typeof vi.fn> }).ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
    // Double-release is a safe no-op
    await factory.ReleaseProvider?.(p1);
    expect((mintedA as unknown as { ReleaseIndependentInstance: ReturnType<typeof vi.fn> }).ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
  });

  it('reports IsTaskGraphDispatcherSupported=true for PostgreSQL providers with CreateIndependentInstance and false for base/bare providers', () => {
    const pgProvider = {
      PlatformKey: 'postgresql',
      CreateIndependentInstance: async () => ({}) as DatabaseProviderBase,
    } as unknown as DatabaseProviderBase;
    const baseUnoverridden = {
      CreateIndependentInstance: DatabaseProviderBase.prototype.CreateIndependentInstance,
    } as unknown as IMetadataProvider;
    const unsupported = {} as unknown as IMetadataProvider;

    expect(IsTaskGraphDispatcherSupported(null, pgProvider)).toBe(true);
    expect(IsTaskGraphDispatcherSupported(null, baseUnoverridden)).toBe(false);
    expect(IsTaskGraphDispatcherSupported(null, unsupported)).toBe(false);
  });

  it('recognizes duck-typed mssql ConnectionPools across duplicate module copies while rejecting pg.Pool (L7)', () => {
    const secondCopyMssqlPool = {
      request: () => ({}),
      transaction: () => ({}),
      connect: () => Promise.resolve(),
      close: () => Promise.resolve(),
      config: { server: 'localhost' },
      connected: true,
    };
    const pgPool = {
      query: () => Promise.resolve({ rows: [] }),
      connect: () => Promise.resolve({ release: () => undefined }),
      end: () => Promise.resolve(),
    };
    expect(IsSQLServerConnectionPool(secondCopyMssqlPool)).toBe(true);
    expect(IsSQLServerConnectionPool(pgPool)).toBe(false);
    expect(IsSQLServerConnectionPool(null)).toBe(false);
  });

  it('MJServerWorkQueueProviderSource delegates CreateProvider and ReleaseProvider on PostgreSQL and never releases shared fallback (M31)', async () => {
    const releaseSpy = vi.fn(async () => undefined);
    const mintedPg = {
      PlatformKey: 'postgresql',
      ReleaseIndependentInstance: releaseSpy,
    } as unknown as DatabaseProviderBase;
    const pgRoot = {
      PlatformKey: 'postgresql',
      CreateIndependentInstance: vi.fn(async () => mintedPg),
    } as unknown as DatabaseProviderBase;

    const pgSource = new MJServerWorkQueueProviderSource(null, pgRoot);
    const leased = await pgSource.CreateProvider();
    expect(leased).toBe(mintedPg);
    await pgSource.ReleaseProvider(leased);
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    const fallbackRelease = vi.fn(async () => undefined);
    const bareFallback = {
      ReleaseIndependentInstance: fallbackRelease,
    } as unknown as IMetadataProvider;
    const fallbackSource = new MJServerWorkQueueProviderSource(null, bareFallback);
    const returned = await fallbackSource.CreateProvider();
    expect(returned).toBe(bareFallback);
    await fallbackSource.ReleaseProvider(returned);
    expect(fallbackRelease).not.toHaveBeenCalled();
  });

  it('TaskGraphContinuationDeliverer.Reinvoke releases its leased provider BEFORE invoking fallback PostMessage on a 1-lease pool (Astra Round 2 M23)', async () => {
    let activeLeases = 0;
    let maxLeases = 0;
    const oneLeaseFactory: ProviderFactory = {
      CreateProvider: async () => {
        activeLeases += 1;
        maxLeases = Math.max(maxLeases, activeLeases);
        if (activeLeases > 1) {
          throw new Error('1-lease pool deadlock: second lease acquired before first released');
        }
        return {
          Entities: [],
          GetEntityObject: async () => ({
            Load: async () => false, // triggers fallback PostMessage
          }),
        } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async (_provider: IMetadataProvider) => {
        activeLeases -= 1;
      },
    };

    const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Admin', Email: 'admin@test.local', IsActive: true });
    const deliverer = new TaskGraphContinuationDeliverer(oneLeaseFactory, user);
    const postSpy = vi.spyOn(deliverer, 'PostMessage').mockImplementation(async () => {
      // Acquire a provider inside PostMessage just like real PostMessage does
      const p = await oneLeaseFactory.CreateProvider();
      await oneLeaseFactory.ReleaseProvider?.(p);
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await deliverer.Reinvoke({
        ParentTaskID: '11111111-1111-4111-8111-111111111111',
        WorkflowName: 'Fallback Test',
        ConversationDetailID: '33333333-3333-4333-8333-333333333333',
        SubmittedByAgentRunID: '22222222-2222-4222-8222-222222222222',
        SubmittedByUserID: user.ID,
        ReinvokeDepth: 0,
        Summary: 'done',
        Tasks: [],
      });
    } finally {
      errSpy.mockRestore();
    }

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(maxLeases).toBe(1);
    expect(activeLeases).toBe(0);
  });

  it('TaskGraphDispatcher.RegisterShutdownParticipant drains auxiliary recovery callbacks during ShutdownRegistry.ShutdownAll (Astra Round 2 M22)', async () => {
    const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Admin', Email: 'admin@test.local', IsActive: true });
    const agentRunner: TaskAgentRunner = {
      RunAgentForTask: async () => ({ Success: true }),
    };
    const dispatcher = new TaskGraphDispatcher(
      {
        CreateProvider: async () => ({ Entities: [], RunView: async () => ({ Success: true, Results: [] }) }) as unknown as IMetadataProvider,
        ReleaseProvider: async (_provider: IMetadataProvider) => undefined,
      },
      agentRunner,
      user,
      { InstanceID: 'test-m22-drain' },
    );

    let drained = false;
    const unregister = dispatcher.RegisterShutdownParticipant(async () => {
      await new Promise((r) => setTimeout(r, 15));
      drained = true;
    });

    ShutdownRegistry.Instance.ResetForTests();
    ShutdownRegistry.Instance.Register(dispatcher);
    await ShutdownRegistry.Instance.ShutdownAll();
    unregister();
    ShutdownRegistry.Instance.ResetForTests();

    expect(drained).toBe(true);
  });

  it('ReleaseProvider invokes ReleaseIndependentInstance() with 0 args on the minted child provider, never the parent, and always detaches invalidation listeners (Astra Round 4 L6)', async () => {
    const parentRelease = vi.fn(async () => undefined);
    const childRelease = vi.fn(async () => {
      throw new Error('rollback failed');
    });
    const childDetach = vi.fn();
    const mintedChild = {
      PlatformKey: 'postgresql',
      ReleaseIndependentInstance: childRelease,
      DetachInvalidationListeners: childDetach,
    } as unknown as DatabaseProviderBase;
    const parentProvider = {
      PlatformKey: 'postgresql',
      CreateIndependentInstance: vi.fn(async () => mintedChild),
      ReleaseIndependentInstance: parentRelease,
    } as unknown as DatabaseProviderBase;

    const factory = CreateTaskGraphProviderFactory(parentProvider);
    const leased = await factory.CreateProvider();
    expect(leased).toBe(mintedChild);

    await expect(factory.ReleaseProvider?.(leased)).rejects.toThrow('rollback failed');
    expect(childRelease).toHaveBeenCalledTimes(1);
    expect(childRelease).toHaveBeenCalledWith();
    expect(parentRelease).not.toHaveBeenCalled();
    expect(childDetach).toHaveBeenCalledTimes(1);
  });

  it('completes startup sweep continuation delivery over a 1-lease ProviderFactory shared with TaskGraphContinuationDeliverer without deadlocking (Astra Round 4 M5)', async () => {
    let activeLeases = 0;
    let maxLeases = 0;
    const waiters: Array<() => void> = [];
    const savedMessages: string[] = [];

    const oneLeaseFactory: ProviderFactory = {
      CreateProvider: async () => {
        if (activeLeases >= 1) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              reject(new Error('1-lease pool deadlock during startup recovery continuation delivery'));
            }, 250);
            waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        activeLeases += 1;
        maxLeases = Math.max(maxLeases, activeLeases);
        return {
          Entities: [],
          GetEntityObject: async () => ({
            ID: 'detail-1',
            ConversationID: 'conv-1',
            BranchID: null,
            UserID: 'u-1',
            Role: 'AI',
            Status: 'In-Progress',
            HiddenToUser: false,
            Message: '',
            NewRecord: vi.fn(),
            MarkServerAuthoredReply: vi.fn(),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
              savedMessages.push('saved');
              return true;
            }),
          }),
        } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async () => {
        activeLeases -= 1;
        const next = waiters.shift();
        if (next) next();
      },
    };

    const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Admin', Email: 'admin@test.local', IsActive: true });
    const deliverer = new TaskGraphContinuationDeliverer(oneLeaseFactory, user);
    const dispatcher = new TaskGraphDispatcher(
      oneLeaseFactory,
      { RunAgentForTask: async () => ({ Success: true }) },
      user,
      { InstanceID: 'test-m5-server-1lease' },
      deliverer,
    );

    const internal = dispatcher as unknown as {
      findActiveGraphIDs: () => Promise<string[]>;
      claimContinuation: () => Promise<boolean>;
      propagateAndRollupGraph: (
        provider: IMetadataProvider,
        parentID: string,
        pendingDeliveries?: unknown[],
      ) => Promise<undefined>;
      deliverContinuation: (
        provider: IMetadataProvider,
        parent: Record<string, unknown>,
        graph: { nodes: unknown[]; edges: unknown[]; entityById: Map<string, Record<string, unknown>>; parentMetadata?: Record<string, unknown> },
        submitterCancelled: boolean,
        pendingDeliveries?: unknown[],
      ) => Promise<boolean>;
      sweepUnsettledGraphs: (windowHours: number) => Promise<void>;
    };

    internal.findActiveGraphIDs = async () => ['graph-m5-server'];
    internal.claimContinuation = async () => true;
    internal.propagateAndRollupGraph = async (provider, _parentID, pendingDeliveries) => {
      const parent = {
        ID: 'graph-m5-server',
        Name: 'Server Startup Sweep',
        ConversationDetailID: 'detail-1',
        InputPayload: JSON.stringify({ continuation: 'message', submittedByUserID: null, reinvokeDepth: 0 }),
        Status: 'Complete',
        CompletedAt: new Date(),
        SecurityEnvelope: null,
      };
      await internal.deliverContinuation(
        provider,
        parent,
        { nodes: [], edges: [], entityById: new Map(), parentMetadata: { recordsTaint: true } },
        false,
        pendingDeliveries,
      );
      return undefined;
    };

    await internal.sweepUnsettledGraphs(24);

    // Reply detail save + originating detail completion note save, both under a 1-lease pool without deadlocking
    expect(savedMessages).toHaveLength(2);
    expect(maxLeases).toBe(1);
    expect(activeLeases).toBe(0);
  });
});
