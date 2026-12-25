import { describe, expect, it, vi } from 'vitest';
import { MJ_DEFAULT_SEEDS } from '@memberjunction/theme-engine';
import { ResolveMobileEnv } from '@/config/env';
import {
    BuildMobileApiBaseUrl,
    BuildMobileClientVersionPolicyUrl,
    BuildMobileLoginScreenUrl,
    HydrateMobileBrandAndVersionPolicy,
    IsSafeMobileLogoUrl,
    MobileRuntimeBrandCoordinator,
    PickMobileLogoUrl,
    ReadStampedMobileBrandConfig,
    ResolveEffectiveMobileBrand,
    ResolveEffectiveMobileServerUrl,
    type StampedMobileBrandConfig,
} from '@/brand/runtime-brand-hydration';
import { DeriveMobileTheme } from '@/theme/ThemeContext';

const ACME_STAMPED_EXTRA = {
    slug: 'acme-member-hub',
    displayName: 'Acme Member Hub',
    api: {
        defaultServerUrl: 'https://api.acme-assoc.org/graphql',
        allowServerSwitching: false,
    },
    themeFallback: {
        primary: '#0F2A44',
        accent: '#E86F3A',
        neutralChroma: 0.025,
        radius: 10,
    },
    logos: {
        lightMarkURL: 'https://cdn.acme-assoc.org/logo-light.png',
        darkMarkURL: 'https://cdn.acme-assoc.org/logo-dark.png',
    },
};

