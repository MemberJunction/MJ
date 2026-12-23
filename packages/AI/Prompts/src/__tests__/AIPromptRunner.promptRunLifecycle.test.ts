import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const norm = (s: unknown): string => (s == null ? '' : String(s).trim().toLowerCase());
  const eq = (a: unknown, b: unknown): boolean => norm(a) === norm(b);
  const state = {
    vendorTypeDefinitions: [] as Array<{ ID: string; Name: string }>,
    vendors: [] as Array<{ ID: string; Name: string; CredentialTypeID?: string | null }>,
    modelTypes: [] as Array<{ ID: string; Name: string }>,
    configurations: [] as Array<{ ID: string; Name: string; ParentID: string | null }>,
    models: [] as Array<Record<string, unknown>>,
    modelVendors: [] as Array<Record<string, unknown>>,
    promptModels: [] as Array<Record<string, unknown>>,
    prompts: [] as Array<Record<string, unknown>>,
    configuredDrivers: new Set<string>(),
  };
  const engine = {
    Config: vi.fn().mockResolvedValue(undefined),
    get VendorTypeDefinitions() { return state.vendorTypeDefinitions; },
    get Vendors() { return state.vendors; },
    get ModelTypes() { return state.modelTypes; },
    get Configurations() { return state.configurations; },
    get Models() { return state.models; },
    get ModelVendors() { return state.modelVendors; },
    get PromptModels() { return state.promptModels; },
    get Prompts() { return state.prompts; },
    get InferenceProviderTypeID() { return state.vendorTypeDefinitions.find(v => v.Name === 'Inference Provider')?.ID; },
    IsInferenceProvider(mv: { TypeID?: string }) {
      const inf = state.vendorTypeDefinitions.find(v => v.Name === 'Inference Provider')?.ID;
      return inf ? eq(mv?.TypeID, inf) : true;
    },
    get ModelsByID() { return new Map(state.models.map(m => [norm(m.ID), m])); },
    get VendorsByID() { return new Map(state.vendors.map(v => [norm(v.ID), v])); },
    get ModelTypesByID() { return new Map(state.modelTypes.map(t => [norm(t.ID), t])); },
    get ConfigurationsByID() { return new Map(state.configurations.map(c => [norm(c.ID), c])); },
    get ModelVendorsByModelID() {
      const map = new Map<string, Array<Record<string, unknown>>>();
      for (const mv of state.modelVendors) { const k = norm(mv.ModelID); (map.get(k) ?? map.set(k, []).get(k)!).push(mv); }
      return map;
    },
    get PromptModelsByPromptID() {
      const map = new Map<string, Array<Record<string, unknown>>>();
      for (const pm of state.promptModels) { const k = norm(pm.PromptID); (map.get(k) ?? map.set(k, []).get(k)!).push(pm); }
      return map;
    },
    GetConfigurationChain(id: string) {
      const chain: Array<{ ID: string; ParentID: string | null }> = [];
      let cur: string | null = id; const seen = new Set<string>();
      while (cur) { if (seen.has(norm(cur))) break; const c = state.configurations.find(x => eq(x.ID, cur)); if (!c) break; seen.add(norm(cur)); chain.push(c); cur = c.ParentID; }
      return chain;
    },
    HasCredentialBindings() { return false; },
    GetCredentialBindingsForTarget() { return []; },
  };
  return { state, engine, getApiKey: (d: string) => (state.configuredDrivers.has(d) ? 'sk-test' : '') };
});

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, AIEngine: { Instance: h.engine } };
});
vi.mock('@memberjunction/ai', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, GetAIAPIKey: (d: string) => h.getApiKey(d) };
});
vi.mock('@memberjunction/credentials', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>().catch(() => ({}));
  return {
    ...actual,
    CredentialEngine: { Instance: { Config: vi.fn().mockResolvedValue(undefined), Credentials: [], getCredentialById: () => null, getCredential: vi.fn().mockResolvedValue({ values: {} }) } },
  };
});

