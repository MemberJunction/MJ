// @vitest-environment jsdom
/**
 * Executes the real island bootstrapper ({@link PAGE_ISLAND_BOOTSTRAP_SCRIPT}) in jsdom against
 * island markup produced by {@link RenderIslandMarkup}, covering the R2 review findings:
 *  - #9: a native form shows success ONLY after a 2xx from its ActionUrl or an explicit host
 *    Acknowledge(); absent handlers, rejections, timeouts, and HTTP/network failures keep the entered
 *    values and offer Retry.
 *  - #12: a source-less custom island is marked hydrated only after its element is defined (bounded
 *    by CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS) or when it has meaningful fallback text; otherwise it fails
 *    to an accessible error with Retry.
 *
 * and the R3 findings:
 *  - #8: a submission delivers an immutable snapshot, locks the fields while pending, and an
 *    acknowledgement confirms only that snapshot — a mid-flight edit is never claimed as sent.
 *  - #12: a custom element whose constructor fails (reported, not thrown) is not "hydrated".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS,
    FORM_SUBMIT_ACK_TIMEOUT_MS,
    PAGE_ISLAND_BOOTSTRAP_SCRIPT,
    PAGE_ISLAND_SUBMIT_EVENT,
    RenderIslandMarkup,
    type IslandMarkupInput,
    type PageIslandSubmitDetail,
} from './index.js';

/** Recorded `mj-page-form-submit` notifications (only emitted after a confirmed submission). */
let confirmed: Array<Record<string, string | Record<string, string> | null>> = [];
const listeners: Array<() => void> = [];

function onDocument(type: string, handler: (event: Event) => void): void {
    document.addEventListener(type, handler);
    listeners.push(() => document.removeEventListener(type, handler));
}

function mount(input: IslandMarkupInput): HTMLElement {
    document.body.dataset['pageId'] = 'PAGE-R2';
    document.body.dataset['variantKey'] = 'B';
    document.body.innerHTML = RenderIslandMarkup(input, []);
    new Function(PAGE_ISLAND_BOOTSTRAP_SCRIPT)();
    const island = document.querySelector('mj-page-island');
    if (!(island instanceof HTMLElement)) throw new Error('island not rendered');
    return island;
}

async function mountForm(actionUrl: string | null = null): Promise<{ island: HTMLElement; form: HTMLFormElement }> {
    const island = mount({ Kind: 'form', BlockID: 'signup', ResourceKey: 'pk_signup', ActionUrl: actionUrl, FallbackHtml: '<p>Loading the form…</p>' });
    await vi.waitFor(() => expect(island.dataset['islandState']).toBe('hydrated'));
    const form = island.querySelector('form');
    if (!(form instanceof HTMLFormElement)) throw new Error('form not hydrated');
    return { island, form };
}

function fill(form: HTMLFormElement): void {
    (form.querySelector('input[name="Name"]') as HTMLInputElement).value = 'Ada Harbor';
    (form.querySelector('input[name="Email"]') as HTMLInputElement).value = 'ada@example.org';
}

