import { describe, it, expect } from 'vitest';
import {
    PlanReplayActions,
    SubstituteVariables,
    EvaluatePrecondition,
    EvaluatePostcondition,
    TargetSelector,
    ReresolveTarget,
    ShouldAcceptHeal,
    IsSelectorHealable,
    EntryUrlMatches,
    ExitUrlMatches,
    SiteRootRedirectTarget,
    ClassifyTargetIdentity,
    DescribeReplayedStep,
    PRECONDITION_TARGET_MISSING,
    DEFAULT_HEAL_CONFIDENCE_THRESHOLD,
} from '../engine/replay.js';
import { TraceStep, TraceAction, TraceTarget, StepPrecondition, StepPostcondition } from '../types/trace.js';
import { InteractiveElement, BoundingBox, TypeAction, KeypressAction, ClickAction } from '../types/browser.js';

// ─── from replay-step ───

function step(action: Partial<TraceAction>): TraceStep {
    const s = new TraceStep();
    Object.assign(s.Action, action);
    return s;
}
function withTarget(action: Partial<TraceAction>, selector?: string): TraceStep {
    const s = step(action);
    const t = new TraceTarget();
    t.Selector = selector;
    s.Action.Target = t;
    return s;
}

describe('substituteVariables', () => {
    it('replaces %name% with the provided value', () => {
        expect(SubstituteVariables('Create %recordName% now', { recordName: 'Acme' })).toBe('Create Acme now');
    });
    it('leaves unknown placeholders intact', () => {
        expect(SubstituteVariables('Hello %missing%', { other: 'x' })).toBe('Hello %missing%');
    });
    it('passes undefined through', () => {
        expect(SubstituteVariables(undefined, {})).toBeUndefined();
    });
});

describe('planReplayActions', () => {
    it('rehydrates a selector click', () => {
        const [a] = PlanReplayActions(withTarget({ Method: 'click', Button: 'left', ClickCount: 2 }, '#save'));
        expect(a.Type).toBe('Click');
        expect((a as { Selector?: string }).Selector).toBe('#save');
        expect((a as { ClickCount: number }).ClickCount).toBe(2);
    });

    it('holds the recorded modifier keys during a replayed click', () => {
        const [a] = PlanReplayActions(withTarget({ Method: 'click', Button: 'left', ClickCount: 1, Modifiers: ['ControlOrMeta', 'Shift'] }, '#queries'));
        expect(a).toBeInstanceOf(ClickAction);
        expect((a as ClickAction).Modifiers).toEqual(['ControlOrMeta', 'Shift']);
    });

    it('plans a type step that replaces the field content, as the recorded run did', () => {
        const [a] = PlanReplayActions(withTarget({ Method: 'type', Text: '' }, '#search'));
        expect(a.Type).toBe('Type');
        expect((a as TypeAction).ReplaceContent).toBe(true);
        expect((a as TypeAction).Text).toBe('');
    });

    it('replays a recorded scroll with its delta and its point', () => {
        const [a] = PlanReplayActions(step({ Method: 'scroll', DeltaX: 0, DeltaY: -500, PointX: 400, PointY: 300 }));
        expect(a).toMatchObject({ Type: 'Scroll', DeltaX: 0, DeltaY: -500, X: 400, Y: 300 });
    });

    it('replays a recorded dropdown selection on the recorded dropdown', () => {
        const [a] = PlanReplayActions(withTarget({ Method: 'select', Text: 'Entity Permissions' }, '#domain'));
        expect(a).toMatchObject({ Type: 'SelectOption', Selector: '#domain', Option: 'Entity Permissions' });
    });

    it('replays a recorded hover on the recorded element', () => {
        const [a] = PlanReplayActions(withTarget({ Method: 'hover' }, '#row'));
        expect(a).toMatchObject({ Type: 'HoverElement', Selector: '#row' });
    });

    it('returns [] for a hover with no recorded selector (heal territory)', () => {
        expect(PlanReplayActions(step({ Method: 'hover' }))).toEqual([]);
    });

    it('replays typing into the focused element as keyboard typing with no selector', () => {
        const actions = PlanReplayActions(step({ Method: 'type', Text: 'hello' }));
        expect(actions).toHaveLength(1);
        expect(actions[0]).toMatchObject({ Type: 'Type', Text: 'hello' });
        expect((actions[0] as TypeAction).Selector).toBeUndefined();
    });

    it('returns [] for a click with no recorded selector (heal territory)', () => {
        expect(PlanReplayActions(step({ Method: 'click' }))).toEqual([]);
    });

    it('rehydrates a type + Enter into two actions, substituting variables', () => {
        const s = withTarget({ Method: 'type', Text: 'Name-%recordName%', PressEnter: true }, '#name');
        const actions = PlanReplayActions(s, { recordName: '42' });
        expect(actions.map(a => a.Type)).toEqual(['Type', 'Keypress']);
        expect((actions[0] as { Text: string }).Text).toBe('Name-42');
        expect((actions[1] as { Key: string }).Key).toBe('Enter');
    });

    it('rehydrates navigate with variable substitution', () => {
        const [a] = PlanReplayActions(step({ Method: 'navigate', Url: 'http://x/s?q=%company%' }), { company: 'Acme' });
        expect(a.Type).toBe('Navigate');
        expect((a as { Url: string }).Url).toBe('http://x/s?q=Acme');
    });

    it('rehydrates keypress / goBack / refresh', () => {
        expect(PlanReplayActions(step({ Method: 'keypress', Key: 'Escape' }))[0].Type).toBe('Keypress');
        expect(PlanReplayActions(step({ Method: 'goBack' }))[0].Type).toBe('GoBack');
        expect(PlanReplayActions(step({ Method: 'refresh' }))[0].Type).toBe('Refresh');
    });

    it('reports the target selector for a step', () => {
        expect(TargetSelector(withTarget({ Method: 'click' }, '#x'))).toBe('#x');
        expect(TargetSelector(step({ Method: 'keypress', Key: 'Enter' }))).toBeUndefined();
    });
});

