/** Input for `RecordDigest.Get` — retrieves the latest authorized digest or a specific version. */
export interface RecordDigestGetInput {
    /** Target entity name or EntityID (required when RecordDigestID is omitted). */
    EntityName?: string;
    /** Target record ID (required when RecordDigestID is omitted). */
    RecordID?: string;
    /** Digest type key or RecordDigestTypeID. */
    DigestTypeKey?: string;
    /** Exact RecordDigestID to retrieve. */
    RecordDigestID?: string;
    /** Exact ArtifactVersionID to retrieve. */
    ArtifactVersionID?: string;
    /** Optional specific version number to retrieve. */
    VersionNumber?: number;
}
