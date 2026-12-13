import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { percentile } from '../harness/scoring.mjs';

const RESULTS_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_MANIFEST_PATH = resolve(RESULTS_DIR, '../corpus/manifest.json');
const RESULTS_JSON_PATH = join(RESULTS_DIR, 'bakeoff-results.json');
const SUMMARY_EXTRACTOR_CSV_PATH = join(RESULTS_DIR, 'summary-by-extractor.csv');
const SUMMARY_CATEGORY_CSV_PATH = join(RESULTS_DIR, 'summary-by-category.csv');
const ANALYSIS_MD_PATH = join(RESULTS_DIR, 'bakeoff-analysis.md');

const EXPECTED_EXTRACTORS = [
    'mj-action-baseline',
    'mj-html-cleaner-baseline',
    'readability-jsdom',
    'readability-linkedom',
    'defuddle',
    'trafilatura-standard',
    'trafilatura-precision',
];

const EXPECTED_CATEGORIES = ['association', 'news', 'documentation', 'forums', 'product'];
const EXPECTED_SEGMENTS = ['overall', 'no_landmark', 'semantic_landmark'];

function parseCsv(csvText) {
    const lines = csvText.trim().split(/\r?\n/);
    assert.ok(lines.length >= 2, 'CSV must have header and at least one row');
    const headers = parseCsvLine(lines[0]);
    return lines.slice(1).map((line) => {
        const values = parseCsvLine(line);
        assert.equal(values.length, headers.length, `CSV row column count mismatch: ${line}`);
        const row = {};
        for (let i = 0; i < headers.length; i++) {
            row[headers[i]] = values[i];
        }
        return row;
    });
}

function parseCsvLine(line) {
    const out = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') {
                current += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            out.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    out.push(current);
    return out;
}

function mean(values) {
    if (values.length === 0) {
        return 0;
    }
    return Number((values.reduce((acc, v) => acc + v, 0) / values.length).toFixed(4));
}

function assertClose(actualStr, expectedNum, label, tolerance = 1e-4) {
    if (expectedNum === null || expectedNum === undefined) {
        assert.equal(actualStr, '', `${label}: expected empty CSV value for null`);
        return;
    }
    const actualNum = Number.parseFloat(actualStr);
    assert.ok(Number.isFinite(actualNum), `${label}: expected numeric value, got '${actualStr}'`);
    assert.ok(
        Math.abs(actualNum - expectedNum) <= tolerance,
        `${label}: expected ${expectedNum}, got ${actualNum}`
    );
}

function recomputeGroupStats(records) {
    const pages = records.length;
    const successCount = records.filter((r) => r.result.success).length;
    const failureCount = pages - successCount;
    const failureRate = Number((failureCount / Math.max(1, pages)).toFixed(4));
    const elapsed = records.map((r) => r.result.score.elapsedMs);
    const domParse = records.map((r) => r.result.score.domParseMs);
    const charRatios = records.map((r) => r.result.score.charRatioVsRef).filter((v) => typeof v === 'number');
    const tokenRatios = records.map((r) => r.result.score.tokenRatioVsRef).filter((v) => typeof v === 'number');

    const titleChecks = records.map((r) => r.result.score.metadataCompleteness.titleMatched).filter((v) => v !== null);
    const authorChecks = records.map((r) => r.result.score.metadataCompleteness.authorMatched).filter((v) => v !== null);
    const dateChecks = records.map((r) => r.result.score.metadataCompleteness.dateMatched).filter((v) => v !== null);

    return {
        pages,
        noLandmarkPages: records.filter((r) => !r.page.hasMainTag && !r.page.hasArticleTag).length,
        successCount,
        failureCount,
        failureRate,
        avgMustKeepRecall: mean(records.map((r) => r.result.score.mustKeepRecall)),
        avgBoilerplateRejectionRate: mean(records.map((r) => r.result.score.boilerplateRejectionRate)),
        avgProbeF1: mean(records.map((r) => r.result.score.f1Score)),
        avgTokenPrecisionVsRef: mean(records.map((r) => r.result.score.tokenPrecisionVsRef)),
        avgTokenRecallVsRef: mean(records.map((r) => r.result.score.tokenRecallVsRef)),
        avgTokenF1VsRef: mean(records.map((r) => r.result.score.tokenF1VsRef)),
        avgTokenJaccardVsRef: mean(records.map((r) => r.result.score.tokenJaccardVsRef)),
        avgCharRatioVsRef: charRatios.length > 0 ? mean(charRatios) : null,
        avgTokenRatioVsRef: tokenRatios.length > 0 ? mean(tokenRatios) : null,
        titleResolutionRate: Number(
            (records.filter((r) => r.result.score.metadataCompleteness.hasTitle).length / Math.max(1, pages)).toFixed(4)
        ),
        authorResolutionRate: Number(
            (records.filter((r) => r.result.score.metadataCompleteness.hasAuthor).length / Math.max(1, pages)).toFixed(4)
        ),
        dateResolutionRate: Number(
            (records.filter((r) => r.result.score.metadataCompleteness.hasDate).length / Math.max(1, pages)).toFixed(4)
        ),
        siteNameResolutionRate: Number(
            (records.filter((r) => r.result.score.metadataCompleteness.hasSiteName).length / Math.max(1, pages)).toFixed(4)
        ),
        titleMatchRate:
            titleChecks.length > 0 ? Number((titleChecks.filter(Boolean).length / titleChecks.length).toFixed(4)) : null,
        authorMatchRate:
            authorChecks.length > 0 ? Number((authorChecks.filter(Boolean).length / authorChecks.length).toFixed(4)) : null,
        dateMatchRate:
            dateChecks.length > 0 ? Number((dateChecks.filter(Boolean).length / dateChecks.length).toFixed(4)) : null,
        avgExpectedMetadataCompleteness: mean(
            records.map((r) => r.result.score.metadataCompleteness.expectedCompleteness)
        ),
        meanElapsedMs: mean(elapsed),
        p50ElapsedMs: percentile(elapsed, 50),
        p95ElapsedMs: percentile(elapsed, 95),
        maxElapsedMs: elapsed.length > 0 ? Number(Math.max(...elapsed).toFixed(4)) : 0,
        meanDomParseMs: mean(domParse),
    };
}

