/**
 * @fileoverview Keenable driver — keyed web search with title/url/snippet hits.
 * @module @memberjunction/web-search-engine
 */

import { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { HttpPost } from '@memberjunction/network-utils';
import { BaseWebSearchProvider } from '../BaseWebSearchProvider';
import { WebSearchCapabilities, WebSearchHit, WebSearchParams, WebSearchProviderResponse } from '../types';
import { ClassifyHttpFailure, Failure } from './httpFailure';

interface KeenableAPIResult {
    title?: string;
    url?: string;
    snippet?: string;
    published_at?: string;
}

interface KeenableAPIResponse {
    query?: string;
    results?: KeenableAPIResult[];
}

/**
 * Searches through Keenable's keyed `/v1/search` endpoint, which returns ranked
 * title/url/snippet results and accepts site, excluded-domain and publish-date filters.
 *
 * **Opt-in.** No metadata row ships for this driver, so it never joins the failover order
 * until a host adds one with the `Priority` it wants.
 *
 * Credential key `apiKey`; environment fallback `KEENABLE_API_KEY`.
 */
@RegisterClass(BaseWebSearchProvider, 'KeenableWebSearchProvider')
export class KeenableWebSearchProvider extends BaseWebSearchProvider {
    private static readonly ENDPOINT = 'https://api.keenable.ai/v1/search';

    public readonly Capabilities: WebSearchCapabilities = {
        Answer: false,
        DomainFilter: true,
        Freshness: true,
        Region: false,
        MaxResultsCap: 50,
    };

    private apiKey: string | undefined;

    public async CheckAvailability(_contextUser: UserInfo): Promise<void> {
        this.apiKey = this.GetSecret('apiKey', 'KEENABLE_API_KEY');
        if (this.apiKey) {
            this.MarkAvailable();
        } else {
            this.MarkUnavailable(
                'No Keenable API key. Set it on the linked Credential (key `apiKey`) or as KEENABLE_API_KEY.',
            );
        }
    }

    public async ExecuteSearch(
        params: WebSearchParams,
        _contextUser: UserInfo,
    ): Promise<WebSearchProviderResponse> {
        const include = params.IncludeDomains ?? [];
        // `site` takes one host; several are expressed as `site:` operators in the query.
        const query =
            include.length > 1 ? `${params.Query} ${include.map((d) => `site:${d}`).join(' OR ')}` : params.Query;
        const body: Record<string, unknown> = {
            query,
            max_results: this.ResolveMaxResults(params.MaxResults),
        };
        if (include.length === 1) {
            body.site = include[0];
        }
        if (params.ExcludeDomains?.length) {
            body.exclude_domains = params.ExcludeDomains;
        }
        const after = this.freshnessToPublishedAfter(params);
        if (after) {
            body.published_after = after;
        }
        if (params.Freshness && typeof params.Freshness !== 'string') {
            body.published_before = this.isoDate(params.Freshness.To);
        }

        try {
            const response = await HttpPost<KeenableAPIResponse>(KeenableWebSearchProvider.ENDPOINT, body, {
                Headers: { 'X-API-Key': this.apiKey ?? '' },
                Timeout: 60000,
            });

            if (!response.Data) {
                return Failure('transient', 'Empty response from Keenable.');
            }

            return {
                Success: true,
                Hits: (response.Data.results ?? []).map((item) => this.toHit(item)),
            };
        } catch (e) {
            return ClassifyHttpFailure(e, 'Keenable');
        }
    }

    /** Keenable bounds recency with a `YYYY-MM-DD` publish date. */
    private freshnessToPublishedAfter(params: WebSearchParams): string | undefined {
        const freshness = params.Freshness;
        if (!freshness) {
            return undefined;
        }
        if (typeof freshness !== 'string') {
            return this.isoDate(freshness.From);
        }
        const days = { day: 1, week: 7, month: 30, year: 365 }[freshness];
        return this.isoDate(new Date(Date.now() - days * 86400000));
    }

    private isoDate(d: Date): string {
        return d.toISOString().slice(0, 10);
    }

    private toHit(item: KeenableAPIResult): WebSearchHit {
        const hit: WebSearchHit = {
            Title: item.title ?? '',
            URL: item.url ?? '',
            Snippet: item.snippet ?? '',
        };
        if (item.published_at) {
            const parsed = new Date(item.published_at);
            if (!isNaN(parsed.getTime())) {
                hit.PublishedAt = parsed;
            }
        }
        return hit;
    }
}

/** Anti-tree-shaking anchor. */
export function LoadKeenableWebSearchProvider(): void {
    void KeenableWebSearchProvider;
}
