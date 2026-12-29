import { describe, it, expect, vi, beforeEach } from 'vitest';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MJTestEntity, MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';
import { ComputerUseTrace, ComputerUseResult, ReplayInfo, HeadlessBrowserEngine, hashGoal, StepRecord, InteractiveElement } from '@memberjunction/computer-use';
import { ComputerUseTestDriver } from '../test-driver/ComputerUseTestDriver.js';
import { MJComputerUseEngine, SumPromptRunCosts } from '../engine/MJComputerUseEngine.js';
import type { DriverExecutionContext } from '@memberjunction/testing-engine';
import { MJRunComputerUseParams } from '../types/mj-params.js';
import { ComputerUseTestConfig, ComputerUseTestInput } from '../test-driver/types.js';
import { LoadScript } from '../test-driver/script-store.js';

/**
 * `dispatchRun` and `maybeRecordScript` are where the replay tier's promises are
 * actually kept: which tier runs, whether the model is consulted after a
 * divergence, and what — if anything — is written back to the test row. They had
 * no coverage, which is how a heal reached the promoted script unnoticed.
 *
 * Both are driven directly here with a stub engine, so nothing needs a browser,
 * a model, or a database.
 */

/** Records which legs ran, and what each returned. */
class StubEngine {
    public replayCalls = 0;
    public runCalls = 0;
    constructor(
        private readonly replayResult: ComputerUseResult,
        private readonly runResult: ComputerUseResult
    ) {}
    async Replay(_trace: ComputerUseTrace, _params: MJRunComputerUseParams): Promise<ComputerUseResult> {
        this.replayCalls++;
        return this.replayResult;
    }
    async Run(_params: MJRunComputerUseParams): Promise<ComputerUseResult> {
        this.runCalls++;
        return this.runResult;
    }
}

/** Exposes the two seams and silences the test-run log. */
class TestableDriver extends ComputerUseTestDriver {
    protected override logToTestRun(): void { /* no console/DB in unit tests */ }
    public dispatch(...args: Parameters<ComputerUseTestDriver['dispatchRun']>) {
        return this.dispatchRun(...args);
    }
    public record(...args: Parameters<ComputerUseTestDriver['maybeRecordScript']>) {
        return this.maybeRecordScript(...args);
    }
    public persistAuth(...args: Parameters<ComputerUseTestDriver['maybePersistAuthState']>) {
        return this.maybePersistAuthState(...args);
    }
}

function result(status: string, opts: { diverged?: number; done?: boolean } = {}): ComputerUseResult {
    const r = new ComputerUseResult();
    r.Status = status as ComputerUseResult['Status'];
    r.Steps = [];
    r.FinalJudgeVerdict = { Done: opts.done ?? (status === 'Completed') } as ComputerUseResult['FinalJudgeVerdict'];
    if (opts.diverged !== undefined) {
        const info = new ReplayInfo();
        info.Diverged = opts.diverged;
        r.Replay = info;
    }
    return r;
}

/** The goal every fixture uses; the script's hash must match it or the tier falls to llm. */
const GOAL = 'log in';

function scriptJson(selector = '#old'): MJTestEntity_ITestConfiguration {
    return {
        ReplayScript: {
            TestId: 'test-1',
            GoalHash: hashGoal(GOAL),
            AppBuildHash: '',
            Steps: [{
                Instruction: 'click Save',
                UrlBefore: 'http://app/',
                Action: { Method: 'click', Target: { Role: 'button', Name: 'Save', Selector: selector } },
                Precondition: { WaitForTarget: true },
            }],
        },
    } as unknown as MJTestEntity_ITestConfiguration;
}

