/**
 * @fileoverview Pure, Angular-free helpers for `MJ: Page Domains` editing: the
 * `IPageDomainConfiguration` round trip (redirects + response headers), DNS verification tokens,
 * and the SSL-mode / status vocabularies derived from the generated entity types.
 *
 * @module @memberjunction/ng-pages
 */
import type { MJPageDomainEntity } from '@memberjunction/core-entities';
import {
    IPageDomainConfiguration,
    IPageDomainRedirect,
    IsPageJsonObject,
    PageJsonObject,
    ParsePageJson,
    ReadJsonNumber,
    ReadJsonObjectArray,
    ReadJsonString,
} from '@memberjunction/public-pages-core';

/** `MJ: Page Domains.Status`, derived from the generated entity. */
export type PageDomainStatus = MJPageDomainEntity['Status'];

/** `MJ: Page Domains.SSLMode`, derived from the generated entity. */
export type PageDomainSSLMode = MJPageDomainEntity['SSLMode'];

/** Redirect status codes `IPageDomainRedirect` accepts. */
export type PageDomainRedirectStatus = NonNullable<IPageDomainRedirect['StatusCode']>;

/**
 * Display labels per SSL mode. Typed as an exhaustive `Record` over the generated union, so a new
 * CHECK value added by CodeGen fails compilation here until it gets a label.
 */
export const PAGE_DOMAIN_SSL_MODE_LABELS: Readonly<Record<PageDomainSSLMode, string>> = {
    'Platform Managed': 'Platform managed (MJ provisions TLS)',
    'Reverse Proxy': 'Reverse proxy (your CDN terminates TLS)',
};

/** One status transition button offered for a domain in a given status. */
export interface PageDomainStatusAction {
    Label: string;
    Icon: string;
    Target: PageDomainStatus;
}

/** Status transitions per current status. Exhaustive over the generated union. */
export const PAGE_DOMAIN_STATUS_ACTIONS: Readonly<Record<PageDomainStatus, readonly PageDomainStatusAction[]>> = {
    Pending: [{ Label: 'Mark verified', Icon: 'fa-solid fa-circle-check', Target: 'Verified' }],
    Verified: [
        { Label: 'Activate', Icon: 'fa-solid fa-power-off', Target: 'Active' },
        { Label: 'Back to pending', Icon: 'fa-solid fa-rotate-left', Target: 'Pending' },
    ],
    Active: [{ Label: 'Disable', Icon: 'fa-solid fa-ban', Target: 'Disabled' }],
    Disabled: [{ Label: 'Re-activate', Icon: 'fa-solid fa-power-off', Target: 'Active' }],
};

/** Allowed redirect status codes, in display order. */
export const PAGE_DOMAIN_REDIRECT_STATUSES: readonly PageDomainRedirectStatus[] = [301, 302];

/** Prefix of the DNS TXT verification value (`mj-pages-verify=<hex>`). */
export const VERIFICATION_TOKEN_PREFIX = 'mj-pages-verify=';

/** DNS label under which the TXT verification record is published (`_mj-pages.<hostname>`). */
export const VERIFICATION_RECORD_LABEL = '_mj-pages';

/** 16 random bytes = 128 bits of entropy, the usual floor for an unguessable ownership token. */
const VERIFICATION_TOKEN_BYTES = 16;

/** One editable redirect row. */
export interface PageDomainRedirectRow {
    FromPath: string;
    ToURL: string;
    StatusCode: PageDomainRedirectStatus;
}

/** One editable response-header row. */
export interface PageDomainHeaderRow {
    Name: string;
    Value: string;
}

/** Editable configuration split into rows plus every other key kept verbatim. */
export interface PageDomainConfigurationDraft {
    Redirects: PageDomainRedirectRow[];
    Headers: PageDomainHeaderRow[];
    /** The rest of the configuration (provider IDs, favicon, custom settings), preserved on save. */
    Rest: IPageDomainConfiguration;
}

