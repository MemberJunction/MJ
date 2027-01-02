import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    InMemoryDesktopStateStore,
    NodeFsDesktopStateStore,
    type DisplayBounds,
} from '../contracts/electron-host.js';
import { DesktopSecurityError } from '../preload/desktop-preload-bridge.js';
import {
    ClampWindowBoundsToDisplays,
    ClassifyWindowOpenUrl,
    ComputeWorkspacePartitionId,
    DiscoverWorkspaceFromUrl,
    IsAllowedWindowNavigation,
    ValidateWorkspaceExplorerUrl,
    WORKSPACE_REGISTRY_STATE_KEY,
    WorkspaceRegistry,
    type SavedWorkspaceWindowBounds,
} from '../main/workspace-registry.js';

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

function createJsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('ComputeWorkspacePartitionId', () => {
    it('produces deterministic persist:ws-<8hex> partition IDs normalized by origin', () => {
        const first = ComputeWorkspacePartitionId('https://Explorer.Acme.org/');
        const second = ComputeWorkspacePartitionId('https://explorer.acme.org');
        const withDefaultPort = ComputeWorkspacePartitionId('https://explorer.acme.org:443');
        const differentOrigin = ComputeWorkspacePartitionId('https://explorer.other.org');
        const differentPort = ComputeWorkspacePartitionId('http://localhost:4201');
        const differentLoopbackPort = ComputeWorkspacePartitionId('http://localhost:4202');

        expect(first).toMatch(/^persist:ws-[0-9a-f]{8}$/);
        expect(first).toBe(second);
        expect(first).toBe(withDefaultPort);
        expect(first).not.toBe(differentOrigin);
        expect(differentPort).toMatch(/^persist:ws-[0-9a-f]{8}$/);
        expect(differentPort).not.toBe(differentLoopbackPort);
    });

    it('throws DesktopSecurityError on invalid or insecure origins', () => {
        expect(() => ComputeWorkspacePartitionId('http://evil.example.com')).toThrow(DesktopSecurityError);
        expect(() => ComputeWorkspacePartitionId('javascript:alert(1)')).toThrow(DesktopSecurityError);
        expect(() => ComputeWorkspacePartitionId('app://mj-shell')).toThrow(DesktopSecurityError);
        expect(() => ComputeWorkspacePartitionId('')).toThrow(DesktopSecurityError);
    });
});