function submit(form: HTMLFormElement): void {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function formSnapshot(form: HTMLFormElement) {
    const status = form.querySelector('.mjp-island-status');
    const button = form.querySelector('button[type="submit"]') as HTMLButtonElement;
    return {
        State: form.dataset['formState'],
        Error: form.dataset['formError'] ?? null,
        Name: (form.querySelector('input[name="Name"]') as HTMLInputElement).value,
        Email: (form.querySelector('input[name="Email"]') as HTMLInputElement).value,
        InputsDisabled: [...form.querySelectorAll('input')].some((i) => i.disabled),
        ButtonDisabled: button.disabled,
        ButtonText: button.textContent,
        StatusRole: status?.getAttribute('role') ?? null,
        StatusText: status?.textContent ?? '',
    };
}

beforeEach(() => {
    confirmed = [];
    onDocument('mj-page-form-submit', (e) => confirmed.push((e as CustomEvent<Record<string, string | Record<string, string> | null>>).detail));
});

afterEach(() => {
    while (listeners.length > 0) listeners.pop()?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('R2 #9: native form islands never acknowledge a submission that went nowhere', () => {
    it('absent handler: no ActionUrl and no host listener keeps the values and shows an error with Retry', async () => {
        const { form } = await mountForm();
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('error'));
        const snap = formSnapshot(form);
        expect(snap).toMatchObject({ Error: 'no-handler', Name: 'Ada Harbor', Email: 'ada@example.org', InputsDisabled: false, ButtonDisabled: false, ButtonText: 'Retry', StatusRole: 'alert' });
        expect(snap.StatusText).toMatch(/not connected/);
        expect(snap.StatusText).not.toMatch(/Thanks/);
        expect(confirmed).toHaveLength(0);
    });

    it('a listener that acknowledges without claiming the event (no preventDefault) is not treated as a handler', async () => {
        const { form } = await mountForm();
        onDocument(PAGE_ISLAND_SUBMIT_EVENT, (e) => (e as CustomEvent<PageIslandSubmitDetail>).detail.Acknowledge());
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('error'));
        expect(form.dataset['formError']).toBe('no-handler');
        expect(confirmed).toHaveLength(0);
    });

    it('host rejection preserves values with the host message, and Retry then succeeds on an async acknowledgement', async () => {
        const { form } = await mountForm();
        let mode: 'reject' | 'ack' = 'reject';
        const seen: PageIslandSubmitDetail[] = [];
        onDocument(PAGE_ISLAND_SUBMIT_EVENT, (e) => {
            const event = e as CustomEvent<PageIslandSubmitDetail>;
            event.preventDefault();
            seen.push(event.detail);
            setTimeout(() => (mode === 'reject' ? event.detail.Reject('CRM is unavailable.') : event.detail.Acknowledge()), 0);
        });
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('error'));
        expect(formSnapshot(form)).toMatchObject({ Error: 'rejected', Name: 'Ada Harbor', Email: 'ada@example.org', InputsDisabled: false, ButtonDisabled: false, StatusRole: 'alert', StatusText: 'CRM is unavailable.' });
        expect(confirmed).toHaveLength(0);
        expect(seen[0]).toMatchObject({ IslandID: 'signup', FormKey: 'pk_signup', PageID: 'PAGE-R2', VariantKey: 'B', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } });

        mode = 'ack';
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('submitted'));
        expect(formSnapshot(form)).toMatchObject({ Error: null, InputsDisabled: true, StatusRole: 'status', StatusText: 'Thanks! Your submission was received.' });
        expect(confirmed).toEqual([{ IslandID: 'signup', FormKey: 'pk_signup', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } }]);
    });

    it('a claimed submission that is never acknowledged times out into the error state', async () => {
        vi.useFakeTimers();
        const { form } = await mountForm();
        onDocument(PAGE_ISLAND_SUBMIT_EVENT, (e) => e.preventDefault());
        fill(form);
        submit(form);
        await vi.advanceTimersByTimeAsync(FORM_SUBMIT_ACK_TIMEOUT_MS - 1);
        expect(form.dataset['formState']).toBe('submitting');
        await vi.advanceTimersByTimeAsync(1);
        expect(formSnapshot(form)).toMatchObject({ State: 'error', Error: 'timeout', Name: 'Ada Harbor', ButtonDisabled: false });
        expect(confirmed).toHaveLength(0);
    });

    it('endpoint: only a 2xx response confirms; HTTP and network failures keep the values for Retry', async () => {
        const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
        vi.stubGlobal('fetch', fetchMock);
        const { form } = await mountForm('/api/forms/submit');

        fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('error'));
        expect(formSnapshot(form)).toMatchObject({ Error: 'http', Name: 'Ada Harbor', ButtonText: 'Retry', StatusRole: 'alert' });

        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formError']).toBe('network'));
        expect(formSnapshot(form)).toMatchObject({ State: 'error', Email: 'ada@example.org' });
        expect(confirmed).toHaveLength(0);

        fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
        submit(form);
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('submitted'));
        expect(formSnapshot(form).StatusText).toMatch(/Thanks/);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        const [url, init] = fetchMock.mock.calls[2];
        expect(url).toBe('/api/forms/submit');
        expect(JSON.parse(String(init.body))).toEqual({ IslandID: 'signup', FormKey: 'pk_signup', PageID: 'PAGE-R2', VariantKey: 'B', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } });
        expect(confirmed).toHaveLength(1);
    });
});

