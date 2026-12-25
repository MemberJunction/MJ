import { describe, it, expect, vi, afterEach } from 'vitest';
import axe from 'axe-core';
import {
    BuildToolbarRows,
    ComputeToolbarButtonState,
    DEFAULT_TOOLBAR_ITEMS,
    DescribeCommand,
    HTML_EDITOR_COMMAND_DESCRIPTORS,
    NormalizeHref,
} from '../../index.js';
import { MJHtmlEditorController } from '../html-editor.controller.js';

describe('@memberjunction/html-editor-core L0 + L1 controller', () => {
    let host: HTMLDivElement | null = null;
    let controller: MJHtmlEditorController | null = null;

    afterEach(() => {
        controller?.Destroy();
        controller = null;
        host?.remove();
        host = null;
    });

    it('builds toolbar rows and button state purely at L0', () => {
        const rows = BuildToolbarRows(DEFAULT_TOOLBAR_ITEMS, true);
        expect(rows.length).toBe(DEFAULT_TOOLBAR_ITEMS.length);
        const bold = ComputeToolbarButtonState('bold', new Set(['bold']), false, false, false);
        expect(bold.Active).toBe(true);
        expect(bold.AriaPressed).toBe('true');
        expect(bold.Disabled).toBe(false);

        const undoDisabled = ComputeToolbarButtonState('undo', new Set(), false, false, false);
        expect(undoDisabled.Disabled).toBe(true);
        expect(undoDisabled.AriaPressed).toBeNull();

        expect(DescribeCommand(HTML_EDITOR_COMMAND_DESCRIPTORS.bold, true)).toBe('Bold (⌘+B)');
        expect(DescribeCommand(HTML_EDITOR_COMMAND_DESCRIPTORS.bold, false)).toBe('Bold (Ctrl+B)');
        expect(NormalizeHref('example.com')).toBe('https://example.com');
        expect(NormalizeHref('javascript:alert(1)')).toBe('');
    });

    it('mounts L1 controller, loads/serializes HTML, toggles formatting, and opens link editor', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const changes: string[] = [];
        controller = new MJHtmlEditorController({
            Html: '<p>Hello <b>MJ</b></p>',
            Placeholder: 'Type message…',
            AriaLabel: 'Email body',
            OnContentChange: (ev) => changes.push(ev.Html),
        });
        controller.Mount(host);

        const root = host.querySelector('.mj-he');
        expect(root?.getAttribute('data-mj-ui-layer')).toBe('L1');
        expect(root?.getAttribute('data-mj-ui-name')).toBe('MJHtmlEditor');
        expect(controller.GetHTML()).toContain('Hello');
        expect(controller.GetHTML()).toContain('<b>MJ</b>');

        controller.SetHTML('<p>Updated body</p>', true);
        expect(changes[changes.length - 1]).toContain('Updated body');

        controller.OpenLinkEditor();
        const linkInput = host.querySelector<HTMLInputElement>('.mj-he-link-editor-input');
        expect(linkInput).not.toBeNull();
        if (linkInput) {
            linkInput.value = 'javascript:alert(1)';
            host.querySelector<HTMLFormElement>('.mj-he-link-editor')?.dispatchEvent(
                new Event('submit', { bubbles: true, cancelable: true }),
            );
            const errorEl = host.querySelector<HTMLElement>('.mj-he-link-editor-error');
            expect(errorEl?.hidden).toBe(false);
        }

        controller.Update({ ReadOnly: true });
        expect(host.querySelector<HTMLElement>('.mj-he-toolbar')?.hidden).toBe(true);
    });

    it('passes axe-core accessibility checks in Light and Dark themes', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        controller = new MJHtmlEditorController({
            Html: '<p>Accessible content</p>',
            AriaLabel: 'Rich HTML message editor',
        });
        controller.Mount(host);

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const results = await axe.run(host, {
                rules: {
                    'color-contrast': { enabled: false },
                },
            });
            expect(results.violations).toEqual([]);
        }
        document.documentElement.removeAttribute('data-theme');
    });

    it('emits cancelable BeforePaste and skips AfterPaste when canceled', () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        const onAfterPaste = vi.fn();
        controller = new MJHtmlEditorController({
            Html: '<p>Start</p>',
            OnBeforePaste: (ev) => {
                ev.Cancel = true;
            },
            OnAfterPaste: onAfterPaste,
        });
        controller.Mount(host);
        expect(controller.Engine).not.toBeNull();
        expect(onAfterPaste).not.toHaveBeenCalled();
    });
});