describe('evaluatePrecondition (fail-fast)', () => {
    const pre = (o: Partial<StepPrecondition>): StepPrecondition => Object.assign(new StepPrecondition(), o);

    it('fails when a URL pattern does not match', () => {
        const r = EvaluatePrecondition(pre({ UrlPattern: '/app/data', WaitForTarget: false }),
            { urlMatched: false, targetVisible: false, targetChecked: false });
        expect(r.pass).toBe(false);
    });

    it('fails when the required target never became visible', () => {
        const r = EvaluatePrecondition(pre({ WaitForTarget: true }),
            { urlMatched: true, targetVisible: false, targetChecked: true });
        expect(r.pass).toBe(false);
        expect(r.reason).toContain('never became');
    });

    it('passes when URL matches and target is visible', () => {
        const r = EvaluatePrecondition(pre({ UrlPattern: '/app/data', WaitForTarget: true }),
            { urlMatched: true, targetVisible: true, targetChecked: true });
        expect(r.pass).toBe(true);
    });
});

describe('URL guard diagnostics', () => {
    // A divergence reading "post-action URL does not match expected pattern" says
    // nothing about WHICH url was seen, so every investigation needs another full
    // run with instrumentation. The two urls are the whole finding: naming them
    // distinguishes app drift from a state-dependent recording at a glance.
    it('names both the expected pattern and the url actually observed (postcondition)', () => {
        const post = Object.assign(new StepPostcondition(), { UrlPattern: '/app/actions/Overview' });
        const r = EvaluatePostcondition(post, {
            urlMatched: false, expectVisibleOk: true, expectChecked: false,
            url: 'http://localhost:4200/app/actions/Monitor',
        });
        expect(r.reason).toContain('/app/actions/Overview');
        expect(r.reason).toContain('http://localhost:4200/app/actions/Monitor');
    });

    it('names both urls on an entry-url mismatch (precondition)', () => {
        const r = EvaluatePrecondition(
            Object.assign(new StepPrecondition(), { UrlPattern: '/app/data', WaitForTarget: false }),
            { urlMatched: false, targetVisible: false, targetChecked: false, url: 'http://localhost:4200/app/home/Home' },
        );
        expect(r.reason).toContain('/app/data');
        expect(r.reason).toContain('http://localhost:4200/app/home/Home');
    });

    it('stays readable when no observed url was supplied', () => {
        const post = Object.assign(new StepPostcondition(), { UrlPattern: '/app/data' });
        const r = EvaluatePostcondition(post, { urlMatched: false, expectVisibleOk: true, expectChecked: false });
        expect(r.pass).toBe(false);
        expect(r.reason).toContain('/app/data');
    });
});

