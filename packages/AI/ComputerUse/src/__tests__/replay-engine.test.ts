import { describe, it, expect, vi } from 'vitest';
import { ComputerUseEngine } from '../engine/ComputerUseEngine.js';
import { BaseBrowserAdapter } from '../browser/BaseBrowserAdapter.js';
import {
    BrowserAction,
    BrowserConfig,
    ActionExecutionResult,
    CookieEntry,
    ElementInfo,
    InteractiveElement,
} from '../types/browser.js';
import { RunComputerUseParams, RunCheckpoint } from '../types/params.js';
import { AppProfile, SettleConfig, LoopConfig } from '../types/app-profile.js';
import { ComputerUseTrace, TraceStep, TraceTarget, StepPostcondition, GoalPostcondition } from '../types/trace.js';
import { JudgePromptRequest, JudgePromptResponse } from '../types/controller.js';

/**
 * Scriptable fake adapter for driving the replay loop without a real browser.
 * - QueryElement resolves from a selector→visibility map (missing = absent).
 * - ExecuteAction records the action; a Navigate updates the URL; a click can be
 *   scripted to change the URL (simulating navigation).
 */
class FakeAdapter extends BaseBrowserAdapter {
    public Url = 'http://localhost:4200/app/home';
    public visible = new Map<string, boolean>();
    public typed: { selector?: string; text: string }[] = [];
    /** selector → URL to move to when a click on it executes. */
    public clickNavigates = new Map<string, string>();
    public failSelectors = new Set<string>();
    /** Elements returned by ExtractInteractiveElements (for goal postconditions). */
    public elements: InteractiveElement[] = [];

    public async Launch(_c: BrowserConfig): Promise<void> {}
    public async Close(): Promise<void> {}
    public async Navigate(url: string): Promise<void> { this.Url = url; }
    public async CaptureScreenshot(): Promise<string> { return 'FAKE_SCREENSHOT'; }
    public async QueryElement(selector: string): Promise<ElementInfo> {
        const info = new ElementInfo();
        info.Exists = this.visible.get(selector) ?? false;
        info.Visible = info.Exists;
        return info;
    }
    public async ExtractInteractiveElements(): Promise<InteractiveElement[]> {
        return this.elements;
    }
    /** Elements returned for a whole-page search; none by default. */
    public allElements: InteractiveElement[] = [];
    public async ExtractAllInteractiveElements(): Promise<InteractiveElement[]> {
        return this.allElements;
    }
    public async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        const r = new ActionExecutionResult(action);
        if (action.Type === 'Click' && action.Selector && this.failSelectors.has(action.Selector)) {
            r.Success = false; r.Error = 'scripted click failure';
            return r;
        }
        r.Success = true;
        if (action.Type === 'Click' && action.Selector && this.clickNavigates.has(action.Selector)) {
            this.Url = this.clickNavigates.get(action.Selector)!;
        }
        if (action.Type === 'Type') {
            this.typed.push({ selector: action.Selector, text: action.Text });
        }
        return r;
    }
    public async SetExtraHeaders(): Promise<void> {}
    public async SetCookies(_c: CookieEntry[]): Promise<void> {}
    public async SetLocalStorage(): Promise<void> {}
    public get CurrentUrl(): string { return this.Url; }
    public get IsOpen(): boolean { return true; }
    public get ViewportWidth(): number { return 1280; }
    public get ViewportHeight(): number { return 720; }
}

/**
 * Adapter whose clicks navigate on a delay, the way a client-side router does:
 * the click resolves, then guards/resolvers run, and only then does the URL
 * change. A single-sample postcondition check reads the pre-navigation URL.
 */
class SlowNavAdapter extends FakeAdapter {
    /** selector → [destination, delay before the URL changes]. */
    private readonly delayed = new Map<string, [string, number]>();

    public clickNavigatesAfter(selector: string, url: string, afterMs: number): void {
        this.delayed.set(selector, [url, afterMs]);
    }

    public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        const plan = action.Type === 'Click' && action.Selector ? this.delayed.get(action.Selector) : undefined;
        const r = await super.ExecuteAction(action);
        if (plan && r.Success) {
            const [url, afterMs] = plan;
            setTimeout(() => { this.Url = url; }, afterMs);
        }
        return r;
    }
}

/** Near-instant settle so replay tests don't wait on the 30s default loop. */
function fastProfile(): AppProfile {
    const p = new AppProfile();
    const s = new SettleConfig();
    s.MaxWaitMs = 200; s.PollMs = 5; s.NetworkIdleCapMs = 5; s.MinWaitMs = 0;
    p.Settle = s;
    return p;
}

function baseParams(): RunComputerUseParams {
    const p = new RunComputerUseParams();
    p.Goal = 'replay test';
    p.AppProfile = fastProfile();
    const bc = new BrowserConfig();
    bc.ActionTimeoutMs = 80;   // keep precondition-timeout divergence fast
    p.BrowserConfig = bc;
    return p;
}

function clickStep(selector: string, opts: { urlBefore?: string; postUrl?: string } = {}): TraceStep {
    const s = new TraceStep();
    s.Instruction = `click ${selector}`;
    s.Action.Method = 'click';
    s.Action.Target = Object.assign(new TraceTarget(), { Selector: selector });
    s.Precondition.WaitForTarget = true;
    if (opts.urlBefore) s.Precondition.UrlPattern = opts.urlBefore;
    if (opts.postUrl) {
        s.Postcondition = Object.assign(new StepPostcondition(), { UrlPattern: opts.postUrl });
    }
    return s;
}

function typeStep(selector: string, text: string): TraceStep {
    const s = new TraceStep();
    s.Instruction = `type into ${selector}`;
    s.Action.Method = 'type';
    s.Action.Text = text;
    s.Action.Target = Object.assign(new TraceTarget(), { Selector: selector });
    s.Precondition.WaitForTarget = true;
    return s;
}

function trace(steps: TraceStep[]): ComputerUseTrace {
    const t = new ComputerUseTrace();
    t.TestId = 'T1';
    t.Steps = steps;
    return t;
}

/**
 * Engine with a scriptable end-state judge verdict so the replay goal-scoring
 * path (Option 1) is deterministic. The end-state judge sets
 * ControllerRequestedJudgement=true, so HybridJudge goes straight to the LLM
 * seam — this override — skipping heuristics.
 */
class JudgeScriptEngine extends ComputerUseEngine {
    public judgeCalls = 0;
    constructor(private readonly done: boolean, private readonly confidence = 0.9) { super(); }
    protected async executeJudgePrompt(_r: JudgePromptRequest): Promise<JudgePromptResponse> {
        this.judgeCalls++;
        const resp = new JudgePromptResponse();
        resp.RawResponse = JSON.stringify({
            done: this.done,
            confidence: this.confidence,
            reason: this.done ? 'goal met' : 'goal not met',
        });
        return resp;
    }
}

