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
import { BasePIIEgressService } from '../PIIEgressInterceptor.js';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { AIPromptParams, ChildPromptParam, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJGlobal } from '@memberjunction/global';
import { Metadata, type IMetadataProvider, UserInfo } from '@memberjunction/core';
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
    public readonly Snapshots: string[] = [];
    async Save(): Promise<boolean> {
        this.Snapshots.push(JSON.stringify({ ...this, Snapshots: undefined }));
        this.saveCount++;
        return true;
    }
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

    it('returns parsed PII to the caller while every queued audit write stays protected', async () => {
        const email = 'steward@example.org';
        const token = '[[PII:EMAIL_ADDRESS_1]]';
        testLLM.Script({ kind: 'succeed', content: JSON.stringify({ email: token }), usage: makeModelUsage() });
        const runner = new AIPromptRunner();
        const params = new AIPromptParams();
        params.prompt = makePrompt({ OutputExample: '{"email":"value"}' });
        params.piiPolicy = 'Pseudonymize';
        params.contextUser = new UserInfo(undefined, { ID: 'owner' });
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: email }];
        params.templateMessageRole = 'none';
        const result = await runner.ExecutePrompt<{ email: string }>(params);
        await runner.WaitForPendingPromptRunSaves();
        expect(result.success).toBe(true);
        expect(result.rawResult).toContain(email);
        expect(result.result).toEqual({ email });
        expect(createdRuns[0].Messages).toContain(token);
        expect(createdRuns[0].Result).toContain(token);
        expect(createdRuns[0].Snapshots.length).toBeGreaterThanOrEqual(2);
        expect(createdRuns[0].Snapshots.join('')).not.toContain(email);
    });

    it.each(['None', 'StaticCount'])('protects every queued write and outbound call with a Loop child prompt mode (%s)', async parallelization => {
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('pseudonymize');
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({
            ResolveRedactionMode: async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: true, Config: {} })
        });
        const email = 'contact@example.org';
        const token = '[[PII:EMAIL_ADDRESS_1]]';
        testLLM.Script({ kind: 'succeed', content: JSON.stringify({ email: token }), usage: makeModelUsage() });
        const params = new AIPromptParams();
        params.prompt = makePrompt({
            OutputExample: '{"email":"value"}', RedactionModeID: null, ParallelizationMode: parallelization,
            ParallelCount: 2, // Enable parallel routing even when selection yields a single preselected task.
        });
        const child = new AIPromptParams();
        child.prompt = makePrompt({ ID: 'specific', RedactionModeID: 'mode' });
        params.childPrompts = [new ChildPromptParam(child, 'agentSpecificPrompt')];
        params.systemPromptOverride = 'Contact ' + email;
        params.contextUser = new UserInfo(undefined, { ID: 'owner' });
        params.provider = fakeProvider;
        params.conversationMessages = [{ role: 'user', content: email }];
        const runner = new AIPromptRunner();
        const result = await runner.ExecutePrompt<{ email: string }>(params);
        await runner.WaitForPendingPromptRunSaves();
        expect(result.success).toBe(true);
        expect(result.result).toEqual({ email });
        expect(testLLM.Calls.length).toBeGreaterThan(0);
        for (const call of testLLM.Calls) {
            expect(JSON.stringify(call.messages)).toContain(token);
            expect(JSON.stringify(call.messages)).not.toContain(email);
        }
        if (parallelization === 'StaticCount') expect(createdRuns.some(run => run.RunType === 'ParallelChild')).toBe(true);
        for (const run of createdRuns) {
            expect(run.Snapshots.join('')).not.toContain(email);
            expect(run.Messages).toContain(token);
            expect(run.Result).toContain(token);
        }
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

    it('Findings 802, 875, 933, 934, 947 & 963: redacts ParallelParent, succeeded AND failed ParallelChild runs, and ResultSelector judge run across ALL log columns', async () => {
        const secretParallelOutput = 'SECRET_PARALLEL_BLIND_DECISION_5555';
        const secretParallelInput = 'SECRET_PARALLEL_INPUT_5555';
        const secretJudgeReasoning = 'SECRET_JUDGE_REASONING_5555';
        const secretChildFail = 'SECRET_CHILD_FAILURE_DETAIL_947';
        const judgePrompt = makePrompt({
            ID: 'prompt-blind-judge',
            Name: 'Blind Result Selector Judge',
            ParallelizationMode: 'None',
            OutputType: 'object',
            OutputExample: null,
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

        // 3 parallel children (default maxRetries=1: child 1 attempt 1 throws a secret error, then retry + children 2 & 3 succeed) followed by 1 judge ranking completion
        let callIndex = 0;
        const origChat = testLLM.ChatCompletion.bind(testLLM);
        testLLM.Script(
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Approve', Rationale: `${secretParallelOutput}_2`, Confidence: 0.91 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Reject', Rationale: `${secretParallelOutput}_3`, Confidence: 0.77 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify({ Decision: 'Approve', Rationale: `${secretParallelOutput}_1_retry`, Confidence: 0.88 }), usage: makeModelUsage({ promptTokens: 30, completionTokens: 15 }) },
            { kind: 'succeed', content: JSON.stringify({ rankings: [{ candidateId: 'task-0', rank: 1, score: 96, rationale: secretJudgeReasoning }] }), usage: makeModelUsage({ promptTokens: 50, completionTokens: 20 }) },
        );
        vi.spyOn(testLLM, 'ChatCompletion').mockImplementation(async (p) => {
            const idx = ++callIndex;
            if (idx === 1) {
                throw new Error(secretChildFail);
            }
            return origChat(p);
        });

        const runner = new AIPromptRunner();
        const prompt = makePrompt({
            SelectionStrategy: 'Specific',
            OutputType: 'object',
            ParallelizationMode: 'StaticCount',
            ParallelCount: 3,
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
        // Finding 963: assert exact total run count (1 parent + 4 child attempts [1 failed + 3 succeeded] + 1 judge = 6)
        expect(createdRuns).toHaveLength(6);
        const parentRuns = createdRuns.filter((r) => r.RunType === 'ParallelParent');
        const childRuns = createdRuns.filter((r) => r.RunType === 'ParallelChild');
        const judgeRuns = createdRuns.filter((r) => r.RunType === 'ResultSelector');
        expect(parentRuns).toHaveLength(1);
        expect(childRuns).toHaveLength(4);
        expect(judgeRuns).toHaveLength(1);
        expect(judgeRuns[0].Success).toBe(true);

        // Finding 947: failed parallel child run MUST redact BOTH ErrorMessage and Result!
        const failedChildren = childRuns.filter((r) => r.Status === 'Failed');
        expect(failedChildren).toHaveLength(1);
        expect(failedChildren[0].ErrorMessage).toBe(MARKER);
        expect(failedChildren[0].Result).toBe(MARKER);

        // Findings 933, 934 & 963: assert ALL runs redact Result, non-null Messages, and every error/validation column!
        for (const run of createdRuns) {
            expect(run.Result).toBe(MARKER);
            expect(typeof run.Messages).toBe('string');
            expect(run.Messages).toContain(MARKER);
            const serialized = JSON.stringify({
                Result: run.Result,
                Messages: run.Messages,
                ErrorMessage: run.ErrorMessage,
                ErrorDetails: run.ErrorDetails,
                FinalValidationError: run.FinalValidationError,
                CommonValidationError: run.CommonValidationError,
                ValidationAttempts: run.ValidationAttempts,
                ValidationSummary: run.ValidationSummary,
                ModelSpecificResponseDetails: run.ModelSpecificResponseDetails,
                FailoverErrors: run.FailoverErrors,
            });
            expect(serialized).not.toContain(secretParallelInput);
            expect(serialized).not.toContain(secretParallelOutput);
            expect(serialized).not.toContain(secretJudgeReasoning);
            expect(serialized).not.toContain(secretChildFail);
        }
    });

    it('Findings 881 & 962: ParallelExecutionCoordinator enforces maxConcurrentExecutions=2 across 3 out-of-order tasks and removes the exact finished slot', async () => {
        const coordinator = new ParallelExecutionCoordinator();
        const prompt = makePrompt({ OutputType: 'string', ValidationBehavior: 'Warn' });
        const model = h.state.models[0] as unknown as Parameters<typeof coordinator.executeTasksInParallel>[1][0]['model'];
        const contextUser = { ID: 'u-steward', Name: 'Steward', Email: 'steward@example.com', UserRoles: [] } as unknown as UserInfo;
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.contextUser = contextUser;
        params.provider = fakeProvider;
        params.templateMessageRole = 'none';
        params.OmitResultAndMessagesInRunLog = true;

        let inFlight = 0;
        let maxObservedConcurrency = 0;
        const origChat = testLLM.ChatCompletion.bind(testLLM);
        testLLM.Script(
            { kind: 'succeed', content: 'res-1', usage: makeModelUsage({ promptTokens: 5, completionTokens: 5 }) },
            { kind: 'succeed', content: 'res-2', usage: makeModelUsage({ promptTokens: 5, completionTokens: 5 }) },
            { kind: 'succeed', content: 'res-3', usage: makeModelUsage({ promptTokens: 5, completionTokens: 5 }) },
        );
        const delaysByMarker: Record<string, number> = { t1: 45, t2: 5, t3: 5 };
        vi.spyOn(testLLM, 'ChatCompletion').mockImplementation(async (chatParams) => {
            inFlight++;
            if (inFlight > maxObservedConcurrency) maxObservedConcurrency = inFlight;
            try {
                const msgText = String(chatParams.messages?.[0]?.content ?? '');
                const delay = Object.entries(delaysByMarker).find(([k]) => msgText.includes(k))?.[1] ?? 5;
                await new Promise((resolve) => setTimeout(resolve, delay));
                return await origChat(chatParams);
            } finally {
                inFlight--;
            }
        });

        const makeTask = (taskId: string) => ({
            taskId,
            prompt,
            model,
            executionGroup: 0,
            priority: 1,
            vendorDriverClass: 'OpenAILLM',
            vendorApiName: 'gpt-4o',
            renderedPrompt: '',
            conversationMessages: [{ role: 'user' as const, content: `prompt-${taskId}` }],
            templateMessageRole: 'none' as const,
            contextUser,
        });

        const execResult = await coordinator.executeTasksInParallel(
            params,
            [makeTask('t1'), makeTask('t2'), makeTask('t3')],
            {
                maxConcurrentExecutions: 2,
                failFast: false,
                taskTimeoutMS: 5000,
                maxRetries: 0,
                retryDelayMS: 0,
            },
        );

        expect(maxObservedConcurrency).toBe(2);
        expect(execResult.success).toBe(true);
        expect(execResult.taskResults).toHaveLength(3);
        expect(execResult.taskResults.every((r) => r.success)).toBe(true);
        expect(execResult.taskResults.map((r) => r.task.taskId).sort()).toEqual(['t1', 't2', 't3']);
    });

    it('Findings 881 & 968: pre-selected parallel execution via ExecutePrompt populates prompt, executionGroup, priority, renderedPrompt & conversationMessages and redacts parent & child runs', async () => {
        const secretPreOutput = 'SECRET_PRESELECTED_OUTPUT_881';
        const secretPreInput = 'SECRET_PRESELECTED_INPUT_881';
        testLLM.Script({
            kind: 'succeed',
            content: JSON.stringify({ Decision: 'Approve', Rationale: secretPreOutput, Confidence: 0.9 }),
            usage: makeModelUsage({ promptTokens: 20, completionTokens: 10 }),
        });

        const coordSpy = vi.spyOn(ParallelExecutionCoordinator.prototype, 'executeTasksInParallel');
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
        // Finding 968: assert every pre-selected ExecutionTask field passed into ParallelExecutionCoordinator!
        expect(coordSpy).toHaveBeenCalledTimes(1);
        const passedTasks = coordSpy.mock.calls[0][1];
        expect(passedTasks).toHaveLength(1);
        expect(passedTasks[0].taskId).toBe('pre-selected');
        expect(passedTasks[0].prompt).toBe(params.prompt);
        expect(passedTasks[0].executionGroup).toBe(0);
        expect(passedTasks[0].priority).toBe(1);
        expect(passedTasks[0].renderedPrompt).toBe('');
        expect(passedTasks[0].conversationMessages).toEqual([{ role: 'user', content: secretPreInput }]);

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
