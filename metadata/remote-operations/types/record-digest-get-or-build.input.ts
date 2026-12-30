/** Input for `RecordDigest.GetOrBuild` — returns a recent authorized digest or triggers a build. */
export interface RecordDigestGetOrBuildInput {
    /** Target entity name (e.g. `MJ_BizApps_Common: People`) or EntityID. */
    EntityName: string;
    /** Compact serialized primary key of the target record. */
    RecordID: string;
    /** Digest type key (e.g. `common.person.professional`) or RecordDigestTypeID. */
    DigestTypeKey: string;
    /** Optional maximum acceptable age in seconds for reusing an existing ready version. */
    MaxAgeSeconds?: number;
    /** When true, forces source recollection regardless of MaxAgeSeconds. */
    ForceRefresh?: boolean;
    /** Optional caller idempotency key for safe request coalescing. */
    IdempotencyKey?: string;
    /** Optional audience / exclusion profile override JSON. */
    ProfileOverrides?: Record<string, unknown>;
}
