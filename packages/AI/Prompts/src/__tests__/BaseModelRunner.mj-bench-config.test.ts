import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const norm = (s: unknown): string => (s == null ? '' : String(s).trim().toLowerCase());
  const eq = (a: unknown, b: unknown): boolean => norm(a) === norm(b);

  type ConfigRow = { ID: string; Name: string; ParentID: string | null };
  type ConfigParamRow = { ConfigurationID: string; Name: string; Value: string | null };

  const state = {
    vendorTypeDefinitions: [] as Array<{ ID: string; Name: string }>,
    vendors: [] as Array<{ ID: string; Name: string }>,
    modelTypes: [] as Array<{ ID: string; Name: string }>,
    configurations: [] as ConfigRow[],
    configurationParams: [] as ConfigParamRow[],
    models: [] as Array<Record<string, unknown>>,
    promptModels: [] as Array<Record<string, unknown>>,
    configuredDrivers: new Set<string>(),
  };

  const getConfigurationChain = (id: string): ConfigRow[] => {
    const chain: ConfigRow[] = [];
    const seen = new Set<string>();
    let cur: string | null = id;
    while (cur && !seen.has(norm(cur))) {
      const cfg = state.configurations.find(c => eq(c.ID, cur));
      if (!cfg) break;
      seen.add(norm(cur));
      chain.push(cfg);
      cur = cfg.ParentID;
    }
    return chain;
  };

  const getConfigurationParam = (configurationId: string, paramName: string): ConfigParamRow | null => {
    const lower = paramName.toLowerCase();
    return state.configurationParams.find(
      p => eq(p.ConfigurationID, configurationId) && p.Name.toLowerCase() === lower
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
      for (const m of state.models) {
        map.set(norm(m.ID), (m.ModelVendors as Array<Record<string, unknown>>) ?? []);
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
      if (!configurationId) return null;
      const orderParam = getConfigurationParam(configurationId, 'VendorPreferenceOrder');
      if (!orderParam?.Value) return null;
      const order = JSON.parse(orderParam.Value) as string[];
      const modeParam = getConfigurationParam(configurationId, 'VendorPreferenceMode');
      return {
        VendorPreferenceOrder: order,
        VendorPreferenceMode: modeParam?.Value === 'Strict' ? 'Strict' : 'Prefer',
        OverridePinnedVendors: false,
      };
    },
    HasCredentialBindings() { return false; },
    GetCredentialBindingsForTarget() { return []; },
  };

  return {
    state,
    engine,
    getApiKey: (driverClass: string) => (state.configuredDrivers.has(driverClass) ? 'sk-test-key' : ''),
  };
});

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, AIEngine: { Instance: h.engine } };
});

vi.mock('@memberjunction/ai', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    GetAIAPIKey: (driverClass: string) => h.getApiKey(driverClass),
  };
});

import { AIPromptRunner } from '../AIPromptRunner';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';

const INF_TYPE_ID = '00000000-0000-0000-0000-000000000001';
const LLM_TYPE_ID = '00000000-0000-0000-0000-000000000002';

const VENDOR = {
  Google: '10000000-0000-0000-0000-000000000001',
  Anthropic: '10000000-0000-0000-0000-000000000002',
  OpenRouter: '10000000-0000-0000-0000-000000000003',
};

const MODEL = {
  GeminiFlash: '20000000-0000-0000-0000-000000000001',
  GeminiNeon: '20000000-0000-0000-0000-000000000002',
  ClaudeOpus: '20000000-0000-0000-0000-000000000003',
  ClaudeSonnet: '20000000-0000-0000-0000-000000000004',
};

const CONFIG = {
  GeminiFast: '966060E7-84FF-487B-A5B7-9A157668FBFB',
  ClaudeFrontier: '037D1458-2231-46D3-8482-999788907F30',
  Judge: '81ABC1CA-2D91-4B14-A142-42A70E7765EE',
};

