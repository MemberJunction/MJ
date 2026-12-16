import { describe, expect, it } from 'vitest';
import {
    ApplyVariantOverrides,
    BuildPageCspHeader,
    CompileBrandKitCssVariables,
    GenerateCspNonce,
    IsValidCspNonce,
    ListVariantKeys,
    NormalizeCspOrigins,
    NormalizeRobotsDirective,
    RenderPageDocument,
    SanitizePageSpec,
} from '../index.js';
import { BuildAllBlocksSpec } from './fixtures.js';

const NONCE = 'dGVzdC1ub25jZS0xMjM0NQ==';

describe('ApplyVariantOverrides', () => {
    it('merges prop overrides and hides blocks without mutating the source', () => {
        const spec = SanitizePageSpec(BuildAllBlocksSpec());
        const applied = ApplyVariantOverrides(spec, 'B');
        expect(applied.AppliedVariantKey).toBe('B');
        expect(applied.Title).toBe('Variant B title');
        expect(applied.Spec.Blocks.find((b) => b.ID === 'hero')?.Props['Headline']).toBe('Treatment headline wins');
        expect(applied.Spec.Blocks.find((b) => b.ID === 'hero')?.Props['CtaLabel']).toBe('Register');
        expect(applied.Spec.Blocks.find((b) => b.ID === 'stats')?.Hidden).toBe(true);
        expect(applied.Spec.VariantOverrides).toBeUndefined();
        expect(spec.Blocks.find((b) => b.ID === 'hero')?.Props['Headline']).toBe('Build the future together');
        expect(ListVariantKeys(spec)).toEqual(['B', 'C']);
    });

    it('replaces the whole layout with ReplaceBlocks and falls back to control for unknown keys', () => {
        const spec = SanitizePageSpec(BuildAllBlocksSpec());
        expect(ApplyVariantOverrides(spec, 'C').Spec.Blocks.map((b) => b.ID)).toEqual(['c-hero']);
        const control = ApplyVariantOverrides(spec, 'Z');
        expect(control.AppliedVariantKey).toBeNull();
        expect(control.Spec.Blocks).toHaveLength(12);
    });
});

