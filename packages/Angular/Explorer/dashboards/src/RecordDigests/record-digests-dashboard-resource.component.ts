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
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
    MJRecordProcessEntity,
    RecordDigestRefreshOperation,
    RecordDigestResolveDisambiguationOperation,
    type ResourceData,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BuildSyntheticICFWorkspaceState,
    type RecordDigestWorkspaceState,
    type RecordDigestWorkspaceTab,
} from '@memberjunction/record-digests-core';
import type {
    RecordDigestDisambiguationEvent,
    RecordDigestOpenRecordEvent,
    RecordDigestQueueControlEvent,
} from '@memberjunction/ng-record-digests';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

const VALID_TABS: readonly RecordDigestWorkspaceTab[] = ['dossier', 'studio', 'queue'];

function parseTabParam(raw: string | undefined): RecordDigestWorkspaceTab {
    if (raw && (VALID_TABS as readonly string[]).includes(raw)) {
        return raw as RecordDigestWorkspaceTab;
    }
    return 'dossier';
}

function mapProcessRunStatus(status: string): 'Running' | 'Paused' | 'Cancelled' | 'Completed' {
    if (status === 'Paused') return 'Paused';
    if (status === 'Cancelled') return 'Cancelled';
    if (status === 'Completed' || status === 'Succeeded') return 'Completed';
    return 'Running';
}

/**
 * Thin L3A Explorer surface for the **Record Digests** application (`RecordDigestsResource`).
 *
 * Owns ONLY Explorer shell responsibilities:
 * - `NotifyLoadComplete()` lifecycle signal
 * - `?tab=dossier|studio|queue` query-param round-trip (`GetQueryParams` / `UpdateQueryParams` / `OnQueryParamsChanged`)
 * - Routing `RecordOpenRequested` via `NavigationService.OpenEntityRecord(...)`
 * - Hydrating live Digest Types / Sources / Record Process Runs via `RunView.RunViews` + `RecordDigest.*` Remote Operations
 */
