import {
    BuildInitialEditDrafts, ComputePopoverPosition, FormatCompactRecordID, IsSafePreviewImageUrl, type RecordPreviewDrafts,
    type RecordPreviewAnchorRect, type RecordPreviewData, type RecordPreviewPresentation, type RecordPreviewFieldItemCore,
    type RecordPreviewNavigateEvent
} from '../index.js';

/** Optional host-provided footer action rendered below the body when not in Quick Edit mode. */
export interface RecordPreviewFooterAction {
    ID: string;
    Label: string;
    Icon?: string;
    Variant?: 'primary' | 'secondary' | 'ghost';
    Disabled?: boolean;
    TestId?: string;
    Title?: string;
    OnClick: (event: MouseEvent) => void;
}

/** Controlled state. Hosts pass updated drafts and save results back through Update. */
export interface RecordPreviewPopoverOptions extends RecordPreviewPresentation {
    /** Preserve the supplied order by default. Opt in for primary, secondary, then trailing ghost actions. */
    PrimaryActionFirst?: boolean;
    Summary: RecordPreviewData | null;
    AnchorRect?: RecordPreviewAnchorRect | null;
    /** Presentation mode: 'popover' (default floating dialog anchored to AnchorRect) or 'inline' (docked card in normal flow). */
    Mode?: 'popover' | 'inline';
    Visible?: boolean;
    IsLoading?: boolean;
    AllowQuickEdit?: boolean;
    IsEditing?: boolean;
    IsSavingEdit?: boolean;
    EditDrafts?: RecordPreviewDrafts;
    EditErrorMessage?: string | null;
    FooterActions?: ReadonlyArray<RecordPreviewFooterAction>;
    OnNavigate?: (event: RecordPreviewNavigateEvent, mouse: MouseEvent) => void;
    /** Optional host overrides for the title and clipboard actions. */
    OnTitleClick?: (event: MouseEvent) => void;
    OnCopyRecordID?: (event: MouseEvent) => void;
    OnStartEdit?: (event: MouseEvent) => void;
    OnCancelEdit?: (event?: MouseEvent) => void;
    OnSaveEdit?: (event: MouseEvent) => void;
    OnMouseEnter?: () => void;
    OnMouseLeave?: () => void;
    OnClose?: () => void;
    OnDraftChange?: (name: string, value: string) => void;
    OnCopiedChange?: (copied: boolean) => void;
}

/** Controlled options for a docked/inline {@link MJRecordPreviewCardController}. */
export type RecordPreviewCardOptions = Omit<RecordPreviewPopoverOptions, 'Mode' | 'AnchorRect'>;

export function IsPreviewNewTabClick(event: MouseEvent): boolean {
    return event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1;
}

const prefix = 'mj-record-preview-';
const confirmationMs = 1500; // Keep the clipboard confirmation readable before restoring the abbreviated key.

export class MJRecordPreviewPopoverController {
    private readonly card: HTMLDivElement;
    private readonly document: Document;
    private readonly lifetime = new AbortController();
    private content = new AbortController();
    private copyTimer?: ReturnType<typeof setTimeout>;
    private copyRequest = 0;
    private copyButton?: HTMLButtonElement;
    private readonly editors = new Map<string, HTMLInputElement | HTMLSelectElement>();
    private anchor?: RecordPreviewAnchorRect;
    private layoutKey = '';
    private recordKey = '';

