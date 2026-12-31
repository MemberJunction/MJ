/**
 * Shared page-perception helpers.
 *
 * The perception surface — visible text, selection, title, load-state waiting,
 * accessibility snapshot, and single-element introspection — is identical for
 * any adapter that owns a Playwright `Page`. Extracting it here lets both
 * `PlaywrightBrowserAdapter` (owns a Page within its own Browser) and
 * `SharedContextBrowserAdapter` (owns a Page within a pooled BrowserContext)
 * delegate to ONE implementation.
 *
 * Before this, only PBA overrode these methods; SCBA — the adapter the
 * regression suite actually runs on — inherited the no-op base, so
 * `GetVisibleText` returned '', `QueryElement` returned `Exists:false`,
 * `GetAccessibilitySnapshot` returned null, and `WaitForLoadState` resolved
 * immediately. Any engine feature built on structured perception (settle
 * loops, element grounding, diagnostics) silently got nothing in suite mode.
 * Routing both adapters through these helpers closes that gap permanently and
 * ends the perception/action drift between the two.
 *
 * Every helper is null-safe on the page: a closed/absent page yields the
 * documented empty value rather than throwing.
 */

import type { Page } from 'playwright';
import { PlaywrightSelector } from './selector-resolution.js';
import { AccessibilityNode, ElementInfo, BoundingBox } from '../types/browser.js';

/**
 * Playwright's `accessibility` namespace remains at runtime but was dropped
 * from the public `.d.ts` in 1.58, so we declare a precise local view rather
 * than reach for `any`.
 */
interface PlaywrightAXNode {
    role: string;
    name: string;
    value?: string | number;
    children?: PlaywrightAXNode[];
}

interface PlaywrightAccessibilityNamespace {
    snapshot(): Promise<PlaywrightAXNode | null>;
}

/** Rendered text of `<body>`. '' when no page is open. */
export async function GetVisibleText(page: Page | null): Promise<string> {
    if (!page) {
        return '';
    }
    return page.innerText('body');
}

/** @deprecated Use {@link GetVisibleText}. */
export async function getVisibleText(page: Page | null): Promise<string> {
    return GetVisibleText(page);
}

/** Current text selection (`window.getSelection()`). '' when no page or nothing selected. */
export async function GetSelectionText(page: Page | null): Promise<string> {
    if (!page) {
        return '';
    }
    return page.evaluate(() => window.getSelection()?.toString() ?? '');
}

/** @deprecated Use {@link GetSelectionText}. */
export async function getSelectionText(page: Page | null): Promise<string> {
    return GetSelectionText(page);
}

/** Page title. '' when no page is open. */
export async function GetTitle(page: Page | null): Promise<string> {
    if (!page) {
        return '';
    }
    return page.title();
}

/** @deprecated Use {@link GetTitle}. */
export async function getTitle(page: Page | null): Promise<string> {
    return GetTitle(page);
}

/**
 * Runs a self-contained function in the page and returns its result, or `null` when no page is open
 * or the call outlives `timeoutMs`. `page.evaluate()` ignores `setDefaultTimeout()`, so the bound is
 * what keeps a frozen renderer from parking the caller forever.
 */
export async function EvaluateInPage<R, A>(page: Page | null, fn: (arg: A) => R, arg: A, timeoutMs: number): Promise<R | null> {
    if (!page) {
        return null;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const expiry = new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), timeoutMs);
        });
        // Playwright types the argument as `Unboxed<A>`, which a generic `A` cannot satisfy; for the plain
        // serializable arguments this takes, the two are the same type.
        const evaluate = page.evaluate.bind(page) as (pageFunction: (arg: A) => R, arg: A) => Promise<R>;
        // A page error is the same 'no answer' as a timeout, and the losing call must not reject unhandled.
        return await Promise.race([evaluate(fn, arg).catch(() => null), expiry]);
    } finally {
        clearTimeout(timer);
    }
}

/** Wait until the page reaches the given load state. No-op when no page is open. */
export async function WaitForLoadState(
    page: Page | null,
    state: 'load' | 'domcontentloaded' | 'networkidle'
): Promise<void> {
    if (!page) {
        return;
    }
    await page.waitForLoadState(state);
}

/** @deprecated Use {@link WaitForLoadState}. */
export async function waitForLoadState(
    page: Page | null,
    state: 'load' | 'domcontentloaded' | 'networkidle'
): Promise<void> {
    return WaitForLoadState(page, state);
}

/**
 * Recursively map a Playwright accessibility snapshot node into our own
 * {@link AccessibilityNode}. Null-safe on every field; omits empty children.
 */
function mapAccessibilityNode(node: PlaywrightAXNode): AccessibilityNode {
    const mapped = new AccessibilityNode();
    mapped.Role = node.role ?? '';
    mapped.Name = node.name ?? '';
    if (node.value !== undefined) {
        mapped.Value = String(node.value);
    }
    if (node.children && node.children.length > 0) {
        mapped.Children = node.children.map(child => mapAccessibilityNode(child));
    }
    return mapped;
}

/**
 * Capture the page's accessibility tree mapped into our {@link AccessibilityNode}.
 * `null` when no page is open or Playwright produces no snapshot (blank page).
 */
export async function GetAccessibilitySnapshot(page: Page | null): Promise<AccessibilityNode | null> {
    if (!page) {
        return null;
    }
    // `page.accessibility` exists at runtime but was dropped from Playwright's
    // public types in 1.58; bridge to it through a precise typed view.
    const accessibility = (page as unknown as { accessibility: PlaywrightAccessibilityNamespace }).accessibility;
    const root = await accessibility.snapshot();
    return root ? mapAccessibilityNode(root) : null;
}

/** @deprecated Use {@link GetAccessibilitySnapshot}. */
export async function getAccessibilitySnapshot(page: Page | null): Promise<AccessibilityNode | null> {
    return GetAccessibilitySnapshot(page);
}

/**
 * Introspect a single element via `page.locator(selector)`. Reports existence
 * (`count() > 0`), visibility, inner text, and bounding box. Never throws on a
 * missing element or invalid selector — returns `Exists:false` instead.
 */
export async function QueryElement(
    page: Page | null,
    selector: string,
    actionTimeoutMs: number
): Promise<ElementInfo> {
    const info = new ElementInfo();
    if (!page) {
        return info;
    }

    try {
        const locator = page.locator(PlaywrightSelector(selector));
        const count = await locator.count();
        if (count === 0) {
            return info; // Exists:false, Visible:false, Text:''
        }

        info.Exists = true;
        // Scope subsequent reads to the first match for stability.
        const first = locator.first();
        info.Visible = await first.isVisible();

        // innerText can throw on detached/hidden nodes — guard it.
        try {
            info.Text = await first.innerText({ timeout: actionTimeoutMs });
        } catch {
            info.Text = '';
        }

        const box = await first.boundingBox();
        if (box) {
            const bb = new BoundingBox();
            bb.XMin = box.x;
            bb.YMin = box.y;
            bb.XMax = box.x + box.width;
            bb.YMax = box.y + box.height;
            info.BoundingBox = bb;
        }
    } catch {
        // Any failure (invalid selector, navigation race) → treat as absent.
        return new ElementInfo();
    }

    return info;
}

/** @deprecated Use {@link QueryElement}. */
export async function queryElement(
    page: Page | null,
    selector: string,
    actionTimeoutMs: number
): Promise<ElementInfo> {
    return QueryElement(page, selector, actionTimeoutMs);
}
