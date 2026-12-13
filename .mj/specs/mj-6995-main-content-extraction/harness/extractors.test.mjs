import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    runDefuddle,
    runReadabilityJsdom,
    runReadabilityLinkedom,
} from './adapters/js-candidates.mjs';
import { runActionBaseline, runHtmlCleanerBaseline } from './adapters/mj-baselines.mjs';
import { runAllExtractorsOnPage, runTrafilaturaBatch, runTrafilaturaSingle } from './run-bakeoff.mjs';
import { aggregateExtractorScores, scoreExtractionResult } from './scoring.mjs';

const HARNESS_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = resolve(HARNESS_DIR, '../corpus');

const SEMANTIC_ARTICLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Selector-Free Extraction Benchmark Article</title>
  <meta name="author" content="Ada Lovelace">
  <meta property="og:site_name" content="Engineering Journal">
  <meta property="article:published_time" content="2026-11-15">
  <meta name="description" content="A comprehensive overview of selector-free HTML content extraction.">
</head>
<body>
  <header>
    <nav><a href="/">Home</a> <a href="/pricing">Pricing</a></nav>
  </header>
  <aside class="sidebar">
    <p>Subscribe to our weekly newsletter and follow us on social media.</p>
  </aside>
  <main>
    <article>
      <h1>Selector-Free Extraction Benchmark Article</h1>
      <p class="byline">By Ada Lovelace</p>
      <p>Modern web pages wrap primary prose inside extensive navigation chrome, cookie dialogs, and promotional banners. Selector-free extractors evaluate DOM density, link ratios, and semantic landmarks without per-site CSS rules.</p>
      <p>Empirical evaluation across heterogeneous page categories reveals whether a lightweight Node DOM parser preserves paragraph boundaries while discarding repeated boilerplate across multi-page crawls.</p>
      <p>Consistent metadata recovery for titles, authors, and publication dates ensures downstream indexing and citation pipelines retain full provenance for extracted documents.</p>
    </article>
  </main>
  <footer>
    <p>Copyright 2026 Engineering Journal. All rights reserved. Cookie Policy.</p>
  </footer>
  <script>window.__tracking = true;</script>
</body>
</html>`;

const NON_SEMANTIC_DIV_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Legacy Div Layout Guide</title>
  <meta name="author" content="Grace Hopper">
  <meta property="og:site_name" content="Systems Archive">
</head>
<body>
  <div id="top-banner" class="cookie-banner">
    Accept all cookies or manage preferences before browsing this archive.
  </div>
  <div id="layout-shell">
    <div id="left-rail" class="sidebar-links">
      <a href="/a">Archive 2024</a> | <a href="/b">Archive 2025</a> | <a href="/c">Contact</a>
    </div>
    <div id="story-body" class="entry-prose">
      <h1>Legacy Div Layout Guide</h1>
      <p>Many technical manuals, mailing list archives, and government portals predate semantic HTML5 landmarks and omit both main and article tags entirely.</p>
      <p>When neither main nor article is present, naive selector fallbacks frequently retain left-rail navigation links and top cookie notices inside the extracted output.</p>
      <p>Content-density algorithms distinguish prose paragraphs from link clusters by measuring character count, punctuation density, and DOM depth across sibling containers.</p>
    </div>
  </div>
</body>
</html>`;

const SHORT_MAIN_FALLBACK_HTML = `<!DOCTYPE html>
<html>
<head><title>Selector Threshold Check</title></head>
<body>
  <nav>Top navigation menu item</nav>
  <main>Short stub under 100 chars.</main>
  <article>
    This article element contains well over one hundred characters of meaningful body text so the action baseline selector loop selects it after skipping the short main element.
  </article>
</body>
</html>`;

const NO_SELECTOR_BODY_FALLBACK_HTML = `<!DOCTYPE html>
<html>
<head><title>Body Fallback Check</title></head>
<body>
  <header>Site Header Chrome</header>
  <div class="unmatched-wrapper">
    <p>Body fallback content paragraph retained when no main selector exceeds one hundred characters.</p>
  </div>
  <footer>Site Footer Chrome</footer>
</body>
</html>`;

