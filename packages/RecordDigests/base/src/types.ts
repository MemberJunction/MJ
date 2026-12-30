/**
 * @fileoverview Core contracts and strongly-typed DTOs for MemberJunction Record Digests
 * and distributed Record Process spread scheduling. All entity value-list types are derived
 * directly from generated ORM entity classes.
 * @module @memberjunction/record-digests-base
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJProcessRunEntity,
    MJProcessRunItemEntity,
    MJRecordDigestCitationEntity,
    MJRecordDigestEntity,
    MJRecordDigestEpochEntity,
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
    MJRecordProcessEntity,
} from '@memberjunction/core-entities';

export type RecordDigestStatus = MJRecordDigestEntity['Status'];
export type RecordDigestLimitReason = NonNullable<MJRecordDigestEntity['LimitReason']>;
export type RecordDigestSourceKind = MJRecordDigestTypeSourceEntity['Kind'];
export type RecordDigestTrustTier = MJRecordDigestTypeSourceEntity['TrustTier'];
export type RecordDigestIdentityStatus = MJRecordDigestCitationEntity['IdentityStatus'];
export type RecordDigestEpochScopeKind = MJRecordDigestEpochEntity['ScopeKind'];
export type RecordProcessExecutionMode = MJRecordProcessEntity['ExecutionMode'];
export type RecordProcessScheduleMode = MJRecordProcessEntity['ScheduleMode'];
export type RecordProcessMissedRunPolicy = MJRecordProcessEntity['MissedRunPolicy'];
export type ProcessRunControlIntent = MJProcessRunEntity['ControlIntent'];
export type ProcessRunItemStatus = MJProcessRunItemEntity['Status'];

/** Frozen revocation epoch vector bound to a digest build. Keys are `ScopeKind:ScopeKey`. */
export type RecordDigestEpochVector = Record<string, number>;

/** Hard execution limits enforced during a Record Digest build. */
export interface RecordDigestBuildLimits {
    MaxCostUSD: number;
    MaxDurationSeconds: number;
    MaxDepth: number;
    MaxRecords: number;
    IdentityMatchThreshold: number;
}

/** Audience and exclusion profile distinguishing separate digest histories for the same record/type. */
export interface RecordDigestProfileInput {
    Purpose: string;
    ReaderRoleID: string;
    ExcludedEntityNames?: readonly string[];
    ExcludedRecordIDs?: readonly string[];
    ExcludedSourceKeys?: readonly string[];
    KnowledgeCutoffISO?: string | null;
    SecurityPartition?: string | null;
}

/** A single verified or candidate evidence item returned by a source provider. */
export interface RecordDigestEvidenceItem {
    EvidenceID: string;
    SourceKey: string;
    SourceKind: RecordDigestSourceKind;
    OwnerApp: string;
    SourceEntityID?: string | null;
    SourceEntityName?: string | null;
    SourceRecordID?: string | null;
    SourceURI?: string | null;
    EvidenceLocator: string;
    Title: string;
    ExcerptText: string;
    SourceDateISO?: string | null;
    ObservedAtISO: string;
    TrustTier: RecordDigestTrustTier;
    IdentityStatus: RecordDigestIdentityStatus;
    ConfidenceScore: number;
    AccessRuleLabel: string;
    ContentFingerprint: string;
    ConflictGroup?: string | null;
    Metadata?: Record<string, unknown>;
}

/** A low-confidence or ambiguous namesake candidate held out of dossier prose pending review. */
export interface RecordDigestDisambiguationCandidate {
    CandidateID: string;
    DisplayName: string;
    SourceKey: string;
    SourceURI?: string | null;
    MatchScore: number;
    Threshold: number;
    Reason: string;
    ExcerptPreview: string;
    Status: 'Pending' | 'ConfirmedSame' | 'ConfirmedDifferent';
    ResolvedByUserID?: string | null;
    ResolvedAtISO?: string | null;
    ResolutionNotes?: string | null;
}

/** A single structured factual claim emitted by the writer before deterministic validation. */
export interface RecordDigestClaim {
    Text: string;
    EvidenceIDs: string[];
    ConflictNote?: string | null;
}

/** A logical section of structured claims rendered into the digest Markdown document. */
export interface RecordDigestSection {
    Heading: string;
    Claims: RecordDigestClaim[];
}

/** Structured draft returned by the writer prior to entailment validation and Markdown rendering. */
export interface RecordDigestStructuredDraft {
    Title: string;
    Summary: string;
    Sections: RecordDigestSection[];
}

/** Validated citation ready for atomic persistence into `MJ: Record Digest Citations`. */
export interface RecordDigestValidatedCitation {
    ClaimNumber: number;
    Sequence: number;
    Evidence: RecordDigestEvidenceItem;
    ClaimText: string;
    ConflictDisposition?: string | null;
}

