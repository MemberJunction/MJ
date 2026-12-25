/**
 * @fileoverview Keenable driver — request mapping, hit mapping, and opt-in availability.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

const httpPostMock = vi.fn();

vi.mock('@memberjunction/core', () => ({ LogError: vi.fn(), LogStatus: vi.fn() }));
vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
    MJGlobal: { Instance: { ClassFactory: { GetAllRegistrations: () => [] } } },
}));
vi.mock('@memberjunction/network-utils', () => ({
    HttpGet: vi.fn(),
    HttpPost: (...args: unknown[]) => httpPostMock(...args),
    IsHttpError: () => false,
}));

import { KeenableWebSearchProvider } from '../providers/KeenableWebSearchProvider';

const USER = { ID: 'u1', Name: 'Test' } as unknown as UserInfo;

async function makeProvider(apiKey: string | null): Promise<KeenableWebSearchProvider> {
    const provider = new KeenableWebSearchProvider();
    await provider.Initialize(
        {
            Name: 'Keenable',
            ProviderConfig: null,
            CredentialValues: apiKey ? { apiKey } : null,
            MaxResultsOverride: null,
            Priority: 50,
        },
        USER,
    );
    await provider.CheckAvailability(USER);
    return provider;
}

beforeEach(() => {
    httpPostMock.mockReset();
    vi.unstubAllEnvs();
    vi.stubEnv('KEENABLE_API_KEY', '');
});

describe('KeenableWebSearchProvider', () => {
    it('self-disables without a key', async () => {
        const provider = await makeProvider(null);
        expect(provider.IsAvailable()).toBe(false);
        expect(provider.UnavailableReason).toContain('KEENABLE_API_KEY');
    });

    it('falls back to the KEENABLE_API_KEY environment variable', async () => {
        vi.stubEnv('KEENABLE_API_KEY', 'env-key');
        const provider = await makeProvider(null);
        expect(provider.IsAvailable()).toBe(true);
    });

    it('posts the keyed request and maps snippet hits', async () => {
        httpPostMock.mockResolvedValue({
            Data: {
                results: [
                    { title: 'A', url: 'https://a.example', snippet: 'alpha', published_at: '2026-10-30T00:00:00Z' },
                    { title: 'B', url: 'https://b.example' },
                ],
            },
        });
        const provider = await makeProvider('cred-key');
        const result = await provider.ExecuteSearch(
            { Query: 'q', MaxResults: 5, IncludeDomains: ['arxiv.org'], ExcludeDomains: ['x.com'] },
            USER,
        );

        const [url, body, options] = httpPostMock.mock.calls[0];
        expect(url).toBe('https://api.keenable.ai/v1/search');
        expect(body).toEqual({ query: 'q', max_results: 5, site: 'arxiv.org', exclude_domains: ['x.com'] });
        expect(options.Headers).toEqual({ 'X-API-Key': 'cred-key' });
        expect(result.Success).toBe(true);
        expect(result.Hits?.[0]).toMatchObject({ Title: 'A', URL: 'https://a.example', Snippet: 'alpha' });
        expect(result.Hits?.[0].PublishedAt?.toISOString()).toBe('2026-10-30T00:00:00.000Z');
        expect(result.Hits?.[1].Snippet).toBe('');
    });

    it('clamps max results to the 50-result cap and maps a date range', async () => {
        httpPostMock.mockResolvedValue({ Data: { results: [] } });
        const provider = await makeProvider('k');
        await provider.ExecuteSearch(
            {
                Query: 'q',
                MaxResults: 200,
                IncludeDomains: ['a.com', 'b.com'],
                Freshness: { From: new Date('2026-01-01T00:00:00Z'), To: new Date('2026-02-01T00:00:00Z') },
            },
            USER,
        );
        expect(httpPostMock.mock.calls[0][1]).toEqual({
            query: 'q site:a.com OR site:b.com',
            max_results: 50,
            published_after: '2026-01-01',
            published_before: '2026-02-01',
        });
    });

    it('treats an empty body as transient so the engine fails over', async () => {
        httpPostMock.mockResolvedValue({ Data: null });
        const provider = await makeProvider('k');
        const result = await provider.ExecuteSearch({ Query: 'q' }, USER);
        expect(result.Success).toBe(false);
        expect(result.FailureKind).toBe('transient');
    });
});