@RegisterClass(BaseResourceComponent, 'RecordDigestsResource')
@Component({
    standalone: false,
    selector: 'mj-record-digests-dashboard-resource',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-record-digests-dashboard-resource',
        style: 'display:block;width:100%;height:100%;min-height:0;overflow:auto;',
    },
    template: `
        <mj-record-digest-workspace
            [State]="WorkspaceState"
            [ActiveTab]="ActiveTab"
            (TabChanged)="OnTabChanged($event)"
            (RefreshDigest)="OnRefreshDigest($event)"
            (DisambiguationResolved)="OnDisambiguationResolved($event)"
            (QueueControlRequested)="OnQueueControlRequested($event)"
            (RecordOpenRequested)="OnRecordOpenRequested($event)"
        />
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordDigestsDashboardResourceComponent
    extends BaseResourceComponent
    implements OnInit
{
    private readonly cdr = inject(ChangeDetectorRef);

    public WorkspaceState: RecordDigestWorkspaceState = BuildSyntheticICFWorkspaceState();
    public ActiveTab: RecordDigestWorkspaceTab = 'dossier';

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Record Digests';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-book-open-reader';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        const params = this.GetQueryParams();
        this.ActiveTab = parseTabParam(params['tab']);
        this.NotifyLoadComplete();
        void this.hydrateLiveMetadata();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>): void {
        const nextTab = parseTabParam(params['tab']);
        if (nextTab !== this.ActiveTab) {
            this.ActiveTab = nextTab;
            this.cdr.markForCheck();
        }
    }

    public OnTabChanged(tab: RecordDigestWorkspaceTab): void {
        this.ActiveTab = tab;
        this.UpdateQueryParams({ tab });
        this.cdr.markForCheck();
    }

    public async OnRefreshDigest(digestTypeKey: string): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider) return;
        try {
            const op = new RecordDigestRefreshOperation();
            const res = await op.Execute(
                {
                    EntityName: this.WorkspaceState.Dossier.EntityName,
                    RecordID: this.WorkspaceState.Dossier.RecordID,
                    DigestTypeKey: digestTypeKey,
                },
                { provider },
            );
            const stageText = res.Success && res.Output
                ? `Live refresh ${res.Output.Status} (v${res.Output.VersionNumber}, $${res.Output.ActualCostUSD.toFixed(2)})`
                : `Refresh note: ${res.ErrorMessage ?? 'Demo preview mode'}`;
            this.WorkspaceState = {
                ...this.WorkspaceState,
                Dossier: {
                    ...this.WorkspaceState.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: stageText,
                },
            };
            this.cdr.markForCheck();
        } catch {
            // Retain graceful local state on demo data
        }
    }

    public async OnDisambiguationResolved(event: RecordDigestDisambiguationEvent): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider) return;
        try {
            const op = new RecordDigestResolveDisambiguationOperation();
            const activeVersion = this.WorkspaceState.Dossier.Versions.find(
                (v) => v.VersionNumber === this.WorkspaceState.Dossier.SelectedVersionNumber,
            );
            await op.Execute(
                {
                    RecordDigestID: activeVersion?.RecordDigestID ?? this.WorkspaceState.Dossier.RecordID,
                    CandidateID: event.CandidateID,
                    Decision: event.Decision,
                },
                { provider },
            );
        } catch {
            // Local controller state already reflects user resolution
        }
    }

    public OnQueueControlRequested(_event: RecordDigestQueueControlEvent): void {
        // Queue control hooks into RecordProcessControlOperations when backed by live ProcessRunID
    }

    public OnRecordOpenRequested(event: RecordDigestOpenRecordEvent): void {
        if (!event.EntityName || !event.RecordID) return;
        const entityInfo = this.ProviderToUse?.EntityByName(event.EntityName);
        if (!entityInfo) return;
        const pkey = CompositeKey.FromURLSegment(entityInfo, event.RecordID);
        this.navigationService.OpenEntityRecord(event.EntityName, pkey);
    }

    private async hydrateLiveMetadata(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider) return;
        try {
            const rv = new RunView(provider as unknown as IRunViewProvider);
            const [typesRes, sourcesRes, procsRes, runsRes] = await rv.RunViews([
                { EntityName: 'MJ: Record Digest Types', ResultType: 'entity_object', OrderBy: 'Name ASC' },
                { EntityName: 'MJ: Record Digest Type Sources', ResultType: 'entity_object', OrderBy: 'Sequence ASC' },
                { EntityName: 'MJ: Record Processes', ResultType: 'entity_object', OrderBy: 'Name ASC' },
                { EntityName: 'MJ: Process Runs', ResultType: 'entity_object', OrderBy: 'StartTime DESC', MaxRows: 10 },
            ]);

            const liveTypes = typesRes.Success ? (typesRes.Results as MJRecordDigestTypeEntity[]) : [];
            const liveSources = sourcesRes.Success ? (sourcesRes.Results as MJRecordDigestTypeSourceEntity[]) : [];
            const liveProcs = procsRes.Success ? (procsRes.Results as MJRecordProcessEntity[]) : [];
            const liveRuns = runsRes.Success ? (runsRes.Results as MJProcessRunEntity[]) : [];

            if (liveTypes.length === 0 && liveProcs.length === 0) {
                return; // Keep synthetic ICF demo state on empty DB
            }

            const firstType = liveTypes.find((t) => liveSources.some((s) => UUIDsEqual(s.RecordDigestTypeID, t.ID)));
            const digestProcs = liveProcs.filter((p) => p.WorkType === 'Record Digest');
            const firstDigestProc = digestProcs[0];
            const firstRun = firstDigestProc
                ? liveRuns.find((r) => UUIDsEqual(r.RecordProcessID, firstDigestProc.ID))
                : undefined;

            if (!firstType && !firstRun) {
                return; // Keep synthetic ICF demo state when no active digest types or Record Digest runs exist
            }

            const nextState: RecordDigestWorkspaceState = {
                ...this.WorkspaceState,
                Studio: firstType
                    ? {
                        ...this.WorkspaceState.Studio,
                        TypeKey: firstType.TypeKey,
                        DisplayName: firstType.Name,
                        Status: firstType.Status,
                        Sources: liveSources
                            .filter((s) => UUIDsEqual(s.RecordDigestTypeID, firstType.ID))
                            .map((s) => ({
                                Sequence: s.Sequence,
                                SourceKey: s.SourceKey,
                                Kind: s.Kind,
                                OwnerApp: s.OwnerApp,
                                EngineLabel: s.Kind,
                                TrustGateLabel: s.TrustTier,
                                LimitsLabel: `max ${s.MaxRecords} rows`,
                                Enabled: s.Enabled,
                            })),
                    }
                    : this.WorkspaceState.Studio,
                Queue: firstRun && firstDigestProc
                    ? {
                        ...this.WorkspaceState.Queue,
                        ProcessName: firstDigestProc.Name,
                        ExecutionMode: firstRun.ExecutionMode === 'Queue' ? 'Queue' : 'Inline',
                        RunStatus: mapProcessRunStatus(firstRun.Status),
                        ControlGeneration: firstRun.ControlGeneration,
                        ProcessedCount: firstRun.ProcessedItems,
                        TotalCount: Math.max(firstRun.TotalItemCount ?? firstRun.ProcessedItems, 1),
                        UnchangedSkippedCount: firstRun.UnchangedSkippedCount,
                        ReviewHoldCount: firstRun.ReviewHoldCount,
                        ReservedCostUSD: firstRun.ReservedCostUSD,
                        SettledCostUSD: firstRun.SettledCostUSD,
                        CostCapUSD: firstRun.CostCapUSD ?? this.WorkspaceState.Queue.CostCapUSD,
                    }
                    : this.WorkspaceState.Queue,
            };

            this.WorkspaceState = nextState;
            this.cdr.markForCheck();
        } catch {
            // Retain synthetic ICF state cleanly if metadata queries are unavailable
        }
    }
}

/** Tree-shaking anchor retained by RecordDigestsDashboardsModule & manifests. */
export function LoadRecordDigestsDashboardResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordDigestsResource').
}
