import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter,
    OnDestroy, Output, ViewChild, inject,
} from '@angular/core';
import { CompositeKey, EntityRecordNameInput, LogError, UserInfo } from '@memberjunction/core';
import { Metadata } from '@memberjunction/core';
import { MJUserFavoriteEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MentionSuggestion } from '@memberjunction/ng-composer';
import { IsDashboardEntity, NavigationService, RecentAccessItem, RecentAccessService } from '@memberjunction/ng-shared';
import { ResourceTypeForEntity } from '@memberjunction/ng-shared-generic';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { SearchService, SearchScopeInfo } from '@memberjunction/ng-search';
import { FileOpenService } from '@memberjunction/ng-file-storage';
import { Subscription, firstValueFrom, skip } from 'rxjs';
import { TourSessionGuideMode } from '@memberjunction/tours-runtime';
import { CommandPaletteService } from '../command-palette/command-palette.service';
import { ExplorerTourHost } from '../tours/explorer-tour-host.service';
import {
    DiscoverOmnibarProviders, GetOmnibarNavPayload, OmnibarNavPayload, OmnibarProvider,
} from './omnibar-provider';
import { OmnibarSearchProvider } from './providers/omnibar-search.provider';
import { OmnibarSemanticIndexService } from './omnibar-semantic-index.service';
import { LoadOmnibarProviders } from './index';
import { IsInboxSearchEntity, TryOpenInboxSearchResult } from '../utils/inbox-search-navigation';

/** One rendered result row: the suggestion + presentation extras. */
interface OmnibarRow {
    Suggestion: MentionSuggestion;
    /**
     * Section header before this row, set where the group changes: the group name, '' for the
     * empty spacer before an ungrouped row that follows a group (the "see all" row), or null
     * for no header. A group that comes back after another group gets its header again.
     */
    GroupLabel: string | null;
    /** 0-100 relevance bar (search mode only). */
    ScorePercent: number | null;
}

/** Debounce for the default (network-backed) search mode; trigger modes serve warm caches. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Debounce for trigger modes (e.g. '#' jump-to-record). Entity-name matching is in-memory,
 * but the record-suggestion path issues a RunView per keystroke — firing on every character
 * floods MJAPI during a typing burst. A short debounce collapses rapid typing into a single
 * backend query while keeping the picker responsive.
 */
const TRIGGER_DEBOUNCE_MS = 150;

/** Max suggestions requested per keystroke. */
const MAX_RESULTS = 9;

/**
 * The unified Explorer command palette (Ctrl/Cmd+K): one surface for global
 * cross-source search (plain text), jump-to-record ('#'), commands & apps ('/'),
 * and agents ('@') — every mode a pluggable {@link OmnibarProvider}, discovered via
 * the MJ ClassFactory so OpenApps can add modes without touching this component.
 *
 * Design source of truth: plans/composer-adoption/mockups/omnibar-command-palette.html.
 */
