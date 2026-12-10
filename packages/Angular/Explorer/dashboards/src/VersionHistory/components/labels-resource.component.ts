import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Subject } from 'rxjs';
import { RegisterClass , UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { RunView, Metadata } from '@memberjunction/core';
import { CompareDateCells } from '../../shared/date-cell';
import { ResourceData, MJVersionLabelEntityType, MJVersionLabelItemEntityType, UserInfoEngine } from '@memberjunction/core-entities';
import { EntityLinkClickEvent } from '@memberjunction/ng-versions';
import { FilterFieldConfig, ViewToggleOption } from '@memberjunction/ng-ui-components';
interface ScopeStat {
    Scope: string;
    Count: number;
    Icon: string;
    Color: string;
}

interface StatusStat {
    Status: string;
    Count: number;
    Color: string;
}

interface VersionLabelPreferences {
    ViewMode: 'card' | 'list';
    ActiveScopeFilter: string;
    ActiveStatusFilter: string;
    DefaultDetailTab: string;
    SortField: string;
    SortDirection: 'asc' | 'desc';
}

type SortField = 'Name' | 'Scope' | 'Status' | 'Items' | 'Date';

@RegisterClass(BaseResourceComponent, 'VersionHistoryLabelsResource')
@Component({
  standalone: false,
    selector: 'mj-version-history-labels-resource',
    templateUrl: './labels-resource.component.html',
    styleUrls: ['./labels-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class VersionHistoryLabelsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly PREFS_KEY = 'VersionHistory.Labels.UserPreferences';

    public IsLoading = true;

    // View mode
    public ViewMode: 'card' | 'list' = 'card';

    // Detail panel
    public SelectedLabel: MJVersionLabelEntityType | null = null;
    public ShowDetailPanel = false;

    // Stats
    public TotalLabels = 0;
    public ActiveLabels = 0;
    public ArchivedLabels = 0;
    public RestoredLabels = 0;

    // Grouped data
    public ScopeStats: ScopeStat[] = [];
    public StatusStats: StatusStat[] = [];
    public Labels: MJVersionLabelEntityType[] = [];
    public FilteredLabels: MJVersionLabelEntityType[] = [];
    public ItemCountMap = new Map<string, number>();

    // Filters
    public ScopeFilter = '';
    public StatusFilter = '';
    public SearchText = '';

    // Sorting
    public SortField: SortField = 'Date';
    public SortDirection: 'asc' | 'desc' = 'desc';

    // User preferences
    private preferencesLoaded = false;

    // Create Label Wizard
    public ShowCreateWizard = false;

    private metadata = this.ProviderToUse;
    protected override destroy$ = new Subject<void>();

    public readonly ViewOptions: ViewToggleOption[] = [
        { key: 'card', icon: 'fa-solid fa-grip', title: 'Card view' },
        { key: 'list', icon: 'fa-solid fa-list', title: 'List view' }
    ];

    /** @deprecated Use {@link ViewOptions}. */
    public get viewOptions(): ViewToggleOption[] {
      return this.ViewOptions;
    }

    public get FilterFields(): FilterFieldConfig[] {
        const scopeOptions = [
            { text: 'All Scopes', value: '' },
            ...this.ScopeStats.map(s => ({ text: `${s.Scope} (${s.Count})`, value: s.Scope }))
        ];
        const statusOptions = [
            { text: 'All Statuses', value: '' },
            ...this.StatusStats.map(s => ({ text: `${s.Status} (${s.Count})`, value: s.Status }))
        ];
        return [
            {
                key: 'scopeFilter',
                type: 'dropdown',
                label: 'Scope',
                icon: 'fa-solid fa-layer-group',
                placeholder: 'All Scopes',
                options: scopeOptions
            },
            {
                key: 'statusFilter',
                type: 'dropdown',
                label: 'Status',
                icon: 'fa-solid fa-circle-info',
                placeholder: 'All Statuses',
                options: statusOptions
            }
        ];
    }
    public get FilterValues(): Record<string, unknown> {
        return { scopeFilter: this.ScopeFilter, statusFilter: this.StatusFilter };
    }
    public get ActiveFilterCount(): number {
        let n = 0;
        if (this.ScopeFilter) n++;
        if (this.StatusFilter) n++;
        return n;
    }
    public OnFilterValuesChange(v: Record<string, unknown>): void {
        const next = (v ?? {}) as { scopeFilter?: string; statusFilter?: string };
        if ((next.scopeFilter ?? '') !== this.ScopeFilter) {
            this.OnScopeFilterChange(next.scopeFilter ?? '');
        }
        if ((next.statusFilter ?? '') !== this.StatusFilter) {
            this.OnStatusFilterChange(next.statusFilter ?? '');
        }
    }

    /** @deprecated Use {@link OnFilterValuesChange}. */
    public onFilterValuesChange(v: Record<string, unknown>): void {
      return this.OnFilterValuesChange(v);
    }
    public ResetFilters(): void {
        if (this.ScopeFilter) this.OnScopeFilterChange('');
        if (this.StatusFilter) this.OnStatusFilterChange('');
        this.syncQueryParams();
    }

    /** @deprecated Use {@link ResetFilters}. */
    public resetFilters(): void {
      return this.ResetFilters();
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    ngOnInit(): void {
        super.ngOnInit();
        this.loadUserPreferences();
        this.applyQueryParams(this.GetQueryParams());
        this.registerAgentClientTools();
        this.publishAgentContext();
        this.LoadData();
    }

    private publishAgentContext(): void {
        if (!this.navigationService?.SetAgentContext) {
            return;
        }
        this.navigationService.SetAgentContext(this, {
            ApplicationName: 'Version History',
            Surface: 'Labels',
            ViewMode: this.ViewMode,
            ScopeFilter: this.ScopeFilter,
            StatusFilter: this.StatusFilter,
            SearchText: this.SearchText,
            TotalLabels: this.TotalLabels,
            ActiveLabels: this.ActiveLabels,
            SelectedLabelID: this.SelectedLabel?.ID ?? null,
            SelectedLabelName: this.SelectedLabel?.Name ?? null,
        });
    }

    private registerAgentClientTools(): void {
        if (!this.navigationService?.SetAgentClientTools) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'filter_version_labels',
                Description: 'Filter Version History labels by scope, status, or search text.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        scope: { type: 'string', enum: ['', 'System', 'Entity', 'Record'] },
                        status: { type: 'string', enum: ['', 'Active', 'Archived', 'Restored'] },
                        search: { type: 'string' },
                    },
                },
                Handler: async (args: Record<string, unknown>) => {
                    if (typeof args['scope'] === 'string') this.ScopeFilter = args['scope'];
                    if (typeof args['status'] === 'string') this.StatusFilter = args['status'];
                    if (typeof args['search'] === 'string') this.SearchText = args['search'];
                    this.applyFilters();
                    this.syncQueryParams();
                    this.publishAgentContext();
                    this.cdr.markForCheck();
                    return { Success: true, Data: { VisibleCount: this.FilteredLabels.length } };
                },
            },
            {
                Name: 'reload_version_labels',
                Description: 'Reload Version History labels and summary counts.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.LoadData();
                    this.publishAgentContext();
                    return { Success: true, Data: { TotalLabels: this.TotalLabels } };
                },
            },
        ]);
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.applyFilters();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private applyQueryParams(params: Record<string, string>): void {
        const view = params['view'];
        if (view === 'card' || view === 'list') {
            this.ViewMode = view;
        }
        if (typeof params['scope'] === 'string') {
            this.ScopeFilter = params['scope'];
        }
        if (typeof params['status'] === 'string') {
            this.StatusFilter = params['status'];
        }
        if (typeof params['q'] === 'string') {
            this.SearchText = params['q'];
        }
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            view: this.ViewMode !== 'card' ? this.ViewMode : null,
            scope: this.ScopeFilter || null,
            status: this.StatusFilter || null,
            q: this.SearchText.trim() ? this.SearchText : null,
        });
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.destroy$.next();
        this.destroy$.complete();
    }

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'Labels';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-tags';
    }

    // =======================================================================
    // Data loading
    // =======================================================================

    public async LoadData(): Promise<void> {
        try {
            this.IsLoading = true;
            this.cdr.markForCheck();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);

            const [labelsResult, itemsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Version Labels',
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 500,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: Version Label Items',
                    Fields: ['VersionLabelID'],
                    ResultType: 'simple'
                }
            ]);

            if (labelsResult.Success) {
                this.Labels = labelsResult.Results as MJVersionLabelEntityType[];
                const items = itemsResult.Success
                    ? itemsResult.Results as MJVersionLabelItemEntityType[]
                    : [];
                this.ItemCountMap = this.buildItemCountMap(items);
                this.computeStats();
                this.ApplyFilters();
            }
        } catch (error) {
            console.error('Error loading version labels:', error);
        } finally {
            this.IsLoading = false;
            this.NotifyLoadComplete();
            this.cdr.markForCheck();
        }
    }

    private buildItemCountMap(items: MJVersionLabelItemEntityType[]): Map<string, number> {
        const counts = new Map<string, number>();
        for (const item of items) {
            const labelId = item.VersionLabelID ?? '';
            counts.set(labelId, (counts.get(labelId) ?? 0) + 1);
        }
        return counts;
    }

    public GetItemCount(labelId: string | undefined): number {
        return this.ItemCountMap.get(labelId ?? '') ?? 0;
    }

    public ResolveEntityName(entityId: string | undefined): string {
        if (!entityId) return '';
        const entity = this.metadata.Entities.find(e => UUIDsEqual(e.ID, entityId));
        return entity ? entity.Name : '';
    }

    // =======================================================================
    // Stats
    // =======================================================================

    private computeStats(): void {
        // Only count root-level labels (exclude children) for stats
        const rootLabels = this.Labels.filter(l => !l.ParentID);
        this.TotalLabels = rootLabels.length;
        this.ActiveLabels = rootLabels.filter(l => l.Status === 'Active').length;
        this.ArchivedLabels = rootLabels.filter(l => l.Status === 'Archived').length;
        this.RestoredLabels = rootLabels.filter(l => l.Status === 'Restored').length;

        this.ScopeStats = this.computeScopeStats();
        this.StatusStats = this.computeStatusStats();
    }

    private computeScopeStats(): ScopeStat[] {
        const scopeMap = new Map<string, number>();
        for (const label of this.Labels) {
            const scope = label.Scope ?? 'Record';
            scopeMap.set(scope, (scopeMap.get(scope) ?? 0) + 1);
        }

        const scopeConfig: Record<string, { Icon: string; Color: string }> = {
            'System': { Icon: 'fa-solid fa-globe', Color: '#6366f1' },
            'Entity': { Icon: 'fa-solid fa-table', Color: '#3b82f6' },
            'Record': { Icon: 'fa-solid fa-file', Color: '#10b981' }
        };

        return Array.from(scopeMap.entries()).map(([scope, count]) => ({
            Scope: scope,
            Count: count,
            Icon: scopeConfig[scope]?.Icon ?? 'fa-solid fa-tag',
            Color: scopeConfig[scope]?.Color ?? '#64748b'
        }));
    }

    private computeStatusStats(): StatusStat[] {
        const statusMap = new Map<string, number>();
        for (const label of this.Labels) {
            const status = label.Status ?? 'Active';
            statusMap.set(status, (statusMap.get(status) ?? 0) + 1);
        }

        const statusColors: Record<string, string> = {
            'Active': '#10b981',
            'Archived': '#6b7280',
            'Restored': '#f59e0b'
        };

        return Array.from(statusMap.entries()).map(([status, count]) => ({
            Status: status,
            Count: count,
            Color: statusColors[status] ?? '#64748b'
        }));
    }

    // =======================================================================
    // Filters
    // =======================================================================

    /** True when search and/or any filter narrow the labels list. */
    public get IsListNarrowed(): boolean {
        return !!(this.SearchText || this.ScopeFilter || this.StatusFilter);
    }

    /** Empty-state CTA: reset search + filters when narrowed, otherwise create. */
    public OnEmptyStateAction(): void {
        if (this.IsListNarrowed) {
            this.SearchText = '';
            this.ScopeFilter = '';
            this.StatusFilter = '';
            this.ApplyFilters();
        } else {
            this.OpenCreateDialog();
        }
    }

    /** @deprecated Use {@link OnEmptyStateAction}. */
    public onEmptyStateAction(): void {
      return this.OnEmptyStateAction();
    }

    public ApplyFilters(): void {
        // First: exclude child labels (those with ParentID) from top-level list
        let result = this.Labels.filter(l => !l.ParentID);

        // Apply scope filter
        if (this.ScopeFilter) {
            result = result.filter(l => l.Scope === this.ScopeFilter);
        }

        // Apply status filter
        if (this.StatusFilter) {
            result = result.filter(l => l.Status === this.StatusFilter);
        }

        // Apply search
        if (this.SearchText) {
            const search = this.SearchText.toLowerCase();
            result = result.filter(l => {
                const name = (l.Name ?? '').toLowerCase();
                const desc = (l.Description ?? '').toLowerCase();
                const entityName = (l.Entity ?? this.ResolveEntityName(l.EntityID)).toLowerCase();
                return name.includes(search) || desc.includes(search) || entityName.includes(search);
            });
        }

        // Apply sorting
        result = this.sortLabels(result);

        this.FilteredLabels = result;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ApplyFilters}. */
    public applyFilters(): void {
      return this.ApplyFilters();
    }

    private sortLabels(labels: MJVersionLabelEntityType[]): MJVersionLabelEntityType[] {
        const dir = this.SortDirection === 'asc' ? 1 : -1;
        return [...labels].sort((a, b) => {
            switch (this.SortField) {
                case 'Name':
                    return dir * (a.Name ?? '').localeCompare(b.Name ?? '');
                case 'Scope':
                    return dir * (a.Scope ?? '').localeCompare(b.Scope ?? '');
                case 'Status':
                    return dir * (a.Status ?? '').localeCompare(b.Status ?? '');
                case 'Items': {
                    const aCount = this.GetItemCount(a.ID);
                    const bCount = this.GetItemCount(b.ID);
                    return dir * (aCount - bCount);
                }
                case 'Date':
                default: {
                    // Simple-read date cells are real Dates — chronological compare, not
                    // localeCompare (which orders Date.toString() by weekday name).
                    const aDate = (a as Record<string, unknown>)['__mj_CreatedAt'];
                    const bDate = (b as Record<string, unknown>)['__mj_CreatedAt'];
                    return dir * CompareDateCells(aDate as Date | string | null, bDate as Date | string | null);
                }
            }
        });
    }

    public OnSortChange(field: SortField): void {
        if (this.SortField === field) {
            this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
        } else {
            this.SortField = field;
            this.SortDirection = field === 'Date' ? 'desc' : 'asc';
        }
        this.ApplyFilters();
        this.persistPreferences();
    }

    public GetSortIcon(field: SortField): string {
        if (this.SortField !== field) return 'fa-solid fa-sort';
        return this.SortDirection === 'asc' ? 'fa-solid fa-sort-up' : 'fa-solid fa-sort-down';
    }

    public OnScopeFilterChange(scope: string): void {
        this.ScopeFilter = this.ScopeFilter === scope ? '' : scope;
        this.ApplyFilters();
        this.persistPreferences();
    }

    public OnStatusFilterChange(status: string): void {
        this.StatusFilter = this.StatusFilter === status ? '' : status;
        this.ApplyFilters();
        this.persistPreferences();
    }

    public OnSearchChange(text: string): void {
        this.SearchText = text;
        this.ApplyFilters();
    }

    public Refresh(): void {
        this.LoadData();
    }

    // =======================================================================
    // View mode and detail panel
    // =======================================================================

    public ToggleViewMode(): void {
        this.ViewMode = this.ViewMode === 'card' ? 'list' : 'card';
        this.persistPreferences();
        this.syncQueryParams();
        this.cdr.markForCheck();
    }

    public SetViewMode(mode: 'card' | 'list'): void {
        if (this.ViewMode !== mode) {
            this.ViewMode = mode;
            this.persistPreferences();
            this.syncQueryParams();
            this.cdr.markForCheck();
        }
    }

    public OnLabelClick(label: MJVersionLabelEntityType): void {
        this.SelectedLabel = label;
        this.ShowDetailPanel = true;
        this.cdr.markForCheck();
    }

    public OnDetailPanelClose(): void {
        this.ShowDetailPanel = false;
        this.SelectedLabel = null;
        this.cdr.markForCheck();
    }

    public OnLabelUpdated(): void {
        this.LoadData();
    }

    public OnEntityLinkClick(event: EntityLinkClickEvent): void {
        this.navigationService.OpenEntityRecord(event.EntityName, event.CompositeKey);
    }

    // =======================================================================
    // User preferences
    // =======================================================================

    private loadUserPreferences(): void {
        try {
            const json = UserInfoEngine.Instance.GetSetting(VersionHistoryLabelsResourceComponent.PREFS_KEY);
            if (json) {
                const prefs = JSON.parse(json) as VersionLabelPreferences;
                this.ViewMode = prefs.ViewMode ?? 'card';
                this.ScopeFilter = prefs.ActiveScopeFilter ?? '';
                this.StatusFilter = prefs.ActiveStatusFilter ?? '';
                if (prefs.SortField) this.SortField = prefs.SortField as SortField;
                if (prefs.SortDirection) this.SortDirection = prefs.SortDirection;
            }
        } catch (e) {
            console.warn('[VersionLabels] Failed to load user preferences:', e);
        } finally {
            this.preferencesLoaded = true;
        }
    }

    private persistPreferences(): void {
        if (!this.preferencesLoaded) return;

        const prefs: VersionLabelPreferences = {
            ViewMode: this.ViewMode,
            ActiveScopeFilter: this.ScopeFilter,
            ActiveStatusFilter: this.StatusFilter,
            DefaultDetailTab: 'overview',
            SortField: this.SortField,
            SortDirection: this.SortDirection,
        };

        UserInfoEngine.Instance.SetSettingDebounced(
            VersionHistoryLabelsResourceComponent.PREFS_KEY,
            JSON.stringify(prefs)
        );
    }

    // =======================================================================
    // Create Label Wizard
    // =======================================================================

    public OpenCreateDialog(): void {
        this.ShowCreateWizard = true;
        this.cdr.markForCheck();
    }

    public OnLabelCreated(_event: { LabelCount: number; ItemCount: number }): void {
        this.ShowCreateWizard = false;
        this.cdr.markForCheck();
        this.LoadData();
    }

    public OnCreateWizardCancel(): void {
        this.ShowCreateWizard = false;
        this.cdr.markForCheck();
    }

    // =======================================================================
    // Display helpers
    // =======================================================================

    public GetScopeIcon(scope: string | undefined): string {
        const icons: Record<string, string> = {
            'System': 'fa-solid fa-globe',
            'Entity': 'fa-solid fa-table',
            'Record': 'fa-solid fa-file'
        };
        return icons[scope ?? ''] ?? 'fa-solid fa-tag';
    }

    public GetStatusClass(status: string | undefined): string {
        const classes: Record<string, string> = {
            'Active': 'status-active',
            'Archived': 'status-archived',
            'Restored': 'status-restored'
        };
        return classes[status ?? ''] ?? '';
    }

    public FormatDate(date: Date | string | undefined): string {
        if (!date) return '';
        const d = date instanceof Date ? date : new Date(date);
        const now = new Date();
        const diffMs = now.getTime() - d.getTime();
        const diffMins = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMs / 3600000);
        const diffDays = Math.floor(diffMs / 86400000);

        if (diffMins < 1) return 'Just now';
        if (diffMins < 60) return `${diffMins}m ago`;
        if (diffHours < 24) return `${diffHours}h ago`;
        if (diffDays < 7) return `${diffDays}d ago`;

        return d.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
    }

    public FormatNumber(num: number): string {
        if (num >= 1000) return (num / 1000).toFixed(1) + 'k';
        return num.toString();
    }

    public FormatDuration(ms: number | undefined): string {
        if (!ms) return '';
        if (ms < 1000) return `${ms}ms`;
        return `${(ms / 1000).toFixed(1)}s`;
    }

    public IsGroupParent(label: MJVersionLabelEntityType): boolean {
        return !label.RecordID && !label.ParentID && !!label.EntityID;
    }

    public GetChildLabels(parentId: string | undefined): MJVersionLabelEntityType[] {
        if (!parentId) return [];
        return this.Labels.filter(l => UUIDsEqual(l.ParentID, parentId));
    }
}
