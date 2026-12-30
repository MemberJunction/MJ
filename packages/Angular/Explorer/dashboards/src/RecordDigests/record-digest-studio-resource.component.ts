import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnInit,
    inject,
} from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
    type ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type RecordDigestWorkspaceState,
    type StudioSurfaceData,
} from '@memberjunction/record-digests-core';
import type { RecordDigestOpenRecordEvent } from '@memberjunction/ng-record-digests';
import { InvalidateDigestTypesCache } from '@memberjunction/ng-core-entity-forms';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

const MAX_AGENT_CONTEXT_TYPES = 25; // Cap published agent-context digest type list to 25 entries
const DEFAULT_NEW_TYPE_MAX_COST_USD = 0.35; // Default per-digest USD budget when authoring a new digest type
const DEFAULT_NEW_TYPE_TARGET_WORDS = 450; // Default narrative length in words for a new digest type
const DEFAULT_NEW_TYPE_MAX_DURATION_SEC = 60; // Default runtime budget in seconds for a new digest type
const DEFAULT_NEW_TYPE_MAX_DEPTH = 2; // Default FK traversal depth for a new digest type
const DEFAULT_NEW_TYPE_MAX_RECORDS = 50; // Default evidence record budget for a new digest type

interface SimpleRoleOption {
    ID: string;
    Name: string;
}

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

function buildEmptyWorkspaceState(): RecordDigestWorkspaceState {
    return {
        ActiveTab: 'studio',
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
            MaxCostUSD: DEFAULT_NEW_TYPE_MAX_COST_USD,
            MaxDurationSeconds: DEFAULT_NEW_TYPE_MAX_DURATION_SEC,
            MaxDepth: DEFAULT_NEW_TYPE_MAX_DEPTH,
            MaxRecords: DEFAULT_NEW_TYPE_MAX_RECORDS,
            TargetWords: DEFAULT_NEW_TYPE_TARGET_WORDS,
            AudienceLabel: '',
            Sources: [],
            EditedSourceKeys: [],
            CommittedSourceEnabled: {},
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
            SettledCostUSD: 0,
            ReservedCostUSD: 0,
            CostCapUSD: 0,
            ActiveWorkerCount: 0,
            RetriedCount: 0,
            ReviewHoldCount: 0,
            ActiveSlotIndex: 0,
            SlotHistogram: [],
            SchedulePolicies: [],
        },
    };
}