describe('R2 #12: source-less custom islands hydrate only after an upgrade or with meaningful fallback content', () => {
    it('stays un-hydrated while the element is undefined, then hydrates with the upgraded element once it is defined', async () => {
        const island = mount({ Kind: 'custom', BlockID: 'late', Component: 'x-r2-late', FallbackHtml: '<p>Loading…</p>' });
        await Promise.resolve();
        expect(island.dataset['islandState']).toBe('visible');
        expect(island.querySelector('x-r2-late')).toBeNull();
        customElements.define('x-r2-late', class extends HTMLElement {
            connectedCallback(): void {
                this.textContent = 'Countdown ready';
            }
        });
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('hydrated'));
        const element = island.querySelector('x-r2-late');
        expect(element?.getAttribute('data-upgrade-state')).toBe('upgraded');
        expect(element?.textContent).toBe('Countdown ready');
        expect(island.querySelector('.mjp-island-fallback')).toBeNull();
    });

    it('fails to an accessible error + Retry when the element is never defined and there is no fallback text', async () => {
        vi.useFakeTimers();
        const island = mount({ Kind: 'custom', BlockID: 'never', Component: 'x-r2-never', FallbackHtml: '<p>Loading…</p>' });
        await vi.advanceTimersByTimeAsync(CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS - 1);
        expect(island.dataset['islandState']).toBe('visible');
        await vi.advanceTimersByTimeAsync(1);
        expect(island.dataset['islandState']).toBe('error');
        expect(island.querySelector('[role="alert"]')?.textContent).toMatch(/unavailable/);
        expect(island.querySelector('x-r2-never')).toBeNull();
        const retry = island.querySelector('.mjp-island-retry');
        expect(retry).toBeInstanceOf(HTMLButtonElement);

        customElements.define('x-r2-never', class extends HTMLElement {
            connectedCallback(): void {
                this.textContent = 'Recovered element';
            }
        });
        (retry as HTMLButtonElement).click();
        await vi.advanceTimersByTimeAsync(0);
        expect(island.dataset['islandState']).toBe('hydrated');
        expect(island.querySelector('x-r2-never')?.textContent).toBe('Recovered element');
    });

    it('renders meaningful fallback text immediately (hydrated) and bounds the background upgrade wait', async () => {
        vi.useFakeTimers();
        const island = mount({ Kind: 'custom', BlockID: 'slot', Component: 'x-r2-slot', SlotText: 'Doors open May 1', FallbackHtml: '<p>Loading…</p>' });
        await vi.advanceTimersByTimeAsync(0);
        expect(island.dataset['islandState']).toBe('hydrated');
        const element = island.querySelector('x-r2-slot');
        expect(element?.textContent).toBe('Doors open May 1');
        expect(element?.getAttribute('data-upgrade-state')).toBe('pending');
        await vi.advanceTimersByTimeAsync(CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS);
        expect(element?.getAttribute('data-upgrade-state')).toBe('timeout');
        expect(island.dataset['islandState']).toBe('hydrated');
    });

    it('fails when there is neither a component nor fallback text', async () => {
        const island = mount({ Kind: 'custom', BlockID: 'empty', FallbackHtml: '<p>Loading…</p>' });
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('error'));
        expect(island.querySelector('[role="alert"] .mjp-island-retry, .mjp-island-retry')).not.toBeNull();
    });
});

/** Claims every host submission and hands back its detail so the test decides when (and how) it settles. */
function deferHostAcknowledgement(): PageIslandSubmitDetail[] {
    const pending: PageIslandSubmitDetail[] = [];
    onDocument(PAGE_ISLAND_SUBMIT_EVENT, (e) => {
        const event = e as CustomEvent<PageIslandSubmitDetail>;
        event.preventDefault();
        pending.push(event.detail);
    });
    return pending;
}

function emailInput(form: HTMLFormElement): HTMLInputElement {
    return form.querySelector('input[name="Email"]') as HTMLInputElement;
}

