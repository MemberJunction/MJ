import { describe, expect, it } from 'vitest';
import { RenderPagePasswordGateDocument } from '../password-gate.js';

describe('RenderPagePasswordGateDocument', () => {
    it('renders a BrandKit-styled SSR unlock form with strict nonce CSP and zero scripts', () => {
        const doc = RenderPagePasswordGateDocument({
            Title: 'Executive Briefing',
            ActionUrl: '/pages/executive-briefing/_unlock',
            CsrfToken: 'csrf-token-value',
            Brand: {
                Style: {
                    Palette: [
                        { Name: 'Primary', Value: '#0b5fff' },
                        { Name: 'Surface', Value: '#f4f6fb' },
                    ],
                    Typography: [
                        { Role: 'Headline', FontFamily: 'Fraunces' },
                        { Role: 'Body', FontFamily: 'Inter' },
                    ],
                },
                WebTokens: { BorderRadiusPx: 14, ButtonStyle: 'pill' },
            },
            BrandName: 'Northstar Advisory',
            BrandLogoUrl: 'https://cdn.example.org/logo.svg',
            PasswordHint: 'Check your printed welcome card',
            PageID: '11111111-1111-1111-1111-111111111111',
        });

        expect(doc.ContentSecurityPolicy).toContain("script-src 'none'");
        expect(doc.ContentSecurityPolicy).toContain(`style-src 'nonce-${doc.Nonce}'`);
        expect(doc.ContentSecurityPolicy).toContain("form-action 'self'");
        expect(doc.ContentSecurityPolicy).toContain("frame-ancestors 'none'");
        expect(doc.Html).toContain(`<style nonce="${doc.Nonce}">`);
        expect(doc.Html).toContain('--mj-page-primary: #0b5fff');
        expect(doc.Html).toContain('<meta name="robots" content="noindex, nofollow">');
        expect(doc.Html).toContain('action="/pages/executive-briefing/_unlock"');
        expect(doc.Html).toContain('method="POST"');
        expect(doc.Html).toContain('name="_csrf" value="csrf-token-value"');
        expect(doc.Html).toContain('name="passcode" type="password"');
        expect(doc.Html).toContain('Check your printed welcome card');
        expect(doc.Html).toContain('https://cdn.example.org/logo.svg');
        expect(doc.Html).not.toContain('<script');
    });

    it('escapes untrusted title, hint, error message, and rejects unsafe action or logo URLs', () => {
        const doc = RenderPagePasswordGateDocument({
            Title: 'VIP <script>alert(1)</script>',
            ActionUrl: 'https://evil.example.com/steal',
            CsrfToken: 'tok" onclick="alert(1)',
            BrandLogoUrl: 'javascript:alert(1)',
            PasswordHint: '<b>Hint</b> "quoted"',
            ErrorMessage: 'Invalid passcode <img src=x onerror=alert(1)>',
        });

        expect(doc.Html).toContain('action="./_unlock"');
        expect(doc.Html).not.toContain('evil.example.com');
        expect(doc.Html).not.toContain('javascript:');
        expect(doc.Html).not.toContain('<script>alert(1)</script>');
        expect(doc.Html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(doc.Html).toContain('&lt;b&gt;Hint&lt;/b&gt; &quot;quoted&quot;');
        expect(doc.Html).toContain('role="alert"');
        expect(doc.Html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    it('accepts safe relative ./ action URLs and rejects traversal or scheme injection', () => {
        const rel = RenderPagePasswordGateDocument({
            Title: 'Custom Domain Page',
            ActionUrl: './board-packet/_unlock',
            CsrfToken: 'tok',
        });
        expect(rel.Html).toContain('action="./board-packet/_unlock"');

        const traversal = RenderPagePasswordGateDocument({
            Title: 'Traversal Attempt',
            ActionUrl: './../evil/_unlock',
            CsrfToken: 'tok',
        });
        expect(traversal.Html).toContain('action="./_unlock"');
    });
});
