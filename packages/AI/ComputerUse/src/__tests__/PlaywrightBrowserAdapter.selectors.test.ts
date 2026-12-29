import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoisted Playwright spies so the vi.mock factory (hoisted above imports) can
// reference them. PlaywrightBrowserAdapter dynamically imports 'playwright', so
// we mock the module to fully isolate from any real browser. These tests cover
// the additive selector-capable action branches and the GetVisibleText read.
const { launch, connect, connectOverCDP } = vi.hoisted(() => ({
    launch: vi.fn(),
    connect: vi.fn(),
    connectOverCDP: vi.fn(),
}));

vi.mock('playwright', () => ({
    chromium: { launch, connect, connectOverCDP },
}));

import { PlaywrightBrowserAdapter } from '../browser/PlaywrightBrowserAdapter.js';
import {
    BrowserConfig,
    ClickAction,
    HoverElementAction,
    TypeAction,
    SelectOptionAction,
    ScrollAction,
    WaitAction,
} from '../types/browser.js';

function makeConfig(overrides: Partial<BrowserConfig> = {}): BrowserConfig {
    const cfg = new BrowserConfig();
    Object.assign(cfg, overrides);
    return cfg;
}

// A locator returned by page.locator() — only the methods the adapter uses.
// `evaluateAll`/`nth` back the ambiguous-selector narrowing: the adapter
// measures every match, then acts on the chosen one.
interface MockLocator {
    focus: ReturnType<typeof vi.fn>;
    scrollIntoViewIfNeeded: ReturnType<typeof vi.fn>;
    click: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
    evaluateAll: ReturnType<typeof vi.fn>;
    nth: ReturnType<typeof vi.fn>;
    first: ReturnType<typeof vi.fn>;
}

interface MockMouse {
    click: ReturnType<typeof vi.fn>;
    wheel: ReturnType<typeof vi.fn>;
    move: ReturnType<typeof vi.fn>;
    down: ReturnType<typeof vi.fn>;
    up: ReturnType<typeof vi.fn>;
}
interface MockKeyboard {
    type: ReturnType<typeof vi.fn>;
    press: ReturnType<typeof vi.fn>;
}
interface MockPage {
    on: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    setDefaultNavigationTimeout: ReturnType<typeof vi.fn>;
    setDefaultTimeout: ReturnType<typeof vi.fn>;
    route: ReturnType<typeof vi.fn>;
    url: ReturnType<typeof vi.fn>;
    click: ReturnType<typeof vi.fn>;
    fill: ReturnType<typeof vi.fn>;
    locator: ReturnType<typeof vi.fn>;
    scrollIntoViewIfNeeded: ReturnType<typeof vi.fn>;
    waitForSelector: ReturnType<typeof vi.fn>;
    waitForTimeout: ReturnType<typeof vi.fn>;
    innerText: ReturnType<typeof vi.fn>;
    mouse: MockMouse;
    keyboard: MockKeyboard;
}
interface MockContext {
    newPage: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    addCookies: ReturnType<typeof vi.fn>;
}
interface MockBrowser {
    newContext: ReturnType<typeof vi.fn>;
    contexts: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    isConnected: ReturnType<typeof vi.fn>;
}

let locator: MockLocator;
/** Locator returned by locator.nth(i) when a multi-match is narrowed. */
let narrowed: MockLocator;
let page: MockPage;
let context: MockContext;
let browser: MockBrowser;

const ACTION_TIMEOUT = 4321;

/** One visible match — the unambiguous default, so the adapter acts on the locator as-is. */
const SINGLE_MATCH = [{ width: 120, height: 30 }];

function makeLocator(): MockLocator {
    return {
        focus: vi.fn().mockResolvedValue(undefined),
        scrollIntoViewIfNeeded: vi.fn().mockResolvedValue(undefined),
        click: vi.fn().mockResolvedValue(undefined),
        count: vi.fn().mockResolvedValue(SINGLE_MATCH.length),
        evaluateAll: vi.fn().mockResolvedValue(SINGLE_MATCH),
        nth: vi.fn(),
        first: vi.fn(),
    };
}

