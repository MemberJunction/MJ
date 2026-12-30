import { describe, expect, it } from 'vitest';
import {
    ApplyVariantOverrides,
    BuildPageCspHeader,
    CompileBrandKitCssVariables,
    CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS,
    FORM_SUBMIT_ACK_TIMEOUT_MS,
    GenerateCspNonce,
    type IPageSpec,
    IsValidCspNonce,
    ListVariantKeys,
    NormalizeCspOrigins,
    NormalizeRobotsDirective,
    PAGE_ISLAND_BOOTSTRAP_SCRIPT,
    PAGE_ISLAND_SUBMIT_EVENT,
    RenderIslandMarkup,
    RenderPageDocument,
    SanitizePageSpec,
    Sha256Base64,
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
        expect(control.Spec.Blocks).toHaveLength(13);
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

describe('H4: split-test control arm attribution', () => {
    const spec = { SchemaVersion: 1, Blocks: [{ ID: 'h', Type: 'hero', Props: { Headline: 'Control copy' } }], VariantOverrides: { B: { Title: 'Treatment' } } };
    const beacon = { Enabled: true, Consented: true, Endpoint: '/pages/_beacon', PageID: 'P1', SessionID: 'S1', VariantID: 'VAR-A', SplitTestID: 'ST-1' };

    it('stamps the assigned control key A (no override entry) on the body and beacon with its variant/test IDs', () => {
        const doc = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE, VariantKey: 'A', Beacon: beacon });
        expect(doc.AppliedVariantKey).toBeNull();
        expect(doc.AssignedVariantKey).toBe('A');
        expect(doc.Html).toContain('Control copy');
        expect(doc.Html).toContain('<body class="mjp-page mjp-layout-single-column" data-variant-key="A">');
        expect(doc.Html).toContain('<mj-pages-beacon data-endpoint="/pages/_beacon" data-page-id="P1" data-variant-key="A" data-variant-id="VAR-A" data-split-test-id="ST-1" data-session-id="S1"></mj-pages-beacon>');
    });

    it('reports both applied and assigned keys for a treatment arm', () => {
        const doc = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE, VariantKey: 'B', Beacon: { ...beacon, VariantID: 'VAR-B' } });
        expect(doc.AppliedVariantKey).toBe('B');
        expect(doc.AssignedVariantKey).toBe('B');
        expect(doc.Html).toContain('data-variant-key="B" data-variant-id="VAR-B"');
    });

    it('rejects invalid or over-long assigned keys and omits split-test attributes without a split test', () => {
        for (const bad of ['bad key', 'k'.repeat(65), '"><script>']) {
            const doc = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE, VariantKey: bad, Beacon: beacon });
            expect(doc.AssignedVariantKey).toBeNull();
            expect(doc.Html).not.toContain('data-variant-key=');
        }
        const plain = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE, Beacon: { ...beacon, VariantID: null, SplitTestID: null } });
        expect(plain.Html).not.toMatch(/data-variant-id|data-split-test-id|data-variant-key/);
    });

    it('beacon payload carries VariantKey, VariantID, and SplitTestID', () => {
        expect(PAGE_ISLAND_BOOTSTRAP_SCRIPT).toContain('VariantKey:bd.variantKey||null,VariantID:bd.variantId||null,SplitTestID:bd.splitTestId||null');
    });
});

describe('M2: ReplaceBlocks precedence at render time', () => {
    it('applies BlockPropOverrides and HiddenBlockIDs to the replacement tree', () => {
        const spec: IPageSpec = {
            SchemaVersion: 1,
            Blocks: [{ ID: 'hero', Type: 'hero', Props: { Headline: 'Control' } }],
            VariantOverrides: {
                B: {
                    ReplaceBlocks: [
                        { ID: 'cta', Type: 'cta', Props: { Headline: 'Variant CTA', ButtonLabel: 'Go', ButtonHref: '/go' } },
                        { ID: 'faq', Type: 'faq', Props: { Headline: 'Questions' } },
                    ],
                    BlockPropOverrides: { cta: { ButtonLabel: 'Buy now', ButtonHref: 'javascript:alert(1)' } },
                    HiddenBlockIDs: ['faq'],
                },
            },
        };
        const html = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE, VariantKey: 'B' }).Html;
        expect(html).toContain('Buy now');
        expect(html).toContain('href="/go"');
        expect(html).not.toContain('javascript:');
        expect(html).not.toContain('data-block-type="faq"');
        expect(html).not.toContain('Control');
    });
});

