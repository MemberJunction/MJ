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
    IsValidHttpEndpoint,
    NormalizeLogprobEndpoint,
    ResolveLogprobLLM,
    DEFAULT_LOCAL_LLAMACPP_MODEL,
} from '../engine/logprob-llm-resolver.js';
import { MJComputerUseEngine } from '../engine/MJComputerUseEngine.js';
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

    it('reads all valid MJ_COMPUTER_USE_* env vars and ignores malformed values', () => {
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
        });
        expect(parsed).toEqual({
            DeterministicGrounding: false,
            LogprobHealEnabled: true,
            Model: 'gemma-4-E2B-it-Q4_K_M',
            Endpoint: 'http://127.0.0.1:8080/v1',
            Provider: 'llamacpp',
            MinConfidence: 0.8,
            MinMargin: 0.2,
            VerifyOrderInvariance: false,
            VetoOnlySafetyEnabled: true,
            VetoLogOddsThreshold: -2.0,
        });

        const rejected = ReadGroundingRunOverrides({
            MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING: 'maybe',
            MJ_COMPUTER_USE_LOGPROB_ENDPOINT: 'file:///etc/passwd',
            MJ_COMPUTER_USE_LOGPROB_PROVIDER: 'unknown-vendor',
            MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE: '0',
            MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN: '1.5',
            MJ_COMPUTER_USE_VETO_THRESHOLD: 'NaN',
        });
        expect(rejected).toEqual({});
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

describe('Logprob LLM resolver', () => {
    it('validates and normalizes HTTP endpoints per provider', () => {
        expect(IsValidHttpEndpoint('http://127.0.0.1:8080')).toBe(true);
        expect(IsValidHttpEndpoint('https://llm.internal/v1')).toBe(true);
        expect(IsValidHttpEndpoint('file:///etc/passwd')).toBe(false);
        expect(IsValidHttpEndpoint('not-a-url')).toBe(false);

        expect(NormalizeLogprobEndpoint('http://127.0.0.1:8080', 'llamacpp')).toBe('http://127.0.0.1:8080/v1');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:8080/v1/', 'llamacpp')).toBe('http://127.0.0.1:8080/v1');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:11434/v1', 'ollama')).toBe('http://127.0.0.1:11434');
        expect(NormalizeLogprobEndpoint('http://127.0.0.1:11434/', 'ollama')).toBe('http://127.0.0.1:11434');
    });

    it('infers provider from endpoint, model, and env fallbacks', () => {
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:8080/v1' }, {})).toBe('llamacpp');
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:11434' }, {})).toBe('ollama');
        expect(InferLogprobProvider({ Endpoint: 'http://127.0.0.1:11434/v1' }, {})).toBe('llamacpp');
        expect(InferLogprobProvider({ Model: 'GPT-4o-mini' }, {})).toBe('mj-model');
        expect(InferLogprobProvider({}, { OLLAMA_HOST: 'http://localhost:11434' })).toBe('ollama');
        expect(InferLogprobProvider({}, {})).toBe('llamacpp');
    });

    it('resolves local llama-server endpoint with LlamaCppLLM and default model fallback', async () => {
        const llm = fakeLLM();
        const factory = vi.fn(() => llm);
        const result = await ResolveLogprobLLM(
            { Endpoint: 'http://127.0.0.1:8080' },
            { CreateInstance: factory, Env: {} }
        );
        expect(result.Warning).toBeUndefined();
        expect(result.Resolved?.LLM).toBe(llm);
        expect(result.Resolved?.Model).toBe(DEFAULT_LOCAL_LLAMACPP_MODEL);
        expect(result.Resolved?.Provider).toBe('llamacpp');
        expect(factory).toHaveBeenCalledWith('LlamaCppLLM', '', 'http://127.0.0.1:8080/v1');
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

    it('resolves any configured MJ AI Model name via AIEngine models and prefers active entries', async () => {
        const llm = fakeLLM();
        const factory = vi.fn(() => llm);
        const models: MJAIModelEntityExtended[] = [
            { Name: 'GPT 4o Mini', APIName: 'gpt-4o-mini-old', DriverClass: 'OpenAILLM', IsActive: false } as unknown as MJAIModelEntityExtended,
            { Name: 'GPT 4o Mini', APIName: 'gpt-4o-mini', DriverClass: 'OpenAILLM', IsActive: true } as unknown as MJAIModelEntityExtended,
        ];
        const result = await ResolveLogprobLLM(
            { Model: 'gpt 4o mini' },
            {
                CreateInstance: factory,
                LoadModels: async () => models,
                APIKeyResolver: (driverClass) => (driverClass === 'OpenAILLM' ? 'sk-test-key' : undefined),
                Env: {},
            }
        );
        expect(result.Warning).toBeUndefined();
        expect(result.Resolved?.Provider).toBe('mj-model');
        expect(result.Resolved?.Model).toBe('gpt-4o-mini');
        expect(factory).toHaveBeenCalledWith('OpenAILLM', 'sk-test-key');
    });

    it('fails soft with an actionable warning on invalid endpoint or missing model', async () => {
        const badUrl = await ResolveLogprobLLM(
            { Provider: 'llamacpp', Endpoint: 'ftp://invalid.local' },
            { CreateInstance: vi.fn(), Env: {} }
        );
        expect(badUrl.Resolved).toBeUndefined();
        expect(badUrl.Warning).toContain('Invalid endpoint URL');

        const missingModel = await ResolveLogprobLLM(
            { Model: 'nonexistent-model' },
            { LoadModels: async () => [], CreateInstance: vi.fn(), Env: {} }
        );
        expect(missingModel.Resolved).toBeUndefined();
        expect(missingModel.Warning).toContain('not found in MJ metadata');
    });
});

describe('MJComputerUseEngine runtime grounding wiring', () => {
    it('clones params without mutating caller input and shares one resolved LLM across LogprobHeal and VetoSafetyGate', async () => {
        const llm = fakeLLM();
        const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(llm as unknown as never);
        try {
            const engine = new MJComputerUseEngine();
            const callerParams = new MJRunComputerUseParams();
            callerParams.LogprobHealTarget = {
                Endpoint: 'http://127.0.0.1:8080/v1',
                Model: 'gemma-4-E2B-it-Q4_K_M',
            };
            callerParams.VetoSafetyEnabled = true;
            callerParams.VetoLogOddsThreshold = -1.25;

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
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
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
            'MJ_COMPUTER_USE_VETO_SAFETY',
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

            const enabled = driver.BuildParams({}, { goal: 'Check home' }, mockContext);
            expect(enabled.DeterministicGrounding).toBe(true);
            expect(enabled.LogprobHealTarget).toEqual({
                Model: 'gemma-4-E2B-it-Q4_K_M',
                Endpoint: 'http://127.0.0.1:8080/v1',
                Provider: undefined,
                Options: undefined,
            });
            expect(enabled.VetoSafetyEnabled).toBe(true);
        } finally {
            for (const key of keys) {
                if (saved[key] === undefined) delete process.env[key];
                else process.env[key] = saved[key];
            }
        }
    });

    it('rejects invalid grounding endpoint, minConfidence, and minMargin during Validate()', async () => {
        const driver = new ComputerUseTestDriver();
        const bad = await driver.Validate(fakeTestForValidation({
            grounding: {
                endpoint: 'file:///etc/passwd',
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
    });
});
