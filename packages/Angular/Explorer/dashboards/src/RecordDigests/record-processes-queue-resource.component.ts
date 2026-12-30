import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnInit,
    inject,
} from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    RecordProcessCancelRunOperation,
    MJProcessRunEntity,
    MJProcessScheduleStateEntity,
    MJRecordProcessEntity,
    RecordProcessPauseRunOperation,
    RecordProcessResumeRunOperation,
    type ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type QueueSchedulePolicyRow,
    type QueueSurfaceData,
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** Entity-derived WorkType union (`MJRecordProcessEntity['WorkType']`) — never hand-copied. */
export type RecordProcessWorkType = MJRecordProcessEntity['WorkType'];

/** Filter state supporting `'All'` or any of the 8 `RecordProcess.WorkType` values. */
export type RecordProcessWorkTypeFilter = 'All' | RecordProcessWorkType;

/** All 8 canonical `RecordProcess.WorkType` values in display order. */
export const ALL_RECORD_PROCESS_WORK_TYPES: ReadonlyArray<RecordProcessWorkType> = [
    'Action',
    'Agent',
    'Clone',
    'FieldRules',
    'Infer',
    'ML Model',
    'Pipeline Stage',
    'Record Digest',
];

const MAX_AGENT_CONTEXT_PROCESSES = 25; // Cap published agent-context process summary list
const MAX_SELECTED_PROCESS_RUNS = 25; // Per-process recent run history window
const MAX_SCHEDULE_STATE_SLOTS = 96; // Complete spread schedule window (up to quarterly 92-day spread)
const MAX_POLICY_TABLE_ROWS = 12; // Policy overview table rows rendered alongside histogram
const SPREAD_SCHEDULE_MODES = new Set([
    'Evenly Spread Weekly',
    'Evenly Spread Monthly',
    'Evenly Spread Quarterly',
]);

/**
 * Maps live `MJProcessRunEntity['Status']` directly without collapsing Failed or Pending into Running.
 * When no run exists for a process, returns `'Idle'` (never `'Completed'`).
 */
export function MapProcessRunStatus(
    status: MJProcessRunEntity['Status'] | string | null | undefined,
): QueueSurfaceData['RunStatus'] {
    switch (status) {
        case 'Pending':
            return 'Pending';
        case 'Running':
            return 'Running';
        case 'Paused':
            return 'Paused';
        case 'Completed':
            return 'Completed';
        case 'Failed':
            return 'Failed';
        case 'Cancelled':
            return 'Cancelled';
        default:
            return 'Idle';
    }
}

function resolveSpreadBadgeTone(mode: string | null | undefined): QueueSchedulePolicyRow['SpreadBadgeTone'] {
    switch (mode) {
        case 'Evenly Spread Monthly':
            return 'success';
        case 'Evenly Spread Weekly':
            return 'info';
        case 'LastDay':
            return 'violet';
        case 'Evenly Spread Quarterly':
        case 'Cron':
        default:
            return 'neutral';
    }
}

function buildEmptyQueueState(): RecordDigestWorkspaceState {
    return {
        ActiveTab: 'queue',
        Dossier: {
            EntityName: '',
            RecordID: '',
            DisplayName: '',
            Initials: '',
            Subtitle: '',
            SelectedDigestTypeKey: '',
            DigestTypes: [],
            Versions: [],
            SelectedVersionNumber: 1,
            ViewerAccessMode: 'full',
            ShowDiff: false,
            SelectedCitationNumber: 1,
            Citations: [],
            PendingDisambiguations: [],
            RefreshProgressPct: null,
            RefreshStageText: null,
        },
        Studio: {
            DisplayName: '',
            TypeKey: '',
            OwnerApp: '',
            TargetEntityName: '',
            Status: 'Draft',
            Revision: 1,
            MaxCostUSD: 0,
            MaxDurationSeconds: 0,
            MaxDepth: 0,
            MaxRecords: 0,
            TargetWords: 0,
            AudienceLabel: '',
            Sources: [],
            EditedSourceKeys: [],
            UninstalledApps: [],
            ShowDemoControls: false,
        },
        Queue: {
            ProcessName: '',
            ExecutionMode: 'Queue',
            RunStatus: 'Idle',
            ControlGeneration: 0,
            ScopeLabel: '',
            ScheduleLabel: '',
            MissedRunPolicy: 'Skip',
            ProcessedCount: 0,
            TotalCount: 0,
            DailySlotAverage: 0,
            UnchangedSkippedCount: 0,
            EstimatedSavingsUSD: 0,
            EstimatedSavingsLabel: null,
            SettledCostUSD: 0,
            ReservedCostUSD: 0,
            CostCapUSD: 0,
            ActiveWorkerCount: 0,
            WorkerMetricLabel: '—',
            HealthSubLabel: 'No runs recorded',
            RetriedCount: 0,
            ReviewHoldCount: 0,
            ActiveSlotIndex: 0,
            SlotHistogram: [],
            SchedulePolicies: [],
        },
    };
}