describe('ValidateWorkspaceExplorerUrl', () => {
    it('accepts valid HTTPS and loopback HTTP URLs and normalizes them', () => {
        expect(ValidateWorkspaceExplorerUrl('https://Explorer.Acme.org/')).toEqual({
            Valid: true,
            Url: 'https://explorer.acme.org',
            Origin: 'https://explorer.acme.org',
        });
        expect(ValidateWorkspaceExplorerUrl('https://app.acme.org:8443/mj/')).toEqual({
            Valid: true,
            Url: 'https://app.acme.org:8443/mj',
            Origin: 'https://app.acme.org:8443',
        });
        expect(ValidateWorkspaceExplorerUrl('http://localhost:4201/')).toEqual({
            Valid: true,
            Url: 'http://localhost:4201',
            Origin: 'http://localhost:4201',
        });
        expect(ValidateWorkspaceExplorerUrl('http://127.0.0.1:4201')).toEqual({
            Valid: true,
            Url: 'http://127.0.0.1:4201',
            Origin: 'http://127.0.0.1:4201',
        });
        expect(ValidateWorkspaceExplorerUrl('http://[::1]:4201/')).toEqual({
            Valid: true,
            Url: 'http://[::1]:4201',
            Origin: 'http://[::1]:4201',
        });
    });

    it('rejects non-loopback HTTP, credentials, wildcards, query/hash, opaque origins, and disallowed protocols', () => {
        const badUrls = [
            '',
            '   ',
            'http://explorer.acme.org',
            'http://localhost.evil.com:4201',
            'https://user:pass@explorer.acme.org',
            'https://user@explorer.acme.org',
            'https://@explorer.acme.org',
            'https://*.acme.org',
            'https://explorer.acme.org?token=abc',
            'https://explorer.acme.org/?',
            'https://explorer.acme.org#section',
            'https://explorer.acme.org/#',
            'file:///etc/passwd',
            'javascript:alert(1)',
            'data:text/html,<h1>bad</h1>',
            'app://mj-shell',
            'ftp://explorer.acme.org',
            'https://explorer.acme.org\nX-Injected: 1',
            'not a url',
        ];
        for (const bad of badUrls) {
            const result = ValidateWorkspaceExplorerUrl(bad);
            expect(result.Valid, `expected rejection for "${bad}"`).toBe(false);
        }
    });

    it('enforces AllowServerSwitching === false (fail-closed if pinned origin missing or mismatched)', () => {
        expect(
            ValidateWorkspaceExplorerUrl('https://app.acme.org/home', {
                AllowServerSwitching: false,
                PinnedExplorerOrigin: 'https://app.acme.org',
            })
        ).toEqual({
            Valid: true,
            Url: 'https://app.acme.org/home',
            Origin: 'https://app.acme.org',
        });

        const mismatched = ValidateWorkspaceExplorerUrl('https://other.acme.org', {
            AllowServerSwitching: false,
            PinnedExplorerOrigin: 'https://app.acme.org',
        });
        expect(mismatched.Valid).toBe(false);

        const missingPin = ValidateWorkspaceExplorerUrl('https://app.acme.org', {
            AllowServerSwitching: false,
            PinnedExplorerOrigin: null,
        });
        expect(missingPin.Valid).toBe(false);

        const invalidPin = ValidateWorkspaceExplorerUrl('https://app.acme.org', {
            AllowServerSwitching: false,
            PinnedExplorerOrigin: 'https://*.acme.org',
        });
        expect(invalidPin.Valid).toBe(false);
    });

    it('enforces AllowedExplorerOrigins with exact origin matching and fails closed on invalid allowlist entries', () => {
        const policy = {
            AllowedExplorerOrigins: ['https://app.acme.org', 'http://localhost:4201'],
        };
        expect(ValidateWorkspaceExplorerUrl('https://APP.acme.org/dashboards', policy)).toEqual({
            Valid: true,
            Url: 'https://app.acme.org/dashboards',
            Origin: 'https://app.acme.org',
        });
        expect(ValidateWorkspaceExplorerUrl('http://localhost:4201', policy).Valid).toBe(true);
        expect(ValidateWorkspaceExplorerUrl('https://sub.app.acme.org', policy).Valid).toBe(false);
        expect(ValidateWorkspaceExplorerUrl('https://app.acme.org:8443', policy).Valid).toBe(false);

        // Allowlist containing only invalid/wildcard entries must fail closed
        const wildcardOnly = { AllowedExplorerOrigins: ['https://*.acme.org'] };
        expect(ValidateWorkspaceExplorerUrl('https://app.acme.org', wildcardOnly).Valid).toBe(false);

        // Explicit empty allowlist [] must fail closed (reject ALL origins)
        const emptyAllowlist = { AllowedExplorerOrigins: [] as readonly string[] };
        expect(ValidateWorkspaceExplorerUrl('https://app.acme.org', emptyAllowlist).Valid).toBe(false);
        expect(ValidateWorkspaceExplorerUrl('http://localhost:4201', emptyAllowlist).Valid).toBe(false);
    });
});

