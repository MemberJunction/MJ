/**
 * The HTML/PDF conversions WebPageContentAction runs, moved into web-content-transforms so they
 * can run on a worker thread (MJ #5510). These pin the output shapes the action has always returned.
 */
import { describe, expect, it, vi } from 'vitest';
import { TransformHtml, TransformPdf, TruncateContent } from '../custom/web/web-content-transforms';

const PAGE = `<!doctype html><html><head>
<title> Renewals </title>
<meta name="description" content="Chapter renewal plan">
<meta property="og:type" content="article">
<link rel="canonical" href="https://example.org/renewals">
</head><body>
<nav>Home | About</nav>
<article><h1>Renewal Plan</h1><p>${'Members renew when chapters engage them early. '.repeat(4)}</p>
<h2>Steps</h2><p>Read <a href="/guide">the guide</a>.</p><img src="/chart.png" alt="Chart"></article>
<script>var x = 1;</script>
</body></html>`;

const html = (
  outputType: string,
  extra: Partial<{ ExtractMainContent: boolean; IncludeMetadata: boolean; MaxLength: number; Url: string }> = {},
) => TransformHtml(PAGE, { OutputType: outputType, ExtractMainContent: false, IncludeMetadata: false, MaxLength: 100_000, ...extra });

/** A one-page PDF (a few hundred bytes) whose page draws `text` in Helvetica, with a correct xref table. */
function minimalPdf(text: string): Uint8Array {
  const stream = `BT /F1 24 Tf 72 72 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

describe('TransformHtml', () => {
  it('converts the page to Markdown', () => {
    const result = html('markdown');
    expect(result).toMatchObject({ detectedType: 'html', outputType: 'markdown', extractMainContent: false });
    expect(result.content).toContain('# Renewal Plan');
    expect(result.content).toContain('## Steps');
    expect(result.content).toContain('[the guide](/guide)');
  });

  it('converts the page to plain text without script contents', () => {
    const content = html('text').content as string;
    expect(content).toContain('Renewal Plan');
    expect(content).not.toContain('var x = 1');
  });

  it('returns html, text, markdown and the heading/link/image structure for json', () => {
    const content = html('json').content as Record<string, unknown>;
    expect(content.markdown).toContain('# Renewal Plan');
    expect(content.structure).toEqual({
      headings: [
        { level: 1, text: 'Renewal Plan' },
        { level: 2, text: 'Steps' },
      ],
      links: [{ url: '/guide', text: 'the guide' }],
      images: [{ src: '/chart.png', alt: 'Chart' }],
    });
  });

  it('extracts title, meta tags and canonical URL as metadata', () => {
    expect(html('html', { IncludeMetadata: true }).metadata).toEqual({
      title: 'Renewals',
      description: 'Chapter renewal plan',
      'og:type': 'article',
      canonical: 'https://example.org/renewals',
    });
  });

  it('keeps only the main content container when asked', () => {
    const content = html('html', { ExtractMainContent: true, Url: 'https://example.org/renewals' }).content as string;
    expect(content).toContain('Renewal Plan');
    expect(content).toContain('Members renew when chapters engage them early.');
    expect(content).not.toContain('Home | About');
  });

  it('truncates to MaxLength with an ellipsis', () => {
    expect(html('markdown', { MaxLength: 10 }).content).toMatch(/^.{10}\.\.\.$/s);
  });

  it('extracts main content on a non-semantic page without <main> or <article> landmarks', () => {
    const nonSemanticPage = `<!doctype html><html><head><title>Q4 Engineering Notes</title></head><body>
      <div class="cookie-banner">Accept all cookies and manage tracking preferences now.</div>
      <div class="top-links"><a href="/a">Home</a> | <a href="/b">Pricing</a> | <a href="/c">Sign In</a></div>
      <div class="layout">
        <div class="entry-body">
          <h1>Q4 Engineering Notes</h1>
          <p>Moving main-content extraction onto synchronous linkedom eliminated event-loop stalls across worker threads while preserving article prose and code blocks cleanly across every deployment environment.</p>
          <p>Benchmarks across seventy real-world web pages confirmed that boilerplate rejection on legacy non-semantic templates rose from sixty percent to over ninety-two percent without requiring per-site selector configuration.</p>
          <p>Unlike full browser DOM implementations, lightweight triple-linked-list DOM parsing keeps median per-page processing around thirty milliseconds and avoids heavy CSS selector allocation overhead under concurrent load.</p>
          <p>Operators who maintain curated documentation sites can still configure explicit include selectors, while autonomous agents fetching arbitrary links immediately receive clean markdown free of repeated banners and sidebars.</p>
        </div>
        <div class="sidebar"><h3>Popular Posts</h3><ul><li><a href="/p1">Subscribe to our newsletter</a></li><li><a href="/p2">Related sponsored links</a></li></ul></div>
      </div>
      <div class="site-footer">Copyright 2026 Example Corp. Privacy Policy.</div>
    </body></html>`;

    const result = TransformHtml(nonSemanticPage, {
      OutputType: 'markdown',
      ExtractMainContent: true,
      IncludeMetadata: false,
      MaxLength: 100_000,
      Url: 'https://engineering.example.org/q4-notes',
    });

    const content = result.content as string;
    expect(content).toContain('Moving main-content extraction onto synchronous linkedom');
    expect(content).toContain('Benchmarks across seventy real-world web pages');
    expect(content).not.toContain('Accept all cookies');
    expect(content).not.toContain('Subscribe to our newsletter');
  });

  it('falls back to the legacy selector cascade when Defuddle yields fewer than 100 trimmed characters on a non-trivial page', () => {
    // Sparse card-grid page where Defuddle has no article paragraphs, while #content holds > 100 chars.
    const sparseGridPage = `<!doctype html><html><head><title>Catalog</title></head><body>
      <nav>Home | Products | Contact</nav>
      <div id="content">
        <div class="card"><h3>Alpha</h3><span>Fast in-memory cache engine for low-latency workloads and distributed sessions.</span></div>
        <div class="card"><h3>Beta</h3><span>Vector search engine with hybrid keyword and semantic indexing across millions of items.</span></div>
        <div class="card"><h3>Gamma</h3><span>Streaming pipeline with deterministic checkpointing and replayable event logs.</span></div>
      </div>
      <footer>Copyright 2026</footer>
    </body></html>`;

    const result = TransformHtml(sparseGridPage, {
      OutputType: 'text',
      ExtractMainContent: true,
      IncludeMetadata: false,
      MaxLength: 100_000,
      Url: 'https://catalog.example.org/products',
    });

    const content = result.content as string;
    expect(content).toContain('Fast in-memory cache engine');
    expect(content).toContain('Vector search engine');
    expect(content).not.toContain('Home | Products | Contact');
  });

  it('preserves raw metadata keys and layers normalized author, published, siteName, and description when ExtractMainContent is true', () => {
    const richPage = `<!doctype html><html><head>
      <title>Release Notes</title>
      <meta name="description" content="Structured summary from meta description">
      <meta property="og:type" content="article">
      <meta property="og:site_name" content="Example Engineering">
      <meta property="article:published_time" content="2026-11-18T14:00:00Z">
      <link rel="canonical" href="https://engineering.example.org/releases/6-3">
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Article',
        author: { '@type': 'Person', name: 'Ada Lovelace' },
        datePublished: '2026-11-17',
        publisher: { '@type': 'Organization', name: 'Fallback Publisher' },
      })}</script>
    </head><body>
      <article><h1>Release Notes</h1><p>${'Detailed release highlights for version 6.3 covering extraction performance and accuracy. '.repeat(4)}</p></article>
    </body></html>`;

    const result = TransformHtml(richPage, {
      OutputType: 'markdown',
      ExtractMainContent: true,
      IncludeMetadata: true,
      MaxLength: 100_000,
      Url: 'https://engineering.example.org/releases/6-3',
    });

    expect(result.metadata).toEqual({
      title: 'Release Notes',
      description: 'Structured summary from meta description',
      'og:type': 'article',
      'og:site_name': 'Example Engineering',
      'article:published_time': '2026-11-18T14:00:00Z',
      canonical: 'https://engineering.example.org/releases/6-3',
      author: 'Ada Lovelace',
      published: '2026-11-18T14:00:00Z',
      siteName: 'Example Engineering',
    });
  });

  it('does not fabricate example.com siteName or placeholder dates when Url and date tags are omitted', () => {
    const undatedPage = `<!doctype html><html><head><title>Plain Essay</title></head><body>
      <article><h1>Plain Essay</h1><p>${'A standalone essay with no date metadata and no source URL passed to the transform. '.repeat(4)}</p></article>
    </body></html>`;

    const result = TransformHtml(undatedPage, {
      OutputType: 'text',
      ExtractMainContent: true,
      IncludeMetadata: true,
      MaxLength: 100_000,
    });

    const meta = result.metadata as Record<string, unknown>;
    expect(meta.title).toBe('Plain Essay');
    expect(meta.siteName).toBeUndefined();
    expect(meta.published).toBeUndefined();
  });

  it('never performs network calls while running Defuddle synchronously', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      TransformHtml(PAGE, {
        OutputType: 'markdown',
        ExtractMainContent: true,
        IncludeMetadata: true,
        MaxLength: 100_000,
        Url: 'https://example.org/renewals',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('TransformPdf', () => {
  it("extracts the page text and the PDF's metadata", async () => {
    const result = await TransformPdf(minimalPdf('Hello renewals'), { OutputType: 'text', IncludeMetadata: true, MaxLength: 100_000 });
    expect(result.detectedType).toBe('pdf');
    expect(result.content).toContain('Hello renewals');
    expect(result.metadata).toMatchObject({ pages: 1 });
  });

  it('returns text, pages and info for json', async () => {
    const result = await TransformPdf(minimalPdf('Hello renewals'), { OutputType: 'json', IncludeMetadata: false, MaxLength: 100_000 });
    expect(result.metadata).toBeUndefined();
    expect(result.content).toMatchObject({ pages: 1 });
    expect((result.content as { text: string }).text).toContain('Hello renewals');
  });

  // pdf.js 1.10 (inside pdf-parse) copies its input with `new input.constructor(input)` and then reads
  // the copy's whole ArrayBuffer, ignoring its byteOffset. A copied Node Buffer can sit in Node's shared
  // allocation pool at a nonzero offset, so a Buffer input misparses ("bad XRef entry") depending on
  // size and Node version. These pin that every input shape parses.
  it('extracts a PDF that arrives as a pooled Buffer', async () => {
    const pooled = Buffer.from(minimalPdf('Hello renewals')); // a few hundred bytes: Node allocates it from its pool
    expect(pooled.byteOffset > 0 || pooled.buffer.byteLength > pooled.byteLength).toBe(true);
    const result = await TransformPdf(pooled, { OutputType: 'text', IncludeMetadata: false, MaxLength: 100_000 });
    expect(result.content).toContain('Hello renewals');
  });

  it('extracts a PDF that is a view into a larger buffer', async () => {
    const pdf = minimalPdf('Hello renewals');
    const backing = new Uint8Array(pdf.length + 4096).fill(0x73);
    backing.set(pdf, 2048);
    const result = await TransformPdf(backing.subarray(2048, 2048 + pdf.length), { OutputType: 'text', IncludeMetadata: false, MaxLength: 100_000 });
    expect(result.content).toContain('Hello renewals');
  });
});

describe('TruncateContent', () => {
  it('leaves short content alone and cuts long content with an ellipsis', () => {
    expect(TruncateContent('abc', 5)).toBe('abc');
    expect(TruncateContent('abcdef', 3)).toBe('abc...');
  });
});
