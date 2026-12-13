/**
 * @fileoverview Deterministic scoring utilities for the MJ #6995 main-content extraction bake-off.
 * Scores each extractor's output against:
 * - Corpus `mustKeepPhrases` recall
 * - Corpus `boilerplatePhrases` rejection rate
 * - Character & token ratio vs `trafilatura` reference
 * - Metadata completeness against `expectedMetadata`
 * - Per-page wall-clock latency (`elapsedMs`, `domParseMs`)
 */

/**
 * Normalize text for case-insensitive phrase matching by replacing NBSP and collapsing whitespace.
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function normalizeText(value) {
    return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Count approximate word/symbol tokens deterministically without external tokenizer dependencies.
 * @param {string | null | undefined} text
 * @returns {number}
 */
export function countTokens(text) {
    const normalized = normalizeText(text);
    if (normalized.length === 0) {
        return 0;
    }
    return normalized.split(/\s+/).filter(Boolean).length;
}

/**
 * Compute a numeric percentile from an array of numbers (0..100).
 * @param {number[]} values
 * @param {number} pct
 * @returns {number}
 */
export function percentile(values, pct) {
    if (!Array.isArray(values) || values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(4));
}

/**
 * Check whether an extracted metadata value matches an expected ground-truth value
 * (case-insensitive normalized inclusion in either direction, or ISO date prefix match).
 * @param {string | null | undefined} actual
 * @param {string | null | undefined} expected
 * @returns {boolean}
 */
function metadataFieldMatches(actual, expected) {
    const normActual = normalizeText(actual).toLowerCase();
    const normExpected = normalizeText(expected).toLowerCase();
    if (!normActual || !normExpected) {
        return false;
    }
    return normActual.includes(normExpected) || normExpected.includes(normActual);
}

/**
 * Score a single extractor result against a corpus page specification and optional trafilatura reference.
 * Safely handles failed or empty extractions without throwing.
 *
 * @param {{
 *   extractorId?: string,
 *   success?: boolean,
 *   error?: string | null,
 *   elapsedMs?: number,
 *   domParseMs?: number,
 *   text?: string,
 *   textLength?: number,
 *   metadata?: { title?: string | null, author?: string | null, byline?: string | null, date?: string | null, siteName?: string | null, excerpt?: string | null }
 * } | null | undefined} result
 * @param {{
 *   id?: string,
 *   category?: string,
 *   hasMainTag?: boolean,
 *   hasArticleTag?: boolean,
 *   mustKeepPhrases?: string[],
 *   boilerplatePhrases?: string[],
 *   expectedMetadata?: { title?: string | null, author?: string | null, publishedDate?: string | null }
 * }} pageSpec
 * @param {{ text?: string, textLength?: number } | null} [referenceResult=null]
 * @returns {{
 *   extractorId: string,
 *   pageId: string,
 *   success: boolean,
 *   error: string | null,
 *   elapsedMs: number,
 *   domParseMs: number,
 *   charCount: number,
 *   tokenCount: number,
 *   charRatioVsRef: number | null,
 *   tokenRatioVsRef: number | null,
 *   keptProbes: string[],
 *   missedProbes: string[],
 *   mustKeepRecall: number,
 *   droppedBoilerplateProbes: string[],
 *   leakedBoilerplateProbes: string[],
 *   boilerplateRejectionRate: number,
 *   f1Score: number,
 *   metadataCompleteness: {
 *     populatedCount: number,
 *     populatedTotal: number,
 *     populatedRatio: number,
 *     expectedCount: number,
 *     expectedMatchedCount: number,
 *     expectedCompleteness: number,
 *     titleMatched: boolean | null,
 *     authorMatched: boolean | null,
 *     dateMatched: boolean | null
 *   }
 * }}
 */