describe('evaluatePostcondition', () => {
    it('passes when no postcondition recorded', () => {
        expect(EvaluatePostcondition(undefined, { urlMatched: false, expectVisibleOk: false, expectChecked: false }).pass).toBe(true);
    });
    it('fails on URL mismatch', () => {
        const post = Object.assign(new StepPostcondition(), { UrlPattern: '/app/data' });
        expect(EvaluatePostcondition(post, { urlMatched: false, expectVisibleOk: true, expectChecked: false }).pass).toBe(false);
    });
    it('fails when an expected element is not visible', () => {
        const post = new StepPostcondition();
        post.ExpectVisible = Object.assign(new TraceTarget(), { Selector: '#heading' });
        expect(EvaluatePostcondition(post, { urlMatched: true, expectVisibleOk: false, expectChecked: true }).pass).toBe(false);
    });
});

// ─── from heal-decision ───

function el(index: number, role: string, name: string, selector: string): InteractiveElement {
    const e = new InteractiveElement();
    e.Index = index; e.Role = role; e.Name = name; e.Selector = selector;
    return e;
}
function target(role?: string, name?: string): TraceTarget {
    const t = new TraceTarget();
    t.Role = role; t.Name = name;
    return t;
}

describe('reresolveTarget', () => {
    it('confidently re-resolves a unique role+name match (element moved)', () => {
        const r = ReresolveTarget(target('button', 'Save'), [
            el(0, 'link', 'Home', '#home'),
            el(1, 'button', 'Save', '#save-new'),
        ]);
        expect(r.confidence).toBeGreaterThanOrEqual(DEFAULT_HEAL_CONFIDENCE_THRESHOLD);
        expect(r.selector).toBe('#save-new');
    });

    it('is ambiguous (below the gate) when multiple elements match role+name', () => {
        const r = ReresolveTarget(target('button', 'Save'), [
            el(0, 'button', 'Save', '#a'),
            el(1, 'button', 'Save', '#b'),
        ]);
        expect(ShouldAcceptHeal(r.confidence)).toBe(false);
        expect(r.reason).toContain('ambiguous');
    });

    it('falls back to a unique name-substring match at threshold confidence', () => {
        const r = ReresolveTarget(target(undefined, 'Save'), [
            el(0, 'button', 'Save Record', '#save'),
            el(1, 'link', 'Cancel', '#cancel'),
        ]);
        expect(r.selector).toBe('#save');
        expect(r.confidence).toBe(0.6);
    });

    it('returns zero confidence when nothing matches', () => {
        const r = ReresolveTarget(target('button', 'Delete'), [el(0, 'link', 'Home', '#home')]);
        expect(r.confidence).toBe(0);
        expect(r.selector).toBeUndefined();
    });

    it('returns zero confidence when the recorded target has no role/name', () => {
        expect(ReresolveTarget(new TraceTarget(), [el(0, 'button', 'Save', '#s')]).confidence).toBe(0);
    });
});

describe('shouldAcceptHeal (mabl gate)', () => {
    it('accepts at/above threshold, rejects below', () => {
        expect(ShouldAcceptHeal(0.9)).toBe(true);
        expect(ShouldAcceptHeal(DEFAULT_HEAL_CONFIDENCE_THRESHOLD)).toBe(true);
        expect(ShouldAcceptHeal(0.3)).toBe(false);
    });
});

describe('isSelectorHealable (flow-vs-selector drift)', () => {
    // These are the reason strings the engine actually builds, not paraphrases:
    // `precondition — ${evaluatePrecondition().reason}` and `action ${Type} failed — …`.
    const targetMissing = `precondition — ${PRECONDITION_TARGET_MISSING}`;
    const wrongPage = 'precondition — entry URL does not match (recorded /app/data, live /app/home)';

    it('treats a missing target as selector-healable — the element moved', () => {
        expect(IsSelectorHealable(targetMissing)).toBe(true);
    });

    it('treats a failed action as selector-healable', () => {
        expect(IsSelectorHealable('action Click failed — not found')).toBe(true);
        expect(IsSelectorHealable('action Type failed — element detached')).toBe(true);
    });

    it('treats postcondition (flow) divergence as NOT selector-healable', () => {
        expect(IsSelectorHealable('postcondition — URL mismatch')).toBe(false);
    });

    it('treats a URL-precondition failure as flow drift, NOT selector drift', () => {
        // Being on the wrong page is not a moved selector. Healing it clicks a
        // same-named button on whatever page the run actually landed on, and the
        // run reports Completed from somewhere it was never meant to be.
        expect(IsSelectorHealable(wrongPage)).toBe(false);
    });

    it('fails closed on a reason it does not recognise', () => {
        // The predicate is an allowlist precisely so a divergence reason added later
        // is not healable by default. An exclusion list leaks every new string.
        expect(IsSelectorHealable('no replayable action (missing recorded selector)')).toBe(false);
        expect(IsSelectorHealable('some future divergence nobody has written yet')).toBe(false);
        expect(IsSelectorHealable('')).toBe(false);
    });
});

