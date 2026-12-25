import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    AfterPasteEventArgs,
    HtmlEditorContentChangeEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorUndoStateChangeEvent,
} from '../../types.js';
import { HtmlEditorPasteImageEvent } from '../dom-types.js';
import { MJHtmlEditorController, type MJHtmlEditorControllerOptions } from '../html-editor.controller.js';

function selectFirstBlock(surface: HTMLElement): void {
    const range = document.createRange();
    range.selectNodeContents(surface.firstElementChild as Element);
    const selection = document.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
}

function placeCaretAtEnd(surface: HTMLElement): void {
    const block = surface.firstElementChild as HTMLElement;
    const text = block.lastChild ?? block;
    const range = document.createRange();
    range.setStart(text, text.nodeType === Node.TEXT_NODE ? (text as Text).length : block.childNodes.length);
    range.collapse(true);
    const selection = document.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
}

describe('MJHtmlEditorController (L1 DOM)', () => {
    let controllers: MJHtmlEditorController[] = [];

    beforeEach(() => {
        document.body.innerHTML = '';
        document.getSelection()?.removeAllRanges();
    });

    afterEach(() => {
        for (const ctrl of controllers) {
            ctrl.Destroy();
        }
        controllers = [];
        vi.restoreAllMocks();
    });

    function mount(options: MJHtmlEditorControllerOptions = {}) {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const controller = new MJHtmlEditorController(host, options);
        controllers.push(controller);
        return { host, controller };
    }

    it('renders toolbar and accessible textbox surface, and syncs placeholder/empty/focus classes', () => {
        const focusEvents: boolean[] = [];
        const { host, controller } = mount({
            Placeholder: 'Write a note…',
            AriaLabel: 'Note editor',
            MinHeight: '6rem',
            MaxHeight: '20rem',
            OnFocusChange: (focused) => focusEvents.push(focused),
        });

        expect(host.querySelector('.mj-he-toolbar')).not.toBeNull();
        const surface = controller.SurfaceElement;
        expect(surface.getAttribute('role')).toBe('textbox');
        expect(surface.getAttribute('aria-multiline')).toBe('true');
        expect(surface.getAttribute('aria-label')).toBe('Note editor');
        expect(surface.getAttribute('aria-placeholder')).toBe('Write a note…');
        expect(surface.getAttribute('data-placeholder')).toBe('Write a note…');
        expect(surface.style.minHeight).toBe('6rem');
        expect(surface.style.maxHeight).toBe('20rem');
        expect(controller.IsEmpty).toBe(true);
        expect(surface.classList.contains('mj-he-surface--empty')).toBe(true);

        controller.WriteHTML('<div>Hello</div>');
        expect(controller.IsEmpty).toBe(false);
        expect(surface.classList.contains('mj-he-surface--empty')).toBe(false);

        surface.dispatchEvent(new Event('focus'));
        expect(controller.HasFocus).toBe(true);
        expect(controller.RootElement.classList.contains('mj-he--focused')).toBe(true);

        surface.dispatchEvent(new Event('blur'));
        expect(controller.HasFocus).toBe(false);
        expect(controller.RootElement.classList.contains('mj-he--focused')).toBe(false);
        expect(focusEvents).toEqual([true, false]);
    });

    it('handles ReadOnly and Disabled states with proper ARIA attributes and keyboard focus', () => {
        const { host, controller } = mount({ ReadOnly: true });
        expect(controller.SurfaceElement.getAttribute('contenteditable')).toBe('false');
        expect(controller.SurfaceElement.getAttribute('aria-readonly')).toBe('true');
        expect(controller.SurfaceElement.getAttribute('aria-disabled')).toBeNull();
        expect(controller.SurfaceElement.getAttribute('tabindex')).toBe('0');
        expect((host.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(true);

        controller.Update({ ReadOnly: false, Disabled: true });
        expect(controller.SurfaceElement.getAttribute('aria-disabled')).toBe('true');
        expect(controller.SurfaceElement.getAttribute('aria-readonly')).toBeNull();
        expect(controller.SurfaceElement.getAttribute('tabindex')).toBeNull();
        expect(controller.RootElement.classList.contains('mj-he--disabled')).toBe(true);
    });

    it('fires ContentChange, PathChange, UndoStateChange, PasteImage, BeforePaste, and AfterPaste', () => {
        const contentEvents: HtmlEditorContentChangeEvent[] = [];
        const pathEvents: HtmlEditorPathChangeEvent[] = [];
        const undoEvents: HtmlEditorUndoStateChangeEvent[] = [];
        const pasteImages: HtmlEditorPasteImageEvent[] = [];
        const afterPastes: AfterPasteEventArgs[] = [];

        const { host, controller } = mount({
            InitialHtml: '<div>ab</div>',
            OnContentChange: (e) => contentEvents.push(e),
            OnPathChange: (e) => pathEvents.push(e),
            OnUndoStateChange: (e) => undoEvents.push(e),
            OnPasteImage: (e) => pasteImages.push(e),
            OnBeforePaste: (e) => {
                if (e.Fragment.textContent === 'BLOCK') {
                    e.Cancel = true;
                }
            },
            OnAfterPaste: (e) => afterPastes.push(e),
        });

        selectFirstBlock(controller.SurfaceElement);
        (host.querySelector('button[data-command="bold"]') as HTMLButtonElement).click();
        expect(controller.GetHTML()).toBe('<div><b>ab</b></div>');
        expect(contentEvents.at(-1)).toEqual(new HtmlEditorContentChangeEvent('<div><b>ab</b></div>', true));
        expect(pathEvents.at(-1)?.Path).toBe('DIV>B');
        expect(undoEvents.at(-1)).toEqual(new HtmlEditorUndoStateChangeEvent(true, false));

        // Canceled paste does not fire AfterPaste.
        placeCaretAtEnd(controller.SurfaceElement);
        controller.Engine?.InsertHTML('BLOCK', true);
        expect(afterPastes).toHaveLength(0);

        // Allowed paste fires AfterPaste.
        controller.Engine?.InsertHTML('!', true);
        expect(afterPastes).toHaveLength(1);

        // PasteImage emits event without inlining under default 'event' mode.
        controller.Engine?.NotifyPasteImage(new File(['x'], 'shot.png', { type: 'image/png' }));
        expect(pasteImages.map((e) => e.File.name)).toEqual(['shot.png']);
        expect(controller.SurfaceElement.querySelector('img')).toBeNull();
    });

    it('supports data-uri image paste with MIME allowlist and MaxImageDataUriChars limit', async () => {
        const { controller } = mount({
            InitialHtml: '<div>a</div>',
            ImagePaste: 'data-uri',
            MaxImageDataUriChars: 2048,
        });
        placeCaretAtEnd(controller.SurfaceElement);
        // Disallowed MIME type is rejected.
        controller.Engine?.NotifyPasteImage(new File(['x'], 'bad.exe', { type: 'application/octet-stream' }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(controller.SurfaceElement.querySelector('img')).toBeNull();

        // Allowed image MIME is inlined.
        controller.Engine?.NotifyPasteImage(new File(['x'], 'ok.png', { type: 'image/png' }));
        await vi.waitFor(() => expect(controller.SurfaceElement.querySelector('img')).not.toBeNull());
        expect(controller.SurfaceElement.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    });

    it('toggles ShowToolbar dynamically and wires Ctrl/Cmd+K shortcut', () => {
        const { host, controller } = mount({ InitialHtml: '<div>ab</div>' });
        selectFirstBlock(controller.SurfaceElement);
        const keyEvent = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
        controller.SurfaceElement.dispatchEvent(keyEvent);
        expect(keyEvent.defaultPrevented).toBe(true);
        expect(host.querySelector('.mj-he-link-editor-input')).not.toBeNull();

        controller.Update({ ShowToolbar: false });
        expect(host.querySelector('.mj-he-toolbar')).toBeNull();
        expect(controller.RootElement.classList.contains('mj-he--no-toolbar')).toBe(true);
    });

    it('preserves Engine identity, undo history, and routes latest DidError/WillCutCopy when Config is value-equal (F-1)', () => {
        const errorsV1: unknown[] = [];
        const errorsV2: unknown[] = [];
        const { controller } = mount({
            InitialHtml: '<div>a</div>',
            Config: {
                SanitizeProfile: 'email',
                BlockAttributes: { 'data-block': '1' },
                TagAttributes: { P: { class: 'lead' } },
                Blacklist: ['FONT'],
                DidError: (err) => errorsV1.push(err),
                WillCutCopy: (html) => `v1:${html}`,
            },
        });

        const initialEngine = controller.Engine;
        expect(initialEngine).not.toBeNull();

        selectFirstBlock(controller.SurfaceElement);
        initialEngine!.ExecuteCommand('bold');
        expect(initialEngine!.CanUndo).toBe(true);

        // Fresh Config object with identical nested values + new inline DidError / WillCutCopy closures.
        controller.Update({
            Config: {
                SanitizeProfile: 'email',
                BlockAttributes: { 'data-block': '1' },
                TagAttributes: { P: { class: 'lead' } },
                Blacklist: ['FONT'],
                DidError: (err) => errorsV2.push(err),
                WillCutCopy: (html) => `v2:${html}`,
            },
        });

        expect(controller.Engine).toBe(initialEngine);
        expect(controller.Engine?.CanUndo).toBe(true);

        // Latest WillCutCopy is invoked through the stable proxy without rebuilding.
        expect(controller.Engine?.WillCutCopy?.('<b>a</b>')).toBe('v2:<b>a</b>');

        // Latest DidError is invoked when an engine listener throws.
        const boom = new Error('handler failure');
        initialEngine!.On('focus', () => {
            throw boom;
        });
        controller.SurfaceElement.dispatchEvent(new Event('focus'));
        expect(errorsV1).toEqual([]);
        expect(errorsV2).toEqual([boom]);

        // Changing a nested TagAttributes value DOES rebuild the engine.
        controller.Update({
            Config: {
                SanitizeProfile: 'email',
                BlockAttributes: { 'data-block': '1' },
                TagAttributes: { P: { class: 'body' } },
                Blacklist: ['FONT'],
            },
        });
        expect(controller.Engine).not.toBe(initialEngine);
        expect(controller.Engine?.TagAttributes).toEqual({ P: { class: 'body' } });
    });

    it('restores constructor defaults when Update() passes explicit undefined (F-2)', () => {
        const { host, controller } = mount({
            ReadOnly: true,
            Disabled: false,
            ShowToolbar: false,
            Placeholder: 'Custom placeholder',
            AriaLabel: 'Custom label',
            MinHeight: '4rem',
            MaxHeight: '12rem',
            ImagePaste: 'data-uri',
            Config: { SanitizeProfile: 'email' },
        });

        expect(controller.SurfaceElement.getAttribute('contenteditable')).toBe('false');
        expect(controller.SurfaceElement.getAttribute('aria-readonly')).toBe('true');
        expect(host.querySelector('.mj-he-toolbar')).toBeNull();
        const engineBeforeReset = controller.Engine;

        controller.Update({
            ReadOnly: undefined,
            ShowToolbar: undefined,
            Placeholder: undefined,
            AriaLabel: undefined,
            MinHeight: undefined,
            MaxHeight: undefined,
            ImagePaste: undefined,
            Config: undefined,
        });

        expect(controller.SurfaceElement.getAttribute('contenteditable')).toBe('true');
        expect(controller.SurfaceElement.getAttribute('aria-readonly')).toBeNull();
        expect(controller.SurfaceElement.getAttribute('tabindex')).toBeNull();
        expect(controller.RootElement.classList.contains('mj-he--readonly')).toBe(false);
        expect(host.querySelector('.mj-he-toolbar')).not.toBeNull();
        expect((host.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(false);
        expect(controller.SurfaceElement.getAttribute('aria-placeholder')).toBeNull();
        expect(controller.SurfaceElement.getAttribute('aria-label')).toBe('HTML editor');
        expect(controller.SurfaceElement.style.minHeight).toBe('10rem');
        expect(controller.SurfaceElement.style.maxHeight).toBe('');
        expect(controller.Engine).not.toBe(engineBeforeReset);

        // Disabled true -> undefined also restores editable state.
        controller.Update({ Disabled: true });
        expect(controller.SurfaceElement.getAttribute('contenteditable')).toBe('false');
        expect(controller.SurfaceElement.getAttribute('aria-disabled')).toBe('true');

        controller.Update({ Disabled: undefined });
        expect(controller.SurfaceElement.getAttribute('contenteditable')).toBe('true');
        expect(controller.SurfaceElement.getAttribute('aria-disabled')).toBeNull();
        expect((host.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(false);
    });

    it('preserves focused toolbar button and roving tab stop across unrelated Update() calls (F-3)', () => {
        const { host, controller } = mount({
            ToolbarItems: ['bold', 'italic', 'underline'],
            Placeholder: 'Initial',
        });

        const italicBtn = host.querySelector('button[data-command="italic"]') as HTMLButtonElement;
        italicBtn.focus();
        expect(document.activeElement).toBe(italicBtn);
        expect(italicBtn.tabIndex).toBe(0);

        // Unrelated option update must NOT rebuild toolbar buttons or drop focus.
        controller.Update({ Placeholder: 'Updated' });
        expect(host.querySelector('button[data-command="italic"]')).toBe(italicBtn);
        expect(document.activeElement).toBe(italicBtn);
        expect(italicBtn.tabIndex).toBe(0);

        // Fresh inline ToolbarItems array with identical content must also keep focus intact.
        controller.Update({ ToolbarItems: ['bold', 'italic', 'underline'] });
        expect(host.querySelector('button[data-command="italic"]')).toBe(italicBtn);
        expect(document.activeElement).toBe(italicBtn);
        expect(italicBtn.tabIndex).toBe(0);
    });
});
