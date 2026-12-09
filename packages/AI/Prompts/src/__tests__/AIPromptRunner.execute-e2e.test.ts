/**
 * End-to-end tests for AIPromptRunner.ExecutePrompt() — the full pipeline wired together with
 * the boundaries mocked: AIEngine (catalog), credentials (GetAIAPIKey + CredentialEngine), the
 * LLM (ClassFactory.CreateInstance → a controllable TestLLM), AIEngineBase.EnsureLoaded, and the
 * AIPromptRun persistence provider. Template rendering is bypassed via TemplateID=null +
 * conversationMessages so these tests stay focused on the orchestration: model selection →
 * execution → parse/validate → retry → result assembly → fire-and-forget persistence, plus
 * cancellation and the parallel-execution aggregation path.
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';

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
// No mj.config is found, so a test that does not stub the server capture default gets 'None'.
vi.mock('cosmiconfig', () => ({ cosmiconfigSync: () => ({ search: () => null }) }));

import { AIPromptRunner } from '../AIPromptRunner';
import { TEMPLATE_DATA_CAPTURE_FAILED_NOTE } from '../PromptRunDataCapture';
import { GetToolCallingDecision, GetToolCallingMode } from '../nativeToolCallingGate';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJGlobal } from '@memberjunction/global';
import { ChildPromptParam, type StoredPromptRunMessages } from '@memberjunction/ai-core-plus';
import type { ReferencedVariablesResult } from '@memberjunction/templates';
import { TestLLM, makeFailedChatResult, makeModelUsage, makeSuccessChatResult } from '@memberjunction/unit-testing';
import { buildRealisticCatalog, DEFAULT_CONFIGURED_DRIVERS, MODEL_TYPE, type AICatalog } from './__fixtures__/ai-metadata.fixtures';

/**
 * Mock template engine: renders any template to `rendered:<id>` and exposes the requested templates.
 * The child template (`text:tmpl-child`) reads `childKey`; any other template reads `parentKey`.
 */
function mockTemplateEngine(): unknown {
  const tmpl = (id: string) => ({ ID: id, Name: id, GetHighestPriorityContent: () => ({ ID: `${id}-c`, TemplateText: `text:${id}` }) });
  const calls: string[] = [];
  return {
    __renderCalls: calls,
    Config: vi.fn().mockResolvedValue(undefined),
    Templates: [tmpl('tmpl-parent'), tmpl('tmpl-child')],
    RenderTemplate: vi.fn(async (template: { ID: string }) => { calls.push(template.ID); return { Success: true, Output: `rendered:${template.ID}` }; }),
    GetReferencedVariables: vi.fn((text: string) => ({ Names: new Set(text === 'text:tmpl-child' ? ['childKey'] : ['parentKey']), Complete: true })),
  };
}

// ---- controllable LLM (shared harness TestLLM — extends the REAL BaseLLM) ----
// Scripted per test; RepeatLastOutcome + the '{}' default reproduce the previous
// "advance through the responses, then repeat the last one" semantics.
const testLLM = new TestLLM();

// ---- fake AIPromptRun entity + provider ----
let prSeq = 0;
class FakePromptRun {
  public ID = '';
  public LatestResult: { CompleteMessage: string } | null = null;
  public saveCount = 0;
  [k: string]: unknown;
  NewRecord(): boolean { this.ID = `pr-${++prSeq}`; return true; }
  async Save(): Promise<boolean> { this.saveCount++; return true; }
}
let lastPromptRun: FakePromptRun | null = null;
const fakeProvider = {
  GetEntityObject: vi.fn(async () => { lastPromptRun = new FakePromptRun(); return lastPromptRun; }),
};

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
    ID: 'prompt-1', Name: 'E2E Prompt', Status: 'Active',
    TemplateID: null, // bypass template rendering
    SelectionStrategy: 'Default', AIModelTypeID: MODEL_TYPE.LLM,
    OutputType: 'string', OutputExample: null, ValidationBehavior: 'Warn',
    MaxRetries: 0, ParallelizationMode: 'None', RequireSpecificModels: false,
    ...o,
  };
}

function makeParams(prompt: Record<string, unknown>, o: Record<string, unknown> = {}): unknown {
  return { prompt, contextUser: { ID: 'u1', Name: 'T' }, provider: fakeProvider, conversationMessages: [{ role: 'user', content: 'Hello' }], templateMessageRole: 'none', verbose: false, ...o };
}

let runner: AIPromptRunner;
beforeEach(() => {
  vi.restoreAllMocks();
  testLLM.Reset();
  testLLM.RepeatLastOutcome = true;
  testLLM.SetDefaultOutcome({ kind: 'succeed', content: '{}' });
  lastPromptRun = null;
  loadCatalog(buildRealisticCatalog());
  vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined as never);
  vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(() => testLLM as never);
  runner = new AIPromptRunner();
});

