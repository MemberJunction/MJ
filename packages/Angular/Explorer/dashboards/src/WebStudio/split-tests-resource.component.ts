import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { LogError, RunView } from '@memberjunction/core';
import {
    MJPageEntity,
    MJSplitTestEntity,
    MJSplitTestGoalEntity,
    MJSplitTestSnapshotEntity,
    MJSplitTestVariantEntity,
    ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildSplitTestsAgentContext } from './split-tests-agent-context';
import { ComputeSplitTestAnalytics, EngagementEventRow, SplitTestAnalytics, SplitTestAssignmentRow } from './split-tests-analytics';
import { BuildIntervalChart, BuildLineChart, FormatPercent, IntervalChartGeometry, LineChartGeometry } from './split-tests-charts';
import { NamedAgentRow, ResolveNamedRow } from './web-studio-agent-helpers';
import { LoadAllWithKeyset, RowsOf } from './web-studio-data';

/** Page projection used to show a Page-target test's slug. */
type TargetPageRow = Pick<MJPageEntity, 'ID' | 'Slug' | 'SplitTestID'>;

/** Event fields the analytics reads (a `simple` projection — events can number in the thousands). */
const EVENT_FIELDS: Array<keyof EngagementEventRow> = ['ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntityID', 'SourceRecordID', 'SplitTestID', 'SplitTestVariantID', 'IsMachineEvent', 'OccurredAt'];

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
 * `MJ: Engagement Events`. All statistics come from the pure `split-tests-analytics` module (latest
 * snapshots when present, otherwise computed live from assignments + human events).
 *
 * 🚨 SAFETY BOUNDARY 🚨 (full statement in split-tests-agent-context.ts) — agent tools are refresh /
 * select only. Pause, resume and promote are confirmed, human-driven UI actions.
 */
