/**
 * Vanilla DOM L1 HTML Editor controller (`MJHtmlEditorController`).
 * Mounts a full accessible WYSIWYG editor (optional formatting toolbar, inline link popover,
 * and contenteditable editing surface powered by `HtmlEditorEngine`) into any `HTMLElement`
 * with zero Angular or React dependencies.
 */

import { ZERO_WIDTH_SPACE_PATTERN } from '../constants.js';
import {
    BuildToolbarRows,
    ComputeToolbarButtonState,
    DEFAULT_TOOLBAR_ITEMS,
    NormalizeHref,
} from '../toolbar-config.js';
import {
    AfterPasteEventArgs,
    BeforePasteEventArgs,
    HtmlEditorContentChangeEvent,
    HtmlEditorPasteImageEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorUndoStateChangeEvent,
    type HtmlEditorCommand,
    type HtmlEditorConfig,
    type HtmlEditorToolbarItem,
    type HtmlEditorToolbarRowModel,
} from './dom-types.js';
import { HtmlEditorEngine } from './engine/editor.js';
import { DetectMacPlatform } from './engine/keyboard/keys.js';

const ALLOWED_DATA_URI_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|svg\+xml)$/i;
const DEFAULT_MAX_IMAGE_DATA_URI_CHARS = 512 * 1024; // 512 KiB safeguard against unbounded inline base64 paste bloat

const COMMAND_FALLBACK_TEXT: Readonly<Record<HtmlEditorCommand, string>> = {
    bold: 'B',
    italic: 'I',
    underline: 'U',
    strikethrough: 'S',
    blockquote: '“”',
    code: '</>',
    orderedList: '1.',
    bulletList: '•',
    heading1: 'H1',
    heading2: 'H2',
    heading3: 'H3',
    link: 'Link',
    removeFormat: 'Tx',
    undo: '↶',
    redo: '↷',
};

export interface MJHtmlEditorControllerOptions {
    Html?: string;
    Config?: HtmlEditorConfig;
    ToolbarItems?: readonly HtmlEditorToolbarItem[] | null;
    ShowToolbar?: boolean;
    Placeholder?: string;
    AriaLabel?: string;
    MinHeight?: string;
    MaxHeight?: string | null;
    Disabled?: boolean;
    ReadOnly?: boolean;
    AutoFocus?: boolean;
    ImagePaste?: 'event' | 'data-uri';
    MaxImageDataUriChars?: number | null;
    OnContentChange?: (event: HtmlEditorContentChangeEvent) => void;
    OnPathChange?: (event: HtmlEditorPathChangeEvent) => void;
    OnUndoStateChange?: (event: HtmlEditorUndoStateChangeEvent) => void;
    OnPasteImage?: (event: HtmlEditorPasteImageEvent) => void;
    OnBeforePaste?: (event: BeforePasteEventArgs) => void;
    OnAfterPaste?: (event: AfterPasteEventArgs) => void;
    OnFocusChange?: (hasFocus: boolean) => void;
}

let linkInputCounter = 0;

/**
 * Framework-free L1 Vanilla DOM controller for MemberJunction's HTML Editor.
 */
