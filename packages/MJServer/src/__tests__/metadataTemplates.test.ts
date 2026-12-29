/**
 * Parity and XSS-escaping tests verifying that `metadata/templates/templates/` HTML and Text
 * templates rendered through the real TemplateEngineServer match their built-in fallbacks and
 * safely escape untrusted inputs exactly once.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import {
    BuildVerificationEmail,
    BuildVerificationEmailAsync,
    REALTIME_VERIFICATION_EMAIL_TEMPLATE_NAME,
} from '../realtimeSessions/verificationPages.js';
import {
    RenderCommsConfirmPage,
    RenderCommsConfirmPageAsync,
    COMMS_CONFIRM_SUBSCRIPTION_TEMPLATE_NAME,
} from '../rest/CommsPreferenceHostPage.js';

const TEMPLATES_DIR = resolve(process.cwd(), '../../metadata/templates/templates');

function loadTemplateFile(filename: string): string {
    return readFileSync(resolve(TEMPLATES_DIR, filename), 'utf8');
}

function makeContent(id: string, templateId: string, type: 'HTML' | 'Text', text: string, priority: number): MJTemplateContentEntity {
    return {
        ID: id,
        TemplateID: templateId,
        TypeID: type === 'HTML' ? 'html-type-id' : 'text-type-id',
        Type: type,
        TemplateText: text,
        Priority: priority,
        IsActive: true,
    } as unknown as MJTemplateContentEntity;
}

function makeStoredTemplate(id: string, name: string, contents: MJTemplateContentEntity[]): MJTemplateEntityExtended {
    return {
        ID: id,
        Name: name,
        IsActive: true,
        Content: contents,
        Params: [],
        GetHighestPriorityContent: () => contents[0],
        GetParametersForContent: () => [],
        ValidateTemplateInput: () => ({ Success: true, Errors: [] }),
    } as unknown as MJTemplateEntityExtended;
}

describe('MJServer metadata HTML & email templates (parity + XSS escaping)', () => {
    let findSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        TemplateEngineServer.Instance.SetupNunjucks();
    });

    afterEach(() => {
        findSpy?.mockRestore();
        vi.restoreAllMocks();
    });

    it('renders verification email HTML & Text byte-for-byte identically to fallback on clean input', async () => {
        const stored = makeStoredTemplate('tpl-verify', REALTIME_VERIFICATION_EMAIL_TEMPLATE_NAME, [
            makeContent('c-verify-html', 'tpl-verify', 'HTML', loadTemplateFile('realtime-verification-email.html'), 100),
            makeContent('c-verify-txt', 'tpl-verify', 'Text', loadTemplateFile('realtime-verification-email.txt'), 200),
        ]);
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const input = {
            Name: 'Pat',
            Code: '123456',
            LinkUrl: 'https://api.example.com/realtime/verify/mj_rv_abc',
            TtlMinutes: 30,
        };

        const rendered = await BuildVerificationEmailAsync(input);
        const fallback = BuildVerificationEmail(input);

        expect(rendered.Subject).toBe(fallback.Subject);
        expect(rendered.Text).toBe(fallback.Text);
        expect(rendered.Html).toBe(fallback.Html);
    });

    it('escapes hostile HTML in verification email HTML body once and keeps name single-line in text body', async () => {
        const stored = makeStoredTemplate('tpl-verify', REALTIME_VERIFICATION_EMAIL_TEMPLATE_NAME, [
            makeContent('c-verify-html', 'tpl-verify', 'HTML', loadTemplateFile('realtime-verification-email.html'), 100),
            makeContent('c-verify-txt', 'tpl-verify', 'Text', loadTemplateFile('realtime-verification-email.txt'), 200),
        ]);
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const rendered = await BuildVerificationEmailAsync({
            Name: '<script>alert(1)</script>\nBcc: evil@example.com',
            Code: '<b>999</b>',
            LinkUrl: 'https://x.test/?a=1&b="2"',
            TtlMinutes: 1,
        });

        expect(rendered.Html).not.toContain('<script>');
        expect(rendered.Html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(rendered.Html).not.toContain('&amp;lt;');
        expect(rendered.Html).toContain('a=1&amp;b=&quot;2&quot;');
        expect(rendered.Html).not.toContain('<b>');
        expect(rendered.Text.split('\n')[0]).toBe('Hi <script>alert(1)</script> Bcc: evil@example.com,');
        expect(rendered.Text).toContain('1 minute.');
    });

    it('renders Comms confirm page byte-for-byte identically to fallback for both GET and POST states', async () => {
        const stored = makeStoredTemplate('tpl-comms-confirm', COMMS_CONFIRM_SUBSCRIPTION_TEMPLATE_NAME, [
            makeContent('c-confirm-html', 'tpl-comms-confirm', 'HTML', loadTemplateFile('comms-confirm-subscription.html'), 100),
        ]);
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const getOpts = {
            Token: '11111111-1111-4111-8111-111111111111',
            ApiRoot: '/comms',
            CspNonce: 'nonce-get',
            BrandName: 'Acme Corp',
        };
        expect(await RenderCommsConfirmPageAsync(getOpts)).toBe(RenderCommsConfirmPage(getOpts));

        const postOpts = {
            ...getOpts,
            Confirmed: true,
            StatusMessage: 'All set!',
        };
        expect(await RenderCommsConfirmPageAsync(postOpts)).toBe(RenderCommsConfirmPage(postOpts));
    });

    it('escapes untrusted XSS payloads in Comms confirm page without corrupting static CSS/script', async () => {
        const stored = makeStoredTemplate('tpl-comms-confirm', COMMS_CONFIRM_SUBSCRIPTION_TEMPLATE_NAME, [
            makeContent('c-confirm-html', 'tpl-comms-confirm', 'HTML', loadTemplateFile('comms-confirm-subscription.html'), 100),
        ]);
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const html = await RenderCommsConfirmPageAsync({
            Token: 'tok"><script>alert(1)</script>',
            ApiRoot: '/comms',
            CspNonce: 'nonce"evil',
            PageTitle: 'Title <img src=x onerror=alert(1)>',
            BrandName: 'Acme <Corp> & "Co"',
        });

        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).not.toContain('&amp;lt;');
        expect(html).toContain('<h1>Acme &lt;Corp&gt; &amp; &quot;Co&quot;</h1>');
        expect(html).toContain('Title &lt;img src=x onerror=alert(1)&gt;');
        expect(html).toContain('nonce="nonce&quot;evil"');
        // Static CSS and boot script must stay intact (not HTML-escaped)
        expect(html).toContain(':root {');
        expect(html).toContain("document.getElementById('mj-pc-confirm-form')");
    });

    it('falls back cleanly when metadata templates are absent', async () => {
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(undefined as unknown as MJTemplateEntityExtended);

        const emailInput = { Name: 'Ada', Code: '654321', LinkUrl: 'https://example.com/v', TtlMinutes: 10 };
        expect(await BuildVerificationEmailAsync(emailInput)).toEqual(BuildVerificationEmail(emailInput));

        const commsOpts = { Token: 'abc', ApiRoot: '/comms', CspNonce: 'n1' };
        expect(await RenderCommsConfirmPageAsync(commsOpts)).toBe(RenderCommsConfirmPage(commsOpts));
    });
});
