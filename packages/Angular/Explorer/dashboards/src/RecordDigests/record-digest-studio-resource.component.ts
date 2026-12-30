import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnInit,
    inject,
} from '@angular/core';
import { CompositeKey, type IRunViewProvider, RunView } from '@memberjunction/core';
import {
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
    type ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildSyntheticICFWorkspaceState,
    type RecordDigestWorkspaceState,
    type StudioSurfaceData,
} from '@memberjunction/record-digests-core';
import type { RecordDigestOpenRecordEvent } from '@memberjunction/ng-record-digests';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

const MAX_AGENT_CONTEXT_TYPES = 25; // Cap published agent-context digest type list to 25 entries per dashboards CLAUDE.md
const DEFAULT_NEW_TYPE_MAX_COST_USD = 0.35; // Default per-digest USD budget when authoring a new digest type
const DEFAULT_NEW_TYPE_TARGET_WORDS = 450; // Default narrative length in words for a new digest type

class PolicySaveMutex {
    private readonly tails = new Map<string, Promise<void>>();

    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const k = key.trim().toLowerCase();
        const prev = this.tails.get(k) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        const next = prev.then(() => gate);
        this.tails.set(k, next);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(k) === next) {
                this.tails.delete(k);
            }
        }
    }
}

const globalPolicySaveMutex = new PolicySaveMutex();

/**
 * Knowledge Hub -> `Digests` tab (`RecordDigestStudioResource`).
 *
 * Houses the Digest Types & Multi-App Sources Studio alongside `Feature Pipelines` and `Classify`:
 * - Multi-type switcher with `?typeKey=` query-param round-trip
 * - H15-hardened optimistic Revision CAS & transactional source allowlist persistence
 * - Create new `MJ: Record Digest Types` flow
 * - Direct cross-link to `Admin -> System & Dev -> Record Processes` pre-filtered to `workType=Record Digest`
 *
 * SAFETY BOUNDARY (Agent Tools): exposes only read/navigation tools (`SelectDigestType`,
 * `RefreshDigestTypes`, `OpenBatchRunsQueue`, `OpenDigestTypeRecord`). Policy saves and digest
 * type creation remain strictly user-initiated UI actions.
 */
