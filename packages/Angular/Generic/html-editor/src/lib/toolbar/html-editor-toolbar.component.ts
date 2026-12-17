import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    Input,
    NgZone,
    OnDestroy,
    ViewChild,
    ViewEncapsulation,
    inject,
} from '@angular/core';
import { HtmlEditorEngine } from '../engine/editor';
import { DetectMacPlatform } from '../engine/keyboard/keys';
import { HtmlEditorCommand, HtmlEditorToolbarItem } from '../html-editor.types';
import { HtmlEditorLinkEditorComponent } from './html-editor-link-editor.component';
import { HTML_EDITOR_COMMAND_DESCRIPTORS, HtmlEditorCommandDescriptor, AriaKeyShortcuts, DescribeCommand } from './toolbar-config';

/** A rendered toolbar entry. */
export type HtmlEditorToolbarRow =
    | { Kind: 'separator' }
    | { Kind: 'command'; Descriptor: HtmlEditorCommandDescriptor; Title: string; KeyShortcuts: string | null };

/**
 * The formatting toolbar.
 *
 * Pressed state comes from the engine (`IsCommandActive`) and is refreshed on every
 * selection change, so it reflects the document rather than the last click. Buttons swallow
 * `mousedown`, which keeps the editor's selection where it was — a toolbar that steals the
 * selection on click has nothing to format.
 *
 * The buttons are native, token-styled `<button>`s rather than `mjButton`: that directive owns
 * `aria-pressed` and flips its own selected state on click, which fights a pressed state that
 * must come from the document. (The link editor's Apply/Cancel buttons do use `mjButton`.)
 *
 * Keyboard: one Tab stop, arrow keys move between buttons (WAI-ARIA toolbar pattern).
 */
@Component({
    selector: 'mj-html-editor-toolbar',
    standalone: true,
    imports: [HtmlEditorLinkEditorComponent],
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    styleUrls: ['./html-editor-toolbar.component.css'],
    template: `
        <div class="mj-he-toolbar" role="toolbar" aria-label="Formatting" (keydown)="OnToolbarKeydown($event)">
            @for (row of Rows; track $index) {
                @if (row.Kind === 'separator') {
                    <span class="mj-he-toolbar-separator" role="separator" aria-orientation="vertical"></span>
                } @else {
                    <button
                        type="button"
                        class="mj-he-toolbar-button"
                        [attr.data-command]="row.Descriptor.Command"
                        [attr.aria-label]="row.Descriptor.Label"
                        [attr.aria-pressed]="PressedState(row.Descriptor)"
                        [attr.aria-keyshortcuts]="row.KeyShortcuts"
                        [title]="row.Title"
                        [class.is-active]="IsActive(row.Descriptor.Command)"
                        [disabled]="IsDisabled(row.Descriptor.Command)"
                        [tabindex]="$index === FocusIndex ? 0 : -1"
                        (mousedown)="OnButtonMouseDown($event)"
                        (focus)="FocusIndex = $index"
                        (click)="OnCommand(row.Descriptor.Command)"
                    >
                        <i [class]="row.Descriptor.Icon" aria-hidden="true"></i>
                        @if (row.Descriptor.Badge) {
                            <span class="mj-he-toolbar-badge" aria-hidden="true">{{ row.Descriptor.Badge }}</span>
                        }
                    </button>
                }
            }
        </div>
        @if (LinkEditorOpen) {
            <mj-html-editor-link-editor
                [InitialHref]="LinkEditorHref"
                [HasExistingLink]="LinkEditorHasLink"
                (LinkApplyRequested)="OnLinkApply($event)"
                (LinkRemoveRequested)="OnLinkRemove()"
                (LinkCancelRequested)="OnLinkCancel()"
            />
        }
    `,
})
export class HtmlEditorToolbarComponent implements OnDestroy {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly changeDetector = inject(ChangeDetectorRef);
    private readonly ngZone = inject(NgZone);
    private readonly isMac = DetectMacPlatform();

    @ViewChild(HtmlEditorLinkEditorComponent) private linkEditor?: HtmlEditorLinkEditorComponent;

    private engine: HtmlEditorEngine | null = null;
    private disabled = false;
    private outsideDismissListener: ((event: MouseEvent) => void) | null = null;
    private readonly refresh = (): void => this.Refresh();
    private readonly onEngineFocus = (): void => {
        if (this.LinkEditorOpen) {
            this.ngZone.run(() => this.dismissLinkEditor());
        }
    };