// ─── ambiguity resolved by recorded geometry ───

function box(xMin: number, yMin: number, xMax: number, yMax: number): BoundingBox {
    return Object.assign(new BoundingBox(), { XMin: xMin, YMin: yMin, XMax: xMax, YMax: yMax });
}
function elBox(index: number, role: string, name: string, selector: string, b: BoundingBox): InteractiveElement {
    const e = el(index, role, name, selector);
    e.BoundingBox = b;
    return e;
}
function targetAt(role: string, name: string, b: BoundingBox): TraceTarget {
    const t = target(role, name);
    t.BoundingBox = b;
    return t;
}

describe('reresolveTarget — ambiguous role+name disambiguated by recorded box', () => {
    // The app launcher renders every app TWICE (a MRU-ordered "Recent
    // applications" grid and an alphabetical "All applications" grid), so the
    // recorded link "AI" always has an identical twin and role+name alone is
    // ambiguous. Declining the heal there is the worst option available: the
    // caller then clicks the recorded absolute XPath, which is precisely the
    // thing the MRU reorder invalidated. The recorded box says which of the
    // equally-named candidates the run actually clicked.
    it('picks the candidate whose box overlaps the recorded one', () => {
        const r = ReresolveTarget(targetAt('link', 'AI', box(300, 100, 400, 160)), [
            elBox(0, 'link', 'AI', '#recent-ai', box(0, 100, 100, 160)),
            elBox(1, 'link', 'AI', '#all-ai', box(300, 100, 400, 160)),
        ]);
        expect(r.selector).toBe('#all-ai');
        expect(ShouldAcceptHeal(r.confidence)).toBe(true);
    });

    it('ranks below a unique role+name match', () => {
        const ambiguous = ReresolveTarget(targetAt('link', 'AI', box(0, 0, 10, 10)), [
            elBox(0, 'link', 'AI', '#a', box(0, 0, 10, 10)),
            elBox(1, 'link', 'AI', '#b', box(50, 50, 60, 60)),
        ]);
        const unique = ReresolveTarget(target('link', 'AI'), [el(0, 'link', 'AI', '#a')]);
        expect(ambiguous.confidence).toBeLessThan(unique.confidence);
    });

    it('stays ambiguous when the recorded target carries no box', () => {
        const r = ReresolveTarget(target('link', 'AI'), [
            elBox(0, 'link', 'AI', '#a', box(0, 0, 10, 10)),
            elBox(1, 'link', 'AI', '#b', box(50, 50, 60, 60)),
        ]);
        expect(ShouldAcceptHeal(r.confidence)).toBe(false);
        expect(r.reason).toContain('ambiguous');
    });

    it('stays ambiguous when the recorded box overlaps no candidate', () => {
        // Geometry that matches nothing is not evidence — a full relayout must
        // escalate, not pick whichever twin happens to sit nearest the origin.
        const r = ReresolveTarget(targetAt('link', 'AI', box(900, 900, 950, 950)), [
            elBox(0, 'link', 'AI', '#a', box(0, 0, 10, 10)),
            elBox(1, 'link', 'AI', '#b', box(50, 50, 60, 60)),
        ]);
        expect(ShouldAcceptHeal(r.confidence)).toBe(false);
        expect(r.reason).toContain('ambiguous');
    });
});

// ─── ambiguity resolved by semantic region ───

function elScoped(index: number, role: string, name: string, selector: string, scope: string): InteractiveElement {
    const e = el(index, role, name, selector);
    e.Scope = scope;
    return e;
}
function targetScoped(role: string, name: string, scope: string): TraceTarget {
    const t = target(role, name);
    t.Scope = scope;
    return t;
}