describe('ComputerUseEngine.Replay', () => {
    it('replays a happy path to Completed with all steps hit', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.visible.set('#search', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        engine.SetBrowserAdapter(adapter);

        const t = trace([
            clickStep('#nav', { postUrl: '/app/data' }),
            typeStep('#search', 'hello'),
        ]);
        const result = await engine.Replay(t, baseParams());

        expect(result.Status).toBe('Completed');
        expect(result.Success).toBe(true);
        expect(result.Replay?.AllStepsSucceeded).toBe(true);
        expect(result.Replay?.Steps.map(s => s.Outcome)).toEqual(['hit', 'hit']);
        expect(result.Replay?.Diverged).toBe(0);
        expect(result.Steps).toHaveLength(2);
    });

    it('hovers over the recorded element so a button that shows only on hover can be clicked', async () => {
        class HoverRevealAdapter extends FakeAdapter {
            public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
                if (action.Type === 'HoverElement' && action.Selector === '#row') {
                    this.visible.set('#run', true);
                }
                return super.ExecuteAction(action);
            }
        }
        const engine = new ComputerUseEngine();
        const adapter = new HoverRevealAdapter();
        adapter.visible.set('#row', true);
        engine.SetBrowserAdapter(adapter);
        const hover = clickStep('#row');
        hover.Action.Method = 'hover';

        const result = await engine.Replay(trace([hover, clickStep('#run')]), baseParams());

        expect(result.Replay?.Steps.map(s => s.Outcome)).toEqual(['hit', 'hit']);
        expect(result.Status).toBe('Completed');
    });

    it('diverges fail-fast when a precondition target never appears', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        // #missing never becomes visible; #later would, but replay must stop at step 1.
        adapter.visible.set('#later', true);
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#missing'), clickStep('#later')]);
        const result = await engine.Replay(t, baseParams());

        expect(result.Status).toBe('Failed');
        expect(result.Replay?.Diverged).toBe(1);
        expect(result.Replay?.Steps).toHaveLength(1);           // fail-fast: step 2 never ran
        expect(result.Replay?.Steps[0].Outcome).toBe('diverged');
        expect(result.Replay?.Steps[0].Detail).toContain('precondition');
        // A non-passing terminal carries a retry memo.
        expect(result.FailureMemo).toBeTruthy();
        expect(result.FailureMemo).toContain('Failed');
    });

    it('diverges when a postcondition URL does not match', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        // Click does NOT navigate — the /app/data postcondition will fail.
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav', { postUrl: '/app/data' })]);
        const result = await engine.Replay(t, baseParams());

        expect(result.Status).toBe('Failed');
        expect(result.Replay?.Steps[0].Outcome).toBe('diverged');
        expect(result.Replay?.Steps[0].Detail).toContain('postcondition');
    });

    it('waits for a client-side route change to land before judging the postcondition', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new SlowNavAdapter();
        adapter.visible.set('#nav', true);
        // The route resolves after the click returns — as an Angular/React
        // router does. Sampling the URL once, immediately, reads the old one.
        adapter.clickNavigatesAfter('#nav', 'http://localhost:4200/app/data', 40);
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav', { postUrl: '/app/data' })]);
        const result = await engine.Replay(t, baseParams());

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
        expect(result.Replay?.Diverged).toBe(0);
    });

    it('waits for the route change of the previous step to land before judging the entry URL', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new SlowNavAdapter();
        adapter.visible.set('#nav', true);
        adapter.visible.set('#next', true);
        // The first step has no postcondition, so nothing waits for its navigation.
        adapter.clickNavigatesAfter('#nav', 'http://localhost:4200/app/data', 60);
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav'), clickStep('#next', { urlBefore: 'http://localhost:4200/app/data' })]);
        const params = baseParams();
        params.BrowserConfig!.ActionTimeoutMs = 400;
        params.AppProfile!.Settle!.MaxWaitMs = 10;
        const result = await engine.Replay(t, params);

        expect(result.Replay?.Diverged).toBe(0);
        expect(result.Replay?.Steps[1].Outcome).toBe('hit');
    });

    it('starts a step recorded on the site root from the default route the root redirects to', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.Url = 'http://localhost:4200/app/home/Home';
        adapter.visible.set('#card', true);
        engine.SetBrowserAdapter(adapter);

        const result = await engine.Replay(trace([clickStep('#card', { urlBefore: 'http://localhost:4200/' })]), baseParams());

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
    });

    it('replays a step whose recorded URL carried a one-time token, when that param is declared volatile', async () => {
        // The MJ suite's login step recorded Auth0's `?state=<nonce>`, which is
        // regenerated per login transaction. Declaring `state` volatile is what
        // makes the recorded pattern matchable on a later run.
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#login', true);
        adapter.clickNavigates.set('#login', 'https://idp.example.com/u/login?state=FRESH_NONCE');
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        const loop = new LoopConfig();
        loop.VolatileParams = ['state'];
        params.AppProfile!.Loop = loop;

        const t = trace([clickStep('#login', { postUrl: 'https://idp.example.com/u/login?state=RECORDED_NONCE' })]);
        const result = await engine.Replay(t, params);

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
        expect(result.Replay?.Diverged).toBe(0);
    });

    it('substitutes %baseUrl% in step precondition, postcondition, and goal postconditions during replay', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4201/app/data');
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.StartUrl = 'http://localhost:4201/';
        params.VariableValues = { baseUrl: 'http://localhost:4201' };

        const step = clickStep('#nav', { urlBefore: '%baseUrl%/', postUrl: '%baseUrl%/app/data' });
        const goalPost = new GoalPostcondition();
        goalPost.Kind = 'url';
        goalPost.UrlPattern = '%baseUrl%/app/data';
        const t = trace([step]);
        t.GoalPostconditions = [goalPost];

        const result = await engine.Replay(t, params);

        expect(result.Status).toBe('Completed');
        expect(result.Replay?.AllStepsSucceeded).toBe(true);
        expect(result.Replay?.Diverged).toBe(0);
        // Trace stays tokenized (never mutated with concrete runtime URLs).
        expect(t.Steps[0].Precondition.UrlPattern).toBe('%baseUrl%/');
        expect(t.GoalPostconditions[0].UrlPattern).toBe('%baseUrl%/app/data');
    });

    it('clicks the element the step recorded, not whatever its stale selector now resolves to', async () => {
        // The recorded selector is an absolute xpath. After a DOM reshuffle it still
        // resolves — to a different element — so the click "succeeds" and silently
        // does the wrong thing; only the postcondition notices, and by then healing
        // is refused as flow drift. The trace records role+name precisely so replay
        // can check what it is about to click.
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#stale', true);
        adapter.visible.set('#actions-link', true);
        // Only the genuine 'Actions' link navigates; the stale selector is inert.
        adapter.clickNavigates.set('#actions-link', 'http://localhost:4200/app/actions/Overview');
        adapter.elements = [
            Object.assign(new InteractiveElement(), { Index: 0, Role: 'link', Name: 'Reports', Selector: '#stale' }),
            Object.assign(new InteractiveElement(), { Index: 1, Role: 'link', Name: 'Actions', Selector: '#actions-link' }),
        ];
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#stale', { postUrl: '/app/actions/Overview' });
        step.Action.Target = Object.assign(new TraceTarget(), {
            Selector: '#stale', Role: 'link', Name: 'Actions',
        });

        const result = await engine.Replay(trace([step]), baseParams());

        expect(result.Replay?.Steps[0].Outcome).not.toBe('diverged');
        expect(adapter.Url).toBe('http://localhost:4200/app/actions/Overview');
    });

    it('does not click when the recorded selector points at a different element and no match exists', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#row1', true);
        adapter.clickNavigates.set('#row1', 'http://localhost:4200/app/wrong-record');
        adapter.elements = [
            Object.assign(new InteractiveElement(), { Index: 0, Role: 'row', Name: 'Membership Committee 2021', Selector: '#row1' }),
        ];
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#row1');
        step.Action.Target = Object.assign(new TraceTarget(), { Selector: '#row1', Role: 'row', Name: 'Standards Board 2015' });

        const result = await engine.Replay(trace([step]), baseParams());

        expect(result.Replay?.Steps[0].Outcome).toBe('diverged');
        expect(result.Replay?.Steps[0].Detail).toContain('different element');
        expect(adapter.Url).toBe('http://localhost:4200/app/home');
    });

    it('waits for the recorded element to replace a stale one at the same selector', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#row1', true);
        const row = Object.assign(new InteractiveElement(), { Index: 0, Role: 'row', Name: 'Membership Committee 2021', Selector: '#row1' });
        adapter.elements = [row];
        // The grid applies its filter a moment after the previous step returns.
        setTimeout(() => { row.Name = 'Standards Board 2015'; adapter.clickNavigates.set('#row1', 'http://localhost:4200/app/right-record'); }, 120);
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#row1');
        step.Action.Target = Object.assign(new TraceTarget(), { Selector: '#row1', Role: 'row', Name: 'Standards Board 2015' });
        const params = baseParams();
        params.BrowserConfig!.ActionTimeoutMs = 1500;
        params.AppProfile!.Settle!.MaxWaitMs = 10;

        const result = await engine.Replay(trace([step]), params);

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
        expect(adapter.Url).toBe('http://localhost:4200/app/right-record');
    });

    it('finds the recorded element outside the viewport when the selector points at a different element', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#tile3', true);
        adapter.visible.set('#tile9', true);
        adapter.clickNavigates.set('#tile9', 'http://localhost:4200/app/studio');
        // A new section moved the tiles: the recorded position now holds a different app.
        const lists = Object.assign(new InteractiveElement(), { Index: 0, Role: 'link', Name: 'Lists', Selector: '#tile3' });
        const studio = Object.assign(new InteractiveElement(), { Index: 1, Role: 'link', Name: 'Predictive Studio', Selector: '#tile9' });
        adapter.elements = [lists];
        adapter.allElements = [lists, studio];
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#tile3', { postUrl: '/app/studio' });
        step.Action.Target = Object.assign(new TraceTarget(), { Selector: '#tile3', Role: 'link', Name: 'Predictive Studio' });
        const params = baseParams();
        params.BrowserConfig!.ActionTimeoutMs = 4000;
        params.AppProfile!.Settle!.MaxWaitMs = 10;

        const result = await engine.Replay(trace([step]), params);

        expect(result.Replay?.Steps[0].Outcome).toBe('healed');
        expect(adapter.Url).toBe('http://localhost:4200/app/studio');
    });

    it('keeps the recorded selector when it still points at the recorded element', async () => {
        // Guard: re-resolution must not fire when nothing drifted, or every replay
        // would depend on role+name being unique across the whole page.
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        adapter.elements = [
            Object.assign(new InteractiveElement(), { Index: 0, Role: 'link', Name: 'Data', Selector: '#nav' }),
            Object.assign(new InteractiveElement(), { Index: 1, Role: 'link', Name: 'Data', Selector: '#decoy' }),
        ];
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#nav', { postUrl: '/app/data' });
        step.Action.Target = Object.assign(new TraceTarget(), { Selector: '#nav', Role: 'link', Name: 'Data' });

        const result = await engine.Replay(trace([step]), baseParams());

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
        expect(adapter.Url).toBe('http://localhost:4200/app/data');
    });

    it('diverges when a recorded action fails', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#save', true);
        adapter.failSelectors.add('#save');
        engine.SetBrowserAdapter(adapter);

        const result = await engine.Replay(trace([clickStep('#save')]), baseParams());
        expect(result.Status).toBe('Failed');
        expect(result.Replay?.Steps[0].Detail).toContain('action Click failed');
    });

    it('substitutes fresh variable values into typed text', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#name', true);
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.VariableValues = { recordName: 'Acme-2026' };
        const result = await engine.Replay(trace([typeStep('#name', 'Co-%recordName%')]), params);

        expect(result.Status).toBe('Completed');
        expect(adapter.typed).toEqual([{ selector: '#name', text: 'Co-Acme-2026' }]);
    });

    it('matches a recorded element whose name holds a variable value', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#row2', true);
        adapter.clickNavigates.set('#row2', 'http://localhost:4200/app/users?selected=1');
        adapter.elements = [
            Object.assign(new InteractiveElement(), { Index: 0, Role: 'checkbox', Name: 'Select cu-t076@regression.test', Selector: '#row2' }),
        ];
        engine.SetBrowserAdapter(adapter);

        const step = clickStep('#row2');
        step.Action.Target = Object.assign(new TraceTarget(), { Selector: '#row2', Role: 'checkbox', Name: 'Select %authUsername%' });
        const params = baseParams();
        params.VariableValues = { authUsername: 'cu-t076@regression.test' };

        const result = await engine.Replay(trace([step]), params);

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
        expect(adapter.Url).toBe('http://localhost:4200/app/users?selected=1');
        expect(step.Action.Target.Name).toBe('Select %authUsername%');
    });

    it('matches an entry URL that holds a variable value', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.Url = 'http://localhost:4200/app/people/Acme-2026';
        adapter.visible.set('#edit', true);
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.VariableValues = { recordName: 'Acme-2026' };
        const step = clickStep('#edit', { urlBefore: 'http://localhost:4200/app/people/%recordName%' });

        const result = await engine.Replay(trace([step]), params);

        expect(result.Replay?.Steps[0].Outcome).toBe('hit');
    });

    it('scores Completed only when goal postconditions are met', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        const heading = new InteractiveElement();
        heading.Role = 'heading'; heading.Name = 'Data Explorer';
        adapter.elements = [heading];
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav', { postUrl: '/app/data' })]);
        t.GoalPostconditions = [
            Object.assign(new GoalPostcondition(), { Kind: 'url', UrlPattern: '/app/data' }),
            Object.assign(new GoalPostcondition(), { Kind: 'visible', Target: Object.assign(new TraceTarget(), { Role: 'heading', Name: 'Data Explorer' }) }),
        ];

        const result = await engine.Replay(t, baseParams());
        expect(result.Status).toBe('Completed');
    });

    it('fails when all steps hit but a goal postcondition is unmet', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        adapter.elements = [];   // the expected heading is NOT present
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav', { postUrl: '/app/data' })]);
        t.GoalPostconditions = [
            Object.assign(new GoalPostcondition(), { Kind: 'visible', Target: Object.assign(new TraceTarget(), { Role: 'heading', Name: 'Data Explorer' }) }),
        ];

        const result = await engine.Replay(t, baseParams());
        expect(result.Status).toBe('Failed');
        expect(result.Replay?.AllStepsSucceeded).toBe(true);   // steps hit — the GOAL check failed
    });
});

