/** Input for `RecordDigest.GetStatus`. Provide `RecordDigestID`, `IdempotencyKey`, or both. */
export interface RecordDigestGetStatusInput {
    /** Optional RecordDigestID to inspect. */
    RecordDigestID?: string;
    /** Optional caller-owned IdempotencyKey previously passed to `RecordDigest.GetOrBuild` or `RecordDigest.Refresh`. */
    IdempotencyKey?: string;
}
