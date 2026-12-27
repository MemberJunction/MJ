import { describe, it, expect } from 'vitest';
import {
    IsSpaRootEntryRedirect,
    NormalizeTraceUrl,
    TraceUrlMatches,
    UUID_TOKEN,
    IsRecordableRun,
    RecordTrace,
    HashGoal,
    DecideReplayTier,
    GoalMatchesTrace,
    DEFAULT_HEAL_RATE_DEMOTE_THRESHOLD,
    DiffTraces,
} from '../engine/trace.js';
import { ComputerUseResult } from '../types/results.js';
import { StepRecord, JudgeVerdict } from '../types/judge.js';
import {
    ActionExecutionResult,
    ClickAction,
    ClickElementAction,
    KeyDownAction,
    KeyUpAction,
    TypeIntoElementAction,
    NavigateAction,
    WaitAction,
    DragAction,
    KeypressAction,
    InteractiveElement,
    BrowserAction, ScrollAction, SelectOptionAction, HoverElementAction, TypeAction } from '../types/browser.js';
import { ToolCallRecord } from '../types/tools.js';
import { ComputerUseTrace, TraceStep, TraceTarget, TraceActionMethod } from '../types/trace.js';

// ─── from trace-url ───

const UUID_A = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const UUID_B = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

describe('normalizeTraceUrl', () => {
    it('replaces path UUIDs with a stable token so per-record URLs key equal', () => {
        const a = NormalizeTraceUrl(`http://localhost:4200/app/record/${UUID_A}`);
        const b = NormalizeTraceUrl(`http://localhost:4200/app/record/${UUID_B}`);
        expect(a).toBe(b);
        expect(a).toBe(`http://localhost:4200/app/record/${UUID_TOKEN}`);
    });

    it('normalizes UUID casing to the same token regardless of source case', () => {
        const lower = NormalizeTraceUrl(`http://x/r/${UUID_A.toLowerCase()}`);
        const upper = NormalizeTraceUrl(`http://x/r/${UUID_A.toUpperCase()}`);
        expect(lower).toBe(upper);
    });

    it('drops the hash fragment', () => {
        expect(NormalizeTraceUrl('http://x/app/home#section-2')).toBe('http://x/app/home');
    });

    it('sorts query params by name for order-independence', () => {
        const a = NormalizeTraceUrl('http://x/p?b=2&a=1&c=3');
        const b = NormalizeTraceUrl('http://x/p?c=3&a=1&b=2');
        expect(a).toBe(b);
        expect(a).toBe('http://x/p?a=1&b=2&c=3');
    });

    it('drops volatile query params (case-insensitive) but keeps the rest', () => {
        const out = NormalizeTraceUrl('http://x/p?keep=1&_ts=999&Token=abc', ['_ts', 'token']);
        expect(out).toBe('http://x/p?keep=1');
    });

    it('replaces UUIDs inside query values too', () => {
        const out = NormalizeTraceUrl(`http://x/p?id=${UUID_A}`);
        expect(out).toBe(`http://x/p?id=${UUID_TOKEN}`);
    });

    it('returns empty string for empty/whitespace input', () => {
        expect(NormalizeTraceUrl('')).toBe('');
        expect(NormalizeTraceUrl('   ')).toBe('');
    });

    it('normalizes UUIDs in an unparseable path-only string without throwing', () => {
        expect(NormalizeTraceUrl(`/app/record/${UUID_A}`)).toBe(`/app/record/${UUID_TOKEN}`);
    });
});

