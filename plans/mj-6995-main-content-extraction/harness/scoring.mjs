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

function tokenizeWords(text) {
    const normalized = normalizeText(text).toLowerCase();
    if (!normalized) return [];
    return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function computeTokenOverlap(candText, refText) {
    const candTokens = tokenizeWords(candText);
    const refTokens = tokenizeWords(refText);
    const candCounts = new Map();
    for (const t of candTokens) candCounts.set(t, (candCounts.get(t) ?? 0) + 1);
    const refCounts = new Map();
    for (const t of refTokens) refCounts.set(t, (refCounts.get(t) ?? 0) + 1);
    let overlapTokens = 0;
    for (const [t, c] of candCounts.entries()) {
        const r = refCounts.get(t);
        if (r) overlapTokens += Math.min(c, r);
    }
    const candWordTokens = candTokens.length;
    const refWordTokens = refTokens.length;
    const precision = candWordTokens > 0 ? Number((overlapTokens / candWordTokens).toFixed(4)) : 0;
    const recall = refWordTokens > 0 ? Number((overlapTokens / refWordTokens).toFixed(4)) : 0;
    const f1 = precision + recall > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : 0;
    const union = candWordTokens + refWordTokens - overlapTokens;
    const jaccard = union > 0 ? Number((overlapTokens / union).toFixed(4)) : 0;
    return {
        candWordTokens,
        refWordTokens,
        overlapTokens,
        tokenPrecisionVsRef: refWordTokens > 0 ? precision : null,
        tokenRecallVsRef: refWordTokens > 0 ? recall : null,
        tokenF1VsRef: refWordTokens > 0 ? f1 : null,
        tokenJaccardVsRef: refWordTokens > 0 ? jaccard : null,
    };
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
            // Do not reward failed/empty extraction with dropped-boilerplate credit.
            continue;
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
    const overlap = computeTokenOverlap(rawText, refText);

    const meta = result?.metadata ?? {};
    const hasTitle = typeof meta.title === 'string' && meta.title.trim().length > 0;
    const hasAuthor = typeof (meta.author ?? meta.byline) === 'string' && (meta.author ?? meta.byline).trim().length > 0;
    const hasDate = typeof meta.date === 'string' && meta.date.trim().length > 0;
    const hasSiteName = typeof meta.siteName === 'string' && meta.siteName.trim().length > 0;
    const hasExcerpt = typeof meta.excerpt === 'string' && meta.excerpt.trim().length > 0;
    const populatedTotal = 5;
    const populatedCount = [hasTitle, hasAuthor, hasDate, hasSiteName, hasExcerpt].filter(Boolean).length;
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
        ...overlap,
        keptProbes,
        missedProbes,
        mustKeepRecall,
        droppedBoilerplateProbes,
        leakedBoilerplateProbes,
        boilerplateRejectionRate,
        f1Score,
        metadataCompleteness: {
            hasTitle,
            hasAuthor,
            hasDate,
            hasSiteName,
            hasExcerpt,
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

    const summarizeGroup = (grp) => {
        const sc = grp.map((g) => g.score);
        const n = sc.length;
        const ok = sc.filter((s) => s.success).length;
        const cRatios = sc.map((s) => s.charRatioVsRef).filter((v) => typeof v === 'number');
        const tRatios = sc.map((s) => s.tokenRatioVsRef).filter((v) => typeof v === 'number');
        const tPrec = sc.map((s) => s.tokenPrecisionVsRef).filter((v) => typeof v === 'number');
        const tRec = sc.map((s) => s.tokenRecallVsRef).filter((v) => typeof v === 'number');
        const tF1 = sc.map((s) => s.tokenF1VsRef).filter((v) => typeof v === 'number');
        const tJac = sc.map((s) => s.tokenJaccardVsRef).filter((v) => typeof v === 'number');
        const elapsed = sc.map((s) => s.elapsedMs);
        const domMs = sc.map((s) => s.domParseMs);
        const tChecks = sc.map((s) => s.metadataCompleteness.titleMatched).filter((v) => v !== null);
        const aChecks = sc.map((s) => s.metadataCompleteness.authorMatched).filter((v) => v !== null);
        const dChecks = sc.map((s) => s.metadataCompleteness.dateMatched).filter((v) => v !== null);
        return {
            pages: n,
            totalPages: n,
            successCount: ok,
            failureCount: n - ok,
            successRate: Number((ok / Math.max(1, n)).toFixed(4)),
            failureRate: Number(((n - ok) / Math.max(1, n)).toFixed(4)),
            avgMustKeepRecall: mean(sc.map((s) => s.mustKeepRecall)),
            avgBoilerplateRejectionRate: mean(sc.map((s) => s.boilerplateRejectionRate)),
            avgF1: mean(sc.map((s) => s.f1Score)),
            avgCharRatioVsRef: cRatios.length > 0 ? mean(cRatios) : null,
            medianCharRatioVsRef: cRatios.length > 0 ? percentile(cRatios, 50) : null,
            avgTokenRatioVsRef: tRatios.length > 0 ? mean(tRatios) : null,
            avgTokenPrecisionVsRef: tPrec.length > 0 ? mean(tPrec) : null,
            avgTokenRecallVsRef: tRec.length > 0 ? mean(tRec) : null,
            avgTokenF1VsRef: tF1.length > 0 ? mean(tF1) : null,
            avgTokenJaccardVsRef: tJac.length > 0 ? mean(tJac) : null,
            avgMetadataCompleteness: mean(sc.map((s) => s.metadataCompleteness.expectedCompleteness)),
            titleResolutionRate: Number((sc.filter((s) => s.metadataCompleteness.hasTitle).length / Math.max(1, n)).toFixed(4)),
            authorResolutionRate: Number((sc.filter((s) => s.metadataCompleteness.hasAuthor).length / Math.max(1, n)).toFixed(4)),
            dateResolutionRate: Number((sc.filter((s) => s.metadataCompleteness.hasDate).length / Math.max(1, n)).toFixed(4)),
            siteNameResolutionRate: Number((sc.filter((s) => s.metadataCompleteness.hasSiteName).length / Math.max(1, n)).toFixed(4)),
            titleMatchRate: tChecks.length > 0 ? Number((tChecks.filter(Boolean).length / tChecks.length).toFixed(4)) : null,
            authorMatchRate: aChecks.length > 0 ? Number((aChecks.filter(Boolean).length / aChecks.length).toFixed(4)) : null,
            dateMatchRate: dChecks.length > 0 ? Number((dChecks.filter(Boolean).length / dChecks.length).toFixed(4)) : null,
            meanElapsedMs: mean(elapsed),
            p50ElapsedMs: percentile(elapsed, 50),
            p95ElapsedMs: percentile(elapsed, 95),
            maxElapsedMs: elapsed.length > 0 ? Number(Math.max(...elapsed).toFixed(4)) : 0,
            meanDomParseMs: mean(domMs),
        };
    };

    const summary = {};
    for (const [extractorId, group] of byExtractor.entries()) {
        const nonSemanticGroup = group.filter((g) => !g.hasMainTag && !g.hasArticleTag);
        const semanticGroup = group.filter((g) => g.hasMainTag || g.hasArticleTag);

        const byCategory = {};
        for (const item of group) {
            const cat = item.category ?? 'uncategorized';
            if (!byCategory[cat]) byCategory[cat] = [];
            byCategory[cat].push(item);
        }
        const categorySummary = {};
        for (const [cat, catItems] of Object.entries(byCategory)) {
            categorySummary[cat] = {
                ...summarizeGroup(catItems),
                noLandmarkPages: catItems.filter((g) => !g.hasMainTag && !g.hasArticleTag).length,
            };
        }

        summary[extractorId] = {
            ...summarizeGroup(group),
            noLandmarkPages: nonSemanticGroup.length,
            nonSemanticSummary: nonSemanticGroup.length > 0 ? summarizeGroup(nonSemanticGroup) : null,
            semanticSummary: semanticGroup.length > 0 ? summarizeGroup(semanticGroup) : null,
            byCategory: categorySummary,
        };
    }

    return summary;
}