describe('IsAllowedWindowNavigation', () => {
    it('allows same-origin navigations for bound HTTPS and loopback HTTP origins', () => {
        expect(IsAllowedWindowNavigation('https://app.acme.org/dashboards/1?tab=a#top', 'https://app.acme.org')).toBe(
            true
        );
        expect(IsAllowedWindowNavigation('http://localhost:4201/app/home', 'http://localhost:4201')).toBe(true);
        expect(IsAllowedWindowNavigation('http://127.0.0.1:4201/login', 'http://127.0.0.1:4201/')).toBe(true);
    });

    it('allows app://mj-shell ONLY when boundOrigin is app://mj-shell', () => {
        expect(IsAllowedWindowNavigation('app://mj-shell/offline.html', 'app://mj-shell')).toBe(true);
        expect(IsAllowedWindowNavigation('app://mj-shell/index.html', 'https://app.acme.org')).toBe(false);
        expect(IsAllowedWindowNavigation('app://mj-libs/react.js', 'app://mj-shell')).toBe(false);
        expect(IsAllowedWindowNavigation('app://mj-libs/react.js', 'app://mj-libs')).toBe(false);
    });

    it('blocks cross-origin, protocol-downgrade, credentialed, malformed, and dangerous-scheme navigations', () => {
        const blocked: Array<[string, string]> = [
            ['https://evil.com/phish', 'https://app.acme.org'],
            ['http://app.acme.org/downgrade', 'https://app.acme.org'],
            ['https://app.acme.org:8443/diff-port', 'https://app.acme.org'],
            ['https://user:pass@app.acme.org/cred', 'https://app.acme.org'],
            ['https://@app.acme.org/empty-cred', 'https://app.acme.org'],
            ['file:///etc/passwd', 'https://app.acme.org'],
            ['javascript:alert(1)', 'https://app.acme.org'],
            ['data:text/html,<script>alert(1)</script>', 'https://app.acme.org'],
            ['about:blank', 'https://app.acme.org'],
            ['blob:https://app.acme.org/1234', 'https://app.acme.org'],
            ['not a url', 'https://app.acme.org'],
            ['https://app.acme.org', 'not a bound origin'],
            ['https://app.acme.org', 'http://insecure.example.com'],
        ];
        for (const [target, bound] of blocked) {
            expect(IsAllowedWindowNavigation(target, bound), `expected block for ${target} vs ${bound}`).toBe(false);
        }
    });
});

describe('ClassifyWindowOpenUrl', () => {
    it('allows safe https, http, mailto, and native inbox client URLs to open externally', () => {
        expect(ClassifyWindowOpenUrl('https://docs.memberjunction.org/guide?page=1#intro')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('http://example.com/path')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('mailto:support@memberjunction.org?subject=Help')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('msteams:/l/message/19:gen/100?groupId=t1')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('slack://channel?team=T1&id=C1')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('ms-outlook://emails/message?id=AAMk1')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('googlegmail:///mail/u/0/#all/18f0abc')).toBe('open-external');
        expect(ClassifyWindowOpenUrl('gchat://room/AAAA1')).toBe('open-external');
    });

    it('denies dangerous schemes, malformed URLs, control chars, and oversized URLs', () => {
        const denied = [
            '',
            'file:///etc/passwd',
            'javascript:alert(1)',
            'data:text/html,<h1>x</h1>',
            'app://mj-shell/index.html',
            'about:blank',
            'vbscript:msgbox(1)',
            'ftp://files.example.com/a.zip',
            'mj://record/Users/1',
            'mailto:',
            'https://example.com/\r\nSet-Cookie: a=b',
            `https://example.com/${'a'.repeat(2100)}`,
            'not-a-url',
        ];
        for (const url of denied) {
            expect(ClassifyWindowOpenUrl(url), `expected deny for "${url.slice(0, 64)}"`).toBe('deny');
        }
    });
});

