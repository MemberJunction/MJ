/**
 * @fileoverview The CPU-heavy half of {@link WebPageContentAction}: turning fetched HTML and PDF
 * bytes into text, Markdown and metadata. DOM parsing, Defuddle extraction, Turndown and
 * pdf-parse are synchronous, and on real pages they block the thread they run on (MJ #5510).
 * These functions have no MemberJunction imports (other than `@memberjunction/document-parsing`)
 * so the same code runs on the worker thread {@link WebContentWorkerHost} owns, or in-process
 * when no worker is available.
 *
 * Security note: `defuddle` (`>= 0.19.1`, past CVE-2026-61824 / CVE-2026-30830) is run strictly
 * synchronously with `useAsync: false` (zero network requests) and is guarded by linear DOM-depth
 * and HTML-size pre-checks plus a V8 `node:vm` execution time cap. When `OutputType` is `'html'`,
 * returned HTML is untrusted third-party markup and must be sanitized before browser rendering.
 *
 * @module @memberjunction/core-actions
 */

import { createContext, Script } from 'node:vm';
import Defuddle from 'defuddle';
import type { DefuddleResponse } from 'defuddle';
import { JSDOM } from 'jsdom';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { ParsePdf } from '@memberjunction/document-parsing';

/** Minimum trimmed characters required to accept extracted main content before falling back to the selector cascade (matches MJ #6995). */
const MIN_MAIN_CONTENT_CHARS = 100; // Matches existing extractMainContent selector threshold and #6995 sparse-page fallback

/** Maximum HTML character length sent to Defuddle before falling back to the legacy selector path (MJ #7828). */
const MAX_DEFUDDLE_HTML_CHARS = 5_000_000; // 5 MB cap clears real 2 MB technical reference pages while bounding synchronous Defuddle work on huge HTML inputs

/** Maximum element nesting depth sent to Defuddle before falling back to the legacy selector path (MJ #7828). */
const MAX_DEFUDDLE_DOM_DEPTH = 256; // Bounds Defuddle quadratic tree traversal on deeply nested crafted markup

/** Maximum synchronous execution time allowed for a single Defuddle parse before falling back (MJ #7828). */
const MAX_DEFUDDLE_PARSE_MS = 2_000; // 2 s cap interrupts slow Defuddle parses (>2.7x above slowest 731 ms corpus page)

const defuddleTimeoutScript = new Script('run()');

/** Run synchronous `work` under a V8 `vm` execution timeout so slow Defuddle parses throw and fall back cleanly. */
function runWithTimeLimit<T>(work: () => T, timeoutMs: number): T {
  const box: { value?: T } = {};
  defuddleTimeoutScript.runInContext(
    createContext({
      run: () => {
        box.value = work();
      },
    }),
    { timeout: timeoutMs },
  );
  return box.value as T;
}

/** Selectors tried in order when falling back from Defuddle to the legacy container heuristic. */
const LEGACY_MAIN_SELECTORS = ['main', 'article', '[role="main"]', '.content', '#content', '.post', '.article'] as const;

/** What to produce from an HTML page. */
export interface HtmlTransformOptions {
  OutputType: string;
  ExtractMainContent: boolean;
  IncludeMetadata: boolean;
  MaxLength: number;
  /** Optional source page URL for relative-link resolution and site-aware main-content extraction. */
  Url?: string;
}

/** What to produce from a PDF. */
export interface PdfTransformOptions {
  OutputType: string;
  IncludeMetadata: boolean;
  MaxLength: number;
}

/** Normalized metadata extracted from structured tags or Defuddle heuristics. */
interface StructuredPageMetadata {
  author?: string;
  published?: string;
  siteName?: string;
  description?: string;
}

/** Internal result from the `ExtractMainContent: true` branch. */
interface DefuddleExtractionOutcome {
  contentHtml: string;
  metadata?: Record<string, unknown>;
  /** True when the depth/size pre-guard tripped so downstream text/structure conversion uses linkedom safely. */
  guardedFallback: boolean;
}

let turndownService: TurndownService | null = null;

