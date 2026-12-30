import { PNG } from 'pngjs';
import { describe, it, expect, vi } from 'vitest';
import { PlaywrightBrowserAdapter } from '../browser/PlaywrightBrowserAdapter.js';
import { ComputerUseEngine } from '../engine/ComputerUseEngine.js';
import { RunContext } from '../engine/RunContext.js';
import { DistillGoalPostconditions } from '../engine/verdict.js';
import { RunComputerUseParams } from '../types/params.js';
import { ResolveElementByBox, ResolveClickedElement, ResolveElementAtPoint, ResolveElementForClick, IsRecordableRun, RecordTrace } from '../engine/trace.js';
import { ComputerUseResult } from '../types/results.js';
import { StepRecord, JudgeVerdict } from '../types/judge.js';
import {
    ActionExecutionResult,
    BoundingBox,
    BrowserAction,
    ClickAction,
    TypeAction,
    ClickElementAction,
    KeypressAction,
    NavigateAction,
    WaitAction,
    InteractiveElement,
} from '../types/browser.js';

/**
 * Grounding a coordinate click at record time.
 *
 * The controller can emit a coordinate `Click` (x/y + a bounding box) instead of
 * a DOM-grounded `ClickElement`. Recorded as-is, that produces a trace step whose
 * target carries only a box — no selector for `planReplayActions` to act on and no
 * role/name for the healer to re-resolve, so the step is permanently unreplayable
 * AND unhealable. It measured 35 of 270 steps across the MJ suite, poisoning 13 of
 * 25 scripts.
 *
 * The fix costs nothing at replay time: the recorder already holds the step's
 * extracted elements, and each one carries a box alongside its role/name/selector.
 * Hit-testing the click's box against that list recovers the semantic identity that
 * the coordinate action threw away.
 */

const RECORDED_AT = '2026-09-11T10:00:00.000Z';

function box(xMin: number, yMin: number, xMax: number, yMax: number): BoundingBox {
    return Object.assign(new BoundingBox(), { XMin: xMin, YMin: yMin, XMax: xMax, YMax: yMax });
}

function element(index: number, role: string, name: string, selector: string, b?: BoundingBox): InteractiveElement {
    const el = new InteractiveElement();
    el.Index = index; el.Role = role; el.Name = name; el.Selector = selector; el.BoundingBox = b;
    return el;
}

function coordinateClick(b?: BoundingBox): ClickAction {
    const a = new ClickAction();
    a.X = 250; a.Y = 515;
    a.BoundingBox = b;
    return a;
}

function ok(action: BrowserAction): ActionExecutionResult {
    const r = new ActionExecutionResult(action);
    r.Success = true;
    return r;
}

function completedStep(action: BrowserAction, elements: InteractiveElement[]): StepRecord {
    const s = new StepRecord();
    s.StepNumber = 1;
    s.ActionResults = [ok(action)];
    s.InteractiveElements = elements;
    s.Url = 'http://localhost:4200/app/data-explorer/Data';
    s.UrlAfter = 'http://localhost:4200/app/data-explorer/Data';
    return s;
}

function completedResult(steps: StepRecord[]): ComputerUseResult {
    const r = new ComputerUseResult();
    r.Status = 'Completed'; r.Success = true; r.Steps = steps;
    const v = new JudgeVerdict();
    v.Done = true; v.Confidence = 1;
    r.FinalJudgeVerdict = v;
    return r;
}