describe('REQ-2.1.1: MJ baseline adapters', () => {
    it('runActionBaseline mirrors remove-chrome and >100 char selector fallback logic', () => {
        const res = runActionBaseline(SEMANTIC_ARTICLE_HTML, 'https://journal.example.com/article');
        assert.equal(res.extractorId, 'mj-action-baseline');
        assert.equal(res.success, true);
        assert.equal(res.error, null);
        assert.equal(res.matchedSelector, 'main');
        assert.ok(res.elapsedMs >= 0);
        assert.ok(res.domParseMs >= 0);
        assert.ok(res.text.includes('Selector-free extractors evaluate DOM density'));
        assert.ok(!res.text.includes('Subscribe to our weekly newsletter'));
        assert.ok(!res.text.includes('window.__tracking'));
        assert.equal(res.metadata.title, 'Selector-Free Extraction Benchmark Article');
        assert.equal(res.metadata.author, 'Ada Lovelace');
        assert.equal(res.metadata.siteName, 'Engineering Journal');
        assert.equal(res.metadata.date, '2026-11-15');

        const thresholdRes = runActionBaseline(SHORT_MAIN_FALLBACK_HTML, 'https://example.com/threshold');
        assert.equal(thresholdRes.matchedSelector, 'article');
        assert.ok(thresholdRes.text.includes('well over one hundred characters'));
        assert.ok(!thresholdRes.text.includes('Short stub under 100 chars'));

        const bodyFallbackRes = runActionBaseline(NO_SELECTOR_BODY_FALLBACK_HTML, 'https://example.com/body');
        assert.equal(bodyFallbackRes.matchedSelector, null);
        assert.ok(bodyFallbackRes.text.includes('Body fallback content paragraph retained'));
        assert.ok(!bodyFallbackRes.text.includes('Site Header Chrome'));
        assert.ok(!bodyFallbackRes.text.includes('Site Footer Chrome'));
    });

    it('runHtmlCleanerBaseline mirrors HtmlContentCleaner default exclude selectors and block spacing', () => {
        const htmlWithHiddenAndForms = `<!DOCTYPE html>
        <html>
          <body>
            <nav>Global Nav</nav>
            <form><input type="text"><button>Search Now</button></form>
            <div aria-hidden="true">Screen Reader Hidden</div>
            <div class="hidden">CSS Hidden Block</div>
            <svg><text>IconText</text></svg>
            <div class="cookie-banner">Cookie Banner Notice</div>
            <p>First real paragraph.<br>After line break.</p>
            <p>Second real paragraph.</p>
          </body>
        </html>`;

        const res = runHtmlCleanerBaseline(htmlWithHiddenAndForms, 'https://example.com/clean');
        assert.equal(res.extractorId, 'mj-html-cleaner-baseline');
        assert.equal(res.success, true);
        assert.equal(res.error, null);
        assert.ok(res.text.includes('First real paragraph.\nAfter line break.'));
        assert.ok(res.text.includes('Second real paragraph.'));
        assert.ok(!res.text.includes('Global Nav'));
        assert.ok(!res.text.includes('Search Now'));
        assert.ok(!res.text.includes('Screen Reader Hidden'));
        assert.ok(!res.text.includes('CSS Hidden Block'));
        assert.ok(!res.text.includes('IconText'));
        // Default exclude list does not remove arbitrary div boilerplate like .cookie-banner
        assert.ok(res.text.includes('Cookie Banner Notice'));

        const onlyExcludedHtml = '<html><body><nav>Only navigation</nav><script>var x = 1;</script></body></html>';
        const fallbackRes = runHtmlCleanerBaseline(onlyExcludedHtml, 'https://example.com/fallback');
        assert.equal(fallbackRes.success, true);
        assert.ok(fallbackRes.warnings.length > 0);
        assert.ok(fallbackRes.text.includes('Only navigation'));
    });
});