describe('MJ #6995 Slice 2.2: Bake-off results and comparative analysis validation', () => {
    assert.ok(existsSync(CORPUS_MANIFEST_PATH), `Missing corpus manifest: ${CORPUS_MANIFEST_PATH}`);
    assert.ok(existsSync(RESULTS_JSON_PATH), `Missing bakeoff-results.json: ${RESULTS_JSON_PATH}`);
    assert.ok(existsSync(SUMMARY_EXTRACTOR_CSV_PATH), `Missing summary-by-extractor.csv: ${SUMMARY_EXTRACTOR_CSV_PATH}`);
    assert.ok(existsSync(SUMMARY_CATEGORY_CSV_PATH), `Missing summary-by-category.csv: ${SUMMARY_CATEGORY_CSV_PATH}`);
    assert.ok(existsSync(ANALYSIS_MD_PATH), `Missing bakeoff-analysis.md: ${ANALYSIS_MD_PATH}`);

    const manifest = JSON.parse(readFileSync(CORPUS_MANIFEST_PATH, 'utf8'));
    const report = JSON.parse(readFileSync(RESULTS_JSON_PATH, 'utf8'));
    const extractorCsvRows = parseCsv(readFileSync(SUMMARY_EXTRACTOR_CSV_PATH, 'utf8'));
    const categoryCsvRows = parseCsv(readFileSync(SUMMARY_CATEGORY_CSV_PATH, 'utf8'));
    const analysisMd = readFileSync(ANALYSIS_MD_PATH, 'utf8');

    it('REQ-2.2.1: complete corpus extractor matrix across all corpus pages and configured extractors', () => {
        const manifestPages = manifest.pages;
        assert.ok(
            manifestPages.length >= 50 && manifestPages.length <= 100,
            `Expected 50-100 corpus pages, got ${manifestPages.length}`
        );
        assert.equal(report.pageCount, manifestPages.length, 'bakeoff-results.json pageCount must match manifest');
        assert.equal(report.pages.length, manifestPages.length, 'bakeoff-results.json pages array length must match manifest');
        assert.deepEqual(report.configuredExtractors, EXPECTED_EXTRACTORS);

        const manifestById = new Map(manifestPages.map((p) => [p.id, p]));
        const seenResultPageIds = new Set();
        let totalPairs = 0;

        for (const page of report.pages) {
            assert.ok(manifestById.has(page.id), `Unknown page id in bakeoff-results.json: ${page.id}`);
            assert.ok(!seenResultPageIds.has(page.id), `Duplicate page id in bakeoff-results.json: ${page.id}`);
            seenResultPageIds.add(page.id);

            const spec = manifestById.get(page.id);
            assert.equal(page.category, spec.category, `Category mismatch on ${page.id}`);
            assert.equal(page.hasMainTag, spec.hasMainTag, `hasMainTag mismatch on ${page.id}`);
            assert.equal(page.hasArticleTag, spec.hasArticleTag, `hasArticleTag mismatch on ${page.id}`);

            const actualExtractors = page.results.map((r) => r.extractorId);
            assert.deepEqual(
                actualExtractors,
                EXPECTED_EXTRACTORS,
                `Missing or out-of-order extractors on page ${page.id}`
            );

            for (const res of page.results) {
                totalPairs++;
                assert.equal(typeof res.success, 'boolean', `${page.id}/${res.extractorId}: success must be boolean`);
                if (!res.success) {
                    assert.ok(
                        typeof res.error === 'string' && res.error.trim().length > 0,
                        `${page.id}/${res.extractorId}: failed record must include non-empty error`
                    );
                } else {
                    assert.equal(res.error, null, `${page.id}/${res.extractorId}: successful record must have error=null`);
                }

                assert.ok(
                    typeof res.elapsedMs === 'number' && Number.isFinite(res.elapsedMs) && res.elapsedMs >= 0,
                    `${page.id}/${res.extractorId}: invalid elapsedMs`
                );
                assert.ok(
                    typeof res.domParseMs === 'number' && Number.isFinite(res.domParseMs) && res.domParseMs >= 0,
                    `${page.id}/${res.extractorId}: invalid domParseMs`
                );

                assert.ok(res.metadata && typeof res.metadata === 'object', `${page.id}/${res.extractorId}: missing metadata`);
                for (const key of ['title', 'author', 'date', 'siteName', 'excerpt']) {
                    assert.ok(key in res.metadata, `${page.id}/${res.extractorId}: missing metadata.${key}`);
                }

                const s = res.score;
                assert.ok(s && typeof s === 'object', `${page.id}/${res.extractorId}: missing score object`);
                assert.equal(s.pageId, page.id);
                assert.equal(s.extractorId, res.extractorId);
                assert.ok(Number.isInteger(res.textLength) && res.textLength >= 0);
                assert.ok(Number.isInteger(s.charCount) && s.charCount >= 0);
                if (!res.success) {
                    assert.equal(res.textLength, 0);
                    assert.equal(s.charCount, 0);
                } else if (res.extractorId.startsWith('trafilatura-')) {
                    // Python len(str) counts Unicode code points while JS string.length counts UTF-16 code units.
                    assert.ok(s.charCount >= res.textLength);
                } else {
                    assert.equal(s.charCount, res.textLength);
                }

                assert.equal(
                    s.keptProbes.length + s.missedProbes.length,
                    spec.mustKeepPhrases.length,
                    `${page.id}/${res.extractorId}: kept+missed probes must equal mustKeepPhrases count`
                );
                assert.ok(s.mustKeepRecall >= 0 && s.mustKeepRecall <= 1);
                assert.ok(s.boilerplateRejectionRate >= 0 && s.boilerplateRejectionRate <= 1);
                assert.ok(s.f1Score >= 0 && s.f1Score <= 1);
                assert.ok(s.tokenPrecisionVsRef >= 0 && s.tokenPrecisionVsRef <= 1);
                assert.ok(s.tokenRecallVsRef >= 0 && s.tokenRecallVsRef <= 1);
                assert.ok(s.tokenF1VsRef >= 0 && s.tokenF1VsRef <= 1);
                assert.ok(s.tokenJaccardVsRef >= 0 && s.tokenJaccardVsRef <= 1);

                const mc = s.metadataCompleteness;
                assert.equal(typeof mc.hasTitle, 'boolean');
                assert.equal(typeof mc.hasAuthor, 'boolean');
                assert.equal(typeof mc.hasDate, 'boolean');
                assert.equal(typeof mc.hasSiteName, 'boolean');
                assert.ok(mc.expectedCompleteness >= 0 && mc.expectedCompleteness <= 1);
            }
        }

        assert.equal(seenResultPageIds.size, manifestPages.length);
        assert.equal(totalPairs, manifestPages.length * EXPECTED_EXTRACTORS.length);
    });

    it('REQ-2.2.2: aggregated summary tables and latency percentiles match bakeoff-results.json', () => {
        assert.equal(
            extractorCsvRows.length,
            EXPECTED_SEGMENTS.length * EXPECTED_EXTRACTORS.length,
            'summary-by-extractor.csv must contain overall, no_landmark, and semantic_landmark rows for every extractor'
        );
        assert.equal(
            categoryCsvRows.length,
            EXPECTED_CATEGORIES.length * EXPECTED_EXTRACTORS.length,
            'summary-by-category.csv must contain rows for every (category, extractor) pair'
        );

        // Flatten all page x extractor records
        const flat = [];
        for (const page of report.pages) {
            for (const result of page.results) {
                flat.push({ page, result });
            }
        }

        // Verify summary-by-extractor.csv rows against direct recomputation
        for (const segment of EXPECTED_SEGMENTS) {
            for (const extractorId of EXPECTED_EXTRACTORS) {
                const row = extractorCsvRows.find(
                    (r) => r.segment === segment && r.extractor_id === extractorId
                );
                assert.ok(row, `Missing CSV row for segment=${segment}, extractor_id=${extractorId}`);

                const subset = flat.filter((item) => {
                    if (item.result.extractorId !== extractorId) {
                        return false;
                    }
                    if (segment === 'no_landmark') {
                        return !item.page.hasMainTag && !item.page.hasArticleTag;
                    }
                    if (segment === 'semantic_landmark') {
                        return item.page.hasMainTag || item.page.hasArticleTag;
                    }
                    return true;
                });

                const expected = recomputeGroupStats(subset);
                assertClose(row.pages, expected.pages, `${segment}/${extractorId} pages`, 0);
                assertClose(row.success_count, expected.successCount, `${segment}/${extractorId} success_count`, 0);
                assertClose(row.failure_count, expected.failureCount, `${segment}/${extractorId} failure_count`, 0);
                assertClose(row.failure_rate, expected.failureRate, `${segment}/${extractorId} failure_rate`);
                assertClose(row.avg_must_keep_recall, expected.avgMustKeepRecall, `${segment}/${extractorId} recall`);
                assertClose(
                    row.avg_boilerplate_rejection_rate,
                    expected.avgBoilerplateRejectionRate,
                    `${segment}/${extractorId} bp_reject`
                );
                assertClose(row.avg_probe_f1, expected.avgProbeF1, `${segment}/${extractorId} probe_f1`);
                assertClose(
                    row.avg_token_precision_vs_ref,
                    expected.avgTokenPrecisionVsRef,
                    `${segment}/${extractorId} token_precision`
                );
                assertClose(
                    row.avg_token_recall_vs_ref,
                    expected.avgTokenRecallVsRef,
                    `${segment}/${extractorId} token_recall`
                );
                assertClose(row.avg_token_f1_vs_ref, expected.avgTokenF1VsRef, `${segment}/${extractorId} token_f1`);
                assertClose(
                    row.avg_token_jaccard_vs_ref,
                    expected.avgTokenJaccardVsRef,
                    `${segment}/${extractorId} token_jaccard`
                );
                assertClose(row.avg_char_ratio_vs_ref, expected.avgCharRatioVsRef, `${segment}/${extractorId} char_ratio`);
                assertClose(row.avg_token_ratio_vs_ref, expected.avgTokenRatioVsRef, `${segment}/${extractorId} tok_ratio`);
                assertClose(
                    row.title_resolution_rate,
                    expected.titleResolutionRate,
                    `${segment}/${extractorId} title_res`
                );
                assertClose(
                    row.author_resolution_rate,
                    expected.authorResolutionRate,
                    `${segment}/${extractorId} author_res`
                );
                assertClose(row.date_resolution_rate, expected.dateResolutionRate, `${segment}/${extractorId} date_res`);
                assertClose(
                    row.site_name_resolution_rate,
                    expected.siteNameResolutionRate,
                    `${segment}/${extractorId} site_name_res`
                );
                assertClose(row.title_match_rate, expected.titleMatchRate, `${segment}/${extractorId} title_match`);
                assertClose(row.author_match_rate, expected.authorMatchRate, `${segment}/${extractorId} author_match`);
                assertClose(row.date_match_rate, expected.dateMatchRate, `${segment}/${extractorId} date_match`);
                assertClose(row.mean_elapsed_ms, expected.meanElapsedMs, `${segment}/${extractorId} mean_ms`);
                assertClose(row.p50_elapsed_ms, expected.p50ElapsedMs, `${segment}/${extractorId} p50_ms`);
                assertClose(row.p95_elapsed_ms, expected.p95ElapsedMs, `${segment}/${extractorId} p95_ms`);
                assertClose(row.max_elapsed_ms, expected.maxElapsedMs, `${segment}/${extractorId} max_ms`);

                assert.ok(
                    expected.p50ElapsedMs <= expected.p95ElapsedMs &&
                        expected.p95ElapsedMs <= expected.maxElapsedMs &&
                        expected.meanElapsedMs <= expected.maxElapsedMs,
                    `${segment}/${extractorId}: latency percentile ordering invariant violated`
                );
            }
        }

        // Verify summary-by-category.csv rows against direct recomputation
        for (const category of EXPECTED_CATEGORIES) {
            for (const extractorId of EXPECTED_EXTRACTORS) {
                const row = categoryCsvRows.find(
                    (r) => r.category === category && r.extractor_id === extractorId
                );
                assert.ok(row, `Missing CSV row for category=${category}, extractor_id=${extractorId}`);

                const subset = flat.filter(
                    (item) => item.page.category === category && item.result.extractorId === extractorId
                );
                const expected = recomputeGroupStats(subset);

                assertClose(row.pages, expected.pages, `${category}/${extractorId} pages`, 0);
                assertClose(row.no_landmark_pages, expected.noLandmarkPages, `${category}/${extractorId} no_landmark`, 0);
                assertClose(row.failure_rate, expected.failureRate, `${category}/${extractorId} failure_rate`);
                assertClose(row.avg_must_keep_recall, expected.avgMustKeepRecall, `${category}/${extractorId} recall`);
                assertClose(
                    row.avg_boilerplate_rejection_rate,
                    expected.avgBoilerplateRejectionRate,
                    `${category}/${extractorId} bp_reject`
                );
                assertClose(row.avg_token_f1_vs_ref, expected.avgTokenF1VsRef, `${category}/${extractorId} token_f1`);
                assertClose(row.mean_elapsed_ms, expected.meanElapsedMs, `${category}/${extractorId} mean_ms`);
                assertClose(row.p50_elapsed_ms, expected.p50ElapsedMs, `${category}/${extractorId} p50_ms`);
                assertClose(row.p95_elapsed_ms, expected.p95ElapsedMs, `${category}/${extractorId} p95_ms`);
                assertClose(row.max_elapsed_ms, expected.maxElapsedMs, `${category}/${extractorId} max_ms`);

                assert.ok(
                    expected.p50ElapsedMs <= expected.p95ElapsedMs &&
                        expected.p95ElapsedMs <= expected.maxElapsedMs,
                    `${category}/${extractorId}: latency percentile ordering violated`
                );
            }
        }

        // Verify bakeoff-analysis.md reports all required dimensions
        for (const term of [
            'association',
            'news',
            'documentation',
            'forums',
            'product',
            'p50',
            'p95',
            'siteName',
            'jsdom',
            'linkedom',
            'defuddle',
            'trafilatura-standard',
            'trafilatura-precision',
        ]) {
            assert.ok(analysisMd.includes(term), `bakeoff-analysis.md must report '${term}'`);
        }
    });

    it('REQ-2.2.3: qualitative kept-vs-dropped diff samples and failure catalog in bakeoff-analysis.md', () => {
        assert.ok(analysisMd.length >= 6000, 'bakeoff-analysis.md must contain detailed quantitative and qualitative analysis');
        assert.match(analysisMd, /kept/i);
        assert.match(analysisMd, /dropped/i);

        // Ensure representative non-semantic pages are discussed with excerpts
        const nonSemanticPages = new Set(
            report.pages.filter((p) => !p.hasMainTag && !p.hasArticleTag).map((p) => p.id)
        );
        const mentionedNonSemantic = [...nonSemanticPages].filter((id) => analysisMd.includes(id));
        assert.ok(
            mentionedNonSemantic.length >= 3,
            `Expected >= 3 non-landmark page IDs analyzed in bakeoff-analysis.md, found ${mentionedNonSemantic.length}`
        );

        // Ensure every actual extractor failure across the 490 runs is cataloged in bakeoff-analysis.md
        const failedRecords = [];
        for (const page of report.pages) {
            for (const res of page.results) {
                if (!res.success) {
                    failedRecords.push({ pageId: page.id, extractorId: res.extractorId, error: res.error });
                }
            }
        }
        assert.ok(failedRecords.length > 0, 'Expected at least one recorded extractor failure across the corpus');
        for (const failed of failedRecords) {
            assert.ok(
                analysisMd.includes(failed.pageId),
                `Failure catalog in bakeoff-analysis.md must document failed page '${failed.pageId}' (${failed.extractorId}: ${failed.error})`
            );
        }
    });
});
