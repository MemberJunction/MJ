/**
 * Pure cost-tier selection, pricing math, and comparison caveats for `MJ: AI Model Costs` (#5947).
 *
 * ## Why this is not yet wired into `MJ: AI Model Costs`
 * As of this release, `MJ: AI Model Costs` stores a single `InputPricePerUnit` /
 * `OutputPricePerUnit` (plus optional cache-read/write) rate per `(ModelID, VendorID, ProcessingType)`
 * row. Expressing long-context thresholds, billing mode (`whole-request` vs `marginal`), regional
 * surcharges, and per-model tokens-per-character normalization in the database requires:
 *
 * 1. Schema migrations (SQL Server + PostgreSQL via `pg-migrate-v2`) adding tier columns to
 *    `AIModelCost` (and region / processing-type persistence on `AIPromptRun`) and an optional
 *    tokenizer factor on `AIModel`, plus `mj codegen`.
 * 2. Product decisions on overlap validation for concurrent active tier rows, whether cache
 *    read/write tokens count toward the tier threshold, how providers report `Region` and
 *    `ProcessingType` at runtime, and `spCreateAIModelCost` backwards compatibility.
 *
 * Until those schema and product decisions land, this module provides:
 * - {@link MODEL_COST_COMPARISON_CAVEATS} and {@link MODEL_COST_COMPARISON_CAVEAT_SUMMARY} for
 *   surfacing the known limitation wherever costs are compared across models.
 * - Strongly typed, dependency-free tier evaluation helpers ({@link SelectModelCostTier},
 *   {@link CalculateTieredTokenCost}) ready to be wired into `AIEngineBase` once the schema exists.
 */

/**
 * Billing semantics when a request's input token count crosses a tier threshold.
 * - `'whole-request'`: the entire request is billed at the matched tier's rates (e.g. Anthropic,
 *   OpenAI GPT-6 Sol, xAI Grok 4.x).
 * - `'marginal'`: progressive bracket billing where each slice of input tokens is billed at the
 *   rate of the bracket it falls into.
 */
export type CostTierBillingMode = 'whole-request' | 'marginal';

/** Processing mode matching `MJ: AI Model Costs`.`ProcessingType` semantics. */
export type CostTierProcessingType = 'Realtime' | 'Batch';

/** Stable identifier for each documented cost-comparison limitation tracked under #5947. */
export type ModelCostTierCaveatId =
    | 'long-context-tier'
    | 'batch-and-regional-tier'
    | 'tokenizer-generation';

/** Structured description of a known gap in single-row `MJ: AI Model Costs` reporting. */
export interface ModelCostTierCaveat {
    /** Stable key for programmatic checks or UI telemetry. */
    Id: ModelCostTierCaveatId;
    /** Short label suitable for a tooltip or heading. */
    Title: string;
    /** Concise explanation of what is affected and why. */
    Detail: string;
}

/**
 * Known limitations affecting recorded costs and cross-model cost comparisons until tiered
 * `MJ: AI Model Costs` schema support lands (#5947).
 */
export const MODEL_COST_COMPARISON_CAVEATS: ReadonlyArray<ModelCostTierCaveat> = Object.freeze([
    {
        Id: 'long-context-tier',
        Title: 'Single base rate per route',
        Detail:
            'MJ: AI Model Costs stores one price pair per route. Requests above provider long-context ' +
            'thresholds (e.g. Claude Haiku 5.5 >100K, Gemini 3.1 Pro >200K, GPT-6 Sol >272K, ' +
            'Grok 4.x >=200K) are recorded at the base tier rate.',
    },
    {
        Id: 'batch-and-regional-tier',
        Title: 'Batch and regional pricing not applied automatically',
        Detail:
            'Prompt run cost resolution defaults to Realtime pricing, and MJ: AI Model Costs has no ' +
            'region column to represent regional endpoint surcharges (e.g. EU in-region 1.1x).',
    },
    {
        Id: 'tokenizer-generation',
        Title: 'Unnormalized tokenizer density',
        Detail:
            'Token counts and $/1K token comparisons are not normalized per character across ' +
            'tokenizer generations (e.g. Claude 4.7+ produces ~30% more tokens for the same text ' +
            'than Claude 4.6 and earlier).',
    },
]);

/** Concise user-facing caveat notice shown in cost-comparison UI surfaces (#5947). */
export const MODEL_COST_COMPARISON_CAVEAT_SUMMARY =
    'Costs reflect base-tier rates from MJ: AI Model Costs; long-context thresholds, batch ' +
    'discounts, and regional surcharges are not yet modeled as separate cost tiers. Token counts ' +
    'and $/1K token rates are not normalized across tokenizer generations (e.g., Claude 4.7+ uses ' +
    '~30% more tokens for the same text than Claude 4.6 and earlier).';

/**
 * A single pricing tier rule for a token-billed model/vendor route.
 * Mirror contract for the future tiered `MJ: AI Model Costs` schema.
 */