export class MJHtmlEditorController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private toolbarEl: HTMLDivElement | null = null;
    private linkEditorHostEl: HTMLDivElement | null = null;
    private surfaceEl: HTMLDivElement | null = null;
    private engine: HtmlEditorEngine | null = null;
    private options: MJHtmlEditorControllerOptions;
    private rows: HtmlEditorToolbarRowModel[] = [];
    private buttonMap = new Map<HtmlEditorCommand, HTMLButtonElement>();
    private focusIndex = 0;
    private isEmpty = true;
    private hasFocus = false;
    private linkEditorOpen = false;
    private lastKnownHtml = '';
    private lastIncomingHtml: string | undefined;
    private lastConfig: HtmlEditorConfig | undefined;
    private lastToolbarItemsKey = '';
    private afterPasteDue = false;
    private destroyed = false;
    private readonly isMac = DetectMacPlatform();
    private readonly cleanupFns: Array<() => void> = [];

    constructor(options: MJHtmlEditorControllerOptions = {}) {
        this.options = { ...options };
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get Engine(): HtmlEditorEngine | null {
        return this.engine;
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJHtmlEditorController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-he';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJHtmlEditor');
        this.rootEl = root;

        const toolbar = doc.createElement('div');
        toolbar.className = 'mj-he-toolbar';
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', 'Formatting');
        this.toolbarEl = toolbar;

        const linkHost = doc.createElement('div');
        linkHost.className = 'mj-he-link-host';
        this.linkEditorHostEl = linkHost;

        const surface = doc.createElement('div');
        surface.className = 'mj-he-surface';
        surface.setAttribute('role', 'textbox');
        surface.setAttribute('aria-multiline', 'true');
        this.surfaceEl = surface;

        root.appendChild(toolbar);
        root.appendChild(linkHost);
        root.appendChild(surface);
        host.textContent = '';
        host.appendChild(root);

        this.bindDomEvents();
        this.rebuildToolbar();
        this.createEngine();
        this.applyPresentationOptions();

        this.lastConfig = this.options.Config;
        this.lastToolbarItemsKey = JSON.stringify(this.options.ToolbarItems ?? null);
        this.lastIncomingHtml = this.options.Html;
        if (this.options.Html !== undefined) {
            this.SetHTML(this.options.Html, false);
        } else {
            this.updateEmptyState();
            this.lastKnownHtml = this.serializeHtml();
        }

        if (this.options.AutoFocus) {
            this.Focus();
        }
    }

    public Update(nextOptions: Partial<MJHtmlEditorControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        this.options = { ...this.options, ...nextOptions };

        if (!this.rootEl || !this.surfaceEl) {
            return;
        }

        if (nextOptions.Config !== undefined && this.engine) {
            if (!areConfigValuesEqual(this.lastConfig, nextOptions.Config)) {
                this.lastConfig = nextOptions.Config;
                const currentHtml = this.engine.GetHTML();
                this.createEngine();
                this.engine.SetHTML(currentHtml);
            }
        }

        if (nextOptions.ToolbarItems !== undefined) {
            const nextToolbarKey = JSON.stringify(nextOptions.ToolbarItems ?? null);
            if (nextToolbarKey !== this.lastToolbarItemsKey) {
                this.lastToolbarItemsKey = nextToolbarKey;
                this.rebuildToolbar();
            }
        }

        this.applyPresentationOptions();

        if (nextOptions.Html !== undefined && nextOptions.Html !== this.lastIncomingHtml) {
            this.lastIncomingHtml = nextOptions.Html;
            if (nextOptions.Html !== this.lastKnownHtml) {
                this.SetHTML(nextOptions.Html, false);
            }
        }

        this.refreshToolbarState();
    }

    public GetHTML(): string {
        if (!this.engine) {
            return this.options.Html ?? '';
        }
        return this.serializeHtml();
    }

    public SetHTML(html: string | null | undefined, emitChange = true): void {
        const next = html ?? '';
        this.options.Html = next;
        if (!this.engine) {
            return;
        }
        this.engine.SetHTML(next);
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
        this.refreshToolbarState();
        if (emitChange) {
            this.options.OnContentChange?.(new HtmlEditorContentChangeEvent(this.lastKnownHtml, false));
        }
    }

    public ExecuteCommand(command: HtmlEditorCommand): void {
        if (!this.engine || this.isInteractionDisabled()) {
            return;
        }
        if (command === 'link') {
            this.toggleLinkEditor();
            return;
        }
        this.engine.ExecuteCommand(command);
        this.engine.Focus();
        this.refreshToolbarState();
    }

    public Focus(): void {
        this.engine?.Focus();
    }

    public OpenLinkEditor(): void {
        if (!this.engine || this.isInteractionDisabled() || !this.linkEditorHostEl) {
            return;
        }
        this.linkEditorOpen = true;
        this.renderLinkEditor();
    }

    public Destroy(): void {
        this.unmountInternal();
        this.destroyed = true;
    }

    private isInteractionDisabled(): boolean {
        return Boolean(this.options.Disabled || this.options.ReadOnly);
    }

    private bindDomEvents(): void {
        const surface = this.surfaceEl;
        const toolbar = this.toolbarEl;
        if (!surface || !toolbar) {
            return;
        }

        const onSurfaceMouseDown = (event: MouseEvent): void => {
            if (event.target !== surface || !this.engine || this.isInteractionDisabled() || !this.engine.NeedsTrailingLine()) {
                return;
            }
            const last = surface.lastElementChild;
            if (last && event.clientY <= last.getBoundingClientRect().bottom) {
                return;
            }
            event.preventDefault();
            this.engine.AppendTrailingLine();
            this.engine.Focus();
        };

        const onSurfaceKeydown = (event: KeyboardEvent): void => {
            const primary = event.metaKey || event.ctrlKey;
            if (!primary || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') {
                return;
            }
            if (this.isInteractionDisabled() || this.options.ShowToolbar === false) {
                return;
            }
            event.preventDefault();
            this.OpenLinkEditor();
        };

        const onToolbarKeydown = (event: KeyboardEvent): void => {
            const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button[data-command]:not(:disabled)'));
            if (buttons.length === 0) {
                return;
            }
            const current = buttons.findIndex((button) => button === event.target);
            let next: number;
            switch (event.key) {
                case 'ArrowRight':
                    next = current < 0 ? 0 : (current + 1) % buttons.length;
                    break;
                case 'ArrowLeft':
                    next = current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length;
                    break;
                case 'Home':
                    next = 0;
                    break;
                case 'End':
                    next = buttons.length - 1;
                    break;
                default:
                    return;
            }
            event.preventDefault();
            buttons[next]?.focus();
        };

        surface.addEventListener('mousedown', onSurfaceMouseDown);
        surface.addEventListener('keydown', onSurfaceKeydown);
        toolbar.addEventListener('keydown', onToolbarKeydown);

        this.cleanupFns.push(() => {
            surface.removeEventListener('mousedown', onSurfaceMouseDown);
            surface.removeEventListener('keydown', onSurfaceKeydown);
            toolbar.removeEventListener('keydown', onToolbarKeydown);
        });
    }

    private createEngine(): void {
        if (!this.surfaceEl) {
            return;
        }
        this.engine?.Destroy();
        const engine = new HtmlEditorEngine(this.surfaceEl, this.options.Config ?? {});

        engine.On('input', () => {
            const wasEmpty = this.isEmpty;
            this.updateEmptyState();
            const html = this.serializeHtml();
            const htmlChanged = html !== this.lastKnownHtml;
            const pasteDue = this.afterPasteDue;
            if (!htmlChanged && !pasteDue && this.isEmpty === wasEmpty) {
                return;
            }
            this.lastKnownHtml = html;
            if (htmlChanged || pasteDue) {
                this.options.OnContentChange?.(new HtmlEditorContentChangeEvent(html, true));
            }
            if (pasteDue) {
                this.afterPasteDue = false;
                this.options.OnAfterPaste?.(new AfterPasteEventArgs(html));
            }
            this.refreshToolbarState();
        });

        engine.On('pathChange', (event) => {
            this.options.OnPathChange?.(event);
            this.refreshToolbarState();
        });

        engine.On('select', () => {
            this.refreshToolbarState();
        });

        engine.On('undoStateChange', (event) => {
            this.options.OnUndoStateChange?.(event);
            this.refreshToolbarState();
        });

        engine.On('pasteImage', (event) => {
            this.options.OnPasteImage?.(event);
            if (this.options.ImagePaste === 'data-uri') {
                this.insertAsDataUri(event.File);
            }
        });

        engine.On('willPaste', (event) => {
            const args = new BeforePasteEventArgs(event.Fragment);
            this.options.OnBeforePaste?.(args);
            if (args.Cancel) {
                event.Cancel = true;
                return;
            }
            this.afterPasteDue = true;
        });

        engine.On('focus', () => {
            this.hasFocus = true;
            this.rootEl?.classList.add('mj-he--focused');
            if (this.linkEditorOpen) {
                this.closeLinkEditor(false);
            }
            this.options.OnFocusChange?.(true);
        });

        engine.On('blur', () => {
            this.hasFocus = false;
            this.rootEl?.classList.remove('mj-he--focused');
            this.options.OnFocusChange?.(false);
        });

        this.engine = engine;
    }

    private rebuildToolbar(): void {
        const toolbar = this.toolbarEl;
        if (!toolbar) {
            return;
        }
        const doc = toolbar.ownerDocument;
        toolbar.textContent = '';
        this.buttonMap.clear();

        const items = this.options.ToolbarItems ?? DEFAULT_TOOLBAR_ITEMS;
        this.rows = BuildToolbarRows(items, this.isMac);
        this.focusIndex = Math.max(
            0,
            this.rows.findIndex((row) => row.Kind === 'command'),
        );

        this.rows.forEach((row, index) => {
            if (row.Kind === 'separator') {
                const sep = doc.createElement('span');
                sep.className = 'mj-he-toolbar-separator';
                sep.setAttribute('role', 'separator');
                sep.setAttribute('aria-orientation', 'vertical');
                toolbar.appendChild(sep);
                return;
            }

            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = 'mj-he-toolbar-button';
            btn.setAttribute('data-command', row.Descriptor.Command);
            btn.setAttribute('aria-label', row.Descriptor.Label);
            btn.title = row.Title;
            if (row.KeyShortcuts) {
                btn.setAttribute('aria-keyshortcuts', row.KeyShortcuts);
            }
            btn.tabIndex = index === this.focusIndex ? 0 : -1;

            const iconSpan = doc.createElement('span');
            iconSpan.setAttribute('aria-hidden', 'true');
            iconSpan.textContent = COMMAND_FALLBACK_TEXT[row.Descriptor.Command];
            btn.appendChild(iconSpan);

            btn.addEventListener('mousedown', (event) => {
                event.preventDefault();
            });
            btn.addEventListener('focus', () => {
                this.focusIndex = index;
                this.syncRovingTabIndex();
            });
            btn.addEventListener('click', () => {
                this.ExecuteCommand(row.Descriptor.Command);
            });

            this.buttonMap.set(row.Descriptor.Command, btn);
            toolbar.appendChild(btn);
        });

        this.refreshToolbarState();
    }

    private refreshToolbarState(): void {
        const engine = this.engine;
        const activeCommands = new Set<HtmlEditorCommand>();
        if (engine) {
            for (const row of this.rows) {
                if (row.Kind === 'command' && row.Descriptor.IsToggle && engine.IsCommandActive(row.Descriptor.Command)) {
                    activeCommands.add(row.Descriptor.Command);
                }
            }
        }
        const canUndo = engine?.CanUndo ?? false;
        const canRedo = engine?.CanRedo ?? false;
        const globalDisabled = this.isInteractionDisabled() || !engine;

        for (const [command, btn] of this.buttonMap.entries()) {
            const state = ComputeToolbarButtonState(command, activeCommands, canUndo, canRedo, globalDisabled);
            btn.disabled = state.Disabled;
            btn.classList.toggle('is-active', state.Active);
            if (state.AriaPressed === null) {
                btn.removeAttribute('aria-pressed');
            } else {
                btn.setAttribute('aria-pressed', state.AriaPressed);
            }
        }
        this.syncRovingTabIndex();
    }

    private syncRovingTabIndex(): void {
        const buttons = Array.from(this.buttonMap.values());
        if (buttons.length === 0) {
            return;
        }
        let targetRow = this.rows[this.focusIndex];
        if (
            !targetRow ||
            targetRow.Kind !== 'command' ||
            this.buttonMap.get(targetRow.Descriptor.Command)?.disabled
        ) {
            const firstEnabled = this.rows.findIndex(
                (row) => row.Kind === 'command' && !this.buttonMap.get(row.Descriptor.Command)?.disabled,
            );
            this.focusIndex = firstEnabled >= 0 ? firstEnabled : Math.max(0, this.rows.findIndex((r) => r.Kind === 'command'));
            targetRow = this.rows[this.focusIndex];
        }
        this.rows.forEach((row, index) => {
            if (row.Kind !== 'command') return;
            const btn = this.buttonMap.get(row.Descriptor.Command);
            if (btn) {
                btn.tabIndex = index === this.focusIndex ? 0 : -1;
            }
        });
    }

    private applyPresentationOptions(): void {
        if (!this.rootEl || !this.surfaceEl || !this.toolbarEl) {
            return;
        }
        const disabled = Boolean(this.options.Disabled);
        const readOnly = Boolean(this.options.ReadOnly);
        const showToolbar = this.options.ShowToolbar !== false && !disabled && !readOnly;

        this.rootEl.classList.toggle('mj-he--disabled', disabled);
        this.rootEl.classList.toggle('mj-he--readonly', readOnly);
        this.rootEl.classList.toggle('mj-he--focused', this.hasFocus);
        this.toolbarEl.hidden = !showToolbar;
        if (!showToolbar && this.linkEditorOpen) {
            this.closeLinkEditor(false);
        }

        this.surfaceEl.setAttribute('contenteditable', disabled || readOnly ? 'false' : 'true');
        this.surfaceEl.setAttribute('aria-label', this.options.AriaLabel ?? 'HTML editor');
        this.surfaceEl.setAttribute('aria-readonly', readOnly ? 'true' : 'false');
        this.surfaceEl.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        this.surfaceEl.setAttribute('data-placeholder', this.options.Placeholder ?? '');
        this.surfaceEl.style.minHeight = this.options.MinHeight ?? '10rem';
        this.surfaceEl.style.maxHeight = this.options.MaxHeight ?? '';
    }

    private toggleLinkEditor(): void {
        if (this.linkEditorOpen) {
            this.closeLinkEditor(true);
            return;
        }
        this.OpenLinkEditor();
    }

    private renderLinkEditor(): void {
        const host = this.linkEditorHostEl;
        if (!host || !this.engine) {
            return;
        }
        const doc = host.ownerDocument;
        host.textContent = '';

        const existingHref = this.engine.GetLinkHref();
        const hasLink = existingHref !== null;
        const inputId = `mj-he-l1-link-${++linkInputCounter}`;
        const errorId = `${inputId}-error`;

        const form = doc.createElement('form');
        form.className = 'mj-he-link-editor';

        const label = doc.createElement('label');
        label.className = 'mj-he-link-editor-label';
        label.htmlFor = inputId;
        label.textContent = 'Link address';

        const input = doc.createElement('input');
        input.id = inputId;
        input.type = 'text';
        input.className = 'mj-he-link-editor-input';
        input.value = existingHref ?? '';
        input.placeholder = 'https://example.com';
        input.autocomplete = 'off';
        input.spellcheck = false;

        const actions = doc.createElement('div');
        actions.className = 'mj-he-link-editor-actions';

        const errorEl = doc.createElement('p');
        errorEl.className = 'mj-he-link-editor-error';
        errorEl.id = errorId;
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;

        if (hasLink) {
            const removeBtn = doc.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'mj-he-link-btn mj-he-link-btn--danger';
            removeBtn.textContent = 'Remove';
            removeBtn.addEventListener('click', () => {
                this.engine?.RemoveLink();
                this.closeLinkEditor(true);
            });
            actions.appendChild(removeBtn);
        }

        const applyBtn = doc.createElement('button');
        applyBtn.type = 'submit';
        applyBtn.className = 'mj-he-link-btn mj-he-link-btn--primary';
        applyBtn.textContent = 'Apply';
        actions.appendChild(applyBtn);

        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'mj-he-link-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
            this.closeLinkEditor(true);
        });
        actions.appendChild(cancelBtn);

        form.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.closeLinkEditor(true);
            }
        });

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const raw = input.value;
            if (raw.trim() === '') {
                if (hasLink) {
                    this.engine?.RemoveLink();
                }
                this.closeLinkEditor(true);
                return;
            }
            const normalized = NormalizeHref(raw);
            if (normalized === '') {
                errorEl.textContent = 'Enter a valid http, https, mailto, tel, or relative address.';
                errorEl.hidden = false;
                input.setAttribute('aria-invalid', 'true');
                input.setAttribute('aria-describedby', errorId);
                input.focus();
                return;
            }
            this.engine?.MakeLink(normalized);
            this.closeLinkEditor(true);
        });

        form.appendChild(label);
        form.appendChild(input);
        form.appendChild(actions);
        form.appendChild(errorEl);
        host.appendChild(form);
        input.focus();
        input.select();
    }

    private closeLinkEditor(restoreFocus: boolean): void {
        this.linkEditorOpen = false;
        if (this.linkEditorHostEl) {
            this.linkEditorHostEl.textContent = '';
        }
        if (restoreFocus) {
            this.engine?.Focus();
        }
        this.refreshToolbarState();
    }

    private insertAsDataUri(file: File): void {
        if (!ALLOWED_DATA_URI_IMAGE_MIME.test(file.type)) {
            return;
        }
        const maxChars =
            this.options.MaxImageDataUriChars === undefined
                ? DEFAULT_MAX_IMAGE_DATA_URI_CHARS
                : this.options.MaxImageDataUriChars;
        const reader = new FileReader();
        reader.onload = () => {
            if (!this.engine || typeof reader.result !== 'string') {
                return;
            }
            if (maxChars !== null && reader.result.length > maxChars) {
                return;
            }
            this.engine.InsertImage(reader.result, file.name);
        };
        reader.readAsDataURL(file);
    }

    private updateEmptyState(): void {
        this.isEmpty = this.isSurfaceEmpty();
        this.surfaceEl?.classList.toggle('mj-he-surface--empty', this.isEmpty);
    }

    private isSurfaceEmpty(): boolean {
        const surface = this.surfaceEl;
        if (!surface) {
            return true;
        }
        const text = (surface.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '').trim();
        if (text !== '') {
            return false;
        }
        if (surface.querySelector('img,hr,table,iframe,svg,video,audio,style')) {
            return false;
        }
        for (let child: Node | null = surface.firstChild; child; child = child.nextSibling) {
            if (child.nodeType === Node.COMMENT_NODE) {
                return false;
            }
        }
        return true;
    }

    private serializeHtml(): string {
        if (!this.engine || this.isSurfaceEmpty()) {
            return '';
        }
        return this.engine.GetHTML();
    }

    private unmountInternal(): void {
        while (this.cleanupFns.length > 0) {
            const fn = this.cleanupFns.pop();
            fn?.();
        }
        this.engine?.Destroy();
        this.engine = null;
        this.buttonMap.clear();
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
        this.toolbarEl = null;
        this.linkEditorHostEl = null;
        this.surfaceEl = null;
        this.linkEditorOpen = false;
    }
}

/**
 * Structural equality helper that compares function references (`Object.is`) as well as
 * nested arrays and plain objects so swapping `SanitizeToDOMFragment` or `Rewriters` triggers
 * an engine rebuild (unlike `JSON.stringify`, which drops functions).
 */
function areConfigValuesEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
        return false;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            return false;
        }
        for (let i = 0; i < a.length; i += 1) {
            if (!areConfigValuesEqual(a[i], b[i])) {
                return false;
            }
        }
        return true;
    }
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    if (keysA.length !== keysB.length) {
        return false;
    }
    for (const key of keysA) {
        if (!Object.prototype.hasOwnProperty.call(objB, key)) {
            return false;
        }
        if (!areConfigValuesEqual(objA[key], objB[key])) {
            return false;
        }
    }
    return true;
}