describe('reresolveTarget — ambiguous role+name narrowed by recorded region', () => {
    // Position is geometry and goes stale on any relayout; the region an element
    // lives in is semantic and survives both reordering AND relayout. The launcher
    // lists each app under BOTH "Recent applications" (usage-ordered) and "All
    // applications" — same role, same name, different meaning of *where*.
    it('picks the twin that lives in the recorded region', () => {
        const r = ReresolveTarget(targetScoped('link', 'AI', 'group:All applications'), [
            elScoped(0, 'link', 'AI', '#recent-ai', 'group:Recent applications'),
            elScoped(1, 'link', 'AI', '#all-ai', 'group:All applications'),
        ]);
        expect(r.selector).toBe('#all-ai');
        expect(r.confidence).toBe(0.9);   // a region-unique match is as good as a globally unique one
    });

    it('outranks the positional tiebreak — semantics beat geometry', () => {
        // The recorded box now sits over the WRONG twin (the grid reordered).
        // Region must win, or the heal re-points to whatever moved into that spot.
        const recorded = targetScoped('link', 'AI', 'group:All applications');
        recorded.BoundingBox = box(0, 100, 100, 160);
        const inRecent = elScoped(0, 'link', 'AI', '#recent-ai', 'group:Recent applications');
        inRecent.BoundingBox = box(0, 100, 100, 160);
        const inAll = elScoped(1, 'link', 'AI', '#all-ai', 'group:All applications');
        inAll.BoundingBox = box(300, 100, 400, 160);

        expect(ReresolveTarget(recorded, [inRecent, inAll]).selector).toBe('#all-ai');
    });

    it('ignores a region that matches nothing — a renamed region is not evidence', () => {
        const r = ReresolveTarget(targetScoped('button', 'Save', 'group:Gone'), [
            el(0, 'button', 'Save', '#save'),
        ]);
        expect(r.selector).toBe('#save');
    });

    it('leaves recordings without a region exactly as they were', () => {
        const r = ReresolveTarget(target('link', 'AI'), [
            elScoped(0, 'link', 'AI', '#a', 'group:Recent applications'),
            elScoped(1, 'link', 'AI', '#b', 'group:All applications'),
        ]);
        expect(ShouldAcceptHeal(r.confidence)).toBe(false);
        expect(r.reason).toContain('ambiguous');
    });
});

describe('ExitUrlMatches', () => {
    function exitStep(entry: string, exit: string): TraceStep {
        const s = step({ Method: 'click' });
        s.Precondition.UrlPattern = entry;
        s.Postcondition = Object.assign(new StepPostcondition(), { UrlPattern: exit });
        return s;
    }

    it('passes when the live URL matches the recorded end URL', () => {
        expect(ExitUrlMatches(exitStep('http://localhost:4200/app/a', 'http://localhost:4200/app/b'), 'http://localhost:4200/app/b')).toBe(true);
    });

    it('passes on the site root when the step was recorded from the site root', () => {
        expect(ExitUrlMatches(exitStep('http://localhost:4200/', 'http://localhost:4200/app/home/Home'), 'http://localhost:4200/')).toBe(true);
    });

    it('fails on the site root when the step was recorded from another page', () => {
        expect(ExitUrlMatches(exitStep('http://localhost:4200/app/a', 'http://localhost:4200/app/b'), 'http://localhost:4200/')).toBe(false);
    });

    it('fails on a page that is neither the end URL nor the site root', () => {
        expect(ExitUrlMatches(exitStep('http://localhost:4200/', 'http://localhost:4200/app/home/Home'), 'http://localhost:4200/app/other')).toBe(false);
    });
});

describe('SiteRootRedirectTarget', () => {
    function rootStep(method: TraceAction['Method'], entry: string, exit?: string): TraceStep {
        const s = step({ Method: method });
        s.Precondition.UrlPattern = entry;
        if (exit) {
            s.Postcondition = Object.assign(new StepPostcondition(), { UrlPattern: exit });
        }
        return s;
    }

    it('gives the recorded end URL for a click recorded from the site root while the app is on the site root', () => {
        const s = rootStep('click', 'http://localhost:4200/', 'http://localhost:4200/app/home/Home');
        expect(SiteRootRedirectTarget(s, 'http://localhost:4200/')).toBe('http://localhost:4200/app/home/Home');
    });

    it('gives nothing when the app has left the site root', () => {
        const s = rootStep('click', 'http://localhost:4200/', 'http://localhost:4200/app/home/Home');
        expect(SiteRootRedirectTarget(s, 'http://localhost:4200/app/home/Home')).toBeUndefined();
    });

    it('gives nothing for a navigate step', () => {
        const s = rootStep('navigate', 'http://localhost:4200/', 'http://localhost:4200/app/home/Home');
        expect(SiteRootRedirectTarget(s, 'http://localhost:4200/')).toBeUndefined();
    });

    it('gives nothing for a step recorded from another page', () => {
        const s = rootStep('click', 'http://localhost:4200/app/a', 'http://localhost:4200/app/b');
        expect(SiteRootRedirectTarget(s, 'http://localhost:4200/')).toBeUndefined();
    });

    it('gives nothing when the step ended on the site root', () => {
        const s = rootStep('click', 'http://localhost:4200/', 'http://localhost:4200/');
        expect(SiteRootRedirectTarget(s, 'http://localhost:4200/')).toBeUndefined();
    });
});

