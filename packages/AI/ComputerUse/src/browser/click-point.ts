import type { Locator, Page } from 'playwright';

/** One candidate click point of an element, in pixels from the top left corner of the element. */
export interface ClickPointSample {
    X: number;
    Y: number;
    /** The topmost element at the point is the element or one of its descendants. */
    OnTarget: boolean;
    /** The point is on a link, button or field that is inside the element. */
    OnNestedControl: boolean;
}

/**
 * Chooses where to click an element. The first sample is the default click point (the
 * center of the visible part). Returns no position when that point is free, or when no
 * sample is free. Otherwise returns the free sample nearest to the default point, so a
 * click on a container (a grid row, a card) does not start a link or button inside it.
 */
export function PickClickPosition(samples: ClickPointSample[]): { x: number; y: number } | undefined {
    const isFree = (s: ClickPointSample) => s.OnTarget && !s.OnNestedControl;
    const center = samples[0];
    if (!center || isFree(center)) {
        return undefined;
    }
    const distance = (s: ClickPointSample) => Math.hypot(s.X - center.X, s.Y - center.Y);
    const free = samples.filter(isFree).sort((a, b) => distance(a) - distance(b));
    return free.length > 0 ? { x: free[0].X, y: free[0].Y } : undefined;
}

/**
 * In-page probe: samples points across the visible part of an element. Self-contained,
 * because it is serialized into the browser.
 */
export const CLICK_POINT_PROBE = (element: Element): ClickPointSample[] => {
    const CONTROLS = 'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"]';
    const rect = element.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const right = Math.min(rect.right, window.innerWidth);
    const top = Math.max(rect.top, 0);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (right - left < 2 || bottom - top < 2) {
        return [];
    }
    const fractions = [0.5, 0.375, 0.625, 0.25, 0.75, 0.125, 0.875, 0.05, 0.95];
    const samples: ClickPointSample[] = [];
    for (const fy of [0.5, 0.25, 0.75]) {
        for (const fx of fractions) {
            const x = left + (right - left) * fx;
            const y = top + (bottom - top) * fy;
            const hit = document.elementFromPoint(x, y);
            const control = hit?.closest(CONTROLS) ?? null;
            samples.push({
                X: Math.round(x - rect.left),
                Y: Math.round(y - rect.top),
                OnTarget: hit !== null && element.contains(hit),
                OnNestedControl: control !== null && control !== element && element.contains(control),
            });
        }
    }
    return samples;
};

/** The click position for a located element, or undefined to use the default point. Never throws. */
export async function ResolveClickPosition(target: Locator): Promise<{ x: number; y: number } | undefined> {
    try {
        return PickClickPosition(await target.evaluate(CLICK_POINT_PROBE));
    } catch {
        return undefined;
    }
}

/**
 * In-page probe: the absolute XPath of the topmost element at a viewport point, in the format
 * of the extracted elements' selectors. Self-contained, because it is serialized into the browser.
 */
export const HIT_XPATH_PROBE = (point: { x: number; y: number }): string | null => {
    let el: Element | null = document.elementFromPoint(point.x, point.y);
    if (!el) {
        return null;
    }
    const segments: string[] = [];
    while (el && el !== document.documentElement) {
        let index = 1;
        let sib = el.previousElementSibling;
        while (sib) {
            if (sib.tagName === el.tagName) index++;
            sib = sib.previousElementSibling;
        }
        segments.unshift(`${el.tagName.toLowerCase()}[${index}]`);
        el = el.parentElement;
    }
    return `/html/${segments.join('/')}`;
};

/** The center of a position click: the center of its box, or its point. */
export function ClickCenter(action: { X: number; Y: number; BoundingBox?: { XMin: number; YMin: number; XMax: number; YMax: number } }): { x: number; y: number } {
    const b = action.BoundingBox;
    return b ? { x: (b.XMin + b.XMax) / 2, y: (b.YMin + b.YMax) / 2 } : { x: action.X, y: action.Y };
}

/** The selector of the topmost element at a viewport point, or undefined when it cannot be read. Never throws. */
export async function ReadHitSelector(page: Page, point: { x: number; y: number }): Promise<string | undefined> {
    try {
        const xpath = await page.evaluate(HIT_XPATH_PROBE, point);
        return xpath ? `xpath=${xpath}` : undefined;
    } catch {
        return undefined;
    }
}