/** Point the mock at a multi-match result: count() and evaluateAll() must agree. */
function setMatches(target: MockLocator, sizes: Array<{ width: number; height: number }>): void {
    target.count.mockResolvedValue(sizes.length);
    target.evaluateAll.mockImplementation(async (_fn: unknown, cap: number) => sizes.slice(0, cap));
}

beforeEach(() => {
    vi.clearAllMocks();

    narrowed = makeLocator();
    locator = makeLocator();
    locator.nth.mockReturnValue(narrowed);
    page = {
        on: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
        setDefaultNavigationTimeout: vi.fn(),
        setDefaultTimeout: vi.fn(),
        route: vi.fn().mockResolvedValue(undefined),
        url: vi.fn().mockReturnValue('about:blank'),
        click: vi.fn().mockResolvedValue(undefined),
        fill: vi.fn().mockResolvedValue(undefined),
        locator: vi.fn().mockReturnValue(locator),
        scrollIntoViewIfNeeded: vi.fn().mockResolvedValue(undefined),
        waitForSelector: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
        innerText: vi.fn().mockResolvedValue('hello visible world'),
        mouse: {
            click: vi.fn().mockResolvedValue(undefined),
            wheel: vi.fn().mockResolvedValue(undefined),
            move: vi.fn().mockResolvedValue(undefined),
            down: vi.fn().mockResolvedValue(undefined),
            up: vi.fn().mockResolvedValue(undefined),
        },
        keyboard: {
            type: vi.fn().mockResolvedValue(undefined),
            press: vi.fn().mockResolvedValue(undefined),
        },
    };
    context = {
        newPage: vi.fn().mockResolvedValue(page),
        close: vi.fn().mockResolvedValue(undefined),
        addCookies: vi.fn().mockResolvedValue(undefined),
    };
    browser = {
        newContext: vi.fn().mockResolvedValue(context),
        contexts: vi.fn().mockReturnValue([]),
        close: vi.fn().mockResolvedValue(undefined),
        isConnected: vi.fn().mockReturnValue(true),
    };
    launch.mockResolvedValue(browser);
});

async function launchedAdapter(): Promise<PlaywrightBrowserAdapter> {
    const adapter = new PlaywrightBrowserAdapter();
    await adapter.Launch(makeConfig({ ActionTimeoutMs: ACTION_TIMEOUT }));
    return adapter;
}

describe('PlaywrightBrowserAdapter selector branches — Click', () => {
    it('clicks a free point of the element when its center is on a nested control', async () => {
        const adapter = await launchedAdapter();
        const evaluate = vi.fn().mockResolvedValue([
            { X: 600, Y: 20, OnTarget: true, OnNestedControl: true },
            { X: 850, Y: 20, OnTarget: true, OnNestedControl: false },
        ]);
        Object.assign(locator, { evaluate });
        const action = Object.assign(new ClickAction(), { Selector: '.grid-row' });

        await adapter.ExecuteAction(action);

        expect(locator.click).toHaveBeenCalledTimes(1);
        expect(locator.click.mock.calls[0][0]).toMatchObject({ position: { x: 850, y: 20 } });
    });

    it('hovers over a free point of the matched element when a HoverElement has a Selector', async () => {
        const adapter = await launchedAdapter();
        const evaluate = vi.fn().mockResolvedValue([
            { X: 600, Y: 20, OnTarget: true, OnNestedControl: true },
            { X: 850, Y: 20, OnTarget: true, OnNestedControl: false },
        ]);
        const hover = vi.fn().mockResolvedValue(undefined);
        Object.assign(locator, { evaluate, hover });
        const action = Object.assign(new HoverElementAction(), { Selector: '.grid-row' });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.locator).toHaveBeenCalledWith('.grid-row');
        expect(hover).toHaveBeenCalledWith({ timeout: ACTION_TIMEOUT, position: { x: 850, y: 20 } });
        expect(locator.click).not.toHaveBeenCalled();
    });

    it('clicks the matched element via the resolved locator when Selector is set', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new ClickAction(), {
            Selector: '#submit',
            Button: 'right' as const,
            ClickCount: 2,
            X: 11,
            Y: 22,
        });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.locator).toHaveBeenCalledWith('#submit');
        expect(locator.click).toHaveBeenCalledTimes(1);
        expect(locator.click).toHaveBeenCalledWith({
            button: 'right',
            clickCount: 2,
            timeout: ACTION_TIMEOUT,
        });
        // A single match is acted on directly — no narrowing.
        expect(locator.nth).not.toHaveBeenCalled();
        // Coordinate path must NOT run when a selector is supplied.
        expect(page.mouse.click).not.toHaveBeenCalled();
    });

    it('narrows an ambiguous selector to the innermost match instead of throwing', async () => {
        // Regression guard for the strict-mode violations that turned into false
        // LoopDetected failures: `div:has-text(...)` matches the whole ancestor
        // chain, and Playwright's strict APIs reject a multi-match outright.
        const adapter = await launchedAdapter();
        setMatches(locator, [
            { width: 1280, height: 720 }, // body
            { width: 640, height: 300 }, // container
            { width: 150, height: 20 }, // the label the controller meant
        ]);
        const action = Object.assign(new ClickAction(), { Selector: 'div:has-text("VISIBLE COLUMNS")' });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(locator.nth).toHaveBeenCalledWith(2);
        expect(narrowed.click).toHaveBeenCalledTimes(1);
        expect(locator.click).not.toHaveBeenCalled();
    });

    it('falls back to the coordinate click when Selector is absent (unchanged behavior)', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new ClickAction(), { X: 11, Y: 22 });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.mouse.click).toHaveBeenCalledTimes(1);
        expect(page.mouse.click).toHaveBeenCalledWith(11, 22, {
            button: 'left',
            clickCount: 1,
        });
        expect(page.click).not.toHaveBeenCalled();
    });
});