/** Result of deterministic claim-to-citation validation. */
export interface RecordDigestClaimValidationResult {
    ValidSections: RecordDigestSection[];
    RejectedClaims: Array<{ Text: string; Reason: string }>;
    Citations: RecordDigestValidatedCitation[];
    /** Evidence-grounded summary text derived/validated solely from surviving citations (H13). */
    ValidatedSummary?: string;
    /** Ungrounded summary sentences stripped during summary entailment verification (H13). */
    RejectedSummarySentences?: Array<{ Text: string; Reason: string }>;
}

/** A revocation epoch dependency declared by a source provider. */
export interface RecordDigestRevocationDependency {
    ScopeKind: RecordDigestEpochScopeKind;
    ScopeKey: string;
}

/** Bounded cost and record count estimate returned by a provider prior to collection. */
export interface RecordDigestSourceEstimate {
    EstimatedCostUSD: number;
    EstimatedRecords: number;
    MaxPossibleCostUSD: number;
}

/** Validation result for a `MJ: Record Digest Type Sources` row. */
export interface RecordDigestSourceValidationResult {
    Valid: boolean;
    Errors: string[];
}

/** Runtime context passed to every `IRecordDigestSourceProvider.Collect()` invocation. */
export interface RecordDigestCollectionContext {
    DigestType: MJRecordDigestTypeEntity;
    Source: MJRecordDigestTypeSourceEntity;
    TargetEntityID: string;
    TargetEntityName: string;
    TargetRecordID: string;
    TargetRecordFields: Record<string, unknown>;
    /** Effective intersection actor — provider MUST enforce builder ∩ audience permissions. */
    BuildUser: UserInfo;
    ReaderRoleID: string;
    Provider: IMetadataProvider;
    Limits: RecordDigestBuildLimits;
    RemainingCostUSD: number;
    RemainingRecords: number;
    DeadlineEpochMs: number;
    Profile: RecordDigestProfileInput;
    AllowedFields: readonly string[];
}

/** Collection result returned by a source provider. */
export interface RecordDigestCollectionResult {
    Evidence: RecordDigestEvidenceItem[];
    HeldCandidates: RecordDigestDisambiguationCandidate[];
    CostUSD: number;
    RecordsExamined: number;
    LimitHit?: RecordDigestLimitReason | null;
    RevocationDependencies?: RecordDigestRevocationDependency[];
    Checkpoint?: Record<string, unknown> | null;
}

/**
 * Extensible plug-in contract implemented by MJ Core source families and OpenApp contributors
 * (e.g., `bizapps-common`, `bizapps-sales`, `bizapps-marketing`, `bizapps-forms`, `bizapps-caliber`).
 */
export interface IRecordDigestSourceProvider {
    readonly ProviderKey: string;
    readonly ProviderVersion: string;
    readonly SupportedKinds: readonly RecordDigestSourceKind[];

    ValidateConfiguration(source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult;
    Estimate?(context: RecordDigestCollectionContext): Promise<RecordDigestSourceEstimate>;
    Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult>;
    GetSourceFingerprint?(context: RecordDigestCollectionContext): Promise<string | null>;
    GetRevocationDependencies?(context: RecordDigestCollectionContext): Promise<RecordDigestRevocationDependency[]>;
    Resume?(
        context: RecordDigestCollectionContext,
        checkpoint: Record<string, unknown>,
    ): Promise<RecordDigestCollectionResult>;
}

/** Line-level diff item produced by `ComputeLineDiff`. */
export interface RecordDigestDiffLine {
    Kind: 'unchanged' | 'added' | 'removed';
    Text: string;
}

/** Result of comparing two authorized Record Digest Markdown bodies. */
export interface RecordDigestDiffResult {
    Lines: RecordDigestDiffLine[];
    AddedCount: number;
    RemovedCount: number;
}

/**
 * Minimized server-side persona projection consumed by MJ Forms simulated interviews
 * and Caliber voice practice conversations via a pinned `ArtifactVersionID`.
 */
export interface RecordDigestPersonaProjection {
    RecordDigestID: string;
    DocumentID: string;
    ArtifactVersionID: string;
    DigestTypeKey: string;
    VersionNumber: number;
    AsOfAtISO: string;
    MarkdownContent: string;
    SourceHash: string;
    EpochVector: RecordDigestEpochVector;
}

/** Result of evaluating a civil calendar schedule period for spread/LastDay scheduling. */
export interface RecordProcessSchedulePeriodInfo {
    PeriodKey: string;
    SlotIndex: number;
    SlotCount: number;
    OccurrenceKey: string;
    IsLastDayOfMonth: boolean;
    LocalYear: number;
    LocalMonth: number;
    LocalDay: number;
}