    constructor(private readonly host: HTMLElement, private options: RecordPreviewPopoverOptions) {
        this.document = host.ownerDocument;
        const inline = options.Mode === 'inline';
        this.card = this.element('div', inline ? 'card' : 'popover');
        this.card.setAttribute('role', inline ? 'article' : 'dialog');
        this.card.tabIndex = -1;
        this.card.dataset.mjUiLayer = 'L1';
        this.card.dataset.mjUiName = inline ? 'MJRecordPreviewCardController' : 'MJRecordPreviewPopoverController';
        const { signal } = this.lifetime;
        this.card.addEventListener('mouseenter', () => this.options.OnMouseEnter?.(), { signal });
        this.card.addEventListener('mouseleave', () => {
            if (!this.options.IsEditing && !this.options.IsSavingEdit) this.options.OnMouseLeave?.();
        }, { signal });
        this.document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !this.card.isConnected || event.defaultPrevented) return;
            if (this.options.Mode === 'inline') {
                if (this.options.IsEditing && !this.options.IsSavingEdit && this.card.contains(this.document.activeElement)) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.options.OnCancelEdit?.();
                }
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (this.options.IsSavingEdit) return;
            if (this.options.IsEditing) this.options.OnCancelEdit?.();
            else this.options.OnClose?.();
        }, { signal, capture: true });
        if (!inline) {
            this.document.defaultView?.addEventListener('resize', () => this.position(), { signal });
        }
        this.Update(options);
    }

    public Update(options: RecordPreviewPopoverOptions): void {
        if (this.lifetime.signal.aborted) return;
        const { Summary: data, AnchorRect: rect } = options;
        const inline = options.Mode === 'inline';
        this.options = options;
        if (!data || (!inline && !rect) || options.Visible === false) {
            if (this.layoutKey) this.clear();
            return;
        }
        const summary = this.withPresentation(data);
        const key = JSON.stringify([summary.EntityName, summary.RecordID]);
        if (this.recordKey !== key) {
            this.resetCopy();
            this.recordKey = key;
        }

        // Compare only rendered data. Wrappers may pass fresh objects on each keystroke,
        // and raw values or framework-specific payloads may contain cyclic references.
        const layoutKey = JSON.stringify([
            summary.BadgeLabel, summary.BadgeTone, summary.VerificationLabel, summary.VerificationState,
            summary.RationaleText, summary.RationaleSourceLabel, summary.SubtitlePath, options.PrimaryActionFirst,
            key, inline, summary.Title, summary.EntityDisplayName, summary.EntityIcon, summary.ImageURL ?? null, summary.RowIconClass ?? null, summary.StatusValue,
            summary.CanEditRecord, summary.NameFieldName, summary.NameFieldEditable,
            summary.Fields.map(f => [f.FieldName, f.Label, f.Value, f.IsWide, f.IsEditable, f.InputType, f.PossibleValues]),
            options.IsLoading, options.AllowQuickEdit, options.IsEditing, options.IsSavingEdit, options.EditErrorMessage,
            options.FooterActions?.map(a => [a.ID, a.Label, a.Icon, a.Variant, a.Disabled, a.TestId])
        ]);
        if (layoutKey !== this.layoutKey) {
            this.layoutKey = layoutKey;
            this.render(summary);
        } else if (!inline && this.anchor !== rect) {
            this.position();
        }
        for (const [name, editor] of this.editors) {
            const value = options.EditDrafts?.[name];
            if (value != null && editor.value !== value) editor.value = value;
        }
    }

    private withPresentation(data: RecordPreviewData): RecordPreviewData {
        const result = { ...data };
        const fields = ['BadgeLabel', 'BadgeTone', 'VerificationLabel', 'VerificationState',
            'RationaleText', 'RationaleSourceLabel', 'SubtitlePath'] as const;
        for (const field of fields) {
            if (this.options[field] !== undefined) Object.assign(result, { [field]: this.options[field] });
        }
        return result;
    }

    private render(summary: RecordPreviewData): void {
        const activeEl = this.document.activeElement as HTMLElement | null;
        const hadFocus = Boolean(activeEl && this.card.contains(activeEl));
        const previousFocusKey = hadFocus ? (activeEl?.dataset['mjPreviewFocusKey'] ?? null) : null;
        const inline = this.options.Mode === 'inline';
        const editClass = prefix + (inline ? 'card--editing' : 'popover--editing');
        const wasEditing = this.card.classList.contains(editClass);
        this.content.abort();
        this.content = new AbortController();
        this.editors.clear();
        this.copyButton = undefined;
        this.card.classList.toggle(editClass, !!this.options.IsEditing);
        this.card.setAttribute('aria-label', summary.EntityDisplayName + ' preview: ' + summary.Title);
        const rich = !!(summary.BadgeLabel || summary.VerificationLabel || summary.SubtitlePath || summary.RationaleText);
        this.card.classList.toggle(prefix + 'rich', rich);
        this.card.dataset['tone'] = summary.BadgeTone ?? 'neutral';
        this.card.dataset['verification'] = summary.VerificationState ?? '';
        this.card.replaceChildren(this.header(summary), this.body(summary));
        if (this.options.IsEditing && !this.options.EditDrafts) {
            const initial = BuildInitialEditDrafts(summary);
            for (const [name, editor] of this.editors) editor.value = initial[name] ?? editor.value;
        }
        if (this.options.IsEditing) {
            this.card.append(this.footer());
        } else if (!this.options.IsLoading && this.options.FooterActions?.length) {
            this.card.append(this.customFooter(this.options.FooterActions));
        }
        if (!this.card.parentNode) this.host.append(this.card);
        if (!inline) this.position();
        if (hadFocus) {
            this.restoreLogicalFocus(wasEditing, previousFocusKey);
        }
    }

    private restoreLogicalFocus(wasEditing: boolean, previousFocusKey: string | null): void {
        const isEditing = !!this.options.IsEditing;
        if (wasEditing !== isEditing) {
            const target = isEditing
                ? this.editors.values().next().value
                : (this.findEnabledFocusable('quick-edit') ?? this.findEnabledFocusable('title'));
            this.focusOrPark(target);
            return;
        }
        if (previousFocusKey) {
            const sameControl = this.findEnabledFocusable(previousFocusKey);
            if (sameControl) {
                sameControl.focus({ preventScroll: true });
                return;
            }
        }
        const firstEnabled = this.card.querySelector<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
        );
        this.focusOrPark(firstEnabled);
    }

    private findEnabledFocusable(focusKey: string): HTMLElement | null {
        const candidates = this.card.querySelectorAll<HTMLElement>('[data-mj-preview-focus-key]');
        for (const el of candidates) {
            if (el.dataset['mjPreviewFocusKey'] === focusKey && !(el as HTMLButtonElement).disabled) {
                return el;
            }
        }
        return null;
    }

    private focusOrPark(target: HTMLElement | null | undefined): void {
        if (target && !(target as HTMLButtonElement).disabled) {
            target.focus({ preventScroll: true });
        } else {
            this.card.focus({ preventScroll: true });
        }
    }

    private position(): void {
        const rect = this.options.AnchorRect;
        const win = this.document.defaultView;
        if (!rect || !win || !this.card.parentNode) return;
        this.anchor = rect;
        const apply = (height?: number) => {
            const { Style } = ComputePopoverPosition(rect, win.innerWidth, win.innerHeight, height,
                this.card.classList.contains(prefix + 'rich') ? 454 : undefined);
            for (const [name, value] of Object.entries(Style)) this.card.style.setProperty(name, value);
        };
        apply();
        // Measure with the resolved width, including content hidden by the initial height limit.
        if (this.card.scrollHeight) apply(this.card.scrollHeight + this.card.offsetHeight - this.card.clientHeight);
    }

    private element<K extends keyof HTMLElementTagNameMap>(tag: K, part?: string, text?: string): HTMLElementTagNameMap[K] {
        const element = this.document.createElement(tag);
        if (part) element.className = prefix + part;
        if (text != null) element.textContent = text;
        return element;
    }

    private icon(classes: string): HTMLElement {
        const icon = this.element('i');
        icon.className = classes;
        icon.setAttribute('aria-hidden', 'true');
        return icon;
    }

    private button(part: string, action: (event: MouseEvent) => void, label?: string): HTMLButtonElement {
        const button = this.element('button', part);
        button.type = 'button';
        if (label) button.setAttribute('aria-label', label);
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            action(event);
        }, { signal: this.content.signal });
        return button;
    }

    private header(summary: RecordPreviewData): HTMLElement {
        const header = this.element('div', 'header');
        const row = this.element('div', 'entity-row');
        const fallbackIconClass = summary.RowIconClass?.trim() || summary.EntityIcon;
        const safeImageUrl = IsSafePreviewImageUrl(summary.ImageURL);
        if (safeImageUrl) {
            const avatarWrap = this.element('span', 'avatar-wrap');
            const img = this.element('img', 'avatar-img');
            img.src = safeImageUrl;
            img.alt = summary.Title || summary.EntityDisplayName;
            img.decoding = 'async';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => {
                avatarWrap.className = prefix + 'icon-wrap';
                avatarWrap.replaceChildren(this.icon(fallbackIconClass));
            }, { signal: this.content.signal, once: true });
            avatarWrap.append(img);
            row.append(avatarWrap);
        } else {
            const icon = this.element('span', 'icon-wrap');
            icon.append(this.icon(fallbackIconClass));
            row.append(icon);
        }
        const rich = this.card.classList.contains(prefix + 'rich');
        if (rich) header.append(this.badgeRow(summary));
        else row.append(this.element('span', 'entity-badge', summary.EntityDisplayName));
        if (summary.StatusValue) row.append(this.element('span', 'status-chip', summary.StatusValue));
        if (!rich) row.append(this.actions(summary));
        header.append(row);
        if (this.options.IsEditing && summary.NameFieldEditable && summary.NameFieldName) {
            header.append(this.editor(summary.NameFieldName, summary.EntityDisplayName + ' name', summary.Title));
        } else {
            const link = this.button('title', e => this.openTitle(e));
            link.dataset['mjPreviewFocusKey'] = 'title';
            link.classList.add(prefix + 'title-link');
            link.title = 'Open ' + summary.Title;
            link.addEventListener('auxclick', event => {
                if (event.button !== 1) return;
                event.preventDefault();
                event.stopPropagation();
                this.openTitle(event);
            }, { signal: this.content.signal });
            link.append(this.element('span', 'title-text', summary.Title), this.icon('fa-solid fa-arrow-right ' + prefix + 'title-arrow'));
            if (rich) row.insertBefore(link, row.children[1] ?? null);
            else header.append(link);
        }
        return header;
    }

    private badgeRow(summary: RecordPreviewData): HTMLElement {
        const top = this.element('div', 'badges');
        if (summary.BadgeLabel) {
            const badge = this.element('span', 'badge');
            badge.append(this.icon(summary.EntityIcon), this.element('span', undefined, summary.BadgeLabel));
            top.append(badge);
        }
        if (summary.VerificationLabel) {
            const verification = this.element('span', 'verification');
            const suggested = summary.VerificationState === 'suggested';
            verification.append(this.icon(suggested ? 'fa-solid fa-wand-magic-sparkles' : 'fa-solid fa-circle-check'),
                this.element('span', undefined, summary.VerificationLabel));
            top.append(verification);
        }
        const actions = this.actions(summary);
        if (this.options.OnClose && !this.options.IsEditing) {
            const close = this.button('icon-btn', () => this.options.OnClose?.(), 'Close preview');
            close.append(this.icon('fa-solid fa-xmark'));
            actions.append(close);
        }
        top.append(actions);
        return top;
    }

    private openTitle(event: MouseEvent): void {
        if (this.options.OnTitleClick) this.options.OnTitleClick(event);
        else this.navigate(event, IsPreviewNewTabClick(event));
    }

    private navigate(mouse: MouseEvent, openInNewTab: boolean): void {
        const summary = this.options.Summary;
        if (summary) this.options.OnNavigate?.({
            EntityName: summary.EntityName, RecordID: summary.RecordID, OpenInNewTab: openInNewTab
        }, mouse);
    }

    private actions(summary: RecordPreviewData): HTMLElement {
        const actions = this.element('div', 'header-actions');
        if (summary.RecordID && !this.card.classList.contains(prefix + 'rich')) {
            this.copyButton = this.button('copy-id', event => {
                if (this.options.OnCopyRecordID) this.options.OnCopyRecordID(event);
                else void this.CopyRecordID();
            }, 'Copy Record ID');
            this.copyButton.dataset['mjPreviewFocusKey'] = 'copy-id';
            this.copyButton.title = 'Copy Record ID: ' + summary.RecordID;
            this.paintCopy();
            actions.append(this.copyButton);
        }
        if (this.options.AllowQuickEdit !== false && summary.CanEditRecord) {
            const edit = this.button('icon-btn', event => {
                if (this.options.IsEditing) this.options.OnCancelEdit?.(event);
                else this.options.OnStartEdit?.(event);
            }, 'Quick edit summary fields');
            edit.disabled = !!this.options.IsSavingEdit;
            edit.dataset['mjPreviewFocusKey'] = 'quick-edit';
            edit.classList.add(prefix + 'quick-edit-btn');
            edit.classList.toggle('is-active', !!this.options.IsEditing);
            edit.title = this.options.IsEditing ? 'Cancel quick edit' : 'Quick edit fields';
            edit.append(this.icon('fa-solid fa-pen'));
            actions.append(edit);
        }
        const open = this.button('icon-btn', event => this.navigate(event, true), 'Open in new tab');
        open.title = 'Open in new tab';
        open.dataset['mjPreviewFocusKey'] = 'new-tab';
        open.classList.add(prefix + 'new-tab-btn');
        open.append(this.icon('fa-solid fa-arrow-up-right-from-square'));
        actions.append(open);
        return actions;
    }

    public async CopyRecordID(): Promise<void> {
        const raw = this.options.Summary?.RecordID.trim();
        if (!raw || !this.copyButton || this.lifetime.signal.aborted) return;
        const request = ++this.copyRequest;
        try {
            const clipboard = this.document.defaultView?.navigator.clipboard;
            if (!clipboard) return;
            await clipboard.writeText(raw);
        } catch {
            return; // Restricted clipboard access must never report a successful copy.
        }
        if (request !== this.copyRequest) return;
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => this.resetCopy(), confirmationMs);
        this.paintCopy();
        this.options.OnCopiedChange?.(true);
    }

    private paintCopy(): void {
        const copied = this.copyTimer != null;
        this.copyButton?.classList.toggle('is-copied', copied);
        this.copyButton?.replaceChildren(
            this.element('span', undefined, copied ? 'Copied!' : FormatCompactRecordID(this.options.Summary?.RecordID ?? '')),
            this.icon(copied ? 'fa-solid fa-check' : 'fa-regular fa-copy')
        );
    }

    private resetCopy(): void {
        this.copyRequest++;
        if (this.copyTimer == null) return;
        clearTimeout(this.copyTimer);
        this.copyTimer = undefined;
        this.paintCopy();
        if (!this.lifetime.signal.aborted) this.options.OnCopiedChange?.(false);
    }

    private body(summary: RecordPreviewData): HTMLElement {
        const body = this.element('div', 'body');
        if (this.options.IsLoading) {
            const loading = this.element('div', 'loading');
            loading.append(this.icon('fa-solid fa-circle-notch fa-spin'), this.element('span', undefined, 'Loading preview…'));
            body.append(loading);
        } else if (summary.Fields.length) {
            const grid = this.element('div', 'grid');
            for (const item of summary.Fields) grid.append(this.field(item));
            body.append(grid);
        } else if (!this.card.classList.contains(prefix + 'rich')) {
            const row = this.element('div', 'id-row');
            const value = this.element('span', 'field-value', summary.RecordID);
            value.classList.add(prefix + 'field-value--mono');
            row.append(this.element('span', 'field-label', 'Record ID'), value);
            body.append(row);
        }
        if (summary.SubtitlePath) {
            const path = this.element('div', 'path');
            path.append(this.icon('fa-regular fa-folder'), this.element('span', undefined, summary.SubtitlePath));
            body.append(path);
        }
        if (summary.RationaleText) {
            const reason = this.element('div', 'reason');
            if (summary.RationaleSourceLabel) {
                const source = this.element('span', 'source');
                source.append(this.icon(summary.VerificationState === 'verified' ? 'fa-solid fa-shield' : 'fa-solid fa-wand-magic-sparkles'),
                    this.element('span', undefined, summary.RationaleSourceLabel));
                reason.append(source);
            }
            reason.append(this.element('span', 'explanation', summary.RationaleText));
            body.append(reason);
        }
        if (this.options.EditErrorMessage) {
            const error = this.element('div', 'error');
            error.setAttribute('role', 'alert');
            error.append(this.icon('fa-solid fa-circle-exclamation'), this.element('span', undefined, this.options.EditErrorMessage));
            body.append(error);
        }
        return body;
    }

    private field(item: RecordPreviewFieldItemCore): HTMLElement {
        const field = this.element('div', 'field');
        field.classList.toggle(prefix + 'field--wide', !!item.IsWide);
        field.append(this.element('span', 'field-label', item.Label));
        if (this.options.IsEditing && item.IsEditable) {
            field.append(this.editor(item.FieldName, item.Label, item.Value, item));
        } else {
            const value = this.element('span', 'field-value', item.Value);
            value.title = item.Value;
            field.append(value);
        }
        return field;
    }

    private editor(name: string, label: string, value: string, item?: RecordPreviewFieldItemCore): HTMLElement {
        let editor: HTMLInputElement | HTMLSelectElement;
        const boolean = item?.InputType === 'boolean';
        if (boolean || item?.InputType === 'select') {
            editor = this.element('select', 'input');
            for (const option of item.PossibleValues ?? (boolean ? ['true', 'false'] : [])) {
                const text = boolean ? (option === 'true' ? 'Yes' : 'No') : option;
                const choice = this.element('option', undefined, text);
                choice.value = option;
                editor.append(choice);
            }
        } else {
            editor = this.element('input', item ? 'input' : 'title-input');
            editor.type = item?.InputType === 'number' ? 'number' : 'text';
        }
        editor.dataset['mjPreviewFocusKey'] = 'editor:' + name;
        editor.setAttribute('aria-label', 'Edit ' + label);
        editor.disabled = !!this.options.IsSavingEdit;
        editor.value = this.options.EditDrafts?.[name] ?? value;
        this.editors.set(name, editor);
        editor.addEventListener(editor.tagName === 'SELECT' ? 'change' : 'input', () => {
            this.options.OnDraftChange?.(name, editor.value);
        }, { signal: this.content.signal });
        return editor;
    }

    private footer(): HTMLElement {
        const footer = this.element('div', 'footer');
        const saving = !!this.options.IsSavingEdit;
        const cancel = this.button('btn', event => this.options.OnCancelEdit?.(event));
        cancel.dataset['mjPreviewFocusKey'] = 'cancel';
        cancel.classList.add(prefix + 'btn--secondary');
        cancel.append(this.element('span', undefined, 'Cancel'));
        const save = this.button('btn', event => this.options.OnSaveEdit?.(event));
        save.dataset['mjPreviewFocusKey'] = 'save';
        save.classList.add(prefix + 'btn--primary');
        save.append(this.icon(saving ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-check'),
            this.element('span', undefined, saving ? 'Saving…' : 'Save'));
        cancel.disabled = save.disabled = saving;
        footer.append(cancel, save);
        return footer;
    }

    private customFooter(actions: ReadonlyArray<RecordPreviewFooterAction>): HTMLElement {
        const footer = this.element('div', 'footer');
        if (this.options.Mode === 'inline') footer.classList.add(prefix + 'footer--actions');
        const rank = (action: RecordPreviewFooterAction) => action.Variant === 'primary' ? 0 : action.Variant === 'ghost' ? 2 : 1;
        // Keep the source index so a callback-only update can use the latest action without a DOM rebuild.
        const ordered = actions.map((action, index) => ({ action, index }));
        if (this.options.PrimaryActionFirst) ordered.sort((a, b) => rank(a.action) - rank(b.action));
        if (this.options.PrimaryActionFirst) footer.classList.add(prefix + 'footer--primary-first');
        for (const { action, index } of ordered) {
            const btn = this.button('btn', event => this.options.FooterActions?.[index]?.OnClick(event));
            btn.classList.add(prefix + 'btn--' + (action.Variant ?? 'secondary'));
            btn.dataset['mjPreviewFocusKey'] = 'action:' + action.ID;
            if (action.TestId) btn.dataset['testid'] = action.TestId;
            if (action.Title) btn.title = action.Title;
            btn.disabled = !!action.Disabled;
            if (action.Icon) btn.append(this.icon(action.Icon));
            btn.append(this.element('span', undefined, action.Label));
            footer.append(btn);
        }
        return footer;
    }

    private clear(): void {
        this.content.abort();
        this.card.remove();
        this.card.replaceChildren();
        this.editors.clear();
        this.copyButton = undefined;
        this.layoutKey = this.recordKey = '';
        this.resetCopy();
    }

    public Destroy(): void {
        this.lifetime.abort();
        this.clear();
    }
}

/**
 * Docked/inline variant of {@link MJRecordPreviewPopoverController} sharing 100% of the
 * universal card markup, Copy ID, Quick Edit, Open in New Tab, and semantic CSS tokens.
 */
// mj-ui-layers-allow: mounted by @memberjunction/inbox-core/dom (L1 connected-records controller hosted in @memberjunction/ng-inbox)
export class MJRecordPreviewCardController {
    private readonly controller: MJRecordPreviewPopoverController;

    constructor(host: HTMLElement, options: RecordPreviewCardOptions) {
        this.controller = new MJRecordPreviewPopoverController(host, {
            ...options,
            Mode: 'inline',
        });
    }

    public Update(options: RecordPreviewCardOptions): void {
        this.controller.Update({
            ...options,
            Mode: 'inline',
        });
    }

    public CopyRecordID(): Promise<void> {
        return this.controller.CopyRecordID();
    }

    public Destroy(): void {
        this.controller.Destroy();
    }
}
