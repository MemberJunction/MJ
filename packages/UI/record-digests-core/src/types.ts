/**
 * @fileoverview Pure L0 view-models and state contracts for the 3 approved Record Digests
 * surfaces (Dossier Viewer, Digest Types & Multi-App Sources Studio, Record Processes Work Queue).
 * @module @memberjunction/record-digests-core
 */

export type RecordDigestWorkspaceTab = 'dossier' | 'studio' | 'queue';
export type ViewerAccessMode = 'full' | 'restricted' | 'revoked';

export interface DossierCitationViewModel {
    ID: string;
    Number: number;
    Label: string;
    SourceKind: string;
    OwnerApp: string;
    TrustLabel: string;
    IdentityProof: string;
    SourceDate: string;
    ObservedAt: string;
    AccessRuleLabel: string;
    ExcerptText: string;
    ConflictDisposition: string;
    SourceEntityName?: string | null;
    SourceRecordID?: string | null;
}

export interface DossierDisambiguationViewModel {
    CandidateID: string;
    DisplayName: string;
    MatchScore: number;
    Threshold: number;
    Reason: string;
    Status: 'Pending' | 'ConfirmedSame' | 'ConfirmedDifferent';
}

export interface DossierVersionViewModel {
    RecordDigestID: string;
    ArtifactVersionID: string;
    VersionNumber: number;
    Label: string;
    AsOfDate: string;
    SourceHashShort: string;
    Status: string;
    CostLabel: string;
    EpochSetLabel: string;
    Title: string;
    SummaryText: string;
    Priorities: Array<{
        Text: string;
        PreviousText?: string | null;
        CitationNumbers: number[];
    }>;
    CommercialSignals: Array<{
        Text: string;
        RedactedLabel?: string | null;
        CitationNumbers: number[];
    }>;
    ContactEmail?: string | null;
    CoverageNote: string;
}

export interface DossierSurfaceData {
    EntityName: string;
    RecordID: string;
    DisplayName: string;
    Initials: string;
    Subtitle: string;
    SelectedDigestTypeKey: string;
    DigestTypes: Array<{ TypeKey: string; Label: string }>;
    Versions: DossierVersionViewModel[];
    SelectedVersionNumber: number;
    ViewerAccessMode: ViewerAccessMode;
    ShowDiff: boolean;
    SelectedCitationNumber: number;
    Citations: DossierCitationViewModel[];
    PendingDisambiguations: DossierDisambiguationViewModel[];
    RefreshProgressPct: number | null;
    RefreshStageText: string | null;
}

export interface StudioSourceRowViewModel {
    /** Immutable MJ: Record Digest Type Sources ID when hydrated from live metadata (H15). */
    SourceID?: string;
    Sequence: number;
    SourceKey: string;
    Kind: string;
    OwnerApp: string;
    EngineLabel: string;
    TrustGateLabel: string;
    LimitsLabel: string;
    Enabled: boolean;
}

export interface StudioSurfaceData {
    TypeKey: string;
    DisplayName: string;
    Status: string;
    Revision: number;
    OwnerApp: string;
    TargetEntityName: string;
    MaxCostUSD: number;
    MaxDurationSeconds: number;
    MaxDepth: number;
    MaxRecords: number;
    TargetWords: number;
    AudienceLabel: string;
    Sources: StudioSourceRowViewModel[];
    /** Explicit list of source identifiers (`SourceID` or `OwnerApp::SourceKey::Sequence`) actually toggled in this edit session (H15). */
    EditedSourceKeys?: string[];
    /** Committed backend Enabled values keyed by immutable source edit token so in-flight saves update baseline cleanly (H13). */
    CommittedSourceEnabled?: Record<string, boolean>;
    UninstalledApps: string[];
    /** When false (default in production live mode), hides demo-only simulator buttons such as Simulate Uninstall. */
    ShowDemoControls?: boolean;
}

export interface QueueSchedulePolicyRow {
    SegmentName: string;
    RecordCountLabel: string;
    CadenceLabel: string;
    SpreadModeLabel: string;
    SpreadBadgeTone: 'info' | 'success' | 'violet' | 'neutral';
    CostCapLabel: string;
}

export interface QueueSurfaceData {
    ProcessName: string;
    /** Optional RecordProcess.WorkType label displayed in the generic Work Queue header. */
    WorkType?: string;
    /** Optional plural unit label for histogram records (defaults to 'records'). */
    RecordUnitLabel?: string;
    ExecutionMode: string;
    RunStatus: 'Pending' | 'Running' | 'Paused' | 'Completed' | 'Failed' | 'Cancelled' | 'Idle';
    /** Optional measured cost savings subtitle; null/undefined omits unmeasured estimates on live surfaces. */
    EstimatedSavingsLabel?: string | null;
    /** Optional measured worker/concurrency subtitle. */
    WorkerMetricLabel?: string | null;
    /** Optional measured queue health subtitle. */
    HealthSubLabel?: string | null;
    ControlGeneration: number;
    /** Authoritative ProcessRun.ControlIntent ('None' | 'Pause' | 'Cancel') governing control eligibility (H19). */
    ControlIntent?: 'None' | 'Pause' | 'Cancel';
    /** Total planned/processed records across the entire selected schedule period, separate from single-run TotalCount (H18). */
    PeriodTotalCount?: number;
    /** Whether ProcessRun item materialization has committed (`TotalItemCount != null`), governing Queue Resume eligibility (H19). */
    IsMaterialized?: boolean;
    /** Explicit reason when spread schedule histogram hydration failed or is incomplete (H18). */
    SlotHistogramUnavailableReason?: string | null;
    ScopeLabel: string;
    ScheduleLabel: string;
    MissedRunPolicy: string;
    ProcessedCount: number;
    TotalCount: number;
    DailySlotAverage: number;
    UnchangedSkippedCount: number;
    EstimatedSavingsUSD: number;
    SettledCostUSD: number;
    ReservedCostUSD: number;
    CostCapUSD: number;
    ActiveWorkerCount: number;
    RetriedCount: number;
    ReviewHoldCount: number;
    ActiveSlotIndex: number;
    SlotHistogram: number[];
    SchedulePolicies: QueueSchedulePolicyRow[];
}

export interface RecordDigestWorkspaceState {
    ActiveTab: RecordDigestWorkspaceTab;
    Dossier: DossierSurfaceData;
    Studio: StudioSurfaceData;
    Queue: QueueSurfaceData;
}

export interface RecordDigestWorkspaceCallbacks {
    OnTabChanged?: (tab: RecordDigestWorkspaceTab) => void;
    OnRefreshDigest?: (digestTypeKey: string) => void;
    OnVersionChanged?: (versionNumber: number) => void;
    OnDigestTypeChanged?: (typeKey: string) => void;
    OnToggleDiff?: (showDiff: boolean) => void;
    OnCitationSelected?: (citation: DossierCitationViewModel) => void;
    OnResolveDisambiguation?: (candidateId: string, decision: 'ConfirmSame' | 'ConfirmDifferent') => void;
    OnToggleSourceEnabled?: (sourceKey: string, enabled: boolean) => void;
    OnStudioStateChanged?: (studio: StudioSurfaceData) => void;
    OnSaveTypePolicy?: (studio: StudioSurfaceData) => void;
    OnQueueControlAction?: (action: 'Resume' | 'Pause' | 'Cancel') => void;
    OnRecordOpenRequested?: (entityName: string, recordId: string) => void;
}