/**
 * Knowledge Hub -> `Digests` tab (`RecordDigestStudioResource`).
 *
 * Houses the Digest Types & Multi-App Sources Studio alongside `Feature Pipelines` and `Classify`:
 * - Multi-type switcher keyed by immutable `RecordDigestType.ID` (distinguishes duplicate TypeKeys across entities)
 * - `?typeId=` (primary) and `?typeKey=` (when uniquely resolvable) query-param round-trip
 * - Atomic `TransactionGroup` Revision CAS & source allowlist persistence with per-type save serialization
 * - Create new `MJ: Record Digest Types` flow requiring valid `TargetEntityID` and `ReaderRoleID` (defaults to Draft)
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
                                [value]="SelectedTypeId"
                                (change)="OnDigestTypeSelectEvent($event)">
                                @for (dt of LiveTypes; track dt.ID) {
                                    <option [value]="dt.ID" [selected]="IsSelectedDigestType(dt.ID)">
                                        {{ FormatDigestTypeOptionLabel(dt) }}
                                    </option>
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
                                <label for="rds-new-role">Reader Audience Role</label>
                                <select id="rds-new-role" [(ngModel)]="NewTypeReaderRoleId">
                                    <option value="">Select reader role…</option>
                                    @for (role of AvailableRoles; track role.ID) {
                                        <option [value]="role.ID">{{ role.Name }}</option>
                                    }
                                </select>
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-purpose">Purpose</label>
                                <input id="rds-new-purpose" type="text" [(ngModel)]="NewTypePurpose" placeholder="Account Brief" />
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-cost">Max Cost (USD)</label>
                                <input id="rds-new-cost" type="number" step="0.05" min="0.05" [(ngModel)]="NewTypeMaxCostUSD" />
                            </div>
                            <div class="rds-field">
                                <label for="rds-new-words">Target Words</label>
                                <input id="rds-new-words" type="number" step="50" min="100" [(ngModel)]="NewTypeTargetWords" />
                            </div>
                        </div>
                        <div class="rds-create-actions">
                            <button
                                type="button"
                                mjButton
                                variant="primary"
                                size="sm"
                                [disabled]="IsCreatingType || !CanSubmitNewType"
                                (click)="CreateDigestType()">
                                Create Draft Digest Type
                            </button>
                            <button type="button" mjButton variant="secondary" size="sm" (click)="ToggleCreateForm()">
                                Cancel
                            </button>
                        </div>
                    </section>
                }

                @if (IsLoading && !HasLoadedOnce) {
                    <div class="rds-state-card">
                        <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                        <span>Loading configured Record Digest Types…</span>
                    </div>
                } @else if (LoadError) {
                    <div class="rds-state-card rds-state-card--error" role="alert">
                        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                        <span>{{ LoadError }}</span>
                        <button type="button" mjButton variant="primary" size="sm" (click)="RefreshData()">
                            Retry
                        </button>
                    </div>
                } @else if (LiveTypes.length === 0) {
                    <div class="rds-state-card">
                        <i class="fa-solid fa-book-open-reader" aria-hidden="true"></i>
                        <span>No Record Digest Types are configured yet. Click <strong>New Digest Type</strong> to create one.</span>
                    </div>
                } @else {
                    <mj-record-digest-workspace
                        [State]="WorkspaceState"
                        [ActiveTab]="'studio'"
                        [HideSubnav]="true"
                        [Mode]="'live'"
                        (TypePolicySaved)="OnSavePolicy($event)"
                        (StudioStateChanged)="OnStudioStateChanged($event)"
                        (RecordOpenRequested)="OnRecordOpenRequested($event)">
                    </mj-record-digest-workspace>
                }
            </mj-page-body>
        </mj-page-layout>
    `,
    styleUrls: ['./record-digest-studio-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordDigestStudioResourceComponent extends BaseResourceComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);

    public WorkspaceState: RecordDigestWorkspaceState = buildEmptyWorkspaceState();
    public LiveTypes: MJRecordDigestTypeEntity[] = [];
    public AvailableEntities: Array<{ ID: string; Name: string }> = [];
    public AvailableRoles: SimpleRoleOption[] = [];

    /** Selected immutable `RecordDigestType.ID` (distinguishes duplicate TypeKeys across entities). */
    public SelectedTypeId = '';
    /** Convenience getter for the selected type's `TypeKey`. */
    public SelectedTypeKey = '';

    public IsLoading = false;
    public HasLoadedOnce = false;
    public LoadError: string | null = null;
    public StatusBanner: string | null = null;
    public StatusBannerTone: 'info' | 'error' = 'info';

    public ShowCreateForm = false;
    public IsCreatingType = false;
    public NewTypeName = '';
    public NewTypeKey = '';
    public NewTypeEntityId = '';
    public NewTypeReaderRoleId = '';
    public NewTypePurpose = 'Account Brief';
    public NewTypeMaxCostUSD = DEFAULT_NEW_TYPE_MAX_COST_USD;
    public NewTypeTargetWords = DEFAULT_NEW_TYPE_TARGET_WORDS;

    private liveSources: MJRecordDigestTypeSourceEntity[] = [];
    private activeDigestTypeEntity: MJRecordDigestTypeEntity | null = null;
    private requestedTypeId: string | null = null;
    private requestedTypeKey: string | null = null;
    private hasLiveQueryParams = false;
    private selectionGeneration = 0;
    private loadGeneration = 0;

    public get CanSubmitNewType(): boolean {
        return Boolean(
            this.NewTypeName.trim() &&
            this.NewTypeKey.trim() &&
            this.NewTypeEntityId.trim() &&
            this.NewTypeReaderRoleId.trim() &&
            Number(this.NewTypeMaxCostUSD) > 0 &&
            Number(this.NewTypeTargetWords) > 0,
        );
    }

    public IsSelectedDigestType(id: string): boolean {
        return UUIDsEqual(id, this.SelectedTypeId);
    }

    public FormatDigestTypeOptionLabel(dt: MJRecordDigestTypeEntity): string {
        const entName = this.ProviderToUse.EntityByID(dt.EntityID)?.Name;
        return entName ? `${dt.Name} (${dt.TypeKey} · ${entName})` : `${dt.Name} (${dt.TypeKey})`;
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const cfg = (this.Data?.Configuration ?? {}) as Record<string, unknown>;
        const restoredQp = this.GetQueryParams();
        if (!this.hasLiveQueryParams) {
            const rawId = restoredQp['typeId'] || (typeof cfg['typeId'] === 'string' ? cfg['typeId'] : '');
            const rawKey = restoredQp['typeKey'] || (typeof cfg['typeKey'] === 'string' ? cfg['typeKey'] : '');
            if (rawId.trim()) {
                this.requestedTypeId = rawId.trim();
            }
            if (rawKey.trim()) {
                this.requestedTypeKey = rawKey.trim();
            }
        }
        this.AvailableEntities = [...this.ProviderToUse.Entities]
            .map((e) => ({ ID: e.ID, Name: e.Name }))
            .sort((a, b) => a.Name.localeCompare(b.Name));

        this.registerStudioAgentTools();
        await this.RefreshData();
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.hasLiveQueryParams = true;
        const incomingId = params['typeId']?.trim() || null;
        const incomingKey = params['typeKey']?.trim() || null;
        this.requestedTypeId = incomingId;
        this.requestedTypeKey = incomingKey;

        if (!this.HasLoadedOnce || this.LiveTypes.length === 0) {
            return;
        }
        const resolved = this.resolveRequestedType();
        if (resolved === 'ambiguous') {
            this.SelectedTypeId = '';
            this.SelectedTypeKey = '';
            this.activeDigestTypeEntity = null;
            this.WorkspaceState = buildEmptyWorkspaceState();
            this.publishStudioAgentContext();
            this.cdr.markForCheck();
        } else if (resolved && !UUIDsEqual(resolved.ID, this.SelectedTypeId)) {
            this.applySelectedDigestTypeById(resolved.ID, false);
        } else if (!incomingId && !incomingKey && this.LiveTypes[0] && !UUIDsEqual(this.LiveTypes[0].ID, this.SelectedTypeId)) {
            this.applySelectedDigestTypeById(this.LiveTypes[0].ID, false);
        }
    }

    public async RefreshData(): Promise<void> {
        const gen = ++this.loadGeneration;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const [typesRes, sourcesRes, rolesRes] = await rv.RunViews<MJRecordDigestTypeEntity | MJRecordDigestTypeSourceEntity | SimpleRoleOption>([
                {
                    EntityName: 'MJ: Record Digest Types',
                    OrderBy: 'Name ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: 'MJ: Record Digest Type Sources',
                    OrderBy: 'Sequence ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: 'MJ: Roles',
                    Fields: ['ID', 'Name'],
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
            ]);
            if (gen !== this.loadGeneration) {
                return;
            }
            if (!typesRes?.Success) {
                throw new Error(typesRes?.ErrorMessage || 'Unable to load Record Digest Types.');
            }

            this.LiveTypes = (typesRes.Results ?? []) as MJRecordDigestTypeEntity[];
            this.liveSources = (sourcesRes?.Success ? sourcesRes.Results : []) as MJRecordDigestTypeSourceEntity[];
            this.AvailableRoles = (rolesRes?.Success ? rolesRes.Results : []) as SimpleRoleOption[];
            this.HasLoadedOnce = true;

            if (this.LiveTypes.length === 0) {
                this.SelectedTypeId = '';
                this.SelectedTypeKey = '';
                this.activeDigestTypeEntity = null;
                this.WorkspaceState = buildEmptyWorkspaceState();
                this.publishStudioAgentContext();
                return;
            }

            const resolved = this.resolveRequestedType();
            if (resolved === 'ambiguous') {
                this.SelectedTypeId = '';
                this.SelectedTypeKey = '';
                this.activeDigestTypeEntity = null;
                this.WorkspaceState = buildEmptyWorkspaceState();
                this.publishStudioAgentContext();
                return;
            }
            const target = resolved ?? this.LiveTypes.find((t) => UUIDsEqual(t.ID, this.SelectedTypeId)) ?? this.LiveTypes[0];
            this.applySelectedDigestTypeById(target.ID, false);
        } catch (err) {
            if (gen !== this.loadGeneration) {
                return;
            }
            this.LiveTypes = [];
            this.liveSources = [];
            this.SelectedTypeId = '';
            this.SelectedTypeKey = '';
            this.activeDigestTypeEntity = null;
            this.WorkspaceState = buildEmptyWorkspaceState();
            this.LoadError = err instanceof Error ? err.message : String(err);
            this.publishStudioAgentContext();
        } finally {
            if (gen === this.loadGeneration) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    public OnDigestTypeSelectEvent(event: Event): void {
        const selectEl = event.target as HTMLSelectElement | null;
        if (selectEl?.value) {
            this.applySelectedDigestTypeById(selectEl.value, true);
        }
    }

    public OnDigestTypeSelected(typeIdOrKey: string): void {
        const matched = this.findTypeByIdOrKey(typeIdOrKey);
        if (matched === 'ambiguous') {
            this.setBanner(`Ambiguous TypeKey '${typeIdOrKey}' — select by immutable Digest Type ID.`, 'error');
            return;
        }
        if (matched) {
            this.applySelectedDigestTypeById(matched.ID, true);
        }
    }

    public ToggleCreateForm(): void {
        this.ShowCreateForm = !this.ShowCreateForm;
        this.cdr.markForCheck();
    }

    public async CreateDigestType(): Promise<void> {
        if (!this.CanSubmitNewType || this.IsCreatingType) {
            return;
        }
        const currentUserId = this.ProviderToUse.CurrentUser?.ID;
        if (!currentUserId) {
            this.setBanner('Cannot create a Digest Type without an authenticated user principal.', 'error');
            return;
        }

        const maxCost = Number(this.NewTypeMaxCostUSD);
        const targetWords = Math.round(Number(this.NewTypeTargetWords));
        if (!Number.isFinite(maxCost) || maxCost <= 0 || !Number.isFinite(targetWords) || targetWords < 100) {
            this.setBanner('Max Cost (USD) must be > 0 and Target Words must be >= 100.', 'error');
            return;
        }

        this.IsCreatingType = true;
        this.cdr.markForCheck();
        try {
            const entity = await this.ProviderToUse.GetEntityObject<MJRecordDigestTypeEntity>(
                'MJ: Record Digest Types',
                this.ProviderToUse.CurrentUser,
            );
            entity.NewRecord();
            entity.Name = this.NewTypeName.trim();
            entity.TypeKey = this.NewTypeKey.trim();
            entity.EntityID = this.NewTypeEntityId;
            entity.ReaderRoleID = this.NewTypeReaderRoleId;
            entity.Purpose = this.NewTypePurpose.trim() || 'Account Brief';
            entity.OwnerApp = 'core';
            entity.Status = 'Draft';
            entity.MaxCostUSD = maxCost;
            entity.TargetWords = targetWords;
            entity.MaxDurationSeconds = DEFAULT_NEW_TYPE_MAX_DURATION_SEC;
            entity.MaxDepth = DEFAULT_NEW_TYPE_MAX_DEPTH;
            entity.MaxRecords = DEFAULT_NEW_TYPE_MAX_RECORDS;
            entity.RunAsUserID = currentUserId;
            entity.Revision = 1;

            const saved = await entity.Save();
            if (!saved) {
                throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to create Record Digest Type');
            }

            InvalidateDigestTypesCache(this.ProviderToUse);
            this.ShowCreateForm = false;
            this.NewTypeName = '';
            this.NewTypeKey = '';
            this.NewTypeReaderRoleId = '';
            this.requestedTypeId = entity.ID;
            this.requestedTypeKey = null;
            this.setBanner(`Created Draft digest type '${entity.Name}'. Configure sources and set Status to Active when ready.`, 'info');
            await this.RefreshData();
            this.UpdateQueryParams({ typeId: entity.ID, typeKey: null });
        } catch (err) {
            this.setBanner(err instanceof Error ? err.message : String(err), 'error');
        } finally {
            this.IsCreatingType = false;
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
        if (!this.activeDigestTypeEntity || !this.navigationService) {
            return;
        }
        this.navigationService.OpenEntityRecord(
            'MJ: Record Digest Types',
            CompositeKey.FromID(this.activeDigestTypeEntity.ID),
        );
    }

    public OnRecordOpenRequested(event: RecordDigestOpenRecordEvent): void {
        if (!this.navigationService || !event.EntityName || !event.RecordID) {
            return;
        }
        const entityInfo = this.ProviderToUse.EntityByName(event.EntityName);
        if (!entityInfo) {
            return;
        }
        this.navigationService.OpenEntityRecord(event.EntityName, CompositeKey.FromURLSegment(entityInfo, event.RecordID));
    }

    public OnStudioStateChanged(studio: StudioSurfaceData): void {
        this.WorkspaceState = { ...this.WorkspaceState, Studio: studio };
    }

    public async OnSavePolicy(studio: StudioSurfaceData): Promise<void> {
        const provider = this.ProviderToUse;
        const targetEntity = this.activeDigestTypeEntity;
        if (!targetEntity) {
            this.setBanner('No live Record Digest Type selected to save.', 'error');
            return;
        }

        const digestTypeId = targetEntity.ID;
        const saveSelectionGen = this.selectionGeneration;
        const lockKey = `${provider.CurrentUser?.ID ?? 'anon'}:${digestTypeId}`;

        try {
            await globalPolicySaveMutex.Run(lockKey, async () => {
                const toEditToken = (src: { SourceID?: string; OwnerApp: string; SourceKey: string; Sequence: number }): string =>
                    src.SourceID || `${src.OwnerApp}::${src.SourceKey}::${src.Sequence}`;
                const expectedRev = Number(targetEntity.Revision ?? 1);
                const submittedEditedSet = new Set(studio.EditedSourceKeys ?? []);
                const submittedEnabledByToken = new Map<string, boolean>(
                    (studio.Sources ?? []).map((s) => [toEditToken(s), Boolean(s.Enabled)]),
                );
                const { CommittedRevision, UpdatedSources } = await this.persistPolicyWithCas(
                    provider,
                    digestTypeId,
                    expectedRev,
                    studio,
                );

                // Reconcile confirmed Revision & source enabled flags into backing catalog (H13)
                const liveType = this.LiveTypes.find((t) => UUIDsEqual(t.ID, digestTypeId));
                if (liveType) {
                    liveType.Revision = CommittedRevision;
                }
                const enabledById = new UUIDMap<boolean>();
                for (const u of UpdatedSources) {
                    enabledById.Set(u.ID, u.Enabled);
                }
                for (const s of this.liveSources) {
                    if (UUIDsEqual(s.RecordDigestTypeID, digestTypeId) && enabledById.Has(s.ID)) {
                        s.Enabled = enabledById.Get(s.ID) ?? s.Enabled;
                    }
                }
                InvalidateDigestTypesCache(provider);

                // Reconcile visible workspace whenever this type is currently selected under the same provider,
                // preserving any newer independent edits tracked by immutable SourceID / editToken (H13).
                if (provider === this.ProviderToUse && UUIDsEqual(this.SelectedTypeId, digestTypeId)) {
                    const updatedType = liveType ?? targetEntity;
                    this.activeDigestTypeEntity = updatedType;
                    const currentStudio = this.WorkspaceState.Studio;
                    const currentEditedTokens = new Set(currentStudio?.EditedSourceKeys ?? []);
                    const currentEnabledByToken = new Map<string, boolean>(
                        (currentStudio?.Sources ?? []).map((s) => [toEditToken(s), Boolean(s.Enabled)]),
                    );
                    const updatedStudio = this.buildStudioSurfaceData(updatedType);
                    const preservedEditedTokens: string[] = [];
                    updatedStudio.Sources = updatedStudio.Sources.map((src) => {
                        const token = toEditToken(src);
                        const isCurrentlyEdited = currentEditedTokens.has(token) || currentEditedTokens.has(src.SourceKey);
                        const currentVal = currentEnabledByToken.get(token);
                        const wasSubmitted = submittedEditedSet.has(token) || submittedEditedSet.has(src.SourceKey);
                        const submittedVal = submittedEnabledByToken.get(token);
                        if (
                            isCurrentlyEdited &&
                            currentVal !== undefined &&
                            (!wasSubmitted || currentVal !== submittedVal)
                        ) {
                            preservedEditedTokens.push(token);
                            return { ...src, Enabled: currentVal };
                        }
                        return src;
                    });
                    updatedStudio.EditedSourceKeys = preservedEditedTokens;
                    this.WorkspaceState = {
                        ...this.WorkspaceState,
                        Studio: updatedStudio,
                    };
                    this.setBanner(`Saved '${updatedType.Name}' policy atomically (Rev ${CommittedRevision}).`, 'info');
                }
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (provider === this.ProviderToUse && UUIDsEqual(this.SelectedTypeId, digestTypeId)) {
                this.setBanner(msg, 'error');
            }
        }
    }

    /**
     * Persists Digest Type revision increment and source allowlist changes atomically in a single
     * server-side TransactionGroup (verified by `MJRecordDigestTypeServerEntity` Revision CAS).
     * Rejects explicitly when transactional execution is unavailable — never falls back to partial writes.
     */
    private async persistPolicyWithCas(
        provider: typeof this.ProviderToUse,
        digestTypeId: string,
        expectedRevision: number,
        studio: StudioSurfaceData,
    ): Promise<{ CommittedRevision: number; UpdatedSources: Array<{ ID: string; Enabled: boolean }> }> {
        const tgProvider = provider as unknown as {
            CreateTransactionGroup?: () => Promise<{
                Submit: () => Promise<boolean>;
            }>;
        };
        if (typeof tgProvider.CreateTransactionGroup !== 'function') {
            throw new Error(
                'Atomic policy save requires a transactional provider (CreateTransactionGroup unavailable).',
            );
        }

        // Pre-submit revision check against live DB
        const freshType = await provider.GetEntityObject<MJRecordDigestTypeEntity>(
            'MJ: Record Digest Types',
            provider.CurrentUser,
        );
        if (!(await freshType.Load(digestTypeId))) {
            throw new Error(`Record Digest Type '${digestTypeId}' could not be loaded.`);
        }
        const liveRevision = Number(freshType.Revision ?? 1);
        if (liveRevision !== expectedRevision) {
            throw new Error(
                `Policy conflict: expected revision ${expectedRevision}, but committed revision is ${liveRevision}. Refresh and retry.`,
            );
        }

        const desiredByKey = new Map<string, boolean>();
        for (const src of studio.Sources) {
            desiredByKey.set(src.SourceKey.toLowerCase(), src.Enabled);
        }

        const rv = RunView.FromMetadataProvider(provider);
        const liveSourcesRes = await rv.RunView<MJRecordDigestTypeSourceEntity>({
            EntityName: 'MJ: Record Digest Type Sources',
            ExtraFilter: `RecordDigestTypeID = '${EscapeSQLString(digestTypeId)}'`,
            ResultType: 'entity_object',
        });
        if (!liveSourcesRes.Success) {
            throw new Error(liveSourcesRes.ErrorMessage || 'Failed to load digest type sources before save.');
        }

        const sourcesForType = liveSourcesRes.Results ?? [];
        const updatedSources: Array<{ ID: string; Enabled: boolean }> = [];
        const nextRevision = expectedRevision + 1;

        const tg = await tgProvider.CreateTransactionGroup();
        freshType.Revision = nextRevision;
        freshType.TransactionGroup = tg as MJRecordDigestTypeEntity['TransactionGroup'];
        if (!(await freshType.Save())) {
            throw new Error(freshType.LatestResult?.CompleteMessage || 'Failed enrolling Digest Type revision update');
        }

        for (const srcEntity of sourcesForType) {
            const desired = desiredByKey.get(srcEntity.SourceKey.toLowerCase());
            if (typeof desired === 'boolean' && Boolean(srcEntity.Enabled) !== desired) {
                srcEntity.Enabled = desired;
                srcEntity.TransactionGroup = tg as MJRecordDigestTypeSourceEntity['TransactionGroup'];
                if (!(await srcEntity.Save())) {
                    throw new Error(
                        srcEntity.LatestResult?.CompleteMessage || `Failed enrolling source '${srcEntity.SourceKey}'`,
                    );
                }
                updatedSources.push({ ID: srcEntity.ID, Enabled: desired });
            }
        }

        const committed = await tg.Submit();
        if (!committed) {
            throw new Error(
                `Policy save conflict: revision ${expectedRevision} was modified concurrently. Refresh and retry.`,
            );
        }

        return { CommittedRevision: nextRevision, UpdatedSources: updatedSources };
    }

    private resolveRequestedType(): MJRecordDigestTypeEntity | 'ambiguous' | null {
        if (this.requestedTypeId) {
            const byId = this.LiveTypes.find((t) => UUIDsEqual(t.ID, this.requestedTypeId!));
            if (byId) {
                return byId;
            }
        }
        if (this.requestedTypeKey) {
            const lower = this.requestedTypeKey.toLowerCase();
            const matches = this.LiveTypes.filter((t) => t.TypeKey.toLowerCase() === lower);
            if (matches.length === 1) {
                return matches[0];
            }
            if (matches.length > 1) {
                this.setBanner(
                    `Ambiguous TypeKey '${this.requestedTypeKey}' matches ${matches.length} entities. Choose a specific Digest Type from the selector (using ?typeId=) before editing.`,
                    'error',
                );
                return 'ambiguous';
            }
        }
        return null;
    }

    private findTypeByIdOrKey(idOrKey: string): MJRecordDigestTypeEntity | 'ambiguous' | null {
        const trimmed = idOrKey.trim();
        if (!trimmed) {
            return null;
        }
        const byId = this.LiveTypes.find((t) => UUIDsEqual(t.ID, trimmed));
        if (byId) {
            return byId;
        }
        const lower = trimmed.toLowerCase();
        const matches = this.LiveTypes.filter((t) => t.TypeKey.toLowerCase() === lower);
        if (matches.length === 1) {
            return matches[0];
        }
        return matches.length > 1 ? 'ambiguous' : null;
    }

    private applySelectedDigestTypeById(typeId: string, pushUrl: boolean): void {
        const matched = this.LiveTypes.find((t) => UUIDsEqual(t.ID, typeId));
        if (!matched) {
            return;
        }
        this.selectionGeneration++;
        this.SelectedTypeId = matched.ID;
        this.SelectedTypeKey = matched.TypeKey;
        this.activeDigestTypeEntity = matched;

        this.WorkspaceState = {
            ...this.WorkspaceState,
            ActiveTab: 'studio',
            Studio: this.buildStudioSurfaceData(matched),
        };

        if (pushUrl) {
            this.requestedTypeId = matched.ID;
            this.requestedTypeKey = null;
            this.UpdateQueryParams({ typeId: matched.ID, typeKey: null });
        }
        this.publishStudioAgentContext();
        this.cdr.markForCheck();
    }

    private buildStudioSurfaceData(matched: MJRecordDigestTypeEntity): StudioSurfaceData {
        const matchedSources = this.liveSources.filter((s) => UUIDsEqual(s.RecordDigestTypeID, matched.ID));
        const targetEntityName = this.ProviderToUse.EntityByID(matched.EntityID)?.Name ?? 'Entity';
        const readerRoleName =
            this.AvailableRoles.find((r) => UUIDsEqual(r.ID, matched.ReaderRoleID))?.Name ?? matched.ReaderRoleID;
        return {
            DisplayName: matched.Name,
            TypeKey: matched.TypeKey,
            OwnerApp: matched.OwnerApp,
            TargetEntityName: targetEntityName,
            Status: matched.Status,
            Revision: Number(matched.Revision ?? 1),
            MaxCostUSD: Number(matched.MaxCostUSD ?? DEFAULT_NEW_TYPE_MAX_COST_USD),
            MaxDurationSeconds: Number(matched.MaxDurationSeconds ?? DEFAULT_NEW_TYPE_MAX_DURATION_SEC),
            MaxDepth: Number(matched.MaxDepth ?? DEFAULT_NEW_TYPE_MAX_DEPTH),
            MaxRecords: Number(matched.MaxRecords ?? DEFAULT_NEW_TYPE_MAX_RECORDS),
            TargetWords: Number(matched.TargetWords ?? DEFAULT_NEW_TYPE_TARGET_WORDS),
            AudienceLabel: readerRoleName,
            Sources: matchedSources.map((s) => ({
                SourceID: s.ID,
                Sequence: Number(s.Sequence ?? 100),
                SourceKey: s.SourceKey,
                Kind: s.Kind,
                OwnerApp: s.OwnerApp,
                EngineLabel: s.SourceEntity || s.Kind,
                TrustGateLabel: s.TrustTier,
                LimitsLabel: `max ${s.MaxRecords ?? DEFAULT_NEW_TYPE_MAX_RECORDS} rows`,
                Enabled: Boolean(s.Enabled),
            })),
            EditedSourceKeys: [],
            CommittedSourceEnabled: Object.fromEntries(
                matchedSources.map((s) => [s.ID || `${s.OwnerApp}::${s.SourceKey}::${Number(s.Sequence ?? 100)}`, Boolean(s.Enabled)]),
            ),
            UninstalledApps: [],
            ShowDemoControls: false,
        };
    }

    private registerStudioAgentTools(): void {
        if (!this.navigationService) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SelectDigestType',
                Description: 'Switch the active Record Digest Type in the Knowledge Hub Digests Studio by ID or TypeKey',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        TypeId: { type: 'string', description: 'RecordDigestType.ID (preferred)' },
                        TypeKey: { type: 'string', description: 'Digest type key (e.g., common.person.professional)' },
                    },
                },
                Handler: async (params: Record<string, unknown>) => {
                    const id = typeof params['TypeId'] === 'string' ? params['TypeId'] : '';
                    const key = typeof params['TypeKey'] === 'string' ? params['TypeKey'] : '';
                    const target = this.findTypeByIdOrKey(id || key);
                    if (target === 'ambiguous') {
                        return { Success: false, ErrorMessage: `Ambiguous TypeKey '${key}' — pass immutable TypeId instead.` };
                    }
                    if (!target) {
                        return { Success: false, ErrorMessage: 'Digest type not found' };
                    }
                    this.applySelectedDigestTypeById(target.ID, true);
                    return { Success: true, Data: { TypeId: target.ID, TypeKey: target.TypeKey } };
                },
            },
            {
                Name: 'RefreshDigestTypes',
                Description: 'Reload live Record Digest Types and Multi-App Sources from the database',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.RefreshData();
                    return { Success: true, Data: { Count: this.LiveTypes.length, SelectedTypeId: this.SelectedTypeId, SelectedTypeKey: this.SelectedTypeKey } };
                },
            },
            {
                Name: 'OpenBatchRunsQueue',
                Description: 'Navigate to Admin -> System & Dev -> Record Processes filtered to Record Digest batch runs',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.OpenBatchRuns();
                    return { Success: true, Data: { Destination: 'Admin -> System & Dev -> Record Processes (workType=Record Digest)' } };
                },
            },
            {
                Name: 'OpenDigestTypeRecord',
                Description: 'Open the full MJ: Record Digest Types entity form for the currently selected digest type',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.OpenSelectedTypeRecord();
                    return { Success: true, Data: { Opened: Boolean(this.activeDigestTypeEntity), RecordId: this.activeDigestTypeEntity?.ID ?? null } };
                },
            },
        ]);
    }

    private publishStudioAgentContext(): void {
        if (!this.navigationService) {
            return;
        }
        const typeIds = new UUIDSet(this.LiveTypes.map((t) => t.ID));
        this.navigationService.SetAgentContext(this, {
            Surface: 'KnowledgeHub.DigestsStudio',
            SelectedTypeId: this.SelectedTypeId,
            SelectedTypeKey: this.SelectedTypeKey,
            SelectedRevision: this.activeDigestTypeEntity?.Revision ?? null,
            DigestTypeCount: typeIds.Size,
            DigestTypes: this.LiveTypes.slice(0, MAX_AGENT_CONTEXT_TYPES).map((t) => ({
                ID: t.ID,
                TypeKey: t.TypeKey,
                Name: t.Name,
                EntityName: this.ProviderToUse.EntityByID(t.EntityID)?.Name ?? t.EntityID,
                Status: t.Status,
                Revision: t.Revision,
            })),
        });
    }

    private setBanner(message: string, tone: 'info' | 'error'): void {
        this.StatusBanner = message;
        this.StatusBannerTone = tone;
        this.cdr.markForCheck();
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Digests';
    }

    public async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-book-open-reader';
    }
}

/** Tree-shaking anchor retained by DashboardsModule & manifests. */
export function LoadRecordDigestStudioResource(): void {
    // Importing this module executes @RegisterClass(BaseResourceComponent, 'RecordDigestStudioResource').
}
