import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NormalizeHref } from '../../toolbar-config.js';
import { HtmlEditorEngine } from '../engine/editor.js';
import { HtmlEditorToolbarView } from '../toolbar-view.js';

/** Mount an engine over a standalone DOM root, selected as described. */
function engineWith(html: string, select: 'all' | 'caret-end' = 'all'): { engine: HtmlEditorEngine; root: HTMLElement } {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const engine = new HtmlEditorEngine(root);
    engine.SetHTML(html);
    const range = document.createRange();
    const block = root.firstElementChild as Element;
    if (select === 'all') {
        range.selectNodeContents(block);
    } else {
        range.setStart(block.lastChild as Node, (block.lastChild as Text).length);
        range.collapse(true);
    }
    engine.SetSelection(range);
    return { engine, root };
}

function typeInto(host: HTMLElement, selector: string, value: string): void {
    const input = host.querySelector(selector) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('HtmlEditorToolbarView (DOM)', () => {
    let engines: HtmlEditorEngine[] = [];
    let toolbars: HtmlEditorToolbarView[] = [];

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        for (const toolbar of toolbars) {
            toolbar.Destroy();
        }
        for (const engine of engines) {
            engine.Destroy();
        }
        toolbars = [];
        engines = [];
    });

    function make(html: string, select: 'all' | 'caret-end' = 'all') {
        const made = engineWith(html, select);
        engines.push(made.engine);
        return made;
    }

    function mountToolbar(options: ConstructorParameters<typeof HtmlEditorToolbarView>[1]) {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const toolbar = new HtmlEditorToolbarView(host, options);
        toolbars.push(toolbar);
        return { host, toolbar };
    }

    it('renders one button per command with an accessible name, icon, badge, and tooltip', () => {
        const { engine } = make('<div>a</div>');
        const { host } = mountToolbar({ Engine: engine, Items: ['bold', 'heading1', 'undo'] });
        const toolbarEl = host.querySelector('.mj-he-toolbar');
        expect(toolbarEl?.getAttribute('role')).toBe('toolbar');
        expect(toolbarEl?.getAttribute('aria-label')).toBe('Formatting');

        const bold = host.querySelector('button[data-command="bold"]') as HTMLButtonElement;
        expect(bold.getAttribute('aria-label')).toBe('Bold');
        expect(bold.getAttribute('title')).toMatch(/^Bold \((⌘|Ctrl)\+B\)$/);
        expect(bold.getAttribute('aria-keyshortcuts')).toMatch(/^(Meta|Control)\+B$/);
        expect(bold.getAttribute('aria-pressed')).toBe('false');
        expect(bold.querySelector('i')?.className).toBe('fa-solid fa-bold');

        const heading1 = host.querySelector('button[data-command="heading1"]') as HTMLButtonElement;
        expect(heading1.querySelector('.mj-he-toolbar-badge')?.textContent).toBe('1');

        // Undo is not a toggle: no pressed state.
        expect(host.querySelector('button[data-command="undo"]')?.getAttribute('aria-pressed')).toBeNull();
    });

    it('reflects the selection: pressed state follows the engine', () => {
        const { engine } = make('<div><strong>a</strong></div>');
        const { host } = mountToolbar({ Engine: engine, Items: ['bold', 'italic'] });
        expect(host.querySelector('button[data-command="bold"]')?.getAttribute('aria-pressed')).toBe('true');
        expect(host.querySelector('button[data-command="bold"]')?.classList.contains('is-active')).toBe(true);
        expect(host.querySelector('button[data-command="italic"]')?.getAttribute('aria-pressed')).toBe('false');
    });

    it('runs the command on click and keeps the editor selection on mousedown', () => {
        const { engine, root } = make('<div>ab</div>');
        const { host } = mountToolbar({ Engine: engine, Items: ['heading1'] });
        const button = host.querySelector('button[data-command="heading1"]') as HTMLButtonElement;
        const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        button.dispatchEvent(mousedown);
        expect(mousedown.defaultPrevented).toBe(true);
        button.click();
        expect(root.innerHTML).toBe('<h1>ab</h1>');
        expect(button.getAttribute('aria-pressed')).toBe('true');
    });

    it('disables everything when Disabled or without an engine', () => {
        const { engine } = make('<div>a</div>');
        const disabled = mountToolbar({ Engine: engine, Items: ['bold'], Disabled: true });
        expect((disabled.host.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(true);
        const orphan = mountToolbar({ Engine: null, Items: ['bold'] });
        expect((orphan.host.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(true);
    });

    it('is one tab stop with arrow-key navigation', () => {
        const { engine } = make('<div>a</div>');
        const { host } = mountToolbar({
            Engine: engine,
            Items: ['bold', 'separator', 'italic', 'underline'],
        });
        expect(host.querySelector('.mj-he-toolbar-separator')?.getAttribute('role')).toBe('separator');
        const buttons = Array.from(host.querySelectorAll('button[data-command]')) as HTMLButtonElement[];
        expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
        buttons[0].focus();
        buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(buttons[1]);
        buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        expect(document.activeElement).toBe(buttons[2]);
        buttons[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(buttons[0]);
        buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        expect(document.activeElement).toBe(buttons[0]);
    });

    it('skips disabled Undo/Redo buttons during arrow/End/wrap navigation and preserves a Tab stop when Undo disables', () => {
        const { engine } = make('<div>ab</div>');
        const { host } = mountToolbar({
            Engine: engine,
            Items: ['bold', 'italic', 'undo', 'redo'],
        });
        const [bold, italic, undo, redo] = Array.from(host.querySelectorAll('button[data-command]')) as HTMLButtonElement[];
        expect(undo.disabled).toBe(true);
        expect(redo.disabled).toBe(true);

        // End jumps to the last enabled button (italic), not disabled Redo.
        bold.focus();
        bold.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        expect(document.activeElement).toBe(italic);

        // ArrowRight from italic wraps to bold rather than stranding on disabled Undo.
        italic.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(bold);

        // ArrowLeft from bold wraps to italic rather than stranding on disabled Redo.
        bold.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(document.activeElement).toBe(italic);

        // Enable Undo, move FocusIndex to Undo, then exhaust Undo — FocusIndex falls back to an enabled button.
        engine.ExecuteCommand('bold');
        expect(undo.disabled).toBe(false);
        undo.focus();
        expect(undo.tabIndex).toBe(0);

        undo.click();
        expect(undo.disabled).toBe(true);
        const enabledWithTabZero = Array.from(host.querySelectorAll('button[data-command]:not(:disabled)')).filter(
            (b) => (b as HTMLButtonElement).tabIndex === 0,
        );
        expect(enabledWithTabZero).toHaveLength(1);
    });

    it('keeps existing button elements and keyboard focus when SetItems is called with equal items', () => {
        const { engine } = make('<div>a</div>');
        const { host, toolbar } = mountToolbar({
            Engine: engine,
            Items: ['bold', 'italic', 'underline'],
        });
        const italic = host.querySelector('button[data-command="italic"]') as HTMLButtonElement;
        italic.focus();
        expect(document.activeElement).toBe(italic);
        expect(toolbar.FocusIndex).toBe(1);

        toolbar.SetItems(['bold', 'italic', 'underline']);
        expect(host.querySelector('button[data-command="italic"]')).toBe(italic);
        expect(document.activeElement).toBe(italic);
        expect(italic.tabIndex).toBe(0);
        expect(toolbar.FocusIndex).toBe(1);
    });

    describe('link editor', () => {
        it('opens empty for a plain selection and applies a normalized address', () => {
            const { engine, root } = make('<div>ab</div>');
            const { host } = mountToolbar({ Engine: engine, Items: ['link'] });
            (host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            const input = host.querySelector('.mj-he-link-editor-input') as HTMLInputElement;
            expect(input).not.toBeNull();
            expect(input.value).toBe('');
            expect(host.querySelector('.mj-he-link-editor button[data-variant="danger"]')).toBeNull();
            typeInto(host, '.mj-he-link-editor-input', 'example.com');
            (host.querySelector('.mj-he-link-editor') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
            expect(root.innerHTML).toBe('<div><a href="https://example.com">ab</a></div>');
            expect(host.querySelector('.mj-he-link-editor')).toBeNull();
        });

        it('opens with the current address and can remove the link', () => {
            const { engine, root } = make('<div><a href="https://x.y">ab</a></div>', 'caret-end');
            const { host } = mountToolbar({ Engine: engine, Items: ['link'] });
            expect(host.querySelector('button[data-command="link"]')?.getAttribute('aria-pressed')).toBe('true');
            (host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            expect((host.querySelector('.mj-he-link-editor-input') as HTMLInputElement).value).toBe('https://x.y');
            const remove = Array.from(host.querySelectorAll('.mj-he-link-editor button')).find(
                (b) => b.textContent?.trim() === 'Remove',
            ) as HTMLButtonElement;
            remove.click();
            expect(root.innerHTML).toBe('<div>ab</div>');
        });

        it('cancels on Escape without touching the document', () => {
            const { engine, root } = make('<div>ab</div>');
            const { host } = mountToolbar({ Engine: engine, Items: ['link'] });
            (host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            (host.querySelector('.mj-he-link-editor-input') as HTMLInputElement).dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
            );
            expect(host.querySelector('.mj-he-link-editor')).toBeNull();
            expect(root.innerHTML).toBe('<div>ab</div>');
        });

        it('orders buttons destructive, affirmative, cancel', () => {
            const plain = make('<div>ab</div>');
            const f = mountToolbar({ Engine: plain.engine, Items: ['link'] });
            (f.host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            expect(
                Array.from(f.host.querySelectorAll('.mj-he-link-editor-actions button')).map((b) => b.textContent?.trim()),
            ).toEqual(['Apply', 'Cancel']);

            const linked = make('<div><a href="https://x.y">ab</a></div>', 'caret-end');
            const g = mountToolbar({ Engine: linked.engine, Items: ['link'] });
            (g.host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            expect(
                Array.from(g.host.querySelectorAll('.mj-he-link-editor-actions button')).map((b) => b.textContent?.trim()),
            ).toEqual(['Remove', 'Apply', 'Cancel']);
        });

        it('light-dismisses when focus returns to the editor surface or on outside click', () => {
            const { engine, root } = make('<div>ab</div>');
            const { host } = mountToolbar({ Engine: engine, Items: ['link'] });
            (host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            expect(host.querySelector('.mj-he-link-editor')).not.toBeNull();

            // Focusing back into the editor surface dismisses the popover.
            root.dispatchEvent(new Event('focus'));
            expect(host.querySelector('.mj-he-link-editor')).toBeNull();

            // Re-open, then click outside the toolbar host.
            (host.querySelector('button[data-command="link"]') as HTMLButtonElement).click();
            expect(host.querySelector('.mj-he-link-editor')).not.toBeNull();
            document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            expect(host.querySelector('.mj-he-link-editor')).toBeNull();
        });

        it('re-focuses the URL input when OpenLinkEditor is called while already open', () => {
            const { engine } = make('<div>ab</div>');
            const { host, toolbar } = mountToolbar({ Engine: engine, Items: ['bold', 'link'] });
            toolbar.OpenLinkEditor();
            const input = host.querySelector('.mj-he-link-editor-input') as HTMLInputElement;
            expect(document.activeElement).toBe(input);

            // Move focus elsewhere without closing (e.g. a toolbar button), then invoke OpenLinkEditor again.
            (host.querySelector('button[data-command="bold"]') as HTMLButtonElement).focus();
            expect(document.activeElement).not.toBe(input);

            toolbar.OpenLinkEditor();
            expect(document.activeElement).toBe(input);
        });
    });

    describe('normalizeHref', () => {
        it('adds a scheme to bare hosts and mailto to addresses, keeps the rest', () => {
            expect(NormalizeHref(' example.com/x ')).toBe('https://example.com/x');
            expect(NormalizeHref('me@example.com')).toBe('mailto:me@example.com');
            expect(NormalizeHref('https://a.b')).toBe('https://a.b');
            expect(NormalizeHref('mailto:a@b.co')).toBe('mailto:a@b.co');
            expect(NormalizeHref('/relative')).toBe('/relative');
            expect(NormalizeHref('#anchor')).toBe('#anchor');
            expect(NormalizeHref('   ')).toBe('');
        });
    });
});