describe('REQ-2.1.2: JS candidate adapters', () => {
    it('runReadabilityJsdom and runReadabilityLinkedom extract text, HTML, metadata, and timings', () => {
        const jsdomRes = runReadabilityJsdom(SEMANTIC_ARTICLE_HTML, 'https://journal.example.com/article');
        const linkedomRes = runReadabilityLinkedom(SEMANTIC_ARTICLE_HTML, 'https://journal.example.com/article');

        for (const res of [jsdomRes, linkedomRes]) {
            assert.equal(res.success, true);
            assert.equal(res.error, null);
            assert.ok(res.elapsedMs > 0);
            assert.ok(res.domParseMs >= 0);
            assert.ok(res.text.includes('Selector-free extractors evaluate DOM density'));
            assert.ok(res.html.includes('<p>'));
            assert.ok(!res.text.includes('Cookie Policy'));
            assert.equal(res.metadata.title, 'Selector-Free Extraction Benchmark Article');
            assert.ok(res.metadata.byline?.includes('Ada Lovelace'));
            assert.equal(res.metadata.siteName, 'Engineering Journal');
            assert.ok(res.metadata.excerpt?.includes('selector-free HTML content extraction'));
        }

        assert.equal(jsdomRes.extractorId, 'readability-jsdom');
        assert.equal(linkedomRes.extractorId, 'readability-linkedom');

        const nonSemanticLinkedom = runReadabilityLinkedom(NON_SEMANTIC_DIV_HTML, 'https://archive.example.com/legacy');
        assert.equal(nonSemanticLinkedom.success, true);
        assert.ok(nonSemanticLinkedom.text.includes('pre-date'.replace('-', '') ) || nonSemanticLinkedom.text.includes('predate semantic HTML5 landmarks'));
    });

    it('runDefuddle confirms offline Node DOM setup with linkedom and jsdom and returns content, metadata, and timing', async () => {
        const defuddleLinkedom = await runDefuddle(NON_SEMANTIC_DIV_HTML, 'https://archive.example.com/legacy', {
            markdown: true,
        });
        assert.equal(defuddleLinkedom.extractorId, 'defuddle');
        assert.equal(defuddleLinkedom.domEngine, 'linkedom');
        assert.equal(defuddleLinkedom.success, true);
        assert.equal(defuddleLinkedom.error, null);
        assert.ok(defuddleLinkedom.elapsedMs > 0);
        assert.ok(defuddleLinkedom.domParseMs >= 0);
        assert.ok(defuddleLinkedom.text.includes('Many technical manuals, mailing list archives'));
        assert.ok(defuddleLinkedom.html.length > 0);
        assert.ok(typeof defuddleLinkedom.markdown === 'string' && defuddleLinkedom.markdown.length > 0);
        assert.equal(defuddleLinkedom.metadata.title, 'Legacy Div Layout Guide');
        assert.equal(defuddleLinkedom.metadata.author, 'Grace Hopper');
        assert.equal(defuddleLinkedom.metadata.siteName, 'Systems Archive');

        const defuddleJsdom = await runDefuddle(SEMANTIC_ARTICLE_HTML, 'https://journal.example.com/article', {
            domEngine: 'jsdom',
        });
        assert.equal(defuddleJsdom.extractorId, 'defuddle-jsdom');
        assert.equal(defuddleJsdom.domEngine, 'jsdom');
        assert.equal(defuddleJsdom.success, true);
        assert.ok(defuddleJsdom.text.includes('Empirical evaluation across heterogeneous page categories'));
    });
});

