import { describe, it, expect, vi } from 'vitest';
import {
  MJAIPromptRunEntityExtended,
  type MJAIPromptEntityExtended,
  type MJAIModelEntityExtended,
  type AIPromptParams,
  type AIModelSelectionInfo,
} from '@memberjunction/ai-core-plus';
import {
  EntityInfo,
  EntitySaveOptions,
  UserInfo,
  WellKnownUserSource,
  type IEntityDataProvider,
  type IMetadataProvider,
} from '@memberjunction/core';
import { BaseModelRunner } from '../BaseModelRunner';

class FakePromptRun {
  public ID = '';
  public PromptID?: string;
  public ModelID?: string;
  public AgentID?: string;
  public Status?: string;
  public Cancelled?: boolean;
  public CacheHit?: boolean;
  public WasSelectedResult?: boolean;
  public RunAt?: Date;
  public CompletedAt?: Date;
  public ExecutionTimeMS?: number;
  public FailoverAttempts?: number;
  public FailoverErrors?: unknown;
  public FailoverDurations?: unknown;
  public TotalFailoverDuration?: number;
  public ParentID?: string;
  public RerunFromPromptRunID?: string;
  public TokensPrompt?: number;
  public TokensCompletion?: number;
  public TokensUsed?: number;
  public TokensCacheRead?: number;
  public TokensCacheWrite?: number;
  public TokensThinking?: number | null;
  public Cost?: number;
  public TotalCost?: number;
  public TokensPromptRollup?: number;
  public TokensCompletionRollup?: number;
  public TokensUsedRollup?: number;
  public TokensCacheReadRollup?: number;
  public TokensCacheWriteRollup?: number;
  public TokensThinkingRollup?: number | null;
  public Success?: boolean;
  public Result?: string;
  public LatestResult: { CompleteMessage: string } | null = null;
  public saveCount = 0;
  /** The row as each Save() wrote it: a copy of the fields at the moment of the save. */
  public savedRows: Array<Record<string, unknown>> = [];
  [k: string]: unknown;

  private static seq = 0;
  NewRecord(): boolean {
    this.ID = `fake-pr-${++FakePromptRun.seq}`;
    return true;
  }
  GetFieldByName(): null {
    return null;
  }
  async Save(): Promise<boolean> {
    this.saveCount++;
    const { savedRows, saveCount, LatestResult, ...row } = this;
    this.savedRows.push({ ...row });
    return true;
  }
}

interface LogErrorOptions {
  category?: string;
  metadata?: Record<string, unknown>;
  prompt?: MJAIPromptEntityExtended;
  model?: MJAIModelEntityExtended;
  severity?: 'warning' | 'error' | 'critical';
  maxErrorLength?: number;
}

class TestModelRunner extends BaseModelRunner {
  public loggedErrors: Array<{ error: Error | string; options?: LogErrorOptions }> = [];

  public override get RequiredModelType(): string {
    return 'LLM';
  }

  public invokeCreateRunRecord(
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    params: AIPromptParams,
    startTime: Date,
    vendorId?: string,
    modelSelectionInfo?: AIModelSelectionInfo,
    applyRequestFields?: (promptRun: MJAIPromptRunEntityExtended) => void
  ): Promise<MJAIPromptRunEntityExtended> {
    return this.CreateRunRecord(
      prompt,
      model,
      params,
      startTime,
      vendorId,
      modelSelectionInfo,
      applyRequestFields
    );
  }

  public invokeFinalizeRunRecord(
    promptRun: MJAIPromptRunEntityExtended,
    success: boolean,
    endTime: Date,
    executionTimeMS: number,
    applyResultFields: (promptRun: MJAIPromptRunEntityExtended) => void
  ): Promise<void> {
    return this.FinalizeRunRecord(promptRun, success, endTime, executionTimeMS, applyResultFields);
  }

  protected override logError(error: Error | string, options?: LogErrorOptions): void {
    this.loggedErrors.push({ error, options });
    super.logError(error, options);
  }
}