describe('ComputerUseEngine.Replay end-state judge (Option 1 — goal-completion parity)', () => {
    function dataGridTrace(): ComputerUseTrace {
        return trace([clickStep('#nav', { postUrl: '/app/data' })]);
    }
    function withGrid(engine: ComputerUseEngine): FakeAdapter {
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        engine.SetBrowserAdapter(adapter);
        return adapter;
    }

    it('passes a clean replay when the judge confirms the goal (ValidationCriteria set)', async () => {
        const engine = new JudgeScriptEngine(true);
        withGrid(engine);
        const params = baseParams();
        params.ValidationCriteria = ['the data grid is visible'];
        const result = await engine.Replay(dataGridTrace(), params);
        expect(result.Status).toBe('Completed');
        expect(result.Success).toBe(true);
        expect(result.FinalJudgeVerdict?.Done).toBe(true);
        expect(engine.judgeCalls).toBe(1);
    });

    it('fails a mechanically-clean replay when the judge rejects the goal (→ driver LLM fallback)', async () => {
        const engine = new JudgeScriptEngine(false);
        withGrid(engine);
        const params = baseParams();
        params.ValidationCriteria = ['the data grid is visible'];
        const result = await engine.Replay(dataGridTrace(), params);
        expect(result.Status).toBe('Failed');                  // driver keys LLM fallback on non-Completed
        expect(result.Replay?.AllStepsSucceeded).toBe(true);   // steps hit — the JUDGE rejected the goal
        expect(result.FinalJudgeVerdict?.Done).toBe(false);
    });

    it('skips the judge entirely when no ValidationCriteria are supplied', async () => {
        // The scripted judge would REJECT — proving the gate: with no rubric it is never called.
        const engine = new JudgeScriptEngine(false);
        withGrid(engine);
        const result = await engine.Replay(dataGridTrace(), baseParams());
        expect(result.Status).toBe('Completed');
        expect(engine.judgeCalls).toBe(0);
        expect(result.FinalJudgeVerdict).toBeUndefined();
    });
});