function makeModel(id: string, name: string, apiName: string, powerRank: number, vendors: Array<{ vendorId: string; vendorName: string; driverClass: string; priority: number }>) {
  return {
    ID: id,
    Name: name,
    APIName: apiName,
    AIModelTypeID: LLM_TYPE_ID,
    PowerRank: powerRank,
    IsActive: true,
    DriverClass: vendors[0].driverClass,
    SupportsEffortLevel: false,
    ModelVendors: vendors.map(v => ({
      ModelID: id,
      VendorID: v.vendorId,
      Vendor: v.vendorName,
      TypeID: INF_TYPE_ID,
      Status: 'Active',
      DriverClass: v.driverClass,
      APIName: apiName,
      Priority: v.priority,
      SupportsEffortLevel: false,
    })),
  };
}

function makePrompt(strategy: 'Default' | 'Specific' = 'Default'): MJAIPromptEntityExtended {
  return {
    ID: '30000000-0000-0000-0000-000000000001',
    Name: 'MJ Bench Target Prompt',
    AIModelTypeID: LLM_TYPE_ID,
    SelectionStrategy: strategy,
    RequireSpecificModels: false,
    MinPowerRank: 0,
  } as unknown as MJAIPromptEntityExtended;
}

describe('BaseModelRunner MJ Bench configuration-aware model selection', () => {
  const runner = new AIPromptRunner();

  beforeEach(() => {
    h.state.vendorTypeDefinitions = [{ ID: INF_TYPE_ID, Name: 'Inference Provider' }];
    h.state.vendors = [
      { ID: VENDOR.Google, Name: 'Google' },
      { ID: VENDOR.Anthropic, Name: 'Anthropic' },
      { ID: VENDOR.OpenRouter, Name: 'OpenRouter' },
    ];
    h.state.modelTypes = [{ ID: LLM_TYPE_ID, Name: 'LLM' }];
    h.state.configurations = [
      { ID: CONFIG.GeminiFast, Name: 'MJ Bench: Gemini Fast', ParentID: null },
      { ID: CONFIG.ClaudeFrontier, Name: 'MJ Bench: Claude Frontier', ParentID: null },
      { ID: CONFIG.Judge, Name: 'MJ Bench Judge', ParentID: null },
    ];
    h.state.configurationParams = [
      { ConfigurationID: CONFIG.GeminiFast, Name: 'VendorPreferenceOrder', Value: JSON.stringify(['Google', 'OpenRouter']) },
      { ConfigurationID: CONFIG.GeminiFast, Name: 'VendorPreferenceMode', Value: 'Prefer' },
      { ConfigurationID: CONFIG.GeminiFast, Name: 'MJBench.PrimaryModels', Value: JSON.stringify(['Gemini 3.8 Flash']) },
      { ConfigurationID: CONFIG.ClaudeFrontier, Name: 'VendorPreferenceOrder', Value: JSON.stringify(['Anthropic', 'OpenRouter']) },
      { ConfigurationID: CONFIG.ClaudeFrontier, Name: 'VendorPreferenceMode', Value: 'Prefer' },
      { ConfigurationID: CONFIG.ClaudeFrontier, Name: 'MJBench.PrimaryModels', Value: JSON.stringify(['Claude Opus 5.5']) },
      { ConfigurationID: CONFIG.Judge, Name: 'VendorPreferenceOrder', Value: JSON.stringify(['Anthropic', 'Google']) },
      { ConfigurationID: CONFIG.Judge, Name: 'MJBench.PrimaryModels', Value: JSON.stringify(['Claude Sonnet 5.5']) },
      { ConfigurationID: CONFIG.Judge, Name: 'MJBench.FallbackModels', Value: JSON.stringify(['Gemini 4 Neon']) },
    ];
    h.state.models = [
      makeModel(MODEL.GeminiFlash, 'Gemini 3.8 Flash', 'gemini-3.8-flash', 70, [
        { vendorId: VENDOR.OpenRouter, vendorName: 'OpenRouter', driverClass: 'OpenRouterLLM', priority: 100 },
        { vendorId: VENDOR.Google, vendorName: 'Google', driverClass: 'GeminiLLM', priority: 50 },
      ]),
      makeModel(MODEL.GeminiNeon, 'Gemini 4 Neon', 'gemini-4-neon', 88, [
        { vendorId: VENDOR.Google, vendorName: 'Google', driverClass: 'GeminiLLM', priority: 100 },
      ]),
      makeModel(MODEL.ClaudeOpus, 'Claude Opus 5.5', 'claude-opus-5-5', 99, [
        { vendorId: VENDOR.Anthropic, vendorName: 'Anthropic', driverClass: 'AnthropicLLM', priority: 100 },
      ]),
      makeModel(MODEL.ClaudeSonnet, 'Claude Sonnet 5.5', 'claude-sonnet-5-5', 92, [
        { vendorId: VENDOR.Anthropic, vendorName: 'Anthropic', driverClass: 'AnthropicLLM', priority: 100 },
      ]),
    ];
    // Universal (null-config) bindings pointing to Claude Sonnet 5.5
    h.state.promptModels = [
      {
        ID: '40000000-0000-0000-0000-000000000001',
        PromptID: '30000000-0000-0000-0000-000000000001',
        ModelID: MODEL.ClaudeSonnet,
        VendorID: null,
        ConfigurationID: null,
        Priority: 100,
        Status: 'Active',
      },
    ];
    h.state.configuredDrivers = new Set(['GeminiLLM', 'AnthropicLLM', 'OpenRouterLLM']);
  });

  it('selects different models for MJ Bench: Gemini Fast vs MJ Bench: Claude Frontier when both vendors have credentials', () => {
    const prompt = makePrompt('Default');

    const geminiPreview = runner.PreviewModelSelection(prompt, CONFIG.GeminiFast);
    const claudePreview = runner.PreviewModelSelection(prompt, CONFIG.ClaudeFrontier);

    expect(geminiPreview[0].ModelName).toBe('Gemini 3.8 Flash');
    expect(geminiPreview[0].VendorName).toBe('Google');
    expect(claudePreview[0].ModelName).toBe('Claude Opus 5.5');
    expect(claudePreview[0].VendorName).toBe('Anthropic');
    expect(geminiPreview[0].ModelID).not.toBe(claudePreview[0].ModelID);
  });

  it('orders MJBench.PrimaryModels -> MJBench.FallbackModels -> universal bindings', () => {
    const prompt = makePrompt('Specific');
    const preview = runner.PreviewModelSelection(prompt, CONFIG.Judge);
    const modelOrder = preview.map(p => p.ModelName);

    expect(modelOrder[0]).toBe('Claude Sonnet 5.5');
    expect(modelOrder[1]).toBe('Gemini 4 Neon');
    // Universal Claude Sonnet 5.5 was deduped rather than duplicated below Gemini 4 Neon
    expect(modelOrder.filter(n => n === 'Claude Sonnet 5.5')).toHaveLength(1);
  });

  it('lets explicit config-scoped MJ: AI Prompt Models rows override MJBench.PrimaryModels', () => {
    h.state.promptModels.push({
      ID: '40000000-0000-0000-0000-000000000002',
      PromptID: '30000000-0000-0000-0000-000000000001',
      ModelID: MODEL.GeminiNeon,
      VendorID: VENDOR.Google,
      ConfigurationID: CONFIG.GeminiFast,
      Priority: 100,
      Status: 'Active',
    });

    const preview = runner.PreviewModelSelection(makePrompt('Default'), CONFIG.GeminiFast);
    expect(preview[0].ModelName).toBe('Gemini 4 Neon');
  });

  it('supports SelectionStrategy=Specific with MJBench.PrimaryModels when no config-scoped row exists', () => {
    const preview = runner.PreviewModelSelection(makePrompt('Specific'), CONFIG.GeminiFast);
    expect(preview[0].ModelName).toBe('Gemini 3.8 Flash');
    expect(preview[0].VendorName).toBe('Google');
    expect(preview.some(p => p.ModelName === 'Claude Sonnet 5.5')).toBe(true);
    const geminiIdx = preview.findIndex(p => p.ModelName === 'Gemini 3.8 Flash');
    const claudeIdx = preview.findIndex(p => p.ModelName === 'Claude Sonnet 5.5');
    expect(geminiIdx).toBeLessThan(claudeIdx);
  });
});