function fakeTest(config: MJTestEntity_ITestConfiguration | null): MJTestEntity {
    const entity = {
        ID: 'test-1',
        Name: 'T001 - Login Smoke',
        Configuration: config ? JSON.stringify(config) : null,
        _cached: undefined as MJTestEntity_ITestConfiguration | null | undefined,
        _lastRaw: undefined as string | null | undefined,
        get ConfigurationObject(): MJTestEntity_ITestConfiguration | null {
            if (this.Configuration !== this._lastRaw) {
                this._cached = this.Configuration ? JSON.parse(this.Configuration) : null;
                this._lastRaw = this.Configuration;
            }
            return this._cached!;
        },
        set ConfigurationObject(value: MJTestEntity_ITestConfiguration | null) {
            const raw = value ? JSON.stringify(value) : null;
            this.Configuration = raw;
            this._cached = value;
            this._lastRaw = raw;
        },
        Save: vi.fn(async () => true),
    };
    return entity as unknown as MJTestEntity;
}

/** Only the two members these seams touch; the rest of the context is unused here. */
const ctx = (test: MJTestEntity): DriverExecutionContext =>
    ({ test, testRun: { ID: 'run-1' } }) as unknown as DriverExecutionContext;
const params = (): MJRunComputerUseParams => {
    const p = new MJRunComputerUseParams();
    p.Goal = GOAL;
    return p;
};

let driver: TestableDriver;
beforeEach(() => { driver = new TestableDriver(); });

