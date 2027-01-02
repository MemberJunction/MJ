// type-graphql decorators call `Reflect.getMetadata`, which only exists once this polyfill is
// loaded. MUST precede any import that pulls in the resolver file.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Same reasoning as RemoteBrowserSnapshot.test.ts: vitest's esbuild transform does not apply
// `emitDecoratorMetadata`, so the decorated resolver cannot be imported for its GraphQL schema. This
// exercises the plain TS selection logic, which is where all four defects lived.
vi.mock('type-graphql', () => {
  const noopDecorator = () => () => undefined;
  return {
    Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
    ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
    Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
    Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
    createUnionType: () => class {},
    Float: class {}, Int: class {}, ID: class {},
  };
});

import { AIEngine } from '@memberjunction/aiengine';
import { SetPromptUsagePolicy } from '@memberjunction/ai-agents';
import { BaseLLM, ModelUsage } from '@memberjunction/ai';
import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { RunAIPromptResolver } from '../resolvers/RunAIPromptResolver.js';

// ──────────────────────────────────────────────────────────────────────────────
// #3532 — ExecuteSimplePrompt could not run at all: four defects stacked, each reporting as
// something unrelated to its cause. DriverClass and APIName moved to the model's VENDOR, so
// selecting a model without also selecting a vendor yields something unrunnable — and the errors
// blamed API keys for every one of the causes.
// ──────────────────────────────────────────────────────────────────────────────

const LLM_TYPE_ID = 'type-llm';
const OTHER_TYPE_ID = 'type-embedding';
const INFERENCE_VENDOR_TYPE = 'vt-inference';

interface FakeVendor {
  ModelID: string; VendorID: string; Status: string; Priority: number;
  DriverClass: string | null; APIName: string | null; TypeID: string;
}
interface FakeModel {
  ID: string; Name: string; IsActive: boolean; AIModelTypeID: string; PowerRank: number;
  AIModelType?: string; APIName?: string | null; DriverClass?: string | null;
  APINameOrName: string; ModelVendors: FakeVendor[];
}

const model = (over: Partial<FakeModel> = {}): FakeModel => {
  const base: FakeModel = {
    ID: 'm1', Name: 'Gemini 3.1 Flash', IsActive: true, AIModelTypeID: LLM_TYPE_ID, PowerRank: 5,
    // Deliberately ABSENT: this virtual column is not populated on the engine's cached objects, and
    // reading it directly is defect 2. Tests that set it are testing the fallback.
    AIModelType: undefined,
    // Deliberately null: both moved to the vendor (defects 3 and 4).
    APIName: null, DriverClass: null,
    APINameOrName: 'Gemini 3.1 Flash',
    ModelVendors: [],
    ...over,
  };
  return base;
};

const vendor = (over: Partial<FakeVendor> = {}): FakeVendor => ({
  ModelID: 'm1', VendorID: 'v1', Status: 'Active', Priority: 10,
  DriverClass: 'GeminiLLM', APIName: 'gemini-3.1-flash', TypeID: INFERENCE_VENDOR_TYPE,
  ...over,
});

/** Points AIEngine.Instance at a fixed model set, with the vendor-type predicate MJ itself uses. */
function stubEngine(models: FakeModel[]): void {
  const byModel = new Map<string, FakeVendor[]>();
  for (const m of models) {
    byModel.set(m.ID, m.ModelVendors);
  }
  const fake = {
    Config: vi.fn(async () => undefined),
    Models: models,
    ModelTypesByID: new Map([
      [LLM_TYPE_ID, { ID: LLM_TYPE_ID, Name: 'LLM' }],
      [OTHER_TYPE_ID, { ID: OTHER_TYPE_ID, Name: 'Embeddings' }],
    ]),
    ModelVendors: models.flatMap((m) => m.ModelVendors),
    ModelVendorsByModelID: byModel,
    IsInferenceProvider: (v: FakeVendor) => v.TypeID === INFERENCE_VENDOR_TYPE,
    CreateGovernedAIDriver: vi.fn(async (opts: { BaseClass?: typeof BaseLLM; DriverClass: string; APIKey?: string }) => ({
      driver: MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
        opts.BaseClass ?? BaseLLM,
        opts.DriverClass,
        opts.APIKey ?? 'sk-test'
      ),
      credentialId: null,
      requirement: null,
      evaluation: null,
      auditSnapshot: null,
    })),
  };
  vi.spyOn(AIEngine, 'Instance', 'get').mockReturnValue(fake as unknown as AIEngine);
}

/** The private selection method under test. */
interface SelectorInternals {
  selectModelForSimplePrompt(
    preferred: string[] | undefined, power: string, user: unknown,
  ): Promise<{ Model: { Name: string }; VendorID: string; DriverClass: string; APIName: string }>;
}
const select = (r: RunAIPromptResolver) => r as unknown as SelectorInternals;

