// BulkEditFieldRuleSet is declared in bulk-edit-suggest-rules.input.ts. CodeGen concatenates every
// operation type file into one generated module, so no import is needed (or allowed) here.

/** Structured output returned by `BulkEdit.SuggestRules` (always draft-only; never auto-applied). */
export interface BulkEditSuggestRulesOutput {
    /** True when rule drafting succeeded. */
    Success: boolean;
    /** Drafted multi-field rule set (never auto-applied). */
    RuleSet: BulkEditFieldRuleSet;
    /** Plain-English explanation for each drafted rule. */
    RuleExplanations: string[];
    /** Overall human-readable summary of the proposed bulk edit. */
    Summary: string;
    /** Non-fatal warnings (e.g. fields filtered by FLS or expressions normalized). */
    Warnings: string[];
    /** Error details when `Success` is false. */
    ErrorMessage?: string;
}
