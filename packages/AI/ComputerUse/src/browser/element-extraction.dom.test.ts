// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { INTERACTIVITYPROBE, ELEMENTATPOINTPROBE } from './element-extraction.js';

/**
 * A roving-tabindex composite marks every INACTIVE item `tabindex="-1"` and only
 * the active one `0`. Kendo and Material tabs, toolbars, listboxes and menus all
 * do it. Dropping every `-1` element therefore removed every unselected tab and
 * option from the grounded list, the model fell back to coordinates, and
 * `isRecordableRun` refused the resulting trace — so the test could never leave
 * the LLM tier.
 *
 * jsdom reports zero-size rects and has no checkVisibility, so both are stubbed
 * per element; the probe's own size/visibility filters are not what is under test.
 */
function makeVisible(el: Element): void {
    (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 10, y: 10, width: 120, height: 32, top: 10, left: 10, right: 130, bottom: 42, toJSON: () => ({}) }) as DOMRect;
    (el as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
}

function render(html: string): void {
    document.body.innerHTML = html;
    document.body.querySelectorAll('*').forEach(makeVisible);
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true });
}

const names = (): string[] => INTERACTIVITYPROBE().map(e => e.name).filter(Boolean) as string[];

describe('the probe and roving tabindex (review: non-blocking)', () => {
    beforeEach(() => { document.body.innerHTML = ''; });

    it('keeps inactive tabs, which carry tabindex="-1" by convention', () => {
        render(`
            <div role="tablist">
                <div role="tab" tabindex="0">Overview</div>
                <div role="tab" tabindex="-1">Agents</div>
                <div role="tab" tabindex="-1">Prompts</div>
            </div>`);
        expect(names()).toEqual(expect.arrayContaining(['Overview', 'Agents', 'Prompts']));
    });

    it('keeps inactive listbox options and menu items', () => {
        render(`
            <ul role="listbox">
                <li role="option" tabindex="-1">Alpha</li>
                <li role="option" tabindex="0">Beta</li>
            </ul>
            <div role="menu"><div role="menuitem" tabindex="-1">Rename</div></div>`);
        expect(names()).toEqual(expect.arrayContaining(['Alpha', 'Beta', 'Rename']));
    });

    it('gives the option labels and the selected label of a select element', () => {
        render(`
            <select aria-label="Domain">
                <option value="1">Roles</option>
                <option value="2" selected>Entity Permissions</option>
            </select>`);
        const select = INTERACTIVITYPROBE().find(e => e.name === 'Domain');
        expect(select?.options).toEqual(['Roles', 'Entity Permissions']);
        expect(select?.value).toBe('Entity Permissions');
    });

    it('keeps a real button that happens to carry tabindex="-1"', () => {
        render('<button tabindex="-1">Save</button>');
        expect(names()).toContain('Save');
    });

    it('still drops a plain element whose ONLY claim to interactivity is tabindex="-1"', () => {
        render('<div tabindex="-1">Scroll region</div>');
        expect(names()).not.toContain('Scroll region');
    });

    it('still keeps a plain element with tabindex="0"', () => {
        render('<div tabindex="0">Focusable panel</div>');
        expect(names()).toContain('Focusable panel');
    });

    it('extracts WAI-ARIA treeitem nodes (such as left-nav entity trees)', () => {
        render(`
            <div role="tree" aria-label="Record Types">
                <div role="treeitem"><span>Members</span></div>
                <div role="treeitem"><span>Events</span></div>
            </div>`);
        const extracted = INTERACTIVITYPROBE();
        expect(extracted.map(e => e.name)).toEqual(expect.arrayContaining(['Members', 'Events']));
        expect(extracted.find(e => e.name === 'Members')?.role).toBe('treeitem');
    });

    it('extracts searchbox, menuitemcheckbox, menuitemradio, spinbutton, and slider roles', () => {
        render(`
            <div role="searchbox" aria-label="Filter items"></div>
            <div role="menuitemcheckbox">Show archived</div>
            <div role="menuitemradio">Sort ascending</div>
            <div role="spinbutton" aria-label="Page size"></div>
            <div role="slider" aria-label="Zoom"></div>`);
        expect(names()).toEqual(expect.arrayContaining([
            'Filter items', 'Show archived', 'Sort ascending', 'Page size', 'Zoom',
        ]));
    });
});

