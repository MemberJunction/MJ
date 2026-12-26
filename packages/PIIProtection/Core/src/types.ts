/**
 * Core type definitions for `@memberjunction/pii-protection`.
 *
 * Pure TypeScript string-literal union types (no enums, zero `any`).
 */

import type { IPIIDecisionModel } from './decision/IPIIDecisionModel.js';
import type { IPIIRecognizer } from './recognizers/IPIIRecognizer.js';
import type { IPIIRedactionOperator, PIIRedactionOperatorRegistry } from './vault/PIIRedactionOperatorRegistry.js';
import type { PIIVault } from './vault/PIIVault.js';

/** Stage-1 deterministic structured PII and credential entity types. */
export type PIIStage1EntityType =
    | 'US_SSN'
    | 'US_ITIN'
    | 'US_EIN'
    | 'CREDIT_CARD'
    | 'IBAN_CODE'
    | 'US_NPI'
    | 'US_ABA_ROUTING'
    | 'EMAIL_ADDRESS'
    | 'PHONE_NUMBER'
    | 'IP_ADDRESS'
    | 'US_PASSPORT'
    | 'US_DRIVER_LICENSE'
    | 'API_KEY'
    | 'JWT'
    | 'BEARER_TOKEN'
    | 'PEM_PRIVATE_KEY';

/** Stage-2 semantic / unstructured NER and clinical PHI entity types. */
export type PIIStage2EntityType =
    | 'PERSON'
    | 'LOCATION'
    | 'ORGANIZATION'
    | 'DATE_TIME'
    | 'FINANCIAL_ACCOUNT'
    | 'MEDICAL_CONDITION'
    | 'MEDICAL_MEDICATION'
    | 'US_MBI'
    | 'HEALTH_PLAN_ID'
    | 'MRN';

/** All supported PII entity types, including extensible `CUSTOM:*` labels. */
export type PIIEntityType = PIIStage1EntityType | PIIStage2EntityType | `CUSTOM:${string}`;

/** Curated detection policy profiles. */
export type PIIPolicyProfile =
    | 'StructuredPII'
    | 'CredentialsOnly'
    | 'EnterpriseNER'
    | 'HIPAA_SafeHarbor'
    | 'PCIDSS';

/** Built-in redaction/anonymization operator modes. */
export type BuiltInPIIOperatorType = 'redact' | 'mask' | 'hash' | 'replace' | 'pseudonymize';

/** Open operator type supporting built-in operators and custom registered plugin operators. */
export type PIIOperatorType = BuiltInPIIOperatorType | (string & {});

/** Stage-2 decision model escalation modes. */
export type PIIStage2Mode = 'Off' | 'AmbiguousOnly' | 'Always';

/** Behavior when a Stage-2 decision model times out, errors, or trips the circuit breaker. */
export type PIIStage2FailureMode = 'FailClosed' | 'FallbackToStage1';

/** Data-residency trust tier for Stage-2 model routing. */
export type PIIVendorTrustTier = 'Local' | 'VPC_Private' | 'BAA_Cloud' | 'Public_Cloud';

/** Handling behavior for placeholder tokens not present in a vault during re-hydration. */
export type PIIUnknownTokenBehavior = 'KeepLiteral' | 'Redact';

/** Stage-2 verdict applied to a candidate or extracted span. */
export type PIIStage2Verdict = 'Confirmed' | 'Vetoed' | 'Extracted' | 'Skipped';

/** Audit trace explaining how a span was produced and scored. */
export interface PIIDecisionTrace {
    RecognizerName: string;
    Stage: 1 | 2;
    BaseScore: number;
    ContextBoost: number;
    MatchedContextWords: string[];
    ChecksumValidated?: boolean;
    Stage2Verdict?: PIIStage2Verdict;
    Stage2LogOdds?: number;
}

/** Detected PII span anchored to exact UTF-16 offsets in the original input string. */
export interface PIISpan {
    /** Inclusive UTF-16 code-unit start offset in the original un-normalized string. */
    Start: number;
    /** Exclusive UTF-16 code-unit end offset in the original un-normalized string. */
    End: number;
    EntityType: PIIEntityType;
    /** Calibrated confidence score in [0, 1]. */
    Score: number;
    /** Recognizer precedence used in overlap arbitration (higher wins). */
    Priority: number;
    /** Populated only when caller sets `IncludeRawValue: true`. */
    RawValue?: string;
    Trace?: PIIDecisionTrace;
}