export function scoreExtractionResult(result, pageSpec = {}, referenceResult = null) {
    const extractorId = result?.extractorId ?? 'unknown';
    const pageId = pageSpec?.id ?? 'unknown';
    const success = Boolean(result?.success);
    const error = result?.error ?? null;
    const elapsedMs = typeof result?.elapsedMs === 'number' && Number.isFinite(result.elapsedMs) ? result.elapsedMs : 0;
    const domParseMs = typeof result?.domParseMs === 'number' && Number.isFinite(result.domParseMs) ? result.domParseMs : 0;

    const rawText = typeof result?.text === 'string' ? result.text : '';
    const normalizedLower = normalizeText(rawText).toLowerCase();
    const charCount = rawText.length;
    const tokenCount = countTokens(rawText);

    const mustKeepPhrases = Array.isArray(pageSpec?.mustKeepPhrases) ? pageSpec.mustKeepPhrases : [];
    const keptProbes = [];
    const missedProbes = [];
    for (const phrase of mustKeepPhrases) {
        const normPhrase = normalizeText(phrase).toLowerCase();
        if (normPhrase.length > 0 && normalizedLower.includes(normPhrase)) {
            keptProbes.push(phrase);
        } else {
            missedProbes.push(phrase);
        }
    }
    const mustKeepRecall =
        mustKeepPhrases.length > 0 ? Number((keptProbes.length / mustKeepPhrases.length).toFixed(4)) : 1;

    const boilerplatePhrases = Array.isArray(pageSpec?.boilerplatePhrases) ? pageSpec.boilerplatePhrases : [];
    const droppedBoilerplateProbes = [];
    const leakedBoilerplateProbes = [];
    for (const phrase of boilerplatePhrases) {
        const normPhrase = normalizeText(phrase).toLowerCase();
        if (!success || normalizedLower.length === 0) {
            // Do not reward failed/empty extraction with dropped-boilerplate credit if no text was extracted.
            if (normalizedLower.length > 0 && !normalizedLower.includes(normPhrase)) {
                droppedBoilerplateProbes.push(phrase);
            }
        } else if (normPhrase.length > 0 && normalizedLower.includes(normPhrase)) {
            leakedBoilerplateProbes.push(phrase);
        } else {
            droppedBoilerplateProbes.push(phrase);
        }
    }

    let boilerplateRejectionRate;
    if (!success || normalizedLower.length === 0) {
        boilerplateRejectionRate = 0;
    } else if (boilerplatePhrases.length > 0) {
        boilerplateRejectionRate = Number((droppedBoilerplateProbes.length / boilerplatePhrases.length).toFixed(4));
    } else {
        boilerplateRejectionRate = 1;
    }

    const f1Score =
        mustKeepRecall + boilerplateRejectionRate > 0
            ? Number(((2 * mustKeepRecall * boilerplateRejectionRate) / (mustKeepRecall + boilerplateRejectionRate)).toFixed(4))
            : 0;

    const refText = typeof referenceResult?.text === 'string' ? referenceResult.text : '';
    const refChars = refText.length;
    const refTokens = countTokens(refText);
    const charRatioVsRef = refChars > 0 ? Number((charCount / refChars).toFixed(4)) : null;
    const tokenRatioVsRef = refTokens > 0 ? Number((tokenCount / refTokens).toFixed(4)) : null;

    const meta = result?.metadata ?? {};
    const populatedFields = [
        meta.title,
        meta.author ?? meta.byline,
        meta.date,
        meta.siteName,
        meta.excerpt,
    ].filter((v) => typeof v === 'string' && v.trim().length > 0);
    const populatedTotal = 5;
    const populatedCount = populatedFields.length;
    const populatedRatio = Number((populatedCount / populatedTotal).toFixed(4));

    const expected = pageSpec?.expectedMetadata ?? {};
    const titleMatched = expected.title ? metadataFieldMatches(meta.title, expected.title) : null;
    const authorMatched = expected.author ? metadataFieldMatches(meta.author ?? meta.byline, expected.author) : null;
    const dateMatched = expected.publishedDate ? metadataFieldMatches(meta.date, expected.publishedDate) : null;

    const expectedChecks = [titleMatched, authorMatched, dateMatched].filter((v) => v !== null);
    const expectedCount = expectedChecks.length;
    const expectedMatchedCount = expectedChecks.filter(Boolean).length;
    const expectedCompleteness =
        expectedCount > 0 ? Number((expectedMatchedCount / expectedCount).toFixed(4)) : populatedRatio;

    return {
        extractorId,
        pageId,
        success,
        error,
        elapsedMs: Number(elapsedMs.toFixed(4)),
        domParseMs: Number(domParseMs.toFixed(4)),
        charCount,
        tokenCount,
        charRatioVsRef,
        tokenRatioVsRef,
        keptProbes,
        missedProbes,
        mustKeepRecall,
        droppedBoilerplateProbes,
        leakedBoilerplateProbes,
        boilerplateRejectionRate,
        f1Score,
        metadataCompleteness: {
            populatedCount,
            populatedTotal,
            populatedRatio,
            expectedCount,
            expectedMatchedCount,
            expectedCompleteness,
            titleMatched,
            authorMatched,
            dateMatched,
        },
    };
}

/**
 * Compute mean of a numeric array.
 * @param {number[]} values
 * @returns {number}
 */
function mean(values) {
    if (!values || values.length === 0) {
        return 0;
    }
    const sum = values.reduce((acc, v) => acc + v, 0);
    return Number((sum / values.length).toFixed(4));
}

/**
 * Aggregate per-page scored results into per-extractor summary metrics (overall, per-category,
 * and semantic vs non-semantic landmark breakdown).
 *
 * @param {Array<{
 *   score: ReturnType<typeof scoreExtractionResult>,
 *   category?: string,
 *   hasMainTag?: boolean,
 *   hasArticleTag?: boolean
 * }>} entries
 * @returns {Record<string, unknown>}
 */
