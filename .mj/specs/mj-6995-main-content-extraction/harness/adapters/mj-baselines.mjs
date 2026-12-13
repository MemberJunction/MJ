/**
 * @fileoverview Faithful baseline adapters replicating MemberJunction's existing
 * HTML extraction heuristics without modifying workspace packages:
 * 1. `runActionBaseline` mirrors `packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`
 * 2. `runHtmlCleanerBaseline` mirrors `packages/AI/Segmentation/src/generic/HtmlContentCleaner.ts`
 */

import * as cheerio from 'cheerio';
import { JSDOM, VirtualConsole } from 'jsdom';

/**
 * Main content selectors checked in order by `WebPageContentAction` (`extractMainContent`).
 */
export const ACTION_MAIN_SELECTORS = [
    'main',
    'article',
    '[role="main"]',
    '.content',
    '#content',
    '.post',
    '.article',
];

/**
 * Chrome elements removed before selector fallback by `WebPageContentAction`.
 */
export const ACTION_CHROME_SELECTORS = 'script, style, nav, header, footer, aside';

/**
 * Minimum trimmed text length required for a `WebPageContentAction` selector match.
 */
export const ACTION_MIN_SELECTOR_TEXT_LENGTH = 100;

/**
 * Default exclusion selectors removed by `HtmlContentCleaner`.
 */
export const DEFAULT_HTML_EXCLUDE_SELECTORS = [
    'script',
    'style',
    'noscript',
    'iframe',
    'svg',
    'nav',
    'header',
    'footer',
    'aside',
    'form',
    '[aria-hidden="true"]',
    '.hidden',
];

/**
 * Create a silent JSDOM virtual console so malformed CSS/HTML does not spam stderr.
 * @returns {VirtualConsole}
 */
function createSilentVirtualConsole() {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', () => {});
    return virtualConsole;
}

/**
 * Measure wall-clock elapsed milliseconds from a `process.hrtime.bigint()` start timestamp.
 * @param {bigint} startNs
 * @returns {number}
 */
function elapsedMsSince(startNs) {
    return Number(process.hrtime.bigint() - startNs) / 1e6;
}

/**
 * Extract HTML metadata matching `extractHtmlMetadata` in `web-content-transforms.ts`,
 * projected onto the unified benchmark metadata shape.
 * @param {Document} doc
 * @returns {{ title: string | null, author: string | null, date: string | null, siteName: string | null, excerpt: string | null, rawMeta: Record<string, string> }}
 */
function extractActionMetadataFromDoc(doc) {
    const rawMeta = {};

    const titleEl = doc.querySelector('title');
    const titleText = titleEl?.textContent?.trim() || null;
    if (titleText) {
        rawMeta.title = titleText;
    }

    doc.querySelectorAll('meta').forEach((meta) => {
        const name = meta.getAttribute('name') || meta.getAttribute('property');
        const content = meta.getAttribute('content');
        if (name && content) {
            rawMeta[name] = content;
        }
    });

    const canonical = doc.querySelector('link[rel="canonical"]');
    const canonicalHref = canonical?.getAttribute('href');
    if (canonicalHref) {
        rawMeta.canonical = canonicalHref;
    }

    const author = rawMeta.author || rawMeta['article:author'] || rawMeta['dc.creator'] || null;
    const date =
        rawMeta['article:published_time'] ||
        rawMeta['og:published_time'] ||
        rawMeta.date ||
        rawMeta.pubdate ||
        rawMeta['dc.date'] ||
        null;
    const siteName = rawMeta['og:site_name'] || rawMeta['application-name'] || null;
    const excerpt = rawMeta.description || rawMeta['og:description'] || rawMeta['twitter:description'] || null;

    return {
        title: titleText || rawMeta['og:title'] || null,
        author: author ? author.trim() : null,
        date: date ? date.trim() : null,
        siteName: siteName ? siteName.trim() : null,
        excerpt: excerpt ? excerpt.trim() : null,
        rawMeta,
    };
}

/**
 * Normalize whitespace identically to `BaseContentCleaner.normalizeWhitespace`.
 * @param {string} content
 * @returns {string}
 */
