/**
 * @fileoverview Candidate selector-free JS main-content extraction adapters:
 * 1. `runReadabilityJsdom`: `@mozilla/readability` backed by `jsdom`
 * 2. `runReadabilityLinkedom`: `@mozilla/readability` backed by `linkedom`
 * 3. `runDefuddle`: `defuddle/node` backed by Node DOM (`linkedom` with DOM polyfills by default, or `jsdom`)
 */

import { Readability } from '@mozilla/readability';
import * as cheerio from 'cheerio';
import { Defuddle } from 'defuddle/node';
import DefuddleCore from 'defuddle';
import { JSDOM, VirtualConsole } from 'jsdom';
import { parseHTML } from 'linkedom';

/**
 * Create a silent JSDOM virtual console to suppress noisy CSS/resource warnings on real-world snapshots.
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
    return Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(4));
}

/**
 * Normalize a page URL to an HTTP(S) URL suitable for DOM construction.
 * @param {string} [url]
 * @returns {string}
 */
function normalizePageUrl(url) {
    if (typeof url === 'string' && url.trim().length > 0) {
        try {
            const parsed = new URL(url.trim());
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return parsed.href;
            }
        } catch {
            // Fall through to synthetic valid base URL
        }
    }
    return 'https://example.com/';
}

/**
 * Normalize an optional metadata string (`""` -> `null`, trimmed).
 * @param {unknown} value
 * @returns {string | null}
 */
