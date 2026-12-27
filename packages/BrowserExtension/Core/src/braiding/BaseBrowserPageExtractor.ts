/**
 * @fileoverview Abstract base class for pluggable browser page signal extractors
 * in the MemberJunction Browser Extension.
 *
 * Open Apps can register custom subclasses via `@RegisterClass(BaseBrowserPageExtractor, '<Key>')`
 * and reference them in `BrowserContextRuleSpec.CustomExtractorClass`.
 *
 * @module @memberjunction/browser-extension-core
 */

import { parse as parsePublicSuffixDomain } from 'psl';
import type {
    BrowserContextRuleSpec,
    BrowserContextSignalSpec,
    BrowserPageStateSnapshot,
} from '../types/extension-types.js';

const IPV4_OR_NUMERIC_HOST_PATTERN = /^\d+(?:\.\d+)*$/;

/**
 * Extracts the normalized lowercase registrable root domain (eTLD+1) from a URL or hostname
 * using the Public Suffix List (`psl`), e.g.:
 * - `'https://www.x.com/about'` -> `'x.com'`
 * - `'app.hubspot.com'` -> `'hubspot.com'`
 * - `'www.acme.co.za/team'` -> `'acme.co.za'`
 * - `'asae.org.au'` -> `'asae.org.au'`
 * - `'ox.ac.uk'` -> `'ox.ac.uk'`
 *
 * Returns `''` when the input is empty, an IP address, `localhost`, or a bare public suffix
 * (such as `'co.za'`, `'org.au'`, `'com.sg'`, `'ac.uk'`, or `'com'`) so downstream filters
 * and exact-match checks fail closed.
 */
export function ExtractRegistrableDomain(hostnameOrUrl: string): string {
    const trimmed = (hostnameOrUrl ?? '').trim().toLowerCase();
    if (!trimmed) {
        return '';
    }
    let host = trimmed;
    try {
        if (host.includes('://')) {
            host = new URL(host).hostname.toLowerCase();
        } else if (host.startsWith('//')) {
            host = new URL(`https:${host}`).hostname.toLowerCase();
        } else {
            host = new URL(`https://${host}`).hostname.toLowerCase();
        }
    } catch {
        const slashIdx = host.indexOf('/');
        if (slashIdx >= 0) {
            host = host.slice(0, slashIdx);
        }
        const colonIdx = host.indexOf(':');
        if (colonIdx >= 0) {
            host = host.slice(0, colonIdx);
        }
    }
    while (host.endsWith('.')) {
        host = host.slice(0, -1);
    }
    if (
        !host ||
        host.includes(':') ||
        host.startsWith('[') ||
        IPV4_OR_NUMERIC_HOST_PATTERN.test(host)
    ) {
        return '';
    }
    const parsed = parsePublicSuffixDomain(host);
    if ('error' in parsed || !parsed.domain) {
        return '';
    }
    return parsed.domain.toLowerCase();
}

/**
 * Deterministic linear-time ($O(n)$) helper that strips trailing `'/'` characters
 * from a string without polynomial backtracking regular expressions.
 */
export function StripTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47 /* '/' */) {
        end--;
    }
    return value.slice(0, end);
}

/**
 * Result of extracting signals and candidate field values from a {@link BrowserPageStateSnapshot}
 * for a given {@link BrowserContextRuleSpec}.
 */
export interface ExtractedPageSignals {
    /** Map of signal index or key (`signal_0`, `HostnameRoot`, etc.) to extracted string values. */
    SignalsByKey: Record<string, string>;
    /** Extracted candidate entity field values (e.g. `{ Name: 'Acme Corp', Website: 'https://acme.com' }`). */
    CandidateEntityFields: Record<string, string>;
}

/**
 * Base class for page signal & field extractors used by {@link BrowserContextEngine}.
 */
export abstract class BaseBrowserPageExtractor {
    /**
     * Extracts matching signal values and candidate entity field values from a page snapshot.
     *
     * @param snapshot The sanitized page state snapshot.
     * @param rule The context rule being evaluated.
     */
    public abstract Extract(
        snapshot: BrowserPageStateSnapshot,
        rule: BrowserContextRuleSpec
    ): ExtractedPageSignals;

