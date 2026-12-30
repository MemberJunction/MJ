import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostListener,
    Input,
    OnDestroy,
    OnInit,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
    type BaseEntity,
    CompositeKey,
    type EntityInfo,
    type IMetadataProvider,
} from '@memberjunction/core';
import {
    MJArtifactVersionEntity,
    RecordDigestCancelOperation,
    RecordDigestCompareOperation,
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
    RecordDigestGetStatusOperation,
    RecordDigestRefreshOperation,
    RecordDigestResolveDisambiguationOperation,
    type RecordDigestCompareOutput,
    type RecordDigestGetHistoryOutput,
    type RecordDigestGetOutput,
} from '@memberjunction/core-entities';
import { ArtifactsModule } from '@memberjunction/ng-artifacts';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    type ActiveRecordDigestTypeSummary,
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
} from './record-digest-type-cache';

type DrawerViewMode = 'loading' | 'dossier' | 'empty' | 'denied' | 'error';

const STATUS_POLL_INTERVAL_MS = 1800; // Interval between single-flight RecordDigest.GetStatus polls
const MAX_CONSECUTIVE_POLL_ERRORS = 3; // Stop polling after 3 consecutive transient status errors
const MAX_DRAWER_HISTORY_ROWS = 25; // Upper bound on history versions fetched for drawer version switcher
const TERMINAL_BUILD_STATUSES = new Set(['Ready', 'Limited', 'Unchanged', 'Failed', 'Cancelled']);

/** Typed view model for one citation row in the Citations & Source Provenance rail. */
export interface DrawerCitationItem {
    ID: string;
    ClaimNumber: number;
    SourceKey: string;
    SourceKind: string;
    OwnerApp: string;
    SourceEntityName: string | null;
    SourceRecordID: string | null;
    SourceURI: string | null;
    EvidenceLocator: string | null;
    ExcerptText: string;
    TrustTier: string;
    IdentityStatus: string;
    ConfidenceScore: number | null;
    SourceDate: string | null;
}

/** Typed view model for one pending identity disambiguation candidate. */
export interface DrawerDisambiguationCandidate {
    CandidateID: string;
    DisplayLabel: string;
    SourceKey: string;
    ConfidenceScore: number;
    MatchReason: string;
}

/** Typed immutable version selector option for the active digest type. */
export interface DrawerVersionOption {
    RecordDigestID: string;
    VersionNumber: number;
    Status: string;
    AsOfAt: string | null;
    ActualCostUSD: number;
    IsRevoked: boolean;
}

/**
 * Right-side slide-in drawer rendering the record's Record Digest inside MJ's real MJ Doc Viewer
 * (`<mj-markdown-artifact-viewer>`), layered with:
 * - Crisp "Open in MJ Docs" CTA (opens the underlying `ArtifactID` in full MJ Doc Studio)
 * - Citations & Source Provenance rail with clickable `[N]` citation cross-highlighting & record links
 * - Immutable `vN-1 <-> vN` line-level diff view (supports additions, removals, deletion-only diffs)
 * - Identity Disambiguation Hold banner with Confirm / Exclude actions
 * - Empty-state on-demand Generation (`RecordDigest.GetOrBuild` + live `RecordDigest.Cancel` via IdempotencyKey)
 */
