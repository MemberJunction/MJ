import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    HostListener,
    Input,
    OnDestroy,
    OnInit,
    Output,
    inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
    type BaseEntity,
    CompositeKey,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    RunView,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    RecordDigestCancelOperation,
    RecordDigestCompareOperation,
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
    RecordDigestGetStatusOperation,
    RecordDigestRefreshOperation,
    RecordDigestResolveDisambiguationOperation,
    type RecordDigestGetOutput,
} from '@memberjunction/core-entities';
import {
    BuildSyntheticICFWorkspaceState,
    type DossierVersionViewModel,
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import {
    MJRecordDigestWorkspaceComponent,
    type RecordDigestDisambiguationEvent,
    type RecordDigestOpenRecordEvent,
} from '@memberjunction/ng-record-digests';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    type ActiveRecordDigestTypeSummary,
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
} from './record-digest-type-cache';

const DEFAULT_STATUS_POLL_INTERVAL_MS = 1_500; // 1.5s poll cadence while a long-running digest build is active
const TERMINAL_BUILD_STATUSES = new Set(['Ready', 'Unchanged', 'Limited', 'Identity Review', 'Failed', 'Cancelled', 'Revoked']);

type DrawerViewMode = 'loading' | 'dossier' | 'empty';

/**
 * Right-side slide-in drawer mounted imperatively by {@link RecordDigestDrawerService}.
 * Supports viewing/diffing/refreshing active digests via `<mj-record-digest-workspace>`
 * AND on-demand generation (`RecordDigest.GetOrBuild` + `GetStatus` polling + `Cancel`)
 * when no digest exists yet for the record.
 */
