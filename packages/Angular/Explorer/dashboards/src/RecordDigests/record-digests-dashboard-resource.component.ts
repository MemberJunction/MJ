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
    RecordProcessCancelRunOperation,
    RecordProcessPauseRunOperation,
    RecordProcessResumeRunOperation,
    type ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildSyntheticICFWorkspaceState,
    type RecordDigestWorkspaceState,
    type RecordDigestWorkspaceTab,
    type StudioSurfaceData,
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
 * - Hydrating live Digest Types / Sources / Record Process Runs and executing confirmed Remote Operations
 */
class PolicySaveMutex {
    private readonly tails = new Map<string, Promise<void>>();
    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const k = key.trim().toLowerCase();
        const prev = this.tails.get(k) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const next = prev.then(() => gate);
        this.tails.set(k, next);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(k) === next) this.tails.delete(k);
        }
    }
}
const globalPolicySaveMutex = new PolicySaveMutex();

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
            [Mode]="WorkspaceMode"
            (TabChanged)="OnTabChanged($event)"
            (RefreshDigest)="OnRefreshDigest($event)"
            (DisambiguationResolved)="OnDisambiguationResolved($event)"
            (TypePolicySaved)="OnTypePolicySaved($event)"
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
    public WorkspaceMode: 'live' | 'preview' = 'preview';

    private activeLiveDigestTypeId: string | null = null;
    private activeLiveProcessRunId: string | null = null;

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
        if (!provider || this.WorkspaceMode !== 'live') return;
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
                : `Refresh failed: ${res.ErrorMessage ?? 'Unknown server error'}`;
            this.WorkspaceState = {
                ...this.WorkspaceState,
                Dossier: {
                    ...this.WorkspaceState.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: stageText,
                },
            };
            this.cdr.markForCheck();
        } catch (error) {
            this.WorkspaceState = {
                ...this.WorkspaceState,
                Dossier: {
                    ...this.WorkspaceState.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: `Refresh failed: ${error instanceof Error ? error.message : String(error)}`,
                },
            };
            this.cdr.markForCheck();
        }
    }

    public async OnDisambiguationResolved(event: RecordDigestDisambiguationEvent): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || this.WorkspaceMode !== 'live') return;
        const op = new RecordDigestResolveDisambiguationOperation();
        const activeVersion = this.WorkspaceState.Dossier.Versions.find(
            (v) => v.VersionNumber === this.WorkspaceState.Dossier.SelectedVersionNumber,
        );
        const res = await op.Execute(
            {
                RecordDigestID: activeVersion?.RecordDigestID ?? this.WorkspaceState.Dossier.RecordID,
                CandidateID: event.CandidateID,
                Decision: event.Decision,
            },
            { provider },
        );
        if (res.Success && res.Output?.Resolved) {
            await this.hydrateLiveMetadata();
        }
    }

    public async OnTypePolicySaved(studio: StudioSurfaceData): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || !this.activeLiveDigestTypeId) return;
        const targetTypeId = this.activeLiveDigestTypeId;
        // H15: Serialize revision verification + source reads + transactional commit on targetTypeId!
        return globalPolicySaveMutex.Run(targetTypeId, async () => {
        const previousConfirmedState = this.WorkspaceState;
        const dtype = await provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types');
        if (!(await dtype.Load(targetTypeId))) {
            throw new Error(`Record Digest Type '${targetTypeId}' could not be loaded`);
        }
        // H15: Optimistic concurrency check — reject stale snapshot saves rather than overwriting concurrent edits!
        if (Number(dtype.Revision ?? 1) !== Number(studio.Revision)) {
            this.WorkspaceState = previousConfirmedState;
            this.cdr.markForCheck();
            throw new Error(`Record Digest Type policy conflict: expected revision ${studio.Revision}, but server is at revision ${dtype.Revision}`);
        }

        const rv = new RunView(provider as unknown as IRunViewProvider);
        const srcRes = await rv.RunView<MJRecordDigestTypeSourceEntity>({
            EntityName: 'MJ: Record Digest Type Sources',
            ExtraFilter: `RecordDigestTypeID = '${EscapeSQLString(dtype.ID)}'`,
            ResultType: 'entity_object',
        });
        if (!srcRes.Success) {
            this.WorkspaceState = previousConfirmedState;
            this.cdr.markForCheck();
            throw new Error(srcRes.ErrorMessage || 'Failed loading digest type sources');
        }

        const uiRowsById = new UUIDMap<StudioSurfaceData['Sources'][number]>();
        const uiRowsByTuple = new Map<string, StudioSurfaceData['Sources'][number]>();
        for (const r of studio.Sources) {
            if (r.SourceID) {
                uiRowsById.Set(r.SourceID, r);
            }
            uiRowsByTuple.set(`${r.OwnerApp} ${r.SourceKey} ${r.Sequence}`, r);
        }
        // H15: When explicit EditedSourceKeys are supplied, ONLY mutate sources the user actually toggled!
        const explicitEditedIds = studio.EditedSourceKeys ? new UUIDSet(studio.EditedSourceKeys) : null;
        const explicitEditedTokens = studio.EditedSourceKeys ? new Set(studio.EditedSourceKeys) : null;
        const dirtySources: Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean; nextEnabled: boolean }> = [];
        for (const srcEntity of srcRes.Results ?? []) {
            const uiRow = uiRowsById.Get(srcEntity.ID)
                ?? uiRowsByTuple.get(`${srcEntity.OwnerApp} ${srcEntity.SourceKey} ${srcEntity.Sequence}`);
            if (!uiRow) continue;
            if (explicitEditedIds && explicitEditedTokens) {
                const tupleToken = `${srcEntity.OwnerApp}::${srcEntity.SourceKey}::${srcEntity.Sequence}`;
                if (!explicitEditedIds.Has(srcEntity.ID) && !explicitEditedTokens.has(tupleToken)) {
                    continue;
                }
            }
            if (srcEntity.Enabled !== uiRow.Enabled) {
                dirtySources.push({ entity: srcEntity, prevEnabled: srcEntity.Enabled, nextEnabled: uiRow.Enabled });
            }
        }

        // H15: Save source mutations + revision bump transactionally; check EVERY queued Save() AND Submit()!
        const hasTxGroup = typeof (provider as { CreateTransactionGroup?: unknown }).CreateTransactionGroup === 'function';
        if (hasTxGroup) {
            const tg = await provider.CreateTransactionGroup();
            // H15: Queue dtype Revision CAS save FIRST in TransactionGroup so server-side MJRecordDigestTypeServerEntity locks + validates Revision before source mutations!
            dtype.Revision = Number(dtype.Revision ?? 1) + 1;
            dtype.TransactionGroup = tg;
            if (!(await dtype.Save())) {
                this.WorkspaceState = previousConfirmedState;
                this.cdr.markForCheck();
                throw new Error(`Failed queueing transactional revision bump for digest type '${dtype.TypeKey}'`);
            }
            for (const change of dirtySources) {
                change.entity.Enabled = change.nextEnabled;
                change.entity.TransactionGroup = tg;
                if (!(await change.entity.Save())) {
                    this.WorkspaceState = previousConfirmedState;
                    this.cdr.markForCheck();
                    throw new Error(`Failed queueing transactional save for source '${change.entity.OwnerApp}/${change.entity.SourceKey}'`);
                }
            }
            // H15: Final pre-submit CAS verification against latest persisted revision
            const verifyType = await provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types');
            if ((await verifyType.Load(targetTypeId)) && Number(verifyType.Revision ?? 1) !== Number(studio.Revision)) {
                this.WorkspaceState = previousConfirmedState;
                this.cdr.markForCheck();
                throw new Error(`Record Digest Type policy conflict: expected revision ${studio.Revision}, but server is at revision ${verifyType.Revision}`);
            }
            const committed = await tg.Submit();
            if (!committed) {
                this.WorkspaceState = previousConfirmedState;
                this.cdr.markForCheck();
                throw new Error('Failed saving digest type policy transactionally');
            }
            await this.hydrateLiveMetadata();
            return;
        }

        // Sequential fallback with compensating rollback when provider has no TransactionGroup
        const savedChanges: Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean }> = [];
        try {
            for (const change of dirtySources) {
                change.entity.Enabled = change.nextEnabled;
                if (!(await change.entity.Save())) {
                    throw new Error(`Failed saving source '${change.entity.OwnerApp}/${change.entity.SourceKey}'`);
                }
                savedChanges.push({ entity: change.entity, prevEnabled: change.prevEnabled });
            }
            dtype.Revision = Number(dtype.Revision ?? 1) + 1;
            if (!(await dtype.Save())) {
                throw new Error(`Failed advancing revision on digest type '${dtype.TypeKey}'`);
            }
            await this.hydrateLiveMetadata();
        } catch (error) {
            for (const prev of savedChanges.reverse()) {
                prev.entity.Enabled = prev.prevEnabled;
                await prev.entity.Save().catch(() => undefined);
            }
            this.WorkspaceState = previousConfirmedState;
            this.cdr.markForCheck();
            throw error;
        }
        });
    }

    public async OnQueueControlRequested(event: RecordDigestQueueControlEvent): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || !this.activeLiveProcessRunId) return;
        const op = event.Action === 'Pause'
            ? new RecordProcessPauseRunOperation()
            : event.Action === 'Cancel'
                ? new RecordProcessCancelRunOperation()
                : new RecordProcessResumeRunOperation();
        const res = await op.Execute(
            { processRunID: this.activeLiveProcessRunId },
            { provider },
        );
        if (res.Success) {
            await this.hydrateLiveMetadata();
        }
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

            const typeIdsWithSources = new UUIDSet(liveSources.map((s) => s.RecordDigestTypeID));
            const firstType = liveTypes.find((t) => typeIdsWithSources.Has(t.ID));
            const digestProcs = liveProcs.filter((p) => p.WorkType === 'Record Digest');
            const firstDigestProc = digestProcs[0];
            const firstRun = firstDigestProc
                ? liveRuns.find((r) => UUIDsEqual(r.RecordProcessID, firstDigestProc.ID))
                : undefined;

            if (!firstType && !firstRun) {
                this.WorkspaceMode = 'preview';
                this.activeLiveDigestTypeId = null;
                this.activeLiveProcessRunId = null;
                return;
            }

            this.WorkspaceMode = 'live';
            this.activeLiveDigestTypeId = firstType?.ID ?? null;
            this.activeLiveProcessRunId = firstRun?.ID ?? null;

            const nextState: RecordDigestWorkspaceState = {
                ...this.WorkspaceState,
                Studio: firstType
                    ? {
                        ...this.WorkspaceState.Studio,
                        TypeKey: firstType.TypeKey,
                        DisplayName: firstType.Name,
                        Status: firstType.Status,
                        Revision: firstType.Revision,
                        Sources: liveSources
                            .filter((s) => UUIDsEqual(s.RecordDigestTypeID, firstType.ID))
                            .map((s) => ({
                                SourceID: s.ID,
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
            // Retain synthetic preview cleanly if metadata queries fail
        }
    }
}

/** Tree-shaking anchor retained by RecordDigestsDashboardsModule & manifests. */
export function LoadRecordDigestsDashboardResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordDigestsResource').
}
