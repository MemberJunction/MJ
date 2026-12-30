/** Input for `RecordDigest.GetHistory`. */
export interface RecordDigestGetHistoryInput {
    /** Target entity name or EntityID. */
    EntityName: string;
    /** Target record ID. */
    RecordID: string;
    /** Optional digest type key filter. */
    DigestTypeKey?: string;
    /** Maximum number of versions to return. */
    MaxVersions?: number;
}
