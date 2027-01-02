/**
 * @fileoverview Unit and component tests for safe, sandboxed rich HTML email rendering
 * (`email-html-sanitizer.ts`, `MobileHtmlEmailBody.tsx`, `MapUnifiedInboxMessageRow`,
 * and `MobileInboxThreadDetail.tsx`).
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type React from 'react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Linking, Platform } from 'react-native';
import { createOnShouldStartLoadWithRequest } from 'react-native-webview/src/WebViewShared';

interface TestRendererInstanceNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererInstanceNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererInstanceNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererInstanceNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererInstanceNode;
    readonly toJSON: () => unknown;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

interface JsdomWindowLike {
    readonly document: { readonly querySelector: (selector: string) => object | null };
    readonly getComputedStyle: (el: object) => { readonly color: string };
    readonly close: () => void;
}
interface JsdomConstructor {
    new (html: string): { readonly window: JsdomWindowLike };
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;
const { JSDOM } = localReq('jsdom') as { readonly JSDOM: JsdomConstructor };

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/inbox',
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: {} } },
}));

import { SetAppearance } from '@/data/preferences';
import { MapUnifiedInboxMessageRow } from '@/data/services/unified-inbox';
import {
    BuildEmailHeightReporterScript,
    BuildSandboxedEmailHtmlDocument,
    ComputeCssColorLuminance,
    ComputeWcagContrastRatio,
    EMAIL_HEIGHT_BUFFER_PX,
    EMAIL_HEIGHT_MESSAGE_TYPE,
    EMAIL_SANDBOX_CSP,
    EvaluateEmailWebViewNavigation,
    INITIAL_EMAIL_WEBVIEW_HEIGHT,
    IsSafeEmailImageUrl,
    IsSafeExternalEmailUrl,
    MAX_EMAIL_WEBVIEW_HEIGHT,
    MIN_EMAIL_WEBVIEW_HEIGHT,
    ParseEmailHeightMessage,
    SanitizeEmailHtml,
    ShouldRenderHtmlEmailBody,
} from '@/inbox/email-html-sanitizer';
import type { InboxMessageItem, InboxThreadItem } from '@/inbox/inbox-triage-state';
import { MobileHtmlEmailBody } from '@/inbox/MobileHtmlEmailBody';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { Colors, ColorsDark } from '@/theme/tokens';
import { DeriveMobileTheme, ThemeProvider } from '@/theme/ThemeContext';

const THE_INFORMATION_NEWSLETTER_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>The Information Weekend</title>
  <meta http-equiv="refresh" content="0;url=https://evil.example/redirect">
  <style>.preheader { display: none; } body { background: url(https://track.evil/bg.png); }</style>
</head>
<body>
  <div style="display:none;max-height:0;overflow:hidden">Hidden preheader &zwnj;&nbsp;&zwnj;</div>
  <img src="https://url3396.theinformation.com/wf/open?upn=abc123" width="1" height="1" alt="" />
  <table width="600" cellpadding="0" cellspacing="0">
    <tr>
      <td>
        <img src="https://tii.imgix.net/logo.png?auto=format&amp;w=200" width="200" height="36" alt="The Information logo" />
        <h1>Inside the Next Wave of AI Silicon</h1>
        <p>By <strong>Sarah Chen</strong> &mdash; &Eacute;t&eacute; caf&eacute; (&pound;12 / &euro;15 / &frac12; &sup2;)</p>
        <blockquote><p>Custom inference chips are reshaping cloud capex budgets across hyperscalers.</p></blockquote>
        <ul>
          <li>First-party silicon shipments doubled year-over-year.</li>
          <li><a href="https://url3396.theinformation.com/ls/click?upn=story-123" onclick="alert(1)">Read the full story</a></li>
        </ul>
        <p>Tips? Email <a href="mailto:tips@theinformation.com?subject=Tip">tips@theinformation.com</a>.</p>
      </td>
    </tr>
  </table>
</body>
</html>`;

beforeEach(() => {
    vi.clearAllMocks();
    SetAppearance('light');
});

afterEach(() => {
    SetAppearance('light');
});

describe('email-html-sanitizer (L0 security & layout)', () => {
    it('strips scripts, iframes, objects, embeds, forms, svg, math, styles, and nested script re-assembly attacks', () => {
        const hostile = [
            '<script>alert("xss")</script>',
            '<SCRIPT type="text/javascript">steal()</SCRIPT >',
            '<scr<script>x</script>ipt>alert("reassembled")</script>',
            '<iframe src="https://evil.example/frame">fallback</iframe>',
            '<object data="https://evil.example/x.swf">obj</object>',
            '<embed src="https://evil.example/x.swf" />',
            '<form action="https://phish.example/login"><input type="password" /><button>Submit</button></form>',
            '<svg onload="alert(1)"><script>alert(2)</script></svg>',
            '<math><mtext><script>alert(3)</script></mtext></math>',
            '<base href="https://evil.example/" />',
            '<link rel="stylesheet" href="https://evil.example/steal.css" />',
            '<p>Legitimate paragraph</p>',
        ].join('');

        const clean = SanitizeEmailHtml(hostile);
        expect(clean).toContain('<p>Legitimate paragraph</p>');
        expect(clean.toLowerCase()).not.toContain('<script');
        expect(clean.toLowerCase()).not.toContain('<iframe');
        expect(clean.toLowerCase()).not.toContain('<object');
        expect(clean.toLowerCase()).not.toContain('<embed');
        expect(clean.toLowerCase()).not.toContain('<form');
        expect(clean.toLowerCase()).not.toContain('<input');
        expect(clean.toLowerCase()).not.toContain('<svg');
        expect(clean.toLowerCase()).not.toContain('<math');
        expect(clean.toLowerCase()).not.toContain('<base');
        expect(clean.toLowerCase()).not.toContain('<link');
        expect(clean).not.toContain('steal()');
        expect(clean).not.toContain('phish.example');
    });

    it('strips all on*= event handlers and unsafe URL schemes including entity-obfuscated javascript: links', () => {
        const hostile = [
            '<a href="javascript:alert(1)" onclick="steal()">JS Link</a>',
            '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;:alert(1)">Decimal Entity</a>',
            '<a href="&#106avascript:alert(1)">Unterminated Entity</a>',
            '<a href="java&#x09;script:alert(1)">Tab Obfuscated</a>',
            '<a href="vbscript:msgbox(1)">VBS</a>',
            '<a href="data:text/html,<script>alert(1)</script>">Data Link</a>',
            '<a href="http://insecure.example/downgrade">HTTP Link</a>',
            '<a href="https://login.microsoft.com@evil.example/phish">Cred Phish</a>',
            '<a href="morecheese://inbox/hijack">Deep Link Hijack</a>',
            '<img src="https://tii.imgix.net/photo.jpg" onerror=alert(1) onload="fetch(1)" alt="Photo" />',
        ].join('');

        const clean = SanitizeEmailHtml(hostile);
        expect(clean.toLowerCase()).not.toContain('javascript:');
        expect(clean.toLowerCase()).not.toContain('vbscript:');
        expect(clean.toLowerCase()).not.toContain('onclick');
        expect(clean.toLowerCase()).not.toContain('onerror');
        expect(clean.toLowerCase()).not.toContain('onload');
        expect(clean).not.toContain('insecure.example');
        expect(clean).not.toContain('evil.example');
        expect(clean).not.toContain('morecheese://');
        expect(clean).toContain('JS Link');
        expect(clean).toContain('src="https://tii.imgix.net/photo.jpg"');
    });

    it('strips 1x1, 0x0, hidden, SVG data-URI, cid:, and ESP open-tracking pixel images while preserving real newsletter images', () => {
        const html = [
            '<img src="https://cdn.example/p.png" width="1" height="1" />',
            '<img src="https://cdn.example/s.png" style="width: 1px; height: 1px" />',
            '<img src="https://cdn.example/zero.png" width="0" height="20" />',
            '<img src="https://eotrx.substackcdn.com/o/58845/p.gif?token=abc" />',
            '<img src="https://url3396.theinformation.com/wf/open?upn=xyz" />',
            '<img src="https://list-manage.com/track/open.php?u=1&id=2" />',
            '<img src="cid:inline-logo@outlook.com" width="120" height="40" />',
            '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+" width="100" height="100" />',
            '<img src="https://tii.imgix.net/hero.jpg?auto=format&amp;w=600" width="600" height="320" alt="Hero" />',
            '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" width="48" height="48" alt="Badge" />',
        ].join('');

        const clean = SanitizeEmailHtml(html);
        expect(clean).not.toContain('cdn.example');
        expect(clean).not.toContain('substackcdn.com');
        expect(clean).not.toContain('/wf/open');
        expect(clean).not.toContain('list-manage.com');
        expect(clean).not.toContain('cid:');
        expect(clean).not.toContain('svg+xml');
        expect(clean).toContain('src="https://tii.imgix.net/hero.jpg?auto=format&amp;w=600"');
        expect(clean).toContain('src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="');
    });

    it('preserves The Information newsletter layout, links, headings, lists, blockquotes, entities, and responsive table widths', () => {
        const clean = SanitizeEmailHtml(THE_INFORMATION_NEWSLETTER_HTML);
        expect(clean).toContain('<h1>Inside the Next Wave of AI Silicon</h1>');
        expect(clean).toContain('<strong>Sarah Chen</strong> — Été café (£12 / €15 / ½ ²)');
        expect(clean).toContain('<blockquote><p>Custom inference chips');
        expect(clean).toContain('<ul>');
        expect(clean).toContain('src="https://tii.imgix.net/logo.png?auto=format&amp;w=200"');
        expect(clean).toContain(
            '<a href="https://url3396.theinformation.com/ls/click?upn=story-123" rel="noopener noreferrer">Read the full story</a>',
        );
        expect(clean).toContain(
            '<a href="mailto:tips@theinformation.com?subject=Tip" rel="noopener noreferrer">tips@theinformation.com</a>',
        );
        expect(clean).toContain('<table width="100%"');
        expect(clean).not.toContain('Hidden preheader');
        expect(clean).not.toContain('/wf/open');
        expect(clean).not.toContain('evil.example');
        expect(clean).not.toContain('onclick');
    });

    it('sanitizes dangerous inline CSS and guarantees WCAG AA >= 4.5:1 foreground/background contrast in Dark and Light modes', () => {
        const lightTheme = DeriveMobileTheme('light').Colors;
        const darkTheme = DeriveMobileTheme('dark').Colors;

        const cssHostile =
            '<div style="background-image: url(https://evil.example/leak.png); position: fixed; z-index: 99999; padding: 12px; color: #111111">' +
            '<p style="color: #222222; background: url(https://evil.example/b.png)">Unbacked dark text</p>' +
            '</div>' +
            '<table style="background-color: #ffffff; width: 600px"><tr><td style="color: #111111">White card text</td></tr></table>';

        const cleanDark = SanitizeEmailHtml(cssHostile, {
            IsDark: true,
            BaseSurfaceColor: darkTheme.surface,
            OnLightInk: lightTheme.ink,
            OnDarkInk: darkTheme.ink,
        });
        expect(cleanDark).not.toContain('evil.example');
        expect(cleanDark).not.toContain('position:');
        expect(cleanDark).not.toContain('z-index:');
        expect(cleanDark).toContain('padding: 12px');
        expect(cleanDark).toContain('width: 100%');
        expect(cleanDark).toContain('<p>Unbacked dark text</p>');
        expect(cleanDark).toContain('<td style="color: #111111">White card text</td>');

        // P1-2 regression: white newsletter card with NO explicit text color in dark mode
        // must inject local dark ink with WCAG AA >= 4.5:1 contrast (never white-on-white!)
        const darkWhiteCard = SanitizeEmailHtml(
            '<table bgcolor="#ffffff"><tr><td>Hello dark mode</td></tr></table>',
            {
                IsDark: true,
                BaseSurfaceColor: darkTheme.surface,
                OnLightInk: lightTheme.ink,
                OnDarkInk: darkTheme.ink,
            },
        );
        const darkCardColorMatch = /style="[^"]*\bcolor:\s*([^;"]+)/i.exec(darkWhiteCard);
        expect(darkCardColorMatch?.[1]).toBeTruthy();
        const darkCardFgLum = ComputeCssColorLuminance(darkCardColorMatch![1]);
        const whiteBgLum = ComputeCssColorLuminance('#ffffff');
        expect(darkCardFgLum).not.toBeNull();
        expect(ComputeWcagContrastRatio(darkCardFgLum!, whiteBgLum!)).toBeGreaterThanOrEqual(4.5);

        // P1-2 regression: dark banner with NO explicit text color in light mode
        // must inject local light ink with WCAG AA >= 4.5:1 contrast (never dark-on-dark!)
        const lightDarkBanner = SanitizeEmailHtml(
            '<table style="background-color: #111111"><tr><td>Dark banner</td></tr></table>',
            {
                IsDark: false,
                BaseSurfaceColor: lightTheme.surface,
                OnLightInk: lightTheme.ink,
                OnDarkInk: darkTheme.ink,
            },
        );
        const lightBannerColorMatch = /style="[^"]*\bcolor:\s*([^;"]+)/i.exec(lightDarkBanner);
        expect(lightBannerColorMatch?.[1]).toBeTruthy();
        const lightBannerFgLum = ComputeCssColorLuminance(lightBannerColorMatch![1]);
        const darkBannerBgLum = ComputeCssColorLuminance('#111111');
        expect(lightBannerFgLum).not.toBeNull();
        expect(ComputeWcagContrastRatio(lightBannerFgLum!, darkBannerBgLum!)).toBeGreaterThanOrEqual(
            4.5,
        );

        // Nested contrast reversal: dark theme -> white table -> dark CTA cell
        const nested = SanitizeEmailHtml(
            '<table bgcolor="#ffffff"><tr><td style="background-color: #0b192c">CTA</td></tr></table>',
            {
                IsDark: true,
                BaseSurfaceColor: darkTheme.surface,
                OnLightInk: lightTheme.ink,
                OnDarkInk: darkTheme.ink,
            },
        );
        const tdColorMatch = /<td[^>]*style="[^"]*\bcolor:\s*([^;"]+)/i.exec(nested);
        expect(tdColorMatch?.[1]).toBeTruthy();
        const ctaFgLum = ComputeCssColorLuminance(tdColorMatch![1]);
        const ctaBgLum = ComputeCssColorLuminance('#0b192c');
        expect(ComputeWcagContrastRatio(ctaFgLum!, ctaBgLum!)).toBeGreaterThanOrEqual(4.5);

        // Round 2 JSDOM computed-style contrast regression across dark/light modes:
        // covers links on white/dark cards, mid-tone #808080 surfaces, and 8-digit #ffffffff hex colors!
        for (const mode of ['dark', 'light'] as const) {
            const c = DeriveMobileTheme(mode).Colors;
            for (const [bg, tag] of [
                ['#ffffff', 'a'],
                ['#111111', 'a'],
                ['#808080', 'p'],
                ['#808080', 'a'],
                ['#ffffff', 'span'],
            ] as const) {
                const html = SanitizeEmailHtml(
                    `<div style="background-color:${bg}"><p>Text</p><a href="https://example.org/">Link</a><span style="color:#ffffffff">Text</span></div>`,
                    {
                        IsDark: mode === 'dark',
                        BaseSurfaceColor: c.surface,
                        OnLightInk: lightTheme.ink,
                        OnDarkInk: darkTheme.ink,
                        BrandColor: c.brand,
                    },
                );
                const doc = BuildSandboxedEmailHtmlDocument(
                    html,
                    {
                        Bg: c.bg,
                        Surface: c.surface,
                        Surface2: c.surface2,
                        Ink: c.ink,
                        Ink2: c.ink2,
                        Ink3: c.ink3,
                        Brand: c.brand,
                        Line2: c.line2,
                        Line3: c.line3,
                    },
                    mode === 'dark',
                );
                const { window } = new JSDOM(doc);
                const el = window.document.querySelector(tag);
                expect(el).not.toBeNull();
                const fg = window.getComputedStyle(el!).color;
                const fgLum = ComputeCssColorLuminance(fg);
                const bgLum = ComputeCssColorLuminance(bg);
                expect(fgLum).not.toBeNull();
                expect(bgLum).not.toBeNull();
                expect(ComputeWcagContrastRatio(fgLum!, bgLum!)).toBeGreaterThanOrEqual(4.5);
                window.close();
            }
        }

        // Translucent foregrounds (#00000080, #0008, rgba(..., 0.5)) are rejected conservatively
        expect(SanitizeEmailHtml('<p style="color:#00000080">Text</p>')).not.toContain('#00000080');
        expect(SanitizeEmailHtml('<p style="color:#0008">Text</p>')).not.toContain('#0008');
        expect(SanitizeEmailHtml('<p style="color:rgba(0,0,0,0.5)">Text</p>')).not.toContain(
            'rgba(0,0,0,0.5)',
        );

        // Nested surface inside a branded <a> link inherits brand luminance and corrects low contrast
        const nestedBrandLink = SanitizeEmailHtml(
            '<a href="https://example.org"><span style="background:#808080">Link</span></a>',
            { BaseSurfaceColor: '#fff', OnLightInk: '#111', BrandColor: '#0055aa' },
        );
        expect(nestedBrandLink).toMatch(/<span style="[^"]*\bcolor:/);
    });

    it('honors inline CSS cascade and HTML5 implicit <p> closing for hidden preheaders', () => {
        expect(SanitizeEmailHtml('<p style="display:none;display:block">Visible</p>')).toContain(
            'Visible',
        );
        expect(SanitizeEmailHtml('<p style="display:none !important;display:block">Hidden</p>')).toBe(
            '',
        );
        expect(SanitizeEmailHtml('<p style="display:none">Preheader<div>Visible Story</div>')).toBe(
            '<div>Visible Story</div>',
        );
    });

    it('validates external link and image URL helpers strictly', () => {
        expect(IsSafeExternalEmailUrl('https://example.com/path?a=1')).toBe(true);
        expect(IsSafeExternalEmailUrl('mailto:editor@example.com?subject=Hi')).toBe(true);
        expect(IsSafeExternalEmailUrl('http://example.com')).toBe(false);
        expect(IsSafeExternalEmailUrl('javascript:alert(1)')).toBe(false);
        expect(IsSafeExternalEmailUrl('mailto:')).toBe(false);
        expect(IsSafeExternalEmailUrl('https://user:pass@evil.example')).toBe(false);

        expect(IsSafeEmailImageUrl('https://tii.imgix.net/logo.png')).toBe(true);
        expect(IsSafeEmailImageUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
        expect(IsSafeEmailImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
        expect(IsSafeEmailImageUrl('https://eotrx.substackcdn.com/o/123/p.gif')).toBe(false);
        expect(IsSafeEmailImageUrl('http://cdn.example.com/img.png')).toBe(false);
    });

    it('builds a sandboxed document with strict CSP, zero document <script> tags, responsive images, and theme tokens', () => {
        const sanitized = SanitizeEmailHtml(THE_INFORMATION_NEWSLETTER_HTML);
        const doc = BuildSandboxedEmailHtmlDocument(
            sanitized,
            {
                Bg: ColorsDark.bg,
                Surface: ColorsDark.surface,
                Surface2: ColorsDark.surface2,
                Ink: ColorsDark.ink,
                Ink2: ColorsDark.ink2,
                Ink3: ColorsDark.ink3,
                Line2: ColorsDark.line2,
                Line3: ColorsDark.line3,
                Brand: ColorsDark.brand,
            },
            true,
        );

        expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${EMAIL_SANDBOX_CSP}">`);
        expect(doc).toContain("default-src 'none'; img-src https: data:; style-src 'unsafe-inline';");
        expect(doc).toContain('<meta name="referrer" content="no-referrer">');
        expect(doc).toContain('<meta name="color-scheme" content="dark">');
        expect(doc).toContain('max-width: 100% !important;');
        expect(doc).toContain('height: auto !important;');
        expect(doc).toContain(ColorsDark.surface);
        expect(doc).toContain(ColorsDark.ink);
        expect(doc).toContain(ColorsDark.brand);
        expect(doc.toLowerCase()).not.toContain('<script');
    });

    it('gates rich HTML rendering cleanly by channel (including Collaboration & Other/Google Chat) and content', () => {
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'outlook', 'Outlook')).toBe(true);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'email', 'Email')).toBe(true);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'email', 'SharedMailbox')).toBe(true);
        // Non-email chat channels (including Collaboration and Other/Google Chat) fall back to plain text
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'teams', 'Teams')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'slack', 'Slack')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'sms', 'SMS')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'in-app', 'In-App')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'email', 'Collaboration')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'email', 'Other')).toBe(false);
        expect(ShouldRenderHtmlEmailBody(THE_INFORMATION_NEWSLETTER_HTML, 'email', 'GoogleChat')).toBe(false);
        // Missing, plain-text, or script/tracker-only BodyHTML falls back to plain text
        expect(ShouldRenderHtmlEmailBody(null, 'email')).toBe(false);
        expect(ShouldRenderHtmlEmailBody('Just plain text without tags', 'email')).toBe(false);
        expect(ShouldRenderHtmlEmailBody('<p>Simple plain reply</p>', 'email')).toBe(false);
        expect(
            ShouldRenderHtmlEmailBody(
                '<script>alert(1)</script><img width="1" height="1" src="https://track.example/p.gif" />',
                'email',
            ),
        ).toBe(false);
    });

    it('parses and clamps auto-height messages and rejects untrusted/malformed payloads', () => {
        const token = 'mj-email-test-1';
        const script = BuildEmailHeightReporterScript(token);
        expect(script).toContain(EMAIL_HEIGHT_MESSAGE_TYPE);
        expect(script).toContain(token);
        expect(script.trimEnd().endsWith('true;')).toBe(true);

        expect(
            ParseEmailHeightMessage(
                JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: 640 }),
                token,
            ),
        ).toEqual({ Height: 640 + EMAIL_HEIGHT_BUFFER_PX, IsCapped: false });

        expect(
            ParseEmailHeightMessage(
                JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: 12 }),
                token,
            ),
        ).toEqual({ Height: MIN_EMAIL_WEBVIEW_HEIGHT, IsCapped: false });

        expect(
            ParseEmailHeightMessage(
                JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: 9999 }),
                token,
            ),
        ).toEqual({ Height: MAX_EMAIL_WEBVIEW_HEIGHT, IsCapped: true });

        expect(
            ParseEmailHeightMessage(
                JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token: 'wrong', height: 300 }),
                token,
            ),
        ).toBeNull();
        expect(
            ParseEmailHeightMessage(JSON.stringify({ type: 'other', token, height: 300 }), token),
        ).toBeNull();
        expect(
            ParseEmailHeightMessage(
                JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: -50 }),
                token,
            ),
        ).toBeNull();
        expect(ParseEmailHeightMessage('not-json', token)).toBeNull();
    });

    it('enforces strict WebView navigation rules across iOS and Android', () => {
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'about:blank', IsTopFrame: true, NavigationType: 'other' },
                'ios',
            ),
        ).toBe('allow');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'https://www.theinformation.com/articles/ai', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('open-external');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'mailto:tips@theinformation.com', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('open-external');
        // iOS rejects non-click programmatic redirects
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'https://www.theinformation.com', IsTopFrame: true, NavigationType: 'other' },
                'ios',
            ),
        ).toBe('block');
        // Android reports navigationType: 'other' on real user link clicks
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'https://www.theinformation.com', IsTopFrame: true, NavigationType: 'other' },
                'android',
            ),
        ).toBe('open-external');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'mailto:tips@theinformation.com', IsTopFrame: true, NavigationType: 'other' },
                'android',
            ),
        ).toBe('open-external');
        // Blocks subframes and unsafe schemes on both platforms
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'https://www.theinformation.com', IsTopFrame: false, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('block');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'javascript:alert(1)', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('block');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'http://insecure.example', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('block');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'file:///etc/passwd', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('block');
        expect(
            EvaluateEmailWebViewNavigation(
                { Url: 'morecheese://inbox/123', IsTopFrame: true, NavigationType: 'click' },
                'ios',
            ),
        ).toBe('block');
    });
});

describe('MobileHtmlEmailBody & MobileInboxThreadDetail integration', () => {
    it('MapUnifiedInboxMessageRow preserves BodyHTML and RawSourceChannelKind alongside clean BodyText', () => {
        const mapped = MapUnifiedInboxMessageRow({
            ID: 'msg-info-1',
            ThreadID: 'thread-info-1',
            Direction: 'Inbound',
            SourceChannelKind: 'Outlook',
            SenderName: 'The Information',
            SenderAddress: 'newsletter@theinformation.com',
            Subject: 'Inside the Next Wave of AI Silicon',
            BodyPlainText: 'The Information logo [https://tii.imgix.net/logo.png]',
            BodyHTML: THE_INFORMATION_NEWSLETTER_HTML,
        });

        expect(mapped.BodyHTML).toBe(THE_INFORMATION_NEWSLETTER_HTML.trim());
        expect(mapped.RawSourceChannelKind).toBe('Outlook');
        expect(mapped.BodyText).toContain('The Information logo');

        const collab = MapUnifiedInboxMessageRow({
            ID: 'msg-collab-1',
            ThreadID: 'thread-collab-1',
            Direction: 'Inbound',
            SourceChannelKind: 'Collaboration',
            SenderName: 'Sam',
            BodyPlainText: 'Hello team',
            BodyHTML: '<p><strong>Hello</strong> team</p>',
        });
        expect(
            ShouldRenderHtmlEmailBody(
                collab.BodyHTML,
                collab.SourceChannelKind,
                collab.RawSourceChannelKind,
            ),
        ).toBe(false);
    });

    it('routes all navigations through react-native-webview real dispatcher (P1-1 regression), resizes smoothly, and recovers on error/process termination', async () => {
        const customOpener = vi.fn();
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileHtmlEmailBody, {
                        Html: THE_INFORMATION_NEWSLETTER_HTML,
                        FallbackPlainText: 'Fallback newsletter text',
                        TestID: 'email-body',
                        OnOpenExternalUrl: customOpener,
                    }),
                ),
            );
        });

        const wrapper = renderer.root.findByProps({ testID: 'email-body' });
        const webView = renderer.root.findByProps({ testID: 'email-body-webview' });
        expect(webView.props['originWhitelist']).toEqual(['*']);
        expect(webView.props['incognito']).toBe(Platform.OS === 'ios');
        expect(webView.props['cacheEnabled']).toBe(false);
        expect(webView.props['domStorageEnabled']).toBe(false);
        expect(webView.props['allowFileAccess']).toBe(false);
        expect(webView.props['scrollEnabled']).toBe(false);
        expect(webView.props['nestedScrollEnabled']).toBe(false);

        const initialStyle = wrapper.props['style'] as Array<Record<string, unknown>>;
        expect(initialStyle.some((s) => s?.['height'] === INITIAL_EMAIL_WEBVIEW_HEIGHT)).toBe(true);

        // P1-1 execution-backed regression: exercise react-native-webview's real WebViewShared dispatcher
        // to prove originWhitelist never short-circuits around onShouldStartLoadWithRequest!
        const loadRequestSpy = vi.fn();
        const policySpy = vi.fn(
            webView.props['onShouldStartLoadWithRequest'] as Parameters<
                typeof createOnShouldStartLoadWithRequest
            >[2],
        );
        const dispatch = createOnShouldStartLoadWithRequest(
            loadRequestSpy,
            webView.props['originWhitelist'] as string[],
            policySpy,
        );

        // 1. about:blank allowed internally
        dispatch({
            nativeEvent: { url: 'about:blank', isTopFrame: true, navigationType: 'other', lockIdentifier: 1 },
        } as Parameters<typeof dispatch>[0]);
        expect(policySpy).toHaveBeenCalledTimes(1);
        expect(loadRequestSpy).toHaveBeenLastCalledWith(true, 'about:blank', 1);

        // 2. Top-frame HTTPS click invokes policy, blocks WebView navigation, and calls OnOpenExternalUrl
        dispatch({
            nativeEvent: {
                url: 'https://url3396.theinformation.com/ls/click?upn=story-123',
                isTopFrame: true,
                navigationType: 'click',
                lockIdentifier: 2,
            },
        } as Parameters<typeof dispatch>[0]);
        expect(policySpy).toHaveBeenCalledTimes(2);
        expect(loadRequestSpy).toHaveBeenLastCalledWith(
            false,
            'https://url3396.theinformation.com/ls/click?upn=story-123',
            2,
        );
        expect(customOpener).toHaveBeenCalledWith(
            'https://url3396.theinformation.com/ls/click?upn=story-123',
        );

        // 3. Top-frame mailto: click opens externally
        dispatch({
            nativeEvent: {
                url: 'mailto:tips@theinformation.com',
                isTopFrame: true,
                navigationType: 'click',
                lockIdentifier: 3,
            },
        } as Parameters<typeof dispatch>[0]);
        expect(policySpy).toHaveBeenCalledTimes(3);
        expect(customOpener).toHaveBeenCalledWith('mailto:tips@theinformation.com');

        // 4. Non-click iOS redirect, subframe, http:, javascript:, and custom app schemes are ALL blocked
        for (const blocked of [
            { url: 'https://evil.example', isTopFrame: true, navigationType: 'other', lockIdentifier: 4 },
            { url: 'https://evil.example', isTopFrame: false, navigationType: 'click', lockIdentifier: 5 },
            { url: 'http://insecure.example', isTopFrame: true, navigationType: 'click', lockIdentifier: 6 },
            { url: 'javascript:alert(1)', isTopFrame: true, navigationType: 'click', lockIdentifier: 7 },
            { url: 'morecheese://inbox/hijack', isTopFrame: true, navigationType: 'click', lockIdentifier: 8 },
        ]) {
            dispatch({ nativeEvent: blocked } as Parameters<typeof dispatch>[0]);
            expect(loadRequestSpy).toHaveBeenLastCalledWith(false, blocked.url, blocked.lockIdentifier);
        }
        expect(policySpy).toHaveBeenCalledTimes(8);
        expect(customOpener).toHaveBeenCalledTimes(2);
        expect(Linking.openURL).not.toHaveBeenCalled();

        // Dynamic auto-height via injectedJavaScript token
        const injected = String(webView.props['injectedJavaScript']);
        const tokenMatch = /var token = "([^"]+)";/.exec(injected);
        expect(tokenMatch?.[1]).toBeTruthy();
        const token = tokenMatch![1];

        const onMessage = webView.props['onMessage'] as (e: { nativeEvent: { data: string } }) => void;
        await TestRenderer.act(async () => {
            onMessage({
                nativeEvent: {
                    data: JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: 1120 }),
                },
            });
        });

        const resizedWrapper = renderer.root.findByProps({ testID: 'email-body' });
        const resizedStyle = resizedWrapper.props['style'] as Array<Record<string, unknown>>;
        expect(resizedStyle.some((s) => s?.['height'] === 1120 + EMAIL_HEIGHT_BUFFER_PX)).toBe(true);
        expect(renderer.root.findByProps({ testID: 'email-body-webview' }).props['scrollEnabled']).toBe(false);

        // Oversized document caps height and enables internal scrolling
        await TestRenderer.act(async () => {
            onMessage({
                nativeEvent: {
                    data: JSON.stringify({ type: EMAIL_HEIGHT_MESSAGE_TYPE, token, height: 9000 }),
                },
            });
        });
        expect(renderer.root.findByProps({ testID: 'email-body-webview' }).props['scrollEnabled']).toBe(true);

        // Content process termination falls back cleanly to plain text
        const onTerminate = webView.props['onContentProcessDidTerminate'] as () => void;
        await TestRenderer.act(async () => {
            onTerminate();
        });
        const fallback = renderer.root.findByProps({ testID: 'email-body-fallback' });
        expect(fallback.children).toContain('Fallback newsletter text');
        renderer.unmount();
    });

    it('MobileInboxThreadDetail renders HTML emails with MobileHtmlEmailBody and falls back to plain text for Teams/Other/plain messages', async () => {
        const thread: InboxThreadItem = {
            ThreadKey: 'thread-the-info',
            Subject: 'The Information Weekend',
            Preview: 'Inside the Next Wave of AI Silicon',
            SenderName: 'The Information',
            Channel: 'outlook',
            ReceivedLabel: '5m',
            IsUnread: true,
            IsShared: false,
            IsExternal: true,
            LinkedEntities: [],
            Source: 'inbox',
        };

        const messages: readonly InboxMessageItem[] = [
            {
                ID: 'msg-html-newsletter',
                ThreadID: thread.ThreadKey,
                Direction: 'Inbound',
                MessageKind: 'Original',
                SourceChannelKind: 'outlook',
                RawSourceChannelKind: 'Outlook',
                SenderName: 'The Information',
                SenderAddress: 'newsletter@theinformation.com',
                Subject: thread.Subject,
                BodyText: 'Plain fallback copy',
                BodyHTML: THE_INFORMATION_NEWSLETTER_HTML,
                ReceivedAtIso: '2027-01-02T10:00:00.000Z',
                ReceivedLabel: '5m',
                IsRead: false,
                IsDraft: false,
                OutboxState: null,
            },
            {
                ID: 'msg-teams-chat',
                ThreadID: thread.ThreadKey,
                Direction: 'Inbound',
                MessageKind: 'Reply',
                SourceChannelKind: 'teams',
                RawSourceChannelKind: 'Teams',
                SenderName: 'Jordan',
                SenderAddress: 'jordan@mj.example',
                Subject: thread.Subject,
                BodyText: 'Great read — sharing with the infra team!',
                BodyHTML: '<p><strong>Great read</strong> — sharing with the infra team!</p>',
                ReceivedAtIso: '2027-01-02T10:05:00.000Z',
                ReceivedLabel: '2m',
                IsRead: true,
                IsDraft: false,
                OutboxState: null,
            },
            {
                ID: 'msg-gchat-other',
                ThreadID: thread.ThreadKey,
                Direction: 'Inbound',
                MessageKind: 'Reply',
                SourceChannelKind: 'email',
                RawSourceChannelKind: 'Other',
                SenderName: 'Pat',
                SenderAddress: 'pat@mj.example',
                Subject: thread.Subject,
                BodyText: 'Ping from Google Chat',
                BodyHTML: '<p><strong>Ping</strong> from Google Chat</p>',
                ReceivedAtIso: '2027-01-02T10:05:30.000Z',
                ReceivedLabel: '1m',
                IsRead: true,
                IsDraft: false,
                OutboxState: null,
            },
            {
                ID: 'msg-plain-email',
                ThreadID: thread.ThreadKey,
                Direction: 'Outbound',
                MessageKind: 'Reply',
                SourceChannelKind: 'outlook',
                RawSourceChannelKind: 'Outlook',
                SenderName: 'You',
                SenderAddress: 'amith@mj.example',
                Subject: `Re: ${thread.Subject}`,
                BodyText: 'Thanks for sending!',
                BodyHTML: null,
                ReceivedAtIso: '2027-01-02T10:06:00.000Z',
                ReceivedLabel: '1m',
                IsRead: true,
                IsDraft: false,
                OutboxState: 'Sent',
            },
        ];

        SetAppearance('dark');
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: thread,
                        InitialMessages: messages,
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                    }),
                ),
            );
        });

        // HTML newsletter renders inside MobileHtmlEmailBody WebView
        const htmlWebView = renderer.root.findByProps({
            testID: 'inbox-message-html-msg-html-newsletter-webview',
        });
        const source = htmlWebView.props['source'] as { html: string; baseUrl: string };
        const derivedDarkSurface = DeriveMobileTheme('dark').Colors.surface;
        expect(source.baseUrl).toBe('about:blank');
        expect(source.html).toContain('Inside the Next Wave of AI Silicon');
        expect(source.html).toContain(derivedDarkSurface);
        expect(source.html).not.toContain('evil.example');

        // Teams, Other (Google Chat), & plain-text email messages do NOT mount WebViews
        expect(
            renderer.root.findAllByProps({ testID: 'inbox-message-html-msg-teams-chat-webview' }),
        ).toHaveLength(0);
        expect(
            renderer.root.findAllByProps({ testID: 'inbox-message-html-msg-gchat-other-webview' }),
        ).toHaveLength(0);
        expect(
            renderer.root.findAllByProps({ testID: 'inbox-message-html-msg-plain-email-webview' }),
        ).toHaveLength(0);

        renderer.unmount();

        // Static guard: zero hardcoded hex colors in MobileHtmlEmailBody.tsx or email-html-sanitizer.ts
        const htmlBodySrc = readFileSync(
            resolve(__dirname, '../inbox/MobileHtmlEmailBody.tsx'),
            'utf8',
        );
        const sanitizerSrc = readFileSync(
            resolve(__dirname, '../inbox/email-html-sanitizer.ts'),
            'utf8',
        );
        expect(htmlBodySrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(sanitizerSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(Colors.surface).toBeTruthy();
    });
});