describe('BaseModelRunner run record lifecycle', () => {
  const createMockPrompt = (overrides: Partial<MJAIPromptEntityExtended> = {}): MJAIPromptEntityExtended =>
    ({
      ID: 'prompt-123',
      Name: 'Test Prompt',
      ...overrides,
    } as unknown as MJAIPromptEntityExtended);

  const createMockModel = (overrides: Partial<MJAIModelEntityExtended> = {}): MJAIModelEntityExtended =>
    ({
      ID: 'model-456',
      Name: 'Test Model',
      ModelVendors: [],
      ...overrides,
    } as unknown as MJAIModelEntityExtended);

  const createFakeProvider = (): IMetadataProvider => {
    return {
      GetEntityObject: vi.fn(async () => new FakePromptRun() as unknown),
    } as unknown as IMetadataProvider;
  };

  it('CreateRunRecord initializes the generic fields', async () => {
    const runner = new TestModelRunner();
    const prompt = createMockPrompt({ ID: 'prompt-abc' });
    const model = createMockModel({ ID: 'model-xyz' });
    const startTime = new Date('2026-03-15T12:00:00.000Z');
    const fakeProvider = createFakeProvider();

    const params: AIPromptParams = {
      prompt,
      agentId: 'agent-789',
      parentPromptRunId: 'parent-run-111',
      rerunFromPromptRunID: 'rerun-run-222',
      provider: fakeProvider,
    };

    const run = await runner.invokeCreateRunRecord(prompt, model, params, startTime);

    expect(run.PromptID).toBe('prompt-abc');
    expect(run.ModelID).toBe('model-xyz');
    expect(run.AgentID).toBe('agent-789');
    expect(run.Status).toBe('Running');
    expect(run.Cancelled).toBe(false);
    expect(run.CacheHit).toBe(false);
    expect(run.WasSelectedResult).toBe(false);
    expect(run.RunAt).toEqual(startTime);
    expect(run.OriginalModelID).toBe('model-xyz');
    expect(run.OriginalRequestStartTime).toEqual(startTime);
    expect(run.FailoverAttempts).toBe(0);
    expect(run.FailoverErrors).toBeNull();
    expect(run.FailoverDurations).toBeNull();
    expect(run.TotalFailoverDuration).toBe(0);
    expect(run.ParentID).toBe('parent-run-111');
    expect(run.RerunFromPromptRunID).toBe('rerun-run-222');

    await runner.WaitForPendingPromptRunSaves();
  });

  it('CreateRunRecord writes the run as the system user and attributes it to the context user (MJ#7634)', async () => {
    // A UI/Developer/Integration user may INSERT a standalone prompt run but the read filter hides it
    // (D50), so a save made as that user cannot read its row back and fails. The run is the platform's
    // own log: it is written as the system user, and UserID still names who ran the prompt.
    const runner = new TestModelRunner();
    const fakeProvider = createFakeProvider();
    const contextUser = new UserInfo(undefined, { ID: 'ui-user-1', Name: 'UI User', UserRoles: [] });
    const systemUser = new UserInfo(undefined, { ID: 'system-user-1', Name: 'System', UserRoles: [] });
    const getSystemUser = vi.spyOn(WellKnownUserSource.prototype, 'GetSystemUser').mockResolvedValue(systemUser);
    try {
      const run = await runner.invokeCreateRunRecord(
        createMockPrompt(),
        createMockModel(),
        { prompt: createMockPrompt(), provider: fakeProvider, contextUser },
        new Date()
      );
      await runner.WaitForPendingPromptRunSaves();

      expect(fakeProvider.GetEntityObject).toHaveBeenCalledWith('MJ: AI Prompt Runs', systemUser);
      expect(run.UserID).toBe('ui-user-1');
    } finally {
      getSystemUser.mockRestore();
    }
  });

  it('CreateRunRecord: the fields applyRequestFields sets are on the row the INSERT saves', async () => {
    const runner = new TestModelRunner();
    const fakeProvider = createFakeProvider();
    const applyRequestFields = vi.fn((promptRun: MJAIPromptRunEntityExtended) => {
      (promptRun as unknown as FakePromptRun)['CustomRequestHeader'] = 'chat-specific-val';
    });
    // The INSERT is queued fire-and-forget, then the caller's onPromptRunCreated is awaited. Here it
    // yields to the event loop, as real I/O would, so the INSERT has been written by the time it
    // returns: a callback moved past that await, or deferred by an await of its own, misses the row.
    const params: AIPromptParams = {
      prompt: createMockPrompt(),
      provider: fakeProvider,
      onPromptRunCreated: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    };

    const run = await runner.invokeCreateRunRecord(
      createMockPrompt(),
      createMockModel(),
      params,
      new Date(),
      undefined,
      undefined,
      applyRequestFields
    );
    await runner.WaitForPendingPromptRunSaves();

    expect(applyRequestFields).toHaveBeenCalledTimes(1);
    expect(applyRequestFields).toHaveBeenCalledWith(run);
    const insertedRow = (run as unknown as FakePromptRun).savedRows[0];
    expect(insertedRow).toBeDefined();
    expect(insertedRow['CustomRequestHeader']).toBe('chat-specific-val');
    // ...alongside the shared fields, in the same single INSERT.
    expect(insertedRow['Status']).toBe('Running');
    expect((run as unknown as FakePromptRun).saveCount).toBe(1);
  });

  it('FinalizeRunRecord sets timing and outcome before applyResultFields, then computes the rollups', async () => {
    const runner = new TestModelRunner();
    const fakeRun = new FakePromptRun() as unknown as MJAIPromptRunEntityExtended;
    const endTime = new Date('2026-03-15T12:05:00.000Z');
    const executionTimeMS = 1500;

    let seenByCallback: Record<string, unknown> = {};
    const applyResultFields = vi.fn((promptRun: MJAIPromptRunEntityExtended) => {
      seenByCallback = {
        CompletedAt: promptRun.CompletedAt,
        ExecutionTimeMS: promptRun.ExecutionTimeMS,
        Success: promptRun.Success,
        Status: promptRun.Status,
        TokensUsedRollup: promptRun.TokensUsedRollup,
      };
      promptRun.Result = 'Generated test output';
      promptRun.TokensPrompt = 250;
      promptRun.TokensCompletion = 75;
      promptRun.TokensUsed = 325;
      promptRun.TokensCacheRead = 40;
      promptRun.TokensCacheWrite = 10;
      promptRun.TokensThinking = 55;
      promptRun.Cost = 0.0015;
    });

    await runner.invokeFinalizeRunRecord(fakeRun, true, endTime, executionTimeMS, applyResultFields);
    await runner.WaitForPendingPromptRunSaves();

    expect(applyResultFields).toHaveBeenCalledTimes(1);
    // Timing and outcome are already on the row when the callback runs; the rollups are not yet.
    expect(seenByCallback).toEqual({
      CompletedAt: endTime,
      ExecutionTimeMS: 1500,
      Success: true,
      Status: 'Completed',
      TokensUsedRollup: undefined,
    });
    expect(fakeRun.CompletedAt).toEqual(endTime);
    expect(fakeRun.ExecutionTimeMS).toBe(1500);
    expect(fakeRun.Success).toBe(true);
    expect(fakeRun.Status).toBe('Completed');
    expect(fakeRun.Result).toBe('Generated test output');
    expect(fakeRun.TokensPromptRollup).toBe(250);
    expect(fakeRun.TokensCompletionRollup).toBe(75);
    expect(fakeRun.TokensUsedRollup).toBe(325);
    expect(fakeRun.TokensCacheReadRollup).toBe(40);
    expect(fakeRun.TokensCacheWriteRollup).toBe(10);
    expect(fakeRun.TokensThinkingRollup).toBe(55);
    expect(fakeRun.TotalCost).toBe(0.0015);
  });

  it('FinalizeRunRecord preserves null vs explicit 0 on TokensThinkingRollup without altering TokensUsed or TotalCost', async () => {
    const runner = new TestModelRunner();
    const nullRun = new FakePromptRun() as unknown as MJAIPromptRunEntityExtended;
    await runner.invokeFinalizeRunRecord(nullRun, true, new Date(), 100, (promptRun) => {
      promptRun.TokensPrompt = 100;
      promptRun.TokensCompletion = 50;
      promptRun.TokensUsed = 150;
      promptRun.TokensThinking = null;
      promptRun.Cost = 0.01;
    });
    await runner.WaitForPendingPromptRunSaves();
    expect(nullRun.TokensThinkingRollup).toBeNull();
    expect(nullRun.TokensCompletion).toBe(50);
    expect(nullRun.TokensUsed).toBe(150);
    expect(nullRun.TotalCost).toBe(0.01);

    const zeroRun = new FakePromptRun() as unknown as MJAIPromptRunEntityExtended;
    await runner.invokeFinalizeRunRecord(zeroRun, true, new Date(), 100, (promptRun) => {
      promptRun.TokensPrompt = 100;
      promptRun.TokensCompletion = 50;
      promptRun.TokensUsed = 150;
      promptRun.TokensThinking = 0;
      promptRun.Cost = 0.01;
    });
    await runner.WaitForPendingPromptRunSaves();
    expect(zeroRun.TokensThinkingRollup).toBe(0);
    expect(zeroRun.TokensCompletion).toBe(50);
    expect(zeroRun.TokensUsed).toBe(150);
    expect(zeroRun.TotalCost).toBe(0.01);
  });

  it('FinalizeRunRecord with success=false ends the row Failed, without the callback setting it', async () => {
    const runner = new TestModelRunner();
    const fakeRun = new FakePromptRun() as unknown as MJAIPromptRunEntityExtended;

    await runner.invokeFinalizeRunRecord(fakeRun, false, new Date(), 10, () => undefined);
    await runner.WaitForPendingPromptRunSaves();

    expect(fakeRun.Success).toBe(false);
    expect(fakeRun.Status).toBe('Failed');
    const updatedRow = (fakeRun as unknown as FakePromptRun).savedRows[0];
    expect(updatedRow['Status']).toBe('Failed');
    expect(updatedRow['Success']).toBe(false);
  });

  it('FinalizeRunRecord handles errors inside the update callback by logging to logError with category PromptRunUpdate without throwing', async () => {
    const runner = new TestModelRunner();
    const fakeRun = new FakePromptRun();
    fakeRun.ID = 'failed-run-999';
    const fakeRunEntity = fakeRun as unknown as MJAIPromptRunEntityExtended;
    const endTime = new Date();
    const executionTimeMS = 800;

    const errorToThrow = new Error('Database serialization boom');
    const applyResultFields = vi.fn(() => {
      throw errorToThrow;
    });

    // FinalizeRunRecord should NOT throw even if applyResultFields throws
    await expect(
      runner.invokeFinalizeRunRecord(fakeRunEntity, true, endTime, executionTimeMS, applyResultFields)
    ).resolves.not.toThrow();

    await runner.WaitForPendingPromptRunSaves();

    expect(applyResultFields).toHaveBeenCalledTimes(1);
    const logged = runner.loggedErrors.find(
      (entry) => entry.options?.category === 'PromptRunUpdate'
    );
    expect(logged).toBeDefined();
    expect(logged?.error).toBe(errorToThrow);
    expect(logged?.options?.metadata?.promptRunId).toBe('failed-run-999');
    // The outcome was written before the callback threw, so the row still leaves 'Running'.
    expect(fakeRunEntity.Status).toBe('Completed');
    expect(fakeRunEntity.Success).toBe(true);
    expect(fakeRunEntity.TokensUsedRollup).toBeUndefined();
  });

  it('FinalizeRunRecord keeps the TotalCost applyResultFields set when the run has no Cost of its own', async () => {
    const runner = new TestModelRunner();
    const run = reloadedCostColumns('run-with-descendant-cost');

    await runner.invokeFinalizeRunRecord(asPromptRun(run), true, new Date(), 10, (promptRun) => {
      promptRun.DescendantCost = 0.0007;
      promptRun.TotalCost = 0.0007;
    });
    await runner.WaitForPendingPromptRunSaves();

    expect(run.Cost).toBeNull();
    expect(run.TotalCost).toBe(0.0007);
  });

  it('FinalizeRunRecord sets TotalCost to Cost plus DescendantCost', async () => {
    const runner = new TestModelRunner();
    const run = reloadedCostColumns('run-with-both-costs');

    await runner.invokeFinalizeRunRecord(asPromptRun(run), true, new Date(), 10, (promptRun) => {
      promptRun.Cost = 0.0005;
      promptRun.DescendantCost = 0.0002;
    });
    await runner.WaitForPendingPromptRunSaves();

    expect(run.TotalCost).toBeCloseTo(0.0007, 10);
  });

  it('FinalizeRunRecord populates Status and token rollups synchronously in memory while INSERT is still in flight, and re-applies them after INSERT reload', async () => {
    const runner = new TestModelRunner();
    let releaseInsert!: () => void;
    const insertGate = new Promise<void>((resolve) => {
      releaseInsert = resolve;
    });

    const slowInsertRun = new FakePromptRun();
    slowInsertRun.Save = vi.fn(async (saveOptions?: { IgnoreDirtyState?: boolean }) => {
      slowInsertRun.saveCount++;
      if (!saveOptions?.IgnoreDirtyState) {
        await insertGate;
        // Simulate BaseEntity.finalizeSave reload reverting fields mutated while INSERT was in flight
        slowInsertRun.Status = 'Running';
        slowInsertRun.Success = undefined;
        slowInsertRun.Result = undefined;
        slowInsertRun.TokensPrompt = undefined;
        slowInsertRun.TokensCompletion = undefined;
        slowInsertRun.TokensUsed = undefined;
        slowInsertRun.TokensPromptRollup = undefined;
        slowInsertRun.TokensCompletionRollup = undefined;
        slowInsertRun.TokensUsedRollup = undefined;
        slowInsertRun.TotalCost = undefined;
      }
      const { savedRows, saveCount, LatestResult, ...row } = slowInsertRun;
      slowInsertRun.savedRows.push({ ...row });
      return true;
    });

    const provider: IMetadataProvider = {
      GetEntityObject: vi.fn(async () => slowInsertRun as unknown),
    } as unknown as IMetadataProvider;

    const run = await runner.invokeCreateRunRecord(
      createMockPrompt(),
      createMockModel(),
      { prompt: createMockPrompt(), provider },
      new Date('2026-03-15T12:00:00.000Z')
    );

    const endTime = new Date('2026-03-15T12:00:02.000Z');
    const applyResultFields = vi.fn((pr: MJAIPromptRunEntityExtended) => {
      pr.Result = 'immediate-result';
      pr.TokensPrompt = 120;
      pr.TokensCompletion = 80;
      pr.TokensUsed = 200;
      pr.Cost = 0.0042;
    });

    await runner.invokeFinalizeRunRecord(run, true, endTime, 2000, applyResultFields);

    // BEFORE the INSERT has resolved, callers reading result.promptRun (e.g., BaseAgent.calculateTokenStats)
    // must already see the finalized Status, rollups, and TotalCost in memory:
    expect(run.Status).toBe('Completed');
    expect(run.Success).toBe(true);
    expect(run.Result).toBe('immediate-result');
    expect(run.TokensPromptRollup).toBe(120);
    expect(run.TokensCompletionRollup).toBe(80);
    expect(run.TokensUsedRollup).toBe(200);
    expect(run.TotalCost).toBe(0.0042);
    expect(applyResultFields).toHaveBeenCalledTimes(1);

    // Now release the in-flight INSERT (which reloads/clobbers in-memory fields) and flush the queued UPDATE:
    releaseInsert();
    await runner.FlushPendingSaves();

    expect(slowInsertRun.saveCount).toBe(2);
    expect(applyResultFields).toHaveBeenCalledTimes(1); // still called only once!
    const updatedRow = slowInsertRun.savedRows[1];
    expect(updatedRow['Status']).toBe('Completed');
    expect(updatedRow['Success']).toBe(true);
    expect(updatedRow['Result']).toBe('immediate-result');
    expect(updatedRow['TokensPromptRollup']).toBe(120);
    expect(updatedRow['TokensCompletionRollup']).toBe(80);
    expect(updatedRow['TokensUsedRollup']).toBe(200);
    expect(updatedRow['TotalCost']).toBe(0.0042);
  });

  it('CreateRunRecord chains a child prompt run INSERT after its in-flight parent prompt run INSERT (FK_AIPromptRun_ParentID)', async () => {
    const runner = new TestModelRunner();
    const saveOrder: string[] = [];
    let releaseParentInsert!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParentInsert = resolve;
    });

    const parentRun = new FakePromptRun();
    parentRun.NewRecord = () => {
      parentRun.ID = '00000000-0000-4000-8000-000000000001';
      return true;
    };
    parentRun.Save = vi.fn(async () => {
      saveOrder.push('parent:start');
      await parentGate;
      (parentRun as Record<string, unknown>)['IsSaved'] = true;
      saveOrder.push('parent:end');
      return true;
    });

    const childRun = new FakePromptRun();
    childRun.NewRecord = () => {
      childRun.ID = '00000000-0000-4000-8000-000000000002';
      return true;
    };
    childRun.Save = vi.fn(async () => {
      saveOrder.push('child:start');
      saveOrder.push('child:end');
      return true;
    });

    const instances = [parentRun, childRun];
    const provider: IMetadataProvider = {
      GetEntityObject: vi.fn(async () => instances.shift() as unknown),
    } as unknown as IMetadataProvider;

    const prompt = createMockPrompt();
    const model = createMockModel();
    await runner.invokeCreateRunRecord(prompt, model, { prompt, provider }, new Date());
    await runner.invokeCreateRunRecord(
      prompt,
      model,
      { prompt, provider, parentPromptRunId: '00000000-0000-4000-8000-000000000001' },
      new Date()
    );

    // While parent INSERT is still in flight, child INSERT must not have started
    await new Promise((r) => setTimeout(r, 10));
    expect(saveOrder).toEqual(['parent:start']);

    releaseParentInsert();
    await runner.FlushPendingSaves();

    expect(saveOrder).toEqual(['parent:start', 'parent:end', 'child:start', 'child:end']);
  });

  it('removes prompt runs deterministically as soon as their INSERT settles (including failed INSERTs) without evicting concurrent in-flight runs', async () => {
    const runner = new TestModelRunner();
    const prompt = createMockPrompt();
    const model = createMockModel();

    // 1. Both succeeding and failing INSERTs clean themselves up to 0 once settled (even without FlushPendingSaves)
    let callIdx = 0;
    const settlingProvider: IMetadataProvider = {
      GetEntityObject: vi.fn(async () => {
        const idx = callIdx++;
        const run = new FakePromptRun();
        const baseSave = run.Save.bind(run);
        run.Save = async () => {
          if (idx % 2 === 1) {
            return false; // failed INSERT (IsSaved remains false)
          }
          const ok = await baseSave();
          (run as Record<string, unknown>)['IsSaved'] = ok;
          return ok;
        };
        return run as unknown;
      }),
    } as unknown as IMetadataProvider;

    for (let i = 0; i < 50; i++) {
      await runner.invokeCreateRunRecord(prompt, model, { prompt, provider: settlingProvider }, new Date());
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(runner.TrackedPromptRunCount).toBe(0);

    // 2. Genuinely concurrent in-flight parent runs (>256) are all retained until settled, then drop to 0
    const resolvers: Array<(ok: boolean) => void> = [];
    const concurrentProvider: IMetadataProvider = {
      GetEntityObject: vi.fn(async () => {
        const run = new FakePromptRun();
        run.Save = () => new Promise<boolean>((resolve) => resolvers.push(resolve));
        return run as unknown;
      }),
    } as unknown as IMetadataProvider;

    for (let i = 0; i < 300; i++) {
      await runner.invokeCreateRunRecord(prompt, model, { prompt, provider: concurrentProvider }, new Date());
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(resolvers).toHaveLength(300);
    expect(runner.TrackedPromptRunCount).toBe(300);

    for (const resolve of resolvers) {
      resolve(true);
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(runner.TrackedPromptRunCount).toBe(0);
  });

  it('FlushPendingSaves does not evict concurrent in-flight parent runs from _trackedPromptRunsById, preserving InsertAfter FK ordering', async () => {
    const runner = new TestModelRunner();
    const prompt = createMockPrompt();
    const model = createMockModel();

    let resolveRunA!: (ok: boolean) => void;
    let resolveRunB!: (ok: boolean) => void;
    const saveOrder: string[] = [];

    const makeDeferredProvider = (label: string, onSaveStart: (resolve: (ok: boolean) => void) => void): IMetadataProvider => ({
      GetEntityObject: vi.fn(async () => {
        const run = new FakePromptRun();
        run.Save = () =>
          new Promise<boolean>((resolve) => {
            saveOrder.push(`${label}:start`);
            onSaveStart((ok) => {
              (run as Record<string, unknown>)['IsSaved'] = ok;
              saveOrder.push(`${label}:end`);
              resolve(ok);
            });
          });
        return run as unknown;
      }),
    } as unknown as IMetadataProvider);

    const immediateProvider = (label: string): IMetadataProvider => ({
      GetEntityObject: vi.fn(async () => {
        const run = new FakePromptRun();
        run.Save = async () => {
          saveOrder.push(`${label}:start`);
          (run as Record<string, unknown>)['IsSaved'] = true;
          saveOrder.push(`${label}:end`);
          return true;
        };
        return run as unknown;
      }),
    } as unknown as IMetadataProvider);

    // 1. Start runA (queued & paused in flight).
    await runner.invokeCreateRunRecord(prompt, model, { prompt, provider: makeDeferredProvider('runA', (r) => { resolveRunA = r; }) }, new Date());
    await new Promise((r) => setTimeout(r, 0));

    // 2. Start FlushPendingSaves() — snapshots only runA.
    const flushPromise = runner.FlushPendingSaves();

    // 3. Concurrently start runB (queued & paused in flight while flush awaits runA).
    const runB = await runner.invokeCreateRunRecord(prompt, model, { prompt, provider: makeDeferredProvider('runB', (r) => { resolveRunB = r; }) }, new Date());
    await new Promise((r) => setTimeout(r, 0));

    // 4. Complete runA so flushPromise finishes while runB is STILL in flight.
    resolveRunA(true);
    await flushPromise;

    // runB must STILL be tracked in _trackedPromptRunsById until its own INSERT settles!
    expect(runner.TrackedPromptRunCount).toBe(1);

    // 5. Create childOfB referencing runB.ID — must chain via InsertAfter and wait for runB to finish.
    await runner.invokeCreateRunRecord(
      prompt,
      model,
      { prompt, parentPromptRunId: runB.ID, provider: immediateProvider('childOfB') },
      new Date(),
    );
    await new Promise((r) => setTimeout(r, 10));

    // childOfB must NOT have started saving while runB is still in flight.
    expect(saveOrder).not.toContain('childOfB:start');

    // 6. Now complete runB — childOfB must save strictly after runB completes.
    resolveRunB(true);
    await runner.FlushPendingSaves();

    expect(saveOrder.indexOf('runB:end')).toBeLessThan(saveOrder.indexOf('childOfB:start'));
    expect(runner.TrackedPromptRunCount).toBe(0);
  });

  describe('FinalizeRunRecord dirty baseline restoration with real MJAIPromptRunEntityExtended (P2)', () => {
    const createPromptRunEntityInfo = (): EntityInfo =>
      new EntityInfo({
        ID: '7c1c98d0-3978-4ce8-8e3f-c90301e59767',
        Name: 'MJ: AI Prompt Runs',
        SchemaName: '__mj',
        BaseTable: 'AIPromptRun',
        BaseView: 'vwAIPromptRuns',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        TrackRecordChanges: false,
        EntityPermissions: [
          {
            ID: 'ep-1',
            EntityID: '7c1c98d0-3978-4ce8-8e3f-c90301e59767',
            RoleID: 'role-admin-1',
            CanCreate: true,
            CanRead: true,
            CanUpdate: true,
            CanDelete: true,
          },
        ],
        EntityFields: [
          { ID: 'f-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, Sequence: 1 },
          { ID: 'f-2', Name: 'PromptID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
          { ID: 'f-3', Name: 'ModelID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
          { ID: 'f-4', Name: 'VendorID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 4 },
          { ID: 'f-5', Name: 'AgentID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 5 },
          { ID: 'f-6', Name: 'Status', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 6 },
          { ID: 'f-7', Name: 'Success', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true, Sequence: 7 },
          { ID: 'f-8', Name: 'Cancelled', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true, Sequence: 8 },
          { ID: 'f-9', Name: 'CacheHit', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true, Sequence: 9 },
          { ID: 'f-10', Name: 'WasSelectedResult', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true, Sequence: 10 },
          { ID: 'f-11', Name: 'RunAt', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 11 },
          { ID: 'f-12', Name: 'CompletedAt', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 12 },
          { ID: 'f-13', Name: 'ExecutionTimeMS', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 13 },
          { ID: 'f-14', Name: 'OriginalModelID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 14 },
          { ID: 'f-15', Name: 'OriginalRequestStartTime', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 15 },
          { ID: 'f-16', Name: 'FailoverAttempts', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 16 },
          { ID: 'f-17', Name: 'FailoverErrors', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 17 },
          { ID: 'f-18', Name: 'FailoverDurations', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 18 },
          { ID: 'f-19', Name: 'TotalFailoverDuration', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 19 },
          { ID: 'f-20', Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 20 },
          { ID: 'f-21', Name: 'RerunFromPromptRunID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true, Sequence: 21 },
          { ID: 'f-22', Name: 'TokensPrompt', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 22 },
          { ID: 'f-23', Name: 'TokensCompletion', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 23 },
          { ID: 'f-24', Name: 'TokensUsed', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 24 },
          { ID: 'f-25', Name: 'TokensCacheRead', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 25 },
          { ID: 'f-26', Name: 'TokensCacheWrite', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 26 },
          { ID: 'f-26b', Name: 'TokensThinking', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 26 },
          { ID: 'f-27', Name: 'TokensPromptRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 27 },
          { ID: 'f-28', Name: 'TokensCompletionRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 28 },
          { ID: 'f-29', Name: 'TokensUsedRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 29 },
          { ID: 'f-30', Name: 'TokensCacheReadRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 30 },
          { ID: 'f-31', Name: 'TokensCacheWriteRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 31 },
          { ID: 'f-31b', Name: 'TokensThinkingRollup', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 31 },
          { ID: 'f-32', Name: 'Cost', Type: 'decimal', AllowsNull: true, AllowUpdateAPI: true, Sequence: 32 },
          { ID: 'f-33', Name: 'DescendantCost', Type: 'decimal', AllowsNull: true, AllowUpdateAPI: true, Sequence: 33 },
          { ID: 'f-34', Name: 'TotalCost', Type: 'decimal', AllowsNull: true, AllowUpdateAPI: true, Sequence: 34 },
          { ID: 'f-35', Name: 'Result', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 35 },
          { ID: 'f-36', Name: 'RunType', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 36 },
          { ID: 'f-37', Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: false, Sequence: 37 },
          { ID: 'f-38', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: false, Sequence: 38 },
        ],
      });

    /**
     * Real MJAIPromptRunEntityExtended subclass mirroring MJAIPromptRunEntityServer.Save's exact
     * entry-time ShouldCalculateCost() guard (MJAIPromptRunEntityServer.server.ts:216,251-283).
     */
    class CostCalculatingPromptRunEntity extends MJAIPromptRunEntityExtended {
      public readonly CostChecks: Array<{ SaveIndex: number; ShouldCalculate: boolean; CompletedAtDirty: boolean }> = [];
      public SaveAttempts = 0;

      public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const idx = ++this.SaveAttempts;
        const completedAtField = this.GetFieldByName('CompletedAt');
        const completedAtDirty = Boolean(completedAtField?.Dirty);
        const shouldCalculate =
          Boolean(this.CompletedAt) &&
          (!this.IsSaved || completedAtDirty) &&
          !(this.Cost != null && this.Cost > 0) &&
          ((this.TokensUsed ?? 0) > 0 || (this.TokensPrompt ?? 0) > 0 || (this.TokensCompletion ?? 0) > 0) &&
          Boolean(this.ModelID && this.VendorID);

        this.CostChecks.push({ SaveIndex: idx, ShouldCalculate: shouldCalculate, CompletedAtDirty: completedAtDirty });
        if (shouldCalculate) {
          this.Cost = ((this.TokensPrompt ?? 0) * 0.000001) + ((this.TokensCompletion ?? 0) * 0.000002);
          this.TotalCost = this.Cost + (this.DescendantCost ?? 0);
        }
        return super.Save(options);
      }
    }

    const createRealPromptRunHarness = (insertPause?: Promise<void>) => {
      const entityInfo = createPromptRunEntityInfo();
      const savedRows: Array<Record<string, unknown>> = [];
      let providerSaveCount = 0;
      const fakeUser = new UserInfo(undefined, {
        ID: '00000000-0000-4000-8000-000000000001',
        Name: 'TestUser',
        Type: 'Owner',
        UserRoles: [{ RoleID: 'role-admin-1', Role: 'Administrator' }],
      });

      const dataProvider = {
        Save: vi.fn(async (entity: CostCalculatingPromptRunEntity) => {
          providerSaveCount++;
          // Window (a): pause BEFORE reading fields for GenerateSaveSQL (simulating an async global PreSave hook).
          if (providerSaveCount === 1 && insertPause) {
            await insertPause;
          }
          const snapshot: Record<string, unknown> = {};
          for (const field of entity.Fields) {
            snapshot[field.Name] = field.Value;
          }
          const now = new Date('2026-12-03T12:00:01.000Z');
          snapshot['__mj_CreatedAt'] = snapshot['__mj_CreatedAt'] ?? now;
          snapshot['__mj_UpdatedAt'] = now;
          savedRows.push({ ...snapshot });
          // Mirrors DatabaseProviderBase.Save under saveReturnMode: 'datestamps_only' returning a __mj_preMerged row
          return { ...snapshot, __mj_preMerged: true };
        }),
        Delete: vi.fn(async () => true),
        Load: vi.fn(async () => ({})),
      } as unknown as IEntityDataProvider;

      const run = new CostCalculatingPromptRunEntity(entityInfo, dataProvider);
      run.ContextCurrentUser = fakeUser;
      const provider: IMetadataProvider = {
        GetEntityObject: vi.fn(async () => run),
      } as unknown as IMetadataProvider;

      return { run, provider, savedRows };
    };

    it('window (a): restores CompletedAt dirty state after __mj_preMerged INSERT so UPDATE calculates Cost, while leaving unchanged fields clean', async () => {
      let releasePreSavePause!: () => void;
      const insertPause = new Promise<void>((resolve) => {
        releasePreSavePause = resolve;
      });
      const { run, provider, savedRows } = createRealPromptRunHarness(insertPause);
      const runner = new TestModelRunner();
      const prompt = createMockPrompt({ ID: '11111111-1111-4111-8111-111111111111' });
      const model = createMockModel({ ID: '22222222-2222-4222-8222-222222222222' });
      const vendorId = '33333333-3333-4333-8333-333333333333';

      await runner.invokeCreateRunRecord(prompt, model, { prompt, provider }, new Date('2026-12-03T12:00:00Z'), vendorId);
      // Wait one microtask so INSERT has entered Save() (evaluating ShouldCalculateCost() === false) and paused at insertPause
      await new Promise((r) => setTimeout(r, 0));
      expect(run.CostChecks).toEqual([{ SaveIndex: 1, ShouldCalculate: false, CompletedAtDirty: false }]);

      // Finalize in window (a) while INSERT is paused before field capture; PromptID/ModelID/VendorID stay unchanged
      const endTime = new Date('2026-12-03T12:00:02Z');
      await runner.invokeFinalizeRunRecord(run, true, endTime, 2000, (r) => {
        r.TokensPrompt = 1000;
        r.TokensCompletion = 500;
        r.TokensUsed = 1500;
        r.Result = 'window-a-result';
      });

      const promptIdField = run.GetFieldByName('PromptID')!;
      const modelIdField = run.GetFieldByName('ModelID')!;
      const promptIdRestoreSpy = vi.spyOn(promptIdField, 'RestoreOldValue');
      const modelIdRestoreSpy = vi.spyOn(modelIdField, 'RestoreOldValue');

      releasePreSavePause();
      await runner.FlushPendingSaves();

      // INSERT evaluated ShouldCalculateCost() = false (CompletedAt was null on entry), then __mj_preMerged settled it clean;
      // UPDATE restored OldValue, saw CompletedAt.Dirty === true, and calculated Cost & TotalCost!
      expect(run.SaveAttempts).toBe(2);
      expect(run.CostChecks[1]).toEqual({ SaveIndex: 2, ShouldCalculate: true, CompletedAtDirty: true });
      expect(savedRows[1]['Cost']).toBeCloseTo(0.002, 10);
      expect(savedRows[1]['TotalCost']).toBeCloseTo(0.002, 10);
      expect(run.Cost).toBeCloseTo(0.002, 10);
      expect(run.TotalCost).toBeCloseTo(0.002, 10);

      // Unchanged fields must never be dirtied or have RestoreOldValue invoked
      expect(promptIdRestoreSpy).not.toHaveBeenCalled();
      expect(modelIdRestoreSpy).not.toHaveBeenCalled();
      expect(promptIdField.Dirty).toBe(false);
      expect(modelIdField.Dirty).toBe(false);
    });

    it('negative case: when INSERT already settled before FinalizeRunRecord, RestoreOldValue is not called and cost still calculates on UPDATE', async () => {
      const { run, provider, savedRows } = createRealPromptRunHarness();
      const runner = new TestModelRunner();
      const prompt = createMockPrompt({ ID: '11111111-1111-4111-8111-111111111112' });
      const model = createMockModel({ ID: '22222222-2222-4222-8222-222222222223' });
      const vendorId = '33333333-3333-4333-8333-333333333334';

      await runner.invokeCreateRunRecord(prompt, model, { prompt, provider }, new Date('2026-12-03T12:00:00Z'), vendorId);
      // Let the INSERT finish completely BEFORE FinalizeRunRecord runs
      await runner.FlushPendingSaves();
      expect(run.SaveAttempts).toBe(1);
      expect(run.IsSaved).toBe(true);

      const completedAtRestoreSpy = vi.spyOn(run.GetFieldByName('CompletedAt')!, 'RestoreOldValue');
      const tokensRestoreSpy = vi.spyOn(run.GetFieldByName('TokensPrompt')!, 'RestoreOldValue');

      await runner.invokeFinalizeRunRecord(run, true, new Date('2026-12-03T12:00:05Z'), 5000, (r) => {
        r.TokensPrompt = 2000;
        r.TokensCompletion = 1000;
        r.TokensUsed = 3000;
        r.Result = 'settled-before-finalize';
      });
      await runner.FlushPendingSaves();

      expect(completedAtRestoreSpy).not.toHaveBeenCalled();
      expect(tokensRestoreSpy).not.toHaveBeenCalled();
      expect(run.SaveAttempts).toBe(2);
      expect(run.CostChecks[1]).toEqual({ SaveIndex: 2, ShouldCalculate: true, CompletedAtDirty: true });
      expect(savedRows[1]['Cost']).toBeCloseTo(0.004, 10);
      expect(savedRows[1]['TotalCost']).toBeCloseTo(0.004, 10);
    });
  });
});

/** The prompt-run members FinalizeRunRecord's cost handling reads and writes, plus the save it queues. */
type CostColumns = Pick<MJAIPromptRunEntityExtended, 'ID' | 'Cost' | 'DescendantCost' | 'TotalCost' | 'Save' | 'GetFieldByName'>;

/** A run's cost columns as its INSERT's reload leaves them: NULL, because nothing has set them. */
function reloadedCostColumns(id: string): CostColumns {
  return { ID: id, Cost: null, DescendantCost: null, TotalCost: null, Save: async () => true, GetFieldByName: () => null };
}

/** The seam onto the full prompt-run entity FinalizeRunRecord takes. */
function asPromptRun(run: CostColumns): MJAIPromptRunEntityExtended {
  return run as MJAIPromptRunEntityExtended;
}