describe('traceUrlMatches (guards)', () => {
    it('matches a path-fragment pattern against a full URL', () => {
        expect(TraceUrlMatches('/app/data', 'http://localhost:4200/app/data/list?x=1')).toBe(true);
    });

    it('is UUID-insensitive on both sides', () => {
        expect(TraceUrlMatches(
            `http://x/r/${UUID_A}`,
            `http://x/r/${UUID_B}`,
        )).toBe(true);
    });

    it('fails when the path does not contain the pattern', () => {
        expect(TraceUrlMatches('/app/data', 'http://localhost:4200/app/home')).toBe(false);
    });

    it('an empty pattern matches anything (no constraint recorded)', () => {
        expect(TraceUrlMatches('', 'http://x/whatever')).toBe(true);
    });

    it('honors volatile params when comparing', () => {
        expect(TraceUrlMatches(
            'http://x/p?a=1',
            'http://x/p?a=1&_ts=12345',
            ['_ts'],
        )).toBe(true);
    });
});

// ─── from trace-recorder ───

const RECORDED_AT = '2026-07-21T10:00:00.000Z';
const UUID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

function ok(action: BrowserAction): ActionExecutionResult {
    const r = new ActionExecutionResult(action);
    r.Success = true;
    return r;
}
function fail(action: BrowserAction): ActionExecutionResult {
    const r = new ActionExecutionResult(action);
    r.Success = false;
    return r;
}
function element(index: number, role: string, name: string, selector: string): InteractiveElement {
    const el = new InteractiveElement();
    el.Index = index; el.Role = role; el.Name = name; el.Selector = selector;
    return el;
}
function doneVerdict(): JudgeVerdict {
    const v = new JudgeVerdict();
    v.Done = true; v.Confidence = 1;
    return v;
}
function completedResult(steps: StepRecord[]): ComputerUseResult {
    const r = new ComputerUseResult();
    r.Status = 'Completed'; r.Success = true; r.Steps = steps;
    r.FinalJudgeVerdict = doneVerdict();
    return r;
}

describe('isRecordableRun (gate)', () => {
    it('accepts a clean Completed + Done run', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(0, 'button', 'Save', '#save')];
        step.ActionResults = [ok(clickEl(0))];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(true);
    });

    it('refuses a click whose index only exists after the action or lacks a selector', () => {
        const step = new StepRecord();
        step.ActionResults = [ok(clickEl(0))];
        step.PostActionInteractiveElements = [element(0, 'button', 'Unrelated', '#other')];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(false);

        step.InteractiveElements = [element(0, 'button', 'Save', '')];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(false);
    });

    it('rejects a non-Completed run', () => {
        const r = completedResult([]);
        r.Status = 'MaxStepsReached';
        expect(IsRecordableRun(r)).toMatchObject({ recordable: false });
    });

    it('rejects a run whose final verdict is not Done', () => {
        const r = completedResult([]);
        r.FinalJudgeVerdict = new JudgeVerdict();   // Done=false
        expect(IsRecordableRun(r).recordable).toBe(false);
    });

    it('rejects a run carrying a FailureReason (loop / auth detour)', () => {
        const r = completedResult([]);
        r.FailureReason = 'LoopDetected';
        expect(IsRecordableRun(r).recordable).toBe(false);
    });

    it('rejects a run with a step error', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.Error = { Category: 'LLMError', Message: 'boom' } as StepRecord['Error'];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(false);
    });

    it('rejects a run with tool calls (not deterministically replayable)', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.ToolCalls = [new ToolCallRecord()];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(false);
    });

    it('rejects a run with a vision-only action (Drag)', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.ActionResults = [ok(new DragAction())];
        const res = IsRecordableRun(completedResult([step]));
        expect(res.recordable).toBe(false);
        expect(res.reason).toContain('Drag');
    });

    it('allows Wait/Scroll actions (dropped, not disqualifying)', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(0, 'button', 'Save', '#save')];
        step.ActionResults = [ok(new WaitAction()), ok(clickEl(0))];
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(true);
    });
});

function clickEl(index: number): ClickElementAction {
    const a = new ClickElementAction();
    a.Index = index;
    return a;
}

