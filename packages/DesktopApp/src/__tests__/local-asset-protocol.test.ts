import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ComputeSriDigest, PUBLIC_CDN_HOSTS } from '@memberjunction/react-runtime';
import { IsPathContainedInDirectory, NodeFsDesktopStateStore } from '../contracts/electron-host.js';
import {
    CreateUiPrimitivesAssetEntries,
    DEFAULT_SHELL_CONTENT_SECURITY_POLICY,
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
        expect(primitivesRes.Headers['Content-Security-Policy']).toBeUndefined();
    });

    it('injects strict Content-Security-Policy headers on app://mj-shell responses without unsafe-eval or inline scripts', async () => {
        const handler = new LocalAssetProtocolHandler();
        await handler.RegisterTextAsset('desktop-preview.html', '<!DOCTYPE html><html><body></body></html>');

        const okRes = await handler.HandleRequest({
            Url: 'app://mj-shell/desktop-preview.html',
            Method: 'GET',
        });
        expect(okRes.StatusCode).toBe(200);
        const csp = okRes.Headers['Content-Security-Policy'];
        expect(csp).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);
        expect(csp).toContain("default-src 'self' app://mj-shell app://mj-libs");
        expect(csp).toContain("script-src 'self' app://mj-shell app://mj-libs");
        expect(csp).toContain("object-src 'none'");
        expect(csp).not.toContain('unsafe-eval');
        expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);

        // Even 404 responses on app://mj-shell carry the strict CSP header
        const notFoundRes = await handler.HandleRequest({
            Url: 'app://mj-shell/missing.html',
            Method: 'GET',
        });
        expect(notFoundRes.StatusCode).toBe(404);
        expect(notFoundRes.Headers['Content-Security-Policy']).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);

        // Custom CSP override is honored when provided
        const customCsp = "default-src 'self'; script-src 'self'; object-src 'none'";
        const customHandler = new LocalAssetProtocolHandler({ ShellContentSecurityPolicy: customCsp });
        await customHandler.RegisterTextAsset('index.html', '<!DOCTYPE html><html></html>');
        const customRes = await customHandler.HandleRequest({
            Url: 'app://mj-shell/index.html',
            Method: 'GET',
        });
        expect(customRes.Headers['Content-Security-Policy']).toBe(customCsp);

        // Hash-routed SPA routes on app://mj-shell (e.g. dashboard tear-offs) serve index.html with strict CSP
        const hashRouteRes = await customHandler.HandleRequest({
            Url: 'app://mj-shell/index.html#/tearoff/dashboard/ops-overview',
            Method: 'GET',
        });
        expect(hashRouteRes.StatusCode).toBe(200);
        expect(hashRouteRes.Headers['Content-Security-Policy']).toBe(customCsp);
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

    it('serves FilePath-backed assets inside TrustedRootDir and supports Windows win32 path containment', async () => {
        const tempRoot = await mkdtemp(join(tmpdir(), 'mj-desktop-assets-'));
        try {
            const filePath = join(tempRoot, 'bundle.js');
            const content = 'export const ok = true;';
            await writeFile(filePath, content, 'utf8');
            const integrity = await ComputeSriDigest(new TextEncoder().encode(content), 'sha384');

            const handler = new LocalAssetProtocolHandler({
                TrustedRootDir: tempRoot,
                Assets: [
                    {
                        RelativePath: 'runtime/bundle.js',
                        ContentType: 'application/javascript; charset=utf-8',
                        Integrity: integrity,
                        FilePath: filePath,
                    },
                ],
            });

            const res = await handler.HandleRequest({ Url: 'app://mj-libs/runtime/bundle.js', Method: 'GET' });
            expect(res.StatusCode).toBe(200);
            expect(new TextDecoder().decode(res.Body)).toBe(content);

            // Escaping TrustedRootDir is blocked
            expect(() =>
                handler.RegisterAsset({
                    RelativePath: 'runtime/escape.js',
                    ContentType: 'application/javascript; charset=utf-8',
                    Integrity: integrity,
                    FilePath: join(tempRoot, '..', 'outside.js'),
                })
            ).toThrow(LocalAssetSecurityError);

            // Simulated Windows win32 backslash paths pass containment inside TrustedRootDir and reject escapes
            const winHandler = new LocalAssetProtocolHandler({
                TrustedRootDir: 'C:\\Program Files\\MemberJunction\\assets',
                PathOps: path.win32,
            });
            expect(() =>
                winHandler.RegisterAsset({
                    RelativePath: 'ui/tokens.css',
                    ContentType: 'text/css; charset=utf-8',
                    Integrity: integrity,
                    FilePath: 'C:\\Program Files\\MemberJunction\\assets\\ui\\tokens.css',
                })
            ).not.toThrow();
            expect(() =>
                winHandler.RegisterAsset({
                    RelativePath: 'ui/escape.css',
                    ContentType: 'text/css; charset=utf-8',
                    Integrity: integrity,
                    FilePath: 'C:\\Program Files\\MemberJunction\\assets-evil\\ui\\tokens.css',
                })
            ).toThrow(LocalAssetSecurityError);
        } finally {
            await rm(tempRoot, { recursive: true, force: true });
        }
    });
});

describe('NodeFsDesktopStateStore & platform-aware path containment', () => {
    it('reads, writes, deletes real state files and handles Windows win32 paths cleanly', async () => {
        const tempDir = await mkdtemp(join(tmpdir(), 'mj-desktop-state-'));
        try {
            const store = new NodeFsDesktopStateStore(tempDir);
            expect(await store.ReadItem('workspace-snapshot')).toBeNull();
            await store.WriteItem('workspace-snapshot', '{"activeTab":"dashboards"}');
            expect(await store.ReadItem('workspace-snapshot')).toBe('{"activeTab":"dashboards"}');
            await store.DeleteItem('workspace-snapshot');
            expect(await store.ReadItem('workspace-snapshot')).toBeNull();
            await expect(store.ReadItem('../escape')).rejects.toThrow(/Invalid DesktopStateStore key/);
        } finally {
            await rm(tempDir, { recursive: true, force: true });
        }

        const winStore = new NodeFsDesktopStateStore('C:\\Users\\demo\\AppData\\Roaming\\MJ', path.win32);
        expect(winStore.ResolveSafePath('auth-session')).toBe(
            'C:\\Users\\demo\\AppData\\Roaming\\MJ\\auth-session.json'
        );
        expect(
            IsPathContainedInDirectory(
                'C:\\Users\\demo\\AppData\\Roaming\\MJ',
                'C:\\Users\\demo\\AppData\\Roaming\\MJ-other\\auth-session.json',
                path.win32,
                false
            )
        ).toBe(false);
        expect(
            IsPathContainedInDirectory(
                'C:\\Users\\demo\\AppData\\Roaming\\MJ',
                'D:\\OtherDrive\\auth-session.json',
                path.win32,
                false
            )
        ).toBe(false);
    });
});