/** The shared HTML-to-Markdown converter, configured the way the action always has. */
export function GetTurndown(): TurndownService {
  if (!turndownService) {
    turndownService = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      emDelimiter: '*',
    });
  }
  return turndownService;
}

/** Truncates content to the given length, marking the cut with an ellipsis. */
export function TruncateContent(content: string, maxLength: number): string {
  if (content.length <= maxLength) {
    return content;
  }
  return content.substring(0, maxLength) + '...';
}

/**
 * Converts an HTML page into the requested output, the shape `processHtml` has always returned.
 *
 * When `ExtractMainContent` is `false`, preserves exact legacy JSDOM parsing behavior for
 * metadata, text, markdown, and JSON structure. When `ExtractMainContent` is `true`, uses
 * synchronous `defuddle` backed by `linkedom` (zero network calls, bounded by HTML-size and
 * DOM-depth pre-guards) and falls back to the legacy CSS selector cascade if a guard trips,
 * Defuddle throws, returns empty HTML, or yields fewer than 100 trimmed characters on a
 * non-trivial body. When `OutputType` is `'html'`, returned HTML is untrusted third-party
 * markup and must not be rendered unsanitized in a browser.
 */
export function TransformHtml(html: string, options: HtmlTransformOptions): Record<string, unknown> {
  const {
    OutputType: outputType,
    ExtractMainContent: extractMain,
    IncludeMetadata: includeMetadata,
    MaxLength: maxLength,
    Url: sourceUrl,
  } = options;
  const result: Record<string, unknown> = {
    detectedType: 'html',
    outputType,
    extractMainContent: extractMain,
  };

  let contentHtml: string;
  let useGuardedTextPath = false;
  if (extractMain) {
    const extracted = extractMainContentWithDefuddle(html, includeMetadata, sourceUrl);
    contentHtml = extracted.contentHtml;
    useGuardedTextPath = extracted.guardedFallback;
    if (includeMetadata) {
      result.metadata = extracted.metadata;
    }
  } else {
    if (includeMetadata) {
      result.metadata = extractHtmlMetadataJsdom(html);
    }
    contentHtml = html;
  }

  let content: string;
  if (outputType === 'markdown') {
    content = GetTurndown().turndown(contentHtml);
  } else if (outputType === 'text') {
    content = useGuardedTextPath ? htmlToTextLinkedom(contentHtml) : HtmlToText(contentHtml);
  } else if (outputType === 'json') {
    const doc = useGuardedTextPath ? parseLinkedomDocument(contentHtml) : new JSDOM(contentHtml).window.document;
    const textContent = useGuardedTextPath ? htmlToTextLinkedom(contentHtml) : HtmlToText(contentHtml);
    result.content = {
      html: TruncateContent(contentHtml, maxLength),
      text: TruncateContent(textContent, maxLength),
      markdown: TruncateContent(GetTurndown().turndown(contentHtml), maxLength),
      structure: extractStructure(doc),
    };
    return result;
  } else {
    content = contentHtml;
  }

  result.content = TruncateContent(content, maxLength);
  return result;
}

/** Extracts a PDF's text and metadata, the shape `processPdf` has always returned. */
export async function TransformPdf(data: Uint8Array, options: PdfTransformOptions): Promise<Record<string, unknown>> {
  const { OutputType: outputType, IncludeMetadata: includeMetadata, MaxLength: maxLength } = options;
  const pdfData = await ParsePdf(data);

  const result: Record<string, unknown> = {
    detectedType: 'pdf',
    outputType,
  };

  if (includeMetadata) {
    result.metadata = {
      pages: pdfData.Pages,
      info: pdfData.Info,
      version: pdfData.Version,
    };
  }

  const text = pdfData.Text || '';

  if (outputType === 'json') {
    result.content = {
      text: TruncateContent(text, maxLength),
      pages: pdfData.Pages,
      metadata: pdfData.Info,
    };
  } else {
    result.content = TruncateContent(text, maxLength);
  }

  return result;
}

/** Plain text, without scripts or styles (preserves exact HTML5 JSDOM parsing semantics). */
export function HtmlToText(html: string): string {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  return doc.body.textContent || '';
}

