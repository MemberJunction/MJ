/** Input for `RecordDigest.Cancel`. */
export interface RecordDigestCancelInput {
    /** Optional RecordDigestRequestID to withdraw. */
    RequestID?: string;
    /** Optional RecordDigestID to cancel if authorized. */
    RecordDigestID?: string;
}
