/**
 * Parity and XSS-escaping tests verifying `metadata/templates/templates/mcp-oauth-consent.html`
 * renders identically to the built-in fallback on clean input and escapes untrusted inputs once.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';

// ScopeService reaches @memberjunction/server, whose config loader validates DB settings at import time.
vi.mock('../auth/ScopeService.js', () => ({
    GroupScopesHierarchically: (scopes: unknown[]) => ({
        fullAccessScope: null,
        categories: new Map([
            ['Entities', [{ parent: null, children: scopes }]],
        ]),
    }),
}));

import {
    MCP_OAUTH_CONSENT_TEMPLATE_NAME,
    RenderConsentPage,
    RenderConsentPageAsync,
} from '../auth/ConsentPage.js';
import type { ConsentRequest } from '../auth/types.js';

const CONSENT_TEMPLATE_PATH = resolve(process.cwd(), '../../../metadata/templates/templates/mcp-oauth-consent.html');

function makeRequest(overrides?: Partial<ConsentRequest>): ConsentRequest {
    return {
        requestId: 'req-123',
        clientId: 'client-abc',
        redirectUri: 'http://localhost:8080/cb',
        state: 'state-xyz',
        codeChallenge: 'chal',
        codeChallengeMethod: 'S256',
        user: { id: 'u-1', email: 'pat@example.com', name: 'Pat' } as ConsentRequest['user'],
        availableScopes: [
            {
                ID: 's-1',
                Name: 'entity:read',
                FullPath: 'entity:read',
                Description: 'Read entities',
                Category: 'Entities',
            } as unknown as ConsentRequest['availableScopes'][number],
        ],
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        ...overrides,
    } as ConsentRequest;
}

function makeStoredTemplate(text: string): MJTemplateEntityExtended {
    const content = {
        ID: 'c-consent-html',
        TemplateID: 'tpl-consent',
        TypeID: 'html-type-id',
        Type: 'HTML',
        TemplateText: text,
        Priority: 100,
        IsActive: true,
    } as unknown as MJTemplateContentEntity;

    return {
        ID: 'tpl-consent',
        Name: MCP_OAUTH_CONSENT_TEMPLATE_NAME,
        IsActive: true,
        Content: [content],
        Params: [],
        GetHighestPriorityContent: () => content,
        GetParametersForContent: () => [],
        ValidateTemplateInput: () => ({ Success: true, Errors: [] }),
    } as unknown as MJTemplateEntityExtended;
}

describe('MCP OAuth ConsentPage metadata template (parity + XSS escaping)', () => {
    let findSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        TemplateEngineServer.Instance.SetupNunjucks();
    });

    afterEach(() => {
        findSpy?.mockRestore();
        vi.restoreAllMocks();
    });

    it('renders byte-for-byte identically to RenderConsentPage on clean input', async () => {
        const stored = makeStoredTemplate(readFileSync(CONSENT_TEMPLATE_PATH, 'utf8'));
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const req = makeRequest();
        const fromTemplate = await RenderConsentPageAsync(req, 'My MCP Client');
        const fallback = RenderConsentPage(req, 'My MCP Client');

        expect(fromTemplate).toBe(fallback);
    });

    it('escapes hostile client name, email, and requestId once while preserving logo SVG and styles', async () => {
        const stored = makeStoredTemplate(readFileSync(CONSENT_TEMPLATE_PATH, 'utf8'));
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(stored);

        const req = makeRequest({
            requestId: 'r"><script>alert(1)</script>',
            user: { id: 'u-1', email: '<b>bad@example.com</b>', name: 'Bad' } as ConsentRequest['user'],
        });
        const html = await RenderConsentPageAsync(req, 'Evil <App> & "Co"');

        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).not.toContain('&amp;lt;');
        expect(html).toContain('<strong>Evil &lt;App&gt; &amp; &quot;Co&quot;</strong>');
        expect(html).toContain('<strong>&lt;b&gt;bad@example.com&lt;/b&gt;</strong>');
        expect(html).toContain('<svg class="logo-svg"');
        expect(html).toContain('class="consent-form"');
    });

    it('falls back cleanly when metadata template is absent', async () => {
        findSpy = vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(undefined as unknown as MJTemplateEntityExtended);
        const req = makeRequest();
        expect(await RenderConsentPageAsync(req, 'Fallback App')).toBe(RenderConsentPage(req, 'Fallback App'));
    });
});