@RegisterClass(BaseResourceComponent, 'SplitTestsResource')
@Component({
    standalone: false,
    selector: 'mj-split-tests-resource',
    templateUrl: './split-tests-resource.component.html',
    styleUrls: ['./split-tests-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SplitTestsResourceComponent extends BaseResourceComponent implements AfterViewInit {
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
    public LineChart: LineChartGeometry | null = null;
    public IntervalChart: IntervalChartGeometry | null = null;

    private pages: TargetPageRow[] = [];
    private loadGeneration = 0;
    private viewReady = false;

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.SelectedTestID = this.GetQueryParams()['test'] || null;
        await this.LoadData();
        this.NotifyLoadComplete();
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
        const testID = params['test'] || null;
        if (testID) {
            if (!UUIDsEqual(testID, this.SelectedTestID)) {
                void this.selectTest(testID);
            }
            return;
        }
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

    public get CanPromote(): boolean {
        const status = this.SelectedTest?.Status;
        return !this.IsLoading && !!this.Analytics && !!this.SelectedTest && UUIDsEqual(this.Analytics.TestID, this.SelectedTest.ID)
            && !!this.Analytics.RecommendedWinner && (status === 'Running' || status === 'Paused');
    }

    public IsRecommendedWinner(variant: { VariantID: string }): boolean {
        return !!this.Analytics?.RecommendedWinner && UUIDsEqual(this.Analytics.RecommendedWinner.VariantID, variant.VariantID);
    }

    public get BurnInLabel(): string {
        const a = this.Analytics;
        if (!a || !this.SelectedTest) return '';
        return a.InBurnIn ? `burn-in · ${a.MinExposedPerArm.toLocaleString()} / ${this.SelectedTest.MinSampleSizePerVariant.toLocaleString()} exposed per arm` : 'burn-in complete';
    }

    public Percent(value: number | null | undefined, digits = 1): string {
        return FormatPercent(value, digits);
    }

    public Lift(value: number | null): string {
        if (value == null) return '—';
        const pct = (value * 100).toFixed(1);
        return `${value >= 0 ? '+' : ''}${pct}%`;
    }

    // ── Loading ──────────────────────────────────────────────────────────────────────────────

    /** Loads the test list (and Page targets), then the selected test's rows. */
    public async LoadData(): Promise<void> {
        const generation = ++this.loadGeneration;
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const p = this.ProviderToUse;
            const [tests, pages] = await RunView.FromMetadataProvider(p).RunViews(
                [
                    { EntityName: 'MJ: Split Tests', OrderBy: 'StartedAt DESC, Name', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Pages', Fields: ['ID', 'Slug', 'SplitTestID'], ExtraFilter: 'SplitTestID IS NOT NULL', ResultType: 'simple' },
                ],
                p.CurrentUser,
            );
            if (generation !== this.loadGeneration) return;
            this.Tests = RowsOf<MJSplitTestEntity>(tests, 'MJ: Split Tests');
            this.pages = RowsOf<TargetPageRow>(pages, 'MJ: Pages');
            await this.loadTest(this.resolveInitialTestID(), generation);
        } catch (err) {
            this.fail(err);
        } finally {
            if (generation === this.loadGeneration) {
                this.IsLoading = false;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    /** The requested test when it exists, else the first Running test, else the first. */
    private resolveInitialTestID(): string | null {
        const requested = this.SelectedTestID ? this.Tests.find((t) => UUIDsEqual(t.ID, this.SelectedTestID)) : undefined;
        return (requested ?? this.Tests.find((t) => t.Status === 'Running') ?? this.Tests[0])?.ID ?? null;
    }

    public async OnTestSelected(value: unknown): Promise<void> {
        const testID = typeof value === 'string' && value ? value : null;
        if (!testID || UUIDsEqual(testID, this.SelectedTestID)) return;
        this.UpdateQueryParams({ test: testID });
        await this.selectTest(testID);
    }

    private async selectTest(testID: string): Promise<void> {
        const generation = ++this.loadGeneration;
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.loadTest(testID, generation);
        } catch (err) {
            this.fail(err);
        } finally {
            if (generation === this.loadGeneration) {
                this.IsLoading = false;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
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
        const filter = `SplitTestID='${EscapeSQLString(this.SelectedTest.ID)}'`;
        const p = this.ProviderToUse;
        const [[variants, goals, snapshots], assignmentRows, eventRows] = await Promise.all([
            RunView.FromMetadataProvider(p).RunViews(
                [
                    { EntityName: 'MJ: Split Test Variants', ExtraFilter: filter, OrderBy: 'VariantKey', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Split Test Goals', ExtraFilter: filter, OrderBy: 'Name', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Split Test Snapshots', ExtraFilter: filter, OrderBy: 'SnapshotAt DESC', ResultType: 'entity_object' },
                ],
                p.CurrentUser,
            ),
            LoadAllWithKeyset<SplitTestAssignmentRow>(p, {
                EntityName: 'MJ: Split Test Assignments',
                ExtraFilter: filter,
                Fields: ['ID', 'SplitTestID', 'SplitTestVariantID', 'VisitorID', 'PromotedFromVisitorID', 'SubjectKey', 'AssignedAt', 'FirstExposedAt', 'ExposureCount'],
                ResultType: 'simple',
            }),
            LoadAllWithKeyset<EngagementEventRow>(p, {
                EntityName: 'MJ: Engagement Events',
                ExtraFilter: filter,
                Fields: EVENT_FIELDS,
                ResultType: 'simple',
            }),
        ]);
        if (generation !== this.loadGeneration) return;
        this.Analytics = ComputeSplitTestAnalytics({
            Test: this.SelectedTest,
            Variants: RowsOf<MJSplitTestVariantEntity>(variants, 'MJ: Split Test Variants'),
            Goals: RowsOf<MJSplitTestGoalEntity>(goals, 'MJ: Split Test Goals'),
            Assignments: assignmentRows,
            Snapshots: RowsOf<MJSplitTestSnapshotEntity>(snapshots, 'MJ: Split Test Snapshots'),
            Events: eventRows,
            Now: new Date(),
        });
        this.LineChart = BuildLineChart(this.Analytics.Series);
        this.IntervalChart = BuildIntervalChart(this.Analytics.Variants);
        this.TargetSlug = this.targetSlugFor(this.SelectedTest);
        this.ErrorMessage = null;
    }

    private targetSlugFor(test: MJSplitTestEntity): string {
        const page = test.TargetKind === 'Page' ? this.pages.find((pg) => UUIDsEqual(pg.SplitTestID ?? '', test.ID)) : undefined;
        return page ? `/${page.Slug}` : test.Slug;
    }

    private clearAnalytics(): void {
        this.Analytics = null;
        this.LineChart = null;
        this.IntervalChart = null;
        this.TargetSlug = null;
    }

    private fail(err: unknown): void {
        this.ErrorMessage = err instanceof Error ? err.message : String(err);
        LogError(`SplitTestsResource: ${this.ErrorMessage}`);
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

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadSplitTestsResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
