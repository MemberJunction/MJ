// BulkEditFieldRuleSet is declared in bulk-edit-suggest-rules.input.ts. CodeGen concatenates every
// operation type file into one generated module, so no import is needed (or allowed) here.

/** Execution mode for `Entity.BulkExecuteFieldRules`. */
export type BulkExecuteFieldRulesMode = 'preview' | 'apply';

/** Input payload for `Entity.BulkExecuteFieldRules`. */
export interface BulkExecuteFieldRulesInput {
    /** Target MemberJunction entity name. */
    EntityName: string;
    /** Concatenated `CompositeKey` strings (or bare single-PK values) identifying target records. */
    RecordKeys: string[];
    /** Multi-field rule set to preview or apply. */
    RuleSet: BulkEditFieldRuleSet;
    /** `'preview'` runs a non-mutating dry-run returning diffs + signed PreviewToken; `'apply'` persists changes. */
    Mode: BulkExecuteFieldRulesMode;
    /** Verifiable preview token returned by a prior `'preview'` call (required above threshold or on non-static rules). */
    PreviewToken?: string;
    /** Optional `MJ: Record Processes` ID if rules were loaded from a saved template (written to `MJ: Process Runs`). */
    TemplateRecordProcessID?: string;
    /** Optional batch size override for execution. */
    BatchSize?: number;
    /**
     * Maximum number of records to evaluate and return diffs for when `Mode === 'preview'`
     * (default `50`, clamped to `1..200`). `PreviewToken` still signs over the full `RecordKeys` set.
     * Ignored when `Mode === 'apply'`.
     */
    PreviewLimit?: number;
}
