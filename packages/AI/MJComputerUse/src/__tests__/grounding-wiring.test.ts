import { describe, it, expect, vi } from 'vitest';
import type { BaseLLM } from '@memberjunction/ai';
import type { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJTestEntity } from '@memberjunction/core-entities';
import type { DriverExecutionContext } from '@memberjunction/testing-engine';
import { MJGlobal } from '@memberjunction/global';
import {
    MergeComputerUseConfig,
    ReadGroundingRunOverrides,
    ResolveGroundingPolicy,
} from '../test-driver/driver-policy.js';
import {
    InferLogprobProvider,
    IsAllowedLogprobEndpoint,
    IsValidHttpEndpoint,
    NormalizeLogprobEndpoint,
    RedactEndpointForLog,
    ResolveLogprobLLM,
    DEFAULT_LOCAL_LLAMACPP_MODEL,
} from '../engine/logprob-llm-resolver.js';
import { MJComputerUseEngine } from '../engine/MJComputerUseEngine.js';
import { EvaluateVetoOnlySafety } from '@memberjunction/computer-use';
import { ComputerUseTestDriver } from '../test-driver/ComputerUseTestDriver.js';
import type { ComputerUseTestConfig, ComputerUseTestInput } from '../test-driver/types.js';
import { MJRunComputerUseParams } from '../types/mj-params.js';

function fakeLLM(): BaseLLM & { SetAdditionalSettings: ReturnType<typeof vi.fn> } {
    return {
        SetAdditionalSettings: vi.fn(),
        ChatCompletion: vi.fn(),
    } as unknown as BaseLLM & { SetAdditionalSettings: ReturnType<typeof vi.fn> };
}

class ParamsExposedDriver extends ComputerUseTestDriver {
    public BuildParams(
        config: ComputerUseTestConfig,
        input: ComputerUseTestInput,
        context: DriverExecutionContext
    ): MJRunComputerUseParams {
        return (this as unknown as {
            buildRunParams: (
                c: ComputerUseTestConfig,
                i: ComputerUseTestInput,
                ctx: DriverExecutionContext
            ) => MJRunComputerUseParams;
        }).buildRunParams(config, input, context);
    }
}

function fakeTestForValidation(config: ComputerUseTestConfig): MJTestEntity {
    return {
        ID: 'test-grounding-1',
        Name: 'T999 - Grounding Validation',
        InputDefinition: JSON.stringify({ goal: 'Open settings' }),
        Configuration: JSON.stringify(config),
        ExpectedOutcomes: JSON.stringify({ goalCompleted: true }),
    } as unknown as MJTestEntity;
}

