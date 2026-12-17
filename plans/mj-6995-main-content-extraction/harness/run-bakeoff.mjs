#!/usr/bin/env node
/**
 * @fileoverview Bake-off runner orchestrating MemberJunction baselines, JS selector-free
 * candidates (`@mozilla/readability` on `jsdom` and `linkedom`, `defuddle`), and Python
 * `trafilatura` (`standard` and `precision` modes) across pre-fetched HTML corpus pages.
 *
 * Usage:
 *   node plans/mj-6995-main-content-extraction/harness/run-bakeoff.mjs
 *   node plans/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --limit=5
 *   node plans/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --only=news-bbc-article
 *   node plans/mj-6995-main-content-extraction/harness/run-bakeoff.mjs --output=/tmp/bakeoff.json --csv-dir=/tmp/out
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDefuddle, runDefuddleSyncLinkedom, runReadabilityJsdom, runReadabilityLinkedom } from './adapters/js-candidates.mjs';
import { runActionBaseline, runHtmlCleanerBaseline } from './adapters/mj-baselines.mjs';
import { aggregateExtractorScores, scoreExtractionResult } from './scoring.mjs';

const HARNESS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CORPUS_DIR = resolve(HARNESS_DIR, '../corpus');
const TRAFILATURA_SCRIPT = join(HARNESS_DIR, 'adapters/run_trafilatura.py');

/**
 * Resolve the Python executable containing `trafilatura`.
 * Checks `TRAFILATURA_PYTHON` env var, then the harness-local `.venv`, then `python3` in `PATH`.
 * @returns {string}
 */
export function resolvePythonExecutable() {
    if (process.env.TRAFILATURA_PYTHON && process.env.TRAFILATURA_PYTHON.trim().length > 0) {
        return process.env.TRAFILATURA_PYTHON.trim();
    }
    const localVenvPython = join(HARNESS_DIR, '.venv', 'bin', 'python');
    if (existsSync(localVenvPython)) {
        return localVenvPython;
    }
    return 'python3';
}

/**
 * Spawn `run_trafilatura.py` with JSON on stdin and parse JSON output from stdout.
 * @param {string[]} args
 * @param {string} stdinPayload
 * @param {number} [timeoutMs=120000]
 * @returns {Promise<{ ok: boolean, data: unknown, error: string | null }>}
 */
function invokePythonRunner(args, stdinPayload, timeoutMs = 120_000) {
    const pythonBin = resolvePythonExecutable();
    return new Promise((resolvePromise) => {
        const child = spawn(pythonBin, [TRAFILATURA_SCRIPT, ...args], {
            stdio: ['pipe', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                child.kill('SIGKILL');
                resolvePromise({ ok: false, data: null, error: `Python trafilatura runner timed out after ${timeoutMs}ms` });
            }
        }, timeoutMs);

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk;
        });

        child.on('error', (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolvePromise({ ok: false, data: null, error: err.message });
            }
        });

        child.on('close', (code) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);

            try {
                const parsed = JSON.parse(stdout);
                if (code === 0) {
                    resolvePromise({ ok: true, data: parsed, error: null });
                } else {
                    const errMsg = parsed?.error || stderr.trim() || `Python exited with code ${code}`;
                    resolvePromise({ ok: false, data: parsed, error: errMsg });
                }
            } catch (parseErr) {
                resolvePromise({
                    ok: false,
                    data: null,
                    error: `Failed to parse Python output (exit ${code}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}${stderr ? `; stderr=${stderr.trim()}` : ''}`,
                });
            }
        });

        child.stdin.write(stdinPayload);
        child.stdin.end();
    });
}

/**
 * Invoke the Python `trafilatura` adapter on a single pre-fetched HTML string.
 *
 * @param {string} html Raw HTML string
 * @param {string} [url='https://example.com/'] Page URL
 * @param {'standard' | 'precision' | 'both'} [mode='both']
 * @returns {Promise<Record<string, unknown> | Array<Record<string, unknown>>>}
 */
export async function runTrafilaturaSingle(html, url = 'https://example.com/', mode = 'both') {
    const payload = JSON.stringify({ html, url, mode });
    const res = await invokePythonRunner(['--mode', mode], payload);
    if (res.ok && res.data) {
        return res.data;
    }

    const modes = mode === 'both' ? ['standard', 'precision'] : [mode];
    const errors = modes.map((m) => ({
        extractorId: `trafilatura-${m}`,
        mode: m,
        url,
        success: false,
        error: res.error ?? 'Unknown Python trafilatura error',
        elapsedMs: 0,
        domParseMs: 0,
        text: '',
        textLength: 0,
        metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
    }));
    return mode === 'both' ? errors : errors[0];
}

