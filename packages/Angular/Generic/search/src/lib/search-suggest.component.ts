/**
 * @fileoverview Search Suggest Component
 *
 * Autocomplete dropdown showing preview results and recent searches.
 * Supports keyboard navigation (up/down/enter) for accessibility.
 * Designed to be paired with SearchInputComponent via SearchCompositeComponent.
 */

import {
    Component,
    EventEmitter,
    Input,
    OnInit,
    OnDestroy,
    Output,
    ChangeDetectorRef,
    inject
} from '@angular/core';
import { Subscription } from 'rxjs';
import { StartupManager } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SearchResultItem, RecentRecordItem, MatchChip, MatchChipsFor, MatchTypeFilter, PassesMatchType } from './search-types';
import { RecentSearch } from './search.service';
import { MJEventType, MJGlobal } from '@memberjunction/global';

/** User setting key for persisting the preview's match-type filter */
const PREVIEW_MATCH_TYPE_KEY = 'search.previewMatchType';

/** The preview's match-type options, in display order */
const MATCH_TYPE_OPTIONS: ReadonlyArray<{ Value: MatchTypeFilter; Label: string }> = [
    { Value: 'all', Label: 'All matches' },
    { Value: 'text', Label: 'Exact text' },
    { Value: 'meaning', Label: 'Similar meaning' },
];

@Component({
    standalone: false,
    selector: 'mj-search-suggest',
    templateUrl: './search-suggest.component.html',
    styleUrls: ['./search-suggest.component.css']
})
export class SearchSuggestComponent implements OnInit, OnDestroy {
    private cdr = inject(ChangeDetectorRef);
    private _mjGlobalSub: Subscription | null = null;

    // --- Configuration Inputs ---

    /** Whether the suggest dropdown is visible */
    @Input() IsOpen = false;

    /** Preview search results to display */
    @Input() PreviewResults: SearchResultItem[] = [];

    /** Recent search entries to show when query is empty/short */
    @Input() RecentSearches: RecentSearch[] = [];

    /** Total count of results for the current query (may exceed PreviewResults.length) */
    @Input() TotalCount = 0;

    /** Whether a search is currently loading */
    @Input() IsLoading = false;

    /** Current query text — used to determine whether to show recent vs preview */
    @Input() Query = '';

    /** Minimum query length before preview results are shown */
    @Input() MinQueryLength = 2;

    /** Maximum number of preview results to display */
    @Input() MaxPreviewResults = 8;

    /** Whether to show the recent searches section */
    @Input() ShowRecent = true;

    /**
     * Recently opened records (host-loaded, e.g. from SearchService
     * .GetRecentlyOpenedRecords). Rendered as a "Recently Opened" section in
     * the idle/empty state so users can jump straight back to a record they
     * just had open — the complement to Recent Searches (queries).
     */
    @Input() RecentRecords: RecentRecordItem[] = [];

    /**
     * Optional promo row pinned to the dropdown's bottom edge — a host-supplied
     * nudge (e.g. Explorer advertising its command palette). The component is
     * deliberately ignorant of WHAT is being promoted; the host provides the
     * copy and handles both outcomes.
     */
    @Input() ShowPromo = false;

    /** Promo copy (one sentence). Required when ShowPromo is true. */
    @Input() PromoText = '';

    /** Label for the promo's accept action. */
    @Input() PromoActionLabel = 'Turn on';

    // --- Outputs ---

    /** Emitted when the user selects a preview result */
    @Output() ResultSelected = new EventEmitter<SearchResultItem>();

    /** Emitted when the user selects a recent search */
    @Output() RecentSelected = new EventEmitter<string>();

    /** Emitted when the user clicks "See all N results" */
    @Output() SeeAllRequested = new EventEmitter<string>();

    /** Emitted when the user clicks "Clear" on recent searches */
    @Output() ClearRecentRequested = new EventEmitter<void>();

    /** Emitted when the user selects a recently opened record */
    @Output() RecentRecordSelected = new EventEmitter<RecentRecordItem>();