describe('action targets and end-state observations', () => {
    // Use the first index to catch falsy-index checks, and reuse the same
    // screen rectangle on navigation to expose stale coordinate lookups.
    const bounds = box(141, 490, 390, 544);
    const before = element(0, 'button', 'Close', '#close', bounds);
    before.Scope = 'dialog:Settings';
    const title = element(1, 'heading', 'Settings', '#settings');
    const after = element(0, 'heading', 'Dashboard', '#dashboard', bounds);

    function recordedTarget(step: StepRecord) {
        const result = completedResult([step]);
        expect(IsRecordableRun(result)).toEqual({ recordable: true });
        const trace = RecordTrace({ result, testId: 'modal', goal: 'Close settings', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        return trace.Steps[0].Action.Target;
    }

    it('captures dismissal without mutating the controller snapshot and latches the resulting state', async () => {
        const adapter = new PlaywrightBrowserAdapter();
        const remaining = [element(2, 'heading', 'Dashboard', '#dashboard')];
        vi.spyOn(adapter, 'ExtractInteractiveElements').mockResolvedValue(remaining);
        const engine = new ComputerUseEngine();
        engine.SetBrowserAdapter(adapter);
        const params = new RunComputerUseParams();
        params.ObservationMode = 'structured_only';
        params.ElementGrounding = true;
        params.Checkpoints = [{ Name: 'closed', Assertions: [
            { Kind: 'absent', Target: { Role: 'button', Name: 'Close' } },
            { Kind: 'visible', Target: { Role: 'heading', Name: 'Dashboard' } },
        ] }];
        const context = new RunContext(params);
        const original = [before, title];
        const step = completedStep(new ClickElementAction(), original);

        await engine['capturePostActionObservation'](context, step, step.StepNumber);
        expect(step.InteractiveElements).toBe(original);
        expect(step.InteractiveElements).toEqual([before, title]);
        expect(step.PostActionInteractiveElements).toEqual(remaining);
        expect(recordedTarget(step)).toEqual({
            Role: 'button', Name: 'Close', Selector: '#close', Scope: 'dialog:Settings', BoundingBox: bounds,
        });
        engine['updateCheckpointLatches'](context, step);
        expect(context.CheckpointState.get('closed')?.met).toBe(true);
        expect(DistillGoalPostconditions({ finalStep: step }).filter(p => p.Kind === 'visible'))
            .toMatchObject([{ Target: { Name: 'Dashboard', Selector: '#dashboard' } }]);
    });

    it.each([new ClickElementAction(), coordinateClick(bounds)])('preserves the original $Type target across navigation', action => {
        const link = element(0, 'link', 'Home', '#home', bounds);
        const step = completedStep(action, [link, title]);
        step.UrlAfter = 'http://localhost:4200/dashboard';
        step.PostActionInteractiveElements = [after];
        expect(recordedTarget(step)).toEqual({
            Role: 'link', Name: 'Home', Selector: '#home', BoundingBox: bounds,
        });
        expect(DistillGoalPostconditions({ finalStep: step })).toMatchObject([
            { Kind: 'url', UrlPattern: step.UrlAfter },
            { Kind: 'visible', Target: { Name: 'Dashboard', Selector: '#dashboard' } },
        ]);
    });

    it('distinguishes an empty post-action DOM from an unavailable refresh', async () => {
        const adapter = new PlaywrightBrowserAdapter();
        vi.spyOn(adapter, 'ExtractInteractiveElements').mockRejectedValue(new Error('page closed'));
        const engine = new ComputerUseEngine();
        engine.SetBrowserAdapter(adapter);
        const params = new RunComputerUseParams();
        params.ObservationMode = 'structured_only';
        params.ElementGrounding = true;
        const step = completedStep(new ClickElementAction(), [before, title]);
        await engine['capturePostActionObservation'](new RunContext(params), step, step.StepNumber);
        expect(step.PostActionInteractiveElements).toBeUndefined();
        expect(DistillGoalPostconditions({ finalStep: step }).some(p => p.Target?.Name === 'Settings')).toBe(true);
        step.PostActionInteractiveElements = [];
        expect(DistillGoalPostconditions({ finalStep: step }).some(p => p.Kind === 'visible')).toBe(false);
    });

    it('records a wide control confirmed by the DOM hit even when the point is small relative to the control', () => {
        const step = completedStep(coordinateClick(), [before]);
        step.ActionResults[0].HitSelector = before.Selector;
        step.PostActionInteractiveElements = [];
        expect(recordedTarget(step)?.Selector).toBe(before.Selector);
    });

    it('requires the live fallback to agree with the topmost hit', () => {
        const step = completedStep(coordinateClick(), []);
        step.ActionResults[0].GroundedElement = before;
        step.ActionResults[0].HitSelector = '#overlay';
        expect(IsRecordableRun(completedResult([step])).recordable).toBe(false);
        step.ActionResults[0].HitSelector = before.Selector;
        expect(recordedTarget(step)?.Selector).toBe(before.Selector);
    });

    it('honors an explicit selector even when the supplied coordinates overlap another control', () => {
        const action = coordinateClick(bounds);
        action.Selector = '#other';
        const step = completedStep(action, [before, element(2, 'button', 'Other', '#other')]);
        expect(recordedTarget(step)?.Selector).toBe('#other');
    });
});

describe('resolveElementByBox', () => {
    const target = element(3, 'button', 'Events', '#events-card', box(141, 490, 390, 544));
    const other = element(4, 'button', 'Accounts', '#accounts-card', box(141, 560, 390, 614));

    it('recovers the element the click landed on', () => {
        expect(ResolveElementByBox(box(141, 490, 390, 544), [other, target])?.Name).toBe('Events');
    });

    it('tolerates a slightly shifted box rather than demanding an exact match', () => {
        expect(ResolveElementByBox(box(143, 492, 388, 542), [other, target])?.Name).toBe('Events');
    });

    it('picks the best overlap when several elements intersect the box', () => {
        const wrapper = element(2, 'group', 'Entity cards', '#cards', box(100, 400, 400, 700));
        expect(ResolveElementByBox(box(141, 490, 390, 544), [wrapper, target])?.Name).toBe('Events');
    });

    it('refuses to guess when nothing overlaps enough', () => {
        expect(ResolveElementByBox(box(800, 100, 900, 140), [target, other])).toBeUndefined();
    });

    it('refuses when the click carried no box at all', () => {
        expect(ResolveElementByBox(undefined, [target])).toBeUndefined();
    });

    it('refuses when the elements carry no boxes to test against', () => {
        const boxless = element(3, 'button', 'Events', '#events-card');
        expect(ResolveElementByBox(box(141, 490, 390, 544), [boxless])).toBeUndefined();
    });
});

describe('recordTrace — coordinate clicks', () => {
    it('records a coordinate click with the semantic identity of the element it hit', () => {
        const el = element(3, 'button', 'Events', '#events-card', box(141, 490, 390, 544));
        const trace = RecordTrace({
            result: completedResult([completedStep(coordinateClick(box(141, 490, 390, 544)), [el])]),
            testId: 'T042',
            goal: 'Open the Events entity',
            recordedAt: RECORDED_AT,
        });

        const target = trace.Steps[0].Action.Target;
        expect(target?.Selector).toBe('#events-card');
        expect(target?.Role).toBe('button');
        expect(target?.Name).toBe('Events');
    });
});

describe('isRecordableRun — ungroundable clicks', () => {
    it('refuses a run whose coordinate click cannot be tied to any element', () => {
        // Nothing to replay and nothing to heal from: storing it guarantees a
        // script that dies mid-trajectory on every future run.
        const el = element(3, 'button', 'Events', '#events-card', box(141, 490, 390, 544));
        const result = completedResult([completedStep(coordinateClick(box(800, 100, 900, 140)), [el])]);

        const gate = IsRecordableRun(result);

        expect(gate.recordable).toBe(false);
        expect(gate.reason).toMatch(/click/i);
    });

    it('refuses a run whose type action names no element', () => {
        // A coordinate Type carries no bounding box at all, so unlike a click there
        // is nothing to hit-test — it can never be grounded, replayed, or healed.
        // Four scripts slipped through the click-only gate this way.
        const el = element(3, 'textbox', 'Name', '#name', box(141, 490, 390, 544));
        const typeAction = new TypeAction();
        typeAction.Text = 'hello';
        const result = completedResult([completedStep(typeAction, [el])]);

        const gate = IsRecordableRun(result);

        expect(gate.recordable).toBe(false);
        expect(gate.reason).toMatch(/type/i);
    });

    it('accepts a type action that names its element', () => {
        const el = element(3, 'textbox', 'Name', '#name', box(141, 490, 390, 544));
        const typeAction = new TypeAction();
        typeAction.Text = 'hello';
        typeAction.Selector = '#name';

        expect(IsRecordableRun(completedResult([completedStep(typeAction, [el])])).recordable).toBe(true);
    });

    it('accepts a run whose coordinate click resolves to an element', () => {
        const el = element(3, 'button', 'Events', '#events-card', box(141, 490, 390, 544));
        const result = completedResult([completedStep(coordinateClick(box(141, 490, 390, 544)), [el])]);

        expect(IsRecordableRun(result).recordable).toBe(true);
    });
});

describe('recordTrace — the region an element lives in', () => {
    // Role + name are not always a unique identity: the app launcher lists each
    // app under BOTH a usage-ordered "Recent applications" grid and an
    // alphabetical "All applications" grid. Recording only role/name/selector
    // left replay with a positional path into a grid that reorders between runs,
    // and a heal that could only call the twins ambiguous. The region is the
    // missing discriminator, and it must reach the stored script to be usable.
    function scoped(index: number, name: string, selector: string, scope: string): InteractiveElement {
        const el = element(index, 'link', name, selector, box(0, 0, 10, 10));
        el.Scope = scope;
        return el;
    }

    it('records the region alongside role, name and selector', () => {
        const click = new ClickAction();
        click.X = 5; click.Y = 5; click.BoundingBox = box(0, 0, 10, 10);
        const result = completedResult([
            completedStep(click, [scoped(0, 'AI', '#all-ai', 'group:All applications')]),
        ]);

        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });

        expect(trace.Steps[0].Action.Target?.Scope).toBe('group:All applications');
    });

    it('leaves the region undefined when the element sits in no named region', () => {
        const click = new ClickAction();
        click.X = 5; click.Y = 5; click.BoundingBox = box(0, 0, 10, 10);
        const result = completedResult([
            completedStep(click, [element(0, 'link', 'AI', '#ai', box(0, 0, 10, 10))]),
        ]);

        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });

        expect(trace.Steps[0].Action.Target?.Scope).toBeUndefined();
    });
});