/**
 * Invoke the Python `trafilatura` adapter in batch mode over multiple pre-fetched snapshots.
 *
 * @param {Array<{ id: string, htmlPath?: string, html?: string, url: string, mode?: 'standard' | 'precision' | 'both' }>} items
 * @param {number} [timeoutMs=300000]
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function runTrafilaturaBatch(items, timeoutMs = 300_000) {
    if (!Array.isArray(items) || items.length === 0) {
        return [];
    }
    const payload = JSON.stringify(items);
    const res = await invokePythonRunner(['--batch', '--mode', 'both'], payload, timeoutMs);
    if (res.ok && Array.isArray(res.data)) {
        return res.data;
    }

    const fallbackResults = [];
    for (const item of items) {
        const modes = (item.mode ?? 'both') === 'both' ? ['standard', 'precision'] : [item.mode];
        for (const m of modes) {
            fallbackResults.push({
                id: item.id,
                extractorId: `trafilatura-${m}`,
                mode: m,
                url: item.url,
                success: false,
                error: res.error ?? 'Batch trafilatura runner failed',
                elapsedMs: 0,
                domParseMs: 0,
                text: '',
                textLength: 0,
                metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
            });
        }
    }
    return fallbackResults;
}

/**
 * Run all JavaScript extractors (and optionally precomputed or live trafilatura results) on a single page,
 * attaching `keptProbes`, `droppedBoilerplateProbes`, and `score` against `trafilatura-standard`.
 *
 * @param {{
 *   id: string,
 *   url?: string,
 *   finalUrl?: string,
 *   category?: string,
 *   hasMainTag?: boolean,
 *   hasArticleTag?: boolean,
 *   mustKeepPhrases?: string[],
 *   boilerplatePhrases?: string[],
 *   expectedMetadata?: { title?: string | null, author?: string | null, publishedDate?: string | null }
 * }} pageSpec
 * @param {string} html
 * @param {{ precomputedTrafilatura?: Array<Record<string, unknown>>, includeTrafilatura?: boolean }} [options]
 * @returns {Promise<{ pageId: string, results: Array<Record<string, unknown>> }>}
 */
export async function runAllExtractorsOnPage(pageSpec, html, options = {}) {
    const pageUrl = pageSpec.finalUrl || pageSpec.url || 'https://example.com/';
    const includeTrafilatura = options.includeTrafilatura !== false;

    const actionRes = runActionBaseline(html, pageUrl);
    const cleanerRes = runHtmlCleanerBaseline(html, pageUrl);
    const readabilityJsdomRes = runReadabilityJsdom(html, pageUrl);
    const readabilityLinkedomRes = runReadabilityLinkedom(html, pageUrl);
    const defuddleRes = await runDefuddle(html, pageUrl);
    const defuddleSyncRes = runDefuddleSyncLinkedom(html, pageUrl);
    const defuddleJsdomRes = options.includeDefuddleJsdom ? await runDefuddle(html, pageUrl, { domEngine: 'jsdom' }) : null;

    let trafilaturaResults = [];
    if (Array.isArray(options.precomputedTrafilatura)) {
        trafilaturaResults = options.precomputedTrafilatura;
    } else if (includeTrafilatura) {
        const trafOut = await runTrafilaturaSingle(html, pageUrl, 'both');
        trafilaturaResults = Array.isArray(trafOut) ? trafOut : [trafOut];
    }

    const rawResults = [
        actionRes,
        cleanerRes,
        readabilityJsdomRes,
        readabilityLinkedomRes,
        defuddleRes,
        defuddleSyncRes,
        ...(defuddleJsdomRes ? [defuddleJsdomRes] : []),
        ...trafilaturaResults,
    ];

    const referenceResult =
        trafilaturaResults.find((r) => r.extractorId === 'trafilatura-standard') ??
        trafilaturaResults[0] ??
        null;

    const enriched = rawResults.map((res) => {
        const score = scoreExtractionResult(res, pageSpec, referenceResult);
        return {
            ...res,
            keptProbes: score.keptProbes,
            droppedBoilerplateProbes: score.droppedBoilerplateProbes,
            score,
        };
    });

    return {
        pageId: pageSpec.id ?? 'unknown',
        results: enriched,
    };
}

/**
 * Execute the full bake-off across corpus snapshots from `manifest.json`.
 *
 * @param {{
 *   corpusDir?: string,
 *   limit?: number | null,
 *   only?: string | null,
 *   category?: string | null,
 *   skipTrafilatura?: boolean
 * }} [options]
 * @returns {Promise<{
 *   generatedAt: string,
 *   corpusDir: string,
 *   pageCount: number,
 *   summary: Record<string, unknown>,
 *   pages: Array<Record<string, unknown>>
 * }>}
 */
