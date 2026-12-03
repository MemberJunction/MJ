import { describe, it, expect, vi } from 'vitest';
import type {
  MJAIPromptEntityExtended,
  MJAIModelEntityExtended,
  MJAIPromptRunEntityExtended,
  AIPromptParams,
  AIModelSelectionInfo,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider } from '@memberjunction/core';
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
  public Cost?: number;
  public TotalCost?: number;
  public TokensPromptRollup?: number;
  public TokensCompletionRollup?: number;
  public TokensUsedRollup?: number;
  public TokensCacheReadRollup?: number;
  public TokensCacheWriteRollup?: number;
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
    expect(fakeRun.TotalCost).toBe(0.0015);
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

  it('restores dirty flags before the queued UPDATE when an in-flight INSERT settles in datestamps_only mode', async () => {
    // Reproduces the real saveReturnMode: 'datestamps_only' ordering through BaseEntitySaveQueue:
    //  1. CreateRunRecord queues the INSERT (in flight).
    //  2. FinalizeRunRecord writes CompletedAt/Status/TokensPrompt/TokensCompletion in memory and
    //     queues the UPDATE behind the INSERT.
    //  3. The INSERT settles in datestamps_only mode: it does NOT revert in-memory values, but it
    //     calls ResetOldValue() on every field so OldValue === Value and Dirty === false.
    //  4. When the queued UPDATE runs, re-assigning identical values alone would leave Dirty === false,
    //     causing MJAIPromptRunEntityServer.ShouldCalculateCost() to skip cost calculation.
    //     Restoring OldValue from the pre-finalize baseline guarantees the UPDATE sees Dirty === true.
    interface TrackedField {
      Name: string;
      Value: unknown;
      OldValue: unknown;
      readonly Dirty: boolean;
      ResetOldValue: () => void;
      RestoreOldValue: (v: unknown) => void;
    }

    const makeTrackedField = (name: string, initial: unknown): TrackedField => ({
      Name: name,
      Value: initial,
      OldValue: initial,
      get Dirty(): boolean {
        if (this.Value instanceof Date && this.OldValue instanceof Date) {
          return this.Value.getTime() !== this.OldValue.getTime();
        }
        return !Object.is(this.Value, this.OldValue);
      },
      ResetOldValue(): void {
        this.OldValue = this.Value;
      },
      RestoreOldValue(v: unknown): void {
        this.OldValue = v;
      },
    });

    const fieldsMap = new Map<string, TrackedField>([
      ['Status', makeTrackedField('Status', null)],
      ['Success', makeTrackedField('Success', null)],
      ['CompletedAt', makeTrackedField('CompletedAt', null)],
      ['ExecutionTimeMS', makeTrackedField('ExecutionTimeMS', null)],
      ['TokensPrompt', makeTrackedField('TokensPrompt', null)],
      ['TokensCompletion', makeTrackedField('TokensCompletion', null)],
      ['TokensUsed', makeTrackedField('TokensUsed', null)],
      ['TokensPromptRollup', makeTrackedField('TokensPromptRollup', null)],
      ['TokensCompletionRollup', makeTrackedField('TokensCompletionRollup', null)],
      ['TokensUsedRollup', makeTrackedField('TokensUsedRollup', null)],
      ['Result', makeTrackedField('Result', null)],
    ]);

    let releaseInsert!: () => void;
    const insertGate = new Promise<void>((resolve) => {
      releaseInsert = resolve;
    });

    const dirtySnapshotsOnUpdate: Record<string, boolean> = {};
    let saveCalls = 0;

    const runObj: Record<string, unknown> = {
      ID: '',
      Fields: Array.from(fieldsMap.values()),
      GetFieldByName: (name: string) => fieldsMap.get(name) ?? null,
      NewRecord: () => {
        runObj['ID'] = 'datestamps-only-race-run-1';
        return true;
      },
      Save: async () => {
        saveCalls++;
        if (saveCalls === 1) {
          // INSERT still in flight while FinalizeRunRecord runs; settles in datestamps_only mode
          // (keeps finalized in-memory Values intact, but resets every field's OldValue = Value).
          await insertGate;
          for (const field of fieldsMap.values()) {
            field.ResetOldValue();
          }
          runObj['IsSaved'] = true;
          return true;
        }
        // Queued UPDATE executes here — capture Dirty flags as MJAIPromptRunEntityServer.Save sees them.
        for (const [name, field] of fieldsMap.entries()) {
          dirtySnapshotsOnUpdate[name] = field.Dirty;
        }
        return true;
      },
    };

    for (const [name, field] of fieldsMap.entries()) {
      Object.defineProperty(runObj, name, {
        enumerable: true,
        configurable: true,
        get: () => field.Value,
        set: (v: unknown) => {
          field.Value = v;
        },
      });
    }

    const runner = new TestModelRunner();
    const prompt = createMockPrompt();
    const model = createMockModel();
    const provider: IMetadataProvider = {
      GetEntityObject: vi.fn(async () => runObj),
    } as unknown as IMetadataProvider;

    const created = await runner.invokeCreateRunRecord(prompt, model, { prompt, provider }, new Date('2026-12-03T12:00:00Z'));

    // Finalize synchronously while INSERT is still blocked on insertGate
    const endTime = new Date('2026-12-03T12:00:02Z');
    await runner.invokeFinalizeRunRecord(created, true, endTime, 2000, (r) => {
      r.TokensPrompt = 350;
      r.TokensCompletion = 125;
      r.TokensUsed = 475;
      r.Result = 'done';
    });

    // Release the datestamps_only INSERT and flush the queued UPDATE
    releaseInsert();
    await runner.FlushPendingSaves();

    expect(saveCalls).toBe(2);
    expect(dirtySnapshotsOnUpdate['CompletedAt']).toBe(true);
    expect(dirtySnapshotsOnUpdate['TokensPrompt']).toBe(true);
    expect(dirtySnapshotsOnUpdate['TokensCompletion']).toBe(true);
    expect(dirtySnapshotsOnUpdate['TokensUsed']).toBe(true);
    expect(dirtySnapshotsOnUpdate['Status']).toBe(true);
    expect(dirtySnapshotsOnUpdate['Success']).toBe(true);
    expect(dirtySnapshotsOnUpdate['ExecutionTimeMS']).toBe(true);
    expect(dirtySnapshotsOnUpdate['Result']).toBe(true);
  });
});

/** The prompt-run members FinalizeRunRecord's cost handling reads and writes, plus the save it queues. */
type CostColumns = Pick<MJAIPromptRunEntityExtended, 'ID' | 'Cost' | 'DescendantCost' | 'TotalCost' | 'Save'>;

/** A run's cost columns as its INSERT's reload leaves them: NULL, because nothing has set them. */
function reloadedCostColumns(id: string): CostColumns {
  return { ID: id, Cost: null, DescendantCost: null, TotalCost: null, Save: async () => true };
}

/** The seam onto the full prompt-run entity FinalizeRunRecord takes. */
function asPromptRun(run: CostColumns): MJAIPromptRunEntityExtended {
  return run as MJAIPromptRunEntityExtended;
}