    /**
     * Extracts a single signal value from a page snapshot according to its {@link BrowserContextSignalSpec}.
     */
    public ExtractSingleSignal(
        snapshot: BrowserPageStateSnapshot,
        signal: BrowserContextSignalSpec
    ): string | null {
        let rawValue: string | null = null;

        switch (signal.Source) {
            case 'FullUrl':
                rawValue = this.normalizeUrlForLookup(snapshot.Url);
                break;
            case 'HostnameRoot':
                rawValue = this.extractRegistrableDomain(snapshot.Hostname || snapshot.Url);
                break;
            case 'UrlParam':
                if (signal.SelectorOrPattern && snapshot.Url) {
                    try {
                        const parsed = new URL(snapshot.Url);
                        const paramVal = parsed.searchParams.get(signal.SelectorOrPattern);
                        rawValue = paramVal !== null && paramVal.length > 0 ? paramVal : null;
                    } catch {
                        rawValue = null;
                    }
                }
                break;
            case 'UrlRegexGroup':
                if (signal.SelectorOrPattern) {
                    try {
                        const re = new RegExp(signal.SelectorOrPattern, 'i');
                        const match = re.exec(snapshot.Url);
                        rawValue = match ? (match[1] ?? match[0] ?? null) : null;
                    } catch {
                        rawValue = null;
                    }
                }
                break;
            case 'OpenGraph':
                if (signal.SelectorOrPattern) {
                    const key = signal.SelectorOrPattern.toLowerCase();
                    rawValue =
                        snapshot.OpenGraph[key] ??
                        snapshot.OpenGraph[`og:${key}`] ??
                        snapshot.MetaTags[key] ??
                        null;
                }
                break;
            case 'SchemaOrgJsonLd':
                rawValue = this.extractFromSchemaOrg(snapshot.SchemaOrgEntities, signal.SelectorOrPattern);
                break;
            case 'MetaTag':
                if (signal.SelectorOrPattern) {
                    const key = signal.SelectorOrPattern.toLowerCase();
                    rawValue = snapshot.MetaTags[key] ?? null;
                }
                break;
            case 'DomCssSelector':
                if (signal.SelectorOrPattern) {
                    const attr = signal.Attribute?.trim();
                    if (attr) {
                        rawValue =
                            snapshot.CapturedSignals[`${signal.SelectorOrPattern}@${attr}`] ??
                            snapshot.CapturedSignals[`${signal.SelectorOrPattern}[${attr}]`] ??
                            (signal.Key ? snapshot.CapturedSignals[signal.Key] : undefined) ??
                            null;
                    } else {
                        rawValue =
                            snapshot.CapturedSignals[signal.SelectorOrPattern] ??
                            (signal.Key ? snapshot.CapturedSignals[signal.Key] : undefined) ??
                            null;
                    }
                }
                break;
            case 'DomXPath':
                if (signal.SelectorOrPattern) {
                    rawValue = snapshot.CapturedSignals[signal.SelectorOrPattern] ?? null;
                }
                break;
        }

        if (rawValue === null || rawValue === undefined) {
            return null;
        }
        return this.applyNormalization(rawValue, signal.Normalize);
    }

    /**
     * Normalizes a URL for entity lookup (strips query string, hash, and trailing slash).
     */
    protected normalizeUrlForLookup(url: string): string {
        if (!url) {
            return '';
        }
        try {
            const parsed = new URL(url);
            const cleanPath = StripTrailingSlashes(parsed.pathname);
            return `${parsed.origin}${cleanPath}`;
        } catch {
            return StripTrailingSlashes(url.trim());
        }
    }

    /**
     * Extracts the registrable root domain (e.g. `app.hubspot.com` -> `hubspot.com`, `www.acme.co.uk` -> `acme.co.uk`).
     */
    protected extractRegistrableDomain(hostnameOrUrl: string): string {
        return ExtractRegistrableDomain(hostnameOrUrl);
    }

    protected extractFromSchemaOrg(
        entities: Record<string, unknown>[],
        pathPattern?: string
    ): string | null {
        if (!entities || entities.length === 0) {
            return null;
        }
        if (!pathPattern) {
            const first = entities[0];
            const nameVal = first?.['name'];
            return typeof nameVal === 'string' ? nameVal : null;
        }

        // Supports Type.field (e.g. "Person.name" or "Organization.url") or simple "name"
        const [maybeType, maybeProp] = pathPattern.includes('.')
            ? pathPattern.split('.', 2)
            : [null, pathPattern];

        for (const entity of entities) {
            const entityType = typeof entity['@type'] === 'string' ? entity['@type'] : '';
            if (maybeType && entityType.toLowerCase() !== maybeType.toLowerCase()) {
                continue;
            }
            const val = maybeProp ? entity[maybeProp] : undefined;
            if (typeof val === 'string' && val.trim().length > 0) {
                return val.trim();
            }
        }
        return null;
    }

    protected applyNormalization(
        value: string,
        normalize?: BrowserContextSignalSpec['Normalize']
    ): string {
        const trimmed = value.trim();
        switch (normalize) {
            case 'Lowercase':
                return trimmed.toLowerCase();
            case 'StripTrailingSlash':
                return StripTrailingSlashes(trimmed);
            case 'HostnameRoot':
                return this.extractRegistrableDomain(trimmed);
            case 'Trim':
            default:
                return trimmed;
        }
    }
}
