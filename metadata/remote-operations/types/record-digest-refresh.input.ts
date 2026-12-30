/** Input for `RecordDigest.Refresh` — forces source recollection and publishes a new version if SourceHash changed. */
export interface RecordDigestRefreshInput {
    /** Target entity name or EntityID. */
    EntityName: string;
    /** Compact serialized primary key of the target record. */
    RecordID: string;
    /** Digest type key or RecordDigestTypeID. */
    DigestTypeKey: string;
    /** Optional caller idempotency key. */
    IdempotencyKey?: string;
    /** Optional audience / exclusion profile override JSON. */
    ProfileOverrides?: Record<string, unknown>;
}
