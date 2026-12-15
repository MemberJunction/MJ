/**
 * @fileoverview The CPU-heavy half of {@link WebPageContentAction}: turning fetched HTML and PDF
 * bytes into text, Markdown and metadata. DOM parsing, Defuddle extraction, Turndown and
 * pdf-parse are synchronous, and on real pages they block the thread they run on (MJ #5510).
 * These functions have no MemberJunction imports (other than `@memberjunction/document-parsing`)
 * so the same code runs on the worker thread {@link WebContentWorkerHost} owns, or in-process
 * when no worker is available.
 *
 * Security note: `defuddle` (`>= 0.19.1`, past CVE-2026-61824 / CVE-2026-30830) is run strictly
 * synchronously with `useAsync: false` (zero network requests). When `OutputType` is `'html'`,
 * returned HTML is untrusted third-party markup and must be sanitized before browser rendering.
 *
 * @module @memberjunction/core-actions
 */

import Defuddle from 'defuddle';
import type { DefuddleResponse } from 'defuddle';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { ParsePdf } from '@memberjunction/document-parsing';

/** Minimum trimmed characters required to accept extracted main content before falling back to the selector cascade (matches MJ #6995). */
const MIN_MAIN_CONTENT_CHARS = 100; // Matches existing extractMainContent selector threshold and #6995 sparse-page fallback

/** Default synthetic base URL used for linkedom DOM properties when the caller did not supply an HTTP(S) URL. */
const SYNTHETIC_BASE_URL = 'https://example.com/';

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
 * When `ExtractMainContent` is `true`, uses synchronous `defuddle` backed by `linkedom` (with
 * zero network calls) and falls back to the legacy CSS selector cascade if Defuddle throws,
 * returns empty output, or yields fewer than 100 trimmed characters on a non-trivial body.
 * When `OutputType` is `'html'`, the returned HTML is untrusted and must not be rendered
 * unsanitized in a browser.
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
  if (extractMain) {
    const extracted = extractMainContentWithDefuddle(html, includeMetadata, sourceUrl);
    contentHtml = extracted.contentHtml;
    if (includeMetadata) {
      result.metadata = extracted.metadata;
    }
  } else {
    if (includeMetadata) {
      result.metadata = extractRawHtmlMetadataFromHtml(html);
    }
    contentHtml = html;
  }

  let content: string;
  if (outputType === 'markdown') {
    content = GetTurndown().turndown(contentHtml);
  } else if (outputType === 'text') {
    content = HtmlToText(contentHtml);
  } else if (outputType === 'json') {
    const doc = parseLinkedomDocument(contentHtml);
    result.content = {
      html: TruncateContent(contentHtml, maxLength),
      text: TruncateContent(HtmlToText(contentHtml), maxLength),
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

/** Plain text, without scripts or styles. */
export function HtmlToText(html: string): string {
  const doc = parseLinkedomDocument(html);
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  return doc.body?.textContent || '';
}

/**
 * Ensure HTML fragments have an enclosing `<html><body>...</body></html>` wrapper when parsed by
 * `linkedom` so `document.documentElement` and `document.body` always exist.
 */
function ensureHtmlDocument(html: string): string {
  if (/<html[\s>]/i.test(html)) {
    return html;
  }
  return `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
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
    // Ignore malformed URLs and fall back to synthetic base URL
  }
  return null;
}

/** Parse HTML with `linkedom` and apply the URL, `styleSheets`, and `getComputedStyle` shims required by Defuddle. */
function parseLinkedomDocument(html: string, pageUrl?: string): Document {
  const { document: doc } = parseHTML(ensureHtmlDocument(html));
  const effectiveUrl = pageUrl ?? SYNTHETIC_BASE_URL;
  for (const prop of ['URL', 'baseURI', 'documentURI'] as const) {
    if (!doc[prop] || doc[prop] === 'about:blank') {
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

/** Trim an optional string to a non-empty value or `undefined`. */
function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Title, meta tags and canonical URL from an HTML string (preserves exact legacy output shape). */
function extractRawHtmlMetadataFromHtml(html: string): Record<string, unknown> {
  return extractRawHtmlMetadata(parseLinkedomDocument(html));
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
 * Run synchronous Defuddle on a single `linkedom` document (zero network calls) and fall back to
 * the legacy selector cascade if Defuddle throws, returns empty HTML, or yields fewer than
 * {@link MIN_MAIN_CONTENT_CHARS} trimmed characters on a non-trivial body.
 */
function extractMainContentWithDefuddle(
  html: string,
  includeMetadata: boolean,
  sourceUrl?: string,
): { contentHtml: string; metadata?: Record<string, unknown> } {
  const explicitUrl = normalizeHttpUrl(sourceUrl);
  const doc = parseLinkedomDocument(html, explicitUrl ?? undefined);

  // Capture raw + structured metadata and raw body size before Defuddle mutates the document.
  const rawMetadata = includeMetadata ? extractRawHtmlMetadata(doc) : undefined;
  const structuredMeta = includeMetadata && rawMetadata ? extractStructuredMetadata(doc, rawMetadata) : undefined;
  const rawBodyTextLength = measureVisibleTextLength(doc);

  let defuddleResult: DefuddleResponse | null = null;
  try {
    defuddleResult = new Defuddle(doc, {
      ...(explicitUrl ? { url: explicitUrl } : {}),
      useAsync: false,
    }).parse();
  } catch {
    defuddleResult = null;
  }

  let contentHtml: string | null = null;
  if (defuddleResult && typeof defuddleResult.content === 'string' && defuddleResult.content.trim().length > 0) {
    const extractedTextLength = HtmlToText(defuddleResult.content).trim().length;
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
    return { contentHtml };
  }

  const metadata = mergeEnrichedMetadata(rawMetadata, structuredMeta, defuddleResult, explicitUrl !== null);
  return { contentHtml, metadata };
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
  hasExplicitUrl: boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...rawMetadata };

  const author = structured.author ?? nonEmptyString(defuddleResult?.author);
  const published = structured.published ?? nonEmptyString(defuddleResult?.published);
  const rawDefuddleSite = nonEmptyString(defuddleResult?.site);
  const defuddleSite = !hasExplicitUrl && rawDefuddleSite === 'example.com' ? undefined : rawDefuddleSite;
  const siteName = structured.siteName ?? defuddleSite;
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

/** Legacy selector cascade fallback when Defuddle fails or under-extracts a sparse page. */
function extractMainContentFallback(html: string): string {
  const doc = parseLinkedomDocument(html);

  doc.querySelectorAll('script, style, nav, header, footer, aside').forEach((el) => el.remove());

  for (const selector of LEGACY_MAIN_SELECTORS) {
    const element = doc.querySelector(selector);
    if (element && element.textContent && element.textContent.trim().length > MIN_MAIN_CONTENT_CHARS) {
      return element.innerHTML;
    }
  }

  const body = doc.querySelector('body');
  return body ? body.innerHTML : html;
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