/** Plain text extraction using body-safe `linkedom` (used for internal length checks and depth-guarded fallbacks). */
function htmlToTextLinkedom(html: string): string {
  const doc = parseLinkedomDocument(html);
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  return doc.body?.textContent || '';
}

/** Title, meta tags and canonical URL using legacy JSDOM (exact parity for `ExtractMainContent: false`). */
function extractHtmlMetadataJsdom(html: string): Record<string, unknown> {
  const dom = new JSDOM(html);
  return extractRawHtmlMetadata(dom.window.document);
}

/** Strip HTML comments linearly before checking for explicit root tags so commented tags don't fool fragment detection. */
function stripHtmlComments(html: string): string {
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const start = html.indexOf('<!--', pos);
    if (start === -1) {
      out += html.slice(pos);
      break;
    }
    out += html.slice(pos, start);
    const end = html.indexOf('-->', start + 4);
    if (end === -1) {
      break;
    }
    pos = end + 3;
  }
  return out;
}

/**
 * Ensure HTML fragments have an enclosing `<html>...</html>` wrapper when parsed by `linkedom`
 * so `document.documentElement` always exists and standalone `<head>`/`<body>` inputs stay intact.
 * Checks only the first tag (after comments and optional DOCTYPE) so `<html` inside `<script>`
 * strings never tricks fragment detection.
 */