describe('ExecutePrompt — single execution happy path', () => {
  it('returns success with the raw string result and a Completed prompt run', async () => {
    testLLM.Script({ kind: 'succeed', content: 'The answer is 42.' });
    const result = await runner.ExecutePrompt(makeParams(makePrompt({ OutputType: 'string' })) as never);
    expect(result.success).toBe(true);
    expect(result.result).toBe('The answer is 42.');
    expect(result.promptRun).toBeTruthy();
    expect((result.promptRun as unknown as { Status: string }).Status).toBe('Completed');
    expect(result.tokensUsed).toBe(15);
    expect(result.modelInfo?.modelName).toBeTruthy();
  });

  it('parses + validates object output against the OutputExample', async () => {
    testLLM.Script({ kind: 'succeed', content: JSON.stringify({ sentiment: 'positive', score: 0.9 }) });
    const prompt = makePrompt({ OutputType: 'object', OutputExample: JSON.stringify({ sentiment: 'x', score: 0 }), ValidationBehavior: 'Strict' });
    const result = await runner.ExecutePrompt<{ sentiment: string; score: number }>(makeParams(prompt) as never);
    expect(result.success).toBe(true);
    expect(result.result?.sentiment).toBe('positive');
    expect(result.validationResult?.Success).toBe(true);
  });
});

describe('ExecutePrompt — validation + retry', () => {
  it('Strict mode retries on validation failure then succeeds (tokens accumulate across attempts)', async () => {
    const example = JSON.stringify({ name: 'x', age: 0 });
    testLLM.Script(
      { kind: 'succeed', content: JSON.stringify({ name: 'Bob' }), usage: makeModelUsage({ promptTokens: 10, completionTokens: 5 }) },          // missing age -> invalid
      { kind: 'succeed', content: JSON.stringify({ name: 'Bob', age: 30 }), usage: makeModelUsage({ promptTokens: 12, completionTokens: 6 }) },  // valid
    );
    const prompt = makePrompt({ OutputType: 'object', OutputExample: example, ValidationBehavior: 'Strict', MaxRetries: 1 });
    const result = await runner.ExecutePrompt(makeParams(prompt) as never);
    expect(result.success).toBe(true);
    expect(result.validationAttempts?.length).toBe(2);
    expect(result.tokensUsed).toBe(10 + 5 + 12 + 6); // cumulative across both attempts
  });

  it('Warn mode returns the invalid output without retrying', async () => {
    const example = JSON.stringify({ name: 'x', age: 0 });
    testLLM.Script({ kind: 'succeed', content: JSON.stringify({ name: 'Bob' }) }); // missing age
    const prompt = makePrompt({ OutputType: 'object', OutputExample: example, ValidationBehavior: 'Warn', MaxRetries: 3 });
    const result = await runner.ExecutePrompt(makeParams(prompt) as never);
    expect(result.validationAttempts?.length).toBe(1); // no retry in Warn mode
    expect(result.validationResult?.Success).toBe(false);
    expect(result.errorMessage).toMatch(/Validation failed/);
  });

  it('Warn mode still retries on empty model output (failed completion) and succeeds when retry produces valid JSON', async () => {
    const example = JSON.stringify({ taskComplete: false, nextStep: { type: 'Chat' } });
    testLLM.Script(
      { kind: 'succeed', content: '', usage: makeModelUsage({ promptTokens: 100, completionTokens: 50 }) },
      { kind: 'succeed', content: JSON.stringify({ taskComplete: true, message: 'done' }), usage: makeModelUsage({ promptTokens: 100, completionTokens: 25 }) },
    );
    const prompt = makePrompt({
      OutputType: 'object',
      OutputExample: example,
      ValidationBehavior: 'Warn',
      FailoverStrategy: 'None',
      MaxRetries: 2,
      RetryDelayMS: 1,
    });
    const result = await runner.ExecutePrompt<{ taskComplete: boolean; message: string }>(makeParams(prompt) as never);
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ taskComplete: true, message: 'done' });
    expect(result.validationAttempts?.length).toBe(2);
    expect(result.tokensUsed).toBe(100 + 50 + 100 + 25);
  });

  it('Warn mode retries when driver returns failed ChatResult for thought-only empty output', async () => {
    const example = JSON.stringify({ taskComplete: false });
    testLLM.Script(
      {
        kind: 'failResult',
        result: makeFailedChatResult({
          errorMessage: 'No output received from model in streaming response (thought-only response; finishReason: STOP, promptTokens: 200, completionTokens: 0, thoughtsTokens: 400)',
          usage: makeModelUsage({ promptTokens: 200, completionTokens: 400 }),
        }),
      },
      { kind: 'succeed', content: JSON.stringify({ taskComplete: true }), usage: makeModelUsage({ promptTokens: 200, completionTokens: 30 }) },
    );
    const prompt = makePrompt({
      OutputType: 'object',
      OutputExample: example,
      ValidationBehavior: 'Warn',
      FailoverStrategy: 'None',
      MaxRetries: 2,
      RetryDelayMS: 1,
    });
    const result = await runner.ExecutePrompt<{ taskComplete: boolean }>(makeParams(prompt) as never);
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ taskComplete: true });
    expect(result.validationAttempts?.length).toBe(2);
  });

  it('Warn mode returns success: false and undefined result (never a wrapper object) when all retries produce empty output', async () => {
    const example = JSON.stringify({ taskComplete: false });
    testLLM.Script(
      { kind: 'succeed', content: '' },
      { kind: 'succeed', content: '   ' },
    );
    const prompt = makePrompt({
      OutputType: 'object',
      OutputExample: example,
      ValidationBehavior: 'Warn',
      FailoverStrategy: 'None',
      MaxRetries: 1,
      RetryDelayMS: 1,
    });
    const result = await runner.ExecutePrompt(makeParams(prompt) as never);
    expect(result.success).toBe(false);
    expect(result.result).toBeUndefined();
    expect(result.validationAttempts?.length).toBe(2);
    expect(result.errorMessage).toMatch(/No output received from model/i);
  });
});