describe('ResolveClickedElement — the element under the click point', () => {
    it('finds a text field that is smaller than the box the model drew around it', () => {
        const composer = element(7, 'textbox', 'Message', '#composer', box(260, 750, 700, 800));
        const click = coordinateClick(box(188, 694, 811, 852));
        expect(ResolveClickedElement(click, [composer])?.Name).toBe('Message');
    });

    it('finds the element under a click that has a point and no box', () => {
        const remove = element(9, 'button', 'Delete', '#del', box(480, 530, 520, 560));
        const click = Object.assign(new ClickAction(), { X: 500, Y: 545 });
        expect(ResolveClickedElement(click, [remove])?.Name).toBe('Delete');
    });

    it('does not take a large row for a click on a small control in it', () => {
        const row = element(5, 'row', 'A2AServer', '#row', box(100, 560, 1100, 620));
        const click = coordinateClick(box(498, 575, 518, 600));
        expect(ResolveClickedElement(click, [row])).toBeUndefined();
    });

    it('takes the smallest element when the click point is in more than one', () => {
        const card = element(5, 'button', 'Card', '#card', box(440, 360, 500, 410));
        const arrow = element(6, 'button', 'Expand', '#arrow', box(446, 370, 470, 404));
        const click = coordinateClick(box(448, 372, 468, 402));
        expect(ResolveClickedElement(click, [card, arrow])?.Name).toBe('Expand');
    });
});