function ensureHtmlDocument(html: string): string {
  const leading = stripHtmlComments(html)
    .trimStart()
    .replace(/^<!doctype\b[^>]*>/i, '')
    .trimStart();
  if (/^<html[\s>]/i.test(leading)) {
    return html;
  }
  if (/^<(?:head|body)[\s>]/i.test(leading)) {
    return `<!DOCTYPE html><html>${html}</html>`;
  }
  return `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
}

/**
 * Normalize a `linkedom` document so `doc.body` exists and owns any stray non-`<head>` children
 * placed directly under `<html>` (e.g., valid HTML5 pages omitting `<body>` or trailing markup after `</body>`).
 */
function ensureDocumentBody(doc: Document): void {
  const root = doc.documentElement;
  if (!root) {
    return;
  }
  let body = doc.body;
  if (!body) {
    body = doc.createElement('body');
    root.appendChild(body);
  }
  for (const child of Array.from(root.childNodes)) {
    if (child === body) {
      continue;
    }
    if (child.nodeType === 1 && (child as Element).tagName.toUpperCase() === 'HEAD') {
      continue;
    }
    if (child.nodeType === 3 && !child.textContent?.trim()) {
      continue;
    }
    body.appendChild(child);
  }
}

/** Normalize an optional caller URL to a valid HTTP(S) URL string, or `null` when absent/invalid. */
function normalizeHttpUrl(rawUrl?: string): string | null {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Ignore malformed URLs
  }
  return null;
}

/**
 * Parse HTML with `linkedom`, ensure `doc.body` exists for body-less HTML5 documents, and apply
 * the URL (`about:blank` when no source URL is supplied so relative links never acquire a
 * synthetic hostname), `styleSheets`, and `getComputedStyle` shims required by Defuddle.
 */
function parseLinkedomDocument(html: string, pageUrl?: string): Document {
  const { document: doc } = parseHTML(ensureHtmlDocument(html));
  ensureDocumentBody(doc);
  const effectiveUrl = pageUrl ?? 'about:blank';
  for (const prop of ['URL', 'baseURI', 'documentURI'] as const) {
    if (!doc[prop] || (pageUrl && doc[prop] === 'about:blank')) {
      try {
        Object.defineProperty(doc, prop, { value: effectiveUrl, configurable: true });
      } catch {
        // Ignore non-configurable properties
      }
    }
  }
  if (!doc.styleSheets) {
    try {
      Object.defineProperty(doc, 'styleSheets', { value: [], configurable: true });
    } catch {
      // Ignore read-only properties
    }
  }
  const view = doc.defaultView;
  if (view && typeof view.getComputedStyle !== 'function') {
    try {
      Object.defineProperty(view, 'getComputedStyle', {
        value: () => ({ display: '' }),
        configurable: true,
      });
    } catch {
      // Ignore read-only properties
    }
  }
  return doc;
}

/** Iteratively checks whether any element in `root` exceeds `maxDepth` (linear O(nodes), zero recursion). */
function exceedsMaxDomDepth(root: Element | null, maxDepth: number): boolean {
  if (!root) {
    return false;
  }
  const stack: Array<{ node: Element; depth: number }> = [{ node: root, depth: 1 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      break;
    }
    if (current.depth > maxDepth) {
      return true;
    }
    const children = current.node.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], depth: current.depth + 1 });
    }
  }
  return false;
}

/** Trim an optional string to a non-empty value or `undefined`. */
function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Escape plain text for safe inclusion in a minimal HTML `<p>` wrapper on depth-guarded fallback. */
function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Title, meta tags and canonical URL from an already-parsed Document. */
function extractRawHtmlMetadata(doc: Document): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};

  const title = doc.querySelector('title');
  if (title) {
    metadata.title = title.textContent?.trim();
  }

  const metas = doc.querySelectorAll('meta');
  metas.forEach((meta) => {
    const name = meta.getAttribute('name') || meta.getAttribute('property');
    const content = meta.getAttribute('content');
    if (name && content) {
      metadata[name] = content;
    }
  });

  const canonical = doc.querySelector('link[rel="canonical"]');
  if (canonical) {
    metadata.canonical = canonical.getAttribute('href');
  }

  return metadata;
}

/** Read author, published date, siteName, and description from structured meta tags, OpenGraph, `<time>`, and JSON-LD. */
function extractStructuredMetadata(doc: Document, rawMeta: Record<string, unknown>): StructuredPageMetadata {
  const jsonLd = extractJsonLdMetadata(doc);

  const author =
    nonEmptyString(rawMeta['author']) ??
    nonEmptyString(rawMeta['article:author']) ??
    nonEmptyString(rawMeta['dc.creator']) ??
    nonEmptyString(rawMeta['DC.creator']) ??
    jsonLd.author;

  const timeDatetime = nonEmptyString(doc.querySelector('article time[datetime], main time[datetime], time[datetime]')?.getAttribute('datetime'));
  const published =
    nonEmptyString(rawMeta['article:published_time']) ??
    nonEmptyString(rawMeta['og:published_time']) ??
    nonEmptyString(rawMeta['pubdate']) ??
    nonEmptyString(rawMeta['publish-date']) ??
    nonEmptyString(rawMeta['date']) ??
    nonEmptyString(rawMeta['dc.date']) ??
    jsonLd.published ??
    timeDatetime;

  const siteName =
    nonEmptyString(rawMeta['og:site_name']) ??
    nonEmptyString(rawMeta['application-name']) ??
    jsonLd.siteName;

  const description =
    nonEmptyString(rawMeta['description']) ??
    nonEmptyString(rawMeta['og:description']) ??
    nonEmptyString(rawMeta['twitter:description']) ??
    jsonLd.description;

  return { author, published, siteName, description };
}

/** Extract author, datePublished, publisher.name, and description from JSON-LD `<script type="application/ld+json">` blocks. */
function extractJsonLdMetadata(doc: Document): StructuredPageMetadata {
  const out: StructuredPageMetadata = {};
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
  for (const script of Array.from(scripts)) {
    const text = script.textContent?.trim();
    if (!text) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      collectJsonLdFields(parsed, out);
    } catch {
      // Ignore malformed JSON-LD blocks on third-party pages
    }
  }
  return out;
}

/** Recursively scan a parsed JSON-LD object/graph for author, datePublished, publisher.name, and description. */
function collectJsonLdFields(node: unknown, out: StructuredPageMetadata): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectJsonLdFields(item, out);
    }
    return;
  }
  const rec = node as Record<string, unknown>;
  if (!out.author && rec.author != null) {
    out.author = extractJsonLdAuthorName(rec.author);
  }
  if (!out.published) {
    out.published = nonEmptyString(rec.datePublished);
  }
  if (!out.siteName && rec.publisher && typeof rec.publisher === 'object' && !Array.isArray(rec.publisher)) {
    out.siteName = nonEmptyString((rec.publisher as Record<string, unknown>).name);
  }
  if (!out.description) {
    out.description = nonEmptyString(rec.description);
  }
  if (Array.isArray(rec['@graph'])) {
    collectJsonLdFields(rec['@graph'], out);
  }
}

/** Extract a display author name from JSON-LD `author` (string, object with `name`, or array of either). */
function extractJsonLdAuthorName(author: unknown): string | undefined {
  if (typeof author === 'string') {
    return nonEmptyString(author);
  }
  if (Array.isArray(author)) {
    const names = author
      .map((entry) => extractJsonLdAuthorName(entry))
      .filter((name): name is string => Boolean(name));
    return names.length > 0 ? names.join(', ') : undefined;
  }
  if (author && typeof author === 'object') {
    return nonEmptyString((author as Record<string, unknown>).name);
  }
  return undefined;
}

/**
 * Run synchronous Defuddle on a single `linkedom` document (zero network calls) guarded by
 * HTML-size and DOM-depth pre-checks, falling back to the legacy selector cascade when a guard
 * trips, Defuddle throws, returns empty HTML, or yields fewer than {@link MIN_MAIN_CONTENT_CHARS}
 * trimmed characters on a non-trivial body.
 */
function extractMainContentWithDefuddle(
  html: string,
  includeMetadata: boolean,
  sourceUrl?: string,
): DefuddleExtractionOutcome {
  const explicitUrl = normalizeHttpUrl(sourceUrl);

  // Guard 1: skip Defuddle on oversized HTML inputs.
  if (html.length > MAX_DEFUDDLE_HTML_CHARS) {
    const doc = parseLinkedomDocument(html, explicitUrl ?? undefined);
    const rawMetadata = includeMetadata ? extractRawHtmlMetadata(doc) : undefined;
    const structuredMeta = includeMetadata && rawMetadata ? extractStructuredMetadata(doc, rawMetadata) : undefined;
    const contentHtml = extractMainContentFallbackFromDoc(doc, true);
    const metadata = includeMetadata && rawMetadata && structuredMeta
      ? mergeEnrichedMetadata(rawMetadata, structuredMeta, null)
      : undefined;
    return { contentHtml, metadata, guardedFallback: true };
  }

  const doc = parseLinkedomDocument(html, explicitUrl ?? undefined);

  // Capture raw + structured metadata before Defuddle mutates the document.
  const rawMetadata = includeMetadata ? extractRawHtmlMetadata(doc) : undefined;
  const structuredMeta = includeMetadata && rawMetadata ? extractStructuredMetadata(doc, rawMetadata) : undefined;

  // Guard 2: skip Defuddle when element nesting exceeds MAX_DEFUDDLE_DOM_DEPTH (O(nodes), iterative).
  if (exceedsMaxDomDepth(doc.documentElement, MAX_DEFUDDLE_DOM_DEPTH)) {
    const contentHtml = extractMainContentFallbackFromDoc(doc, true);
    const metadata = includeMetadata && rawMetadata && structuredMeta
      ? mergeEnrichedMetadata(rawMetadata, structuredMeta, null)
      : undefined;
    return { contentHtml, metadata, guardedFallback: true };
  }

  const rawBodyTextLength = measureVisibleTextLength(doc);

  let defuddleResult: DefuddleResponse | null = null;
  try {
    defuddleResult = runWithTimeLimit(
      () =>
        new Defuddle(doc, {
          ...(explicitUrl ? { url: explicitUrl } : {}),
          useAsync: false,
        }).parse(),
      MAX_DEFUDDLE_PARSE_MS,
    );
  } catch {
    defuddleResult = null;
  }

  let contentHtml: string | null = null;
  if (defuddleResult && typeof defuddleResult.content === 'string' && defuddleResult.content.trim().length > 0) {
    const extractedTextLength = htmlToTextLinkedom(defuddleResult.content).trim().length;
    const meetsMinLength =
      extractedTextLength >= MIN_MAIN_CONTENT_CHARS ||
      (rawBodyTextLength < MIN_MAIN_CONTENT_CHARS && extractedTextLength > 0);
    if (meetsMinLength) {
      contentHtml = defuddleResult.content;
    }
  }

  if (contentHtml === null) {
    contentHtml = extractMainContentFallback(html);
  }

  if (!includeMetadata || !rawMetadata || !structuredMeta) {
    return { contentHtml, guardedFallback: false };
  }

  const metadata = mergeEnrichedMetadata(rawMetadata, structuredMeta, defuddleResult);
  return { contentHtml, metadata, guardedFallback: false };
}

/** Measure trimmed visible text length on a document without mutating it (excludes script/style/noscript). */
function measureVisibleTextLength(doc: Document): number {
  const body = doc.body;
  if (!body) {
    return 0;
  }
  const clone = body.cloneNode(true) as Element;
  clone.querySelectorAll('script, style, noscript').forEach((el) => el.remove());
  return (clone.textContent || '').replace(/\s+/g, ' ').trim().length;
}

/**
 * Layer normalized `author`, `published`, `siteName`, and `description` onto raw HTML metadata,
 * preferring structured `<meta>`/OpenGraph/JSON-LD over Defuddle heuristics and never dropping raw keys.
 */
function mergeEnrichedMetadata(
  rawMetadata: Record<string, unknown>,
  structured: StructuredPageMetadata,
  defuddleResult: DefuddleResponse | null,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...rawMetadata };

  const author = structured.author ?? nonEmptyString(defuddleResult?.author);
  const published = structured.published ?? nonEmptyString(defuddleResult?.published);
  const siteName = structured.siteName ?? nonEmptyString(defuddleResult?.site);
  const description = structured.description ?? nonEmptyString(defuddleResult?.description);

  if (author) {
    merged.author = author;
  }
  if (published) {
    merged.published = published;
  }
  if (siteName) {
    merged.siteName = siteName;
  }
  if (description && !nonEmptyString(merged.description)) {
    merged.description = description;
  }
  if (!nonEmptyString(merged.title)) {
    const defuddleTitle = nonEmptyString(defuddleResult?.title);
    if (defuddleTitle) {
      merged.title = defuddleTitle;
    }
  }

  return merged;
}

/** Legacy selector cascade fallback when Defuddle fails, times out, or under-extracts a sparse page (uses JSDOM for full HTML5 parity, including unclosed `<head>` with no `<body>`). */
function extractMainContentFallback(html: string): string {
  const doc = new JSDOM(html).window.document;
  return extractMainContentFallbackFromDoc(doc, false);
}

/**
 * Run the legacy selector cascade on a parsed `linkedom` document. When `flattenDeepTree` is true
 * (depth/size guard tripped), collapses deeply nested markup to flat `<p>` text so downstream
 * Turndown / JSDOM steps cannot stall or overflow the call stack either.
 */
function extractMainContentFallbackFromDoc(doc: Document, flattenDeepTree: boolean): string {
  doc.querySelectorAll('script, style, nav, header, footer, aside').forEach((el) => el.remove());

  let target: Element | null = null;
  for (const selector of LEGACY_MAIN_SELECTORS) {
    const element = doc.querySelector(selector);
    if (element && element.textContent && element.textContent.trim().length > MIN_MAIN_CONTENT_CHARS) {
      target = element;
      break;
    }
  }
  if (!target) {
    target = doc.body ?? doc.documentElement;
  }
  if (!target) {
    return '';
  }

  if (flattenDeepTree && exceedsMaxDomDepth(target, MAX_DEFUDDLE_DOM_DEPTH)) {
    const flatText = (target.textContent || '').replace(/\s+/g, ' ').trim();
    return flatText.length > 0 ? `<p>${escapeHtmlText(flatText)}</p>` : '';
  }

  return target.innerHTML;
}

/** Headings, links and images. */
function extractStructure(doc: Document): Record<string, unknown> {
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((h) => ({
    level: parseInt(h.tagName[1], 10),
    text: h.textContent?.trim() || '',
  }));
  const links = Array.from(doc.querySelectorAll('a[href]')).map((a) => ({
    url: a.getAttribute('href'),
    text: a.textContent?.trim() || '',
  }));
  const images = Array.from(doc.querySelectorAll('img[src]')).map((img) => ({
    src: img.getAttribute('src'),
    alt: img.getAttribute('alt') || '',
  }));
  return { headings, links, images };
}
