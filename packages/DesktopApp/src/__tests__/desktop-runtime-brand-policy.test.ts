import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    BuildDesktopApiBaseUrl,
    BuildDesktopClientVersionPolicyUrl,
    BuildDesktopLoginScreenUrl,
    BuildDesktopOverlayThemeCss,
    FetchDesktopClientVersionPolicy,
    FetchDesktopLoginScreen,
    IsSafeDesktopLogoUrl,
    MapDesktopPlatformToPolicyPlatform,
    PickDesktopBrandLogoUrl,
} from '../main/desktop-runtime-policy.js';
import { SanitizeDesktopRuntimeBrandConfig } from '../main/desktop-brand-config.js';

describe('DesktopApp runtime brand hydration & version policy', () => {
    it('maps Electron platforms and constructs scoped login-screen and policy URLs', () => {
        expect(MapDesktopPlatformToPolicyPlatform('darwin')).toBe('macos');
        expect(MapDesktopPlatformToPolicyPlatform('win32')).toBe('windows');
        expect(MapDesktopPlatformToPolicyPlatform('linux')).toBe('linux');

        expect(BuildDesktopApiBaseUrl('https://api.acme-assoc.org/graphql/')).toBe('https://api.acme-assoc.org');
        expect(BuildDesktopLoginScreenUrl('https://api.acme-assoc.org/graphql', 'acme-member-hub')).toBe(
            'https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub'
        );
        expect(
            BuildDesktopClientVersionPolicyUrl('https://api.acme-assoc.org/graphql', {
                Platform: 'darwin',
                AppSlug: 'acme-member-hub',
                CurrentVersion: '6.2.0',
            })
        ).toBe(
            'https://api.acme-assoc.org/client-version-policy?platform=macos&appSlug=acme-member-hub&currentVersion=6.2.0'
        );
    });

    it('fetches and sanitizes GET /auth/login-screen?appSlug= and GET /client-version-policy', async () => {
        const seenUrls: string[] = [];
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            seenUrls.push(url);
            if (url.includes('/auth/login-screen')) {
                return new Response(
                    JSON.stringify({
                        ThemeName: 'Acme Brand Theme',
                        DisplayName: 'Acme Member Hub',
                        Design: null,
                        Seeds: { primary: '#0F2A44', accent: '#E86F3A', radius: 10 },
                        Logos: {
                            lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.svg',
                            darkMarkURL: 'https://cdn.acme-assoc.org/mark-dark.svg',
                        },
                        AuthProviders: [{ name: 'Auth0', displayName: 'Acme SSO', type: 'auth0', driverClass: 'Auth0' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    minSupportedVersion: '6.3.0',
                    recommendedVersion: '6.4.0',
                    updateUrl: 'https://downloads.acme-assoc.org/desktop/acme-member-hub.dmg',
                    releaseNotesUrl: 'https://releases.acme-assoc.org/desktop',
                    forceUpdate: true,
                    message: 'A mandatory update is required.',
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const screen = await FetchDesktopLoginScreen('https://api.acme-assoc.org/graphql', 'acme-member-hub', {
            FetchImpl: mockFetch,
        });
        const policy = await FetchDesktopClientVersionPolicy(
            'https://api.acme-assoc.org/graphql',
            { Platform: 'darwin', AppSlug: 'acme-member-hub', CurrentVersion: '6.2.0' },
            { FetchImpl: mockFetch }
        );

        expect(seenUrls).toEqual([
            'https://api.acme-assoc.org/auth/login-screen?appSlug=acme-member-hub',
            'https://api.acme-assoc.org/client-version-policy?platform=macos&appSlug=acme-member-hub&currentVersion=6.2.0',
        ]);
        expect(screen?.DisplayName).toBe('Acme Member Hub');
        expect(screen?.Seeds?.primary).toBe('#0F2A44');
        expect(screen?.Logos.darkMarkURL).toBe('https://cdn.acme-assoc.org/mark-dark.svg');
        expect(policy).toEqual({
            minSupportedVersion: '6.3.0',
            recommendedVersion: '6.4.0',
            updateUrl: 'https://downloads.acme-assoc.org/desktop/acme-member-hub.dmg',
            releaseNotesUrl: 'https://releases.acme-assoc.org/desktop',
            forceUpdate: true,
            message: 'A mandatory update is required.',
        });
    });

    it('returns null without throwing when offline and strips unsafe policy URLs', async () => {
        const offlineFetch = vi.fn(async () => {
            throw new Error('ECONNREFUSED');
        }) as unknown as typeof fetch;

        expect(
            await FetchDesktopLoginScreen('https://api.acme-assoc.org/graphql', 'acme-member-hub', {
                FetchImpl: offlineFetch,
            })
        ).toBeNull();

        const unsafeFetch = vi.fn(async () =>
            new Response(
                JSON.stringify({
                    minSupportedVersion: '6.3.0',
                    recommendedVersion: null,
                    updateUrl: 'javascript:alert(1)',
                    releaseNotesUrl: 'data:text/html,evil',
                    forceUpdate: true,
                    message: 'Update <script>now</script>',
                }),
                { status: 200 }
            )
        ) as unknown as typeof fetch;

        const policy = await FetchDesktopClientVersionPolicy(
            'https://api.acme-assoc.org/graphql',
            { Platform: 'win32', AppSlug: 'acme-member-hub', CurrentVersion: '6.0.0' },
            { FetchImpl: unsafeFetch }
        );
        expect(policy?.updateUrl).toBeNull();
        expect(policy?.releaseNotesUrl).toBeNull();
        expect(policy?.message).toBe('Update scriptnow/script');
    });

    it('derives light and dark ThemeEngine CSS custom properties and logo overrides from brand seeds', () => {
        const css = BuildDesktopOverlayThemeCss(
            'acme-member-hub',
            { primary: '#0F2A44', accent: '#E86F3A', radius: 10 },
            {
                lightMarkURL: 'https://cdn.acme-assoc.org/mark-light.svg',
                darkMarkURL: 'https://cdn.acme-assoc.org/mark-dark.svg',
            },
            { '--mj-brand-primary': '#0F2A44' }
        );
        expect(css).toContain('[data-theme-overlay="acme-member-hub"]');
        expect(css).toContain('[data-theme-overlay="acme-member-hub"][data-theme="dark"]');
        expect(css).toContain('--mj-color-brand-500:');
        expect(css).toContain('--mj-brand-primary: #0F2A44');
        expect(css).toContain('--mj-logo-mark');
    });

    it('selects light vs dark logo URL cleanly and preserves desktopControlEnabled=false from brand-stamped.json', () => {
        const logos = {
            lightMarkURL: 'https://cdn.acme-assoc.org/light.svg',
            darkMarkURL: 'https://cdn.acme-assoc.org/dark.svg',
        };
        expect(PickDesktopBrandLogoUrl(logos, 'light')).toBe('https://cdn.acme-assoc.org/light.svg');
        expect(PickDesktopBrandLogoUrl(logos, 'dark')).toBe('https://cdn.acme-assoc.org/dark.svg');
        expect(PickDesktopBrandLogoUrl({}, 'light')).toBeNull();

        const sanitized = SanitizeDesktopRuntimeBrandConfig({
            slug: 'acme-member-hub',
            displayName: 'Acme Member Hub',
            capabilities: {
                tabs: ['home', 'chats'],
                desktopControlEnabled: false,
                realtimeVoiceEnabled: true,
            },
        });
        expect(sanitized.capabilities.desktopControlEnabled).toBe(false);
    });

    it('ships visual polish fixes: official MJ bowtie logo, concise dev email placeholder, and light text on red CTAs', () => {
        const appDir = resolve(__dirname, '../../renderer-app/app');
        const connectSource = readFileSync(resolve(appDir, 'desktop-connect-screen.component.ts'), 'utf8');
        const titlebarSource = readFileSync(resolve(appDir, 'desktop-titlebar.component.ts'), 'utf8');
        const logoSource = readFileSync(resolve(appDir, 'desktop-brand-logo.component.ts'), 'utf8');
        const consentSource = readFileSync(resolve(appDir, 'desktop-control-consent-modal.component.ts'), 'utf8');
        const hudSource = readFileSync(resolve(appDir, 'desktop-control-hud.component.ts'), 'utf8');
        const minibarSource = readFileSync(resolve(appDir, 'desktop-realtime-minibar.component.ts'), 'utf8');

        // Bonus polish #1: official MJ bowtie SVG instead of generic fa-diagram-project icon
        expect(connectSource).toContain('mj-desktop-brand-logo');
        expect(connectSource).not.toContain('fa-diagram-project');
        expect(titlebarSource).toContain('mj-desktop-brand-logo');
        expect(titlebarSource).not.toContain('fa-diagram-project');
        expect(logoSource).toContain('mj-bowtie-logo');

        // Bonus polish #2: non-truncating local dev email placeholder
        expect(connectSource).toContain('Optional dev email (alex@example.com)');

        // Bonus polish #3: high-contrast semantic text pairing on Allow and Stop CTAs
        expect(consentSource).toContain('var(--mj-brand-on-primary)');
        expect(hudSource).toContain('var(--mj-text-inverse, #ffffff)');

        // desktopControlEnabled capability gate in MiniBar
        expect(minibarSource).toContain('@if (state.DesktopControlAvailable)');

        // P1-1: hard-update modal always provides retry/guidance when store-upgrade-required has no updateUrl
        const hardUpdateModalSource = readFileSync(resolve(appDir, 'desktop-hard-update-modal.component.ts'), 'utf8');
        expect(hardUpdateModalSource).toContain('hard-update-manual-guidance');
        expect(hardUpdateModalSource).toContain('Retry Update Check');

        // P1-2: hard-update modal renders outside tear-off guard and marks background surfaces inert
        const shellAppSource = readFileSync(resolve(appDir, 'desktop-shell-app.component.ts'), 'utf8');
        expect(shellAppSource).toContain('[attr.inert]="IsHardUpdateGateActive(state)');
        const tearOffCloseIdx = shellAppSource.lastIndexOf('@if (!state.IsTearOffWindow)');
        const hardUpdateRenderIdx = shellAppSource.indexOf('<mj-desktop-hard-update-modal');
        expect(hardUpdateRenderIdx).toBeGreaterThan(tearOffCloseIdx);
        expect(shellAppSource.slice(tearOffCloseIdx, hardUpdateRenderIdx)).toContain('@if (IsHardUpdateGateActive(state))');

        // P3-1: tray popover binds dynamic BrandLogos and BrandDisplayName from CompanionSummary
        const traySource = readFileSync(resolve(appDir, 'desktop-tray-popover.component.ts'), 'utf8');
        expect(traySource).toContain('[Logos]="summary.BrandLogos"');
        expect(traySource).toContain("summary.BrandDisplayName || 'MemberJunction'");
    });

    it('rejects unanchored trailing payloads, CR/LF control chars, protocol-relative //host, and non-loopback http logo URLs (P2-1)', () => {
        // Safe desktop logo URLs
        expect(IsSafeDesktopLogoUrl('https://cdn.acme-assoc.org/mark-light.svg')).toBe(true);
        expect(IsSafeDesktopLogoUrl('http://localhost:4000/assets/logo.svg')).toBe(true);
        expect(IsSafeDesktopLogoUrl('/assets/logo.png')).toBe(true);
        expect(IsSafeDesktopLogoUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);

        // Unsafe / injection payloads
        const unsafeCandidates = [
            'https://cdn.example/a.png" trailing',
            'https://cdn.example/a.png trailing',
            'https://cdn.example/a.png\r\nX-Injected: 1',
            'data:image/png;base64,iVBORw0KGgo=\rtrailing',
            'data:image/svg+xml,<svg onload=alert(1)>',
            '//attacker.example/logo.png',
            'http://attacker.example/logo.png',
            'javascript:alert(1)',
        ];
        for (const candidate of unsafeCandidates) {
            expect(IsSafeDesktopLogoUrl(candidate)).toBe(false);
            expect(PickDesktopBrandLogoUrl({ lightMarkURL: candidate }, 'light')).toBeNull();
            const sanitized = SanitizeDesktopRuntimeBrandConfig({
                slug: 'acme-member-hub',
                logos: { lightMarkURL: candidate },
            });
            expect(sanitized.logos.lightMarkURL).toBeUndefined();
            const css = BuildDesktopOverlayThemeCss(
                'acme-member-hub',
                { primary: '#0F2A44' },
                { lightMarkURL: candidate }
            );
            expect(css).not.toContain('attacker.example');
            expect(css).not.toContain('trailing');
        }
    });
});