describe('EntryUrlMatches', () => {
    function entryStep(method: TraceAction['Method'], urlPattern?: string): TraceStep {
        const s = step({ Method: method });
        s.Precondition.UrlPattern = urlPattern;
        return s;
    }

    it('passes when the live URL matches the recorded pattern', () => {
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200/app/testing'), 'http://localhost:4200/app/testing')).toBe(true);
    });

    it('passes a navigate step from any page', () => {
        expect(EntryUrlMatches(entryStep('navigate', 'http://localhost:4200/'), 'http://localhost:4200/app/home/Home')).toBe(true);
    });

    it('passes when the recorded page is the site root and the live page is on the same origin', () => {
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200/'), 'http://localhost:4200/app/home/Home')).toBe(true);
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200'), 'http://localhost:4200/app/home/Home')).toBe(true);
    });

    it('fails when the recorded page is the site root and the live page is on another origin', () => {
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200/'), 'https://login.example.com/u/login')).toBe(false);
    });

    it('fails when a click step is on a different page that is not the site root', () => {
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200/app/testing'), 'http://localhost:4200/')).toBe(false);
        expect(EntryUrlMatches(entryStep('click', 'http://localhost:4200/app/testing'), 'http://localhost:4200/app/home/Home')).toBe(false);
    });

    it('passes when the live page is already the page where the step ends, for a step that names its element', () => {
        const s = step({ Method: 'click', Target: Object.assign(new TraceTarget(), { Role: 'button', Name: 'Add Favorite' }) });
        s.Precondition.UrlPattern = 'http://localhost:4200/app/data-explorer/Data?entity=People';
        s.Postcondition = Object.assign(new StepPostcondition(), { UrlPattern: 'http://localhost:4200/app/data-explorer/record/People/ID%7C{uuid}' });
        const live = 'http://localhost:4200/app/data-explorer/record/People/ID%7CCCFA1913-AF56-545A-B63A-3916FFA4318B';
        expect(EntryUrlMatches(s, live)).toBe(true);
    });

    it('passes on the site root for a step that names its element, because the app can send a deep link there to log in', () => {
        const s = entryStep('click', 'http://localhost:4200/app/Admin');
        s.Action.Target = Object.assign(new TraceTarget(), { Selector: '#login', Role: 'button', Name: 'Log in' });
        expect(EntryUrlMatches(s, 'http://localhost:4200/')).toBe(true);
        expect(EntryUrlMatches(s, 'http://localhost:4200/app/home/Home')).toBe(false);
        expect(EntryUrlMatches(s, 'https://login.example.com/')).toBe(false);
    });

    it('passes when no pattern was recorded', () => {
        expect(EntryUrlMatches(entryStep('click'), 'http://localhost:4200/anything')).toBe(true);
    });
});