export interface ModelCostTier {
    /** Inclusive lower bound on total input tokens for this tier (`0` when omitted/null). */
    MinInputTokens?: number | null;
    /** Inclusive upper bound on total input tokens for this tier (unbounded when omitted/null). */
    MaxInputTokens?: number | null;
    /** Billing mode applied when this tier is matched. Defaults to `'whole-request'`. */
    BillingMode?: CostTierBillingMode | null;
    /** Processing mode this tier applies to. */
    ProcessingType: CostTierProcessingType;
    /** Optional region code (e.g. `'eu'`, `'us'`). Null/undefined denotes the global fallback tier. */
    Region?: string | null;
    /** Price per `UnitDivisor` uncached input tokens. */
    InputPricePerUnit: number;
    /** Price per `UnitDivisor` output tokens. */
    OutputPricePerUnit: number;
    /** Optional price per `UnitDivisor` cache-read input tokens; falls back to `InputPricePerUnit`. */
    CacheReadPricePerUnit?: number | null;
    /** Optional price per `UnitDivisor` cache-write input tokens; falls back to `InputPricePerUnit`. */
    CacheWritePricePerUnit?: number | null;
    /** ISO 4217 uppercase currency code (e.g. `'USD'`). */
    Currency: string;
    /** Tokens per billing unit (e.g. `1_000_000` for per-1M-tokens rates). */
    UnitDivisor: number;
}

/** Token usage and routing context used to select and evaluate a pricing tier. */
export interface ModelCostTierUsage {
    /** Uncached / net-new input tokens. */
    UncachedInputTokens: number;
    /** Input tokens served from prompt cache. Defaults to `0`. */
    CacheReadTokens?: number;
    /** Input tokens written to prompt cache. Defaults to `0`. */
    CacheWriteTokens?: number;
    /** Generated output tokens. */
    OutputTokens: number;
    /** Processing mode for the execution. Defaults to `'Realtime'`. */
    ProcessingType?: CostTierProcessingType;
    /** Optional serving region code for region-specific pricing lookup. */
    Region?: string | null;
}

/** Result of evaluating a request against a set of pricing tiers. */
export interface ModelCostTierCalculation {
    /** Total computed cost in {@link Currency}. */
    Cost: number;
    /** Currency code from the selected tier. */
    Currency: string;
    /** Effective billing mode applied (`'whole-request'` or `'marginal'`). */
    BillingMode: CostTierBillingMode;
    /** The highest (or single) matched tier applied to the request. */
    SelectedTier: ModelCostTier;
    /** Total input tokens evaluated against tier thresholds (uncached + cache read + cache write). */
    TotalInputTokens: number;
}