/** Simulates a visitor keystroke: cancelable `beforeinput`, then the value change + `input` event. */
function typeInto(input: HTMLInputElement, value: string): { BeforeInputCancelled: boolean } {
    const before = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: value });
    const allowed = input.dispatchEvent(before);
    // jsdom applies no native editing (and so ignores readOnly/beforeinput cancellation), so the value is
    // forced either way; a guard that reverts on `input` must then restore what was submitted.
    input.value = value;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    return { BeforeInputCancelled: !allowed };
}

describe('R3 #8: a native form acknowledgement confirms only the values that were actually submitted', () => {
    it('locks the fields while pending, blocks edits, and confirms the submitted snapshot (A) on a deferred ack', async () => {
        const { form } = await mountForm();
        const pending = deferHostAcknowledgement();
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        expect(pending[0].Fields).toEqual({ Name: 'Ada Harbor', Email: 'ada@example.org' });
        expect(form.dataset['formState']).toBe('submitting');
        expect(form.getAttribute('aria-busy')).toBe('true');
        expect([...form.querySelectorAll('input')].every((i) => i.readOnly)).toBe(true);

        const attempt = typeInto(emailInput(form), 'bea@example.org');
        expect(attempt.BeforeInputCancelled).toBe(true);
        expect(emailInput(form).value).toBe('ada@example.org');

        pending[0].Acknowledge();
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('submitted'));
        expect(formSnapshot(form)).toMatchObject({ Email: 'ada@example.org', InputsDisabled: true, StatusRole: 'status', StatusText: 'Thanks! Your submission was received.' });
        expect(form.dataset['formReceived']).toBe('current');
        expect(form.getAttribute('aria-busy')).toBe('false');
        expect(confirmed).toEqual([{ IslandID: 'signup', FormKey: 'pk_signup', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } }]);
    });

    it('a programmatic mid-flight change to B is never confirmed: the draft stays editable and the PREVIOUS submission (A) is reported', async () => {
        const { form } = await mountForm();
        const pending = deferHostAcknowledgement();
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        emailInput(form).value = 'bea@example.org'; // programmatic: no input event, bypasses the read-only guard

        pending[0].Acknowledge();
        await vi.waitFor(() => expect(form.dataset['formReceived']).toBe('previous'));
        const snap = formSnapshot(form);
        expect(snap).toMatchObject({ State: 'ready', Email: 'bea@example.org', InputsDisabled: false, ButtonDisabled: false, ButtonText: 'Submit', StatusRole: 'status' });
        expect(snap.StatusText).toMatch(/previous submission was received/);
        expect(snap.StatusText).toMatch(/not been sent/);
        expect(snap.StatusText).not.toMatch(/Thanks/);
        expect(emailInput(form).readOnly).toBe(false);
        expect(confirmed).toEqual([{ IslandID: 'signup', FormKey: 'pk_signup', Fields: { Name: 'Ada Harbor', Email: 'ada@example.org' } }]);

        submit(form);
        await vi.waitFor(() => expect(pending).toHaveLength(2));
        expect(pending[1].Fields).toEqual({ Name: 'Ada Harbor', Email: 'bea@example.org' });
        pending[1].Acknowledge();
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('submitted'));
        expect(confirmed[1]).toMatchObject({ Fields: { Email: 'bea@example.org' } });
    });

    it('a deferred rejection re-enables the fields with the values preserved and offers Retry', async () => {
        const { form } = await mountForm();
        const pending = deferHostAcknowledgement();
        fill(form);
        submit(form);
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        expect(emailInput(form).readOnly).toBe(true);

        pending[0].Reject('CRM is unavailable.');
        await vi.waitFor(() => expect(form.dataset['formState']).toBe('error'));
        expect(formSnapshot(form)).toMatchObject({ Error: 'rejected', Name: 'Ada Harbor', Email: 'ada@example.org', InputsDisabled: false, ButtonDisabled: false, ButtonText: 'Retry', StatusRole: 'alert' });
        expect([...form.querySelectorAll('input')].some((i) => i.readOnly)).toBe(false);
        expect(form.getAttribute('aria-busy')).toBe('false');

        typeInto(emailInput(form), 'ada.h@example.org');
        expect(emailInput(form).value).toBe('ada.h@example.org');
        expect(confirmed).toHaveLength(0);
    });

    it('a late acknowledgement for a submission that already timed out cannot confirm the current form', async () => {
        vi.useFakeTimers();
        const { form } = await mountForm();
        const pending = deferHostAcknowledgement();
        fill(form);
        submit(form);
        await vi.advanceTimersByTimeAsync(FORM_SUBMIT_ACK_TIMEOUT_MS);
        expect(form.dataset['formError']).toBe('timeout');
        pending[0].Acknowledge();
        await vi.advanceTimersByTimeAsync(0);
        expect(formSnapshot(form)).toMatchObject({ State: 'error', ButtonText: 'Retry', InputsDisabled: false });
        expect(confirmed).toHaveLength(0);
    });
});

