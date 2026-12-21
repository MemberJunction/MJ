/**
 * @fileoverview Selector-free HTML content cleaner backed by synchronous `defuddle` + `linkedom`.
 *
 * Opt-in counterpart to {@link HtmlContentCleaner} (`'Html'`): ideal for untuned web sources
 * without per-site `IncludeSelectors` or semantic `<main>`/`<article>` landmarks (MJ #6995 / #7826).
 * Preserves {@link BaseContentCleaner.CleanCore}'s 100% synchronous contract, performs zero
 * network calls (`useAsync: false`), and bounds Defuddle work with HTML-size and iterative
 * DOM-depth pre-guards plus a V8 `node:vm` execution time cap.
 *
 * @module @memberjunction/ai-segmentation
 */

import { createContext, Script } from 'node:vm';
import * as cheerio from 'cheerio';
import Defuddle from 'defuddle';
import { parseHTML } from 'linkedom';
import { RegisterClass } from '@memberjunction/global';
import { BaseContentCleaner, ContentCleaningParams } from './BaseContentCleaner';
import { HtmlContentCleaner, HtmlContentCleaningOptions } from './HtmlContentCleaner';

/** Registration key for {@link AutoHtmlContentCleaner}. */
export const AUTO_HTML_CONTENT_CLEANER_KEY = 'AutoHtml';

/** Minimum trimmed characters required to accept Defuddle output on a non-trivial page before falling back to {@link HtmlContentCleaner}. */
const MIN_AUTO_HTML_CONTENT_CHARS = 100; // Matches MJ #6995 / #7826 sparse-page fallback threshold

/** Maximum HTML character length sent to Defuddle before falling back to {@link HtmlContentCleaner} (MJ #7828). */
const MAX_DEFUDDLE_HTML_CHARS = 5_000_000; // 5 MB cap clears real 2 MB technical reference pages while bounding synchronous Defuddle work on huge HTML inputs

/** Maximum element nesting depth sent to Defuddle before falling back to {@link HtmlContentCleaner} (MJ #7828). */
const MAX_DEFUDDLE_DOM_DEPTH = 256; // Bounds Defuddle quadratic tree traversal on deeply nested crafted markup

/** Maximum synchronous execution time allowed for a single Defuddle parse before falling back to {@link HtmlContentCleaner} (MJ #7828). */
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

/** Options specific to {@link AutoHtmlContentCleaner}. */
export interface AutoHtmlContentCleaningOptions extends HtmlContentCleaningOptions {
    /**
     * Minimum trimmed characters required from Defuddle on a non-trivial body before falling back
     * to {@link HtmlContentCleaner}. Default: 100.
     */
    MinContentLength?: number;
}

/**
 * Selector-free HTML cleaner for untuned web content sources.
 *
 * Parses the page synchronously with `linkedom` (never `jsdom`), runs synchronous
 * `new Defuddle(document, { url, useAsync: false }).parse()` to isolate main content and strip
 * navigation/cookie/sidebar boilerplate, and formats the extracted HTML as block-separated
 * plain text (`\n\n` paragraph breaks) for {@link StructuralTextSegmenter} and
 * {@link AdaptiveBoundarySegmenter}.
 *
 * If the HTML exceeds size/nesting safety caps, or if Defuddle throws, returns empty output, or
 * extracts fewer than `MinContentLength` (default `100`) trimmed characters from a non-trivial
 * body (for example, sparse marketing/card-grid pages), it falls back cleanly to
 * {@link HtmlContentCleaner}. If a caller supplies explicit `IncludeSelectors`, cleaning
 * delegates directly to {@link HtmlContentCleaner} so curated selector rules are honored verbatim.
 */
@RegisterClass(BaseContentCleaner, AUTO_HTML_CONTENT_CLEANER_KEY)
export class AutoHtmlContentCleaner extends BaseContentCleaner {
    private readonly fallbackCleaner = new HtmlContentCleaner();

    public get Key(): string {
        return AUTO_HTML_CONTENT_CLEANER_KEY;
    }

