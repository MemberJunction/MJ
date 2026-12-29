import { SlideDeckEngine } from '../../slides/slide-deck-engine.js';
import { BuildSlideRenderPlan, RenderSlideSceneHtml } from '../../slides/slide-scene-renderer.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
    BuildSandboxedHtmlDocument, CreateThumbnailVisibilityObserver, FitSlideSceneGroups, FitSlideGroup, ObserveStage, ToLogicalCoordinates
} from '../index.js';

const page = { Width: 1280, Height: 720 };
const element = () => document.createElement('div');

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('logical slide viewport', () => {
    it('coalesces host changes, hides zero sizes, upscales to full screen and disposes queued frames', () => {
        const slot = element();
        const clip = element();
        const canvas = element();
        const observe = vi.fn();
        const disconnect = vi.fn();
        const onScale = vi.fn();
        let resize: (width: number, height: number) => void;
        vi.stubGlobal('ResizeObserver', function (notify: (entries: { contentRect: DOMRect }[]) => void) {
            resize = (w, h) => notify([{ contentRect: new DOMRect(0, 0, w, h) }]);
            return { observe, disconnect };
        });
        vi.useFakeTimers();
        const dispose = ObserveStage(slot, clip, canvas, page, onScale);
        expect(observe).toHaveBeenCalledWith(slot);
        expect(clip.style.visibility).toBe('hidden');
        resize!(760, 500);
        resize!(728, 900);
        vi.advanceTimersByTime(20);
        expect(onScale).toHaveBeenCalledExactlyOnceWith({ Width: 728, Height: 409.5, Scale: 728 / 1280 });
        expect(clip.style.height).toBe('409.5px');
        expect(canvas.style.width).toBe('1280px');
        resize!(100, 0);
        vi.advanceTimersByTime(20);
        expect(clip.style.visibility).toBe('hidden');
        resize!(1920, 1080);
        vi.advanceTimersByTime(20);
        expect(clip.style.visibility).toBe('visible');
        expect(canvas.style.transform).toBe('scale(1.5)');
        expect(onScale).toHaveBeenLastCalledWith({ Scale: 1.5, Width: 1920, Height: 1080 });
        resize!(400, 500);
        dispose();
        vi.advanceTimersByTime(20);
        expect(disconnect).toHaveBeenCalledOnce();
        expect(onScale).toHaveBeenCalledTimes(2);
    });

    it('maps the projected origin exactly and clamps both axes at page edges', () => {
        const canvas = element();
        const point = (clientX: number, clientY: number) => ToLogicalCoordinates({ clientX, clientY }, canvas, page);
        expect(point(0, 0)).toBeNull();
        vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 640, 360));
        expect(point(20, 30)).toEqual({ X: 0, Y: 0, U: 0, V: 0 });
        expect(point(340, 210)).toEqual({ X: 640, Y: 360, U: 0.5, V: 0.5 });
        expect(point(-10, 600)).toEqual({ X: 0, Y: 720, U: 0, V: 1 });
    });

    it('observes nearby miniature slots in the scroll container', () => {
        const container = element();
        const slot = element();
        const changed = vi.fn();
        const configured = vi.fn();
        vi.stubGlobal('IntersectionObserver', class {
            constructor(notify: (entries: { target: Element; isIntersecting: boolean }[]) => void, options: IntersectionObserverInit) {
                configured(options);
                notify([{ target: slot, isIntersecting: true }, { target: slot, isIntersecting: false }]);
            }
        });
        CreateThumbnailVisibilityObserver(container, changed, { OverscanPx: 200 });
        expect(configured).toHaveBeenCalledWith({ root: container, rootMargin: '200px' });
        expect(changed.mock.calls).toEqual([[slot, true], [slot, false]]);
    });
});

describe('measured fitting', () => {
    it('returns pending when a group cannot yet be measured', () => {
        const root = element();
        expect(FitSlideGroup(root, [])).toEqual({ State: 'pending' });
        expect(FitSlideGroup(root, [element()])).toEqual({ State: 'pending' });
        expect(root.style.getPropertyValue('--fit')).toBe('');
    });

    it.each([1, 0.92, 0.85, 0.78, 0.6])('stops at the largest shared step fitting %s', threshold => {
        const root = element();
        const measured: number[] = [];
        const box = element();
        const companion = element();
        for (const node of [box, companion]) {
            Object.defineProperties(node, { clientWidth: { value: 400 }, clientHeight: { value: 200 } });
        }
        Object.defineProperty(box, 'scrollWidth', { get: () => {
            const step = Number(root.style.getPropertyValue('--fit'));
            measured.push(step);
            return step > threshold ? 401 : 400;
        } });
        const result = FitSlideGroup(root, [box, companion]);
        if (threshold < 0.78) {
            expect(result).toEqual({ State: 'overflow', Step: 0.78, OverflowingBoxes: [box] });
            expect(measured).toEqual([1, 0.92, 0.85, 0.78]);
        } else {
            expect(result).toEqual({ State: 'fit', Step: threshold });
        }
    });
});