describe('buildRunParams prompt overrides', () => {
    it('overrides configured effort without losing temperature or mutating the test', () => {
        const config = {
            generation: { temperature: 0, effortLevel: 20 },
            judgeGeneration: { temperature: 0.2, effortLevel: 'low' },
        };
        try {
            vi.stubEnv('CU_CONTROLLER_MODEL', 'Flash');
            vi.stubEnv('CU_JUDGE_MODEL', 'Pro');
            vi.stubEnv('CU_HEAL_MODEL', 'Lite');
            vi.stubEnv('CU_MODEL_VENDOR', 'Google');
            vi.stubEnv('CU_CONTROLLER_EFFORT_LEVEL', 'minimal');
            vi.stubEnv('CU_JUDGE_EFFORT_LEVEL', '');
            const run = driver['buildRunParams'](config, { goal: GOAL }, ctx(fakeTest(null)));
            expect(run.ControllerGeneration).toEqual({ temperature: 0, effortLevel: 'minimal' });
            expect(config.generation.effortLevel).toBe(20);
            expect(run.JudgeGeneration).toEqual(config.judgeGeneration);
            expect(run.ControllerPromptModelOverride).toEqual({ Model: 'Flash', Vendor: 'Google' });
            expect(run.JudgePromptModelOverride).toEqual({ Model: 'Pro', Vendor: 'Google' });
            expect(run.HealPromptModelOverride).toEqual({ Model: 'Lite', Vendor: 'Google' });
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('dispatchRun tier selection', () => {
    it('runs the agent and never replays when the test has no script', async () => {
        const engine = new StubEngine(result('Completed'), result('Completed'));
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(null)));

        expect(engine.replayCalls).toBe(0);
        expect(engine.runCalls).toBe(1);
        expect(out.tier).toBe('llm');
        expect(out.fellBackToLlm).toBe(false);
    });

    it('replays a stored script and does NOT call the model when replay completes', async () => {
        const engine = new StubEngine(result('Completed'), result('Completed'));
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(scriptJson())));

        expect(engine.replayCalls).toBe(1);
        expect(engine.runCalls).toBe(0);
        expect(out.tier).toBe('replay-with-heal');
        expect(out.fellBackToLlm).toBe(false);
    });

    it('falls back to the model when replay diverges, reporting the tier that produced the result', async () => {
        const engine = new StubEngine(result('Failed', { diverged: 2 }), result('Completed'));
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(scriptJson())));

        expect(engine.replayCalls).toBe(1);
        expect(engine.runCalls).toBe(1);
        expect(out.tier).toBe('llm');
        expect(out.fellBackToLlm).toBe(true);
        // The drift signal has to survive a green fallback, or a silently-stale
        // script looks identical to one that never needed healing.
        expect(out.replayInfo?.Diverged).toBe(2);
    });

    it('AllowLLMFallback:false reports the divergence and never calls the model', async () => {
        const config = { ...scriptJson(), AllowLLMFallback: false } as MJTestEntity_ITestConfiguration;
        const engine = new StubEngine(result('Failed', { diverged: 1 }), result('Completed'));
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(config)));

        expect(engine.runCalls).toBe(0);
        expect(out.result.Status).toBe('Failed');
        expect(out.fellBackToLlm).toBe(false);
    });

    it('CU_REPLAY_ALLOW_LLM_FALLBACK=false stops the fallback for a test that allows it', async () => {
        process.env.CU_REPLAY_ALLOW_LLM_FALLBACK = 'false';
        try {
            const engine = new StubEngine(result('Failed', { diverged: 1 }), result('Completed'));
            const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(scriptJson())));

            expect(engine.runCalls).toBe(0);
            expect(out.result.Status).toBe('Failed');
            expect(out.fellBackToLlm).toBe(false);
        } finally {
            delete process.env.CU_REPLAY_ALLOW_LLM_FALLBACK;
        }
    });

    it('CU_REPLAY_ALLOW_LLM_FALLBACK=false fails a test whose goal changed after its script was recorded, without the model', async () => {
        process.env.CU_REPLAY_ALLOW_LLM_FALLBACK = 'false';
        try {
            const engine = new StubEngine(result('Completed'), result('Completed'));
            const changed = params();
            changed.Goal = 'log in, then open Settings';
            const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, changed, {}, ctx(fakeTest(scriptJson())));

            expect(engine.runCalls).toBe(0);
            expect(engine.replayCalls).toBe(0);
            expect(out.result.Status).toBe('Failed');
            expect(out.result.FinalJudgeVerdict?.Reason).toContain('goal text changed');
            expect(out.fellBackToLlm).toBe(false);
        } finally {
            delete process.env.CU_REPLAY_ALLOW_LLM_FALLBACK;
        }
    });

    it('AllowLLMFallback:false fails a test whose goal changed after its script was recorded, without the model', async () => {
        const config = { ...scriptJson(), AllowLLMFallback: false } as MJTestEntity_ITestConfiguration;
        const engine = new StubEngine(result('Completed'), result('Completed'));
        const changed = params();
        changed.Goal = 'log in, then open Settings';
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, changed, {}, ctx(fakeTest(config)));

        expect(engine.runCalls).toBe(0);
        expect(out.result.Status).toBe('Failed');
    });

    it('leaves the stored script untouched when replay mutates the trace it was given', async () => {
        const test = fakeTest(scriptJson('#old'));
        class MutatingEngine extends StubEngine {
            override async Replay(trace: ComputerUseTrace): Promise<ComputerUseResult> {
                // What a heal does: rewrite the selector in place.
                trace.Steps[0].Action.Target!.Selector = '#healed';
                return super.Replay(trace, params());
            }
        }
        const engine = new MutatingEngine(result('Completed'), result('Completed'));
        await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(test));

        expect(LoadScript(test)!.Steps[0].Action.Target!.Selector).toBe('#old');
    });

    it('honours forceTier llm even when a script exists', async () => {
        const engine = new StubEngine(result('Completed'), result('Completed'));
        const config: ComputerUseTestConfig = { forceTier: 'llm' };
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), config, ctx(fakeTest(scriptJson())));

        expect(engine.replayCalls).toBe(0);
        expect(out.tier).toBe('llm');
    });

    it('CU_FORCE_TIER=llm runs the model from the start for a test that has a script', async () => {
        process.env.CU_FORCE_TIER = 'llm';
        try {
            const engine = new StubEngine(result('Completed'), result('Completed'));
            const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(scriptJson())));

            expect(engine.replayCalls).toBe(0);
            expect(engine.runCalls).toBe(1);
            expect(out.tier).toBe('llm');
            expect(out.fellBackToLlm).toBe(false);
        } finally {
            delete process.env.CU_FORCE_TIER;
        }
    });

    it('does not fall back to the model or call onLlmRestart when Replay is Cancelled', async () => {
        const engine = new StubEngine(result('Cancelled'), result('Completed'));
        const onLlmRestart = vi.fn();
        const out = await driver.dispatch(
            engine as unknown as MJComputerUseEngine,
            params(),
            {},
            ctx(fakeTest(scriptJson())),
            onLlmRestart
        );

        expect(engine.replayCalls).toBe(1);
        expect(engine.runCalls).toBe(0);
        expect(onLlmRestart).not.toHaveBeenCalled();
        expect(out.result.Status).toBe('Cancelled');
        expect(out.fellBackToLlm).toBe(false);
    });

    it('does not fall back to the model when failsafe timeout has already fired during Replay', async () => {
        const engine = new StubEngine(result('Failed', { diverged: 1 }), result('Completed'));
        const onLlmRestart = vi.fn();
        const out = await driver.dispatch(
            engine as unknown as MJComputerUseEngine,
            params(),
            {},
            ctx(fakeTest(scriptJson())),
            onLlmRestart,
            undefined,
            () => true
        );

        expect(engine.replayCalls).toBe(1);
        expect(engine.runCalls).toBe(0);
        expect(onLlmRestart).not.toHaveBeenCalled();
        expect(out.fellBackToLlm).toBe(false);
    });
});