/** A new `mj-pages-verify=<32 hex chars>` token from the platform CSPRNG. */
export function GenerateVerificationToken(): string {
    const bytes = new Uint8Array(VERIFICATION_TOKEN_BYTES);
    globalThis.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${VERIFICATION_TOKEN_PREFIX}${hex}`;
}

/** The DNS name the TXT verification record must be published at. */
export function BuildVerificationRecordName(hostname: string): string {
    return `${VERIFICATION_RECORD_LABEL}.${hostname.trim().toLowerCase()}`;
}

/** Reads `PageDomain.Configuration` text into editable rows. Malformed JSON yields empty rows. */
export function ParseDomainConfiguration(text: string | null | undefined): PageDomainConfigurationDraft {
    const empty: PageDomainConfigurationDraft = { Redirects: [], Headers: [], Rest: {} };
    if (!text || !text.trim()) {
        return empty;
    }
    const parsed = ParsePageJson(text);
    if (!parsed.Ok || !IsPageJsonObject(parsed.Value)) {
        return empty;
    }
    return {
        Redirects: readRedirectRows(parsed.Value),
        Headers: readHeaderRows(parsed.Value),
        Rest: readRestOfConfiguration(parsed.Value),
    };
}

function readRedirectRows(config: PageJsonObject): PageDomainRedirectRow[] {
    return ReadJsonObjectArray(config, 'Redirects').map((r) => ({
        FromPath: ReadJsonString(r, 'FromPath') ?? '',
        ToURL: ReadJsonString(r, 'ToURL') ?? '',
        StatusCode: ReadJsonNumber(r, 'StatusCode') === 302 ? 302 : 301,
    }));
}

function readHeaderRows(config: PageJsonObject): PageDomainHeaderRow[] {
    const headers = config['ResponseHeaders'];
    if (!IsPageJsonObject(headers)) {
        return [];
    }
    return Object.entries(headers)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .map(([name, value]) => ({ Name: name, Value: value }));
}

function readRestOfConfiguration(config: PageJsonObject): IPageDomainConfiguration {
    const rest: IPageDomainConfiguration = {};
    const providerID = ReadJsonString(config, 'ProviderHostnameID');
    const favicon = ReadJsonString(config, 'FaviconURL');
    if (providerID) {
        rest.ProviderHostnameID = providerID;
    }
    if (favicon) {
        rest.FaviconURL = favicon;
    }
    const custom = config['Custom'];
    if (IsPageJsonObject(custom)) {
        rest.Custom = custom;
    }
    return rest;
}

/** Builds the configuration to save: kept keys plus every non-blank redirect and header row. */
export function BuildDomainConfiguration(draft: PageDomainConfigurationDraft): IPageDomainConfiguration {
    const config: IPageDomainConfiguration = { ...draft.Rest };
    const redirects = draft.Redirects
        .filter((r) => r.FromPath.trim() && r.ToURL.trim())
        .map((r) => ({ FromPath: r.FromPath.trim(), ToURL: r.ToURL.trim(), StatusCode: r.StatusCode }));
    if (redirects.length) {
        config.Redirects = redirects;
    }
    const headers: Record<string, string> = {};
    for (const row of draft.Headers) {
        if (row.Name.trim()) {
            headers[row.Name.trim()] = row.Value;
        }
    }
    if (Object.keys(headers).length) {
        config.ResponseHeaders = headers;
    }
    return config;
}

/** Problems that block saving a domain draft (empty list = savable). */
export function ValidateDomainRows(redirects: PageDomainRedirectRow[], headers: PageDomainHeaderRow[]): string[] {
    const problems: string[] = [];
    redirects.forEach((r, i) => {
        if (r.FromPath.trim() && !r.FromPath.trim().startsWith('/')) {
            problems.push(`Redirect ${i + 1}: the "from" path must start with "/".`);
        }
        if (r.ToURL.trim() && !/^(https?:\/\/|\/)/i.test(r.ToURL.trim())) {
            problems.push(`Redirect ${i + 1}: the target must be an http(s) URL or a site-relative path.`);
        }
    });
    headers.forEach((h, i) => {
        if (h.Name.trim() && !/^[A-Za-z0-9-]+$/.test(h.Name.trim())) {
            problems.push(`Header ${i + 1}: header names use only letters, digits and hyphens.`);
        }
    });
    return problems;
}