    /** Promo accept — carries the current query so the host can hand it off. */
    @Output() PromoAccepted = new EventEmitter<string>();

    /** Promo dismissed — the host should persist this and stop showing it. */
    @Output() PromoDismissed = new EventEmitter<void>();

    // --- Internal state ---

    /** Currently keyboard-highlighted index (-1 for none) */
    public HighlightedIndex = -1;

    /** Which kind of match the preview shows: all, exact text only, or similar meaning only */
    public MatchType: MatchTypeFilter = 'all';

    /** Whether the filter popover is open */
    public IsFilterOpen = false;

    /** Available match-type options */
    public readonly MatchTypeOptions = MATCH_TYPE_OPTIONS;

    // --- Lifecycle ---

    async ngOnInit(): Promise<void> {
        await this.loadMatchTypeSetting();
    }

    /**
     * Cleans up the `MJGlobal` login event listener when the suggest dropdown is destroyed.
     */
    ngOnDestroy(): void {
        this._mjGlobalSub?.unsubscribe();
        this._mjGlobalSub = null;
    }

    // --- Public Methods ---

    /** Move keyboard highlight up */
    public NavigateUp(): void {
        const maxIndex = this.getNavigableItemCount() - 1;
        if (maxIndex < 0) return;

        this.HighlightedIndex--;
        if (this.HighlightedIndex < 0) {
            this.HighlightedIndex = maxIndex;
        }
        this.cdr.detectChanges();
    }

    /** Move keyboard highlight down */
    public NavigateDown(): void {
        const maxIndex = this.getNavigableItemCount() - 1;
        if (maxIndex < 0) return;

        this.HighlightedIndex++;
        if (this.HighlightedIndex > maxIndex) {
            this.HighlightedIndex = 0;
        }
        this.cdr.detectChanges();
    }

    /** Select the currently highlighted item */
    public SelectHighlighted(): void {
        if (this.HighlightedIndex < 0) return;

        if (this.ShowRecentSection) {
            // Navigating recent searches
            const visibleRecent = this.VisibleRecentSearches;
            if (this.HighlightedIndex < visibleRecent.length) {
                this.OnRecentClick(visibleRecent[this.HighlightedIndex]);
                return;
            }
        }

        if (this.ShowRecentRecordsSection) {
            // Navigating recently opened records (indexes continue after recents)
            const offset = this.ShowRecentSection ? this.VisibleRecentSearches.length : 0;
            const recordIndex = this.HighlightedIndex - offset;
            const visibleRecords = this.VisibleRecentRecords;
            if (recordIndex >= 0 && recordIndex < visibleRecords.length) {
                this.OnRecentRecordClick(visibleRecords[recordIndex]);
                return;
            }
        }

        if (this.ShowPreviewSection) {
            // Navigating preview results
            const offset = this.ShowRecentSection ? this.VisibleRecentSearches.length : 0;
            const resultIndex = this.HighlightedIndex - offset;
            const visibleResults = this.VisiblePreviewResults;
            if (resultIndex >= 0 && resultIndex < visibleResults.length) {
                this.OnResultClick(visibleResults[resultIndex]);
                return;
            }

            // "See all" footer
            if (resultIndex === visibleResults.length && this.ShowSeeAllFooter) {
                this.OnSeeAllClick();
            }
        }
    }

    /** Reset the highlighted index */
    public ResetHighlight(): void {
        this.HighlightedIndex = -1;
    }

    /** Number of keyboard-navigable rows currently visible (recents + recently
        opened + preview results + see-all). Public so the composite's Tab
        handling knows when the highlight has walked off the end of the list. */
    public get NavigableItemCount(): number {
        return this.getNavigableItemCount();
    }

    // --- Template getters ---

    /** Whether to show recent searches section */
    public get ShowRecentSection(): boolean {
        return this.ShowRecent && this.Query.length < this.MinQueryLength && this.RecentSearches.length > 0;
    }

    /** @deprecated Use {@link ShowRecentSection}. */
    public get showRecentSection(): boolean {
        return this.ShowRecentSection;
    }