describe('recordTrace (distillation)', () => {
    it('stores the checkpoints the judge confirmed on the first replay step of that recorded step', () => {
        const open = new StepRecord();
        open.StepNumber = 1;
        open.UrlBefore = 'http://localhost:4200/app/admin';
        open.InteractiveElements = [element(1, 'button', 'Share', 'xpath=/b[1]')];
        open.ActionResults = [ok(clickEl(1))];
        const look = new StepRecord();
        look.StepNumber = 2;
        look.UrlBefore = 'http://localhost:4200/app/admin';
        look.CheckpointsConfirmed = ['share-dialog'];
        const close = new StepRecord();
        close.StepNumber = 3;
        close.UrlBefore = 'http://localhost:4200/app/admin';
        close.InteractiveElements = [element(2, 'button', 'Cancel', 'xpath=/b[2]')];
        close.ActionResults = [ok(clickEl(2))];

        const trace = RecordTrace({ result: completedResult([open, look, close]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(2);
        expect(trace.Steps[0].CheckpointsSeen).toBeUndefined();
        expect(trace.Steps[1].CheckpointsSeen).toEqual(['share-dialog']);
    });

    it('stores the checkpoints confirmed after the last action as end checkpoints', () => {
        const open = new StepRecord();
        open.StepNumber = 1;
        open.UrlBefore = 'http://localhost:4200/app/admin';
        open.InteractiveElements = [element(1, 'button', 'Share', 'xpath=/b[1]')];
        open.ActionResults = [ok(clickEl(1))];
        const look = new StepRecord();
        look.StepNumber = 2;
        look.UrlBefore = 'http://localhost:4200/app/admin';
        look.CheckpointsConfirmed = ['share-dialog'];

        const trace = RecordTrace({ result: completedResult([open, look]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].CheckpointsSeen).toBeUndefined();
        expect(trace.EndCheckpoints).toEqual(['share-dialog']);
    });

    it('records a selected dropdown option with the dropdown as its target', () => {
        const select = Object.assign(new SelectOptionAction(), { Index: 3, Option: 'Entity Permissions' });
        const pick = new StepRecord();
        pick.StepNumber = 1;
        pick.UrlBefore = 'http://localhost:4200/app/permissions';
        pick.InteractiveElements = [element(3, 'combobox', 'Domain', 'xpath=/select[1]')];
        pick.ActionResults = [ok(select)];

        const result = completedResult([pick]);
        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action).toMatchObject({ Method: 'select', Text: 'Entity Permissions' });
        expect(trace.Steps[0].Action.Target).toMatchObject({ Role: 'combobox', Name: 'Domain', Selector: 'xpath=/select[1]' });
    });

    it('records a hover over a listed element with the element as its target', () => {
        const hover = Object.assign(new HoverElementAction(), { Index: 68 });
        const look = new StepRecord();
        look.StepNumber = 1;
        look.UrlBefore = 'http://localhost:4200/app/actions/Explorer';
        look.InteractiveElements = [element(68, 'generic', 'Activate Form Contribution Version', 'xpath=/div[1]')];
        look.ActionResults = [ok(hover)];

        const result = completedResult([look]);
        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action.Method).toBe('hover');
        expect(trace.Steps[0].Action.Target).toMatchObject({ Name: 'Activate Form Contribution Version', Selector: 'xpath=/div[1]' });
        expect(trace.Steps[0].Precondition.WaitForTarget).toBe(true);
    });

    it('keeps the focused element known across a hover', () => {
        const click = clickEl(1);
        const hover = Object.assign(new HoverElementAction(), { Index: 2 });
        const type = Object.assign(new TypeAction(), { Text: 'abc' });
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(1, 'textbox', 'Search', 'xpath=/input[1]'), element(2, 'row', 'Row', 'xpath=/div[2]')];
        step.ActionResults = [ok(click), ok(hover), ok(type)];

        expect(IsRecordableRun(completedResult([step])).recordable).toBe(true);
    });

    it('records a scroll with its delta and its point', () => {
        const scroll = Object.assign(new ScrollAction(), { DeltaY: -500, X: 400, Y: 300 });
        const look = new StepRecord();
        look.StepNumber = 1;
        look.UrlBefore = 'http://localhost:4200/app/routines';
        look.ActionResults = [ok(scroll)];

        const trace = RecordTrace({ result: completedResult([look]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action).toMatchObject({ Method: 'scroll', DeltaX: 0, DeltaY: -500, PointX: 400, PointY: 300 });
        expect(trace.Steps[0].Precondition.WaitForTarget).toBe(false);
    });

    it('stamps the envelope fields', () => {
        const trace = RecordTrace({
            result: completedResult([]),
            testId: 'T042',
            goal: 'Open the Data Explorer',
            appBuildHash: 'build-abc',
            appVersion: '5.48.0',
            recordedAt: RECORDED_AT,
            variables: ['recordName'],
            viewport: { width: 1024, height: 768 },
        });
        expect(trace.TestId).toBe('T042');
        expect(trace.AppBuildHash).toBe('build-abc');
        expect(trace.AppVersion).toBe('5.48.0');
        expect(trace.GoalHash).toBe(HashGoal('Open the Data Explorer'));
        expect(trace.RecordedAt).toBe(RECORDED_AT);
        expect(trace.Variables).toEqual(['recordName']);
        expect(trace.Viewport).toMatchObject({ Width: 1024, Height: 768 });
    });

    it('resolves a ClickElement index to a role/name/selector target', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.ControllerReasoning = 'Click the Data Explorer nav item\n(and observe)';
        step.UrlBefore = 'http://localhost:4200/app/home';
        step.UrlAfter = 'http://localhost:4200/app/home';
        step.InteractiveElements = [element(12, 'link', 'Data Explorer', 'xpath=/nav/a[3]')];
        step.ActionResults = [ok(clickEl(12))];

        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        const ts = trace.Steps[0];
        expect(ts.Instruction).toBe('Click the Data Explorer nav item');   // first line, bounded
        expect(ts.Action.Method).toBe('click');
        expect(ts.Action.Target).toMatchObject({ Role: 'link', Name: 'Data Explorer', Selector: 'xpath=/nav/a[3]' });
        expect(ts.Precondition.WaitForTarget).toBe(true);
        expect(ts.Precondition.UrlPattern).toBe('http://localhost:4200/app/home');
    });

    it('flattens a batch into per-action steps; URL precondition on first only', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/form';
        step.UrlAfter = 'http://x/form';
        step.InteractiveElements = [element(1, 'textbox', 'Name', '#name')];
        const type = new TypeIntoElementAction(); type.Index = 1; type.Text = 'Acme';
        step.ActionResults = [ok(type), ok(new KeypressAction())];

        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(2);
        expect(trace.Steps[0].Action.Method).toBe('type');
        expect(trace.Steps[0].Precondition.UrlPattern).toBe('http://x/form');
        expect(trace.Steps[1].Action.Method).toBe('keypress');
        expect(trace.Steps[1].Precondition.UrlPattern).toBeUndefined();   // not the first action
    });

    it('records the modifier keys of a click on a listed element', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/app/home';
        step.InteractiveElements = [element(4, 'tab', 'Queries', 'xpath=/nav/a[4]')];
        step.ActionResults = [ok(Object.assign(clickEl(4), { Modifiers: ['Shift'] }))];

        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps[0].Action).toMatchObject({ Method: 'click', Modifiers: ['Shift'] });
    });

    it('records every modifier of a selector click together with its button and click count', () => {
        const click = Object.assign(new ClickAction(), { Selector: '#row-2', Button: 'right', ClickCount: 2, Modifiers: ['ControlOrMeta', 'Alt'] });
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/app/grid';
        step.ActionResults = [ok(click)];

        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps[0].Action).toMatchObject({ Method: 'click', Button: 'right', ClickCount: 2, Modifiers: ['ControlOrMeta', 'Alt'] });
    });

    it('stores a key held with KeyDown on the clicks made while it is held, and no step for the key itself', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/app/chat';
        step.InteractiveElements = [element(1, 'option', 'Chat A', '#a'), element(2, 'option', 'Chat B', '#b'), element(3, 'button', 'Done', '#done')];
        step.ActionResults = [
            ok(Object.assign(new KeyDownAction(), { Key: 'Control' })),
            ok(clickEl(1)),
            ok(Object.assign(clickEl(2), { Modifiers: ['Control', 'Shift'] })),
            ok(Object.assign(new KeyUpAction(), { Key: 'Control' })),
            ok(clickEl(3)),
        ];

        const result = completedResult([step]);
        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps.map(s => s.Action.Modifiers)).toEqual([['Control'], ['Control', 'Shift'], undefined]);
    });

    it('keeps a held key across steps until its KeyUp, and adds it to a key press', () => {
        const hold = new StepRecord();
        hold.StepNumber = 1;
        hold.UrlBefore = 'http://x/app/list';
        hold.ActionResults = [ok(Object.assign(new KeyDownAction(), { Key: 'shift' }))];
        const pick = new StepRecord();
        pick.StepNumber = 2;
        pick.UrlBefore = 'http://x/app/list';
        pick.InteractiveElements = [element(7, 'row', 'Row 7', '#r7')];
        pick.ActionResults = [ok(clickEl(7)), ok(Object.assign(new KeypressAction(), { Key: 'ArrowDown' }))];
        const release = new StepRecord();
        release.StepNumber = 3;
        release.UrlBefore = 'http://x/app/list';
        release.ActionResults = [ok(Object.assign(new KeyUpAction(), { Key: 'Shift' }))];

        const result = completedResult([hold, pick, release]);
        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(2);
        expect(trace.Steps[0].Action.Modifiers).toEqual(['Shift']);
        expect(trace.Steps[1].Action.Key).toBe('Shift+ArrowDown');
    });

    it('refuses a run that types while a modifier key is held', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/form';
        step.InteractiveElements = [element(1, 'textbox', 'Name', '#name')];
        step.ActionResults = [
            ok(Object.assign(new KeyDownAction(), { Key: 'Shift' })),
            ok(Object.assign(new TypeIntoElementAction(), { Index: 1, Text: 'abc' })),
        ];

        const res = IsRecordableRun(completedResult([step]));
        expect(res.recordable).toBe(false);
        expect(res.reason).toContain('while Shift was held');
    });

    it('records a key press with modifiers as one chord', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/form';
        step.UrlAfter = 'http://x/form';
        const selectAll = new KeypressAction(); selectAll.Key = 'a'; selectAll.Modifiers = ['ControlOrMeta'];
        step.ActionResults = [ok(selectAll)];

        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps[0].Action.Key).toBe('ControlOrMeta+a');
    });

    it('drops Wait/Scroll and failed actions', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(0, 'button', 'Save', '#save')];
        step.ActionResults = [ok(new WaitAction()), fail(clickEl(0)), ok(clickEl(0))];
        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        // Wait dropped, failed click dropped → exactly one recorded step.
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action.Method).toBe('click');
    });

    it('adds a navigation postcondition when the step changed URL', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://x/app/home';
        step.UrlAfter = 'http://x/app/data';
        step.InteractiveElements = [element(0, 'link', 'Data', '#d')];
        step.ActionResults = [ok(clickEl(0))];
        const trace = RecordTrace({ result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps[0].Postcondition?.UrlPattern).toBe('http://x/app/data');
    });

    it('normalizes recorded URLs (UUID token) and tokenizes navigate URLs by variable value', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = `http://x/app/record/${UUID}`;
        step.UrlAfter = `http://x/app/record/${UUID}`;
        // Normalization decodes query values (URLSearchParams), and tokenization
        // runs after — so the variable value is the decoded form the driver's
        // substitution actually inserted.
        const nav = new NavigateAction(); nav.Url = 'http://x/app/search?q=Acme%20Corp';
        step.ActionResults = [ok(nav)];
        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            variables: ['company'], variableValues: { company: 'Acme Corp' },
        });
        expect(trace.Steps[0].UrlBefore).toBe('http://x/app/record/{uuid}');
        expect(trace.Steps[0].Action.Url).toBe('http://x/app/search?q=%company%');
    });

    it('tokenizes typed text by variable value', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(0, 'textbox', 'Name', '#n')];
        const type = new TypeIntoElementAction(); type.Index = 0; type.Text = 'Widget-1234';
        step.ActionResults = [ok(type)];
        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            variables: ['recordName'], variableValues: { recordName: 'Widget-1234' },
        });
        expect(trace.Steps[0].Action.Text).toBe('%recordName%');
    });
});

