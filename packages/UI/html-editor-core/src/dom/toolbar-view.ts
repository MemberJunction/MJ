import {
    AriaKeyShortcuts,
    DEFAULT_TOOLBAR_ITEMS,
    DescribeCommand,
    HTML_EDITOR_COMMAND_DESCRIPTORS,
} from '../toolbar-config.js';
import type {
    HtmlEditorCommand,
    HtmlEditorCommandDescriptor,
    HtmlEditorToolbarItem,
} from '../types.js';
import type { HtmlEditorEngine } from './engine/editor.js';
import { DetectMacPlatform } from './engine/keyboard/keys.js';
import { OwnerDocumentOf } from './engine/node/utils.js';
import { HtmlEditorLinkEditorPopover } from './link-editor-popover.js';

/** A rendered toolbar entry. */
export type HtmlEditorToolbarRow =
    | { Kind: 'separator' }
    | { Kind: 'command'; Descriptor: HtmlEditorCommandDescriptor; Title: string; KeyShortcuts: string | null };

/** Options for mounting {@link HtmlEditorToolbarView}. */
export interface HtmlEditorToolbarViewOptions {
    /** The engine to drive; listeners follow whenever the engine changes. */
    Engine?: HtmlEditorEngine | null;
    /** Ordered list of commands and `'separator'` entries. Defaults to `DEFAULT_TOOLBAR_ITEMS`. */
    Items?: readonly HtmlEditorToolbarItem[];
    /** Disables every toolbar button and closes any open link editor. */
    Disabled?: boolean;
    /** Optional hook so framework wrappers (e.g. Angular `NgZone.runOutsideAngular`) can register document listeners outside change detection. */
    RunOutsideFrameworkZone?: <T>(fn: () => T) => T;
}

/**
 * Pure L1 Vanilla DOM formatting toolbar with WAI-ARIA roving tabindex (`ArrowLeft`,
 * `ArrowRight`, `Home`, `End`), `mousedown` selection preservation, Undo/Redo disabled
 * state sync, and an inline {@link HtmlEditorLinkEditorPopover} with outside-click and
 * engine-focus dismissal.
 */
export class HtmlEditorToolbarView {
    private readonly container: HTMLElement;
    private readonly doc: Document;
    private readonly toolbarEl: HTMLDivElement;
    private readonly isMac: boolean;
    private readonly runOutsideZone: <T>(fn: () => T) => T;

    private engine: HtmlEditorEngine | null = null;
    private items: readonly HtmlEditorToolbarItem[] = [];
    private itemsInitialized = false;
    private rows: HtmlEditorToolbarRow[] = [];
    private buttonByRowIndex = new Map<number, HTMLButtonElement>();
    private disabled = false;
    private focusIndex = 0;
    private activeCommands: ReadonlySet<HtmlEditorCommand> = new Set();
    private canUndo = false;
    private canRedo = false;
    private linkEditor: HtmlEditorLinkEditorPopover | null = null;
    private outsideDismissListener: ((event: MouseEvent) => void) | null = null;
    private destroyed = false;

    private readonly handleEngineRefresh = (): void => this.Refresh();
    private readonly handleEngineFocus = (): void => {
        if (this.linkEditor) {
            this.dismissLinkEditor();
        }
    };

    constructor(container: HTMLElement, options: HtmlEditorToolbarViewOptions = {}) {
        this.container = container;
        this.doc = OwnerDocumentOf(container);
        this.isMac = DetectMacPlatform();
        this.runOutsideZone = options.RunOutsideFrameworkZone ?? (<T>(fn: () => T) => fn());

        this.toolbarEl = this.doc.createElement('div');
        this.toolbarEl.className = 'mj-he-toolbar';
        this.toolbarEl.setAttribute('role', 'toolbar');
        this.toolbarEl.setAttribute('aria-label', 'Formatting');
        this.toolbarEl.addEventListener('keydown', this.handleToolbarKeydown);
        this.container.appendChild(this.toolbarEl);

        this.disabled = options.Disabled ?? false;
        this.SetItems(options.Items ?? DEFAULT_TOOLBAR_ITEMS);
        this.SetEngine(options.Engine ?? null);
    }