describe('buildActualOutput DOM assertions', () => {
    it('exposes the final DOM and falls back only when no post-action observation exists', () => {
        const run = result('Completed');
        const step = new StepRecord();
        step.InteractiveElements = [Object.assign(new InteractiveElement(), { Role: 'button', Name: 'Close', Selector: '#close' })];
        run.Steps = [step];
        const observed = () => driver['buildActualOutput'](run).interactiveElements;
        expect(observed()).toEqual([{ role: 'button', name: 'Close', selector: '#close' }]);

        step.PostActionInteractiveElements = [Object.assign(new InteractiveElement(), { Role: 'heading', Name: 'Home', Selector: '#home' })];
        expect(observed()).toEqual([{ role: 'heading', name: 'Home', selector: '#home' }]);
        step.PostActionInteractiveElements = [];
        expect(observed()).toBeUndefined();
    });
});

describe('maybeRecordScript gating', () => {
    /** A run shaped so isRecordableRun accepts it. */
    function recordable(): ComputerUseResult {
        const r = result('Completed', { done: true });
        r.Steps = [{
            StepNumber: 1,
            UrlBefore: 'http://app/',
            UrlAfter: 'http://app/data',
            ControllerReasoning: 'click Data',
            InteractiveElements: [{ Index: 0, Role: 'link', Name: 'Data', Selector: '#d' }],
            ActionResults: [{ Success: true, Action: { Type: 'ClickElement', Index: 0 } }],
            ToolCalls: [],
        }] as never;
        return r;
    }

    const recordArgs = (test: MJTestEntity, over: Record<string, unknown> = {}) => ({
        result: recordable(),
        status: 'Passed',
        gating: [],
        tier: 'llm' as const,
        fellBackToLlm: false,
        runParams: params(),
        input: { goal: 'log in' } as ComputerUseTestInput,
        variableValues: {},
        context: ctx(test),
        config: {} as ComputerUseTestConfig,
        ...over,
    }) as unknown as Parameters<TestableDriver['record']>[0];

    it('records a green LLM run into the promoted slot when there is no script yet', async () => {
        const test = fakeTest(null);
        await driver.record(recordArgs(test));
        expect(test.ConfigurationObject?.ReplayScript).toBeDefined();
        expect(test.ConfigurationObject?.PendingReplayScript).toBeUndefined();
    });

    it('does NOT record a completed replay — that would launder healed selectors in', async () => {
        const test = fakeTest(scriptJson());
        await driver.record(recordArgs(test, { tier: 'replay-with-heal', fellBackToLlm: false }));
        expect(test.ConfigurationObject?.PendingReplayScript).toBeUndefined();
        expect(test.ConfigurationObject?.ReplayScript?.Steps[0].Action.Target?.Selector).toBe('#old');
    });

    it('does not record a green fallback, because the model started from what the failed replay left', async () => {
        const test = fakeTest(scriptJson());
        await driver.record(recordArgs(test, { tier: 'llm', fellBackToLlm: true }));
        expect(test.ConfigurationObject?.PendingReplayScript).toBeUndefined();
        expect(test.ConfigurationObject?.ReplayScript?.Steps[0].Action.Target?.Selector).toBe('#old');
    });

    it('does not record a failing run', async () => {
        const test = fakeTest(null);
        await driver.record(recordArgs(test, { status: 'Failed' }));
        expect(test.ConfigurationObject?.ReplayScript).toBeUndefined();
    });

    it('does not record when a gating oracle failed', async () => {
        const test = fakeTest(null);
        await driver.record(recordArgs(test, { gating: [{ passed: false }] }));
        expect(test.ConfigurationObject?.ReplayScript).toBeUndefined();
    });

    it('stores identity-provider URLs as path fragments when the run starts on the IdP page', async () => {
        const run = recordable();
        run.Steps = [{
            StepNumber: 1,
            UrlBefore: 'https://dev-tenant.us.auth0.com/u/login?state=abc',
            UrlAfter: 'http://app/data',
            ControllerReasoning: 'log in',
            InteractiveElements: [{ Index: 0, Role: 'button', Name: 'Continue', Selector: '#c' }],
            ActionResults: [{ Success: true, Action: { Type: 'ClickElement', Index: 0 } }],
            ToolCalls: [],
        }] as never;
        const runParams = params();
        runParams.StartUrl = 'http://app/';
        const test = fakeTest(null);

        await driver.record(recordArgs(test, { result: run, runParams }));

        const script = test.ConfigurationObject?.ReplayScript;
        expect(script?.Steps[0].UrlBefore).toBe('/u/login');
        expect(JSON.stringify(script)).not.toContain('auth0.com');
    });

    it('does not record when the test opts out with recordReplayScript:false', async () => {
        const test = fakeTest(null);
        await driver.record(recordArgs(test, { config: { recordReplayScript: false } }));
        expect(test.ConfigurationObject?.ReplayScript).toBeUndefined();
    });
});

