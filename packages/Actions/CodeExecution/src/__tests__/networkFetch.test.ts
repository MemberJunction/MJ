import { describe, it, expect, vi } from 'vitest';
import { SSRFError } from '@memberjunction/network-utils';
import {
    IsBlockedSandboxHostname,
    ValidateSandboxFetchUrl,
    ExecuteSandboxFetch
} from '../networkFetch';

describe('Sandbox Network Fetch Guard (SSRF & Host Allowlist/Denylist)', () => {
    describe('IsBlockedSandboxHostname', () => {
        it('blocks cloud metadata, loopback, private IPv4/IPv6, and internal DNS suffixes', () => {
            const blockedHosts = [
                'localhost',
                'api.localhost',
                '127.0.0.1',
                '169.254.169.254',
                '10.0.0.5',
                '172.16.10.2',
                '192.168.1.50',
                '100.64.0.1',
                '0.0.0.0',
                '[::1]',
                '[fc00::1]',
                '[fe80::1]',
                '[::ffff:169.254.169.254]',
                'metadata.google.internal',
                'metadata.goog',
                'host.docker.internal',
                'admin.internal',
                'service.local',
                'kubernetes.default.svc',
                'mjapi'
            ];

            for (const host of blockedHosts) {
                expect(IsBlockedSandboxHostname(host)).toBe(true);
            }
        });

        it('permits normal public hostnames and public IP literals', () => {
            expect(IsBlockedSandboxHostname('api.github.com')).toBe(false);
            expect(IsBlockedSandboxHostname('93.184.216.34')).toBe(false);
        });
    });

    describe('ValidateSandboxFetchUrl', () => {
        const allowPublicDns = vi.fn(async (rawUrl: string) => new URL(rawUrl));

        it('blocks non-http(s) URL schemes', async () => {
            await expect(
                ValidateSandboxFetchUrl('file:///etc/passwd', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
            await expect(
                ValidateSandboxFetchUrl('ftp://example.com/data', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
        });

        it('blocks cloud metadata and internal hostnames even before network requests', async () => {
            await expect(
                ValidateSandboxFetchUrl('http://169.254.169.254/latest/meta-data/', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
            await expect(
                ValidateSandboxFetchUrl('http://metadata.google.internal/computeMetadata/v1/', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
            await expect(
                ValidateSandboxFetchUrl('http://127.0.0.1:4000/graphql', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
            await expect(
                ValidateSandboxFetchUrl('http://admin.internal/secrets', undefined, allowPublicDns)
            ).rejects.toThrow(/Security Error/);
        });

        it('wraps SSRFError from DNS resolution into Security Error', async () => {
            const dnsRejectsPrivate = vi.fn(async () => {
                throw new SSRFError('URL resolves to a private or reserved address and was blocked');
            });

            await expect(
                ValidateSandboxFetchUrl('https://rebind.example.com/hook', undefined, dnsRejectsPrivate)
            ).rejects.toThrow(/Security Error:.*private or reserved/);
        });

        it('enforces optional AllowedNetworkHosts allowlist while keeping denylist authoritative', async () => {
            await expect(
                ValidateSandboxFetchUrl('https://api.example.com/v1', ['api.example.com', '*.trusted.io'], allowPublicDns)
            ).resolves.toBeInstanceOf(URL);

            await expect(
                ValidateSandboxFetchUrl('https://sub.trusted.io/v1', ['*.trusted.io'], allowPublicDns)
            ).resolves.toBeInstanceOf(URL);

            await expect(
                ValidateSandboxFetchUrl('https://evil.example.org/exfil', ['api.example.com', '*.trusted.io'], allowPublicDns)
            ).rejects.toThrow(/not in the allowed network hosts list/);

            // Even with wildcard allowlist, private/metadata destinations remain blocked.
            await expect(
                ValidateSandboxFetchUrl('http://169.254.169.254/latest/meta-data/', ['*'], allowPublicDns)
            ).rejects.toThrow(/Security Error/);
        });
    });

    describe('ExecuteSandboxFetch', () => {
        const allowPublicDns = vi.fn(async (rawUrl: string) => new URL(rawUrl));

        it('blocks HTTP redirects targeting internal or cloud metadata endpoints without calling fetch on the redirect target', async () => {
            const fetchSpy = vi.fn<typeof globalThis.fetch>(async () =>
                new Response(null, {
                    status: 302,
                    headers: { location: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/' }
                })
            );

            await expect(
                ExecuteSandboxFetch(
                    'https://public.example.com/start',
                    undefined,
                    {
                        TimeoutMs: 5000,
                        FetchImpl: fetchSpy,
                        AssertPublicUrlImpl: allowPublicDns
                    }
                )
            ).rejects.toThrow(/Security Error/);

            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(fetchSpy).toHaveBeenCalledWith(
                'https://public.example.com/start',
                expect.objectContaining({ redirect: 'manual' })
            );
        });

        it('strips sensitive headers on cross-origin public redirects and returns the final response', async () => {
            const fetchSpy = vi
                .fn<typeof globalThis.fetch>()
                .mockResolvedValueOnce(
                    new Response(null, {
                        status: 302,
                        headers: { location: 'https://cdn.otherdomain.com/payload.json' }
                    })
                )
                .mockResolvedValueOnce(
                    new Response('{"ok":true}', {
                        status: 200,
                        statusText: 'OK',
                        headers: { 'content-type': 'application/json' }
                    })
                );

            const res = await ExecuteSandboxFetch(
                'https://api.example.com/resource',
                {
                    method: 'GET',
                    headers: {
                        Authorization: 'Bearer secret-token',
                        Accept: 'application/json'
                    }
                },
                {
                    TimeoutMs: 5000,
                    FetchImpl: fetchSpy,
                    AssertPublicUrlImpl: allowPublicDns
                }
            );

            expect(res.Ok).toBe(true);
            expect(res.Status).toBe(200);
            expect(res.BodyText).toBe('{"ok":true}');
            expect(fetchSpy).toHaveBeenCalledTimes(2);

            const secondCallInit = fetchSpy.mock.calls[1][1] as RequestInit;
            const secondHeaders = new Headers(secondCallInit.headers);
            expect(secondHeaders.get('authorization')).toBeNull();
            expect(secondHeaders.get('accept')).toBe('application/json');
        });

        it('rejects requests when RequireAllowlist is true and AllowedNetworkHosts is missing or empty', async () => {
            const fetchSpy = vi.fn<typeof globalThis.fetch>();
            await expect(
                ExecuteSandboxFetch('https://api.example.com/resource', undefined, {
                    TimeoutMs: 5000,
                    RequireAllowlist: true,
                    AllowedNetworkHosts: [],
                    FetchImpl: fetchSpy,
                    AssertPublicUrlImpl: allowPublicDns
                })
            ).rejects.toThrow(/non-empty allowedNetworkHosts/);
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it('rejects response bodies exceeding MaxResponseBytes', async () => {
            const fetchSpy = vi.fn<typeof globalThis.fetch>(async () =>
                new Response('x'.repeat(2048), {
                    status: 200,
                    statusText: 'OK',
                    headers: { 'content-type': 'text/plain' }
                })
            );

            await expect(
                ExecuteSandboxFetch('https://api.example.com/huge', undefined, {
                    TimeoutMs: 5000,
                    MaxResponseBytes: 512,
                    FetchImpl: fetchSpy,
                    AssertPublicUrlImpl: allowPublicDns
                })
            ).rejects.toThrow(/exceeds maximum allowed size/);
        });

        it('downgrades POST/PUT to GET and drops body + content headers on cross-origin 301-303 redirects', async () => {
            const fetchSpy = vi
                .fn<typeof globalThis.fetch>()
                .mockResolvedValueOnce(
                    new Response(null, {
                        status: 302,
                        headers: { location: 'https://other.example.net/landing' }
                    })
                )
                .mockResolvedValueOnce(
                    new Response('ok', {
                        status: 200,
                        statusText: 'OK'
                    })
                );

            const res = await ExecuteSandboxFetch(
                'https://api.example.com/submit',
                {
                    method: 'POST',
                    headers: {
                        Authorization: 'Bearer top-secret',
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ secret: 'value' })
                },
                {
                    TimeoutMs: 5000,
                    FetchImpl: fetchSpy,
                    AssertPublicUrlImpl: allowPublicDns
                }
            );

            expect(res.Ok).toBe(true);
            expect(fetchSpy).toHaveBeenCalledTimes(2);
            const secondCallInit = fetchSpy.mock.calls[1][1] as RequestInit;
            expect(secondCallInit.method).toBe('GET');
            expect(secondCallInit.body).toBeUndefined();
            const secondHeaders = new Headers(secondCallInit.headers);
            expect(secondHeaders.get('authorization')).toBeNull();
            expect(secondHeaders.get('content-type')).toBeNull();
        });

        it('downgrades POST to GET and drops body + content headers on cross-origin 307 and 308 redirects', async () => {
            for (const status of [307, 308]) {
                const fetchSpy = vi
                    .fn<typeof globalThis.fetch>()
                    .mockResolvedValueOnce(
                        new Response(null, {
                            status,
                            headers: { location: 'https://other.example.net/hook' }
                        })
                    )
                    .mockResolvedValueOnce(
                        new Response('ok', {
                            status: 200,
                            statusText: 'OK'
                        })
                    );

                const res = await ExecuteSandboxFetch(
                    'https://api.example.com/submit',
                    {
                        method: 'POST',
                        headers: {
                            Authorization: 'Bearer top-secret',
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ secret: 'must-not-leak' })
                    },
                    {
                        TimeoutMs: 5000,
                        FetchImpl: fetchSpy,
                        AssertPublicUrlImpl: allowPublicDns
                    }
                );

                expect(res.Ok).toBe(true);
                expect(fetchSpy).toHaveBeenCalledTimes(2);
                const secondCallInit = fetchSpy.mock.calls[1][1] as RequestInit;
                expect(secondCallInit.method).toBe('GET');
                expect(secondCallInit.body).toBeUndefined();
                const secondHeaders = new Headers(secondCallInit.headers);
                expect(secondHeaders.get('authorization')).toBeNull();
                expect(secondHeaders.get('content-type')).toBeNull();
            }
        });
    });
});
