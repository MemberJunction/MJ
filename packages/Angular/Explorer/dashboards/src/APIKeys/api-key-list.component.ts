import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges, inject } from '@angular/core';
import { RunView } from '@memberjunction/core';
import { MJAPIKeyEntity, MJAPIKeyScopeEntity, MJAPIScopeEntity } from '@memberjunction/core-entities';
import { APIKeysEngineBase, parseAPIScopeUIConfig } from '@memberjunction/api-keys-base';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

/** Filter options for the list */
export type APIKeyFilter = 'all' | 'active' | 'revoked' | 'expiring' | 'expired' | 'never-used';

/** Category scope display */
interface CategoryScopeCount {
    category: string;
    count: number;
    color: string;
    icon: string;
}

/** Scope info for display */
interface KeyScopeInfo {
    count: number;
    preview: string[];
    categories: CategoryScopeCount[];
}
/**
 * List view component for displaying and filtering API keys
 */
@Component({
  standalone: false,
    selector: 'mj-api-key-list',
    templateUrl: './api-key-list.component.html',
    styleUrls: ['./api-key-list.component.css']
})
export class APIKeyListComponent extends BaseAngularComponent implements OnInit, OnChanges {
    @Input() Filter: APIKeyFilter = 'all';
    @Output() KeySelected = new EventEmitter<MJAPIKeyEntity>();
    @Output() CreateRequested = new EventEmitter<void>();

    // Expose Math for template
    public Math = Math;

    // Data
    public AllKeys: MJAPIKeyEntity[] = [];
    public FilteredKeys: MJAPIKeyEntity[] = [];
    public IsLoading = true;

    // Search
    public SearchText = '';

    // Sorting
    public SortField: 'Label' | 'Status' | 'User' | 'LastUsedAt' | 'ExpiresAt' | '__mj_CreatedAt' = '__mj_CreatedAt';
    public SortDirection: 'asc' | 'desc' = 'desc';

    // Pagination
    public PageSize = 20;
    public CurrentPage = 1;

    // Statistics
    public Stats = {
        total: 0,
        active: 0,
        revoked: 0,
        expiring: 0,
        expired: 0,
        neverUsed: 0
    };

    // Scope counts per key
    public KeyScopeMap = new Map<string, KeyScopeInfo>();
    private allScopes: MJAPIScopeEntity[] = [];

    // Default UI config for categories without explicit configuration
    private readonly defaultUIConfig = {
        icon: 'fa-solid fa-ellipsis',
        color: 'var(--mj-text-muted)'
    };

    // Dynamic category UI config built from root scopes
    private categoryUIConfigs = new Map<string, { icon: string; color: string }>();
    private readonly cdr = inject(ChangeDetectorRef);

    async ngOnInit(): Promise<void> {
        await this.LoadKeys();
    }

    async ngOnChanges(changes: SimpleChanges): Promise<void> {
        if (changes['Filter'] && !changes['Filter'].firstChange) {
            this.ApplyFilters();
        }
    }