describe('ResolveClickedElement — the element on top at the click point', () => {
    const behind = element(5, 'button', 'View category: Utilities', 'xpath=/html/body[1]/main[1]/button[3]', box(440, 360, 500, 400));
    const click = coordinateClick(box(455, 370, 485, 390));

    it('does not take an element that a popover covers', () => {
        expect(ResolveClickedElement(click, [behind], 'xpath=/html/body[1]/div[2]/label[1]/input[1]')).toBeUndefined();
    });

    it('takes the element when the top element is the element or is inside it', () => {
        expect(ResolveClickedElement(click, [behind], 'xpath=/html/body[1]/main[1]/button[3]')?.Index).toBe(5);
        expect(ResolveClickedElement(click, [behind], 'xpath=/html/body[1]/main[1]/button[3]/span[1]')?.Index).toBe(5);
        expect(ResolveClickedElement(click, [behind], 'xpath=/html/body[1]/main[1]/button[31]')).toBeUndefined();
    });

    it('refuses to record a run whose position click was on a covered element', () => {
        const s = completedStep(click, [behind]);
        s.ActionResults[0].HitSelector = 'xpath=/html/body[1]/div[2]/label[1]/input[1]';
        expect(IsRecordableRun(completedResult([s])).recordable).toBe(false);
    });

    it('records the element when the top element is inside it', () => {
        const s = completedStep(click, [behind]);
        s.ActionResults[0].HitSelector = 'xpath=/html/body[1]/main[1]/button[3]/span[1]';
        const result = completedResult([s]);
        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps[0].Action.Target?.Name).toBe('View category: Utilities');
    });
});

