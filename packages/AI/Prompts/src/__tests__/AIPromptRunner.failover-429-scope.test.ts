/**
 * Regression tests for #6402: failover on rate-limit (429) or quota errors must stay within
 * the prompt's listed AIPromptModel rows when SelectionStrategy='Specific', instead of silently
 * routing to unlisted power-match fallback models/vendors.
 *
 * All tests drive the real public API (`AIPromptRunner.ExecutePrompt`) with only package
 * boundaries mocked (AIEngine catalog, credential lookup, and scripted TestLLM driver).
 */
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
      for (const mv of state.modelVendors) {
        const k = norm(mv.ModelID);
        (map.get(k) ?? map.set(k, []).get(k)!).push(mv);
      }
      return map;
    },
    get PromptModelsByPromptID() {
      const map = new Map<string, Array<Record<string, unknown>>>();
      for (const pm of state.promptModels) {
        const k = norm(pm.PromptID);
        (map.get(k) ?? map.set(k, []).get(k)!).push(pm);
      }
      return map;
    },
    GetConfigurationChain(id: string) {
      const chain: Array<{ ID: string; ParentID: string | null }> = [];
      let cur: string | null = id;
      const seen = new Set<string>();
      while (cur) {
        if (seen.has(norm(cur))) break;
        const c = state.configurations.find(x => eq(x.ID, cur));
        if (!c) break;
        seen.add(norm(cur));
        chain.push(c);
        cur = c.ParentID;
      }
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
    CredentialEngine: {
      Instance: {
        Config: vi.fn().mockResolvedValue(undefined),
        Credentials: [],
        getCredentialById: () => null,
        getCredential: vi.fn().mockResolvedValue({ values: {} }),
      },
    },
  };
});

import { AIPromptRunner } from '../AIPromptRunner';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { StubLLMCreation } from './__fixtures__/llm-class-factory';
import { TestLLM, makeFailedChatResult } from '@memberjunction/unit-testing';
import {
  VENDOR_TYPE,
  MODEL_TYPE,
  VENDOR,
  makeModel,
  makeModelVendor,
  makePromptModel,
} from './__fixtures__/ai-metadata.fixtures';

const OPENROUTER_VENDOR_ID = '20000000-0000-4000-8000-000000000099';
const GPT_55_INSTANT_ID = '30000000-0000-4000-8000-000000000001';
const GPT_55_MINI_ID = '30000000-0000-4000-8000-000000000002';
const GPT_55_PRO_ID = '30000000-0000-4000-8000-000000000003';
const UNLISTED_OPENROUTER_MODEL_ID = '30000000-0000-4000-8000-000000000099';
const CLAUDE_LISTED_ID = '30000000-0000-4000-8000-000000000010';
const PROMPT_ID = '40000000-0000-4000-8000-000000000001';

const testLLM = new TestLLM();

let prSeq = 0;
class FakePromptRun {
  public ID = '';
  public LatestResult: { CompleteMessage: string } | null = null;
  public ModelSelection: string | null = null;
  public FailoverAttempts: number | null = 0;
  public FailoverErrors: string | null = null;
  public ModelID = '';
  public VendorID: string | null = null;
  public Status = '';
  NewRecord(): boolean { this.ID = `pr-${++prSeq}`; return true; }
  GetFieldByName(): null { return null; }
  async Save(): Promise<boolean> { return true; }
}

let lastPromptRun: FakePromptRun | null = null;
const fakeProvider = {
  GetEntityObject: vi.fn(async (entityName: string) => {
    if (entityName !== 'MJ: AI Prompt Runs') {
      throw new Error(`Unexpected entity '${entityName}' — expected 'MJ: AI Prompt Runs'`);
    }
    lastPromptRun = new FakePromptRun();
    return lastPromptRun;
  }),
};

