/** Output of `RecordDigest.GetOrBuild` and `RecordDigest.Refresh`. */
export interface RecordDigestBuildOutput {
    /** ID of the resulting or reused `MJ: Record Digests` row. */
    RecordDigestID: string;
    /** ID of the persistent `MJ: Record Digest Documents` identity row. */
    DocumentID: string;
    /** Pinned `MJ: Artifact Versions` ID when published or reused. */
    ArtifactVersionID?: string | null;
    /** Pinned `MJ: Artifacts` ID backing the MJ Doc. */
    ArtifactID?: string | null;
    /** Published document version number. */
    VersionNumber: number;
    /** Lifecycle status of this build outcome. */
    Status: string;
    /** Limit reason if collection stopped early. */
    LimitReason?: string | null;
    /** Canonical SHA-256 fingerprint of collected evidence. */
    SourceHash?: string | null;
    /** True when an existing authorized version was reused without LLM synthesis. */
    ReusedExisting: boolean;
    /** Settled USD cost of this operation. */
    ActualCostUSD: number;
    /** Number of approved citations persisted. */
    CitationCount: number;
    /** Number of low-confidence namesake candidates held for review. */
    PendingDisambiguationCount: number;
    /** Effective knowledge cutoff ISO timestamp. */
    AsOfAt?: string | null;
    /** Diagnostic error message if Status is Failed. */
    ErrorMessage?: string | null;
    /** Set when an authorized stale cached digest is returned without rebuilding (e.g., 'InsufficientBuilderAuthorization'). */
    BuildSkippedReason?: string | null;
}
