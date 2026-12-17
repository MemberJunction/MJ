import { describe, expect, it, vi } from 'vitest';
import { MJ_DEFAULT_SEEDS } from '@memberjunction/theme-engine';
import {
    BuildMobileApiBaseUrl,
    BuildMobileClientVersionPolicyUrl,
    BuildMobileLoginScreenUrl,
    HydrateMobileBrandAndVersionPolicy,
    PickMobileLogoUrl,
    ReadStampedMobileBrandConfig,
    ResolveEffectiveMobileBrand,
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
});
