import { describe, it, expect } from 'vitest';
import { capture, click, query, queryAll, renderComponentFixture, typeInto } from '@memberjunction/ng-test-utils';
import { HtmlEditorLinkEditorComponent } from './html-editor-link-editor.component';

/**
 * DOM spec for <mj-html-editor-link-editor>: the inline popover on its own, apart from the
 * toolbar that hosts it. Covers prefill, focus on open, address normalization on Apply,
 * what a blank address means, Remove/Cancel/Escape, and MJ's button order.
 */
function submit(f: { nativeElement: HTMLElement }): void {
    (f.nativeElement.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
}

describe('HtmlEditorLinkEditorComponent (DOM)', () => {
    it('renders a labelled .mj-input, prefilled with the current address, and focuses it without duplicate form aria-labelledby', () => {
        const f = renderComponentFixture(HtmlEditorLinkEditorComponent, { inputs: { InitialHref: 'https://x.y', HasExistingLink: true } });
        const input = query(f, '.mj-he-link-editor-input') as HTMLInputElement;
        expect(input.classList.contains('mj-input')).toBe(true);
        expect(input.value).toBe('https://x.y');
        expect(document.activeElement).toBe(input);
        const label = query(f, 'label') as HTMLLabelElement;
        expect(label.getAttribute('for')).toBe(input.id);
        expect(query(f, 'form')?.getAttribute('aria-labelledby')).toBeNull();
    });

    it('applies a normalized address on submit, including bare host:port', () => {
        const f = renderComponentFixture(HtmlEditorLinkEditorComponent);
        const applied = capture(f.componentInstance.LinkApplyRequested);
        typeInto(f, '.mj-he-link-editor-input', 'example.com/path');
        submit(f);
        typeInto(f, '.mj-he-link-editor-input', 'localhost:4200/docs');
        submit(f);
        expect(applied).toEqual(['https://example.com/path', 'https://localhost:4200/docs']);
    });

    it('keeps the popover open with aria-invalid and a visible error on rejected addresses', () => {
        const f = renderComponentFixture(HtmlEditorLinkEditorComponent);
        const applied = capture(f.componentInstance.LinkApplyRequested);
        const canceled = capture(f.componentInstance.LinkCancelRequested);
        const input = query(f, '.mj-he-link-editor-input') as HTMLInputElement;

        for (const bad of ['javascript:alert(1)', 'ftp://example.com', 'sms:+15551234']) {
            typeInto(f, '.mj-he-link-editor-input', bad);
            submit(f);
            f.detectChanges();
            expect(applied).toEqual([]);
            expect(canceled).toEqual([]);
            expect(input.getAttribute('aria-invalid')).toBe('true');
            const alert = query(f, '.mj-he-link-editor-error[role="alert"]');
            expect(alert?.textContent?.trim().length).toBeGreaterThan(0);
            expect(input.getAttribute('aria-describedby')).toBe(alert?.id);
        }

        // Editing the input clears the error state.
        typeInto(f, '.mj-he-link-editor-input', 'https://example.com');
        f.detectChanges();
        expect(input.getAttribute('aria-invalid')).toBeNull();
        expect(query(f, '.mj-he-link-editor-error')).toBeNull();
    });

    it('treats a blank address as Remove when linked, and as Cancel when not', () => {
        const linked = renderComponentFixture(HtmlEditorLinkEditorComponent, { inputs: { InitialHref: 'https://x.y', HasExistingLink: true } });
        const removed = capture(linked.componentInstance.LinkRemoveRequested);
        typeInto(linked, '.mj-he-link-editor-input', '   ');
        submit(linked);
        expect(removed).toHaveLength(1);

        const plain = renderComponentFixture(HtmlEditorLinkEditorComponent);
        const canceled = capture(plain.componentInstance.LinkCancelRequested);
        const applied = capture(plain.componentInstance.LinkApplyRequested);
        submit(plain);
        expect(canceled).toHaveLength(1);
        expect(applied).toEqual([]);
    });

    it('shows Remove only for an existing link, and orders buttons Remove, Apply, Cancel', () => {
        const plain = renderComponentFixture(HtmlEditorLinkEditorComponent);
        expect(queryAll(plain, '.mj-he-link-editor-actions button').map((b) => b.textContent?.trim())).toEqual(['Apply', 'Cancel']);

        const linked = renderComponentFixture(HtmlEditorLinkEditorComponent, { inputs: { InitialHref: 'https://x.y', HasExistingLink: true } });
        expect(queryAll(linked, '.mj-he-link-editor-actions button').map((b) => b.textContent?.trim())).toEqual(['Remove', 'Apply', 'Cancel']);
        const removed = capture(linked.componentInstance.LinkRemoveRequested);
        (queryAll(linked, '.mj-he-link-editor-actions button')[0] as HTMLButtonElement).click();
        expect(removed).toHaveLength(1);
    });

    it('cancels on the Cancel button and on Escape', () => {
        const f = renderComponentFixture(HtmlEditorLinkEditorComponent);
        const canceled = capture(f.componentInstance.LinkCancelRequested);
        click(f, '.mj-he-link-editor-actions button:last-child');
        (query(f, '.mj-he-link-editor-input') as HTMLInputElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(canceled).toHaveLength(2);
    });
});
