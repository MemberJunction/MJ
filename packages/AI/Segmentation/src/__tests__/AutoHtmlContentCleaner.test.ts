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

    it('handles HTML fragments lacking <html> or <body> tags', () => {
        const fragment = `<div class="post"><h2>Fragment Heading</h2><p>${'Standalone HTML fragment body content for segmenter boundary testing. '.repeat(3)}</p></div>`;
        const result = cleaner.Clean({ Content: fragment, MimeType: 'text/html' });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Standalone HTML fragment body content');
    });

    it('falls back to HtmlContentCleaner when Defuddle under-extracts a sparse page below MinContentLength', () => {
        const sparsePage = `<!doctype html><html><head><title>Directory</title></head><body>
          <nav>Home | Directory</nav>
          <div class="cards">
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
        expect(result.Content).toContain('Alpha Service');
        expect(result.Content).toContain('Beta Service');
        expect(result.Content).not.toContain('Home | Directory');
        expect(result.Content).not.toContain('Copyright 2026');
    });

    it('delegates to HtmlContentCleaner when explicit IncludeSelectors are configured', () => {
        const result = cleaner.Clean({
            Content: NON_SEMANTIC_PAGE,
            MimeType: 'text/html',
            Options: { IncludeSelectors: ['.post-container'] },
        });

        expect(result.Success).toBe(true);
        expect(result.Content).toContain('Migrating legacy search pipelines');
        expect(result.Content).not.toContain('Accept all cookies');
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