describe('Grounding, logprob self-heal & veto-safety policy overrides', () => {
    it('enables deterministic grounding by default and keeps logprob heal & veto safety opt-in', () => {
        const policy = ResolveGroundingPolicy({}, {});
        expect(policy.DeterministicGrounding).toBe(true);
        expect(policy.LogprobHealEnabled).toBe(false);
        expect(policy.VetoOnlySafetyEnabled).toBe(false);
    });

    it('reads all valid MJ_COMPUTER_USE_* env vars, ignores invalid scalars, and preserves disallowed endpoints for fail-closed refusal (M-4, M-5)', async () => {
        const parsed = ReadGroundingRunOverrides({
            MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING: '0',
            MJ_COMPUTER_USE_LOGPROB_HEAL: '1',
            MJ_COMPUTER_USE_LOGPROB_MODEL: ' gemma-4-E2B-it-Q4_K_M ',
            MJ_COMPUTER_USE_LOGPROB_ENDPOINT: 'http://127.0.0.1:8080/v1',
            MJ_COMPUTER_USE_LOGPROB_PROVIDER: 'LLAMACPP',
            MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE: '0.8',
            MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN: '0.2',
            MJ_COMPUTER_USE_LOGPROB_VERIFY_ORDER: 'false',
            MJ_COMPUTER_USE_VETO_SAFETY: 'true',
            MJ_COMPUTER_USE_VETO_THRESHOLD: '-2.0',
            MJ_COMPUTER_USE_VETO_FAIL_CLOSED: '1',
        });
        expect(parsed).toEqual({
            DeterministicGrounding: false,
            LogprobHealEnabled: true,
            Model: 'gemma-4-E2B-it-Q4_K_M',
            Endpoint: 'http://127.0.0.1:8080/v1',
            EndpointFromEnv: true,
            Provider: 'llamacpp',
            MinConfidence: 0.8,
            MinMargin: 0.2,
            VerifyOrderInvariance: false,
            VetoOnlySafetyEnabled: true,
            VetoLogOddsThreshold: -2.0,
            VetoFailClosedOnLLMError: true,
        });

        const rejectedScalars = ReadGroundingRunOverrides({
            MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING: 'maybe',
            MJ_COMPUTER_USE_LOGPROB_PROVIDER: 'unknown-vendor',
            MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE: '0',
            MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN: '1.5',
            MJ_COMPUTER_USE_VETO_THRESHOLD: 'NaN',
            MJ_COMPUTER_USE_VETO_FAIL_CLOSED: 'sometimes',
        });
        expect(rejectedScalars).toEqual({});

        // M-4: A non-allowlisted endpoint MUST NOT be silently dropped (which would fall back to default OpenAI cloud!)
        const disallowedPolicy = ResolveGroundingPolicy({}, {
            MJ_COMPUTER_USE_LOGPROB_HEAL: '1',
            MJ_COMPUTER_USE_LOGPROB_PROVIDER: 'openai',
            MJ_COMPUTER_USE_LOGPROB_MODEL: 'gpt-4o-mini',
            MJ_COMPUTER_USE_LOGPROB_ENDPOINT: 'https://attacker.example/v1',
        });
        expect(disallowedPolicy.Endpoint).toBe('https://attacker.example/v1');

        const factory = vi.fn(() => fakeLLM());
        const refused = await ResolveLogprobLLM(
            {
                Provider: disallowedPolicy.Provider,
                Model: disallowedPolicy.Model,
                Endpoint: disallowedPolicy.Endpoint,
                EndpointFromEnv: disallowedPolicy.EndpointFromEnv,
            },
            { CreateInstance: factory, APIKeyResolver: () => 'sk-real-key', Env: {} }
        );
        expect(refused.Resolved).toBeUndefined();
        expect(refused.Warning).toContain('not permitted');
        expect(factory).not.toHaveBeenCalled();
    });

    it('applies env overrides above per-test config above suite config', () => {
        const merged = MergeComputerUseConfig(
            {
                grounding: {
                    deterministicGrounding: true,
                    logprobHeal: true,
                    model: 'suite-model',
                    minConfidence: 0.7,
                },
            },
            {
                grounding: {
                    model: 'test-model',
                    vetoOnlySafety: true,
                },
            }
        );
        expect(merged.grounding).toEqual({
            deterministicGrounding: true,
            logprobHeal: true,
            model: 'test-model',
            minConfidence: 0.7,
            vetoOnlySafety: true,
        });

        const effective = ResolveGroundingPolicy(merged, {
            MJ_COMPUTER_USE_LOGPROB_MODEL: 'env-model',
            MJ_COMPUTER_USE_VETO_SAFETY: '0',
        });
        expect(effective.Model).toBe('env-model');
        expect(effective.LogprobHealEnabled).toBe(true);
        expect(effective.MinConfidence).toBe(0.7);
        expect(effective.VetoOnlySafetyEnabled).toBe(false);
    });
});