describe('ELEMENTATPOINTPROBE — live DOM element-at-point grounding', () => {
    beforeEach(() => { document.body.innerHTML = ''; });

    function stubElementFromPoint(target: Element | null): void {
        Object.defineProperty(document, 'elementFromPoint', {
            value: () => target,
            configurable: true,
        });
    }

    it('resolves an inner icon/span click up to its interactive treeitem ancestor', () => {
        render(`
            <nav aria-label="Data Explorer">
                <div role="treeitem"><i class="icon"></i><span class="label">Members</span></div>
            </nav>`);
        const span = document.querySelector('span.label');
        stubElementFromPoint(span);

        const grounded = ELEMENTATPOINTPROBE({ x: 50, y: 20 });

        expect(grounded).not.toBeNull();
        expect(grounded?.role).toBe('treeitem');
        expect(grounded?.name).toBe('Members');
        expect(grounded?.scope).toBe('navigation:Data Explorer');
        expect(grounded?.xpath).toMatch(/^\/html\/body\[1\]\/nav\[1\]\/div\[1\]$/);
    });

    it('resolves a custom framework-clickable nav item with cursor:pointer', () => {
        render(`
            <aside aria-label="Sidebar">
                <div class="nav-item" style="cursor: pointer"><span>Accounts</span></div>
            </aside>`);
        const span = document.querySelector('span');
        stubElementFromPoint(span);

        const grounded = ELEMENTATPOINTPROBE({ x: 40, y: 20 });

        expect(grounded).not.toBeNull();
        expect(grounded?.name).toBe('Accounts');
        expect(grounded?.scope).toBe('complementary:Sidebar');
        expect(grounded?.xpath).toMatch(/^\/html\/body\[1\]\/aside\[1\]\/div\[1\]$/);
    });

    it('rejects a bare data-testid container without pointer cursor or widget role', () => {
        render('<div data-testid="layout-wrapper"><span>Static heading</span></div>');
        const span = document.querySelector('span');
        stubElementFromPoint(span);

        expect(ELEMENTATPOINTPROBE({ x: 40, y: 20 })).toBeNull();
    });

    it('rejects a full-viewport tabindex="0" wrapper so canvas/background clicks stay unrecordable', () => {
        render('<div tabindex="0" class="canvas-host"><canvas></canvas></div>');
        const host = document.querySelector('.canvas-host') as HTMLElement;
        host.getBoundingClientRect = () =>
            ({ x: 0, y: 0, width: 1280, height: 720, top: 0, left: 0, right: 1280, bottom: 720, toJSON: () => ({}) }) as DOMRect;
        stubElementFromPoint(document.querySelector('canvas'));

        expect(ELEMENTATPOINTPROBE({ x: 640, y: 360 })).toBeNull();
    });

    it('returns null when clicking plain non-interactive text or empty body', () => {
        render('<div class="static-banner"><p>Read-only notice</p></div>');
        const p = document.querySelector('p');
        stubElementFromPoint(p);

        expect(ELEMENTATPOINTPROBE({ x: 40, y: 20 })).toBeNull();

        stubElementFromPoint(document.body);
        expect(ELEMENTATPOINTPROBE({ x: 10, y: 10 })).toBeNull();
    });

    it('rejects a full-viewport cursor:pointer backdrop so background clicks stay unrecordable', () => {
        render('<div class="backdrop" style="cursor: pointer">Background</div>');
        const backdrop = document.querySelector('.backdrop') as HTMLElement;
        backdrop.getBoundingClientRect = () =>
            ({ x: 0, y: 0, width: 1280, height: 720, top: 0, left: 0, right: 1280, bottom: 720, toJSON: () => ({}) }) as DOMRect;
        stubElementFromPoint(backdrop);

        expect(ELEMENTATPOINTPROBE({ x: 640, y: 360 })).toBeNull();
    });
});

describe('the probe and elements far outside the viewport', () => {
    beforeEach(() => { document.body.innerHTML = ''; });

    function renderWithFarLink(): void {
        render('<a href="/near">Near</a><a href="/far" class="far">Far</a>');
        const far = document.querySelector('.far') as HTMLElement;
        far.getBoundingClientRect = () =>
            ({ x: 10, y: 3000, width: 120, height: 32, top: 3000, left: 10, right: 130, bottom: 3032, toJSON: () => ({}) }) as DOMRect;
    }

    it('leaves them out by default', () => {
        renderWithFarLink();
        expect(names()).toEqual(['Near']);
    });

    it('includes them when the whole page is asked for', () => {
        renderWithFarLink();
        expect(INTERACTIVITYPROBE(true).map(e => e.name)).toEqual(['Near', 'Far']);
    });
});

describe('the probe and elements that are clickable only by cursor style', () => {
    beforeEach(() => { document.body.innerHTML = ''; });

    it('offers a plain card with a pointer cursor, one time, at its outer element', () => {
        render('<div style="cursor: pointer"><span>Competition Entries</span><p>Annual entries</p></div>');
        const cards = INTERACTIVITYPROBE().filter(e => e.name.includes('Competition Entries'));
        expect(cards.length).toBe(1);
        expect(cards[0].xpath.endsWith('div[1]')).toBe(true);
    });

    it('offers a pointer card inside a container that only carries a tabindex', () => {
        render('<main tabindex="-1"><div style="cursor: pointer"><span>Courses</span></div></main>');
        expect(names()).toContain('Courses');
    });
});