    /** Rendered toolbar row descriptors, in order. */
    public get Rows(): readonly HtmlEditorToolbarRow[] {
        return this.rows;
    }

    /** Row index currently holding the toolbar's single roving Tab stop. */
    public get FocusIndex(): number {
        return this.focusIndex;
    }

    /** Whether the inline link editor popover is currently open. */
    public get LinkEditorOpen(): boolean {
        return this.linkEditor !== null;
    }

    /** Current toolbar item list. */
    public get Items(): readonly HtmlEditorToolbarItem[] {
        return this.items;
    }

    /** Current bound engine. */
    public get Engine(): HtmlEditorEngine | null {
        return this.engine;
    }

    /** Whether the entire toolbar is disabled. */
    public get Disabled(): boolean {
        return this.disabled;
    }

    /** Replace the ordered command/separator layout and re-render buttons only when content changes. */
    public SetItems(items: readonly HtmlEditorToolbarItem[]): void {
        if (this.destroyed) {
            return;
        }
        if (this.itemsInitialized && ToolbarItemsEqual(this.items, items)) {
            return;
        }
        this.itemsInitialized = true;
        this.items = [...items];
        this.rows = items.map((item) => this.buildRow(item));
        const firstCommand = this.rows.findIndex((row) => row.Kind === 'command');
        this.focusIndex = firstCommand >= 0 ? firstCommand : 0;
        this.renderButtons();
        this.Refresh();
    }

    /** Bind a new engine instance (or `null`), migrating listeners cleanly. */
    public SetEngine(engine: HtmlEditorEngine | null): void {
        if (this.destroyed) {
            return;
        }
        this.detachEngine();
        this.engine = engine;
        if (engine) {
            engine.On('pathChange', this.handleEngineRefresh);
            engine.On('select', this.handleEngineRefresh);
            engine.On('undoStateChange', this.handleEngineRefresh);
            engine.On('input', this.handleEngineRefresh);
            engine.On('focus', this.handleEngineFocus);
        }
        this.Refresh();
    }

    /** Enable or disable the entire toolbar. Disabling dismisses any open link editor. */
    public SetDisabled(disabled: boolean): void {
        if (this.destroyed) {
            return;
        }
        this.disabled = disabled;
        if (disabled && this.linkEditor) {
            this.dismissLinkEditor();
        }
        this.ensureValidFocusIndex();
        this.syncButtonAttributes();
    }

    /** Whether a toggle command currently reads as active for the engine selection. */
    public IsActive(command: HtmlEditorCommand): boolean {
        return this.activeCommands.has(command);
    }

    /** Whether a specific toolbar command button is disabled. */
    public IsDisabled(command: HtmlEditorCommand): boolean {
        if (this.disabled || !this.engine) {
            return true;
        }
        if (command === 'undo') {
            return !this.canUndo;
        }
        if (command === 'redo') {
            return !this.canRedo;
        }
        return false;
    }

    /** Recompute pressed and enabled state from the engine and update button DOM attributes. */
    public Refresh(): void {
        if (this.destroyed) {
            return;
        }
        const engine = this.engine;
        const nextActive = new Set<HtmlEditorCommand>();
        let nextCanUndo = false;
        let nextCanRedo = false;

        if (engine) {
            for (const row of this.rows) {
                if (row.Kind === 'command' && row.Descriptor.IsToggle && engine.IsCommandActive(row.Descriptor.Command)) {
                    nextActive.add(row.Descriptor.Command);
                }
            }
            nextCanUndo = engine.CanUndo;
            nextCanRedo = engine.CanRedo;
        }

        this.activeCommands = nextActive;
        this.canUndo = nextCanUndo;
        this.canRedo = nextCanRedo;
        this.ensureValidFocusIndex();
        this.syncButtonAttributes();
    }

