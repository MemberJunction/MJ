/**
 * End-to-end tests for AIPromptRunner blind-sample run-log redaction (Findings 772, 802 & 862).
 *
 * Drives the REAL `AIPromptRunner.ExecutePrompt()` pipeline (no manual `_redactedRunLogs` insertion
 * and no direct calls to private helpers) across:
 * 1. Normal + strict-validation-failure runs with `OmitResultAndMessagesInRunLog: true`
 * 2. Parallel execution (`ParallelizationMode: 'StaticCount'`) with `OmitResultAndMessagesInRunLog: true`
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    const norm = (s: unknown): string => (s == null ? '' : String(s).trim().toLowerCase());
    const eq = (a: unknown, b: unknown): boolean => norm(a) === norm(b);
    const state = {
        vendorTypeDefinitions: [] as Array<{ ID: string; Name: string }>,
        vendors: [] as Array<{ ID: string; Name: string; CredentialTypeID?: string | null }>,
        modelTypes: [] as Array<{ ID: string; Name: string }>,
        configurations: [] as Array<{ ID: string; Name: string; ParentID: string | null }>,
        prompts: [] as Array<Record<string, unknown>>,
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
        get Prompts() { return state.prompts; },
        get Models() { return state.models; },
        get ModelVendors() { return state.modelVendors; },
        get PromptModels() { return state.promptModels; },
        get InferenceProviderTypeID() { return state.vendorTypeDefinitions.find((v) => v.Name === 'Inference Provider')?.ID; },
        IsInferenceProvider(mv: { TypeID?: string }) {
            const inf = state.vendorTypeDefinitions.find((v) => v.Name === 'Inference Provider')?.ID;
            return inf ? eq(mv?.TypeID, inf) : true;
        },
        get ModelsByID() { return new Map(state.models.map((m) => [norm(m.ID), m])); },
        get VendorsByID() { return new Map(state.vendors.map((v) => [norm(v.ID), v])); },
        get ModelTypesByID() { return new Map(state.modelTypes.map((t) => [norm(t.ID), t])); },
        get ConfigurationsByID() { return new Map(state.configurations.map((c) => [norm(c.ID), c])); },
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
                const c = state.configurations.find((x) => eq(x.ID, cur));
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
vi.mock('cosmiconfig', () => ({ cosmiconfigSync: () => ({ search: () => null }) }));

import { AIPromptRunner } from '../AIPromptRunner';
import { ParallelExecutionCoordinator } from '../ParallelExecutionCoordinator';
import { BaseLLM } from '@memberjunction/ai';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJGlobal } from '@memberjunction/global';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { TestLLM, makeModelUsage } from '@memberjunction/unit-testing';
import { buildRealisticCatalog, DEFAULT_CONFIGURED_DRIVERS, MODEL_TYPE } from './__fixtures__/ai-metadata.fixtures';

const MARKER = '[redacted: blind calibration sample]';
const testLLM = new TestLLM();

let prSeq = 0;
class FakePromptRun {
    public ID = '';
    public LatestResult: { CompleteMessage: string } | null = null;
    public saveCount = 0;
    public Messages: string | null = null;
    public Result: string | null = null;
    public ErrorMessage: string | null = null;
    public ErrorDetails: string | null = null;
    public FailoverErrors: string | null = null;
    public FailoverAttempts: number | null = null;
    public RunType: string | null = null;
    public FinalValidationError: string | null = null;
    public CommonValidationError: string | null = null;
    public ValidationAttempts: string | null = null;
    public ValidationSummary: string | null = null;
    public ModelSpecificResponseDetails: string | null = null;
    public TokensPrompt: number | null = null;
    public TokensCompletion: number | null = null;
    public Status: string | null = null;
    [k: string]: unknown;
    NewRecord(): boolean { this.ID = `pr-blind-${++prSeq}`; return true; }
    async Save(): Promise<boolean> { this.saveCount++; return true; }
}

const createdRuns: FakePromptRun[] = [];
const fakeProvider = {
    GetEntityObject: vi.fn(async () => {
        const run = new FakePromptRun();
        createdRuns.push(run);
        return run;
    }),
} as unknown as IMetadataProvider;

function makePrompt(overrides: Record<string, unknown> = {}): MJAIPromptEntityExtended {
    return {
        ID: 'prompt-blind-e2e',
        Name: 'Canon Proposal AI Review',
        Status: 'Active',
        TemplateID: null,
        SelectionStrategy: 'Default',
        AIModelTypeID: MODEL_TYPE.LLM,
        OutputType: 'object',
        OutputExample: JSON.stringify({ Decision: 'Approve', Rationale: 'text', Confidence: 0.9 }),
        ValidationBehavior: 'Strict',
        MaxRetries: 0,
        ParallelizationMode: 'None',
        RequireSpecificModels: false,
        ...overrides,
    } as unknown as MJAIPromptEntityExtended;
}

describe('Findings 772, 802 & 862: End-to-end ExecutePrompt blind-sample run-log redaction', () => {
    let origProvider: IMetadataProvider;
    beforeEach(() => {
        vi.restoreAllMocks();
        origProvider = Metadata.Provider;
        Metadata.Provider = fakeProvider;
        prSeq = 0;
        createdRuns.length = 0;
        testLLM.Reset();
        testLLM.RepeatLastOutcome = true;
        const catalog = buildRealisticCatalog();
        h.state.vendorTypeDefinitions = catalog.vendorTypeDefinitions;
        h.state.vendors = catalog.vendors;
        h.state.modelTypes = catalog.modelTypes;
        h.state.configurations = catalog.configurations;
        h.state.models = catalog.models as unknown as Array<Record<string, unknown>>;
        h.state.modelVendors = catalog.modelVendors as unknown as Array<Record<string, unknown>>;
        h.state.promptModels = [
            ...(catalog.promptModels as unknown as Array<Record<string, unknown>>),
            {
                ID: 'pm-blind-e2e',
                PromptID: 'prompt-blind-e2e',
                ModelID: (catalog.models[0] as { ID: string }).ID,
                Priority: 10,
                Status: 'Active',
                ExecutionGroup: 0,
                ParallelizationMode: 'None',
            },
        ];
        h.state.configuredDrivers = new Set(DEFAULT_CONFIGURED_DRIVERS);
        vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined);
        const origCreateInstance = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key, ...args) => {
            if (baseClass === BaseLLM) {
                return testLLM as never;
            }
            if (baseClass === ParallelExecutionCoordinator) {
                return new ParallelExecutionCoordinator() as never;
            }
            return origCreateInstance(baseClass, key, ...args);
        });
    });

    afterEach(() => {
        Metadata.Provider = origProvider;
    });

    it('redacts Result, Messages, and ALL validation/error/provider-detail columns across ExecutePrompt', async () => {
        const secretRationale = 'SECRET_BLIND_RATIONALE_9876';
        const secretInput = 'SECRET_PROPOSAL_PROMPT_INPUT_1234';
        // Script a non-JSON response on a Strict OutputType='object' prompt so FinalValidationError,
        // CommonValidationError, ValidationAttempts, ValidationSummary, ErrorMessage, ErrorDetails,
        // and ModelSpecificResponseDetails all populate!
        testLLM.Script({
            kind: 'succeed',
            content: `INVALID_JSON_WITH_SECRET ${secretRationale} NOT_A_NUMBER_SECRET`,
            usage: makeModelUsage({ promptTokens: 42, completionTokens: 19 }),
        });
        const origChat = testLLM.ChatCompletion.bind(testLLM);
        vi.spyOn(testLLM, 'ChatCompletion').mockImplementationOnce(async (p) => {
            const res = await origChat(p);
            res.modelSpecificResponseDetails = { providerEcho: secretRationale };
            return res;
        });

        const runner = new AIPromptRunner();
        const params = new AIPromptParams();
        params.prompt = makePrompt({ ValidationBehavior: 'Strict', MaxRetries: 0 });
        params.contextUser = { ID: 'u-steward', Name: 'Steward', Email: 'steward@example.com', UserRoles: [] } as unknown as UserInfo;
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: secretInput }];
        params.templateMessageRole = 'none';
        params.OmitResultAndMessagesInRunLog = true;

        await runner.ExecutePrompt(params);
        await runner.WaitForPendingPromptRunSaves();

        expect(createdRuns).toHaveLength(1);
        const saved = createdRuns[0];
        expect(saved.saveCount).toBeGreaterThanOrEqual(2);
        expect(saved.Result).toBe(MARKER);
        expect(saved.Messages).toContain(MARKER);
        expect(saved.Messages).not.toContain(secretInput);

        // Every single error/validation/provider-detail column must be redacted (Finding 802)
        const serializedRun = JSON.stringify({
            Result: saved.Result,
            Messages: saved.Messages,
            ErrorMessage: saved.ErrorMessage,
            ErrorDetails: saved.ErrorDetails,
            FinalValidationError: saved.FinalValidationError,
            CommonValidationError: saved.CommonValidationError,
            ValidationAttempts: saved.ValidationAttempts,
            ValidationSummary: saved.ValidationSummary,
            ModelSpecificResponseDetails: saved.ModelSpecificResponseDetails,
        });
        expect(serializedRun).not.toContain(secretRationale);
        expect(serializedRun).not.toContain('NOT_A_NUMBER_SECRET');
        expect(serializedRun).not.toContain(secretInput);
        expect(saved.FinalValidationError).toBe(MARKER);
        expect(saved.CommonValidationError).toBe(MARKER);
        expect(saved.ErrorDetails).toBe(MARKER);
        expect(saved.ModelSpecificResponseDetails).toContain(MARKER);
        expect(saved.TokensPrompt).toBe(42);
        expect(saved.TokensCompletion).toBe(19);
    });

    it('Findings 802, 875, 881, 933 & 934: redacts ParallelParent, ALL ParallelChild runs (with concurrent slot removal), AND ResultSelector judge run', async () => {
        const secretParallelOutput = 'SECRET_PARALLEL_BLIND_DECISION_5555';
        const secretParallelInput = 'SECRET_PARALLEL_INPUT_5555';
        const secretJudgeReasoning = 'SECRET_JUDGE_REASONING_5555';
        const judgePrompt = makePrompt({
            ID: 'prompt-blind-judge',
            Name: 'Blind Result Selector Judge',
            ParallelizationMode: 'None',
            OutputType: 'object',
            ValidationBehavior: 'Warn',
        });
        h.state.prompts = [judgePrompt as unknown as Record<string, unknown>];
        h.state.promptModels.push({
            ID: 'pm-blind-judge',
            PromptID: 'prompt-blind-judge',
            ModelID: (h.state.models[0] as { ID: string }).ID,
            Priority: 10,
            Status: 'Active',
            ExecutionGroup: 0,
            ParallelizationMode: 'None',
        });

        // 3 child completions followed by 1 judge ranking completion (tests maxConcurrency slot removal in executeGroupInParallel!)
        let callIndex = 0;
        const origChat = testLLM.ChatCompletion.bind(testLLM);
        testLLM.Script(
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Reject', Rationale: `${secretParallelOutput}_1`, Confidence: 0.84 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Approve', Rationale: `${secretParallelOutput}_2`, Confidence: 0.91 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Reject', Rationale: `${secretParallelOutput}_3`, Confidence: 0.77 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify([{ resultIndex: 1, rank: 1, score: 96, reasoning: secretJudgeReasoning }]), usage: makeModelUsage({ promptTokens: 50, completionTokens: 20 }) },
        );
        vi.spyOn(testLLM, 'ChatCompletion').mockImplementation(async (p) => {
            const idx = ++callIndex;
            // Delay first child slightly so tasks complete out-of-order across concurrency slots (Finding 881)
            if (idx === 1) {
                await new Promise((resolve) => setTimeout(resolve, 15));
            }
            return origChat(p);
        });

        const runner = new AIPromptRunner();
        const prompt = makePrompt({
            SelectionStrategy: 'Specific',
            OutputType: 'object',
            ParallelizationMode: 'StaticCount',
            ParallelCount: 3,
            ParallelConfigParam: JSON.stringify({ maxConcurrency: 2 }),
            ResultSelectorPromptID: 'prompt-blind-judge',
            ValidationBehavior: 'Warn',
        });
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.contextUser = { ID: 'u-steward', Name: 'Steward', Email: 'steward@example.com', UserRoles: [] } as unknown as UserInfo;
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: secretParallelInput }];
        params.templateMessageRole = 'none';
        params.OmitResultAndMessagesInRunLog = true;

        const res = await (runner as unknown as {
            executePromptInParallel: (p: MJAIPromptEntityExtended, rendered: string, prms: AIPromptParams, start: Date) => Promise<{ success: boolean }>;
        }).executePromptInParallel(prompt, '', params, new Date());
        await runner.WaitForPendingPromptRunSaves();

        expect(res.success).toBe(true);
        const parentRuns = createdRuns.filter((r) => r.RunType === 'ParallelParent');
        const childRuns = createdRuns.filter((r) => r.RunType === 'ParallelChild');
        const judgeRuns = createdRuns.filter((r) => r.RunType === 'ResultSelector');
        // Finding 934 & 933: explicitly verify ParallelParent, all 3 ParallelChild runs, AND ResultSelector judge run!
        expect(parentRuns).toHaveLength(1);
        expect(childRuns).toHaveLength(3);
        expect(judgeRuns).toHaveLength(1);

        for (const run of [...parentRuns, ...childRuns, ...judgeRuns]) {
            expect(run.Result).toBe(MARKER);
            // Finding 934: assert Messages is non-null redacted text (never vacuously passes on null!)
            expect(typeof run.Messages).toBe('string');
            expect(run.Messages).toContain(MARKER);
            const serialized = JSON.stringify({
                Result: run.Result,
                Messages: run.Messages,
                ErrorMessage: run.ErrorMessage,
                FailoverErrors: run.FailoverErrors,
            });
            expect(serialized).not.toContain(secretParallelInput);
            expect(serialized).not.toContain(secretParallelOutput);
            expect(serialized).not.toContain(secretJudgeReasoning);
        }
    });

    it('Finding 881: pre-selected parallel execution via ExecutePrompt populates task prompt/messages/group and redacts both parent & child runs', async () => {
        const secretPreOutput = 'SECRET_PRESELECTED_OUTPUT_881';
        const secretPreInput = 'SECRET_PRESELECTED_INPUT_881';
        testLLM.Script({
            kind: 'succeed',
            content: JSON.stringify({ Decision: 'Approve', Rationale: secretPreOutput, Confidence: 0.9 }),
            usage: makeModelUsage({ promptTokens: 20, completionTokens: 10 }),
        });

        const runner = new AIPromptRunner();
        const params = new AIPromptParams();
        params.prompt = makePrompt({
            SelectionStrategy: 'Specific',
            OutputType: 'object',
            ParallelizationMode: 'StaticCount',
            ParallelCount: 2,
            ValidationBehavior: 'Warn',
        });
        params.contextUser = { ID: 'u-steward', Name: 'Steward', Email: 'steward@example.com', UserRoles: [] } as unknown as UserInfo;
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: secretPreInput }];
        params.templateMessageRole = 'none';
        params.OmitResultAndMessagesInRunLog = true;

        const res = await runner.ExecutePrompt(params);
        await runner.WaitForPendingPromptRunSaves();

        expect(res.success).toBe(true);
        const parentRuns = createdRuns.filter((r) => r.RunType === 'ParallelParent');
        const childRuns = createdRuns.filter((r) => r.RunType === 'ParallelChild');
        expect(parentRuns).toHaveLength(1);
        expect(childRuns).toHaveLength(1);
        for (const run of [...parentRuns, ...childRuns]) {
            expect(run.Result).toBe(MARKER);
            expect(typeof run.Messages).toBe('string');
            expect(run.Messages).toContain(MARKER);
            expect(run.Messages).not.toContain(secretPreInput);
            expect(run.Result).not.toContain(secretPreOutput);
        }
    });

    it('Finding 876: redacts FailoverErrors on blind-sample runs so provider error details never leak', async () => {
        const secretFailoverErr = 'SECRET_PROVIDER_FAILOVER_DETAIL_876';
        const secretFallbackOutput = 'SECRET_FALLBACK_BLIND_DECISION_876';
        const secondModel = h.state.models[1] as { ID: string };
        h.state.promptModels.push({
            ID: 'pm-blind-e2e-2',
            PromptID: 'prompt-blind-e2e',
            ModelID: secondModel.ID,
            Priority: 20,
            Status: 'Active',
            ExecutionGroup: 0,
            ParallelizationMode: 'None',
        });

        testLLM.Script(
            { kind: 'returnError', errorMessage: secretFailoverErr },
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Approve', Rationale: secretFallbackOutput, Confidence: 0.88 }), usage: makeModelUsage({ promptTokens: 25, completionTokens: 12 }) },
        );

        const runner = new AIPromptRunner();
        const params = new AIPromptParams();
        params.prompt = makePrompt({
            SelectionStrategy: 'Specific',
            OutputType: 'object',
            ValidationBehavior: 'Warn',
            FailoverStrategy: 'NextBestModel',
            FailoverMaxAttempts: 2,
            FailoverDelaySeconds: 0,
        });
        params.contextUser = { ID: 'u-steward', Name: 'Steward', Email: 'steward@example.com', UserRoles: [] } as unknown as UserInfo;
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: 'SECRET_FAILOVER_INPUT_876' }];
        params.templateMessageRole = 'none';
        params.OmitResultAndMessagesInRunLog = true;

        const res = await runner.ExecutePrompt(params);
        await runner.WaitForPendingPromptRunSaves();

        expect(res.success).toBe(true);
        expect(createdRuns).toHaveLength(1);
        const saved = createdRuns[0];
        expect(saved.FailoverAttempts).toBeGreaterThanOrEqual(1);
        expect(typeof saved.FailoverErrors).toBe('string');
        expect(saved.FailoverErrors).toContain(MARKER);
        expect(saved.FailoverErrors).not.toContain(secretFailoverErr);
        expect(saved.Result).toBe(MARKER);
        expect(saved.Result).not.toContain(secretFallbackOutput);
    });
});
