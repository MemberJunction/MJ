import { AdvancedGenerationFeature, configInfo } from "../Config/config";
import { EntityFieldExtendedType, FieldCategoryInfo, LogError, LogStatus, Metadata, UserInfo } from "@memberjunction/core";
import { SafeJSONParse } from "@memberjunction/global";
import { AIDecisionParams, AIPromptRunner, AIPromptTimeoutError, RunDecisionUse, type AIDecisionRunResult, type ShadowDecisionRunner } from "@memberjunction/ai-prompts";
import { AIPromptParams, AIPromptRunResult } from "@memberjunction/ai-core-plus";
import { MJAIPromptEntityExtended } from "@memberjunction/ai-core-plus";
import { AIEngine } from "@memberjunction/aiengine";
import { CodeGenReporter } from "./codegen-reporter";
import { NormalizeSmartFieldResultShape } from "../Database/search-guardrails";
import {
    BuildSmartFieldQuestions,
    BuildSmartFieldState,
    CompareSmartFieldDecision,
    ReadSmartFieldVerdict,
    SMART_FIELD_DECISION_USE,
    SmartFieldResultFromVerdict,
    type SmartFieldDecisionEntity,
} from "./smart-field-decision";

export type EntityNameResult = { entityName: string, tableName: string }  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
export type EntityDescriptionResult = { entityDescription: string, tableName: string }  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

/**
 * Result from LLM-assisted entity DISPLAY NAME generation.
 *
 * Distinct from {@link EntityNameResult}: `Entity.Name` is an identifier that
 * code and metadata reference, so changing it is a breaking rename and only ever
 * happens at entity creation. `Entity.DisplayName` is presentation-only, so it
 * can be improved on any run without breaking a reference.
 */
export type EntityDisplayNameResult = {
    /** The proposed human-readable display name. */
    DisplayName: string;
    /** The entity name this was generated for, echoed back for correlation. */
    EntityName: string;
    /**
     * Which abbreviations the model expanded, and to what. Recorded so a
     * reviewer can audit a questionable expansion rather than only seeing the
     * result — `STAT` to `Status` and `STAT` to `Statistic` are both plausible,
     * and only the schema's context distinguishes them.
     */
    Expansions?: Array<{ From: string; To: string }>;
    /**
     * The model's own confidence. `low` results are discarded by CodeGen rather
     * than written, since a bad display name is worse than an ugly one.
     */
    Confidence: 'high' | 'medium' | 'low';
    /** Why the model chose this rendering. */
    Reasoning?: string;
}
export type CheckConstraintParserResult = { Description: string, Code: string, MethodName: string, ModelID: string }
/**
 * Result of translating a SQL `@CHECK` on a JSONType into TypeScript. `Code` is a function BODY taking
 * `value` and `row` that returns true when the value is valid (not a full method, unlike
 * {@link CheckConstraintParserResult}).
 */
export type JSONCheckParserResult = {
    Description: string, Code: string, MethodName: string, ModelID: string,
    /** Self-checks the model supplies; CodeGen executes them against `Code` before accepting it. */
    TestCases?: Array<{ Value: unknown, Row?: unknown, Expected: boolean }>,
}
/** Where a JSONType `@CHECK` is scoped, spelled out for the prompt. */
export type JSONCheckScopeInfo = {
    /** Declared name of the interface the rule is on (or the interface owning the property). */
    TypeName: string,
    /** Property the rule is written on; undefined for an interface-level rule. */
    Property?: string,
    /** True when the property is array-typed and the rule runs against each element. */
    PerElement: boolean,
    /** TypeScript type of the `value` parameter (original, un-prefixed names). */
    ValueType: string,
}

/** Width of `Entity.Name`; a candidate longer than this cannot be inserted. */
const MAX_ENTITY_NAME_LENGTH = 255;

/**
 * Tokens a model returns in place of a name when it has no answer. Compared case-insensitively
 * against the trimmed candidate.
 */
const NON_NAME_SENTINELS: ReadonlySet<string> = new Set([
    'null', 'undefined', 'none', 'n/a', 'na', 'error', 'unknown', 'entityname', 'entity name'
]);

/**
 * True when `candidate` could plausibly be an entity name: a non-empty string that fits the column,
 * contains at least one run of two letters, and is not a bare non-answer token.
 *
 * Exists because a model can — and did — answer the entity-name prompt with `-1`. Nothing between the
 * prompt and the INSERT questioned it: the name became `-1`, the INSERT failed on the metadata
 * constraints, the failure was logged and swallowed, and CodeGen carried on reporting success with the
 * table silently absent. Eleven of twenty-seven tables vanished from one connector that way.
 */
export function IsPlausibleEntityName(candidate: unknown): candidate is string {
    if (typeof candidate !== 'string') {
        return false;
    }
    const name = candidate.trim();
    if (name.length === 0 || name.length > MAX_ENTITY_NAME_LENGTH) {
        return false;
    }
    if (NON_NAME_SENTINELS.has(name.toLowerCase())) {
        return false;
    }
    return /[A-Za-z]{2,}/.test(name);
}

/** @deprecated Use {@link IsPlausibleEntityName}. */
export function isPlausibleEntityName(candidate: unknown): candidate is string {
    return IsPlausibleEntityName(candidate);
}