export async function runBakeoff(options = {}) {
    const corpusDir = options.corpusDir ? resolve(options.corpusDir) : DEFAULT_CORPUS_DIR;
    const localManifestPath = join(corpusDir, 'manifest.json');
    const manifestPath = existsSync(localManifestPath) ? localManifestPath : join(DEFAULT_CORPUS_DIR, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    let pages = manifest.pages ?? [];
    if (options.only) {
        pages = pages.filter((p) => p.id === options.only);
    }
    if (options.category) {
        pages = pages.filter((p) => p.category === options.category);
    }
    if (typeof options.limit === 'number' && options.limit > 0) {
        pages = pages.slice(0, options.limit);
    }

    const trafilaturaByPageId = new Map();
    if (!options.skipTrafilatura && pages.length > 0) {
        const batchInput = pages.map((page) => ({
            id: page.id,
            htmlPath: resolve(corpusDir, page.snapshotPath),
            url: page.finalUrl || page.url,
            mode: 'both',
        }));
        const trafBatch = await runTrafilaturaBatch(batchInput);
        for (const item of trafBatch) {
            if (!trafilaturaByPageId.has(item.id)) {
                trafilaturaByPageId.set(item.id, []);
            }
            trafilaturaByPageId.get(item.id).push(item);
        }
    }

    const includeDefuddleJsdom = options.includeDefuddleJsdom !== false;
    const warmupPages = typeof options.warmupPages === 'number' ? options.warmupPages : Math.min(2, pages.length);

    // Warm up JIT/DOM parsers before timing corpus pages
    for (const wp of pages.slice(0, warmupPages)) {
        const wpHtml = readFileSync(resolve(corpusDir, wp.snapshotPath), 'utf8');
        await runAllExtractorsOnPage(wp, wpHtml, { includeTrafilatura: false, includeDefuddleJsdom: false });
    }

    const pageReports = [];
    const scoreEntries = [];

    for (const page of pages) {
        const snapshotPath = resolve(corpusDir, page.snapshotPath);
        const html = readFileSync(snapshotPath, 'utf8');
        const pageRun = await runAllExtractorsOnPage(page, html, {
            includeTrafilatura: !options.skipTrafilatura,
            includeDefuddleJsdom,
            precomputedTrafilatura: trafilaturaByPageId.get(page.id) ?? [],
        });

        for (const res of pageRun.results) {
            scoreEntries.push({
                score: res.score,
                category: page.category,
                hasMainTag: page.hasMainTag,
                hasArticleTag: page.hasArticleTag,
            });
        }

        pageReports.push({
            id: page.id,
            category: page.category,
            url: page.finalUrl || page.url,
            hasMainTag: page.hasMainTag,
            hasArticleTag: page.hasArticleTag,
            results: pageRun.results.map(({ html: _html, text: _text, ...rest }) => rest),
        });
    }

    const summary = aggregateExtractorScores(scoreEntries);
    const configuredExtractors = Object.keys(summary);
    const nonSemanticPageCount = pages.filter((p) => !p.hasMainTag && !p.hasArticleTag).length;
    const semanticPageCount = pages.length - nonSemanticPageCount;
    return {
        generatedAt: new Date().toISOString(),
        corpusDir,
        warmupPages,
        configuredExtractors,
        pageCount: pages.length,
        nonSemanticPageCount,
        semanticPageCount,
        summary,
        pages: pageReports,
    };
}

function csvCell(val) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function writeSummaryCsvs(report, csvDir) {
    mkdirSync(csvDir, { recursive: true });
    const extHeaders = [
        'extractorId', 'segment', 'pages', 'successCount', 'failureCount', 'successRate', 'failureRate',
        'avgMustKeepRecall', 'avgBoilerplateRejectionRate', 'avgF1',
        'avgCharRatioVsRef', 'medianCharRatioVsRef', 'avgTokenPrecisionVsRef', 'avgTokenRecallVsRef', 'avgTokenF1VsRef', 'avgTokenJaccardVsRef',
        'avgMetadataCompleteness', 'titleResolutionRate', 'authorResolutionRate', 'dateResolutionRate', 'siteNameResolutionRate',
        'titleMatchRate', 'authorMatchRate', 'dateMatchRate',
        'meanElapsedMs', 'p50ElapsedMs', 'p95ElapsedMs', 'maxElapsedMs', 'meanDomParseMs',
    ];
    const extRows = [extHeaders.join(',')];
    const pushExtRow = (extractorId, segment, st) => {
        if (!st) return;
        extRows.push([
            extractorId, segment, st.pages, st.successCount, st.failureCount, st.successRate, st.failureRate,
            st.avgMustKeepRecall, st.avgBoilerplateRejectionRate, st.avgF1,
            st.avgCharRatioVsRef, st.medianCharRatioVsRef, st.avgTokenPrecisionVsRef, st.avgTokenRecallVsRef, st.avgTokenF1VsRef, st.avgTokenJaccardVsRef,
            st.avgMetadataCompleteness, st.titleResolutionRate, st.authorResolutionRate, st.dateResolutionRate, st.siteNameResolutionRate,
            st.titleMatchRate, st.authorMatchRate, st.dateMatchRate,
            st.meanElapsedMs, st.p50ElapsedMs, st.p95ElapsedMs, st.maxElapsedMs, st.meanDomParseMs,
        ].map(csvCell).join(','));
    };
    for (const [extractorId, st] of Object.entries(report.summary)) {
        pushExtRow(extractorId, 'overall', st);
        pushExtRow(extractorId, 'no_landmark', st.nonSemanticSummary);
        pushExtRow(extractorId, 'semantic_landmark', st.semanticSummary);
    }
    writeFileSync(join(csvDir, 'summary-by-extractor.csv'), extRows.join('\n') + '\n', 'utf8');

    const catHeaders = [
        'extractorId', 'category', 'pages', 'noLandmarkPages', 'successCount', 'failureCount', 'successRate',
        'avgMustKeepRecall', 'avgBoilerplateRejectionRate', 'avgF1',
        'avgCharRatioVsRef', 'avgTokenF1VsRef', 'avgMetadataCompleteness', 'meanElapsedMs', 'p95ElapsedMs', 'meanDomParseMs',
    ];
    const catRows = [catHeaders.join(',')];
    for (const [extractorId, st] of Object.entries(report.summary)) {
        for (const [category, cst] of Object.entries(st.byCategory ?? {})) {
            catRows.push([
                extractorId, category, cst.pages, cst.noLandmarkPages, cst.successCount, cst.failureCount, cst.successRate,
                cst.avgMustKeepRecall, cst.avgBoilerplateRejectionRate, cst.avgF1,
                cst.avgCharRatioVsRef, cst.avgTokenF1VsRef, cst.avgMetadataCompleteness, cst.meanElapsedMs, cst.p95ElapsedMs, cst.meanDomParseMs,
            ].map(csvCell).join(','));
        }
    }
    writeFileSync(join(csvDir, 'summary-by-category.csv'), catRows.join('\n') + '\n', 'utf8');
}

function parseCliArgs(argv) {
    const opts = {
        corpusDir: DEFAULT_CORPUS_DIR,
        limit: null,
        only: null,
        category: null,
        skipTrafilatura: false,
        includeDefuddleJsdom: true,
        output: null,
        csvDir: null,
    };
    for (const arg of argv) {
        if (arg.startsWith('--corpus=')) {
            opts.corpusDir = arg.slice('--corpus='.length);
        } else if (arg.startsWith('--limit=')) {
            opts.limit = Number.parseInt(arg.slice('--limit='.length), 10);
        } else if (arg.startsWith('--only=')) {
            opts.only = arg.slice('--only='.length);
        } else if (arg.startsWith('--category=')) {
            opts.category = arg.slice('--category='.length);
        } else if (arg === '--skip-trafilatura') {
            opts.skipTrafilatura = true;
        } else if (arg === '--skip-defuddle-jsdom') {
            opts.includeDefuddleJsdom = false;
        } else if (arg.startsWith('--output=')) {
            opts.output = arg.slice('--output='.length);
        } else if (arg.startsWith('--csv-dir=')) {
            opts.csvDir = arg.slice('--csv-dir='.length);
        }
    }
    return opts;
}

async function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = await runBakeoff(opts);

    if (opts.output) {
        const outPath = resolve(opts.output);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
    }
    if (opts.csvDir) {
        writeSummaryCsvs(report, resolve(opts.csvDir));
    }

    const tableRows = Object.entries(report.summary).map(([extractorId, stats]) => ({
        extractorId,
        pages: stats.totalPages,
        ok: stats.successCount,
        keepRecall: stats.avgMustKeepRecall,
        bpReject: stats.avgBoilerplateRejectionRate,
        f1: stats.avgF1,
        refCharRatio: stats.avgCharRatioVsRef,
        metaMatch: stats.avgMetadataCompleteness,
        meanMs: stats.meanElapsedMs,
        p95Ms: stats.p95ElapsedMs,
    }));

    console.log(`Bake-off completed (${report.pageCount} pages):`);
    console.table(tableRows);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((err) => {
        console.error(err);
        process.exitCode = 1;
    });
}
