import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/global');
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

vi.mock('@memberjunction/actions-base', () => ({}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
}));

const { httpPost } = vi.hoisted(() => ({ httpPost: vi.fn() }));
vi.mock('@memberjunction/network-utils', () => ({
    HttpPost: httpPost,
}));

import { IsTeamsWebhookUrl, TeamsWebhookAction } from '../custom/communication/teams-webhook.action';

const WORKFLOWS_URL =
    'https://default0a1b2c3d4e5f.12.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/abc123/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=test-signature';

/** Exposes the protected entry point without weakening its type. */
class TestableTeamsWebhookAction extends TeamsWebhookAction {
    public RunForTest(params: RunActionParams): Promise<ActionResultSimple> {
        return this.InternalRunAction(params);
    }
}

function paramsFor(inputs: Record<string, unknown>): RunActionParams {
    return {
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Type: 'Input', Value })),
    } as RunActionParams;
}

describe('IsTeamsWebhookUrl (CodeQL js/incomplete-url-substring-sanitization)', () => {
    it('accepts https Workflows webhook URLs on environment.api.powerplatform.com', () => {
        expect(IsTeamsWebhookUrl(WORKFLOWS_URL)).toBe(true);
        expect(IsTeamsWebhookUrl('https://Default0a1b.12.Environment.Api.PowerPlatform.com/powerautomate/x')).toBe(true);
    });

    it('rejects retired Office 365 connector URLs on webhook.office.com', () => {
        expect(IsTeamsWebhookUrl('https://contoso.webhook.office.com/webhookb2/abc')).toBe(false);
        expect(IsTeamsWebhookUrl('https://webhook.office.com/webhookb2/abc')).toBe(false);
    });

    it('rejects the domain appearing outside the hostname', () => {
        expect(IsTeamsWebhookUrl('https://evil.example.com/?x.environment.api.powerplatform.com')).toBe(false);
        expect(IsTeamsWebhookUrl('https://evil.example.com/x.environment.api.powerplatform.com/x')).toBe(false);
        expect(IsTeamsWebhookUrl('https://x.environment.api.powerplatform.com.evil.example.com/x')).toBe(false);
        expect(IsTeamsWebhookUrl('https://environment.api.powerplatform.com.evil.example.com/x')).toBe(false);
        expect(IsTeamsWebhookUrl('https://notenvironment.api.powerplatform.com/x')).toBe(false);
    });

    it('rejects non-https and unparseable URLs', () => {
        expect(IsTeamsWebhookUrl(WORKFLOWS_URL.replace('https://', 'http://'))).toBe(false);
        expect(IsTeamsWebhookUrl('x.environment.api.powerplatform.com')).toBe(false);
    });
});

describe('TeamsWebhookAction', () => {
    beforeEach(() => {
        httpPost.mockReset();
    });

    it('reports success when the Workflows webhook replies 202 Accepted with an empty body', async () => {
        httpPost.mockResolvedValue({ Status: 202, StatusText: 'Accepted', Headers: {}, Data: '', Url: WORKFLOWS_URL, Ok: true });

        const result = await new TestableTeamsWebhookAction().RunForTest(
            paramsFor({ WebhookURL: WORKFLOWS_URL, Message: 'Job failed' })
        );

        expect(result.ResultCode).toBe('MESSAGE_SENT');
        expect(result.Success).toBe(true);
    });
});
