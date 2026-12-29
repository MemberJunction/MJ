// BulkExecuteFieldRulesMode is declared in entity-bulk-execute-field-rules.input.ts. CodeGen concatenates
// every operation type file into one generated module, so no import is needed (or allowed) here.

/** Single per-record, per-field diff entry returned by preview or apply. */
export interface BulkExecuteFieldRulesDiffRow {
    /** Target record key. */
    RecordKey: string;
    /** Human-readable display name for the target record. */
    RecordDisplayName: string;
    /** Target field name. */
    FieldName: string;
    /** Previous field value. */
    OldValue: unknown;
    /** Proposed or applied field value. */
    NewValue: unknown;
    /** Per-field evaluation or save outcome. */
    Status: 'ready' | 'unchanged' | 'skipped' | 'error';
    /** Optional skip reason or error message. */
    Message?: string;
}

/** Structured result returned by `Entity.BulkExecuteFieldRules`. */
export interface BulkExecuteFieldRulesOutput {
    /** True when the preview or apply operation succeeded. */
    Success: boolean;
    /** Execution mode that produced this result (`'preview'` or `'apply'`). */
    Mode: BulkExecuteFieldRulesMode;
    /** Created `MJ: Process Runs` ID when recorded. */
    ProcessRunID?: string;
    /** Verifiable preview token returned by `Mode: 'preview'`. */
    PreviewToken?: string;
    /** ISO 8601 expiration timestamp for `PreviewToken`. */
    PreviewExpiresAt?: string;
    /** Total number of target records requested. */
    TotalAttempted: number;
    /** True when `Mode === 'preview'` evaluated a bounded sample rather than every key in `RecordKeys`. */
    PreviewSampled?: boolean;
    /** Number of records actually evaluated in `Mode === 'preview'` (<= `TotalAttempted`). */
    PreviewedRecordCount?: number;
    /** Number of records with at least one changed field. */
    ChangedRecordCount: number;
    /** Number of records updated during `Mode: 'apply'`. */
    UpdatedCount: number;
    /** Number of records skipped. */
    SkippedCount: number;
    /** Number of records that failed evaluation or persistence. */
    FailedCount: number;
    /** Record keys that failed evaluation or persistence. */
    FailedRecordKeys: string[];
    /** Per-record, per-field diff rows. */
    Diffs: BulkExecuteFieldRulesDiffRow[];
    /** Rule or input validation errors. */
    ValidationErrors: string[];
    /** Non-fatal warnings. */
    Warnings: string[];
    /** Estimated AI token consumption for prompt-based rules. */
    EstimatedAiTokens?: number;
    /** Estimated AI cost in USD for prompt-based rules. */
    EstimatedAiCostUsd?: number;
    /** Top-level error message when `Success` is false. */
    ErrorMessage?: string;
}