describe('ExecutePrompt — model execution failure', () => {
  it('propagates a failed ChatResult as an unsuccessful prompt result', async () => {
    testLLM.Script({ kind: 'failResult', result: makeFailedChatResult({ errorMessage: 'provider exploded', omitData: true }) });
    const result = await runner.ExecutePrompt(makeParams(makePrompt()) as never);
    expect(result.success).toBe(false);
    expect(result.errorMessage).toMatch(/provider exploded/);
  });
});

describe('ExecutePrompt — cancellation', () => {
  it('returns a Cancelled result when the token is already aborted before starting', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runner.ExecutePrompt(makeParams(makePrompt(), { cancellationToken: controller.signal }) as never);
    expect(result.success).toBe(false);
    expect(result.status).toBe('Cancelled');
    expect(result.cancelled).toBe(true);
  });
});

describe('ExecutePrompt — fire-and-forget persistence', () => {
  it('creates + finalizes the AIPromptRun via queued saves (>=2 saves), flushable via WaitForPendingPromptRunSaves', async () => {
    testLLM.Script({ kind: 'succeed', content: 'ok' });
    const result = await runner.ExecutePrompt(makeParams(makePrompt()) as never);
    expect(result.success).toBe(true);
    await runner.WaitForPendingPromptRunSaves();
    expect(lastPromptRun).toBeTruthy();
    expect(lastPromptRun!.saveCount).toBeGreaterThanOrEqual(2); // INSERT (Running) + UPDATE (Completed)
    expect(lastPromptRun!.ID).toMatch(/^pr-/);                  // ID assigned by NewRecord before any await
  });
});

describe('ExecutePrompt — hierarchical child-prompt composition', () => {
  it('renders child templates then the parent, and executes the composed prompt once', async () => {
    testLLM.Script({ kind: 'succeed', content: 'composed answer' });
    const te = mockTemplateEngine();
    (runner as unknown as { _templateEngine: unknown })._templateEngine = te;

    const parent = makePrompt({ TemplateID: 'tmpl-parent', OutputType: 'string' });
    const child = makePrompt({ ID: 'child-1', Name: 'Child', TemplateID: 'tmpl-child', OutputType: 'string' });
    const childParams = { prompt: child, contextUser: { ID: 'u1' }, data: {} };
    const params = makeParams(parent, {
      conversationMessages: undefined,
      templateMessageRole: 'system',
      childPrompts: [new ChildPromptParam(childParams as never, 'analysis')],
    });

    const result = await runner.ExecutePrompt(params as never);
    expect(result.success).toBe(true);
    expect(result.result).toBe('composed answer');
    // Both the child and the parent templates were rendered (depth-first compose).
    const renderCalls = (te as { __renderCalls: string[] }).__renderCalls;
    expect(renderCalls).toContain('tmpl-child');
    expect(renderCalls).toContain('tmpl-parent');
    // Exactly one model call — the composed prompt runs once.
    expect(testLLM.CallCount).toBe(1);
  });
});

