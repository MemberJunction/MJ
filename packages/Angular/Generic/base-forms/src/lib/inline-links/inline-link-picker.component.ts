import {
    AfterViewInit,
    ChangeDetectionStrategy,
    OnInit,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    BuildTokenFromPickerItem,
    SearchLinkableApps,
    SearchLinkableEntities,
    SearchLinkableRecords,
    type InAppLinkPickerItem,
} from '@memberjunction/entity-forms-core';

/** Which list the picker shows. */
export type InAppLinkPickerMode = 'records' | 'apps';

/** Viewport-relative anchor point for the popover (e.g. a caret or button rect). */
export interface InAppLinkPickerAnchor {
    Top: number;
    Left: number;
}

/** Debounce before running a record search while typing. */
const RECORD_SEARCH_DEBOUNCE_MS = 200; // keystroke debounce before issuing a RunView search

/**
 * Shared, keyboard-accessible `@` / "+ Link Record / App" picker popover.
 *
 * Records: pick an entity, then search its records. Apps: pick an application.
 * `↑`/`↓` move, `Enter` picks, `Esc` cancels, `Tab` switches Records/Apps, `Backspace` on an
 * empty query steps back from record search to the entity list. Emits the canonical serialized
 * token via {@link Picked} (built with `@memberjunction/global` serializers) — never navigates.
 */