@Component({
    standalone: true,
    imports: [CommonModule, ArtifactsModule, MJButtonDirective],
    selector: 'mj-record-digest-drawer',
    template: `
        <div
            class="rdd-backdrop"
            role="presentation"
            (click)="OnBackdropClick($event)">
            <aside
                #drawerContainer
                class="rdd-drawer"
                role="dialog"
                aria-modal="true"
                tabindex="-1"
                [attr.aria-label]="'Record Digests for ' + RecordDisplayTitle">

                <header class="rdd-header">
                    <div class="rdd-title-block">
                        <span class="rdd-icon-badge" aria-hidden="true">
                            <i class="fa-solid fa-book-open-reader"></i>
                        </span>
                        <div class="rdd-title-text">
                            <h2 class="rdd-title">{{ RecordDisplayTitle }}</h2>
                            <span class="rdd-subtitle">
                                {{ EntityInfo?.DisplayNameOrName }} · Record Digests
                            </span>
                        </div>
                    </div>

                    <div class="rdd-header-actions">
                        @if (ViewMode === 'dossier' && ActiveArtifactId) {
                            <button
                                type="button"
                                mjButton
                                variant="secondary"
                                size="sm"
                                data-testid="rdd-open-mj-docs-btn"
                                (click)="OpenInMJDocs()">
                                <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                                Open in MJ Docs
                            </button>
                        }
                        <button
                            type="button"
                            class="rdd-close-btn"
                            aria-label="Close Record Digests drawer"
                            (click)="Close()">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </div>
                </header>

                <div class="rdd-body">
                    @if (ErrorMessage) {
                        <div class="rdd-error-banner" role="alert">
                            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                            <span>{{ ErrorMessage }}</span>
                        </div>
                    }

                    @if (IsGenerating) {
                        <div class="rdd-progress-banner" role="status" aria-live="polite">
                            <div class="rdd-progress-row">
                                <div class="rdd-progress-text">
                                    <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                                    <span>{{ BuildStageText }}</span>
                                </div>
                                <button
                                    type="button"
                                    mjButton
                                    variant="secondary"
                                    size="sm"
                                    data-testid="rdd-cancel-build-btn"
                                    (click)="CancelGeneration()">
                                    Cancel
                                </button>
                            </div>
                            <div class="rdd-progress-track">
                                <div class="rdd-progress-fill" [style.width.%]="BuildProgressPct"></div>
                            </div>
                        </div>
                    }

                    @if (ViewMode === 'loading') {
                        <div class="rdd-loading-state">
                            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                            <span>Loading authorized record digest…</span>
                        </div>
                    } @else if (ViewMode === 'denied') {
                        <div class="rdd-empty-state" role="status">
                            <div class="rdd-empty-icon rdd-empty-icon--warn" aria-hidden="true">
                                <i class="fa-solid fa-shield-halved"></i>
                            </div>
                            <h3 class="rdd-empty-title">Digest access restricted</h3>
                            <p class="rdd-empty-copy">
                                {{ DenialMessage }}
                            </p>
                            <div class="rdd-cta-row">
                                <button type="button" mjButton variant="secondary" size="sm" (click)="Close()">
                                    Close
                                </button>
                            </div>
                        </div>
                    } @else if (ViewMode === 'error') {
                        <div class="rdd-empty-state" role="alert">
                            <div class="rdd-empty-icon rdd-empty-icon--warn" aria-hidden="true">
                                <i class="fa-solid fa-triangle-exclamation"></i>
                            </div>
                            <h3 class="rdd-empty-title">Unable to load record digest</h3>
                            <p class="rdd-empty-copy">
                                {{ ErrorMessage || 'An unexpected error occurred while loading the digest.' }}
                            </p>
                            <div class="rdd-cta-row">
                                <button type="button" mjButton variant="primary" size="sm" (click)="RetryLoad()">
                                    <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                                    Retry
                                </button>
                                <button type="button" mjButton variant="secondary" size="sm" (click)="Close()">
                                    Close
                                </button>
                            </div>
                        </div>
                    } @else if (ViewMode === 'dossier' && ActiveDigest) {
                        <!-- Dossier Controls Strip -->
                        <div class="rdd-controls-bar">
                            <div class="rdd-controls-selects">
                                @if (EligibleTypes.length > 1) {
                                    <label class="rdd-ctrl-group">
                                        <span class="rdd-ctrl-label">Digest Type</span>
                                        <select
                                            class="rdd-select"
                                            [value]="SelectedTypeKey"
                                            (change)="OnTypeSelectChange($event)">
                                            @for (dt of EligibleTypes; track dt.ID) {
                                                <option [value]="dt.TypeKey" [selected]="dt.TypeKey === SelectedTypeKey">
                                                    {{ dt.Name }}
                                                </option>
                                            }
                                        </select>
                                    </label>
                                } @else if (ActiveDigest.DigestTypeName) {
                                    <span class="rdd-type-pill">{{ ActiveDigest.DigestTypeName }}</span>
                                }

                                @if (VersionOptions.length > 0) {
                                    <label class="rdd-ctrl-group">
                                        <span class="rdd-ctrl-label">Version</span>
                                        <select
                                            class="rdd-select"
                                            [value]="SelectedVersionNumber"
                                            (change)="OnVersionSelectChange($event)">
                                            @for (ver of VersionOptions; track ver.RecordDigestID) {
                                                <option [value]="ver.VersionNumber" [selected]="ver.VersionNumber === SelectedVersionNumber">
                                                    v{{ ver.VersionNumber }} · {{ ver.Status }}
                                                </option>
                                            }
                                        </select>
                                    </label>
                                }
                            </div>

                            <div class="rdd-controls-buttons">
                                <button
                                    type="button"
                                    mjButton
                                    variant="primary"
                                    size="sm"
                                    [disabled]="IsGenerating"
                                    (click)="OnRefreshDigest(SelectedTypeKey)">
                                    <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                                    Refresh Digest
                                </button>
                                @if (CanCompareWithPrevious) {
                                    <button
                                        type="button"
                                        mjButton
                                        [variant]="ShowDiff ? 'primary' : 'secondary'"
                                        size="sm"
                                        data-testid="rdd-diff-toggle-btn"
                                        (click)="ToggleDiff()">
                                        <i class="fa-solid fa-code-compare" aria-hidden="true"></i>
                                        {{ ShowDiff ? 'Hide Diff' : CompareLabel }}
                                    </button>
                                }
                                @if (ActiveDigest.ArtifactVersionID) {
                                    <button
                                        type="button"
                                        mjButton
                                        variant="secondary"
                                        size="sm"
                                        (click)="CopyPinnedVersionId()">
                                        <i class="fa-regular fa-copy" aria-hidden="true"></i>
                                        {{ CopyVersionFeedback || 'Copy Version ID' }}
                                    </button>
                                }
                            </div>
                        </div>

                        <!-- Metadata & Provenance Badges Strip -->
                        <div class="rdd-meta-strip">
                            <span class="rdd-badge rdd-badge--success">
                                <i class="fa-solid fa-file-lines" aria-hidden="true"></i>
                                MJ Doc Linked · v{{ ActiveDigest.VersionNumber ?? 1 }}
                            </span>
                            <span class="rdd-badge rdd-badge--accent">
                                <i class="fa-solid fa-lock" aria-hidden="true"></i>
                                No-Index Protected
                            </span>
                            <span class="rdd-badge rdd-badge--neutral">
                                &#36;{{ (ActiveDigest.ActualCostUSD ?? 0).toFixed(2) }} / &#36;{{ (ActiveDigest.MaxCostUSD ?? 0.35).toFixed(2) }} cap
                            </span>
                            @if (ActiveDigest.SourceHash) {
                                <span class="rdd-badge rdd-badge--mono">
                                    Hash {{ ActiveDigest.SourceHash.slice(0, 12) }}
                                </span>
                            }
                            @if (ActiveDigest.AsOfAt) {
                                <span class="rdd-badge rdd-badge--neutral">
                                    As of {{ ActiveDigest.AsOfAt | date: 'medium' }}
                                </span>
                            }
                        </div>

                        <!-- Identity Disambiguation Hold Banner -->
                        @if (PendingDisambiguations.length > 0) {
                            <section class="rdd-disambig-banner" aria-label="Identity Disambiguation Hold">
                                <div class="rdd-disambig-header">
                                    <i class="fa-solid fa-user-shield" aria-hidden="true"></i>
                                    <strong>Identity Disambiguation Hold ({{ PendingDisambiguations.length }})</strong>
                                    <span class="rdd-disambig-note">
                                        Held out of digest prose until confirmed or excluded.
                                    </span>
                                </div>
                                <div class="rdd-disambig-list">
                                    @for (cand of PendingDisambiguations; track cand.CandidateID) {
                                        <div class="rdd-disambig-item">
                                            <div class="rdd-disambig-info">
                                                <span class="rdd-disambig-label">{{ cand.DisplayLabel }}</span>
                                                <span class="rdd-disambig-meta">
                                                    {{ cand.SourceKey }} · {{ Math.round(cand.ConfidenceScore * 100) }}% · {{ cand.MatchReason }}
                                                </span>
                                            </div>
                                            <div class="rdd-disambig-actions">
                                                <button
                                                    type="button"
                                                    mjButton
                                                    variant="primary"
                                                    size="sm"
                                                    (click)="ResolveDisambiguation(cand.CandidateID, 'ConfirmSame')">
                                                    Confirm Match
                                                </button>
                                                <button
                                                    type="button"
                                                    mjButton
                                                    variant="secondary"
                                                    size="sm"
                                                    (click)="ResolveDisambiguation(cand.CandidateID, 'ConfirmDifferent')">
                                                    Exclude
                                                </button>
                                            </div>
                                        </div>
                                    }
                                </div>
                            </section>
                        }

                        <!-- Main Split View: Real MJ Doc Viewer (or Diff) + Citations Rail -->
                        <div class="rdd-split-grid">
                            <section class="rdd-doc-pane" aria-label="MJ Doc Viewer">
                                @if (ShowDiff) {
                                    <div class="rdd-diff-pane" data-testid="rdd-diff-pane">
                                        <div class="rdd-diff-header">
                                            <span class="rdd-diff-title">{{ CompareLabel }} Diff</span>
                                            <button type="button" mjButton variant="secondary" size="sm" (click)="ToggleDiff()">
                                                Back to MJ Doc
                                            </button>
                                        </div>
                                        @if (CompareLoading) {
                                            <div class="rdd-loading-state">
                                                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                                                <span>Computing authorized version diff…</span>
                                            </div>
                                        } @else if (CompareError) {
                                            <div class="rdd-error-banner" role="alert">{{ CompareError }}</div>
                                        } @else if (CompareDiffLines.length === 0) {
                                            <p class="rdd-diff-empty">No textual differences between these versions.</p>
                                        } @else {
                                            <div class="rdd-diff-lines">
                                                @for (line of CompareDiffLines; track $index) {
                                                    <div
                                                        class="rdd-diff-line"
                                                        [class.rdd-diff-line--added]="line.Kind === 'Added'"
                                                        [class.rdd-diff-line--removed]="line.Kind === 'Removed'">
                                                        <span class="rdd-diff-sigil">
                                                            {{ line.Kind === 'Added' ? '+' : (line.Kind === 'Removed' ? '−' : ' ') }}
                                                        </span>
                                                        <span class="rdd-diff-text">{{ line.Text }}</span>
                                                    </div>
                                                }
                                            </div>
                                        }
                                    </div>
                                } @else if (ActiveArtifactVersion) {
                                    <div
                                        class="rdd-mj-doc-host"
                                        data-testid="rdd-mj-doc-viewer"
                                        (click)="OnDocContentClick($event)">
                                        <mj-markdown-artifact-viewer
                                            [Provider]="Provider"
                                            [artifactVersion]="ActiveArtifactVersion"
                                            [readonly]="true"
                                            [CompactMode]="true"
                                            (OpenEntityRecord)="OnViewerOpenEntityRecord($event)">
                                        </mj-markdown-artifact-viewer>
                                    </div>
                                }
                            </section>

                            <aside class="rdd-citations-rail" aria-label="Citations and Source Provenance">
                                <div class="rdd-rail-header">
                                    <h3 class="rdd-rail-title">Citations &amp; Source Provenance ({{ Citations.length }})</h3>
                                    <span class="rdd-rail-sub">Every claim verified</span>
                                </div>
                                @if (Citations.length === 0) {
                                    <p class="rdd-rail-empty">No persisted citations for this version.</p>
                                } @else {
                                    <div class="rdd-citation-list">
                                        @for (cit of Citations; track cit.ID) {
                                            <article
                                                class="rdd-citation-card"
                                                [attr.data-claim-number]="cit.ClaimNumber"
                                                [class.is-highlighted]="HighlightedClaimNumber === cit.ClaimNumber"
                                                (click)="HighlightClaim(cit.ClaimNumber)">
                                                <div class="rdd-citation-top">
                                                    <span class="rdd-claim-chip">[{{ cit.ClaimNumber }}]</span>
                                                    <span class="rdd-source-key">{{ cit.SourceKey }}</span>
                                                    <span class="rdd-app-pill">{{ cit.OwnerApp }}</span>
                                                </div>
                                                <p class="rdd-citation-excerpt">{{ cit.ExcerptText }}</p>
                                                <dl class="rdd-citation-meta">
                                                    <div class="rdd-meta-row">
                                                        <dt>Kind</dt>
                                                        <dd>{{ cit.SourceKind }}</dd>
                                                    </div>
                                                    <div class="rdd-meta-row">
                                                        <dt>Trust</dt>
                                                        <dd>{{ cit.TrustTier }}</dd>
                                                    </div>
                                                    <div class="rdd-meta-row">
                                                        <dt>Identity</dt>
                                                        <dd>
                                                            {{ cit.IdentityStatus }}
                                                            @if (cit.ConfidenceScore != null) {
                                                                ({{ Math.round(cit.ConfidenceScore * 100) }}%)
                                                            }
                                                        </dd>
                                                    </div>
                                                    @if (cit.SourceDate) {
                                                        <div class="rdd-meta-row">
                                                            <dt>Date</dt>
                                                            <dd>{{ cit.SourceDate }}</dd>
                                                        </div>
                                                    }
                                                </dl>
                                                @if (cit.SourceEntityName && cit.SourceRecordID) {
                                                    <button
                                                        type="button"
                                                        class="rdd-open-record-link"
                                                        (click)="OpenCitedRecord(cit, $event)">
                                                        <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                                                        Open {{ cit.SourceEntityName }}
                                                    </button>
                                                }
                                            </article>
                                        }
                                    </div>
                                }
                            </aside>
                        </div>
                    } @else {
                        <div class="rdd-empty-state">
                            <div class="rdd-empty-icon" aria-hidden="true">
                                <i class="fa-solid fa-book-open-reader"></i>
                            </div>
                            <h3 class="rdd-empty-title">No digest generated for this record yet</h3>
                            @if (EligibleTypes.length > 0) {
                                <p class="rdd-empty-copy">
                                    Select a configured Digest Type for {{ EntityInfo?.DisplayNameOrName }} and generate a cited,
                                    pinned MJ Doc on demand under your live permissions.
                                </p>

                                <div
                                    class="rdd-type-picker"
                                    role="radiogroup"
                                    aria-label="Select Digest Type"
                                    (keydown)="OnTypePickerKeydown($event)">
                                    @for (dt of EligibleTypes; track dt.ID; let i = $index) {
                                        <button
                                            type="button"
                                            role="radio"
                                            class="rdd-type-option"
                                            [attr.tabindex]="SelectedTypeKey === dt.TypeKey ? 0 : -1"
                                            [attr.aria-checked]="SelectedTypeKey === dt.TypeKey"
                                            [class.is-selected]="SelectedTypeKey === dt.TypeKey"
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
                                        data-testid="rdd-generate-btn"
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

    @ViewChild('drawerContainer')
    private drawerContainerRef?: ElementRef<HTMLElement>;

    protected readonly Math = Math;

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
    public SelectedVersionNumber = 1;
    public VersionOptions: DrawerVersionOption[] = [];
    public ActiveDigest: RecordDigestGetOutput | null = null;
    public ActiveArtifactVersion: MJArtifactVersionEntity | null = null;
    public Citations: DrawerCitationItem[] = [];
    public PendingDisambiguations: DrawerDisambiguationCandidate[] = [];
    public HighlightedClaimNumber: number | null = null;

    public ShowDiff = false;
    public CompareLoading = false;
    public CompareError: string | null = null;
    public CompareDiffLines: RecordDigestCompareOutput['Lines'] = [];
    private activeCompareKey: string | null = null;

    public ErrorMessage: string | null = null;
    public DenialMessage = 'You do not have permission to view this record digest.';
    public CopyVersionFeedback = '';

    public IsGenerating = false;
    public BuildProgressPct = 0;
    public BuildStageText = '';

    private activeBuildDigestId: string | null = null;
    private activeBuildRequestKey: string | null = null;
    private pollTimer: ReturnType<typeof setTimeout> | null = null;
    private pollConsecutiveErrors = 0;
    private destroyed = false;

    // Independent monotonic request generations (H7)
    private dossierLoadSeq = 0;
    private compareLoadSeq = 0;
    private buildSeq = 0;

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

    public get ActiveArtifactId(): string | null {
        const id = this.ActiveDigest?.ArtifactID?.trim();
        return id && id.length > 0 ? id : null;
    }

    public get ActiveArtifactTitle(): string {
        const typeName = this.ActiveDigest?.DigestTypeName || 'Record Digest';
        return `${typeName} — ${this.RecordDisplayTitle}`;
    }

    public get CanCompareWithPrevious(): boolean {
        const prev = this.findPreviousVersion();
        return Boolean(this.ActiveDigest?.RecordDigestID && prev?.RecordDigestID);
    }

    public get CompareLabel(): string {
        const prev = this.findPreviousVersion();
        const curr = this.ActiveDigest?.VersionNumber ?? this.SelectedVersionNumber;
        return prev ? `Compare v${prev.VersionNumber} ↔ v${curr}` : 'Compare Versions';
    }

    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        this.Close();
    }

    public ngOnInit(): void {
        void this.initializeDrawer();
        setTimeout(() => {
            if (!this.destroyed) {
                this.drawerContainerRef?.nativeElement.focus();
            }
        }, 0);
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.dossierLoadSeq++;
        this.compareLoadSeq++;
        this.buildSeq++;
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

    public OpenInMJDocs(): void {
        const artifactId = this.ActiveArtifactId;
        if (!artifactId || !this.navigationService) {
            return;
        }
        this.navigationService.OpenArtifact(artifactId, this.ActiveArtifactTitle);
        this.Close();
    }

    public async CopyPinnedVersionId(): Promise<void> {
        const verId = this.ActiveDigest?.ArtifactVersionID;
        if (!verId || typeof navigator === 'undefined' || !navigator.clipboard) {
            return;
        }
        try {
            await navigator.clipboard.writeText(verId);
            this.CopyVersionFeedback = 'Copied!';
            this.cdr.markForCheck();
            setTimeout(() => {
                if (!this.destroyed) {
                    this.CopyVersionFeedback = '';
                    this.cdr.markForCheck();
                }
            }, 1800);
        } catch {
            // Clipboard unavailable in headless/restricted contexts
        }
    }

    public SelectDigestType(typeKey: string): void {
        this.SelectedTypeKey = typeKey;
        this.cdr.markForCheck();
    }

    public OnTypePickerKeydown(event: KeyboardEvent): void {
        if (this.EligibleTypes.length <= 1) {
            return;
        }
        const idx = Math.max(0, this.EligibleTypes.findIndex((t) => t.TypeKey === this.SelectedTypeKey));
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            event.preventDefault();
            const next = this.EligibleTypes[(idx + 1) % this.EligibleTypes.length];
            this.SelectDigestType(next.TypeKey);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            event.preventDefault();
            const prev = this.EligibleTypes[(idx - 1 + this.EligibleTypes.length) % this.EligibleTypes.length];
            this.SelectDigestType(prev.TypeKey);
        }
    }

    public OnTypeSelectChange(event: Event): void {
        const val = (event.target as HTMLSelectElement | null)?.value;
        if (val) {
            void this.OnDigestTypeChanged(val);
        }
    }

    public OnVersionSelectChange(event: Event): void {
        const raw = (event.target as HTMLSelectElement | null)?.value;
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
            void this.OnVersionChanged(parsed);
        }
    }

    public async OnDigestTypeChanged(typeKey: string): Promise<void> {
        this.SelectedTypeKey = typeKey;
        this.resetDiffState();
        await this.loadDossierForType(typeKey);
    }

    public async OnVersionChanged(versionNumber: number): Promise<void> {
        this.SelectedVersionNumber = versionNumber;
        this.resetDiffState();
        await this.loadDossierForType(this.SelectedTypeKey, versionNumber);
    }

    public async RetryLoad(): Promise<void> {
        if (this.SelectedTypeKey) {
            await this.loadDossierForType(this.SelectedTypeKey);
        } else {
            await this.initializeDrawer();
        }
    }

    public async ToggleDiff(): Promise<void> {
        if (this.ShowDiff) {
            this.resetDiffState();
            this.cdr.markForCheck();
            return;
        }
        const currId = this.ActiveDigest?.RecordDigestID;
        const prev = this.findPreviousVersion();
        if (!this.Provider || !currId || !prev?.RecordDigestID) {
            return;
        }

        const seq = ++this.compareLoadSeq;
        const compareKey = `${prev.RecordDigestID}:${currId}`;
        this.activeCompareKey = compareKey;
        this.ShowDiff = true;
        this.CompareLoading = true;
        this.CompareError = null;
        this.CompareDiffLines = [];
        this.cdr.markForCheck();

        try {
            const res = await new RecordDigestCompareOperation().Execute(
                { FromRecordDigestID: prev.RecordDigestID, ToRecordDigestID: currId },
                { provider: this.Provider },
            );
            if (this.destroyed || seq !== this.compareLoadSeq || this.activeCompareKey !== compareKey) {
                return;
            }
            if (!res.Success || !res.Output || !res.Output.Authorized) {
                this.CompareError = res.ErrorMessage || res.Output?.DenialReason || 'Version comparison is not authorized.';
                this.CompareLoading = false;
                this.cdr.markForCheck();
                return;
            }
            this.CompareDiffLines = [...res.Output.Lines];
            this.CompareLoading = false;
            this.cdr.markForCheck();
        } catch (err) {
            if (this.destroyed || seq !== this.compareLoadSeq) {
                return;
            }
            this.CompareError = err instanceof Error ? err.message : String(err);
            this.CompareLoading = false;
            this.cdr.markForCheck();
        }
    }

    public HighlightClaim(claimNumber: number): void {
        this.HighlightedClaimNumber = this.HighlightedClaimNumber === claimNumber ? null : claimNumber;
        this.cdr.markForCheck();
    }

    public OnDocContentClick(event: MouseEvent): void {
        const target = event.target as HTMLElement | null;
        if (!target) {
            return;
        }
        const text = (target.textContent ?? '').trim();
        const match = text.match(/^\[(\d+)\]$/);
        if (match) {
            const claimNum = Number(match[1]);
            if (Number.isFinite(claimNum)) {
                this.HighlightedClaimNumber = claimNum;
                this.cdr.markForCheck();
                const card = this.drawerContainerRef?.nativeElement.querySelector(
                    `[data-claim-number="${claimNum}"]`,
                );
                if (card instanceof HTMLElement) {
                    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            }
        }
    }

    public OpenCitedRecord(citation: DrawerCitationItem, event: MouseEvent): void {
        event.stopPropagation();
        if (!this.navigationService || !this.Provider || !citation.SourceEntityName || !citation.SourceRecordID) {
            return;
        }
        const targetEntity = this.Provider.EntityByName(citation.SourceEntityName);
        if (!targetEntity) {
            return;
        }
        const pkey = CompositeKey.FromURLSegment(targetEntity, citation.SourceRecordID);
        this.navigationService.OpenEntityRecord(citation.SourceEntityName, pkey);
        this.Close();
    }

    public OnViewerOpenEntityRecord(event: { entityName: string; compositeKey: CompositeKey }): void {
        if (!this.navigationService || !event?.entityName || !event?.compositeKey) {
            return;
        }
        this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey);
        this.Close();
    }

    public async GenerateSelectedDigest(): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record || !this.SelectedTypeKey || this.IsGenerating) {
            return;
        }
        const seq = ++this.buildSeq;
        const typeKey = this.SelectedTypeKey;
        const requestKey = this.generateClientRequestId();
        this.activeBuildRequestKey = requestKey;
        this.activeBuildDigestId = null;

        this.ErrorMessage = null;
        this.IsGenerating = true;
        this.BuildProgressPct = 15;
        this.BuildStageText = 'Collecting authorized evidence across configured sources…';
        this.cdr.markForCheck();

        try {
            const res = await new RecordDigestGetOrBuildOperation().Execute(
                {
                    EntityName: this.EntityInfo.Name,
                    RecordID: this.Record.PrimaryKey.ToCompactURLSegment(),
                    DigestTypeKey: typeKey,
                    IdempotencyKey: requestKey,
                },
                { provider: this.Provider },
            );
            if (this.destroyed || seq !== this.buildSeq) {
                return;
            }
            if (!res.Success || !res.Output) {
                this.ErrorMessage = res.ErrorMessage || 'Failed to generate digest.';
                this.clearActiveBuild();
                return;
            }
            this.activeBuildDigestId = res.Output.RecordDigestID;
            if (TERMINAL_BUILD_STATUSES.has(res.Output.Status)) {
                await this.finishGenerationAndReload(seq, typeKey, res.Output.Status);
            } else {
                this.scheduleStatusPoll(seq, typeKey, res.Output.RecordDigestID);
            }
        } catch (err) {
            if (this.destroyed || seq !== this.buildSeq) {
                return;
            }
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.clearActiveBuild();
        }
    }

    public async OnRefreshDigest(digestTypeKey: string): Promise<void> {
        if (!this.Provider || !this.EntityInfo || !this.Record || this.IsGenerating) {
            return;
        }
        const seq = ++this.buildSeq;
        const targetType = digestTypeKey || this.SelectedTypeKey;
        const requestKey = this.generateClientRequestId();
        this.activeBuildRequestKey = requestKey;
        this.activeBuildDigestId = null;

        this.ErrorMessage = null;
        this.IsGenerating = true;
        this.BuildProgressPct = 20;
        this.BuildStageText = 'Re-evaluating SourceHash and refreshing digest…';
        this.cdr.markForCheck();

        try {
            const res = await new RecordDigestRefreshOperation().Execute(
                {
                    EntityName: this.EntityInfo.Name,
                    RecordID: this.Record.PrimaryKey.ToCompactURLSegment(),
                    DigestTypeKey: targetType,
                    IdempotencyKey: requestKey,
                },
                { provider: this.Provider },
            );
            if (this.destroyed || seq !== this.buildSeq) {
                return;
            }
            if (!res.Success || !res.Output) {
                this.ErrorMessage = res.ErrorMessage || 'Failed to refresh digest.';
                this.clearActiveBuild();
                return;
            }
            this.activeBuildDigestId = res.Output.RecordDigestID;
            if (TERMINAL_BUILD_STATUSES.has(res.Output.Status)) {
                await this.finishGenerationAndReload(seq, targetType, res.Output.Status);
            } else {
                this.scheduleStatusPoll(seq, targetType, res.Output.RecordDigestID);
            }
        } catch (err) {
            if (this.destroyed || seq !== this.buildSeq) {
                return;
            }
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.clearActiveBuild();
        }
    }

    public async CancelGeneration(): Promise<void> {
        // Invalidate current build generation immediately so stale responses cannot commit
        this.buildSeq++;
        this.stopPolling();
        const digestId = this.activeBuildDigestId;
        const requestKey = this.activeBuildRequestKey;
        this.activeBuildDigestId = null;
        this.activeBuildRequestKey = null;
        this.IsGenerating = false;
        this.BuildProgressPct = 0;
        this.BuildStageText = 'Cancelling digest build…';
        this.cdr.markForCheck();

        if (!this.Provider || (!digestId && !requestKey)) {
            return;
        }
        try {
            const res = await new RecordDigestCancelOperation().Execute(
                {
                    RecordDigestID: digestId ?? undefined,
                    RequestID: requestKey ?? undefined,
                },
                { provider: this.Provider },
            );
            if (this.destroyed) {
                return;
            }
            if (res.Success && res.Output && !res.Output.Cancelled && res.Output.Status && res.Output.Status !== 'NotFound') {
                this.ErrorMessage = `Digest build already reached status: ${res.Output.Status}`;
                this.cdr.markForCheck();
            }
        } catch (err) {
            if (!this.destroyed) {
                this.ErrorMessage = `Cancel request failed: ${err instanceof Error ? err.message : String(err)}`;
                this.cdr.markForCheck();
            }
        }
    }

    public async ResolveDisambiguation(candidateId: string, decision: 'ConfirmSame' | 'ConfirmDifferent'): Promise<void> {
        if (!this.Provider || !this.ActiveDigest?.RecordDigestID) {
            return;
        }
        try {
            const res = await new RecordDigestResolveDisambiguationOperation().Execute(
                {
                    RecordDigestID: this.ActiveDigest.RecordDigestID,
                    CandidateID: candidateId,
                    Decision: decision,
                },
                { provider: this.Provider },
            );
            if (this.destroyed) {
                return;
            }
            if (res.Success && res.Output?.Resolved) {
                await this.loadDossierForType(this.SelectedTypeKey);
                if (!this.destroyed) {
                    this.DigestUpdated.emit();
                }
            }
        } catch (err) {
            if (!this.destroyed) {
                this.ErrorMessage = err instanceof Error ? err.message : String(err);
                this.cdr.markForCheck();
            }
        }
    }

    private async initializeDrawer(): Promise<void> {
        const seq = ++this.dossierLoadSeq;
        if (!this.Provider || !this.EntityInfo || !this.Record) {
            this.ViewMode = 'empty';
            this.cdr.markForCheck();
            return;
        }
        await EnsureDigestTypesLoaded(this.Provider);
        if (this.destroyed || seq !== this.dossierLoadSeq) {
            return;
        }
        this.EligibleTypes = GetActiveDigestTypesForEntitySync(this.Provider, this.EntityInfo.ID) ?? [];
        this.SelectedTypeKey = await this.resolveInitialTypeKey(seq);
        if (this.destroyed || seq !== this.dossierLoadSeq) {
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

    private async resolveInitialTypeKey(seq: number): Promise<string> {
        if (this.InitialDigestTypeKey && this.EligibleTypes.some((t) => t.TypeKey === this.InitialDigestTypeKey)) {
            return this.InitialDigestTypeKey;
        }
        if (this.EligibleTypes.length <= 1 || !this.Provider || !this.EntityInfo || !this.Record) {
            return this.EligibleTypes[0]?.TypeKey ?? '';
        }
        const recordId = this.Record.PrimaryKey.ToCompactURLSegment();
        if (recordId) {
            try {
                // Use server-authorized RecordDigest.GetHistory (never raw restricted MJ: Record Digests reads)
                const histRes = await new RecordDigestGetHistoryOperation().Execute(
                    {
                        EntityName: this.EntityInfo.Name,
                        RecordID: recordId,
                        MaxVersions: MAX_DRAWER_HISTORY_ROWS,
                    },
                    { provider: this.Provider },
                );
                if (this.destroyed || seq !== this.dossierLoadSeq) {
                    return '';
                }
                const versions = histRes.Success && histRes.Output ? histRes.Output.Versions : [];
                const readyVersion = versions.find(
                    (v) => !v.IsRevoked && (v.Status === 'Ready' || v.Status === 'Limited') && v.DigestTypeKey,
                );
                if (readyVersion) {
                    const matched = this.EligibleTypes.find(
                        (t) => t.TypeKey.toLowerCase() === readyVersion.DigestTypeKey.toLowerCase(),
                    );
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
        const seq = ++this.dossierLoadSeq;
        this.resetDiffState();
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
                        MaxVersions: MAX_DRAWER_HISTORY_ROWS,
                    },
                    { provider: this.Provider },
                ),
            ]);
            if (this.destroyed || seq !== this.dossierLoadSeq || this.SelectedTypeKey !== typeKey) {
                return;
            }

            if (!getRes.Success) {
                this.ActiveDigest = null;
                this.ActiveArtifactVersion = null;
                this.ErrorMessage = getRes.ErrorMessage || 'Failed to load record digest.';
                this.ViewMode = 'error';
                this.cdr.markForCheck();
                return;
            }

            const out = getRes.Output;
            if (!out) {
                this.ActiveDigest = null;
                this.ActiveArtifactVersion = null;
                this.ErrorMessage = 'Empty response received from RecordDigest.Get.';
                this.ViewMode = 'error';
                this.cdr.markForCheck();
                return;
            }

            if (!out.Authorized) {
                this.ActiveDigest = null;
                this.ActiveArtifactVersion = null;
                this.Citations = [];
                this.PendingDisambiguations = [];
                if (out.DenialReason === 'NotFound') {
                    this.ViewMode = 'empty';
                } else {
                    this.DenialMessage =
                        out.DenialReason === 'EpochRevoked'
                            ? 'This digest was revoked after a security or consent change and cannot be displayed.'
                            : `Access denied (${out.DenialReason || 'AccessDenied'}). Your role does not have access to this digest.`;
                    this.ViewMode = 'denied';
                }
                this.cdr.markForCheck();
                return;
            }

            const historyVersions = historyRes.Success && historyRes.Output ? historyRes.Output.Versions : [];
            this.applyAuthorizedDossier(out, historyVersions);
            this.ViewMode = 'dossier';
            this.cdr.markForCheck();
        } catch (err) {
            if (this.destroyed || seq !== this.dossierLoadSeq) {
                return;
            }
            this.ActiveDigest = null;
            this.ActiveArtifactVersion = null;
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            this.ViewMode = 'error';
            this.cdr.markForCheck();
        }
    }

    private applyAuthorizedDossier(
        out: RecordDigestGetOutput,
        historyVersions: RecordDigestGetHistoryOutput['Versions'],
    ): void {
        this.ActiveDigest = out;
        this.SelectedVersionNumber = out.VersionNumber ?? 1;
        this.HighlightedClaimNumber = null;

        // Build real MJArtifactVersionEntity populated with the authorized MJ Doc content
        const artVerInfo = this.Provider?.EntityByName('MJ: Artifact Versions');
        if (artVerInfo) {
            const artVersion = new MJArtifactVersionEntity(artVerInfo);
            artVersion.ID = out.ArtifactVersionID ?? out.RecordDigestID ?? '';
            artVersion.ArtifactID = out.ArtifactID ?? '';
            artVersion.VersionNumber = this.SelectedVersionNumber;
            artVersion.Name = this.ActiveArtifactTitle;
            artVersion.Content = out.MarkdownContent ?? '';
            artVersion.ContentMode = 'Text';
            artVersion.MimeType = 'text/markdown';
            this.ActiveArtifactVersion = artVersion;
        } else {
            this.ActiveArtifactVersion = null;
        }

        // Build immutable version selector options
        const optionsMap = new Map<number, DrawerVersionOption>();
        for (const h of historyVersions) {
            if (!h.IsRevoked) {
                optionsMap.set(h.VersionNumber, {
                    RecordDigestID: h.RecordDigestID,
                    VersionNumber: h.VersionNumber,
                    Status: h.Status,
                    AsOfAt: h.AsOfAt ?? null,
                    ActualCostUSD: Number(h.ActualCostUSD ?? 0),
                    IsRevoked: h.IsRevoked,
                });
            }
        }
        if (out.RecordDigestID && !optionsMap.has(this.SelectedVersionNumber)) {
            optionsMap.set(this.SelectedVersionNumber, {
                RecordDigestID: out.RecordDigestID,
                VersionNumber: this.SelectedVersionNumber,
                Status: out.Status ?? 'Ready',
                AsOfAt: out.AsOfAt ?? null,
                ActualCostUSD: Number(out.ActualCostUSD ?? 0),
                IsRevoked: false,
            });
        }
        this.VersionOptions = Array.from(optionsMap.values()).sort((a, b) => b.VersionNumber - a.VersionNumber);

        // Map authorized citations with resolved SourceEntityName (H8)
        this.Citations = (out.Citations ?? []).map((c) => {
            const entityName =
                c.SourceEntityID && this.Provider ? (this.Provider.EntityByID(c.SourceEntityID)?.Name ?? null) : null;
            return {
                ID: c.ID,
                ClaimNumber: c.ClaimNumber,
                SourceKey: c.SourceKey,
                SourceKind: c.SourceKind,
                OwnerApp: c.OwnerApp,
                SourceEntityName: entityName,
                SourceRecordID: c.SourceRecordID ?? null,
                SourceURI: c.SourceURI ?? null,
                EvidenceLocator: c.EvidenceLocator ?? null,
                ExcerptText: c.ExcerptText,
                TrustTier: c.TrustTier,
                IdentityStatus: c.IdentityStatus,
                ConfidenceScore: c.ConfidenceScore ?? null,
                SourceDate: c.SourceDate ?? null,
            };
        });

        this.PendingDisambiguations = (out.PendingDisambiguations ?? []).map((d) => ({
            CandidateID: d.CandidateID,
            DisplayLabel: d.DisplayName,
            SourceKey: d.SourceKey,
            ConfidenceScore: d.MatchScore,
            MatchReason: d.Reason,
        }));
    }

    private findPreviousVersion(): DrawerVersionOption | null {
        const curr = this.ActiveDigest?.VersionNumber ?? this.SelectedVersionNumber;
        return this.VersionOptions.find((v) => v.VersionNumber < curr) ?? null;
    }

    private resetDiffState(): void {
        this.compareLoadSeq++;
        this.activeCompareKey = null;
        this.ShowDiff = false;
        this.CompareLoading = false;
        this.CompareError = null;
        this.CompareDiffLines = [];
    }

    private scheduleStatusPoll(seq: number, typeKey: string, recordDigestId: string): void {
        this.stopPolling();
        this.pollConsecutiveErrors = 0;
        const pollOnce = async (): Promise<void> => {
            if (this.destroyed || seq !== this.buildSeq || !this.Provider) {
                return;
            }
            try {
                const res = await new RecordDigestGetStatusOperation().Execute(
                    { RecordDigestID: recordDigestId },
                    { provider: this.Provider },
                );
                if (this.destroyed || seq !== this.buildSeq) {
                    return;
                }
                if (!res.Success || !res.Output) {
                    this.pollConsecutiveErrors++;
                    if (this.pollConsecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
                        this.ErrorMessage = res.ErrorMessage || 'Lost contact while polling digest build status.';
                        this.clearActiveBuild();
                        return;
                    }
                    this.pollTimer = setTimeout(() => void pollOnce(), STATUS_POLL_INTERVAL_MS);
                    return;
                }
                this.pollConsecutiveErrors = 0;
                const status = res.Output.Status;
                if (status === 'Collecting') {
                    this.BuildProgressPct = 45;
                    this.BuildStageText = `Collecting sources (${res.Output.SourceCount} sources, ${res.Output.RecordsExamined} records)…`;
                } else if (status === 'Writing') {
                    this.BuildProgressPct = 78;
                    this.BuildStageText = 'Synthesizing cited MJ Doc narrative & verifying claim entailment…';
                }
                this.cdr.markForCheck();

                if (TERMINAL_BUILD_STATUSES.has(status)) {
                    await this.finishGenerationAndReload(seq, typeKey, status, res.Output.ErrorMessage ?? undefined);
                    return;
                }
                this.pollTimer = setTimeout(() => void pollOnce(), STATUS_POLL_INTERVAL_MS);
            } catch (err) {
                if (this.destroyed || seq !== this.buildSeq) {
                    return;
                }
                this.pollConsecutiveErrors++;
                if (this.pollConsecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
                    this.ErrorMessage = err instanceof Error ? err.message : 'Status polling failed.';
                    this.clearActiveBuild();
                    return;
                }
                this.pollTimer = setTimeout(() => void pollOnce(), STATUS_POLL_INTERVAL_MS);
            }
        };
        this.pollTimer = setTimeout(() => void pollOnce(), STATUS_POLL_INTERVAL_MS);
    }

    private async finishGenerationAndReload(
        seq: number,
        typeKey: string,
        status: string,
        errorMessage?: string,
    ): Promise<void> {
        if (this.destroyed || seq !== this.buildSeq) {
            return;
        }
        this.clearActiveBuild();

        if (status === 'Failed') {
            this.ErrorMessage = errorMessage || 'Digest generation failed.';
            this.cdr.markForCheck();
            return;
        }
        if (status === 'Cancelled') {
            this.cdr.markForCheck();
            return;
        }

        if (this.SelectedTypeKey === typeKey) {
            await this.loadDossierForType(typeKey);
        }
        if (!this.destroyed && seq === this.buildSeq) {
            this.DigestUpdated.emit();
        }
    }

    private clearActiveBuild(): void {
        this.stopPolling();
        this.IsGenerating = false;
        this.BuildProgressPct = 0;
        this.BuildStageText = '';
        this.activeBuildDigestId = null;
        this.activeBuildRequestKey = null;
        this.cdr.markForCheck();
    }

    private stopPolling(): void {
        if (this.pollTimer !== null) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
    }

    private generateClientRequestId(): string {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return `rd-req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
}