describe('ComputerUseEngine.Replay — actions that run faster than a person', () => {
    /** Records each click. A click on `lostFirstClick` has no effect the first time. */
    class ClickLogAdapter extends FakeAdapter {
        public clicks: { selector: string; at: number }[] = [];
        public lostFirstClick?: string;
        public onEffectiveClick = new Map<string, () => void>();

        public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
            if (action.Type === 'Click' && action.Selector) {
                const earlier = this.clicks.filter(c => c.selector === action.Selector).length;
                this.clicks.push({ selector: action.Selector, at: performance.now() });
                if (!(action.Selector === this.lostFirstClick && earlier === 0)) {
                    this.onEffectiveClick.get(action.Selector)?.();
                }
            }
            return super.ExecuteAction(action);
        }
    }

    function namedClick(selector: string, role: string, name: string): TraceStep {
        const s = clickStep(selector);
        s.Action.Target = Object.assign(new TraceTarget(), { Selector: selector, Role: role, Name: name });
        return s;
    }

    it('repeats the previous click one time when it had no effect and the next target does not appear', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new ClickLogAdapter();
        const opener = Object.assign(new InteractiveElement(), { Index: 0, Role: 'row', Name: 'Elena', Selector: '#row' });
        const panelButton = Object.assign(new InteractiveElement(), { Index: 1, Role: 'button', Name: 'Open Full Record', Selector: '#open' });
        adapter.visible.set('#row', true);
        adapter.elements = [opener];
        adapter.lostFirstClick = '#row';
        adapter.onEffectiveClick.set('#row', () => { adapter.visible.set('#open', true); adapter.elements = [opener, panelButton]; });
        engine.SetBrowserAdapter(adapter);

        const result = await engine.Replay(trace([namedClick('#row', 'row', 'Elena'), namedClick('#open', 'button', 'Open Full Record')]), baseParams());

        expect(result.Replay?.Diverged).toBe(0);
        expect(result.Replay?.Steps[1].Outcome).toBe('healed');
        expect(adapter.clicks.map(c => c.selector)).toEqual(['#row', '#row', '#open']);
    });

    it('does not repeat a typed step', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new ClickLogAdapter();
        adapter.visible.set('#name', true);
        engine.SetBrowserAdapter(adapter);

        const result = await engine.Replay(trace([typeStep('#name', 'abc'), namedClick('#missing', 'button', 'Reset')]), baseParams());

        expect(result.Replay?.Steps[1].Outcome).toBe('diverged');
        expect(adapter.typed.length).toBe(1);
    });

    it('keeps two recorded clicks on one element apart so they do not make a double click', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new ClickLogAdapter();
        adapter.visible.set('#row', true);
        engine.SetBrowserAdapter(adapter);

        await engine.Replay(trace([clickStep('#row'), clickStep('#row')]), baseParams());

        expect(adapter.clicks.length).toBe(2);
        expect(adapter.clicks[1].at - adapter.clicks[0].at).toBeGreaterThanOrEqual(600);
    });
});

