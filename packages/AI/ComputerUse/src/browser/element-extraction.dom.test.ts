// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { INTERACTIVITYPROBE } from './element-extraction.js';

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
