import { describe, expect, it } from 'vitest';
import { ComputeSriDigest, PUBLIC_CDN_HOSTS } from '@memberjunction/react-runtime';
import {
    CreateUiPrimitivesAssetEntries,
    DESKTOP_ASSET_BASE_URL,
    GetDesktopCoreLibraryConfig,
    LocalAssetProtocolHandler,
    LocalAssetSecurityError,
    ResolveDesktopAssetUrl,
    ResolveUiPrimitivesStylesDir,
} from '../main/local-asset-protocol.js';
import { FakeProtocolHost } from './test-fakes.js';

describe('LocalAssetProtocolHandler (app:// offline + P7 + Gate G10 SRI)', () => {
    it('serves real tokens.css and primitives.css over app:// offline with verified SRI headers', async () => {
        const stylesDir = ResolveUiPrimitivesStylesDir();
        const entries = await CreateUiPrimitivesAssetEntries(stylesDir);
        expect(entries.length).toBe(2);

        const handler = new LocalAssetProtocolHandler({
            TrustedRootDir: stylesDir,
            Assets: entries,
        });
        const protocolHost = new FakeProtocolHost();
        handler.AttachToProtocol(protocolHost);

        const tokensRes = await protocolHost.Dispatch({
            Url: 'app://mj-libs/ui/tokens.css',
            Method: 'GET',
        });
        expect(tokensRes.StatusCode).toBe(200);
        expect(tokensRes.Headers['Content-Type']).toContain('text/css');
        expect(tokensRes.Headers['X-Content-Type-Options']).toBe('nosniff');
        expect(tokensRes.Headers['X-MJ-SRI-Verified']).toMatch(/^sha384-/);
        const tokensCss = new TextDecoder().decode(tokensRes.Body);
        expect(tokensCss).toContain('--mj-bg-page');

        const primitivesRes = await protocolHost.Dispatch({
            Url: 'app://mj-libs/ui/primitives.css',
            Method: 'GET',
        });
        expect(primitivesRes.StatusCode).toBe(200);
        expect(new TextDecoder().decode(primitivesRes.Body)).toContain('.mj-surface');
    });

    it('resolves React 19 P7 core runtime libraries against app://mj-libs with zero CDN URLs', () => {
        const libs = GetDesktopCoreLibraryConfig({ reactVersion: '19' });
        expect(libs.map((l) => l.id)).toEqual(['react', 'react-dom', 'babel-standalone']);
        for (const lib of libs) {
            expect(lib.cdnUrl.startsWith(`${DESKTOP_ASSET_BASE_URL}/`)).toBe(true);
            expect(lib.fallbackCdnUrls).toEqual([]);
            for (const cdnHost of PUBLIC_CDN_HOSTS) {
                expect(lib.cdnUrl).not.toContain(cdnHost);
            }
        }
    });

    it('rejects external CDN URLs in ResolveDesktopAssetUrl and GetDesktopCoreLibraryConfig', () => {
        expect(() => ResolveDesktopAssetUrl('https://unpkg.com/react@19.1.0/umd/react.production.min.js')).toThrow(
            LocalAssetSecurityError
        );
        expect(() =>
            GetDesktopCoreLibraryConfig({
                AssetBaseUrl: 'https://cdn.jsdelivr.net/npm',
            })
        ).toThrow(LocalAssetSecurityError);
    });

    it('rejects tampered SRI bytes and fails closed without serving corrupted content', async () => {
        const validContent = 'window.__MJ_TEST_RUNTIME__ = true;';
        const validBytes = new TextEncoder().encode(validContent);
        const validIntegrity = await ComputeSriDigest(validBytes, 'sha384');

        const tamperedBytes = new TextEncoder().encode('window.__MJ_TEST_RUNTIME__ = "PWNED";');
        const handler = new LocalAssetProtocolHandler({
            Assets: [
                {
                    RelativePath: 'runtime/test-bundle.js',
                    ContentType: 'application/javascript; charset=utf-8',
                    Integrity: validIntegrity,
                    Bytes: tamperedBytes,
                },
            ],
        });

        const res = await handler.HandleRequest({
            Url: 'app://mj-libs/runtime/test-bundle.js',
            Method: 'GET',
        });
        expect(res.StatusCode).toBe(403);
        const bodyText = new TextDecoder().decode(res.Body);
        expect(bodyText).not.toContain('PWNED');
    });

    it('blocks path traversal, encoded dot segments, null bytes, and disallowed schemes/hosts', async () => {
        const handler = new LocalAssetProtocolHandler();
        await handler.RegisterTextAsset('ui/tokens.css', ':root {}');

        const maliciousUrls = [
            'app://mj-libs/ui/../../etc/passwd',
            'app://mj-libs/ui/%2e%2e/secret.json',
            'app://mj-libs/ui\\..\\tokens.css',
            'app://mj-libs/ui/tokens.css%00.js',
            'app://evil-host/ui/tokens.css',
            'https://unpkg.com/react@19.1.0/umd/react.production.min.js',
            'file:///etc/passwd',
            'app://mj-libs/ui/tokens.css?cacheBust=1',
        ];

        for (const url of maliciousUrls) {
            const res = await handler.HandleRequest({ Url: url, Method: 'GET' });
            expect(res.StatusCode).toBeGreaterThanOrEqual(400);
            expect(res.StatusCode).toBeLessThan(500);
        }
    });
});