describe('hashGoal (goal freezing)', () => {
    it('is stable and whitespace-insensitive', () => {
        expect(HashGoal('Open the   Data Explorer')).toBe(HashGoal('Open the Data Explorer'));
        expect(HashGoal(' Open the Data Explorer ')).toBe(HashGoal('Open the Data Explorer'));
    });
    it('changes when the goal is reworded', () => {
        expect(HashGoal('Open the Data Explorer')).not.toBe(HashGoal('Close the Data Explorer'));
    });
});

// ─── from trace-keying ───

const GOAL = 'Open the Data Explorer and confirm the heading';

function traceFor(goal: string, buildHash = ''): ComputerUseTrace {
    const t = new ComputerUseTrace();
    t.TestId = 'T1';
    t.GoalHash = HashGoal(goal);
    t.AppBuildHash = buildHash;
    return t;
}

describe('goalMatchesTrace', () => {
    it('matches identical (whitespace-normalized) goals', () => {
        expect(GoalMatchesTrace(traceFor(GOAL), `  ${GOAL}  `)).toBe(true);
    });
    it('does not match a reworded goal', () => {
        expect(GoalMatchesTrace(traceFor(GOAL), 'Close the Data Explorer')).toBe(false);
    });
});

describe('decideReplayTier', () => {
    it('→ llm when there is no trace', () => {
        expect(DecideReplayTier({ trace: null, currentGoal: GOAL }).tier).toBe('llm');
    });

    it('→ llm when the goal was reworded since record', () => {
        const d = DecideReplayTier({ trace: traceFor(GOAL, 'b1'), currentGoal: 'A different goal', currentBuildHash: 'b1' });
        expect(d.tier).toBe('llm');
        expect(d.reason).toContain('goal text changed');
    });

    it('→ llm when the heal rate crossed the demote threshold', () => {
        const d = DecideReplayTier({
            trace: traceFor(GOAL, 'b1'), currentGoal: GOAL, currentBuildHash: 'b1',
            healRate: DEFAULT_HEAL_RATE_DEMOTE_THRESHOLD,
        });
        expect(d.tier).toBe('llm');
        expect(d.reason).toContain('heal rate');
    });

    it('→ replay on an exact build match (goal unchanged, heal rate low)', () => {
        const d = DecideReplayTier({
            trace: traceFor(GOAL, 'build-abc'), currentGoal: GOAL, currentBuildHash: 'build-abc', healRate: 0.1,
        });
        expect(d.tier).toBe('replay');
    });

    it('→ replay-with-heal when the build hash differs', () => {
        const d = DecideReplayTier({
            trace: traceFor(GOAL, 'build-old'), currentGoal: GOAL, currentBuildHash: 'build-new',
        });
        expect(d.tier).toBe('replay-with-heal');
        expect(d.reason).toContain('differs');
    });

    it('→ replay-with-heal (the safe default) when build identity is unavailable', () => {
        const d = DecideReplayTier({ trace: traceFor(GOAL), currentGoal: GOAL });
        expect(d.tier).toBe('replay-with-heal');
        expect(d.reason).toContain('unavailable');
    });

    it('does not demote below the threshold', () => {
        const d = DecideReplayTier({
            trace: traceFor(GOAL, 'b1'), currentGoal: GOAL, currentBuildHash: 'b1',
            healRate: DEFAULT_HEAL_RATE_DEMOTE_THRESHOLD - 0.01,
        });
        expect(d.tier).toBe('replay');
    });
});

