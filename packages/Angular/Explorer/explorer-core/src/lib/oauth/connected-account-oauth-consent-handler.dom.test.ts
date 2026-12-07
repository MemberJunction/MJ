import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvokeUICommand } from '@memberjunction/ai-core-plus';
import { MJGlobal } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { BaseActionableCommandHandler } from '@memberjunction/ng-conversations';
import {
    CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY,
    ConnectedAccountOAuthConsentCommandHandler,
    LoadConnectedAccountOAuthConsentCommandHandler,
} from './connected-account-oauth-consent-handler';

function createFakeGraphQLProvider(baseUrl = 'https://api.example.com', token = 'jwt-test-token'): GraphQLDataProvider {
    const provider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
    Object.defineProperty(provider, 'ConfigData', {
        value: { MJAPIURL: baseUrl, Token: token },
        configurable: true,
    });
    return provider;
}

function makeCommand(overrides: Partial<InvokeUICommand> = {}): InvokeUICommand {
    return {
        type: 'invoke:handler',
        handler: CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY,
        label: 'Grant Microsoft 365 Permissions',
        icon: 'fa-key',
        variant: 'primary',
        params: {
            accountTypeCode: 'microsoft365',
            requestedScopes: ['Mail.ReadWrite'],
        },
        onSuccessPrompt: 'Permissions granted — please retry organizing my inbox.',
        ...overrides,
    };
}

describe('ConnectedAccountOAuthConsentCommandHandler (eager explorer-core registration)', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        vi.restoreAllMocks();
        LoadConnectedAccountOAuthConsentCommandHandler();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('registers under connected-accounts:oauth-consent in ClassFactory', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseActionableCommandHandler,
            CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY
        );
        expect(reg).not.toBeNull();
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseActionableCommandHandler>(
            BaseActionableCommandHandler,
            CONNECTED_ACCOUNT_OAUTH_CONSENT_HANDLER_KEY
        );
        expect(instance).toBeInstanceOf(ConnectedAccountOAuthConsentCommandHandler);
    });

    it('opens about:blank popup synchronously BEFORE await fetch, sends requestedScopes, checks postMessage origin/source, and calls /complete', async () => {
        const callOrder: string[] = [];
        const fakePopup = {
            closed: false,
            close: vi.fn(),
            location: { href: 'about:blank' },
        } as unknown as Window;

        const openSpy = vi.spyOn(window, 'open').mockImplementation((url, target) => {
            callOrder.push(`window.open:${String(url)}:${String(target)}`);
            return fakePopup;
        });

        const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.endsWith('/start')) {
                callOrder.push('fetch:/start');
                const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
                    origin?: string;
                    requestedScopes?: string[];
                };
                expect(parsedBody.requestedScopes).toEqual(['Mail.ReadWrite']);
                return new Response(
                    JSON.stringify({
                        authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=abc',
                        launchUrl:
                            'https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=t1',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.endsWith('/complete')) {
                callOrder.push('fetch:/complete');
                const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { code?: string; state?: string };
                expect(parsedBody).toEqual({ code: 'auth-code-xyz', state: 'signed-state-123' });
                return new Response(
                    JSON.stringify({
                        success: true,
                        connectedAccountId: 'acct-99',
                        externalEmail: 'alice@company.com',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
        });
        globalThis.fetch = fetchSpy as unknown as typeof fetch;

        const handler = new ConnectedAccountOAuthConsentCommandHandler();
        const provider = createFakeGraphQLProvider();

        const execPromise = handler.Execute({
            Command: makeCommand(),
            ConversationId: 'conv-1',
            ConversationDetailId: 'msg-1',
            Provider: provider,
        });

        // Synchronous popup must ALREADY have been opened before fetch resolves
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(callOrder[0]).toBe('window.open:about:blank:mj-oauth-consent');

        // Wait a microtask for /start to finish and attach listener + navigate popup
        await vi.waitFor(() => {
            expect(fakePopup.location.href).toBe(
                'https://api.example.com/oauth/connected-accounts/microsoft365/start-redirect?ticket=t1'
            );
        });
        expect(callOrder.slice(0, 2)).toEqual(['window.open:about:blank:mj-oauth-consent', 'fetch:/start']);

        // 1. Spoofed cross-origin postMessage MUST be ignored
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: 'https://evil.example',
                source: fakePopup,
                data: {
                    type: 'mj-connected-account-oauth-complete',
                    typeCode: 'microsoft365',
                    status: 'pending_completion',
                    code: 'spoofed',
                    state: 'spoofed',
                },
            })
        );
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // 2. Origin-verified & source-verified postMessage triggers /complete
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: 'https://api.example.com',
                source: fakePopup,
                data: {
                    type: 'mj-connected-account-oauth-complete',
                    typeCode: 'microsoft365',
                    slug: 'microsoft365',
                    status: 'pending_completion',
                    code: 'auth-code-xyz',
                    state: 'signed-state-123',
                },
            })
        );

        const result = await execPromise;
        expect(result).toEqual({
            Success: true,
            CompletedLabel: 'Permissions Granted',
            ShouldTriggerFollowUp: true,
            Data: {
                connectedAccountId: 'acct-99',
                externalEmail: 'alice@company.com',
            },
        });
        expect(callOrder).toEqual([
            'window.open:about:blank:mj-oauth-consent',
            'fetch:/start',
            'fetch:/complete',
        ]);
    });

    it('closes the pre-opened popup immediately when /start fails', async () => {
        const closeMock = vi.fn();
        const fakePopup = {
            closed: false,
            close: closeMock,
            location: { href: 'about:blank' },
        } as unknown as Window;
        vi.spyOn(window, 'open').mockReturnValue(fakePopup);

        globalThis.fetch = vi.fn(async () => {
            return new Response(JSON.stringify({ errorMessage: 'Requested scope not allowed.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
            });
        }) as unknown as typeof fetch;

        const handler = new ConnectedAccountOAuthConsentCommandHandler();
        const result = await handler.Execute({
            Command: makeCommand(),
            Provider: createFakeGraphQLProvider(),
        });

        expect(result.Success).toBe(false);
        expect(result.Message).toContain('Requested scope not allowed.');
        expect(closeMock).toHaveBeenCalledTimes(1);
    });

    it('returns a clear error without calling fetch when the browser blocks popups', async () => {
        vi.spyOn(window, 'open').mockReturnValue(null);
        const fetchSpy = vi.fn();
        globalThis.fetch = fetchSpy as unknown as typeof fetch;

        const handler = new ConnectedAccountOAuthConsentCommandHandler();
        const result = await handler.Execute({
            Command: makeCommand(),
            Provider: createFakeGraphQLProvider(),
        });

        expect(result.Success).toBe(false);
        expect(result.Message).toMatch(/popup was blocked/i);
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
