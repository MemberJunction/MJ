/** Input for `RecordDigest.Compare` — compares two independently authorized digest versions. */
export interface RecordDigestCompareInput {
    /** Earlier RecordDigestID. */
    FromRecordDigestID: string;
    /** Later RecordDigestID. */
    ToRecordDigestID: string;
}