/**
 * Admin -> `System & Dev` -> `Record Processes` (`RecordProcessesQueueResource`).
 *
 * 100% generic durable Work Queue & Spread-Schedule dashboard across ALL 8 `RecordProcess.WorkType`
 * workloads (`Action`, `Agent`, `Clone`, `FieldRules`, `Infer`, `ML Model`, `Pipeline Stage`,
 * `Record Digest`), mounted inside `AdminSystemDevComponent` under `Governance & Schema` next to
 * `Execution Limits`.
 *
 * - Supports `?workType=` and `?processId=` query-param round-trip (deep-linked from Knowledge Hub
 *   `Digests` and `Feature Pipelines`) without losing pending selection before hydration.
 * - Queries `MJ: Process Runs` and `MJ: Process Schedule States` scoped directly to the selected
 *   `RecordProcessID` so high-volume unrelated processes never truncate history or histograms.
 * - Hydrates slot counts from schedule states or linked `ProcessRun` progress, and renders an honest
 *   empty histogram state when no spread schedule exists (never fabricates fake 30-day bars for Cron).
 * - Preserves every real `MJProcessRunEntity['Status']` (`Pending`, `Running`, `Paused`, `Completed`,
 *   `Failed`, `Cancelled`, plus `Idle` when no run exists) and reloads authoritative DB state after
 *   every Pause/Resume/Cancel control action.
 */