import { AIPromptRunner } from '../AIPromptRunner';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { StubLLMCreation } from './__fixtures__/llm-class-factory';
import { TestLLM } from '@memberjunction/unit-testing';
import { buildRealisticCatalog, DEFAULT_CONFIGURED_DRIVERS, MODEL_TYPE, type AICatalog } from './__fixtures__/ai-metadata.fixtures';
import type { UserInfo } from '@memberjunction/core';

const testLLM = new TestLLM();

let prSeq = 0;
class TrackingPromptRun {
  public ID = '';
  public IsSaved = false;
  public Status = '';
  public Success?: boolean;
  public Cancelled = false;
  public CancellationReason?: string;
  public ErrorDetails?: string;
  public ErrorMessage?: string;
  public Result?: string;
  public RunType?: string;
  public ParentID?: string;
  public LatestResult: { CompleteMessage: string } | null = null;
  public saveCount = 0;
  public savedSnapshots: Array<{ Status: string; Success: boolean | undefined; Cancelled: boolean; Result: string | undefined }> = [];
  public onSave?: (self: TrackingPromptRun, attempt: number) => Promise<boolean> | boolean;
  [k: string]: unknown;

  NewRecord(): boolean {
    this.ID = `pr-life-${++prSeq}`;
    this.IsSaved = false;
    return true;
  }

  GetFieldByName(): null {
    return null;
  }

  async Save(): Promise<boolean> {
    this.saveCount++;
    const attempt = this.saveCount;
    const ok = this.onSave ? await this.onSave(this, attempt) : true;
    if (ok) {
      this.IsSaved = true;
      this.savedSnapshots.push({
        Status: this.Status,
        Success: this.Success,
        Cancelled: this.Cancelled,
        Result: this.Result,
      });
    }
    return ok;
  }
}

function loadCatalog(catalog: AICatalog, drivers = DEFAULT_CONFIGURED_DRIVERS): void {
  h.state.vendorTypeDefinitions = catalog.vendorTypeDefinitions;
  h.state.vendors = catalog.vendors;
  h.state.modelTypes = catalog.modelTypes;
  h.state.configurations = catalog.configurations;
  h.state.models = catalog.models as never;
  h.state.modelVendors = catalog.modelVendors as never;
  h.state.promptModels = catalog.promptModels as never;
  h.state.configuredDrivers = new Set(drivers);
}

function makePrompt(o: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ID: 'prompt-lifecycle',
    Name: 'Lifecycle Test Prompt',
    Status: 'Active',
    TemplateID: null,
    SelectionStrategy: 'Default',
    AIModelTypeID: MODEL_TYPE.LLM,
    OutputType: 'string',
    OutputExample: null,
    ValidationBehavior: 'None',
    MaxRetries: 0,
    ParallelizationMode: 'None',
    RequireSpecificModels: false,
    ...o,
  };
}