    /** The rendered entries, in order. */
    public Rows: HtmlEditorToolbarRow[] = [];
    /** Index of the row that currently holds the toolbar's single Tab stop. */
    public FocusIndex = 0;
    /** Toggle commands that read as pressed for the current selection. */
    public ActiveCommands: ReadonlySet<HtmlEditorCommand> = new Set();
    /** Whether Undo has anything to undo. */
    public CanUndo = false;
    /** Whether Redo has anything to redo. */
    public CanRedo = false;
    /** Whether the inline link editor is showing. */
    public LinkEditorOpen = false;
    /** The address the link editor opened with, or null when the selection was not a link. */
    public LinkEditorHref: string | null = null;
    /** Whether the selection was already a link when the editor opened (enables Remove). */
    public LinkEditorHasLink = false;

    /** Ordered commands and separators to render. */
    @Input() set Items(items: readonly HtmlEditorToolbarItem[]) {
        this.items = items;
        this.Rows = items.map((item) => {
            if (item === 'separator') {
                return { Kind: 'separator' as const };
            }
            const descriptor = HTML_EDITOR_COMMAND_DESCRIPTORS[item];
            return {
                Kind: 'command' as const,
                Descriptor: descriptor,
                Title: DescribeCommand(descriptor, this.isMac),
                KeyShortcuts: AriaKeyShortcuts(descriptor, this.isMac),
            };
        });
        this.FocusIndex = this.Rows.findIndex((row) => row.Kind === 'command');
        // Inputs arrive in any order; pressed state depends on both the engine and the rows.
        this.Refresh();
    }
    get Items(): readonly HtmlEditorToolbarItem[] {
        return this.items;
    }
    private items: readonly HtmlEditorToolbarItem[] = [];

    /** The engine to drive. Listeners move with it. */
    @Input() set Engine(engine: HtmlEditorEngine | null) {
        this.detach();
        this.engine = engine;
        if (engine) {
            engine.On('pathChange', this.refresh);
            engine.On('select', this.refresh);
            engine.On('undoStateChange', this.refresh);
            engine.On('input', this.refresh);
            engine.On('focus', this.onEngineFocus);
        }
        this.Refresh();
    }
    get Engine(): HtmlEditorEngine | null {
        return this.engine;
    }

    /** Disables every button; the editor is read-only or disabled. */
    @Input() set Disabled(value: boolean) {
        this.disabled = value;
        if (value && this.LinkEditorOpen) {
            this.dismissLinkEditor();
        }
        this.ensureValidFocusIndex();
    }
    get Disabled(): boolean {
        return this.disabled;
    }

    public ngOnDestroy(): void {
        this.detachOutsideDismiss();
        this.detach();
    }

    /** Whether a toggle command reads as pressed for the current selection. */
    public IsActive(command: HtmlEditorCommand): boolean {
        return this.ActiveCommands.has(command);
    }

    /** `aria-pressed` for a toggle command; null (absent) for a plain action like Undo. */
    public PressedState(descriptor: HtmlEditorCommandDescriptor): 'true' | 'false' | null {
        if (!descriptor.IsToggle) {
            return null;
        }
        return this.IsActive(descriptor.Command) ? 'true' : 'false';
    }

    /** Whether a button is disabled: globally, or because undo/redo has nothing to do. */
    public IsDisabled(command: HtmlEditorCommand): boolean {
        if (this.Disabled || !this.engine) {
            return true;
        }
        if (command === 'undo') {
            return !this.CanUndo;
        }
        if (command === 'redo') {
            return !this.CanRedo;
        }
        return false;
    }

    /** Keep the editor's selection: a focused toolbar button has nothing to format. */
    public OnButtonMouseDown(event: MouseEvent): void {
        event.preventDefault();
    }