describe('ClampWindowBoundsToDisplays', () => {
    const primaryWorkArea: DisplayBounds = { X: 0, Y: 24, Width: 1920, Height: 1056 };
    const leftMonitorWorkArea: DisplayBounds = { X: -1920, Y: 0, Width: 1920, Height: 1080 };

    it('preserves saved bounds when they intersect an active display with a usable visible region', () => {
        const onPrimary: SavedWorkspaceWindowBounds = { X: 120, Y: 80, Width: 1280, Height: 820 };
        expect(ClampWindowBoundsToDisplays(onPrimary, [{ WorkArea: primaryWorkArea }])).toEqual(onPrimary);

        const onLeftMonitor: SavedWorkspaceWindowBounds = {
            X: -1600,
            Y: 100,
            Width: 1200,
            Height: 800,
            IsMaximized: true,
        };
        expect(
            ClampWindowBoundsToDisplays(onLeftMonitor, [
                { WorkArea: primaryWorkArea },
                { WorkArea: leftMonitorWorkArea },
            ])
        ).toEqual(onLeftMonitor);
    });

    it('recenters and clamps off-screen bounds onto the first display when an external monitor disconnects', () => {
        const disconnectedMonitorBounds: SavedWorkspaceWindowBounds = {
            X: 2200,
            Y: 120,
            Width: 2400,
            Height: 1400,
            IsMaximized: false,
        };
        const clamped = ClampWindowBoundsToDisplays(disconnectedMonitorBounds, [{ WorkArea: primaryWorkArea }]);
        expect(clamped).toEqual({
            X: 0,
            Y: 24,
            Width: 1920,
            Height: 1056,
            IsMaximized: false,
        });
    });

    it('recenters windows with unreachable titlebar (above top edge or barely peeking onto screen)', () => {
        const offTop: SavedWorkspaceWindowBounds = { X: 200, Y: -200, Width: 1000, Height: 700 };
        const clampedTop = ClampWindowBoundsToDisplays(offTop, [{ WorkArea: primaryWorkArea }]);
        expect(clampedTop.Y).toBeGreaterThanOrEqual(primaryWorkArea.Y);
        expect(clampedTop.X).toBe(460);
        expect(clampedTop.Y).toBe(202);

        const barelyPeeking: SavedWorkspaceWindowBounds = { X: 1915, Y: 100, Width: 1000, Height: 700 };
        const clampedEdge = ClampWindowBoundsToDisplays(barelyPeeking, [{ WorkArea: primaryWorkArea }]);
        expect(clampedEdge.X).toBe(460);
        expect(clampedEdge.Y).toBe(202);
    });

    it('falls back to fallbackSize for NaN/invalid saved bounds and handles empty display list', () => {
        const invalid: SavedWorkspaceWindowBounds = { X: Number.NaN, Y: 0, Width: -10, Height: 0 };
        const recentered = ClampWindowBoundsToDisplays(invalid, [{ WorkArea: primaryWorkArea }], {
            Width: 1000,
            Height: 700,
        });
        expect(recentered).toEqual({ X: 460, Y: 202, Width: 1000, Height: 700 });

        const noDisplays = ClampWindowBoundsToDisplays(invalid, [], { Width: 1100, Height: 760 });
        expect(noDisplays).toEqual({ X: 0, Y: 0, Width: 1100, Height: 760 });
    });
});

