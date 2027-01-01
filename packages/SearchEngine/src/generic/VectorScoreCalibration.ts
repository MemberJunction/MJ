/**
 * @fileoverview Per-model cosine similarity baseline calibration for vector search.
 *
 * Embedding models exhibit widely different cosine distributions for unrelated text pairs
 * (anisotropy / narrow-cone effect). For example, `gte-small` routinely returns raw cosine
 * similarities of 0.75–0.82 for completely unrelated pairs, which passes a standard `MinScore`
 * floor of 0.30 and floods semantic search results with noise.
 *
 * Calibrating raw cosine similarity against a model-specific baseline:
 *
 *   calibrated = clamp((raw - baseline) / (1 - baseline), 0, 1)
 *
 * maps each model's noise floor to 0 while keeping identical vectors at 1.0, allowing a
 * single `MinScore` threshold (e.g. 0.30) to behave consistently across embedding models.
 *
 * @module @memberjunction/search-engine
 */

/**
 * Rule mapping an embedding model identifier pattern to its empirical cosine noise floor.
 */
export interface ModelCosineBaselineRule {
    /** Case-insensitive pattern matched against the model's API name and display name. */
    readonly Pattern: RegExp;
    /** Empirical raw cosine baseline for unrelated text pairs, in [0, 1). */
    readonly Baseline: number;
    /** Human-readable model family label for diagnostics. */
    readonly Family: string;
}

/**
 * Empirical cosine similarity noise floors per embedding model family.
 *
 * Checked in order: explicit neutral families (OpenAI, Gemini, mpnet, MiniLM) match first
 * with baseline 0 so they pass through unshifted, followed by known anisotropic local
 * encoder families (`gte-*`, `bge-*`, `e5-*`). Unknown models default to 0 (neutral).
 */
export const MODEL_COSINE_BASELINE_RULES: readonly ModelCosineBaselineRule[] = [
    // Neutral / well-spread embedding families (pass through unshifted)
    { Pattern: /\b(?:text-embedding-3|openai)\b/i, Baseline: 0, Family: 'openai-v3' },
    { Pattern: /\b(?:gemini|text-embedding-004|embedding-001)\b/i, Baseline: 0, Family: 'gemini' },
    { Pattern: /\bmpnet\b/i, Baseline: 0, Family: 'mpnet' },
    { Pattern: /\bminilm\b/i, Baseline: 0, Family: 'minilm' },

    // Anisotropic local embedding models with narrow-cone cosine distributions
    { Pattern: /\bgte[-_\s]?small\b/i, Baseline: 0.78, Family: 'gte-small' },
    { Pattern: /\bgte[-_\s]?(?:base|large)\b/i, Baseline: 0.75, Family: 'gte-base-large' },
    { Pattern: /\bbge[-_\s]?small\b/i, Baseline: 0.65, Family: 'bge-small' },
    { Pattern: /\bbge[-_\s]?(?:base|large)\b/i, Baseline: 0.62, Family: 'bge-base-large' },
    { Pattern: /\be5[-_\s]?(?:small|base|large)\b/i, Baseline: 0.72, Family: 'e5' },
];

/**
 * Return true when a vector index's configured distance metric is cosine (or unset, since MJ
 * defaults vector indexes to cosine similarity). Non-cosine metrics (`euclidean`, `l2`,
 * `dotproduct`) are not shifted by cosine anisotropy baselines.
 *
 * @param metric - `MJVectorIndexEntity.Metric`
 */
export function IsCosineMetric(metric: string | null | undefined): boolean {
    if (metric == null || metric.trim().length === 0) {
        return true;
    }
    return metric.trim().toLowerCase() === 'cosine';
}

/**
 * Resolve the empirical cosine similarity baseline for an embedding model.
 *
 * Checks `apiName` (e.g. `Xenova/gte-small`, `BAAI/bge-small-en-v1.5`) against all
 * {@link MODEL_COSINE_BASELINE_RULES} first, and only falls back to `displayName`
 * (e.g. `GTE Small`) when `apiName` matches no rule. This prevents a descriptive display
 * name (such as `"BGE Small via OpenAI-compatible endpoint"`) from shadowing the API model
 * identifier. Returns `0` (neutral) for OpenAI/Gemini/mpnet/MiniLM and any unrecognized model.
 *
 * Note: other anisotropic models not explicitly listed (such as `bge-m3`, `gte-Qwen*`,
 * `nomic-embed`, `mxbai-embed`) default safely to `0` (unshifted) until calibrated empirically.
 *
 * @param apiName - The model's API identifier (`MJAIModelEntity.APIName`)
 * @param displayName - Optional model display name (`MJAIModelEntity.Name`)
 * @returns Baseline in [0, 1); `0` means no calibration shift
 */
export function ResolveModelCosineBaseline(
    apiName: string | null | undefined,
    displayName?: string | null
): number {
    const matchText = (text: string | null | undefined): number | null => {
        if (typeof text !== 'string' || text.trim().length === 0) {
            return null;
        }
        for (const rule of MODEL_COSINE_BASELINE_RULES) {
            if (rule.Pattern.test(text)) {
                return rule.Baseline;
            }
        }
        return null;
    };

    const byApiName = matchText(apiName);
    if (byApiName !== null) {
        return byApiName;
    }
    return matchText(displayName) ?? 0;
}

/**
 * Calibrate a raw cosine similarity score against a model-specific noise floor.
 *
 * - Non-finite inputs return `0`.
 * - Neutral baseline (`<= 0` or `>= 1`) clamps raw score to `[0, 1]` without shifting.
 * - Positive baseline `b` linearly rescales `[b, 1]` onto `[0, 1]` and clamps values
 *   at or below `b` to `0`.
 *
 * @param rawScore - Raw similarity score returned by the vector store
 * @param baseline - Model baseline in `[0, 1)` from {@link ResolveModelCosineBaseline}
 * @returns Calibrated similarity score in `[0, 1]`
 */
export function CalibrateCosineScore(rawScore: number, baseline: number): number {
    if (!Number.isFinite(rawScore)) {
        return 0;
    }
    if (!Number.isFinite(baseline) || baseline <= 0 || baseline >= 1) {
        return Math.max(0, Math.min(1, rawScore));
    }
    if (rawScore <= baseline) {
        return 0;
    }
    return Math.max(0, Math.min(1, (rawScore - baseline) / (1 - baseline)));
}