describe('ClassifyTargetIdentity', () => {
    function recorded(role: string, name: string, selector = '#t'): TraceTarget {
        return Object.assign(new TraceTarget(), { Role: role, Name: name, Selector: selector });
    }
    function live(role: string, name: string, selector = '#t'): InteractiveElement {
        return Object.assign(new InteractiveElement(), { Index: 0, Role: role, Name: name, Selector: selector });
    }

    it('is confirmed when the element at the recorded selector has the recorded role and name', () => {
        expect(ClassifyTargetIdentity(recorded('button', 'Save'), [live('button', ' save ')])).toBe('confirmed');
    });

    it('is absent when no perceived element has the recorded selector', () => {
        expect(ClassifyTargetIdentity(recorded('button', 'Save'), [live('button', 'Save', '#other')])).toBe('absent');
    });

    it('is different when the role does not match', () => {
        expect(ClassifyTargetIdentity(recorded('button', 'Save'), [live('link', 'Save')])).toBe('different');
    });

    it('is different when the name has little in common with the recorded name', () => {
        const a = 'Standards Committee — Q4 2015 meeting\nOct 13, 2015\nOct 14, 2015\nInPerson\nScheduled';
        const b = 'Membership & Outreach Committee — Q2 2021 meeting\nApr 19, 2021\nApr 19, 2021\nVirtual\nCompleted';
        expect(ClassifyTargetIdentity(recorded('row', a), [live('row', b)])).toBe('different');
    });

    it.each([
        ['12/26/2026, 11:30:00 PM', '12/27/2026, 12:30:00 AM'],
        ['12/26/2026, 11:30 PM', '12/27/2026, 12:30 AM'],
        ['12/26/2026', '1/1/2027'],
        ['2026-12-26T23:30:00.100Z', '2026-12-27T00:30:00-06:00'],
        ['5 min ago', '1 hour ago'],
    ])('confirms a stable process row across clock changes from %s to %s', (before, after) => {
        const suffix = '\nFeature Pipeline Version Steward\nMJ: Record Processes\nSchedule\nCompleted\n2 ok';
        expect(ClassifyTargetIdentity(recorded('row', before + suffix), [live('row', after + suffix)])).toBe('confirmed');
    });

    it('keeps different dates alone and changed control intent distinct', () => {
        expect(ClassifyTargetIdentity(recorded('button', '12/26/2026'), [live('button', '1/1/2027')])).not.toBe('confirmed');
        expect(ClassifyTargetIdentity(recorded('button', 'Save 5 min ago'), [live('button', 'Delete 1 hr ago')])).toBe('different');
        expect(ClassifyTargetIdentity(recorded('row', '5 min ago Alice'), [live('row', '2 hours ago Bob')])).toBe('different');
    });

    it.each(['Approved', 'Select a label...\nApproved\nPending\nRejected\nOther'])(
        'accepts option-derived select text %s when the recorded placeholder is still present', name => {
            const select = live('combobox', name);
            select.Options = ['Select a label...', 'Approved', 'Pending', 'Rejected', 'Other'];
            select.Value = 'Approved';
            expect(ClassifyTargetIdentity(recorded('combobox', 'Select a label...'), [select])).toBe('confirmed');
        });

    it('rejects mismatched select options, explicit labels and unrelated comboboxes', () => {
        const target = recorded('combobox', 'Select a label...');
        const select = live('combobox', 'Approved');
        expect(ClassifyTargetIdentity(target, [select])).toBe('different');
        select.Value = 'Approved';
        select.Options = ['Select a status...', 'Approved'];
        expect(ClassifyTargetIdentity(target, [select])).toBe('different');
        select.Options = ['Select a label...', 'Approved'];
        select.Name = 'Billing country';
        expect(ClassifyTargetIdentity(target, [select])).toBe('different');
    });

    it('is similar when only the date and the time of day in the name changed', () => {
        const a = 'MJFormField\n· 11/20/26, 11:34\u202fPM';
        const b = 'MJFormField\n· 11/22/26, 5:12\u202fAM';
        expect(ClassifyTargetIdentity(recorded('button', a), [live('button', b)])).toBe('similar');
    });

    it('is similar when only a small part of the name changed', () => {
        expect(ClassifyTargetIdentity(recorded('button', 'All Items\n169'), [live('button', 'All Items\n172')])).toBe('similar');
        expect(ClassifyTargetIdentity(recorded('button', '4 version(s) tracked'), [live('button', '5 version(s) tracked')])).toBe('similar');
        expect(ClassifyTargetIdentity(recorded('tab', 'Performance\n11'), [live('tab', 'Performance\n9')])).toBe('similar');
        expect(ClassifyTargetIdentity(recorded('button', 'Page 2'), [live('button', 'Page 3')])).toBe('similar');
    });

    it('is unknown when there is nothing to compare', () => {
        expect(ClassifyTargetIdentity(recorded('button', 'Save'), [])).toBe('unknown');
        expect(ClassifyTargetIdentity(Object.assign(new TraceTarget(), { Selector: '#t' }), [live('button', 'Save')])).toBe('unknown');
    });
});