describe('DiscoverWorkspaceFromUrl', () => {
    it('discovers PascalCase ExplorerUrl and brand snapshot from GET /auth/login-screen', async () => {
        const fetchMock = vi.fn<typeof fetch>(async (url) => {
            if (String(url) === 'https://api.acme.org/auth/login-screen') {
                return createJsonResponse({
                    DisplayName: 'Acme Hub',
                    ExplorerUrl: 'https://app.acme.org/',
                    Theme: { Primary: '#0F2A44', Accent: '#E86F3A' },
                    Logos: { lightMarkURL: 'https://cdn.acme.org/logo.svg' },
                });
            }
            return new Response('Not Found', { status: 404 });
        });

        const result = await DiscoverWorkspaceFromUrl('https://api.acme.org/graphql', fetchMock);
        expect(result).toEqual({
            Kind: 'discovered-from-api',
            ExplorerUrl: 'https://app.acme.org',
            ExplorerOrigin: 'https://app.acme.org',
            ApiUrl: 'https://api.acme.org/graphql',
            BrandSnapshot: {
                DisplayName: 'Acme Hub',
                PrimaryHex: '#0F2A44',
                AccentHex: '#E86F3A',
                LogoUrl: 'https://cdn.acme.org/logo.svg',
            },
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('falls back to GET /client-version-policy?platform=... and handles camelCase explorerUrl', async () => {
        const expectedPlatform =
            process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'macos';
        const seenUrls: string[] = [];
        const fetchMock = vi.fn<typeof fetch>(async (url) => {
            const urlText = String(url);
            seenUrls.push(urlText);
            if (urlText === 'https://api.acme.org/auth/login-screen') {
                return createJsonResponse({ DisplayName: 'Acme Hub', ExplorerUrl: null });
            }
            if (urlText === `https://api.acme.org/client-version-policy?platform=${expectedPlatform}`) {
                return createJsonResponse({
                    minSupportedVersion: '6.0.0',
                    explorerUrl: 'https://explorer.acme.org/portal/',
                });
            }
            return new Response('Not Found', { status: 404 });
        });

        const result = await DiscoverWorkspaceFromUrl('https://api.acme.org', fetchMock);
        expect(result).toEqual({
            Kind: 'discovered-from-api',
            ExplorerUrl: 'https://explorer.acme.org/portal',
            ExplorerOrigin: 'https://explorer.acme.org',
            ApiUrl: 'https://api.acme.org/graphql',
            BrandSnapshot: { DisplayName: 'Acme Hub' },
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(seenUrls[1]).toBe(`https://api.acme.org/client-version-policy?platform=${expectedPlatform}`);
    });

    it('maps process.platform to ?platform= query parameter on GET /client-version-policy', async () => {
        const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
        const cases: ReadonlyArray<readonly [string, string]> = [
            ['darwin', 'macos'],
            ['win32', 'windows'],
            ['linux', 'linux'],
            ['freebsd', 'macos'],
        ];
        try {
            for (const [nodePlatform, expectedQueryPlatform] of cases) {
                Object.defineProperty(process, 'platform', {
                    value: nodePlatform,
                    configurable: true,
                });
                const probedUrls: string[] = [];
                const fetchMock = vi.fn<typeof fetch>(async (url) => {
                    const urlText = String(url);
                    probedUrls.push(urlText);
                    if (urlText.includes('/client-version-policy')) {
                        return createJsonResponse({ explorerUrl: 'https://explorer.acme.org' });
                    }
                    return new Response('Not Found', { status: 404 });
                });

                const result = await DiscoverWorkspaceFromUrl('https://api.acme.org', fetchMock);
                expect(result.Kind).toBe('discovered-from-api');
                const policyUrl = probedUrls.find((item) => item.includes('/client-version-policy'));
                expect(policyUrl).toBe(`https://api.acme.org/client-version-policy?platform=${expectedQueryPlatform}`);
            }
        } finally {
            if (originalDescriptor) {
                Object.defineProperty(process, 'platform', originalDescriptor);
            }
        }
    });

    it('falls back to explorer-direct when API endpoints return 404 or non-MJ HTML', async () => {
        const fetchMock = vi.fn<typeof fetch>(
            async () => new Response('<html><body>MJ Explorer</body></html>', { status: 404 })
        );

        const result = await DiscoverWorkspaceFromUrl('https://explorer.acme.org/', fetchMock);
        expect(result).toEqual({
            Kind: 'explorer-direct',
            ExplorerUrl: 'https://explorer.acme.org',
            ExplorerOrigin: 'https://explorer.acme.org',
            ApiUrl: '',
        });
    });

    it('enforces policy on both API-discovered and direct URLs and never fetches invalid URLs', async () => {
        const fetchMock = vi.fn<typeof fetch>();

        const invalidResult = await DiscoverWorkspaceFromUrl('http://insecure.example.com', fetchMock);
        expect(invalidResult.Kind).toBe('error');
        expect(fetchMock).not.toHaveBeenCalled();

        // API returns an ExplorerUrl outside AllowedExplorerOrigins -> fail closed
        fetchMock.mockResolvedValueOnce(
            createJsonResponse({ ExplorerUrl: 'https://untrusted.example.com' })
        );
        const policyRejected = await DiscoverWorkspaceFromUrl('https://api.acme.org/graphql', fetchMock, {
            AllowedExplorerOrigins: ['https://app.acme.org'],
        });
        expect(policyRejected.Kind).toBe('error');

        // Direct fallback outside AllowedExplorerOrigins -> fail closed
        fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }));
        const directRejected = await DiscoverWorkspaceFromUrl('https://other.acme.org', fetchMock, {
            AllowedExplorerOrigins: ['https://app.acme.org'],
        });
        expect(directRejected.Kind).toBe('error');

        // Explicit empty AllowedExplorerOrigins: [] -> fail closed for all origins
        const emptyAllowlistRejected = await DiscoverWorkspaceFromUrl('https://app.acme.org', fetchMock, {
            AllowedExplorerOrigins: [],
        });
        expect(emptyAllowlistRejected.Kind).toBe('error');
    });
});

describe('WorkspaceRegistry', () => {
    it('persists, sorts by LastUsedAt descending, switches active, updates bounds, and removes workspaces', async () => {
        const store = new InMemoryDesktopStateStore();
        let tick = Date.parse('2026-01-01T00:00:00.000Z');
        const nextClock = () => {
            tick += 1000;
            return new Date(tick);
        };

        const registry = new WorkspaceRegistry({ StateStore: store, Now: nextClock });
        expect(await registry.Load()).toEqual([]);
        expect(registry.GetActive()).toBeNull();

        const acme = await registry.Upsert({
            Id: 'ws-acme',
            Name: 'Acme Production',
            ExplorerUrl: 'https://app.acme.org/',
            ApiUrl: 'https://api.acme.org/graphql',
            BrandSnapshot: { DisplayName: 'Acme Hub', PrimaryHex: '#0F2A44' },
            LastUsedAt: '2026-01-01T10:00:00.000Z',
        });
        expect(acme.ExplorerUrl).toBe('https://app.acme.org');
        expect(acme.ExplorerOrigin).toBe('https://app.acme.org');
        expect(acme.PartitionId).toBe(ComputeWorkspacePartitionId('https://app.acme.org'));
        expect(registry.GetActive()?.Id).toBe('ws-acme');

        const local = await registry.Upsert({
            Id: 'ws-local',
            Name: 'Local Dev',
            ExplorerUrl: 'http://localhost:4201/',
            ApiUrl: 'http://localhost:4000/graphql',
            LastUsedAt: '2026-01-01T12:00:00.000Z',
        });
        expect(local.PartitionId).toBe(ComputeWorkspacePartitionId('http://localhost:4201'));
        // Active stays ws-acme unless SetActive is requested
        expect(registry.GetActive()?.Id).toBe('ws-acme');
        // Sorted by LastUsedAt descending -> ws-local first
        expect(registry.List().map((entry) => entry.Id)).toEqual(['ws-local', 'ws-acme']);

        // Update window bounds
        const withBounds = await registry.UpdateWindowBounds('ws-acme', {
            X: 100,
            Y: 80,
            Width: 1400,
            Height: 900,
            IsMaximized: false,
        });
        expect(withBounds?.WindowBounds).toEqual({
            X: 100,
            Y: 80,
            Width: 1400,
            Height: 900,
            IsMaximized: false,
        });
        expect(await registry.UpdateWindowBounds('missing-id', { X: 0, Y: 0, Width: 800, Height: 600 })).toBeNull();

        // SetActive bumps LastUsedAt and moves ws-acme to top
        const activated = await registry.SetActive('ws-acme');
        expect(activated?.Id).toBe('ws-acme');
        expect(registry.GetActive()?.Id).toBe('ws-acme');
        expect(await registry.SetActive('missing-id')).toBeNull();

        // Reload into a fresh WorkspaceRegistry instance from the same DesktopStateStore
        const reloaded = new WorkspaceRegistry({ StateStore: store, Now: nextClock });
        await reloaded.Load();
        expect(reloaded.GetActive()?.Id).toBe('ws-acme');
        expect(reloaded.GetById('ws-acme')?.WindowBounds).toEqual({
            X: 100,
            Y: 80,
            Width: 1400,
            Height: 900,
            IsMaximized: false,
        });
        expect(store.ListKeys()).toEqual([WORKSPACE_REGISTRY_STATE_KEY]);

        // Removing active workspace falls back to remaining MRU workspace
        expect(await reloaded.Remove('ws-acme')).toBe(true);
        expect(await reloaded.Remove('ws-acme')).toBe(false);
        expect(reloaded.GetActive()?.Id).toBe('ws-local');
        expect(reloaded.List().map((entry) => entry.Id)).toEqual(['ws-local']);
    });

    it('rejects invalid ExplorerUrls in Upsert and deduplicates by normalized ExplorerOrigin', async () => {
        const store = new InMemoryDesktopStateStore();
        const registry = new WorkspaceRegistry({
            StateStore: store,
            Policy: { AllowedExplorerOrigins: ['https://app.acme.org'] },
        });

        await expect(
            registry.Upsert({ Name: 'Bad', ExplorerUrl: 'http://insecure.example.com' })
        ).rejects.toThrow(DesktopSecurityError);

        await expect(
            registry.Upsert({ Name: 'Disallowed', ExplorerUrl: 'https://other.acme.org' })
        ).rejects.toThrow(DesktopSecurityError);

        const first = await registry.Upsert({
            Name: 'Acme v1',
            ExplorerUrl: 'https://app.acme.org',
        });
        const second = await registry.Upsert({
            Name: 'Acme v2',
            ExplorerUrl: 'https://APP.acme.org/home/',
        });
        expect(second.Id).toBe(first.Id);
        expect(second.Name).toBe('Acme v2');
        expect(second.ExplorerUrl).toBe('https://app.acme.org/home');
        expect(registry.List()).toHaveLength(1);

        // Explicit empty AllowedExplorerOrigins: [] rejects every Upsert (fail closed)
        const lockedRegistry = new WorkspaceRegistry({
            StateStore: new InMemoryDesktopStateStore(),
            Policy: { AllowedExplorerOrigins: [] },
        });
        await expect(
            lockedRegistry.Upsert({ Name: 'Blocked', ExplorerUrl: 'https://app.acme.org' })
        ).rejects.toThrow(DesktopSecurityError);
    });

    it('re-validates and recomputes PartitionId on Load against tampered storage and works with NodeFsDesktopStateStore', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-ws-reg-'));
        tempDirs.push(dir);
        const fsStore = new NodeFsDesktopStateStore(dir);

        await fsStore.WriteItem(
            WORKSPACE_REGISTRY_STATE_KEY,
            JSON.stringify({
                SchemaVersion: 1,
                ActiveWorkspaceId: 'ws-good',
                Workspaces: [
                    {
                        Id: 'ws-good',
                        Name: 'Good Workspace',
                        ExplorerUrl: 'https://app.acme.org/',
                        ExplorerOrigin: 'https://spoofed.evil.com',
                        ApiUrl: 'https://api.acme.org/graphql',
                        PartitionId: 'persist:ws-tampered',
                        LastUsedAt: '2026-01-02T00:00:00.000Z',
                    },
                    {
                        Id: 'ws-bad',
                        Name: 'Tampered Bad',
                        ExplorerUrl: 'http://evil.example.com',
                        ExplorerOrigin: 'http://evil.example.com',
                        ApiUrl: '',
                        PartitionId: 'persist:ws-00000000',
                        LastUsedAt: '2026-01-03T00:00:00.000Z',
                    },
                ],
            })
        );

        const registry = new WorkspaceRegistry({ StateStore: fsStore });
        const loaded = await registry.Load();
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.Id).toBe('ws-good');
        expect(loaded[0]?.ExplorerOrigin).toBe('https://app.acme.org');
        expect(loaded[0]?.PartitionId).toBe(ComputeWorkspacePartitionId('https://app.acme.org'));
    });

    it('handles corrupted JSON gracefully on Load without throwing', async () => {
        const store = new InMemoryDesktopStateStore({
            [WORKSPACE_REGISTRY_STATE_KEY]: '{not valid json',
        });
        const registry = new WorkspaceRegistry({ StateStore: store });
        expect(await registry.Load()).toEqual([]);
        expect(registry.GetActive()).toBeNull();
    });
});
