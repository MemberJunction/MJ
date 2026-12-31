/** Output of `RecordDigest.AdvanceEpoch`. */
export interface RecordDigestAdvanceEpochOutput {
    /** ID of the `MJ: Record Digest Epoches` record. */
    EpochID: string;
    /** Scope kind advanced. */
    ScopeKind: string;
    /** Scope key advanced. */
    ScopeKey: string;
    /** New monotonic generation number. */
    Generation: number;
}