describe('R3 #12: a custom element whose constructor fails is never reported as hydrated', () => {
    /** Constructor errors during element creation/upgrade are REPORTED (window `error`), not thrown. */
    function captureReportedErrors(): string[] {
        const reported: string[] = [];
        const handler = (e: ErrorEvent): void => {
            reported.push(e.message || String(e.error));
            e.preventDefault();
        };
        window.addEventListener('error', handler);
        listeners.push(() => window.removeEventListener('error', handler));
        return reported;
    }

    it('an already-defined element whose constructor throws fails to error + Retry, and Retry recovers once it constructs', async () => {
        const reported = captureReportedErrors();
        let shouldThrow = true;
        customElements.define('x-r3-broken', class extends HTMLElement {
            constructor() {
                super();
                if (shouldThrow) throw new Error('constructor exploded');
            }
        });
        const island = mount({ Kind: 'custom', BlockID: 'broken', Component: 'x-r3-broken', FallbackHtml: '<p>Loading…</p>' });
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('error'));
        expect(reported.some((m) => m.includes('constructor exploded'))).toBe(true);
        expect(island.querySelector('x-r3-broken')).toBeNull();
        expect(island.querySelector('[role="alert"]')?.textContent).toMatch(/unavailable/);
        const retry = island.querySelector('.mjp-island-retry');
        expect(retry).toBeInstanceOf(HTMLButtonElement);

        shouldThrow = false;
        (retry as HTMLButtonElement).click();
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('hydrated'));
        expect(island.querySelector('x-r3-broken')?.getAttribute('data-upgrade-state')).toBe('upgraded');
    });

    it('an element defined later with a throwing constructor fails to error instead of hydrating', async () => {
        const reported = captureReportedErrors();
        const island = mount({ Kind: 'custom', BlockID: 'late-broken', Component: 'x-r3-late-broken', FallbackHtml: '<p>Loading…</p>' });
        await Promise.resolve();
        expect(island.dataset['islandState']).toBe('visible');
        customElements.define('x-r3-late-broken', class extends HTMLElement {
            constructor() {
                super();
                throw new Error('late constructor exploded');
            }
        });
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('error'));
        expect(reported.some((m) => m.includes('late constructor exploded'))).toBe(true);
        expect(island.querySelector('.mjp-island-retry')).not.toBeNull();
    });

    it('with fallback text, a failed background upgrade keeps the fallback visible and marks the element failed', async () => {
        captureReportedErrors();
        // A constructor that throws AFTER super() leaves the upgraded element with the new prototype
        // (so `instanceof` is true) but in the spec's "failed" state, which real browsers expose as not
        // matching `:defined`. jsdom's `:defined` only checks the registry, so emulate the browser's
        // answer for this element; everything else runs the real upgrade path.
        const realMatches = Element.prototype.matches;
        vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string): boolean {
            return selector === ':defined' && this.localName === 'x-r3-slot-broken' ? false : realMatches.call(this, selector);
        });
        const island = mount({ Kind: 'custom', BlockID: 'slot-broken', Component: 'x-r3-slot-broken', SlotText: 'Doors open May 1', FallbackHtml: '<p>Loading…</p>' });
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('hydrated'));
        const element = island.querySelector('x-r3-slot-broken');
        expect(element?.getAttribute('data-upgrade-state')).toBe('pending');
        customElements.define('x-r3-slot-broken', class extends HTMLElement {
            constructor() {
                super();
                throw new Error('upgrade exploded');
            }
        });
        await vi.waitFor(() => expect(element?.getAttribute('data-upgrade-state')).toBe('failed'));
        expect(island.dataset['islandState']).toBe('hydrated');
        expect(element?.textContent).toBe('Doors open May 1');
    });
});