function setupSageCatalog(options: {
  promptModels: Array<Record<string, unknown>>;
  extraModels?: Array<Record<string, unknown>>;
  extraModelVendors?: Array<Record<string, unknown>>;
}): void {
  const gpt55Vendor = makeModelVendor({
    ModelID: GPT_55_INSTANT_ID,
    VendorID: VENDOR.OpenAI,
    Vendor: 'OpenAI',
    DriverClass: 'OpenAILLM',
    APIName: 'gpt-5.5-instant',
    Priority: 100,
  });
  const unlistedVendor = makeModelVendor({
    ModelID: UNLISTED_OPENROUTER_MODEL_ID,
    VendorID: OPENROUTER_VENDOR_ID,
    Vendor: 'OpenRouter',
    DriverClass: 'OpenRouterLLM',
    APIName: 'openai/gpt-5.1-codex-max',
    Priority: 100,
  });
  const gpt55 = makeModel({
    ID: GPT_55_INSTANT_ID,
    Name: 'GPT 5.5 Instant',
    Vendor: 'OpenAI',
    AIModelTypeID: MODEL_TYPE.LLM,
    AIModelType: 'LLM',
    PowerRank: 60,
    ModelVendors: [gpt55Vendor],
  });
  const unlisted = makeModel({
    ID: UNLISTED_OPENROUTER_MODEL_ID,
    Name: 'GPT 5.1-codex-max',
    Vendor: 'OpenRouter',
    AIModelTypeID: MODEL_TYPE.LLM,
    AIModelType: 'LLM',
    PowerRank: 60,
    ModelVendors: [unlistedVendor],
  });

  h.state.vendorTypeDefinitions = [
    { ID: VENDOR_TYPE.InferenceProvider, Name: 'Inference Provider' },
    { ID: VENDOR_TYPE.ModelDeveloper, Name: 'Model Developer' },
  ];
  h.state.vendors = [
    { ID: VENDOR.OpenAI, Name: 'OpenAI' },
    { ID: VENDOR.Anthropic, Name: 'Anthropic' },
    { ID: OPENROUTER_VENDOR_ID, Name: 'OpenRouter' },
  ];
  h.state.modelTypes = [{ ID: MODEL_TYPE.LLM, Name: 'LLM' }];
  h.state.configurations = [];
  h.state.models = [gpt55, unlisted, ...(options.extraModels ?? [])] as Array<Record<string, unknown>>;
  h.state.modelVendors = [gpt55Vendor, unlistedVendor, ...(options.extraModelVendors ?? [])] as Array<Record<string, unknown>>;
  h.state.promptModels = options.promptModels;
  h.state.configuredDrivers = new Set(['OpenAILLM', 'AnthropicLLM', 'OpenRouterLLM']);
}

function makeSagePrompt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ID: PROMPT_ID,
    Name: 'Sage - System Prompt',
    Status: 'Active',
    TemplateID: null,
    SelectionStrategy: 'Specific',
    RequireSpecificModels: false,
    AIModelTypeID: MODEL_TYPE.LLM,
    OutputType: 'string',
    OutputExample: null,
    ValidationBehavior: 'Warn',
    FailoverStrategy: 'NextBestModel',
    FailoverMaxAttempts: 3,
    MaxRetries: 0,
    RetryDelayMS: 1,
    ParallelizationMode: 'None',
    ...overrides,
  };
}

function makeExecuteParams(prompt: Record<string, unknown>): Record<string, unknown> {
  return {
    prompt,
    contextUser: { ID: 'u1', Name: 'Test User' },
    provider: fakeProvider,
    conversationMessages: [{ role: 'user', content: 'Hello Sage' }],
    templateMessageRole: 'none',
    verbose: false,
  };
}

let runner: AIPromptRunner;

beforeEach(() => {
  vi.restoreAllMocks();
  testLLM.Reset();
  lastPromptRun = null;
  vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined as never);
  StubLLMCreation(testLLM);
  runner = new AIPromptRunner();
});