/** Configuration for a redaction/transformation operator. */
export interface PIIOperatorConfig {
    Type: PIIOperatorType;
    /** Template for `redact` (default `[REDACTED_{TYPE}]`) or `replace` (default `<{TYPE}>`). */
    Template?: string;
    /** Visible trailing characters for `mask` operator (default 4 for numeric IDs). */
    MaskVisibleTailChars?: number;
    /** Masking character for `mask` operator (default `*`). */
    MaskChar?: string;
    /** Optional salt prepended before SHA-256 hashing in `hash` operator. */
    HashSalt?: string;
    /** Hex digest prefix length emitted by `hash` operator (default 12). */
    HashLength?: number;
    /** Arbitrary plugin-specific parameters for custom registered operators. */
    CustomConfig?: Record<string, unknown>;
}

/** Definition of a named detection policy profile. */
export interface PIIProfileDefinition {
    Name: PIIPolicyProfile;
    Description: string;
    EntityTypes: readonly PIIEntityType[];
    DefaultScoreThreshold: number;
    EntityScoreThresholds?: Readonly<Partial<Record<PIIEntityType, number>>>;
    DefaultStage2Mode: PIIStage2Mode;
    DefaultStage2FailureMode: PIIStage2FailureMode;
    IgnoreLoopbackAndPrivateIPs: boolean;
}

/** Options controlling PII detection (`Detect`, `DetectSync`, `DetectBatch`). */
export interface PIIDetectOptions {
    Profile?: PIIPolicyProfile;
    EntityTypes?: readonly PIIEntityType[];
    ScoreThreshold?: number;
    EntityScoreThresholds?: Readonly<Partial<Record<PIIEntityType, number>>>;
    EnableStage2?: PIIStage2Mode;
    Stage2FailureMode?: PIIStage2FailureMode;
    Stage2TimeoutMs?: number;
    /**
     * Case-insensitive literal terms/phrases exempt from redaction when matched on token boundaries.
     * A candidate span is suppressed by an allow-list entry ONLY when the allow-listed term fully
     * covers the candidate span (so allow-listing a brand or venue name like `'Canopy'` or `'Betty'`
     * does not suppress larger spans such as `'ops@canopy.com'` or `'Betty Smith'`).
     */
    AllowList?: readonly string[];
    ContextWords?: readonly string[];
    IncludeRawValue?: boolean;
    IncludeTrace?: boolean;
    IgnoreLoopbackAndPrivateIPs?: boolean;
    Language?: string;
    FieldHint?: string;
    Signal?: AbortSignal;
}

/** Result returned by `Detect`, `DetectSync`, and `DetectBatch`. */
export interface PIIDetectResult {
    Spans: PIISpan[];
    HasPII: boolean;
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    HighestRiskScore: number;
    Stage2Used: boolean;
    Stage2Degraded: boolean;
}

/** Options controlling PII redaction (`Redact`, `RedactSync`, `RedactBatch`). */
export interface PIIRedactOptions extends PIIDetectOptions {
    Mode?: PIIOperatorType;
    OperatorConfig?: Partial<Omit<PIIOperatorConfig, 'Type'>>;
    EntityOperators?: Readonly<Partial<Record<PIIEntityType, PIIOperatorConfig>>>;
    Vault?: PIIVault;
    VaultOwnerUserID?: string;
    VaultConversationID?: string;
    VaultTTLMs?: number;
}

/** Result returned by `Redact`, `RedactSync`, and `RedactBatch`. */
export interface PIIRedactResult {
    RedactedText: string;
    Spans: PIISpan[];
    RedactionCount: number;
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    Vault?: PIIVault;
    Stage2Used: boolean;
    Stage2Degraded: boolean;
}

/** Options controlling placeholder re-hydration. */
export interface PIIRehydrateOptions {
    AllowedEntityTypes?: readonly PIIEntityType[];
    UnknownTokenBehavior?: PIIUnknownTokenBehavior;
}

/** Result returned by `PIIVault.Rehydrate` and `PIIProtectionEngine.Rehydrate`. */
export interface PIIRehydrateResult {
    Text: string;
    TokensRestoredCount: number;
    UnresolvedTokens: string[];
}

/** Options for `PIIStreamingRehydrator`. */
export interface PIIStreamingRehydratorOptions extends PIIRehydrateOptions {
    MaxTokenLength?: number;
}

