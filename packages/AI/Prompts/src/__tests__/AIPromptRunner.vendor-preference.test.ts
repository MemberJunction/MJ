/**
 * Comprehensive tests for Wave 1:
 *   - AI Configuration Ranked Vendor Preference Order (`VendorPreferenceOrder`, `VendorPreferenceMode`, `OverridePinnedVendors`)
 *   - Keyless (`RequiresAPIKey = false`) and explicit-opt-in (`RequiresExplicitVendorOptIn = true`) BaseLLM drivers
 *   - Production opt-in safety gate and `CredentialScope: 'RuntimeOnly'` enforcement
 *   - Seamless immediate CLI failover cascade (`cli_not_installed` -> `cli_not_authenticated` -> `cli_quota_exhausted` -> timeout -> cloud API)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const norm = (s: unknown): string => (s == null ? '' : String(s).trim().toLowerCase());
  const eq = (a: unknown, b: unknown): boolean => norm(a) === norm(b);

  type ConfigRow = { ID: string; Name: string; ParentID: string | null };
  type ConfigParamRow = { ConfigurationID: string; Name: string; Value: string | null };

  const state = {
    vendorTypeDefinitions: [] as Array<{ ID: string; Name: string }>,
    vendors: [] as Array<{ ID: string; Name: string; CredentialTypeID?: string | null }>,
    modelTypes: [] as Array<{ ID: string; Name: string }>,
    configurations: [] as ConfigRow[],
    configurationParams: [] as ConfigParamRow[],
    models: [] as Array<Record<string, unknown>>,
    modelVendors: [] as Array<Record<string, unknown>>,
    promptModels: [] as Array<Record<string, unknown>>,
    configuredDrivers: new Set<string>(),
  };

  let resolveFromChainFn: ((
    chain: ReadonlyArray<{ ID: string }>,
    getParam: (configId: string, name: string) => { Value: string | null } | null
  ) => unknown) | null = null;

  const setResolver = (
    fn: (
      chain: ReadonlyArray<{ ID: string }>,
      getParam: (configId: string, name: string) => { Value: string | null } | null
    ) => unknown
  ): void => {
    resolveFromChainFn = fn;
  };

  const getConfigurationChain = (id: string): ConfigRow[] => {
    const chain: ConfigRow[] = [];
    const seen = new Set<string>();
    let cur: string | null = id;
    while (cur) {
      if (seen.has(norm(cur))) break;
      const cfg = state.configurations.find(c => eq(c.ID, cur));
      if (!cfg) break;
      seen.add(norm(cur));
      chain.push(cfg);
      cur = cfg.ParentID;
    }
    return chain;
  };

  const getConfigurationParam = (configurationId: string, paramName: string): ConfigParamRow | null => {
    const lowerName = paramName.toLowerCase();
    return state.configurationParams.find(
      p => eq(p.ConfigurationID, configurationId) && p.Name.toLowerCase() === lowerName
    ) ?? null;
  };

  const engine = {
    Config: vi.fn().mockResolvedValue(undefined),
    get VendorTypeDefinitions() { return state.vendorTypeDefinitions; },
    get Vendors() { return state.vendors; },
    get ModelTypes() { return state.modelTypes; },
    get Configurations() { return state.configurations; },
    get ConfigurationParams() { return state.configurationParams; },
    get Models() { return state.models; },
    get ModelVendors() { return state.modelVendors; },
    get PromptModels() { return state.promptModels; },
    get InferenceProviderTypeID() {
      return state.vendorTypeDefinitions.find(v => v.Name === 'Inference Provider')?.ID;
    },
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
    GetConfigurationChain: getConfigurationChain,
    GetConfigurationParam: getConfigurationParam,
    GetVendorPreferenceConfig(configurationId?: string) {
      if (!configurationId || !resolveFromChainFn) return null;
      return resolveFromChainFn(getConfigurationChain(configurationId), getConfigurationParam);
    },
    HasCredentialBindings() { return false; },
    GetCredentialBindingsForTarget() { return []; },
  };

  return {
    state,
    engine,
    setResolver,
    getApiKey: (driverClass: string) => (state.configuredDrivers.has(driverClass) ? 'sk-test-key' : ''),
  };
});

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, AIEngine: { Instance: h.engine } };
});

vi.mock('@memberjunction/ai', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const realCredentialScopeAllows = actual.CredentialScopeAllows as (scope: unknown, tier: string) => boolean;
  return {
    ...actual,
    GetAIAPIKey: (driverClass: string, apiKeys?: Array<{ driverClass: string; apiKey: string }>, _verbose?: boolean, scope?: unknown) => {
      const explicit = apiKeys?.find(k => k.driverClass === driverClass)?.apiKey;
      if (explicit) return explicit;
      if (!realCredentialScopeAllows(scope, 'Environment')) return '';
      return h.getApiKey(driverClass);
    },
  };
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

import { MJGlobal } from '@memberjunction/global';
import {
  BaseLLM,
  ChatParams,
  ChatResult,
  ClassifyParams,
  ClassifyResult,
  SummarizeParams,
  SummarizeResult,
  ModelUsage,
  type AIErrorInfo,
  type CredentialScope,
} from '@memberjunction/ai';
import {
  ResolveVendorPreferenceFromChain,
  AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
  AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
  AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
} from '@memberjunction/ai-engine-base';
import { AIPromptRunner } from '../AIPromptRunner';
import type { ModelVendorCandidate } from '../BaseModelRunner';
import {
  VENDOR_TYPE,
  MODEL_TYPE,
  makeModel,
  makeModelVendor,
  makePromptModel,
} from '@memberjunction/unit-testing';

// Wire the real ResolveVendorPreferenceFromChain into the mocked engine
h.setResolver((chain, getParam) =>
  ResolveVendorPreferenceFromChain(chain, (cfgId, name) => getParam(cfgId, name) as never)
);

// ---------------------------------------------------------------------------
// Test UUIDs for vendors, models, and configurations
// ---------------------------------------------------------------------------
const CLI_VENDOR = {
  Antigravity: 'A1000000-0000-0000-0000-000000000001',
  ClaudeCode: 'A1000000-0000-0000-0000-000000000002',
  Codex: 'A1000000-0000-0000-0000-000000000003',
  GrokBuild: 'A1000000-0000-0000-0000-000000000004',
  Google: 'A1000000-0000-0000-0000-000000000010',
  VertexAI: 'A1000000-0000-0000-0000-000000000011',
  Anthropic: 'A1000000-0000-0000-0000-000000000012',
  OpenRouter: 'A1000000-0000-0000-0000-000000000013',
  Bedrock: 'A1000000-0000-0000-0000-000000000014',
} as const;

const TEST_MODEL = {
  Gemini3Flash: 'B1000000-0000-0000-0000-000000000001',
  ClaudeOpus45: 'B1000000-0000-0000-0000-000000000002',
} as const;

const TEST_CONFIG = {
  Standard: 'C1000000-0000-0000-0000-000000000001',
  DevCli: 'C1000000-0000-0000-0000-000000000002',
  DevCliStrict: 'C1000000-0000-0000-0000-000000000003',
  DevCliChildOverride: 'C1000000-0000-0000-0000-000000000004',
  DevCliOverridePinned: 'C1000000-0000-0000-0000-000000000005',
} as const;

// ---------------------------------------------------------------------------
// Scripted BaseLLM subclasses registered in the real ClassFactory
// ---------------------------------------------------------------------------
type DriverBehavior = (params: ChatParams, apiKey: string) => Promise<ChatResult>;
const driverBehaviors = new Map<string, DriverBehavior>();
const callLog: Array<{ driverClass: string; model: string; apiKey: string }> = [];

function makeSuccessResult(text: string): ChatResult {
  const start = new Date();
  const res = new ChatResult(true, start, new Date());
  res.data = {
    choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop', index: 0 }],
    usage: new ModelUsage(12, 8),
  };
  return res;
}

class CliHarnessError extends Error {
  public readonly errorInfo: AIErrorInfo;
  constructor(message: string, errorInfo: AIErrorInfo) {
    super(message);
    this.name = 'CliHarnessError';
    this.errorInfo = errorInfo;
  }
}

abstract class ScriptedBaseLLM extends BaseLLM {
  protected abstract get driverKey(): string;

  protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
    callLog.push({ driverClass: this.driverKey, model: params.model, apiKey: this.apiKey });
    const behavior = driverBehaviors.get(this.driverKey);
    if (behavior) {
      return behavior(params, this.apiKey);
    }
    return makeSuccessResult(`ok from ${this.driverKey}`);
  }

  protected async createStreamingRequest(): Promise<AsyncIterable<string>> {
    return { async *[Symbol.asyncIterator]() { yield 'ok'; } };
  }

  protected processStreamingChunk(chunk: string): { content: string } {
    return { content: chunk };
  }

  protected finalizeStreamingResponse(accumulatedContent: string | null | undefined): ChatResult {
    return makeSuccessResult(accumulatedContent ?? '');
  }

  public async ClassifyText(_params: ClassifyParams): Promise<ClassifyResult> {
    throw new Error('Not implemented');
  }

  public async SummarizeText(_params: SummarizeParams): Promise<SummarizeResult> {
    throw new Error('Not implemented');
  }
}

class AntigravityCliTestLLM extends ScriptedBaseLLM {
  public static override readonly RequiresAPIKey: boolean = false;
  public static override readonly RequiresExplicitVendorOptIn: boolean = true;
  protected get driverKey(): string { return 'AntigravityCliTestLLM'; }
}

class ClaudeCodeCliTestLLM extends ScriptedBaseLLM {
  public static override readonly RequiresAPIKey: boolean = false;
  public static override readonly RequiresExplicitVendorOptIn: boolean = true;
  protected get driverKey(): string { return 'ClaudeCodeCliTestLLM'; }
}

class CodexCliTestLLM extends ScriptedBaseLLM {
  public static override readonly RequiresAPIKey: boolean = false;
  public static override readonly RequiresExplicitVendorOptIn: boolean = true;
  protected get driverKey(): string { return 'CodexCliTestLLM'; }
}

class GrokBuildCliTestLLM extends ScriptedBaseLLM {
  public static override readonly RequiresAPIKey: boolean = false;
  public static override readonly RequiresExplicitVendorOptIn: boolean = true;
  protected get driverKey(): string { return 'GrokBuildCliTestLLM'; }
}

class GoogleCloudTestLLM extends ScriptedBaseLLM {
  protected get driverKey(): string { return 'GoogleCloudTestLLM'; }
}

class VertexCloudTestLLM extends ScriptedBaseLLM {
  protected get driverKey(): string { return 'VertexCloudTestLLM'; }
}

class AnthropicCloudTestLLM extends ScriptedBaseLLM {
  protected get driverKey(): string { return 'AnthropicCloudTestLLM'; }
}

class OpenRouterCloudTestLLM extends ScriptedBaseLLM {
  protected get driverKey(): string { return 'OpenRouterCloudTestLLM'; }
}

class BedrockCloudTestLLM extends ScriptedBaseLLM {
  protected get driverKey(): string { return 'BedrockCloudTestLLM'; }
}

MJGlobal.Instance.ClassFactory.Register(BaseLLM, AntigravityCliTestLLM, 'AntigravityCliTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, ClaudeCodeCliTestLLM, 'ClaudeCodeCliTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, CodexCliTestLLM, 'CodexCliTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, GrokBuildCliTestLLM, 'GrokBuildCliTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, GoogleCloudTestLLM, 'GoogleCloudTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, VertexCloudTestLLM, 'VertexCloudTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, AnthropicCloudTestLLM, 'AnthropicCloudTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, OpenRouterCloudTestLLM, 'OpenRouterCloudTestLLM', 1000);
MJGlobal.Instance.ClassFactory.Register(BaseLLM, BedrockCloudTestLLM, 'BedrockCloudTestLLM', 1000);

// ---------------------------------------------------------------------------
// Catalog + runner helpers
// ---------------------------------------------------------------------------
const DEV_PREFERENCE_ORDER = [
  'Antigravity CLI',
  'Claude Code CLI',
  'Codex CLI',
  'Grok Build CLI',
  'Google',
  'Vertex AI',
  'Anthropic',
];

function seedCatalog(configuredCloudDrivers: string[] = [
  'GoogleCloudTestLLM',
  'VertexCloudTestLLM',
  'AnthropicCloudTestLLM',
  'OpenRouterCloudTestLLM',
  'BedrockCloudTestLLM',
]): void {
  h.state.vendorTypeDefinitions = [
    { ID: VENDOR_TYPE.ModelDeveloper, Name: 'Model Developer' },
    { ID: VENDOR_TYPE.InferenceProvider, Name: 'Inference Provider' },
  ];
  h.state.modelTypes = [
    { ID: MODEL_TYPE.LLM, Name: 'LLM' },
  ];
  h.state.vendors = [
    { ID: CLI_VENDOR.Antigravity, Name: 'Antigravity CLI' },
    { ID: CLI_VENDOR.ClaudeCode, Name: 'Claude Code CLI' },
    { ID: CLI_VENDOR.Codex, Name: 'Codex CLI' },
    { ID: CLI_VENDOR.GrokBuild, Name: 'Grok Build CLI' },
    { ID: CLI_VENDOR.Google, Name: 'Google' },
    { ID: CLI_VENDOR.VertexAI, Name: 'Vertex AI' },
    { ID: CLI_VENDOR.Anthropic, Name: 'Anthropic' },
    { ID: CLI_VENDOR.OpenRouter, Name: 'OpenRouter' },
    { ID: CLI_VENDOR.Bedrock, Name: 'Amazon Bedrock' },
  ];
  h.state.configurations = [
    { ID: TEST_CONFIG.Standard, Name: 'Standard', ParentID: null },
    { ID: TEST_CONFIG.DevCli, Name: 'Dev CLI', ParentID: null },
    { ID: TEST_CONFIG.DevCliStrict, Name: 'Dev CLI Strict', ParentID: null },
    { ID: TEST_CONFIG.DevCliChildOverride, Name: 'Dev CLI Child Override', ParentID: TEST_CONFIG.DevCli },
    { ID: TEST_CONFIG.DevCliOverridePinned, Name: 'Dev CLI Override Pinned', ParentID: null },
  ];
  h.state.configurationParams = [
    {
      ConfigurationID: TEST_CONFIG.DevCli,
      Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
      Value: JSON.stringify(DEV_PREFERENCE_ORDER),
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliStrict,
      Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
      Value: JSON.stringify(['Antigravity CLI', 'Google']),
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliStrict,
      Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
      Value: 'Strict',
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliChildOverride,
      Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
      Value: 'Strict',
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliChildOverride,
      Name: AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
      Value: 'true',
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliOverridePinned,
      Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
      Value: JSON.stringify(DEV_PREFERENCE_ORDER),
    },
    {
      ConfigurationID: TEST_CONFIG.DevCliOverridePinned,
      Name: AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
      Value: 'true',
    },
  ];

  // Gemini 3 Flash (PowerRank 22): served by CLI vendors (Priority 1), Google (10), Vertex AI (20), OpenRouter (50 - unranked)
  const flashVendors = [
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.Antigravity, Vendor: 'Antigravity CLI', DriverClass: 'AntigravityCliTestLLM', APIName: 'gemini-3-flash', Priority: 1 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.ClaudeCode, Vendor: 'Claude Code CLI', DriverClass: 'ClaudeCodeCliTestLLM', APIName: 'gemini-3-flash', Priority: 1 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.Codex, Vendor: 'Codex CLI', DriverClass: 'CodexCliTestLLM', APIName: 'gemini-3-flash', Priority: 1 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.GrokBuild, Vendor: 'Grok Build CLI', DriverClass: 'GrokBuildCliTestLLM', APIName: 'gemini-3-flash', Priority: 1 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.Google, Vendor: 'Google', DriverClass: 'GoogleCloudTestLLM', APIName: 'gemini-3-flash', Priority: 10 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.VertexAI, Vendor: 'Vertex AI', DriverClass: 'VertexCloudTestLLM', APIName: 'gemini-3-flash', Priority: 20 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.OpenRouter, Vendor: 'OpenRouter', DriverClass: 'OpenRouterCloudTestLLM', APIName: 'google/gemini-3-flash', Priority: 50 }),
    makeModelVendor({ ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.Bedrock, Vendor: 'Amazon Bedrock', DriverClass: 'BedrockCloudTestLLM', APIName: 'bedrock-gemini-3-flash', Priority: 30 }),
  ];

  // Claude Opus 4.5 (PowerRank 21): served by Claude Code CLI (Priority 1), Anthropic (10), Bedrock (40 - unranked)
  const opusVendors = [
    makeModelVendor({ ModelID: TEST_MODEL.ClaudeOpus45, VendorID: CLI_VENDOR.ClaudeCode, Vendor: 'Claude Code CLI', DriverClass: 'ClaudeCodeCliTestLLM', APIName: 'claude-opus-4-5', Priority: 1 }),
    makeModelVendor({ ModelID: TEST_MODEL.ClaudeOpus45, VendorID: CLI_VENDOR.Anthropic, Vendor: 'Anthropic', DriverClass: 'AnthropicCloudTestLLM', APIName: 'claude-opus-4-5', Priority: 10 }),
    makeModelVendor({ ModelID: TEST_MODEL.ClaudeOpus45, VendorID: CLI_VENDOR.Bedrock, Vendor: 'Amazon Bedrock', DriverClass: 'BedrockCloudTestLLM', APIName: 'us.anthropic.claude-opus-4-5', Priority: 40 }),
  ];

  const geminiFlash = makeModel({
    ID: TEST_MODEL.Gemini3Flash,
    Name: 'Gemini 3 Flash',
    PowerRank: 22,
    DriverClass: 'GoogleCloudTestLLM',
    APIName: 'gemini-3-flash',
    ModelVendors: flashVendors,
  });
  const claudeOpus = makeModel({
    ID: TEST_MODEL.ClaudeOpus45,
    Name: 'Claude Opus 4.5',
    PowerRank: 21,
    DriverClass: 'AnthropicCloudTestLLM',
    APIName: 'claude-opus-4-5',
    ModelVendors: opusVendors,
  });

  h.state.models = [geminiFlash as never, claudeOpus as never];
  h.state.modelVendors = [...flashVendors, ...opusVendors] as never;
  h.state.promptModels = [];
  h.state.configuredDrivers = new Set(configuredCloudDrivers);
}

function makePrompt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ID: 'prompt-vp-1',
    Name: 'Vendor Preference Prompt',
    Status: 'Active',
    SelectionStrategy: 'Default',
    AIModelTypeID: MODEL_TYPE.LLM,
    MinPowerRank: null,
    PowerPreference: null,
    RequireSpecificModels: false,
    FailoverStrategy: 'NextBestModel',
    FailoverMaxAttempts: 3,
    MaxRetries: 2,
    RetryDelayMS: 5000,
    ...overrides,
  };
}

interface SelectModelResult {
  model: { ID: string; Name: string } | null;
  vendorDriverClass?: string;
  vendorApiName?: string;
  modelEffortLevel?: number;
  promptModelConfiguration?: Record<string, unknown> | null;
  allCandidates?: ModelVendorCandidate[];
}

async function selectModel(
  runner: AIPromptRunner,
  prompt: Record<string, unknown>,
  opts: {
    explicitModelId?: string;
    configurationId?: string;
    vendorId?: string;
    credentialScope?: CredentialScope;
    apiKeys?: Array<{ driverClass: string; apiKey: string }>;
  } = {}
): Promise<SelectModelResult> {
  const params = {
    verbose: false,
    contextUser: undefined,
    CredentialScope: opts.credentialScope,
    apiKeys: opts.apiKeys,
  };
  return (runner as unknown as {
    selectModel(
      p: unknown,
      e?: string,
      u?: unknown,
      c?: string,
      v?: string,
      params?: unknown
    ): Promise<SelectModelResult>;
  }).selectModel(prompt, opts.explicitModelId, undefined, opts.configurationId, opts.vendorId, params);
}

interface FailoverPromptRunRecord {
  FailoverAttempts: number | null;
  FailoverErrors: string | null;
  FailoverDurations: string | null;
  TotalFailoverDuration: number | null;
  OriginalModelID: string;
  ModelID: string;
  VendorID: string | null;
}

function makePromptRunRecord(originalModelId: string, vendorId: string | null): FailoverPromptRunRecord {
  return {
    FailoverAttempts: 0,
    FailoverErrors: null,
    FailoverDurations: null,
    TotalFailoverDuration: null,
    OriginalModelID: originalModelId,
    ModelID: originalModelId,
    VendorID: vendorId,
  };
}

describe('AIPromptRunner — AI Configuration Vendor Preference & Keyless/CLI Failover', () => {
  let runner: AIPromptRunner;
  const originalCliEnv = process.env.MJ_ENABLE_CLI_HARNESS_LLMS;

  beforeEach(() => {
    delete process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
    driverBehaviors.clear();
    callLog.length = 0;
    runner = new AIPromptRunner();
    seedCatalog();
  });

  afterEach(() => {
    if (originalCliEnv === undefined) {
      delete process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
    } else {
      process.env.MJ_ENABLE_CLI_HARNESS_LLMS = originalCliEnv;
    }
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Ranked VendorPreferenceOrder across Specific, Default, and Explicit
  // -------------------------------------------------------------------------
  describe('1. Ranked VendorPreferenceOrder across selection strategies', () => {
    it('ranks CLI vendors ahead of cloud vendors under SelectionStrategy="Specific" (VendorID=null)', async () => {
      h.state.promptModels = [
        makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.Gemini3Flash, VendorID: null, Priority: 10 }),
        makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.ClaudeOpus45, VendorID: null, Priority: 5 }),
      ] as never;

      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }), {
        configurationId: TEST_CONFIG.DevCli,
      });

      expect(r.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(r.vendorDriverClass).toBe('AntigravityCliTestLLM');

      const flashCandidates = (r.allCandidates ?? []).filter(c => c.model.ID === TEST_MODEL.Gemini3Flash);
      expect(flashCandidates.map(c => c.vendorName)).toEqual([
        'Antigravity CLI',
        'Claude Code CLI',
        'Codex CLI',
        'Grok Build CLI',
        'Google',
        'Vertex AI',
        'OpenRouter',      // unranked: Priority 50
        'Amazon Bedrock',  // unranked: Priority 30
      ]);

      // Model-to-model ordering preserved: all Gemini 3 Flash candidates come before Claude Opus 4.5
      const allModelsOrder = (r.allCandidates ?? []).map(c => c.model.ID);
      const lastFlashIdx = allModelsOrder.lastIndexOf(TEST_MODEL.Gemini3Flash);
      const firstOpusIdx = allModelsOrder.indexOf(TEST_MODEL.ClaudeOpus45);
      expect(lastFlashIdx).toBeLessThan(firstOpusIdx);
    });

    it('ranks CLI vendors ahead of cloud vendors under SelectionStrategy="Default" while preserving model ordering', async () => {
      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCli,
      });

      expect(r.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(r.vendorDriverClass).toBe('AntigravityCliTestLLM');

      const all = r.allCandidates ?? [];
      const flashVendors = all.filter(c => c.model.ID === TEST_MODEL.Gemini3Flash).map(c => c.vendorName);
      const opusVendors = all.filter(c => c.model.ID === TEST_MODEL.ClaudeOpus45).map(c => c.vendorName);

      expect(flashVendors).toEqual([
        'Antigravity CLI',
        'Claude Code CLI',
        'Codex CLI',
        'Grok Build CLI',
        'Google',
        'Vertex AI',
        'OpenRouter',
        'Amazon Bedrock',
      ]);
      expect(opusVendors).toEqual([
        'Claude Code CLI',
        'Anthropic',
        'Amazon Bedrock',
      ]);

      // All Gemini 3 Flash vendors must strictly precede Claude Opus 4.5 vendors despite higher Bedrock/OpenRouter priorities
      const lastFlashIdx = all.map(c => c.model.ID).lastIndexOf(TEST_MODEL.Gemini3Flash);
      const firstOpusIdx = all.map(c => c.model.ID).indexOf(TEST_MODEL.ClaudeOpus45);
      expect(lastFlashIdx).toBeLessThan(firstOpusIdx);
    });

    it('ranks CLI vendors ahead of cloud vendors under explicit modelId override', async () => {
      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        explicitModelId: TEST_MODEL.ClaudeOpus45,
        configurationId: TEST_CONFIG.DevCli,
      });

      expect(r.model?.ID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(r.vendorDriverClass).toBe('ClaudeCodeCliTestLLM');
      expect((r.allCandidates ?? []).map(c => c.vendorName)).toEqual([
        'Claude Code CLI',
        'Anthropic',
        'Amazon Bedrock',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // 2 & 3. Prefer vs Strict mode
  // -------------------------------------------------------------------------
  describe('2 & 3. VendorPreferenceMode: Prefer vs Strict', () => {
    it('keeps unranked active vendors sorted by AIModelVendor.Priority DESC under Prefer mode', async () => {
      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        explicitModelId: TEST_MODEL.Gemini3Flash,
        configurationId: TEST_CONFIG.DevCli,
      });

      // OpenRouter (Priority 50) and Amazon Bedrock (Priority 30) are unranked -> follow ranked list in Priority DESC
      const vendorNames = (r.allCandidates ?? []).map(c => c.vendorName);
      expect(vendorNames.slice(-2)).toEqual(['OpenRouter', 'Amazon Bedrock']);
    });

    it('excludes unranked vendors under VendorPreferenceMode="Strict" while honoring explicit runtime vendorId', async () => {
      const strictOnly = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        explicitModelId: TEST_MODEL.Gemini3Flash,
        configurationId: TEST_CONFIG.DevCliStrict,
      });
      expect((strictOnly.allCandidates ?? []).map(c => c.vendorName)).toEqual([
        'Antigravity CLI',
        'Google',
      ]);

      // Explicit runtime vendorId override stays #1 even if not in Strict list
      const withOverride = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        explicitModelId: TEST_MODEL.Gemini3Flash,
        configurationId: TEST_CONFIG.DevCliStrict,
        vendorId: CLI_VENDOR.VertexAI,
      });
      expect((withOverride.allCandidates ?? []).map(c => c.vendorName)).toEqual([
        'Vertex AI',
        'Antigravity CLI',
        'Google',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Configuration inheritance chain
  // -------------------------------------------------------------------------
  describe('4. Configuration inheritance (ParentID chain)', () => {
    it('child inherits VendorPreferenceOrder from parent and overrides Mode and OverridePinnedVendors', async () => {
      h.state.promptModels = [{
        ...makePromptModel({
          PromptID: 'prompt-vp-1',
          ModelID: TEST_MODEL.ClaudeOpus45,
          VendorID: CLI_VENDOR.Anthropic,
          Priority: 10,
        }),
        EffortLevel: 75,
        PromptConfigurationObject: { temperature: 0.25 },
      }] as never;

      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }), {
        configurationId: TEST_CONFIG.DevCliChildOverride,
      });

      // Inherited order includes Claude Code CLI & Anthropic, excludes Amazon Bedrock (Strict override from child),
      // and expands pinned Anthropic vendor because child sets OverridePinnedVendors=true.
      expect(r.model?.ID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(r.vendorDriverClass).toBe('ClaudeCodeCliTestLLM');
      expect((r.allCandidates ?? []).map(c => c.vendorName)).toEqual([
        'Claude Code CLI',
        'Anthropic',
      ]);
      expect(r.modelEffortLevel).toBe(75);
      expect(r.promptModelConfiguration).toEqual({ temperature: 0.25 });
    });
  });

  // -------------------------------------------------------------------------
  // 5. Pinned AIPromptModel.VendorID vs OverridePinnedVendors
  // -------------------------------------------------------------------------
  describe('5. Pinned AIPromptModel.VendorID and OverridePinnedVendors', () => {
    it('preserves pinned VendorID when OverridePinnedVendors is false (Specific & Default)', async () => {
      const promptConfig = { temperature: 0.15 };
      h.state.promptModels = [{
        ...makePromptModel({
          PromptID: 'prompt-vp-1',
          ModelID: TEST_MODEL.ClaudeOpus45,
          VendorID: CLI_VENDOR.Anthropic,
          Priority: 10,
        }),
        EffortLevel: 50,
        PromptConfigurationObject: promptConfig,
      }] as never;

      // Specific strategy with DevCli (OverridePinnedVendors defaults to false) -> stays pinned to Anthropic only
      const specific = await selectModel(runner, makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }), {
        configurationId: TEST_CONFIG.DevCli,
      });
      expect(specific.vendorDriverClass).toBe('AnthropicCloudTestLLM');
      expect((specific.allCandidates ?? []).map(c => c.vendorName)).toEqual(['Anthropic']);

      // Default strategy with DevCli (OverridePinnedVendors = false) -> PromptModelVendorIndex still picks Anthropic
      const def = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCli,
      });
      expect(def.model?.ID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(def.vendorDriverClass).toBe('AnthropicCloudTestLLM');
      expect(def.modelEffortLevel).toBe(50);
      expect(def.promptModelConfiguration).toEqual(promptConfig);
    });

    it('expands pinned VendorID across ranked vendors and preserves EffortLevel + PromptConfigurationObject when OverridePinnedVendors=true', async () => {
      const promptConfig = { temperature: 0.3 };
      h.state.promptModels = [{
        ...makePromptModel({
          PromptID: 'prompt-vp-1',
          ModelID: TEST_MODEL.ClaudeOpus45,
          VendorID: CLI_VENDOR.Anthropic,
          Priority: 10,
        }),
        EffortLevel: 80,
        PromptConfigurationObject: promptConfig,
      }] as never;

      // Specific strategy
      const specific = await selectModel(runner, makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }), {
        configurationId: TEST_CONFIG.DevCliOverridePinned,
      });
      expect(specific.vendorDriverClass).toBe('ClaudeCodeCliTestLLM');
      expect((specific.allCandidates ?? []).map(c => c.vendorName)).toEqual([
        'Claude Code CLI',
        'Anthropic',
        'Amazon Bedrock',
      ]);
      for (const candidate of specific.allCandidates ?? []) {
        expect(candidate.effortLevel).toBe(80);
        expect(candidate.promptModelConfiguration).toEqual(promptConfig);
      }

      // Default strategy (isPromptModelVendor must be false so PromptModelVendorIndex does NOT swap Anthropic ahead of CLI)
      const def = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCliOverridePinned,
      });
      expect(def.model?.ID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(def.vendorDriverClass).toBe('ClaudeCodeCliTestLLM');
      expect(def.modelEffortLevel).toBe(80);
      expect(def.promptModelConfiguration).toEqual(promptConfig);
      for (const candidate of def.allCandidates ?? []) {
        expect(candidate.isPromptModelVendor).toBe(false);
        expect(candidate.effortLevel).toBe(80);
        expect(candidate.promptModelConfiguration).toEqual(promptConfig);
      }
    });
  });

  // -------------------------------------------------------------------------
  // 6. Production opt-in safety gate
  // -------------------------------------------------------------------------
  describe('6. Production safety gate for RequiresExplicitVendorOptIn drivers', () => {
    it('NEVER selects RequiresExplicitVendorOptIn CLI drivers under Standard/no config even when all cloud keys are missing', async () => {
      seedCatalog([]); // ZERO cloud API keys configured!

      const standardResult = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.Standard,
      });
      expect(standardResult.model).toBeNull();
      const standardDrivers = (standardResult.allCandidates ?? []).map(c => c.driverClass);
      expect(standardDrivers).not.toContain('AntigravityCliTestLLM');
      expect(standardDrivers).not.toContain('ClaudeCodeCliTestLLM');
      expect(standardDrivers).not.toContain('CodexCliTestLLM');
      expect(standardDrivers).not.toContain('GrokBuildCliTestLLM');

      const noConfigResult = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }));
      expect(noConfigResult.model).toBeNull();
      const noConfigDrivers = (noConfigResult.allCandidates ?? []).map(c => c.driverClass);
      expect(noConfigDrivers).not.toContain('AntigravityCliTestLLM');
    });

    it('allows RequiresExplicitVendorOptIn drivers when MJ_ENABLE_CLI_HARNESS_LLMS=1 is explicitly set', async () => {
      seedCatalog([]); // No cloud keys
      process.env.MJ_ENABLE_CLI_HARNESS_LLMS = '1';

      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.Standard,
      });
      expect(r.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(r.vendorDriverClass).toBe('AntigravityCliTestLLM');
    });

    it('runs a prompt pinned to a cloud vendor on a subscription CLI when only the env opt-in is set, and on its pinned vendor once that has a key', async () => {
      // The Loop agent type's system prompt has this shape: 'Specific', every row pinned to a cloud vendor.
      const pinnedPrompt = makePrompt({ SelectionStrategy: 'Specific' });
      const seedPinned = (cloudDrivers: string[]) => {
        seedCatalog(cloudDrivers);
        h.state.promptModels = [
          makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.Gemini3Flash, VendorID: CLI_VENDOR.Google, Priority: 20 }),
        ] as never;
      };
      process.env.MJ_ENABLE_CLI_HARNESS_LLMS = '1';

      seedPinned([]);
      const onSubscription = await selectModel(runner, pinnedPrompt);
      expect(onSubscription.model?.ID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(onSubscription.vendorDriverClass).toBe('ClaudeCodeCliTestLLM');

      seedPinned(['GoogleCloudTestLLM']);
      const onKey = await selectModel(runner, pinnedPrompt);
      expect(onKey.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(onKey.vendorDriverClass).toBe('GoogleCloudTestLLM');

      delete process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
      seedPinned([]);
      expect((await selectModel(runner, pinnedPrompt)).model).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 7. CredentialScope: 'RuntimeOnly' excludes keyless drivers
  // -------------------------------------------------------------------------
  describe('7. CredentialScope RuntimeOnly excludes keyless drivers', () => {
    it('excludes RequiresAPIKey=false CLI drivers during model selection under RuntimeOnly scope', async () => {
      const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCli,
        credentialScope: 'RuntimeOnly',
      });

      // Under RuntimeOnly with no caller-supplied apiKeys, neither keyless CLI drivers nor env-keyed cloud drivers are available
      expect(r.model).toBeNull();
    });

    it('rejects keyless CLI driver execution in executeModel when CredentialScope is RuntimeOnly and no runtime key is given', async () => {
      const flashModel = h.state.models[0];
      await expect(
        (runner as unknown as {
          executeModel(
            model: unknown,
            renderedPrompt: string,
            prompt: unknown,
            params: unknown,
            vendorId: string | null,
            conversationMessages: undefined,
            templateMessageRole: string,
            cancellationToken: undefined,
            vendorDriverClass: string,
            vendorApiName: string
          ): Promise<ChatResult>;
        }).executeModel(
          flashModel,
          'Hello',
          makePrompt(),
          { verbose: false, CredentialScope: 'RuntimeOnly' },
          CLI_VENDOR.Antigravity,
          undefined,
          'system',
          undefined,
          'AntigravityCliTestLLM',
          'gemini-3-flash'
        )
      ).rejects.toThrow(/No credentials found for driver class 'AntigravityCliTestLLM'/);
    });
  });

  // -------------------------------------------------------------------------
  // 8. Full CLI -> CLI -> Cloud API failover cascade
  // -------------------------------------------------------------------------
  describe('8. Seamless immediate failover cascade across CLI and cloud vendors', () => {
    it('cascades cli_not_installed -> cli_not_authenticated -> cli_quota_exhausted (0ms sleep) -> timeout -> Cloud API on SAME model under default FailoverMaxAttempts=3', async () => {
      const retryDelaySpy = vi.spyOn(
        runner as unknown as { ApplyRetryDelay: (...args: unknown[]) => Promise<void> },
        'ApplyRetryDelay'
      );

      // Script the cascade on Gemini 3 Flash:
      // 1. Antigravity CLI -> missing binary (cli_not_installed, local preflight, refunds budget)
      driverBehaviors.set('AntigravityCliTestLLM', async () => {
        throw new CliHarnessError('agy binary not found on PATH', {
          errorType: 'ServiceUnavailable',
          severity: 'Retriable',
          canFailover: true,
          providerErrorCode: 'cli_not_installed',
          context: { skipVendorInFailover: true, immediateFailover: true },
        });
      });

      // 2. Claude Code CLI -> unauthenticated (cli_not_authenticated, local preflight, refunds budget)
      driverBehaviors.set('ClaudeCodeCliTestLLM', async () => {
        throw new CliHarnessError('claude CLI is not logged in', {
          errorType: 'Authentication',
          severity: 'Fatal',
          canFailover: true,
          providerErrorCode: 'cli_not_authenticated',
          context: { skipVendorInFailover: true, immediateFailover: true },
        });
      });

      // 3. Codex CLI -> 429 quota exhausted (cli_quota_exhausted, remote call #1, immediate failover with ZERO sleep!)
      driverBehaviors.set('CodexCliTestLLM', async () => {
        throw new CliHarnessError('Codex subscription quota exhausted (429)', {
          httpStatusCode: 429,
          errorType: 'RateLimit',
          severity: 'Retriable',
          canFailover: true,
          suggestedRetryDelaySeconds: 60,
          providerErrorCode: 'cli_quota_exhausted',
          context: { skipVendorInFailover: true, immediateFailover: true },
        });
      });

      // 4. Grok Build CLI -> timeout (remote call #2)
      driverBehaviors.set('GrokBuildCliTestLLM', async () => {
        throw new Error('Request timeout after 30000ms');
      });

      // 5. Google Cloud API -> succeeds! (remote call #3, still within default FailoverMaxAttempts = 3!)
      driverBehaviors.set('GoogleCloudTestLLM', async () => makeSuccessResult('answered by Google Cloud API'));

      const prompt = makePrompt({
        SelectionStrategy: 'Default',
        FailoverStrategy: 'NextBestModel',
        FailoverMaxAttempts: 3, // default!
        MaxRetries: 3,
        RetryDelayMS: 60000, // huge delay to prove zero sleep happened!
      });

      const selection = await selectModel(runner, prompt, { configurationId: TEST_CONFIG.DevCli });
      expect(selection.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(selection.vendorDriverClass).toBe('AntigravityCliTestLLM');

      const candidates = selection.allCandidates ?? [];
      const first = candidates[0];
      const promptRun = makePromptRunRecord(first.model.ID, first.vendorId ?? null);

      const result = await (runner as unknown as {
        executeModelWithFailover(...args: unknown[]): Promise<ChatResult>;
      }).executeModelWithFailover(
        first.model,
        'Explain TypeScript generics',
        prompt,
        { verbose: false, configurationId: TEST_CONFIG.DevCli },
        first.vendorId ?? null,
        undefined,
        'system',
        undefined,
        candidates,
        promptRun,
        first.driverClass,
        first.apiName,
        false,
        undefined
      );

      expect(result.success).toBe(true);
      expect(result.data.choices[0].message.content).toBe('answered by Google Cloud API');

      // Exact call sequence: stayed on Gemini 3 Flash across all 4 CLI vendors then Google Cloud API (never jumped to Opus!)
      expect(callLog.map(c => `${c.driverClass}:${c.model}`)).toEqual([
        'AntigravityCliTestLLM:gemini-3-flash',
        'ClaudeCodeCliTestLLM:gemini-3-flash',
        'CodexCliTestLLM:gemini-3-flash',
        'GrokBuildCliTestLLM:gemini-3-flash',
        'GoogleCloudTestLLM:gemini-3-flash',
      ]);

      // Keyless CLI drivers received empty apiKey (''), while Google Cloud API received its API key
      expect(callLog[0].apiKey).toBe('');
      expect(callLog[4].apiKey).toBe('sk-test-key');

      // Zero sleep delay on immediate CLI quota failover!
      expect(retryDelaySpy).not.toHaveBeenCalled();

      // PromptRun bookkeeping accurately records the winning model/vendor and all 4 failed attempts
      expect(promptRun.ModelID).toBe(TEST_MODEL.Gemini3Flash);
      expect(promptRun.VendorID).toBe(CLI_VENDOR.Google);
      expect(promptRun.FailoverAttempts).toBe(4);
      const parsedErrors = JSON.parse(promptRun.FailoverErrors ?? '[]') as Array<{
        model: string;
        vendor?: string;
        error: string;
        errorType: string;
      }>;
      expect(parsedErrors).toHaveLength(4);
      expect(parsedErrors.map(e => e.vendor)).toEqual([
        CLI_VENDOR.Antigravity,
        CLI_VENDOR.ClaudeCode,
        CLI_VENDOR.Codex,
        CLI_VENDOR.GrokBuild,
      ]);
    });

    it('filters out failed CLI vendor across ALL models so a missing/quota-exhausted CLI is not retried on the next model', async () => {
      // Only Claude Code CLI + Anthropic + Bedrock available; Claude Code CLI fails on Gemini 3 Flash with cli_not_installed
      // and Google/Vertex/OpenRouter/Bedrock fail on Flash so failover falls to Claude Opus 4.5.
      // Because Claude Code CLI was already filtered out as a vendor, Opus must go straight to Anthropic!
      seedCatalog(['AnthropicCloudTestLLM']); // Only Anthropic cloud key + keyless CLI drivers
      h.state.configurationParams = [
        {
          ConfigurationID: TEST_CONFIG.DevCli,
          Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
          Value: JSON.stringify(['Claude Code CLI', 'Anthropic']),
        },
        {
          ConfigurationID: TEST_CONFIG.DevCli,
          Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
          Value: 'Strict',
        },
      ];

      driverBehaviors.set('ClaudeCodeCliTestLLM', async () => {
        const failed = new ChatResult(false, new Date(), new Date());
        failed.errorMessage = 'claude binary not found';
        failed.errorInfo = {
          errorType: 'ServiceUnavailable',
          severity: 'Retriable',
          canFailover: true,
          providerErrorCode: 'cli_not_installed',
          context: { skipVendorInFailover: true, immediateFailover: true },
        };
        return failed;
      });
      driverBehaviors.set('AnthropicCloudTestLLM', async () => makeSuccessResult('answered by Anthropic on Opus'));

      const prompt = makePrompt({ SelectionStrategy: 'Default', FailoverStrategy: 'NextBestModel' });
      const selection = await selectModel(runner, prompt, { configurationId: TEST_CONFIG.DevCli });
      const candidates = selection.allCandidates ?? [];
      const first = candidates[0];
      const promptRun = makePromptRunRecord(first.model.ID, first.vendorId ?? null);

      const result = await (runner as unknown as {
        executeModelWithFailover(...args: unknown[]): Promise<ChatResult>;
      }).executeModelWithFailover(
        first.model,
        'Hello',
        prompt,
        { verbose: false, configurationId: TEST_CONFIG.DevCli },
        first.vendorId ?? null,
        undefined,
        'system',
        undefined,
        candidates,
        promptRun,
        first.driverClass,
        first.apiName,
        false,
        undefined
      );

      expect(result.success).toBe(true);
      expect(result.data.choices[0].message.content).toBe('answered by Anthropic on Opus');
      // Claude Code CLI was tried ONLY ONCE (on Flash), then excluded for Opus -> went straight to Anthropic on Opus!
      expect(callLog.map(c => `${c.driverClass}:${c.model}`)).toEqual([
        'ClaudeCodeCliTestLLM:gemini-3-flash',
        'AnthropicCloudTestLLM:claude-opus-4-5',
      ]);
      expect(promptRun.ModelID).toBe(TEST_MODEL.ClaudeOpus45);
      expect(promptRun.VendorID).toBe(CLI_VENDOR.Anthropic);
      expect(promptRun.FailoverAttempts).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // 9. Adversarial audit regression tests (P0-1, P0-2, P1-1, P1-2, P1-3, P2-3)
  // -------------------------------------------------------------------------
  describe('9. Audit regression tests (multi-row dedupe, distinct bands, Strict mode, RuntimeOnly, failover guard)', () => {
    it('P0-1: deduplicates multi-row pinned models under OverridePinnedVendors=true and preserves per-vendor row config (Specific & Default)', async () => {
      const googleConfig = { temperature: 0.2 };
      const vertexConfig = { temperature: 0.8 };
      h.state.promptModels = [
        {
          ...makePromptModel({
            PromptID: 'prompt-vp-1',
            ModelID: TEST_MODEL.Gemini3Flash,
            VendorID: CLI_VENDOR.Google,
            Priority: 10,
          }),
          EffortLevel: 30,
          PromptConfigurationObject: googleConfig,
        },
        {
          ...makePromptModel({
            PromptID: 'prompt-vp-1',
            ModelID: TEST_MODEL.Gemini3Flash,
            VendorID: CLI_VENDOR.VertexAI,
            Priority: 5,
          }),
          EffortLevel: 70,
          PromptConfigurationObject: vertexConfig,
        },
      ] as never;

      for (const strategy of ['Specific', 'Default'] as const) {
        const r = await selectModel(
          runner,
          makePrompt({ SelectionStrategy: strategy, RequireSpecificModels: strategy === 'Specific' }),
          { configurationId: TEST_CONFIG.DevCliOverridePinned }
        );

        const candidates = r.allCandidates ?? [];
        const keys = candidates.map(
          c => `${c.model.ID.toLowerCase()}|${(c.vendorId ?? '').toLowerCase()}|${c.driverClass}`
        );
        expect(new Set(keys).size).toBe(keys.length);

        expect(r.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
        expect(r.vendorDriverClass).toBe('AntigravityCliTestLLM');
        expect(candidates[0].vendorName).toBe('Antigravity CLI');
        expect(candidates[0].effortLevel).toBe(30);
        expect(candidates[0].promptModelConfiguration).toEqual(googleConfig);

        const googleCandidate = candidates.find(c => c.vendorId === CLI_VENDOR.Google);
        const vertexCandidate = candidates.find(c => c.vendorId === CLI_VENDOR.VertexAI);
        expect(googleCandidate?.effortLevel).toBe(30);
        expect(googleCandidate?.promptModelConfiguration).toEqual(googleConfig);
        expect(vertexCandidate?.effortLevel).toBe(70);
        expect(vertexCandidate?.promptModelConfiguration).toEqual(vertexConfig);
      }
    });

    it('P0-2: assigns strictly disjoint integer basePriority per model in Default strategy (Scenario A & Scenario B)', async () => {
      // Scenario A: pm_0 (Gemini 3 Flash, Priority=100, 8 vendors) vs pm_1 (Claude Opus 4.5, Priority=1, 3 vendors)
      // Also verify equal Priority=10 preserves order with strictly disjoint bands.
      for (const [p0, p1] of [[100, 1], [10, 10]] as const) {
        h.state.promptModels = [
          makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.Gemini3Flash, VendorID: null, Priority: p0 }),
          makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.ClaudeOpus45, VendorID: null, Priority: p1 }),
        ] as never;

        const r = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
          configurationId: TEST_CONFIG.DevCli,
        });
        const all = r.allCandidates ?? [];
        const flashCandidates = all.filter(c => c.model.ID === TEST_MODEL.Gemini3Flash);
        const opusCandidates = all.filter(c => c.model.ID === TEST_MODEL.ClaudeOpus45);

        expect(flashCandidates.length).toBeGreaterThanOrEqual(3);
        expect(opusCandidates.length).toBeGreaterThanOrEqual(1);
        const minFlashPriority = Math.min(...flashCandidates.map(c => c.priority));
        const maxOpusPriority = Math.max(...opusCandidates.map(c => c.priority));
        expect(minFlashPriority).toBeGreaterThan(maxOpusPriority);
      }

      // Scenario B: cloud-only machine (no CLI vendors in VendorPreferenceOrder) still picks primary model's
      // cloud vendor (Gemini 3 Flash via Google) ahead of fallback model's cloud vendor (Claude Opus 4.5 via Anthropic)
      h.state.configurationParams = [
        {
          ConfigurationID: TEST_CONFIG.DevCli,
          Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
          Value: JSON.stringify(['Google', 'Vertex AI', 'Anthropic']),
        },
      ];
      h.state.promptModels = [
        makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.Gemini3Flash, VendorID: null, Priority: 100 }),
        makePromptModel({ PromptID: 'prompt-vp-1', ModelID: TEST_MODEL.ClaudeOpus45, VendorID: null, Priority: 1 }),
      ] as never;

      const cloudOnly = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCli,
      });
      expect(cloudOnly.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(cloudOnly.vendorDriverClass).toBe('GoogleCloudTestLLM');
    });

    it('P1-1: enforces VendorPreferenceMode="Strict" on pinned AIPromptModel rows and vendorless model fallbacks', async () => {
      // Case 1: Pinned OpenRouter vendor under Specific + Strict (DevCliStrict allows only Antigravity CLI, Google)
      h.state.promptModels = [
        makePromptModel({
          PromptID: 'prompt-vp-1',
          ModelID: TEST_MODEL.Gemini3Flash,
          VendorID: CLI_VENDOR.OpenRouter,
          Priority: 10,
        }),
      ] as never;

      const blockedPinned = await selectModel(
        runner,
        makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }),
        { configurationId: TEST_CONFIG.DevCliStrict }
      );
      expect(blockedPinned.model).toBeNull();
      expect(blockedPinned.allCandidates ?? []).toHaveLength(0);

      // Explicit runtime vendorId matching the pinned vendor IS honored under Strict
      const explicitAllowed = await selectModel(
        runner,
        makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }),
        { configurationId: TEST_CONFIG.DevCliStrict, vendorId: CLI_VENDOR.OpenRouter }
      );
      expect(explicitAllowed.model?.ID).toBe(TEST_MODEL.Gemini3Flash);
      expect(explicitAllowed.vendorDriverClass).toBe('OpenRouterCloudTestLLM');

      // Case 2: Vendorless model (ModelVendors = []) must NEVER bypass Strict mode in Specific or Default
      const vendorlessId = 'B1000000-0000-0000-0000-000000000099';
      const vendorlessModel = makeModel({
        ID: vendorlessId,
        Name: 'Vendorless Solo Model',
        PowerRank: 99,
        DriverClass: 'GoogleCloudTestLLM',
        APIName: 'solo-model',
        ModelVendors: [],
      });
      h.state.models = [vendorlessModel as never];
      h.state.modelVendors = [];
      h.state.promptModels = [
        makePromptModel({ PromptID: 'prompt-vp-1', ModelID: vendorlessId, VendorID: null, Priority: 10 }),
      ] as never;

      const specificVendorless = await selectModel(
        runner,
        makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: true }),
        { configurationId: TEST_CONFIG.DevCliStrict }
      );
      expect(specificVendorless.model).toBeNull();

      const defaultVendorless = await selectModel(
        runner,
        makePrompt({ SelectionStrategy: 'Default' }),
        { configurationId: TEST_CONFIG.DevCliStrict }
      );
      expect(defaultVendorless.model).toBeNull();
    });

    it('P1-2: blocks keyless CLI drivers under RuntimeOnly even when caller supplies a non-empty apiKeys entry', async () => {
      const runtimeKeys = [{ driverClass: 'AntigravityCliTestLLM', apiKey: 'runtime-dummy-key' }];

      const selected = await selectModel(runner, makePrompt({ SelectionStrategy: 'Default' }), {
        configurationId: TEST_CONFIG.DevCli,
        credentialScope: 'RuntimeOnly',
        apiKeys: runtimeKeys,
      });
      expect(selected.model).toBeNull();

      const flashModel = h.state.models[0];
      await expect(
        (runner as unknown as {
          executeModel(
            model: unknown,
            renderedPrompt: string,
            prompt: unknown,
            params: unknown,
            vendorId: string | null,
            conversationMessages: undefined,
            templateMessageRole: string,
            cancellationToken: undefined,
            vendorDriverClass: string,
            vendorApiName: string
          ): Promise<ChatResult>;
        }).executeModel(
          flashModel,
          'Hello',
          makePrompt(),
          { verbose: false, CredentialScope: 'RuntimeOnly', apiKeys: runtimeKeys },
          CLI_VENDOR.Antigravity,
          undefined,
          'system',
          undefined,
          'AntigravityCliTestLLM',
          'gemini-3-flash'
        )
      ).rejects.toThrow(/No credentials found for driver class 'AntigravityCliTestLLM'/);
    });

    it('P1-3: immediately fails over on cli_quota_exceeded RateLimit even without context.immediateFailover (zero in-place retry)', async () => {
      const retryDelaySpy = vi.spyOn(
        runner as unknown as { ApplyRetryDelay: (...args: unknown[]) => Promise<void> },
        'ApplyRetryDelay'
      );

      h.state.configurationParams = [
        {
          ConfigurationID: TEST_CONFIG.DevCli,
          Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
          Value: JSON.stringify(['Antigravity CLI', 'Google']),
        },
        {
          ConfigurationID: TEST_CONFIG.DevCli,
          Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
          Value: 'Strict',
        },
      ];

      driverBehaviors.set('AntigravityCliTestLLM', async () => {
        throw new CliHarnessError('CLI quota exceeded without immediateFailover flag', {
          httpStatusCode: 429,
          errorType: 'RateLimit',
          severity: 'Retriable',
          canFailover: true,
          providerErrorCode: 'cli_quota_exceeded',
          // Deliberately omitting context.immediateFailover to prove vendorSkipped prevents in-place retry!
        });
      });
      driverBehaviors.set('GoogleCloudTestLLM', async () => makeSuccessResult('recovered via Google Cloud'));

      const prompt = makePrompt({
        SelectionStrategy: 'Default',
        FailoverStrategy: 'NextBestModel',
        MaxRetries: 3,
        RetryDelayMS: 60000,
      });

      const selection = await selectModel(runner, prompt, { configurationId: TEST_CONFIG.DevCli });
      const candidates = selection.allCandidates ?? [];
      const first = candidates[0];
      const promptRun = makePromptRunRecord(first.model.ID, first.vendorId ?? null);

      const result = await (runner as unknown as {
        executeModelWithFailover(...args: unknown[]): Promise<ChatResult>;
      }).executeModelWithFailover(
        first.model,
        'Hello',
        prompt,
        { verbose: false, configurationId: TEST_CONFIG.DevCli },
        first.vendorId ?? null,
        undefined,
        'system',
        undefined,
        candidates,
        promptRun,
        first.driverClass,
        first.apiName,
        false,
        undefined
      );

      expect(result.success).toBe(true);
      expect(result.data.choices[0].message.content).toBe('recovered via Google Cloud');
      expect(retryDelaySpy).not.toHaveBeenCalled();
      expect(callLog.map(c => c.driverClass)).toEqual([
        'AntigravityCliTestLLM',
        'GoogleCloudTestLLM',
      ]);
      expect(promptRun.FailoverAttempts).toBe(1);
    });

    it('P2-3: keeps power-match fallback candidates strictly below Specific candidates even with +1000 preferredVendorId boost', async () => {
      h.state.promptModels = [
        makePromptModel({
          PromptID: 'prompt-vp-1',
          ModelID: TEST_MODEL.Gemini3Flash,
          VendorID: CLI_VENDOR.Google,
          Priority: 10,
        }),
      ] as never;

      // preferredVendorId = Anthropic (only on fallback model Claude Opus 4.5, NOT on Gemini 3 Flash)
      const r = await selectModel(
        runner,
        makePrompt({ SelectionStrategy: 'Specific', RequireSpecificModels: false }),
        { vendorId: CLI_VENDOR.Anthropic }
      );

      const candidates = r.allCandidates ?? [];
      const specificCandidates = candidates.filter(c => c.source === 'prompt-model');
      const fallbackCandidates = candidates.filter(c => c.source === 'power-match-fallback');
      expect(specificCandidates.length).toBeGreaterThan(0);
      expect(fallbackCandidates.length).toBeGreaterThan(0);

      const minSpecific = Math.min(...specificCandidates.map(c => c.priority));
      const maxFallback = Math.max(...fallbackCandidates.map(c => c.priority));
      expect(minSpecific).toBeGreaterThan(maxFallback);
    });
  });
});