@Component({
    standalone: true,
    selector: 'mj-record-digest-drawer',
    imports: [CommonModule, MJRecordDigestWorkspaceComponent, MJButtonDirective],
    template: `
        <div class="rdd-backdrop" (click)="OnBackdropClick($event)" role="dialog" aria-modal="true" aria-label="Record Digests">
            <aside class="rdd-drawer" (click)="$event.stopPropagation()">
                <header class="rdd-header">
                    <div class="rdd-header-identity">
                        <span class="rdd-header-icon" aria-hidden="true">
                            <i class="fa-solid fa-book-open-reader"></i>
                        </span>
                        <div class="rdd-header-titles">
                            <h2 class="rdd-title">{{ RecordDisplayTitle }}</h2>
                            <div class="rdd-subtitle">{{ EntityInfo?.DisplayNameOrName }} · Record Digests</div>
                        </div>
                    </div>
                    <button type="button" mjButton variant="icon" size="sm" aria-label="Close digests drawer" (click)="Close()">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </header>

                <div class="rdd-body">
                    @if (ErrorMessage) {
                        <div class="rdd-error" role="alert">{{ ErrorMessage }}</div>
                    }

                    @if (IsGenerating) {
                        <div class="rdd-progress-box" role="status">
                            <div class="rdd-progress-row">
                                <span><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> {{ BuildStageText }}</span>
                                <span>{{ BuildProgressPct }}%</span>
                            </div>
                            <div class="rdd-progress-track">
                                <div class="rdd-progress-fill" [style.width.%]="BuildProgressPct"></div>
                            </div>
                            <div class="rdd-cta-row">
                                <button type="button" mjButton variant="secondary" size="sm" (click)="CancelGeneration()">
                                    Cancel Build
                                </button>
                            </div>
                        </div>
                    }

                    @if (ViewMode === 'loading') {
                        <div class="rdd-loading">
                            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                            <span>Loading record digests…</span>
                        </div>
                    } @else if (ViewMode === 'dossier') {
                        <mj-record-digest-workspace
                            [State]="WorkspaceState"
                            ActiveTab="dossier"
                            [HideSubnav]="true"
                            Mode="live"
                            (RefreshDigest)="OnRefreshDigest($event)"
                            (DigestTypeChanged)="OnDigestTypeChanged($event)"
                            (VersionChanged)="OnVersionChanged($event)"
                            (DiffToggled)="OnDiffToggled($event)"
                            (DisambiguationResolved)="OnDisambiguationResolved($event)"
                            (RecordOpenRequested)="OnRecordOpenRequested($event)"
                        />
                    } @else {
                        <div class="rdd-empty">
                            <h3 class="rdd-empty-heading">No Digest Generated Yet</h3>
                            <p class="rdd-empty-copy">
                                Select an active digest type below to synthesize a cited narrative dossier for
                                <strong>{{ RecordDisplayTitle }}</strong> using configured multi-app sources and hard cost caps.
                            </p>

                            @if (EligibleTypes.length > 0) {
                                <div class="rdd-type-list" role="radiogroup" aria-label="Eligible digest types">
                                    @for (dt of EligibleTypes; track dt.ID) {
                                        <button
                                            type="button"
                                            class="rdd-type-card"
                                            [class.rdd-type-card--selected]="SelectedTypeKey === dt.TypeKey"
                                            [attr.aria-checked]="SelectedTypeKey === dt.TypeKey"
                                            role="radio"
                                            (click)="SelectDigestType(dt.TypeKey)">
                                            <span class="rdd-type-name">{{ dt.Name }}</span>
                                            <span class="rdd-type-key">{{ dt.TypeKey }}</span>
                                            @if (dt.Description) {
                                                <span class="rdd-type-desc">{{ dt.Description }}</span>
                                            }
                                            <span class="rdd-type-meta">
                                                <span class="rdd-pill">{{ dt.SourceCount }} source{{ dt.SourceCount === 1 ? '' : 's' }}</span>
                                                <span class="rdd-pill">Cap &#36;{{ dt.MaxCostUSD.toFixed(2) }}</span>
                                                <span class="rdd-pill">~{{ dt.TargetWords }} words</span>
                                            </span>
                                        </button>
                                    }
                                </div>

                                <div class="rdd-cta-row">
                                    <button
                                        type="button"
                                        mjButton
                                        variant="primary"
                                        size="sm"
                                        [disabled]="IsGenerating || !SelectedTypeKey"
                                        (click)="GenerateSelectedDigest()">
                                        <i class="fa-solid fa-sparkles" aria-hidden="true"></i>
                                        Generate Digest
                                    </button>
                                    <button type="button" mjButton variant="secondary" size="sm" (click)="Close()">
                                        Close
                                    </button>
                                </div>
                            } @else {
                                <p class="rdd-empty-copy">
                                    No active Record Digest Types are configured for {{ EntityInfo?.DisplayNameOrName }}.
                                    Configure one in Knowledge Hub → Digests.
                                </p>
                            }
                        </div>
                    }
                </div>
            </aside>
        </div>
    `,
    styleUrls: ['./record-digest-drawer.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecordDigestDrawerComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly navigationService = inject(NavigationService, { optional: true });

    @Input() public EntityInfo: EntityInfo | null = null;
    @Input() public Record: BaseEntity | null = null;
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public InitialDigestTypeKey: string | null = null;
    @Input() public AutoRefresh = false;

    @Output() public Closed = new EventEmitter<void>();
    @Output() public DigestUpdated = new EventEmitter<void>();

    public ViewMode: DrawerViewMode = 'loading';
    public EligibleTypes: ActiveRecordDigestTypeSummary[] = [];
    public SelectedTypeKey = '';
    public WorkspaceState: RecordDigestWorkspaceState = BuildSyntheticICFWorkspaceState();
    public ErrorMessage: string | null = null;
    public IsGenerating = false;
    public BuildProgressPct = 0;
    public BuildStageText = '';

    private activeBuildDigestId: string | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private destroyed = false;

    public get RecordDisplayTitle(): string {
        if (!this.Record || !this.EntityInfo) {
            return 'Record';
        }
        const nameField = this.EntityInfo.NameField?.Name;
        if (nameField) {
            const rawVal = this.Record.GetAll()[nameField];
            if (typeof rawVal === 'string' && rawVal.trim().length > 0) {
                return rawVal.trim();
            }
        }
        const compactId = this.Record.PrimaryKey.ToCompactURLSegment();
        return `${this.EntityInfo.DisplayNameOrName} · ${compactId.slice(0, 8)}`;
    }

    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        this.Close();
    }

    public ngOnInit(): void {
        void this.initializeDrawer();
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.stopPolling();
    }

    public OnBackdropClick(event: MouseEvent): void {
        if (event.target === event.currentTarget) {
            this.Close();
        }
    }

    public Close(): void {
        this.stopPolling();
        this.Closed.emit();
    }

    public SelectDigestType(typeKey: string): void {
        this.SelectedTypeKey = typeKey;
        this.cdr.markForCheck();
    }

    public async OnDigestTypeChanged(typeKey: string): Promise<void> {
        this.SelectedTypeKey = typeKey;
        await this.loadDossierForType(typeKey);
    }

    public async OnVersionChanged(versionNumber: number): Promise<void> {
        await this.loadDossierForType(this.SelectedTypeKey, versionNumber);
    }

    public async OnDiffToggled(showDiff: boolean): Promise<void> {
        if (!showDiff || !this.Provider) {
            return;
        }
        const versions = this.WorkspaceState.Dossier.Versions;
        const current = versions.find((v) => v.VersionNumber === this.WorkspaceState.Dossier.SelectedVersionNumber);
        const previous = versions.find((v) => v.VersionNumber === (current?.VersionNumber ?? 0) - 1);
        if (!current?.RecordDigestID || !previous?.RecordDigestID) {
            return;
        }
        try {
            const op = new RecordDigestCompareOperation();
            const res = await op.Execute(
                { FromRecordDigestID: previous.RecordDigestID, ToRecordDigestID: current.RecordDigestID },
                { provider: this.Provider },
            );
            if (res.Success && res.Output?.Authorized && res.Output.Lines.length > 0) {
                this.applyCompareDiffLines(current.VersionNumber, res.Output.Lines);
            }
        } catch {
            // Keep graceful inline view when compare fails transiently
        }
    }

    public async GenerateSelectedDigest(): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record || !this.SelectedTypeKey || this.IsGenerating) {
            return;
        }
        this.ErrorMessage = null;
        this.IsGenerating = true;
        this.BuildProgressPct = 15;
        this.BuildStageText = 'Collecting authorized evidence across configured sources…';
        this.cdr.markForCheck();

        try {
            const op = new RecordDigestGetOrBuildOperation();
            const res = await op.Execute(
                {
                    EntityName: this.EntityInfo.Name,
                    RecordID: this.Record.PrimaryKey.ToCompactURLSegment(),
                    DigestTypeKey: this.SelectedTypeKey,
                },
                { provider: this.Provider },
            );
            if (!res.Success || !res.Output) {
                this.ErrorMessage = res.ErrorMessage || 'Failed to generate digest.';
                this.IsGenerating = false;
                this.cdr.markForCheck();
                return;
            }
            this.activeBuildDigestId = res.Output.RecordDigestID;
            if (TERMINAL_BUILD_STATUSES.has(res.Output.Status)) {
                await this.finishGenerationAndReload(res.Output.Status);
            } else {
                this.startStatusPolling(res.Output.RecordDigestID);
            }
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.IsGenerating = false;
            this.cdr.markForCheck();
        }
    }

    public async CancelGeneration(): Promise<void> {
        this.stopPolling();
        const digestId = this.activeBuildDigestId;
        this.activeBuildDigestId = null;
        this.IsGenerating = false;
        this.BuildStageText = 'Cancelling digest build…';
        this.cdr.markForCheck();

        if (digestId && this.Provider) {
            try {
                const op = new RecordDigestCancelOperation();
                await op.Execute({ RecordDigestID: digestId }, { provider: this.Provider });
            } catch {
                // Ignore transient cancel errors
            }
        }
    }

    public async OnRefreshDigest(digestTypeKey: string): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record) {
            return;
        }
        this.ErrorMessage = null;
        this.IsGenerating = true;
        this.BuildProgressPct = 20;
        this.BuildStageText = 'Recollecting evidence and computing SourceHash…';
        this.cdr.markForCheck();

        try {
            const op = new RecordDigestRefreshOperation();
            const res = await op.Execute(
                {
                    EntityName: this.EntityInfo.Name,
                    RecordID: this.Record.PrimaryKey.ToCompactURLSegment(),
                    DigestTypeKey: digestTypeKey,
                },
                { provider: this.Provider },
            );
            if (!res.Success || !res.Output) {
                this.ErrorMessage = res.ErrorMessage || 'Failed to refresh digest.';
                this.IsGenerating = false;
                this.cdr.markForCheck();
                return;
            }
            this.activeBuildDigestId = res.Output.RecordDigestID;
            if (TERMINAL_BUILD_STATUSES.has(res.Output.Status)) {
                await this.finishGenerationAndReload(res.Output.Status);
            } else {
                this.startStatusPolling(res.Output.RecordDigestID);
            }
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.IsGenerating = false;
            this.cdr.markForCheck();
        }
    }

    public async OnDisambiguationResolved(event: RecordDigestDisambiguationEvent): Promise<void> {
        if (!this.Provider) {
            return;
        }
        const activeVersion = this.WorkspaceState.Dossier.Versions.find(
            (v) => v.VersionNumber === this.WorkspaceState.Dossier.SelectedVersionNumber,
        );
        if (!activeVersion?.RecordDigestID) {
            return;
        }
        try {
            const op = new RecordDigestResolveDisambiguationOperation();
            const res = await op.Execute(
                {
                    RecordDigestID: activeVersion.RecordDigestID,
                    CandidateID: event.CandidateID,
                    Decision: event.Decision,
                },
                { provider: this.Provider },
            );
            if (res.Success && res.Output?.Resolved) {
                await this.loadDossierForType(this.SelectedTypeKey);
                this.DigestUpdated.emit();
            }
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.cdr.markForCheck();
        }
    }

    public OnRecordOpenRequested(event: RecordDigestOpenRecordEvent): void {
        if (!this.navigationService || !this.Provider || !event.EntityName || !event.RecordID) {
            return;
        }
        const targetEntity = this.Provider.EntityByName(event.EntityName);
        if (!targetEntity) {
            return;
        }
        const pkey = CompositeKey.FromURLSegment(targetEntity, event.RecordID);
        this.navigationService.OpenEntityRecord(event.EntityName, pkey);
        this.Close();
    }

    private async initializeDrawer(): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record) {
            this.ViewMode = 'empty';
            this.cdr.markForCheck();
            return;
        }
        await EnsureDigestTypesLoaded(this.Provider);
        if (this.destroyed) {
            return;
        }
        this.EligibleTypes = GetActiveDigestTypesForEntitySync(this.Provider, this.EntityInfo.ID) ?? [];
        this.SelectedTypeKey = await this.resolveInitialTypeKey();
        if (this.destroyed) {
            return;
        }

        if (!this.SelectedTypeKey) {
            this.ViewMode = 'empty';
            this.cdr.markForCheck();
            return;
        }

        await this.loadDossierForType(this.SelectedTypeKey);
        if (!this.destroyed && this.AutoRefresh && this.ViewMode === 'dossier') {
            await this.OnRefreshDigest(this.SelectedTypeKey);
        }
    }

    private async resolveInitialTypeKey(): Promise<string> {
        if (this.InitialDigestTypeKey && this.EligibleTypes.some((t) => t.TypeKey === this.InitialDigestTypeKey)) {
            return this.InitialDigestTypeKey;
        }
        if (this.EligibleTypes.length <= 1 || !this.Provider || !this.EntityInfo || !this.Record) {
            return this.EligibleTypes[0]?.TypeKey ?? '';
        }
        const recordId = this.Record.PrimaryKey.ToCompactURLSegment();
        if (recordId) {
            try {
                const rv = new RunView(this.Provider as unknown as IRunViewProvider);
                const res = await rv.RunView<{ RecordDigestTypeID: string }>({
                    EntityName: 'MJ: Record Digests',
                    Fields: ['RecordDigestTypeID'],
                    ExtraFilter: `EntityID = '${EscapeSQLString(this.EntityInfo.ID)}' AND RecordID = '${EscapeSQLString(recordId)}' AND Status = 'Ready'`,
                    OrderBy: 'AsOfAt DESC',
                    MaxRows: 1,
                    ResultType: 'simple',
                });
                const latestTypeId = res.Success && res.Results?.[0]?.RecordDigestTypeID;
                if (latestTypeId) {
                    const matched = this.EligibleTypes.find((t) => UUIDsEqual(t.ID, latestTypeId));
                    if (matched) {
                        return matched.TypeKey;
                    }
                }
            } catch {
                // Fall back to first configured digest type
            }
        }
        return this.EligibleTypes[0]?.TypeKey ?? '';
    }

    private async loadDossierForType(typeKey: string, versionNumber?: number): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record || !typeKey) {
            return;
        }
        this.ErrorMessage = null;
        this.ViewMode = 'loading';
        this.cdr.markForCheck();

        const recordId = this.Record.PrimaryKey.ToCompactURLSegment();
        try {
            const [getRes, historyRes] = await Promise.all([
                new RecordDigestGetOperation().Execute(
                    {
                        EntityName: this.EntityInfo.Name,
                        RecordID: recordId,
                        DigestTypeKey: typeKey,
                        VersionNumber: versionNumber,
                    },
                    { provider: this.Provider },
                ),
                new RecordDigestGetHistoryOperation().Execute(
                    {
                        EntityName: this.EntityInfo.Name,
                        RecordID: recordId,
                        DigestTypeKey: typeKey,
                    },
                    { provider: this.Provider },
                ),
            ]);

            const out = getRes.Output;
            if (!getRes.Success || !out || (!out.Authorized && out.DenialReason === 'NotFound')) {
                this.ViewMode = 'empty';
                this.cdr.markForCheck();
                return;
            }

            const historyVersions = historyRes.Success && historyRes.Output ? historyRes.Output.Versions : [];
            this.WorkspaceState = this.buildLiveWorkspaceState(out, historyVersions, typeKey, recordId);
            this.ViewMode = 'dossier';
            this.cdr.markForCheck();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.ViewMode = 'empty';
            this.cdr.markForCheck();
        }
    }

    private buildLiveWorkspaceState(
        out: RecordDigestGetOutput,
        historyVersions: Array<{
            RecordDigestID: string;
            ArtifactVersionID?: string | null;
            VersionNumber: number;
            Status: string;
            SourceHash?: string | null;
            ActualCostUSD: number;
            AsOfAt?: string | null;
        }>,
        typeKey: string,
        recordId: string,
    ): RecordDigestWorkspaceState {
        const versionNum = out.VersionNumber ?? 1;
        const primaryVersion = this.toVersionViewModel(out, versionNum);
        const otherVersions: DossierVersionViewModel[] = historyVersions
            .filter((h) => h.VersionNumber !== versionNum)
            .map((h) => ({
                ...primaryVersion,
                RecordDigestID: h.RecordDigestID,
                ArtifactVersionID: h.ArtifactVersionID ?? '',
                VersionNumber: h.VersionNumber,
                Label: `v${h.VersionNumber} · ${h.Status}`,
                AsOfDate: h.AsOfAt ?? primaryVersion.AsOfDate,
                SourceHashShort: (h.SourceHash ?? '').slice(0, 12),
                Status: h.Status,
                CostLabel: `$${h.ActualCostUSD.toFixed(2)} / $${(out.MaxCostUSD ?? 0.35).toFixed(2)} cap`,
            }));

        const allVersions = [primaryVersion, ...otherVersions].sort((a, b) => b.VersionNumber - a.VersionNumber);
        const title = this.RecordDisplayTitle;
        const initials = title
            .split(/\s+/)
            .slice(0, 2)
            .map((part) => part[0]?.toUpperCase() ?? '')
            .join('') || 'RD';

        return {
            ...this.WorkspaceState,
            ActiveTab: 'dossier',
            Dossier: {
                ...this.WorkspaceState.Dossier,
                EntityName: this.EntityInfo?.Name ?? '',
                RecordID: recordId,
                DisplayName: title,
                Initials: initials,
                Subtitle: out.DigestTypeName ?? typeKey,
                SelectedDigestTypeKey: typeKey,
                DigestTypes: this.EligibleTypes.map((dt) => ({ TypeKey: dt.TypeKey, Label: dt.Name })),
                Versions: allVersions,
                SelectedVersionNumber: versionNum,
                ViewerAccessMode: out.Authorized ? 'full' : 'revoked',
                ShowDiff: false,
                SelectedCitationNumber: out.Citations[0]?.ClaimNumber ?? 1,
                RefreshProgressPct: null,
                RefreshStageText: null,
                Citations: out.Citations.map((c) => ({
                    ID: c.ID,
                    Number: c.ClaimNumber,
                    Label: c.SourceKey,
                    SourceKind: c.SourceKind,
                    OwnerApp: c.OwnerApp,
                    TrustLabel: c.TrustTier,
                    IdentityProof: `${Math.round(c.ConfidenceScore * 100)}% confidence (${c.IdentityStatus})`,
                    SourceDate: c.SourceDate ?? '',
                    ObservedAt: c.ObservedAt,
                    AccessRuleLabel: c.AccessRuleLabel ?? 'Verified source',
                    ExcerptText: c.ExcerptText,
                    ConflictDisposition: c.ConflictDisposition ?? 'Verified',
                    SourceEntityName: null,
                    SourceRecordID: c.SourceRecordID ?? null,
                })),
                PendingDisambiguations: out.PendingDisambiguations.map((p) => ({
                    CandidateID: p.CandidateID,
                    DisplayName: p.DisplayName,
                    MatchScore: p.MatchScore,
                    Threshold: p.Threshold,
                    Reason: p.Reason,
                    Status: p.Status === 'ConfirmedSame'
                        ? 'ConfirmedSame'
                        : p.Status === 'ConfirmedDifferent'
                            ? 'ConfirmedDifferent'
                            : 'Pending',
                })),
            },
        };
    }

    private toVersionViewModel(out: RecordDigestGetOutput, versionNum: number): DossierVersionViewModel {
        const lines = (out.MarkdownContent ?? '')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.length > 0 && !l.startsWith('#'));
        const summaryText = out.Authorized ? (lines[0] ?? out.MarkdownContent ?? '') : '';
        const bulletItems = out.Authorized
            ? lines.slice(1).filter((l) => l.startsWith('-') || l.startsWith('*')).map((l) => ({
                Text: l.replace(/^[-*]\s*/, ''),
                CitationNumbers: [],
            }))
            : [];

        return {
            RecordDigestID: out.RecordDigestID ?? '',
            ArtifactVersionID: out.ArtifactVersionID ?? '',
            VersionNumber: versionNum,
            Label: `v${versionNum} · ${out.Status ?? 'Ready'}`,
            AsOfDate: out.AsOfAt ?? new Date().toISOString(),
            SourceHashShort: (out.SourceHash ?? '').slice(0, 12),
            Status: out.Status ?? (out.Authorized ? 'Ready' : 'Revoked'),
            CostLabel: `$${(out.ActualCostUSD ?? 0).toFixed(2)} / $${(out.MaxCostUSD ?? 0.35).toFixed(2)} cap`,
            EpochSetLabel: out.EpochVector ? `${Object.keys(out.EpochVector).length} epochs bound` : 'Revoked',
            Title: out.DigestTypeName ?? this.SelectedTypeKey,
            SummaryText: summaryText,
            Priorities: bulletItems,
            CommercialSignals: [],
            ContactEmail: null,
            CoverageNote: out.Authorized
                ? `${out.Citations.length} verified citation(s)`
                : (out.DenialReason ?? 'Access denied or revoked'),
        };
    }

    private applyCompareDiffLines(
        versionNumber: number,
        diffLines: Array<{ Kind: 'unchanged' | 'added' | 'removed'; Text: string }>,
    ): void {
        const added = diffLines.filter((l) => l.Kind === 'added').map((l) => l.Text);
        const removed = diffLines.filter((l) => l.Kind === 'removed').map((l) => l.Text);
        const priorities = added.map((text, idx) => ({
            Text: text,
            PreviousText: removed[idx] ?? null,
            CitationNumbers: [],
        }));
        if (priorities.length === 0) {
            return;
        }
        const updatedVersions = this.WorkspaceState.Dossier.Versions.map((v) =>
            v.VersionNumber === versionNumber ? { ...v, Priorities: priorities } : v,
        );
        this.WorkspaceState = {
            ...this.WorkspaceState,
            Dossier: { ...this.WorkspaceState.Dossier, Versions: updatedVersions, ShowDiff: true },
        };
        this.cdr.markForCheck();
    }

    private startStatusPolling(recordDigestId: string): void {
        this.stopPolling();
        this.pollTimer = setInterval(() => {
            void this.pollBuildStatus(recordDigestId);
        }, DEFAULT_STATUS_POLL_INTERVAL_MS);
    }

    private async pollBuildStatus(recordDigestId: string): Promise<void> {
        if (this.destroyed || !this.Provider) {
            this.stopPolling();
            return;
        }
        try {
            const res = await new RecordDigestGetStatusOperation().Execute(
                { RecordDigestID: recordDigestId },
                { provider: this.Provider },
            );
            if (!res.Success || !res.Output) {
                return;
            }
            const status = res.Output.Status;
            this.BuildStageText = `${status} · ${res.Output.RecordsExamined} record(s) across ${res.Output.SourceCount} source(s) ($${res.Output.ActualCostUSD.toFixed(2)})`;
            this.BuildProgressPct = status === 'Writing' ? 75 : status === 'Collecting' ? 45 : 25;
            this.cdr.markForCheck();

            if (TERMINAL_BUILD_STATUSES.has(status)) {
                await this.finishGenerationAndReload(status, res.Output.ErrorMessage ?? undefined);
            }
        } catch {
            // Retry on next poll tick
        }
    }

    private async finishGenerationAndReload(status: string, errorMessage?: string): Promise<void> {
        this.stopPolling();
        this.activeBuildDigestId = null;
        this.IsGenerating = false;
        this.BuildProgressPct = 100;
        if (status === 'Failed' || status === 'Cancelled') {
            this.ErrorMessage = errorMessage || `Digest build ended with status: ${status}`;
            this.cdr.markForCheck();
            return;
        }
        await this.loadDossierForType(this.SelectedTypeKey);
        this.DigestUpdated.emit();
    }

    private stopPolling(): void {
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }
}
