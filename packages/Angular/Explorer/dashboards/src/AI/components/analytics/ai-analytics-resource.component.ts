/**
 * @fileoverview AI Analytics Shell — Resource Component
 *
 * Main resource component for the AI Analytics dashboard. Provides a left
 * navigation panel and content area that switches between analytics sections:
 * Executive Summary, Prompt Runs, Agent Runs, Model Performance, Cost & Budget,
 * Error Analysis, and Usage Patterns.
 *
 * Persists the active section and filter state via UserInfoEngine settings
 * with debounced writes.
 */

import { Component, ChangeDetectionStrategy, ChangeDetectorRef, OnInit, OnDestroy, AfterViewInit, ViewChild, inject } from '@angular/core';
import { AnalyticsExecutiveSummaryComponent } from './executive-summary/executive-summary.component';
import { AnalyticsPromptRunsComponent } from './prompt-runs/prompt-run-analysis.component';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { AIAnalyticsPreferences, GlobalFilterState } from '../../interfaces/analytics-preferences.interface';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { FilterFieldConfig, MJLeftNavItem, MJLeftNavSection } from '@memberjunction/ng-ui-components';
import { AIInstrumentationService, AnalyticsLoadError } from '../../services/ai-instrumentation.service';

interface NavItem {
    Label?: string;
    Icon?: string;
    Key: string;
    /**
     * Short prose used as the Subtitle on this section's
     * <mj-page-header-interior> card. Omitted for the `divider` entry.
     */
    Description?: string;
}