describe('RenderPageDocument', () => {
    it('emits a complete HTML5 document with SEO, OG, nonce style, JSON-LD, and islands', () => {
        const doc = RenderPageDocument({
            Spec: BuildAllBlocksSpec(),
            Title: 'Summit',
            MetaDescription: 'Annual summit',
            Nonce: NONCE,
            AllowedIslandOrigins: ['https://islands.example.org'],
            Seo: { CanonicalURL: 'https://events.example.org/summit', RobotsPolicy: 'Noindex, Follow', OGImageURL: 'https://cdn.example.org/og.png', SiteName: 'Harbor', Lang: 'en-US' },
            PageID: 'PAGE-1',
        });
        const html = doc.Html;
        expect(html.startsWith('<!DOCTYPE html>\n<html lang="en-US">')).toBe(true);
        expect(html).toContain('<meta name="robots" content="noindex, follow">');
        expect(html).toContain('<link rel="canonical" href="https://events.example.org/summit">');
        expect(html).toContain('<meta property="og:title" content="Summit">');
        expect(html).toContain('<meta property="og:description" content="Annual summit">');
        expect(html).toContain('<meta property="og:image" content="https://cdn.example.org/og.png">');
        expect(html).toContain('<meta property="og:type" content="website">');
        expect(html).toContain(`<style nonce="${NONCE}">:root {`);
        expect(html).toContain(`<script type="application/ld+json" nonce="${NONCE}">`);
        expect(html).toContain(`<script type="module" nonce="${NONCE}" data-mj-pages-bootstrap>`);
        expect(html).toContain('data-island-kind="form" data-island-lazy="intersection"');
        expect(html).toContain('data-island-src="https://islands.example.org/form.js"');
        expect(html).not.toContain('evil.example.net');
        expect(html).toContain('data-island-src="/islands/countdown.js"');
        expect(html).toContain('data-island-component="x-countdown"');
        expect(html).toContain('--mj-page-radius: 12px');
        expect(html).not.toMatch(/ style="/);
        expect(doc.Islands.sort()).toEqual(['checkout', 'custom', 'form', 'widget']);
        expect(doc.ContentSecurityPolicy).toContain(`'nonce-${NONCE}'`);
    });

    it('renders the assigned variant on first byte with no control copy or other arms', () => {
        const control = RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'Summit', Nonce: NONCE });
        const treatment = RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'Summit', Nonce: NONCE, VariantKey: 'B' });
        expect(control.Html).toContain('Build the future together');
        expect(treatment.Html).toContain('Treatment headline wins');
        expect(treatment.Html).not.toContain('Build the future together');
        expect(treatment.Html).not.toContain('Completely new layout');
        expect(treatment.Html).not.toContain('data-block-type="stats"');
        expect(treatment.Html).toContain('<title>Variant B title</title>');
        expect(treatment.Html).toContain('data-variant-key="B"');
        expect(treatment.AppliedVariantKey).toBe('B');
    });

    it('emits the beacon only when enabled AND consented', () => {
        const base = { Spec: { SchemaVersion: 1, Blocks: [{ ID: 'h', Type: 'hero', Props: { Headline: 'x' } }] }, Title: 'T', Nonce: NONCE };
        const beacon = { Enabled: true, Consented: true, Endpoint: '/pages/_beacon', PageID: 'P1', SessionID: 'S1' };
        expect(RenderPageDocument({ ...base, Beacon: beacon }).Html).toContain('<mj-pages-beacon data-endpoint="/pages/_beacon" data-page-id="P1" data-session-id="S1"></mj-pages-beacon>');
        expect(RenderPageDocument({ ...base, Beacon: { ...beacon, Consented: false } }).Html).not.toContain('<mj-pages-beacon');
        expect(RenderPageDocument({ ...base, Beacon: { ...beacon, Enabled: false } }).Html).not.toContain('<script');
        expect(RenderPageDocument({ ...base, Beacon: { ...beacon, Endpoint: 'javascript:x' } }).Html).not.toContain('<mj-pages-beacon');
    });

    it('generates a fresh nonce when none or an invalid one is supplied', () => {
        const a = RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'T' });
        const b = RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'T', Nonce: "bad' nonce" });
        expect(a.Nonce).not.toBe(b.Nonce);
        expect(IsValidCspNonce(a.Nonce)).toBe(true);
        expect(b.Html).not.toContain("bad'");
    });

    it('accepts a precompiled BrandKit result', () => {
        const brand = CompileBrandKitCssVariables({ Style: { Palette: [{ Name: 'Primary', Value: '#7C3AED' }] } });
        expect(RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'T', Brand: brand }).Html).toContain('--mj-page-primary: #7c3aed');
    });

    it('normalizes robots policies', () => {
        expect(NormalizeRobotsDirective('Noindex, Nofollow')).toBe('noindex, nofollow');
        expect(NormalizeRobotsDirective('evil"><script>')).toBe('index, follow');
        expect(NormalizeRobotsDirective(null)).toBe('index, follow');
    });
});

describe('CSP nonce + header', () => {
    it('generates unique 128-bit nonces', () => {
        const nonces = new Set(Array.from({ length: 50 }, () => GenerateCspNonce()));
        expect(nonces.size).toBe(50);
        for (const nonce of nonces) {
            expect(IsValidCspNonce(nonce)).toBe(true);
            expect(atob(nonce)).toHaveLength(16);
        }
    });

    it('builds a strict policy with validated origins', () => {
        const csp = BuildPageCspHeader({ Nonce: NONCE, AllowedIslandOrigins: ['https://islands.example.org/path', 'javascript:alert(1)', 'http://evil.com', "https://x.org 'unsafe-inline'"], FrameAncestors: ["'self'", 'https://cms.example.org', '*'] });
        expect(csp).toContain("default-src 'none'");
        expect(csp).toContain(`script-src 'nonce-${NONCE}' 'strict-dynamic' https://islands.example.org`);
        expect(csp).toContain(`style-src 'nonce-${NONCE}'`);
        expect(csp).toContain("frame-ancestors 'self' https://cms.example.org");
        expect(csp).toContain("base-uri 'none'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|javascript|evil\.com|\*/);
        expect(BuildPageCspHeader({ Nonce: NONCE })).toContain("frame-ancestors 'none'");
        expect(() => BuildPageCspHeader({ Nonce: "x' 'unsafe-inline" })).toThrow();
        expect(NormalizeCspOrigins(['http://localhost:4000/x', 'https://A.Example.org'])).toEqual(['http://localhost:4000', 'https://a.example.org']);
    });
});