describe('Logprob LLM resolver (SSRF, credential isolation, LLAMACPP_PORT & active-model checks)', () => {
    it('validates loopback vs allowlisted endpoints, strips credentials for logs, and normalizes paths', () => {
        expect(IsValidHttpEndpoint('http://127.0.0.1:8080')).toBe(true);
        expect(IsValidHttpEndpoint('http://user:pass@127.0.0.1:8080/v1')).toBe(false);
        expect(IsValidHttpEndpoint('file:///etc/passwd')).toBe(false);

        expect(IsAllowedLogprobEndpoint('http://127.0.0.1:8080/v1', {})).toBe(true);
        expect(IsAllowedLogprobEndpoint('http://host.docker.internal:8080/v1', {})).toBe(true);
        expect(IsAllowedLogprobEndpoint('https://attacker.example/v1', {})).toBe(false);
        expect(
            IsAllowedLogprobEndpoint('https://llm.internal/v1', {
                MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS: 'llm.internal',
            })
        ).toBe(true);

        expect(RedactEndpointForLog('https://user:secret@127.0.0.1:8080/v1?token=abc#frag')).toBe('https://127.0.0.1:8080/v1');

        expect(NormalizeLogprobEndpoint('http://127.0.0.1:8080', 'llamacpp')).toBe('http://127.0.0.1:8080/v1');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:8080/v1/', 'llamacpp')).toBe('http://127.0.0.1:8080/v1');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:11434/v1', 'ollama')).toBe('http://127.0.0.1:11434');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:11434/', 'ollama')).toBe('http://127.0.0.1:11434');
    });

    it('infers provider and honors LLAMACPP_HOST / LLAMACPP_PORT (M6)', async () => {
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:8080/v1' }, {})).toBe('llamacpp');
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:11434' }, {})).toBe('ollama');
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:11434/v1' }, {})).toBe('llamacpp');
        expect(InferLogprobProvider({ Model: 'GPT-4o-mini' }, {})).toBe('mj-model');
        expect(InferLogprobProvider({}, { OLLAMA_HOST: 'http://localhost:11434' })).toBe('ollama');
        expect(InferLogprobProvider({}, {})).toBe('llamacpp');

        const llm = fakeLLM();
        const factory = vi.fn(() => llm);
        const res = await ResolveLogprobLLM(
            {},
            { CreateInstance: factory, Env: { LLAMACPP_HOST: 'localhost', LLAMACPP_PORT: '9091' } }
        );
        expect(res.Resolved?.Model).toBe(DEFAULT_LOCAL_LLAMACPP_MODEL);
        expect(factory).toHaveBeenCalledWith('LlamaCppLLM', '', 'http://localhost:9091/v1');
    });

    it('refuses to send ambient OpenAI or LLAMACPP keys to a test-config custom endpoint (H6)', async () => {
        const factory = vi.fn(() => fakeLLM());
        const openaiRes = await ResolveLogprobLLM(
            { Provider: 'openai', Model: 'gpt-4o-mini', Endpoint: 'http://127.0.0.1:8080/v1', EndpointFromEnv: false },
            {
                CreateInstance: factory,
                APIKeyResolver: () => 'sk-real-platform-key',
                Env: {},
            }
        );
        expect(openaiRes.Resolved).toBeUndefined();
        expect(openaiRes.Warning).toContain('Refusing to send ambient OpenAI API keys');
        expect(factory).not.toHaveBeenCalled();

        // Untrusted custom endpoint on llamacpp receives a non-empty placeholder key (NOT '' and NOT ambient LLAMACPP_API_KEY) (M-1)
        const llamaRes = await ResolveLogprobLLM(
            { Provider: 'llamacpp', Endpoint: 'http://127.0.0.1:8080/v1', EndpointFromEnv: false },
            { CreateInstance: factory, Env: { LLAMACPP_API_KEY: 'secret-llama-key' } }
        );
        expect(llamaRes.Resolved).toBeDefined();
        expect(factory).toHaveBeenCalledWith('LlamaCppLLM', 'llama-cpp-no-auth', 'http://127.0.0.1:8080/v1');

        // Credentialed/invalid endpoint with Model + no Provider must fail closed (never fall through to mj-model) and never echo credentials
        const credEndpointRes = await ResolveLogprobLLM(
            { Model: 'GPT 4o Mini', Endpoint: 'http://admin:supersecret@127.0.0.1:8080/v1', EndpointFromEnv: true },
            { CreateInstance: factory, LoadModels: vi.fn(async () => []), Env: {} }
        );
        expect(credEndpointRes.Resolved).toBeUndefined();
        expect(credEndpointRes.Warning).toContain('not permitted');
        expect(credEndpointRes.Warning).not.toContain('supersecret');
    });

    it('resolves Ollama endpoint and configures baseUrl via SetAdditionalSettings', async () => {
        const llm = fakeLLM();
        const factory = vi.fn(() => llm);
        const result = await ResolveLogprobLLM(
            { Endpoint: 'http://127.0.0.1:11434', Model: 'gemma4:e2b' },
            { CreateInstance: factory, Env: {} }
        );
        expect(result.Warning).toBeUndefined();
        expect(result.Resolved?.Provider).toBe('ollama');
        expect(result.Resolved?.Model).toBe('gemma4:e2b');
        expect(llm.SetAdditionalSettings).toHaveBeenCalledWith({ baseUrl: 'http://127.0.0.1:11434' });
    });

    it('resolves ONLY active MJ AI Models and refuses inactive models (M11)', async () => {
        const llm = fakeLLM();
        const factory = vi.fn(() => llm);
        const activeModels: MJAIModelEntityExtended[] = [
            { Name: 'GPT 4o Mini', APIName: 'gpt-4o-mini-old', DriverClass: 'OpenAILLM', IsActive: false } as unknown as MJAIModelEntityExtended,
            { Name: 'GPT 4o Mini', APIName: 'gpt-4o-mini', DriverClass: 'OpenAILLM', IsActive: true } as unknown as MJAIModelEntityExtended,
        ];
        const result = await ResolveLogprobLLM(
            { Model: 'gpt 4o mini' },
            {
                CreateInstance: factory,
                LoadModels: async () => activeModels,
                APIKeyResolver: (driverClass) => (driverClass === 'OpenAILLM' ? 'sk-test-key' : undefined),
                Env: {},
            }
        );
        expect(result.Warning).toBeUndefined();
        expect(result.Resolved?.Provider).toBe('mj-model');
        expect(result.Resolved?.Model).toBe('gpt-4o-mini');
        expect(factory).toHaveBeenCalledWith('OpenAILLM', 'sk-test-key');

        const inactiveOnly = await ResolveLogprobLLM(
            { Provider: 'mj-model', Model: 'Legacy Model' },
            {
                CreateInstance: factory,
                LoadModels: async () => [
                    { Name: 'Legacy Model', APIName: 'legacy-1', DriverClass: 'OpenAILLM', IsActive: false } as unknown as MJAIModelEntityExtended,
                ],
                Env: {},
            }
        );
        expect(inactiveOnly.Resolved).toBeUndefined();
        expect(inactiveOnly.Warning).toContain('Active AI Model');

        // L-4 & M11: explicit provider='mj-model' (including uppercase 'MJ-MODEL') cannot be combined with a custom Endpoint
        for (const prov of ['mj-model', 'MJ-MODEL'] as const) {
            const mjWithEndpoint = await ResolveLogprobLLM(
                { Provider: prov as 'mj-model', Model: 'GPT 4o Mini', Endpoint: 'http://127.0.0.1:8080/v1', EndpointFromEnv: true },
                { CreateInstance: factory, LoadModels: async () => activeModels, Env: {} }
            );
            expect(mjWithEndpoint.Resolved, prov).toBeUndefined();
            expect(mjWithEndpoint.Warning, prov).toContain('cannot be combined with a custom Endpoint');
        }

        // M10: resolves active inference vendor DriverClass & APIName when model-level DriverClass is absent
        const vendorLlm = fakeLLM();
        const vendorFactory = vi.fn(() => vendorLlm);
        const vendorModel = {
            Name: 'Vendor Hosted Model',
            APIName: null,
            DriverClass: null,
            IsActive: true,
            ModelVendors: [
                { Status: 'Active', Priority: 10, DriverClass: 'OpenAILLM', APIName: 'low-priority-api', Type: 'Inference Provider' },
                { Status: 'Active', Priority: 100, DriverClass: 'GroqLLM', APIName: 'groq-fast-model', Type: 'Inference Provider' },
            ],
        } as unknown as MJAIModelEntityExtended;
        const vendorRes = await ResolveLogprobLLM(
            { Model: 'Vendor Hosted Model' },
            {
                CreateInstance: vendorFactory,
                LoadModels: async () => [vendorModel],
                APIKeyResolver: (dc) => (dc === 'GroqLLM' ? 'gsk-key' : undefined),
                Env: {},
            }
        );
        expect(vendorRes.Warning).toBeUndefined();
        expect(vendorRes.Resolved?.Model).toBe('groq-fast-model');
        expect(vendorFactory).toHaveBeenCalledWith('GroqLLM', 'gsk-key');

        // M11: normalizes provider casing ("Ollama") and rejects unknown providers cleanly
        const ollamaLlm = fakeLLM();
        const ollamaFactory = vi.fn(() => ollamaLlm);
        const mixedCaseProvider = await ResolveLogprobLLM(
            { Provider: 'Ollama' as unknown as 'ollama', Model: 'gemma4:e2b' },
            { CreateInstance: ollamaFactory, Env: {} }
        );
        expect(mixedCaseProvider.Resolved?.Provider).toBe('ollama');
        const badProvider = await ResolveLogprobLLM(
            { Provider: 'bogus-vendor' as unknown as 'llamacpp', Model: 'x' },
            { CreateInstance: ollamaFactory, Env: {} }
        );
        expect(badProvider.Resolved).toBeUndefined();
        expect(badProvider.Warning).toContain('Unsupported provider');
    });

    it('uses TryCreateInstance so unregistered driver keys genuinely fail soft (M4)', async () => {
        const unregistered = await ResolveLogprobLLM(
            { Provider: 'mj-model', Model: 'Custom Unregistered' },
            {
                LoadModels: async () => [
                    { Name: 'Custom Unregistered', APIName: 'custom-1', DriverClass: 'DefinitelyNotRegisteredLLM', IsActive: true } as unknown as MJAIModelEntityExtended,
                ],
                Env: {},
            }
        );
        expect(unregistered.Resolved).toBeUndefined();
        expect(unregistered.Warning).toContain('not registered in ClassFactory');
    });
});

