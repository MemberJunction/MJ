import { describe, expect, it } from 'vitest';
import {
    BuildLoginScreenURL,
    BuildLowercaseSlugPath,
    BuildSignInURL,
    FindHostnamePublicPageRoute,
    HasExplicitSignInIntent,
    HasPublicAuthCallbackParams,
    IsPublicPagePath,
    IsValidPageSlug,
    MatchPublicPageHostname,
    MAX_PAGE_SLUG_LENGTH,
    NormalizePageHostname,
    NormalizePageSlug,
    ParsePublicPagePath,
    PUBLIC_PAGE_PATH_PREFIX,
    PUBLIC_SIGN_IN_QUERY_PARAM,
    ResolveHostnameAppPath,
    ResolveHostnamePublicPagePath,
    ResolvePublicMJAPIURL,
} from '../index.js';

describe('public page paths', () => {
    it('parses slugs and sub-paths', () => {
        expect(PUBLIC_PAGE_PATH_PREFIX).toBe('/p/');
        expect(IsPublicPagePath('/p/docs')).toBe(true);
        expect(IsPublicPagePath('/app/home')).toBe(false);
        expect(ParsePublicPagePath('/p/Docs/guides/intro/')).toEqual({ Slug: 'docs', SubPath: 'guides/intro' });
        expect(ParsePublicPagePath('/p/%E0%A4%A')).toEqual({ Slug: null, SubPath: '' });
        expect(ParsePublicPagePath('/x')).toEqual({ Slug: null, SubPath: '' });
    });

    it('builds lowercase redirects only when needed and valid', () => {
        expect(BuildLowercaseSlugPath('/p/Docs/A')).toBe('/p/docs/A');
        expect(BuildLowercaseSlugPath('/p/docs')).toBeNull();
        expect(BuildLowercaseSlugPath('/p/Not%20A%20Slug')).toBeNull();
    });

    it('validates and normalizes slugs', () => {
        expect(IsValidPageSlug('spring-gala-2027')).toBe(true);
        for (const bad of ['', 'Upper', 'a--b', '-a', 'a_b', 'x'.repeat(201), null]) {
            expect(IsValidPageSlug(bad)).toBe(false);
        }
        expect(NormalizePageSlug('  Spring Gala 2027! ')).toBe('spring-gala-2027');
        expect(NormalizePageSlug('Café Déjà Vu')).toBe('cafe-deja-vu');
        expect(NormalizePageSlug('!!!')).toBeNull();
    });

    it('resolves MJAPI URLs', () => {
        expect(ResolvePublicMJAPIURL({ GRAPHQL_URI: 'https://api.example.org/graphql', MJAPI_URI: 'https://mj.example.org/api//' })).toBe('https://mj.example.org/api');
        expect(ResolvePublicMJAPIURL({ GRAPHQL_URI: 'https://api.example.org:8443/graphql' })).toBe('https://api.example.org:8443');
        expect(BuildLoginScreenURL({ GRAPHQL_URI: 'http://localhost:4000/' })).toBe('http://localhost:4000/auth/login-screen');
        expect(BuildSignInURL()).toBe('/');
        expect(BuildSignInURL({ ForceSignIn: true })).toBe(`/?${PUBLIC_SIGN_IN_QUERY_PARAM}=1`);
    });

    it('normalizes Host / X-Forwarded-Host values', () => {
        expect(NormalizePageHostname('Events.Example.org:443')).toBe('events.example.org');
        expect(NormalizePageHostname('events.example.org., other.example.org')).toBe('events.example.org');
        for (const bad of ['', 'evil.com/path', 'a b.com', '-x.com', 'x'.repeat(260), 'exa_mple.com', null]) {
            expect(NormalizePageHostname(bad)).toBeNull();
        }
    });

    it('M8: enforces the MJ: Pages.Slug NVARCHAR(128) bound in the validator, normalizer, and path parser', () => {
        expect(MAX_PAGE_SLUG_LENGTH).toBe(128);
        expect(IsValidPageSlug('a'.repeat(128))).toBe(true);
        expect(IsValidPageSlug('a'.repeat(129))).toBe(false);
        expect(NormalizePageSlug('a'.repeat(129))).toBe('a'.repeat(128));
        expect(NormalizePageSlug(`${'a'.repeat(127)} b`)).toBe('a'.repeat(127));
        expect(ParsePublicPagePath(`/p/${'a'.repeat(128)}`).Slug).toBe('a'.repeat(128));
        expect(ParsePublicPagePath(`/p/${'a'.repeat(129)}/x`)).toEqual({ Slug: null, SubPath: 'x' });
    });

    it('matches exact and wildcard public-page hostnames safely', () => {
        expect(MatchPublicPageHostname('Example.COM.', 'example.com')).toBe('exact');
        expect(MatchPublicPageHostname('dev.example.com', '*.example.com')).toBe('wildcard');
        expect(MatchPublicPageHostname('a.b.example.com', '*.example.com')).toBe('wildcard');
        expect(MatchPublicPageHostname('example.com', '*.example.com')).toBeNull();
        expect(MatchPublicPageHostname('notexample.com', '*.example.com')).toBeNull();
        expect(MatchPublicPageHostname('notexample.com', 'example.com')).toBeNull();
        expect(MatchPublicPageHostname('dev.example.com', '*')).toBeNull();
        expect(MatchPublicPageHostname('dev.example.com', '*.')).toBeNull();
    });

    it('detects OAuth callbacks and explicit ?signin intent', () => {
        expect(HasPublicAuthCallbackParams('?code=abc&state=xyz', '')).toBe(true);
        expect(HasPublicAuthCallbackParams('', '#id_token=tok&state=xyz')).toBe(true);
        expect(HasPublicAuthCallbackParams('?listing=42', '#details')).toBe(false);
        expect(HasPublicAuthCallbackParams('', '#token=jwt')).toBe(true);
        expect(HasPublicAuthCallbackParams('?token=abc', '')).toBe(false);
        expect(HasExplicitSignInIntent('?signin=1')).toBe(true);
        expect(HasExplicitSignInIntent('?listing=42&SIGNIN=1')).toBe(true);
        expect(HasExplicitSignInIntent('?listing=42')).toBe(false);
    });

    it('leaves a magic-link redemption at the root to Explorer, with or without an AppPath', () => {
        const location = { Hostname: 'dev.example.com', Pathname: '/', Search: '', Hash: '#token=jwt' };
        const routes = [{ Hostname: 'dev.example.com', Slug: 'catalog', AppPath: '/app/catalog' }];
        expect(ResolveHostnamePublicPagePath(location, routes)).toBeNull();
        expect(ResolveHostnameAppPath(location, routes)).toBeNull();
        // A token in the query string belongs to the page, so the route still applies.
        expect(ResolveHostnamePublicPagePath({ ...location, Search: '?token=abc', Hash: '' }, routes)).toBe('/p/catalog?token=abc');
    });

    it('resolves bare-root visits on matched hostnames while preserving sign-in and OAuth flows', () => {
        const routes = [
            { Hostname: '*.example.com', Slug: 'catalog' },
            { Hostname: 'example.com', Slug: 'catalog' },
            { Hostname: 'events.example.com', Slug: 'events' },
        ];
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'dev.example.com', Pathname: '/', Search: '?item=7', Hash: '#top' },
                routes
            )
        ).toBe('/p/catalog?item=7#top');
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'example.com', Pathname: '/', Search: '', Hash: '' },
                routes
            )
        ).toBe('/p/catalog');
        // Exact match outranks wildcard regardless of order
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'events.example.com', Pathname: '/', Search: '', Hash: '' },
                routes
            )
        ).toBe('/p/events');
        // Non-root, OAuth callbacks, explicit ?signin, and unmatched hosts return null
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'dev.example.com', Pathname: '/app/catalog', Search: '', Hash: '' },
                routes
            )
        ).toBeNull();
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'dev.example.com', Pathname: '/', Search: '?code=123&state=abc', Hash: '' },
                routes
            )
        ).toBeNull();
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'dev.example.com', Pathname: '/', Search: '?signin=1', Hash: '' },
                routes
            )
        ).toBeNull();
        expect(
            ResolveHostnamePublicPagePath(
                { Hostname: 'intranet.example.test', Pathname: '/', Search: '', Hash: '' },
                routes
            )
        ).toBeNull();
    });

    it('finds the route for a hostname, skipping routes with an invalid slug', () => {
        const routes = [
            { Hostname: 'events.example.com', Slug: 'Not A Slug' },
            { Hostname: '*.example.com', Slug: 'catalog' },
            { Hostname: 'events.example.com', Slug: 'events' },
        ];
        expect(FindHostnamePublicPageRoute('events.example.com', routes)?.Slug).toBe('events');
        expect(FindHostnamePublicPageRoute('dev.example.com', routes)?.Slug).toBe('catalog');
        expect(FindHostnamePublicPageRoute('intranet.example.test', routes)).toBeNull();
        expect(FindHostnamePublicPageRoute('dev.example.com', [])).toBeNull();
    });

    it('resolves a root visit that goes to Explorer to the route AppPath', () => {
        const routes = [{ Hostname: '*.example.com', Slug: 'catalog', AppPath: '/app/catalog' }];
        const visit = (search: string, hash = '', pathname = '/', hostname = 'dev.example.com') =>
            ResolveHostnameAppPath({ Hostname: hostname, Pathname: pathname, Search: search, Hash: hash }, routes);

        expect(visit('?signin=1')).toBe('/app/catalog');
        expect(visit('')).toBe('/app/catalog');
        // The sign-in parameter is dropped; the rest of the query and the hash are kept
        expect(visit('?SignIn=1&item=7', '#top')).toBe('/app/catalog?item=7#top');
        // OAuth callbacks stay at the root for the auth provider; other paths and hosts are not touched
        expect(visit('?code=123&state=abc')).toBeNull();
        expect(visit('', '#id_token=abc')).toBeNull();
        expect(visit('', '', '/app/home')).toBeNull();
        expect(visit('', '', '/', 'intranet.example.test')).toBeNull();
    });

    it('ignores a missing or unsafe AppPath', () => {
        const visit = (appPath?: string) =>
            ResolveHostnameAppPath(
                { Hostname: 'example.com', Pathname: '/', Search: '?signin=1', Hash: '' },
                [{ Hostname: 'example.com', Slug: 'catalog', AppPath: appPath }]
            );
        expect(visit(undefined)).toBeNull();
        expect(visit('')).toBeNull();
        expect(visit('/')).toBeNull();
        expect(visit('app/catalog')).toBeNull();
        expect(visit('//evil.example.test/app')).toBeNull();
        expect(visit('/\\evil.example.test')).toBeNull();
        expect(visit('https://evil.example.test/')).toBeNull();
        expect(visit('/app/catalog?x=1')).toBeNull();
        expect(visit('/p/catalog')).toBeNull();
    });
});
