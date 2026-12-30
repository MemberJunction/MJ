/** Output of `RecordDigest.GetHistory`. */
export interface RecordDigestGetHistoryOutput {
    /** Authorized historical digest versions in descending version order. */
    Versions: Array<{
        RecordDigestID: string;
        DocumentID: string;
        ArtifactVersionID?: string | null;
        DigestTypeKey: string;
        VersionNumber: number;
        Status: string;
        LimitReason?: string | null;
        SourceHash?: string | null;
        ActualCostUSD: number;
        AsOfAt?: string | null;
        CompletedAt?: string | null;
        IsRevoked: boolean;
    }>;
}