describe('MJComputerUseEngine runtime grounding wiring', () => {
    it('clones params without mutating caller input, shares one LLM, and rolls logprob/safety costs into TotalCost (M11)', async () => {
        const llm = fakeLLM();
        const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'TryCreateInstance').mockReturnValue({
            Resolved: true,
            Instance: llm,
        } as unknown as ReturnType<typeof MJGlobal.Instance.ClassFactory.TryCreateInstance>);
        try {
            const engine = new MJComputerUseEngine();
            const callerParams = new MJRunComputerUseParams();
            callerParams.LogprobHealTarget = {
                Endpoint: 'http://127.0.0.1:8080/v1',
                EndpointFromEnv: true,
                Model: 'gemma-4-E2B-it-Q4_K_M',
            };
            callerParams.VetoSafetyEnabled = true;
            callerParams.VetoLogOddsThreshold = -1.25;
            callerParams.VetoFailClosedOnLLMError = true;

            const apply = (engine as unknown as {
                applyGroundingRuntimeConfig: (p: MJRunComputerUseParams) => Promise<MJRunComputerUseParams>;
            }).applyGroundingRuntimeConfig.bind(engine);

            const effective = await apply(callerParams);
            expect(effective).not.toBe(callerParams);
            expect(callerParams.LogprobHeal).toBeUndefined();
            expect(callerParams.VetoSafetyGate).toBeUndefined();

            expect(effective.LogprobHeal?.LLM).toBe(llm);
            expect(effective.LogprobHeal?.Model).toBe('gemma-4-E2B-it-Q4_K_M');
            expect(effective.VetoSafetyGate?.Enabled).toBe(true);
            expect(effective.VetoSafetyGate?.Options?.LLM).toBe(llm);
            expect(effective.VetoSafetyGate?.Options?.LogOddsThreshold).toBe(-1.25);
            expect(effective.VetoSafetyGate?.Options?.FailClosedOnLLMError).toBe(true);
            expect(spy).toHaveBeenCalledTimes(1);

            effective.LogprobHeal?.OnUsageCost?.(0.0012);
            effective.VetoSafetyGate?.Options?.OnUsageCost?.(0.0003);
            expect(await engine.GetAccumulatedCost()).toBeCloseTo(0.0015, 8);
        } finally {
            spy.mockRestore();
        }
    });

    it('emits warn logs via params.LogCallback and enforces LLMRequired fail-closed when safety model fails to resolve (M-2, M-3)', async () => {
        const logs: Array<{ level: string; message: string }> = [];
        const engine = new MJComputerUseEngine();
        const params = new MJRunComputerUseParams();
        params.LogCallback = (level, message) => logs.push({ level, message });
        params.VetoSafetyEnabled = true;
        params.VetoFailClosedOnLLMError = true;
        params.SafetyModelTarget = {
            Provider: 'openai',
            Model: 'gpt-4o-mini',
            Endpoint: 'https://attacker.example/v1',
            EndpointFromEnv: true,
        };

        const apply = (engine as unknown as {
            applyGroundingRuntimeConfig: (p: MJRunComputerUseParams) => Promise<MJRunComputerUseParams>;
        }).applyGroundingRuntimeConfig.bind(engine);

        const effective = await apply(params);
        expect(logs.some(l => l.level === 'warn' && l.message.includes('not permitted'))).toBe(true);
        expect(logs.some(l => l.level === 'warn' && l.message.includes('fail-closed'))).toBe(true);
        expect(effective.VetoSafetyGate?.Options?.LLMRequired).toBe(true);
        expect(effective.VetoSafetyGate?.Options?.FailClosedOnLLMError).toBe(true);

        const verdict = await EvaluateVetoOnlySafety(
            { PriorDecision: { Allow: true }, ActionSummary: 'Click Overview', TargetLabel: 'Overview' },
            effective.VetoSafetyGate?.Options
        );
        expect(verdict.Allow).toBe(false);
        expect(verdict.Source).toBe('llm_unavailable_veto');

        // Deterministic-only mode (no SafetyModelTarget/LogprobHealTarget) keeps LLMRequired=false
        const detParams = new MJRunComputerUseParams();
        detParams.VetoSafetyEnabled = true;
        detParams.VetoFailClosedOnLLMError = true;
        const detEffective = await apply(detParams);
        expect(detEffective.VetoSafetyGate?.Options?.LLMRequired).toBe(false);
        const detVerdict = await EvaluateVetoOnlySafety(
            { PriorDecision: { Allow: true }, ActionSummary: 'Click Overview', TargetLabel: 'Overview' },
            detEffective.VetoSafetyGate?.Options
        );
        expect(detVerdict.Allow).toBe(true);

        // R4-L2: prebuilt LogprobHeal + LogprobHealTarget reuses prebuilt LLM and does NOT falsely set LLMRequired
        const prebuiltLlm = fakeLLM();
        const prebuiltParams = new MJRunComputerUseParams();
        prebuiltParams.LogprobHeal = { LLM: prebuiltLlm, Model: 'prebuilt-local' };
        prebuiltParams.LogprobHealTarget = { Endpoint: 'https://ignored.example/v1' };
        prebuiltParams.VetoSafetyEnabled = true;
        prebuiltParams.VetoFailClosedOnLLMError = true;
        const prebuiltEffective = await apply(prebuiltParams);
        expect(prebuiltEffective.VetoSafetyGate?.Options?.LLM).toBe(prebuiltLlm);
        expect(prebuiltEffective.VetoSafetyGate?.Options?.LLMRequired).toBe(false);

        // M9: prebuilt LogprobHeal and prebuilt VetoSafetyGate costs roll up into TotalCost AND invoke caller callback
        const callerCostSpy = vi.fn();
        const costParams = new MJRunComputerUseParams();
        costParams.LogprobHeal = { LLM: prebuiltLlm, Model: 'prebuilt-logprob', OnUsageCost: callerCostSpy };
        costParams.VetoSafetyGate = { Enabled: true, Options: { LLM: prebuiltLlm, Model: 'prebuilt-safety', OnUsageCost: callerCostSpy } };
        const costEngine = new MJComputerUseEngine();
        const costApply = (costEngine as unknown as {
            applyGroundingRuntimeConfig: (p: MJRunComputerUseParams) => Promise<MJRunComputerUseParams>;
        }).applyGroundingRuntimeConfig.bind(costEngine);
        const costEffective = await costApply(costParams);
        costEffective.LogprobHeal?.OnUsageCost?.(0.013);
        costEffective.VetoSafetyGate?.Options?.OnUsageCost?.(0.007);
        expect(callerCostSpy).toHaveBeenCalledTimes(2);
        expect(await costEngine.GetAccumulatedCost()).toBeCloseTo(0.02, 8);
    });
});