@RegisterClass(BaseResourceComponent, 'RecordDigestStudioResource')
@Component({
    standalone: false,
    selector: 'mj-record-digest-studio-resource',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-record-digest-studio-resource',
        style: 'display:block;width:100%;height:100%;min-height:0;',
    },
    template: `
        <mj-page-layout>
            <mj-page-header
                Title="Digests"
                Icon="fa-solid fa-book-open-reader"
                Subtitle="Configure AI record digest types, hard budgets, and modular multi-app source allowlists">
                <div actions>
                    <button type="button" mjButton variant="secondary" size="sm" (click)="OpenBatchRuns()">
                        <i class="fa-solid fa-bars-progress" aria-hidden="true"></i>
                        View Batch Runs
                    </button>
                    <mj-refresh-button [Loading]="IsLoading" (Clicked)="RefreshData()"></mj-refresh-button>
                    <button type="button" mjButton variant="primary" size="sm" (click)="ToggleCreateForm()">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                        New Digest Type
                    </button>
                </div>
                <div toolbar>
                    <div class="rds-toolbar-row">
                        @if (LiveTypes.length > 0) {
                            <label class="rds-select-label" for="rds-type-picker">Digest Type</label>
                            <select
                                id="rds-type-picker"
                                class="rds-select"
                                [value]="SelectedTypeKey"
                                (change)="OnDigestTypeSelectEvent($event)">
                                @for (dt of LiveTypes; track dt.ID) {
                                    <option [value]="dt.TypeKey" [selected]="dt.TypeKey === SelectedTypeKey">{{ dt.Name }} ({{ dt.TypeKey }})</option>
                                }
                            </select>
                            <button type="button" mjButton variant="secondary" size="sm" (click)="OpenSelectedTypeRecord()">
                                <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                                Open Record
                            </button>
                        }
                    </div>
                </div>
            </mj-page-header>

            <mj-page-body>
                @if (StatusBanner) {
                    <div class="rds-banner" [class.rds-banner--error]="StatusBannerTone === 'error'" [class.rds-banner--info]="StatusBannerTone === 'info'">
                        {{ StatusBanner }}
                    </div>
                }

                @if (ShowCreateForm) {
                    <section class="rds-create-panel" aria-label="Create Record Digest Type">
                        <h3 class="rds-create-title">Create Record Digest Type</h3>
                        <div class="rds-form-grid">
                            <div class="rds-field">
                                <label for="rds-new-name">Display Name</label>
                                <input id="rds-new-name" type="text" [(ngModel)]="NewTypeName" placeholder="e.g. Executive Member Dossier" />
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-key">Type Key</label>
                                <input id="rds-new-key" type="text" [(ngModel)]="NewTypeKey" placeholder="e.g. common.person.executive" />
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-entity">Target Entity</label>
                                <select id="rds-new-entity" [(ngModel)]="NewTypeEntityId">
                                    <option value="">Select an entity…</option>
                                    @for (ent of AvailableEntities; track ent.ID) {
                                        <option [value]="ent.ID">{{ ent.Name }}</option>
                                    }
                                </select>
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-cost">Max Cost Cap (USD)</label>
                                <input id="rds-new-cost" type="number" step="0.05" min="0.05" [(ngModel)]="NewTypeMaxCostUSD" />
                            </div>
                        </div>
                        <div class="rds-form-actions">
                            <button type="button" mjButton variant="primary" size="sm" [disabled]="IsSavingNewType" (click)="CreateDigestType()">
                                Create Digest Type
                            </button>
                            <button type="button" mjButton variant="secondary" size="sm" (click)="ToggleCreateForm()">
                                Cancel
                            </button>
                        </div>
                    </section>
                }

                <mj-record-digest-workspace
                    [State]="WorkspaceState"
                    ActiveTab="studio"
                    [HideSubnav]="true"
                    [Mode]="WorkspaceMode"
                    (TypePolicySaved)="OnTypePolicySaved($event)"
                    (RecordOpenRequested)="OnRecordOpenRequested($event)"
                />
            </mj-page-body>
        </mj-page-layout>
    `,
    styleUrls: ['./record-digest-studio-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordDigestStudioResourceComponent
    extends BaseResourceComponent
    implements OnInit
{
    private readonly cdr = inject(ChangeDetectorRef);

    public WorkspaceState: RecordDigestWorkspaceState = {
        ...BuildSyntheticICFWorkspaceState(),
        ActiveTab: 'studio',
    };
    public WorkspaceMode: 'live' | 'preview' = 'preview';
    public IsLoading = false;
    public LiveTypes: MJRecordDigestTypeEntity[] = [];
    public SelectedTypeKey = '';
    public StatusBanner: string | null = null;
    public StatusBannerTone: 'info' | 'error' = 'info';

    public ShowCreateForm = false;
    public IsSavingNewType = false;
    public NewTypeName = '';
    public NewTypeKey = '';
    public NewTypeEntityId = '';
    public NewTypeMaxCostUSD = DEFAULT_NEW_TYPE_MAX_COST_USD;
    public AvailableEntities: Array<{ ID: string; Name: string }> = [];

    private liveSources: MJRecordDigestTypeSourceEntity[] = [];
    private activeLiveDigestTypeId: string | null = null;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Digests';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-book-open-reader';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        const params = this.GetQueryParams();
        if (params['typeKey']) {
            this.SelectedTypeKey = params['typeKey'];
        }
        this.loadAvailableEntities();
        this.registerAgentTools();
        this.NotifyLoadComplete();
        void this.RefreshData();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>): void {
        const nextKey = params['typeKey'] ?? '';
        if (nextKey && nextKey !== this.SelectedTypeKey) {
            this.applySelectedDigestType(nextKey, false);
        }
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
            const [typesRes, sourcesRes] = await rv.RunViews([
                { EntityName: 'MJ: Record Digest Types', ResultType: 'entity_object', OrderBy: 'Name ASC' },
                { EntityName: 'MJ: Record Digest Type Sources', ResultType: 'entity_object', OrderBy: 'Sequence ASC' },
            ]);

            this.LiveTypes = typesRes.Success ? (typesRes.Results as MJRecordDigestTypeEntity[]) : [];
            this.liveSources = sourcesRes.Success ? (sourcesRes.Results as MJRecordDigestTypeSourceEntity[]) : [];

            const initial = this.resolveInitialType();
            if (!initial) {
                this.WorkspaceMode = 'preview';
                this.activeLiveDigestTypeId = null;
                this.SelectedTypeKey = this.WorkspaceState.Studio.TypeKey;
            } else {
                this.WorkspaceMode = 'live';
                this.bindTypeToStudio(initial);
            }
            this.publishAgentContext();
        } catch {
            this.WorkspaceMode = 'preview';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OnDigestTypeSelectEvent(event: Event): void {
        const selectEl = event.target as HTMLSelectElement | null;
        if (selectEl?.value) {
            this.applySelectedDigestType(selectEl.value, true);
        }
    }

    public OnDigestTypeSelected(typeKey: string): void {
        this.applySelectedDigestType(typeKey, true);
    }

    public ToggleCreateForm(): void {
        this.ShowCreateForm = !this.ShowCreateForm;
        this.StatusBanner = null;
        this.cdr.markForCheck();
    }

    public async CreateDigestType(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || this.IsSavingNewType) {
            return;
        }
        const name = this.NewTypeName.trim();
        const typeKey = this.NewTypeKey.trim();
        if (!name || !typeKey || !this.NewTypeEntityId) {
            this.setBanner('Display Name, Type Key, and Target Entity are required.', 'error');
            return;
        }

        this.IsSavingNewType = true;
        this.cdr.markForCheck();
        try {
            const entity = await provider.GetEntityObject<MJRecordDigestTypeEntity>(
                'MJ: Record Digest Types',
                provider.CurrentUser,
            );
            entity.Name = name;
            entity.TypeKey = typeKey;
            entity.EntityID = this.NewTypeEntityId;
            entity.Purpose = 'Executive Briefing';
            entity.TargetWords = DEFAULT_NEW_TYPE_TARGET_WORDS;
            entity.MaxCostUSD = Number(this.NewTypeMaxCostUSD || DEFAULT_NEW_TYPE_MAX_COST_USD);
            entity.OwnerApp = 'core';
            entity.Status = 'Active';
            entity.RunAsUserID = provider.CurrentUser?.ID ?? '';

            const saved = await entity.Save();
            if (!saved) {
                this.setBanner(entity.LatestResult?.CompleteMessage ?? 'Failed to create digest type.', 'error');
                return;
            }

            this.ShowCreateForm = false;
            this.NewTypeName = '';
            this.NewTypeKey = '';
            this.SelectedTypeKey = entity.TypeKey;
            this.setBanner(`Created digest type '${entity.Name}'.`, 'info');
            await this.RefreshData();
        } catch (err) {
            this.setBanner(err instanceof Error ? err.message : String(err), 'error');
        } finally {
            this.IsSavingNewType = false;
            this.cdr.markForCheck();
        }
    }

    public async OpenBatchRuns(): Promise<void> {
        const adminApp = this.ProviderToUse?.Applications?.find((a) => a.Name === 'Admin');
        if (!adminApp || !this.navigationService) {
            return;
        }
        await this.navigationService.SwitchToApp(adminApp.ID, 'System & Dev', {
            section: 'record-processes',
            workType: 'Record Digest',
        });
    }

    public OpenSelectedTypeRecord(): void {
        if (!this.activeLiveDigestTypeId || !this.navigationService) {
            return;
        }
        this.navigationService.OpenEntityRecord(
            'MJ: Record Digest Types',
            CompositeKey.FromID(this.activeLiveDigestTypeId),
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

    public async OnTypePolicySaved(studio: StudioSurfaceData): Promise<void> {
        const provider = this.ProviderToUse;
        if (!provider || !this.activeLiveDigestTypeId) {
            return;
        }
        const targetTypeId = this.activeLiveDigestTypeId;
        // H15: Serialize revision verification + source reads + transactional commit per digest type ID.
        return globalPolicySaveMutex.Run(targetTypeId, async () => {
            await this.executeTransactionalPolicySave(provider, targetTypeId, studio);
        });
    }

    private async executeTransactionalPolicySave(
        provider: NonNullable<RecordDigestStudioResourceComponent['ProviderToUse']>,
        targetTypeId: string,
        studio: StudioSurfaceData,
    ): Promise<void> {
        const previousConfirmedState = this.WorkspaceState;
        const dtype = await provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types');
        if (!(await dtype.Load(targetTypeId))) {
            throw new Error(`Record Digest Type '${targetTypeId}' could not be loaded`);
        }

        // H15: Optimistic concurrency check — reject stale snapshot saves.
        if (Number(dtype.Revision ?? 1) !== Number(studio.Revision)) {
            this.WorkspaceState = previousConfirmedState;
            this.cdr.markForCheck();
            throw new Error(
                `Record Digest Type policy conflict: expected revision ${studio.Revision}, but server is at revision ${dtype.Revision}`,
            );
        }

        const dirtySources = await this.collectDirtySourceMutations(provider, dtype.ID, studio, previousConfirmedState);
        await this.commitPolicyChanges(provider, dtype, dirtySources, previousConfirmedState);

        this.WorkspaceState = {
            ...this.WorkspaceState,
            Studio: {
                ...studio,
                Revision: Number(dtype.Revision ?? studio.Revision + 1),
                EditedSourceKeys: [],
            },
        };
        this.setBanner(`Saved '${dtype.Name}' policy (Revision ${dtype.Revision}).`, 'info');
        this.cdr.markForCheck();
    }

    private async collectDirtySourceMutations(
        provider: NonNullable<RecordDigestStudioResourceComponent['ProviderToUse']>,
        typeId: string,
        studio: StudioSurfaceData,
        previousConfirmedState: RecordDigestWorkspaceState,
    ): Promise<Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean; nextEnabled: boolean }>> {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const srcRes = await rv.RunView<MJRecordDigestTypeSourceEntity>({
            EntityName: 'MJ: Record Digest Type Sources',
            ExtraFilter: `RecordDigestTypeID = '${EscapeSQLString(typeId)}'`,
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
            uiRowsByTuple.set(`${r.OwnerApp} ${r.SourceKey} ${r.Sequence}`, r);
        }

        const explicitEditedIds = studio.EditedSourceKeys ? new UUIDSet(studio.EditedSourceKeys) : null;
        const explicitEditedTokens = studio.EditedSourceKeys ? new Set(studio.EditedSourceKeys) : null;
        const dirty: Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean; nextEnabled: boolean }> = [];

        for (const srcEntity of srcRes.Results ?? []) {
            const uiRow =
                uiRowsById.Get(srcEntity.ID) ??
                uiRowsByTuple.get(`${srcEntity.OwnerApp} ${srcEntity.SourceKey} ${srcEntity.Sequence}`);
            if (!uiRow) {
                continue;
            }
            if (explicitEditedIds && explicitEditedTokens) {
                const tupleToken = `${srcEntity.OwnerApp}::${srcEntity.SourceKey}::${srcEntity.Sequence}`;
                if (!explicitEditedIds.Has(srcEntity.ID) && !explicitEditedTokens.has(tupleToken)) {
                    continue;
                }
            }
            if (srcEntity.Enabled !== uiRow.Enabled) {
                dirty.push({ entity: srcEntity, prevEnabled: srcEntity.Enabled, nextEnabled: uiRow.Enabled });
            }
        }
        return dirty;
    }

    private async commitPolicyChanges(
        provider: NonNullable<RecordDigestStudioResourceComponent['ProviderToUse']>,
        dtype: MJRecordDigestTypeEntity,
        dirtySources: Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean; nextEnabled: boolean }>,
        previousConfirmedState: RecordDigestWorkspaceState,
    ): Promise<void> {
        const hasTxGroup = typeof (provider as { CreateTransactionGroup?: unknown }).CreateTransactionGroup === 'function';
        if (hasTxGroup) {
            const tg = await provider.CreateTransactionGroup();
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
                    throw new Error(`Failed queueing transactional save for source '${change.entity.SourceKey}'`);
                }
            }
            if (!(await tg.Submit())) {
                this.WorkspaceState = previousConfirmedState;
                this.cdr.markForCheck();
                throw new Error(`Transactional policy save failed for digest type '${dtype.TypeKey}'`);
            }
            return;
        }

        const committed: Array<{ entity: MJRecordDigestTypeSourceEntity; prevEnabled: boolean }> = [];
        try {
            for (const change of dirtySources) {
                change.entity.Enabled = change.nextEnabled;
                if (!(await change.entity.Save())) {
                    throw new Error(
                        change.entity.LatestResult?.CompleteMessage ??
                            `Failed saving source '${change.entity.SourceKey}'`,
                    );
                }
                committed.push({ entity: change.entity, prevEnabled: change.prevEnabled });
            }
            dtype.Revision = Number(dtype.Revision ?? 1) + 1;
            if (!(await dtype.Save())) {
                throw new Error(
                    dtype.LatestResult?.CompleteMessage ??
                        `Failed saving revision bump for digest type '${dtype.TypeKey}'`,
                );
            }
        } catch (err) {
            for (const item of committed.reverse()) {
                try {
                    item.entity.Enabled = item.prevEnabled;
                    await item.entity.Save();
                } catch {
                    // Best-effort rollback when TransactionGroup is unavailable
                }
            }
            this.WorkspaceState = previousConfirmedState;
            this.cdr.markForCheck();
            throw err;
        }
    }

    private resolveInitialType(): MJRecordDigestTypeEntity | undefined {
        if (this.SelectedTypeKey) {
            const matched = this.LiveTypes.find(
                (t) => t.TypeKey.toLowerCase() === this.SelectedTypeKey.toLowerCase(),
            );
            if (matched) {
                return matched;
            }
        }
        const typeIdsWithSources = new UUIDSet(this.liveSources.map((s) => s.RecordDigestTypeID));
        return this.LiveTypes.find((t) => typeIdsWithSources.Has(t.ID)) ?? this.LiveTypes[0];
    }

    private applySelectedDigestType(typeKey: string, syncUrl: boolean): void {
        const match = this.LiveTypes.find((t) => t.TypeKey.toLowerCase() === typeKey.toLowerCase());
        if (!match) {
            return;
        }
        this.bindTypeToStudio(match);
        if (syncUrl) {
            this.UpdateQueryParams({ typeKey: match.TypeKey });
        }
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private bindTypeToStudio(dtype: MJRecordDigestTypeEntity): void {
        this.activeLiveDigestTypeId = dtype.ID;
        this.SelectedTypeKey = dtype.TypeKey;
        const sources = this.liveSources
            .filter((s) => UUIDsEqual(s.RecordDigestTypeID, dtype.ID))
            .map((s) => ({
                SourceID: s.ID,
                Sequence: s.Sequence,
                SourceKey: s.SourceKey,
                Kind: s.Kind,
                OwnerApp: s.OwnerApp,
                EngineLabel: s.SourceEntity || s.Kind,
                TrustGateLabel: s.TrustTier,
                LimitsLabel: `max ${s.MaxRecords} rows`,
                Enabled: s.Enabled,
            }));

        this.WorkspaceState = {
            ...this.WorkspaceState,
            ActiveTab: 'studio',
            Studio: {
                ...this.WorkspaceState.Studio,
                TypeKey: dtype.TypeKey,
                DisplayName: dtype.Name,
                Status: dtype.Status,
                Revision: dtype.Revision,
                OwnerApp: dtype.OwnerApp,
                TargetEntityName: dtype.Entity ?? this.WorkspaceState.Studio.TargetEntityName,
                MaxCostUSD: dtype.MaxCostUSD,
                MaxDurationSeconds: dtype.MaxDurationSeconds,
                MaxDepth: dtype.MaxDepth,
                MaxRecords: dtype.MaxRecords,
                TargetWords: dtype.TargetWords,
                AudienceLabel: dtype.ReaderRole ?? this.WorkspaceState.Studio.AudienceLabel,
                Sources: sources,
                EditedSourceKeys: [],
            },
        };
    }

    private loadAvailableEntities(): void {
        const entities = this.ProviderToUse?.Entities ?? [];
        this.AvailableEntities = entities
            .map((e) => ({ ID: e.ID, Name: e.Name }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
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
            Surface: 'KnowledgeHub.Digests',
            Mode: this.WorkspaceMode,
            DigestTypeCount: this.LiveTypes.length,
            SelectedTypeKey: this.SelectedTypeKey,
            SelectedTypeName: this.WorkspaceState.Studio.DisplayName,
            SelectedTypeRevision: this.WorkspaceState.Studio.Revision,
            SourceCount: this.WorkspaceState.Studio.Sources.length,
            AvailableDigestTypes: this.LiveTypes.slice(0, MAX_AGENT_CONTEXT_TYPES).map((t) => t.TypeKey),
        });
    }

    private registerAgentTools(): void {
        if (!this.navigationService) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SelectDigestType',
                Description: 'Switch the active Record Digest Type displayed in Knowledge Hub Digests Studio.',
                ParameterSchema: {
                    type: 'object',
                    properties: { TypeKey: { type: 'string', description: 'Digest TypeKey or Name' } },
                    required: ['TypeKey'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const key = typeof params['TypeKey'] === 'string' ? params['TypeKey'].trim() : '';
                    const match = this.LiveTypes.find(
                        (t) =>
                            t.TypeKey.toLowerCase() === key.toLowerCase() ||
                            t.Name.toLowerCase() === key.toLowerCase(),
                    );
                    if (!match) {
                        return { Success: false, ErrorMessage: `Digest type '${key}' not found.` };
                    }
                    this.applySelectedDigestType(match.TypeKey, true);
                    return { Success: true, Data: { TypeKey: match.TypeKey, Name: match.Name } };
                },
            },
            {
                Name: 'RefreshDigestTypes',
                Description: 'Reload live Record Digest Types and Multi-App Sources metadata.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.RefreshData();
                    return { Success: true, Data: { DigestTypeCount: this.LiveTypes.length } };
                },
            },
            {
                Name: 'OpenBatchRunsQueue',
                Description: 'Navigate to Admin -> System & Dev -> Record Processes filtered to Record Digest.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.OpenBatchRuns();
                    return { Success: true };
                },
            },
            {
                Name: 'OpenDigestTypeRecord',
                Description: 'Open the currently selected Record Digest Type entity form for viewing.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.OpenSelectedTypeRecord();
                    return { Success: true, Data: { DigestTypeID: this.activeLiveDigestTypeId } };
                },
            },
        ]);
    }
}

/** Tree-shaking anchor retained by RecordDigestsDashboardsModule & manifests. */
export function LoadRecordDigestStudioResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordDigestStudioResource').
}