    /** Open the inline link editor for the current selection (Ctrl/Cmd+K routes here). */
    public OpenLinkEditor(): void {
        const engine = this.engine;
        if (this.destroyed || !engine || this.disabled) {
            return;
        }
        const currentHref = engine.GetLinkHref();
        const hasLink = currentHref !== null;
        if (this.linkEditor) {
            this.linkEditor.Update({ InitialHref: currentHref, HasExistingLink: hasLink });
            this.linkEditor.FocusInput();
            return;
        }

        this.linkEditor = new HtmlEditorLinkEditorPopover(this.container, {
            InitialHref: currentHref,
            HasExistingLink: hasLink,
            OnApply: (href) => this.handleLinkApply(href),
            OnRemove: () => this.handleLinkRemove(),
            OnCancel: () => this.handleLinkCancel(),
        });
        this.attachOutsideDismiss();
    }

    /** Tear down listeners, link popover, and DOM nodes. */
    public Destroy(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        this.detachOutsideDismiss();
        this.linkEditor?.Destroy();
        this.linkEditor = null;
        this.detachEngine();
        this.toolbarEl.removeEventListener('keydown', this.handleToolbarKeydown);
        this.buttonByRowIndex.clear();
        this.toolbarEl.remove();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private buildRow(item: HtmlEditorToolbarItem): HtmlEditorToolbarRow {
        if (item === 'separator') {
            return { Kind: 'separator' };
        }
        const descriptor = HTML_EDITOR_COMMAND_DESCRIPTORS[item];
        return {
            Kind: 'command',
            Descriptor: descriptor,
            Title: DescribeCommand(descriptor, this.isMac),
            KeyShortcuts: AriaKeyShortcuts(descriptor, this.isMac),
        };
    }

    private renderButtons(): void {
        this.toolbarEl.replaceChildren();
        this.buttonByRowIndex.clear();

        this.rows.forEach((row, index) => {
            if (row.Kind === 'separator') {
                const sep = this.doc.createElement('span');
                sep.className = 'mj-he-toolbar-separator';
                sep.setAttribute('role', 'separator');
                sep.setAttribute('aria-orientation', 'vertical');
                this.toolbarEl.appendChild(sep);
                return;
            }

            const button = this.createCommandButton(row, index);
            this.buttonByRowIndex.set(index, button);
            this.toolbarEl.appendChild(button);
        });
    }

    private createCommandButton(
        row: Extract<HtmlEditorToolbarRow, { Kind: 'command' }>,
        rowIndex: number,
    ): HTMLButtonElement {
        const { Descriptor, Title, KeyShortcuts } = row;
        const button = this.doc.createElement('button');
        button.type = 'button';
        button.className = 'mj-he-toolbar-button';
        button.setAttribute('data-command', Descriptor.Command);
        button.setAttribute('aria-label', Descriptor.Label);
        button.title = Title;
        if (KeyShortcuts) {
            button.setAttribute('aria-keyshortcuts', KeyShortcuts);
        }

        const icon = this.doc.createElement('i');
        icon.className = Descriptor.Icon;
        icon.setAttribute('aria-hidden', 'true');
        button.appendChild(icon);

        if (Descriptor.Badge) {
            const badge = this.doc.createElement('span');
            badge.className = 'mj-he-toolbar-badge';
            badge.setAttribute('aria-hidden', 'true');
            badge.textContent = Descriptor.Badge;
            button.appendChild(badge);
        }

        button.addEventListener('mousedown', (event) => {
            // Preserve the editor's selection on click.
            event.preventDefault();
        });
        button.addEventListener('focus', () => {
            this.focusIndex = rowIndex;
            this.syncRovingTabIndex();
        });
        button.addEventListener('click', () => {
            this.executeToolbarCommand(Descriptor.Command);
        });

        return button;
    }

    private syncButtonAttributes(): void {
        this.rows.forEach((row, index) => {
            if (row.Kind !== 'command') {
                return;
            }
            const button = this.buttonByRowIndex.get(index);
            if (!button) {
                return;
            }
            const command = row.Descriptor.Command;
            const active = this.IsActive(command);
            button.classList.toggle('is-active', active);
            if (row.Descriptor.IsToggle) {
                button.setAttribute('aria-pressed', active ? 'true' : 'false');
            } else {
                button.removeAttribute('aria-pressed');
            }
            button.disabled = this.IsDisabled(command);
            button.tabIndex = index === this.focusIndex ? 0 : -1;
        });
    }

    private syncRovingTabIndex(): void {
        for (const [index, button] of this.buttonByRowIndex) {
            button.tabIndex = index === this.focusIndex ? 0 : -1;
        }
    }

    private executeToolbarCommand(command: HtmlEditorCommand): void {
        const engine = this.engine;
        if (!engine || this.IsDisabled(command)) {
            return;
        }
        if (command === 'link') {
            this.toggleLinkEditor();
            return;
        }
        engine.ExecuteCommand(command);
        engine.Focus();
        this.Refresh();
    }

    private toggleLinkEditor(): void {
        if (this.linkEditor) {
            this.closeLinkEditor();
            return;
        }
        this.OpenLinkEditor();
    }

    private handleLinkApply(href: string): void {
        this.engine?.MakeLink(href);
        this.closeLinkEditor();
    }

    private handleLinkRemove(): void {
        this.engine?.RemoveLink();
        this.closeLinkEditor();
    }

    private handleLinkCancel(): void {
        this.closeLinkEditor();
    }

    private closeLinkEditor(): void {
        this.dismissLinkEditor();
        this.engine?.Focus();
        this.Refresh();
    }

    private dismissLinkEditor(): void {
        if (!this.linkEditor) {
            return;
        }
        this.linkEditor.Destroy();
        this.linkEditor = null;
        this.detachOutsideDismiss();
    }

    private attachOutsideDismiss(): void {
        if (this.outsideDismissListener) {
            return;
        }
        const listener = (event: MouseEvent): void => {
            const target = event.target as Node | null;
            if (target && this.container.contains(target)) {
                return;
            }
            this.dismissLinkEditor();
        };
        this.outsideDismissListener = listener;
        this.runOutsideZone(() => {
            this.doc.addEventListener('mousedown', listener, true);
        });
    }

    private detachOutsideDismiss(): void {
        if (!this.outsideDismissListener) {
            return;
        }
        this.doc.removeEventListener('mousedown', this.outsideDismissListener, true);
        this.outsideDismissListener = null;
    }

    private readonly handleToolbarKeydown = (event: KeyboardEvent): void => {
        const buttons = Array.from(
            this.toolbarEl.querySelectorAll<HTMLButtonElement>('button[data-command]:not(:disabled)'),
        );
        if (buttons.length === 0) {
            return;
        }
        const current = buttons.findIndex((button) => button === event.target);
        const next = resolveNextButtonIndex(event.key, current, buttons.length);
        if (next === null) {
            return;
        }
        event.preventDefault();
        buttons[next].focus();
    };

    private ensureValidFocusIndex(): void {
        const current = this.rows[this.focusIndex];
        if (current && current.Kind === 'command' && !this.IsDisabled(current.Descriptor.Command)) {
            return;
        }
        const firstEnabled = this.rows.findIndex(
            (row) => row.Kind === 'command' && !this.IsDisabled(row.Descriptor.Command),
        );
        if (firstEnabled >= 0) {
            this.focusIndex = firstEnabled;
            return;
        }
        const firstCommand = this.rows.findIndex((row) => row.Kind === 'command');
        this.focusIndex = firstCommand >= 0 ? firstCommand : 0;
    }

    private detachEngine(): void {
        const engine = this.engine;
        if (!engine) {
            return;
        }
        engine.Off('pathChange', this.handleEngineRefresh);
        engine.Off('select', this.handleEngineRefresh);
        engine.Off('undoStateChange', this.handleEngineRefresh);
        engine.Off('input', this.handleEngineRefresh);
        engine.Off('focus', this.handleEngineFocus);
    }
}

/** Content-equality check for toolbar item arrays so inline array literals do not force DOM rebuilds. */
export function ToolbarItemsEqual(
    a: readonly HtmlEditorToolbarItem[],
    b: readonly HtmlEditorToolbarItem[],
): boolean {
    if (a === b) {
        return true;
    }
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

function resolveNextButtonIndex(key: string, current: number, count: number): number | null {
    switch (key) {
        case 'ArrowRight':
            return current < 0 ? 0 : (current + 1) % count;
        case 'ArrowLeft':
            return current < 0 ? count - 1 : (current - 1 + count) % count;
        case 'Home':
            return 0;
        case 'End':
            return count - 1;
        default:
            return null;
    }
}
