import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import { MJPageEntity, MJSplitTestEntity, MJSplitTestVariantEntity, ResourceData } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    ComputeDropVariantUpdates,
    ComputeRestoreVariantUpdates,
    FormatPercent,
    LoadSplitTestAnalyticsData,
    SplitTestAnalytics,
    SplitTestAnalyticsPanel,
    SplitTestChartLayout,
    VariantMetrics,
    VariantMutationPlan,
} from '@memberjunction/ng-pages';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildSplitTestsAgentContext } from './split-tests-agent-context';
import { NamedAgentRow, ResolveNamedRow } from './web-studio-agent-helpers';
import { RowsOf } from './web-studio-data';
import {
    DefaultSplitTestsPrefs,
    NormalizeSplitTestLayout,
    NormalizeSplitTestPanels,
    NormalizeSplitTestsPrefs,
    SPLIT_TESTS_PREFS_KEY,
    PrefsRestoreGate,
    SplitTestsPrefs,
} from './web-studio-prefs';

/** Page projection used to show a Page-target test's slug. */
type TargetPageRow = Pick<MJPageEntity, 'ID' | 'Slug' | 'SplitTestID'>;

/** Computes the variant writes for one Drop / Restore from the test's freshly loaded variants. */
type VariantPlanner = (variants: MJSplitTestVariantEntity[]) => VariantMutationPlan[];

/** Header status pill variant per split-test status. */
const STATUS_VARIANT: Readonly<Record<MJSplitTestEntity['Status'], 'success' | 'warning' | 'info' | 'error' | 'default'>> = {
    Running: 'success',
    Scheduled: 'info',
    Draft: 'default',
    Paused: 'warning',
    Completed: 'info',
    Promoted: 'success',
    Killed: 'error',
};

/**
 * Web Studio → Split Tests. Thin L3 host over real `MJ: Split Tests`, `MJ: Split Test Variants`,
 * `MJ: Split Test Goals`, `MJ: Split Test Assignments`, `MJ: Split Test Snapshots` and
 * `MJ: Engagement Events`. Rows are loaded and analysed by `LoadSplitTestAnalyticsData` (latest
 * snapshots when present, otherwise computed live from assignments + human events) and rendered by
 * the reusable `<mj-split-test-analytics>` widget — both from `@memberjunction/ng-pages`.
 *
 * 🚨 SAFETY BOUNDARY 🚨 (full statement in split-tests-agent-context.ts) — agent tools are refresh /
 * select only. Pause, resume, promote and dropping / restoring an arm are confirmed, human-driven UI actions.
 */