    /** Whether to show preview results section */
    public get ShowPreviewSection(): boolean {
        return this.Query.length >= this.MinQueryLength;
    }

    /** @deprecated Use {@link ShowPreviewSection}. */
    public get showPreviewSection(): boolean {
        return this.ShowPreviewSection;
    }

    /** Whether to show the recently-opened-records section (idle state only) */
    public get ShowRecentRecordsSection(): boolean {
        return this.Query.length < this.MinQueryLength && this.RecentRecords.length > 0;
    }

    /** @deprecated Use {@link ShowRecentRecordsSection}. */
    public get showRecentRecordsSection(): boolean {
        return this.ShowRecentRecordsSection;
    }

    /** Visible recently opened records (capped at 3) */
    public get VisibleRecentRecords(): RecentRecordItem[] {
        return this.RecentRecords.slice(0, 3);
    }

    /** Whether to show the "See all N results" footer */
    public get ShowSeeAllFooter(): boolean {
        return this.ShowPreviewSection && this.TotalCount > 0;
    }

    /** @deprecated Use {@link ShowSeeAllFooter}. */
    public get showSeeAllFooter(): boolean {
        return this.ShowSeeAllFooter;
    }

    /** Visible recent searches (capped at 5) */
    public get VisibleRecentSearches(): RecentSearch[] {
        return this.RecentSearches.slice(0, 5);
    }

    /** Visible preview results filtered by match type, sorted by score descending, capped at MaxPreviewResults */
    public get VisiblePreviewResults(): SearchResultItem[] {
        return [...this.PreviewResults]
            .filter(r => PassesMatchType(r, this.MatchType))
            .sort((a, b) => b.Score - a.Score)
            .slice(0, this.MaxPreviewResults);
    }

    // --- Template event handlers ---

    /** Handle clicking a preview result */
    public OnResultClick(result: SearchResultItem): void {
        this.ResultSelected.emit(result);
    }

    /** Handle clicking a recent search */
    public OnRecentClick(recent: RecentSearch): void {
        this.RecentSelected.emit(recent.Query);
    }

    /** Handle clicking a recently opened record */
    public OnRecentRecordClick(record: RecentRecordItem): void {
        this.RecentRecordSelected.emit(record);
    }

    /** Handle clicking "See all" */
    public OnSeeAllClick(): void {
        this.SeeAllRequested.emit(this.Query);
    }

    /** Promo accept — fired on click so keyboard Enter/Space work too; the
        template's mousedown-preventDefault keeps the input from blurring first. */
    public OnPromoAccept(): void {
        this.PromoAccepted.emit(this.Query);
    }

    /** Promo dismiss. */
    public OnPromoDismiss(): void {
        this.PromoDismissed.emit();
    }

    /** "Clear" on recent searches — click-driven so keyboard Enter/Space work;
        the template's mousedown-preventDefault keeps the input from blurring. */
    public OnClearRecentClick(event: MouseEvent): void {
        event.stopPropagation();
        this.ClearRecentRequested.emit();
    }

    /** Check if an item at the given index is highlighted */
    public IsHighlighted(index: number): boolean {
        return this.HighlightedIndex === index;
    }

    /**
     * The first "how it matched" chip for a preview row (the dropdown has room for one): a text
     * match before similar meaning, a re-ranker relevance only when a re-ranker ran. No percentage
     * otherwise — the fused score orders results but is not a confidence.
     */
    public GetMatchChip(result: SearchResultItem): MatchChip | null {
        return MatchChipsFor(result)[0] ?? null;
    }

    /**
     * Resolve the cleanest display title for a preview result.
     * Prefers a real record name/title over raw schema-qualified `<EntityName> Record` placeholders.
     */
    public GetResultTitle(result: SearchResultItem): string {
        const rawSentinel = `${result.EntityName} Record`;
        const friendlyFallback = `${result.EntityDisplayName || result.EntityName} Record`;
        const candidates = [result.Title, result.RecordName];
        for (const candidate of candidates) {
            const trimmed = candidate?.trim() ?? '';
            if (trimmed.length > 0 && trimmed !== rawSentinel) {
                return trimmed;
            }
        }
        return friendlyFallback;
    }