describe('a type action with no element, after a click that gave the focus', () => {
    const field = element(7, 'textbox', 'Message', '#composer', box(260, 750, 700, 800));
    const typed = (): TypeAction => Object.assign(new TypeAction(), { Text: 'hello' });

    it('is recorded as typing into the element that has the focus', () => {
        const click = Object.assign(new ClickElementAction(), { Index: 7 });
        const s = completedStep(click, [field]);
        s.ActionResults.push(ok(typed()));
        const result = completedResult([s]);

        expect(IsRecordableRun(result).recordable).toBe(true);
        const trace = RecordTrace({ result, testId: 'T1', goal: 'g', recordedAt: RECORDED_AT });
        expect(trace.Steps.map(st => st.Action.Method)).toEqual(['click', 'type']);
        expect(trace.Steps[1].Action).toMatchObject({ Text: 'hello' });
        expect(trace.Steps[1].Action.Target).toBeUndefined();
    });

    it('is still refused when no click came before it', () => {
        const result = completedResult([completedStep(typed(), [field])]);
        expect(IsRecordableRun(result).recordable).toBe(false);
    });

    it('is still refused when a navigation came between the click and the typing', () => {
        const click = Object.assign(new ClickElementAction(), { Index: 7 });
        const s = completedStep(click, [field]);
        s.ActionResults.push(ok(Object.assign(new NavigateAction(), { Url: 'http://localhost:4200/app/x' })), ok(typed()));
        expect(IsRecordableRun(completedResult([s])).recordable).toBe(false);
    });
});