describe('ComputerUseEngine.Replay end-state judge evidence', () => {
    class HistoryRecordingEngine extends ComputerUseEngine {
        public historySizes: number[] = [];
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.historySizes.push(r.ScreenshotHistory.length);
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done: true, confidence: 0.9, reason: 'goal met' });
            return resp;
        }
    }

    async function replayProgress(frames: string[], stopDuringSettle = false) {
        const adapter = new FakeAdapter();
        adapter.visible.set('#detect', true);
        const judged: string[] = [];
        const times: number[] = [];
        // Advance only after a verdict, so screenshot polling cannot consume a progress update.
        vi.spyOn(adapter, 'CaptureScreenshot').mockImplementation(async () => {
            if (stopDuringSettle && judged.length === 1) {
                // The changed frame starts the settle delay before the next timer fires.
                setTimeout(() => engine.Stop(), 1);
            }
            return frames[Math.min(judged.length, frames.length - 1)];
        });
        class ProgressJudge extends ComputerUseEngine {
            protected override async executeJudgePrompt(request: JudgePromptRequest): Promise<JudgePromptResponse> {
                judged.push(request.CurrentScreenshot);
                times.push(performance.now());
                const response = new JudgePromptResponse();
                response.RawResponse = JSON.stringify({
                    done: request.CurrentScreenshot === '100%', confidence: 0.9, reason: request.CurrentScreenshot,
                });
                return response;
            }
        }
        const engine = new ProgressJudge();
        engine.SetBrowserAdapter(adapter);
        const params = baseParams();
        params.ValidationCriteria = ['duplicate detection completed'];
        vi.useFakeTimers();
        try {
            const replay = engine.Replay(trace([clickStep('#detect')]), params);
            await vi.runAllTimersAsync();
            return { result: await replay, judged, times };
        } finally {
            vi.useRealTimers();
        }
    }

    it('waits for each progress update and re-judges until detection finishes', async () => {
        const { result, judged, times } = await replayProgress(['40%', '80%', '100%']);
        expect(judged).toEqual(['40%', '80%', '100%']);
        // Both changed frames must get the full settle delay before another judge call.
        expect(times[1] - times[0]).toBeGreaterThanOrEqual(2_500);
        expect(times[2] - times[1]).toBeGreaterThanOrEqual(2_500);
        expect(result.Status).toBe('Completed');
        expect(result.FinalJudgeVerdict?.Done).toBe(true);
    });

    it('returns Cancelled when stopped during the visual-change settle delay', async () => {
        const { result, judged } = await replayProgress(['40%', '100%'], true);
        expect(result.Status).toBe('Cancelled');
        expect(judged).toEqual(['40%']);
    });

    it('does not retry a failed verdict on a static page', async () => {
        const { result, judged } = await replayProgress(['40%']);
        expect(judged).toEqual(['40%']);
        expect(result.Status).toBe('Failed');
    });

    it('limits a continuously changing page to three retries', async () => {
        const { result, judged } = await replayProgress(['10%', '20%', '30%', '40%', '100%']);
        expect(judged).toEqual(['10%', '20%', '30%', '40%']);
        expect(result.Status).toBe('Failed');
    });

    it('judges one more time when the page changes after a verdict that did not confirm the goal', async () => {
        // The grid applies a filter some seconds after the last step, and shows no busy marker.
        class LateFrameAdapter extends FakeAdapter {
            public lateFrom = Number.POSITIVE_INFINITY;
            public override async CaptureScreenshot(): Promise<string> {
                return performance.now() >= this.lateFrom ? 'FILTERED_GRID' : 'UNFILTERED_GRID';
            }
        }
        class FrameJudgingEngine extends ComputerUseEngine {
            public judged: string[] = [];
            public adapter?: LateFrameAdapter;
            protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
                this.judged.push(r.CurrentScreenshot);
                if (this.judged.length === 1 && this.adapter) {
                    this.adapter.lateFrom = performance.now() + 300;
                }
                const done = r.CurrentScreenshot === 'FILTERED_GRID';
                const resp = new JudgePromptResponse();
                resp.RawResponse = JSON.stringify({ done, confidence: 0.9, reason: done ? 'rows narrowed' : 'rows not narrowed' });
                return resp;
            }
        }
        const engine = new FrameJudgingEngine();
        const adapter = new LateFrameAdapter();
        adapter.visible.set('#filter', true);
        engine.adapter = adapter;
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.ValidationCriteria = ['the grid rows narrowed to the matches'];
        params.BrowserConfig!.ActionTimeoutMs = 4000;
        const result = await engine.Replay(trace([clickStep('#filter')]), params);

        expect(engine.judged).toEqual(['UNFILTERED_GRID', 'FILTERED_GRID']);
        expect(result.Status).toBe('Completed');
    });

    it('gives the judge the frames of all replayed steps, not only the configured recent few', async () => {
        const engine = new HistoryRecordingEngine();
        const adapter = new FakeAdapter();
        const steps = ['#a', '#b', '#c', '#d', '#e'].map(sel => { adapter.visible.set(sel, true); return clickStep(sel); });
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.ScreenshotHistoryDepth = 3;
        params.ValidationCriteria = ['the dialog opened and then closed'];
        const result = await engine.Replay(trace(steps), params);

        expect(result.Status).toBe('Completed');
        // The 5 step frames. The end-state frame is sent as the current frame.
        expect(engine.historySizes[0]).toBe(5);
    });
});

describe('ComputerUseEngine.Replay checkpoint tours (on the replay tier)', () => {
    function tourTrace(): ComputerUseTrace {
        return trace([clickStep('#nav', { postUrl: '/app/data' })]);
    }
    function withGrid(engine: ComputerUseEngine): FakeAdapter {
        const adapter = new FakeAdapter();          // starts on /app/home
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        engine.SetBrowserAdapter(adapter);
        return adapter;
    }
    function urlCheckpoint(name: string, pattern: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.Instruction = `reach ${name}`;
        const p = new GoalPostcondition();
        p.Kind = 'url';
        p.UrlPattern = pattern;
        cp.Assertions = [p];
        return cp;
    }

    function visibleCheckpoint(name: string, role: string, elementName: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.Instruction = `reach ${name}`;
        const p = new GoalPostcondition();
        p.Kind = 'visible';
        p.Target = Object.assign(new TraceTarget(), { Role: role, Name: elementName });
        cp.Assertions = [p];
        return cp;
    }

    it('latches a checkpoint whose element only appears after the final action', async () => {
        // Replay settles at the START of each step, so nothing ever observes the
        // effect of the LAST action. T138 hit exactly this: all 9 steps replayed
        // clean, the Compare button was clicked, and the checkpoint that the
        // comparison had run could never latch — the result renders after the click
        // and the loop had already ended.
        const engine = new JudgeScriptEngine(false);
        const adapter = new FakeAdapter();
        adapter.visible.set('#compare', true);
        adapter.clickNavigates.set('#compare', 'http://localhost:4200/app/diff');
        adapter.elements = [
            Object.assign(new InteractiveElement(), { Index: 0, Role: 'button', Name: 'Compare', Selector: '#compare' }),
        ];
        // The comparison result only exists once Compare has been clicked.
        const origExecute = adapter.ExecuteAction.bind(adapter);
        adapter.ExecuteAction = async (action: BrowserAction) => {
            const r = await origExecute(action);
            if (action.Type === 'Click' && action.Selector === '#compare') {
                adapter.elements = [
                    ...adapter.elements,
                    Object.assign(new InteractiveElement(), { Index: 1, Role: 'region', Name: 'Comparison result', Selector: '#result' }),
                ];
            }
            return r;
        };
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.Checkpoints = [visibleCheckpoint('compared', 'region', 'Comparison result')];

        const result = await engine.Replay(trace([clickStep('#compare', { postUrl: '/app/diff' })]), params);

        expect(result.FinalJudgeVerdict?.Reason).toContain('1/1 checkpoints reached');
        expect(result.Success).toBe(true);
    });

    it('latches both sections the trajectory passes through and needs NO judge call', async () => {
        // The scripted judge would REJECT — proving a URL-anchored tour never calls it.
        const engine = new JudgeScriptEngine(false);
        withGrid(engine);
        const params = baseParams();
        params.Checkpoints = [urlCheckpoint('home', '/app/home'), urlCheckpoint('data', '/app/data')];

        const result = await engine.Replay(tourTrace(), params);

        expect(result.Status).toBe('Completed');
        expect(result.Success).toBe(true);
        expect(engine.judgeCalls).toBe(0);                       // free — deterministic latching only
        expect(result.FinalJudgeVerdict?.Done).toBe(true);        // synthesized, never absent
        expect(result.FinalJudgeVerdict?.Reason).toContain('2/2 checkpoints reached');
    });

    it('ALWAYS carries a synthesized verdict — the regression that scored replayed tours 0.5', async () => {
        // Pre-fix: the replay tail gated on ValidationCriteria, so a tour (which has
        // none) returned no verdict at all and the oracle reported
        // "Engine succeeded but no judge verdict available" → auto-fail.
        const engine = new JudgeScriptEngine(false);
        withGrid(engine);
        const params = baseParams();
        params.Checkpoints = [urlCheckpoint('data', '/app/data')];

        const result = await engine.Replay(tourTrace(), params);

        expect(result.FinalJudgeVerdict).toBeDefined();
        expect(result.FinalJudgeVerdict?.CriteriaVerdicts).toHaveLength(1);
    });

    it('judges only the PENDING visual criteria, and passes when they are confirmed', async () => {
        const engine = new JudgeScriptEngine(true);
        withGrid(engine);
        const params = baseParams();
        const visual = new RunCheckpoint();
        visual.Name = 'grid-rendered';
        visual.VisualCriteria = ['the data grid rendered with rows'];
        params.Checkpoints = [urlCheckpoint('data', '/app/data'), visual];

        const result = await engine.Replay(tourTrace(), params);

        expect(engine.judgeCalls).toBe(1);                       // one call, for the visual section only
        expect(result.Status).toBe('Completed');
        expect(result.FinalJudgeVerdict?.Done).toBe(true);
    });

    it('stays STRICT: an unmet section fails the replay so the driver falls back to the LLM tier', async () => {
        const engine = new JudgeScriptEngine(false);   // judge rejects the visual criterion
        withGrid(engine);
        const params = baseParams();
        const visual = new RunCheckpoint();
        visual.Name = 'grid-rendered';
        visual.VisualCriteria = ['the data grid rendered with rows'];
        params.Checkpoints = [urlCheckpoint('data', '/app/data'), visual];

        const result = await engine.Replay(tourTrace(), params);

        expect(result.Status).toBe('Failed');                    // strict — not a partial pass
        expect(result.Replay?.AllStepsSucceeded).toBe(true);     // mechanically clean; the TOUR was incomplete
        expect(result.FinalJudgeVerdict?.Done).toBe(false);
        expect(result.FinalJudgeVerdict?.Reason).toContain('1/2 checkpoints reached');
    });

    it('fails a tour whose section the trajectory never visits', async () => {
        const engine = new JudgeScriptEngine(true);
        withGrid(engine);
        const params = baseParams();
        params.Checkpoints = [urlCheckpoint('data', '/app/data'), urlCheckpoint('never', '/app/nowhere')];

        const result = await engine.Replay(tourTrace(), params);

        expect(result.Status).toBe('Failed');
        expect(result.FinalJudgeVerdict?.Reason).toContain('unmet: reach never');
    });
});

