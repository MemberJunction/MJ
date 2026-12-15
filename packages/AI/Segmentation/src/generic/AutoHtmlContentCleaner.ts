/**
 * @fileoverview Selector-free HTML content cleaner backed by synchronous `defuddle` + `linkedom`.
 *
 * Opt-in counterpart to {@link HtmlContentCleaner} (`'Html'`): ideal for untuned web sources
 * without per-site `IncludeSelectors` or semantic `<main>`/`<article>` landmarks (MJ #6995 / #7826).
 * Preserves {@link BaseContentCleaner.CleanCore}'s 100% synchronous contract and performs zero
 * network calls (`useAsync: false`).
 *
 * @module @memberjunction/ai-segmentation
 */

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

/** Synthetic base URL applied to `linkedom` document properties when the caller did not supply an HTTP(S) URL. */
const SYNTHETIC_BASE_URL = 'https://example.com/';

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
 * If Defuddle throws, returns empty output, or extracts fewer than `MinContentLength` (default
 * `100`) trimmed characters from a non-trivial body (for example, sparse marketing/card-grid
 * pages), it falls back cleanly to {@link HtmlContentCleaner}. If a caller supplies explicit
 * `IncludeSelectors`, cleaning delegates directly to {@link HtmlContentCleaner} so curated
 * selector rules are honored verbatim.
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

        const minChars = resolveMinContentChars(options?.MinContentLength);
        const explicitUrl = normalizeHttpUrl(params.URL);
        const doc = parseLinkedomDocument(params.Content, explicitUrl ?? undefined);
        // Apply caller ExcludeSelectors before Defuddle runs, since Defuddle's HTML standardizer
        // strips class/id attributes from surviving elements during parse().
        applyExcludeSelectorsToDocument(doc, options?.ExcludeSelectors);
        const rawBodyTextLength = measureVisibleTextLength(doc);

        let extractedHtml = '';
        try {
            const parsed = new Defuddle(doc, {
                ...(explicitUrl ? { url: explicitUrl } : {}),
                useAsync: false,
            }).parse();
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

/** Wrap HTML fragments in a full `<html><body>...</body></html>` envelope so `linkedom` exposes `documentElement` and `body`. */
function ensureHtmlDocument(html: string): string {
    if (/<html[\s>]/i.test(html)) {
        return html;
    }
    return `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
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