describe('live element-at-point & point-in-box grounding for coordinate clicks', () => {
    it('accepts and records a coordinate click grounded via ActionExecutionResult.GroundedElement', () => {
        const click = new ClickAction();
        click.X = 110;
        click.Y = 260;

        const grounded = element(-1, 'treeitem', 'Members', 'xpath=/html/body[1]/nav[1]/div[3]', box(20, 245, 220, 275));
        grounded.Scope = 'navigation:Record Types';

        const actionRes = ok(click);
        actionRes.GroundedElement = grounded;

        const step = new StepRecord();
        step.StepNumber = 5;
        step.ActionResults = [actionRes];
        step.InteractiveElements = []; // Absent from pre-step snapshot — grounded at click time!
        step.Url = 'http://localhost:4200/app/data-explorer/Data';
        step.UrlAfter = 'http://localhost:4200/app/data-explorer/Data/Members';

        const run = completedResult([step]);
        expect(IsRecordableRun(run).recordable).toBe(true);

        const trace = RecordTrace({ result: run, testId: 'T006', goal: 'Open Members', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action.Target?.Selector).toBe('xpath=/html/body[1]/nav[1]/div[3]');
        expect(trace.Steps[0].Action.Target?.Role).toBe('treeitem');
        expect(trace.Steps[0].Action.Target?.Name).toBe('Members');
        expect(trace.Steps[0].Action.Target?.Scope).toBe('navigation:Record Types');
    });

    it('falls back to point-in-box containment against extracted interactive elements when click has no BoundingBox', () => {
        const outer = element(1, 'navigation', 'Sidebar', 'xpath=/html/body[1]/nav[1]', box(0, 0, 260, 720));
        const item = element(2, 'treeitem', 'Members', 'xpath=/html/body[1]/nav[1]/div[2]', box(12, 240, 240, 272));

        const click = new ClickAction();
        click.X = 80;
        click.Y = 255;

        expect(ResolveElementAtPoint(80, 255, [outer, item])?.Name).toBe('Members');
        expect(ResolveElementForClick(click, [outer, item])?.Selector).toBe('xpath=/html/body[1]/nav[1]/div[2]');

        const run = completedResult([completedStep(click, [outer, item])]);
        expect(IsRecordableRun(run).recordable).toBe(true);
    });

    it('still refuses a coordinate click in empty space inside a generic navigation container', () => {
        const nav = element(1, 'navigation', 'Sidebar', 'xpath=/html/body[1]/nav[1]', box(0, 0, 260, 720));
        const click = new ClickAction();
        click.X = 80;
        click.Y = 650;

        expect(ResolveElementAtPoint(80, 650, [nav])).toBeUndefined();
        expect(IsRecordableRun(completedResult([completedStep(click, [nav])])).recordable).toBe(false);
    });
});

describe('no-op ungrounded coordinate clicks (skip when nothing changed)', () => {
    const notNow = element(12, 'button', 'Not now', 'xpath=/html/body[1]/dialog[1]/button[2]', box(570, 644, 660, 680));
    const openData = element(17, 'button', 'Open Data Explorer', 'xpath=/html/body[1]/main[1]/button[1]', box(32, 479, 266, 566));

    function makePngBase64(width: number, height: number, drawBox?: { x: number; y: number; w: number; h: number }): string {
        const png = new PNG({ width, height });
        png.data.fill(255);
        if (drawBox) {
            for (let y = drawBox.y; y < drawBox.y + drawBox.h; y++) {
                for (let x = drawBox.x; x < drawBox.x + drawBox.w; x++) {
                    const idx = (y * width + x) * 4;
                    png.data[idx] = 20;
                    png.data[idx + 1] = 20;
                    png.data[idx + 2] = 20;
                    png.data[idx + 3] = 255;
                }
            }
        }
        return PNG.sync.write(png).toString('base64');
    }

    function noOpCoordStep(stepNumber: number, extraActions: BrowserAction[] = []): StepRecord {
        const s = new StepRecord();
        s.StepNumber = stepNumber;
        s.UrlBefore = 'http://localhost:4200/app/data-explorer/Data';
        s.Url = s.UrlBefore;
        s.UrlAfter = s.UrlBefore;
        s.InteractiveElements = [notNow, openData];
        s.PostActionInteractiveElements = [notNow, openData];
        s.PostActionScreenshotIdentical = true;
        const miss = coordinateClick(box(1500, 150, 1560, 180));
        s.ActionResults = [ok(miss), ...extraActions.map(ok)];
        return s;
    }

    function recoveryClickStep(stepNumber: number): StepRecord {
        const s = new StepRecord();
        s.StepNumber = stepNumber;
        s.UrlBefore = 'http://localhost:4200/app/data-explorer/Data';
        s.Url = s.UrlBefore;
        s.UrlAfter = 'http://localhost:4200/app/data-explorer/Data?open=1';
        s.InteractiveElements = [notNow, openData];
        s.PostActionInteractiveElements = [openData];
        const click = new ClickElementAction();
        click.Index = 12;
        s.ActionResults = [ok(click)];
        return s;
    }

    it('accepts a run and omits an ungrounded coordinate click step when URL, DOM, and screenshot are unchanged', () => {
        const missStep = noOpCoordStep(8);
        const nextStep = recoveryClickStep(9);
        const run = completedResult([missStep, nextStep]);

        expect(IsRecordableRun(run)).toEqual({ recordable: true });
        const trace = RecordTrace({ result: run, testId: 'T167', goal: 'Dismiss modal', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action.Target?.Name).toBe('Not now');
    });

    it('skips a multi-action no-op step when all non-dropped actions are ungrounded clicks and nothing changed', () => {
        const missStep = noOpCoordStep(4, [new WaitAction(), coordinateClick(box(900, 10, 960, 40))]);
        const nextStep = recoveryClickStep(5);
        const run = completedResult([missStep, nextStep]);

        expect(IsRecordableRun(run)).toEqual({ recordable: true });
        const trace = RecordTrace({ result: run, testId: 'T156', goal: 'Dismiss modal', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].Action.Target?.Name).toBe('Not now');
    });

    it('preserves checkpoints confirmed on a skipped no-op click step', () => {
        const missStep = noOpCoordStep(3);
        missStep.CheckpointsConfirmed = ['grid-loaded'];
        const nextStep = recoveryClickStep(4);
        const run = completedResult([missStep, nextStep]);

        expect(IsRecordableRun(run)).toEqual({ recordable: true });
        const trace = RecordTrace({ result: run, testId: 'T078', goal: 'Tour', recordedAt: RECORDED_AT });
        expect(trace.Steps).toHaveLength(1);
        expect(trace.Steps[0].CheckpointsSeen).toEqual(['grid-loaded']);
    });

    it('still refuses an ungrounded coordinate click when URL, DOM, or screenshot changed, or screenshot evidence is missing', () => {
        const urlChanged = noOpCoordStep(8);
        urlChanged.UrlAfter = 'http://localhost:4200/app/data-explorer/Views';
        expect(IsRecordableRun(completedResult([urlChanged, recoveryClickStep(9)])).recordable).toBe(false);

        const domChanged = noOpCoordStep(8);
        domChanged.PostActionInteractiveElements = [openData];
        expect(IsRecordableRun(completedResult([domChanged, recoveryClickStep(9)])).recordable).toBe(false);

        const visualChanged = noOpCoordStep(8);
        visualChanged.PostActionScreenshotIdentical = false;
        expect(IsRecordableRun(completedResult([visualChanged, recoveryClickStep(9)])).recordable).toBe(false);

        const missingScreenshotComparison = noOpCoordStep(8);
        missingScreenshotComparison.PostActionScreenshotIdentical = undefined;
        expect(IsRecordableRun(completedResult([missingScreenshotComparison, recoveryClickStep(9)])).recordable).toBe(false);
    });

    it('still refuses when a step mixes an ungrounded coordinate click with another recordable action', () => {
        const clickEl = new ClickElementAction();
        clickEl.Index = 12;
        const mixed = noOpCoordStep(8, [clickEl]);
        expect(IsRecordableRun(completedResult([mixed])).recordable).toBe(false);
    });

    it('clears focusKnown after skipping a no-op click so a following ungrounded Type is still refused', () => {
        const focusStep = new StepRecord();
        focusStep.StepNumber = 1;
        const input = element(1, 'textbox', 'Filter', '#filter', box(10, 10, 200, 40));
        focusStep.InteractiveElements = [input];
        const focusClick = new ClickElementAction();
        focusClick.Index = 1;
        focusStep.ActionResults = [ok(focusClick)];

        const missStep = noOpCoordStep(2);

        const typeStep = new StepRecord();
        typeStep.StepNumber = 3;
        typeStep.InteractiveElements = [input];
        const ungroundedType = new TypeAction();
        ungroundedType.Text = 'Castillo';
        typeStep.ActionResults = [ok(ungroundedType)];

        expect(IsRecordableRun(completedResult([focusStep, missStep, typeStep])).recordable).toBe(false);
    });

    it('refuses Keypress after a skipped no-op click until a recorded action re-establishes focus', () => {
        const input = element(1, 'textbox', 'Filter', '#filter', box(10, 10, 200, 40));
        const focusStep = new StepRecord();
        focusStep.StepNumber = 1;
        focusStep.InteractiveElements = [input];
        const focusClick = new ClickElementAction();
        focusClick.Index = 1;
        focusStep.ActionResults = [ok(focusClick)];

        const missStep = noOpCoordStep(2);

        const keypressStep = new StepRecord();
        keypressStep.StepNumber = 3;
        keypressStep.InteractiveElements = [input];
        const enter = new KeypressAction();
        enter.Key = 'Enter';
        keypressStep.ActionResults = [ok(enter)];

        // Keypress right after a skipped click is refused (focus may have moved)
        expect(IsRecordableRun(completedResult([focusStep, missStep, keypressStep])).recordable).toBe(false);

        // Once a recorded action re-establishes focus, a subsequent Keypress is allowed again
        const refocusStep = new StepRecord();
        refocusStep.StepNumber = 3;
        refocusStep.InteractiveElements = [input];
        const refocusClick = new ClickElementAction();
        refocusClick.Index = 1;
        refocusStep.ActionResults = [ok(refocusClick)];

        const keypressAfterRefocus = new StepRecord();
        keypressAfterRefocus.StepNumber = 4;
        keypressAfterRefocus.InteractiveElements = [input];
        keypressAfterRefocus.ActionResults = [ok(enter)];

        expect(IsRecordableRun(completedResult([focusStep, missStep, refocusStep, keypressAfterRefocus])).recordable).toBe(true);
    });

    it('detects small visible pixel changes (e.g. 140x80 box on 1280x720) and missing pre-action screenshots in capturePostActionObservation', async () => {
        const basePng = makePngBase64(1280, 720);
        const smallBoxPng = makePngBase64(1280, 720, { x: 200, y: 150, w: 140, h: 80 });

        const runCapture = async (preScreenshot: string, postScreenshot: string): Promise<StepRecord> => {
            const adapter = new PlaywrightBrowserAdapter();
            vi.spyOn(adapter, 'ExtractInteractiveElements').mockResolvedValue([notNow]);
            vi.spyOn(adapter, 'CaptureScreenshot').mockResolvedValue(postScreenshot);
            const engine = new ComputerUseEngine();
            engine.SetBrowserAdapter(adapter);
            const params = new RunComputerUseParams();
            params.ElementGrounding = true;
            const context = new RunContext(params);

            const step = new StepRecord();
            step.StepNumber = 1;
            step.UrlBefore = 'http://localhost:4200/app/data';
            step.Url = step.UrlBefore;
            step.UrlAfter = step.UrlBefore;
            step.Screenshot = preScreenshot;
            step.InteractiveElements = [notNow];
            step.ActionResults = [ok(coordinateClick(box(1500, 150, 1560, 180)))];

            await engine['capturePostActionObservation'](context, step, 1);
            return step;
        };

        // 1. Small 140x80 visible change must mark PostActionScreenshotIdentical = false and refuse recording
        const changedStep = await runCapture(basePng, smallBoxPng);
        expect(changedStep.PostActionScreenshotIdentical).toBe(false);
        expect(IsRecordableRun(completedResult([changedStep, recoveryClickStep(2)])).recordable).toBe(false);

        // 2. Missing pre-action screenshot must fail closed (PostActionScreenshotIdentical = false)
        const missingPreStep = await runCapture('', basePng);
        expect(missingPreStep.PostActionScreenshotIdentical).toBe(false);
        expect(IsRecordableRun(completedResult([missingPreStep, recoveryClickStep(2)])).recordable).toBe(false);

        // 3. Pixel-identical pre and post frames mark PostActionScreenshotIdentical = true and allow skipping
        const identicalStep = await runCapture(basePng, basePng);
        expect(identicalStep.PostActionScreenshotIdentical).toBe(true);
        expect(IsRecordableRun(completedResult([identicalStep, recoveryClickStep(2)])).recordable).toBe(true);
    });

    it('keeps trace.ts browser-safe with no transitive pngjs or Node-builtin imports', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { fileURLToPath } = await import('node:url');
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const visited = new Set<string>();
        const queue = [path.join(root, 'engine/trace.ts')];
        const forbidden: string[] = [];

        while (queue.length > 0) {
            const file = queue.pop()!;
            if (visited.has(file) || !fs.existsSync(file)) continue;
            visited.add(file);
            const src = fs.readFileSync(file, 'utf8');
            for (const m of src.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?from\s+['"]([^'"]+)['"]/gm)) {
                const spec = m[1];
                if (spec === 'pngjs' || spec.startsWith('node:') || spec === 'zlib' || spec === 'fs') {
                    forbidden.push(`${path.relative(root, file)} -> ${spec}`);
                } else if (spec.startsWith('.')) {
                    const resolved = path.resolve(path.dirname(file), spec.replace(/\.js$/, '.ts'));
                    queue.push(resolved);
                }
            }
        }
        expect(forbidden).toEqual([]);
    });
});
