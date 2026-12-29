import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    BuildPageCspHeader,
    DecodeHtmlEntities,
    type IPageSpec,
    RenderArtifactModel,
    Sha256Base64,
    EscapeHtml,
    IsSafeCssValue,
    IsSafeCssVariableName,
    RenderMarkdownToHtml,
    RenderPageDocument,
    SanitizePageSpec,
    SanitizeRichTextHtml,
    SanitizeThemeTokenOverrides,
    SanitizeUrl,
    SerializeJsonForScript,
    ValidatePageSpec,
} from '../index.js';
import { BuildAllBlocksSpec } from './fixtures.js';

describe('SanitizeUrl', () => {
    it.each(['https://example.org/a?b=1#c', 'http://example.org', '/pricing', '#faq', '?ref=x', 'mailto:hi@example.org', 'tel:+15551234', 'pricing', './a/b'])(
        'allows %s',
        (url) => expect(SanitizeUrl(url)).toBe(url),
    );

    it.each([
        'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:x',
        'vbscript:msgbox', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml;base64,PHN2Zz4=', '//evil.example.com',
        'file:///etc/passwd', 'ftp://x', '&#106;avascript:alert(1)', 'https://exa mple.org', 'https://"x', '\\\\evil', '',
    ])('rejects %j', (url) => expect(SanitizeUrl(url)).toBeNull());

    it('allows base64 raster data images only when asked', () => {
        const png = 'data:image/png;base64,iVBORw0KGgo=';
        expect(SanitizeUrl(png)).toBeNull();
        expect(SanitizeUrl(png, { AllowDataImages: true })).toBe(png);
        expect(SanitizeUrl('mailto:x@y.z', { AllowContactSchemes: false })).toBeNull();
        expect(SanitizeUrl('http://x.org', { AllowHttp: false })).toBeNull();
    });
});

describe('SanitizeRichTextHtml', () => {
    const vectors: Array<[string, RegExp]> = [
        ['<script>alert(1)</script><p>ok</p>', /script|alert/i],
        ['<SCRIPT SRC=//x.js></SCRIPT>', /script/i],
        ['<img src=x onerror=alert(1)>', /onerror/i],
        ['<p onclick="steal()">x</p>', /onclick|steal/i],
        ['<a href="javascript:alert(1)">x</a>', /javascript/i],
        ['<a href="jav&#x09;ascript:alert(1)">x</a>', /javascript|href/i],
        ['<a href="&#106;avascript:alert(1)">x</a>', /href/i],
        ['<iframe srcdoc="<script>x</script>"></iframe>', /iframe|srcdoc/i],
        ['<object data="x.swf"></object><embed src="x">', /object|embed/i],
        ['<svg onload=alert(1)><script>1</script></svg>', /svg|onload|script/i],
        ['<style>body{background:url(javascript:1)}</style>', /style|javascript/i],
        ['<p style="background:url(x)">x</p>', /style/i],
        ['<!-- <script>x</script> -->text', /script|<!--/i],
        ['<math><mi xlink:href="javascript:1">x</mi></math>', /math|javascript/i],
        ['<form action="https://evil"><input name=x></form>', /form|input/i],
        ['<a href="data:text/html,<script>1</script>">x</a>', /data:|script/i],
        ['<base href="https://evil/">', /base/i],
        ['<meta http-equiv="refresh" content="0;url=javascript:1">', /meta|javascript/i],
    ];

    it.each(vectors)('neutralizes %s', (input, forbidden) => {
        const output = SanitizeRichTextHtml(input);
        expect(output).not.toMatch(forbidden);
        expect(output).not.toMatch(/<script/i);
    });

    it('keeps allowlisted formatting, safe links, and balances tags', () => {
        const output = SanitizeRichTextHtml('<h2>Title</h2><p><strong>bold <em>both</p><a href="https://x.org" target="_blank" title="t">l</a><ul><li>a');
        expect(output).toBe('<h2>Title</h2><p><strong>bold <em>both</em></strong></p><a href="https://x.org" target="_blank" title="t" rel="noopener noreferrer">l</a><ul><li>a</li></ul>');
    });

    it('escapes stray angle brackets and ampersands but keeps entities', () => {
        expect(SanitizeRichTextHtml('1 < 2 & 3 > 2 &amp; done')).toBe('1 &lt; 2 &amp; 3 &gt; 2 &amp; done');
    });

    it('decodes numeric and named entities before URL checks', () => {
        expect(DecodeHtmlEntities('&#106;&#x61;&colon;&amp;')).toBe('ja:&');
    });
});