describe('IsSpaRootEntryRedirect', () => {
    it('accepts same-origin SPA root redirects such as / -> /app/home/Home', () => {
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/app/home/Home')).toBe(true);
        expect(IsSpaRootEntryRedirect('http://localhost:4201', 'http://localhost:4201/app/home/Home?entity=MJ:%20AI%20Prompts')).toBe(true);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/')).toBe(true);
    });

    it('rejects auth/login/error detours, cross-origin URLs, and non-root recorded patterns', () => {
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/login')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/u/login?state=abc')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/login-error')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/callback')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4201/error')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/', 'http://localhost:4202/app/home/Home')).toBe(false);
        expect(IsSpaRootEntryRedirect('http://localhost:4201/app/data', 'http://localhost:4201/app/home/Home')).toBe(false);
        expect(IsSpaRootEntryRedirect('/app/home', 'http://localhost:4201/app/home/Home')).toBe(false);
    });
});

// ─── from trace-diff ───

function step(method: TraceActionMethod, opts: { role?: string; name?: string; selector?: string; url?: string } = {}): TraceStep {
    const s = new TraceStep();
    s.Action.Method = method;
    s.UrlBefore = opts.url ?? 'http://x/app/home';
    if (opts.role || opts.name || opts.selector) {
        s.Action.Target = Object.assign(new TraceTarget(), { Role: opts.role, Name: opts.name, Selector: opts.selector });
    }
    return s;
}
function trace(steps: TraceStep[]): ComputerUseTrace {
    const t = new ComputerUseTrace();
    t.TestId = 'T1'; t.Steps = steps;
    return t;
}