describe('cost aggregation across prompt runs and replay fallback', () => {
    it('SumPromptRunCosts picks first positive finite cost across TotalCost, Cost, and FallbackCost', () => {
        expect(SumPromptRunCosts([
            { PromptRun: { TotalCost: 0.0125, Cost: 0.01 } },
            { PromptRun: { TotalCost: 0, Cost: 0.004 } },
            { PromptRun: { TotalCost: null, Cost: 0 }, FallbackCost: 0.0035 },
            { PromptRun: { TotalCost: Number.NaN, Cost: -1 }, FallbackCost: 0 },
        ])).toBeCloseTo(0.02, 8);
    });

    it('dispatchRun sums TotalCost across a diverged replay leg and the LLM fallback leg', async () => {
        const replayRes = result('Failed', { diverged: 1 });
        replayRes.TotalCost = 0.00231;
        const llmRes = result('Completed', { done: true });
        llmRes.TotalCost = 0.03651;

        const engine = new StubEngine(replayRes, llmRes);
        const out = await driver.dispatch(engine as unknown as MJComputerUseEngine, params(), {}, ctx(fakeTest(scriptJson())));

        expect(out.fellBackToLlm).toBe(true);
        expect(out.result.TotalCost).toBeCloseTo(0.03882, 8);
    });

    it('dispatchRun matches trace GoalHash against canonicalGoal even when baseUrl rewrote params.Goal', async () => {
        const replayRes = result('Completed', { done: true });
        const llmRes = result('Completed', { done: true });
        const engine = new StubEngine(replayRes, llmRes);
        const rewrittenParams = params();
        rewrittenParams.Goal = `${GOAL} (http://localhost:4201/app/data)`;

        const out = await driver.dispatch(
            engine as unknown as MJComputerUseEngine,
            rewrittenParams,
            {},
            ctx(fakeTest(scriptJson())),
            undefined,
            GOAL
        );

        expect(out.tier).toBe('replay-with-heal');
        expect(out.fellBackToLlm).toBe(false);
        expect(engine.replayCalls).toBe(1);
        expect(engine.runCalls).toBe(0);
    });
});