@Component({
    standalone: false,
    selector: 'mj-omnibar-palette',
    templateUrl: './omnibar-palette.component.html',
    styleUrls: ['./omnibar-palette.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OmnibarPaletteComponent implements OnDestroy {
    private cdr = inject(ChangeDetectorRef);
    private host = inject<ElementRef<HTMLElement>>(ElementRef);
    private navigation = inject(NavigationService);
    private appManager = inject(ApplicationManager);
    private search = inject(SearchService);
    private paletteService = inject(CommandPaletteService);
    private fileOpen = inject(FileOpenService);
    private tourHost = inject(ExplorerTourHost, { optional: true });
    private recentAccess = inject(RecentAccessService, { optional: true });

    @ViewChild('paletteInput') private inputRef?: ElementRef<HTMLInputElement>;

    /** Palette visibility (open via {@link Open}; Escape/backdrop close). */
    public IsOpen = false;
    /** Raw input text including any leading trigger char. */
    public Query = '';
    public Rows: OmnibarRow[] = [];
    public RecentRows: OmnibarRow[] = [];
    public SelectedIndex = 0;
    public IsLoading = false;
    public Scopes: SearchScopeInfo[] = [];
    public SelectedScopeIDs: string[] = [];

    @Output() Opened = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();
    /** Footer gear clicked — the host opens its settings surface (Explorer: My
        Profile, where the Command Palette opt-in section lives). The palette
        closes first so the settings dialog isn't buried under it. */
    @Output() SettingsRequested = new EventEmitter<void>();

    private providers: OmnibarProvider[] = [];
    private defaultProvider: OmnibarProvider | null = null;
    private byTrigger = new Map<string, OmnibarProvider>();
    private queryGeneration = 0;
    /** Trigger char of the provider that produced the current {@link Rows}. */
    private renderedTriggerChar = '';
    private debounceHandle: ReturnType<typeof setTimeout> | null = null;
    /** Element focused before the palette opened — restored on close (a11y). */
    private previousFocus: HTMLElement | null = null;
    private recentsSub: Subscription | null = null;

    // ---------------------------------------------------------------
    // Derived view state
    // ---------------------------------------------------------------

    /** The active trigger char ('' = default/global-search mode). */
    public get ActiveTriggerChar(): string {
        const first = this.Query.charAt(0);
        return this.byTrigger.has(first) ? first : '';
    }

    /** Query text with the trigger char stripped. */
    public get EffectiveQuery(): string {
        return this.ActiveTriggerChar ? this.Query.substring(1) : this.Query;
    }

    public get ActiveModeLabel(): string {
        return this.activeProvider?.ModeLabel ?? 'Search';
    }

    public get ActivePlaceholder(): string {
        return this.activeProvider?.Placeholder ?? 'Search everything — or type #, /, @ …';
    }

    /** Scope pills only apply to the cross-source search mode. */
    public get ShowScopes(): boolean {
        return this.ActiveTriggerChar === '' && this.EffectiveQuery.trim().length > 0;
    }

    /** Footer gear: close, then let the host present its settings surface. */
    public RequestSettings(): void {
        this.Close();
        this.SettingsRequested.emit();
    }

    /** Hint chips for the empty state — one per non-default provider. */
    public get TriggerHints(): Array<{ Char: string; Label: string }> {
        return this.providers
            .filter((p) => p.TriggerChar !== '')
            .map((p) => ({ Char: p.TriggerChar, Label: p.ModeLabel }));
    }

    /** RecentRows render after the hint bar; selection indexes continue into them. */
    public get RecentBaseIndex(): number {
        return 0;
    }

    private get activeProvider(): OmnibarProvider | null {
        const char = this.ActiveTriggerChar;
        return char ? (this.byTrigger.get(char) ?? null) : this.defaultProvider;
    }

    /**
     * Rows that keyboard selection may target: only rendered rows. {@link RecentRows}
     * render only in the empty-query state, so they are selectable only then.
     */
    private get selectableRows(): OmnibarRow[] {
        if (this.Rows.length > 0) {
            return this.Rows;
        }
        return this.Query.length === 0 ? this.RecentRows : [];
    }

    /**
     * Whether <kbd>Enter</kbd> on a palette with no rows may open the full Search Results
     * workspace for the typed text. Drives both the key handler and the empty-state wording.
     *
     * Default mode always allows it, because full search is that mode's own action. A trigger
     * mode allows it only after its fetch settles, because there full search is a different
     * action from what the rows offer (switch app, open record).
     */
    public get CanEscapeToFullSearch(): boolean {
        if (this.EffectiveQuery.trim().length <= 1) {
            return false;
        }
        return this.ActiveTriggerChar === '' || !this.IsLoading;
    }

    /**
     * ARIA combobox wiring: the input keeps DOM focus while this points at the
     * virtually-highlighted option row, so screen readers announce selection moves.
     */
    public get ActiveDescendantId(): string | null {
        return this.selectableRows.length > 0 ? `ob-opt-${this.SelectedIndex}` : null;
    }

    /** Whether any option rows exist — drives the combobox's aria-expanded. */
    public get HasOptions(): boolean {
        return this.selectableRows.length > 0;
    }

    // ---------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------

    /** Opens the palette, optionally pre-seeded (e.g. '/' from the legacy Ctrl+/ path). */
    public Open(initialQuery = ''): void {
        this.ensureProviders();
        this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        this.IsOpen = true;
        this.Query = initialQuery;
        this.Rows = [];
        this.SelectedIndex = 0;
        // The empty row set we just installed belongs to no mode, so the first fetch is
        // correctly seen as a mode change.
        this.renderedTriggerChar = '';
        void this.loadScopes();
        void this.loadRecents();
        void this.warmSemanticIndex();
        if (initialQuery.length > 0) {
            this.runQuery();
        }
        this.Opened.emit();
        this.cdr.markForCheck();
        // Input mounts via @if — focus next tick.
        setTimeout(() => this.inputRef?.nativeElement.focus(), 30);
    }

    public Close(): void {
        if (!this.IsOpen) {
            return;
        }
        this.IsOpen = false;
        this.Query = '';
        this.Rows = [];
        this.Closed.emit();
        this.cdr.markForCheck();
        // Return focus to where the user was (skip if that element left the DOM).
        if (this.previousFocus?.isConnected) {
            this.previousFocus.focus();
        }
        this.previousFocus = null;
    }

    public Toggle(initialQuery = ''): void {
        if (this.IsOpen) {
            this.Close();
        } else {
            this.Open(initialQuery);
        }
    }

    ngOnDestroy(): void {
        if (this.debounceHandle != null) {
            clearTimeout(this.debounceHandle);
        }
        this.recentsSub?.unsubscribe();
    }

    // ---------------------------------------------------------------
    // Input handling
    // ---------------------------------------------------------------

    public OnQueryChange(value: string): void {
        this.Query = value;
        this.SelectedIndex = 0;
        this.runQuery();
    }

    public OnInputKeydown(event: KeyboardEvent): void {
        const rows = this.selectableRows;
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                this.moveSelection(1);
                break;
            case 'ArrowUp':
                event.preventDefault();
                this.moveSelection(-1);
                break;
            case 'Enter': {
                event.preventDefault();
                const row = rows[this.SelectedIndex];
                if (row) {
                    this.Execute(row.Suggestion);
                } else if (this.CanEscapeToFullSearch) {
                    this.openFullSearch(this.EffectiveQuery.trim());
                }
                break;
            }
        }
    }

    /**
     * Dialog-level keys (bubbled from anywhere inside the palette):
     * - Escape closes from any focused element, not just the input.
     * - Tab follows the natural visual order — input → scope pills → mode chips →
     *   the selected result row (roving tabindex) — and TRAPS at the ends so focus
     *   cycles inside the dialog instead of escaping to the page underneath.
     *   (Design review: Tab must reach the three mode chips, not skip them.)
     */
    public OnPaletteKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.Close();
            return;
        }
        if (event.key !== 'Tab') {
            return;
        }
        // On a result row, Tab / Shift+Tab step through the RESULTS themselves
        // (mirrors ArrowDown/Up) until walking off either end of the list — then
        // the trap logic below takes over. Same model as mj-search-overlay.
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.classList.contains('ob-row')) {
            const last = this.selectableRows.length - 1;
            if (!event.shiftKey && this.SelectedIndex < last) {
                event.preventDefault();
                this.moveSelection(1, true);
                return;
            }
            if (event.shiftKey && this.SelectedIndex > 0) {
                event.preventDefault();
                this.moveSelection(-1, true);
                return;
            }
            // At either end: fall through so Tab leaves the list naturally.
        }
        const root = this.host.nativeElement.querySelector('.omnibar-palette') as HTMLElement | null;
        if (!root) {
            return;
        }
        const focusables = Array.from(root.querySelectorAll<HTMLElement>('input, button, .ob-row[tabindex="0"]'))
            .filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
            return;
        }
        const active = document.activeElement as HTMLElement | null;
        if (!event.shiftKey && active === focusables[focusables.length - 1]) {
            event.preventDefault();
            focusables[0].focus();
        } else if (event.shiftKey && active === focusables[0]) {
            event.preventDefault();
            focusables[focusables.length - 1].focus();
        }
    }

    /** Keys on a focused result row (rows are real focus stops via roving tabindex). */
    public OnRowKeydown(event: KeyboardEvent, suggestion: MentionSuggestion): void {
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                this.moveSelection(1, true);
                break;
            case 'ArrowUp':
                event.preventDefault();
                this.moveSelection(-1, true);
                break;
            case 'Enter':
                event.preventDefault();
                this.Execute(suggestion);
                break;
        }
    }

    /**
     * Keyboard-driven selection move: wraps at both ends (standard picker behavior)
     * and keeps the highlighted row visible. Mouse hover sets SelectedIndex directly
     * in the template and deliberately does NOT scroll — auto-scrolling under the
     * pointer would fight the user's hand. When the move originates from a focused
     * row (roving tabindex), DOM focus follows the selection.
     */
    private moveSelection(delta: 1 | -1, focusRow = false): void {
        const count = this.selectableRows.length;
        if (count === 0) {
            return;
        }
        this.SelectedIndex = (this.SelectedIndex + delta + count) % count;
        this.cdr.markForCheck();
        const row = this.host.nativeElement.querySelector<HTMLElement>(`#ob-opt-${this.SelectedIndex}`);
        row?.scrollIntoView({ block: 'nearest' });
        if (focusRow) {
            row?.focus();
        }
    }

    /** Hint-chip click: seed the trigger char and refocus. */
    public SeedTrigger(char: string): void {
        this.Query = char;
        this.SelectedIndex = 0;
        this.runQuery();
        this.inputRef?.nativeElement.focus();
    }

    // ---------------------------------------------------------------
    // Scopes
    // ---------------------------------------------------------------

    public IsScopeSelected(id: string): boolean {
        return this.SelectedScopeIDs.includes(id);
    }

    public ToggleScope(id: string): void {
        this.SelectedScopeIDs = this.IsScopeSelected(id)
            ? this.SelectedScopeIDs.filter((s) => s !== id)
            : [...this.SelectedScopeIDs, id];
        this.cdr.markForCheck();
    }

    public ClearScopes(): void {
        this.SelectedScopeIDs = [];
        this.cdr.markForCheck();
    }

    // ---------------------------------------------------------------
    // Execution
    // ---------------------------------------------------------------

    /**
     * Executes a suggestion: navigate per its payload, or re-seed for entity drill-in.
     *
     * Not blocked while a fetch is pending: every activation path targets a rendered row,
     * because {@link selectableRows} offers only rendered rows and a mode change clears
     * {@link Rows}.
     */
    public Execute(suggestion: MentionSuggestion): void {
        const nav = GetOmnibarNavPayload(suggestion);
        if (!nav) {
            return; // foreign suggestion with no navigation — nothing to execute
        }
        // Default-mode queries count as "searches" even when the user executes a
        // suggestion that navigates directly (no full ExecuteSearch downstream to
        // record them). Trigger-mode fragments ('#accounts ac…') are NOT searches —
        // recording those would pollute recents. 'search' payloads skip too: the
        // results page records them with the real result count.
        const typed = this.EffectiveQuery.trim();
        if (this.ActiveTriggerChar === '' && typed.length > 0 && nav.kind !== 'search') {
            this.search.RecordRecentSearch(typed);
        }
        switch (nav.kind) {
            case 'record': {
                if (IsInboxSearchEntity(nav.entityName)) {
                    void this.openRecordOrInboxThread(nav.entityName, nav.recordId, nav.rawMetadata);
                } else {
                    const entityInfo = this.search.Provider.EntityByName(nav.entityName);
                    this.navigation.OpenEntityRecord(nav.entityName, CompositeKey.FromURLSegment(entityInfo, nav.recordId));
                }
                break;
            }
            case 'entity-list':
                this.navigation.OpenDynamicView(nav.entityName);
                break;
            case 'search':
                this.openFullSearch(nav.query);
                return; // openFullSearch closes
            case 'app':
                void this.paletteService.TrackAppAccess(nav.appId);
                void this.navigation.SwitchToApp(nav.appId);
                break;
            case 'nav':
                void this.navigation.SwitchToApp(nav.appId, nav.navItemName);
                break;
            case 'agent':
                void this.openAgentChat(nav.agentName);
                break;
            case 'file':
                if (!this.fileOpen.OpenPreviewFromSearchResult(nav.rawMetadata)) {
                    void this.fileOpen.OpenFileFromSearchResult(nav.rawMetadata);
                }
                break;
            case 'dashboard':
                this.navigation.OpenDashboard(nav.dashboardId, nav.dashboardName);
                break;
            case 'view':
                this.navigation.OpenView(nav.viewId, nav.viewName);
                break;
            case 'tour':
                void this.tourHost?.StartTour(nav.tourKey, {
                    Mode: nav.guideMode as TourSessionGuideMode | undefined,
                    LaunchSource: nav.learningPathKey ? 'Learning Path' : 'Omnibar',
                    StartAtStepKey: nav.startAtStepKey,
                });
                break;
            case 'artifact':
                this.navigation.OpenArtifact(nav.artifactId, nav.artifactName);
                break;
        }
        this.Close();
    }

    private openFullSearch(query: string): void {
        const opts = this.SelectedScopeIDs.length > 0 ? { scopeIDs: [...this.SelectedScopeIDs] } : undefined;
        this.navigation.OpenSearch(query, opts);
        this.Close();
    }

    /** Route Inbox thread/message hits into Unified Inbox; all other entities open as records. */
    private async openRecordOrInboxThread(entityName: string, recordId: string, rawMetadata?: string): Promise<void> {
        const handled = await TryOpenInboxSearchResult({
            EntityName: entityName,
            RecordID: recordId,
            RawMetadata: rawMetadata,
            Navigation: this.navigation,
            AppManager: this.appManager,
            Provider: this.search.Provider,
        });
        if (handled) {
            return;
        }
        const entityInfo = this.search.Provider.EntityByName(entityName);
        this.navigation.OpenEntityRecord(entityName, CompositeKey.FromURLSegment(entityInfo, recordId));
    }

    /** '@' selection: switch to the Chat app pre-addressed to the agent. */
    private async openAgentChat(agentName: string): Promise<void> {
        const apps = await firstValueFrom(this.appManager.Applications).catch(() => []);
        const chat = apps.find((a) => a.Name.trim().toLowerCase() === 'chat');
        if (chat) {
            // agentReq is a one-shot request nonce: the chat wrapper applies each
            // agent|nonce instruction exactly once, so URL↔tab-config sync echoes
            // of an already-consumed param can never re-stage the pre-address (and
            // wipe an in-progress composer draft), while a genuine re-tag of the
            // SAME agent still applies because it carries a fresh nonce.
            await this.navigation.SwitchToApp(chat.ID, undefined, {
                agent: agentName,
                agentReq: Date.now().toString(36),
            });
        }
    }

    // ---------------------------------------------------------------
    // Query execution
    // ---------------------------------------------------------------

    private ensureProviders(): void {
        if (this.providers.length > 0) {
            return;
        }
        // Kick off the persisted-recents load (idempotent; resolves via LoggedIn
        // replay). The legacy search composite used to be the only caller — with
        // the omnibar enabled it never renders, so prior-session recents were
        // invisible until the palette started requesting them itself.
        void this.search.LoadRecentSearches();
        // Refresh the empty-state Recent rows whenever recents change while the
        // palette is idle-open (skip(1): BehaviorSubject replays its current
        // value on subscribe, which loadRecents already read directly).
        this.recentsSub = this.search.RecentSearches$.pipe(skip(1)).subscribe(() => {
            if (this.IsOpen && this.Query.length === 0) {
                void this.loadRecents();
            }
        });
        LoadOmnibarProviders();
        this.providers = DiscoverOmnibarProviders();
        const context = {
            Search: this.search,
            Apps: this.appManager,
            PaletteService: this.paletteService,
            Navigation: this.navigation,
            TourHost: this.tourHost ?? undefined,
        };
        for (const provider of this.providers) {
            provider.Attach(context);
            if (provider.TriggerChar === '') {
                this.defaultProvider = this.defaultProvider ?? provider;
            } else if (!this.byTrigger.has(provider.TriggerChar)) {
                this.byTrigger.set(provider.TriggerChar, provider);
            }
        }
    }

    private runQuery(): void {
        if (this.debounceHandle != null) {
            clearTimeout(this.debounceHandle);
            this.debounceHandle = null;
        }
        const generation = ++this.queryGeneration;
        const provider = this.activeProvider;
        const query = this.EffectiveQuery;
        const isTriggerMode = this.ActiveTriggerChar !== '';

        if (!provider || (query.trim().length === 0 && !isTriggerMode)) {
            this.Rows = [];
            this.IsLoading = false;
            this.renderedTriggerChar = this.ActiveTriggerChar;
            this.cdr.markForCheck();
            return;
        }

        // A mode change clears the rows, because a different provider answers a different
        // question. Rows for the same mode stay on screen while the next fetch runs.
        if (this.ActiveTriggerChar !== this.renderedTriggerChar) {
            this.Rows = [];
        }

        // In every mode, show the spinner while no rows are on screen, so the "No matches"
        // empty state appears only after a fetch has settled.
        this.IsLoading = this.Rows.length === 0;
        this.cdr.markForCheck();

        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (!isTriggerMode && OmnibarSemanticIndexService.Instance.IsReady && provider instanceof OmnibarSearchProvider) {
            void this.fetchLocalSemanticSuggestions(provider, query, generation, isOffline);
            if (isOffline) {
                return;
            }
        }

        // Shorter debounce in trigger mode: entity matching is in-memory, but record
        // suggestions issue a RunView per keystroke — debouncing collapses a typing burst
        // into one backend query.
        const fire = () => void this.fetchSuggestions(provider, query, generation);
        this.debounceHandle = setTimeout(fire, isTriggerMode ? TRIGGER_DEBOUNCE_MS : SEARCH_DEBOUNCE_MS);
    }

    private async fetchLocalSemanticSuggestions(
        provider: OmnibarSearchProvider,
        query: string,
        generation: number,
        isOffline: boolean
    ): Promise<void> {
        try {
            const suggestions = await provider.GetLocalSuggestions({
                Query: query,
                MaxResults: MAX_RESULTS,
                ContextUser: this.currentUser,
                Provider: this.search?.Provider ?? null,
            });
            if (generation !== this.queryGeneration) {
                return;
            }
            if (suggestions.length > 0 || isOffline) {
                this.Rows = this.toRows(suggestions);
                this.SelectedIndex = 0;
                this.IsLoading = false;
                this.renderedTriggerChar = this.ActiveTriggerChar;
                this.cdr.markForCheck();
            }
        } catch {
            // fail soft — backend PreviewSearch or empty state settles cleanly
        }
    }

    private async warmSemanticIndex(): Promise<void> {
        try {
            await OmnibarSemanticIndexService.Instance.BuildOrRefreshIndex({
                Provider: this.search?.Provider ?? null,
                UserId: this.currentUser?.ID ?? null,
                Apps: this.appManager,
            });
        } catch {
            // never block palette on cold/offline/unsupported worker
        }
    }

    private async fetchSuggestions(provider: OmnibarProvider, query: string, generation: number): Promise<void> {
        const request = {
            Query: query,
            MaxResults: MAX_RESULTS,
            ContextUser: this.currentUser,
            Provider: null,
        };
        // A failed fetch still settles this generation, so the spinner clears and no
        // rejection escapes the `void fetchSuggestions(...)` call.
        let suggestions: MentionSuggestion[] = [];
        try {
            suggestions = query.trim().length === 0
                ? await provider.EmptyStateSuggestions(request)
                : await provider.GetSuggestions(request);
        } catch (e) {
            LogError(e);
        }
        if (generation !== this.queryGeneration) {
            return; // stale response — a newer keystroke superseded it
        }
        this.Rows = this.toRows(suggestions);
        this.SelectedIndex = 0;
        this.IsLoading = false;
        this.renderedTriggerChar = this.ActiveTriggerChar;
        this.cdr.markForCheck();
    }

    private toRows(suggestions: MentionSuggestion[]): OmnibarRow[] {
        // '' = ungrouped, so ungrouped rows at the top get no header.
        let previousGroup = '';
        return suggestions.map((s) => {
            const group = typeof s.data?.['group'] === 'string' ? (s.data['group'] as string) : '';
            const groupLabel = group !== previousGroup ? group : null;
            previousGroup = group;
            const score = typeof s.data?.['score'] === 'number' ? (s.data['score'] as number) : null;
            return {
                Suggestion: s,
                GroupLabel: groupLabel,
                ScorePercent: score != null ? Math.round(Math.max(0, Math.min(1, score)) * 100) : null,
            };
        });
    }

    private async loadScopes(): Promise<void> {
        try {
            this.Scopes = await this.search.LoadScopes();
            this.cdr.markForCheck();
        } catch {
            this.Scopes = [];
        }
    }

    /** Empty-state quick access: starred favorites + recent items/searches/apps (best-effort). */
    private async loadRecents(): Promise<void> {
        const favoriteRows = await this.buildFavoriteRows();
        const recentRows: OmnibarRow[] = [];

        try {
            const recentSearches = this.search.RecentSearches$.value.slice(0, 3);
            for (const recent of recentSearches) {
                recentRows.push({
                    Suggestion: {
                        type: 'search',
                        id: `recent-search:${recent.Query}`,
                        name: recent.Query,
                        displayName: recent.Query,
                        description: 'Recent search',
                        icon: 'fa-solid fa-clock-rotate-left',
                        data: { nav: { kind: 'search', query: recent.Query } },
                    },
                    GroupLabel: null,
                    ScorePercent: null,
                });
            }
        } catch {
            // recents are decorative — never block the palette
        }

        try {
            const recentItems = this.recentAccess ? await firstValueFrom(this.recentAccess.RecentItems).catch(() => []) : [];
            const seen = new Set<string>();
            for (const item of recentItems) {
                const key = `${item.entityName}-${item.recordId}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const row = this.recentItemToRow(item);
                if (row) {
                    recentRows.push(row);
                    if (seen.size >= 4) break;
                }
            }
        } catch {
            // decorative — never block the palette
        }

        try {
            const commandProvider = this.byTrigger.get('/');
            if (commandProvider) {
                const apps = await commandProvider.EmptyStateSuggestions({
                    Query: '', MaxResults: 3, ContextUser: this.currentUser, Provider: null,
                });
                recentRows.push(...apps.map((s) => ({ Suggestion: s, GroupLabel: null, ScorePercent: null })));
            }
        } catch {
            // ditto
        }

        if (favoriteRows.length > 0) {
            favoriteRows[0].GroupLabel = 'Favorites';
        }
        if (recentRows.length > 0) {
            recentRows[0].GroupLabel = 'Recent';
        }

        this.RecentRows = [...favoriteRows, ...recentRows];
        this.cdr.markForCheck();
    }

    /** Starred user favorites from UserInfoEngine, batch-resolved to record display names. */
    private async buildFavoriteRows(): Promise<OmnibarRow[]> {
        let favorites: MJUserFavoriteEntity[] = [];
        try {
            favorites = (UserInfoEngine.Instance.UserFavorites ?? []).slice(0, 5);
        } catch {
            return [];
        }
        if (favorites.length === 0) {
            return [];
        }

        const displayNames = await this.resolveFavoriteDisplayNames(favorites);
        const rows: OmnibarRow[] = [];
        for (const fav of favorites) {
            const entityName = fav.Entity || '';
            const recordId = fav.RecordID || '';
            if (!entityName || !recordId) continue;

            const displayName = displayNames.get(fav.ID) || entityName;
            const nav = this.buildFavoriteNavPayload(entityName, recordId, displayName);
            rows.push({
                Suggestion: {
                    type: 'favorite',
                    id: `favorite:${fav.ID}`,
                    name: displayName,
                    displayName,
                    description: entityName,
                    icon: this.resolveEntityIcon(entityName, 'fa-solid fa-star'),
                    data: { nav },
                },
                GroupLabel: null,
                ScorePercent: null,
            });
        }
        return rows;
    }

    private async resolveFavoriteDisplayNames(favorites: MJUserFavoriteEntity[]): Promise<Map<string, string>> {
        const result = new Map<string, string>();
        const provider = this.search?.Provider ?? Metadata.Provider;
        if (!provider?.GetEntityRecordNames) {
            return result;
        }
        const inputs: EntityRecordNameInput[] = [];
        const idByKey = new Map<string, string>();
        for (const fav of favorites) {
            if (!fav.Entity || !fav.RecordID) continue;
            const entityInfo = provider.EntityByName?.(fav.Entity);
            if (!entityInfo && !fav.RecordID.includes(CompositeKey.DefaultValueDelimiter)) continue;
            const key = CompositeKey.FromURLSegment(entityInfo, fav.RecordID);
            if (key.KeyValuePairs.length === 0) continue;
            inputs.push({ EntityName: fav.Entity, CompositeKey: key });
            idByKey.set(`${fav.Entity}||${key.ToConcatenatedString()}`, fav.ID);
        }
        if (inputs.length === 0) {
            return result;
        }
        try {
            const names = await provider.GetEntityRecordNames(inputs);
            for (const entry of names) {
                if (entry.Success && entry.RecordName) {
                    const favId = idByKey.get(`${entry.EntityName}||${entry.CompositeKey.ToConcatenatedString()}`);
                    if (favId) {
                        result.set(favId, entry.RecordName);
                    }
                }
            }
        } catch {
            // Fall back to entity name if name resolution fails
        }
        return result;
    }

    private buildFavoriteNavPayload(entityName: string, recordId: string, displayName: string): OmnibarNavPayload {
        if (IsDashboardEntity(entityName)) {
            return { kind: 'dashboard', dashboardId: recordId, dashboardName: displayName };
        }
        if (ResourceTypeForEntity(entityName) === 'view') {
            return { kind: 'view', viewId: recordId, viewName: displayName };
        }
        if (entityName.toLowerCase().includes('artifact')) {
            return { kind: 'artifact', artifactId: recordId, artifactName: displayName };
        }
        return { kind: 'record', entityName, recordId };
    }

    private recentItemToRow(item: RecentAccessItem): OmnibarRow | null {
        if (!item.recordId) return null;
        const displayName = item.recordName || item.entityName || item.recordId;
        let nav: OmnibarNavPayload;
        switch (item.resourceType) {
            case 'dashboard':
                nav = { kind: 'dashboard', dashboardId: item.recordId, dashboardName: displayName };
                break;
            case 'view':
                nav = { kind: 'view', viewId: item.recordId, viewName: displayName };
                break;
            case 'artifact':
                nav = { kind: 'artifact', artifactId: item.recordId, artifactName: displayName };
                break;
            default:
                if (!item.entityName) return null;
                nav = { kind: 'record', entityName: item.entityName, recordId: item.recordId };
                break;
        }
        return {
            Suggestion: {
                type: item.resourceType || 'record',
                id: `recent-item:${item.entityName}:${item.recordId}`,
                name: displayName,
                displayName,
                description: item.entityName || 'Recent',
                icon: this.resolveEntityIcon(item.entityName, 'fa-solid fa-clock-rotate-left'),
                data: { nav },
            },
            GroupLabel: null,
            ScorePercent: null,
        };
    }

    private resolveEntityIcon(entityName: string | undefined, fallback: string): string {
        if (!entityName) return fallback;
        const provider = this.search?.Provider ?? Metadata.Provider;
        const rawIcon = provider?.EntityByName?.(entityName)?.Icon;
        if (!rawIcon) return fallback;
        if (
            rawIcon.startsWith('fa-solid') ||
            rawIcon.startsWith('fa-regular') ||
            rawIcon.startsWith('fa-light') ||
            rawIcon.startsWith('fa-brands') ||
            rawIcon.startsWith('fa ')
        ) {
            return rawIcon;
        }
        return rawIcon.startsWith('fa-') ? `fa-solid ${rawIcon}` : `fa-solid fa-${rawIcon}`;
    }

    private get currentUser(): UserInfo | null {
        return Metadata.Provider?.CurrentUser ?? null; // global-provider-ok: Explorer shell palette is app chrome bound to the session's default provider
    }
}

/** Tree-shaking guard for the palette component. */
export function LoadOmnibarPaletteComponent(): void {
    // intentional no-op
}