describe('diffTraces', () => {
    it('reports no drift for semantically identical traces', () => {
        const a = trace([step('click', { role: 'button', name: 'Save', selector: '#save' })]);
        const b = trace([step('click', { role: 'button', name: 'Save', selector: '#save' })]);
        const d = DiffTraces(a, b);
        expect(d.identical).toBe(true);
        expect(d.meaningfulDrift).toBe(0);
        expect(d.summary).toContain('no drift');
    });

    it('classifies a same-role+name selector change as minor selector-drift (not meaningful)', () => {
        const a = trace([step('click', { role: 'button', name: 'Save', selector: '#old' })]);
        const b = trace([step('click', { role: 'button', name: 'Save', selector: '#new' })]);
        const d = DiffTraces(a, b);
        expect(d.identical).toBe(false);
        expect(d.meaningfulDrift).toBe(0);
        expect(d.changedSteps[0].kind).toBe('selector-drift');
        expect(d.summary).toContain('healable');
    });

    it('flags a changed role/name as meaningful target drift', () => {
        const a = trace([step('click', { role: 'button', name: 'Save', selector: '#s' })]);
        const b = trace([step('click', { role: 'button', name: 'Submit', selector: '#s' })]);
        const d = DiffTraces(a, b);
        expect(d.meaningfulDrift).toBe(1);
        expect(d.changedSteps[0].kind).toBe('target-changed');
    });

    it('flags a changed action method as meaningful', () => {
        const a = trace([step('click', { role: 'button', name: 'X', selector: '#s' })]);
        const b = trace([step('type', { role: 'button', name: 'X', selector: '#s' })]);
        expect(DiffTraces(a, b).changedSteps[0].kind).toBe('method-changed');
    });

    it('flags a changed entry URL as meaningful', () => {
        const a = trace([step('click', { role: 'link', name: 'Go', url: 'http://x/app/home' })]);
        const b = trace([step('click', { role: 'link', name: 'Go', url: 'http://x/app/data' })]);
        expect(DiffTraces(a, b).changedSteps[0].kind).toBe('url-changed');
    });

    it('counts added and removed steps as meaningful drift', () => {
        const a = trace([step('click', { role: 'button', name: 'A', selector: '#a' })]);
        const b = trace([
            step('click', { role: 'button', name: 'A', selector: '#a' }),
            step('click', { role: 'button', name: 'B', selector: '#b' }),
        ]);
        const added = DiffTraces(a, b);
        expect(added.addedSteps).toBe(1);
        expect(added.meaningfulDrift).toBe(1);

        const removed = DiffTraces(b, a);
        expect(removed.removedSteps).toBe(1);
        expect(removed.meaningfulDrift).toBe(1);
    });
});

