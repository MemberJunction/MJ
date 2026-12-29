// Four editorial steps preserve hierarchy and stop at the role-specific legibility floors in scene CSS.
export const SLIDE_FIT_STEPS = [1, 0.92, 0.85, 0.78] as const;
type FitStep = typeof SLIDE_FIT_STEPS[number];

export type SlideFitResult =
    | { State: 'pending' }
    | { State: 'fit'; Step: FitStep }
    | { State: 'overflow'; Step: FitStep; OverflowingBoxes: HTMLElement[] };

export interface SlideSceneFitOptions {
    FitPolicy?: 'auto' | 'fixed';
}

export interface SlideSceneFitResult {
    State: SlideFitResult['State'];
    MeasuredFitByGroup: Readonly<Record<string, FitStep>>;
    OverflowingBoxes: HTMLElement[];
}

interface FitGroup {
    Owners: Set<HTMLElement>;
    Boxes: HTMLElement[];
}

function measureGroup(group: FitGroup, fixed: boolean): SlideFitResult {
    const { Boxes: boxes, Owners: owners } = group;
    if (fixed) for (const owner of owners) owner.style.setProperty('--fit', '1');
    if (!boxes.length || boxes.some(box => !box.clientWidth || !box.clientHeight)) return { State: 'pending' };
    let failed: HTMLElement[] = [];
    for (const step of SLIDE_FIT_STEPS) {
        for (const owner of owners) owner.style.setProperty('--fit', String(step));
        failed = boxes.filter(box => box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth);
        if (!failed.length) return { State: 'fit', Step: step };
        if (fixed) return { State: 'overflow', Step: step, OverflowingBoxes: failed };
    }
    return { State: 'overflow', Step: SLIDE_FIT_STEPS[3], OverflowingBoxes: failed };
}

/** Measure logical subframes at a shared scale per group. Pass the returned map to duplicate scenes. */
export function FitSlideSceneGroups(
    root: HTMLElement, boxes: readonly HTMLElement[], options: SlideSceneFitOptions = {}
): SlideSceneFitResult {
    const fixed = (options.FitPolicy ?? root.dataset.fitPolicy) === 'fixed';
    const groups = new Map<string, FitGroup>();
    // Older authoring scenes only annotate region owners. Include independently
    // clipped chrome and nested subframes even when the caller supplies only regions.
    const chrome = ['master', 'footer', 'headline', 'premise'];
    const selectors = [
        '[data-fit-box]', '[data-fit-group]', '.mj-chart-legend', '.deck-block', '.mj-value', '.mj-trend',
        '.mj-metric-label', '.mj-narrative', ...chrome.map(name => '.mj-' + name)
    ];
    const all = new Set([...boxes, ...root.querySelectorAll<HTMLElement>(selectors.join(','))]);
    for (const box of all) {
        // A group wrapper with overflow: visible can host floating edit chrome (e.g. region toolbars);
        // measure its clipped [data-fit-box] content container instead of the outer wrapper.
        if (box.hasAttribute('data-fit-group') && !box.hasAttribute('data-fit-box') && box.querySelector('[data-fit-box]')) {
            continue;
        }
        const role = chrome.find(name => box.classList.contains('mj-' + name));
        const owner = box.closest<HTMLElement>('[data-fit-group]') ?? (role ? box : root);
        const key = owner.dataset.fitGroup || role || 'default';
        const group = groups.get(key) ?? { Owners: new Set<HTMLElement>(), Boxes: [] };
        group.Owners.add(owner);
        group.Boxes.push(box);
        groups.set(key, group);
    }
    const steps = new Map<string, FitStep>();
    const overflow: HTMLElement[] = [];
    for (const [key, group] of groups) {
        const result = measureGroup(group, fixed);
        if (result.State !== 'pending') steps.set(key, result.Step);
        if (result.State === 'overflow') overflow.push(...result.OverflowingBoxes);
    }
    return {
        State: overflow.length ? 'overflow' : !steps.size || steps.size < groups.size ? 'pending' : 'fit',
        MeasuredFitByGroup: Object.fromEntries(steps), OverflowingBoxes: overflow
    };
}

/** Return the tightest measured step for legacy consumers while keeping independent group sizes. */
export function FitSlideGroup(root: HTMLElement, boxes: readonly HTMLElement[], options: SlideSceneFitOptions = {}): SlideFitResult {
    const measured = FitSlideSceneGroups(root, boxes, options);
    if (measured.State === 'pending') return { State: 'pending' };
    const step = Object.values(measured.MeasuredFitByGroup).reduce((a, b) => a < b ? a : b);
    return measured.State === 'overflow'
        ? { State: 'overflow', Step: step, OverflowingBoxes: measured.OverflowingBoxes }
        : { State: 'fit', Step: step };
}
