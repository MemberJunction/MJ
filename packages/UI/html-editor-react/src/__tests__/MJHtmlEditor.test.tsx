import { createRef, StrictMode, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HtmlEditorContentChangeEvent } from '@memberjunction/html-editor-core';
import { MJHtmlEditor, type MJHtmlEditorHandle } from '../index.js';

function selectFirstBlock(surface: HTMLElement): void {
    const range = document.createRange();
    range.selectNodeContents(surface.firstElementChild as Element);
    const selection = document.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
}

describe('MJHtmlEditor (L1R React wrapper)', () => {
    afterEach(() => {
        cleanup();
        document.getSelection()?.removeAllRanges();
        vi.restoreAllMocks();
    });

    it('mounts MJHtmlEditorController under StrictMode with toolbar, accessible surface, and clean unmount', () => {
        const { container, unmount } = render(
            <StrictMode>
                <MJHtmlEditor
                    TestId="editor-host"
                    Placeholder="Write HTML…"
                    AriaLabel="Rich HTML note"
                    MinHeight="8rem"
                    MaxHeight="24rem"
                />
            </StrictMode>,
        );

        const host = screen.getByTestId('editor-host');
        expect(host.getAttribute('data-mj-ui-layer')).toBe('L1R');
        expect(container.querySelector('.mj-he-toolbar[role="toolbar"]')).not.toBeNull();

        const surface = screen.getByRole('textbox', { name: 'Rich HTML note' });
        expect(surface.getAttribute('aria-multiline')).toBe('true');
        expect(surface.getAttribute('aria-placeholder')).toBe('Write HTML…');
        expect(surface.style.minHeight).toBe('8rem');
        expect(surface.style.maxHeight).toBe('24rem');

        unmount();
        expect(container.querySelector('.mj-he')).toBeNull();
    });

    it('supports controlled Value updates, toolbar formatting, inline link popover, and echo suppression', () => {
        const contentChanges: HtmlEditorContentChangeEvent[] = [];

        function Harness() {
            const [html, setHtml] = useState('<div>Hello React</div>');
            return (
                <div>
                    <MJHtmlEditor
                        Value={html}
                        OnContentChange={(e) => {
                            contentChanges.push(e);
                            setHtml(e.Html);
                        }}
                    />
                    <output data-testid="html-preview">{html}</output>
                </div>
            );
        }

        const { container } = render(<Harness />);
        const surface = container.querySelector('.mj-he-surface') as HTMLElement;
        expect(surface.innerHTML).toBe('<div>Hello React</div>');

        selectFirstBlock(surface);
        fireEvent.click(container.querySelector('button[data-command="bold"]') as HTMLButtonElement);
        expect(screen.getByTestId('html-preview').textContent).toBe('<div><b>Hello React</b></div>');
        expect(contentChanges.at(-1)?.IsUserChange).toBe(true);

        // Apply link via the shared L1 inline link popover.
        selectFirstBlock(surface);
        fireEvent.click(container.querySelector('button[data-command="link"]') as HTMLButtonElement);
        const linkInput = container.querySelector('.mj-he-link-editor-input') as HTMLInputElement;
        expect(linkInput).not.toBeNull();
        fireEvent.input(linkInput, { target: { value: 'memberjunction.org' } });
        fireEvent.submit(container.querySelector('.mj-he-link-editor') as HTMLFormElement);

        expect(screen.getByTestId('html-preview').textContent).toBe(
            '<div><b><a href="https://memberjunction.org">Hello React</a></b></div>',
        );
        expect(container.querySelector('.mj-he-link-editor')).toBeNull();
    });

    it('reactively updates ShowToolbar, Disabled, ReadOnly, and ToolbarItems props', () => {
        const { container, rerender } = render(
            <MJHtmlEditor DefaultValue="<div>Body</div>" ToolbarItems={['bold', 'italic']} />,
        );
        expect(Array.from(container.querySelectorAll('button[data-command]')).map((b) => b.getAttribute('data-command'))).toEqual([
            'bold',
            'italic',
        ]);

        rerender(<MJHtmlEditor DefaultValue="<div>Body</div>" ToolbarItems={['bold', 'italic']} ReadOnly={true} />);
        const surface = container.querySelector('.mj-he-surface') as HTMLElement;
        expect(surface.getAttribute('aria-readonly')).toBe('true');
        expect(surface.getAttribute('tabindex')).toBe('0');
        expect((container.querySelector('button[data-command="bold"]') as HTMLButtonElement).disabled).toBe(true);

        rerender(<MJHtmlEditor DefaultValue="<div>Body</div>" ShowToolbar={false} Disabled={true} />);
        expect(container.querySelector('.mj-he-toolbar')).toBeNull();
        expect(surface.getAttribute('aria-disabled')).toBe('true');
    });

    it('exposes imperative handle methods and bridges cancelable OnBeforePaste + OnAfterPaste + OnFocusChange', () => {
        const handleRef = createRef<MJHtmlEditorHandle>();
        const focusLog: boolean[] = [];
        const afterPasteLog: string[] = [];

        const { container } = render(
            <MJHtmlEditor
                ref={handleRef}
                DefaultValue="<div>Start</div>"
                OnFocusChange={(focused) => focusLog.push(focused)}
                OnBeforePaste={(args) => {
                    if (args.Fragment.textContent === 'DENY') {
                        args.Cancel = true;
                    }
                }}
                OnAfterPaste={(args) => afterPasteLog.push(args.Html)}
            />,
        );

        expect(handleRef.current?.GetHTML()).toBe('<div>Start</div>');
        expect(handleRef.current?.Engine).not.toBeNull();
        expect(handleRef.current?.Controller).not.toBeNull();

        handleRef.current?.SetHTML('<div>Updated</div>');
        expect(handleRef.current?.GetHTML()).toBe('<div>Updated</div>');

        const surface = container.querySelector('.mj-he-surface') as HTMLElement;
        fireEvent.focus(surface);
        fireEvent.blur(surface);
        expect(focusLog).toEqual([true, false]);

        handleRef.current?.Engine?.InsertHTML('DENY', true);
        expect(afterPasteLog).toEqual([]);

        handleRef.current?.OpenLinkEditor();
        expect(container.querySelector('.mj-he-link-editor-input')).not.toBeNull();
    });
});