describe('nonce-protected sandbox print lifecycle', () => {
    it.each([true, false])('waits for logos and fonts or a bounded timeout, assets resolve = %s', async resolveAssets => {
        vi.useFakeTimers();
        const html = BuildSandboxedHtmlDocument({ Title: 'Readiness', BodyHtml: '', ScriptNonce: 'test', TrustedPrintId: 'test' });
        const script = html.match(/<script nonce="test">([\s\S]+?)<\/script>/)?.[1];
        if (!script) throw new Error('No trusted print script');
        const frame = new EventTarget();
        const print = vi.fn();
        const delayed = (delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay));
        const decode = vi.fn(() => delayed(100));
        const hidden = vi.fn();
        // Execute only the generated first-party script from the empty, trusted document above.
        runInNewContext(script, {
            window: Object.assign(frame, { print, focus: vi.fn() }), parent: { postMessage: vi.fn() }, getComputedStyle: () => ({ visibility: 'visible' }),
            document: {
                fonts: { ready: delayed(resolveAssets ? 200 : 12_000) },
                images: [{ getClientRects: () => [1], decode }, { getClientRects: () => [], decode: hidden }]
            }, setTimeout, clearTimeout
        });
        frame.dispatchEvent(new Event('DOMContentLoaded'));
        frame.dispatchEvent(new Event('load'));
        expect(decode).toHaveBeenCalledOnce();
        expect(hidden).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(resolveAssets ? 199 : 4999);
        expect(print).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(print).toHaveBeenCalledOnce();
    });
});

it('H05 fits KPI subframes together, shares measurements and respects fixed type', () => {
    const engine = new SlideDeckEngine();
    const deck = engine.CreateDefaultDeck();
    const slide = engine.CreateSlide('KpiStrip');
    slide.Title = 'Metrics';
    const plan = BuildSlideRenderPlan(slide, deck);
    const host = element();
    host.innerHTML = RenderSlideSceneHtml(plan);
    const root = host.querySelector<HTMLElement>('article')!;
    const boxes = [...root.querySelectorAll<HTMLElement>('[data-fit-box]')];
    const cards = [...root.querySelectorAll<HTMLElement>('.mj-region')];
    const headline = root.querySelector<HTMLElement>('.mj-headline')!;
    for (const box of boxes) {
        Object.defineProperties(box, { clientWidth: { value: 300 }, clientHeight: { value: 120 } });
    }
    const value = cards[0].querySelector<HTMLElement>('.mj-value')!;
    Object.defineProperty(value, 'scrollWidth', { get: () =>
        Number(cards[0].style.getPropertyValue('--fit')) > 0.85 ? 304 : 300
    });
    const result = FitSlideSceneGroups(root, boxes);
    expect(result.MeasuredFitByGroup.KpiStrip).toBe(0.85);
    expect(cards.every(card => card.style.getPropertyValue('--fit') === '0.85')).toBe(true);
    expect(headline.style.getPropertyValue('--fit')).toBe('1');
    for (const node of ['.mj-master', '.mj-footer', '.mj-value']) {
        expect(boxes).toContain(root.querySelector(node));
    }
    const miniature = element();
    miniature.innerHTML = RenderSlideSceneHtml(plan, { Mode: 'thumbnail', MeasuredFitByGroup: result.MeasuredFitByGroup });
    expect(miniature.querySelector<HTMLElement>('.mj-region')?.style.getPropertyValue('--fit')).toBe('0.85');
    const fixed = FitSlideSceneGroups(root, boxes, { FitPolicy: 'fixed' });
    expect(fixed.MeasuredFitByGroup.KpiStrip).toBe(1);
    expect(fixed.OverflowingBoxes).toContain(value);
});

it('H05 measures master, footer and chart subframes even when callers pass only regions', () => {
    const root = element();
    root.innerHTML = '<header class="mj-master"></header><div data-fit-group="ChartAndText"><div class="mj-chart-legend"></div></div><footer class="mj-footer"></footer>';
    const [master, region, chart, footer] = root.querySelectorAll<HTMLElement>('*');
    for (const node of [master, region, chart, footer]) {
        Object.defineProperties(node, { clientWidth: { value: 200 }, clientHeight: { value: 24 } });
    }
    for (const node of [master, chart, footer]) Object.defineProperty(node, 'scrollHeight', { value: 25 });
    const result = FitSlideSceneGroups(root, [region]);
    expect(result.OverflowingBoxes).toEqual(expect.arrayContaining([master, chart, footer]));
    expect(result.MeasuredFitByGroup).toMatchObject({ master: 0.78, footer: 0.78, ChartAndText: 0.78 });
});

it('measures the clipped data-fit-box child instead of a data-fit-group wrapper hosting floating edit chrome', () => {
    const root = element();
    root.innerHTML = '<div class="mj-region" data-fit-group="KpiStrip"><div class="mj-slide-region-toolbar"></div><div class="mj-region-content" data-fit-box="kpi-1"></div></div>';
    const wrapper = root.querySelector<HTMLElement>('[data-fit-group="KpiStrip"]')!;
    const content = root.querySelector<HTMLElement>('[data-fit-box="kpi-1"]')!;
    Object.defineProperties(wrapper, { clientWidth: { value: 270 }, clientHeight: { value: 400 }, scrollWidth: { value: 405 }, scrollHeight: { value: 400 } });
    Object.defineProperties(content, { clientWidth: { value: 222 }, clientHeight: { value: 352 }, scrollWidth: { value: 222 }, scrollHeight: { value: 300 } });
    const result = FitSlideSceneGroups(root, []);
    expect(result.State).toBe('fit');
    expect(result.MeasuredFitByGroup.KpiStrip).toBe(1);
    expect(result.OverflowingBoxes).toEqual([]);
});