@Component({
    standalone: true,
    selector: 'mj-inline-link-picker',
    changeDetection: ChangeDetectionStrategy.OnPush,
    styleUrls: ['./inline-link-picker.component.css'],
    template: `
        <div class="mj-ilink-picker" role="dialog" aria-label="Link a record or app"
            [style.top.px]="Anchor?.Top" [style.left.px]="Anchor?.Left"
            (mousedown)="OnContainerMouseDown($event)" (keydown)="OnKeydown($event)">
            <div class="mj-ilink-picker__tabs" role="tablist">
                <button type="button" role="tab" class="mj-ilink-picker__tab" [class.mj-ilink-picker__tab--active]="Mode === 'records'"
                    [attr.aria-selected]="Mode === 'records'" (click)="SetMode('records')">
                    <i class="fa-solid fa-file-lines" aria-hidden="true"></i> Records
                </button>
                <button type="button" role="tab" class="mj-ilink-picker__tab" [class.mj-ilink-picker__tab--active]="Mode === 'apps'"
                    [attr.aria-selected]="Mode === 'apps'" (click)="SetMode('apps')">
                    <i class="fa-solid fa-table-cells-large" aria-hidden="true"></i> Apps
                </button>
            </div>
            @if (SelectedEntity) {
                <div class="mj-ilink-picker__crumb">
                    <button type="button" class="mj-ilink-picker__back" aria-label="Back to entities" (click)="BackToEntities()">
                        <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
                    </button>
                    <span>{{ SelectedEntity.Label }}</span>
                </div>
            }
            <input #searchInput type="text" class="mj-ilink-picker__search"
                role="combobox" aria-autocomplete="list" aria-controls="mj-ilink-picker-list"
                [attr.aria-activedescendant]="ActiveIndex >= 0 ? 'mj-ilink-opt-' + ActiveIndex : null"
                [attr.aria-label]="Placeholder" [placeholder]="Placeholder"
                [value]="Query" (input)="OnQueryInput($event)">
            <ul class="mj-ilink-picker__list" id="mj-ilink-picker-list" role="listbox" tabindex="-1">
                @for (item of Items; track item.Key; let i = $index) {
                    <li [id]="'mj-ilink-opt-' + i" role="option" class="mj-ilink-picker__item"
                        [class.mj-ilink-picker__item--active]="i === ActiveIndex" [attr.aria-selected]="i === ActiveIndex"
                        (mouseenter)="ActiveIndex = i" (click)="Choose(item)">
                        <i class="mj-ilink-picker__icon" [class]="'mj-ilink-picker__icon ' + item.IconClass" aria-hidden="true"></i>
                        <span class="mj-ilink-picker__text">
                            <span class="mj-ilink-picker__label">{{ item.Label }}</span>
                            @if (item.Sublabel) { <span class="mj-ilink-picker__sublabel">{{ item.Sublabel }}</span> }
                        </span>
                        @if (item.Kind === 'entity') { <i class="fa-solid fa-chevron-right mj-ilink-picker__drill" aria-hidden="true"></i> }
                    </li>
                } @empty {
                    <li class="mj-ilink-picker__empty" role="presentation">{{ IsLoading ? 'Searching…' : 'No matches' }}</li>
                }
            </ul>
            <div class="mj-ilink-picker__hint" aria-hidden="true">↑↓ move · Enter select · Tab switch · Esc close</div>
        </div>
    `,
})
export class MjInlineLinkPickerComponent extends BaseAngularComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly doc = inject(DOCUMENT);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private searchSeq = 0;
    private viewportListener: ((e: Event) => void) | null = null;
    private searchTimer: ReturnType<typeof setTimeout> | null = null;

    @ViewChild('searchInput') SearchInputRef?: ElementRef<HTMLInputElement>;

    /** Fixed (viewport) position of the popover. */
    @Input() Anchor: InAppLinkPickerAnchor | null = null;
    /** Initial list. */
    @Input() Mode: InAppLinkPickerMode = 'records';

    /** Canonical serialized token for the picked record / app. */
    @Output() Picked = new EventEmitter<string>();
    /** The user dismissed the picker with Esc (focus should return to the editor). */
    @Output() Cancelled = new EventEmitter<void>();
    /** The page scrolled / resized under the fixed popover — the host should reposition it. */
    @Output() ViewportChanged = new EventEmitter<void>();

    public Query = '';
    public Items: InAppLinkPickerItem[] = [];
    public ActiveIndex = -1;
    public IsLoading = false;
    public SelectedEntity: InAppLinkPickerItem | null = null;

    public get Placeholder(): string {
        if (this.Mode === 'apps') {
            return 'Search apps…';
        }
        return this.SelectedEntity ? `Search ${this.SelectedEntity.Label}…` : 'Search record types…';
    }

    ngOnInit(): void {
        // Portal to <body>: a `position: fixed` popover inside a transformed ancestor (form dialogs,
        // slide-ins) would otherwise be positioned / clipped relative to that ancestor.
        this.doc.body.appendChild(this.host.nativeElement);
        this.attachViewportListeners();
        this.refresh();
    }

    ngAfterViewInit(): void {
        // preventScroll: focusing must not scroll the page (which would trip the scroll-dismiss).
        queueMicrotask(() => this.SearchInputRef?.nativeElement.focus({ preventScroll: true }));
    }

    ngOnDestroy(): void {
        this.clearTimer();
        this.searchSeq++;
        this.detachViewportListeners();
        this.host.nativeElement.remove();
    }

    public SetMode(mode: InAppLinkPickerMode): void {
        this.Mode = mode;
        this.SelectedEntity = null;
        this.Query = '';
        this.refresh();
        this.SearchInputRef?.nativeElement.focus({ preventScroll: true });
    }

    public BackToEntities(): void {
        this.SelectedEntity = null;
        this.Query = '';
        this.refresh();
        this.SearchInputRef?.nativeElement.focus({ preventScroll: true });
    }

    public OnQueryInput(event: Event): void {
        this.Query = (event.target as HTMLInputElement).value;
        this.refresh();
    }

    /**
     * Keeps focus in the search box when clicking tabs / options / chrome, but lets the search box
     * itself (caret placement, selection) and the list's scrollbar receive their native mousedown.
     */
    public OnContainerMouseDown(event: MouseEvent): void {
        const target = event.target as HTMLElement | null;
        if (target === this.SearchInputRef?.nativeElement || target?.classList.contains('mj-ilink-picker__list')) {
            return;
        }
        event.preventDefault();
    }

    public OnKeydown(event: KeyboardEvent): void {
        if (event.isComposing || event.keyCode === 229) {
            return; // IME: Enter / arrows confirm a candidate, they don't drive the list
        }
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                this.moveActive(1);
                break;
            case 'ArrowUp':
                event.preventDefault();
                this.moveActive(-1);
                break;
            case 'Enter':
                event.preventDefault();
                if (this.ActiveIndex >= 0 && this.Items[this.ActiveIndex]) {
                    this.Choose(this.Items[this.ActiveIndex]);
                }
                break;
            case 'Escape':
                event.preventDefault();
                event.stopPropagation();
                this.Cancelled.emit();
                break;
            case 'Tab':
                event.preventDefault();
                this.SetMode(this.Mode === 'records' ? 'apps' : 'records');
                break;
            case 'Backspace':
                if (!this.Query && this.SelectedEntity) {
                    event.preventDefault();
                    this.BackToEntities();
                }
                break;
        }
    }

    public Choose(item: InAppLinkPickerItem): void {
        if (item.Kind === 'entity') {
            this.SelectedEntity = item;
            this.Query = '';
            this.refresh();
            this.SearchInputRef?.nativeElement.focus({ preventScroll: true });
            return;
        }
        const token = BuildTokenFromPickerItem(item);
        if (token) {
            this.Picked.emit(token);
        }
    }

    /** Scroll / resize listeners that ask the host to reposition (never dismiss — mobile keyboards resize). */
    private attachViewportListeners(): void {
        const view = this.doc.defaultView;
        if (!view) {
            return;
        }
        this.viewportListener = (e: Event) => {
            const target = e.target;
            if (target instanceof Node && this.host.nativeElement.contains(target)) {
                return; // scrolling the picker's own list
            }
            this.ViewportChanged.emit();
        };
        view.addEventListener('scroll', this.viewportListener, true);
        view.addEventListener('resize', this.viewportListener);
    }

    private detachViewportListeners(): void {
        const view = this.doc.defaultView;
        if (view && this.viewportListener) {
            view.removeEventListener('scroll', this.viewportListener, true);
            view.removeEventListener('resize', this.viewportListener);
        }
        this.viewportListener = null;
    }

    private moveActive(delta: number): void {
        const n = this.Items.length;
        if (n === 0) {
            return;
        }
        this.ActiveIndex = (this.ActiveIndex + delta + n) % n;
        this.cdr.markForCheck();
    }

    private setItems(items: InAppLinkPickerItem[]): void {
        this.Items = items;
        this.ActiveIndex = items.length > 0 ? 0 : -1;
        this.IsLoading = false;
        this.cdr.markForCheck();
    }

    private clearTimer(): void {
        if (this.searchTimer) {
            clearTimeout(this.searchTimer);
            this.searchTimer = null;
        }
    }

    private refresh(): void {
        this.clearTimer();
        const seq = ++this.searchSeq;
        const provider = this.ProviderToUse;
        if (this.Mode === 'apps') {
            this.setItems(SearchLinkableApps(provider, this.Query));
            return;
        }
        const entity = this.SelectedEntity?.EntityName;
        if (!entity) {
            this.setItems(SearchLinkableEntities(provider, this.Query));
            return;
        }
        this.IsLoading = true;
        this.Items = [];
        this.cdr.markForCheck();
        this.searchTimer = setTimeout(async () => {
            const items = await SearchLinkableRecords(provider, entity, this.Query);
            if (seq === this.searchSeq) {
                this.setItems(items);
            }
        }, RECORD_SEARCH_DEBOUNCE_MS);
    }
}