describe('RenderChildPromptTemplates — public child render without execution', () => {
  it('renders the children keyed by parent placeholder and makes no model call', async () => {
    testLLM.Script({ kind: 'succeed', content: 'must not be called' });
    const te = mockTemplateEngine();
    (runner as unknown as { _templateEngine: unknown })._templateEngine = te;
    const parent = makePrompt({ TemplateID: 'tmpl-parent', OutputType: 'string' });
    const child = makePrompt({ ID: 'child-1', Name: 'Child', TemplateID: 'tmpl-child', OutputType: 'string' });
    const childParams = { prompt: child, contextUser: { ID: 'u1' }, data: {} };
    const params = makeParams(parent, { conversationMessages: undefined, templateMessageRole: 'system' });

    const out = await runner.RenderChildPromptTemplates([new ChildPromptParam(childParams as never, 'agentSpecificPrompt')], params as never);

    expect(out.renderedTemplates).toEqual({ agentSpecificPrompt: 'rendered:tmpl-child' });
    const renderCalls = (te as { __renderCalls: string[] }).__renderCalls;
    expect(renderCalls).toEqual(['tmpl-child']);          // only the child — the parent is untouched
    expect(testLLM.CallCount).toBe(0);                     // nothing executed
  });

  it('returns an empty map for no children', async () => {
    const params = makeParams(makePrompt(), {});
    const out = await runner.RenderChildPromptTemplates([], params as never);
    expect(out.renderedTemplates).toEqual({});
  });

  it('produces the same text the hierarchical execution path embeds', async () => {
    testLLM.Script({ kind: 'succeed', content: 'composed answer' });
    const te = mockTemplateEngine();
    (runner as unknown as { _templateEngine: unknown })._templateEngine = te;
    const parent = makePrompt({ TemplateID: 'tmpl-parent', OutputType: 'string' });
    const child = makePrompt({ ID: 'child-1', Name: 'Child', TemplateID: 'tmpl-child', OutputType: 'string' });
    const childParams = { prompt: child, contextUser: { ID: 'u1' }, data: {} };
    const children = [new ChildPromptParam(childParams as never, 'agentSpecificPrompt')];
    const params = makeParams(parent, { conversationMessages: undefined, templateMessageRole: 'system', childPrompts: children });

    const pre = await runner.RenderChildPromptTemplates(children, params as never);
    const result = await runner.ExecutePrompt(params as never);

    expect(result.success).toBe(true);
    // The execution path rendered the same child template (same ID) — pre-render and in-run agree.
    const renderCalls = (te as { __renderCalls: string[] }).__renderCalls;
    expect(renderCalls.filter(c => c === 'tmpl-child')).toHaveLength(2);
    expect(pre.renderedTemplates.agentSpecificPrompt).toBe('rendered:tmpl-child');
  });
});

/**
 * Replaces the runner's planner and parallel coordinator with deterministic stand-ins. The coordinator
 * returns two successful results (`t1` ranked first, `t2` second) in execution group 0.
 */
function useParallelStandIns(): void {
  const model = h.state.models[0] as { ID: string; Name: string; Vendor?: string };
  const taskResult = (taskId: string, content: string, ranking: number) => ({
    success: true, rawResult: content, executionTimeMS: 10, ranking,
    task: { taskId, model: { ID: model.ID, Name: model.Name, Vendor: 'Anthropic' } },
    modelResult: makeSuccessChatResult(content, { usage: makeModelUsage({ promptTokens: 7, completionTokens: 3 }) }),
  });

  (runner as unknown as { _executionPlanner: { createExecutionPlan: () => unknown[] } })._executionPlanner = {
    createExecutionPlan: () => [{ taskId: 't1' }, { taskId: 't2' }],
  };
  (runner as unknown as { _parallelCoordinator: { executeTasksInParallel: () => Promise<unknown> } })._parallelCoordinator = {
    executeTasksInParallel: async () => ({
      success: true,
      taskResults: [taskResult('t1', 'first', 1), taskResult('t2', 'second', 2)],
      errors: [], successCount: 2, failureCount: 0, totalExecutionTimeMS: 20, totalTokensUsed: 20,
      groupResults: new Map([[0, {}]]),
    }),
  };
}

describe('ExecutePrompt — parallel execution aggregation', () => {
  it('aggregates tokens across tasks, selects a result, and surfaces additionalResults', async () => {
    testLLM.Script({ kind: 'succeed', content: 'unused' });
    const prompt = makePrompt({ OutputType: 'string', ParallelizationMode: 'ModelSpecific' });
    useParallelStandIns();

    const result = await runner.ExecutePrompt(makeParams(prompt) as never);
    expect(result.success).toBe(true);
    expect(result.combinedTokensUsed).toBe(20);       // 10 + 10 across both tasks
    expect(result.additionalResults?.length).toBe(1); // the non-selected task
  });
});

describe('ExecutePrompt — agent attribution on the prompt run', () => {
    // WHY: `AIPromptRun.AgentID` is documented as "If this prompt was run as part of an agent,
    // references the agent", but nothing ever set it — found during the 6.1 release with 340
    // prompt-run rows in the release database and ZERO non-null AgentIDs. It cannot be derived
    // from PromptID after the fact, because agents share agent-type-level system prompts: a
    // parent and its sub-agent both produce runs of "Loop Agent Type: System Prompt". That made
    // "which prompt runs did this sub-agent produce?" unanswerable, which is what silently
    // hollowed out six of IT56's live payload-guard checks.
    it('stamps AgentID when the caller supplies agentId', async () => {
        testLLM.Script({ kind: 'succeed', content: 'ok' });
        const agentId = 'AAAAAAAA-1111-2222-3333-444444444444';
        const result = await runner.ExecutePrompt(makeParams(makePrompt(), { agentId }) as never);
        expect(result.success).toBe(true);
        expect((result.promptRun as unknown as { AgentID: string | null }).AgentID).toBe(agentId);
    });

    it('leaves AgentID null for a non-agent prompt run', async () => {
        // Direct prompt execution (a query, a template, a CLI call) has no owning agent. The
        // column must stay null there rather than being back-filled with something plausible.
        testLLM.Script({ kind: 'succeed', content: 'ok' });
        const result = await runner.ExecutePrompt(makeParams(makePrompt()) as never);
        expect(result.success).toBe(true);
        const stamped = (result.promptRun as unknown as { AgentID: string | null }).AgentID;
        expect(stamped == null).toBe(true);
    });
});