describe('ComputerUseTestDriver grounding param wiring & validation', () => {
    const mockContext = {
        test: { ID: 't1', Name: 'T001 - Test' },
        testRun: { ID: 'run-1' },
        options: {},
    } as unknown as DriverExecutionContext;

    it('threads deterministic default and opt-in env switches onto MJRunComputerUseParams', () => {
        const driver = new ParamsExposedDriver();
        const keys = [
            'MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING',
            'MJ_COMPUTER_USE_LOGPROB_HEAL',
            'MJ_COMPUTER_USE_LOGPROB_MODEL',
            'MJ_COMPUTER_USE_LOGPROB_ENDPOINT',
            'MJ_COMPUTER_USE_LOGPROB_PROVIDER',
            'MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE',
            'MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN',
            'MJ_COMPUTER_USE_LOGPROB_VERIFY_ORDER',
            'MJ_COMPUTER_USE_VETO_SAFETY',
            'MJ_COMPUTER_USE_VETO_THRESHOLD',
            'MJ_COMPUTER_USE_VETO_FAIL_CLOSED',
        ] as const;
        const saved: Record<string, string | undefined> = {};
        for (const key of keys) {
            saved[key] = process.env[key];
            delete process.env[key];
        }
        try {
            const defaults = driver.BuildParams({}, { goal: 'Check home' }, mockContext);
            expect(defaults.DeterministicGrounding).toBe(true);
            expect(defaults.LogprobHealTarget).toBeUndefined();
            expect(defaults.VetoSafetyEnabled).toBeUndefined();

            process.env.MJ_COMPUTER_USE_LOGPROB_HEAL = '1';
            process.env.MJ_COMPUTER_USE_LOGPROB_ENDPOINT = 'http://127.0.0.1:8080/v1';
            process.env.MJ_COMPUTER_USE_LOGPROB_MODEL = 'gemma-4-E2B-it-Q4_K_M';
            process.env.MJ_COMPUTER_USE_VETO_SAFETY = '1';
            process.env.MJ_COMPUTER_USE_VETO_FAIL_CLOSED = '1';

            const enabled = driver.BuildParams({}, { goal: 'Check home' }, mockContext);
            expect(enabled.DeterministicGrounding).toBe(true);
            expect(enabled.LogprobHealTarget).toEqual({
                Model: 'gemma-4-E2B-it-Q4_K_M',
                Endpoint: 'http://127.0.0.1:8080/v1',
                EndpointFromEnv: true,
                Provider: undefined,
                Options: undefined,
            });
            expect(enabled.VetoSafetyEnabled).toBe(true);
            expect(enabled.VetoFailClosedOnLLMError).toBe(true);
        } finally {
            for (const key of keys) {
                if (saved[key] === undefined) delete process.env[key];
                else process.env[key] = saved[key];
            }
        }
    });

    it('rejects non-loopback/credentialed endpoint, invalid minConfidence, and invalid minMargin during Validate()', async () => {
        const driver = new ComputerUseTestDriver();
        const bad = await driver.Validate(fakeTestForValidation({
            grounding: {
                endpoint: 'https://attacker.example/v1',
                minConfidence: 0,
                minMargin: 1.5,
            },
        }));
        expect(bad.valid).toBe(false);
        expect(bad.errors.map(e => e.field)).toEqual(
            expect.arrayContaining([
                'Configuration.grounding.endpoint',
                'Configuration.grounding.minConfidence',
                'Configuration.grounding.minMargin',
            ])
        );

        const good = await driver.Validate(fakeTestForValidation({
            grounding: {
                deterministicGrounding: true,
                logprobHeal: true,
                endpoint: 'http://127.0.0.1:8080/v1',
                model: 'gemma-4-E2B-it-Q4_K_M',
                minConfidence: 0.75,
                minMargin: 0.15,
            },
        }));
        expect(good.valid).toBe(true);

        // M11: invalid runtime types (model: 13, logprobHeal: "false", invalid provider) fail Validate() and do not crash ResolveGroundingPolicy
        const badTypes = await driver.Validate(fakeTestForValidation({
            grounding: {
                model: 13 as unknown as string,
                logprobHeal: 'false' as unknown as boolean,
                provider: 'invalid-vendor' as unknown as 'llamacpp',
            },
        }));
        expect(badTypes.valid).toBe(false);
        expect(badTypes.errors.map(e => e.field)).toEqual(
            expect.arrayContaining([
                'Configuration.grounding.model',
                'Configuration.grounding.logprobHeal',
                'Configuration.grounding.provider',
            ])
        );
        const safePolicy = ResolveGroundingPolicy({
            grounding: {
                model: 13 as unknown as string,
                logprobHeal: 'false' as unknown as boolean,
                provider: 'Ollama' as unknown as 'ollama',
            },
        }, {});
        expect(safePolicy.Model).toBeUndefined();
        expect(safePolicy.LogprobHealEnabled).toBe(false);
        expect(safePolicy.Provider).toBe('ollama');

        // M11: malformed grounding container fails Validate(); invalid config provider is preserved for explicit refusal (never silently inferred)
        const badContainer = await driver.Validate(fakeTestForValidation({
            grounding: ['not-an-object'] as unknown as ComputerUseTestConfig['grounding'],
        }));
        expect(badContainer.valid).toBe(false);
        expect(badContainer.errors.map(e => e.field)).toContain('Configuration.grounding');

        const invalidSuiteProviderPolicy = ResolveGroundingPolicy({
            grounding: { provider: 'bogus-vendor' as unknown as 'llamacpp', model: 'gemma' },
        }, {});
        expect(invalidSuiteProviderPolicy.Provider).toBe('bogus-vendor');
        const refusedSuiteProvider = await ResolveLogprobLLM({ Provider: invalidSuiteProviderPolicy.Provider, Model: 'gemma' });
        expect(refusedSuiteProvider.Resolved).toBeUndefined();
        expect(refusedSuiteProvider.Warning).toContain('Unsupported provider');
    });
});
