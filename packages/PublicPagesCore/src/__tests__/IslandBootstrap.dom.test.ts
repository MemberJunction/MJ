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
} from '../index.js';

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
