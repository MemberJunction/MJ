import { describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider, type TenantContext } from '@memberjunction/core';
import { ShutdownRegistry } from '@memberjunction/global';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { TaskClaimStore, type HeartbeatOutcome } from '../TaskClaimStore.js';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher.js';
import { EnvelopeWithCallerTenantContext } from '../task-security.js';
import {
  CombineTaskGraphObservers,
  WorkflowEnrollmentTaskGraphObserver,
} from '../WorkflowEnrollmentTaskGraphObserver.js';
import type {
  ProviderFactory,
  TaskAgentRunner,
  TaskContinuationDeliverer,
  TaskContinuationParams,
  TaskGraphFrame,
  TaskGraphObserver,
} from '../types.js';

function createTestUser(): UserInfo {
  return new UserInfo(undefined, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'System',
    Email: 'system@memberjunction.org',
    FirstName: 'System',
    LastName: 'User',
    IsActive: true,
    UserRoles: [],
  });
}

const noopAgentRunner: TaskAgentRunner = {
  RunAgentForTask: async () => ({
    Success: true,
    ErrorMessage: undefined,
    OutputPayload: null,
    AgentRunID: '22222222-2222-4222-8222-222222222222',
  }),
};

describe('TaskGraphDispatcher & WorkflowEnrollmentTaskGraphObserver hardening (M28, M29, M30, M32)', () => {
  it('Stop() during pending Start() probe cancels reconciliation/sweep/timers and awaits observer.Drain() (M32)', async () => {
    let releaseProbe: () => void = () => undefined;
    const probeGate = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    let releaseDrain: () => void = () => undefined;
    const drainGate = new Promise<void>((resolve) => {
      releaseDrain = resolve;
    });

    let probeStarted = false;
    let createCount = 0;
    const factory: ProviderFactory = {
      CreateProvider: async () => {
        createCount += 1;
        probeStarted = true;
        await probeGate;
        return {} as IMetadataProvider;
      },
      ReleaseProvider: vi.fn(async () => undefined),
    };

    let drainCalled = false;
    let drainResolved = false;
    const observer: TaskGraphObserver = {
      OnFrame: () => undefined,
      Drain: async () => {
        drainCalled = true;
        await drainGate;
        drainResolved = true;
      },
    };

    const dispatcher = new TaskGraphDispatcher(
      factory,
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-stop-during-start', PollIntervalSeconds: 60 },
      undefined,
      observer,
    );

    const startPromise = dispatcher.Start();
    // Wait until CreateProvider inside probeClaimPermission has been entered
    while (!probeStarted) {
      await new Promise((r) => setTimeout(r, 5));
    }

    const stopPromise = dispatcher.Stop();
    expect(dispatcher.IsRunning).toBe(false);

    releaseProbe();
    await startPromise;

    // Drain should now be running and blocking Stop()
    while (!drainCalled) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(drainResolved).toBe(false);

    releaseDrain();
    await stopPromise;
    expect(drainResolved).toBe(true);
    // Only the probe provider was created — reconciliation & unsettled sweep never ran!
    expect(createCount).toBe(1);
  });

  it('sync-throwing ReleaseProvider never jams dispatcher activePasses or breaks WorkflowEnrollmentTaskGraphObserver chain (M30)', async () => {
    let released = 0;
    const throwingFactory: ProviderFactory = {
      CreateProvider: async () => ({} as IMetadataProvider),
      ReleaseProvider: () => {
        released += 1;
        throw new Error('sync release boom');
      },
    };

    const observer = new WorkflowEnrollmentTaskGraphObserver(throwingFactory, createTestUser());
    const combined = CombineTaskGraphObservers(observer);
    expect(combined).toBeDefined();

    // Emit two frames on the same graph; even if ReleaseProvider throws synchronously, the chain
    // must recover and process the second frame cleanly and Drain() must settle without rejecting.
    combined?.OnFrame({
      Kind: 'TaskStarted',
      ParentTaskID: '33333333-3333-4333-8333-333333333333',
      OwnerUserID: '11111111-1111-4111-8111-111111111111',
      TaskID: '44444444-4444-4444-8444-444444444444',
      TaskName: 'Step 1',
      Status: 'In Progress',
    });
    combined?.OnFrame({
      Kind: 'TaskStarted',
      ParentTaskID: '33333333-3333-4333-8333-333333333333',
      OwnerUserID: '11111111-1111-4111-8111-111111111111',
      TaskID: '55555555-5555-4555-8555-555555555555',
      TaskName: 'Step 2',
      Status: 'In Progress',
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(combined?.Drain?.()).resolves.toBeUndefined();
    } finally {
      errSpy.mockRestore();
    }
    expect(released).toBeGreaterThanOrEqual(2);
  });

  it('releases failed task provider BEFORE acquiring failureProvider under a 1-slot pool (M29) and stops heartbeat cleanly (M28)', async () => {
    let activeProviders = 0;
    let maxConcurrentProviders = 0;
    const heartbeatCalls: number[] = [];

    const singleSlotFactory: ProviderFactory = {
      CreateProvider: async () => {
        activeProviders += 1;
        maxConcurrentProviders = Math.max(maxConcurrentProviders, activeProviders);
        if (activeProviders > 1) {
          throw new Error('1-slot pool exhausted: concurrent provider acquired before prior release');
        }
        return {
          Entities: [],
          GetEntityObject: async () => {
            throw new Error('forced task load failure');
          },
        } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async () => {
        activeProviders -= 1;
      },
    };

    const dispatcher = new TaskGraphDispatcher(
      singleSlotFactory,
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-single-slot' },
    );

    // Stub internal claim store HeartbeatWithOutcome + CompleteClaimed so we verify provider ordering & heartbeat quiescence directly.
    const internal = dispatcher as unknown as {
      claims: {
        HeartbeatWithOutcome: (provider: IMetadataProvider, taskID: string, user: UserInfo) => Promise<HeartbeatOutcome>;
        CompleteClaimed: (
          provider: IMetadataProvider,
          taskID: string,
          outcome: { Status: string; ErrorMessage?: string },
          user: UserInfo,
        ) => Promise<boolean>;
      };
      executeClaimed: (taskID: string) => Promise<void>;
    };
    internal.claims.HeartbeatWithOutcome = async () => {
      heartbeatCalls.push(Date.now());
      return 'extended';
    };
    const completeClaimedSpy = vi.spyOn(internal.claims, 'CompleteClaimed').mockResolvedValue(true);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await internal.executeClaimed('66666666-6666-4666-8666-666666666666');
    } finally {
      errSpy.mockRestore();
    }

    expect(maxConcurrentProviders).toBe(1);
    expect(activeProviders).toBe(0);
    expect(completeClaimedSpy).toHaveBeenCalledTimes(1);
    // Heartbeat must not fire after executeTask settled
    const countAtEnd = heartbeatCalls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(heartbeatCalls.length).toBe(countAtEnd);
  });

  it('invalidates superseded Start() generations across overlapping Start -> Stop -> Start and catches synchronous observer Drain throws (Astra Round 2 M20/L4)', async () => {
    let releaseFirstProbe!: () => void;
    let createCalls = 0;
    const factory: ProviderFactory = {
      CreateProvider: async () => {
        createCalls += 1;
        if (createCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstProbe = resolve;
          });
        }
        return {
          Entities: [],
          RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async () => undefined,
    };

    const syncThrowingObserver = {
      OnFrame: () => undefined,
      Drain: (): Promise<void> => {
        throw new Error('synchronous observer drain boom');
      },
    };

    const dispatcher = new TaskGraphDispatcher(
      factory,
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-gen-overlap', PollIntervalSeconds: 60, ReconciliationIntervalSeconds: 60 },
      undefined,
      syncThrowingObserver,
    );

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const firstStart = dispatcher.Start();
      // Wait for CreateProvider #1 to be entered
      await new Promise((r) => setTimeout(r, 15));
      const stopPromise = dispatcher.Stop();
      releaseFirstProbe();
      await stopPromise;
      await firstStart;

      // Second Start() succeeds cleanly after Stop(), then final Stop() catches sync observer Drain throw
      await dispatcher.Start();
      expect(dispatcher.IsRunning).toBe(true);
      await expect(dispatcher.Stop()).resolves.toBeUndefined();
      expect(dispatcher.IsRunning).toBe(false);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('stops and drains an active in-flight heartbeat BEFORE CompleteClaimed on the success path (Astra Round 2 M21)', async () => {
    const events: string[] = [];
    let releaseHeartbeat!: () => void;
    let heartbeatStarted!: () => void;
    const hbStartedPromise = new Promise<void>((resolve) => {
      heartbeatStarted = resolve;
    });

    const factory: ProviderFactory = {
      CreateProvider: async () =>
        ({
          Entities: [],
          Dialect: new PostgreSQLDialect(),
          RunView: async () => ({ Success: true, Results: [] }),
        }) as unknown as IMetadataProvider,
      ReleaseProvider: async () => undefined,
    };

    const observerFrames: Array<{ Kind: string; ClaimEvent?: string }> = [];
    const dispatcher = new TaskGraphDispatcher(
      factory,
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-hb-drain', HeartbeatIntervalSeconds: 0.01 },
      undefined,
      {
        OnFrame: (frame: TaskGraphFrame) => {
          observerFrames.push(frame as { Kind: string; ClaimEvent?: string });
        },
      },
    );

    const internal = dispatcher as unknown as {
      running: boolean;
      claims: {
        HeartbeatWithOutcome: (provider: IMetadataProvider, taskID: string, user: UserInfo) => Promise<HeartbeatOutcome>;
        CompleteClaimed: (provider: IMetadataProvider, taskID: string, outcome: object, user: UserInfo) => Promise<boolean>;
      };
      governance: {
        RecordNodeSettlementAndEvaluate: () => Promise<void>;
      };
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; Output: { ok: boolean } }>;
      buildAttemptAccounting: () => Promise<{
        ShouldPersistGovernanceMetrics: boolean;
        CumulativeCostUsd: number;
        CumulativeTokensUsed: number;
        CumulativeCostEvents: unknown[];
        ShouldPersistAttempts: boolean;
        UpdatedAttempts: unknown[];
        PriorPromptRunIDs: string[];
        PriorAgentRunIDs: string[];
      }>;
      executeClaimed: (candidate: {
        taskId: string;
        taskEntity: { ID: string; Name: string; ParentID: string | null; InputPayload: string | null; Configuration: string | null };
      }) => Promise<void>;
    };

    internal.running = true;
    internal.resolveOwner = async () => null;
    internal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    internal.buildAttemptAccounting = async () => ({
      ShouldPersistGovernanceMetrics: false,
      CumulativeCostUsd: 0,
      CumulativeTokensUsed: 0,
      CumulativeCostEvents: [],
      ShouldPersistAttempts: false,
      UpdatedAttempts: [],
      PriorPromptRunIDs: [],
      PriorAgentRunIDs: [],
    });
    internal.claims.HeartbeatWithOutcome = async () => {
      events.push('hb-start');
      heartbeatStarted();
      await new Promise<void>((resolve) => {
        releaseHeartbeat = resolve;
      });
      events.push('hb-end');
      return 'lost'; // even if claim returned lost, heartbeatStopped suppresses false heartbeat-lost
    };
    internal.claims.CompleteClaimed = async () => {
      events.push('complete-claimed');
      return true;
    };
    internal.governance.RecordNodeSettlementAndEvaluate = async () => {
      events.push('governance-settle');
    };
    internal.runTaskBody = async () => {
      await hbStartedPromise;
      // Release heartbeat shortly after runTaskBody finishes so executeClaimed must drain it BEFORE CompleteClaimed
      setTimeout(() => releaseHeartbeat(), 15);
      return { Success: true, Output: { ok: true } };
    };

    await internal.executeClaimed({
      taskId: '77777777-7777-4777-8777-777777777777',
      taskEntity: {
        ID: '77777777-7777-4777-8777-777777777777',
        Name: 'Success Step',
        ParentID: null,
        InputPayload: '{}',
        Configuration: null,
      },
    });

    expect(events).toEqual(['hb-start', 'hb-end', 'complete-claimed', 'governance-settle']);
    expect(observerFrames.some((f) => f.ClaimEvent === 'heartbeat-lost')).toBe(false);
  });

  it('keeps renewing live task leases during graceful Stop() drain and scopes retirement per generation after restart (Astra Round 3 H8/H9)', async () => {
    const hbTicksByTask: Record<string, number> = { t1: 0, t2: 0 };
    let releaseTask1!: () => void;
    let releaseTask2!: () => void;
    const factory: ProviderFactory = {
      CreateProvider: async () =>
        ({
          Entities: [],
          Dialect: new PostgreSQLDialect(),
          RunView: async () => ({ Success: true, Results: [] }),
        }) as unknown as IMetadataProvider,
      ReleaseProvider: async () => undefined,
    };

    const dispatcher = new TaskGraphDispatcher(factory, noopAgentRunner, createTestUser(), {
      InstanceID: 'test-h8-h9',
      HeartbeatIntervalSeconds: 0.015,
      PollIntervalSeconds: 60,
      ReconciliationIntervalSeconds: 60,
    });
    const internal = dispatcher as unknown as {
      lifecycleGeneration: number;
      purgedBeforeGeneration: number;
      inFlight: Set<string>;
      claims: {
        HeartbeatWithOutcome: (p: IMetadataProvider, taskID: string, user: UserInfo) => Promise<HeartbeatOutcome>;
        CompleteClaimed: () => Promise<boolean>;
      };
      governance: { RecordNodeSettlementAndEvaluate: () => Promise<void> };
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      buildAttemptAccounting: () => Promise<Record<string, unknown>>;
      runTaskBody: (task: { ID: string }) => Promise<{ Success: boolean; Output: { ok: boolean } }>;
      executeClaimed: (candidate: {
        taskId: string;
        taskEntity: { ID: string; Name: string; ParentID: string | null; InputPayload: string | null; Configuration: string | null };
      }, pre?: unknown, gen?: number) => Promise<void>;
    };
    internal.resolveOwner = async () => null;
    internal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    internal.buildAttemptAccounting = async () => ({
      ShouldPersistGovernanceMetrics: false,
      CumulativeCostUsd: 0,
      CumulativeTokensUsed: 0,
      CumulativeCostEvents: [],
      ShouldPersistAttempts: false,
      UpdatedAttempts: [],
      PriorPromptRunIDs: [],
      PriorAgentRunIDs: [],
    });
    internal.claims.CompleteClaimed = async () => true;
    internal.governance.RecordNodeSettlementAndEvaluate = async () => undefined;
    internal.claims.HeartbeatWithOutcome = async (_p, taskID) => {
      hbTicksByTask[taskID] = (hbTicksByTask[taskID] ?? 0) + 1;
      return 'extended';
    };
    internal.runTaskBody = async (task) => {
      if (task.ID === 't1') {
        await new Promise<void>((r) => { releaseTask1 = r; });
      } else {
        await new Promise<void>((r) => { releaseTask2 = r; });
      }
      return { Success: true, Output: { ok: true } };
    };

    // Start generation 1 and launch t1
    await dispatcher.Start();
    const gen1 = internal.lifecycleGeneration;
    internal.inFlight.add('t1');
    const t1Promise = internal.executeClaimed({
      taskId: 't1',
      taskEntity: { ID: 't1', Name: 'Drain Task', ParentID: null, InputPayload: '{}', Configuration: null },
    }, undefined, gen1).finally(() => internal.inFlight.delete('t1'));

    // Begin graceful Stop() — H8: while draining, t1 MUST continue heartbeating!
    await new Promise((r) => setTimeout(r, 25));
    const stopPromise = dispatcher.Stop();
    const ticksWhenStopStarted = hbTicksByTask.t1;
    await new Promise((r) => setTimeout(r, 55));
    expect(hbTicksByTask.t1).toBeGreaterThan(ticksWhenStopStarted);

    // Simulate H9: retire generation 1 (as if drain timed out while t1 still in-flight),
    // restart to generation 2 while t1 is STILL in-flight, and verify t2 heartbeats cleanly!
    internal.purgedBeforeGeneration = gen1;
    releaseTask1();
    await t1Promise;
    await stopPromise;

    await dispatcher.Start();
    const gen2 = internal.lifecycleGeneration;
    expect(gen2).toBeGreaterThan(gen1);
    internal.inFlight.add('t2');
    const t2Promise = internal.executeClaimed({
      taskId: 't2',
      taskEntity: { ID: 't2', Name: 'Post-Restart Task', ParentID: null, InputPayload: '{}', Configuration: null },
    }, undefined, gen2).finally(() => internal.inFlight.delete('t2'));

    await new Promise((r) => setTimeout(r, 55));
    expect(hbTicksByTask.t2).toBeGreaterThan(0);

    releaseTask2();
    await t2Promise;
    await dispatcher.Stop();
  });

  it('invalidates queued Start() during ShutdownRegistry.ShutdownAll and releases failed provider before draining blocked heartbeat (Astra Round 3 M5/M6)', async () => {
    ShutdownRegistry.Instance.ResetForTests();
    let releaseProbe!: () => void;
    const factory: ProviderFactory = {
      CreateProvider: async () => {
        await new Promise<void>((r) => { releaseProbe = r; });
        return { Entities: [], RunView: async () => ({ Success: true, Results: [] }) } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async () => undefined,
    };

    const dispatcher = new TaskGraphDispatcher(factory, noopAgentRunner, createTestUser(), {
      InstanceID: 'test-m5',
      PollIntervalSeconds: 60,
      ReconciliationIntervalSeconds: 60,
    });
    const firstStart = dispatcher.Start();
    await new Promise((r) => setTimeout(r, 10));
    const stop1 = dispatcher.Stop();
    // Queue a Start() behind stop1, THEN trigger global shutdown
    const queuedStart = dispatcher.Start();
    const globalShutdown = ShutdownRegistry.Instance.ShutdownAll();
    releaseProbe();
    await Promise.all([firstStart, stop1, queuedStart, globalShutdown]);

    expect(dispatcher.IsRunning).toBe(false);
    ShutdownRegistry.Instance.ResetForTests();

    // M6: 1-connection pool where heartbeat waits for provider release before completing
    let releaseBlockedHeartbeat!: () => void;
    let heartbeatEntered!: () => void;
    const hbEnteredP = new Promise<void>((r) => { heartbeatEntered = r; });
    let providerReleased = false;
    const m6Events: string[] = [];
    const m6Factory: ProviderFactory = {
      CreateProvider: async () => ({ Entities: [], RunView: async () => ({ Success: true, Results: [] }) }) as unknown as IMetadataProvider,
      ReleaseProvider: async () => {
        if (!providerReleased) {
          providerReleased = true;
          m6Events.push('provider-released');
          releaseBlockedHeartbeat();
        }
      },
    };
    const m6Dispatcher = new TaskGraphDispatcher(m6Factory, noopAgentRunner, createTestUser(), {
      InstanceID: 'test-m6',
      HeartbeatIntervalSeconds: 0.01,
    });
    const m6Internal = m6Dispatcher as unknown as {
      claims: {
        HeartbeatWithOutcome: () => Promise<HeartbeatOutcome>;
        CompleteClaimed: () => Promise<boolean>;
      };
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<never>;
      executeClaimed: (candidate: {
        taskId: string;
        taskEntity: { ID: string; Name: string; ParentID: string | null; InputPayload: string | null; Configuration: string | null };
      }) => Promise<void>;
    };
    m6Internal.resolveOwner = async () => null;
    m6Internal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    m6Internal.claims.HeartbeatWithOutcome = async () => {
      m6Events.push('hb-blocked');
      heartbeatEntered();
      await new Promise<void>((r) => { releaseBlockedHeartbeat = r; });
      m6Events.push('hb-unblocked');
      return 'extended';
    };
    m6Internal.claims.CompleteClaimed = async () => {
      m6Events.push('failure-persisted');
      return true;
    };
    m6Internal.runTaskBody = async () => {
      await hbEnteredP;
      throw new Error('runner boom while holding connection');
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await m6Internal.executeClaimed({
        taskId: '88888888-8888-4888-8888-888888888888',
        taskEntity: { ID: '88888888-8888-4888-8888-888888888888', Name: 'M6', ParentID: null, InputPayload: '{}', Configuration: null },
      });
    } finally {
      errSpy.mockRestore();
    }
    expect(m6Events).toEqual(['hb-blocked', 'provider-released', 'hb-unblocked', 'failure-persisted']);
  });

  it('carries CallerTenantContext in EnvelopeWithCallerTenantContext and compares PG TIMESTAMPTZ claims against NOW() (Astra Round 3 H1/M7)', async () => {
    interface ExtendedTenantContext extends TenantContext {
      OrganizationID: string;
    }
    const user = createTestUser();
    const tenantContext: ExtendedTenantContext = {
      TenantID: '99999999-9999-4999-8999-999999999999',
      Source: 'header',
      OrganizationID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    };
    user.TenantContext = tenantContext;

    const merged = EnvelopeWithCallerTenantContext(undefined, user);
    expect('Envelope' in merged && merged.Envelope?.CallerTenantContext?.TenantID).toBe('99999999-9999-4999-8999-999999999999');

    // M7: PostgreSQL ReleaseExpiredClaims uses NOW() (TIMESTAMPTZ), SQL Server keeps GETUTCDATE()
    const pgFilters: string[] = [];
    const pgProvider = {
      Dialect: new PostgreSQLDialect(),
      RunView: async (params: { ExtraFilter?: string }) => {
        pgFilters.push(params.ExtraFilter ?? '');
        return { Success: true, Results: [] };
      },
    } as unknown as IMetadataProvider;
    const store = new TaskClaimStore('inst-m7', 60);
    await store.ReleaseExpiredClaims(pgProvider, user);
    expect(pgFilters[0]).toContain('ClaimExpiresAt < NOW()');
    expect(pgFilters[0]).not.toContain("AT TIME ZONE 'UTC'");

    const ssFilters: string[] = [];
    const ssProvider = {
      Dialect: new SQLServerDialect(),
      RunView: async (params: { ExtraFilter?: string }) => {
        ssFilters.push(params.ExtraFilter ?? '');
        return { Success: true, Results: [] };
      },
    } as unknown as IMetadataProvider;
    await store.ReleaseExpiredClaims(ssProvider, user);
    expect(ssFilters[0]).toContain('ClaimExpiresAt < GETUTCDATE()');
  });

  it('skips execution and gives the claim back when a delayed TryClaim resolves after Stop() (Astra Round 3 M4)', async () => {
    let releaseTryClaim!: () => void;
    let tryClaimEntered!: () => void;
    const tryClaimEnteredP = new Promise<void>((r) => { tryClaimEntered = r; });

    const factory: ProviderFactory = {
      CreateProvider: async () =>
        ({
          Entities: [],
          Dialect: new PostgreSQLDialect(),
          RunView: async () => ({
            Success: true,
            Results: [
              { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'DelayedClaim', ParentID: null, InputPayload: '{}', Configuration: null },
            ],
          }),
        }) as unknown as IMetadataProvider,
      ReleaseProvider: async () => undefined,
    };

    const dispatcher = new TaskGraphDispatcher(factory, noopAgentRunner, createTestUser(), {
      InstanceID: 'test-m4',
      PollIntervalSeconds: 60,
      ReconciliationIntervalSeconds: 60,
    });

    const executed: string[] = [];
    const internal = dispatcher as unknown as {
      running: boolean;
      propagateAndRollup: () => Promise<Map<string, unknown>>;
      findClaimableTasks: () => Promise<{
        tasks: Array<{ taskId: string; taskEntity: { ID: string; Name: string; ParentID: string | null; InputPayload: string | null; Configuration: string | null } }>;
        stats: Map<string, { eligible: number; held: number }>;
      }>;
      claims: {
        TryClaim: () => Promise<boolean>;
        ReleaseUnstartedClaim: (provider: IMetadataProvider, taskID: string) => Promise<boolean>;
      };
      executeClaimed: (taskId: string) => Promise<void>;
      pollOnce: () => Promise<void>;
    };
    internal.propagateAndRollup = async () => new Map();
    internal.findClaimableTasks = async () => ({
      tasks: [
        {
          taskId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          taskEntity: { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'DelayedClaim', ParentID: null, InputPayload: '{}', Configuration: null },
        },
      ],
      stats: new Map<string, { eligible: number; held: number }>(),
    });
    internal.claims.TryClaim = async () => {
      tryClaimEntered();
      await new Promise<void>((r) => { releaseTryClaim = r; });
      return true;
    };
    internal.executeClaimed = async (taskId) => {
      executed.push(taskId);
    };
    const released: string[] = [];
    internal.claims.ReleaseUnstartedClaim = async (_provider, taskID) => {
      await new Promise((r) => setTimeout(r, 40));
      released.push(taskID);
      return true;
    };

    internal.running = true;
    const pollPromise = internal.pollOnce();
    await tryClaimEnteredP;
    const stopPromise = dispatcher.Stop();
    // TryClaim resolves AFTER Stop() has transitioned running=false and incremented stopSeq
    releaseTryClaim();
    await stopPromise;
    // Stop() waited for the release, so nothing of this instance is left on the task.
    expect(released).toEqual(['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
    await pollPromise;
    expect(executed).toEqual([]);
  });

  // ── Astra Round 4 regressions (H3, H4, M4, M5, L5, L6) ─────────────────────

  it.each([true, false])('guards settlement, retired=%s (Astra Round 4 H3/H4)', async (retired) => {
    const row = {
      ID: 't',
      Load: async () => true,
      InputPayload: '{}',
      Status: 'In Progress',
      ClaimedBy: 'x',
    };
    const CreateProvider = vi.fn().mockResolvedValue({
      GetEntityObject: async () => row,
    });
    const d = new TaskGraphDispatcher(
      { CreateProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'x' },
    );
    const runTaskBody = vi.fn().mockResolvedValue({ Paused: true });
    Object.assign(d, {
      purgedBeforeGeneration: retired ? 1 : 0,
      resolveOwner: async () => null,
      loadDependencies: async () => ({}),
      runTaskBody,
      saveWithRuntimeAuthority: async () => true,
    });
    let live = false;
    const dInternal = d as unknown as {
      governance: Record<string, unknown>;
      heartbeats: Map<string, { handle: ReturnType<typeof setInterval>; generation: number }>;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    Object.assign(dInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => {
        live = dInternal.heartbeats.size > 0;
        return null;
      },
    });
    await dInternal.executeClaimed('t', undefined, 1);
    if (retired) {
      expect(runTaskBody).not.toHaveBeenCalled();
    } else {
      expect(live).toBe(true);
    }
  });

  it('aborts retired execution immediately after delayed CreateProvider without emitting TaskStarted or running body, and releases provider (Astra Round 4 H3/L5)', async () => {
    vi.useFakeTimers();
    try {
      let releaseCreateProvider!: () => void;
      const createProviderStarted = new Promise<void>((resolve) => {
        // resolved synchronously inside CreateProvider
        resolve();
      });
      let createEntered = false;
      const emittedFrames: TaskGraphFrame[] = [];
      const releasedProviders: IMetadataProvider[] = [];
      const fakeProvider = {
        GetEntityObject: vi.fn().mockResolvedValue({
          ID: 't-h3-delay',
          Name: 'Delayed Task',
          ParentID: null,
          Load: async () => true,
          InputPayload: '{}',
          Status: 'In Progress',
          ClaimedBy: 'inst-h3',
        }),
      } as unknown as IMetadataProvider;

      let createCount = 0;
      const factory: ProviderFactory = {
        CreateProvider: async () => {
          createEntered = true;
          createCount += 1;
          if (createCount === 1) {
            await new Promise<void>((resolve) => {
              releaseCreateProvider = resolve;
            });
          }
          return fakeProvider;
        },
        ReleaseProvider: async (p) => {
          releasedProviders.push(p);
        },
      };

      const dispatcher = new TaskGraphDispatcher(
        factory,
        noopAgentRunner,
        createTestUser(),
        { InstanceID: 'inst-h3', PollIntervalSeconds: 60, ReconciliationIntervalSeconds: 60 },
        undefined,
        { OnFrame: (frame) => emittedFrames.push(frame) },
      );

      const runTaskBody = vi.fn().mockResolvedValue({ Success: true });
      const dInternal = dispatcher as unknown as {
        running: boolean;
        lifecycleGeneration: number;
        inFlight: Set<string>;
        resolveOwner: () => Promise<string | null>;
        loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
        runTaskBody: typeof runTaskBody;
        executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
      };
      dInternal.running = true;
      dInternal.lifecycleGeneration = 1;
      dInternal.resolveOwner = async () => null;
      dInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
      dInternal.runTaskBody = runTaskBody;

      dInternal.inFlight.add('t-h3-delay');
      const execPromise = dInternal.executeClaimed('t-h3-delay', undefined, 1).finally(() => {
        dInternal.inFlight.delete('t-h3-delay');
      });
      await createProviderStarted;
      expect(createEntered).toBe(true);

      // Stop() and advance fake timers past the actual 30s STOP_DRAIN_TIMEOUT_MS deadline
      const stopPromise = dispatcher.Stop();
      await vi.advanceTimersByTimeAsync(30_100);
      await stopPromise;

      // Now CreateProvider resolves AFTER generation 1 was retired
      releaseCreateProvider();
      await execPromise;

      expect(runTaskBody).not.toHaveBeenCalled();
      expect(emittedFrames.some((f) => f.Kind === 'TaskStarted')).toBe(false);
      expect(releasedProviders).toEqual([fakeProvider]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts before runTaskBody when claim ownership is lost during async loadDependencies (Astra Round 4 H3)', async () => {
    const row = {
      ID: 't-h3-lost',
      Name: 'Reclaimed During Hydration',
      ParentID: null,
      InputPayload: '{}',
      Status: 'In Progress',
      ClaimedBy: 'inst-h3-owner',
      Load: vi.fn().mockResolvedValue(true),
    };
    const releasedProviders: IMetadataProvider[] = [];
    const provider = {
      GetEntityObject: vi.fn().mockResolvedValue(row),
    } as unknown as IMetadataProvider;
    const dispatcher = new TaskGraphDispatcher(
      {
        CreateProvider: async () => provider,
        ReleaseProvider: async (p) => {
          releasedProviders.push(p);
        },
      },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-h3-owner' },
    );

    const runTaskBody = vi.fn().mockResolvedValue({ Success: true });
    const dInternal = dispatcher as unknown as {
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: typeof runTaskBody;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    dInternal.resolveOwner = async () => null;
    dInternal.loadDependencies = async () => {
      // Peer worker reclaimed the row while dependencies were loading
      row.ClaimedBy = 'peer-worker-2';
      return { Outputs: new Map(), Upstream: [] };
    };
    dInternal.runTaskBody = runTaskBody;

    await dInternal.executeClaimed('t-h3-lost', undefined, 1);

    expect(runTaskBody).not.toHaveBeenCalled();
    expect(releasedProviders).toEqual([provider]);
  });

  it('refuses stale Pending save on pause when claim is lost during async accounting, and keeps heartbeat live during retry accounting (Astra Round 4 H4)', async () => {
    // Part A: Pause path loses claim during ResolveOrRecoverNodeSettlementMetrics -> must NOT save Pending
    const pauseRow = {
      ID: 't-h4-pause',
      Name: 'Paused Loop',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-h4' as string | null,
      ClaimExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const saveSpy = vi.fn().mockResolvedValue(true);
    const pauseDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => ({ GetEntityObject: async () => pauseRow }) as unknown as IMetadataProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-h4' },
    );
    const pauseInternal = pauseDispatcher as unknown as {
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; Paused: boolean }>;
      saveWithRuntimeAuthority: typeof saveSpy;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    pauseInternal.resolveOwner = async () => null;
    pauseInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    pauseInternal.runTaskBody = async () => ({ Success: false, Paused: true });
    pauseInternal.saveWithRuntimeAuthority = saveSpy;
    Object.assign(pauseInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => {
        // Another worker reclaimed the task during pause accounting!
        pauseRow.ClaimedBy = 'newer-worker';
        return null;
      },
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await pauseInternal.executeClaimed('t-h4-pause', undefined, 1);
    } finally {
      errSpy.mockRestore();
    }
    expect(saveSpy).not.toHaveBeenCalled();
    expect(pauseRow.Status).toBe('In Progress');
    expect(pauseRow.ClaimedBy).toBe('newer-worker');

    // Part B: Retry path keeps heartbeat alive during async retry accounting and drains before TryScheduleRetry
    let heartbeatAliveDuringRetryGovernance = false;
    let heartbeatAliveAtTryScheduleRetry = true;
    const retryRow = {
      ID: 't-h4-retry',
      Name: 'Retryable Action',
      ParentID: null,
      InputPayload: '{}',
      Configuration: JSON.stringify({ policy: { retryCount: 2 } }),
      Status: 'In Progress',
      ClaimedBy: 'inst-h4',
      AttemptCount: 0,
      PromptID: 'prompt-1',
      ActionID: null,
      AgentID: null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const retryDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => ({ GetEntityObject: async () => retryRow }) as unknown as IMetadataProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-h4' },
    );
    const retryInternal = retryDispatcher as unknown as {
      heartbeats: Map<string, { handle: ReturnType<typeof setInterval>; generation: number }>;
      governance: Record<string, unknown>;
      claims: { TryScheduleRetry: ReturnType<typeof vi.fn> };
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; ErrorMessage: string }>;
      saveWithRuntimeAuthority: () => Promise<boolean>;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    retryInternal.resolveOwner = async () => null;
    retryInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    retryInternal.runTaskBody = async () => ({ Success: false, ErrorMessage: 'transient 503' });
    retryInternal.saveWithRuntimeAuthority = async () => true;
    Object.assign(retryInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
      RecordAttemptAndEvaluate: async () => {
        heartbeatAliveDuringRetryGovernance = retryInternal.heartbeats.size > 0;
      },
    });
    retryInternal.claims.TryScheduleRetry = vi.fn().mockImplementation(async () => {
      heartbeatAliveAtTryScheduleRetry = retryInternal.heartbeats.size > 0;
      return true;
    });

    await retryInternal.executeClaimed('t-h4-retry', undefined, 1);

    expect(heartbeatAliveDuringRetryGovernance).toBe(true);
    expect(heartbeatAliveAtTryScheduleRetry).toBe(false);
    expect(retryInternal.claims.TryScheduleRetry).toHaveBeenCalledTimes(1);
    expect(retryInternal.heartbeats.size).toBe(0);

    // Part C: Transactional SQL-capable provider runs spTaskGraphHeartbeat guard inside transaction before pause Save
    const txEvents: string[] = [];
    const sqlPauseRow = {
      ID: 't-h4-sql-pause',
      Name: 'SQL Paused Loop',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-h4',
      ClaimExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const sqlSaveSpy = vi.fn(async () => {
      txEvents.push('save');
      return true;
    });
    const sqlProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => {
        txEvents.push('tx-begin');
        return {
          Commit: async () => { txEvents.push('tx-commit'); },
          Rollback: async () => { txEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          txEvents.push('atomic-heartbeat-guard');
          return [{ AffectedRows: 0 }]; // Claim lost atomically!
        }
        return [];
      }),
      GetEntityObject: async () => sqlPauseRow,
    } as unknown as IMetadataProvider;

    const sqlDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => sqlProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-h4' },
    );
    const sqlInternal = sqlDispatcher as unknown as {
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; Paused: boolean }>;
      saveWithRuntimeAuthority: typeof sqlSaveSpy;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    sqlInternal.resolveOwner = async () => null;
    sqlInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    sqlInternal.runTaskBody = async () => ({ Success: false, Paused: true });
    sqlInternal.saveWithRuntimeAuthority = sqlSaveSpy;
    Object.assign(sqlInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });

    const errSpy2 = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await sqlInternal.executeClaimed('t-h4-sql-pause', undefined, 1);
    } finally {
      errSpy2.mockRestore();
    }
    expect(sqlSaveSpy).not.toHaveBeenCalled();
    expect(txEvents).toEqual(['tx-begin', 'atomic-heartbeat-guard', 'tx-commit']);
  });

  it('prevents a pre-stop candidate scan resolving after restart from claiming stale candidates or clearing the new generation polling flag (Astra Round 4 M4)', async () => {
    vi.useFakeTimers();
    try {
      let releaseOldScan!: () => void;
      let releaseNewScan!: () => void;
      let scanCall = 0;

      const factory: ProviderFactory = {
        CreateProvider: async () =>
          ({
            Entities: [],
            Dialect: new PostgreSQLDialect(),
            RunView: async () => ({ Success: true, Results: [] }),
          }) as unknown as IMetadataProvider,
        ReleaseProvider: async () => undefined,
      };

      const dispatcher = new TaskGraphDispatcher(factory, noopAgentRunner, createTestUser(), {
        InstanceID: 'test-m4-restart',
        PollIntervalSeconds: 60,
        ReconciliationIntervalSeconds: 60,
      });

      const claimedTaskIds: string[] = [];
      const internal = dispatcher as unknown as {
        polling: boolean;
        running: boolean;
        lifecycleGeneration: number;
        propagateAndRollup: () => Promise<unknown[]>;
        findClaimableTasks: () => Promise<{
          tasks: Array<{ taskId: string; taskEntity: { ID: string; Name: string; ParentID: string | null; InputPayload: string | null; Configuration: string | null } }>;
          stats: Map<string, { eligible: number; held: number }>;
        }>;
        claims: { TryClaim: (p: IMetadataProvider, taskID: string) => Promise<boolean> };
        executeClaimed: () => Promise<void>;
        pollOnce: () => Promise<void>;
        Reconcile: () => Promise<void>;
        sweepUnsettledGraphs: () => Promise<void>;
      };

      internal.Reconcile = async () => undefined;
      internal.sweepUnsettledGraphs = async () => undefined;
      internal.propagateAndRollup = async () => [];
      internal.executeClaimed = async () => undefined;
      internal.claims.TryClaim = vi.fn(async (_p, taskID) => {
        claimedTaskIds.push(taskID);
        return true;
      });
      internal.findClaimableTasks = async () => {
        scanCall += 1;
        if (scanCall === 1) {
          await new Promise<void>((resolve) => {
            releaseOldScan = resolve;
          });
          return {
            tasks: [
              {
                taskId: 'stale-gen1-task',
                taskEntity: { ID: 'stale-gen1-task', Name: 'Stale Gen1', ParentID: null, InputPayload: '{}', Configuration: null },
              },
            ],
            stats: new Map(),
          };
        }
        await new Promise<void>((resolve) => {
          releaseNewScan = resolve;
        });
        return { tasks: [], stats: new Map() };
      };

      // Start generation 1 and kick off poll #1 (blocks inside findClaimableTasks)
      internal.running = true;
      internal.lifecycleGeneration = 1;
      const oldPollPromise = internal.pollOnce();
      await Promise.resolve();
      await Promise.resolve();
      expect(scanCall).toBe(1);

      // Stop() times out draining while oldPoll is still stuck in findClaimableTasks
      const stopPromise = dispatcher.Stop();
      await vi.advanceTimersByTimeAsync(30_100);
      await stopPromise;

      // Restart to generation 2 — Start() kicks a fresh poll #2 that blocks in findClaimableTasks
      const startPromise = dispatcher.Start();
      await Promise.resolve();
      await startPromise;
      // Wait for poll #2 from Kick() to enter findClaimableTasks
      for (let i = 0; i < 10 && scanCall < 2; i++) {
        await Promise.resolve();
      }
      expect(scanCall).toBe(2);
      expect(internal.polling).toBe(true);

      // Now generation 1's stale scan resolves while generation 2's poll is STILL active!
      releaseOldScan();
      await oldPollPromise;

      // Stale pass MUST NOT claim stale candidates AND MUST NOT clear generation 2's polling flag!
      expect(claimedTaskIds).toEqual([]);
      expect(internal.polling).toBe(true);

      // Cleanly finish generation 2's poll and Stop
      releaseNewScan();
      for (let i = 0; i < 10 && internal.polling; i++) {
        await Promise.resolve();
      }
      expect(internal.polling).toBe(false);
      await dispatcher.Stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases sweep provider BEFORE executing continuation delivery so a 1-lease ProviderFactory never deadlocks (Astra Round 4 M5)', async () => {
    let activeLeases = 0;
    let maxLeases = 0;
    const waiters: Array<() => void> = [];

    const oneLeaseFactory: ProviderFactory = {
      CreateProvider: async () => {
        if (activeLeases >= 1) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              reject(new Error('1-lease factory deadlock: second lease requested before first was released'));
            }, 250);
            waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        activeLeases += 1;
        maxLeases = Math.max(maxLeases, activeLeases);
        return { Entities: [] } as unknown as IMetadataProvider;
      },
      ReleaseProvider: async () => {
        activeLeases -= 1;
        const next = waiters.shift();
        if (next) next();
      },
    };

    const delivered: TaskContinuationParams[] = [];
    const deliverer: TaskContinuationDeliverer = {
      PostMessage: async (params) => {
        const deliveryProvider = await oneLeaseFactory.CreateProvider();
        try {
          delivered.push(params);
        } finally {
          await oneLeaseFactory.ReleaseProvider?.(deliveryProvider);
        }
      },
    };

    const dispatcher = new TaskGraphDispatcher(
      oneLeaseFactory,
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-m5-1lease' },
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

    internal.findActiveGraphIDs = async () => ['graph-m5'];
    internal.claimContinuation = async () => true;
    internal.propagateAndRollupGraph = async (provider, _parentID, pendingDeliveries) => {
      const parent = {
        ID: 'graph-m5',
        Name: 'Startup Sweep Workflow',
        ConversationDetailID: 'detail-m5',
        InputPayload: JSON.stringify({ continuation: 'message', submittedByUserID: 'u-1', reinvokeDepth: 0 }),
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

    expect(delivered).toHaveLength(1);
    expect(delivered[0].ParentTaskID).toBe('graph-m5');
    expect(maxLeases).toBe(1);
    expect(activeLeases).toBe(0);
  });

  it('probes SQL Server claim permissions via typed capability guard without throwing on non-SQL providers (Astra Round 4 L6)', async () => {
    const bareProvider = { Entities: [] } as unknown as IMetadataProvider;
    const executeSQL = vi.fn().mockResolvedValue([{ permission_name: 'EXECUTE' }]);
    const sqlServerProvider = {
      Entities: [],
      PlatformKey: 'sqlserver',
      MJCoreSchemaName: '__mj',
      ExecuteSQL: executeSQL,
    } as unknown as IMetadataProvider;

    let releaseCount = 0;
    const bareDispatcher = new TaskGraphDispatcher(
      {
        CreateProvider: async () => bareProvider,
        ReleaseProvider: async () => { releaseCount += 1; },
      },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-l6-bare' },
    );
    await (bareDispatcher as unknown as { probeClaimPermission: () => Promise<void> }).probeClaimPermission();
    expect(releaseCount).toBe(1);

    const sqlDispatcher = new TaskGraphDispatcher(
      {
        CreateProvider: async () => sqlServerProvider,
        ReleaseProvider: async () => { releaseCount += 1; },
      },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'test-l6-sql' },
    );
    await (sqlDispatcher as unknown as { probeClaimPermission: () => Promise<void> }).probeClaimPermission();
    expect(executeSQL).toHaveBeenCalledTimes(1);
    expect(releaseCount).toBe(2);
  });

  // ── Opus Round 5 High #4 regressions (heartbeat transient error vs genuine claim loss) ────

  it('keeps claim alive and persists loop cursor on pause after a transient spTaskGraphHeartbeat SQL error followed by a successful renewal (Opus Round 5 High #4)', async () => {
    let hbCallCount = 0;
    let firstHbFailed!: () => void;
    let secondHbSucceeded!: () => void;
    const firstHbFailedP = new Promise<void>((r) => { firstHbFailed = r; });
    const secondHbSucceededP = new Promise<void>((r) => { secondHbSucceeded = r; });
    const txEvents: string[] = [];

    const pauseRow = {
      ID: 't-r5-loop-pause',
      Name: 'Long Loop Step',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-pause' as string | null,
      ClaimExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const saveSpy = vi.fn(async () => {
      txEvents.push('save');
      return true;
    });
    const sqlProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => {
        txEvents.push('tx-begin');
        return {
          Commit: async () => { txEvents.push('tx-commit'); },
          Rollback: async () => { txEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          hbCallCount += 1;
          if (hbCallCount === 1) {
            firstHbFailed();
            throw new Error('deadlock detected (40P01)');
          }
          if (hbCallCount === 2) {
            secondHbSucceeded();
          }
          return [{ AffectedRows: 1 }];
        }
        return [];
      }),
      GetEntityObject: async () => pauseRow,
    } as unknown as IMetadataProvider;

    const emittedFrames: Array<{ Kind: string; ClaimEvent?: string }> = [];
    const dispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => sqlProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-pause', HeartbeatIntervalSeconds: 0.01 },
      undefined,
      {
        OnFrame: (frame: TaskGraphFrame) => {
          emittedFrames.push(frame as { Kind: string; ClaimEvent?: string });
        },
      },
    );

    const internal = dispatcher as unknown as {
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{
        Success: boolean;
        Paused: boolean;
        LoopCursorState: {
          Cursor: { CompletedIterations: number };
          LivePayload: Record<string, unknown>;
          IterationTrace: unknown[];
          AccumulatedCostUsd: number;
          AccumulatedTokensUsed: number;
          IsOutputTainted: boolean;
          UpdatedAtMs: number;
        };
      }>;
      saveWithRuntimeAuthority: typeof saveSpy;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    internal.resolveOwner = async () => null;
    internal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    internal.saveWithRuntimeAuthority = saveSpy;
    Object.assign(internal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });
    internal.runTaskBody = async () => {
      await firstHbFailedP;
      await secondHbSucceededP;
      return {
        Success: false,
        Paused: true,
        LoopCursorState: {
          Cursor: { CompletedIterations: 4 },
          LivePayload: { cursorIndex: 4 },
          IterationTrace: [],
          AccumulatedCostUsd: 0.02,
          AccumulatedTokensUsed: 150,
          IsOutputTainted: false,
          UpdatedAtMs: 1_700_000_000_000,
        },
      };
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await internal.executeClaimed('t-r5-loop-pause', undefined, 1);
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }

    expect(hbCallCount).toBeGreaterThanOrEqual(3); // 1 transient error + 1 extended tick + 1 in-tx ownership check
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(pauseRow.Status).toBe('Pending');
    expect(pauseRow.ClaimedBy).toBeNull();
    expect(pauseRow.Configuration).not.toBeNull();
    const savedConfig = JSON.parse(pauseRow.Configuration ?? '{}') as {
      runtime?: { loopCursor?: { Cursor?: { CompletedIterations?: number } } };
    };
    expect(savedConfig.runtime?.loopCursor?.Cursor?.CompletedIterations).toBe(4);
    expect(txEvents).toEqual(['tx-begin', 'save', 'tx-commit']);
    expect(emittedFrames.some((f) => f.ClaimEvent === 'heartbeat-lost')).toBe(false);
  });

  it('schedules retry after a transient spTaskGraphHeartbeat SQL error during a failed step (Opus Round 5 High #4)', async () => {
    let hbCallCount = 0;
    let firstHbFailed!: () => void;
    const firstHbFailedP = new Promise<void>((r) => { firstHbFailed = r; });
    let retryScheduledCalls = 0;
    let completeClaimedCalls = 0;

    const retryRow = {
      ID: 't-r5-retry-step',
      Name: 'Retryable Prompt Step',
      ParentID: null,
      InputPayload: '{}',
      Configuration: JSON.stringify({ policy: { retryCount: 2 } }),
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-retry',
      AttemptCount: 0,
      PromptID: 'prompt-r5-1',
      ActionID: null,
      AgentID: null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const sqlProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => ({
        Commit: async () => undefined,
        Rollback: async () => undefined,
      }),
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          hbCallCount += 1;
          if (hbCallCount === 1) {
            firstHbFailed();
            throw new Error('canceling statement due to statement timeout');
          }
          return [{ AffectedRows: 1 }];
        }
        if (sql.includes('spTaskGraphScheduleRetry')) {
          retryScheduledCalls += 1;
          return [{ AffectedRows: 1 }];
        }
        if (sql.includes('spTaskGraphCompleteClaimed')) {
          completeClaimedCalls += 1;
          return [{ AffectedRows: 1 }];
        }
        return [];
      }),
      GetEntityObject: async () => retryRow,
    } as unknown as IMetadataProvider;

    const emittedFrames: Array<{ Kind: string; ClaimEvent?: string }> = [];
    const dispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => sqlProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-retry', HeartbeatIntervalSeconds: 0.01 },
      undefined,
      {
        OnFrame: (frame: TaskGraphFrame) => {
          emittedFrames.push(frame as { Kind: string; ClaimEvent?: string });
        },
      },
    );

    const internal = dispatcher as unknown as {
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; ErrorMessage: string }>;
      saveWithRuntimeAuthority: () => Promise<boolean>;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    internal.resolveOwner = async () => null;
    internal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    internal.saveWithRuntimeAuthority = async () => true;
    Object.assign(internal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
      RecordAttemptAndEvaluate: async () => undefined,
    });
    internal.runTaskBody = async () => {
      await firstHbFailedP;
      // Allow the failed heartbeat promise's .then('error') handler to settle while the step is still running
      await new Promise((r) => setTimeout(r, 5));
      return { Success: false, ErrorMessage: 'upstream 503' };
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await internal.executeClaimed('t-r5-retry-step', undefined, 1);
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }

    expect(retryScheduledCalls).toBe(1);
    expect(completeClaimedCalls).toBe(0);
    expect(emittedFrames.some((f) => f.ClaimEvent === 'retry-scheduled')).toBe(true);
    expect(emittedFrames.some((f) => f.ClaimEvent === 'heartbeat-lost')).toBe(false);
  });

  it('latches claimLost, stops further heartbeat ticks, and refuses stale pause and retry saves on genuine 0-row spTaskGraphHeartbeat loss (Opus Round 5 High #4)', async () => {
    // Subcase A: Pause path
    let pauseHbCalls = 0;
    let pauseFirstLost!: () => void;
    const pauseFirstLostP = new Promise<void>((r) => { pauseFirstLost = r; });
    const pauseSaveSpy = vi.fn().mockResolvedValue(true);
    const pauseFrames: Array<{ Kind: string; ClaimEvent?: string }> = [];

    const pauseRow = {
      ID: 't-r5-genuine-lost-pause',
      Name: 'Lost Pause Step',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-lost' as string | null,
      ClaimExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const pauseProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          pauseHbCalls += 1;
          pauseFirstLost();
          return [{ AffectedRows: 0 }]; // Genuine lost claim!
        }
        return [];
      }),
      GetEntityObject: async () => pauseRow,
    } as unknown as IMetadataProvider;

    const pauseDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => pauseProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-lost', HeartbeatIntervalSeconds: 0.01 },
      undefined,
      {
        OnFrame: (frame: TaskGraphFrame) => {
          pauseFrames.push(frame as { Kind: string; ClaimEvent?: string });
        },
      },
    );
    const pauseInternal = pauseDispatcher as unknown as {
      heartbeats: Map<string, { handle: ReturnType<typeof setInterval>; generation: number }>;
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; Paused: boolean }>;
      saveWithRuntimeAuthority: typeof pauseSaveSpy;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    pauseInternal.resolveOwner = async () => null;
    pauseInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    pauseInternal.saveWithRuntimeAuthority = pauseSaveSpy;
    Object.assign(pauseInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });
    let heartbeatsActiveAfterLost = true;
    pauseInternal.runTaskBody = async () => {
      await pauseFirstLostP;
      // Wait across multiple heartbeat intervals to verify renewing stopped immediately on 'lost'
      await new Promise((r) => setTimeout(r, 45));
      heartbeatsActiveAfterLost = pauseInternal.heartbeats.size > 0;
      return { Success: false, Paused: true };
    };

    // Subcase B: Retry path
    let retryHbCalls = 0;
    let retryFirstLost!: () => void;
    const retryFirstLostP = new Promise<void>((r) => { retryFirstLost = r; });
    let retryScheduleCalls = 0;
    let retryCompleteCalls = 0;
    const retrySaveSpy = vi.fn().mockResolvedValue(true);

    const retryRow = {
      ID: 't-r5-genuine-lost-retry',
      Name: 'Lost Retry Step',
      ParentID: null,
      InputPayload: '{}',
      Configuration: JSON.stringify({ policy: { retryCount: 2 } }),
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-lost',
      AttemptCount: 0,
      PromptID: 'prompt-r5-lost',
      ActionID: null,
      AgentID: null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const retryProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          retryHbCalls += 1;
          retryFirstLost();
          return [{ AffectedRows: 0 }]; // Genuine lost claim!
        }
        if (sql.includes('spTaskGraphScheduleRetry')) {
          retryScheduleCalls += 1;
          return [{ AffectedRows: 1 }];
        }
        if (sql.includes('spTaskGraphCompleteClaimed')) {
          retryCompleteCalls += 1;
          return [{ AffectedRows: 1 }];
        }
        return [];
      }),
      GetEntityObject: async () => retryRow,
    } as unknown as IMetadataProvider;

    const retryDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => retryProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-lost', HeartbeatIntervalSeconds: 0.01 },
    );
    const retryInternal = retryDispatcher as unknown as {
      governance: Record<string, unknown>;
      resolveOwner: () => Promise<string | null>;
      loadDependencies: () => Promise<{ Outputs: Map<string, unknown>; Upstream: unknown[] }>;
      runTaskBody: () => Promise<{ Success: boolean; ErrorMessage: string }>;
      saveWithRuntimeAuthority: typeof retrySaveSpy;
      executeClaimed: (taskID: string, prehydrated?: undefined, authorizedGeneration?: number) => Promise<void>;
    };
    retryInternal.resolveOwner = async () => null;
    retryInternal.loadDependencies = async () => ({ Outputs: new Map(), Upstream: [] });
    retryInternal.saveWithRuntimeAuthority = retrySaveSpy;
    Object.assign(retryInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
      RecordAttemptAndEvaluate: async () => undefined,
    });
    retryInternal.runTaskBody = async () => {
      await retryFirstLostP;
      await new Promise((r) => setTimeout(r, 45));
      return { Success: false, ErrorMessage: 'transient 503' };
    };

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await pauseInternal.executeClaimed('t-r5-genuine-lost-pause', undefined, 1);
      await retryInternal.executeClaimed('t-r5-genuine-lost-retry', undefined, 1);
    } finally {
      errSpy.mockRestore();
    }

    expect(pauseHbCalls).toBe(1);
    expect(heartbeatsActiveAfterLost).toBe(false);
    expect(pauseSaveSpy).not.toHaveBeenCalled();
    expect(pauseFrames.filter((f) => f.ClaimEvent === 'heartbeat-lost')).toHaveLength(1);

    expect(retryHbCalls).toBe(1);
    expect(retrySaveSpy).not.toHaveBeenCalled();
    expect(retryScheduleCalls).toBe(0);
    expect(retryCompleteCalls).toBe(0);
  });

  it('rolls back transaction and throws on transient spTaskGraphHeartbeat SQL error inside pause and retry transactions instead of misclassifying as lost claim (Opus Round 5 High #4)', async () => {
    const pauseTxEvents: string[] = [];
    const pauseRow = {
      ID: 't-r5-tx-pause-err',
      Name: 'Paused TX Error',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-tx',
      Load: vi.fn().mockResolvedValue(true),
    };
    const pauseSaveSpy = vi.fn().mockResolvedValue(true);
    const pauseProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => {
        pauseTxEvents.push('tx-begin');
        return {
          Commit: async () => { pauseTxEvents.push('tx-commit'); },
          Rollback: async () => { pauseTxEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          pauseTxEvents.push('atomic-heartbeat-guard');
          throw new Error('could not serialize access due to concurrent update (40001)');
        }
        return [];
      }),
      GetEntityObject: async () => pauseRow,
    } as unknown as IMetadataProvider;

    const pauseDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => pauseProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-tx' },
    );
    const pauseInternal = pauseDispatcher as unknown as {
      governance: Record<string, unknown>;
      saveWithRuntimeAuthority: typeof pauseSaveSpy;
      persistPausedLoopTask: (
        provider: IMetadataProvider,
        taskID: string,
        result: { Success: boolean; Paused: boolean },
      ) => Promise<void>;
    };
    pauseInternal.saveWithRuntimeAuthority = pauseSaveSpy;
    Object.assign(pauseInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });

    const retryTxEvents: string[] = [];
    const retryRow = {
      ID: 't-r5-tx-retry-err',
      Name: 'Retry TX Error',
      ParentID: null,
      InputPayload: '{}',
      Configuration: null as string | null,
      Status: 'In Progress',
      ClaimedBy: 'inst-r5-tx',
      Load: vi.fn().mockResolvedValue(true),
    };
    const retrySaveSpy = vi.fn().mockResolvedValue(true);
    const retryProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => {
        retryTxEvents.push('tx-begin');
        return {
          Commit: async () => { retryTxEvents.push('tx-commit'); },
          Rollback: async () => { retryTxEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          retryTxEvents.push('atomic-heartbeat-guard');
          throw new Error('deadlock detected (40P01)');
        }
        return [];
      }),
      GetEntityObject: async () => retryRow,
    } as unknown as IMetadataProvider;

    const retryDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => retryProvider },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r5-tx' },
    );
    const retryInternal = retryDispatcher as unknown as {
      saveWithRuntimeAuthority: typeof retrySaveSpy;
      persistAttemptRuntimeWhileClaimed: (
        provider: IMetadataProvider,
        task: typeof retryRow,
        updatedConfig: string,
      ) => Promise<boolean>;
    };
    retryInternal.saveWithRuntimeAuthority = retrySaveSpy;

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(
        pauseInternal.persistPausedLoopTask(pauseProvider, 't-r5-tx-pause-err', { Success: false, Paused: true }),
      ).rejects.toThrow(/40001|Transient SQL error/i);

      await expect(
        retryInternal.persistAttemptRuntimeWhileClaimed(retryProvider, retryRow, '{"runtime":{}}'),
      ).rejects.toThrow(/40P01|Transient SQL error/i);
    } finally {
      errSpy.mockRestore();
    }

    expect(pauseSaveSpy).not.toHaveBeenCalled();
    expect(pauseTxEvents).toEqual([
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
    ]);
    expect(retrySaveSpy).not.toHaveBeenCalled();
    expect(retryTxEvents).toEqual([
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
      'tx-begin', 'atomic-heartbeat-guard', 'tx-rollback',
    ]);
  });

  it('retries transient SQL error inside executeClaimed paused-loop transition and never writes Failed when transient errors exhaust retries (Opus Round 6 Med #2)', async () => {
    // Part 1: One transient 40P01 deadlock during executeClaimed -> persistPausedLoopTask retries
    // cleanly on attempt 2, persists Status='Pending' with the loop cursor saved, and NEVER writes Failed.
    const txEvents: string[] = [];
    let heartbeatAttempts = 0;
    const cursorState = { index: 4, completedKeys: ['a', 'b', 'c', 'd'] };
    const taskRow = {
      ID: 't-r6-pause-retry-1',
      Name: 'Paused Loop Step',
      ParentID: null as string | null,
      InputPayload: '{}',
      Configuration: JSON.stringify({ type: 'loop' }),
      Status: 'In Progress',
      ClaimedBy: 'inst-r6-pause',
      ClaimExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      AttemptCount: 0,
      NextAttemptAt: null as Date | null,
      AgentRunID: null as string | null,
      Load: vi.fn().mockResolvedValue(true),
    };
    const savedSnapshots: Array<{ Status: string; Configuration: string | null; ClaimedBy: string | null }> = [];
    const execProvider = {
      PlatformKey: 'postgresql',
      MJCoreSchemaName: '__mj',
      Dialect: new PostgreSQLDialect(),
      BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
      SupportsEntityTransactions: true,
      BeginEntityTransaction: async () => {
        txEvents.push('tx-begin');
        return {
          Commit: async () => { txEvents.push('tx-commit'); },
          Rollback: async () => { txEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          heartbeatAttempts += 1;
          txEvents.push(`heartbeat-${heartbeatAttempts}`);
          if (heartbeatAttempts === 1) {
            throw new Error('deadlock detected (40P01)');
          }
          return [{ AffectedRows: 1 }];
        }
        return [];
      }),
      GetEntityObject: async () => taskRow,
      RunView: async () => ({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;

    const dispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => execProvider, ReleaseProvider: async () => undefined },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r6-pause', HeartbeatIntervalSeconds: 3600 },
    );
    const internal = dispatcher as unknown as {
      governance: Record<string, unknown>;
      claims: { CompleteClaimed: (...args: unknown[]) => Promise<boolean> };
      saveWithRuntimeAuthority: (entity: typeof taskRow) => Promise<boolean>;
      runTaskBody: () => Promise<{ Success: boolean; Paused: boolean; LoopCursorState: typeof cursorState }>;
      resolveDependencies: () => Promise<{ Outputs: Record<string, unknown>; Upstream: unknown[] }>;
      executeClaimed: (taskID: string) => Promise<void>;
    };
    internal.saveWithRuntimeAuthority = vi.fn(async (entity: typeof taskRow) => {
      savedSnapshots.push({ Status: entity.Status, Configuration: entity.Configuration, ClaimedBy: entity.ClaimedBy });
      return true;
    });
    Object.assign(internal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });
    internal.resolveDependencies = async () => ({ Outputs: {}, Upstream: [] });
    internal.runTaskBody = async () => ({ Success: false, Paused: true, LoopCursorState: cursorState });
    const completeClaimedSpy = vi.spyOn(internal.claims, 'CompleteClaimed').mockResolvedValue(true);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await internal.executeClaimed('t-r6-pause-retry-1');
    } finally {
      errSpy.mockRestore();
    }

    expect(completeClaimedSpy).not.toHaveBeenCalled();
    expect(txEvents).toEqual([
      'tx-begin', 'heartbeat-1', 'tx-rollback',
      'tx-begin', 'heartbeat-2', 'tx-commit',
    ]);
    expect(savedSnapshots).toHaveLength(1);
    expect(savedSnapshots[0].Status).toBe('Pending');
    expect(savedSnapshots[0].ClaimedBy).toBeNull();
    expect(JSON.parse(savedSnapshots[0].Configuration ?? '{}').runtime?.loopCursor).toEqual(cursorState);

    // Part 2: If transient 40P01 persists across all 3 attempts during executeClaimed -> persistPausedLoopTask,
    // executeClaimed must leave the task In Progress for lease-expiry reclaim and NEVER call CompleteClaimed('Failed').
    const exhaustedTxEvents: string[] = [];
    const exhaustedRow = {
      ...taskRow,
      ID: 't-r6-pause-exhausted',
      Status: 'In Progress',
      ClaimedBy: 'inst-r6-pause',
      Load: vi.fn().mockResolvedValue(true),
    };
    const exhaustedProvider = {
      ...execProvider,
      BeginEntityTransaction: async () => {
        exhaustedTxEvents.push('tx-begin');
        return {
          Commit: async () => { exhaustedTxEvents.push('tx-commit'); },
          Rollback: async () => { exhaustedTxEvents.push('tx-rollback'); },
        };
      },
      ExecuteSQL: vi.fn(async (sql: string) => {
        if (sql.includes('spTaskGraphHeartbeat')) {
          exhaustedTxEvents.push('heartbeat-err');
          throw new Error('deadlock detected (40P01)');
        }
        return [];
      }),
      GetEntityObject: async () => exhaustedRow,
    } as unknown as IMetadataProvider;

    const exhaustedDispatcher = new TaskGraphDispatcher(
      { CreateProvider: async () => exhaustedProvider, ReleaseProvider: async () => undefined },
      noopAgentRunner,
      createTestUser(),
      { InstanceID: 'inst-r6-pause', HeartbeatIntervalSeconds: 3600 },
    );
    const exhaustedInternal = exhaustedDispatcher as unknown as typeof internal;
    const exhaustedSaveSpy = vi.fn().mockResolvedValue(true);
    exhaustedInternal.saveWithRuntimeAuthority = exhaustedSaveSpy;
    Object.assign(exhaustedInternal.governance, {
      ResolveOrRecoverNodeSettlementMetrics: async () => null,
    });
    exhaustedInternal.resolveDependencies = async () => ({ Outputs: {}, Upstream: [] });
    exhaustedInternal.runTaskBody = async () => ({ Success: false, Paused: true, LoopCursorState: cursorState });
    const exhaustedCompleteSpy = vi.spyOn(exhaustedInternal.claims, 'CompleteClaimed').mockResolvedValue(true);

    const errSpy2 = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await exhaustedInternal.executeClaimed('t-r6-pause-exhausted');
    } finally {
      errSpy2.mockRestore();
    }

    expect(exhaustedSaveSpy).not.toHaveBeenCalled();
    expect(exhaustedCompleteSpy).not.toHaveBeenCalled();
    expect(exhaustedTxEvents).toEqual([
      'tx-begin', 'heartbeat-err', 'tx-rollback',
      'tx-begin', 'heartbeat-err', 'tx-rollback',
      'tx-begin', 'heartbeat-err', 'tx-rollback',
    ]);
  });
});