describe('PlaywrightBrowserAdapter selector branches — Type', () => {
    it('focuses the matched element then types when Selector is set', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new TypeAction(), {
            Selector: '#email',
            Text: 'a@b.com',
        });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.locator).toHaveBeenCalledWith('#email');
        expect(locator.focus).toHaveBeenCalledWith({ timeout: ACTION_TIMEOUT });
        expect(page.keyboard.type).toHaveBeenCalledWith('a@b.com');
    });

    it('types into the focused element when Selector is absent (unchanged behavior)', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new TypeAction(), { Text: 'plain' });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.keyboard.type).toHaveBeenCalledWith('plain');
        expect(page.locator).not.toHaveBeenCalled();
        expect(locator.focus).not.toHaveBeenCalled();
    });
});

describe('PlaywrightBrowserAdapter selector branches — SelectOption', () => {
    it('selects the option by its label on the matched dropdown', async () => {
        const adapter = await launchedAdapter();
        const selectOption = vi.fn().mockResolvedValue(['2']);
        Object.assign(locator, { selectOption });
        const action = Object.assign(new SelectOptionAction(), { Selector: '#domain', Option: 'Entity Permissions' });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.locator).toHaveBeenCalledWith('#domain');
        expect(selectOption).toHaveBeenCalledWith({ label: 'Entity Permissions' }, { timeout: ACTION_TIMEOUT });
    });
});

describe('PlaywrightBrowserAdapter selector branches — Scroll', () => {
    it('scrolls the matched element into view when Selector is set', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new ScrollAction(), {
            Selector: '.footer',
            DeltaX: 5,
            DeltaY: 99,
        });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.locator).toHaveBeenCalledWith('.footer');
        expect(locator.scrollIntoViewIfNeeded).toHaveBeenCalledWith({ timeout: ACTION_TIMEOUT });
        // Delta scroll must NOT run when a selector is supplied.
        expect(page.mouse.wheel).not.toHaveBeenCalled();
    });

    it('performs a delta scroll when Selector is absent (unchanged behavior)', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new ScrollAction(), { DeltaX: 5, DeltaY: 99 });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.mouse.wheel).toHaveBeenCalledWith(5, 99);
        expect(page.locator).not.toHaveBeenCalled();
        // No point given → pointer must not be moved (page-level scroll semantics).
        expect(page.mouse.move).not.toHaveBeenCalled();
    });

    it('moves the pointer over the point before the wheel so overlays scroll', async () => {
        // The app-switcher case: the dropdown has its own overflow-y pane, and a
        // wheel dispatched at the default pointer position scrolls the page behind
        // it instead — leaving items below the fold permanently unreachable.
        const adapter = await launchedAdapter();
        const action = Object.assign(new ScrollAction(), { X: 130, Y: 500, DeltaY: 300 });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.mouse.move).toHaveBeenCalledWith(130, 500);
        expect(page.mouse.wheel).toHaveBeenCalledWith(0, 300);
        // Order matters: moving after the wheel would scroll the wrong container.
        expect(page.mouse.move.mock.invocationCallOrder[0])
            .toBeLessThan(page.mouse.wheel.mock.invocationCallOrder[0]);
    });

    it('prefers Selector over a scroll point when both are supplied', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new ScrollAction(), { Selector: '.footer', X: 10, Y: 20, DeltaY: 50 });

        await adapter.ExecuteAction(action);

        expect(locator.scrollIntoViewIfNeeded).toHaveBeenCalled();
        expect(page.mouse.move).not.toHaveBeenCalled();
        expect(page.mouse.wheel).not.toHaveBeenCalled();
    });
});