describe('ExecutePrompt — the gate decision reaches the ChatResult', () => {
  // The runner tagged the REQUEST with the whole decision but
  // copied only the mode onto the RESULT, which reset `toolResults` to false on the fresh object. The agent
  // loop reads `toolResults` off the result, so native tool-result turns were never sent. This drives the
  // real executeModel path end to end; the harness TestLLM ignores tools (SupportsTools false), which is
  // fine — the seam under test is the runner's bookkeeping, not the driver.
  type EngineWithCatalog = { GetEffectiveModelConfiguration?: (modelID: string, vendorRowID?: string) => unknown };
  const engine = h.engine as unknown as EngineWithCatalog;

  afterEach(() => { delete engine.GetEffectiveModelConfiguration; });

  it('copies mode AND toolResults from the request onto the result when the catalog asks for native results', async () => {
    engine.GetEffectiveModelConfiguration = () => ({ LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeToolResults: true } });
    testLLM.Script({ kind: 'succeed', content: 'done' });
    const tools = [{ name: 'get_weather', description: 'Call this for the weather.', inputSchema: { type: 'object', properties: {} } }];
    const result = await runner.ExecutePrompt(makeParams(makePrompt(), { tools }) as never);
    expect(result.success).toBe(true);
    expect(GetToolCallingMode(result.chatResult)).toBe('Native');
    expect(GetToolCallingDecision(result.chatResult)).toMatchObject({ useNativeTools: true, mode: 'Native', controlFlow: 'envelope', toolResults: true });
  });

  it('carries toolResults: false when the catalog does not ask for native results', async () => {
    engine.GetEffectiveModelConfiguration = () => ({ LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } });
    testLLM.Script({ kind: 'succeed', content: 'done' });
    const tools = [{ name: 'get_weather', inputSchema: { type: 'object', properties: {} } }];
    const result = await runner.ExecutePrompt(makeParams(makePrompt(), { tools }) as never);
    expect(GetToolCallingDecision(result.chatResult)).toMatchObject({ mode: 'Native', toolResults: false });
  });

  it('records NativeRecovered when the driver read the tool call back out of a provider rejection (#5847)', async () => {
    engine.GetEffectiveModelConfiguration = () => ({ LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeToolResults: true } });
    // 'failResult' hands the scripted result back verbatim; here it is a SUCCESS shaped like the
    // Groq driver's recovered tool_use_failed result.
    const recovered = makeSuccessChatResult('');
    recovered.data.choices[0].message.toolCalls = [{ id: 'call_recovered_1_0', name: 'get_weather', arguments: { city: 'Oslo' } }];
    recovered.data.choices[0].finish_reason = 'tool_calls';
    recovered.ToolCallsRecovered = true;
    testLLM.Script({ kind: 'failResult', result: recovered });
    const tools = [{ name: 'get_weather', inputSchema: { type: 'object', properties: { city: { type: 'string' } } } }];
    const result = await runner.ExecutePrompt(makeParams(makePrompt(), { tools }) as never);
    expect(GetToolCallingDecision(result.chatResult)).toMatchObject({ mode: 'NativeRecovered', useNativeTools: true, toolResults: true });
  });

  it('still records Envelope on the result when the gate is closed', async () => {
    engine.GetEffectiveModelConfiguration = () => ({ LLM: { SupportsNativeToolCalling: true } });
    testLLM.Script({ kind: 'succeed', content: 'done' });
    const tools = [{ name: 'get_weather', inputSchema: { type: 'object', properties: {} } }];
    const result = await runner.ExecutePrompt(makeParams(makePrompt(), { tools }) as never);
    expect(GetToolCallingDecision(result.chatResult)).toMatchObject({ mode: 'Envelope', useNativeTools: false, toolResults: false });
  });
});

