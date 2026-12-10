import { Component, OnInit, OnDestroy, ChangeDetectorRef, HostListener, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { RunQuery } from '@memberjunction/core';
import { ApplicationManager } from '@memberjunction/ng-base-application';

export interface FeedbackRow {
  RatingID: string;
  Rating: number;
  Comments: string | null;
  CreatedAt: string;
  RaterName: string | null;
  RaterEmail: string | null;
  ConversationDetailID: string;
  ConversationID: string | null;
  ConversationName: string | null;
  MessageText: string | null;
  MessageSnippet: string | null;
  MessageRole: string | null;
  AgentID: string | null;
  AgentName: string | null;
}

export type RatingBand = 'all' | 'high' | 'mid' | 'low';
export type DateRange = 'all' | '1d' | '7d' | '30d' | '90d';

interface RawFeedbackRow {
  RatingID?: string;
  Rating?: number;
  Comments?: string | null;
  RatedAt?: string;
  RaterName?: string | null;
  RaterEmail?: string | null;
  ConversationDetailID?: string;
  ConversationID?: string | null;
  ConversationName?: string | null;
  MessageText?: string | null;
  MessageRole?: string | null;
  AgentID?: string | null;
  AgentName?: string | null;
}

interface RawFeedbackStatsRow {
  Total?: number;
  AvgRating?: number;
  PositiveCount?: number;
  NegativeCount?: number;
}

interface NavItemWithDriver {
  Label: string;
  DriverClass?: string;
}

@Component({
  standalone: false,
  selector: 'mj-conversation-feedback',
  templateUrl: './conversation-feedback.html',
  styleUrls: ['./conversation-feedback.css']
})
@RegisterClass(BaseResourceComponent, 'ConversationFeedbackResource')
export class ConversationFeedbackResource extends BaseResourceComponent implements OnInit, OnDestroy {
  private static readonly PREFS_KEY = 'mj.feedback.prefs.v1';
  IsInitializing = true;

  /** @deprecated Use {@link IsInitializing}. */
  get isInitializing() {
    return this.IsInitializing;
  }
  /** @deprecated Use {@link IsInitializing}. */
  set isInitializing(value) {
    this.IsInitializing = value;
  }
  Loading = false;

  /** @deprecated Use {@link Loading}. */
  get loading() {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  set loading(value) {
    this.Loading = value;
  }
  StatsLoading = false;

  /** @deprecated Use {@link StatsLoading}. */
  get statsLoading() {
    return this.StatsLoading;
  }
  /** @deprecated Use {@link StatsLoading}. */
  set statsLoading(value) {
    this.StatsLoading = value;
  }
  Error: string | null = null;

  RatingBand: RatingBand = 'all';

  /** @deprecated Use {@link RatingBand}. */
  get ratingBand(): RatingBand {
    return this.RatingBand;
  }
  /** @deprecated Use {@link RatingBand}. */
  set ratingBand(value: RatingBand) {
    this.RatingBand = value;
  }
  DateRange: DateRange = '7d';

  /** @deprecated Use {@link DateRange}. */
  get dateRange(): DateRange {
    return this.DateRange;
  }
  /** @deprecated Use {@link DateRange}. */
  set dateRange(value: DateRange) {
    this.DateRange = value;
  }
  SearchTerm = '';

  /** @deprecated Use {@link SearchTerm}. */
  get searchTerm() {
    return this.SearchTerm;
  }
  /** @deprecated Use {@link SearchTerm}. */
  set searchTerm(value) {
    this.SearchTerm = value;
  }

  Rows: FeedbackRow[] = [];

  /** @deprecated Use {@link Rows}. */
  get rows(): FeedbackRow[] {
    return this.Rows;
  }
  /** @deprecated Use {@link Rows}. */
  set rows(value: FeedbackRow[]) {
    this.Rows = value;
  }
  TotalRowCount = 0;

  /** @deprecated Use {@link TotalRowCount}. */
  get totalRowCount() {
    return this.TotalRowCount;
  }
  /** @deprecated Use {@link TotalRowCount}. */
  set totalRowCount(value) {
    this.TotalRowCount = value;
  }

  PageSize: number = 10;
  CurrentPage: number = 1;

  /** @deprecated Use {@link CurrentPage}. */
  get currentPage(): number {
    return this.CurrentPage;
  }
  /** @deprecated Use {@link CurrentPage}. */
  set currentPage(value: number) {
    this.CurrentPage = value;
  }
  readonly PageSizeOptions: number[] = [10, 25, 50, 100];

  /** @deprecated Use {@link PageSizeOptions}. */
  get pageSizeOptions(): number[] {
    return this.PageSizeOptions;
  }

  Stats = { total: 0, avgRating: 0, percentPositive: 0, percentNegative: 0 };

  /** @deprecated Use {@link Stats}. */
  get stats() {
    return this.Stats;
  }
  /** @deprecated Use {@link Stats}. */
  set stats(value) {
    this.Stats = value;
  }

  SelectedRow: FeedbackRow | null = null;

  /** @deprecated Use {@link SelectedRow}. */
  get selectedRow(): FeedbackRow | null {
    return this.SelectedRow;
  }
  /** @deprecated Use {@link SelectedRow}. */
  set selectedRow(value: FeedbackRow | null) {
    this.SelectedRow = value;
  }

  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  private cdr = inject(ChangeDetectorRef);
  private appManager = inject(ApplicationManager);

  async GetResourceDisplayName(): Promise<string> {
    return 'Agent Feedback';
  }

  async GetResourceIconClass(): Promise<string> {
    return 'fa-solid fa-comment-dots';
  }

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.restorePreferences();
    this.applyQueryParams(this.GetQueryParams());
    this.registerAgentClientTools();
    this.IsInitializing = false;
    this.cdr.detectChanges();
    await this.applyFilters();
    this.publishAgentContext();
    this.NotifyLoadComplete();
  }

  private publishAgentContext(): void {
    if (!this.navigationService?.SetAgentContext) {
      return;
    }
    this.navigationService.SetAgentContext(this, {
      ApplicationName: 'AI',
      Surface: 'Agent Feedback',
      RatingBand: this.RatingBand,
      DateRange: this.DateRange,
      SearchTerm: this.SearchTerm,
      CurrentPage: this.CurrentPage,
      PageSize: this.PageSize,
      TotalRowCount: this.TotalRowCount,
      Stats: this.Stats,
      SelectedRatingID: this.SelectedRow?.RatingID ?? null,
      Error: this.Error,
    });
  }

  private registerAgentClientTools(): void {
    if (!this.navigationService?.SetAgentClientTools) {
      return;
    }
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'filter_agent_feedback',
        Description: 'Filter AI message feedback by rating band, date range, or search text.',
        ParameterSchema: {
          type: 'object',
          properties: {
            ratingBand: { type: 'string', enum: ['all', 'high', 'mid', 'low'] },
            dateRange: { type: 'string', enum: ['all', '1d', '7d', '30d', '90d'] },
            searchText: { type: 'string' },
          },
        },
        Handler: async (args: Record<string, unknown>) => {
          const band = args['ratingBand'];
          if (band === 'all' || band === 'high' || band === 'mid' || band === 'low') {
            this.RatingBand = band;
          }
          const range = args['dateRange'];
          if (range === 'all' || range === '1d' || range === '7d' || range === '30d' || range === '90d') {
            this.DateRange = range;
          }
          if (typeof args['searchText'] === 'string') {
            this.SearchTerm = args['searchText'];
          }
          this.CurrentPage = 1;
          this.persistPreferencesAndUrl();
          await this.applyFilters();
          return {
            Success: !this.Error,
            Data: { TotalRowCount: this.TotalRowCount, Stats: this.Stats },
          };
        },
      },
      {
        Name: 'open_feedback_conversation',
        Description: 'Open the source conversation for the currently selected feedback row.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (!this.SelectedRow?.ConversationID) {
            return { Success: false, Message: 'No feedback row with a linked conversation is selected.' };
          }
          await this.OpenConversation();
          return { Success: true, Data: { ConversationID: this.SelectedRow.ConversationID } };
        },
      },
    ]);
  }

  override ngOnDestroy(): void {
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    FlushPendingUserJsonSetting(ConversationFeedbackResource.PREFS_KEY);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    void this.applyFilters();
  }

  private restorePreferences(): void {
    const prefs = ReadUserJsonSetting<{ RatingBand?: RatingBand; DateRange?: DateRange; PageSize?: number }>(
      ConversationFeedbackResource.PREFS_KEY,
      {}
    );
    if (prefs.RatingBand === 'all' || prefs.RatingBand === 'high' || prefs.RatingBand === 'mid' || prefs.RatingBand === 'low') {
      this.RatingBand = prefs.RatingBand;
    }
    if (prefs.DateRange === 'all' || prefs.DateRange === '1d' || prefs.DateRange === '7d' || prefs.DateRange === '30d' || prefs.DateRange === '90d') {
      this.DateRange = prefs.DateRange;
    }
    if (typeof prefs.PageSize === 'number' && this.PageSizeOptions.includes(prefs.PageSize)) {
      this.PageSize = prefs.PageSize;
    }
  }

  private applyQueryParams(params: Record<string, string>): void {
    const band = params['band'] as RatingBand | undefined;
    if (band === 'all' || band === 'high' || band === 'mid' || band === 'low') {
      this.RatingBand = band;
    }
    const range = params['range'] as DateRange | undefined;
    if (range === 'all' || range === '1d' || range === '7d' || range === '30d' || range === '90d') {
      this.DateRange = range;
    }
    if (typeof params['q'] === 'string') {
      this.SearchTerm = params['q'];
    }
    const pageNum = Number(params['page']);
    if (Number.isInteger(pageNum) && pageNum >= 1) {
      this.CurrentPage = pageNum;
    }
  }

  private persistPreferencesAndUrl(): void {
    WriteUserJsonSettingDebounced(ConversationFeedbackResource.PREFS_KEY, {
      RatingBand: this.RatingBand,
      DateRange: this.DateRange,
      PageSize: this.PageSize,
    });
    this.UpdateQueryParams({
      band: this.RatingBand !== 'all' ? this.RatingBand : null,
      range: this.DateRange !== '7d' ? this.DateRange : null,
      q: this.SearchTerm.trim() ? this.SearchTerm : null,
      page: this.CurrentPage > 1 ? String(this.CurrentPage) : null,
    });
  }

  /** Manual refresh from the page header — same path as a filter change. */
  async LoadFeedback(): Promise<void> {
    await this.applyFilters();
  }

  /** @deprecated Use {@link LoadFeedback}. */
  async loadFeedback(): Promise<void> {
    return this.LoadFeedback();
  }

  SetBand(band: RatingBand): void {
    if (this.RatingBand === band) return;
    this.RatingBand = band;
    this.CurrentPage = 1;
    this.persistPreferencesAndUrl();
    void this.applyFilters();
  }

  /** @deprecated Use {@link SetBand}. */
  setBand(band: RatingBand): void {
    return this.SetBand(band);
  }

  SetDateRange(range: DateRange): void {
    if (this.DateRange === range) return;
    this.DateRange = range;
    this.CurrentPage = 1;
    this.persistPreferencesAndUrl();
    void this.applyFilters();
  }

  /** @deprecated Use {@link SetDateRange}. */
  setDateRange(range: DateRange): void {
    return this.SetDateRange(range);
  }

  /**
   * Search input fires on every keystroke; debounce so we don't slam the
   * server while the user is typing. 250ms is enough to feel responsive
   * without firing on intermediate states.
   */
  OnSearchChange(): void {
    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = setTimeout(() => {
      this.CurrentPage = 1;
      this.persistPreferencesAndUrl();
      void this.applyFilters();
    }, 250);
  }

  /** @deprecated Use {@link OnSearchChange}. */
  onSearchChange(): void {
    return this.OnSearchChange();
  }

  OnPageChange(event: { PageNumber: number; PageSize: number; StartRow: number }): void {
    if (event.PageNumber === this.CurrentPage) return;
    this.CurrentPage = event.PageNumber;
    this.persistPreferencesAndUrl();
    void this.loadRows();
  }

  /** @deprecated Use {@link OnPageChange}. */
  onPageChange(event: { PageNumber: number; PageSize: number; StartRow: number }): void {
    return this.OnPageChange(event);
  }

  OnPageSizeChange(size: number): void {
    const next = Number(size);
    if (!next || next === this.PageSize) return;
    this.PageSize = next;
    this.CurrentPage = 1;
    this.persistPreferencesAndUrl();
    void this.loadRows();
  }

  /** @deprecated Use {@link OnPageSizeChange}. */
  onPageSizeChange(size: number): void {
    return this.OnPageSizeChange(size);
  }

  OpenDrawer(row: FeedbackRow): void {
    this.SelectedRow = row;
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OpenDrawer}. */
  openDrawer(row: FeedbackRow): void {
    return this.OpenDrawer(row);
  }

  CloseDrawer(): void {
    this.SelectedRow = null;
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link CloseDrawer}. */
  closeDrawer(): void {
    return this.CloseDrawer();
  }

  async OpenConversation(): Promise<void> {
    if (!this.SelectedRow?.ConversationID) return;
    const conversationID = this.SelectedRow.ConversationID;

    // The Chat app owns the Conversations nav item; the active app (Agent
    // Feedback) does not, so we must target Chat explicitly. Fall back to
    // scanning all apps for a nav item whose DriverClass is the chat resource.
    let appId: string | undefined = this.appManager.GetAppByName('Chat')?.ID;
    let navItemLabel = 'Conversations';

    if (!appId) {
      for (const app of this.appManager.GetAllApps()) {
        const navItems = (await app.GetNavItems()) as NavItemWithDriver[];
        const match = navItems.find(n => n.DriverClass === 'ChatConversationsResource');
        if (match) {
          appId = app.ID;
          navItemLabel = match.Label;
          break;
        }
      }
    }

    if (!appId) {
      this.Error = 'Could not find a Chat application to open this conversation in.';
      this.publishAgentContext();
      this.cdr.detectChanges();
      return;
    }

    this.CloseDrawer();
    await this.navigationService.OpenNavItemByName(navItemLabel, { conversationId: conversationID }, appId);
  }

  /** @deprecated Use {@link OpenConversation}. */
  async openConversation(): Promise<void> {
    return this.OpenConversation();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.SelectedRow) this.CloseDrawer();
  }

  BandClassFor(rating: number): string {
    if (rating >= 8) return 'rating-high';
    if (rating >= 4) return 'rating-mid';
    return 'rating-low';
  }

  /** @deprecated Use {@link BandClassFor}. */
  bandClassFor(rating: number): string {
    return this.BandClassFor(rating);
  }

  TrackByRatingID = (_: number, row: FeedbackRow): string => row.RatingID;

  /** @deprecated Use {@link TrackByRatingID}. */
  get trackByRatingID() {
    return this.TrackByRatingID;
  }
  /** @deprecated Use {@link TrackByRatingID}. */
  set trackByRatingID(value) {
    this.TrackByRatingID = value;
  }

  /** 1-based index of the first row on the current page (0 when empty). */
  get RangeStart(): number {
    if (this.TotalRowCount === 0) return 0;
    return (this.CurrentPage - 1) * this.PageSize + 1;
  }

  /** @deprecated Use {@link RangeStart}. */
  get rangeStart(): number {
    return this.RangeStart;
  }

  /** 1-based index of the last row on the current page (clamped to total). */
  get RangeEnd(): number {
    return Math.min(this.CurrentPage * this.PageSize, this.TotalRowCount);
  }

  /** @deprecated Use {@link RangeEnd}. */
  get rangeEnd(): number {
    return this.RangeEnd;
  }

  /**
   * True when the filtered set fits on a single page — in this case
   * mj-pagination hides itself, so the footer renders a fallback summary
   * line. When false we let mj-pagination own the bar (it has its own
   * `1-N of M` summary on the left + nav controls on the right).
   */
  get IsSinglePage(): boolean {
    if (this.TotalRowCount <= 0) return false;
    return Math.ceil(this.TotalRowCount / this.PageSize) <= 1;
  }

  /** @deprecated Use {@link IsSinglePage}. */
  get isSinglePage(): boolean {
    return this.IsSinglePage;
  }

  /**
   * Run both the rows-query (paged) and the stats-query (aggregate) against
   * the current filter state. Called when filters change or on initial load.
   */
  private async applyFilters(): Promise<void> {
    await Promise.all([this.loadRows(), this.loadStats()]);
    this.publishAgentContext();
  }

  /**
   * Fetch the current page of rows from the server. The mj-pagination
   * footer reads `totalRowCount` to derive the page count.
   */
  private async loadRows(): Promise<void> {
    this.Loading = true;
    this.Error = null;
    this.cdr.detectChanges();

    try {
      const rq = new RunQuery();
      const result = await rq.RunQuery({
        QueryName: 'ListConversationDetailFeedback',
        CategoryPath: '/MJ/Conversations',
        Parameters: this.buildQueryParameters(),
        StartRow: (this.CurrentPage - 1) * this.PageSize,
        MaxRows: this.PageSize
      });

      if (!result.Success) {
        this.Error = result.ErrorMessage || 'Failed to load feedback';
        this.Rows = [];
        this.TotalRowCount = 0;
        return;
      }

      this.Rows = (result.Results ?? []).map((r) => this.mapRow(r as RawFeedbackRow));
      this.TotalRowCount = result.TotalRowCount ?? this.Rows.length;
    } catch (e: unknown) {
      this.Error = e instanceof Error ? e.message : 'Failed to load feedback';
      this.Rows = [];
      this.TotalRowCount = 0;
    } finally {
      this.Loading = false;
      this.publishAgentContext();
      this.cdr.detectChanges();
    }
  }

  /**
   * Aggregate counts over the same filter universe as `loadRows()`. Runs in
   * parallel with the rows query so the stat cards and the table stay in
   * sync after every filter change.
   */
  private async loadStats(): Promise<void> {
    this.StatsLoading = true;
    this.cdr.detectChanges();

    try {
      const rq = new RunQuery();
      const result = await rq.RunQuery({
        QueryName: 'ListConversationDetailFeedbackStats',
        CategoryPath: '/MJ/Conversations',
        Parameters: this.buildQueryParameters()
      });

      const row: RawFeedbackStatsRow = (result.Results?.[0] as RawFeedbackStatsRow | undefined) ?? {};
      const total = Number(row.Total ?? 0);
      const avg = Number(row.AvgRating ?? 0);
      const pos = Number(row.PositiveCount ?? 0);
      const neg = Number(row.NegativeCount ?? 0);

      this.Stats = {
        total,
        avgRating: total ? Math.round(avg * 10) / 10 : 0,
        percentPositive: total ? Math.round((pos / total) * 100) : 0,
        percentNegative: total ? Math.round((neg / total) * 100) : 0
      };
    } catch (e) {
      // Stats are non-critical — the table is the primary surface. Log and
      // leave the previous stats values in place.
      console.warn('[Feedback] stats query failed', e);
    } finally {
      this.StatsLoading = false;
      this.publishAgentContext();
      this.cdr.detectChanges();
    }
  }

  /**
   * Build the Nunjucks-bound parameter set passed to both queries. Server-side
   * filtering: emit only the keys that actually have a value so the SQL's
   * `{% if X %}` blocks stay inert when filters are at their default.
   */
  private buildQueryParameters(): Record<string, unknown> {
    const params: {
      MinRating?: number;
      MaxRating?: number;
      StartDate?: string;
      SearchText?: string;
    } = {};

    if (this.RatingBand === 'high') {
      params.MinRating = 8;
    } else if (this.RatingBand === 'mid') {
      params.MinRating = 4;
      params.MaxRating = 7;
    } else if (this.RatingBand === 'low') {
      params.MaxRating = 3;
    }

    const cutoffIso = this.dateRangeCutoffIso();
    if (cutoffIso) {
      params.StartDate = cutoffIso;
    }

    const term = this.SearchTerm.trim();
    if (term) {
      params.SearchText = term;
    }

    return params;
  }

  private dateRangeCutoffIso(): string | null {
    if (this.DateRange === 'all') return null;
    const days = this.DateRange === '1d' ? 1
      : this.DateRange === '7d' ? 7
      : this.DateRange === '30d' ? 30
      : 90;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return cutoff.toISOString();
  }

  private mapRow(r: RawFeedbackRow): FeedbackRow {
    const message: string | null = r.MessageText ?? null;
    const snippet = message
      ? (message.length > 160 ? message.slice(0, 160) + '…' : message)
      : null;
    return {
      RatingID: r.RatingID ?? '',
      Rating: r.Rating ?? 0,
      Comments: r.Comments ?? null,
      CreatedAt: r.RatedAt ?? '',
      RaterName: r.RaterName ?? null,
      RaterEmail: r.RaterEmail ?? null,
      ConversationDetailID: r.ConversationDetailID ?? '',
      ConversationID: r.ConversationID ?? null,
      ConversationName: r.ConversationName ?? null,
      MessageText: message,
      MessageSnippet: snippet,
      MessageRole: r.MessageRole ?? null,
      AgentID: r.AgentID ?? null,
      AgentName: r.AgentName ?? null
    };
  }
}