describe('EntryUrlMatches app-root ancestor path (SPA default-tab redirect)', () => {
    function namedClickStep(urlPattern: string): TraceStep {
        const s = withTarget({ Method: 'click' }, '#not-now');
        s.Action.Target!.Role = 'button';
        s.Action.Target!.Name = 'Not now';
        s.Precondition.UrlPattern = urlPattern;
        return s;
    }

    it('accepts an app-root ancestor path when the step names its target element', () => {
        const s = namedClickStep('http://localhost:4200/app/rubrics/Catalog');
        expect(EntryUrlMatches(s, 'http://localhost:4200/app/rubrics')).toBe(true);
        expect(EntryUrlMatches(s, 'http://localhost:4200/app/rubrics/')).toBe(true);
    });

    it('rejects partial segment prefix collisions and sibling routes', () => {
        const s = namedClickStep('http://localhost:4200/app/rubrics-v2/Catalog');
        expect(EntryUrlMatches(s, 'http://localhost:4200/app/rubrics')).toBe(false);
        const s2 = namedClickStep('http://localhost:4200/app/data/Records');
        expect(EntryUrlMatches(s2, 'http://localhost:4200/app/home')).toBe(false);
    });

    it('rejects single-segment shell roots (/app) and multi-segment deep descendants', () => {
        const deepFromShell = namedClickStep('http://localhost:4200/app/data/Records');
        expect(EntryUrlMatches(deepFromShell, 'http://localhost:4200/app')).toBe(false);
        const childFromShell = namedClickStep('http://localhost:4200/app/home');
        expect(EntryUrlMatches(childFromShell, 'http://localhost:4200/app')).toBe(false);
        const multiSegmentChild = namedClickStep('http://localhost:4200/app/rubrics/Catalog/Edit/123');
        expect(EntryUrlMatches(multiSegmentChild, 'http://localhost:4200/app/rubrics')).toBe(false);
    });

    it('rejects auth/error detour prefixes even with >=2 segments and single child segment', () => {
        const s = namedClickStep('http://localhost:4200/auth/realms/callback');
        expect(EntryUrlMatches(s, 'http://localhost:4200/auth/realms')).toBe(false);
        const s2 = namedClickStep('http://localhost:4200/login/sso/sso/sso/callback');
        expect(EntryUrlMatches(s2, 'http://localhost:4200/login')).toBe(false);
    });

    it('rejects ancestor path when the target does not name a role and name', () => {
        const s = withTarget({ Method: 'click' }, '#raw-selector');
        s.Precondition.UrlPattern = 'http://localhost:4200/app/rubrics/Catalog';
        expect(EntryUrlMatches(s, 'http://localhost:4200/app/rubrics')).toBe(false);
    });
});

describe('DescribeReplayedStep', () => {
    it('states the completed click and its target as a fact, without the reasoning of the recording run', () => {
        const s = withTarget({ Method: 'click' }, '#t');
        s.Action.Target!.Role = 'button';
        s.Action.Target!.Name = 'Toggle auto-refresh';
        s.Instruction = 'First signal the checkpoint. Then, click the toggle.';
        const text = DescribeReplayedStep(s);
        expect(text.startsWith('[replay] DONE: clicked button "Toggle auto-refresh".')).toBe(true);
        expect(text).not.toContain('First signal the checkpoint');
    });

    it('names the modifier keys held during a click', () => {
        const s = withTarget({ Method: 'click', Modifiers: ['Shift'] }, '#t');
        s.Action.Target!.Role = 'tab';
        s.Action.Target!.Name = 'Queries';
        expect(DescribeReplayedStep(s)).toContain('DONE: clicked tab "Queries" with Shift held.');
    });

    it('does not put typed text in the description', () => {
        const s = withTarget({ Method: 'type', Text: '%authPassword%' }, '#p');
        s.Action.Target!.Role = 'textbox';
        s.Action.Target!.Name = 'Password';
        expect(DescribeReplayedStep(s)).toContain('DONE: typed into textbox "Password".');
        expect(DescribeReplayedStep(s)).not.toContain('authPassword');
    });

    it('describes a key press and a navigation', () => {
        expect(DescribeReplayedStep(step({ Method: 'keypress', Key: 'Enter' }))).toContain('DONE: pressed the key Enter.');
        expect(DescribeReplayedStep(step({ Method: 'navigate', Url: 'http://localhost:4200/app/x' }))).toContain('DONE: went to http://localhost:4200/app/x.');
    });
});