describe('External widget island conversion beacons', () => {
    it('passes EmitBeacon on islandContext and forwards custom island conversion CustomEvents to /pages/_beacon', async () => {
        const sent: Array<{ Url: string; Payload: Record<string, string | number | boolean | null | Record<string, string | number | boolean | null>> }> = [];
        const sendBeacon = vi.fn((url: string, body?: BodyInit | null) => {
            if (body instanceof Blob) {
                const reader = new FileReader();
                reader.onload = () => {
                    sent.push({ Url: url, Payload: JSON.parse(String(reader.result)) });
                };
                reader.readAsText(body);
            }
            return true;
        });
        Object.defineProperty(navigator, 'sendBeacon', { value: sendBeacon, configurable: true, writable: true });

        let capturedEmit: ((type: string, props?: Record<string, string>) => void) | null = null;
        customElements.define('x-beacon-widget', class extends HTMLElement {
            public islandContext?: { EmitBeacon?: (type: string, props?: Record<string, string>) => void };
            connectedCallback(): void {
                capturedEmit = this.islandContext?.EmitBeacon ?? null;
            }
        });

        document.body.dataset['pageId'] = 'page-123';
        document.body.dataset['variantKey'] = 'B';
        const islandHtml = RenderIslandMarkup(
            {
                Kind: 'custom',
                BlockID: 'reg-block',
                Component: 'x-beacon-widget',
                WidgetCode: 'event-registration',
                ConversionEventType: 'Form Submit',
                FallbackHtml: '<p>Loading…</p>',
            },
            [],
        );
        document.body.innerHTML =
            '<mj-pages-beacon data-endpoint="/pages/_beacon" data-page-id="page-123" data-variant-key="B" data-variant-id="var-b" data-split-test-id="test-1" data-session-id="sess-9"></mj-pages-beacon>' +
            islandHtml;
        new Function(PAGE_ISLAND_BOOTSTRAP_SCRIPT)();

        const island = document.querySelector('mj-page-island') as HTMLElement;
        await vi.waitFor(() => expect(island.dataset['islandState']).toBe('hydrated'));
        expect(capturedEmit).not.toBeNull();

        capturedEmit!('Form Submit', { TicketCount: '2' });
        island.dispatchEvent(new CustomEvent('mj-page-widget-event', { bubbles: true, detail: { Source: 'custom-el' } }));
        island.dispatchEvent(new CustomEvent('mj-page-checkout-start', { bubbles: true, detail: { Plan: 'Pro' } }));
        island.dispatchEvent(new CustomEvent('mj-page-checkout-complete', { bubbles: true, detail: { OrderID: 'ord-1' } }));

        await vi.waitFor(() => expect(sent).toHaveLength(4));
        expect(sent[0]).toMatchObject({
            Url: '/pages/_beacon',
            Payload: {
                PageID: 'page-123',
                VariantKey: 'B',
                VariantID: 'var-b',
                SplitTestID: 'test-1',
                SessionID: 'sess-9',
                EventType: 'Form Submit',
                Properties: { IslandID: 'reg-block', WidgetCode: 'event-registration', TicketCount: '2' },
            },
        });
        expect(sent[1].Payload).toMatchObject({
            EventType: 'Form Submit',
            Properties: { IslandID: 'reg-block', WidgetCode: 'event-registration', Source: 'custom-el' },
        });
        expect(sent[2].Payload).toMatchObject({
            EventType: 'Checkout Start',
            Properties: { IslandID: 'reg-block', WidgetCode: 'event-registration', Plan: 'Pro' },
        });
        expect(sent[3].Payload).toMatchObject({
            EventType: 'Checkout Complete',
            Properties: { IslandID: 'reg-block', WidgetCode: 'event-registration', OrderID: 'ord-1' },
        });
    });
});