@RegisterClass(BaseResourceComponent, 'SplitTestsResource')
@Component({
    standalone: false,
    selector: 'mj-split-tests-resource',
    templateUrl: './split-tests-resource.component.html',
    styleUrls: ['./split-tests-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SplitTestsResourceComponent extends BaseResourceComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly confirm = inject(MJConfirmService);

    public IsLoading = false;
    public IsSaving = false;
    public ErrorMessage: string | null = null;

    public Tests: MJSplitTestEntity[] = [];
    public SelectedTestID: string | null = null;
    public SelectedTest: MJSplitTestEntity | null = null;
    public TargetSlug: string | null = null;
    public Analytics: SplitTestAnalytics | null = null;
    /** Chart arrangement inside `<mj-split-test-analytics>` — persisted per user. */
    public ChartLayout: SplitTestChartLayout = DefaultSplitTestsPrefs().ChartLayout;
    /** Analytics panels the user collapsed — persisted per user. */
    public CollapsedPanels: SplitTestAnalyticsPanel[] = [];

    /** Restored `MJ: User Settings` prefs; `LastTestID` is only honoured when no `?test=` deep link is present. */
    private prefs: SplitTestsPrefs = DefaultSplitTestsPrefs();

    /** Stages query params delivered before the saved prefs are restored (see {@link PrefsRestoreGate}). */
    private readonly prefsGate = new PrefsRestoreGate();

    private pages: TargetPageRow[] = [];
    /** Bumped per test-list load; a stale list response is discarded. Independent of analytics loads. */
    private listLoadGeneration = 0;
    /** Bumped per selected-test analytics load; a stale analytics response is discarded. */
    private analyticsLoadGeneration = 0;
    /** True while the test list is in flight — a selection requested meanwhile is recorded, not loaded. */
    private isListLoading = false;
    private viewReady = false;

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.prefs = ReadUserJsonSetting(SPLIT_TESTS_PREFS_KEY, DefaultSplitTestsPrefs(), NormalizeSplitTestsPrefs);
        this.ChartLayout = this.prefs.ChartLayout;
        this.CollapsedPanels = [...this.prefs.CollapsedPanels];
        // Params delivered synchronously by super.ngOnInit() were staged; apply them over the restored prefs.
        this.SelectedTestID = this.prefsGate.Open(this.GetQueryParams())['test'] || null;
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    override ngOnDestroy(): void {
        super.ngOnDestroy();
        FlushPendingUserJsonSetting(SPLIT_TESTS_PREFS_KEY).catch((err) => LogError(`SplitTestsResource: flushing prefs failed: ${err}`));
    }

    ngAfterViewInit(): void {
        this.viewReady = true;
        this.registerAgentTools();
        this.publishAgentContext();
    }

    override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Split Tests';
    }

    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-flask';
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (!this.prefsGate.Accept(params)) return;
        const testID = params['test'] || null;
        if (testID) {
            if (!UUIDsEqual(testID, this.SelectedTestID)) {
                // While the list is loading, only record the request: the list load selects the latest one.
                this.SelectedTestID = testID;
                this.persistPrefs();
                if (!this.isListLoading) void this.selectTest(testID);
            }
            return;
        }
        if (this.isListLoading) return; // the list load resolves the default selection itself
        const defaultID = this.Tests.find((t) => t.Status === 'Running')?.ID ?? this.Tests[0]?.ID ?? null;
        if (defaultID && !UUIDsEqual(defaultID, this.SelectedTestID)) {
            void this.selectTest(defaultID);
        }
    }

    // ── View helpers ─────────────────────────────────────────────────────────────────────────

    public get TestOptions(): Array<{ ID: string; Name: string }> {
        return this.Tests.map((t) => ({ ID: t.ID, Name: t.Name }));
    }

    public get StatusVariant(): 'success' | 'warning' | 'info' | 'error' | 'default' {
        return this.SelectedTest ? STATUS_VARIANT[this.SelectedTest.Status] ?? 'default' : 'default';
    }

    public get CanTogglePause(): boolean {
        return this.SelectedTest?.Status === 'Running' || this.SelectedTest?.Status === 'Paused';
    }

    /** Arms can be dropped / restored only on a Running or Paused test while nothing is loading or saving. */
    public get CanManageVariants(): boolean {
        const status = this.SelectedTest?.Status;
        return !this.IsLoading && !this.IsSaving && (status === 'Running' || status === 'Paused');
    }

    public get CanPromote(): boolean {
        const status = this.SelectedTest?.Status;
        return !this.IsLoading && !!this.Analytics && !!this.SelectedTest && UUIDsEqual(this.Analytics.TestID, this.SelectedTest.ID)
            && !!this.Analytics.RecommendedWinner && (status === 'Running' || status === 'Paused');
    }

    public get BurnInLabel(): string {
        const a = this.Analytics;
        if (!a || !this.SelectedTest) return '';
        return a.InBurnIn ? `burn-in · ${a.MinExposedPerArm.toLocaleString()} / ${this.SelectedTest.MinSampleSizePerVariant.toLocaleString()} exposed per arm` : 'burn-in complete';
    }

    // ── Loading ──────────────────────────────────────────────────────────────────────────────

    /**
     * Loads the test list (and Page targets), then the selected test's rows. A selection requested
     * while the list is in flight (deep link, popstate) is recorded in `SelectedTestID` and honoured
     * once the list arrives — it never cancels the list load.
     */
    public async LoadData(): Promise<void> {
        const generation = ++this.listLoadGeneration;
        this.isListLoading = true;
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        const loaded = await this.loadTestList(generation);
        if (generation !== this.listLoadGeneration) return;
        this.isListLoading = false;
        if (loaded) {
            await this.selectTest(this.resolveInitialTestID());
            return;
        }
        this.finishLoading();
    }

    /** Reads the tests + Page targets; false (with `ErrorMessage` set) when the current load failed. */
    private async loadTestList(generation: number): Promise<boolean> {
        try {
            const p = this.ProviderToUse;
            const [tests, pages] = await RunView.FromMetadataProvider(p).RunViews(
                [
                    { EntityName: 'MJ: Split Tests', OrderBy: 'StartedAt DESC, Name', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Pages', Fields: ['ID', 'Slug', 'SplitTestID'], ExtraFilter: 'SplitTestID IS NOT NULL', ResultType: 'simple' },
                ],
                p.CurrentUser,
            );
            if (generation !== this.listLoadGeneration) return false;
            this.Tests = RowsOf<MJSplitTestEntity>(tests, 'MJ: Split Tests');
            this.pages = RowsOf<TargetPageRow>(pages, 'MJ: Pages');
            return true;
        } catch (err) {
            // A superseded list load's failure must not overwrite a newer load's state.
            if (generation === this.listLoadGeneration) this.fail(err);
            return false;
        }
    }

    private finishLoading(): void {
        this.IsLoading = false;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    /**
     * The deep-linked (or current) test when it exists, else the user's last viewed test when it
     * still exists, else the first Running test, else the first.
     */
    private resolveInitialTestID(): string | null {
        const find = (id: string | null) => (id ? this.Tests.find((t) => UUIDsEqual(t.ID, id)) : undefined);
        const test = find(this.SelectedTestID) ?? find(this.prefs.LastTestID) ?? this.Tests.find((t) => t.Status === 'Running') ?? this.Tests[0];
        return test?.ID ?? null;
    }

    public async OnTestSelected(value: unknown): Promise<void> {
        const testID = typeof value === 'string' && value ? value : null;
        if (!testID || UUIDsEqual(testID, this.SelectedTestID)) return;
        // Record the selection first: a synchronous OnQueryParamsChanged delivery from
        // UpdateQueryParams then sees it as current and does not start a duplicate load.
        this.SelectedTestID = testID;
        this.UpdateQueryParams({ test: testID });
        this.persistPrefs();
        if (!this.isListLoading) await this.selectTest(testID);
    }

    /** Two-way partner of `<mj-split-test-analytics [ChartLayout]>`; persists the choice. */
    public OnChartLayoutChange(layout: string): void {
        this.ChartLayout = NormalizeSplitTestLayout(layout, this.ChartLayout);
        this.persistPrefs();
        this.cdr.markForCheck();
    }

    /** Two-way partner of `<mj-split-test-analytics [CollapsedPanels]>`; persists the new set. */
    public OnCollapsedPanelsChange(panels: ReadonlyArray<string>): void {
        this.CollapsedPanels = NormalizeSplitTestPanels(panels);
        this.persistPrefs();
        this.cdr.markForCheck();
    }

    private persistPrefs(): void {
        if (!this.prefsGate.IsOpen) return; // never serialize a partially initialized state
        this.prefs = { LastTestID: this.SelectedTestID, ChartLayout: this.ChartLayout, CollapsedPanels: [...this.CollapsedPanels] };
        WriteUserJsonSettingDebounced(SPLIT_TESTS_PREFS_KEY, this.prefs);
    }

    private async selectTest(testID: string | null): Promise<void> {
        const generation = ++this.analyticsLoadGeneration;
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.loadTest(testID, generation);
        } catch (err) {
            // A superseded request's failure must not overwrite a newer selection's state.
            if (generation === this.analyticsLoadGeneration) this.fail(err);
        } finally {
            // A list reload started meanwhile owns IsLoading until it settles.
            if (generation === this.analyticsLoadGeneration && !this.isListLoading) this.finishLoading();
        }
    }

    /** Loads one test's variants, goals, assignments, snapshots and events, then recomputes. */
    private async loadTest(testID: string | null, generation: number): Promise<void> {
        this.SelectedTestID = testID;
        this.SelectedTest = testID ? (this.Tests.find((t) => UUIDsEqual(t.ID, testID)) ?? null) : null;
        this.clearAnalytics();
        if (!this.SelectedTest) {
            return;
        }
        const analytics = await LoadSplitTestAnalyticsData(this.ProviderToUse, this.SelectedTest);
        if (generation !== this.analyticsLoadGeneration) return;
        this.Analytics = analytics;
        this.TargetSlug = this.targetSlugFor(this.SelectedTest);
        this.ErrorMessage = null;
    }

    private targetSlugFor(test: MJSplitTestEntity): string {
        const page = test.TargetKind === 'Page' ? this.pages.find((pg) => UUIDsEqual(pg.SplitTestID ?? '', test.ID)) : undefined;
        return page ? `/${page.Slug}` : test.Slug;
    }

    private clearAnalytics(): void {
        this.Analytics = null;
        this.TargetSlug = null;
    }

    private fail(err: unknown): void {
        this.ErrorMessage = err instanceof Error ? err.message : String(err);
        LogError(`SplitTestsResource: ${this.ErrorMessage}`);
    }

    /** Opens the selected test's `MJ: Split Tests` record. */
    public OpenTestRecord(): void {
        if (this.SelectedTest) {
            this.navigationService.OpenEntityRecord('MJ: Split Tests', CompositeKey.FromID(this.SelectedTest.ID));
        }
    }

    // ── Lifecycle actions (confirmed, human-only) ───────────────────────────────────────────

    /** Pauses a Running test or resumes a Paused one, after a confirm. */
    public async TogglePause(): Promise<void> {
        const test = this.SelectedTest;
        if (!test || !this.CanTogglePause || this.IsLoading || this.IsSaving) return;
        const pausing = test.Status === 'Running';
        const ok = await this.confirm.Confirm({
            title: `${pausing ? 'Pause' : 'Resume'} ${test.Name}?`,
            message: pausing ? 'While paused, traffic falls back to the Control variant until you resume.' : 'Visitors will be assigned to variants again.',
            confirmText: pausing ? 'Pause' : 'Resume',
            type: pausing ? 'warning' : 'info',
        });
        if (!ok || this.IsLoading || this.SelectedTest !== test) return;
        await this.saveTest(test, () => {
            test.Status = pausing ? 'Paused' : 'Running';
        }, pausing ? 'Test paused.' : 'Test resumed.');
    }

    /** Promotes the recommended winner (sets `WinnerVariantID`, `Status = 'Promoted'`), after a confirm. */
    public async PromoteWinner(): Promise<void> {
        const test = this.SelectedTest;
        const analytics = this.Analytics;
        const winner = analytics?.RecommendedWinner;
        if (!test || !analytics || !winner || !UUIDsEqual(analytics.TestID, test.ID) || !this.CanPromote || this.IsLoading || this.IsSaving) return;
        const ok = await this.confirm.Confirm({
            title: `Promote ${winner.VariantKey} · ${winner.Name}?`,
            message: `Every visitor will see variant ${winner.VariantKey}. P(best) is ${FormatPercent(winner.ProbBeatBest)}.`,
            detail: analytics.InBurnIn ? `Warning: the test is still in burn-in (${this.BurnInLabel}).` : undefined,
            confirmText: `Promote ${winner.VariantKey}`,
        });
        if (!ok || this.IsLoading || this.SelectedTest !== test || this.Analytics !== analytics) return;
        await this.saveTest(test, () => {
            test.WinnerVariantID = winner.VariantID;
            test.Status = 'Promoted';
            test.EndedAt = new Date();
        }, `Promoted variant ${winner.VariantKey}.`);
    }

    /** Applies a mutation and saves; reverts the in-memory change when the save fails. */
    private async saveTest(test: MJSplitTestEntity, mutate: () => void, successMessage: string): Promise<void> {
        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            mutate();
            if (await test.Save()) {
                MJNotificationService.Instance.CreateSimpleNotification(successMessage, 'success', 3000);
            } else {
                test.Revert();
                MJNotificationService.Instance.CreateSimpleNotification(test.LatestResult?.CompleteMessage || 'Saving the split test failed.', 'error', 5000);
            }
        } catch (err) {
            test.Revert();
            MJNotificationService.Instance.CreateSimpleNotification(`Saving the split test failed: ${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
        } finally {
            this.IsSaving = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    // ── Arm management: Drop / Restore (confirmed, human-only) ──────────────────────────────

    /** Drops an active arm (weight → 0, redistributed across the remaining active arms), after a confirm. */
    public async OnDropVariant(variantID: string): Promise<void> {
        const test = this.SelectedTest;
        if (!test || !this.CanManageVariants) return;
        const arm = this.armMetricsOf(variantID);
        const label = this.armLabel(arm, variantID);
        const ok = await this.confirm.Confirm({
            title: `Drop ${label}?`,
            message: 'The arm stops receiving new assignments and its weight is redistributed proportionally across the remaining active arms. Visitors already assigned to it keep seeing it.',
            detail: arm?.ProbBeatBest != null ? `Its current P(best) is ${FormatPercent(arm.ProbBeatBest)}. You can restore it later.` : 'You can restore it later.',
            confirmText: 'Drop arm',
            type: 'warning',
        });
        if (!ok || !this.isStillManaging(test)) return;
        await this.applyVariantPlans(test, (variants) => ComputeDropVariantUpdates(variants, variantID, new Date(), arm?.ProbBeatBest ?? null), `Dropped ${label}.`);
    }

    /** Restores an eliminated arm to its previous weight (survivors scaled down to keep the total), after a confirm. */
    public async OnRestoreVariant(variantID: string): Promise<void> {
        const test = this.SelectedTest;
        if (!test || !this.CanManageVariants) return;
        const label = this.armLabel(this.armMetricsOf(variantID), variantID);
        const ok = await this.confirm.Confirm({
            title: `Restore ${label}?`,
            message: 'The arm receives traffic again at its previous weight; the other active arms are scaled down proportionally.',
            confirmText: 'Restore arm',
            type: 'info',
        });
        if (!ok || !this.isStillManaging(test)) return;
        await this.applyVariantPlans(test, (variants) => ComputeRestoreVariantUpdates(variants, variantID), `Restored ${label}.`);
    }

    /** The currently displayed metrics of an arm, when the loaded analytics belong to the selected test. */
    private armMetricsOf(variantID: string): VariantMetrics | null {
        const a = this.Analytics;
        if (!a || !this.SelectedTest || !UUIDsEqual(a.TestID, this.SelectedTest.ID)) return null;
        return a.Variants.find((v) => UUIDsEqual(v.VariantID, variantID)) ?? null;
    }

    private armLabel(arm: VariantMetrics | null, variantID: string): string {
        return arm ? `${arm.VariantKey} · ${arm.Name}` : `variant ${variantID}`;
    }

    /** True when the user's confirm still applies: same test selected and nothing loading / saving meanwhile. */
    private isStillManaging(test: MJSplitTestEntity): boolean {
        return this.SelectedTest === test && this.CanManageVariants;
    }

    /** Loads the test's variants, computes the plans, saves them, notifies, and reloads the test's analytics. */
    private async applyVariantPlans(test: MJSplitTestEntity, planner: VariantPlanner, successMessage: string): Promise<void> {
        this.IsSaving = true;
        this.cdr.markForCheck();
        let attempted = false;
        try {
            const variants = await this.loadVariantEntities(test.ID);
            const plans = planner(variants);
            attempted = true;
            const failure = await this.saveVariantPlans(variants, plans);
            if (failure) {
                MJNotificationService.Instance.CreateSimpleNotification(`Updating the split test arms failed: ${failure}`, 'error', 5000);
            } else {
                MJNotificationService.Instance.CreateSimpleNotification(successMessage, 'success', 3000);
            }
        } catch (err) {
            MJNotificationService.Instance.CreateSimpleNotification(`Updating the split test arms failed: ${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
        // Reload after any write attempt so the table reflects what the database now holds.
        if (attempted && this.SelectedTest === test) await this.selectTest(test.ID);
    }

    /** Every `MJ: Split Test Variants` row of a test as entity objects (for mutation). */
    private async loadVariantEntities(testID: string): Promise<MJSplitTestVariantEntity[]> {
        const p = this.ProviderToUse;
        const result = await RunView.FromMetadataProvider(p).RunView<MJSplitTestVariantEntity>(
            { EntityName: 'MJ: Split Test Variants', ExtraFilter: `SplitTestID='${EscapeSQLString(testID)}'`, OrderBy: 'VariantKey', ResultType: 'entity_object' },
            p.CurrentUser,
        );
        if (!result.Success) {
            throw new Error(`Loading the test's variants failed: ${result.ErrorMessage || 'no result returned'}`);
        }
        return result.Results ?? [];
    }

    /**
     * Applies every plan to its entity and commits them ATOMICALLY in one transaction group, so a
     * drop / restore never leaves a partially redistributed budget. On any failure (an enrolment
     * refusal or a rolled-back submit) every mutated entity is reverted; returns the failure
     * message, or null when the whole group committed.
     */
    private async saveVariantPlans(variants: MJSplitTestVariantEntity[], plans: VariantMutationPlan[]): Promise<string | null> {
        const byID = IndexByUUID(variants);
        const entities = plans.map((plan) => {
            const entity = byID.Get(plan.VariantID);
            if (!entity) throw new Error(`Variant ${plan.VariantID} was not found.`);
            applyVariantPlan(entity, plan);
            return entity;
        });
        const failure = await this.submitVariantsAtomically(entities);
        if (failure) {
            entities.forEach((e) => e.Revert());
        }
        return failure;
    }

    /**
     * Enrols each entity in one transaction group and submits it. Inside a group `Save()` only
     * enrols the row (the write is deferred to `Submit()`), so a `false` there is a client-side
     * refusal — the group is then never submitted and nothing is written.
     */
    private async submitVariantsAtomically(entities: MJSplitTestVariantEntity[]): Promise<string | null> {
        try {
            const tg = await this.ProviderToUse.CreateTransactionGroup();
            const refusals: string[] = [];
            for (const entity of entities) {
                entity.TransactionGroup = tg;
                if (!(await entity.Save())) {
                    refusals.push(entity.LatestResult?.CompleteMessage ?? 'unknown error');
                }
            }
            if (refusals.length > 0) {
                return refusals.join('; ');
            }
            if (await tg.Submit()) {
                return null;
            }
            const reasons = entities.map((e) => e.LatestResult?.CompleteMessage).filter((m): m is string => !!m);
            return reasons.length > 0 ? reasons.join('; ') : 'The change was rolled back; no arm was updated.';
        } catch (err) {
            return err instanceof Error ? err.message : String(err);
        }
    }

    // ── Agent context + tools (read-only — see SAFETY BOUNDARY) ─────────────────────────────

    private publishAgentContext(): void {
        if (!this.viewReady) return;
        this.navigationService.SetAgentContext(
            this,
            BuildSplitTestsAgentContext({ Tests: this.Tests, SelectedTest: this.SelectedTest, Analytics: this.Analytics, IsLoading: this.IsLoading }),
        );
    }

    // SAFETY BOUNDARY: refresh / select only. Pause, resume, promote and kill are NOT exposed.
    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            { Name: 'RefreshSplitTests', Description: 'Reload split tests and recompute the selected test statistics.', ParameterSchema: { type: 'object', properties: {} }, Handler: async () => this.handleRefresh() },
            {
                Name: 'SelectSplitTest',
                Description: 'Show a split test by ID, slug or name (partial, case-insensitive name match accepted).',
                ParameterSchema: { type: 'object', properties: { test: { type: 'string', description: 'Split test ID, slug or name.' } }, required: ['test'] },
                Handler: async (params) => this.handleSelect(params),
            },
        ]);
    }

    private async handleRefresh(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        await this.LoadData();
        return this.ErrorMessage ? { Success: false, ErrorMessage: this.ErrorMessage } : { Success: true, Data: { TestCount: this.Tests.length } };
    }

    private async handleSelect(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateStringParam(params['test'], 'test');
        if (!check.ok) return check.result;
        const rows: NamedAgentRow[] = this.Tests.map((t) => ({ ID: t.ID, Name: t.Name, Keys: [t.Slug] }));
        const resolved = ResolveNamedRow(rows, check.value, 'split test');
        if (!resolved.Ok) return { Success: false, ErrorMessage: resolved.Error };
        await this.OnTestSelected(resolved.Row.ID);
        return { Success: true, Data: { TestID: resolved.Row.ID, TestName: resolved.Row.Name } };
    }
}

/** Writes one plan's weight (and configuration, when it changed) onto its entity. */
function applyVariantPlan(entity: MJSplitTestVariantEntity, plan: VariantMutationPlan): void {
    entity.TrafficWeight = plan.TrafficWeight;
    if (plan.ConfigurationChanged) {
        entity.Configuration = plan.Configuration ?? null;
    }
}

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadSplitTestsResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