export type SmartFieldIdentificationResult = {
    /**
     * RANKED candidate list for the entity's human-readable record name, best first.
     * For person entities: ["FirstName", "LastName"]; for simple entities: ["Name"].
     *
     * IMPORTANT: although the LLM may propose several fields, MemberJunction's metadata
     * supports exactly ONE `IsNameField` per entity — `EntityInfo.NameField`, the
     * base-view FK-name virtual columns, and `RelatedEntityNameFieldMap` resolution all
     * assume a single winner. `applyNameFieldUpdates` therefore flags only the FIRST
     * eligible candidate (and clears any other auto-updatable `IsNameField` flags).
     * Composite display names are NOT implemented downstream; treat extra entries as
     * fallback candidates, not as a concatenation recipe.
     */
    nameFields: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    nameFieldsReason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    defaultInView: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    defaultInViewReason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    searchableFields: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    searchableFieldsReason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Whether this entity should be searchable by users via the search API */
    allowUserSearch?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    allowUserSearchReason?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Per-field search predicate recommendations (BeginsWith, Contains, EndsWith, Exact) */
    searchPredicates?: Array<{ field: string; predicate: 'BeginsWith' | 'Contains' | 'EndsWith' | 'Exact' }>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    searchPredicatesReason?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Whether full-text search should be enabled for this entity */
    enableFullTextSearch?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Which fields should be included in the full-text search index */
    fullTextSearchFields?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    fullTextSearchReason?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    confidence: 'high' | 'medium' | 'low';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export type TransitiveJoinResult = {
    isJunctionTable: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    reason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    additionalFields: Array<{  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        fieldName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        fieldType: 'virtual' | 'existing';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        includeInView: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        displayFields?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        reason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    }>;
    confidence: 'high' | 'medium' | 'low';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export type EntityImportanceInfo = {
    defaultForNewUser: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    entityCategory: 'primary' | 'supporting' | 'reference' | 'junction' | 'system';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    confidence: 'high' | 'medium' | 'low';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    reasoning: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    recommendedSequence?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Result from LLM-assisted virtual entity field decoration.
 * Identifies PKs, FKs, field descriptions, and category assignments for constraint-less views.
 */
export type VirtualEntityDecorationResult = {
    primaryKeys: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    foreignKeys: Array<{  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        fieldName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        relatedEntityName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        relatedFieldName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        confidence: 'high' | 'medium' | 'low';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    }>;
    fieldDescriptions: Array<{  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        fieldName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        description: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        extendedType: EntityFieldExtendedType | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        category: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        displayName: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        codeType: 'CSS' | 'HTML' | 'JavaScript' | 'SQL' | 'TypeScript' | 'Other' | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    }>;
    /** Font Awesome icon class for the entity (e.g. "fa-solid fa-chart-line") */
    entityIcon?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Per-category icon + description */
    categoryInfo?: Record<string, FieldCategoryInfo>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    reasoning: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export type FormLayoutResult = {
    entityIcon?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    fieldCategories: Array<{  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        fieldName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        category: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        reason: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        displayName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        extendedType: EntityFieldExtendedType | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
        codeType: 'CSS' | 'HTML' | 'JavaScript' | 'SQL' | 'TypeScript' | 'Other' | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    }>;
    /** @deprecated Use categoryInfo instead */
    categoryIcons?: Record<string, string>;
    /** New format: category name -> { icon, description } */
    categoryInfo?: Record<string, FieldCategoryInfo>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    entityImportance?: EntityImportanceInfo;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/** Fallback ceiling when no `advancedGeneration` config section exists. Matches the schema default. */
const DEFAULT_CALL_TIMEOUT_MS = 90_000;

/** Fallback stall threshold when no `advancedGeneration` config section exists. Matches the schema. */
const DEFAULT_STALL_CIRCUIT_THRESHOLD = 3;

/**
 * Provider-health error types: the provider was reached (or should have been) and could not serve the
 * request. Distinct from RateLimit (transient, per-vendor, correctly handled by failover backoff) and
 * from content/validation errors, which say nothing about whether the provider is healthy.
 */
const PROVIDER_HEALTH_ERROR_TYPES: ReadonlySet<string> = new Set([
    'NetworkError', 'ServiceUnavailable', 'InternalServerError'
]);

/**
 * The prompt runner advanced generation uses, with one behaviour added: every model call carries a
 * wall-clock ceiling.
 *
 * `AIPromptRunner` documents `DefaultPromptTimeoutMS` as the extension point for exactly this — "a
 * host application's runner subclass can override this to impose a global safety ceiling on every
 * prompt call" — and returns `undefined` from it so that opting in is a caller's decision. CodeGen
 * had never opted in, at any of the seven prompt sites below, so every advanced-generation call took
 * the runner's explicitly-unbounded branch.
 *
 * Overriding the hook rather than assigning `params.timeoutMS` at each site is deliberate: the
 * ceiling then also covers any prompt a future feature adds, and a caller that DOES pass an explicit
 * `timeoutMS` still wins, because the runner resolves `params.timeoutMS ?? prompt.TimeoutMS ??
 * DefaultPromptTimeoutMS` (as does a prompt that sets its own `TimeoutMS`).
 */
export class AdvancedGenerationPromptRunner extends AIPromptRunner {
    protected override get DefaultPromptTimeoutMS(): number | undefined {
        const configured = configInfo.advancedGeneration?.callTimeoutMS;
        // A missing section (a workspace with no advancedGeneration config at all) must still get a
        // bound — that is the case least likely to have been thought about. 0 is an explicit opt-out.
        const ms = typeof configured === 'number' ? configured : DEFAULT_CALL_TIMEOUT_MS;
        return ms > 0 ? ms : undefined;
    }
}

/**
 * Enhanced Advanced Generation system using MJ's AI Prompts architecture.
 * All prompts are now stored in the database as AI Prompt entities with proper model configuration.
 */
export class AdvancedGeneration {
    private _metadata: Metadata;
    private _promptRunner: AIPromptRunner;

    /** Consecutive AI credential/authentication failures this run; trips the circuit breaker. */
    private _consecutiveAuthFailures = 0;
    /** Consecutive provider-health failures (stall/timeout, 5xx, unreachable) this run. */
    private _consecutiveStallFailures = 0;
    /** Total USD reported by the prompt runner for this run's advanced-generation calls. */
    private _runCostUSD = 0;
    /** Once tripped, remaining advanced-generation LLM calls are skipped for the rest of this run. */
    private _aiCircuitOpen = false;
    /** Open the circuit after this many consecutive credential/authentication failures. */
    private static readonly AUTH_FAILURE_CIRCUIT_THRESHOLD = 3;

    constructor() {
        this._metadata = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        this._promptRunner = new AdvancedGenerationPromptRunner();
    }

    public get Enabled(): boolean {
        return configInfo.advancedGeneration?.enableAdvancedGeneration ?? false;
    }

    /** @deprecated Use {@link Enabled}. */
    public get enabled(): boolean {
        return this.Enabled;
    }

    /**
     * True once this run has tripped the circuit breaker. Three things open it, and callers treat all
     * three identically — stop issuing advanced-generation calls and generate deterministically:
     *
     *  - repeated AI credential/authentication failures (a keyless or mis-credentialed run);
     *  - repeated provider-health failures (the provider stalled past `callTimeoutMS`, was
     *    unreachable, or answered 5xx) — retrying it would only add load to something already failing;
     *  - a configured `maxRunCostUSD` ceiling being reached.
     *
     * A keyless or mis-credentialed environment therefore fails fast — one clear message, then the
     * rest skipped — instead of attempting (and swallowing) a doomed LLM call for every entity. State
     * is per-run: a fresh AdvancedGeneration instance is created each codegen run.
     */
    public get AICircuitOpen(): boolean {
        return this._aiCircuitOpen;
    }

    /** Classify a failure as an AI credential / authentication problem (vs a content or transient error). */
    private isCredentialError(err: unknown): boolean {
        const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
        return (
            msg.includes('credential') ||
            msg.includes('unauthorized') ||
            msg.includes('authentication') ||
            msg.includes('permission denied') ||
            msg.includes('access denied') ||
            msg.includes('invalid api key') ||
            msg.includes('api key not') ||
            msg.includes('invalid_grant') ||
            msg.includes('401') ||
            msg.includes('403')
        );
    }

    /**
     * True when a RETURNED result (not a throw) represents a credential/auth failure. `AIPromptRunner`
     * does NOT throw for these — provider drivers catch internally and return `{ success:false }` with
     * `chatResult.errorInfo.errorType = 'Authentication' | 'NoCredentials'` (and STOP failover) — so the
     * circuit breaker must inspect the RESULT, not only the `catch` block.
     */
    private isCredentialFailureResult(result: AIPromptRunResult<unknown>): boolean {
        if (result.success) {
            return false;
        }
        const errorType = result.chatResult?.errorInfo?.errorType;
        if (errorType === 'Authentication' || errorType === 'NoCredentials') {
            return true;
        }
        // Fallback for providers that don't populate errorInfo but carry a message
        // (e.g. "Invalid Vertex AI credentials").
        return this.isCredentialError(result.errorMessage);
    }

    /** Increment the consecutive-failure counter and open the AI circuit once the threshold is reached. */
    private recordAuthFailure(detail: unknown): void {
        this._consecutiveAuthFailures++;
        if (this._consecutiveAuthFailures >= AdvancedGeneration.AUTH_FAILURE_CIRCUIT_THRESHOLD && !this._aiCircuitOpen) {
            this._aiCircuitOpen = true;
            LogError(`AdvancedGeneration: opening AI circuit after ${this._consecutiveAuthFailures} consecutive credential/authentication failures (${detail}) — remaining entities will skip AI enrichment this run. Check the AI provider credentials (e.g. Vertex AI) or set advancedGeneration.enableAdvancedGeneration=false.`);
        }
    }

    /**
     * Configured consecutive-stall threshold. `0` (or a negative row) disables the check entirely;
     * a MISSING config section falls back to the schema default rather than to "disabled", matching
     * how `DefaultPromptTimeoutMS` treats the same absence — an unconfigured workspace should get the
     * safety behaviour, not lose it.
     */
    private get stallCircuitThreshold(): number {
        const configured = configInfo.advancedGeneration?.stallFailureCircuitThreshold;
        const threshold = typeof configured === 'number' ? configured : DEFAULT_STALL_CIRCUIT_THRESHOLD;
        return threshold > 0 ? threshold : 0;
    }

    /**
     * True when a failure says the PROVIDER is unhealthy — it stalled past the call ceiling, was
     * unreachable, or answered 5xx — as opposed to rejecting our content or our credentials.
     *
     * Classified structurally off `errorInfo.errorType` wherever the driver populated it, because
     * matching provider prose is how you end up retrying a context-length error because its message
     * happened to contain "500". The one string test is against our OWN timeout error, whose `name`
     * is stable and which reaches us as a message when it has crossed the failover boundary.
     */
    private isProviderHealthFailure(err: unknown, errorType?: string | null): boolean {
        if (errorType && PROVIDER_HEALTH_ERROR_TYPES.has(errorType)) {
            return true;
        }
        if (err instanceof AIPromptTimeoutError) {
            return true;
        }
        const name = (err as { name?: unknown })?.name;
        if (name === 'AIPromptTimeoutError') {
            return true;
        }
        const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
        return msg.includes('exceeded its configured TimeoutMS');
    }

    /**
     * Increment the consecutive provider-health counter and open the circuit at the threshold.
     *
     * Opening the SAME circuit the credential path opens is the point: the caller already knows to
     * stop asking when `AICircuitOpen` is set, and a run whose provider has gone away should degrade
     * exactly the way a keyless run does rather than invent a second, differently-handled state.
     */
    private recordProviderHealthFailure(detail: unknown): void {
        const threshold = this.stallCircuitThreshold;
        if (threshold === 0) {
            return;
        }
        this._consecutiveStallFailures++;
        if (this._consecutiveStallFailures >= threshold && !this._aiCircuitOpen) {
            this._aiCircuitOpen = true;
            LogError(`AdvancedGeneration: opening AI circuit after ${this._consecutiveStallFailures} consecutive provider-side failures (${detail}) — remaining entities will skip AI enrichment this run. The AI provider is stalling or unavailable; retrying it would only add load. Raise advancedGeneration.callTimeoutMS if the provider is merely slow, or set advancedGeneration.enableAdvancedGeneration=false to generate deterministically.`);
        }
    }

    /**
     * Add one call's reported cost to the run total and open the circuit if a configured ceiling is
     * now exceeded. Counted here because this is the one place every advanced-generation call is
     * already accounted for; anywhere else would be an estimate.
     */
    private recordRunCost(costUSD: number): void {
        if (!Number.isFinite(costUSD) || costUSD <= 0) {
            return;
        }
        this._runCostUSD += costUSD;
        const ceiling = configInfo.advancedGeneration?.maxRunCostUSD;
        if (typeof ceiling !== 'number' || ceiling <= 0 || this._aiCircuitOpen) {
            return;
        }
        if (this._runCostUSD >= ceiling) {
            this._aiCircuitOpen = true;
            LogError(`AdvancedGeneration: opening AI circuit — this run has spent $${this._runCostUSD.toFixed(4)}, at or above the configured advancedGeneration.maxRunCostUSD of $${ceiling}. Remaining entities will be generated deterministically. Raise or clear the ceiling to allow more spend.`);
        }
    }

    public Features(): AdvancedGenerationFeature[] | undefined {
        return configInfo.advancedGeneration?.features;
    }

    /** @deprecated Use {@link Features}. */
    public features(): AdvancedGenerationFeature[] | undefined {
        return this.Features();
    }

    public GetFeature(featureName: string): AdvancedGenerationFeature | undefined {
        return this.Features()?.find(f => f.name === featureName);
    }

    /** @deprecated Use {@link GetFeature}. */
    public getFeature(featureName: string): AdvancedGenerationFeature | undefined {
        return this.GetFeature(featureName);
    }

    /**
     * Reads a boolean option off a feature, falling back to `defaultValue` when
     * the feature or option is absent.
     *
     * Options are typed `unknown` in the config schema, so this normalizes the
     * shapes a hand-edited `mj.config.cjs` realistically produces — a real
     * boolean, or the strings "true"/"false" — rather than truthy-testing, under
     * which the string "false" would enable the option.
     */
    public FeatureOptionBool(featureName: string, optionName: string, defaultValue: boolean): boolean {
        const raw = this.GetFeature(featureName)?.options?.find(o => o.name === optionName)?.value;
        if (raw === undefined || raw === null) {
            return defaultValue;
        }
        if (typeof raw === 'boolean') {
            return raw;
        }
        if (typeof raw === 'string') {
            const normalized = raw.trim().toLowerCase();
            if (normalized === 'true') return true;
            if (normalized === 'false') return false;
        }
        return defaultValue;
    }

    public featureEnabled(featureName: string): boolean {  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        return this.Enabled && this.GetFeature(featureName)?.enabled === true;
    }

    /**
     * Load a prompt by name from metadata.
     * Prompts include their model configuration via the MJ: AI Prompt Models relationship.
     */
    protected async getPromptEntity(promptName: string, contextUser: UserInfo): Promise<MJAIPromptEntityExtended> {
        const prompt = AIEngine.Instance.Prompts.find(p => p.Name.trim().toLowerCase() === promptName?.trim().toLowerCase());

        if (!prompt) {
            throw new Error(`Prompt '${promptName}' not found in database. Ensure the prompt metadata has been synced.`);
        }

        return prompt;
    }

    /**
     * Execute a prompt using AIPromptRunner.
     * Model selection and failover is handled automatically by the prompt's configuration.
     */
    protected async executePrompt<T>(
        params: AIPromptParams
    ): Promise<AIPromptRunResult<T>> {
        // Defense-in-depth: once the credential circuit is open, skip the round-trip entirely.
        // Callers should also gate on AICircuitOpen so an open circuit produces no call and no log.
        if (this._aiCircuitOpen) {
            throw new Error('AdvancedGeneration: AI circuit is open — skipping this LLM call after repeated credential or provider failures this run.');
        }
        const startMs = Date.now();
        const promptName = params.prompt?.Name ?? 'unknown';
        try {
            const result = await this._promptRunner.ExecutePrompt<T>(params);
            // Credential/auth failures come back as a RETURNED result (success:false), NOT a throw —
            // provider drivers catch internally and stop failover for NoCredentials/Authentication. Detect
            // them on the result and trip the breaker; only a genuinely successful call clears the counter.
            if (result.success) {
                this._consecutiveAuthFailures = 0;
                this._consecutiveStallFailures = 0;
            } else if (this.isCredentialFailureResult(result)) {
                this.recordAuthFailure(result.errorMessage ?? result.chatResult?.errorInfo?.errorType ?? 'credential failure');
            } else if (this.isProviderHealthFailure(result.errorMessage, result.chatResult?.errorInfo?.errorType)) {
                // The failover walk one layer down has already tried every candidate it was allowed
                // and every one was a provider-health failure. Asking again for the next entity would
                // aim more load at a provider that is already failing, so count it and stop at the
                // threshold instead.
                this.recordProviderHealthFailure(result.errorMessage ?? result.chatResult?.errorInfo?.errorType ?? 'provider failure');
            }
            // Resilience: some models return the JSON payload as a raw string rather
            // than a parsed object (and Warn-mode validation lets it through with
            // success=true). If we got a string, try to recover a structured object
            // before any feature consumes it. SafeJSONParse returns null on genuine
            // non-JSON (e.g. a "Here is the JSON requested:" preamble with no body),
            // in which case we leave result.result as-is and the per-feature
            // typeof-object guards degrade gracefully (skip the entity, no crash).
            if (typeof result.result === 'string') {
                const parsed = SafeJSONParse<T>(result.result);
                if (parsed && typeof parsed === 'object') {
                    result.result = parsed;
                }
            }
            // Record telemetry for this LLM call. Entity attribution falls back to the
            // entityPhase in processEntityAdvancedGeneration via CodeGenReporter's
            // _currentEntity. No-op if no run is active.
            CodeGenReporter.Instance.recordLLMCall({
                promptName,
                // Model name lives on the promptRun entity once the call succeeds;
                // falls back to null for runs where the entity didn't get populated.
                model: (result.promptRun as unknown as { Model?: string })?.Model ?? null,
                tokensIn: result.promptTokens ?? 0,
                tokensOut: result.completionTokens ?? 0,
                costUSD: result.cost ?? 0,
                latencyMs: result.executionTimeMS ?? (Date.now() - startMs),
            });
            // Accounted AFTER telemetry so the call that crosses the ceiling is still reported. The
            // ceiling closes the circuit for the NEXT call rather than retroactively voiding this one.
            this.recordRunCost(result.cost ?? 0);
            return result;
        } catch (error) {
            // A THROWN (rather than returned) credential/auth failure — trip the breaker here too,
            // as a safety net for providers/paths that do throw.
            if (this.isCredentialError(error)) {
                this.recordAuthFailure(error);
            } else if (this.isProviderHealthFailure(error)) {
                // Reached when the timeout fires and nothing below converted it to a result: the
                // runner aborts the model call with AIPromptTimeoutError, so this is the shape a
                // genuine stall now takes instead of a promise that never settles.
                this.recordProviderHealthFailure(error);
            }
            LogError(`AdvancedGeneration:Prompt execution failed: ${error}`);
            throw error;
        }
    }

    /**
     * The decision runner Smart Field Identification uses in `Shadow` and `Decision` modes. Tests
     * replace it; the default is a new `AIDecisionRunner` per call.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected SmartFieldDecisionRunner: ShadowDecisionRunner | undefined = undefined;

    /**
     * Smart Field Identification - determine name field and default in view. Answered by the prompt,
     * a decision model, or both, as `advancedGeneration.smartFieldDecisionMode` says (default
     * `Prompt`; see `smart-field-decision.ts`).
     */
    public async identifyFields(  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        entity: any,
        contextUser: UserInfo
    ): Promise<SmartFieldIdentificationResult | null> {
        if (!this.featureEnabled('SmartFieldIdentification')) {
            return null;
        }
        const mode = configInfo.advancedGeneration?.smartFieldDecisionMode ?? 'Prompt';
        if (mode === 'Prompt') {
            return this.identifyFieldsWithPrompt(entity, contextUser);
        }
        const decisionEntity: SmartFieldDecisionEntity = { Name: entity.Name, Description: entity.Description, Fields: entity.Fields ?? [] };
        const answeredBy = (run: AIDecisionRunResult) => ({ ModelName: run.modelInfo?.modelName, ResolvedModel: run.DecisionResult?.ResolvedModel });
        const outcome = await RunDecisionUse<SmartFieldIdentificationResult | null>({
            Use: SMART_FIELD_DECISION_USE,
            Mode: mode,
            BuildDecision: () => this.buildSmartFieldDecision(decisionEntity, contextUser),
            FromDecision: (run) => {
                const result = SmartFieldResultFromVerdict(decisionEntity, ReadSmartFieldVerdict(decisionEntity, run.Answers, answeredBy(run)));
                return result ? NormalizeSmartFieldResultShape(result) : null;
            },
            RunExisting: () => this.identifyFieldsWithPrompt(entity, contextUser),
            Compare: (answers, existing, run) =>
                CompareSmartFieldDecision(ReadSmartFieldVerdict(decisionEntity, answers, answeredBy(run)), existing),
            Runner: this.SmartFieldDecisionRunner,
        });
        return outcome.Value;
    }

    /** The Smart Field Identification decision, or null when the AI circuit is open or there is no active `Default Decision` prompt. */
    private buildSmartFieldDecision(entity: SmartFieldDecisionEntity, contextUser: UserInfo): AIDecisionParams | null {
        if (this._aiCircuitOpen) {
            return null;
        }
        const prompt = AIEngine.Instance.Prompts.find(p => p.Name === 'Default Decision' && p.Status === 'Active');
        if (!prompt) {
            return null;
        }
        const params = new AIDecisionParams();
        params.prompt = prompt;
        params.contextUser = contextUser;
        params.State = BuildSmartFieldState(entity);
        params.Questions = BuildSmartFieldQuestions(entity);
        return params;
    }

    /** Smart Field Identification by the `CodeGen: Smart Field Identification` prompt: the path that ran before decisions. */
    private async identifyFieldsWithPrompt(
        entity: any,
        contextUser: UserInfo
    ): Promise<SmartFieldIdentificationResult | null> {
        try {
            const prompt = await this.getPromptEntity('CodeGen: Smart Field Identification', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                entityName: entity.Name,
                entityDescription: entity.Description,
                fields: entity.Fields.map((f: any) => ({
                    Name: f.Name,
                    Type: f.Type,
                    MaxLength: f.MaxLength ?? null,
                    IsNullable: f.AllowsNull,
                    IsPrimaryKey: f.IsPrimaryKey,
                    IsUnique: f.IsUnique,
                    IsForeignKey: f.EntityIDFieldName != null || (f.RelatedEntityID && f.RelatedEntityID.length > 0),
                    RelatedEntity: f.RelatedEntity || null,
                    Description: f.Description,
                    ExtendedType: f.ExtendedType || null,
                    ValueListType: f.ValueListType || null,
                    DefaultValue: f.DefaultValue || null,
                    Sequence: f.Sequence ?? null,
                })),
                relationships: entity.RelatedEntities?.map((r: any) => ({
                    Name: r.Name,
                    RelatedEntity: r.RelatedEntity
                })) || [],
                allowFullTextSearch: configInfo.advancedGeneration?.allowFullTextSearchAutoUpdate ?? false
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<SmartFieldIdentificationResult>(params);

            // Guard against a non-object result. With Warn-mode validation, a model
            // that returns a non-JSON preamble (e.g. "Here is the JSON requested:")
            // comes back as a raw string with success=true — we must not treat that
            // as a usable result (and must not try to set properties on a primitive).
            if (result.success && result.result && typeof result.result === 'object') {
                // Normalize: LLMs frequently omit array keys when they would be
                // empty. Default every collection so downstream apply* consumers
                // can iterate without undefined-guard crashes.
                const r = result.result;
                r.nameFields ??= [];
                r.defaultInView ??= [];
                r.searchableFields ??= [];
                r.searchPredicates ??= [];
                r.fullTextSearchFields ??= [];
                // Defensive shape cleanup for the search flags: dedupe searchableFields
                // and reconcile contradictory states the LLM occasionally returns
                // (allowUserSearch=false with searchableFields populated, empty fields
                // with allowUserSearch=true). The full code-level guardrail pipeline runs
                // in ManageMetadataBase.normalizeSearchFlagsInPlace; this is just the
                // first-pass cleanup so any caller of identifyFields() gets a coherent result.
                return NormalizeSmartFieldResultShape(r);
            } else {
                LogError(`AdvancedGeneration:Smart field identification failed or returned a non-object result: ${result.errorMessage ?? `got ${typeof result.result}`}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in identifyFields: ${error}`);
            return null; // Graceful fallback
        }
    }

    /**
     * Transitive Join Intelligence - detect junction tables and recommend additional fields
     */
    public async AnalyzeTransitiveJoin(
        sourceEntity: any,
        targetEntity: any,
        contextUser: UserInfo
    ): Promise<TransitiveJoinResult | null> {
        if (!this.featureEnabled('TransitiveJoinIntelligence')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Transitive Join Intelligence', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                sourceEntityName: sourceEntity.Name,
                targetEntityName: targetEntity.Name,
                targetEntityDescription: targetEntity.Description,
                targetFields: targetEntity.Fields.map((f: any) => ({
                    Name: f.Name,
                    Type: f.Type,
                    IsPrimaryKey: f.IsPrimaryKey,
                    IsForeignKey: f.EntityIDFieldName != null,
                    Description: f.Description
                })),
                targetRelationships: targetEntity.RelatedEntities?.map((r: any) => ({
                    FieldName: r.FieldName,
                    RelatedEntity: r.RelatedEntity,
                    RelatedEntityNameField: r.RelatedEntityNameField
                })) || []
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<TransitiveJoinResult>(params);

            if (result.success && result.result) {
                LogStatus(`Transitive join analysis for ${sourceEntity.Name} → ${targetEntity.Name}: Junction=${result.result.isJunctionTable}`);
                return result.result;
            } else {
                LogError(`AdvancedGeneration:Transitive join analysis failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in analyzeTransitiveJoin: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link AnalyzeTransitiveJoin}. */
    public async analyzeTransitiveJoin(
        sourceEntity: any,
        targetEntity: any,
        contextUser: UserInfo
    ): Promise<TransitiveJoinResult | null> {
        return this.AnalyzeTransitiveJoin(sourceEntity, targetEntity, contextUser);
    }

    /**
     * Extract existing category information from an entity
     * This looks at ALL fields that have categories assigned, not just locked ones,
     * so the LLM can see and reuse existing categories when categorizing new fields
     */
    private getExistingFieldCategoryInfo(entity: any): {
        categories: string[];
        fieldsByCategory: Record<string, string[]>;
        categoryInfo: Record<string, FieldCategoryInfo> | null;
    } {
        // Get ALL fields that have categories assigned (not just locked ones)
        // This ensures the LLM sees existing categories and reuses them
        const categorizedFields = entity.Fields.filter(
            (f: any) => f.Category != null && f.Category.trim() !== ''
        );

        // Extract unique category names
        const categorySet = new Set<string>();
        for (const field of categorizedFields) {
            if (field.Category) {
                categorySet.add(field.Category);
            }
        }
        const categories = Array.from(categorySet);

        // Group fields by category
        const fieldsByCategory: Record<string, string[]> = {};
        for (const field of categorizedFields) {
            if (!fieldsByCategory[field.Category]) {
                fieldsByCategory[field.Category] = [];
            }
            fieldsByCategory[field.Category].push(field.Name);
        }

        // Use the typed FieldCategories property (auto-populated from EntitySettings with legacy fallback)
        const categoryInfo: Record<string, FieldCategoryInfo> | null = entity.FieldCategories ?? null;

        return { categories, fieldsByCategory, categoryInfo };
    }

    /**
     * Calculate FK statistics for an entity to help LLM determine entity importance
     */
    private calculateFkStatistics(fields: Array<{ IsForeignKey?: boolean; IsPrimaryKey?: boolean; Name?: string }>): {
        totalFields: number;
        fkCount: number;
        nonFkCount: number;
        fkRatio: number;
    } {
        // Exclude system fields (__mj_*) and primary key from the ratio calculation
        const businessFields = fields.filter(
            (f) => !f.IsPrimaryKey && !f.Name?.startsWith('__mj')
        );

        const fkCount = businessFields.filter((f) => f.IsForeignKey).length;
        const nonFkCount = businessFields.length - fkCount;
        const fkRatio = businessFields.length > 0
            ? Math.round((fkCount / businessFields.length) * 100)
            : 0;

        return {
            totalFields: fields.length,
            fkCount,
            nonFkCount,
            fkRatio
        };
    }

    /**
     * Form Layout Generation - create semantic field categories with icons
     * Also analyzes entity importance for default visibility in applications (for NEW entities only)
     * @param entity The entity to generate form layout for
     * @param contextUser The user context
     * @param isNewEntity If true, this is a newly created entity; if false, entityImportance will be ignored
     */
    public async generateFormLayout(  // case-violation-ok-legacy-back-compat: a subclass overrides this; a stub preserves CALLING the old name but not OVERRIDING it
        entity: any,
        contextUser: UserInfo,
        isNewEntity: boolean = false
    ): Promise<FormLayoutResult | null> {
        if (!this.featureEnabled('FormLayoutGeneration')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Form Layout Generation', contextUser);

            // Extract existing category information
            const existingInfo = this.getExistingFieldCategoryInfo(entity);
            const hasExistingCategories = existingInfo.categories.length > 0;

            // IS-A parent chain context (provided by manage-metadata for child entities)
            const parentChain: Array<{ entityID: string; entityName: string }> = entity.ParentChain || [];
            const isChildEntity = entity.IsChildEntity === true && parentChain.length > 0;

            // Map fields with FK flag for statistics calculation
            const mappedFields = entity.Fields.map((f: Record<string, unknown>) => {
                const hasCategory = f.Category != null && String(f.Category).trim().length > 0;
                const isNewField = f.IsNew === true;
                const categoryLocked = !isNewEntity && !isNewField && hasCategory; // §3.2 row 1, mirrored for the prompt
                const reviewOnly = categoryLocked && (f.DescriptionReopened === true || f.TypeReopened === true); // §3.4
                return {
                    Name: f.Name,
                    Type: f.Type,
                    IsNullable: f.AllowsNull,
                    IsPrimaryKey: f.IsPrimaryKey,
                    IsForeignKey: f.EntityIDFieldName != null,
                    RelatedEntity: f.RelatedEntity,
                    Description: f.Description,
                    // Include existing category information for ALL fields
                    ExistingCategory: hasCategory ? (f.Category as string) : null,
                    // HasExistingCategory=true means locked (don't update), false means can update
                    HasExistingCategory: categoryLocked || !f.AutoUpdateCategory,
                    IsNewField: isNewEntity || isNewField,
                    ReviewDisplayName: reviewOnly && f.DescriptionReopened === true,
                    ReviewExtendedType: reviewOnly && f.TypeReopened === true,
                    // IS-A inheritance: which parent entity this field was inherited from (null if own field)
                    InheritedFromEntityName: f.InheritedFromEntityName || null,
                    InheritedFromEntityID: f.InheritedFromEntityID || null
                };
            });

            // Calculate FK statistics for entity importance analysis
            const fkStats = this.calculateFkStatistics(mappedFields);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                entityName: entity.Name,
                entityDescription: entity.Description,
                schemaName: entity.SchemaName,
                // FK statistics for entity importance determination
                totalFields: fkStats.totalFields,
                fkCount: fkStats.fkCount,
                nonFkCount: fkStats.nonFkCount,
                fkRatio: fkStats.fkRatio,
                // Field data
                fields: mappedFields,
                // Pass existing category metadata
                existingCategories: existingInfo.categories,
                fieldsByCategory: existingInfo.fieldsByCategory,
                hasExistingCategories: hasExistingCategories,
                // Pass both existingCategoryInfo and existingFieldCategoryInfo (FM2)
                existingCategoryInfo: existingInfo.categoryInfo || {},
                existingFieldCategoryInfo: existingInfo.categoryInfo || {},
                // Flag to tell LLM whether to bother with entityImportance
                isExistingEntity: !isNewEntity,
                // IS-A entity inheritance context
                isChildEntity,
                parentChain
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<FormLayoutResult>(params);

            if (result.success && result.result && typeof result.result === 'object') {
                // Normalize: a model that returns no/invalid JSON can leave this
                // undefined; downstream applyFieldCategories iterates it, so default
                // it to an empty array to avoid a "not iterable" crash.
                result.result.fieldCategories ??= [];

                // Merge category info - preserve ALL existing categories, only add new ones
                if (existingInfo.categoryInfo) {
                    const newFieldCategoryInfo = result.result.categoryInfo || {};
                    const mergedCategoryInfo: Record<string, FieldCategoryInfo> = {
                        ...existingInfo.categoryInfo
                    };
                    for (const [category, info] of Object.entries(newFieldCategoryInfo)) {
                        if (!mergedCategoryInfo[category]) {
                            mergedCategoryInfo[category] = info;
                        }
                    }
                    result.result.categoryInfo = mergedCategoryInfo;
                }

                // Handle legacy categoryIcons format for backwards compatibility
                if (result.result.categoryIcons && !result.result.categoryInfo) {
                    // Convert legacy format to new format
                    result.result.categoryInfo = {};
                    for (const [category, icon] of Object.entries(result.result.categoryIcons)) {
                        result.result.categoryInfo[category] = { icon, description: '' };
                    }
                }

                // Stamp inheritedFromEntityID on categories that have inheritedFromEntityName
                // The LLM provides the entity name; we resolve the ID from the parent chain
                if (isChildEntity && result.result.categoryInfo) {
                    for (const info of Object.values(result.result.categoryInfo)) {
                        if (info.inheritedFromEntityName && !info.inheritedFromEntityID) {
                            const matchingParent = parentChain.find(
                                p => p.entityName === info.inheritedFromEntityName
                            );
                            if (matchingParent) {
                                info.inheritedFromEntityID = matchingParent.entityID;
                            }
                        }
                    }
                }

                return result.result;
            } else {
                LogError(`AdvancedGeneration:Form layout generation failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in generateFormLayout: ${error}`);
            return null;
        }
    }

    /**
     * Generate entity name from table name
     */
    public async GenerateEntityName(
        tableName: string,
        contextUser: UserInfo
    ): Promise<EntityNameResult | null> {
        if (!this.featureEnabled('EntityNames')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Entity Name Generation', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = { tableName };
            params.contextUser = contextUser;

            const result = await this.executePrompt<EntityNameResult>(params);

            if (result.success && result.result) {
                if (!IsPlausibleEntityName(result.result.entityName)) {
                    LogError(`AdvancedGeneration:Entity name generation for ${tableName} returned ${JSON.stringify(result.result.entityName)}, which is not a name; the table-derived name will be used instead`);
                    return null;
                }
                LogStatus(`Entity name generated for ${tableName}: ${result.result.entityName}`);
                return result.result;
            } else {
                LogError(`AdvancedGeneration:Entity name generation failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in generateEntityName: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link GenerateEntityName}. */
    public async generateEntityName(
        tableName: string,
        contextUser: UserInfo
    ): Promise<EntityNameResult | null> {
        return this.GenerateEntityName(tableName, contextUser);
    }

    /**
     * Generate an improved human-readable DISPLAY NAME for an entity.
     *
     * Only meaningful for entities whose names remain opaque after the
     * deterministic `createDisplayName()` conversion — see
     * `AssessDisplayNameOpacity()`. The caller is expected to have applied that
     * filter; this method does not re-derive it, so an explicit request for a
     * clean name is honoured rather than silently skipped.
     *
     * @param entity - The entity's name, table name, description and field names.
     *                 Field names matter: they are usually the strongest evidence
     *                 for what an abbreviated table name means.
     * @param contextUser - User context for the prompt run.
     */
    public async GenerateEntityDisplayName(
        entity: {
            Name: string;
            SchemaName?: string;
            BaseTable?: string;
            Description?: string | null;
            Fields?: Array<{ Name: string; Type?: string }>;
        },
        contextUser: UserInfo
    ): Promise<EntityDisplayNameResult | null> {
        if (!this.featureEnabled('EntityDisplayNames')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Entity Display Name Generation', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                entityName: entity.Name,
                schemaName: entity.SchemaName ?? '',
                tableName: entity.BaseTable ?? '',
                description: entity.Description ?? '',
                fields: (entity.Fields ?? []).map(f => ({ name: f.Name, type: f.Type ?? '' }))
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<EntityDisplayNameResult>(params);

            if (result.success && result.result?.DisplayName) {
                LogStatus(`Entity display name generated for ${entity.Name}: ${result.result.DisplayName}`);
                return result.result;
            } else {
                LogError(`AdvancedGeneration:Entity display name generation failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in GenerateEntityDisplayName: ${error}`);
            return null;
        }
    }

    /**
     * Generate entity description
     */
    public async GenerateEntityDescription(
        entityName: string,
        tableName: string,
        fields: Array<{Name: string, Type: string}>,
        contextUser: UserInfo
    ): Promise<EntityDescriptionResult | null> {
        if (!this.featureEnabled('EntityDescriptions')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Entity Description Generation', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = { entityName, tableName, fields };
            params.contextUser = contextUser;

            const result = await this.executePrompt<EntityDescriptionResult>(params);

            if (result.success && result.result) {
                LogStatus(`Entity description generated for ${entityName}`);
                return result.result;
            } else {
                LogError(`AdvancedGeneration:Entity description generation failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in generateEntityDescription: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link GenerateEntityDescription}. */
    public async generateEntityDescription(
        entityName: string,
        tableName: string,
        fields: Array<{Name: string, Type: string}>,
        contextUser: UserInfo
    ): Promise<EntityDescriptionResult | null> {
        return this.GenerateEntityDescription(entityName, tableName, fields, contextUser);
    }

    /**
     * Parse CHECK constraint and generate TypeScript validation method
     */
    public async ParseCheckConstraint(
        constraintText: string,
        entityFieldList: string,
        existingMethodName: string | null,
        contextUser: UserInfo
    ): Promise<CheckConstraintParserResult | null> {
        if (!this.featureEnabled('ParseCheckConstraints')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Check Constraint Parser', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                constraintText,
                entityFieldList,
                existingMethodName: existingMethodName || 'None - this is a new constraint'
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<CheckConstraintParserResult>(params);

            if (result.success && result.result) {
                const modelId = result.modelInfo?.modelId || result.modelSelectionInfo?.modelSelected?.ID;
                if (!modelId) {
                    // shuoldn't ever happen.
                    LogError('AdvancedGeneration: Model ID not found');
                    return null;
                }
                else {
                    return {
                        ...result.result,
                        ModelID: modelId
                    };
                }
            } else {
                LogError(`AdvancedGeneration:CHECK constraint parsing failed: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in parseCheckConstraint: ${error}`);
            return null;
        }
    }

    /**
     * Translates a SQL `@CHECK` written on a JSONType interface or member into a TypeScript rule
     * body, using the `CodeGen: JSON Check Parser` prompt. Gated by the same `ParseCheckConstraints`
     * feature flag as table CHECK constraints.
     *
     * @param checkText - the SQL boolean expression as written in the tag
     * @param scope - where the rule applies (drives what `value` is)
     * @param propertyList - the properties of the object `value` refers to, with types and nullability
     * @param definition - the JSONTypeDefinition source, so the model sees every referenced type
     * @param rowFieldList - columns of the owning entity available as `row.<Column>`, one per line
     * @param existingMethodName - a name already used for this rule, when regenerating
     * @returns the translation, or null when the feature is off or the call failed
     */
    public async ParseJSONCheck(
        checkText: string,
        scope: JSONCheckScopeInfo,
        propertyList: string,
        definition: string,
        rowFieldList: string,
        existingMethodName: string | null,
        contextUser: UserInfo
    ): Promise<JSONCheckParserResult | null> {
        if (!this.featureEnabled('ParseCheckConstraints')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: JSON Check Parser', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                checkText,
                typeName: scope.TypeName,
                property: scope.Property ?? '',
                perElement: scope.PerElement,
                valueType: scope.ValueType,
                propertyList,
                definition,
                rowFieldList,
                existingMethodName: existingMethodName || 'None - this is a new rule'
            };
            params.contextUser = contextUser;

            const result = await this.executePrompt<JSONCheckParserResult>(params);

            if (result.success && result.result) {
                const modelId = result.modelInfo?.modelId || result.modelSelectionInfo?.modelSelected?.ID;
                if (!modelId) {
                    LogError('AdvancedGeneration: Model ID not found');
                    return null;
                }
                return { ...result.result, ModelID: modelId };
            }
            LogError(`AdvancedGeneration:JSON @CHECK parsing failed: ${result.errorMessage}`);
            return null;
        } catch (error) {
            LogError(`AdvancedGeneration:Error in ParseJSONCheck: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link ParseCheckConstraint}. */
    public async parseCheckConstraint(
        constraintText: string,
        entityFieldList: string,
        existingMethodName: string | null,
        contextUser: UserInfo
    ): Promise<CheckConstraintParserResult | null> {
        return this.ParseCheckConstraint(constraintText, entityFieldList, existingMethodName, contextUser);
    }

    /**
     * Decorates virtual entity fields using LLM analysis of the view definition.
     * Identifies primary keys, foreign keys, generates field descriptions,
     * assigns categories, and suggests entity icons for constraint-less views.
     *
     * @param entityName The virtual entity name
     * @param schemaName The schema containing the view
     * @param viewName The SQL view name
     * @param viewDefinition The SQL view definition text
     * @param entityDescription Optional entity description
     * @param fields Array of field info objects with Name, Type, Length, AllowsNull, IsPrimaryKey, RelatedEntityName
     * @param availableEntities Array of available entities for FK resolution
     * @param sourceEntities Enriched context from source entities referenced in the view SQL
     * @param contextUser The context user for AI operations
     * @returns Decoration result or null if feature disabled or LLM call fails
     */
    public async DecorateVirtualEntityFields(
        entityName: string,
        schemaName: string,
        viewName: string,
        viewDefinition: string,
        entityDescription: string,
        fields: Array<{
            Name: string;
            Type: string;
            Length: number;
            AllowsNull: boolean;
            IsPrimaryKey: boolean;
            RelatedEntityName: string | null;
        }>,
        availableEntities: Array<{
            Name: string;
            SchemaName: string;
            BaseTable: string;
            PrimaryKeyField: string;
        }>,
        sourceEntities: Array<{
            Name: string;
            Description: string;
            Fields: Array<{
                Name: string;
                Type: string;
                Description: string;
                Category: string | null;
                IsPrimaryKey: boolean;
                IsForeignKey: boolean;
            }>;
        }>,
        contextUser: UserInfo
    ): Promise<VirtualEntityDecorationResult | null> {
        if (!this.featureEnabled('VirtualEntityFieldDecoration')) {
            return null;
        }

        try {
            const prompt = await this.getPromptEntity('CodeGen: Virtual Entity Field Decoration', contextUser);

            const params = new AIPromptParams();
            params.prompt = prompt;
            params.data = {
                entityName,
                schemaName,
                viewName,
                viewDefinition,
                entityDescription: entityDescription || 'No description available',
                fields,
                availableEntities: availableEntities.slice(0, 200), // Limit to prevent token overflow
                sourceEntities
            };
            params.contextUser = contextUser;

            const result: AIPromptRunResult<VirtualEntityDecorationResult> =
                await this._promptRunner.ExecutePrompt<VirtualEntityDecorationResult>(params);

            if (result.success && result.result) {
                LogStatus(`      ${entityName}: ${result.result.primaryKeys?.length || 0} PKs, ${result.result.foreignKeys?.length || 0} FKs identified`);
                return result.result;
            } else {
                LogError(`AdvancedGeneration:Virtual entity field decoration failed for ${entityName}: ${result.errorMessage}`);
                return null;
            }
        } catch (error) {
            LogError(`AdvancedGeneration:Error in decorateVirtualEntityFields for ${entityName}: ${error}`);
            return null;
        }
    }

    /** @deprecated Use {@link DecorateVirtualEntityFields}. */
    public async decorateVirtualEntityFields(
        entityName: string,
        schemaName: string,
        viewName: string,
        viewDefinition: string,
        entityDescription: string,
        fields: Array<{
            Name: string;
            Type: string;
            Length: number;
            AllowsNull: boolean;
            IsPrimaryKey: boolean;
            RelatedEntityName: string | null;
        }>,
        availableEntities: Array<{
            Name: string;
            SchemaName: string;
            BaseTable: string;
            PrimaryKeyField: string;
        }>,
        sourceEntities: Array<{
            Name: string;
            Description: string;
            Fields: Array<{
                Name: string;
                Type: string;
                Description: string;
                Category: string | null;
                IsPrimaryKey: boolean;
                IsForeignKey: boolean;
            }>;
        }>,
        contextUser: UserInfo
    ): Promise<VirtualEntityDecorationResult | null> {
        return this.DecorateVirtualEntityFields(entityName, schemaName, viewName, viewDefinition, entityDescription, fields, availableEntities, sourceEntities, contextUser);
    }
}