describe('ExecutePrompt — implicit control flow treats plain text as the terminal form (results §16.5)', () => {
  type EngineWithCatalog = { GetEffectiveModelConfiguration?: (modelID: string, vendorRowID?: string) => unknown };
  const engine = h.engine as unknown as EngineWithCatalog;
  const IMPLICIT = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeControlFlow: 'implicit' } };
  const HYBRID = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
  const tools = [
    { name: 'get_weather', inputSchema: { type: 'object', properties: {} } },
    { name: 'ask_user', inputSchema: { type: 'object', properties: { message: { type: 'string' } } } },
  ];
  const objectPrompt = () => makePrompt({ OutputType: 'object', OutputExample: JSON.stringify({ taskComplete: true, message: 'x' }), ValidationBehavior: 'Warn', MaxRetries: 2 });
  const prose = 'I have retrieved all 214 models from `[__mj].vwAIModels`, sorted by PowerRank. Done.';

  afterEach(() => { delete engine.GetEffectiveModelConfiguration; });

  it('accepts prose on an object-typed prompt under implicit control flow: success, no validation error, no repair', async () => {
    engine.GetEffectiveModelConfiguration = () => IMPLICIT;
    testLLM.Script({ kind: 'succeed', content: prose });
    const result = await runner.ExecutePrompt(makeParams(objectPrompt(), { tools, controlFlowToolNames: ['ask_user'] }) as never);
    expect(GetToolCallingMode(result.chatResult)).toBe('NativeImplicit');
    expect(result.success).toBe(true);
    expect(result.result).toBe(prose);
    expect(result.validationResult?.Success).toBe(true);
    expect(result.errorMessage).toBeUndefined();
    expect(lastPromptRun?.Success).toBe(true);
    expect(lastPromptRun?.Status).toBe('Completed');
  });

  it('still parses and validates a JSON envelope under implicit control flow', async () => {
    engine.GetEffectiveModelConfiguration = () => IMPLICIT;
    testLLM.Script({ kind: 'succeed', content: JSON.stringify({ taskComplete: true, message: 'all done' }) });
    const result = await runner.ExecutePrompt<{ taskComplete: boolean; message: string }>(makeParams(objectPrompt(), { tools, controlFlowToolNames: ['ask_user'] }) as never);
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ taskComplete: true, message: 'all done' });
  });

  it('leaves the hybrid and envelope paths unchanged: prose on an object prompt is still a validation failure', async () => {
    engine.GetEffectiveModelConfiguration = () => HYBRID;
    testLLM.Script({ kind: 'succeed', content: prose });
    const result = await runner.ExecutePrompt(makeParams(objectPrompt(), { tools: [tools[0]] }) as never);
    expect(GetToolCallingMode(result.chatResult)).toBe('Native');
    expect(result.validationResult?.Success).toBe(false);
  });
});

