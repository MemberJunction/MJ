import { NormalizeHref } from '../toolbar-config.js';
import { OwnerDocumentOf } from './engine/node/utils.js';

let nextEditorId = 0;

const INVALID_HREF_MESSAGE = 'Enter a valid http, https, mailto, tel, or relative address.';

/** Options for mounting {@link HtmlEditorLinkEditorPopover}. */
export interface HtmlEditorLinkEditorOptions {
    /** The address to start from — the selection's current link, if any. */
    InitialHref?: string | null;
    /** Whether the selection is already a link, which enables the Remove button. */
    HasExistingLink?: boolean;
    /** Invoked with a normalized, safe address on submit. */
    OnApply?: (href: string) => void;
    /** Invoked when the user clicks Remove or submits an empty address on an existing link. */
    OnRemove?: () => void;
    /** Invoked when the user cancels via button, Escape, or submitting empty without an existing link. */
    OnCancel?: () => void;
}

/**
 * Pure L1 Vanilla DOM inline link editor popover mounted beneath the formatting toolbar.
 *
 * Opens with the current link address (or empty), focuses and selects the URL input, validates
 * and normalizes via `NormalizeHref`, and presents accessible `role="alert"` inline feedback
 * on rejected schemes (`javascript:`, `ftp:`, etc.). Button order follows MJ convention:
 * destructive (Remove, when editing an existing link), affirmative (Apply), Cancel.
 */
export class HtmlEditorLinkEditorPopover {
    private readonly container: HTMLElement;
    private readonly doc: Document;
    private readonly formEl: HTMLFormElement;
    private readonly inputEl: HTMLInputElement;
    private readonly actionsEl: HTMLDivElement;
    private removeBtn: HTMLButtonElement | null = null;
    private errorEl: HTMLParagraphElement | null = null;

    private options: HtmlEditorLinkEditorOptions;
    private href: string;
    private hasExistingLink: boolean;
    private errorMessage: string | null = null;
    private destroyed = false;

    /** Unique id linking `<label for>` to the URL `<input>`. */
    public readonly InputId: string;
    /** Unique id linking `aria-describedby` to the inline validation `<p role="alert">`. */
    public readonly ErrorId: string;

    constructor(container: HTMLElement, options: HtmlEditorLinkEditorOptions = {}) {
        this.container = container;
        this.doc = OwnerDocumentOf(container);
        this.options = { ...options };
        this.href = options.InitialHref ?? '';
        this.hasExistingLink = options.HasExistingLink ?? false;
        this.InputId = `mj-he-link-input-${(nextEditorId += 1)}`;
        this.ErrorId = `${this.InputId}-error`;

        this.formEl = this.doc.createElement('form');
        this.formEl.className = 'mj-he-link-editor';

        const label = this.doc.createElement('label');
        label.className = 'mj-he-link-editor-label';
        label.setAttribute('for', this.InputId);
        label.textContent = 'Link address';

        this.inputEl = this.createInputElement();
        this.actionsEl = this.doc.createElement('div');
        this.actionsEl.className = 'mj-he-link-editor-actions';

        this.formEl.append(label, this.inputEl, this.actionsEl);
        this.renderActionButtons();
        this.attachListeners();
        this.container.appendChild(this.formEl);
        this.FocusInput();
    }

    /** Root `<form>` element rendered by this popover. */
    public get Element(): HTMLFormElement {
        return this.formEl;
    }

    /** Current URL input value. */
    public get Href(): string {
        return this.href;
    }

    /** Current inline validation error message, or `null` when valid. */
    public get ErrorMessage(): string | null {
        return this.errorMessage;
    }

    /** Update popover inputs (e.g. when re-invoking Cmd/Ctrl+K while already open). */
    public Update(patch: Partial<HtmlEditorLinkEditorOptions>): void {
        if (this.destroyed) {
            return;
        }
        this.options = { ...this.options, ...patch };
        if ('InitialHref' in patch) {
            this.href = patch.InitialHref ?? '';
            this.inputEl.value = this.href;
            this.setError(null);
        }
        if ('HasExistingLink' in patch) {
            const next = patch.HasExistingLink ?? false;
            if (next !== this.hasExistingLink) {
                this.hasExistingLink = next;
                this.renderActionButtons();
            }
        }
    }