describe('MobileApp runtime brand hydration & version policy', () => {
    it('reads and sanitizes stamped brand-stamped.json metadata from expoConfig.extra.mjBrand', () => {
        const stamped = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);
        expect(stamped.Slug).toBe('acme-member-hub');
        expect(stamped.DisplayName).toBe('Acme Member Hub');
        expect(stamped.AllowServerSwitching).toBe(false);
        expect(stamped.ThemeFallback?.primary).toBe('#0F2A44');
        expect(stamped.ThemeFallback?.accent).toBe('#E86F3A');
        expect(stamped.Logos.lightMarkURL).toBe('https://cdn.acme-assoc.org/logo-light.png');
        expect(stamped.Logos.darkMarkURL).toBe('https://cdn.acme-assoc.org/logo-dark.png');
    });

    it('drops unsafe logo URLs and invalid hex colors from stamped config', () => {
        const stamped = ReadStampedMobileBrandConfig({
            slug: 'acme-member-hub',
            displayName: 'Acme <script>Hub</script>',
            themeFallback: { primary: 'not-a-hex' },
            logos: {
                lightMarkURL: 'javascript:alert(1)',
                darkMarkURL: 'https://cdn.acme-assoc.org/safe-dark.png',
            },
        });
        expect(stamped.DisplayName).toBe('Acme scriptHub/script');
        expect(stamped.ThemeFallback).toBeNull();
        expect(stamped.Logos.lightMarkURL).toBeUndefined();
        expect(stamped.Logos.darkMarkURL).toBe('https://cdn.acme-assoc.org/safe-dark.png');
    });

    it('builds scoped /auth/login-screen and /client-version-policy URLs', () => {
        const base = BuildMobileApiBaseUrl('https://api.acme-assoc.org/graphql/');
        expect(base).toBe('https://api.acme-assoc.org');
        expect(BuildMobileLoginScreenUrl(base, 'acme-member-hub')).toBe(
            'https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub',
        );
        expect(
            BuildMobileClientVersionPolicyUrl(base, {
                Platform: 'ios',
                AppSlug: 'acme-member-hub',
                CurrentVersion: '6.2.0',
            }),
        ).toBe(
            'https://api.acme-assoc.org/client-version-policy?platform=ios&appSlug=acme-member-hub&currentVersion=6.2.0',
        );
    });

    it('selects dark vs light logo variant based on active color mode', () => {
        const logos = {
            lightMarkURL: 'https://cdn.acme-assoc.org/light.png',
            darkMarkURL: 'https://cdn.acme-assoc.org/dark.png',
        };
        expect(PickMobileLogoUrl(logos, false)).toBe('https://cdn.acme-assoc.org/light.png');
        expect(PickMobileLogoUrl(logos, true)).toBe('https://cdn.acme-assoc.org/dark.png');
    });

    it('hydrates remote login-screen seeds/logos and enforces hard-update when forceUpdate is true', async () => {
        const requestedUrls: string[] = [];
        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            requestedUrls.push(url);
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Acme Brand Theme',
                        DisplayName: 'Acme Member Portal',
                        Design: null,
                        Seeds: { primary: '#1E3A8A', accent: '#F59E0B', radius: 12 },
                        Logos: {
                            lightMarkURL: 'https://cdn.acme-assoc.org/remote-light.png',
                            darkMarkURL: 'https://cdn.acme-assoc.org/remote-dark.png',
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            return new Response(
                JSON.stringify({
                    minSupportedVersion: '6.3.0',
                    recommendedVersion: '6.4.0',
                    updateUrl: 'https://apps.apple.com/app/id1234567890',
                    releaseNotesUrl: 'https://releases.acme-assoc.org/mobile',
                    forceUpdate: true,
                    message: 'Please upgrade to v6.3.0+.',
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        }) as unknown as typeof fetch;

        const stamped = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);
        const result = await HydrateMobileBrandAndVersionPolicy({
            GraphqlUrl: 'https://api.acme-assoc.org/graphql',
            CurrentVersion: '6.2.0',
            PlatformOs: 'ios',
            StampedBrand: stamped,
            FetchImpl: fetchMock,
        });

        expect(requestedUrls).toContain('https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub');
        expect(requestedUrls).toContain(
            'https://api.acme-assoc.org/client-version-policy?platform=ios&appSlug=acme-member-hub&currentVersion=6.2.0',
        );
        expect(result.Brand.Source).toBe('remote');
        expect(result.Brand.DisplayName).toBe('Acme Member Portal');
        expect(result.Brand.Seeds.primary).toBe('#1E3A8A');
        expect(result.Brand.Logos.lightMarkURL).toBe('https://cdn.acme-assoc.org/remote-light.png');
        expect(result.ForceUpdateRequired).toBe(true);
        expect(result.VersionPolicy?.updateUrl).toBe('https://apps.apple.com/app/id1234567890');

        // Verify ThemeEngine.Derive updates both light and dark palettes from remote seeds
        const lightTheme = DeriveMobileTheme('light', result.Brand.Seeds);
        const darkTheme = DeriveMobileTheme('dark', result.Brand.Seeds);
        const defaultLight = DeriveMobileTheme('light', MJ_DEFAULT_SEEDS);
        expect(lightTheme.Colors.brand).not.toBe(defaultLight.Colors.brand);
        expect(darkTheme.Colors.brand).not.toBe(lightTheme.Colors.brand);
    });

    it('falls back cleanly to brand-stamped.json themeFallback when offline', async () => {
        const offlineFetch = vi.fn(async () => {
            throw new Error('Network request failed');
        }) as unknown as typeof fetch;

        const stamped: StampedMobileBrandConfig = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);
        const result = await HydrateMobileBrandAndVersionPolicy({
            GraphqlUrl: 'https://api.acme-assoc.org/graphql',
            CurrentVersion: '6.3.0',
            PlatformOs: 'android',
            StampedBrand: stamped,
            FetchImpl: offlineFetch,
        });

        expect(result.Brand.Source).toBe('fallback');
        expect(result.Brand.DisplayName).toBe('Acme Member Hub');
        expect(result.Brand.Seeds.primary).toBe('#0F2A44');
        expect(result.Brand.Logos.lightMarkURL).toBe('https://cdn.acme-assoc.org/logo-light.png');
        expect(result.VersionPolicy).toBeNull();
        expect(result.ForceUpdateRequired).toBe(false);
    });

    it('supports Tier 1 container app switching via AppSlugOverride without mutating stamped fallback', () => {
        const defaultStamped = ReadStampedMobileBrandConfig(undefined);
        const switched = ResolveEffectiveMobileBrand(
            {
                ThemeName: 'Northstar Ops',
                DisplayName: 'Northstar Ops',
                Design: null,
                Seeds: { primary: '#0B6E4F', accent: '#F4A261' },
                Logos: { lightMarkURL: 'https://cdn.northstar-demo.example/mark.png' },
            },
            defaultStamped,
            'northstar-ops',
        );
        expect(switched.Slug).toBe('northstar-ops');
        expect(switched.DisplayName).toBe('Northstar Ops');
        expect(switched.Seeds.primary).toBe('#0B6E4F');
        expect(switched.Source).toBe('remote');
    });

    it('prefers stamped DefaultServerUrl when EXPO_PUBLIC_MJ_GRAPHQL_URL is unset and preserves Tier 1 switched slug across post-auth refresh (P1-3)', async () => {
        const seenUrls: string[] = [];
        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            seenUrls.push(url);
            return new Response(JSON.stringify({}), { status: 200 });
        }) as unknown as typeof fetch;

        // Zero-edit white-label build: EXPO_PUBLIC_MJ_GRAPHQL_URL is unset, mjBrand.api.defaultServerUrl is stamped
        const defaultEnv = ResolveMobileEnv({}, 'ios');
        const stamped = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);

        const effectiveUrl = ResolveEffectiveMobileServerUrl({
            ExplicitGraphqlEnvUrl: defaultEnv.ExplicitGraphqlUrl,
            FallbackEnvGraphqlUrl: defaultEnv.graphqlUrl,
            StampedBrand: stamped,
        });
        await HydrateMobileBrandAndVersionPolicy({
            GraphqlUrl: effectiveUrl,
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            StampedBrand: stamped,
            FetchImpl: fetchMock,
        });

        expect(seenUrls[0]).toBe('https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub');

        // Tier 1 coordinator preserves switched tenant URL & slug across post-auth no-arg refresh
        const tier1Stamped = ReadStampedMobileBrandConfig(undefined);
        const coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: tier1Stamped,
            ExplicitGraphqlEnvUrl: defaultEnv.ExplicitGraphqlUrl,
            FallbackEnvGraphqlUrl: defaultEnv.graphqlUrl,
        });
        const tier1Urls: string[] = [];
        const tier1Fetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            tier1Urls.push(url);
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Northstar Ops',
                        DisplayName: 'Northstar Ops',
                        Design: null,
                        Seeds: { primary: '#0B6E4F' },
                        Logos: { lightMarkURL: 'https://cdn.northstar.example/mark.png' },
                    }),
                    { status: 200 },
                );
            }
            return new Response(
                JSON.stringify({
                    minSupportedVersion: '99.0.0',
                    recommendedVersion: '99.1.0',
                    updateUrl: 'https://apps.apple.com/app/id999999999',
                    releaseNotesUrl: null,
                    forceUpdate: true,
                    message: 'Update required.',
                }),
                { status: 200 },
            );
        }) as unknown as typeof fetch;

        const switchedSnap = await coordinator.Refresh({
            OverrideServerUrl: 'https://api.northstar.example/graphql',
            OverrideAppSlug: 'northstar-ops',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: tier1Fetch,
        });
        expect(switchedSnap?.Brand.DisplayName).toBe('Northstar Ops');
        expect(switchedSnap?.ActiveAppSlug).toBe('northstar-ops');
        expect(switchedSnap?.ActiveGraphqlUrl).toBe('https://api.northstar.example/graphql');
        expect(switchedSnap?.ActiveGraphqlWsUrl).toBe('wss://api.northstar.example/graphql');
        expect(switchedSnap?.ForceUpdateRequired).toBe(true);

        // Post-auth bootWith() calls Refresh() with no override args: must NOT clobber switched tenant
        tier1Urls.length = 0;
        const postAuthSnap = await coordinator.Refresh({
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: tier1Fetch,
        });
        expect(tier1Urls[0]).toBe('https://api.northstar.example/auth/login-screen?appSlug=northstar-ops');
        expect(postAuthSnap?.Brand.DisplayName).toBe('Northstar Ops');
        expect(postAuthSnap?.ActiveAppSlug).toBe('northstar-ops');
    });

    it('discards stale out-of-order responses, preserves ForceUpdateRequired on transient offline refresh, and enforces AllowServerSwitching=false (P1-3)', async () => {
        const defaultEnv = ResolveMobileEnv({}, 'ios');
        const tier1Stamped = ReadStampedMobileBrandConfig(undefined);
        const coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: tier1Stamped,
            ExplicitGraphqlEnvUrl: defaultEnv.ExplicitGraphqlUrl,
            FallbackEnvGraphqlUrl: defaultEnv.graphqlUrl,
        });

        const rejectSlowBoots: Array<(err: Error) => void> = [];
        const slowFetch = vi.fn((input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.startsWith('http://localhost:4000/')) {
                return new Promise<Response>((_resolve, reject) => {
                    rejectSlowBoots.push(reject);
                });
            }
            if (url.includes('/auth/login-screen')) {
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            ThemeName: 'Tenant B',
                            DisplayName: 'Tenant B Portal',
                            Design: null,
                            Seeds: { primary: '#1E3A8A' },
                            Logos: {},
                        }),
                        { status: 200 },
                    ),
                );
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        minSupportedVersion: '99.0.0',
                        recommendedVersion: null,
                        updateUrl: 'https://apps.apple.com/app/id123456',
                        releaseNotesUrl: null,
                        forceUpdate: true,
                        message: 'Mandatory update.',
                    }),
                    { status: 200 },
                ),
            );
        }) as unknown as typeof fetch;

        const stalePromise = coordinator.Refresh({ CurrentVersion: '6.3.0', PlatformOs: 'ios', FetchImpl: slowFetch });
        const freshSnap = await coordinator.Refresh({
            OverrideServerUrl: 'https://api.tenant-b.example',
            OverrideAppSlug: 'tenant-b',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: slowFetch,
        });
        expect(freshSnap?.ForceUpdateRequired).toBe(true);
        expect(freshSnap?.Brand.DisplayName).toBe('Tenant B Portal');
        expect(freshSnap?.ActiveGraphqlUrl).toBe('https://api.tenant-b.example/graphql');

        // Stale boot failure settles later and must be discarded (returns null)
        for (const rejectSlow of rejectSlowBoots) {
            rejectSlow(new Error('ETIMEDOUT'));
        }
        expect(await stalePromise).toBeNull();
        expect(coordinator.Snapshot.ForceUpdateRequired).toBe(true);
        expect(coordinator.Snapshot.Brand.DisplayName).toBe('Tenant B Portal');

        // Transient offline refresh against the same server must preserve ForceUpdateRequired & branding
        const offlineFetch = vi.fn(async () => {
            throw new Error('Network request failed');
        }) as unknown as typeof fetch;
        const afterOffline = await coordinator.Refresh({
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: offlineFetch,
        });
        expect(afterOffline?.ForceUpdateRequired).toBe(true);
        expect(afterOffline?.Brand.DisplayName).toBe('Tenant B Portal');

        // Tier 2/3 pinned build ignores overrideServerUrl when AllowServerSwitching is false
        const pinnedStamped = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);
        const pinnedCoord = new MobileRuntimeBrandCoordinator({
            StampedBrand: pinnedStamped,
            ExplicitGraphqlEnvUrl: defaultEnv.ExplicitGraphqlUrl,
            FallbackEnvGraphqlUrl: defaultEnv.graphqlUrl,
        });
        const pinnedSeen: string[] = [];
        await pinnedCoord.Refresh({
            OverrideServerUrl: 'https://evil-tenant.example/graphql',
            OverrideAppSlug: 'evil-slug',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: vi.fn(async (input: string | URL | Request) => {
                pinnedSeen.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
                return new Response(JSON.stringify({}), { status: 200 });
            }) as unknown as typeof fetch,
        });
        expect(pinnedSeen[0]).toBe('https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub');
        expect(pinnedCoord.GetActiveGraphqlEndpoints()).toEqual({
            GraphqlUrl: 'https://api.acme-assoc.org/graphql',
            GraphqlWsUrl: 'wss://api.acme-assoc.org/graphql',
        });
    });

    it('rejects unanchored trailing payloads, control chars, protocol-relative URLs, and non-base64 data URIs in mobile logo validation (P2-1)', () => {
        expect(IsSafeMobileLogoUrl('https://cdn.acme-assoc.org/logo-light.png')).toBe(true);
        expect(IsSafeMobileLogoUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);

        const unsafeCandidates = [
            'https://cdn.example/a.png" trailing',
            'https://cdn.example/a.png trailing',
            'https://cdn.example/a.png\r\nfoo',
            'data:image/png;base64,iVBORw0KGgo=\rfoo',
            'data:image/svg+xml,<svg onload=alert(1)>',
            '//attacker.example/logo.png',
            'http://attacker.example/logo.png',
            'javascript:alert(1)',
        ];
        for (const candidate of unsafeCandidates) {
            expect(IsSafeMobileLogoUrl(candidate)).toBe(false);
            expect(PickMobileLogoUrl({ lightMarkURL: candidate }, false)).toBeNull();
            const stamped = ReadStampedMobileBrandConfig({
                slug: 'acme-member-hub',
                logos: { lightMarkURL: candidate },
            });
            expect(stamped.Logos.lightMarkURL).toBeUndefined();
        }
    });

    it('preserves previously discovered auth providers on the same server when /auth/providers returns 503 while /auth/login-screen succeeds (F-2)', async () => {
        const defaultEnv = ResolveMobileEnv({}, 'ios');
        const tier1Stamped = ReadStampedMobileBrandConfig(undefined);
        const coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: tier1Stamped,
            ExplicitGraphqlEnvUrl: defaultEnv.ExplicitGraphqlUrl,
            FallbackEnvGraphqlUrl: defaultEnv.graphqlUrl,
        });

        // 1. Initial load succeeds for login-screen, version-policy, and /auth/providers
        const healthyFetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/auth/providers')) {
                return new Response(
                    JSON.stringify({
                        providers: [
                            {
                                name: 'auth0',
                                driverClass: 'Auth0AuthProvider',
                                displayName: 'Acme SSO',
                                sequence: 1,
                                isDefault: true,
                                clientId: 'client-123',
                                domain: 'acme.us.auth0.com',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Acme',
                        DisplayName: 'Acme Portal',
                        Design: null,
                        Seeds: { primary: '#1E3A8A' },
                        Logos: {},
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as unknown as typeof fetch;

        const first = await coordinator.Refresh({
            OverrideServerUrl: 'https://api.acme-assoc.org/graphql',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: healthyFetch,
            RequireReachable: true,
        });
        expect(first?.Reachable).toBe(true);
        expect(first?.DiscoveredProviders).toHaveLength(1);
        expect(first?.DiscoveredProviders[0]?.displayName).toBe('Acme SSO');

        // 2. Subsequent refresh on the SAME server: login-screen returns 200, but /auth/providers returns 503
        const partialFailureFetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/auth/providers')) {
                return new Response('Service Unavailable', { status: 503 });
            }
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Acme',
                        DisplayName: 'Acme Portal',
                        Design: null,
                        Seeds: { primary: '#1E3A8A' },
                        Logos: {},
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as unknown as typeof fetch;

        const afterPartialFailure = await coordinator.Refresh({
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: partialFailureFetch,
        });
        expect(afterPartialFailure?.Reachable).toBe(true);
        expect(afterPartialFailure?.CatalogReachable).toBe(false);
        expect(afterPartialFailure?.DiscoveredProviders).toHaveLength(1);
        expect(afterPartialFailure?.DiscoveredProviders[0]?.displayName).toBe('Acme SSO');

        // 3. Switching to a DIFFERENT server whose /auth/providers returns 503 must NOT leak prior server's providers
        const otherServerPartialFailure = await coordinator.Refresh({
            OverrideServerUrl: 'https://api.other-tenant.org/graphql',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: partialFailureFetch,
            RequireReachable: true,
        });
        expect(otherServerPartialFailure?.Reachable).toBe(true);
        expect(otherServerPartialFailure?.CatalogReachable).toBe(false);
        expect(otherServerPartialFailure?.DiscoveredProviders).toEqual([]);

        // 4. Authoritative 200 empty catalog on a previously healthy server DOES replace the list with []
        await coordinator.Refresh({
            OverrideServerUrl: 'https://api.acme-assoc.org/graphql',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: healthyFetch,
            RequireReachable: true,
        });
        const emptyCatalogFetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/auth/providers')) {
                return new Response(JSON.stringify({ providers: [] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as unknown as typeof fetch;

        const afterAuthoritativeEmpty = await coordinator.Refresh({
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: emptyCatalogFetch,
        });
        expect(afterAuthoritativeEmpty?.CatalogReachable).toBe(true);
        expect(afterAuthoritativeEmpty?.DiscoveredProviders).toEqual([]);
    });

    it('ResetToDefaultServer clears a switched Tier 1 forceUpdate lockout and is a strict no-op on Tier 3 locked builds (F-3)', async () => {
        const forceUpdateFetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/client-version-policy')) {
                return new Response(
                    JSON.stringify({
                        minSupportedVersion: '9.0.0',
                        recommendedVersion: '9.0.0',
                        updateUrl: null,
                        releaseNotesUrl: null,
                        forceUpdate: true,
                        message: 'Tenant requires v9.0.0',
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            if (url.includes('/auth/providers')) {
                return new Response(JSON.stringify({ providers: [] }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        }) as unknown as typeof fetch;

        // 1. Tier 1 Container: switch to a strict workspace that returns forceUpdate: true, then reset back
        const tier1Stamped = ReadStampedMobileBrandConfig({
            slug: 'mj-mobile',
            displayName: 'MemberJunction',
            api: {
                defaultServerUrl: 'https://default.mj.org/graphql',
                allowServerSwitching: true,
            },
        });
        const tier1Coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: tier1Stamped,
            FallbackEnvGraphqlUrl: 'http://localhost:4000/graphql',
        });

        const lockedSnap = await tier1Coordinator.Refresh({
            OverrideServerUrl: 'https://strict-tenant.example.org/graphql',
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: forceUpdateFetch,
            RequireReachable: true,
        });
        expect(lockedSnap?.ForceUpdateRequired).toBe(true);
        expect(lockedSnap?.HasSwitchedFromStampedServer).toBe(true);
        expect(lockedSnap?.ActiveGraphqlUrl).toBe('https://strict-tenant.example.org/graphql');

        const resetSnap = tier1Coordinator.ResetToDefaultServer();
        expect(resetSnap.ForceUpdateRequired).toBe(false);
        expect(resetSnap.HasSwitchedFromStampedServer).toBe(false);
        expect(resetSnap.ActiveGraphqlUrl).toBe('https://default.mj.org/graphql');
        expect(resetSnap.VersionPolicy).toBeNull();

        // 2. Tier 3 Locked Build: ResetToDefaultServer is a strict no-op (never dismisses HardUpdateModal)
        const tier3Stamped = ReadStampedMobileBrandConfig(ACME_STAMPED_EXTRA);
        const tier3Coordinator = new MobileRuntimeBrandCoordinator({
            StampedBrand: tier3Stamped,
            FallbackEnvGraphqlUrl: 'http://localhost:4000/graphql',
        });
        const tier3Locked = await tier3Coordinator.Refresh({
            CurrentVersion: '6.3.0',
            PlatformOs: 'ios',
            FetchImpl: forceUpdateFetch,
        });
        expect(tier3Locked?.ForceUpdateRequired).toBe(true);
        expect(tier3Locked?.HasSwitchedFromStampedServer).toBe(false);

        const afterTier3Reset = tier3Coordinator.ResetToDefaultServer();
        expect(afterTier3Reset.ForceUpdateRequired).toBe(true);
        expect(afterTier3Reset.ActiveGraphqlUrl).toBe('https://api.acme-assoc.org/graphql');
    });
});
