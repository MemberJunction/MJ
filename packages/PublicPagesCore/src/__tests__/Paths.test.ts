import { describe, expect, it } from 'vitest';
import {
    BuildLoginScreenURL,
    BuildLowercaseSlugPath,
    BuildSignInURL,
    IsPublicPagePath,
    IsValidPageSlug,
    MAX_PAGE_SLUG_LENGTH,
    NormalizePageHostname,
    NormalizePageSlug,
    ParsePublicPagePath,
    PUBLIC_PAGE_PATH_PREFIX,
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
});