describe('Markdown rendering never leaks raw Markdown', () => {
    it('converts headings, emphasis, code, lists, links, quotes, and fences', () => {
        const html = RenderMarkdownToHtml('# Big\n## Sub\n\n**b** __b2__ *i* `c` [l](https://x.org) [bad](javascript:alert(1))\n\n- a\n- b\n\n1. one\n\n> quote\n\n```\nconst x = 1 < 2;\n```');
        const visible = html.replace(/<[^>]+>/g, '');
        expect(visible).not.toMatch(/\*\*|##|```|__/);
        expect(html).toContain('<h2>Big</h2>');
        expect(html).toContain('<strong>b</strong>');
        expect(html).toContain('<em>i</em>');
        expect(html).toContain('<a href="https://x.org">l</a>');
        expect(html).not.toContain('javascript');
        expect(html).toContain('<pre><code>const x = 1 &lt; 2;</code></pre>');
    });

    it('escapes HTML inside Markdown', () => {
        expect(RenderMarkdownToHtml('Hello <script>alert(1)</script>')).not.toMatch(/<script/i);
    });
});

describe('CSS token injection defense', () => {
    it.each(['--mj-page-primary', '--mj-brand-500', '--mj-x'])('accepts name %s', (name) => expect(IsSafeCssVariableName(name)).toBe(true));
    it.each(['--evil', 'color', '--mj-Page', '--mj-a;b', '--mj-', '--mj--x'])('rejects name %s', (name) => expect(IsSafeCssVariableName(name)).toBe(false));
    it.each(['#ff0000', '12px', 'rgb(1 2 3 / 50%)', '"Inter", sans-serif', 'calc(1rem + 2px)', 'color-mix(in srgb, red 50%, blue)'])(
        'accepts value %s',
        (value) => expect(IsSafeCssValue(value)).toBe(true),
    );
    it.each([
        'red; background: url(https://evil)', 'url(javascript:alert(1))', 'expression(alert(1))', '@import "x"', 'red}body{display:none',
        'red{', 'image-set("x" 1x)', '</style><script>', 'attr(x)', '"unbalanced', 'red /* comment */', 'x'.repeat(300),
    ])('rejects value %j', (value) => expect(IsSafeCssValue(value)).toBe(false));

    it('reports rejected overrides', () => {
        const result = SanitizeThemeTokenOverrides({ '--mj-page-radius': '4px', '--evil': 'red', '--mj-page-bg': 'red;}' });
        expect(result.Tokens).toEqual({ '--mj-page-radius': '4px' });
        expect(result.Rejected.sort()).toEqual(['--evil', '--mj-page-bg']);
    });
});

describe('JSON-LD script safety', () => {
    it('escapes </script, <!--, and line separators', () => {
        const out = SerializeJsonForScript({ name: '</script><!--\u2028x&y' });
        expect(out).not.toContain('</script');
        expect(out).not.toContain('<!--');
        expect(out).toContain('\\u003c/script\\u003e');
        expect(out).toContain('\\u2028');
        expect(JSON.parse(out)).toEqual({ name: '</script><!--\u2028x&y' });
    });

    it('renders JSON-LD that cannot break out of its script element', () => {
        const doc = RenderPageDocument({ Spec: BuildAllBlocksSpec(), Title: 'T', Nonce: 'AAAAAAAAAAAAAAAAAAAAAA==' });
        const ld = /<script type="application\/ld\+json" nonce="AAAAAAAAAAAAAAAAAAAAAA==">([\s\S]*?)<\/script>/.exec(doc.Html);
        expect(ld).not.toBeNull();
        expect(ld![1]).not.toMatch(/<\/?script/i);
        expect(doc.Html.match(/<script/g)?.length).toBe(2);
    });
});

describe('Spec-level XSS defense', () => {
    const hostile: IPageSpec = {
        SchemaVersion: 1,
        Blocks: [
            { ID: 'hero', Type: 'hero', Props: { Headline: '<img src=x onerror=alert(1)>Welcome', CtaLabel: 'Go', CtaHref: 'javascript:alert(document.cookie)', ImageURL: 'data:image/svg+xml;base64,PHN2Zz4=', onmouseover: 'x' } },
            { ID: 'rt', Type: 'rich-text', Props: { Html: '<p>Safe</p><script>steal()</script><a href="vbscript:x">v</a>' } },
            { ID: 'c', Type: 'custom-island', Props: { Component: 'x-ok', Src: 'javascript:alert(1)', Config: { onload: 'x', Note: '<script>1</script>ok' } } },
        ],
        ThemeTokenOverrides: { '--mj-page-bg': 'red;}</style><script>alert(1)</script>' },
    };

    it('ValidatePageSpec rejects every vector with precise paths', () => {
        const result = ValidatePageSpec(hostile);
        expect(result.Valid).toBe(false);
        const codes = result.Errors.map((e) => `${e.Code}@${e.Path}`);
        expect(codes).toEqual(expect.arrayContaining([
            'UNSAFE_CONTENT@Blocks[0].Props.Headline',
            'UNSAFE_URL@Blocks[0].Props.CtaHref',
            'UNSAFE_URL@Blocks[0].Props.ImageURL',
            'PROP_UNKNOWN@Blocks[0].Props.onmouseover',
            'UNSAFE_CONTENT@Blocks[1].Props.Html',
            'UNSAFE_URL@Blocks[2].Props.Src',
            'THEME_TOKEN_VALUE_UNSAFE@ThemeTokenOverrides.--mj-page-bg',
        ]));
    });

    it('SanitizePageSpec + RenderPageDocument emit no executable content', () => {
        const doc = RenderPageDocument({ Spec: SanitizePageSpec(ValidatePageSpec(hostile).Spec!), Title: '<b>T</b>' });
        const html = doc.Html;
        expect(html).not.toMatch(/onerror|onmouseover|onload=|javascript:|vbscript:|steal\(|image\/svg/i);
        expect(html.match(/<script/g)?.length).toBe(1); // only the nonce'd island bootstrap
        expect(html).toContain('Welcome');
        expect(html).toContain('<p>Safe</p>');
        expect(html).toContain('<title>&lt;b&gt;T&lt;/b&gt;</title>');
        expect(html).not.toContain('--mj-page-bg: red');
    });

    it('EscapeHtml escapes all HTML-significant characters', () => {
        expect(EscapeHtml(`<a href="x" onclick='y'>&\``)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;');
    });
});

describe('static CSP and artifact media', () => {
    it.each(['', 'abc', '☃ 🎬', 'z'.repeat(55), 'z'.repeat(56), 'z'.repeat(64), 'abcdef'.repeat(2048)])(
        'matches Node SHA-256 for UTF-8 and padding boundaries %#', text => {
            expect(Sha256Base64(text)).toBe(createHash('sha256').update(text, 'utf8').digest('base64'));
        }
    );

    it('validates every hash and scopes style attributes and media independently', () => {
        const digest = Sha256Base64('safe');
        const header = BuildPageCspHeader({ CspMode: 'hash', StyleHashes: [digest], ScriptHashes: [digest] });
        expect(header).toContain("style-src 'sha256-" + digest + "'");
        expect(header).toContain("script-src 'sha256-" + digest + "'");
        expect(header).not.toMatch(/unsafe-inline|nonce-|media-src/);
        expect(BuildPageCspHeader({ CspMode: 'hash', StyleHashes: ["'sha256-" + digest + "'"] })).toContain("style-src 'sha256-" + digest + "'");
        expect(() => BuildPageCspHeader({ CspMode: 'hash', ScriptHashes: ["'unsafe-inline'"] })).toThrow();
        expect(() => BuildPageCspHeader({ CspMode: 'hash', StyleHashes: [digest + '; script-src *'] })).toThrow();
        expect(BuildPageCspHeader({ CspMode: 'hash' })).toContain("script-src 'none'; style-src 'none'");
    });

    it.each(['https://evil.test/pages/_media/a', '//evil.test/pages/_media/a', '/pages/_media/../private',
        '/pages/_media/%2e%2e/secret', '/pages/_media/a%2fb', '/pages/_media/a?token=sensitive',
        '/pages/_media/a?asset=ok&other=secret', '/pages/_media/a" onerror="alert(1)', 'data:image/svg+xml,bad'
    ])('refuses an unauthorized media path %s', Url => {
        const output = RenderArtifactModel({ Audience: 'Public', Verified: true, Kind: 'Image',
            Media: { Kind: 'Image', Url, ContentType: 'image/jpeg' } });
        expect(output).toEqual(RenderArtifactModel(null));
    });
});
