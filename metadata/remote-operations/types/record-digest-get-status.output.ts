/** Output of `RecordDigest.GetStatus`. */
export interface RecordDigestGetStatusOutput {
    /** RecordDigestID inspected. */
    RecordDigestID: string;
    /** Current status. */
    Status: string;
    /** Limit reason if halted early. */
    LimitReason?: string | null;
    /** Records examined so far. */
    RecordsExamined: number;
    /** Sources processed so far. */
    SourceCount: number;
    /** Actual cost USD so far. */
    ActualCostUSD: number;
    /** Error message if failed. */
    ErrorMessage?: string | null;
    /** Published ArtifactVersionID once ready. */
    ArtifactVersionID?: string | null;
}