describe('AIPromptRunner — #6402 failover scope on 429 and quota errors', () => {
  it('does NOT fail over to an unlisted power-matched vendor/model on HTTP 429 (returned ChatResult)', async () => {
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
      ],
    });
    testLLM.Script(
      {
        kind: 'failResult',
        result: makeFailedChatResult({
          errorMessage: '429 Too Many Requests: rate limit exceeded',
          errorInfo: {
            errorType: 'RateLimit',
            severity: 'Retriable',
            canFailover: true,
            httpStatusCode: 429,
            providerErrorCode: 'rate_limit_exceeded',
          },
        }),
      },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);

    expect(result.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant']);
    expect(testLLM.CalledModels).not.toContain('openai/gpt-5.1-codex-max');
  });

  it('does NOT fail over to an unlisted power-matched vendor/model on a thrown 429 error', async () => {
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
      ],
    });
    const rateLimitError = Object.assign(new Error('Request failed with status 429'), { status: 429 });
    testLLM.Script(
      { kind: 'throw', error: rateLimitError },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);

    expect(result.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant']);
  });

  it('does NOT fail over to an unlisted power-matched vendor/model on quota/credit exhaustion (NoCredit)', async () => {
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
      ],
    });
    testLLM.Script(
      { kind: 'fail', error: new Error('Quota exceeded for current billing period') },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);

    expect(result.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant']);
  });

  it('fails over within listed AIPromptModel rows on 429, and stops once listed rows are exhausted', async () => {
    const claudeVendor = makeModelVendor({
      ModelID: CLAUDE_LISTED_ID,
      VendorID: VENDOR.Anthropic,
      Vendor: 'Anthropic',
      DriverClass: 'AnthropicLLM',
      APIName: 'claude-sonnet-4',
      Priority: 90,
    });
    const claude = makeModel({
      ID: CLAUDE_LISTED_ID,
      Name: 'Claude Sonnet 4',
      Vendor: 'Anthropic',
      AIModelTypeID: MODEL_TYPE.LLM,
      AIModelType: 'LLM',
      PowerRank: 65,
      ModelVendors: [claudeVendor],
    });
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
        makePromptModel({ PromptID: PROMPT_ID, ModelID: CLAUDE_LISTED_ID, VendorID: VENDOR.Anthropic, Priority: 80 }),
      ],
      extraModels: [claude],
      extraModelVendors: [claudeVendor],
    });

    // Case 1: primary listed hits 429, secondary listed succeeds
    testLLM.Script(
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'succeed', content: 'answered by listed secondary' },
    );
    const firstRun = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);
    expect(firstRun.success).toBe(true);
    expect(firstRun.result).toBe('answered by listed secondary');
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant', 'claude-sonnet-4']);

    // Case 2: both listed models hit 429 -> must NOT spill into unlisted OpenRouter model
    testLLM.Reset();
    testLLM.Script(
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );
    const secondRun = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);
    expect(secondRun.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant', 'claude-sonnet-4']);
  });

  it('does NOT allow the cross-provider last-resort escape to reach an unlisted model after 429s exhaust a single driver class', async () => {
    const miniVendor = makeModelVendor({
      ModelID: GPT_55_MINI_ID,
      VendorID: VENDOR.OpenAI,
      Vendor: 'OpenAI',
      DriverClass: 'OpenAILLM',
      APIName: 'gpt-5.5-mini',
      Priority: 90,
    });
    const proVendor = makeModelVendor({
      ModelID: GPT_55_PRO_ID,
      VendorID: VENDOR.OpenAI,
      Vendor: 'OpenAI',
      DriverClass: 'OpenAILLM',
      APIName: 'gpt-5.5-pro',
      Priority: 80,
    });
    const mini = makeModel({
      ID: GPT_55_MINI_ID, Name: 'GPT 5.5 Mini', Vendor: 'OpenAI',
      AIModelTypeID: MODEL_TYPE.LLM, AIModelType: 'LLM', PowerRank: 55, ModelVendors: [miniVendor],
    });
    const pro = makeModel({
      ID: GPT_55_PRO_ID, Name: 'GPT 5.5 Pro', Vendor: 'OpenAI',
      AIModelTypeID: MODEL_TYPE.LLM, AIModelType: 'LLM', PowerRank: 65, ModelVendors: [proVendor],
    });
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_MINI_ID, VendorID: VENDOR.OpenAI, Priority: 90 }),
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_PRO_ID, VendorID: VENDOR.OpenAI, Priority: 80 }),
      ],
      extraModels: [mini, pro],
      extraModelVendors: [miniVendor, proVendor],
    });

    testLLM.Script(
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt({ FailoverMaxAttempts: 3 })) as never);

    expect(result.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant', 'gpt-5.5-mini', 'gpt-5.5-pro']);
  });

  it('retries the listed model up to MaxRetries on 429 and still stops without calling unlisted fallbacks', async () => {
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
      ],
    });
    testLLM.Script(
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'fail', error: new Error('429 Too Many Requests') },
      { kind: 'succeed', content: 'should never be called on OpenRouter' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt({ MaxRetries: 1 })) as never);

    expect(result.success).toBe(false);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant', 'gpt-5.5-instant']);
  });

  it('preserves power-match fallback on non-429 ServiceUnavailable errors and records unlisted fallback metadata', async () => {
    setupSageCatalog({
      promptModels: [
        makePromptModel({ PromptID: PROMPT_ID, ModelID: GPT_55_INSTANT_ID, VendorID: VENDOR.OpenAI, Priority: 100 }),
      ],
    });
    testLLM.Script(
      { kind: 'fail', error: new Error('Service temporarily unavailable') },
      { kind: 'succeed', content: 'fallback answered outage' },
    );

    const result = await runner.ExecutePrompt(makeExecuteParams(makeSagePrompt()) as never);
    await runner.WaitForPendingPromptRunSaves();

    expect(result.success).toBe(true);
    expect(testLLM.CalledModels).toEqual(['gpt-5.5-instant', 'openai/gpt-5.1-codex-max']);
    expect(lastPromptRun).not.toBeNull();
    const modelSelection = JSON.parse(lastPromptRun!.ModelSelection ?? '{}') as {
      fallbackUsed?: boolean;
      unlistedFallbackUsed?: boolean;
      failoverSource?: string;
      failoverModelSelected?: string;
      failoverVendorSelected?: string;
    };
    expect(modelSelection.fallbackUsed).toBe(true);
    expect(modelSelection.unlistedFallbackUsed).toBe(true);
    expect(modelSelection.failoverSource).toBe('power-match-fallback');
    expect(modelSelection.failoverModelSelected).toBe(UNLISTED_OPENROUTER_MODEL_ID);
    expect(modelSelection.failoverVendorSelected).toBe(OPENROUTER_VENDOR_ID);
  });
});