describe('AIPromptRunner — ExecutePrompt error/cancellation finalization & parallel parent FK ordering', () => {
  let runner: AIPromptRunner;
  const testUser = { ID: 'u-life-1', Name: 'Test User', Email: 'test@example.com' } as UserInfo;

  beforeEach(() => {
    vi.restoreAllMocks();
    prSeq = 0;
    testLLM.Reset();
    testLLM.RepeatLastOutcome = true;
    testLLM.SetDefaultOutcome({ kind: 'succeed', content: 'ok' });
    loadCatalog(buildRealisticCatalog());
    vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined as never);
    StubLLMCreation(testLLM);
    runner = new AIPromptRunner();
  });

  it('finalizes single-prompt AIPromptRun to Cancelled when aborted after run creation instead of leaving it stuck in Running', async () => {
    const runs: TrackingPromptRun[] = [];
    const provider = {
      GetEntityObject: vi.fn(async () => {
        const r = new TrackingPromptRun();
        runs.push(r);
        return r;
      }),
    };

    const controller = new AbortController();
    const result = await runner.ExecutePrompt({
      prompt: makePrompt(),
      contextUser: testUser,
      provider,
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      cancellationToken: controller.signal,
      onPromptRunCreated: async () => {
        // Abort right after createPromptRun queues the 'Running' INSERT.
        controller.abort();
      },
      verbose: false,
    } as never);

    await runner.FlushPendingSaves();

    expect(result.success).toBe(false);
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(result.promptRun).toBe(run);
    expect(run.Status).toBe('Cancelled');
    expect(run.Cancelled).toBe(true);
    expect(run.Success).toBe(false);
    expect(run.saveCount).toBe(2);
    expect(run.savedSnapshots[0].Status).toBe('Running');
    expect(run.savedSnapshots[1].Status).toBe('Cancelled');
  });

  it('finalizes single-prompt AIPromptRun to Failed when execution throws unexpectedly after run creation', async () => {
    const runs: TrackingPromptRun[] = [];
    const provider = {
      GetEntityObject: vi.fn(async () => {
        const r = new TrackingPromptRun();
        runs.push(r);
        return r;
      }),
    };

    vi.spyOn(
      runner as unknown as { executeWithValidationRetries: (...args: unknown[]) => Promise<unknown> },
      'executeWithValidationRetries',
    ).mockRejectedValue(new Error('unexpected runtime crash'));

    const result = await runner.ExecutePrompt({
      prompt: makePrompt(),
      contextUser: testUser,
      provider,
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      verbose: false,
    } as never);

    await runner.FlushPendingSaves();

    expect(result.success).toBe(false);
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(result.promptRun).toBe(run);
    expect(run.Status).toBe('Failed');
    expect(run.Success).toBe(false);
    expect(run.ErrorDetails).toContain('unexpected runtime crash');
    expect(run.saveCount).toBe(2);
    expect(run.savedSnapshots[1].Status).toBe('Failed');
  });

  it('finalizes parallel consolidatedPromptRun to Failed when parallel execution fails after parent run creation', async () => {
    const runs: TrackingPromptRun[] = [];
    const provider = {
      GetEntityObject: vi.fn(async () => {
        const r = new TrackingPromptRun();
        runs.push(r);
        return r;
      }),
    };

    const prompt = makePrompt({ ParallelizationMode: 'ModelSpecific' });
    const model = h.state.models[0] as { ID: string; Name: string };
    (runner as unknown as { _executionPlanner: { createExecutionPlan: () => unknown[] } })._executionPlanner = {
      createExecutionPlan: () => [{
        taskId: 't1',
        prompt,
        model,
        executionGroup: 0,
        priority: 1,
        renderedPrompt: 'hi',
        contextUser: testUser,
      }],
    };
    (runner as unknown as { _parallelCoordinator: { executeTasksInParallel: (...args: unknown[]) => Promise<unknown> } })._parallelCoordinator = {
      executeTasksInParallel: async () => ({
        success: false,
        taskResults: [],
        errors: ['all parallel tasks failed'],
        successCount: 0,
        failureCount: 1,
        cancelledCount: 0,
        totalExecutionTimeMS: 10,
        totalTokensUsed: 0,
        groupResults: new Map(),
        startTime: new Date(),
        endTime: new Date(),
      }),
    };

    const result = await runner.ExecutePrompt({
      prompt,
      contextUser: testUser,
      provider,
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      verbose: false,
    } as never);

    await runner.FlushPendingSaves();

    expect(result.success).toBe(false);
    expect(runs).toHaveLength(1);
    const parentRun = runs[0];
    expect(result.promptRun).toBe(parentRun);
    expect(parentRun.Status).toBe('Failed');
    expect(parentRun.Success).toBe(false);
    expect(parentRun.saveCount).toBe(2);
    expect(parentRun.savedSnapshots[1].Status).toBe('Failed');
  });

  it('awaits consolidatedPromptRun INSERT settlement before invoking ParallelCoordinator.executeTasksInParallel (FK_AIPromptRun_ParentID)', async () => {
    let releaseParentInsert!: () => void;
    const parentInsertGate = new Promise<void>((resolve) => {
      releaseParentInsert = resolve;
    });
    const events: string[] = [];

    const provider = {
      GetEntityObject: vi.fn(async () => {
        const r = new TrackingPromptRun();
        r.onSave = async (_self, attempt) => {
          if (attempt === 1) {
            events.push('parent-insert-start');
            await parentInsertGate;
            events.push('parent-insert-commit');
          }
          return true;
        };
        return r;
      }),
    };

    const prompt = makePrompt({ ParallelizationMode: 'ModelSpecific' });
    const model = h.state.models[0] as { ID: string; Name: string };
    (runner as unknown as { _executionPlanner: { createExecutionPlan: () => unknown[] } })._executionPlanner = {
      createExecutionPlan: () => [{
        taskId: 't1',
        prompt,
        model,
        executionGroup: 0,
        priority: 1,
        renderedPrompt: 'hi',
        contextUser: testUser,
      }],
    };
    let parallelStarted = false;
    (runner as unknown as { _parallelCoordinator: { executeTasksInParallel: (...args: unknown[]) => Promise<unknown> } })._parallelCoordinator = {
      executeTasksInParallel: async (_params, _tasks, _config, parentPromptRunId) => {
        parallelStarted = true;
        events.push(`parallel-child-start:${parentPromptRunId}`);
        return {
          success: false,
          taskResults: [],
          errors: ['stop'],
          successCount: 0,
          failureCount: 1,
          cancelledCount: 0,
          totalExecutionTimeMS: 1,
          totalTokensUsed: 0,
          groupResults: new Map(),
          startTime: new Date(),
          endTime: new Date(),
        };
      },
    };

    const execPromise = runner.ExecutePrompt({
      prompt,
      contextUser: testUser,
      provider,
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      verbose: false,
    } as never);

    // Give microtasks a chance to run; parent INSERT is still blocked so parallel children must NOT start yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(['parent-insert-start']);
    expect(parallelStarted).toBe(false);

    releaseParentInsert();
    await execPromise;
    await runner.FlushPendingSaves();

    expect(events[0]).toBe('parent-insert-start');
    expect(events[1]).toBe('parent-insert-commit');
    expect(events[2]).toMatch(/^parallel-child-start:pr-life-/);
  });

  it('omits parentPromptRunId for parallel children when consolidatedPromptRun INSERT fails (IsSaved=false)', async () => {
    const provider = {
      GetEntityObject: vi.fn(async () => {
        const r = new TrackingPromptRun();
        r.onSave = async (_self, attempt) => (attempt === 1 ? false : true);
        return r;
      }),
    };

    const prompt = makePrompt({ ParallelizationMode: 'ModelSpecific' });
    const model = h.state.models[0] as { ID: string; Name: string };
    (runner as unknown as { _executionPlanner: { createExecutionPlan: () => unknown[] } })._executionPlanner = {
      createExecutionPlan: () => [{
        taskId: 't1',
        prompt,
        model,
        executionGroup: 0,
        priority: 1,
        renderedPrompt: 'hi',
        contextUser: testUser,
      }],
    };
    let receivedParentId: string | undefined = 'sentinel';
    (runner as unknown as { _parallelCoordinator: { executeTasksInParallel: (...args: unknown[]) => Promise<unknown> } })._parallelCoordinator = {
      executeTasksInParallel: async (_params, _tasks, _config, parentPromptRunId) => {
        receivedParentId = parentPromptRunId as string | undefined;
        return {
          success: false,
          taskResults: [],
          errors: ['stop'],
          successCount: 0,
          failureCount: 1,
          cancelledCount: 0,
          totalExecutionTimeMS: 1,
          totalTokensUsed: 0,
          groupResults: new Map(),
          startTime: new Date(),
          endTime: new Date(),
        };
      },
    };

    await runner.ExecutePrompt({
      prompt,
      contextUser: testUser,
      provider,
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      verbose: false,
    } as never);

    expect(receivedParentId).toBeUndefined();
  });

  it('reports a failure as a failure when the prompt name contains the word cancelled', async () => {
    loadCatalog(buildRealisticCatalog(), []);
    const result = await runner.ExecutePrompt({
      prompt: makePrompt({ Name: 'Cancelled Order Summary' }),
      contextUser: { ID: 'u', Name: 'T', Email: 't@example.com' } as UserInfo,
      provider: { GetEntityObject: vi.fn(async () => new TrackingPromptRun()) },
      conversationMessages: [{ role: 'user', content: 'hello' }],
      templateMessageRole: 'none',
      verbose: false,
    } as never);
    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('Cancelled Order Summary');
    expect(result.cancelled).not.toBe(true);
  });
});