function nonNegativeFinite(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizedRegion(region: string | null | undefined): string | null {
    if (typeof region !== 'string') {
        return null;
    }
    const trimmed = region.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
}

function totalInputTokensOf(usage: ModelCostTierUsage): number {
    return (
        nonNegativeFinite(usage.UncachedInputTokens) +
        nonNegativeFinite(usage.CacheReadTokens) +
        nonNegativeFinite(usage.CacheWriteTokens)
    );
}

/**
 * Returns the candidate tiers matching `processingType` and `region`, preferring exact region
 * matches when any exist for that region and otherwise falling back to global (`Region == null`)
 * tiers.
 */
function scopeTiersByProcessingAndRegion(
    tiers: ReadonlyArray<ModelCostTier>,
    processingType: CostTierProcessingType,
    region: string | null
): ModelCostTier[] {
    const byProcessing = tiers.filter((tier) => tier.ProcessingType === processingType);
    if (region !== null) {
        const exactRegion = byProcessing.filter((tier) => normalizedRegion(tier.Region) === region);
        if (exactRegion.length > 0) {
            return exactRegion;
        }
    }
    return byProcessing.filter((tier) => normalizedRegion(tier.Region) === null);
}

function isTierMatchForInputTokens(tier: ModelCostTier, totalInputTokens: number): boolean {
    const minTokens = tier.MinInputTokens != null ? tier.MinInputTokens : 0;
    const maxTokens = tier.MaxInputTokens != null ? tier.MaxInputTokens : Number.POSITIVE_INFINITY;
    return totalInputTokens >= minTokens && totalInputTokens <= maxTokens;
}

function priceTokenBuckets(
    tier: ModelCostTier,
    uncachedInput: number,
    cacheRead: number,
    cacheWrite: number,
    output: number
): number {
    const divisor = tier.UnitDivisor;
    const inputRate = tier.InputPricePerUnit;
    const outputRate = tier.OutputPricePerUnit;
    const cacheReadRate = tier.CacheReadPricePerUnit != null ? tier.CacheReadPricePerUnit : inputRate;
    const cacheWriteRate = tier.CacheWritePricePerUnit != null ? tier.CacheWritePricePerUnit : inputRate;

    return (
        (uncachedInput / divisor) * inputRate +
        (cacheRead / divisor) * cacheReadRate +
        (cacheWrite / divisor) * cacheWriteRate +
        (output / divisor) * outputRate
    );
}

/**
 * Selects the single pricing tier matching the request's processing type, region (exact match
 * preferred over global fallback), and total input token count.
 *
 * When multiple tiers match in the winning region scope, the tier with the highest
 * `MinInputTokens` (most specific threshold) wins. Returns `null` when no tier matches.
 */
export function SelectModelCostTier(
    tiers: ReadonlyArray<ModelCostTier>,
    usage: ModelCostTierUsage
): ModelCostTier | null {
    const processingType = usage.ProcessingType ?? 'Realtime';
    const region = normalizedRegion(usage.Region);
    const totalInput = totalInputTokensOf(usage);
    const scoped = scopeTiersByProcessingAndRegion(tiers, processingType, region);
    const matching = scoped.filter((tier) => isTierMatchForInputTokens(tier, totalInput));
    if (matching.length === 0) {
        return null;
    }

    return matching.reduce((best, candidate) => {
        const bestMin = best.MinInputTokens ?? 0;
        const candidateMin = candidate.MinInputTokens ?? 0;
        return candidateMin >= bestMin ? candidate : best;
    });
}

/**
 * Computes token cost using the matching tier(s) for `usage`.
 *
 * - In `'whole-request'` mode (the default), all input buckets and output tokens are priced at the
 *   selected tier's rates.
 * - In `'marginal'` mode, input tokens are split progressively across the ordered brackets up to
 *   `totalInputTokens` (distributing uncached/cache-read/cache-write proportionally), and output
 *   tokens are priced at the highest reached bracket's `OutputPricePerUnit`.
 *
 * Returns `null` when no tier matches or when an applied tier has a non-positive/non-finite
 * `UnitDivisor` — mirroring `AIEngineBase.CalculateModelCost`'s refusal-over-zero contract.
 */
export function CalculateTieredTokenCost(
    tiers: ReadonlyArray<ModelCostTier>,
    usage: ModelCostTierUsage
): ModelCostTierCalculation | null {
    const selected = SelectModelCostTier(tiers, usage);
    if (!selected || !Number.isFinite(selected.UnitDivisor) || selected.UnitDivisor <= 0) {
        return null;
    }

    const uncachedInput = nonNegativeFinite(usage.UncachedInputTokens);
    const cacheRead = nonNegativeFinite(usage.CacheReadTokens);
    const cacheWrite = nonNegativeFinite(usage.CacheWriteTokens);
    const output = nonNegativeFinite(usage.OutputTokens);
    const totalInput = uncachedInput + cacheRead + cacheWrite;
    const billingMode: CostTierBillingMode = selected.BillingMode ?? 'whole-request';

    if (billingMode === 'whole-request') {
        return {
            Cost: priceTokenBuckets(selected, uncachedInput, cacheRead, cacheWrite, output),
            Currency: selected.Currency,
            BillingMode: billingMode,
            SelectedTier: selected,
            TotalInputTokens: totalInput,
        };
    }

    const processingType = usage.ProcessingType ?? 'Realtime';
    const region = normalizedRegion(usage.Region);
    const orderedBrackets = scopeTiersByProcessingAndRegion(tiers, processingType, region)
        .filter((tier) => (tier.MinInputTokens ?? 0) <= totalInput)
        .sort((a, b) => (a.MinInputTokens ?? 0) - (b.MinInputTokens ?? 0));

    let totalCost = 0;
    let previousCeiling = 0;

    for (const bracket of orderedBrackets) {
        if (!Number.isFinite(bracket.UnitDivisor) || bracket.UnitDivisor <= 0) {
            return null;
        }
        const rawMin = bracket.MinInputTokens ?? 0;
        // Treat both contiguous ([0, 100k], [100k, ∞)) and integer-disjoint ([0, 100k], [100_001, ∞))
        // boundaries without dropping or double-counting the token at the boundary.
        const bracketStart =
            previousCeiling > 0 && (rawMin === previousCeiling || rawMin === previousCeiling + 1)
                ? previousCeiling
                : Math.max(previousCeiling, rawMin);
        const bracketEnd = bracket.MaxInputTokens != null ? bracket.MaxInputTokens : Number.POSITIVE_INFINITY;
        const sliceEnd = Math.min(totalInput, bracketEnd);
        const sliceTokens = Math.max(0, sliceEnd - bracketStart);

        if (sliceTokens > 0 && totalInput > 0) {
            const fraction = sliceTokens / totalInput;
            totalCost += priceTokenBuckets(
                bracket,
                uncachedInput * fraction,
                cacheRead * fraction,
                cacheWrite * fraction,
                0
            );
        }
        previousCeiling = Math.max(previousCeiling, sliceEnd);
    }

    totalCost += (output / selected.UnitDivisor) * selected.OutputPricePerUnit;

    return {
        Cost: totalCost,
        Currency: selected.Currency,
        BillingMode: billingMode,
        SelectedTier: selected,
        TotalInputTokens: totalInput,
    };
}
