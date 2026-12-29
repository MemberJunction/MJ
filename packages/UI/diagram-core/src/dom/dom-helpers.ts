/**
 * Pure DOM/SVG element helpers for `@memberjunction/diagram-core/dom`.
 * Zero top-level `document` or `window` reads so SSR/Node imports never crash.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

let instanceCounter = 0;

/** Generates a per-controller DOM/SVG ID prefix so multiple canvases never collide on marker IDs. */
export function CreateUniqueDomPrefix(prefix: string = 'mj-diag'): string {
    instanceCounter += 1;
    return `${prefix}-${instanceCounter}`;
}

/** Creates an HTML element with optional CSS class and text content using `ownerDocument`. */
export function CreateHtmlElement<K extends keyof HTMLElementTagNameMap>(
    doc: Document,
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

/** Creates an SVG element with optional attributes using `ownerDocument`. */
export function CreateSvgElement<K extends keyof SVGElementTagNameMap>(
    doc: Document,
    tag: K,
    attrs?: Record<string, string | number>,
): SVGElementTagNameMap[K] {
    const el = doc.createElementNS(SVG_NS, tag);
    if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
            el.setAttribute(k, String(v));
        }
    }
    return el;
}

/**
 * Returns true if the event target is an editable form control or `contentEditable`
 * region so canvas keyboard shortcuts do not hijack typing.
 */
export function IsEditableEventTarget(target: EventTarget | null): boolean {
    if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
    const el = target as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return el.isContentEditable === true;
}
