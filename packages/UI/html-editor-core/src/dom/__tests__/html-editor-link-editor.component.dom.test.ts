import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HtmlEditorLinkEditorPopover, type HtmlEditorLinkEditorOptions } from '../link-editor-popover.js';

/**
 * DOM spec for the L1 inline link editor popover (`HtmlEditorLinkEditorPopover`).
 * Covers prefill, focus on open, address normalization on Apply, what a blank address means,
 * Remove/Cancel/Escape, accessible validation alerts, and MJ's button order.
 */
function submit(host: HTMLElement): void {
    (host.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
}

function typeInto(host: HTMLElement, selector: string, value: string): void {
    const input = host.querySelector(selector) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('HtmlEditorLinkEditorPopover (DOM)', () => {
    let popovers: HtmlEditorLinkEditorPopover[] = [];

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        for (const popover of popovers) {
            popover.Destroy();
        }
        popovers = [];
    });

    function mount(options: HtmlEditorLinkEditorOptions = {}) {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const applied: string[] = [];
        const removed: number[] = [];
        const canceled: number[] = [];
        const popover = new HtmlEditorLinkEditorPopover(host, {
            ...options,
            OnApply: (href) => {
                applied.push(href);
                options.OnApply?.(href);
            },
            OnRemove: () => {
                removed.push(1);
                options.OnRemove?.();
            },
            OnCancel: () => {
                canceled.push(1);
                options.OnCancel?.();
            },
        });
        popovers.push(popover);
        return { host, popover, applied, removed, canceled };
    }

    it('renders a labelled .mj-input, prefilled with the current address, and focuses it without duplicate form aria-labelledby', () => {
        const { host } = mount({ InitialHref: 'https://x.y', HasExistingLink: true });
        const input = host.querySelector('.mj-he-link-editor-input') as HTMLInputElement;
        expect(input.classList.contains('mj-input')).toBe(true);
        expect(input.value).toBe('https://x.y');
        expect(document.activeElement).toBe(input);
        const label = host.querySelector('label') as HTMLLabelElement;
        expect(label.getAttribute('for')).toBe(input.id);
        expect(host.querySelector('form')?.getAttribute('aria-labelledby')).toBeNull();
    });

    it('applies a normalized address on submit, including bare host:port', () => {
        const { host, applied } = mount();
        typeInto(host, '.mj-he-link-editor-input', 'example.com/path');
        submit(host);
        typeInto(host, '.mj-he-link-editor-input', 'localhost:4200/docs');
        submit(host);
        expect(applied).toEqual(['https://example.com/path', 'https://localhost:4200/docs']);
    });

    it('keeps the popover open with aria-invalid and a visible error on rejected addresses', () => {
        const { host, applied, canceled } = mount();
        const input = host.querySelector('.mj-he-link-editor-input') as HTMLInputElement;

        for (const bad of ['javascript:alert(1)', 'ftp://example.com', 'sms:+15551234']) {
            typeInto(host, '.mj-he-link-editor-input', bad);
            submit(host);
            expect(applied).toEqual([]);
            expect(canceled).toEqual([]);
            expect(input.getAttribute('aria-invalid')).toBe('true');
            const alert = host.querySelector('.mj-he-link-editor-error[role="alert"]');
            expect(alert?.textContent?.trim().length).toBeGreaterThan(0);
            expect(input.getAttribute('aria-describedby')).toBe(alert?.id);
        }

        // Editing the input clears the error state.
        typeInto(host, '.mj-he-link-editor-input', 'https://example.com');
        expect(input.getAttribute('aria-invalid')).toBeNull();
        expect(host.querySelector('.mj-he-link-editor-error')).toBeNull();
    });

    it('treats a blank address as Remove when linked, and as Cancel when not', () => {
        const linked = mount({ InitialHref: 'https://x.y', HasExistingLink: true });
        typeInto(linked.host, '.mj-he-link-editor-input', '   ');
        submit(linked.host);
        expect(linked.removed).toHaveLength(1);

        const plain = mount();
        submit(plain.host);
        expect(plain.canceled).toHaveLength(1);
        expect(plain.applied).toEqual([]);
    });

    it('shows Remove only for an existing link, and orders buttons Remove, Apply, Cancel', () => {
        const plain = mount();
        expect(
            Array.from(plain.host.querySelectorAll('.mj-he-link-editor-actions button')).map((b) => b.textContent?.trim()),
        ).toEqual(['Apply', 'Cancel']);

        const linked = mount({ InitialHref: 'https://x.y', HasExistingLink: true });
        expect(
            Array.from(linked.host.querySelectorAll('.mj-he-link-editor-actions button')).map((b) => b.textContent?.trim()),
        ).toEqual(['Remove', 'Apply', 'Cancel']);
        (linked.host.querySelectorAll('.mj-he-link-editor-actions button')[0] as HTMLButtonElement).click();
        expect(linked.removed).toHaveLength(1);
    });

    it('cancels on the Cancel button and on Escape', () => {
        const { host, canceled } = mount();
        (host.querySelector('.mj-he-link-editor-actions button:last-child') as HTMLButtonElement).click();
        (host.querySelector('.mj-he-link-editor-input') as HTMLInputElement).dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        expect(canceled).toHaveLength(2);
    });
});