describe('REQ-2.1.3: trafilatura reference adapter', () => {
    it('run_trafilatura.py extracts text, metadata, and elapsedMs in standard and precision modes without network calls', async () => {
        const results = await runTrafilaturaSingle(SEMANTIC_ARTICLE_HTML, 'https://journal.example.com/article', 'both');
        assert.ok(Array.isArray(results));
        assert.equal(results.length, 2);

        const standard = results.find((r) => r.extractorId === 'trafilatura-standard');
        const precision = results.find((r) => r.extractorId === 'trafilatura-precision');
        assert.ok(standard, 'Expected trafilatura-standard result');
        assert.ok(precision, 'Expected trafilatura-precision result');

        for (const res of [standard, precision]) {
            assert.equal(res.success, true);
            assert.equal(res.error, null);
            assert.ok(res.elapsedMs > 0);
            assert.ok(res.text.includes('Selector-free extractors evaluate DOM density'));
            assert.ok(!res.text.includes('Cookie Policy'));
            assert.equal(res.metadata.title, 'Selector-Free Extraction Benchmark Article');
            assert.equal(res.metadata.author, 'Ada Lovelace');
            assert.equal(res.metadata.date, '2026-11-15');
            assert.equal(res.metadata.siteName, 'Engineering Journal');
        }
    });

    it('run_trafilatura.py reports structured errors on empty or invalid input in single and batch modes', async () => {
        const emptyRes = await runTrafilaturaSingle('', 'https://example.com/empty', 'standard');
        assert.equal(emptyRes.extractorId, 'trafilatura-standard');
        assert.equal(emptyRes.success, false);
        assert.ok(typeof emptyRes.error === 'string' && emptyRes.error.length > 0);
        assert.equal(emptyRes.textLength, 0);

        const batchRes = await runTrafilaturaBatch([
            {
                id: 'missing-path-test',
                htmlPath: '/nonexistent/path/to/missing-file.html',
                url: 'https://example.com/missing',
                mode: 'both',
            },
        ]);
        assert.equal(batchRes.length, 2);
        assert.equal(batchRes[0].success, false);
        assert.ok(batchRes[0].error.includes('Failed to read htmlPath'));
    });
});

