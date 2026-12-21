import Defuddle from 'defuddle';
import { describe, expect, it, vi } from 'vitest';
import '../index';
import { BaseContentCleaner } from '../generic/BaseContentCleaner';
import { AUTO_HTML_CONTENT_CLEANER_KEY, AutoHtmlContentCleaner } from '../generic/AutoHtmlContentCleaner';
import { ResolveContentCleaner, SuggestCleanerKey } from '../generic/SegmentationResolver';

const cleaner = new AutoHtmlContentCleaner();

const SEMANTIC_PAGE = `<!doctype html>
<html>
<head>
  <title>Quarterly Membership Update</title>
  <style>.banner { color: red; }</style>
  <script>window.__tracking = true;</script>
</head>
<body>
  <nav>Home | Events | Directory | Sign In</nav>
  <header>Association Header Banner</header>
  <main>
    <article>
      <h1>Quarterly Membership Update</h1>
      <p>Annual chapter renewals climbed eighteen percent this quarter after automated onboarding reminders launched across regional chapters.</p>
      <p>Retention gains were strongest among first-year members who completed the welcome checklist within fourteen days of joining.</p>
    </article>
  </main>
  <aside>Related Stories | Subscribe</aside>
  <footer>Copyright 2026 Example Association</footer>
</body>
</html>`;

const NON_SEMANTIC_PAGE = `<!doctype html>
<html>
<head><title>Legacy Forum Thread</title></head>
<body>
  <div class="cookie-notice">Accept all cookies to personalize ads and analytics.</div>
  <div class="top-nav"><a href="/">Home</a> | <a href="/login">Login</a> | <a href="/faq">FAQ</a></div>
  <div class="wrapper">
    <div class="post-container">
      <h1>Migrating legacy search pipelines to hybrid embeddings</h1>
      <p>When a website template omits semantic main or article tags, selector-free extraction isolates the real discussion paragraphs instead of indexing repeated site chrome across every ingested document.</p>
      <p>Removing repeated navigation menus before chunking prevents hundreds of near-identical boilerplate vectors from crowding semantic search results and diluting retrieval relevance for downstream agents.</p>
      <p>Running extraction synchronously inside the content pipeline keeps the BaseContentCleaner contract unchanged while allowing operators to re-clean previously extracted raw HTML without re-fetching remote pages.</p>
      <p>In side-by-side evaluations across seventy multi-category pages, synchronous linkedom parsing delivered five times lower latency than JSDOM with identical recall and boilerplate rejection metrics.</p>
    </div>
    <div class="rail">
      <h3>Trending Threads</h3>
      <ul><li><a href="/t1">Sponsored Webinar</a></li><li><a href="/t2">Newsletter Signup</a></li></ul>
    </div>
  </div>
  <div class="bottom-bar">Terms of Service | Privacy Policy</div>
</body>
</html>`;