@RegisterClass(BaseResourceComponent, 'RecordProcessesQueueResource')
@Component({
    standalone: false,
    selector: 'mj-record-processes-queue-resource',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-record-processes-queue-resource',
        style: 'display:block;width:100%;height:100%;min-height:0;',
    },
    template: `
        <mj-page-header-interior
            Title="Record Processes"
            Subtitle="Durable work-queue runs, evenly-spread schedule slot distributions, cost caps, and pause/resume/cancel controls across all 8 WorkType workloads">
            <div actions>
                <mj-refresh-button [Loading]="IsLoading" (Clicked)="RefreshData()"></mj-refresh-button>
                @if (SelectedProcessId) {
                    <button type="button" mjButton variant="secondary" size="sm" (click)="OpenSelectedProcessRecord()">
                        <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                        Open Process
                    </button>
                }
            </div>
            <div toolbar>
                <div class="rpq-toolbar-row">
                    <div class="rpq-control-group">
                        <label class="rpq-label" for="rpq-worktype-filter">Work Type</label>
                        <select
                            id="rpq-worktype-filter"
                            class="rpq-select"
                            [value]="SelectedWorkType"
                            (change)="OnWorkTypeFilterEvent($event)">
                            <option value="All" [selected]="SelectedWorkType === 'All'">All Work Types ({{ AllProcesses.length }})</option>
                            @for (wt of WorkTypeOptions; track wt) {
                                <option [value]="wt" [selected]="SelectedWorkType === wt">{{ wt }} ({{ CountByWorkType(wt) }})</option>
                            }
                        </select>
                    </div>

                    <div class="rpq-control-group">
                        <label class="rpq-label" for="rpq-process-picker">Process</label>
                        <select
                            id="rpq-process-picker"
                            class="rpq-select rpq-select--process"
                            [value]="SelectedProcessId ?? ''"
                            [disabled]="FilteredProcesses.length === 0"
                            (change)="OnProcessSelectEvent($event)">
                            @if (FilteredProcesses.length === 0) {
                                <option value="">No processes for {{ SelectedWorkType }}</option>
                            } @else {
                                @for (proc of FilteredProcesses; track proc.ID) {
                                    <option [value]="proc.ID" [selected]="IsSelectedProcess(proc.ID)">{{ proc.Name }} · {{ proc.WorkType }} ({{ proc.ExecutionMode }})</option>
                                }
                            }
                        </select>
                    </div>

                    <span class="rpq-count-pill">
                        {{ FilteredProcesses.length }} of {{ AllProcesses.length }} processes
                    </span>
                </div>
            </div>
        </mj-page-header-interior>

        <mj-page-body-interior>
            @if (StatusBanner) {
                <div class="rpq-banner" [class.rpq-banner--error]="StatusBannerTone === 'error'">
                    {{ StatusBanner }}
                </div>
            }

            @if (IsLoading && !HasLoadedOnce) {
                <div class="rpq-state-card">
                    <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                    <span>Loading durable Record Processes…</span>
                </div>
            } @else if (LoadError) {
                <div class="rpq-state-card rpq-state-card--error" role="alert">
                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                    <span>{{ LoadError }}</span>
                    <button type="button" mjButton variant="primary" size="sm" (click)="RefreshData()">
                        Retry
                    </button>
                </div>
            } @else if (FilteredProcesses.length === 0) {
                <div class="rpq-state-card">
                    <i class="fa-solid fa-bars-progress" aria-hidden="true"></i>
                    <span>No Record Processes found{{ SelectedWorkType === 'All' ? '.' : ' for Work Type "' + SelectedWorkType + '".' }}</span>
                </div>
            } @else {
                <mj-record-digest-workspace
                    [State]="WorkspaceState"
                    [ActiveTab]="'queue'"
                    [HideSubnav]="true"
                    [Mode]="'live'"
                    (QueueControlRequested)="OnQueueControl($event.Action)">
                </mj-record-digest-workspace>
            }
        </mj-page-body-interior>
    `,
    styleUrls: ['./record-processes-queue-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordProcessesQueueResourceComponent extends BaseResourceComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);

    public readonly WorkTypeOptions = ALL_RECORD_PROCESS_WORK_TYPES;
    public WorkspaceState: RecordDigestWorkspaceState = buildEmptyQueueState();

    public AllProcesses: MJRecordProcessEntity[] = [];
    public FilteredProcesses: MJRecordProcessEntity[] = [];
    public SelectedWorkType: RecordProcessWorkTypeFilter = 'All';
    public SelectedProcessId: string | null = null;
    public IsLoading = false;
    public HasLoadedOnce = false;
    public LoadError: string | null = null;
    public StatusBanner: string | null = null;
    public StatusBannerTone: 'info' | 'error' = 'info';

    private activeProcessRunEntity: MJProcessRunEntity | null = null;
    private selectedProcessRuns: MJProcessRunEntity[] = [];
    private selectedProcessStates: MJProcessScheduleStateEntity[] = [];
    private requestedWorkType: RecordProcessWorkTypeFilter | null = null;
    private requestedProcessId: string | null = null;
    private hasLiveQueryParams = false;
    private loadGeneration = 0;
    private detailGeneration = 0;

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const cfg = (this.Data?.Configuration ?? {}) as Record<string, unknown>;
        const restoredQp = this.GetQueryParams();
        if (!this.hasLiveQueryParams) {
            const rawWt = restoredQp['workType'] || (typeof cfg['workType'] === 'string' ? cfg['workType'] : '');
            const rawPid = restoredQp['processId'] || (typeof cfg['processId'] === 'string' ? cfg['processId'] : '');
            if (rawWt.trim()) {
                this.requestedWorkType = this.parseWorkTypeFilter(rawWt);
            }
            if (rawPid.trim()) {
                this.requestedProcessId = rawPid.trim();
            }
        }
        this.registerQueueAgentTools();
        await this.RefreshData();
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.hasLiveQueryParams = true;
        this.requestedWorkType = params['workType'] ? this.parseWorkTypeFilter(params['workType']) : 'All';
        this.requestedProcessId = params['processId']?.trim() || null;

        if (!this.HasLoadedOnce) {
            return;
        }
        void this.applyFilterAndSelection(this.requestedWorkType ?? 'All', this.requestedProcessId, false);
    }

    public IsSelectedProcess(processId: string): boolean {
        return UUIDsEqual(processId, this.SelectedProcessId);
    }

    public CountByWorkType(workType: RecordProcessWorkType): number {
        return this.AllProcesses.filter((p) => p.WorkType === workType).length;
    }

    public OnWorkTypeFilterEvent(event: Event): void {
        const val = (event.target as HTMLSelectElement | null)?.value ?? 'All';
        const nextFilter = this.parseWorkTypeFilter(val);
        this.requestedWorkType = nextFilter;
        this.requestedProcessId = null;
        void this.applyFilterAndSelection(nextFilter, null, true);
    }

    public OnProcessSelectEvent(event: Event): void {
        const val = (event.target as HTMLSelectElement | null)?.value ?? '';
        if (val) {
            this.requestedProcessId = val;
            void this.applyFilterAndSelection(this.SelectedWorkType, val, true);
        }
    }

    public OpenSelectedProcessRecord(): void {
        if (!this.SelectedProcessId || !this.navigationService) {
            return;
        }
        this.navigationService.OpenEntityRecord('MJ: Record Processes', CompositeKey.FromID(this.SelectedProcessId));
    }

    public async RefreshData(): Promise<void> {
        const gen = ++this.loadGeneration;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const procsRes = await rv.RunView<MJRecordProcessEntity>({
                EntityName: 'MJ: Record Processes',
                OrderBy: 'Name ASC',
                ResultType: 'entity_object',
            });
            if (gen !== this.loadGeneration) {
                return;
            }
            if (!procsRes.Success) {
                throw new Error(procsRes.ErrorMessage || 'Failed to load Record Processes.');
            }
            this.AllProcesses = procsRes.Results ?? [];
            this.HasLoadedOnce = true;

            const desiredWorkType = this.requestedWorkType ?? this.SelectedWorkType;
            const desiredProcessId = this.requestedProcessId ?? this.SelectedProcessId;
            await this.applyFilterAndSelection(desiredWorkType, desiredProcessId, false);
        } catch (err) {
            if (gen !== this.loadGeneration) {
                return;
            }
            this.AllProcesses = [];
            this.FilteredProcesses = [];
            this.SelectedProcessId = null;
            this.activeProcessRunEntity = null;
            this.selectedProcessRuns = [];
            this.selectedProcessStates = [];
            this.WorkspaceState = buildEmptyQueueState();
            this.LoadError = err instanceof Error ? err.message : String(err);
            this.publishQueueAgentContext();
        } finally {
            if (gen === this.loadGeneration) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    public async OnQueueControl(action: 'Resume' | 'Pause' | 'Cancel'): Promise<void> {
        const run = this.activeProcessRunEntity;
        const processId = this.SelectedProcessId;
        if (!run || !processId || !UUIDsEqual(run.RecordProcessID, processId)) {
            this.setBanner('No active ProcessRun is loaded for the selected Record Process.', 'error');
            return;
        }
        const runId = run.ID;
        const prevStatus = run.Status;
        const prevIntent = run.ControlIntent;
        const prevGen = Number(run.ControlGeneration ?? 0);
        try {
            const res =
                action === 'Pause'
                    ? await new RecordProcessPauseRunOperation().Execute({ processRunID: runId }, { provider: this.ProviderToUse })
                    : action === 'Resume'
                        ? await new RecordProcessResumeRunOperation().Execute({ processRunID: runId }, { provider: this.ProviderToUse })
                        : await new RecordProcessCancelRunOperation().Execute({ processRunID: runId }, { provider: this.ProviderToUse });

            if (!res.Success) {
                throw new Error(res.ErrorMessage || `Control action '${action}' failed.`);
            }
            // H14: If the operator switched to another process while this control call was in flight,
            // do NOT invoke loadSelectedProcessDetails(oldProcessId) or clobber the newly selected process banner!
            if (!UUIDsEqual(this.SelectedProcessId, processId)) {
                return;
            }

            // H19: Reload the EXACT controlled ProcessRun by ID alongside process details to distinguish transition vs no-op
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const exactRes = await rv.RunView<MJProcessRunEntity>({
                EntityName: 'MJ: Process Runs',
                ExtraFilter: `ID = '${EscapeSQLString(runId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            });
            if (!UUIDsEqual(this.SelectedProcessId, processId)) {
                return;
            }
            const reloadedRun = exactRes.Success && exactRes.Results?.length ? exactRes.Results[0] : null;
            await this.loadSelectedProcessDetails(processId);
            if (!UUIDsEqual(this.SelectedProcessId, processId)) {
                return;
            }

            const authStatus = reloadedRun?.Status ?? res.Output?.status ?? prevStatus;
            const authIntent = reloadedRun?.ControlIntent ?? prevIntent;
            const authGen = Number(reloadedRun?.ControlGeneration ?? prevGen);
            const changed = authStatus !== prevStatus || authIntent !== prevIntent || authGen !== prevGen;
            this.setBanner(
                changed
                    ? `Dispatched '${action}' — run status is now ${authStatus} (Intent: ${authIntent}, Gen ${authGen}).`
                    : `No-op for '${action}' — run remains ${authStatus} (Intent: ${authIntent}, Gen ${authGen}).`,
                'info',
            );
        } catch (err) {
            if (UUIDsEqual(this.SelectedProcessId, processId)) {
                this.setBanner(err instanceof Error ? err.message : String(err), 'error');
            }
        }
    }

    private parseWorkTypeFilter(raw: string | null | undefined): RecordProcessWorkTypeFilter {
        if (!raw || raw.trim().toLowerCase() === 'all') {
            return 'All';
        }
        const match = ALL_RECORD_PROCESS_WORK_TYPES.find((wt) => wt.toLowerCase() === raw.trim().toLowerCase());
        return match ?? 'All';
    }

    private async applyFilterAndSelection(
        workType: RecordProcessWorkTypeFilter,
        preferredProcessId: string | null,
        pushUrl: boolean,
    ): Promise<void> {
        this.SelectedWorkType = workType;
        this.FilteredProcesses =
            workType === 'All'
                ? [...this.AllProcesses]
                : this.AllProcesses.filter((p) => p.WorkType === workType);

        if (this.FilteredProcesses.length === 0) {
            this.detailGeneration++;
            this.SelectedProcessId = null;
            this.activeProcessRunEntity = null;
            this.selectedProcessRuns = [];
            this.selectedProcessStates = [];
            this.WorkspaceState = buildEmptyQueueState();
            if (pushUrl) {
                this.UpdateQueryParams({
                    workType: workType === 'All' ? null : workType,
                    processId: null,
                });
            }
            this.publishQueueAgentContext();
            this.cdr.markForCheck();
            return;
        }

        const chosen =
            (preferredProcessId ? this.FilteredProcesses.find((p) => UUIDsEqual(p.ID, preferredProcessId)) : undefined) ??
            this.FilteredProcesses[0];

        this.SelectedProcessId = chosen.ID;
        // H14: Synchronously clear prior process's run & control state so pending switches can NEVER control the wrong run!
        this.activeProcessRunEntity = null;
        this.selectedProcessRuns = [];
        this.selectedProcessStates = [];
        this.LoadError = null;
        this.WorkspaceState = buildEmptyQueueState();
        this.cdr.markForCheck();
        if (pushUrl) {
            this.UpdateQueryParams({
                workType: workType === 'All' ? null : workType,
                processId: chosen.ID,
            });
        }

        await this.loadSelectedProcessDetails(chosen.ID);
    }

    /**
     * Scoped per-process query for `MJ: Process Runs` and `MJ: Process Schedule States` (H17)
     * so high-volume unrelated processes never truncate the selected process's runs or histogram.
     */
    private async loadSelectedProcessDetails(processId: string): Promise<void> {
        const gen = ++this.detailGeneration;
        const selectedProcess = this.FilteredProcesses.find((p) => UUIDsEqual(p.ID, processId));
        if (!selectedProcess) {
            return;
        }

        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const safeId = EscapeSQLString(processId);
        // H17: Query actionable runs (Pending/Running/Paused) separately from bounded recent history so an older
        // Paused run is NEVER hidden behind 25+ newer Completed runs!
        const [actionableRes, runsRes, statesRes] = await rv.RunViews<MJProcessRunEntity | MJProcessScheduleStateEntity>([
            {
                EntityName: 'MJ: Process Runs',
                ExtraFilter: `RecordProcessID = '${safeId}' AND Status IN ('Running', 'Paused', 'Pending')`,
                OrderBy: 'StartTime DESC, __mj_CreatedAt DESC',
                MaxRows: MAX_SELECTED_PROCESS_RUNS,
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: Process Runs',
                ExtraFilter: `RecordProcessID = '${safeId}'`,
                OrderBy: 'StartTime DESC, __mj_CreatedAt DESC',
                MaxRows: MAX_SELECTED_PROCESS_RUNS,
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: Process Schedule States',
                ExtraFilter: `RecordProcessID = '${safeId}'`,
                OrderBy: 'PeriodKey DESC, SlotIndex ASC',
                MaxRows: MAX_SCHEDULE_STATE_SLOTS,
                ResultType: 'entity_object',
            },
        ]);
        if (gen !== this.detailGeneration || !UUIDsEqual(this.SelectedProcessId, processId)) {
            return;
        }

        // H14: Surface detail query failures explicitly rather than displaying fabricated Idle state
        if (!runsRes?.Success || !statesRes?.Success || !actionableRes?.Success) {
            this.activeProcessRunEntity = null;
            this.selectedProcessRuns = [];
            this.selectedProcessStates = [];
            this.WorkspaceState = buildEmptyQueueState();
            this.LoadError =
                runsRes?.ErrorMessage ||
                statesRes?.ErrorMessage ||
                actionableRes?.ErrorMessage ||
                'Failed to load run and schedule details for the selected process.';
            this.publishQueueAgentContext();
            this.cdr.markForCheck();
            return;
        }

        const actionableRuns = (actionableRes.Results ?? []) as MJProcessRunEntity[];
        const recentRuns = (runsRes.Results ?? []) as MJProcessRunEntity[];
        this.selectedProcessStates = (statesRes.Results ?? []) as MJProcessScheduleStateEntity[];

        // Merge actionable + recent + any linked runs for the active spread period (H18: 30/90-day period completeness!)
        const runById = new UUIDMap<MJProcessRunEntity>();
        for (const r of [...actionableRuns, ...recentRuns]) {
            runById.Set(r.ID, r);
        }

        let histogramUnavailableReason: string | null = null;
        if (SPREAD_SCHEDULE_MODES.has(selectedProcess.ScheduleMode ?? '') && this.selectedProcessStates.length > 0) {
            const latestPeriod = this.selectedProcessStates[0].PeriodKey;
            const missingLinkedIds = this.selectedProcessStates
                .filter((s) => s.PeriodKey === latestPeriod && s.ProcessRunID && !runById.Has(s.ProcessRunID))
                .map((s) => s.ProcessRunID!)
                .filter((id, idx, arr) => arr.indexOf(id) === idx);
            if (missingLinkedIds.length > 0) {
                const inClause = missingLinkedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                const linkedRes = await rv.RunView<MJProcessRunEntity>({
                    EntityName: 'MJ: Process Runs',
                    ExtraFilter: `ID IN (${inClause})`,
                    MaxRows: missingLinkedIds.length,
                    ResultType: 'entity_object',
                });
                if (gen !== this.detailGeneration || !UUIDsEqual(this.SelectedProcessId, processId)) {
                    return;
                }
                if (!linkedRes.Success) {
                    histogramUnavailableReason =
                        linkedRes.ErrorMessage || 'Could not load linked slot runs for the active schedule period.';
                    this.LoadError = histogramUnavailableReason;
                } else {
                    for (const lr of linkedRes.Results ?? []) {
                        runById.Set(lr.ID, lr);
                    }
                    const stillMissing = missingLinkedIds.filter((id) => !runById.Has(id));
                    if (stillMissing.length > 0) {
                        histogramUnavailableReason =
                            `Incomplete schedule slot run history (${stillMissing.length} linked run(s) could not be resolved).`;
                        this.LoadError = histogramUnavailableReason;
                    }
                }
            }
        }

        this.selectedProcessRuns = Array.from(runById.Values());
        this.activeProcessRunEntity =
            actionableRuns.find((r) => r.Status === 'Running') ??
            actionableRuns.find((r) => r.Status === 'Paused') ??
            actionableRuns[0] ??
            recentRuns[0] ??
            null;

        this.WorkspaceState = {
            ...this.WorkspaceState,
            ActiveTab: 'queue',
            Queue: this.buildQueueSurfaceData(
                selectedProcess,
                this.activeProcessRunEntity,
                this.selectedProcessRuns,
                this.selectedProcessStates,
                histogramUnavailableReason,
            ),
        };
        this.publishQueueAgentContext();
        this.cdr.markForCheck();
    }

    private buildQueueSurfaceData(
        proc: MJRecordProcessEntity,
        latestRun: MJProcessRunEntity | null,
        runsForProcess: readonly MJProcessRunEntity[],
        scheduleStates: readonly MJProcessScheduleStateEntity[],
        histogramUnavailableReason: string | null = null,
    ): QueueSurfaceData {
        const processed = Number(latestRun?.ProcessedItems ?? 0);
        const isMaterialized = latestRun != null && latestRun.TotalItemCount != null;
        const total = Number(latestRun?.TotalItemCount ?? 0);
        const skipped = Number(latestRun?.UnchangedSkippedCount ?? 0);
        const settledCost = Number(latestRun?.SettledCostUSD ?? 0);
        const reservedCost = Number(latestRun?.ReservedCostUSD ?? 0);
        const costCap = Number(latestRun?.CostCapUSD ?? proc.RunCostCapUSD ?? 0);
        const maxConcurrency = Number(proc.MaxConcurrency ?? 0);
        const errorCount = Number(latestRun?.ErrorCount ?? 0);

        const { Histogram, ActiveSlotIndex, DailyAverage, PeriodTotal } = histogramUnavailableReason
            ? { Histogram: [], ActiveSlotIndex: 0, DailyAverage: 0, PeriodTotal: 0 }
            : this.buildSlotHistogram(proc, runsForProcess, scheduleStates);

        const scopeEntity = this.ProviderToUse.EntityByID(proc.EntityID)?.Name ?? 'Entity';
        const policies: QueueSchedulePolicyRow[] = this.FilteredProcesses.slice(0, MAX_POLICY_TABLE_ROWS).map((p) => {
            const pEntity = this.ProviderToUse.EntityByID(p.EntityID)?.Name ?? 'Entity';
            const cap = Number(p.RunCostCapUSD ?? 0);
            return {
                SegmentName: p.Name,
                RecordCountLabel: `${p.WorkType} · ${pEntity}`,
                CadenceLabel: p.ScheduleMode ?? 'Manual',
                SpreadModeLabel: p.ScheduleMode ?? 'Manual',
                SpreadBadgeTone: resolveSpreadBadgeTone(p.ScheduleMode),
                CostCapLabel: cap > 0 ? `$${cap.toFixed(2)}` : 'Uncapped',
            };
        });

        return {
            ProcessName: proc.Name,
            WorkType: proc.WorkType,
            RecordUnitLabel: 'records',
            ExecutionMode: latestRun?.ExecutionMode ?? proc.ExecutionMode ?? 'Queue',
            RunStatus: MapProcessRunStatus(latestRun?.Status ?? null),
            ControlGeneration: Number(latestRun?.ControlGeneration ?? 0),
            ControlIntent: (latestRun?.ControlIntent as QueueSurfaceData['ControlIntent']) ?? 'None',
            PeriodTotalCount: PeriodTotal,
            IsMaterialized: isMaterialized,
            SlotHistogramUnavailableReason: histogramUnavailableReason,
            ScopeLabel: scopeEntity,
            ScheduleLabel: proc.ScheduleMode ?? 'Manual',
            MissedRunPolicy: proc.MissedRunPolicy ?? 'Skip',
            ProcessedCount: processed,
            TotalCount: total,
            DailySlotAverage: DailyAverage,
            UnchangedSkippedCount: skipped,
            EstimatedSavingsUSD: 0,
            EstimatedSavingsLabel: skipped > 0 ? `${skipped.toLocaleString()} skipped without LLM synthesis` : 'No skipped records in latest run',
            SettledCostUSD: settledCost,
            ReservedCostUSD: reservedCost,
            CostCapUSD: costCap,
            ActiveWorkerCount: maxConcurrency,
            WorkerMetricLabel: maxConcurrency > 0 ? `Max ${maxConcurrency} concurrent` : 'Default concurrency',
            HealthSubLabel: latestRun
                ? `${errorCount.toLocaleString()} error${errorCount === 1 ? '' : 's'} in latest run`
                : 'No runs recorded yet',
            RetriedCount: errorCount,
            ReviewHoldCount: Number(latestRun?.ReviewHoldCount ?? 0),
            ActiveSlotIndex,
            SlotHistogram: Histogram,
            SchedulePolicies: policies,
        };
    }

    /**
     * Hydrates the spread-schedule histogram from live `MJ: Process Schedule States` rows for the
     * latest `PeriodKey`, falling back to linked `ProcessRun` record counts when dispatcher state
     * counters are 0/null (H18). Never invents fake 30-day bars for Cron or empty processes.
     */
    private buildSlotHistogram(
        proc: MJRecordProcessEntity,
        runsForProcess: readonly MJProcessRunEntity[],
        scheduleStates: readonly MJProcessScheduleStateEntity[],
    ): { Histogram: number[]; ActiveSlotIndex: number; DailyAverage: number; PeriodTotal: number } {
        // H18: Explicitly exclude non-spread schedules (Cron, Manual) even if a dispatch wrote schedule state rows
        if (!SPREAD_SCHEDULE_MODES.has(proc.ScheduleMode ?? '') || scheduleStates.length === 0) {
            return { Histogram: [], ActiveSlotIndex: 0, DailyAverage: 0, PeriodTotal: 0 };
        }

        const latestPeriod = scheduleStates[0].PeriodKey;
        const periodStates = scheduleStates
            .filter((s) => s.PeriodKey === latestPeriod)
            .sort((a, b) => Number(a.SlotIndex ?? 0) - Number(b.SlotIndex ?? 0));

        const slotCount = Math.max(
            periodStates.length,
            ...periodStates.map((s) => Number(s.SlotCount ?? 0)),
        );
        if (slotCount <= 0) {
            return { Histogram: [], ActiveSlotIndex: 0, DailyAverage: 0, PeriodTotal: 0 };
        }

        const runById = new UUIDMap<MJProcessRunEntity>();
        for (const r of runsForProcess) {
            runById.Set(r.ID, r);
        }

        const histogram = new Array<number>(slotCount).fill(0);
        let activeIdx = 0;
        let latestDispatchedMs = -1;

        for (const st of periodStates) {
            const idx = Math.min(Math.max(0, Number(st.SlotIndex ?? 0)), slotCount - 1);
            let slotVal = Number(st.PlannedRecordCount ?? 0) || Number(st.ProcessedRecordCount ?? 0);
            if (slotVal === 0 && st.ProcessRunID) {
                const linkedRun = runById.Get(st.ProcessRunID);
                if (linkedRun) {
                    slotVal = Number(linkedRun.TotalItemCount ?? 0) || Number(linkedRun.ProcessedItems ?? 0);
                }
            }
            histogram[idx] = slotVal;

            if (st.Status === 'Running') {
                activeIdx = idx;
                latestDispatchedMs = Number.MAX_SAFE_INTEGER;
            } else if (st.Status === 'Completed' && latestDispatchedMs < Number.MAX_SAFE_INTEGER) {
                activeIdx = idx;
            }
        }

        const sum = histogram.reduce((acc, v) => acc + v, 0);
        const dailyAvg = slotCount > 0 ? Math.round(sum / slotCount) : 0;
        return { Histogram: histogram, ActiveSlotIndex: activeIdx, DailyAverage: dailyAvg, PeriodTotal: sum };
    }

    private registerQueueAgentTools(): void {
        if (!this.navigationService) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'FilterProcessesByWorkType',
                Description: 'Filter Admin Record Processes by WorkType (All, Action, Agent, Clone, FieldRules, Infer, ML Model, Pipeline Stage, Record Digest)',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        WorkType: { type: 'string', description: 'WorkType filter value or All' },
                    },
                    required: ['WorkType'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const wt = this.parseWorkTypeFilter(typeof params['WorkType'] === 'string' ? params['WorkType'] : 'All');
                    this.requestedWorkType = wt;
                    this.requestedProcessId = null;
                    await this.applyFilterAndSelection(wt, null, true);
                    return { Success: true, Data: { WorkType: this.SelectedWorkType, MatchCount: this.FilteredProcesses.length } };
                },
            },
            {
                Name: 'SelectRecordProcess',
                Description: 'Select a specific MJ: Record Processes entry by ID to inspect its runs and spread schedule',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        ProcessId: { type: 'string', description: 'RecordProcess.ID' },
                    },
                    required: ['ProcessId'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const pid = typeof params['ProcessId'] === 'string' ? params['ProcessId'] : '';
                    const found = this.AllProcesses.find((p) => UUIDsEqual(p.ID, pid));
                    if (!found) {
                        return { Success: false, ErrorMessage: 'Process not found' };
                    }
                    const nextWt: RecordProcessWorkTypeFilter =
                        this.SelectedWorkType !== 'All' && found.WorkType !== this.SelectedWorkType ? 'All' : this.SelectedWorkType;
                    this.requestedWorkType = nextWt;
                    this.requestedProcessId = found.ID;
                    await this.applyFilterAndSelection(nextWt, found.ID, true);
                    return { Success: true, Data: { ProcessId: found.ID, Name: found.Name, WorkType: found.WorkType } };
                },
            },
            {
                Name: 'RefreshRecordProcesses',
                Description: 'Reload live Record Processes, Process Runs, and Process Schedule States from the database',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.RefreshData();
                    return { Success: true, Data: { TotalProcesses: this.AllProcesses.length, FilteredCount: this.FilteredProcesses.length } };
                },
            },
            {
                Name: 'OpenSelectedProcessRecord',
                Description: 'Open the full MJ: Record Processes entity form for the selected process',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.OpenSelectedProcessRecord();
                    return { Success: true, Data: { Opened: Boolean(this.SelectedProcessId), ProcessId: this.SelectedProcessId } };
                },
            },
        ]);
    }

    private publishQueueAgentContext(): void {
        if (!this.navigationService) {
            return;
        }
        const activeIds = new UUIDSet(this.FilteredProcesses.map((p) => p.ID));
        this.navigationService.SetAgentContext(this, {
            Surface: 'Admin.SystemDev.RecordProcesses',
            SelectedWorkType: this.SelectedWorkType,
            SelectedProcessId: this.SelectedProcessId,
            TotalProcesses: this.AllProcesses.length,
            FilteredProcessCount: activeIds.Size,
            LatestRunStatus: this.activeProcessRunEntity?.Status ?? null,
            Processes: this.FilteredProcesses.slice(0, MAX_AGENT_CONTEXT_PROCESSES).map((p) => ({
                ID: p.ID,
                Name: p.Name,
                WorkType: p.WorkType,
                ExecutionMode: p.ExecutionMode,
                ScheduleMode: p.ScheduleMode,
            })),
        });
    }

    private setBanner(message: string, tone: 'info' | 'error'): void {
        this.StatusBanner = message;
        this.StatusBannerTone = tone;
        this.cdr.markForCheck();
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Record Processes';
    }

    public async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-bars-progress';
    }
}

/** Tree-shaking anchor retained by DashboardsModule & manifests. */
export function LoadRecordProcessesQueueResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordProcessesQueueResource').
}