describe('ComputerUseEngine.Replay — a tour section only on screen mid-trajectory', () => {
    /**
     * Pending visual criteria were all judged against ONE end-state frame. A tour
     * visits each section in turn, so that frame can show at most the last one —
     * an 11-section tour whose every step replayed correctly still scored 0/11.
     * Replay already captures a frame per step; each checkpoint must be judged
     * against the frame where it was actually on screen.
     */
    class UrlRecordingJudgeEngine extends ComputerUseEngine {
        public judgedUrls: string[] = [];
        constructor(private readonly doneAtUrl?: string) { super(); }
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.judgedUrls.push(r.CurrentUrl);
            const done = this.doneAtUrl === undefined || r.CurrentUrl.includes(this.doneAtUrl);
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done, confidence: 0.9, reason: done ? 'met' : 'not met' });
            return resp;
        }
    }

    function visualUrlCheckpoint(name: string, pattern: string, criterion: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.Instruction = `reach ${name}`;
        cp.VisualCriteria = [criterion];
        cp.Assertions = [Object.assign(new GoalPostcondition(), { Kind: 'url' as const, UrlPattern: pattern })];
        return cp;
    }

    /** One click that leaves /app/home for /app/data — 'home' is only ever seen before it. */
    function twoSectionSetup(engine: ComputerUseEngine): RunComputerUseParams {
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        engine.SetBrowserAdapter(adapter);
        const params = baseParams();
        params.Checkpoints = [
            visualUrlCheckpoint('home', '/app/home', 'the home banner is visible'),
            visualUrlCheckpoint('data', '/app/data', 'the data grid is visible'),
        ];
        return params;
    }

    it('judges the mid-trajectory section against its own frame, not the end state', async () => {
        const engine = new UrlRecordingJudgeEngine();
        const params = twoSectionSetup(engine);

        await engine.Replay(trace([clickStep('#nav', { postUrl: '/app/data' })]), params);

        expect(engine.judgedUrls.some(u => u.includes('/app/home'))).toBe(true);
    });

    it('latches a section whose evidence existed only before the final action', async () => {
        // The judge confirms ONLY at /app/home — so 'home' can latch if and only if
        // it is judged against the frame captured while the run was there.
        const engine = new UrlRecordingJudgeEngine('/app/home');
        const params = twoSectionSetup(engine);

        const result = await engine.Replay(trace([clickStep('#nav', { postUrl: '/app/data' })]), params);

        // 1/2, not 0/2: 'home' latched from its own frame while 'data' — judged at
        // the end state, where this judge says no — correctly did not.
        expect(result.FinalJudgeVerdict?.Reason).toContain('1/2 checkpoints reached');
    });
});

describe('ComputerUseEngine.Replay — tour sections that are still pending at the end state', () => {
    class CriteriaRecordingJudgeEngine extends ComputerUseEngine {
        public judgedCriteria: string[][] = [];
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.judgedCriteria.push([...(r.ValidationCriteria ?? [])]);
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done: true, confidence: 0.9, reason: 'met' });
            return resp;
        }
    }

    it('judges each pending section in its own call', async () => {
        const engine = new CriteriaRecordingJudgeEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#nav', true);
        adapter.clickNavigates.set('#nav', 'http://localhost:4200/app/data');
        engine.SetBrowserAdapter(adapter);
        const params = baseParams();
        params.Checkpoints = ['the grid is sorted', 'the edit panel has tabs'].map(criterion => {
            const cp = new RunCheckpoint();
            cp.Name = criterion;
            cp.VisualCriteria = [criterion];
            return cp;
        });

        const result = await engine.Replay(trace([clickStep('#nav', { postUrl: '/app/data' })]), params);

        expect(engine.judgedCriteria).toEqual([['the grid is sorted'], ['the edit panel has tabs']]);
        expect(result.FinalJudgeVerdict?.Reason).toContain('2/2 checkpoints reached');
    });
});

describe('ComputerUseEngine.Replay — what the judge reads about the replayed steps', () => {
    /**
     * The recording run's reasoning often claims a checkpoint ("verifying checkpoint
     * (1) panel"). A judge that reads that claim confirms the checkpoint on it, not
     * on the screen, so replay gives the judge only what replay did.
     */
    class SummaryRecordingJudgeEngine extends ComputerUseEngine {
        public summaries: string[] = [];
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.summaries.push(r.StepSummary ?? '');
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done: true, confidence: 0.9, reason: 'met' });
            return resp;
        }
    }

    it('gives the judge no reasoning of the recording run, for a step that hit or healed', async () => {
        const engine = new SummaryRecordingJudgeEngine();
        const adapter = new FakeAdapter();
        adapter.visible.set('#tile3', true);
        adapter.visible.set('#tile9', true);
        adapter.visible.set('#open', true);
        adapter.clickNavigates.set('#tile9', 'http://localhost:4200/app/studio');
        const lists = Object.assign(new InteractiveElement(), { Index: 0, Role: 'link', Name: 'Lists', Selector: '#tile3' });
        const studio = Object.assign(new InteractiveElement(), { Index: 1, Role: 'link', Name: 'Predictive Studio', Selector: '#tile9' });
        adapter.elements = [lists];
        adapter.allElements = [lists, studio];
        engine.SetBrowserAdapter(adapter);

        const healed = clickStep('#tile3', { postUrl: '/app/studio' });
        healed.Action.Target = Object.assign(new TraceTarget(), { Selector: '#tile3', Role: 'link', Name: 'Predictive Studio' });
        healed.Instruction = 'RECORDED REASONING 1: the studio tile is visible, verifying checkpoint (1) panel';
        const hit = clickStep('#open');
        hit.Instruction = 'RECORDED REASONING 2: the panel is open, verifying checkpoint (1) panel';
        const t = trace([healed, hit]);
        t.EndCheckpoints = ['panel'];
        const params = baseParams();
        params.BrowserConfig!.ActionTimeoutMs = 4000;
        params.AppProfile!.Settle!.MaxWaitMs = 10;
        const cp = new RunCheckpoint();
        cp.Name = 'panel';
        cp.VisualCriteria = ['the panel is open'];
        params.Checkpoints = [cp];

        const result = await engine.Replay(t, params);

        expect(result.Replay?.Steps.map(s => s.Outcome)).toEqual(['healed', 'hit']);
        expect(engine.summaries.length).toBeGreaterThan(0);
        expect(engine.summaries.join('\n')).not.toContain('RECORDED REASONING');
        expect(engine.summaries.at(-1)).toContain('DONE: clicked link "Predictive Studio"');
    });
});