describe('H5: island hydration bootstrapper', () => {
    it('is syntactically valid JavaScript', () => {
        expect(() => new Function(PAGE_ISLAND_BOOTSTRAP_SCRIPT)).not.toThrow();
    });

    it('ships native adapters for every island kind plus src-module mounting, hydrated/error states, and retry', () => {
        for (const fragment of [
            'const ADAPTERS={form:hydrateForm,checkout:hydrateCheckout,widget:hydrateWidget,custom:hydrateCustom}',
            "class:'mjp-island-form','data-form-key'",
            "send('Form Submit',detail)",
            "'mj-page-form-submit'",
            "'data-checkout-key'",
            "send('Checkout Start',detail)",
            "'aria-expanded':'false'",
            "send('Widget Open'",
            'customElements.whenDefined(tag)',
            'await import(url)',
            "typeof mod.mount==='function'",
            "typeof mod.hydrate==='function'",
            "finish(el,'hydrated')",
            "finish(el,'error')",
            "role:'alert'",
            'mjp-island-retry',
            "querySelectorAll('.mjp-island-fallback').forEach((f)=>f.remove())",
        ]) {
            expect(PAGE_ISLAND_BOOTSTRAP_SCRIPT).toContain(fragment);
        }
        expect(PAGE_ISLAND_BOOTSTRAP_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|[a-z]+Storage\b/);
        expect(PAGE_ISLAND_BOOTSTRAP_SCRIPT).not.toContain('</script');
    });

    it('R2 #9/#12: gates form success on an endpoint 2xx or host Acknowledge, and custom hydration on an upgrade or fallback text', () => {
        const script = PAGE_ISLAND_BOOTSTRAP_SCRIPT;
        expect(script).toContain(`new CustomEvent('${PAGE_ISLAND_SUBMIT_EVENT}',{bubbles:true,cancelable:true`);
        expect(script).toContain("if(el.dispatchEvent(ev))throw submitError('no-handler')");
        expect(script).toContain(`ackTimer(${FORM_SUBMIT_ACK_TIMEOUT_MS})`);
        expect(script).toContain("if(!r||!r.ok)throw submitError('http')");
        // Success (lock + message + notification + beacon) happens only after deliverForm resolves,
        // and what is delivered is the immutable snapshot taken when the submission began (R3 #8).
        expect(script).toContain('const snapshot=Object.freeze(formValues(form));const seq=++st.seq;');
        const deliver = script.indexOf('try{await deliverForm(el,c,snapshot);}');
        expect(deliver).toBeGreaterThan(-1);
        for (const success of ["form.dataset.formState='submitted'", 'Thanks! Your submission was received.', "'mj-page-form-submit'", "send('Form Submit',detail)"]) {
            expect(script.indexOf(success)).toBeGreaterThan(deliver);
        }
        expect(script).toContain(`whenDefined(tag,${CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS})`);
        expect(script).toContain("throw new Error('Custom island has neither a component nor fallback content.')");
        expect(script).toContain('node=await adapter(el,cfg)');
    });

    it('carries a safe ActionUrl and custom slot text into island markup', () => {
        const origins = ['https://islands.example.org'];
        const form = RenderIslandMarkup({ Kind: 'form', BlockID: 'f', ActionUrl: '/api/forms/submit', FallbackHtml: '' }, origins);
        expect(form).toContain('data-island-action="/api/forms/submit"');
        expect(RenderIslandMarkup({ Kind: 'form', BlockID: 'f', ActionUrl: 'https://islands.example.org/f', FallbackHtml: '' }, origins)).toContain('data-island-action="https://islands.example.org/f"');
        for (const bad of ['javascript:alert(1)', 'https://evil.example.net/collect', '//evil.example.net/x', '#top']) {
            expect(RenderIslandMarkup({ Kind: 'form', BlockID: 'f', ActionUrl: bad, FallbackHtml: '' }, origins)).not.toContain('data-island-action');
        }
        const custom = RenderIslandMarkup({ Kind: 'custom', BlockID: 'c', Component: 'x-countdown', SlotText: 'Doors "open" soon', FallbackHtml: '' }, origins);
        expect(custom).toContain('data-island-slot-text="Doors &quot;open&quot; soon"');
    });

    it('renders the form ActionUrl prop through the form-embed block', () => {
        const spec = { SchemaVersion: 1, Blocks: [{ ID: 'f', Type: 'form-embed', Props: { FormKey: 'pk_form', ActionUrl: '/api/forms/submit', Config: { Fields: [{ Name: 'Email', Type: 'email', Required: true }] } } }] };
        const html = RenderPageDocument({ Spec: spec, Title: 'T', Nonce: NONCE }).Html;
        expect(html).toContain('data-island-action="/api/forms/submit"');
        expect(html).toContain('data-island-config=');
    });
});

