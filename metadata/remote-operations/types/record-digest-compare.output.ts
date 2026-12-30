/** Output of `RecordDigest.Compare`. */
export interface RecordDigestCompareOutput {
    /** True when both versions passed independent authorization and epoch checks. */
    Authorized: boolean;
    /** Reason when Authorized is false. */
    DenialReason?: string | null;
    /** Source version number. */
    FromVersionNumber?: number;
    /** Target version number. */
    ToVersionNumber?: number;
    /** Line-level diff hunks computed between the two authorized Markdown bodies. */
    Lines: Array<{
        Kind: 'unchanged' | 'added' | 'removed';
        Text: string;
    }>;
    /** Summary counts. */
    AddedCount: number;
    RemovedCount: number;
}