describe('maybePersistAuthState gating', () => {
    const authInput: ComputerUseTestInput = {
        goal: 'log in and open dashboard',
        auth: { bindings: [{ domains: ['localhost'], method: { Type: 'Basic' } }] },
    };
    const unauthInput: ComputerUseTestInput = { goal: 'open public page' };

    it('refuses to persist when the test failed, timed out, or did not complete', async () => {
        const saveSpy = vi.spyOn(HeadlessBrowserEngine.Instance, 'SaveWorkerStorageStateToFile').mockResolvedValue(true);
        try {
            const authPath = join(tmpdir(), `mj-auth-gate-fail-${Date.now()}.json`);
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: authInput,
                result: result('Failed'),
                status: 'Failed',
                context: ctx(fakeTest(null)),
                env: {},
            })).toBe(false);
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: authInput,
                result: result('TimeBudgetExceeded'),
                status: 'Passed',
                context: ctx(fakeTest(null)),
                env: {},
            })).toBe(false);
            expect(saveSpy).not.toHaveBeenCalled();
        } finally {
            saveSpy.mockRestore();
        }
    });

    it('refuses to persist for unauthenticated tests without auth bindings', async () => {
        const saveSpy = vi.spyOn(HeadlessBrowserEngine.Instance, 'SaveWorkerStorageStateToFile').mockResolvedValue(true);
        try {
            const authPath = join(tmpdir(), `mj-auth-gate-unauth-${Date.now()}.json`);
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: unauthInput,
                result: result('Completed'),
                status: 'Passed',
                context: ctx(fakeTest(null)),
                env: {},
            })).toBe(false);
            expect(saveSpy).not.toHaveBeenCalled();
        } finally {
            saveSpy.mockRestore();
        }
    });

    it('refuses to overwrite an existing unparseable authStateFile unless MJ_TEST_REFRESH_AUTH_STATE is set', async () => {
        const authPath = join(tmpdir(), `mj-auth-gate-existing-${Date.now()}.json`);
        writeFileSync(authPath, '{not valid json', 'utf8');
        const saveSpy = vi.spyOn(HeadlessBrowserEngine.Instance, 'SaveWorkerStorageStateToFile').mockResolvedValue(true);
        try {
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: authInput,
                result: result('Completed'),
                status: 'Passed',
                context: ctx(fakeTest(null)),
                env: {},
            })).toBe(false);
            expect(saveSpy).not.toHaveBeenCalled();

            // Explicit opt-in refresh IS allowed to overwrite a stale/corrupt file.
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: authInput,
                result: result('Completed'),
                status: 'Passed',
                context: ctx(fakeTest(null)),
                env: { MJ_TEST_REFRESH_AUTH_STATE: '1' },
            })).toBe(true);
            expect(saveSpy).toHaveBeenCalledWith('worker-sequential', authPath);
        } finally {
            saveSpy.mockRestore();
            try { rmSync(authPath); } catch { /* ignore */ }
        }
    });

    it('persists authStateFile after a passing authenticated run when the file does not exist yet', async () => {
        const authPath = join(tmpdir(), `mj-auth-gate-new-${Date.now()}.json`);
        const saveSpy = vi.spyOn(HeadlessBrowserEngine.Instance, 'SaveWorkerStorageStateToFile').mockResolvedValue(true);
        try {
            expect(await driver.persistAuth({
                config: { authStateFile: authPath },
                variableValues: {},
                input: authInput,
                result: result('Completed'),
                status: 'Passed',
                context: ctx(fakeTest(null)),
                env: {},
            })).toBe(true);
            expect(saveSpy).toHaveBeenCalledWith('worker-sequential', authPath);
        } finally {
            saveSpy.mockRestore();
        }
    });
});