describe('AutoHtmlContentCleaner', () => {
    it('registers under AutoHtml and keeps Html as the default suggested cleaner', () => {
        expect(cleaner.Key).toBe(AUTO_HTML_CONTENT_CLEANER_KEY);
        expect(BaseContentCleaner.Resolve('AutoHtml')?.Key).toBe('AutoHtml');
        expect(ResolveContentCleaner('AutoHtml').Key).toBe('AutoHtml');
        expect(SuggestCleanerKey('text/html')).toBe('Html');
    });

    it('cleans semantic HTML synchronously while preserving paragraph breaks and dropping chrome', () => {
        const result = cleaner.Clean({
            Content: SEMANTIC_PAGE,
            MimeType: 'text/html',
            URL: 'https://assoc.example.org/updates/q4',
        });

        expect(result.Success).toBe(true);
        expect(result.CleanerKey).toBe('AutoHtml');
        expect(result.Content).toContain('Annual chapter renewals climbed eighteen percent');
        expect(result.Content).toContain('Retention gains were strongest among first-year members');
        expect(result.Content).toMatch(/regional chapters\.\n\nRetention gains/);
        expect(result.Content).not.toContain('Home | Events | Directory');
        expect(result.Content).not.toContain('Association Header Banner');
        expect(result.Content).not.toContain('Related Stories');
        expect(result.Content).not.toContain('window.__tracking');
        expect(result.CharactersRemoved).toBeGreaterThan(0);
    });

    it('isolates main prose on non-semantic pages without <main> or <article> landmarks', () => {
        const result = cleaner.Clean({
            Content: NON_SEMANTIC_PAGE,
            MimeType: 'text/html',
            URL: 'https://forum.example.org/threads/42',
        });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('selector-free extraction isolates the real discussion paragraphs');
        expect(result.Content).toContain('Removing repeated navigation menus before chunking');
        expect(result.Content).not.toContain('Accept all cookies');
        expect(result.Content).not.toContain('Sponsored Webinar');
    });

    it('handles HTML fragments and valid body-less HTML5 documents lacking <body> tags', () => {
        const fragment = `<div class="post"><h2>Fragment Heading</h2><p>${'Standalone HTML fragment body content for segmenter boundary testing. '.repeat(3)}</p></div>`;
        const fragmentResult = cleaner.Clean({ Content: fragment, MimeType: 'text/html' });
        expect(fragmentResult.Success).toBe(true);
        expect(fragmentResult.Content).toContain('Standalone HTML fragment body content');

        const bodyless = `<html><head><title>Bodyless</title></head><h1>Bodyless Heading</h1><p>${'Bodyless valid HTML5 paragraph without an explicit body element. '.repeat(3)}</p></html>`;
        const bodylessResult = cleaner.Clean({ Content: bodyless, MimeType: 'text/html' });
        expect(bodylessResult.Success).toBe(true);
        expect(bodylessResult.Content).toContain('Bodyless valid HTML5 paragraph');

        const commented = `<!-- <html> --><article><h1>Commented</h1><p>${'Article prose after a commented html tag should remain intact. '.repeat(3)}</p></article>`;
        const commentedResult = cleaner.Clean({ Content: commented, MimeType: 'text/html' });
        expect(commentedResult.Success).toBe(true);
        expect(commentedResult.Content).toContain('Article prose after a commented html tag');

        const scriptWithHtmlLiteral = `<script>const tpl = "<html "; const leaked = "${'script_leak_sentinel '.repeat(8)}";</script><p>${'Cleaner prose following a script containing a literal html tag string. '.repeat(3)}</p>`;
        const scriptResult = cleaner.Clean({ Content: scriptWithHtmlLiteral, MimeType: 'text/html' });
        expect(scriptResult.Success).toBe(true);
        expect(scriptResult.Content).toContain('Cleaner prose following a script containing a literal html tag string.');
        expect(scriptResult.Content).not.toContain('script_leak_sentinel');
    });

    it('falls back to HtmlContentCleaner when Defuddle under-extracts a sparse page below MinContentLength', () => {
        // Defuddle picks the short <article> (< 100 chars), so the MinContentLength guard MUST fire and fall back to HtmlContentCleaner.
        const sparsePage = `<!doctype html><html><head><title>Directory</title></head><body>
          <nav>Home | Directory</nav>
          <article><h1>Redis OSS</h1><p>Fast.</p></article>
          <div class="tiles">
            <div class="card"><span>Alpha Service: Real-time ingestion and schema validation across distributed queues.</span></div>
            <div class="card"><span>Beta Service: Vector storage with deterministic cosine normalization and replayable snapshots.</span></div>
            <div class="card"><span>Gamma Service: Structured segmentation preserving headings and paragraph boundaries.</span></div>
          </div>
          <footer>Copyright 2026</footer>
        </body></html>`;

        const result = cleaner.Clean({
            Content: sparsePage,
            MimeType: 'text/html',
            URL: 'https://directory.example.org/services',
        });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Alpha Service: Real-time ingestion');
        expect(result.Content).toContain('Beta Service: Vector storage');
        expect(result.Content).toContain('Gamma Service: Structured segmentation');
        expect(result.Content).not.toContain('Home | Directory');
        expect(result.Content).not.toContain('Copyright 2026');
    });

    it('skips Defuddle and falls back cleanly within budget on deeply nested and oversized HTML', () => {
        const parseSpy = vi.spyOn(Defuddle.prototype, 'parse');
        try {
            const depth = 1_500;
            const payload = 'Deeply nested HTML text preserved via guarded HtmlContentCleaner fallback. '.repeat(4).trim();
            const deepHtml = `<!doctype html><html><head><title>Deep</title></head><body>${'<div>'.repeat(depth)}<p>${payload}</p>${'</div>'.repeat(depth)}</body></html>`;

            const deepStart = performance.now();
            const deepResult = cleaner.Clean({ Content: deepHtml, MimeType: 'text/html' });
            const deepElapsedMs = performance.now() - deepStart;
            expect(deepElapsedMs).toBeLessThan(500);
            expect(deepResult.Success).toBe(true);
            expect(deepResult.Content).toContain('Deeply nested HTML text preserved');

            const oversizedHtml = `<!doctype html><html><head><title>Oversized</title></head><body><main><p>Oversized cleaner fallback marker preserved.</p><p>${'B'.repeat(5_000_100)}</p></main></body></html>`;
            const sizeResult = cleaner.Clean({ Content: oversizedHtml, MimeType: 'text/html' });
            expect(sizeResult.Success).toBe(true);
            expect(sizeResult.Content).toContain('Oversized cleaner fallback marker preserved.');
            expect(parseSpy).not.toHaveBeenCalled();
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('falls back to HtmlContentCleaner within budget when Defuddle hits the synchronous execution time cap', () => {
        const payload = 'Flat cleaner payload text that must be returned via fallback after Defuddle times out. '.repeat(4).trim();
        const slowFlatHtml = `<!doctype html><html><head><title>Slow Flat</title></head><body><p>${payload}</p>${'<img src=a.png>'.repeat(12_000)}</body></html>`;

        const start = performance.now();
        const result = cleaner.Clean({ Content: slowFlatHtml, MimeType: 'text/html' });
        const elapsedMs = performance.now() - start;

        expect(elapsedMs).toBeLessThan(5_000);
        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Flat cleaner payload text that must be returned via fallback');
    }, 15_000);

    it('delegates to HtmlContentCleaner when explicit IncludeSelectors are configured', () => {
        // Put a long <article> alongside a smaller target div so Defuddle would keep <article> and drop .custom-only.
        const pageWithArticleAndCustom = `<!doctype html><html><head><title>Mixed</title></head><body>
          <article><h1>Primary Story</h1><p>${'Long primary article prose that Defuddle would always pick if IncludeSelectors were ignored. '.repeat(5)}</p></article>
          <div class="custom-only"><p>Only this custom block should survive when IncludeSelectors targets it.</p></div>
        </body></html>`;

        const result = cleaner.Clean({
            Content: pageWithArticleAndCustom,
            MimeType: 'text/html',
            Options: { IncludeSelectors: ['.custom-only'] },
        });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Only this custom block should survive');
        expect(result.Content).not.toContain('Long primary article prose');
    });

    it('applies ExcludeSelectors and IncludeImageAltText options', () => {
        const pageWithImage = `<!doctype html><html><head><title>Report</title></head><body>
          <article>
            <h1>Annual Metrics</h1>
            <p>${'Detailed analysis of annual revenue and member engagement across chapters. '.repeat(3)}</p>
            <div class="promo-callout">Limited time upgrade offer</div>
            <img src="/chart.png" alt="Quarterly growth bar chart" />
          </article>
        </body></html>`;

        const result = cleaner.Clean({
            Content: pageWithImage,
            MimeType: 'text/html',
            Options: { ExcludeSelectors: ['.promo-callout'], IncludeImageAltText: true },
        });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Detailed analysis of annual revenue');
        expect(result.Content).toContain('Quarterly growth bar chart');
        expect(result.Content).not.toContain('Limited time upgrade offer');
    });

    it('falls back to original content with a warning when input is nothing but chrome', () => {
        const allChrome = '<body><nav>Home</nav><footer>Copyright</footer></body>';
        const result = cleaner.Clean({ Content: allChrome, MimeType: 'text/html' });

        expect(result.Success).toBe(true);
        expect(result.Content.length).toBeGreaterThan(0);
        expect(result.Warnings.join(' ')).toContain('falling back to the original');
    });

    it('never performs network requests even when URL is provided', () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        try {
            cleaner.Clean({
                Content: SEMANTIC_PAGE,
                MimeType: 'text/html',
                URL: 'https://assoc.example.org/updates/q4',
            });
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
    });
});