    /**
     * Load all API keys
     */
    public async LoadKeys(): Promise<void> {
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const base = APIKeysEngineBase.Instance;

            // Load keys and key-scope assignments (scopes from cache)
            const [keysResult, keyScopesResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: API Keys',
                    OrderBy: '__mj_CreatedAt DESC',
                    ResultType: 'entity_object'
                },
                {
                    EntityName: 'MJ: API Key Scopes',
                    ResultType: 'entity_object'
                }
            ]);

            if (keysResult.Success) {
                this.AllKeys = keysResult.Results as MJAPIKeyEntity[];
                this.allScopes = base.Scopes;

                // Build category UI config from root scopes
                this.categoryUIConfigs.clear();
                for (const scope of this.allScopes) {
                    if (!scope.ParentID) {
                        const uiConfig = parseAPIScopeUIConfig(scope);
                        this.categoryUIConfigs.set(scope.Category, {
                            icon: uiConfig.icon || this.defaultUIConfig.icon,
                            color: uiConfig.color || this.defaultUIConfig.color
                        });
                    }
                }

                // Build scope lookup map
                const scopeMap = new Map<string, MJAPIScopeEntity>();
                for (const scope of this.allScopes) {
                    scopeMap.set(scope.ID, scope);
                }

                // Build key scope counts with category breakdown
                this.KeyScopeMap.clear();
                if (keyScopesResult.Success) {
                    const keyScopes = keyScopesResult.Results as MJAPIKeyScopeEntity[];
                    const keyToScopes = new Map<string, { names: string[]; categories: Map<string, number> }>();

                    for (const ks of keyScopes) {
                        if (!keyToScopes.has(ks.APIKeyID)) {
                            keyToScopes.set(ks.APIKeyID, { names: [], categories: new Map() });
                        }
                        const scope = scopeMap.get(ks.ScopeID);
                        if (scope) {
                            const keyData = keyToScopes.get(ks.APIKeyID)!;
                            keyData.names.push(scope.FullPath || scope.Name);
                            const category = scope.Category || 'Other';
                            keyData.categories.set(category, (keyData.categories.get(category) || 0) + 1);
                        }
                    }

                    for (const [keyId, data] of keyToScopes.entries()) {
                        const categories: CategoryScopeCount[] = Array.from(data.categories.entries())
                            .map(([category, count]) => {
                                const config = this.categoryUIConfigs.get(category) || this.defaultUIConfig;
                                return {
                                    category,
                                    count,
                                    color: config.color,
                                    icon: config.icon
                                };
                            })
                            .sort((a, b) => b.count - a.count);

                        this.KeyScopeMap.set(keyId, {
                            count: data.names.length,
                            preview: data.names.slice(0, 3),
                            categories
                        });
                    }
                }

                this.calculateStats();
                this.ApplyFilters();
            }
        } catch (error) {
            console.error('Error loading API keys:', error);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link LoadKeys}. */
    public async loadKeys(): Promise<void> {
      return this.LoadKeys();
    }

    /**
     * Get scope info for a key
     */
    public GetScopeInfo(key: MJAPIKeyEntity): KeyScopeInfo {
        return this.KeyScopeMap.get(key.ID) || { count: 0, preview: [], categories: [] };
    }

    /** @deprecated Use {@link GetScopeInfo}. */
    public getScopeInfo(key: MJAPIKeyEntity): KeyScopeInfo {
      return this.GetScopeInfo(key);
    }

    /**
     * Calculate statistics
     */
    private calculateStats(): void {
        const now = new Date();
        const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        this.Stats = {
            total: this.AllKeys.length,
            active: this.AllKeys.filter(k => k.Status === 'Active').length,
            revoked: this.AllKeys.filter(k => k.Status === 'Revoked').length,
            expiring: this.AllKeys.filter(k =>
                k.Status === 'Active' &&
                k.ExpiresAt &&
                new Date(k.ExpiresAt) > now &&
                new Date(k.ExpiresAt) < thirtyDaysFromNow
            ).length,
            expired: this.AllKeys.filter(k =>
                k.ExpiresAt && new Date(k.ExpiresAt) < now
            ).length,
            neverUsed: this.AllKeys.filter(k =>
                k.Status === 'Active' && !k.LastUsedAt
            ).length
        };
    }

    /**
     * Apply filters and sorting
     */
    public ApplyFilters(): void {
        const now = new Date();
        const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        let filtered = [...this.AllKeys];

        // Apply status filter
        switch (this.Filter) {
            case 'active':
                filtered = filtered.filter(k => k.Status === 'Active');
                break;
            case 'revoked':
                filtered = filtered.filter(k => k.Status === 'Revoked');
                break;
            case 'expiring':
                filtered = filtered.filter(k =>
                    k.Status === 'Active' &&
                    k.ExpiresAt &&
                    new Date(k.ExpiresAt) > now &&
                    new Date(k.ExpiresAt) < thirtyDaysFromNow
                );
                break;
            case 'expired':
                filtered = filtered.filter(k =>
                    k.ExpiresAt && new Date(k.ExpiresAt) < now
                );
                break;
            case 'never-used':
                filtered = filtered.filter(k =>
                    k.Status === 'Active' && !k.LastUsedAt
                );
                break;
        }

        // Apply search filter
        if (this.SearchText.trim()) {
            const search = this.SearchText.toLowerCase();
            filtered = filtered.filter(k =>
                k.Label.toLowerCase().includes(search) ||
                (k.Description && k.Description.toLowerCase().includes(search)) ||
                (k.User ?? '').toLowerCase().includes(search) ||
                k.Hash.toLowerCase().includes(search)
            );
        }

        // Apply sorting
        filtered.sort((a, b) => {
            let aVal: string | number | Date | null = null;
            let bVal: string | number | Date | null = null;

            switch (this.SortField) {
                case 'Label':
                    aVal = a.Label.toLowerCase();
                    bVal = b.Label.toLowerCase();
                    break;
                case 'Status':
                    aVal = a.Status;
                    bVal = b.Status;
                    break;
                case 'User':
                    aVal = (a.User ?? '').toLowerCase();
                    bVal = (b.User ?? '').toLowerCase();
                    break;
                case 'LastUsedAt':
                    aVal = a.LastUsedAt ? new Date(a.LastUsedAt).getTime() : 0;
                    bVal = b.LastUsedAt ? new Date(b.LastUsedAt).getTime() : 0;
                    break;
                case 'ExpiresAt':
                    aVal = a.ExpiresAt ? new Date(a.ExpiresAt).getTime() : Number.MAX_SAFE_INTEGER;
                    bVal = b.ExpiresAt ? new Date(b.ExpiresAt).getTime() : Number.MAX_SAFE_INTEGER;
                    break;
                case '__mj_CreatedAt':
                    aVal = new Date(a.__mj_CreatedAt).getTime();
                    bVal = new Date(b.__mj_CreatedAt).getTime();
                    break;
            }

            if (aVal < bVal) return this.SortDirection === 'asc' ? -1 : 1;
            if (aVal > bVal) return this.SortDirection === 'asc' ? 1 : -1;
            return 0;
        });

        this.FilteredKeys = filtered;
        this.CurrentPage = 1;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ApplyFilters}. */
    public applyFilters(): void {
      return this.ApplyFilters();
    }

    /**
     * Handle search input
     */
    public OnSearch(): void {
        this.ApplyFilters();
    }

    /** @deprecated Use {@link OnSearch}. */
    public onSearch(): void {
      return this.OnSearch();
    }

    /**
     * Clear search
     */
    public ClearSearch(): void {
        this.SearchText = '';
        this.ApplyFilters();
    }

    /** @deprecated Use {@link ClearSearch}. */
    public clearSearch(): void {
      return this.ClearSearch();
    }

    /** Dynamic title for the empty state — reflects search vs filter vs truly-empty. */
    public get EmptyStateTitle(): string {
        if (this.SearchText) {
            return `No keys matching "${this.SearchText}"`;
        }
        if (this.Filter !== 'all') {
            return `No ${this.Filter} keys found`;
        }
        return 'No API keys created yet';
    }

    /**
     * Set filter
     */
    public SetFilter(filter: APIKeyFilter): void {
        this.Filter = filter;
        this.ApplyFilters();
    }

    /** @deprecated Use {@link SetFilter}. */
    public setFilter(filter: APIKeyFilter): void {
      return this.SetFilter(filter);
    }

    /**
     * Toggle sort
     */
    public ToggleSort(field: typeof this.SortField): void {
        if (this.SortField === field) {
            this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
        } else {
            this.SortField = field;
            this.SortDirection = field === 'Label' ? 'asc' : 'desc';
        }
        this.ApplyFilters();
    }

    /** @deprecated Use {@link ToggleSort}. */
    public toggleSort(field: typeof this.SortField): void {
      return this.ToggleSort(field);
    }

    /**
     * Get sort icon class
     */
    public GetSortIcon(field: typeof this.SortField): string {
        if (this.SortField !== field) return 'fa-solid fa-sort';
        return this.SortDirection === 'asc' ? 'fa-solid fa-sort-up' : 'fa-solid fa-sort-down';
    }

    /** @deprecated Use {@link GetSortIcon}. */
    public getSortIcon(field: typeof this.SortField): string {
      return this.GetSortIcon(field);
    }

    /**
     * Get paginated keys
     */
    public GetPaginatedKeys(): MJAPIKeyEntity[] {
        const start = (this.CurrentPage - 1) * this.PageSize;
        return this.FilteredKeys.slice(start, start + this.PageSize);
    }

    /** @deprecated Use {@link GetPaginatedKeys}. */
    public getPaginatedKeys(): MJAPIKeyEntity[] {
      return this.GetPaginatedKeys();
    }

    /**
     * Get total pages
     */
    public GetTotalPages(): number {
        return Math.ceil(this.FilteredKeys.length / this.PageSize);
    }

    /** @deprecated Use {@link GetTotalPages}. */
    public getTotalPages(): number {
      return this.GetTotalPages();
    }

    /**
     * Go to page
     */
    public GoToPage(page: number): void {
        if (page >= 1 && page <= this.GetTotalPages()) {
            this.CurrentPage = page;
        }
    }

    /** @deprecated Use {@link GoToPage}. */
    public goToPage(page: number): void {
      return this.GoToPage(page);
    }

    /**
     * Get page numbers to display
     */
    public GetPageNumbers(): number[] {
        const total = this.GetTotalPages();
        const current = this.CurrentPage;
        const pages: number[] = [];

        if (total <= 7) {
            for (let i = 1; i <= total; i++) pages.push(i);
        } else {
            pages.push(1);
            if (current > 3) pages.push(-1); // ellipsis

            const start = Math.max(2, current - 1);
            const end = Math.min(total - 1, current + 1);

            for (let i = start; i <= end; i++) pages.push(i);

            if (current < total - 2) pages.push(-1); // ellipsis
            pages.push(total);
        }

        return pages;
    }

    /** @deprecated Use {@link GetPageNumbers}. */
    public getPageNumbers(): number[] {
      return this.GetPageNumbers();
    }

    /**
     * Select a key
     */
    public SelectKey(key: MJAPIKeyEntity): void {
        this.KeySelected.emit(key);
    }

    /** @deprecated Use {@link SelectKey}. */
    public selectKey(key: MJAPIKeyEntity): void {
      return this.SelectKey(key);
    }

    /**
     * Request key creation
     */
    public RequestCreate(): void {
        this.CreateRequested.emit();
    }

    /** @deprecated Use {@link RequestCreate}. */
    public requestCreate(): void {
      return this.RequestCreate();
    }

    /**
     * Format date for display
     */
    public formatDate(date: Date | null): string {
        if (!date) return 'Never';

        const now = new Date();
        const d = new Date(date);
        const diff = now.getTime() - d.getTime();
        const days = Math.floor(diff / 86400000);

        if (days === 0) {
            const hours = Math.floor(diff / 3600000);
            if (hours === 0) {
                const minutes = Math.floor(diff / 60000);
                return minutes < 1 ? 'Just now' : `${minutes}m ago`;
            }
            return `${hours}h ago`;
        }
        if (days === 1) return 'Yesterday';
        if (days < 7) return `${days} days ago`;

        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }

    /**
     * Format expiration for display
     */
    public FormatExpiration(date: Date | null): string {
        if (!date) return 'Never';

        const now = new Date();
        const d = new Date(date);
        const diff = d.getTime() - now.getTime();

        if (diff < 0) return 'Expired';

        const days = Math.floor(diff / 86400000);
        if (days === 0) return 'Today';
        if (days === 1) return 'Tomorrow';
        if (days < 30) return `${days} days`;

        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }

    /** @deprecated Use {@link FormatExpiration}. */
    public formatExpiration(date: Date | null): string {
      return this.FormatExpiration(date);
    }

    /**
     * Get expiration status class
     */
    public GetExpirationClass(key: MJAPIKeyEntity): string {
        if (!key.ExpiresAt) return 'never';

        const now = new Date();
        const expiresAt = new Date(key.ExpiresAt);
        const diff = expiresAt.getTime() - now.getTime();
        const days = Math.floor(diff / 86400000);

        if (diff < 0) return 'expired';
        if (days < 7) return 'critical';
        if (days < 30) return 'warning';
        return 'ok';
    }

    /** @deprecated Use {@link GetExpirationClass}. */
    public getExpirationClass(key: MJAPIKeyEntity): string {
      return this.GetExpirationClass(key);
    }

    /**
     * Get filter count
     */
    public GetFilterCount(filter: APIKeyFilter): number {
        switch (filter) {
            case 'all': return this.Stats.total;
            case 'active': return this.Stats.active;
            case 'revoked': return this.Stats.revoked;
            case 'expiring': return this.Stats.expiring;
            case 'expired': return this.Stats.expired;
            case 'never-used': return this.Stats.neverUsed;
        }
    }

    /** @deprecated Use {@link GetFilterCount}. */
    public getFilterCount(filter: APIKeyFilter): number {
      return this.GetFilterCount(filter);
    }
}