describe('REQ-2.1.4: scoring and malformed HTML resilience', () => {
    it('scoreExtractionResult and aggregateExtractorScores compute probes, reference ratios, metadata completeness, and latency', () => {
        const pageSpec = {
            id: 'synthetic-doc',
            category: 'documentation',
            hasMainTag: false,
            hasArticleTag: false,
            mustKeepPhrases: [
                'Content-density algorithms distinguish prose paragraphs',
                'Many technical manuals, mailing list archives',
            ],
            boilerplatePhrases: ['Accept all cookies', 'Archive 2024'],
            expectedMetadata: {
                title: 'Legacy Div Layout Guide',
                author: 'Grace Hopper',
                publishedDate: null,
            },
        };

        const refResult = {
            extractorId: 'trafilatura-standard',
            success: true,
            text: 'Many technical manuals, mailing list archives. Content-density algorithms distinguish prose paragraphs.',
            textLength: 103,
        };

        const candidateResult = {
            extractorId: 'defuddle',
            success: true,
            error: null,
            elapsedMs: 12.5,
            domParseMs: 3.1,
            text: 'Many technical manuals, mailing list archives and portals. Content-density algorithms distinguish prose paragraphs cleanly. Accept all cookies.',
            metadata: {
                title: 'Legacy Div Layout Guide',
                author: 'Grace Hopper',
                date: null,
                siteName: 'Systems Archive',
                excerpt: null,
            },
        };

        const scored = scoreExtractionResult(candidateResult, pageSpec, refResult);
        assert.equal(scored.mustKeepRecall, 1);
        assert.equal(scored.keptProbes.length, 2);
        assert.equal(scored.boilerplateRejectionRate, 0.5);
        assert.deepEqual(scored.droppedBoilerplateProbes, ['Archive 2024']);
        assert.deepEqual(scored.leakedBoilerplateProbes, ['Accept all cookies']);
        assert.ok(scored.charRatioVsRef > 1);
        assert.ok(scored.tokenRatioVsRef > 1);
        assert.equal(scored.metadataCompleteness.titleMatched, true);
        assert.equal(scored.metadataCompleteness.authorMatched, true);
        assert.equal(scored.metadataCompleteness.expectedCompleteness, 1);
        assert.equal(scored.elapsedMs, 12.5);

        const failedScore = scoreExtractionResult(
            { extractorId: 'readability-jsdom', success: false, error: 'null', elapsedMs: 4, text: '' },
            pageSpec,
            refResult
        );
        assert.equal(failedScore.mustKeepRecall, 0);
        assert.equal(failedScore.boilerplateRejectionRate, 0);
        assert.equal(failedScore.f1Score, 0);

        const summary = aggregateExtractorScores([
            { score: scored, category: 'documentation', hasMainTag: false, hasArticleTag: false },
            { score: failedScore, category: 'documentation', hasMainTag: false, hasArticleTag: false },
        ]);
        assert.equal(summary.defuddle.totalPages, 1);
        assert.equal(summary.defuddle.nonSemanticSummary.pages, 1);
        assert.equal(summary['readability-jsdom'].failureCount, 1);
    });

    it('all adapters handle malformed, truncated, and empty HTML without crashing', async () => {
        const malformedInputs = [
            '',
            '<<<not valid html>>>',
            '<html><body><div><p>Unclosed paragraph <b>bold<i>italic',
            '<html><head><script>alert(1)</script></head><body><noscript>Enable JS</noscript></body></html>',
        ];

        for (const badHtml of malformedInputs) {
            const actionRes = runActionBaseline(badHtml, 'https://example.com/bad');
            const cleanerRes = runHtmlCleanerBaseline(badHtml, 'https://example.com/bad');
            const readJsdomRes = runReadabilityJsdom(badHtml, 'https://example.com/bad');
            const readLinkedomRes = runReadabilityLinkedom(badHtml, 'https://example.com/bad');
            const defuddleRes = await runDefuddle(badHtml, 'https://example.com/bad');
            const trafRes = await runTrafilaturaSingle(badHtml, 'https://example.com/bad', 'both');

            for (const res of [actionRes, cleanerRes, readJsdomRes, readLinkedomRes, defuddleRes, ...trafRes]) {
                assert.equal(typeof res.extractorId, 'string');
                assert.equal(typeof res.success, 'boolean');
                assert.equal(typeof res.elapsedMs, 'number');
                assert.equal(typeof res.text, 'string');
            }
        }
    });

    it('runAllExtractorsOnPage executes cleanly end-to-end on real corpus semantic and non-semantic snapshots', async () => {
        const manifest = JSON.parse(readFileSync(join(CORPUS_DIR, 'manifest.json'), 'utf8'));
        const semanticPage = manifest.pages.find((p) => p.id === 'news-bbc-article');
        const nonSemanticPage = manifest.pages.find((p) => p.id === 'assoc-ietf-rfc8259');
        assert.ok(semanticPage && nonSemanticPage);

        for (const page of [semanticPage, nonSemanticPage]) {
            const html = readFileSync(resolve(CORPUS_DIR, page.snapshotPath), 'utf8');
            const output = await runAllExtractorsOnPage(page, html, { includeTrafilatura: true });
            assert.equal(output.pageId, page.id);
            assert.equal(output.results.length, 7);

            const ids = output.results.map((r) => r.extractorId);
            assert.deepEqual(ids, [
                'mj-action-baseline',
                'mj-html-cleaner-baseline',
                'readability-jsdom',
                'readability-linkedom',
                'defuddle',
                'trafilatura-standard',
                'trafilatura-precision',
            ]);

            for (const res of output.results) {
                assert.equal(res.success, true, `${res.extractorId} failed on ${page.id}: ${res.error}`);
                assert.ok(res.textLength > 100, `${res.extractorId} extracted too little text on ${page.id}`);
                assert.ok(res.score.mustKeepRecall >= 0.5, `${res.extractorId} missed must-keep probes on ${page.id}`);
            }
        }
    });
});
