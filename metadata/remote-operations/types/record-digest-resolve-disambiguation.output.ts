/** Output of `RecordDigest.ResolveDisambiguation`. */
export interface RecordDigestResolveDisambiguationOutput {
    /** True when disposition was recorded. */
    Resolved: boolean;
    /** Remaining pending disambiguation count on the digest. */
    RemainingPendingCount: number;
}
