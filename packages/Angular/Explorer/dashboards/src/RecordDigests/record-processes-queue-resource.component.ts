import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnInit,
    inject,
} from '@angular/core';
import { CompositeKey, type IRunViewProvider, RunView } from '@memberjunction/core';
import {
    MJProcessRunEntity,
    MJProcessScheduleStateEntity,
    MJRecordProcessEntity,
    RecordProcessCancelRunOperation,
    RecordProcessPauseRunOperation,
    RecordProcessResumeRunOperation,
    type ResourceData,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildSyntheticICFWorkspaceState,
    type QueueSchedulePolicyRow,
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import type {
    RecordDigestOpenRecordEvent,
    RecordDigestQueueControlEvent,
} from '@memberjunction/ng-record-digests';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** Derived directly from the generated ORM entity so new CHECK values propagate automatically. */
export type RecordProcessWorkType = MJRecordProcessEntity['WorkType'];
export type RecordProcessWorkTypeFilter = 'All' | RecordProcessWorkType;

/** All 8 RecordProcess.WorkType workloads supported by the generic Record Processes Queue dashboard. */
export const ALL_RECORD_PROCESS_WORK_TYPES: readonly RecordProcessWorkType[] = [
    'Action',
    'Agent',
    'Clone',
    'FieldRules',
    'Infer',
    'ML Model',
    'Pipeline Stage',
    'Record Digest',
];

const MAX_RECENT_PROCESS_RUNS = 50; // Bound initial run-history fetch to the 50 most recent Process Runs
const MAX_SCHEDULE_STATE_ROWS = 120; // Bound slot-state rows to cover quarterly (~90-day) evenly-spread histograms
const MAX_AGENT_CONTEXT_PROCESSES = 25; // Cap published agent-context process list per dashboards CLAUDE.md
const DEFAULT_SCHEDULE_DAYS = 30; // Default monthly spread window when a process has no ProcessScheduleState rows yet

function mapProcessRunStatus(status: string): 'Running' | 'Paused' | 'Cancelled' | 'Completed' {
    if (status === 'Paused') return 'Paused';
    if (status === 'Cancelled') return 'Cancelled';
    if (status === 'Completed' || status === 'Succeeded') return 'Completed';
    return 'Running';
}

function parseWorkTypeFilter(raw: string | undefined): RecordProcessWorkTypeFilter {
    if (!raw || raw.trim().toLowerCase() === 'all') {
        return 'All';
    }
    const normalized = raw.trim().toLowerCase();
    const matched = ALL_RECORD_PROCESS_WORK_TYPES.find((wt) => wt.toLowerCase() === normalized);
    return matched ?? 'All';
}

function badgeToneForScheduleMode(
    mode: MJRecordProcessEntity['ScheduleMode'],
): QueueSchedulePolicyRow['SpreadBadgeTone'] {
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

/**
 * Admin -> `System & Dev` -> `Record Processes` (`RecordProcessesQueueResource`).
 *
 * 100% generic durable Work Queue & Spread-Schedule dashboard across ALL 8 `RecordProcess.WorkType`
 * workloads (`Action`, `Agent`, `Clone`, `FieldRules`, `Infer`, `ML Model`, `Pipeline Stage`,
 * `Record Digest`), mounted inside `AdminSystemDevComponent` under `Governance & Schema` next to
 * `Execution Limits`.
 *
 * - Supports `?workType=` and `?processId=` query-param round-trip (deep-linked from Knowledge Hub
 *   `Digests` and `Feature Pipelines`).
 * - Hydrates live `MJ: Process Schedule States` slot distributions (`SlotIndex`/`SlotCount`/
 *   `PlannedRecordCount`/`ProcessedRecordCount`) for the selected process.
 * - Uses `<mj-page-header-interior>` + `<mj-page-body-interior>` (no doubled outer header inside Admin).
 *
 * SAFETY BOUNDARY (Admin Agent Tools): exposes strictly read-only / navigational tools
 * (`FilterProcessesByWorkType`, `SelectRecordProcess`, `RefreshRecordProcesses`,
 * `OpenSelectedProcessRecord`). Pause, Resume, Cancel, and RunNow remain strictly user-initiated.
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
                <div class="rpq-banner" [class.rpq-banner--error]="StatusBannerTone === 'error'" [class.rpq-banner--info]="StatusBannerTone === 'info'">
                    {{ StatusBanner }}
                </div>
            }

            <mj-record-digest-workspace
                [State]="WorkspaceState"
                ActiveTab="queue"
                [HideSubnav]="true"
                [Mode]="WorkspaceMode"
                (QueueControlRequested)="OnQueueControlRequested($event)"
                (RecordOpenRequested)="OnRecordOpenRequested($event)"
            />
        </mj-page-body-interior>
    `,
    styleUrls: ['./record-processes-queue-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordProcessesQueueResourceComponent
    extends BaseResourceComponent
    implements OnInit
{
    private readonly cdr = inject(ChangeDetectorRef);

    public readonly WorkTypeOptions = ALL_RECORD_PROCESS_WORK_TYPES;
    public WorkspaceState: RecordDigestWorkspaceState = {
        ...BuildSyntheticICFWorkspaceState(),
        ActiveTab: 'queue',
    };
    public WorkspaceMode: 'live' | 'preview' = 'preview';
    public IsLoading = false;
    public SelectedWorkType: RecordProcessWorkTypeFilter = 'All';
    public AllProcesses: MJRecordProcessEntity[] = [];
    public FilteredProcesses: MJRecordProcessEntity[] = [];
    public SelectedProcessId: string | null = null;
    public StatusBanner: string | null = null;
    public StatusBannerTone: 'info' | 'error' = 'info';

    private allRuns: MJProcessRunEntity[] = [];
    private allScheduleStates: MJProcessScheduleStateEntity[] = [];
    private activeLiveProcessRunId: string | null = null;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Record Processes';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-bars-progress';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        const params = this.GetQueryParams();
        this.SelectedWorkType = parseWorkTypeFilter(params['workType']);
        if (params['processId']) {
            this.SelectedProcessId = params['processId'];
        }
        this.registerAgentTools();
        this.NotifyLoadComplete();
        void this.RefreshData();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>): void {
        const nextWorkType = parseWorkTypeFilter(params['workType']);
        const nextProcessId = params['processId'] ?? null;
        let changed = false;

        if (nextWorkType !== this.SelectedWorkType) {
            this.SelectedWorkType = nextWorkType;
            changed = true;
        }
        if (nextProcessId && !UUIDsEqual(nextProcessId, this.SelectedProcessId)) {
            this.SelectedProcessId = nextProcessId;
            changed = true;
        }
        if (changed) {
            this.applySelectionAndProjectState(false);
        }
    }

    public IsSelectedProcess(processId: string): boolean {
        return UUIDsEqual(processId, this.SelectedProcessId);
    }

    public CountByWorkType(workType: RecordProcessWorkType): number {
        return this.AllProcesses.filter((p) => p.WorkType === workType).length;
    }

    public OnWorkTypeFilterEvent(event: Event): void {
        const selectEl = event.target as HTMLSelectElement | null;
        this.SetWorkTypeFilter(parseWorkTypeFilter(selectEl?.value));
    }

    public SetWorkTypeFilter(workType: RecordProcessWorkTypeFilter): void {
        this.SelectedWorkType = workType;
        this.applySelectionAndProjectState(true);
    }

    public OnProcessSelectEvent(event: Event): void {
        const selectEl = event.target as HTMLSelectElement | null;
        if (selectEl?.value) {
            this.SelectProcess(selectEl.value);
        }
    }

    public SelectProcess(processId: string): void {
        this.SelectedProcessId = processId;
        this.applySelectionAndProjectState(true);
    }

    public OpenSelectedProcessRecord(): void {
        if (!this.SelectedProcessId || !this.navigationService) {
            return;
        }
        this.navigationService.OpenEntityRecord(
            'MJ: Record Processes',
            CompositeKey.FromID(this.SelectedProcessId),
        );
    }

    public OnRecordOpenRequested(event: RecordDigestOpenRecordEvent): void {
        if (!event.EntityName || !event.RecordID || !this.ProviderToUse || !this.navigationService) {
            return;
        }
        const entity = this.ProviderToUse.EntityByName(event.EntityName);
        if (!entity) {
            return;
        }
        const pkey = CompositeKey.FromURLSegment(entity, event.RecordID);
        this.navigationService.OpenEntityRecord(event.EntityName, pkey);
    }

    public async RefreshData(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider) {
            return;
        }
        this.IsLoading = true;
        this.StatusBanner = null;
        this.cdr.markForCheck();

        try {
            const rv = new RunView(provider as unknown as IRunViewProvider);
            const [procsRes, runsRes, statesRes] = await rv.RunViews([
                { EntityName: 'MJ: Record Processes', ResultType: 'entity_object', OrderBy: 'Name ASC' },
                {
                    EntityName: 'MJ: Process Runs',
                    ResultType: 'entity_object',
                    OrderBy: 'StartTime DESC',
                    MaxRows: MAX_RECENT_PROCESS_RUNS,
                },
                {
                    EntityName: 'MJ: Process Schedule States',
                    ResultType: 'entity_object',
                    OrderBy: 'PeriodKey DESC, SlotIndex ASC',
                    MaxRows: MAX_SCHEDULE_STATE_ROWS,
                },
            ]);

            this.AllProcesses = procsRes.Success ? (procsRes.Results as MJRecordProcessEntity[]) : [];
            this.allRuns = runsRes.Success ? (runsRes.Results as MJProcessRunEntity[]) : [];
            this.allScheduleStates = statesRes.Success
                ? (statesRes.Results as MJProcessScheduleStateEntity[])
                : [];

            this.applySelectionAndProjectState(false);
        } catch {
            this.WorkspaceMode = 'preview';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public async OnQueueControlRequested(event: RecordDigestQueueControlEvent): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || !this.activeLiveProcessRunId || this.WorkspaceMode !== 'live') {
            return;
        }
        const runId = this.activeLiveProcessRunId;
        this.StatusBanner = null;

        try {
            const result = await this.dispatchRunControl(event.Action, runId, provider);
            if (!result.Success) {
                this.setBanner(result.ErrorMessage ?? `Failed to ${event.Action.toLowerCase()} run.`, 'error');
                return;
            }
            this.setBanner(`Run control '${event.Action}' applied (Gen ${result.ControlGeneration}).`, 'info');
            await this.RefreshData();
        } catch (err) {
            this.setBanner(err instanceof Error ? err.message : String(err), 'error');
        }
    }

    private async dispatchRunControl(
        action: RecordDigestQueueControlEvent['Action'],
        runId: string,
        provider: NonNullable<RecordProcessesQueueResourceComponent['ProviderToUse']>,
    ): Promise<{ Success: boolean; ControlGeneration: number; ErrorMessage?: string }> {
        if (action === 'Pause') {
            const res = await new RecordProcessPauseRunOperation().Execute(
                { processRunID: runId },
                { provider },
            );
            return {
                Success: res.Success,
                ControlGeneration: this.WorkspaceState.Queue.ControlGeneration + 1,
                ErrorMessage: res.ErrorMessage,
            };
        }
        if (action === 'Resume') {
            const res = await new RecordProcessResumeRunOperation().Execute(
                { processRunID: runId },
                { provider },
            );
            return {
                Success: res.Success,
                ControlGeneration: this.WorkspaceState.Queue.ControlGeneration + 1,
                ErrorMessage: res.ErrorMessage,
            };
        }
        const res = await new RecordProcessCancelRunOperation().Execute(
            { processRunID: runId },
            { provider },
        );
        return {
            Success: res.Success,
            ControlGeneration: this.WorkspaceState.Queue.ControlGeneration + 1,
            ErrorMessage: res.ErrorMessage,
        };
    }

    private applySelectionAndProjectState(syncUrl: boolean): void {
        this.FilteredProcesses =
            this.SelectedWorkType === 'All'
                ? [...this.AllProcesses]
                : this.AllProcesses.filter((p) => p.WorkType === this.SelectedWorkType);

        if (this.FilteredProcesses.length === 0) {
            this.SelectedProcessId = null;
            this.activeLiveProcessRunId = null;
            this.WorkspaceMode = this.AllProcesses.length === 0 ? 'preview' : 'live';
            if (this.AllProcesses.length > 0) {
                this.WorkspaceState = {
                    ...this.WorkspaceState,
                    ActiveTab: 'queue',
                    Queue: {
                        ...this.WorkspaceState.Queue,
                        ProcessName: `No ${this.SelectedWorkType} Processes Configured`,
                        WorkType: this.SelectedWorkType === 'All' ? undefined : this.SelectedWorkType,
                        RecordUnitLabel: 'records',
                        ProcessedCount: 0,
                        TotalCount: 0,
                        SlotHistogram: [],
                        SchedulePolicies: [],
                    },
                };
            }
            if (syncUrl) {
                this.syncSelectionToUrl();
            }
            this.publishAgentContext();
            this.cdr.markForCheck();
            return;
        }

        const selectedProc =
            this.FilteredProcesses.find((p) => UUIDsEqual(p.ID, this.SelectedProcessId)) ??
            this.pickDefaultProcess(this.FilteredProcesses);

        this.SelectedProcessId = selectedProc.ID;
        this.WorkspaceMode = 'live';
        this.projectLiveProcessState(selectedProc);

        if (syncUrl) {
            this.syncSelectionToUrl();
        }
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private pickDefaultProcess(candidates: readonly MJRecordProcessEntity[]): MJRecordProcessEntity {
        const runProcessIds = new UUIDSet(this.allRuns.map((r) => r.RecordProcessID));
        const withRun = candidates.find((p) => runProcessIds.Has(p.ID));
        return withRun ?? candidates[0];
    }

    private projectLiveProcessState(proc: MJRecordProcessEntity): void {
        const latestRun = this.allRuns.find((r) => UUIDsEqual(r.RecordProcessID, proc.ID)) ?? null;
        this.activeLiveProcessRunId = latestRun?.ID ?? null;

        const { histogram, activeSlotIndex, totalPlanned } = this.buildLiveSlotHistogram(proc.ID, latestRun);
        const totalCount = Math.max(
            latestRun?.TotalItemCount ?? 0,
            latestRun?.ProcessedItems ?? 0,
            totalPlanned,
            1,
        );
        const slotCount = Math.max(histogram.length, 1);
        const policies = this.buildSchedulePolicies(this.FilteredProcesses);

        this.WorkspaceState = {
            ...this.WorkspaceState,
            ActiveTab: 'queue',
            Queue: {
                ...this.WorkspaceState.Queue,
                ProcessName: proc.Name,
                WorkType: proc.WorkType,
                RecordUnitLabel: 'records',
                ExecutionMode: latestRun?.ExecutionMode ?? proc.ExecutionMode,
                RunStatus: latestRun ? mapProcessRunStatus(latestRun.Status) : 'Completed',
                ControlGeneration: latestRun?.ControlGeneration ?? 0,
                ScopeLabel: proc.ScopeView || proc.ScopeList || proc.Entity || proc.ScopeType,
                ScheduleLabel: proc.ScheduleMode || 'Cron',
                MissedRunPolicy: proc.MissedRunPolicy || 'Skip',
                ProcessedCount: latestRun?.ProcessedItems ?? 0,
                TotalCount: totalCount,
                DailySlotAverage: Math.max(1, Math.round(totalCount / slotCount)),
                UnchangedSkippedCount: latestRun?.UnchangedSkippedCount ?? 0,
                EstimatedSavingsUSD: Number(((latestRun?.UnchangedSkippedCount ?? 0) * 0.11).toFixed(2)),
                SettledCostUSD: Number(latestRun?.SettledCostUSD ?? 0),
                ReservedCostUSD: Number(latestRun?.ReservedCostUSD ?? 0),
                CostCapUSD: Number(latestRun?.CostCapUSD ?? proc.RunCostCapUSD ?? 0),
                ActiveWorkerCount: proc.MaxConcurrency ?? 1,
                RetriedCount: latestRun?.ErrorCount ?? 0,
                ReviewHoldCount: latestRun?.ReviewHoldCount ?? 0,
                ActiveSlotIndex: activeSlotIndex,
                SlotHistogram: histogram,
                SchedulePolicies: policies,
            },
        };
    }

    private buildLiveSlotHistogram(
        processId: string,
        latestRun: MJProcessRunEntity | null,
    ): { histogram: number[]; activeSlotIndex: number; totalPlanned: number } {
        const procStates = this.allScheduleStates.filter((s) => UUIDsEqual(s.RecordProcessID, processId));
        if (procStates.length === 0) {
            const total = Math.max(latestRun?.TotalItemCount ?? latestRun?.ProcessedItems ?? 0, 0);
            const perSlot = Math.max(1, Math.round(total / DEFAULT_SCHEDULE_DAYS));
            return {
                histogram: Array.from({ length: DEFAULT_SCHEDULE_DAYS }, () => perSlot),
                activeSlotIndex: Math.min(new Date().getUTCDate() - 1, DEFAULT_SCHEDULE_DAYS - 1),
                totalPlanned: total,
            };
        }

        const latestPeriod = procStates[0].PeriodKey;
        const periodRows = procStates.filter((s) => s.PeriodKey === latestPeriod);
        const slotCount = Math.max(
            periodRows.reduce((max, row) => Math.max(max, Number(row.SlotCount ?? 0), Number(row.SlotIndex ?? 0) + 1), 1),
            1,
        );
        const histogram = Array.from({ length: slotCount }, () => 0);
        let activeSlotIndex = 0;
        let totalPlanned = 0;

        for (const row of periodRows) {
            const idx = Math.max(0, Math.min(slotCount - 1, Number(row.SlotIndex ?? 0)));
            const count = Math.max(Number(row.PlannedRecordCount ?? 0), Number(row.ProcessedRecordCount ?? 0));
            histogram[idx] = count;
            totalPlanned += count;
            if (row.Status === 'Running') {
                activeSlotIndex = idx;
            } else if (row.Status === 'Completed' && idx >= activeSlotIndex) {
                activeSlotIndex = idx;
            }
        }

        return { histogram, activeSlotIndex, totalPlanned };
    }

    private buildSchedulePolicies(processes: readonly MJRecordProcessEntity[]): QueueSchedulePolicyRow[] {
        return processes.map((proc) => ({
            SegmentName: proc.Name,
            RecordCountLabel: `${proc.WorkType} · ${proc.Entity ?? proc.ScopeType}`,
            CadenceLabel: proc.CronExpression || proc.ScheduleMode,
            SpreadModeLabel: proc.ScheduleMode,
            SpreadBadgeTone: badgeToneForScheduleMode(proc.ScheduleMode),
            CostCapLabel: proc.RunCostCapUSD != null ? `$${Number(proc.RunCostCapUSD).toFixed(2)}` : 'Uncapped',
        }));
    }

    private syncSelectionToUrl(): void {
        this.UpdateQueryParams({
            workType: this.SelectedWorkType === 'All' ? null : this.SelectedWorkType,
            processId: this.SelectedProcessId,
        });
    }

    private setBanner(message: string, tone: 'info' | 'error'): void {
        this.StatusBanner = message;
        this.StatusBannerTone = tone;
        this.cdr.markForCheck();
    }

    private publishAgentContext(): void {
        if (!this.navigationService) {
            return;
        }
        this.navigationService.SetAgentContext(this, {
            Surface: 'Admin.SystemDev.RecordProcesses',
            Mode: this.WorkspaceMode,
            SelectedWorkType: this.SelectedWorkType,
            TotalProcessCount: this.AllProcesses.length,
            FilteredProcessCount: this.FilteredProcesses.length,
            SelectedProcessID: this.SelectedProcessId,
            SelectedProcessName: this.WorkspaceState.Queue.ProcessName,
            RunStatus: this.WorkspaceState.Queue.RunStatus,
            ProcessedCount: this.WorkspaceState.Queue.ProcessedCount,
            TotalCount: this.WorkspaceState.Queue.TotalCount,
            VisibleProcesses: this.FilteredProcesses.slice(0, MAX_AGENT_CONTEXT_PROCESSES).map((p) => ({
                ID: p.ID,
                Name: p.Name,
                WorkType: p.WorkType,
                ExecutionMode: p.ExecutionMode,
            })),
        });
    }

    private registerAgentTools(): void {
        if (!this.navigationService) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'FilterProcessesByWorkType',
                Description: 'Filter the Admin Record Processes queue dashboard by WorkType or All.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        WorkType: {
                            type: 'string',
                            description: 'One of All, Action, Agent, Clone, FieldRules, Infer, ML Model, Pipeline Stage, Record Digest',
                        },
                    },
                    required: ['WorkType'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const raw = typeof params['WorkType'] === 'string' ? params['WorkType'] : 'All';
                    const parsed = parseWorkTypeFilter(raw);
                    this.SetWorkTypeFilter(parsed);
                    return {
                        Success: true,
                        Data: { SelectedWorkType: parsed, MatchingCount: this.FilteredProcesses.length },
                    };
                },
            },
            {
                Name: 'SelectRecordProcess',
                Description: 'Select a Record Process by ID or Name to inspect its run metrics and spread histogram.',
                ParameterSchema: {
                    type: 'object',
                    properties: { Process: { type: 'string', description: 'Record Process ID or Name' } },
                    required: ['Process'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const query = typeof params['Process'] === 'string' ? params['Process'].trim() : '';
                    const match = this.AllProcesses.find(
                        (p) => UUIDsEqual(p.ID, query) || p.Name.toLowerCase() === query.toLowerCase(),
                    );
                    if (!match) {
                        return { Success: false, ErrorMessage: `Record Process '${query}' not found.` };
                    }
                    if (this.SelectedWorkType !== 'All' && match.WorkType !== this.SelectedWorkType) {
                        this.SelectedWorkType = 'All';
                    }
                    this.SelectProcess(match.ID);
                    return { Success: true, Data: { ProcessID: match.ID, Name: match.Name, WorkType: match.WorkType } };
                },
            },
            {
                Name: 'RefreshRecordProcesses',
                Description: 'Reload Record Processes, Process Runs, and Process Schedule States from the server.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.RefreshData();
                    return { Success: true, Data: { TotalProcessCount: this.AllProcesses.length } };
                },
            },
            {
                Name: 'OpenSelectedProcessRecord',
                Description: 'Open the currently selected MJ: Record Processes record for viewing.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.OpenSelectedProcessRecord();
                    return { Success: true, Data: { ProcessID: this.SelectedProcessId } };
                },
            },
        ]);
    }
}

/** Tree-shaking anchor retained by RecordDigestsDashboardsModule & manifests. */
export function LoadRecordProcessesQueueResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordProcessesQueueResource').
}
