import { ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';

/**
 * Event emitted when the user navigates to a different page.
 */
export interface PageChangeEvent {
    /** 1-based page number */
    PageNumber: number;
    /** Number of rows per page */
    PageSize: number;
    /** 0-based start row for the new page (convenience: (PageNumber - 1) * PageSize) */
    StartRow: number;
}

/**
 * Cancelable event fired BEFORE a page transition commits. Set `Cancel = true` to veto navigation.
 */
export class BeforePageChangeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
    constructor(
        public readonly NextPageNumber: number,
        public readonly CurrentPageNumber: number,
        public readonly PageSize: number,
        public readonly StartRow: number,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Event fired AFTER a non-canceled page transition completes.
 */
export class AfterPageChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly PageNumber: number,
        public readonly PreviousPageNumber: number,
        public readonly PageSize: number,
        public readonly StartRow: number,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/** Serializable pagination state for `GetState()` / `ApplyState()`. */
export interface PaginationState {
    PageNumber: number;
    PageSize: number;
    TotalRowCount: number;
}

/**
 * PaginationComponent — pure L1A page-based navigation for server-side paged data.
 *
 * Displays "Showing X-Y of Z" summary with first/prev/next/last navigation,
 * cancelable `BeforePageChange` / `AfterPageChange` events (`MJCancellableEventArgs`),
 * keyboard shortcuts (`Home`/`End`/`ArrowLeft`/`ArrowRight`), and ARIA landmarks.
 */
@Component({
    standalone: true,
    selector: 'mj-pagination',
    imports: [CommonModule],
    templateUrl: './pagination.component.html',
    styleUrls: ['./pagination.component.css'],
})
export class PaginationComponent {
    private readonly cdr = inject(ChangeDetectorRef);

    /** Total number of rows across all pages */
    @Input() public TotalRowCount: number = 0;

    /** Current page number (1-based) */
    @Input() public PageNumber: number = 1;

    /** Number of rows per page */
    @Input() public PageSize: number = 100;

    /** Whether data is currently loading */
    @Input() public IsLoading: boolean = false;

    /** Accessible label for the pagination navigation landmark */
    @Input() public AriaLabel: string = 'Pagination';

    /** Enables ArrowLeft / ArrowRight / Home / End keyboard shortcuts when focused */
    @Input() public KeyboardNavigation: boolean = true;

    /** Cancelable event fired BEFORE page navigation executes */
    @Output() public BeforePageChange = new EventEmitter<BeforePageChangeEventArgs<PaginationComponent>>();

    /** Event fired AFTER a non-canceled page navigation executes */
    @Output() public AfterPageChange = new EventEmitter<AfterPageChangeEventArgs<PaginationComponent>>();

    /** Emitted when the user navigates to a different page (backward compatible) */
    @Output() public PageChange = new EventEmitter<PageChangeEvent>();

    /** Polite screen-reader live-region text announcing page changes */
    public LiveAnnouncement: string = '';

    public get TotalPages(): number {
        if (this.TotalRowCount <= 0 || this.PageSize <= 0) return 0;
        return Math.ceil(this.TotalRowCount / this.PageSize);
    }

    public get DisplayFrom(): number {
        if (this.TotalRowCount <= 0) return 0;
        return (this.PageNumber - 1) * this.PageSize + 1;
    }

    public get DisplayTo(): number {
        return Math.min(this.PageNumber * this.PageSize, this.TotalRowCount);
    }

    public get CanGoBack(): boolean {
        return this.PageNumber > 1 && !this.IsLoading;
    }

    public get CanGoForward(): boolean {
        return this.PageNumber < this.TotalPages && !this.IsLoading;
    }

    public GoToFirst(): void {
        if (this.CanGoBack) this.emitPageChange(1);
    }

    public GoToPrevious(): void {
        if (this.CanGoBack) this.emitPageChange(this.PageNumber - 1);
    }

    public GoToNext(): void {
        if (this.CanGoForward) this.emitPageChange(this.PageNumber + 1);
    }

    public GoToLast(): void {
        if (this.CanGoForward) this.emitPageChange(this.TotalPages);
    }

    /** Navigates programmatically to a 1-based page number (clamped to valid range). */
    public GoToPage(page: number): boolean {
        if (this.IsLoading || this.TotalPages <= 0) return false;
        const target = Math.max(1, Math.min(this.TotalPages, Math.floor(page)));
        if (target === this.PageNumber) return false;
        return this.emitPageChange(target);
    }

    /** Triggers a change detection refresh. */
    public Refresh(): void {
        this.cdr.markForCheck();
    }

    /** Captures serializable pagination state. */
    public GetState(): PaginationState {
        return {
            PageNumber: this.PageNumber,
            PageSize: this.PageSize,
            TotalRowCount: this.TotalRowCount,
        };
    }

    /** Restores serializable pagination state. */
    public ApplyState(state: Partial<PaginationState>): void {
        if (state.TotalRowCount !== undefined) this.TotalRowCount = state.TotalRowCount;
        if (state.PageSize !== undefined) this.PageSize = state.PageSize;
        if (state.PageNumber !== undefined) this.PageNumber = state.PageNumber;
        this.cdr.markForCheck();
    }

    public OnNavKeyDown(event: KeyboardEvent): void {
        if (!this.KeyboardNavigation || this.IsLoading) return;
        switch (event.key) {
            case 'Home':
                event.preventDefault();
                this.GoToFirst();
                break;
            case 'End':
                event.preventDefault();
                this.GoToLast();
                break;
            case 'ArrowLeft':
                event.preventDefault();
                this.GoToPrevious();
                break;
            case 'ArrowRight':
                event.preventDefault();
                this.GoToNext();
                break;
        }
    }

    private emitPageChange(page: number): boolean {
        const startRow = (page - 1) * this.PageSize;
        const before = new BeforePageChangeEventArgs(page, this.PageNumber, this.PageSize, startRow, this);
        this.BeforePageChange.emit(before);
        if (before.Cancel) {
            this.LiveAnnouncement = `Page change canceled${before.CancelReason ? ': ' + before.CancelReason : '.'}`;
            this.cdr.markForCheck();
            return false;
        }
        const prev = this.PageNumber;
        this.AfterPageChange.emit(new AfterPageChangeEventArgs(page, prev, this.PageSize, startRow, this));
        this.PageChange.emit({
            PageNumber: page,
            PageSize: this.PageSize,
            StartRow: startRow,
        });
        this.LiveAnnouncement = `Page ${page} of ${this.TotalPages}`;
        this.cdr.markForCheck();
        return true;
    }
}