describe('ComputerUseEngine.Replay — a tour section that its recorded frame or the end state does not show', () => {
    /**
     * The judge confirms a section only on a frame where it is on screen. A recorded
     * frame that is one step off, or a section the recording confirmed only at the
     * end, must not fail a replay whose frames show every section.
     */
    class FrameJudgeEngine extends ComputerUseEngine {
        /** criterion → the URL part of the only frame where the judge sees it. */
        constructor(private readonly shownAt: Map<string, string>) { super(); }
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            const criteria = r.ValidationCriteria ?? [];
            const done = criteria.length > 0 && criteria.every(c => r.CurrentUrl.includes(this.shownAt.get(c) ?? '\u0000'));
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done, confidence: 0.9, reason: done ? 'met' : 'not met' });
            return resp;
        }
    }

    /** Three clicks: the frames are /app/s1, /app/s2 and /app/s3, and the end state is /app/s4. */
    function threeStepTour(engine: ComputerUseEngine): TraceStep[] {
        const adapter = new FakeAdapter();
        adapter.Url = 'http://localhost:4200/app/s1';
        ['#a', '#b', '#c'].forEach((sel, i) => {
            adapter.visible.set(sel, true);
            adapter.clickNavigates.set(sel, `http://localhost:4200/app/s${i + 2}`);
        });
        engine.SetBrowserAdapter(adapter);
        return ['#a', '#b', '#c'].map(sel => clickStep(sel));
    }

    function visualCheckpoint(name: string, criterion: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.VisualCriteria = [criterion];
        return cp;
    }

    it('confirms a section on a frame next to its recorded frame', async () => {
        const engine = new FrameJudgeEngine(new Map([['the panel is open', '/app/s2']]));
        const steps = threeStepTour(engine);
        steps[2].CheckpointsSeen = ['panel'];
        const params = baseParams();
        params.Checkpoints = [visualCheckpoint('panel', 'the panel is open')];

        const result = await engine.Replay(trace(steps), params);

        expect(result.FinalJudgeVerdict?.Reason).toContain('1/1 checkpoints reached');
    });

    it('confirms a section that the recording saw only at the end on the frame where it shows', async () => {
        const engine = new FrameJudgeEngine(new Map([['the list shows', '/app/s2'], ['the summary shows', '/app/s4']]));
        const t = trace(threeStepTour(engine));
        t.EndCheckpoints = ['list', 'summary'];
        const params = baseParams();
        params.Checkpoints = [visualCheckpoint('list', 'the list shows'), visualCheckpoint('summary', 'the summary shows')];

        const result = await engine.Replay(t, params);

        expect(result.FinalJudgeVerdict?.Reason).toContain('2/2 checkpoints reached');
    });
});

describe('ComputerUseEngine.Replay — a tour section judged at its recorded step', () => {
    class HistoryCountingEngine extends ComputerUseEngine {
        public historySizes: number[] = [];
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.historySizes.push((r.ScreenshotHistory ?? []).length);
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done: true, confidence: 0.9, reason: 'met' });
            return resp;
        }
    }

    it('gives the judge the frames of the steps before it, up to the configured depth', async () => {
        const engine = new HistoryCountingEngine();
        const adapter = new FakeAdapter();
        const steps = ['#a', '#b', '#c', '#d', '#e'].map(sel => { adapter.visible.set(sel, true); return clickStep(sel); });
        steps[3].CheckpointsSeen = ['row-added-then-removed'];
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        params.ScreenshotHistoryDepth = 3;
        const cp = new RunCheckpoint();
        cp.Name = 'row-added-then-removed';
        cp.VisualCriteria = ['a row was added and then removed'];
        params.Checkpoints = [cp];
        const result = await engine.Replay(trace(steps), params);

        expect(result.Status).toBe('Completed');
        expect(engine.historySizes).toEqual([2]);   // steps 2 and 3; step 4 is the current frame
    });
});

describe('ComputerUseEngine.Replay — the step summary of a tour section judged at its recorded step', () => {
    class SummaryRecordingEngine extends ComputerUseEngine {
        public summaries: string[] = [];
        protected async executeJudgePrompt(r: JudgePromptRequest): Promise<JudgePromptResponse> {
            this.summaries.push(r.StepSummary ?? '');
            const resp = new JudgePromptResponse();
            resp.RawResponse = JSON.stringify({ done: true, confidence: 0.9, reason: 'met' });
            return resp;
        }
    }

    it('holds only the steps before that step', async () => {
        const engine = new SummaryRecordingEngine();
        const adapter = new FakeAdapter();
        const steps = ['#a', '#b', '#c', '#d'].map(sel => { adapter.visible.set(sel, true); return clickStep(sel); });
        steps[2].CheckpointsSeen = ['panel-open'];
        engine.SetBrowserAdapter(adapter);

        const params = baseParams();
        const cp = new RunCheckpoint();
        cp.Name = 'panel-open';
        cp.VisualCriteria = ['the panel is open'];
        params.Checkpoints = [cp];
        await engine.Replay(trace(steps), params);

        expect(engine.summaries).toHaveLength(1);
        expect(engine.summaries[0].split('\n').filter(line => line.trim() !== '')).toHaveLength(2);
    });
});

describe('ComputerUseEngine.Replay — an app that stays on the site root', () => {
    /** Leaves the site root for the home route only after a page reload. */
    class StuckRootAdapter extends FakeAdapter {
        public reloads = 0;
        public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
            if (action.Type === 'Refresh') {
                this.reloads++;
                this.Url = 'http://localhost:4200/app/home/Home';
            }
            return super.ExecuteAction(action);
        }
    }

    it('reloads the page one time before the first step when the recorded redirect does not come', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new StuckRootAdapter();
        adapter.Url = 'http://localhost:4200/';
        adapter.visible.set('#switcher', true);
        engine.SetBrowserAdapter(adapter);

        const first = clickStep('#switcher', { urlBefore: 'http://localhost:4200/', postUrl: 'http://localhost:4200/app/home/Home' });
        await engine.Replay(trace([first]), baseParams());

        expect(adapter.reloads).toBe(1);
    });
});

