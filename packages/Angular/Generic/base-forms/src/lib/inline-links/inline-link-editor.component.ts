import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnChanges,
    OnDestroy,
    Output,
    SimpleChanges,
    ViewChild,
    ViewEncapsulation,
    inject,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    DeleteBackwardAtSourceOffset,
    DeleteForwardAtSourceOffset,
    InsertAtSourceOffset,
    ParseInAppLinkTokens,
    ReplaceSourceRange,
    type InAppLinkEditResult,
    type InAppLinkToken,
} from '@memberjunction/global';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import type { FormNavigationEvent } from '../types/navigation-events';
import {
    AppChipClickedEventArgs,
    BuildChipActivation,
    RecordChipClickedEventArgs,
    ResolveInAppLinkChipView,
    ResolveRecordChipCompositeKey,
} from '@memberjunction/entity-forms-core';
import {
    CHIP_REMOVE_ATTR,
    IsPlainCharKey,
    ClosestEditorChip,
    GetSourceSelection,
    IsCanonicalEditorContent,
    PlaceCaretAtSourceOffset,
    RenderEditorContent,
    SerializeEditorNodes,
    SourceOffsetOfPoint,
} from '@memberjunction/inline-links-core';
import { MjInlineLinkPickerComponent, type InAppLinkPickerAnchor, type InAppLinkPickerMode } from './inline-link-picker.component';

/** Approximate picker width used to keep the popover inside the viewport. */
const PICKER_WIDTH_PX = 330; // 320px popover + 10px viewport gutter

/** Gap between the caret / button and the popover. */
const PICKER_OFFSET_PX = 4; // small visual gap below the anchor

/** Viewport rectangle the picker anchors to (a DOMRect or a surface-relative caret position). */
interface AnchorRect {
    top: number;
    bottom: number;
    left: number;
}

/** Approximate full picker height (tabs + search + 280px list) — used to flip it above the anchor near the viewport bottom. */
const PICKER_HEIGHT_PX = 380;

/**
 * Multi-line text editor with atomic inline Record / App chips, sharing the exact token
 * grammar of Chat (`@memberjunction/global` `ParseInAppLinkTokens`).
 *
 * - `@` (at a word start) or the focus-only corner `@` icon button opens the shared picker.
 * - Chips are atomic: Backspace / Delete / the chip's `×` remove the whole token.
 * - Ctrl/⌘+click a chip opens it (Shift adds "new tab") — routed out via events, never navigates.
 * - Copy / cut put the raw tokens on the clipboard, so pasting into Chat, Tasks, Comments or
 *   another field preserves every chip 1:1; pasted tokens hydrate into chips.
 *
 * The emitted {@link ValueChange} is always the exact stored text.
 */