describe('PlaywrightBrowserAdapter selector branches — Wait', () => {
    it('waits for the selector (bounded by the action timeout) when Selector is set', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new WaitAction(), {
            Selector: '#ready',
            DurationMs: 5000,
        });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.waitForSelector).toHaveBeenCalledWith('#ready', { timeout: ACTION_TIMEOUT });
        // DurationMs wait must NOT run when a selector is supplied.
        expect(page.waitForTimeout).not.toHaveBeenCalled();
    });

    it('waits DurationMs when Selector is absent (unchanged behavior)', async () => {
        const adapter = await launchedAdapter();
        const action = Object.assign(new WaitAction(), { DurationMs: 750 });

        const result = await adapter.ExecuteAction(action);

        expect(result.Success).toBe(true);
        expect(page.waitForTimeout).toHaveBeenCalledWith(750);
        expect(page.waitForSelector).not.toHaveBeenCalled();
    });
});

describe('PlaywrightBrowserAdapter.GetVisibleText', () => {
    it('returns the page body innerText when a page is open', async () => {
        const adapter = await launchedAdapter();

        const text = await adapter.GetVisibleText();

        expect(page.innerText).toHaveBeenCalledWith('body');
        expect(text).toBe('hello visible world');
    });

    it('returns an empty string when no page is open (not launched)', async () => {
        const adapter = new PlaywrightBrowserAdapter();

        const text = await adapter.GetVisibleText();

        expect(text).toBe('');
        expect(page.innerText).not.toHaveBeenCalled();
    });
});

describe('PlaywrightBrowserAdapter selector click — blocking overlay', () => {
    // The element-grounded click path already survives this; the SELECTOR path —
    // the one every replayed script uses — did not, so a replay whose target sat
    // under an open popover burned the full action budget and diverged. Playwright
    // auto-waits for actionability, but a backdrop only leaves when something
    // dismisses it, so waiting can never succeed.
    const overlayInterception = new Error(
        'locator.click: Timeout 4321ms exceeded.\n' +
        'Call log:\n  - waiting for locator("#submit")\n' +
        '  - <div class="cdk-overlay-backdrop"></div> intercepts pointer events'
    );

    it('dismisses the overlay and retries the click once', async () => {
        const adapter = await launchedAdapter();
        locator.click.mockRejectedValueOnce(overlayInterception);

        const result = await adapter.ExecuteAction(Object.assign(new ClickAction(), { Selector: '#submit' }));

        expect(page.keyboard.press).toHaveBeenCalledWith('Escape');
        expect(locator.click).toHaveBeenCalledTimes(2);
        expect(result.Success).toBe(true);
    });

    it('leaves an ordinary timeout alone — nothing to dismiss', async () => {
        const adapter = await launchedAdapter();
        locator.click.mockRejectedValue(new Error('locator.click: Timeout 4321ms exceeded.'));

        const result = await adapter.ExecuteAction(Object.assign(new ClickAction(), { Selector: '#submit' }));

        expect(page.keyboard.press).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('reports failure when the overlay survives the dismissal', async () => {
        const adapter = await launchedAdapter();
        locator.click.mockRejectedValue(overlayInterception);

        const result = await adapter.ExecuteAction(Object.assign(new ClickAction(), { Selector: '#submit' }));

        expect(locator.click).toHaveBeenCalledTimes(2);
        expect(result.Success).toBe(false);
    });
});