    /**
     * Return a concise snippet preview when meaningful (omitting empty or generic
     * `"Matched from index ..."` / `"Matched in ..."` placeholder strings).
     */
    public GetResultSnippet(result: SearchResultItem): string | null {
        const snippet = result.Snippet?.replace(/\s+/g, ' ').trim() ?? '';
        if (snippet.length === 0) return null;
        if (snippet.startsWith('Matched from index ') || snippet.startsWith('Matched in ')) {
            return null;
        }
        const title = this.GetResultTitle(result);
        if (snippet.toLowerCase() === title.toLowerCase()) return null;
        const entityLabel = (result.EntityDisplayName || result.EntityName).trim();
        if (snippet.toLowerCase() === entityLabel.toLowerCase()) return null;
        return snippet;
    }

    /** Format a score value as a percentage */
    public FormatScore(score: number): string {
        return `${Math.round(score * 100)}%`;
    }

    /** Get the CSS class for a score value: high (green), medium (amber), low (gray) */
    public GetScoreClass(score: number): string {
        if (score >= 0.40) return 'suggest-score-high';
        if (score >= 0.15) return 'suggest-score-medium';
        return 'suggest-score-low';
    }

    /** Toggle the filter popover */
    public ToggleFilter(event: MouseEvent): void {
        event.stopPropagation();
        event.preventDefault();
        this.IsFilterOpen = !this.IsFilterOpen;
        this.cdr.detectChanges();
    }

    /** Set the match type and persist it */
    public SetMatchType(matchType: MatchTypeFilter, event: MouseEvent): void {
        event.stopPropagation();
        event.preventDefault();
        this.MatchType = matchType;
        this.IsFilterOpen = false;
        this.persistMatchTypeSetting(matchType);
        this.cdr.detectChanges();
    }

    /** Whether a given option is the selected match type */
    public IsSelectedMatchType(matchType: MatchTypeFilter): boolean {
        return this.MatchType === matchType;
    }

    /** The label of the selected match type */
    public get MatchTypeLabel(): string {
        return MATCH_TYPE_OPTIONS.find(o => o.Value === this.MatchType)?.Label ?? 'All matches';
    }

    // --- Private ---

    private getNavigableItemCount(): number {
        let count = 0;
        if (this.ShowRecentSection) {
            count += this.VisibleRecentSearches.length;
        }
        if (this.ShowRecentRecordsSection) {
            count += this.VisibleRecentRecords.length;
        }
        if (this.ShowPreviewSection) {
            count += this.VisiblePreviewResults.length;
            if (this.ShowSeeAllFooter) {
                count += 1; // "See all" item
            }
        }
        return count;
    }

    private async loadMatchTypeSetting(): Promise<void> {
        try {
            // Wait for all startup engines (including UserInfoEngine) to finish loading
            this._mjGlobalSub?.unsubscribe();
            this._mjGlobalSub = MJGlobal.Instance.GetEventListener(true).subscribe( async (event) => {
                switch (event.event) {
                    case MJEventType.LoggedIn:
                        // Wait for StartupManager to complete before refreshing
                        await StartupManager.Instance.Startup();

                        const saved = UserInfoEngine.Instance.GetSetting(PREVIEW_MATCH_TYPE_KEY);
                        const option = MATCH_TYPE_OPTIONS.find(o => o.Value === saved);
                        if (option) {
                            this.MatchType = option.Value;
                            this.cdr.detectChanges();
                        }
                    }
            });
        } catch (err) {
            console.error('[SearchSuggest] loadMatchTypeSetting error:', err);
        }
    }

    private persistMatchTypeSetting(matchType: MatchTypeFilter): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(PREVIEW_MATCH_TYPE_KEY, matchType);
        } catch {
            // Silently fail if UserInfoEngine not available
        }
    }
}