describe('hash CSP delivery', () => {
    const Spec = { SchemaVersion: 1, StructuredData: [{ '@type': 'Event', name: '</script>' }], Blocks: [{
        ID: 'asset', Type: 'Artifact', Props: { Audience: 'Public', ArtifactID: 'f675e77a-d375-4177-a95a-f26cf55b94a1',
            VersionID: 'cd664452-cda4-4cfa-bf8c-0f5fad2f6f98' }
    }] };
    const input = { Spec, Title: 'Page', CspMode: 'hash' as const };
    const media = { Kind: 'Video', ContentType: 'video/mp4', Url: '/pages/_media/version/block' } as const;
    const asset = { Verified: true, Audience: 'Public', Kind: 'Video', Media: media } as const;
    it('hashes the exact stylesheet bytes and emits deterministic nonce-free HTML', () => {
        const doc = RenderPageDocument(input);
        expect(doc).toEqual(RenderPageDocument(input));
        expect(doc.Html).not.toContain('nonce=');
        expect(doc.Html).toContain('<style>' + doc.InlineStyleTexts[0] + '</style>');
        expect(doc.InlineScriptTexts).toEqual([]);
        expect(doc.ContentSecurityPolicy).toContain("style-src 'sha256-" + Sha256Base64(doc.InlineStyleTexts[0]) + "'");
        expect(doc.ContentSecurityPolicy).toContain("script-src 'none'");
        expect(doc.ContentSecurityPolicy).not.toMatch(/unsafe-inline|media-src|nonce-/);
    });

    it.each(['hash', 'nonce'] as const)('adds media-src only for visible media in %s mode', CspMode => {
        const doc = RenderPageDocument({ ...input, CspMode, ArtifactModels: { asset } });
        expect(doc.HasMediaArtifactEmbeds).toBe(true);
        expect(doc.HasSlideArtifactEmbeds).toBe(false);
        expect(doc.ContentSecurityPolicy).toContain("media-src 'self'");
        expect(doc.ContentSecurityPolicy).not.toContain('style-src-attr');
        const hidden = RenderPageDocument({ ...input, ArtifactModels: { asset },
            Spec: { ...Spec, Blocks: [{ ...Spec.Blocks[0], Hidden: true }] } });
        expect(hidden.HasArtifactEmbeds).toBe(false);
        expect(hidden.ContentSecurityPolicy).not.toContain('media-src');
    });

    it('permits style attributes only for rendered slide geometry', () => {
        const doc = RenderPageDocument({ ...input, ArtifactModels: {
            asset: { Verified: true, Audience: 'Public', Kind: 'Slides', Slides: [{ Items: [
                { Kind: 'Media', Media: media, X: 0, Y: 0, Width: 100, Height: 100 }
            ] }] }
        } });
        expect(doc.HasSlideArtifactEmbeds).toBe(true);
        expect(doc.ContentSecurityPolicy).toContain("style-src-attr 'unsafe-inline'");
        expect(doc.ContentSecurityPolicy).toContain("media-src 'self'");
        expect(doc.ContentSecurityPolicy).toContain("script-src 'none'");
    });

    it('only switches to the nonce profile when the beacon can actually run', () => {
        const Beacon = { Enabled: true, Consented: false, Endpoint: '/beacon', PageID: 'page' };
        expect(RenderPageDocument({ ...input, Beacon }).CspMode).toBe('hash');
        const active = RenderPageDocument({ ...input, Beacon: { ...Beacon, Consented: true } });
        expect(active.CspMode).toBe('nonce');
        expect(active.Html).toContain('nonce="' + active.Nonce + '"');
    });

    it('falls back to nonce protection for dynamic islands', () => {
        const doc = RenderPageDocument({ ...input, Spec: BuildAllBlocksSpec() });
        expect(doc.CspMode).toBe('nonce');
        expect(IsValidCspNonce(doc.Nonce)).toBe(true);
        expect(doc.InlineScriptTexts).toEqual([PAGE_ISLAND_BOOTSTRAP_SCRIPT]);
        expect(doc.ContentSecurityPolicy).toContain("'nonce-" + doc.Nonce + "'");
    });
});