export function aggregateExtractorScores(entries) {
    const byExtractor = new Map();

    for (const item of entries) {
        const s = item.score;
        if (!byExtractor.has(s.extractorId)) {
            byExtractor.set(s.extractorId, []);
        }
        byExtractor.get(s.extractorId).push(item);
    }

    const summary = {};
    for (const [extractorId, group] of byExtractor.entries()) {
        const scores = group.map((g) => g.score);
        const totalPages = scores.length;
        const successCount = scores.filter((s) => s.success).length;
        const failureCount = totalPages - successCount;
        const charRatios = scores.map((s) => s.charRatioVsRef).filter((v) => typeof v === 'number');
        const tokenRatios = scores.map((s) => s.tokenRatioVsRef).filter((v) => typeof v === 'number');
        const elapsedValues = scores.map((s) => s.elapsedMs);
        const domParseValues = scores.map((s) => s.domParseMs);

        const titleChecks = scores.map((s) => s.metadataCompleteness.titleMatched).filter((v) => v !== null);
        const authorChecks = scores.map((s) => s.metadataCompleteness.authorMatched).filter((v) => v !== null);
        const dateChecks = scores.map((s) => s.metadataCompleteness.dateMatched).filter((v) => v !== null);

        const nonSemanticGroup = group.filter((g) => !g.hasMainTag && !g.hasArticleTag);
        const semanticGroup = group.filter((g) => g.hasMainTag || g.hasArticleTag);

        const byCategory = {};
        for (const item of group) {
            const cat = item.category ?? 'uncategorized';
            if (!byCategory[cat]) {
                byCategory[cat] = [];
            }
            byCategory[cat].push(item.score);
        }
        const categorySummary = {};
        for (const [cat, catScores] of Object.entries(byCategory)) {
            categorySummary[cat] = {
                pages: catScores.length,
                successRate: Number((catScores.filter((s) => s.success).length / catScores.length).toFixed(4)),
                avgMustKeepRecall: mean(catScores.map((s) => s.mustKeepRecall)),
                avgBoilerplateRejectionRate: mean(catScores.map((s) => s.boilerplateRejectionRate)),
                avgF1: mean(catScores.map((s) => s.f1Score)),
                meanElapsedMs: mean(catScores.map((s) => s.elapsedMs)),
            };
        }

        summary[extractorId] = {
            totalPages,
            successCount,
            failureCount,
            successRate: Number((successCount / Math.max(1, totalPages)).toFixed(4)),
            avgMustKeepRecall: mean(scores.map((s) => s.mustKeepRecall)),
            avgBoilerplateRejectionRate: mean(scores.map((s) => s.boilerplateRejectionRate)),
            avgF1: mean(scores.map((s) => s.f1Score)),
            avgCharRatioVsRef: charRatios.length > 0 ? mean(charRatios) : null,
            medianCharRatioVsRef: charRatios.length > 0 ? percentile(charRatios, 50) : null,
            avgTokenRatioVsRef: tokenRatios.length > 0 ? mean(tokenRatios) : null,
            avgMetadataCompleteness: mean(scores.map((s) => s.metadataCompleteness.expectedCompleteness)),
            titleMatchRate: titleChecks.length > 0 ? Number((titleChecks.filter(Boolean).length / titleChecks.length).toFixed(4)) : null,
            authorMatchRate: authorChecks.length > 0 ? Number((authorChecks.filter(Boolean).length / authorChecks.length).toFixed(4)) : null,
            dateMatchRate: dateChecks.length > 0 ? Number((dateChecks.filter(Boolean).length / dateChecks.length).toFixed(4)) : null,
            meanElapsedMs: mean(elapsedValues),
            p50ElapsedMs: percentile(elapsedValues, 50),
            p95ElapsedMs: percentile(elapsedValues, 95),
            maxElapsedMs: elapsedValues.length > 0 ? Math.max(...elapsedValues) : 0,
            meanDomParseMs: mean(domParseValues),
            nonSemanticSummary:
                nonSemanticGroup.length > 0
                    ? {
                          pages: nonSemanticGroup.length,
                          avgMustKeepRecall: mean(nonSemanticGroup.map((g) => g.score.mustKeepRecall)),
                          avgBoilerplateRejectionRate: mean(nonSemanticGroup.map((g) => g.score.boilerplateRejectionRate)),
                          avgF1: mean(nonSemanticGroup.map((g) => g.score.f1Score)),
                      }
                    : null,
            semanticSummary:
                semanticGroup.length > 0
                    ? {
                          pages: semanticGroup.length,
                          avgMustKeepRecall: mean(semanticGroup.map((g) => g.score.mustKeepRecall)),
                          avgBoilerplateRejectionRate: mean(semanticGroup.map((g) => g.score.boilerplateRejectionRate)),
                          avgF1: mean(semanticGroup.map((g) => g.score.f1Score)),
                      }
                    : null,
            byCategory: categorySummary,
        };
    }

    return summary;
}