function cleanMetaString(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Ensure HTML fragments have an enclosing `<html><body>...</body></html>` wrapper when parsed by `linkedom`,
 * matching `jsdom` behavior where `document.documentElement` and `document.body` always exist.
 * @param {string} html
 * @returns {string}
 */
function ensureLinkedomHtmlDocument(html) {
    if (/<html[\s>]/i.test(html)) {
        return html;
    }
    return `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
}

/**
 * Configure `linkedom` document properties expected by `@mozilla/readability` and `defuddle/node`.
 * @param {Document} doc
 * @param {string} pageUrl
 * @param {boolean} [includeDefuddlePolyfills=false]
 */
function configureLinkedomDocument(doc, pageUrl, includeDefuddlePolyfills = false) {
    try {
        doc.URL = pageUrl;
    } catch {
        // Ignore if read-only
    }
    for (const prop of ['baseURI', 'documentURI']) {
        if (!doc[prop]) {
            try {
                Object.defineProperty(doc, prop, { value: pageUrl, configurable: true });
            } catch {
                // Ignore if non-configurable
            }
        }
    }
    if (includeDefuddlePolyfills) {
        if (!doc.styleSheets) {
            doc.styleSheets = [];
        }
        if (doc.defaultView && !doc.defaultView.getComputedStyle) {
            doc.defaultView.getComputedStyle = () => ({ display: '' });
        }
    }
}

/**
 * Convert HTML output (such as Defuddle's `content`) into clean block-separated plain text
 * for unified probe matching and character/token comparisons.
 * @param {string} contentHtml
 * @returns {string}
 */
function extractPlainTextFromHtml(contentHtml) {
    if (!contentHtml || contentHtml.trim().length === 0) {
        return '';
    }
    const $ = cheerio.load(contentHtml);
    $('script, style, noscript').remove();
    $('p, div, section, article, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre').each((_i, el) => {
        $(el).append('\n\n');
    });
    $('br').replaceWith('\n');
    return $.text()
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Build a standardized empty/error result object.
 * @param {string} extractorId
 * @param {string} url
 * @param {bigint} totalStart
 * @param {string | null} error
 * @param {number} [domParseMs=0]
 */
function buildEmptyResult(extractorId, url, totalStart, error, domParseMs = 0) {
    return {
        extractorId,
        url,
        success: error === null,
        error,
        elapsedMs: elapsedMsSince(totalStart),
        domParseMs,
        text: '',
        html: '',
        textLength: 0,
        metadata: {
            title: null,
            author: null,
            byline: null,
            date: null,
            siteName: null,
            excerpt: null,
        },
    };
}

/**
 * Run `@mozilla/readability` using `jsdom` as the DOM implementation.
 *
 * @param {string} html Raw HTML input string
 * @param {string} [url='https://example.com/'] Page URL for relative link resolution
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
 *   metadata: { title: string | null, author: string | null, byline: string | null, date: string | null, siteName: string | null, excerpt: string | null }
 * }}
 */
export function runReadabilityJsdom(html, url = 'https://example.com/') {
    const extractorId = 'readability-jsdom';
    const totalStart = process.hrtime.bigint();
    const pageUrl = normalizePageUrl(url);
    let dom = null;

    try {
        const inputHtml = typeof html === 'string' ? html : '';
        if (inputHtml.trim().length === 0) {
            return buildEmptyResult(extractorId, pageUrl, totalStart, 'Empty HTML input');
        }

        const domStart = process.hrtime.bigint();
        dom = new JSDOM(inputHtml, {
            url: pageUrl,
            virtualConsole: createSilentVirtualConsole(),
        });
        const domParseMs = elapsedMsSince(domStart);

        const article = new Readability(dom.window.document).parse();
        if (!article) {
            return buildEmptyResult(extractorId, pageUrl, totalStart, 'Readability returned null', domParseMs);
        }

        const text = (article.textContent ?? '').trim();
        const extractedHtml = article.content ?? '';
        const byline = cleanMetaString(article.byline);

        return {
            extractorId,
            url: pageUrl,
            success: true,
            error: null,
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs,
            text,
            html: extractedHtml,
            textLength: text.length,
            metadata: {
                title: cleanMetaString(article.title),
                author: byline,
                byline,
                date: cleanMetaString(article.publishedTime),
                siteName: cleanMetaString(article.siteName),
                excerpt: cleanMetaString(article.excerpt),
            },
        };
    } catch (err) {
        return buildEmptyResult(extractorId, pageUrl, totalStart, err instanceof Error ? err.message : String(err));
    } finally {
        try {
            dom?.window?.close();
        } catch {
            // ignore close cleanup errors
        }
    }
}

/**
 * Run `@mozilla/readability` using `linkedom` as the lightweight DOM implementation.
 *
 * @param {string} html Raw HTML input string
 * @param {string} [url='https://example.com/'] Page URL for relative link resolution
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
 *   metadata: { title: string | null, author: string | null, byline: string | null, date: string | null, siteName: string | null, excerpt: string | null }
 * }}
 */
export function runReadabilityLinkedom(html, url = 'https://example.com/') {
    const extractorId = 'readability-linkedom';
    const totalStart = process.hrtime.bigint();
    const pageUrl = normalizePageUrl(url);

    try {
        const inputHtml = typeof html === 'string' ? html : '';
        if (inputHtml.trim().length === 0) {
            return buildEmptyResult(extractorId, pageUrl, totalStart, 'Empty HTML input');
        }

        const domStart = process.hrtime.bigint();
        const { document } = parseHTML(ensureLinkedomHtmlDocument(inputHtml));
        configureLinkedomDocument(document, pageUrl, false);
        const domParseMs = elapsedMsSince(domStart);

        if (!document || !document.documentElement) {
            return buildEmptyResult(extractorId, pageUrl, totalStart, 'linkedom produced no documentElement', domParseMs);
        }

        const article = new Readability(document).parse();
        if (!article) {
            return buildEmptyResult(extractorId, pageUrl, totalStart, 'Readability returned null', domParseMs);
        }

        const text = (article.textContent ?? '').trim();
        const extractedHtml = article.content ?? '';
        const byline = cleanMetaString(article.byline);

        return {
            extractorId,
            url: pageUrl,
            success: true,
            error: null,
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs,
            text,
            html: extractedHtml,
            textLength: text.length,
            metadata: {
                title: cleanMetaString(article.title),
                author: byline,
                byline,
                date: cleanMetaString(article.publishedTime),
                siteName: cleanMetaString(article.siteName),
                excerpt: cleanMetaString(article.excerpt),
            },
        };
    } catch (err) {
        return buildEmptyResult(extractorId, pageUrl, totalStart, err instanceof Error ? err.message : String(err));
    }
}

/**
 * Run `defuddle/node` in offline mode (`useAsync: false`) with explicit Node DOM setup.
 * Supports both `linkedom` (default, with `styleSheets`/`getComputedStyle` polyfills) and `jsdom`.
 *
 * @param {string} html Raw HTML input string
 * @param {string} [url='https://example.com/'] Page URL for relative link resolution and domain attribution
 * @param {{ domEngine?: 'linkedom' | 'jsdom', markdown?: boolean }} [options]
 * @returns {Promise<{
 *   extractorId: string,
 *   url: string,
 *   success: boolean,
 *   error: string | null,
 *   elapsedMs: number,
 *   domParseMs: number,
 *   domEngine: string,
 *   text: string,
 *   html: string,
 *   markdown: string | null,
 *   textLength: number,
 *   metadata: { title: string | null, author: string | null, byline: string | null, date: string | null, siteName: string | null, excerpt: string | null }
 * }>}
 */
export async function runDefuddle(html, url = 'https://example.com/', options = {}) {
    const domEngine = options.domEngine === 'jsdom' ? 'jsdom' : 'linkedom';
    const extractorId = domEngine === 'jsdom' ? 'defuddle-jsdom' : 'defuddle';
    const totalStart = process.hrtime.bigint();
    const pageUrl = normalizePageUrl(url);
    let jsdomInstance = null;

    try {
        const inputHtml = typeof html === 'string' ? html : '';
        if (inputHtml.trim().length === 0) {
            return {
                ...buildEmptyResult(extractorId, pageUrl, totalStart, 'Empty HTML input'),
                domEngine,
                markdown: null,
            };
        }

        const domStart = process.hrtime.bigint();
        let document;
        if (domEngine === 'jsdom') {
            jsdomInstance = new JSDOM(inputHtml, {
                url: pageUrl,
                virtualConsole: createSilentVirtualConsole(),
            });
            document = jsdomInstance.window.document;
        } else {
            const parsed = parseHTML(ensureLinkedomHtmlDocument(inputHtml));
            document = parsed.document;
            configureLinkedomDocument(document, pageUrl, true);
        }
        const domParseMs = elapsedMsSince(domStart);

        if (!document || !document.documentElement) {
            return {
                ...buildEmptyResult(extractorId, pageUrl, totalStart, `${domEngine} produced no documentElement`, domParseMs),
                domEngine,
                markdown: null,
            };
        }

        const result = await Defuddle(document, pageUrl, {
            useAsync: false,
            separateMarkdown: Boolean(options.markdown),
        });

        const extractedHtml = typeof result?.content === 'string' ? result.content : '';
        const text = extractPlainTextFromHtml(extractedHtml);
        const author = cleanMetaString(result?.author);

        return {
            extractorId,
            url: pageUrl,
            success: text.length > 0 || extractedHtml.length > 0,
            error: text.length > 0 || extractedHtml.length > 0 ? null : 'Defuddle returned empty content',
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs,
            domEngine,
            text,
            html: extractedHtml,
            markdown: cleanMetaString(result?.contentMarkdown),
            textLength: text.length,
            metadata: {
                title: cleanMetaString(result?.title),
                author,
                byline: author,
                date: cleanMetaString(result?.published),
                siteName: cleanMetaString(result?.site),
                excerpt: cleanMetaString(result?.description),
            },
        };
    } catch (err) {
        return {
            ...buildEmptyResult(extractorId, pageUrl, totalStart, err instanceof Error ? err.message : String(err)),
            domEngine,
            markdown: null,
        };
    } finally {
        try {
            jsdomInstance?.window?.close();
        } catch {
            // ignore close cleanup errors
        }
    }
}

/**
 * Run synchronous `new DefuddleCore(document, { url }).parse()` on a `linkedom` Document.
 * Directly validates whether `defuddle` fits `BaseContentCleaner.CleanCore(): string` synchronously.
 */
export function runDefuddleSyncLinkedom(html, url = 'https://example.com/') {
    const extractorId = 'defuddle-sync-linkedom';
    const totalStart = process.hrtime.bigint();
    const pageUrl = normalizePageUrl(url);

    try {
        const inputHtml = typeof html === 'string' ? html : '';
        if (inputHtml.trim().length === 0) {
            return {
                ...buildEmptyResult(extractorId, pageUrl, totalStart, 'Empty HTML input'),
                domEngine: 'linkedom',
                markdown: null,
            };
        }

        const domStart = process.hrtime.bigint();
        const parsed = parseHTML(ensureLinkedomHtmlDocument(inputHtml));
        const document = parsed.document;
        configureLinkedomDocument(document, pageUrl, true);
        const domParseMs = elapsedMsSince(domStart);

        const DefuddleCtor = typeof DefuddleCore === 'function' ? DefuddleCore : DefuddleCore?.default;
        const result = new DefuddleCtor(document, { url: pageUrl }).parse();
        const extractedHtml = typeof result?.content === 'string' ? result.content : '';
        const text = extractPlainTextFromHtml(extractedHtml);
        const author = cleanMetaString(result?.author);

        return {
            extractorId,
            url: pageUrl,
            success: text.length > 0 || extractedHtml.length > 0,
            error: text.length > 0 || extractedHtml.length > 0 ? null : 'Defuddle sync returned empty content',
            elapsedMs: elapsedMsSince(totalStart),
            domParseMs,
            domEngine: 'linkedom',
            text,
            html: extractedHtml,
            markdown: null,
            textLength: text.length,
            metadata: {
                title: cleanMetaString(result?.title),
                author,
                byline: author,
                date: cleanMetaString(result?.published),
                siteName: cleanMetaString(result?.site),
                excerpt: cleanMetaString(result?.description),
            },
        };
    } catch (err) {
        return {
            ...buildEmptyResult(extractorId, pageUrl, totalStart, err instanceof Error ? err.message : String(err)),
            domEngine: 'linkedom',
            markdown: null,
        };
    }
}