/** Options controlling recursive structured payload scrubbing. */
export interface StructuredScrubOptions extends PIIRedactOptions {
    /**
     * Dot/wildcard paths skipped during normal scanning (e.g., `['*.ID', 'metadata.traceId', 'items[].id']`).
     * Unconditional `ForceRedactPaths` always take precedence over `AllowPaths` (including descendants of allowed parents).
     */
    AllowPaths?: readonly string[];
    /**
     * Dot/wildcard paths always replaced unconditionally (e.g., `['applicant.ssn']`).
     * Takes precedence over `AllowPaths` and redacts any non-null value type (string, number, bigint, boolean, Date, object/array).
     */
    ForceRedactPaths?: readonly string[];
    /** Skip leaf strings matching RFC-4122 UUIDs (default: `true`). */
    SkipUUIDValues?: boolean;
    /** Derive context words from camelCase/snake_case field names (default: `true`). */
    UseFieldNameContextHints?: boolean;
    /**
     * Scan non-negative integer `number` and `bigint` leaves (7+ digits, e.g., numeric SSNs, cards, NPIs, ABA routing)
     * via their decimal string form and replace the leaf only when a PII span is accepted (default: `true`).
     * Unmatched numbers keep their original JS type. Object property keys are also scanned and rewritten with
     * collision-safe names when sensitive; other non-string values (`boolean`, `Date`, `RegExp`, floats, small numbers)
     * are not scanned automatically — use `ForceRedactPaths` when needed.
     */
    ScanNumericLeaves?: boolean;
    /** Maximum object nesting depth before emitting `'[MaxDepthExceeded]'` (default: `24`). */
    MaxDepth?: number;
    /**
     * Optional maximum total object/array node expansions per traversal pass before truncating additional
     * subtrees safely with `'[MaxNodesExceeded]'`.
     * - When omitted (default): ordinary acyclic trees have **no** total node cap; only **repeat expansions**
     *   of already-visited shared objects are bounded (`DEFAULT_MAX_STRUCTURED_REPEAT_EXPANSIONS`) to prevent
     *   exponential blowup on dense DAGs or wildcard-globbed cliques.
     * - When set to a finite non-negative integer: caps total object/array expansions per pass at that limit.
     * - When set to `Infinity`: disables both total-node and repeat-expansion budgets (cycles and `MaxDepth`
     *   remain bounded).
     */
    MaxNodes?: number;
}

/** Result returned by `ScrubStructuredPayload` and `PIIProtectionEngine.ScrubStructured`. */
export interface StructuredScrubResult<T> {
    ScrubbedData: T;
    RedactionCount: number;
    TouchedPaths: string[];
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    Vault?: PIIVault;
    Stage2Used: boolean;
    Stage2Degraded: boolean;
    /**
     * `true` when any subtree was truncated due to `MaxDepth`, `MaxNodes` / repeat-expansion budget,
     * or lossy forced-redaction serialization (including cycles under a reversible operator).
     */
    Truncated: boolean;
    /** Dot/bracket paths where truncation occurred (empty when `Truncated` is `false`). */
    TruncatedPaths: string[];
}

/** Top-level constructor configuration for `PIIProtectionEngine`. */
export interface PIIProtectionConfig {
    DefaultProfile?: PIIPolicyProfile;
    /** Replaces the default built-in Stage-1 recognizers; supplied types are auto-enabled when `EntityTypes` is omitted. */
    Recognizers?: readonly IPIIRecognizer[];
    /** Additional Stage-1 deterministic recognizers appended to built-ins; supplied types are auto-enabled when `EntityTypes` is omitted without requiring Stage-2 extraction. */
    AdditionalRecognizers?: readonly IPIIRecognizer[];
    Stage2Model?: IPIIDecisionModel;
    OperatorRegistry?: PIIRedactionOperatorRegistry;
    AdditionalOperators?: readonly IPIIRedactionOperator[];
    /**
     * Default case-insensitive literal terms/phrases exempt from redaction when a candidate span is
     * fully covered by the allow-listed term (larger containing spans like `'ops@canopy.com'` or
     * `'Betty Smith'` remain redacted).
     */
    AllowList?: readonly string[];
    AmbiguousMinScore?: number;
    HighConfidenceFloor?: number;
    Stage2TimeoutMs?: number;
    Stage2CircuitBreakerThreshold?: number;
    Stage2CircuitBreakerCooldownMs?: number;
    ContextLookbehindChars?: number;
    ContextLookaheadChars?: number;
    IgnoreLoopbackAndPrivateIPs?: boolean;
}

/**
 * Typed error thrown when Stage 2 fails, times out, or is open-circuited under `'FailClosed'` mode.
 */
export class PIIStage2FailedClosedError extends Error {
    public readonly Code = 'STAGE2_FAILED_CLOSED';
    public readonly Reason: string;
    public readonly CauseError?: unknown;

    constructor(reason: string, causeError?: unknown) {
        super(`PII Stage 2 failed closed: ${reason}`);
        this.name = 'PIIStage2FailedClosedError';
        this.Reason = reason;
        this.CauseError = causeError;
    }
}