describe('recordTrace secrecy (review #6)', () => {
    const CREDS = { authUsername: 'robert@example.com', authPassword: 'hunter2-correct-horse' };

    it('tokenizes a password that straddles the instruction truncation boundary', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        // compactInstruction cuts at 200 chars. Place the password across the cut:
        // truncating BEFORE tokenizing leaves a fragment of it in the script.
        const pad = 'x'.repeat(190);
        step.ControllerReasoning = `${pad}${CREDS.authPassword} then submit`;
        step.InteractiveElements = [element(0, 'button', 'Submit', '#s')];
        step.ActionResults = [ok(clickEl(0))];

        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            variables: Object.keys(CREDS), variableValues: CREDS,
        });

        const instruction = trace.Steps[0].Instruction;
        expect(instruction).not.toContain('hunter2');
        expect(instruction.length).toBeLessThanOrEqual(200);
    });

    it('tokenizes credentials appearing in URLs and in a target name', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = `http://x/login?login_hint=${CREDS.authUsername}`;
        step.UrlAfter = `http://x/app/home?user=${CREDS.authUsername}`;
        step.InteractiveElements = [element(0, 'button', `Continue as ${CREDS.authUsername}`, '#c')];
        step.ActionResults = [ok(clickEl(0))];

        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            variables: Object.keys(CREDS), variableValues: CREDS,
        });

        const serialized = JSON.stringify(trace);
        expect(serialized).not.toContain('robert@example.com');
        expect(serialized).toContain('%authUsername%');
    });

    it('does not corrupt unrelated text with a short numeric variable value', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.UrlBefore = 'http://localhost:4200/app/home';
        step.InteractiveElements = [element(0, 'link', 'Data', '#d')];
        step.ActionResults = [ok(clickEl(0))];

        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            // The driver stringifies every variable, so a numeric config value arrives
            // as a short string. A blind split/join then rewrites any text containing
            // it: "20" turns the port in ":4200" into ":4%retries%0".
            variables: ['retries'], variableValues: { retries: '20' },
        });

        expect(trace.Steps[0].UrlBefore).toBe('http://localhost:4200/app/home');
        expect(JSON.stringify(trace)).not.toContain('%retries%');
    });

    it('still tokenizes a substantial value, so the length floor does not disable secrecy', () => {
        const step = new StepRecord();
        step.StepNumber = 1;
        step.InteractiveElements = [element(0, 'textbox', 'Password', '#p')];
        const type = new TypeIntoElementAction(); type.Index = 0; type.Text = CREDS.authPassword;
        step.ActionResults = [ok(type)];

        const trace = RecordTrace({
            result: completedResult([step]), testId: 'T1', goal: 'g', recordedAt: RECORDED_AT,
            variables: Object.keys(CREDS), variableValues: CREDS,
        });

        expect(JSON.stringify(trace)).not.toContain('hunter2');
        expect(JSON.stringify(trace)).toContain('%authPassword%');
    });
});