describe('selectModelForSimplePrompt (#3532)', () => {
  let resolver: RunAIPromptResolver;

  beforeEach(() => {
    vi.restoreAllMocks();
    resolver = new RunAIPromptResolver();
    process.env['AI_VENDOR_API_KEY__GEMINILLM'] = 'sk-gemini';
  });

  it('reserves the selected model before dispatch and settles actual chat usage on the system wrapper', async () => {
    stubEngine([model({ ModelVendors: [vendor()] })]);
    const provider = new SQLServerDataProvider();
    const user = new UserInfo(undefined, { ID: '421d22e7-1777-4f43-8823-224dde63cb15' });
    const context = {
      providers: [{ type: 'Read-Write' as const, provider }],
      userPayload: { userRecord: user, email: 'user@example.org', sessionId: 'test' },
    };
    const chat = vi.fn().mockResolvedValue({
      success: true, data: { choices: [{ message: { content: 'ok' } }], usage: new ModelUsage(2, 3, 0.02, 'USD') },
    });
    const factory = MJGlobal.Instance.ClassFactory;
    const create = factory.CreateInstance.bind(factory);
    vi.spyOn(factory, 'CreateInstance').mockImplementation((base, key, ...args) =>
      base === BaseLLM ? { ChatCompletion: chat } : create(base, key, ...args));
    const reservation = { Complete: vi.fn(), Release: vi.fn() };
    const reserve = vi.fn(async () => reservation);
    SetPromptUsagePolicy({ Reserve: reserve });
    try {
      expect((await resolver.ExecuteSimplePromptSystemUser('test', context)).success).toBe(true);
      expect(reserve).toHaveBeenCalledWith(expect.objectContaining({
        Kind: 'SimplePrompt', ModelID: 'm1', User: user, Provider: provider, InputBytes: Buffer.byteLength(JSON.stringify([{ role: 'system', content: 'test' }])),
      }));
      expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(chat.mock.invocationCallOrder[0]);
      expect(reservation.Complete).toHaveBeenCalledWith(expect.objectContaining({ TokensUsed: 5, CostUsd: 0.02 }));
      reserve.mockRejectedValueOnce(new Error('limit'));
      expect((await resolver.ExecuteSimplePrompt('test', context)).success).toBe(false);
      expect(chat).toHaveBeenCalledOnce();
      chat.mockResolvedValueOnce({ success: false, errorMessage: 'private driver details' });
      const failure = await resolver.ExecuteSimplePrompt('test', context);
      expect(failure.error).toBe('Simple prompt execution failed.');
      expect(reservation.Release).toHaveBeenCalledOnce();
    } finally {
      SetPromptUsagePolicy(undefined);
    }
  });

  it('finds the LLM through its TYPE ID, not the unpopulated AIModelType column', async () => {
    // Defect 2: the filter read `m.AIModelType`, a view column absent from the engine's objects, so
    // the candidate list came out empty and the caller was told the problem was API KEYS.
    stubEngine([model({ ModelVendors: [vendor()] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.Model.Name).toBe('Gemini 3.1 Flash');
  });

  it('takes the driver class and wire name from the VENDOR', async () => {
    // Defects 3 and 4. Reading them off the model gives null and an empty `chatParams.model`, which
    // the provider answers with a 404 carrying an empty error message.
    stubEngine([model({ ModelVendors: [vendor({ DriverClass: 'GeminiLLM', APIName: 'gemini-3.1-flash' })] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.VendorID).toBe('v1');
    expect(choice.DriverClass).toBe('GeminiLLM');
    expect(choice.APIName).toBe('gemini-3.1-flash');
  });

  it('falls back to the model\'s own name when the vendor sets no APIName', async () => {
    stubEngine([model({ ModelVendors: [vendor({ APIName: null })] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.APIName).toBe('Gemini 3.1 Flash');
  });

  it('never picks a vendor that is not an inference provider', async () => {
    // A vendor can be attached as the model's DEVELOPER without serving an endpoint. Treating those
    // as runnable gives you a driver that instantiates and then cannot answer.
    process.env['AI_VENDOR_API_KEY__DEVELOPERONLYLLM'] = 'sk-dev';
    stubEngine([model({ ModelVendors: [
      vendor({ DriverClass: 'DeveloperOnlyLLM', TypeID: 'vt-developer', Priority: 99 }),
      vendor({ DriverClass: 'GeminiLLM', Priority: 1 }),
    ] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.DriverClass).toBe('GeminiLLM');
    delete process.env['AI_VENDOR_API_KEY__DEVELOPERONLYLLM'];
  });

  it('prefers the lowest-numeric-Priority (direct) vendor whose key actually resolves', async () => {
    stubEngine([model({ ModelVendors: [
      vendor({ DriverClass: 'NoKeyLLM', Priority: 1 }),    // preferred direct vendor, no key in the env
      vendor({ DriverClass: 'GeminiLLM', Priority: 50 }),
    ] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.DriverClass).toBe('GeminiLLM');
  });

  it('picks the lower-numeric-Priority (direct) vendor when both could serve the model', async () => {
    // Two working providers for one model is the normal case (a model available direct at Priority 1
    // and via a gateway/aggregator like OpenRouter at Priority 50). Lower numeric Priority wins.
    process.env['AI_VENDOR_API_KEY__PRIMARYLLM'] = 'sk-primary';
    process.env['AI_VENDOR_API_KEY__SECONDARYLLM'] = 'sk-secondary';
    stubEngine([model({ ModelVendors: [
      vendor({ DriverClass: 'SecondaryLLM', APIName: 'via-gateway', Priority: 50 }),
      vendor({ DriverClass: 'PrimaryLLM', APIName: 'direct', Priority: 1 }),
    ] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.DriverClass).toBe('PrimaryLLM');
    expect(choice.APIName).toBe('direct');
    delete process.env['AI_VENDOR_API_KEY__PRIMARYLLM'];
    delete process.env['AI_VENDOR_API_KEY__SECONDARYLLM'];
  });

  it('skips a vendor row with no driver class instead of throwing', async () => {
    // Defect 1's blast radius: one malformed row used to take out prompt execution entirely.
    stubEngine([model({ ModelVendors: [vendor({ DriverClass: null, Priority: 99 }), vendor()] })]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.DriverClass).toBe('GeminiLLM');
  });

  it('ignores inactive models, inactive vendors and non-LLM types', async () => {
    stubEngine([
      model({ ID: 'm-inactive', Name: 'Inactive', IsActive: false, ModelVendors: [vendor({ ModelID: 'm-inactive' })] }),
      model({ ID: 'm-embed', Name: 'Embedder', AIModelTypeID: OTHER_TYPE_ID, ModelVendors: [vendor({ ModelID: 'm-embed' })] }),
      model({ ID: 'm-dead', Name: 'Dead Vendor', ModelVendors: [vendor({ ModelID: 'm-dead', Status: 'Deprecated' })] }),
      model({ ID: 'm-ok', Name: 'Live One', ModelVendors: [vendor({ ModelID: 'm-ok' })] }),
    ]);

    const choice = await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(choice.Model.Name).toBe('Live One');
  });

  it('honours a preferred model by name or by the vendor wire name', async () => {
    process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-openai';
    stubEngine([
      model({ ID: 'm-a', Name: 'Gemini 3.1 Flash', PowerRank: 9, ModelVendors: [vendor({ ModelID: 'm-a' })] }),
      model({ ID: 'm-b', Name: 'GPT-5', PowerRank: 1, ModelVendors: [vendor({ ModelID: 'm-b', DriverClass: 'OpenAILLM', APIName: 'gpt-5' })] }),
    ]);

    expect((await select(resolver).selectModelForSimplePrompt(['GPT-5'], 'highest', {})).Model.Name).toBe('GPT-5');
    expect((await select(resolver).selectModelForSimplePrompt(['gpt-5'], 'highest', {})).Model.Name).toBe('GPT-5');
    delete process.env['AI_VENDOR_API_KEY__OPENAILLM'];
  });

  it("honours a preferred model by the MODEL's own APIName, which is what a caller actually holds", async () => {
    // The vendor's wire name is an implementation detail — an Azure deployment name, a gateway's
    // slug. What a caller has is the AI Models list, so before the vendor split `preferredModels` was
    // matched against the model's own APIName. Matching only the vendor's would silently drop those
    // callers to power selection: not an error, just quietly the wrong model.
    process.env['AI_VENDOR_API_KEY__OPENAILLM'] = 'sk-openai';
    stubEngine([
      model({ ID: 'm-a', Name: 'Gemini 3.1 Flash', PowerRank: 9, ModelVendors: [vendor({ ModelID: 'm-a' })] }),
      model({
        ID: 'm-b', Name: 'GPT-5', PowerRank: 1, APIName: 'gpt-5',
        // The vendor serves it under a different name than the model carries.
        ModelVendors: [vendor({ ModelID: 'm-b', DriverClass: 'OpenAILLM', APIName: 'my-azure-deployment-01' })],
      }),
    ]);

    const choice = await select(resolver).selectModelForSimplePrompt(['gpt-5'], 'highest', {});

    expect(choice.Model.Name).toBe('GPT-5');
    // …and the wire name still comes from the VENDOR, which is the whole point of defect 4.
    expect(choice.APIName).toBe('my-azure-deployment-01');
    delete process.env['AI_VENDOR_API_KEY__OPENAILLM'];
  });

  describe('the error says WHICH wall was hit — the expensive part of the original bug', () => {
    it('no LLM models at all', async () => {
      stubEngine([model({ AIModelTypeID: OTHER_TYPE_ID, ModelVendors: [vendor()] })]);

      await expect(select(resolver).selectModelForSimplePrompt(undefined, 'highest', {}))
        .rejects.toThrow(/No Active LLM models/i);
    });

    it('LLMs exist but none has an Active inference vendor', async () => {
      stubEngine([model({ ModelVendors: [vendor({ Status: 'Inactive' })] })]);

      await expect(select(resolver).selectModelForSimplePrompt(undefined, 'highest', {}))
        .rejects.toThrow(/inference-provider vendor/i);
    });

    it('vendors exist but no key resolves — and only THEN is it about keys', async () => {
      // The old message said this for all three causes, which is what sent people to their
      // environment for a metadata problem. A driver class with no env var anywhere — AIAPIKeys
      // caches resolved keys process-wide, so deleting an env var another test set proves nothing.
      stubEngine([model({ ModelVendors: [vendor({ DriverClass: 'NoKeyAnywhereLLM' })] })]);

      await expect(select(resolver).selectModelForSimplePrompt(undefined, 'highest', {}))
        .rejects.toThrow(/AI_VENDOR_API_KEY__/);
    });
  });

  it('does not write the winning vendor back onto the cached model entity', async () => {
    // Those entities are the engine's process-wide cache. Stamping the driver onto one would leak
    // into every other caller and make the next request's answer depend on this one's.
    const m = model({ ModelVendors: [vendor()] });
    stubEngine([m]);

    await select(resolver).selectModelForSimplePrompt(undefined, 'highest', {});

    expect(m.DriverClass).toBeNull();
    expect(m.APIName).toBeNull();
  });
});

describe('RunAIPromptResolver.executeAIPrompt (effortLevel, multimodal messages, modelName)', () => {
  it('forwards effortLevel and multimodal screenshot messages to AIPromptRunner and returns modelName', async () => {
    vi.restoreAllMocks();
    const resolver = new RunAIPromptResolver();
    const capturedParams: Array<{ effortLevel?: number | string; conversationMessages?: unknown }> = [];
    vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async (params) => {
      capturedParams.push({
        effortLevel: params.effortLevel,
        conversationMessages: params.conversationMessages,
      });
      return {
        success: true,
        rawResult: '{"action":"done","summary":"ok"}',
        result: { action: 'done', summary: 'ok' },
        tokensUsed: 42,
        modelInfo: { modelId: 'm-helium', modelName: 'Gemini Helium' },
      } as unknown as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>;
    });

    const fakePrompt = {
      ID: '0979949B-3043-4E77-B918-61F5586E4588',
      Name: 'Desktop Control - Vision Planner',
      IsSaved: true,
      Status: 'Active',
      ResponseFormat: 'JSON',
      Load: vi.fn(async () => true),
    };
    const fakeProvider = {
      GetEntityObject: vi.fn(async () => fakePrompt),
    };
    vi.spyOn(resolver as unknown as { GetUserFromPayload: () => unknown }, 'GetUserFromPayload').mockReturnValue({
      ID: 'user-1',
      Email: 'user@example.com',
    });

    const messages = JSON.stringify([
      {
        role: 'user',
        content: [
          { type: 'text', content: 'Goal: Open Displays' },
          { type: 'image_url', content: 'data:image/jpeg;base64,AAAA', mimeType: 'image/jpeg' },
        ],
      },
    ]);

    const result = await (
      resolver as unknown as {
        executeAIPrompt: (...args: unknown[]) => Promise<{ success: boolean; modelName?: string; parsedResult?: string }>;
      }
    ).executeAIPrompt(
      fakeProvider,
      fakePrompt.ID,
      { email: 'user@example.com', isSystemUser: true },
      undefined, // data
      undefined, // overrideModelId
      undefined, // overrideVendorId
      undefined, // configurationId
      undefined, // skipValidation
      undefined, // templateData
      'JSON',    // responseFormat
      undefined, // temperature
      undefined, // topP
      undefined, // topK
      undefined, // minP
      undefined, // frequencyPenalty
      undefined, // presencePenalty
      undefined, // seed
      undefined, // stopSequences
      undefined, // includeLogProbs
      undefined, // topLogProbs
      messages,  // messages
      undefined, // rerunFromPromptRunID
      undefined, // systemPromptOverride
      'low'      // effortLevel
    );

    expect(result.success).toBe(true);
    expect(result.modelName).toBe('Gemini Helium');
    expect(capturedParams).toHaveLength(1);
    expect(capturedParams[0].effortLevel).toBe('low');
    expect(capturedParams[0].conversationMessages).toEqual(JSON.parse(messages));
  });
});
