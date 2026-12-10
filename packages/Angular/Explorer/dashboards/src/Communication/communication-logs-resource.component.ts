import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { ResourceData, MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { RunView } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
@RegisterClass(BaseResourceComponent, 'CommunicationLogsResource')
@Component({
  standalone: false,
    selector: 'mj-communication-logs-resource',
    template: `
    <mj-page-layout>
      <mj-page-header Title="Logs" Icon="fa-solid fa-list-ul">
        <div actions>
          <mj-refresh-button [Loading]="isLoading" (Clicked)="loadData()"></mj-refresh-button>
        </div>
        <div toolbar>
          <mj-page-search
            Placeholder="Search messages, providers, recipients..."
            (ValueChange)="onSearchValue($event)">
          </mj-page-search>
          <mj-filter-popover
            [ActiveCount]="ActiveFilterCount"
            [ShowClearAll]="ActiveFilterCount > 0"
            (ClearAllRequested)="resetFilters()">
            <mj-filter-panel
              [Fields]="filterFields"
              [Values]="filterValues"
              (ValuesChange)="onFilterValuesChange($event)"
              (Reset)="resetFilters()">
            </mj-filter-panel>
          </mj-filter-popover>
        </div>
      </mj-page-header>
      <mj-page-body [Flex]="true">
        <div class="logs-card">
        <div class="table-wrapper">
          <table class="log-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Direction</th>
                <th>Provider</th>
                <th>Type</th>
                <th>Date</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              @for (log of filteredLogs; track log) {
                <tr>
                  <td>
                    <span class="log-status-badge" [ngClass]="getStatusClass(log.Status)">
                      <i [class]="getStatusIcon(log.Status)"></i>
                      {{log.Status}}
                    </span>
                  </td>
                  <td>
                    <span class="log-direction" [ngClass]="log.Direction.toLowerCase()">
                      <i [class]="log.Direction === 'Sending' ? 'fa-solid fa-arrow-up-right' : 'fa-solid fa-arrow-down-left'"></i>
                      {{log.Direction}}
                    </span>
                  </td>
                  <td>
                    <span class="log-provider-badge">
                      <i [class]="getProviderIcon(log.CommunicationProvider ?? '')" [style.color]="getProviderColor(log.CommunicationProvider ?? '')"></i>
                      {{log.CommunicationProvider}}
                    </span>
                  </td>
                  <td>{{log.CommunicationProviderMessageType}}</td>
                  <td>{{log.MessageDate | date:'medium'}}</td>
                  <td>
                    @if (log.ErrorMessage) {
                      <span class="log-error-text" [title]="log.ErrorMessage">
                        {{log.ErrorMessage}}
                      </span>
                    }
                    @if (!log.ErrorMessage) {
                      <span class="no-error">&mdash;</span>
                    }
                  </td>
                </tr>
              }
              @if (filteredLogs.length === 0 && !isLoading) {
                <tr>
                  <td colspan="6" class="no-data">
                    <mj-empty-state Variant="no-results" Icon="fa-solid fa-inbox"
                      Title="No logs found matching your criteria" />
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        </div>
      </mj-page-body>
    </mj-page-layout>
    `,
    styles: [`
    /* Card wrapper inside <mj-page-body>: the table sits in a tinted card. */
    .logs-card {
        flex: 1;
        min-height: 0;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
    }

    /* TABLE */
    .table-wrapper { flex: 1; overflow-y: auto; }

    .log-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
    }
    .log-table thead {
        background: var(--mj-bg-surface-sunken);
        position: sticky; top: 0; z-index: 1;
    }
    .log-table th {
        padding: 10px 16px;
        text-align: left;
        font-weight: 700; font-size: 10px;
        text-transform: uppercase; letter-spacing: 0.5px;
        color: var(--mj-text-muted);
        border-bottom: 1px solid var(--mj-border-default);
        white-space: nowrap;
    }
    .log-table td {
        padding: 12px 16px;
        border-bottom: 1px solid var(--mj-border-default);
        color: var(--mj-text-primary);
        vertical-align: middle;
    }
    .log-table tbody tr { transition: background 0.15s; }
    .log-table tbody tr:hover { background: var(--mj-bg-surface-sunken); }

    .log-status-badge {
        display: inline-flex; align-items: center;
        gap: 4px; font-size: 11px; font-weight: 600;
        padding: 3px 10px;
        border-radius: 4px;
    }
    .log-status-badge.complete {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .log-status-badge.failed {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .log-status-badge.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .log-status-badge.in-progress {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }

    .log-direction {
        display: flex; align-items: center;
        gap: 4px; font-size: 11px;
        color: var(--mj-text-muted);
    }
    .log-direction i { font-size: 10px; }
    .log-direction.sending i { color: var(--mj-brand-primary); }
    .log-direction.receiving i { color: var(--mj-status-success); }

    .log-provider-badge {
        display: inline-flex; align-items: center;
        gap: 6px; padding: 3px 10px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        font-weight: 500;
    }

    .log-error-text {
        color: var(--mj-status-error);
        max-width: 200px;
        overflow: hidden; text-overflow: ellipsis;
        white-space: nowrap; font-size: 11px;
        display: block;
    }
    .no-error { color: var(--mj-text-muted); }

    .no-data { padding: 0 !important; }
  `]
})
export class CommunicationLogsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly PREFS_SETTING = 'mj.communication.logs.prefs.v1';

    public Logs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link Logs}. */
    public get logs(): MJCommunicationLogEntity[] {
      return this.Logs;
    }
    /** @deprecated Use {@link Logs}. */
    public set logs(value: MJCommunicationLogEntity[]) {
      this.Logs = value;
    }
    public FilteredLogs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link FilteredLogs}. */
    public get filteredLogs(): MJCommunicationLogEntity[] {
      return this.FilteredLogs;
    }
    /** @deprecated Use {@link FilteredLogs}. */
    public set filteredLogs(value: MJCommunicationLogEntity[]) {
      this.FilteredLogs = value;
    }
    public isLoading = false;
    public StatusFilter = '';

    /** @deprecated Use {@link StatusFilter}. */
    public get statusFilter() {
      return this.StatusFilter;
    }
    /** @deprecated Use {@link StatusFilter}. */
    public set statusFilter(value) {
      this.StatusFilter = value;
    }
    private searchTerm = '';

    /** The current free-text search applied to the log list (read-only, for agent context). */
    public get SearchText(): string {
        return this.searchTerm;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<{ StatusFilter?: string }>(
            CommunicationLogsResourceComponent.PREFS_SETTING,
            {},
            (raw: unknown) => {
                if (!raw || typeof raw !== 'object') return {};
                const s = (raw as Record<string, unknown>)['StatusFilter'];
                return typeof s === 'string' ? { StatusFilter: s } : {};
            },
        );
        if (prefs.StatusFilter !== undefined) {
            this.StatusFilter = prefs.StatusFilter;
        }
        const params = this.GetQueryParams();
        if ('status' in params) this.StatusFilter = params['status'] ?? '';
        if ('q' in params) this.searchTerm = (params['q'] ?? '').toLowerCase();
        await this.loadData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(CommunicationLogsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if ('status' in params) this.StatusFilter = params['status'] ?? '';
        if ('q' in params) this.searchTerm = (params['q'] ?? '').toLowerCase();
        this.applyFilter();
    }

    public async loadData(): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJCommunicationLogEntity>({
                EntityName: 'MJ: Communication Logs',
                OrderBy: 'MessageDate DESC',
                MaxRows: 200,
                Fields: ['ID', 'Status', 'Direction', 'CommunicationProvider', 'CommunicationProviderMessageType', 'MessageDate', 'ErrorMessage'],
                ResultType: 'simple'
            });

            if (result.Success) {
                this.Logs = result.Results;
                this.applyFilter();
            }
        } catch (error) {
            console.error('Error loading logs:', error);
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    public OnSearchValue(value: string): void {
        this.searchTerm = (value ?? '').toLowerCase();
        this.applyFilter();
    }

    /** @deprecated Use {@link OnSearchValue}. */
    public onSearchValue(value: string): void {
      return this.OnSearchValue(value);
    }

    public OnStatusFilter(status: string): void {
        this.StatusFilter = status;
        this.applyFilter();
    }

    /** @deprecated Use {@link OnStatusFilter}. */
    public onStatusFilter(status: string): void {
      return this.OnStatusFilter(status);
    }

    // -- Concise chrome: Status lives behind the one Filter popover -----------

    public get FilterFields(): FilterFieldConfig[] {
        return [{
            key: 'status',
            type: 'chips',
            label: 'Status',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Sent', value: 'Complete', icon: 'fa-solid fa-check-circle' },
                { text: 'Failed', value: 'Failed', icon: 'fa-solid fa-times-circle' },
                { text: 'Pending', value: 'Pending', icon: 'fa-solid fa-clock' },
            ],
        }];
    }

    /** @deprecated Use {@link FilterFields}. */
    public get filterFields(): FilterFieldConfig[] {
      return this.FilterFields;
    }

    public get FilterValues(): Record<string, unknown> {
        return { status: this.StatusFilter };
    }

    /** @deprecated Use {@link FilterValues}. */
    public get filterValues(): Record<string, unknown> {
      return this.FilterValues;
    }

    public get ActiveFilterCount(): number {
        return this.StatusFilter ? 1 : 0;
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        this.OnStatusFilter((values['status'] as string) ?? '');
    }

    /** @deprecated Use {@link OnFilterValuesChange}. */
    public onFilterValuesChange(values: Record<string, unknown>): void {
      return this.OnFilterValuesChange(values);
    }

    public ResetFilters(): void {
        this.OnStatusFilter('');
    }

    /** @deprecated Use {@link ResetFilters}. */
    public resetFilters(): void {
      return this.ResetFilters();
    }

    public GetStatusClass(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'complete';
        if (s === 'failed') return 'failed';
        if (s === 'pending') return 'pending';
        if (s === 'in-progress') return 'in-progress';
        return '';
    }

    /** @deprecated Use {@link GetStatusClass}. */
    public getStatusClass(status: string): string {
      return this.GetStatusClass(status);
    }

    public GetStatusIcon(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'fa-solid fa-check';
        if (s === 'failed') return 'fa-solid fa-xmark';
        if (s === 'pending') return 'fa-solid fa-clock';
        if (s === 'in-progress') return 'fa-solid fa-spinner';
        return 'fa-solid fa-circle';
    }

    /** @deprecated Use {@link GetStatusIcon}. */
    public getStatusIcon(status: string): string {
      return this.GetStatusIcon(status);
    }

    public GetProviderIcon(name: string): string {
        if (!name) return 'fa-solid fa-server';
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph')) return 'fa-brands fa-microsoft';
        return 'fa-solid fa-server';
    }

    /** @deprecated Use {@link GetProviderIcon}. */
    public getProviderIcon(name: string): string {
      return this.GetProviderIcon(name);
    }

    public GetProviderColor(name: string): string {
        if (!name) return 'inherit';
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return '#1A82E2';
        if (n.includes('twilio')) return '#F22F46';
        if (n.includes('gmail') || n.includes('google')) return '#EA4335';
        if (n.includes('microsoft') || n.includes('graph')) return '#0078D4';
        return 'inherit';
    }

    /** @deprecated Use {@link GetProviderColor}. */
    public getProviderColor(name: string): string {
      return this.GetProviderColor(name);
    }

    private applyFilter(): void {
        WriteUserJsonSettingDebounced(CommunicationLogsResourceComponent.PREFS_SETTING, {
            StatusFilter: this.StatusFilter,
        });
        this.UpdateQueryParams({
            status: this.StatusFilter || null,
            q: this.searchTerm || null,
        });
        let filtered = this.Logs;

        if (this.StatusFilter) {
            filtered = filtered.filter(l => l.Status === this.StatusFilter);
        }

        if (this.searchTerm) {
            filtered = filtered.filter(l =>
                l.CommunicationProvider?.toLowerCase().includes(this.searchTerm) ||
                l.CommunicationProviderMessageType?.toLowerCase().includes(this.searchTerm) ||
                l.Status?.toLowerCase().includes(this.searchTerm) ||
                l.ErrorMessage?.toLowerCase().includes(this.searchTerm)
            );
        }

        this.FilteredLogs = filtered;
        this.cdr.detectChanges();
    }

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'Message Logs';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-list-ul';
    }
}
