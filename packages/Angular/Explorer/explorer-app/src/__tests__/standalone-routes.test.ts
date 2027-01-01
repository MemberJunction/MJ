import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ActivatedRouteSnapshot, Route } from '@angular/router';
import { describe, it, expect } from 'vitest';
import {
    IsActivatedRouteStandalone,
    IsStandaloneRoute,
    ShouldSkipExplorerAuthInit,
} from '../lib/standalone-routes';

describe('IsStandaloneRoute', () => {
    it('matches OAuth callback, Excel connect, guest artifact, public guest meeting, public booking, and MJ Pages routes', () => {
        expect(IsStandaloneRoute('/oauth/callback')).toBe(true);
        expect(IsStandaloneRoute('/office/connect')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact#token=abc')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact?mlError=expired')).toBe(true);
        expect(IsStandaloneRoute('/meet/ABCD234567')).toBe(true);
        expect(IsStandaloneRoute('/guest/meet')).toBe(true);
        expect(IsStandaloneRoute('/guest/meet#token=xyz')).toBe(true);
        expect(IsStandaloneRoute('/book/claire-dubois/test')).toBe(true);
        expect(IsStandaloneRoute('/book/claire-dubois/test?tz=America/Chicago')).toBe(true);
        expect(IsStandaloneRoute('/book/manage/signed-token-123')).toBe(true);
        expect(IsStandaloneRoute('/book')).toBe(true);
        expect(IsStandaloneRoute('/p/pricing')).toBe(true);
        expect(IsStandaloneRoute('/p/docs/getting-started')).toBe(true);
        expect(IsStandaloneRoute('/pages/landing-page')).toBe(true);
        expect(IsStandaloneRoute('/pages/campaigns/q3#hero')).toBe(true);
        expect(IsStandaloneRoute('/meetings')).toBe(false);
    });

    it('ignores the query string and fragment', () => {
        expect(IsStandaloneRoute('/office/connect?pk=abc&state=def')).toBe(true);
        expect(IsStandaloneRoute('/oauth/callback?code=1#x')).toBe(true);
        expect(IsStandaloneRoute('/book/claire-dubois/test?duration=30#slots')).toBe(true);
    });

    it('matches a path below a standalone route', () => {
        expect(IsStandaloneRoute('/oauth/callback/extra')).toBe(true);
        expect(IsStandaloneRoute('/book/claire-dubois/test/')).toBe(true);
    });

    it('does not match normal Explorer routes or routes that only share a prefix', () => {
        expect(IsStandaloneRoute('/')).toBe(false);
        expect(IsStandaloneRoute('/app/home')).toBe(false);
        expect(IsStandaloneRoute('/app/inbox')).toBe(false);
        expect(IsStandaloneRoute('/app/pages')).toBe(false);
        expect(IsStandaloneRoute('/resource/record/Users/123')).toBe(false);
        expect(IsStandaloneRoute('/office')).toBe(false);
        expect(IsStandaloneRoute('/office/connected')).toBe(false);
        expect(IsStandaloneRoute('/oauth/callbacks')).toBe(false);
        expect(IsStandaloneRoute('/books/catalog')).toBe(false);
        expect(IsStandaloneRoute('/page/something')).toBe(false);
        expect(IsStandaloneRoute('/profile/me')).toBe(false);
    });

    it('strips the base href from a browser path', () => {
        expect(IsStandaloneRoute('/explorer/office/connect', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/meet/ABCD234567', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/book/claire-dubois/test', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/pages/welcome', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/p/pricing', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/app/home', '/explorer')).toBe(false);
    });

    it('leaves a path alone when the base href is the root or does not prefix it', () => {
        expect(IsStandaloneRoute('/office/connect', '/')).toBe(true);
        expect(IsStandaloneRoute('/office/connect', '/explorer')).toBe(true);
        expect(IsStandaloneRoute('/book/claire-dubois/test', '/')).toBe(true);
    });

    it('recognizes any future Angular route declaring data: { standalonePage: true }', () => {
        const customRoutes: Route[] = [
            { path: 'forms/:slug', data: { standalonePage: true } },
            {
                path: 'portal',
                data: { standalonePage: true },
                children: [{ path: 'status/:id' }],
            },
            {
                path: '',
                data: { standalonePage: true },
                children: [{ path: 'embedded-public' }],
            },
            { path: 'app/:appName', data: { standalonePage: false } },
            { path: 'custom-public/**', data: { standalonePage: true } },
        ];

        expect(IsStandaloneRoute('/forms/intake-2026', '', customRoutes)).toBe(true);
        expect(IsStandaloneRoute('/portal/status/42', '', customRoutes)).toBe(true);
        expect(IsStandaloneRoute('/embedded-public', '', customRoutes)).toBe(true);
        expect(IsStandaloneRoute('/custom-public/a/b/c', '', customRoutes)).toBe(true);
        expect(IsStandaloneRoute('/app/home', '', customRoutes)).toBe(false);
        expect(IsStandaloneRoute('/forms/intake-2026/extra', '', customRoutes)).toBe(false);
    });

    it('checks ActivatedRouteSnapshot trees for declarative standalonePage metadata', () => {
        const standaloneSnapshot = {
            data: {},
            routeConfig: null,
            children: [
                {
                    data: { standalonePage: true },
                    routeConfig: { path: 'book/:profileSlug/:eventSlug', data: { standalonePage: true } },
                    children: [],
                },
            ],
        } as unknown as ActivatedRouteSnapshot;

        const explorerSnapshot = {
            data: {},
            routeConfig: null,
            children: [
                {
                    data: { resourceType: 'record' },
                    routeConfig: { path: 'app/:appName/record/:param1/:param2' },
                    children: [],
                },
            ],
        } as unknown as ActivatedRouteSnapshot;

        expect(IsActivatedRouteStandalone(standaloneSnapshot)).toBe(true);
        expect(IsActivatedRouteStandalone(explorerSnapshot)).toBe(false);
        expect(IsActivatedRouteStandalone(null)).toBe(false);
    });

    it('skips eager Explorer auth init for anonymous public standalone routes while preserving auth init for OAuth/Office', () => {
        expect(ShouldSkipExplorerAuthInit('/book/claire-dubois/test')).toBe(true);
        expect(ShouldSkipExplorerAuthInit('/p/pricing')).toBe(true);
        expect(ShouldSkipExplorerAuthInit('/pages/about')).toBe(true);
        expect(ShouldSkipExplorerAuthInit('/oauth/callback')).toBe(false);
        expect(ShouldSkipExplorerAuthInit('/office/connect')).toBe(false);
        expect(ShouldSkipExplorerAuthInit('/app/home')).toBe(false);

        const customRoutes: Route[] = [
            { path: 'public-survey/:id', data: { standalonePage: true, skipExplorerAuthInit: true } },
        ];
        expect(ShouldSkipExplorerAuthInit('/public-survey/abc', '', customRoutes)).toBe(true);
    });

    it('preserves standalone routes while keeping PreShellGuard and auth-error handling active for signed-in standalone routes', () => {
        const src = readFileSync(resolve(__dirname, '../lib/explorer-app.component.ts'), 'utf8');
        expect(src).toContain("if (this.initialPath !== '/' && !this.IsStandaloneRoute)");
        expect(src).toContain('if (!this.authResolution?.autoLogin || this.isAnonymousStandaloneRoute)');
        expect(src).toContain('if (this.preShellGuard && !this.isAnonymousStandaloneRoute)');
        expect(src).toContain('else if (!this.isAnonymousStandaloneRoute)');
        expect(src).toContain('ShouldSkipExplorerAuthInit(');
        expect(src).toContain('IsActivatedRouteStandalone(');
    });
});