function normalizeCleanerWhitespace(content) {
    return content
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Run the MemberJunction `WebPageContentAction` baseline extractor (`web-content-transforms.ts`).
 * Mirrors:
 * - Metadata extraction from `<title>`, `<meta>`, and `<link rel="canonical">`
 * - Removing `script, style, nav, header, footer, aside`
 * - First selector in `main, article, [role="main"], .content, #content, .post, .article` with `textContent.trim().length > 100`, else `body.innerHTML` (or raw `html`)
 * - Converting extracted HTML to plain text by stripping `script, style` and reading `doc.body.textContent`
 *
 * @param {string} html Raw HTML input string
 * @param {string} [url='about:blank'] Page URL for unified result attribution
 * @returns {{
 *   extractorId: string,
 *   url: string,
 *   success: boolean,
 *   error: string | null,
 *   elapsedMs: number,
 *   domParseMs: number,
 *   text: string,
 *   html: string,
 *   textLength: number,
 *   metadata: { title: string | null, author: string | null, date: string | null, siteName: string | null, excerpt: string | null },
 *   matchedSelector: string | null
 * }}
 */
export function runActionBaseline(html, url = 'about:blank') {
    const extractorId = 'mj-action-baseline';
    const totalStart = process.hrtime.bigint();
    let dom = null;
    let textDom = null;

    try {
        const inputHtml = typeof html === 'string' ? html : '';
        if (inputHtml.trim().length === 0) {
            return {
                extractorId,
                url,
                success: true,
                error: null,
                elapsedMs: elapsedMsSince(totalStart),
                domParseMs: 0,
                text: '',
                html: '',
                textLength: 0,
                metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
                matchedSelector: null,
            };
        }

        const domStart = process.hrtime.bigint();
        dom = new JSDOM(inputHtml, { virtualConsole: createSilentVirtualConsole() });
        const domParseMs = elapsedMsSince(domStart);
        const doc = dom.window.document;

        const meta = extractActionMetadataFromDoc(doc);

        doc.querySelectorAll(ACTION_CHROME_SELECTORS).forEach((el) => el.remove());

        let contentHtml = '';
        let matchedSelector = null;
        for (const selector of ACTION_MAIN_SELECTORS) {
            const element = doc.querySelector(selector);
            if (element && element.textContent && element.textContent.trim().length > ACTION_MIN_SELECTOR_TEXT_LENGTH) {
                contentHtml = element.innerHTML;
                matchedSelector = selector;
                break;
            }
        }

        if (matchedSelector === null) {
            const body = doc.querySelector('body');
            contentHtml = body ? body.innerHTML : inputHtml;
        }

        // Mirrors HtmlToText(contentHtml) in web-content-transforms.ts
        const textDomStart = process.hrtime.bigint();
        textDom = new JSDOM(contentHtml, { virtualConsole: createSilentVirtualConsole() });
        const textDomParseMs = elapsedMsSince(textDomStart);
        const textDoc = textDom.window.document;
        textDoc.querySelectorAll('script, style').forEach((el) => el.remove());
        const text = (textDoc.body?.textContent ?? '').trim();

        return {
            extractorId,
            url,
            success: true,
            error: null,
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs: Number((domParseMs + textDomParseMs).toFixed(4)),
            text,
            html: contentHtml,
            textLength: text.length,
            metadata: {
                title: meta.title,
                author: meta.author,
                date: meta.date,
                siteName: meta.siteName,
                excerpt: meta.excerpt,
            },
            matchedSelector,
        };
    } catch (err) {
        return {
            extractorId,
            url,
            success: false,
            error: err instanceof Error ? err.message : String(err),
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs: 0,
            text: '',
            html: '',
            textLength: 0,
            metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
            matchedSelector: null,
        };
    } finally {
        try {
            dom?.window?.close();
        } catch {
            // ignore close cleanup errors
        }
        try {
            textDom?.window?.close();
        } catch {
            // ignore close cleanup errors
        }
    }
}

/**
 * Run the MemberJunction `HtmlContentCleaner` baseline extractor (`HtmlContentCleaner.ts` + `BaseContentCleaner.ts`).
 * Mirrors default cleaner behavior (no `IncludeSelectors`, default `DEFAULT_HTML_EXCLUDE_SELECTORS` via cheerio,
 * block-boundary `\n\n` insertion, `<br>` -> `\n`, whitespace normalization, and non-empty fallback to original input).
 *
 * @param {string} html Raw HTML input string
 * @param {string} [url='about:blank'] Page URL for unified result attribution
 * @param {{ includeSelectors?: string[], excludeSelectors?: string[], replaceDefaultExcludes?: boolean, includeImageAltText?: boolean, normalizeWhitespace?: boolean, maxLength?: number }} [options]
 * @returns {{
 *   extractorId: string,
 *   url: string,
 *   success: boolean,
 *   error: string | null,
 *   elapsedMs: number,
 *   domParseMs: number,
 *   text: string,
 *   html: string,
 *   textLength: number,
 *   metadata: { title: string | null, author: string | null, date: string | null, siteName: string | null, excerpt: string | null },
 *   warnings: string[]
 * }}
 */
export function runHtmlCleanerBaseline(html, url = 'about:blank', options = {}) {
    const extractorId = 'mj-html-cleaner-baseline';
    const totalStart = process.hrtime.bigint();
    const warnings = [];

    try {
        const original = typeof html === 'string' ? html : '';
        if (original.trim().length === 0) {
            return {
                extractorId,
                url,
                success: true,
                error: null,
                elapsedMs: elapsedMsSince(totalStart),
                domParseMs: 0,
                text: '',
                html: '',
                textLength: 0,
                metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
                warnings,
            };
        }

        const domStart = process.hrtime.bigint();
        const $ = cheerio.load(original);
        const domParseMs = elapsedMsSince(domStart);

        const excludeSelectors = options.replaceDefaultExcludes
            ? options.excludeSelectors ?? []
            : [...DEFAULT_HTML_EXCLUDE_SELECTORS, ...(options.excludeSelectors ?? [])];

        for (const selector of excludeSelectors) {
            try {
                $(selector).remove();
            } catch {
                // Skip invalid selector just like HtmlContentCleaner.removeExcluded
            }
        }

        let scope = null;
        for (const selector of options.includeSelectors ?? []) {
            try {
                const matched = $(selector);
                if (matched.length > 0) {
                    scope = matched;
                    break;
                }
            } catch {
                // Ignore invalid include selector
            }
        }
        if (!scope) {
            const body = $('body');
            scope = body.length > 0 ? body : $.root();
        }

        if (options.includeImageAltText) {
            $(scope)
                .find('img')
                .each((_i, el) => {
                    const alt = $(el).attr('alt');
                    if (alt && alt.trim().length > 0) {
                        $(el).replaceWith(`<p>${alt.trim()}</p>`);
                    }
                });
        }

        $(scope)
            .find('p, div, section, article, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre')
            .each((_i, el) => {
                $(el).append('\n\n');
            });
        $(scope).find('br').replaceWith('\n');

        let cleaned = $(scope).text();
        if (options.normalizeWhitespace !== false) {
            cleaned = normalizeCleanerWhitespace(cleaned);
        } else {
            cleaned = cleaned.trim();
        }

        if (options.maxLength && cleaned.length > options.maxLength) {
            warnings.push(`Truncated to ${options.maxLength} characters (was ${cleaned.length}).`);
            cleaned = cleaned.slice(0, options.maxLength).trim();
        }

        if (cleaned.trim().length === 0 && original.trim().length > 0) {
            warnings.push('Cleaning removed all content; falling back to the original text.');
            cleaned = options.normalizeWhitespace !== false ? normalizeCleanerWhitespace(original) : original.trim();
        }

        return {
            extractorId,
            url,
            success: true,
            error: null,
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs: Number(domParseMs.toFixed(4)),
            text: cleaned,
            html: '',
            textLength: cleaned.length,
            metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
            warnings,
        };
    } catch (err) {
        return {
            extractorId,
            url,
            success: false,
            error: err instanceof Error ? err.message : String(err),
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs: 0,
            text: '',
            html: '',
            textLength: 0,
            metadata: { title: null, author: null, date: null, siteName: null, excerpt: null },
            warnings,
        };
    }
}