    protected CleanCore(params: ContentCleaningParams<AutoHtmlContentCleaningOptions>): string {
        const options = params.Options;
        if (options?.IncludeSelectors && options.IncludeSelectors.length > 0) {
            return this.runFallbackCleaner(params);
        }

        // Guard 1: skip Defuddle on oversized HTML inputs.
        if (params.Content.length > MAX_DEFUDDLE_HTML_CHARS) {
            return this.runFallbackCleaner(params);
        }

        const minChars = resolveMinContentChars(options?.MinContentLength);
        const explicitUrl = normalizeHttpUrl(params.URL);
        const doc = parseLinkedomDocument(params.Content, explicitUrl ?? undefined);

        // Guard 2: skip Defuddle when element nesting exceeds MAX_DEFUDDLE_DOM_DEPTH (O(nodes), iterative).
        if (exceedsMaxDomDepth(doc.documentElement, MAX_DEFUDDLE_DOM_DEPTH)) {
            return this.runFallbackCleaner(params);
        }

        // Apply caller ExcludeSelectors before Defuddle runs, since Defuddle's HTML standardizer
        // strips class/id attributes from surviving elements during parse().
        applyExcludeSelectorsToDocument(doc, options?.ExcludeSelectors);
        const rawBodyTextLength = measureVisibleTextLength(doc);

        let extractedHtml = '';
        try {
            const parsed = runWithTimeLimit(
                () =>
                    new Defuddle(doc, {
                        ...(explicitUrl ? { url: explicitUrl } : {}),
                        useAsync: false,
                    }).parse(),
                MAX_DEFUDDLE_PARSE_MS,
            );
            extractedHtml = typeof parsed?.content === 'string' ? parsed.content : '';
        } catch {
            extractedHtml = '';
        }

        if (extractedHtml.trim().length > 0) {
            const extractedText = htmlToBlockSeparatedText(extractedHtml, options);
            const trimmedLength = extractedText.trim().length;
            const meetsThreshold =
                trimmedLength >= minChars ||
                (rawBodyTextLength < minChars && trimmedLength > 0);
            if (meetsThreshold) {
                return extractedText;
            }
        }

        return this.runFallbackCleaner(params);
    }

    /** Delegate to {@link HtmlContentCleaner} while preserving all caller options. */
    private runFallbackCleaner(params: ContentCleaningParams<AutoHtmlContentCleaningOptions>): string {
        const fallbackResult = this.fallbackCleaner.Clean({
            Content: params.Content,
            MimeType: params.MimeType,
            URL: params.URL,
            Options: params.Options
                ? {
                    ...params.Options,
                    // Base class applies NormalizeWhitespace and MaxLength once after CleanCore returns.
                    NormalizeWhitespace: false,
                    MaxLength: undefined,
                }
                : { NormalizeWhitespace: false },
        });
        if (
            !fallbackResult.Success ||
            fallbackResult.Warnings.some((w) => w.includes('falling back to the original'))
        ) {
            return '';
        }
        return fallbackResult.Content;
    }
}

/** Resolve a valid positive `MinContentLength`, falling back to {@link MIN_AUTO_HTML_CONTENT_CHARS}. */
function resolveMinContentChars(configured?: number): number {
    if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
        return Math.floor(configured);
    }
    return MIN_AUTO_HTML_CONTENT_CHARS;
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
 * Wrap HTML fragments in an `<html>...</html>` envelope so `linkedom` exposes `documentElement`
 * and preserves standalone `<head>`/`<body>` inputs. Checks only the first tag (after comments
 * and optional DOCTYPE) so `<html` inside `<script>` strings never tricks fragment detection.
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

/** Normalize a `linkedom` document so `doc.body` exists and owns stray non-`<head>` children placed under `<html>`. */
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

/** Normalize an optional caller URL to an HTTP(S) URL string, or `null` if absent or invalid. */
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
        // Ignore non-URL ephemeral IDs or malformed URLs
    }
    return null;
}

/** Parse HTML with `linkedom`, ensure `doc.body` exists, and apply the URL, `styleSheets`, and `getComputedStyle` shims required by Defuddle. */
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

/** Remove elements matching caller `ExcludeSelectors` from a `linkedom` document, skipping invalid selectors. */
function applyExcludeSelectorsToDocument(doc: Document, selectors?: string[]): void {
    if (!selectors || selectors.length === 0) {
        return;
    }
    for (const selector of selectors) {
        try {
            doc.querySelectorAll(selector).forEach((el) => el.remove());
        } catch {
            // Skip invalid CSS selectors rather than failing the whole clean
        }
    }
}

/** Measure trimmed visible body text length without mutating the document. */
function measureVisibleTextLength(doc: Document): number {
    const body = doc.body;
    if (!body) {
        return 0;
    }
    const clone = body.cloneNode(true) as Element;
    clone.querySelectorAll('script, style, noscript').forEach((el) => el.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim().length;
}

/** Convert extracted HTML into block-separated plain text preserving `\n\n` paragraph boundaries for downstream segmenters. */
function htmlToBlockSeparatedText(
    extractedHtml: string,
    options?: AutoHtmlContentCleaningOptions,
): string {
    const $ = cheerio.load(extractedHtml);
    $('script, style, noscript').remove();

    for (const selector of options?.ExcludeSelectors ?? []) {
        try {
            $(selector).remove();
        } catch {
            // Skip invalid CSS selectors rather than failing the whole clean
        }
    }

    if (options?.IncludeImageAltText) {
        $('img').each((_i, el) => {
            const alt = $(el).attr('alt');
            if (alt && alt.trim().length > 0) {
                $(el).replaceWith(`<p>${alt.trim()}</p>`);
            }
        });
    }

    $('p, div, section, article, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre').each((_i, el) => {
        $(el).append('\n\n');
    });
    $('br').replaceWith('\n');

    return $.text();
}