    /** Run a toolbar command; `link` opens the inline link editor instead. */
    public OnCommand(command: HtmlEditorCommand): void {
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

    /** The link editor submitted an address. */
    public OnLinkApply(href: string): void {
        this.engine?.MakeLink(href);
        this.closeLinkEditor();
    }

    /** The link editor asked to remove the link. */
    public OnLinkRemove(): void {
        this.engine?.RemoveLink();
        this.closeLinkEditor();
    }

    /** The link editor was dismissed without changes. */
    public OnLinkCancel(): void {
        this.closeLinkEditor();
    }

    /** Arrow keys move between enabled buttons; Home and End jump to the ends. */
    public OnToolbarKeydown(event: KeyboardEvent): void {
        const buttons = Array.from(
            this.host.nativeElement.querySelectorAll<HTMLButtonElement>('button[data-command]:not(:disabled)'),
        );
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
        buttons[next].focus();
    }

    /** Recompute pressed and enabled state from the engine, entering NgZone only when state changes. */
    public Refresh(): void {
        const engine = this.engine;
        const nextActive = new Set<HtmlEditorCommand>();
        let nextCanUndo = false;
        let nextCanRedo = false;

        if (engine) {
            for (const row of this.Rows) {
                if (row.Kind === 'command' && row.Descriptor.IsToggle && engine.IsCommandActive(row.Descriptor.Command)) {
                    nextActive.add(row.Descriptor.Command);
                }
            }
            nextCanUndo = engine.CanUndo;
            nextCanRedo = engine.CanRedo;
        }

        const activeChanged = !setsEqual(this.ActiveCommands, nextActive);
        const undoChanged = this.CanUndo !== nextCanUndo || this.CanRedo !== nextCanRedo;

        // Compute the valid roving-tabindex slot against the upcoming undo/redo enabled states.
        const prevFocusIndex = this.FocusIndex;
        const applyState = (): void => {
            this.ActiveCommands = nextActive;
            this.CanUndo = nextCanUndo;
            this.CanRedo = nextCanRedo;
            this.ensureValidFocusIndex();
        };

        if (!activeChanged && !undoChanged) {
            this.ensureValidFocusIndex();
            if (this.FocusIndex !== prevFocusIndex) {
                if (NgZone.isInAngularZone()) {
                    this.changeDetector.markForCheck();
                } else {
                    this.ngZone.run(() => this.changeDetector.markForCheck());
                }
            }
            return;
        }

        if (NgZone.isInAngularZone()) {
            applyState();
            this.changeDetector.markForCheck();
        } else {
            this.ngZone.run(() => {
                applyState();
                this.changeDetector.markForCheck();
            });
        }
    }

    /** Open the link editor for the current selection (Ctrl/Cmd+K routes here). */
    public OpenLinkEditor(): void {
        const engine = this.engine;
        if (!engine || this.Disabled) {
            return;
        }
        const alreadyOpen = this.LinkEditorOpen;
        this.LinkEditorHref = engine.GetLinkHref();
        this.LinkEditorHasLink = this.LinkEditorHref !== null;
        this.LinkEditorOpen = true;
        this.attachOutsideDismiss();
        if (alreadyOpen) {
            this.changeDetector.detectChanges();
            this.linkEditor?.FocusInput();
        } else {
            this.changeDetector.markForCheck();
        }
    }

    private toggleLinkEditor(): void {
        if (this.LinkEditorOpen) {
            this.closeLinkEditor();
            return;
        }
        this.OpenLinkEditor();
    }

    /** Close after Apply/Remove/Cancel/Escape and return focus to the editor surface. */
    private closeLinkEditor(): void {
        this.LinkEditorOpen = false;
        this.detachOutsideDismiss();
        this.changeDetector.markForCheck();
        this.engine?.Focus();
        this.Refresh();
    }

    /** Light-dismiss when the user clicks outside or focuses back into the editor surface. */
    private dismissLinkEditor(): void {
        if (!this.LinkEditorOpen) {
            return;
        }
        this.LinkEditorOpen = false;
        this.detachOutsideDismiss();
        this.changeDetector.markForCheck();
    }

    private attachOutsideDismiss(): void {
        if (this.outsideDismissListener) {
            return;
        }
        const doc = this.host.nativeElement.ownerDocument;
        const listener = (event: MouseEvent): void => {
            const target = event.target as Node | null;
            if (target && this.host.nativeElement.contains(target)) {
                return;
            }
            this.ngZone.run(() => this.dismissLinkEditor());
        };
        this.outsideDismissListener = listener;
        this.ngZone.runOutsideAngular(() => {
            doc.addEventListener('mousedown', listener, true);
        });
    }

    private detachOutsideDismiss(): void {
        if (!this.outsideDismissListener) {
            return;
        }
        const doc = this.host.nativeElement.ownerDocument;
        doc.removeEventListener('mousedown', this.outsideDismissListener, true);
        this.outsideDismissListener = null;
    }

    /** Keep `FocusIndex` on an enabled command row so the toolbar never loses its Tab stop. */
    private ensureValidFocusIndex(): void {
        const current = this.Rows[this.FocusIndex];
        if (current && current.Kind === 'command' && !this.IsDisabled(current.Descriptor.Command)) {
            return;
        }
        const firstEnabled = this.Rows.findIndex(
            (row) => row.Kind === 'command' && !this.IsDisabled(row.Descriptor.Command),
        );
        if (firstEnabled >= 0) {
            this.FocusIndex = firstEnabled;
            return;
        }
        const firstCommand = this.Rows.findIndex((row) => row.Kind === 'command');
        this.FocusIndex = firstCommand >= 0 ? firstCommand : 0;
    }

    private detach(): void {
        const engine = this.engine;
        if (!engine) {
            return;
        }
        engine.Off('pathChange', this.refresh);
        engine.Off('select', this.refresh);
        engine.Off('undoStateChange', this.refresh);
        engine.Off('input', this.refresh);
        engine.Off('focus', this.onEngineFocus);
    }
}

function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
    if (a.size !== b.size) {
        return false;
    }
    for (const item of a) {
        if (!b.has(item)) {
            return false;
        }
    }
    return true;
}
