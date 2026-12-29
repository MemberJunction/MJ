import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { IsStandaloneRoute } from '../lib/standalone-routes';

describe('IsStandaloneRoute', () => {
    it('matches the OAuth callback, Excel connect, guest artifact, and public guest meeting pages', () => {
        expect(IsStandaloneRoute('/oauth/callback')).toBe(true);
        expect(IsStandaloneRoute('/office/connect')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact#token=abc')).toBe(true);
        expect(IsStandaloneRoute('/guest/artifact?mlError=expired')).toBe(true);
        expect(IsStandaloneRoute('/meet/ABCD234567')).toBe(true);
        expect(IsStandaloneRoute('/guest/meet')).toBe(true);
        expect(IsStandaloneRoute('/guest/meet#token=xyz')).toBe(true);
        expect(IsStandaloneRoute('/meetings')).toBe(false);
    });

    it('ignores the query string and fragment', () => {
        expect(IsStandaloneRoute('/office/connect?pk=abc&state=def')).toBe(true);
        expect(IsStandaloneRoute('/oauth/callback?code=1#x')).toBe(true);
    });

    it('matches a path below a standalone route', () => {
        expect(IsStandaloneRoute('/oauth/callback/extra')).toBe(true);
    });

    it('does not match other routes, or a route that only shares a prefix', () => {
        expect(IsStandaloneRoute('/')).toBe(false);
        expect(IsStandaloneRoute('/app/home')).toBe(false);
        expect(IsStandaloneRoute('/office')).toBe(false);
        expect(IsStandaloneRoute('/office/connected')).toBe(false);
        expect(IsStandaloneRoute('/oauth/callbacks')).toBe(false);
    });

    it('strips the base href from a browser path', () => {
        expect(IsStandaloneRoute('/explorer/office/connect', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/meet/ABCD234567', '/explorer/')).toBe(true);
        expect(IsStandaloneRoute('/explorer/app/home', '/explorer')).toBe(false);
    });

    it('leaves a path alone when the base href is the root or does not prefix it', () => {
        expect(IsStandaloneRoute('/office/connect', '/')).toBe(true);
        expect(IsStandaloneRoute('/office/connect', '/explorer')).toBe(true);
    });

    it('B-P1-3: skips HandleLogin initialPath replay when IsStandaloneRoute is active', () => {
        const src = readFileSync(resolve(__dirname, '../lib/explorer-app.component.ts'), 'utf8');
        expect(src).toContain('if (this.initialPath !== \'/\' && !this.IsStandaloneRoute)');
    });
});