@Component({
    standalone: true,
    selector: 'mj-inline-link-editor',
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    styleUrls: ['./inline-link-chip.css', './inline-link-editor.component.css'],
    imports: [MjInlineLinkPickerComponent],
    template: `
        <div class="mj-ilink-editor" [class.mj-ilink-editor--disabled]="Disabled">
            <div #surface class="mj-ilink-editor__surface"
                role="textbox" aria-multiline="true"
                [attr.contenteditable]="Disabled ? 'false' : 'true'"
                [attr.aria-label]="AriaLabel"
                [attr.aria-disabled]="Disabled ? 'true' : null"
                [attr.data-testid]="TestId"
                [attr.data-placeholder]="Placeholder || null"
                (input)="OnInput($event)"
                (compositionstart)="OnCompositionStart()"
                (compositionend)="OnCompositionEnd()"
                (keydown)="OnKeydown($event)"
                (keyup)="RememberCaret()"
                (mouseup)="RememberCaret()"
                (paste)="OnPaste($event)"
                (copy)="OnCopy($event, false)"
                (cut)="OnCopy($event, true)"
                (click)="OnSurfaceClick($event)"
                (mouseover)="OnSurfaceHover($event)"
                (mouseout)="OnSurfaceHoverEnd($event)"
                (focus)="OnSurfaceFocus()"
                (blur)="OnSurfaceBlur()"></div>
            @if (ShowLinkTrigger) {
                <button #linkButton type="button"
                    class="mj-ilink-editor__link-btn"
                    [class.mj-ilink-editor__link-btn--open]="PickerOpen"
                    title="Link a record or app (&#64;)"
                    aria-label="Link a record or app (&#64;)"
                    [attr.aria-expanded]="PickerOpen"
                    (mousedown)="$event.preventDefault()"
                    (click)="TogglePicker(linkButton)">
                    <i class="fa-solid fa-at" aria-hidden="true"></i>
                </button>
            }
            @if (PickerOpen) {
                <mj-inline-link-picker [Provider]="Provider" [Anchor]="PickerAnchor" [Mode]="PickerMode"
                    (Picked)="OnPicked($event)" (Cancelled)="OnPickerCancelled()" (ViewportChanged)="RepositionPicker()"></mj-inline-link-picker>
            }
        </div>
    `,
})
export class MjInlineLinkEditorComponent extends BaseAngularComponent implements AfterViewInit, OnChanges, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly doc = inject(DOCUMENT);
    private readonly previewService = inject(MjRecordPreviewPopoverService, { optional: true });
    private readonly previewSourceId = `mj-ilink-editor-${Math.random().toString(36).slice(2)}`;
    private _value = '';
    private _disabled = false;
    private _linksEnabled = true;
    private _appLinksEnabled = true;
    private composing = false;
    private chipTokens = new WeakMap<HTMLElement, InAppLinkToken>();
    private lastCaret: number | null = null;
    private pendingInsertAt: number | null = null;
    private pickerFromAt = false;
    private outsideListener: ((e: MouseEvent) => void) | null = null;
    private anchorSource: (() => AnchorRect) | null = null;
    private insideClickMouseUp: (() => void) | null = null;
    private insideClickTimer: ReturnType<typeof setTimeout> | null = null;
    private swallowNextSurfaceClick = false;
    private swallowResetMouseUp: (() => void) | null = null;
    private swallowResetTimer: ReturnType<typeof setTimeout> | null = null;
    private destroyed = false;

    @ViewChild('surface', { static: true }) SurfaceRef!: ElementRef<HTMLDivElement>;

    /** The exact stored text (may contain in-app link tokens). */
    @Input()
    public set Value(value: string | null | undefined) {
        const next = value ?? '';
        if (next === this._value) {
            return;
        }
        this._value = next;
        // An external value (restore, merge, record switch) invalidates any caret / pending insert.
        this.lastCaret = null;
        if (this.PickerOpen) {
            this.closePicker();
        }
        if (this.SurfaceRef) {
            this.render();
        }
    }
    public get Value(): string {
        return this._value;
    }

    @Input() Placeholder = '';
    @Input() AriaLabel: string | null = null;
    @Input() TestId: string | null = null;
    /** Read-only surface: no typing, no picker, no chip removal. */
    @Input()
    public set Disabled(value: boolean) {
        const next = Boolean(value);
        if (next === this._disabled) {
            return;
        }
        this._disabled = next;
        if (next) {
            this.IsFocused = false;
            this.closePicker();
        }
        if (this.SurfaceRef) {
            this.render(); // chips gain / lose their × button
        }
    }
    public get Disabled(): boolean {
        return this._disabled;
    }

    /**
     * When false, chips are inert: no Ctrl/⌘+click activation, no hover preview and no "open"
     * affordance (e.g. forms in dialogs / slide-ins, which disable record links). Editing still works.
     */
    @Input()
    public set LinksEnabled(value: boolean) {
        const next = value !== false;
        if (next === this._linksEnabled) {
            return;
        }
        this._linksEnabled = next;
        if (this.SurfaceRef) {
            this.render();
        }
    }
    public get LinksEnabled(): boolean {
        return this._linksEnabled;
    }

    /** When false, app-navigation chips are inert (the host cannot route `Kind: 'app'`). */
    @Input()
    public set AppLinksEnabled(value: boolean) {
        const next = value !== false;
        if (next === this._appLinksEnabled) {
            return;
        }
        this._appLinksEnabled = next;
        if (this.SurfaceRef) {
            this.render();
        }
    }
    public get AppLinksEnabled(): boolean {
        return this._appLinksEnabled;
    }

    /** Emits the exact stored text after every edit. */
    @Output() ValueChange = new EventEmitter<string>();
    /** Ctrl/⌘+click on a record chip. */
    @Output() RecordChipClicked = new EventEmitter<RecordChipClickedEventArgs>();
    /** Ctrl/⌘+click on an app chip. */
    @Output() AppChipClicked = new EventEmitter<AppChipClickedEventArgs>();
    /** Navigation requested from a record hover-preview card. */
    @Output() Navigate = new EventEmitter<FormNavigationEvent>();
    @Output() EditorBlurred = new EventEmitter<void>();

    public PickerOpen = false;
    public PickerMode: InAppLinkPickerMode = 'records';
    public PickerAnchor: InAppLinkPickerAnchor | null = null;
    public IsFocused = false;

    /** Quiet corner `@` trigger shows only while the editable surface is focused or its picker is open. */
    public get ShowLinkTrigger(): boolean {
        return !this.Disabled && (this.IsFocused || this.PickerOpen);
    }

    private get surface(): HTMLDivElement {
        return this.SurfaceRef.nativeElement;
    }

    ngAfterViewInit(): void {
        this.render();
    }

    ngOnChanges(changes: SimpleChanges): void {
        // Chip icons / labels / navigability come from the provider's metadata.
        if (changes['Provider'] && !changes['Provider'].firstChange && this.SurfaceRef) {
            this.render();
        }
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.detachOutsideListener();
        this.clearSwallowReset();
        this.previewService?.RequestClose(this.previewSourceId, 0);
    }

    // ── Public API ──────────────────────────────────────────────────────────

    /** Focuses the editor, placing the caret at `sourceOffset` (default: end). */
    public Focus(sourceOffset?: number): void {
        this.surface.focus();
        this.IsFocused = true;
        PlaceCaretAtSourceOffset(this.surface, sourceOffset ?? this._value.length);
        this.RememberCaret();
        this.cdr.markForCheck();
    }

    /**
     * Opens the shared Record / App picker. The pick is inserted at `atSourceOffset`, else the last
     * caret position, else the end of the text.
     */
    public OpenPicker(mode: InAppLinkPickerMode = 'records', anchorEl?: HTMLElement | null, atSourceOffset?: number, fromAt = false): void {
        if (this.Disabled) {
            return;
        }
        this.pendingInsertAt = atSourceOffset ?? this.lastCaret ?? this._value.length;
        this.pickerFromAt = fromAt;
        this.PickerMode = mode;
        this.anchorSource = this.captureAnchorSource(anchorEl ?? null);
        this.PickerAnchor = this.placePicker(this.anchorSource());
        this.PickerOpen = true;
        this.attachOutsideListener();
        this.cdr.markForCheck();
    }

    /** Corner `@` button: opens the picker, or closes it when it is already open. */
    public TogglePicker(anchorEl: HTMLElement): void {
        if (this.PickerOpen) {
            this.OnPickerCancelled();
        } else {
            this.OpenPicker('records', anchorEl);
        }
    }

    // ── Event handlers ──────────────────────────────────────────────────────

    public OnInput(event?: Event): void {
        // Never re-render mid-IME-composition (CJK, dead keys) — it would abort the composition.
        if (this.composing || (typeof InputEvent !== 'undefined' && event instanceof InputEvent && event.isComposing)) {
            return;
        }
        this.syncFromDom();
        this.RememberCaret();
    }

    public OnCompositionStart(): void {
        this.composing = true;
    }

    public OnCompositionEnd(): void {
        this.composing = false;
        this.syncFromDom();
        this.RememberCaret();
    }

    public RememberCaret(): void {
        const sel = GetSourceSelection(this.surface);
        if (sel) {
            this.lastCaret = sel.End;
        }
    }

    public OnKeydown(event: KeyboardEvent): void {
        // keyCode 229: Safari's composition-confirming keydown arrives after compositionend.
        if (this.Disabled || this.composing || event.isComposing || event.keyCode === 229) {
            return;
        }
        const sel = GetSourceSelection(this.surface);
        if (!sel) {
            return;
        }
        if (event.key === '@' && IsPlainCharKey(event) && sel.Start === sel.End && this.isWordStart(sel.Start)) {
            event.preventDefault();
            this.OpenPicker('records', null, sel.Start, true);
        } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            this.apply(ReplaceSourceRange(this._value, sel.Start, sel.End, '\n'));
        } else if ((event.key === 'Backspace' || event.key === 'Delete') && sel.Start === sel.End) {
            this.handleAtomicDelete(event, sel.Start);
        }
    }

    public OnPaste(event: ClipboardEvent): void {
        const text = event.clipboardData?.getData('text/plain');
        const sel = GetSourceSelection(this.surface);
        if (this.Disabled || text == null || !sel) {
            return;
        }
        event.preventDefault();
        this.apply(ReplaceSourceRange(this._value, sel.Start, sel.End, text.replace(/\r\n?/g, '\n')));
    }

    /** Copy / cut the selection's raw source (tokens intact) so chips survive pasting anywhere. */
    public OnCopy(event: ClipboardEvent, cut: boolean): void {
        const sel = GetSourceSelection(this.surface);
        if (!sel || sel.Start === sel.End || !event.clipboardData) {
            return;
        }
        event.preventDefault();
        event.clipboardData.setData('text/plain', this._value.slice(sel.Start, sel.End));
        if (cut && !this.Disabled) {
            this.apply(ReplaceSourceRange(this._value, sel.Start, sel.End, ''));
        }
    }

    public OnSurfaceClick(event: MouseEvent): void {
        if (this.swallowNextSurfaceClick) {
            this.clearSwallowReset(); // that click only dismissed the picker
            event.preventDefault();
            return;
        }
        const target = event.target as Node | null;
        const chip = ClosestEditorChip(target, this.surface);
        if (!chip) {
            return;
        }
        event.preventDefault();
        if ((target as HTMLElement).closest?.(`[${CHIP_REMOVE_ATTR}]`)) {
            if (!this.Disabled) {
                this.removeChip(chip);
            }
        } else if (this.LinksEnabled && (event.ctrlKey || event.metaKey)) {
            this.activateChip(chip, event.shiftKey);
        }
    }

    public OnSurfaceHover(event: MouseEvent): void {
        const chip = ClosestEditorChip(event.target as Node | null, this.surface);
        const token = chip ? this.chipTokens.get(chip) : undefined;
        if (!this.LinksEnabled || !chip || !token || token.Kind !== 'record' || !token.EntityName || !this.previewService) {
            return;
        }
        const key = ResolveRecordChipCompositeKey(token, this.ProviderToUse);
        if (key) {
            this.previewService.RequestOpen({
                SourceID: this.previewSourceId,
                EntityName: token.EntityName,
                PrimaryKey: key,
                DisplayName: token.DisplayLabel,
                AnchorElement: chip,
                Provider: this.Provider,
                OnNavigate: e => this.Navigate.emit(e),
            });
        }
    }

    public OnSurfaceHoverEnd(event: MouseEvent): void {
        const chip = ClosestEditorChip(event.target as Node | null, this.surface);
        const into = event.relatedTarget as Node | null;
        if (chip && !(into && chip.contains(into))) { // moving between a chip's own children is not a leave
            this.previewService?.RequestClose(this.previewSourceId);
        }
    }

    public OnPicked(token: string): void {
        const at = this.pendingInsertAt ?? this._value.length;
        const prev = this._value.charAt(at - 1);
        const next = this._value.charAt(at);
        const prefix = prev && !/\s/.test(prev) ? ' ' : ''; // never glue a chip onto the previous word
        const suffix = next && /\s/.test(next) ? '' : ' ';
        this.closePicker();
        this.apply(InsertAtSourceOffset(this._value, at, prefix + token + suffix));
    }

    /**
     * Picker dismissed. After an `@` trigger the literal `@` is restored (the keystroke was held
     * back). `refocus` is false for an outside click — focus stays wherever the user clicked.
     */
    public OnPickerCancelled(refocus = true): void {
        const at = this.pendingInsertAt;
        const fromAt = this.pickerFromAt;
        this.closePicker();
        if (!refocus) {
            this.IsFocused = false;
            this.cdr.markForCheck();
        }
        if (fromAt && at != null) {
            this.apply(InsertAtSourceOffset(this._value, at, '@'), refocus);
        } else if (refocus) {
            this.Focus(at ?? undefined);
        }
    }

    // ── Internals ───────────────────────────────────────────────────────────

    private render(): void {
        // Re-rendering replaces every chip node without a `mouseout`: a preview anchored to the old
        // (possibly removed) chip would otherwise stay open on a detached element.
        this.previewService?.CloseImmediately(this.previewSourceId);
        this.chipTokens = RenderEditorContent(
            this.surface,
            this._value,
            t => ResolveInAppLinkChipView(t, this.ProviderToUse),
            !this.Disabled,
            t => this.isTokenLinkEnabled(t)
        );
    }

    private syncFromDom(): void {
        const next = SerializeEditorNodes(this.surface);
        if (!IsCanonicalEditorContent(this.surface, el => this.chipTokens.has(el))) {
            // Native editing injected blocks / wrappers — re-render canonically, keeping the caret
            // (only while focused: never pull the selection back from wherever the user went).
            const focused = this.doc.activeElement === this.surface;
            const caret = GetSourceSelection(this.surface)?.End ?? next.length;
            const changed = next !== this._value;
            this._value = next;
            this.render();
            if (focused) {
                PlaceCaretAtSourceOffset(this.surface, Math.min(caret, next.length));
            }
            if (changed) {
                this.ValueChange.emit(next);
            }
            return;
        }
        if (next !== this._value) {
            this._value = next;
            this.ValueChange.emit(next);
        }
    }

    /** Applies a pure edit result: re-hydrate, restore caret (when `focus`), emit. */
    private apply(result: InAppLinkEditResult, focus = true): void {
        const changed = result.Text !== this._value;
        this._value = result.Text;
        this.render();
        if (focus) {
            this.surface.focus();
            this.IsFocused = true;
            PlaceCaretAtSourceOffset(this.surface, result.Cursor);
        }
        this.lastCaret = result.Cursor;
        if (changed) {
            this.ValueChange.emit(result.Text);
        }
        this.cdr.markForCheck();
    }

    private handleAtomicDelete(event: KeyboardEvent, caret: number): void {
        const parsed = ParseInAppLinkTokens(this._value);
        const backward = event.key === 'Backspace';
        const hit = parsed.Tokens.some(t => (backward ? t.SourceEnd === caret : t.SourceStart === caret));
        if (hit) {
            event.preventDefault();
            this.apply(backward ? DeleteBackwardAtSourceOffset(this._value, caret) : DeleteForwardAtSourceOffset(this._value, caret));
        }
    }

    private removeChip(chip: HTMLElement): void {
        const at = SourceOffsetOfPoint(this.surface, chip, 0, 'before');
        const raw = this._value.slice(at);
        const token = this.chipTokens.get(chip);
        const len = token && raw.startsWith(token.RawToken) ? token.RawToken.length : 0;
        this.apply({ Text: this._value.slice(0, at) + this._value.slice(at + len), Cursor: at });
    }

    /** Whether `token`'s chip is interactive under the current host capabilities. */
    private isTokenLinkEnabled(token: InAppLinkToken): boolean {
        return this.LinksEnabled && (token.Kind !== 'app' || this.AppLinksEnabled);
    }

    private activateChip(chip: HTMLElement, openInNewTab: boolean): void {
        const token = this.chipTokens.get(chip);
        if (token && !this.isTokenLinkEnabled(token)) {
            return;
        }
        const args = token ? BuildChipActivation(token, this.ProviderToUse, openInNewTab) : null;
        if (args instanceof RecordChipClickedEventArgs) {
            this.RecordChipClicked.emit(args);
        } else if (args instanceof AppChipClickedEventArgs) {
            this.AppChipClicked.emit(args);
        }
    }

    private isWordStart(offset: number): boolean {
        return offset === 0 || /\s/.test(this._value.charAt(offset - 1));
    }

    /**
     * Returns a live source for the anchor rectangle: the anchor element's rect, or the caret's
     * position captured relative to the editor surface (so it follows the editor when the page
     * scrolls / resizes — e.g. a mobile soft keyboard opening — instead of dismissing the picker).
     */
    private captureAnchorSource(anchorEl: HTMLElement | null): () => AnchorRect {
        if (anchorEl) {
            return () => anchorEl.getBoundingClientRect();
        }
        const caretRect = this.caretRect();
        const surfaceRect = this.surface.getBoundingClientRect();
        const rect = caretRect && (caretRect.width > 0 || caretRect.height > 0) ? caretRect : surfaceRect;
        const dTop = rect.top - surfaceRect.top;
        const dBottom = rect.bottom - surfaceRect.top;
        const dLeft = rect.left - surfaceRect.left;
        return () => {
            const s = this.surface.getBoundingClientRect();
            return { top: s.top + dTop, bottom: s.top + dBottom, left: s.left + dLeft };
        };
    }

    /** The page scrolled / resized under the fixed picker: keep it attached to its anchor. */
    public RepositionPicker(): void {
        if (this.PickerOpen && this.anchorSource) {
            this.PickerAnchor = this.placePicker(this.anchorSource());
            this.cdr.markForCheck();
        }
    }

    public OnSurfaceFocus(): void {
        if (!this.IsFocused) {
            this.IsFocused = true;
            this.cdr.markForCheck();
        }
    }

    /** Blur that moves focus into our own picker is not a real "editor blurred". */
    public OnSurfaceBlur(): void {
        if (!this.PickerOpen) {
            this.IsFocused = false;
            this.EditorBlurred.emit();
            this.cdr.markForCheck();
        }
    }

    private placePicker(rect: AnchorRect): InAppLinkPickerAnchor {
        const viewportWidth = this.doc.defaultView?.innerWidth ?? PICKER_WIDTH_PX;
        const viewportHeight = this.doc.defaultView?.innerHeight ?? 0;
        const below = rect.bottom + PICKER_OFFSET_PX;
        const fitsBelow = viewportHeight === 0 || below + PICKER_HEIGHT_PX <= viewportHeight;
        const above = rect.top - PICKER_OFFSET_PX - PICKER_HEIGHT_PX;
        return {
            // Flip above the anchor when there is no room below; otherwise clamp into the viewport.
            Top: fitsBelow ? below : above >= PICKER_OFFSET_PX ? above : Math.max(PICKER_OFFSET_PX, viewportHeight - PICKER_HEIGHT_PX - PICKER_OFFSET_PX),
            Left: Math.max(PICKER_OFFSET_PX, Math.min(rect.left, viewportWidth - PICKER_WIDTH_PX)),
        };
    }

    /** Caret rectangle, or null where `Range.getBoundingClientRect` is unavailable (some embedded hosts / jsdom). */
    private caretRect(): DOMRect | null {
        const sel = this.doc.getSelection();
        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        return range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
    }

    private closePicker(): void {
        this.PickerOpen = false;
        this.anchorSource = null;
        this.pendingInsertAt = null;
        this.pickerFromAt = false;
        this.detachOutsideListener();
        this.cdr.markForCheck();
    }

    /** Dismiss after a click back inside the surface, keeping the caret where the user clicked. */
    private cancelAfterInsideClick(): void {
        if (this.destroyed || !this.PickerOpen) {
            return;
        }
        const clicked = GetSourceSelection(this.surface)?.End ?? null;
        const at = this.pendingInsertAt;
        const fromAt = this.pickerFromAt;
        this.closePicker();
        if (fromAt && at != null) {
            const result = InsertAtSourceOffset(this._value, at, '@');
            const cursor = clicked == null ? result.Cursor : clicked >= at ? clicked + 1 : clicked;
            this.apply({ Text: result.Text, Cursor: cursor });
        } else {
            this.RememberCaret();
        }
    }

    private attachOutsideListener(): void {
        this.detachOutsideListener();
        this.outsideListener = (e: MouseEvent) => {
            const target = e.target as Element | null;
            const ownToggle = this.SurfaceRef.nativeElement.parentElement?.querySelector('.mj-ilink-editor__link-btn');
            if (target?.closest?.('mj-inline-link-picker') || (ownToggle && ownToggle.contains(target))) {
                return; // inside the picker, or the toolbar toggle (its click handles open/close)
            }
            if (target && ClosestEditorChip(target, this.surface)) {
                // A chip (× / Ctrl+click) while the picker is open: this click only dismisses the
                // picker — acting on the chip with a pending insert offset would corrupt the text.
                // Only a primary press produces a `click` to swallow (a right-click's `mouseup` may
                // never arrive — the context menu consumes it).
                if (e.button === 0) {
                    this.armSwallowNextSurfaceClick();
                }
                this.OnPickerCancelled(true);
                return;
            }
            if (target && this.surface.contains(target) && e.button !== 0) {
                // Non-primary press inside our text (context menu): no caret placement to wait for,
                // and its `mouseup` may never arrive — dismiss on the next tick.
                this.clearInsideClick();
                this.insideClickTimer = setTimeout(() => {
                    this.insideClickTimer = null;
                    this.cancelAfterInsideClick();
                });
                return;
            }
            if (target && this.surface.contains(target)) {
                // Clicked back into our own text: let the browser place the caret first, then
                // dismiss (re-rendering during mousedown would detach the clicked node).
                this.clearInsideClick();
                this.insideClickMouseUp = () => {
                    this.insideClickMouseUp = null;
                    this.insideClickTimer = setTimeout(() => {
                        this.insideClickTimer = null;
                        this.cancelAfterInsideClick();
                    });
                };
                this.doc.addEventListener('mouseup', this.insideClickMouseUp, { once: true });
                return;
            }
            // Focus already left for the clicked element (it moved into our picker first, which
            // suppressed the blur) — report the editor blur now.
            this.OnPickerCancelled(false);
            this.EditorBlurred.emit();
        };
        this.doc.addEventListener('mousedown', this.outsideListener, true);
    }

    /** Swallows the `click` that completes the current primary press; reset on its `mouseup`. */
    private armSwallowNextSurfaceClick(): void {
        this.clearSwallowReset();
        this.swallowNextSurfaceClick = true;
        this.swallowResetMouseUp = () => {
            this.swallowResetMouseUp = null;
            // The `click` fires right after `mouseup`: reset on the next tick so it is still swallowed.
            this.swallowResetTimer = setTimeout(() => {
                this.swallowResetTimer = null;
                this.swallowNextSurfaceClick = false;
            });
        };
        this.doc.addEventListener('mouseup', this.swallowResetMouseUp, { once: true });
    }

    private clearSwallowReset(): void {
        if (this.swallowResetMouseUp) {
            this.doc.removeEventListener('mouseup', this.swallowResetMouseUp);
            this.swallowResetMouseUp = null;
        }
        if (this.swallowResetTimer) {
            clearTimeout(this.swallowResetTimer);
            this.swallowResetTimer = null;
        }
        this.swallowNextSurfaceClick = false;
    }

    private clearInsideClick(): void {
        if (this.insideClickMouseUp) {
            this.doc.removeEventListener('mouseup', this.insideClickMouseUp);
            this.insideClickMouseUp = null;
        }
        if (this.insideClickTimer) {
            clearTimeout(this.insideClickTimer);
            this.insideClickTimer = null;
        }
    }

    private detachOutsideListener(): void {
        this.clearInsideClick();
        if (this.outsideListener) {
            this.doc.removeEventListener('mousedown', this.outsideListener, true);
            this.outsideListener = null;
        }
    }
}