    /** Move keyboard focus into the URL input and select its contents. */
    public FocusInput(): void {
        if (this.destroyed) {
            return;
        }
        this.inputEl.focus();
        this.inputEl.select();
    }

    /** Tear down listeners and remove the popover from the DOM. */
    public Destroy(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        this.formEl.removeEventListener('submit', this.handleSubmit);
        this.formEl.removeEventListener('keydown', this.handleKeydown);
        this.inputEl.removeEventListener('input', this.handleInput);
        this.formEl.remove();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private createInputElement(): HTMLInputElement {
        const input = this.doc.createElement('input');
        input.className = 'mj-input mj-he-link-editor-input';
        input.type = 'text';
        input.id = this.InputId;
        input.value = this.href;
        input.placeholder = 'https://example.com';
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('autocapitalize', 'off');
        input.setAttribute('spellcheck', 'false');
        return input;
    }

    private renderActionButtons(): void {
        this.actionsEl.replaceChildren();
        this.removeBtn = null;

        // MJ button order: destructive far left, then affirmative Apply, then Cancel.
        if (this.hasExistingLink) {
            this.removeBtn = this.createActionButton('Remove', 'danger', 'button', () => {
                this.options.OnRemove?.();
            });
            this.actionsEl.appendChild(this.removeBtn);
        }

        const applyBtn = this.createActionButton('Apply', 'primary', 'submit');
        const cancelBtn = this.createActionButton('Cancel', 'outline', 'button', () => {
            this.options.OnCancel?.();
        });
        this.actionsEl.append(applyBtn, cancelBtn);
    }

    private createActionButton(
        label: string,
        variant: 'danger' | 'primary' | 'outline',
        type: 'button' | 'submit',
        onClick?: () => void,
    ): HTMLButtonElement {
        const button = this.doc.createElement('button');
        button.type = type;
        button.className = `mj-he-link-editor-btn mj-he-link-editor-btn--${variant}`;
        button.setAttribute('data-variant', variant);
        button.textContent = label;
        if (onClick) {
            button.addEventListener('click', onClick);
        }
        return button;
    }

    private attachListeners(): void {
        this.formEl.addEventListener('submit', this.handleSubmit);
        this.formEl.addEventListener('keydown', this.handleKeydown);
        this.inputEl.addEventListener('input', this.handleInput);
    }

    private readonly handleInput = (): void => {
        this.href = this.inputEl.value;
        this.setError(null);
    };

    private readonly handleKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.options.OnCancel?.();
        }
    };

    private readonly handleSubmit = (event: Event): void => {
        event.preventDefault();
        this.href = this.inputEl.value;
        if (this.href.trim() === '') {
            this.setError(null);
            if (this.hasExistingLink) {
                this.options.OnRemove?.();
            } else {
                this.options.OnCancel?.();
            }
            return;
        }
        const normalized = NormalizeHref(this.href);
        if (normalized === '') {
            this.setError(INVALID_HREF_MESSAGE);
            this.FocusInput();
            return;
        }
        this.setError(null);
        this.options.OnApply?.(normalized);
    };

    private setError(message: string | null): void {
        this.errorMessage = message;
        if (message) {
            this.inputEl.setAttribute('aria-invalid', 'true');
            this.inputEl.setAttribute('aria-describedby', this.ErrorId);
            if (!this.errorEl) {
                this.errorEl = this.doc.createElement('p');
                this.errorEl.className = 'mj-he-link-editor-error';
                this.errorEl.id = this.ErrorId;
                this.errorEl.setAttribute('role', 'alert');
                this.formEl.appendChild(this.errorEl);
            }
            this.errorEl.textContent = message;
        } else {
            this.inputEl.removeAttribute('aria-invalid');
            this.inputEl.removeAttribute('aria-describedby');
            if (this.errorEl) {
                this.errorEl.remove();
                this.errorEl = null;
            }
        }
    }
}
