// NO import statements — emitted verbatim into generated remote_operations.ts.
// Mirrors FieldRuleSet / TransformStep from @memberjunction/global and BulkEditSuggestRulesInput from @memberjunction/viewing-core.

/** Supported transform types for field value transformation (mirrors `TransformType` in `@memberjunction/global`). */
export type BulkEditTransformType =
    | 'direct'
    | 'regex'
    | 'split'
    | 'combine'
    | 'lookup'
    | 'format'
    | 'coerce'
    | 'substring'
    | 'custom'
    | 'jsonpath'
    | 'xpath';

/** Error handling strategy when a transform step encounters an error (mirrors `TransformOnError` in `@memberjunction/global`). */
export type BulkEditTransformOnError = 'Skip' | 'Null' | 'Fail';

/** Configuration for direct pass-through (no transformation). */
export interface BulkEditDirectConfig {
    /** Optional default value if source is null/undefined. */
    DefaultValue?: unknown;
}

/** Configuration for regex-based string transformation. */
export interface BulkEditRegexConfig {
    /** Regular expression pattern to match. */
    Pattern: string;
    /** Replacement string (supports $1, $2, etc. for capture groups). */
    Replacement: string;
    /** Regex flags (e.g. 'gi' for global, case-insensitive). */
    Flags?: string;
}

/** Configuration for splitting a string value and extracting a portion. */
export interface BulkEditSplitConfig {
    /** Delimiter to split on. */
    Delimiter: string;
    /** Zero-based index of the part to extract. */
    Index: number;
}

/** Configuration for combining multiple source field values. */
export interface BulkEditCombineConfig {
    /** Names of source fields to combine. */
    SourceFields: string[];
    /** Separator to place between combined values. */
    Separator: string;
}

/** Configuration for value lookup/mapping (in-memory translation table). */
export interface BulkEditLookupConfig {
    /** Map of source values to destination values (keys matched case-insensitively). */
    Map: Record<string, unknown>;
    /** Value to use when the source value is not found in the map. */
    Default?: unknown;
}

/** Configuration for date/number formatting. */
export interface BulkEditFormatConfig {
    /** Target format string. */
    FormatString: string;
    /** Type of formatting to apply. */
    FormatType: 'date' | 'number' | 'string';
}

/** Configuration for extracting value(s) from JSON via a JSONPath expression. */
export interface BulkEditJsonPathConfig {
    /** JSONPath expression, e.g. `$.store.book[0].title`. */
    Path: string;
    /** Return only the first match (default). When false, returns the full array of matches. */
    First?: boolean;
}

/** Configuration for extracting value(s) from XML via an XPath expression. */
export interface BulkEditXPathConfig {
    /** XPath expression, e.g. `/catalog/book[1]/title/text()`. */
    Path: string;
    /** Return only the first match (default). When false, returns the full array of matches. */
    First?: boolean;
}

/** Configuration for type coercion. */
export interface BulkEditCoerceConfig {
    /** Target type to coerce the value into. */
    TargetType: 'string' | 'number' | 'boolean' | 'date';
}

/** Configuration for extracting a substring. */
export interface BulkEditSubstringConfig {
    /** Start index (zero-based). */
    Start: number;
    /** Number of characters to extract. If omitted, extracts to end. */
    Length?: number;
}

/** Configuration for custom JavaScript expression evaluation. */
export interface BulkEditCustomConfig {
    /** JavaScript expression to evaluate (`value` and `fields` available). */
    Expression: string;
}

/** Union of all transform step configuration types (mirrors `TransformConfig` in `@memberjunction/global`). */
export type BulkEditTransformConfig =
    | BulkEditDirectConfig
    | BulkEditRegexConfig
    | BulkEditSplitConfig
    | BulkEditCombineConfig
    | BulkEditLookupConfig
    | BulkEditFormatConfig
    | BulkEditJsonPathConfig
    | BulkEditXPathConfig
    | BulkEditCoerceConfig
    | BulkEditSubstringConfig
    | BulkEditCustomConfig;

/** Single step in a field value transformation pipeline (mirrors `TransformStep` in `@memberjunction/global`). */
export interface BulkEditTransformStep {
    /** Type of transform to apply. */
    Type: BulkEditTransformType;
    /** Configuration for the transform step. */
    Config: BulkEditTransformConfig;
    /** Error handling strategy for this step (defaults to 'Null'). */
    OnError?: BulkEditTransformOnError;
}

/** Entity Document template reference for rendering a record as text (mirrors `FieldRuleEntityDocument` in `@memberjunction/global`). */
export interface BulkEditFieldRuleEntityDocument {
    /** Which Entity Document template to render. Omit to use the entity's default/primary document. */
    EntityDocumentID?: string;
}

/** AI prompt source for a field rule (mirrors `FieldRulePrompt` in `@memberjunction/global`). */
export interface BulkEditFieldRulePrompt {
    /** The AI prompt to run (its ID). */
    PromptID: string;
    /** Optional shaping of the data handed to the prompt. Omit to pass the whole record. */
    Data?: Record<string, BulkEditFieldRuleValueSource>;
}

/** Entity lookup source for a field rule (mirrors `FieldRuleLookup` in `@memberjunction/global`). */
export interface BulkEditFieldRuleLookup {
    /** Entity to look in (e.g. 'Accounts'). */
    Entity: string;
    /** Field on the lookup entity to match against. */
    MatchField: string;
    /** How to compute the value to match. */
    MatchValue: BulkEditFieldRuleValueSource;
    /** Field to return from the matched record. */
    ReturnField: string;
    /** Value to use when no record matches. */
    Default?: unknown;
}

/** How a field rule produces its base value before any transform pipeline runs (mirrors `FieldRuleValueSource` in `@memberjunction/global`). */
export type BulkEditFieldRuleValueSource =
    | { Kind: 'static'; Value: unknown }
    | { Kind: 'field'; Field: string }
    | { Kind: 'formula'; Expression: string }
    | { Kind: 'lookup'; Lookup: BulkEditFieldRuleLookup }
    | { Kind: 'prompt'; Prompt: BulkEditFieldRulePrompt }
    | { Kind: 'entityDocument'; EntityDocument?: BulkEditFieldRuleEntityDocument };

/** A single rule setting TargetField from Source (optionally transformed), gated by an optional Condition (mirrors `FieldRule` in `@memberjunction/global`). */
export interface BulkEditFieldRule {
    /** The field on the record to set. */
    TargetField: string;
    /** How to produce the base value. */
    Source: BulkEditFieldRuleValueSource;
    /** Optional transform pipeline applied to the computed value. */
    Transforms?: BulkEditTransformStep[];
    /** Optional boolean expression over the record — the rule only applies when it evaluates true. */
    Condition?: string;
}

/** An ordered set of field rules applied to each record (mirrors `FieldRuleSet` in `@memberjunction/global`). */
export interface BulkEditFieldRuleSet {
    /** Ordered field rules evaluated per record. */
    Rules: BulkEditFieldRule[];
}

/** Input payload for `BulkEdit.SuggestRules`. */
export interface BulkEditSuggestRulesInput {
    /** Target MemberJunction entity name. */
    EntityName: string;
    /** Natural-language instruction describing the desired bulk edit. */
    Prompt: string;
    /** Optional existing draft rule set being refined by the user. */
    ExistingRuleSet?: BulkEditFieldRuleSet;
    /** Optional count of currently selected rows (informational context only). */
    SampleRowCount?: number;
}