describe('ComputerUseEngine.Replay — goal postconditions and a navigation still in flight', () => {
    /**
     * Step postconditions poll (`waitForUrlMatch`); goal postconditions read
     * `CurrentUrl` once, with no settle. A final navigation still in flight
     * therefore fails the goal even though every step hit — seen live on the
     * login smoke test, which replayed 4 steps with 0 diverged and then failed
     * the goal on the Auth0 callback URL (`/?code=…&state=…`) because the SPA had
     * not finished routing to `/app/home/Home` yet.
     */
    const SETTLE_AFTER_MS = 400;
    class LateRedirectAdapter extends FakeAdapter {
        private readonly startedAt = Date.now();
        /**
         * Reports the callback URL until the redirect completes. Time-based, not
         * read-count-based: the engine reads CurrentUrl several times per step, so
         * a counter would settle on its own and the test would pass vacuously.
         */
        public override get CurrentUrl(): string {
            return Date.now() - this.startedAt >= SETTLE_AFTER_MS
                ? 'http://localhost:4200/app/home/Home'
                : this.Url;
        }
    }

    function goalUrl(pattern: string): GoalPostcondition {
        return Object.assign(new GoalPostcondition(), { Kind: 'url' as const, UrlPattern: pattern });
    }

    it('waits for the in-flight navigation instead of failing on the callback URL', async () => {
        const engine = new ComputerUseEngine();
        const adapter = new LateRedirectAdapter();
        adapter.Url = 'http://localhost:4200/?code=abc123&state=xyz789';
        adapter.visible.set('#nav', true);
        engine.SetBrowserAdapter(adapter);

        const t = trace([clickStep('#nav')]);
        t.GoalPostconditions = [goalUrl('http://localhost:4200/app/home/Home')];

        // Give the guard a real budget; baseParams() uses 80ms to keep
        // precondition-timeout divergences fast, which is shorter than any
        // real redirect and would make this untestable either way.
        const params = baseParams();
        params.BrowserConfig!.ActionTimeoutMs = 2000;
        const result = await engine.Replay(t, params);

        // Every step must have hit — otherwise this test is about step guards,
        // not the goal check, and would pass or fail for the wrong reason.
        expect(result.Replay?.AllStepsSucceeded).toBe(true);
        expect(result.Status).toBe('Completed');
    });
});

describe('Replay waits for application data', () => {
    class DataAdapter extends FakeAdapter {
        public Pending = false;
        public Rendered = false;
        public SavedAtRefresh = false;

        public override get IsNetworkQuiet(): boolean { return !this.Pending; }

        public override async CaptureScreenshot(): Promise<string> {
            return this.Rendered ? 'RESULTS' : 'SKELETON';
        }

        public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
            if (action.Type === 'Click' && action.Selector === '#load') {
                this.Pending = true;
                // Data arrives after a ready beacon has already appeared.
                setTimeout(() => {
                    this.Pending = false;
                    this.Rendered = true;
                    this.elements = [Object.assign(new InteractiveElement(), { Role: 'heading', Name: 'Results' })];
                }, 100);
            }
            if (action.Type === 'Keypress') {
                // Start a write inside the debounce window and finish it after that window.
                setTimeout(() => { this.Pending = true; }, 900);
                setTimeout(() => { this.Pending = false; this.Rendered = true; }, 1_400);
            }
            if (action.Type === 'Refresh') this.SavedAtRefresh = this.Rendered;
            return super.ExecuteAction(action);
        }
    }

    function scenario() {
        const adapter = new DataAdapter();
        for (const selector of ['#ready', '#load', '#leave']) adapter.visible.set(selector, true);
        const params = baseParams();
        params.AppProfile!.ReadinessBeacon = '#ready';
        params.AppProfile!.Settle!.NetworkIdleCapMs = 175; // Longer than the simulated fetch, within fastProfile's settle cap.
        const engine = new JudgeScriptEngine(true);
        engine.SetBrowserAdapter(adapter);
        return { adapter, engine, params };
    }

    it('waits for the debounced write to finish before a recorded refresh', async () => {
        vi.useFakeTimers();
        try {
            const { adapter, engine, params } = scenario();
            const key = new TraceStep();
            key.Action.Method = 'keypress';
            key.Action.Key = 'Shift+ArrowRight';
            const refresh = new TraceStep();
            refresh.Action.Method = 'refresh';
            const replay = engine.Replay(trace([key, refresh]), params);
            await vi.advanceTimersByTimeAsync(2_000); // Cross the debounce and the delayed completion.
            expect((await replay).Status).toBe('Completed');
            expect(adapter.SavedAtRefresh).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('bounds a long poll before refresh and does not wait on an initial reload', async () => {
        vi.useFakeTimers();
        try {
            const { adapter, engine, params } = scenario();
            adapter.Pending = true;
            const refresh = new TraceStep();
            refresh.Action.Method = 'refresh';
            const reloads: number[] = [];
            const execute = adapter.ExecuteAction.bind(adapter);
            let since = performance.now();
            vi.spyOn(adapter, 'ExecuteAction').mockImplementation(async action => {
                if (action.Type === 'Click') since = performance.now();
                if (action.Type === 'Refresh') reloads.push(performance.now() - since);
                return execute(action);
            });
            const replay = engine.Replay(trace([refresh, clickStep('#leave'), refresh]), params);
            await vi.advanceTimersByTimeAsync(5_000); // Beyond the debounce plus the maximum save wait.
            expect((await replay).Status).toBe('Completed');
            expect(reloads).toEqual([0, 4_000]); // Only the reload after interaction waits for the busy page.
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the loaded checkpoint frame before leaving the section', async () => {
        const { engine, params } = scenario();
        const leave = clickStep('#leave');
        leave.CheckpointsSeen = ['results'];
        params.Checkpoints = [Object.assign(new RunCheckpoint(), { Name: 'results', VisualCriteria: ['Results are visible'] })];
        const result = await engine.Replay(trace([clickStep('#load'), leave]), params);
        expect(result.Steps[1].Screenshot).toBe('RESULTS');
        expect(result.Status).toBe('Completed');
    });

    it('samples deterministic goal evidence after a final data request', async () => {
        const { engine, params } = scenario();
        const recording = trace([clickStep('#load')]);
        recording.GoalPostconditions = [Object.assign(new GoalPostcondition(), {
            Kind: 'visible', Target: Object.assign(new TraceTarget(), { Role: 'heading', Name: 'Results' }),
        })];
        expect((await engine.Replay(recording, params)).Status).toBe('Completed');
    });

    it('shows the end-state judge the loaded frame on its first call', async () => {
        class CaptureJudge extends ComputerUseEngine {
            public Frames: string[] = [];
            protected override async executeJudgePrompt(request: JudgePromptRequest): Promise<JudgePromptResponse> {
                this.Frames.push(request.CurrentScreenshot);
                return Object.assign(new JudgePromptResponse(), {
                    RawResponse: JSON.stringify({ done: true, confidence: 1, reason: 'loaded' }),
                });
            }
        }
        const { adapter, params } = scenario();
        const engine = new CaptureJudge();
        engine.SetBrowserAdapter(adapter);
        params.ValidationCriteria = ['Results are visible'];
        await engine.Replay(trace([clickStep('#load')]), params);
        expect(engine.Frames).toEqual(['RESULTS']);
    });
});