@RegisterClass(BaseResourceComponent, 'AIAnalyticsResource')
@Component({
    standalone: false,
    changeDetection: ChangeDetectionStrategy.OnPush,
    selector: 'app-ai-analytics-resource',
    template: `
        <mj-page-layout>
        <!-- Outer chrome — hidden when hosted inside Observe's unified single-rail shell
             so there is zero doubled header or nested left rail. -->
        @if (!EmbeddedInObserve) {
        <mj-page-header
            Title="AI Analytics"
            Icon="fa-solid fa-chart-line"
            Subtitle="Performance, cost, and usage analytics">
        </mj-page-header>
        }
        <mj-page-body [Padding]="false" class="analytics-shell">
            @if (!EmbeddedInObserve) {
            <mj-left-nav
                MobileTitle="Analytics"
                [Sections]="navSections"
                [ActiveId]="ActiveSection"
                (ItemClicked)="onNavItemClicked($event)">
            </mj-left-nav>
            }

            <mj-left-nav-content>
            <!-- Per-section interior chrome owns the complete control surface
                 for the active section: identity + actions + the section's
                 own time-range chip strip. Even TimeRange options vary per
                 section (Cost & Budget adds MTD / YTD, Model Performance
                 drops 1h / 6h, etc.) so it belongs here rather than in the
                 outer chrome. -->
            <mj-page-header-interior
                [Title]="currentSection?.Label || ''"
                [Subtitle]="currentSection?.Description || ''">
                <div actions>
                    @if (analyticsFilterFields.length > 0) {
                        <mj-filter-popover
                            [ActiveCount]="ActiveFilterCount"
                            [ShowClearAll]="ActiveFilterCount > 0"
                            (ClearAllRequested)="resetPopoverFilters()">
                            <mj-filter-panel
                                [Fields]="analyticsFilterFields"
                                [Values]="analyticsFilterValues"
                                (ValuesChange)="onAnalyticsFilterValuesChange($event)"
                                (Reset)="resetPopoverFilters()">
                            </mj-filter-panel>
                        </mj-filter-popover>
                    }
                    @if (FilterBarConfig.ShowCompareToggle) {
                        <button mjButton variant="secondary" size="sm" [toggleable]="true" [(selected)]="compareActive" (selectedChange)="toggleCompare()">
                            <i class="fa-solid fa-code-compare"></i> <span class="mj-action-label">Compare</span>
                        </button>
                    }
                    @if (FilterBarConfig.ShowExportButton) {
                        <button mjButton variant="secondary" size="sm" (click)="OnExportClicked()">
                            <i class="fa-solid fa-download"></i> <span class="mj-action-label">Export</span>
                        </button>
                    }
                </div>
                @if (timeRangeChipOptions.length > 0) {
                    <div toolbar class="time-range-chips">
                        @for (chip of timeRangeChipOptions; track chip.value) {
                            <mj-filter-chip
                                [Label]="chip.text"
                                [Active]="CurrentTimeRange === chip.value"
                                (Clicked)="OnTimeRangeChange(chip.value)">
                            </mj-filter-chip>
                        }
                    </div>
                }
            </mj-page-header-interior>
            <mj-page-body-interior [Padding]="false">
            <div class="analytics-content">
                @if (LoadErrors.length > 0) {
                    <!-- A failed read must not pass for an empty period (#7624). -->
                    <mj-alert Variant="error" class="analytics-load-error"
                        Title="Some analytics data could not be loaded"
                        Message="Figures that depend on it are missing or read as zero until it loads.">
                        <ul class="analytics-load-error__list">
                            @for (err of LoadErrors; track err.Source) {
                                <li><strong>{{ err.Source }}:</strong> {{ err.Message }}</li>
                            }
                        </ul>
                    </mj-alert>
                }
                @switch (ActiveSection) {
                    @case ('executive-summary') {
                        <app-analytics-executive-summary
                            #executiveSummary
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                            (SectionNavigate)="OnSectionChange($event)"
                        ></app-analytics-executive-summary>
                    }
                    @case ('prompt-runs') {
                        <app-analytics-prompt-runs
                            #promptRuns
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                        ></app-analytics-prompt-runs>
                    }
                    @case ('agent-runs') {
                        <app-analytics-agent-runs
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                        ></app-analytics-agent-runs>
                    }
                    @case ('model-performance') {
                        <app-analytics-model-performance
                            [TimeRange]="CurrentTimeRange"
                            [SortBy]="CurrentSortBy"
                            [SelectedVendor]="CurrentVendor"
                        ></app-analytics-model-performance>
                    }
                    @case ('cost-budget') {
                        <app-analytics-cost-budget
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                        ></app-analytics-cost-budget>
                    }
                    @case ('error-analysis') {
                        <app-analytics-error-analysis
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                        ></app-analytics-error-analysis>
                    }
                    @case ('usage-patterns') {
                        <app-analytics-usage-patterns
                            [TimeRange]="CurrentTimeRange"
                        ></app-analytics-usage-patterns>
                    }
                    @case ('usage-explorer') {
                        <app-analytics-usage-explorer
                            [TimeRange]="CurrentTimeRange"
                            [Filters]="CurrentFilters"
                        ></app-analytics-usage-explorer>
                    }
                    @case ('realtime-overview') {
                        <app-analytics-realtime-overview
                            [TimeRange]="CurrentTimeRange"
                            (SectionNavigate)="OnSectionChange($event)"
                        ></app-analytics-realtime-overview>
                    }
                    @case ('realtime-sessions') {
                        <app-analytics-realtime-sessions
                            [TimeRange]="CurrentTimeRange"
                        ></app-analytics-realtime-sessions>
                    }
                    @case ('realtime-management') {
                        <app-realtime-management
                            [TimeRange]="CurrentTimeRange"
                        ></app-realtime-management>
                    }
                    @case ('realtime-transcripts') {
                        <app-analytics-realtime-transcripts></app-analytics-realtime-transcripts>
                    }
                }
            </div>
            </mj-page-body-interior>
            </mj-left-nav-content>
        </mj-page-body>
      </mj-page-layout>
    `,
    styles: [`
        :host {
            display: block;
            height: 100%;
        }

        .analytics-shell {
            display: flex;
            flex: 1;
            min-height: 0;
            background: var(--mj-bg-page);
        }

        /* ── Left Navigation ── */

        /* Rail width + nav-item styling now owned by <mj-left-nav>; the
           divider is expressed as a new MJLeftNavSection rather than a CSS
           rule. */

        /* ── Content Area ── */

        .analytics-content {
            flex: 1;
            overflow-y: auto;
            padding: 24px;
        }

        .analytics-load-error__list {
            margin: var(--mj-space-2) 0 0;
            padding-left: var(--mj-space-5);
            overflow-wrap: anywhere;
        }

        /* ── Section Placeholders ── */

        .section-placeholder {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            text-align: center;
            padding: 80px 24px;
            color: var(--mj-text-muted);
        }

        .placeholder-icon {
            font-size: 48px;
            margin-bottom: 20px;
            color: var(--mj-brand-primary);
            opacity: 0.4;
        }

        .section-placeholder h2 {
            font-size: 20px;
            font-weight: 600;
            color: var(--mj-text-primary);
            margin: 0 0 8px;
        }

        .section-placeholder p {
            font-size: 14px;
            color: var(--mj-text-muted);
            margin: 0;
            max-width: 420px;
        }

        /* ── Responsive: collapse nav to horizontal strip ── */

        /* Responsive — <mj-left-nav> handles its own collapse-to-row at
           narrow viewports. We only need to tune the content padding. */
        @media (max-width: 768px) {
            .analytics-content {
                padding: 16px;
            }
        }

        /* <mj-left-nav> collapses to a full-width top bar at ≤700px; stack the
           shell vertically so the content pane sits below it instead of being
           squeezed to zero width in the flex row. */
        @media (max-width: 768px) {
            .analytics-shell {
                flex-direction: column;
            }
        }
    `]
})
export class AIAnalyticsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
    private readonly USER_SETTINGS_KEY = 'AI.Analytics.UserPreferences';
    private settingsPersistSubject = new Subject<void>();
    protected override destroy$ = new Subject<void>();
    private settingsLoaded = false;
    private cdr = inject(ChangeDetectorRef);
    private instrumentation = inject(AIInstrumentationService);

    /** Reads whose last attempt failed, shown as one banner above the active section. */
    public LoadErrors: readonly AnalyticsLoadError[] = [];

    @ViewChild('executiveSummary') private executiveSummary?: AnalyticsExecutiveSummaryComponent;
    @ViewChild('promptRuns') private promptRuns?: AnalyticsPromptRunsComponent;

    /**
     * Active analytics section. Implemented as a getter/setter so that changing
     * it recomputes the (section-dependent) filter-field config exactly once,
     * rather than rebuilding the whole FilterFieldConfig[] on every
     * change-detection pass (the field config is template-bound twice).
     */
    private _activeSection = 'executive-summary';
    public get ActiveSection(): string {
        return this._activeSection;
    }
    public set ActiveSection(value: string) {
        if (value !== this._activeSection) {
            this._activeSection = value;
            this.recomputeFilterFields();
        }
    }
    public CurrentTimeRange = '24h';
    public CurrentFilters: GlobalFilterState = {
        Models: [],
        Agents: [],
        Prompts: [],
        Statuses: []
    };
    /** Single-value SortBy used by Model Performance (lives on the shared chrome). */
    public CurrentSortBy: string = 'cost-efficiency';
    /** Single-value Vendor filter used by Model Performance (lives on the shared chrome). */
    public CurrentVendor: string = '';

    /** SortBy options for Model Performance leaderboard. */
    public readonly SortByOptions = [
        { text: 'By Performance', value: 'cost-efficiency' },
        { text: 'By Cost',        value: 'cost' },
        { text: 'By Speed',       value: 'speed' },
        { text: 'By Reliability', value: 'reliability' },
        { text: 'By Usage',       value: 'usage-volume' }
    ];

    /** @deprecated Use {@link SortByOptions}. */
    public get sortByOptions() {
        return this.SortByOptions;
    }

    // ── Precomputed option lists ────────────────────────────────────────────
    // Built ONCE from AIEngineBase's (process-cached, load-once) lists in
    // ngOnInit — see recomputeOptionLists. Each used to be a getter doing
    // .map().sort() (and .filter() for agents) over engine-wide lists; because
    // analyticsFilterFields is template-bound twice they re-ran 2×/CD. The
    // backing fields are read by both the public getters (kept for any external
    // callers) and by recomputeFilterFields.
    private _modelOptions: { text: string; value: string }[] = [];
    private _agentOptions: { text: string; value: string }[] = [];
    private _promptOptions: { text: string; value: string }[] = [];
    private _vendorOptions: { text: string; value: string }[] = [];

    /** Vendor options, built from AIEngineBase for the Model Performance leaderboard. */
    public get VendorOptions(): { text: string; value: string }[] {
        return this._vendorOptions;
    }

    /** @deprecated Use {@link VendorOptions}. */
    public get vendorOptions(): { text: string; value: string }[] {
        return this.VendorOptions;
    }

    /** Per-section filter-bar config — switched on ActiveSection. */
    public get FilterBarConfig() {
        switch (this.ActiveSection) {
            case 'executive-summary':
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: true,  ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
            case 'prompt-runs':
                return { ShowModelFilter: true,  ShowAgentFilter: true,  ShowPromptFilter: true,  ShowStatusFilter: true,  ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: true,  TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
            case 'agent-runs':
                return { ShowModelFilter: false, ShowAgentFilter: true,  ShowPromptFilter: false, ShowStatusFilter: true,  ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
            case 'model-performance':
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: true,  ShowVendor: true,  ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['24h', '7d', '30d'] };
            case 'cost-budget':
                return { ShowModelFilter: true,  ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['7d', '30d', '90d', 'MTD', 'YTD'] };
            case 'error-analysis':
                return { ShowModelFilter: true,  ShowAgentFilter: false, ShowPromptFilter: true,  ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
            case 'usage-patterns':
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
            case 'usage-explorer':
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d', '90d'] };
            // Realtime Voice sections own their filters internally (search/status/
            // target/user/host live with the grid); only the time-range chips come
            // from the shared chrome. Session data is bucketed daily, so the
            // sub-day ranges are dropped.
            case 'realtime-overview':
            case 'realtime-sessions':
            // Voice Transcripts is a self-contained browser (it loads all rooms; no shared filters apply).
            case 'realtime-transcripts':
            // Realtime management owns its sub-tab rail + per-surface filters
            // internally; only the time-range chips come from the shared chrome
            // (it windows session history daily, so sub-day ranges are dropped).
            case 'realtime-management':
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['24h', '7d', '30d'] };
            default:
                return { ShowModelFilter: false, ShowAgentFilter: false, ShowPromptFilter: false, ShowStatusFilter: false, ShowSortBy: false, ShowVendor: false, ShowCompareToggle: false, ShowExportButton: false, TimeRangeOptions: ['1h', '6h', '24h', '7d', '30d'] };
        }
    }

    /**
     * Always true now — every section uses the shared chrome filter bar.
     * Kept as a getter for future per-section carve-outs.
     */
    public get ShowSharedFilterBar(): boolean {
        return true;
    }

    /** Status options used by the popover dropdown when the section has ShowStatusFilter. */
    public readonly StatusOptions = [
        { text: 'Success',  value: 'Success' },
        { text: 'Error',    value: 'Error' },
        { text: 'Running',  value: 'Running' },
        { text: 'Pending',  value: 'Pending' },
        { text: 'Canceled', value: 'Canceled' },
    ];

    /** @deprecated Use {@link StatusOptions}. */
    public get statusOptions() {
        return this.StatusOptions;
    }

    /** Built from AIEngineBase (see recomputeOptionLists). */
    public get ModelOptions(): { text: string; value: string }[] {
        return this._modelOptions;
    }

    /** @deprecated Use {@link ModelOptions}. */
    public get modelOptions(): { text: string; value: string }[] {
        return this.ModelOptions;
    }

    public get AgentOptions(): { text: string; value: string }[] {
        return this._agentOptions;
    }

    /** @deprecated Use {@link AgentOptions}. */
    public get agentOptions(): { text: string; value: string }[] {
        return this.AgentOptions;
    }

    public get PromptOptions(): { text: string; value: string }[] {
        return this._promptOptions;
    }

    /** @deprecated Use {@link PromptOptions}. */
    public get promptOptions(): { text: string; value: string }[] {
        return this.PromptOptions;
    }

    /**
     * Build the four option lists from AIEngineBase's cached metadata. Called once
     * after the engine is loaded (ngOnInit). Mirrors the exact map/filter/sort the
     * former getters performed, so the values are identical — just computed once.
     *
     * Accepted staleness tradeoff: these lists are built once after engine load and
     * are NOT reactive — a mid-session AIEngineBase metadata reload (new model/agent/
     * prompt/vendor) would not refresh them until this component is re-created. That
     * is acceptable for an analytics surface (its option lists are near-static within
     * a session); we deliberately do NOT wire observable reactivity here. The former
     * getters re-read the engine on every CD, which was the perf cost we removed.
     */
    private recomputeOptionLists(): void {
        const engine = AIEngineBase.Instance;
        this._modelOptions = engine?.Models?.map(m => ({ text: m.Name ?? '', value: m.ID }))
            ?.sort((a, b) => a.text.localeCompare(b.text)) ?? [];
        this._agentOptions = engine?.Agents
            ?.filter(a => a.Status === 'Active')
            ?.map(a => ({ text: a.Name ?? '', value: a.ID }))
            ?.sort((a, b) => a.text.localeCompare(b.text)) ?? [];
        this._promptOptions = engine?.Prompts?.map(p => ({ text: p.Name ?? '', value: p.ID }))
            ?.sort((a, b) => a.text.localeCompare(b.text)) ?? [];
        this._vendorOptions = engine?.Vendors?.map(v => ({ text: v.Name ?? '', value: v.ID ?? '' }))
            ?.sort((a, b) => a.text.localeCompare(b.text)) ?? [];
    }

    /** Time-range chip options for the toolbar slot. */
    public get TimeRangeChipOptions(): { text: string; value: string }[] {
        return this.FilterBarConfig.TimeRangeOptions.map(t => ({ text: t, value: t }));
    }

    /** @deprecated Use {@link TimeRangeChipOptions}. */
    public get timeRangeChipOptions(): { text: string; value: string }[] {
        return this.TimeRangeChipOptions;
    }

    /** Compare-mode visual state (kept on the shell now that analytics-filter-bar is gone). */
    public CompareActive = false;

    /** @deprecated Use {@link CompareActive}. */
    public get compareActive() {
        return this.CompareActive;
    }
    /** @deprecated Use {@link CompareActive}. */
    public set compareActive(value) {
        this.CompareActive = value;
    }

    /**
     * Precomputed popover field config for the active section. Recomputed only when
     * ActiveSection changes (via its setter) or after the option lists load — NOT
     * on every CD pass, even though the template binds this twice (the `@if` guard
     * and the `[Fields]` input).
     */
    private _analyticsFilterFields: FilterFieldConfig[] = [];

    /** Field config for the popover, based on the active section (precomputed). */
    public get AnalyticsFilterFields(): FilterFieldConfig[] {
        return this._analyticsFilterFields;
    }

    /** @deprecated Use {@link AnalyticsFilterFields}. */
    public get analyticsFilterFields(): FilterFieldConfig[] {
        return this.AnalyticsFilterFields;
    }

    /** Rebuild {@link _analyticsFilterFields} for the current section from the option lists. */
    private recomputeFilterFields(): void {
        const cfg = this.FilterBarConfig;
        const fields: FilterFieldConfig[] = [];
        if (cfg.ShowModelFilter) {
            fields.push({
                key: 'Models',
                type: 'dropdown',
                label: 'Model',
                icon: 'fa-solid fa-microchip',
                filterable: this.ModelOptions.length > 10,
                options: [{ text: 'All Models', value: '' }, ...this.ModelOptions],
            });
        }
        if (cfg.ShowAgentFilter) {
            fields.push({
                key: 'Agents',
                type: 'dropdown',
                label: 'Agent',
                icon: 'fa-solid fa-robot',
                filterable: this.AgentOptions.length > 10,
                options: [{ text: 'All Agents', value: '' }, ...this.AgentOptions],
            });
        }
        if (cfg.ShowPromptFilter) {
            fields.push({
                key: 'Prompts',
                type: 'dropdown',
                label: 'Prompt',
                icon: 'fa-solid fa-comment-dots',
                filterable: this.PromptOptions.length > 10,
                options: [{ text: 'All Prompts', value: '' }, ...this.PromptOptions],
            });
        }
        if (cfg.ShowStatusFilter) {
            fields.push({
                key: 'Statuses',
                type: 'dropdown',
                label: 'Status',
                icon: 'fa-solid fa-toggle-on',
                options: [{ text: 'All Statuses', value: '' }, ...this.StatusOptions],
            });
        }
        if (cfg.ShowSortBy) {
            fields.push({
                key: 'SortBy',
                type: 'dropdown',
                label: 'Sort By',
                icon: 'fa-solid fa-arrow-down-wide-short',
                options: this.SortByOptions,
            });
        }
        if (cfg.ShowVendor) {
            fields.push({
                key: 'Vendor',
                type: 'dropdown',
                label: 'Vendor',
                icon: 'fa-solid fa-building',
                filterable: this.VendorOptions.length > 10,
                options: [{ text: 'All Vendors', value: '' }, ...this.VendorOptions],
            });
        }
        this._analyticsFilterFields = fields;
    }

    /** Single-value flattened state for the centralized panel (the panel takes scalar values; we hold arrays in CurrentFilters). */
    public get AnalyticsFilterValues(): Record<string, unknown> {
        return {
            Models:   this.CurrentFilters.Models?.[0]   ?? '',
            Agents:   this.CurrentFilters.Agents?.[0]   ?? '',
            Prompts:  this.CurrentFilters.Prompts?.[0]  ?? '',
            Statuses: this.CurrentFilters.Statuses?.[0] ?? '',
            SortBy:   this.CurrentSortBy,
            Vendor:   this.CurrentVendor,
        };
    }

    /** @deprecated Use {@link AnalyticsFilterValues}. */
    public get analyticsFilterValues(): Record<string, unknown> {
        return this.AnalyticsFilterValues;
    }

    /** Receive popover updates and translate scalar → array shape used by GlobalFilterState. */
    public OnAnalyticsFilterValuesChange(values: Record<string, unknown>): void {
        const next: GlobalFilterState = {
            Models:   values['Models']   ? [values['Models']   as string] : [],
            Agents:   values['Agents']   ? [values['Agents']   as string] : [],
            Prompts:  values['Prompts']  ? [values['Prompts']  as string] : [],
            Statuses: values['Statuses'] ? [values['Statuses'] as string] : [],
        };
        this.OnFiltersChange(next);
        if ('SortBy' in values) {
            this.CurrentSortBy = (values['SortBy'] as string) || 'cost-efficiency';
        }
        if ('Vendor' in values) {
            this.CurrentVendor = (values['Vendor'] as string) || '';
        }
    }

    /** @deprecated Use {@link OnAnalyticsFilterValuesChange}. */
    public onAnalyticsFilterValuesChange(values: Record<string, unknown>): void {
        return this.OnAnalyticsFilterValuesChange(values);
    }

    /** Reset only the popover filters — leaves TimeRange and CompareActive alone. */
    public ResetPopoverFilters(): void {
        this.OnFiltersChange({ Models: [], Agents: [], Prompts: [], Statuses: [] });
        // SortBy + Vendor reset only when Model Performance is the active section.
        if (this.ActiveSection === 'model-performance') {
            this.CurrentSortBy = 'cost-efficiency';
            this.CurrentVendor = '';
        }
    }

    /** @deprecated Use {@link ResetPopoverFilters}. */
    public resetPopoverFilters(): void {
        return this.ResetPopoverFilters();
    }

    /** Active filter count for the popover badge. */
    public get ActiveFilterCount(): number {
        const f = this.CurrentFilters;
        let count = (f.Models?.length ?? 0) + (f.Agents?.length ?? 0) + (f.Prompts?.length ?? 0) + (f.Statuses?.length ?? 0);
        // SortBy counts as "active" when it differs from the default.
        if (this.FilterBarConfig.ShowSortBy && this.CurrentSortBy && this.CurrentSortBy !== 'cost-efficiency') count++;
        if (this.FilterBarConfig.ShowVendor && this.CurrentVendor) count++;
        return count;
    }

    /** Toggle Compare mode — the mjButton directive owns the [(selected)] flip, so this handler only forwards the new value. */
    public ToggleCompare(): void {
        this.OnCompareToggled(this.CompareActive);
    }

    /** @deprecated Use {@link ToggleCompare}. */
    public toggleCompare(): void {
        return this.ToggleCompare();
    }

    readonly NavItems: NavItem[] = [
        { Label: 'Executive Summary', Icon: 'fa-solid fa-gauge-high', Key: 'executive-summary',
          Description: 'High-level KPIs and trends across the platform' },
        { Label: 'Prompt Runs', Icon: 'fa-solid fa-comment-dots', Key: 'prompt-runs',
          Description: 'Detailed analysis of individual prompt executions' },
        { Label: 'Agent Runs', Icon: 'fa-solid fa-robot', Key: 'agent-runs',
          Description: 'Performance breakdown by agent' },
        { Label: 'Model Performance', Icon: 'fa-solid fa-microchip', Key: 'model-performance',
          Description: 'Compare models across cost, speed, and quality' },
        { Key: 'divider' },
        { Label: 'Cost & Budget', Icon: 'fa-solid fa-coins', Key: 'cost-budget',
          Description: 'Spend trends and budget tracking' },
        { Label: 'Error Analysis', Icon: 'fa-solid fa-triangle-exclamation', Key: 'error-analysis',
          Description: 'Failure patterns and root causes' },
        { Label: 'Usage Patterns', Icon: 'fa-solid fa-clock', Key: 'usage-patterns',
          Description: 'Volume, frequency, and concurrency over time' },
        { Label: 'Usage Explorer', Icon: 'fa-solid fa-table-cells', Key: 'usage-explorer',
          Description: 'Multidimensional usage pivot across agents, models, users, and tokens' },
        { Key: 'divider2' },
        { Label: 'Realtime Voice', Icon: 'fa-solid fa-tower-broadcast', Key: 'realtime-overview',
          Description: 'Operational analytics for voice-agent sessions — sessions, channels, and delegated runs' },
        { Label: 'Voice Sessions', Icon: 'fa-solid fa-table-list', Key: 'realtime-sessions',
          Description: 'Every long-lived agent session — live calls, idle holds, and closed history' },
        { Label: 'Realtime Management', Icon: 'fa-solid fa-satellite-dish', Key: 'realtime-management',
          Description: 'Manage the realtime + bridge surface — live sessions, bridge providers, agent identities, channels, co-agents, history, and metrics' },
        { Label: 'Voice Transcripts', Icon: 'fa-solid fa-comments', Key: 'realtime-transcripts',
          Description: 'Browse recorded meeting-room transcripts — diarized, per-speaker, with each utterance attributed' },
    ];

    /**
     * Active section metadata — drives <mj-page-header-interior> Title +
     * Subtitle. Mirrors the pattern in KH Configuration / KH Analytics: one
     * source of truth (NavItems) used both to build the rail and to render
     * per-section identity.
     */
    get CurrentSection(): NavItem | undefined {
        return this.NavItems.find(n => n.Key === this.ActiveSection);
    }

    /** @deprecated Use {@link CurrentSection}. */
    get currentSection(): NavItem | undefined {
        return this.CurrentSection;
    }

    /**
     * Wraps `NavItems` for `<mj-left-nav>`. The `{ Key: 'divider' }` entry
     * splits the items into two `MJLeftNavSection`s (an unlabeled section per
     * group) — the rail's natural section break replaces the bespoke
     * `.nav-divider` line.
     */
    get NavSections(): MJLeftNavSection[] {
        const sections: MJLeftNavSection[] = [{ items: [] }];
        for (const item of this.NavItems) {
            if (item.Key.startsWith('divider')) {
                sections.push({ items: [] });
            } else {
                sections[sections.length - 1].items.push({
                    id: item.Key,
                    label: item.Label ?? '',
                    icon: item.Icon
                });
            }
        }
        return sections;
    }

    /** @deprecated Use {@link NavSections}. */
    get navSections(): MJLeftNavSection[] {
        return this.NavSections;
    }

    /** Adapter for `<mj-left-nav>`'s `(ItemClicked)` output. */
    OnNavItemClicked(item: MJLeftNavItem): void {
        this.OnSectionChange(item.id);
    }

    /** @deprecated Use {@link OnNavItemClicked}. */
    onNavItemClicked(item: MJLeftNavItem): void {
        return this.OnNavItemClicked(item);
    }

    /** True when hosted inside the 5-group Observe container (suppresses duplicate outer header & left rail). */
    public get EmbeddedInObserve(): boolean {
        const cfg = this.Data?.Configuration as Record<string, unknown> | undefined;
        return Boolean(cfg?.['embeddedInObserve']);
    }

    /** Called by `AIObserveContainerComponent` when switching analytics rail items on the cached instance. */
    public ApplyNavigationConfig(config: Record<string, unknown>): void {
        const initialSection = typeof config['initialSection'] === 'string' ? config['initialSection'] : '';
        if (initialSection && !initialSection.startsWith('divider') && this.NavItems.some(i => i.Key === initialSection)) {
            this.instrumentation.ClearSectionLoadErrors();
            this.ActiveSection = initialSection;
            this.publishAgentContext();
            this.cdr.detectChanges();
        }
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.instrumentation.Provider = this.ProviderToUse;
        this.instrumentation.LoadErrors$.pipe(takeUntil(this.destroy$)).subscribe(errors => {
            this.LoadErrors = errors;
            this.cdr.markForCheck();
        });
        this.setupSettingsDebounce();
        // AIEngineBase is deferred at startup — ensure it's loaded, then build the
        // option lists ONCE so the precomputed filter-field config has real data.
        try {
            await AIEngineBase.Instance.EnsureLoaded();
        } catch {
            // Fall through with whatever (possibly empty) cache exists — the option
            // lists tolerate an unloaded engine (same as the former lazy getters).
        }
        this.recomputeOptionLists();
        await this.loadUserSettings();
        this.applyQueryParams(this.GetQueryParams());
        const initCfg = this.Data?.Configuration as Record<string, unknown> | undefined;
        if (initCfg?.['initialSection']) {
            this.ApplyNavigationConfig(initCfg);
        }
        // Final rebuild: covers both the initial section and any section restored
        // from user settings, now that the option lists are populated.
        this.recomputeFilterFields();
        this.cdr.detectChanges();
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.cdr.detectChanges();
    }

    private applyQueryParams(params: Record<string, string>): void {
        const section = params['section'];
        if (section && !section.startsWith('divider') && this.NavItems.some(i => i.Key === section)) {
            this.ActiveSection = section;
        }
        const range = params['range'];
        if (range) {
            this.CurrentTimeRange = range;
        }
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            section: this.ActiveSection !== 'overview' ? this.ActiveSection : null,
            range: this.CurrentTimeRange !== '7d' ? this.CurrentTimeRange : null,
        });
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
        this.registerAgentTools();
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.destroy$.next();
        this.destroy$.complete();
    }

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'AI Analytics';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-chart-line';
    }

    /** Navigate to a different analytics section */
    public OnSectionChange(key: string): void {
        if (key.startsWith('divider') || key === this.ActiveSection) {
            return;
        }
        // The new section makes its own reads; an error from the section left behind must not linger.
        this.instrumentation.ClearSectionLoadErrors();
        this.ActiveSection = key;
        this.saveUserSettings();
        this.syncQueryParams();
        this.publishAgentContext();
        this.cdr.detectChanges();
    }

    /** Handle time range changes from the filter bar */
    public OnTimeRangeChange(range: string): void {
        this.CurrentTimeRange = range;
        this.saveUserSettings();
        this.syncQueryParams();
        this.publishAgentContext();
        this.cdr.detectChanges();
    }

    /** Handle filter changes from the filter bar */
    public OnFiltersChange(filters: GlobalFilterState): void {
        this.CurrentFilters = filters;
        this.saveUserSettings();
        this.publishAgentContext();
        this.cdr.detectChanges();
    }

    protected publishAgentContext(): void {
        this.navigationService.SetAgentContext(this, {
            ActiveSection: this.ActiveSection,
            CurrentTimeRange: this.CurrentTimeRange,
            CurrentFilters: this.CurrentFilters,
            CurrentSortBy: this.CurrentSortBy,
            CurrentVendor: this.CurrentVendor,
            AvailableSections: this.NavItems.filter(i => !i.Key.startsWith('divider')).map(i => i.Key),
        });
    }

    protected registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SwitchAnalyticsSection',
                Description: 'Switch the active section of the AI Analytics dashboard (e.g., executive-summary, prompt-runs, agent-runs, model-performance, cost-budget, error-analysis, usage-patterns, realtime-overview, realtime-sessions, realtime-management, realtime-transcripts, usage-explorer).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        section: {
                            type: 'string',
                            description: 'The section key to navigate to.',
                            enum: this.NavItems.filter(i => !i.Key.startsWith('divider')).map(i => i.Key),
                        },
                    },
                    required: ['section'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const section = typeof params['section'] === 'string' ? params['section'] : '';
                    if (section) {
                        this.OnSectionChange(section);
                    }
                    return { success: true, activeSection: this.ActiveSection };
                },
            },
            {
                Name: 'SetAnalyticsTimeRange',
                Description: 'Change the time range filter for the current AI Analytics view (e.g., 1h, 6h, 24h, 7d, 30d, Today, MTD).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        timeRange: {
                            type: 'string',
                            description: 'The time range to select.',
                        },
                    },
                    required: ['timeRange'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const timeRange = typeof params['timeRange'] === 'string' ? params['timeRange'] : '';
                    if (timeRange) {
                        this.OnTimeRangeChange(timeRange);
                    }
                    return { success: true, currentTimeRange: this.CurrentTimeRange };
                },
            },
        ]);
    }

    /** Compare-toggle button — only visible on Executive Summary; forwards to that section. */
    public OnCompareToggled(value: boolean): void {
        this.executiveSummary?.OnCompareToggled?.(value);
    }

    /** Export button — only visible on Prompt Runs; forwards to that section. */
    public OnExportClicked(): void {
        this.promptRuns?.ExportCSV?.();
    }

    // ── Private Helpers ──

    private setupSettingsDebounce(): void {
        this.settingsPersistSubject.pipe(
            debounceTime(500),
            takeUntil(this.destroy$)
        ).subscribe(() => this.persistUserSettings());
    }

    private async loadUserSettings(): Promise<void> {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(this.USER_SETTINGS_KEY);
            if (raw) {
                const prefs: AIAnalyticsPreferences = JSON.parse(raw);
                if (prefs.ActiveSection) {
                    this.ActiveSection = prefs.ActiveSection;
                }
                if (prefs.ExecutiveSummary?.Filters) {
                    this.CurrentFilters = { ...this.CurrentFilters, ...prefs.ExecutiveSummary.Filters };
                }
                if (prefs.ExecutiveSummary?.TimeRange) {
                    this.CurrentTimeRange = prefs.ExecutiveSummary.TimeRange;
                }
            }
        } catch {
            // Use defaults on parse failure
        }
        this.settingsLoaded = true;
    }

    private saveUserSettings(): void {
        if (this.settingsLoaded) {
            this.settingsPersistSubject.next();
        }
    }

    private async persistUserSettings(): Promise<void> {
        try {
            const prefs: AIAnalyticsPreferences = {
                ActiveSection: this.ActiveSection,
                ExecutiveSummary: {
                    TimeRange: this.CurrentTimeRange,
                    ComparisonEnabled: false,
                    Filters: this.CurrentFilters
                },
                PromptRuns: {
                    TimeRange: this.CurrentTimeRange,
                    Filters: this.CurrentFilters,
                    ChartMetric: 'count',
                    SortField: 'StartedAt',
                    SortDirection: 'desc'
                },
                AgentRuns: {
                    TimeRange: this.CurrentTimeRange,
                    Filters: {
                        Agents: this.CurrentFilters.Agents,
                        Statuses: this.CurrentFilters.Statuses
                    }
                },
                ModelPerformance: {
                    TimeRange: this.CurrentTimeRange,
                    SortBy: 'latency',
                    VendorFilter: []
                },
                CostBudget: {
                    TimeRange: this.CurrentTimeRange,
                    Filters: this.CurrentFilters
                },
                UsageExplorer: {
                    TimeRange: this.CurrentTimeRange,
                    Measure: 'cost',
                    GroupBy: 'AgentID',
                    SecondarySplit: '',
                    Grain: 'day',
                    ComparisonEnabled: false
                }
            };
            await UserInfoEngine.Instance.SetSetting(
                this.USER_SETTINGS_KEY,
                JSON.stringify(prefs)
            );
        } catch {
            // Silent failure for settings persistence
        }
    }
}

export function LoadAIAnalyticsResource(): void {
    // Prevents tree-shaking of the @RegisterClass decorator
}
