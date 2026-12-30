/** Authorized Record Digest payload returned by `RecordDigest.Get`. */
export interface RecordDigestGetOutput {
    /** True when caller is authorized and epoch checks passed; false (fail-closed) when denied or revoked. */
    Authorized: boolean;
    /** Reason code when Authorized is false (e.g. `EpochRevoked`, `AccessDenied`, `NotFound`). */
    DenialReason?: string | null;
    /** RecordDigestID (present only when Authorized is true). */
    RecordDigestID?: string | null;
    /** DocumentID (present only when Authorized is true). */
    DocumentID?: string | null;
    /** ArtifactID of the managed MJ Doc. */
    ArtifactID?: string | null;
    /** Pinned ArtifactVersionID. */
    ArtifactVersionID?: string | null;
    /** Digest type key. */
    DigestTypeKey?: string | null;
    /** Digest type display name. */
    DigestTypeName?: string | null;
    /** Version number. */
    VersionNumber?: number;
    /** Lifecycle status. */
    Status?: string | null;
    /** Limit reason if bounded. */
    LimitReason?: string | null;
    /** Canonical SourceHash. */
    SourceHash?: string | null;
    /** Settled USD cost. */
    ActualCostUSD?: number;
    /** Max cost cap USD from the digest type. */
    MaxCostUSD?: number;
    /** Effective knowledge cutoff ISO timestamp. */
    AsOfAt?: string | null;
    /** Authorized rendered Markdown body (empty when denied/revoked). */
    MarkdownContent?: string | null;
    /** Authorized verbatim citations (empty when denied/revoked). */
    Citations: Array<{
        ID: string;
        ClaimNumber: number;
        Sequence: number;
        SourceKey: string;
        SourceKind: string;
        OwnerApp: string;
        SourceEntityID?: string | null;
        SourceRecordID?: string | null;
        SourceURI?: string | null;
        EvidenceLocator?: string | null;
        ClaimText: string;
        ExcerptText: string;
        SourceDate?: string | null;
        ObservedAt: string;
        IdentityStatus: string;
        ConfidenceScore: number;
        TrustTier: string;
        AccessRuleLabel?: string | null;
        ConflictDisposition?: string | null;
    }>;
    /** Held low-confidence namesake candidates awaiting user confirmation (empty when denied/revoked). */
    PendingDisambiguations: Array<{
        CandidateID: string;
        DisplayName: string;
        SourceKey: string;
        SourceURI?: string | null;
        MatchScore: number;
        Threshold: number;
        Reason: string;
        Status: string;
    }>;
    /** Epoch vector bound to this version. */
    EpochVector?: Record<string, number> | null;
}