describe('ExecutePrompt — template data capture', () => {
  type ReferencedVariablesMock = Mock<(text: string) => ReferencedVariablesResult>;

  // No catalog configuration: the native tool-calling gate stays closed without the harness's "could not resolve" warning.
  const catalog = h.engine as unknown as { GetEffectiveModelConfiguration?: () => null };
  beforeEach(() => { catalog.GetEffectiveModelConfiguration = () => null; });
  afterEach(() => { delete catalog.GetEffectiveModelConfiguration; });

  /** Fixes the server default capture mode (`aiPromptRuns.templateDataCapture`) for one test. */
  const stubServerDefault = (mode: string): void => {
    vi.spyOn(AIPromptRunner.prototype as unknown as { GetServerTemplateDataCaptureDefault(): string }, 'GetServerTemplateDataCaptureDefault').mockReturnValue(mode);
  };

  /** Puts the mock template engine on the runner and returns its variable-analysis mock. */
  const useTemplateEngine = (): ReferencedVariablesMock => {
    const te = mockTemplateEngine() as { GetReferencedVariables: ReferencedVariablesMock };
    (runner as unknown as { _templateEngine: unknown })._templateEngine = te;
    return te.GetReferencedVariables;
  };

  /** Runs the prompt with the harness params plus `overrides` and returns the object stored in `AIPromptRun.Messages`. */
  const runAndReadStored = async (prompt: Record<string, unknown>, overrides: Record<string, unknown>): Promise<StoredPromptRunMessages> => {
    const result = await runner.ExecutePrompt(makeParams(prompt, overrides) as never);
    expect(result.success).toBe(true);
    return JSON.parse(String(result.promptRun?.Messages)) as StoredPromptRunMessages;
  };

  it('stores only the shape by default (None), without _CURRENT_PAYLOAD, and the messages as before', async () => {
    // No stub: the server default comes from mj.config, which the cosmiconfig mock reports as absent.
    useTemplateEngine();
    const stored = await runAndReadStored(makePrompt({ TemplateID: 'tmpl-parent' }), {
      templateMessageRole: 'system',
      data: { parentKey: 'p', _CURRENT_PAYLOAD: { x: 1 } },
    });
    expect(stored.dataCapture).toBe('None');
    expect(stored.dataShape?.data?.keys).toEqual({ parentKey: 3 });
    expect(stored).not.toHaveProperty('data');
    expect(stored).not.toHaveProperty('templateData');
    expect(stored.messages).toEqual([
      { role: 'system', content: 'rendered:tmpl-parent' },
      { role: 'user', content: 'Hello' },
    ]);
  });

  it('uses the prompt setting before the server default', async () => {
    stubServerDefault('None');
    const stored = await runAndReadStored(makePrompt({ TemplateDataCapture: 'Full' }), { data: { parentKey: 'p' } });
    expect(stored.dataCapture).toBe('Full');
    expect(stored.data).toEqual({ parentKey: 'p' });
    expect(stored).not.toHaveProperty('dataShape');
  });

  it('uses the call override before the prompt setting', async () => {
    stubServerDefault('Full');
    const stored = await runAndReadStored(makePrompt({ TemplateDataCapture: 'Full' }), { data: { parentKey: 'p' }, TemplateDataCapture: 'None' });
    expect(stored.dataCapture).toBe('None');
    expect(stored.dataShape?.data?.keys).toEqual({ parentKey: 3 });
    expect(stored).not.toHaveProperty('data');
  });

  it('uses the server default when the prompt has no setting', async () => {
    stubServerDefault('Full');
    const stored = await runAndReadStored(makePrompt({ TemplateDataCapture: null }), { data: { parentKey: 'p' } });
    expect(stored.dataCapture).toBe('Full');
    expect(stored.data).toEqual({ parentKey: 'p' });
  });

  it('Referenced: keeps only the keys that the parent and child templates read', async () => {
    stubServerDefault('Referenced');
    useTemplateEngine();
    const child = makePrompt({ ID: 'child-1', Name: 'Child', TemplateID: 'tmpl-child' });
    const stored = await runAndReadStored(makePrompt({ TemplateID: 'tmpl-parent' }), {
      conversationMessages: undefined,
      templateMessageRole: 'system',
      data: { parentKey: 'p', childKey: 'c', unusedKey: 'u' },
      childPrompts: [new ChildPromptParam({ prompt: child, contextUser: { ID: 'u1' }, data: {} } as never, 'analysis')],
    });
    expect(stored.dataCapture).toBe('Referenced');
    expect(stored.dataCaptureNote).toBeUndefined();
    expect(stored.data).toEqual({ parentKey: 'p', childKey: 'c' });
  });

  it('Referenced: stores Full with a note when the template analysis is incomplete', async () => {
    stubServerDefault('Referenced');
    useTemplateEngine().mockReturnValue({ Names: new Set(['parentKey']), Complete: false, Reason: 'x' });
    const stored = await runAndReadStored(makePrompt({ TemplateID: 'tmpl-parent' }), {
      templateMessageRole: 'system',
      data: { parentKey: 'p', otherKey: 'o', _CURRENT_PAYLOAD: { x: 1 } },
    });
    expect(stored.dataCapture).toBe('Full');
    expect(stored.dataCaptureNote).toContain('prompt "E2E Prompt": x');
    expect(stored.data).toEqual({ parentKey: 'p', otherKey: 'o' });
  });

  it('Referenced: stores Full with a note naming the prompt when its template is missing', async () => {
    // The override skips rendering, so the run succeeds although the template does not exist.
    stubServerDefault('Referenced');
    useTemplateEngine();
    const stored = await runAndReadStored(makePrompt({ TemplateID: 'tmpl-missing' }), {
      templateMessageRole: 'system',
      systemPromptOverride: 'override prompt',
      data: { parentKey: 'p' },
    });
    expect(stored.dataCapture).toBe('Full');
    expect(stored.dataCaptureNote).toContain('"E2E Prompt"');
    expect(stored.data).toEqual({ parentKey: 'p' });
    expect(stored.messages[0]).toEqual({ role: 'system', content: 'override prompt' });
  });

  it('parallel consolidated run: keeps the parallelExecution block and stores the shape (None)', async () => {
    stubServerDefault('None');
    useParallelStandIns();
    const stored = await runAndReadStored(makePrompt({ ParallelizationMode: 'ModelSpecific' }), { data: { parentKey: 'p' } });
    // The runner selects the model before the parallel step, so it plans one pre-selected task;
    // the coordinator stand-in reports two successful results.
    expect(stored.parallelExecution).toEqual({
      parallelizationMode: 'ModelSpecific', totalTasks: 1, successfulTasks: 2, failedTasks: 0, selectedTaskId: 't1', executionGroups: [0],
    });
    expect(stored.dataCapture).toBe('None');
    expect(stored.dataShape?.data?.keys).toEqual({ parentKey: 3 });
    expect(stored).not.toHaveProperty('data');
    expect(stored.messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  it('None (default): data that is not an object does not fail the run', async () => {
    const stored = await runAndReadStored(makePrompt(), { data: 'abc' });
    expect(stored.dataCapture).toBe('None');
    expect(stored.dataShape).toEqual({ data: { keyCount: 0, totalBytes: 5, keys: {}, keysElided: false } });
    expect(stored).not.toHaveProperty('data');
  });

  it('a capture error does not fail the run: the run saves None with a fixed note and logs the error', async () => {
    stubServerDefault('Referenced');
    useTemplateEngine().mockImplementation(() => { throw new Error('analysis failed near IT-SECRET-VALUE'); });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await runner.ExecutePrompt(makeParams(makePrompt({ TemplateID: 'tmpl-parent' }), {
      templateMessageRole: 'system',
      data: { parentKey: 'IT-SECRET-VALUE' },
    }) as never);
    await runner.WaitForPendingPromptRunSaves();

    expect(result.success).toBe(true);
    expect(lastPromptRun!.saveCount).toBeGreaterThanOrEqual(2);
    const messagesJSON = String(result.promptRun?.Messages);
    expect(JSON.parse(messagesJSON)).toEqual({
      dataCapture: 'None',
      dataCaptureNote: TEMPLATE_DATA_CAPTURE_FAILED_NOTE,
      messages: [
        { role: 'system', content: 'rendered:tmpl-parent' },
        { role: 'user', content: 'Hello' },
      ],
    });
    expect(messagesJSON).not.toContain('IT-SECRET-VALUE');
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('"E2E Prompt"'),
      expect.objectContaining({ message: 'analysis failed near IT-SECRET-VALUE' }),
    );
  });

  it('parallel consolidated run: a capture error keeps the parallelExecution block in the fallback', async () => {
    // A BigInt value cannot be serialized, so the Full capture fails at both write sites
    stubServerDefault('Full');
    useParallelStandIns();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stored = await runAndReadStored(makePrompt({ ParallelizationMode: 'ModelSpecific' }), { data: { big: 10n } });
    expect(stored).toEqual({
      dataCapture: 'None',
      dataCaptureNote: TEMPLATE_DATA_CAPTURE_FAILED_NOTE,
      parallelExecution: {
        parallelizationMode: 'ModelSpecific', totalTasks: 1, successfulTasks: 2, failedTasks: 0, selectedTaskId: 't1', executionGroups: [0],
      },
      messages: [{ role: 'user', content: 'Hello' }],
    });
  });

  describe('which prompt setting applies: the most specific prompt wins', () => {
    /** A child prompt param for `prompt`, with optional child prompts of its own. */
    const childPromptParam = (prompt: Record<string, unknown>, children: ChildPromptParam[] = []): ChildPromptParam =>
      new ChildPromptParam({ prompt, contextUser: { ID: 'u1' }, data: {}, childPrompts: children } as never, 'analysis');
    const childPrompt = (setting: string | null, id = 'child-1'): Record<string, unknown> =>
      makePrompt({ ID: id, Name: `Child ${id}`, TemplateID: 'tmpl-child', TemplateDataCapture: setting });

    /**
     * Runs a hierarchical prompt whose main prompt has `mainSetting`, and returns the stored object.
     * The hierarchical path adds the native tool-calling flags to `data`, so the tests match `parentKey` only.
     */
    const runHierarchical = (mainSetting: string | null, children: ChildPromptParam[], overrides: Record<string, unknown> = {}): Promise<StoredPromptRunMessages> => {
      stubServerDefault('None');
      useTemplateEngine();
      return runAndReadStored(makePrompt({ TemplateID: 'tmpl-parent', TemplateDataCapture: mainSetting }), {
        conversationMessages: undefined,
        templateMessageRole: 'system',
        data: { parentKey: 'p' },
        childPrompts: children,
        ...overrides,
      });
    };

    it('a child prompt value beats the main prompt (main None, child Full)', async () => {
      const stored = await runHierarchical('None', [childPromptParam(childPrompt('Full'))]);
      expect(stored.dataCapture).toBe('Full');
      expect(stored.data).toMatchObject({ parentKey: 'p' });
    });

    it('a child prompt value beats the main prompt (main Full, child None)', async () => {
      const stored = await runHierarchical('Full', [childPromptParam(childPrompt('None'))]);
      expect(stored.dataCapture).toBe('None');
      expect(stored).not.toHaveProperty('data');
      expect(stored.dataShape?.data?.keys).toMatchObject({ parentKey: 3 });
    });

    it('the main prompt value applies when the child prompt has none (main Full, child NULL)', async () => {
      const stored = await runHierarchical('Full', [childPromptParam(childPrompt(null))]);
      expect(stored.dataCapture).toBe('Full');
      expect(stored.data).toMatchObject({ parentKey: 'p' });
    });

    it('the call override beats a child prompt value', async () => {
      const stored = await runHierarchical('None', [childPromptParam(childPrompt('Full'))], { TemplateDataCapture: 'None' });
      expect(stored.dataCapture).toBe('None');
      expect(stored).not.toHaveProperty('data');
    });

    it('a nested child prompt (child of a child) value beats the main prompt', async () => {
      const grandchild = childPromptParam(childPrompt('Full', 'grandchild-1'));
      const stored = await runHierarchical('None', [childPromptParam(childPrompt(null), [grandchild])]);
      expect(stored.dataCapture).toBe('Full');
      expect(stored.data).toMatchObject({ parentKey: 'p' });
    });
  });
});
