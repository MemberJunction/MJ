import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type express from 'express';
import expressRuntime from 'express';
import type { AddressInfo } from 'node:net';

const {
    runViewMock,
    logStatusMock,
    logErrorMock,
    initiateAuthorizationFlowMock,
    completeAuthorizationFlowMock,
    handleAuthorizationErrorMock,
    notifyOAuthCompletedMock,
    getImpersonationSessionMock,
    cacheUsers,
    systemUserRef,
} = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    logStatusMock: vi.fn(),
    logErrorMock: vi.fn(),
    initiateAuthorizationFlowMock: vi.fn(),
    completeAuthorizationFlowMock: vi.fn(),
    handleAuthorizationErrorMock: vi.fn(),
    notifyOAuthCompletedMock: vi.fn(),
    getImpersonationSessionMock: vi.fn(() => null),
    cacheUsers: { current: [] as Array<{ ID: string; Email: string; Name: string; IsMagicLinkAnonymous?: boolean }> },
    systemUserRef: { current: null as { ID: string; Email: string; Name: string } | null },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: (...args: unknown[]) => logStatusMock(...args),
        LogError: (...args: unknown[]) => logErrorMock(...args),
        RunView: class MockRunView {
            public RunView(...args: unknown[]): Promise<unknown> {
                return runViewMock(...args);
            }
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: {
            get Users() {
                return cacheUsers.current;
            },
            Instance: {
                GetSystemUser: () => systemUserRef.current,
            },
        },
    };
});

vi.mock('@memberjunction/ai-mcp-client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-mcp-client')>();
    return {
        ...actual,
        OAuthManager: class MockOAuthManager {
            public initiateAuthorizationFlow(...args: unknown[]): Promise<unknown> {
                return initiateAuthorizationFlowMock(...args);
            }
            public completeAuthorizationFlow(...args: unknown[]): Promise<unknown> {
                return completeAuthorizationFlowMock(...args);
            }
            public handleAuthorizationError(...args: unknown[]): Promise<unknown> {
                return handleAuthorizationErrorMock(...args);
            }
        },
        MCPClientManager: {
            Instance: {
                notifyOAuthAuthorizationCompleted: (...args: unknown[]) => notifyOAuthCompletedMock(...args),
            },
        },
    };
});

vi.mock('../../auth/impersonationGuard.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../auth/impersonationGuard.js')>();
    return {
        ...actual,
        GetImpersonationSession: (...args: unknown[]) => getImpersonationSessionMock(...args),
    };
});

vi.mock('../../config.js', () => ({
    configInfo: {
        graphqlRootPath: '/',
        apiBasePath: '/',
        publicUrl: 'https://api.example.com',
        baseUrl: 'https://api.example.com',
        graphqlPort: 4000,
        cors: { allowedOrigins: ['https://app.example.com'] },
    },
    userEmailMap: {},
    apiKey: 'test-api-key',
    mj_core_schema: '__mj',
}));

import type { UserInfo } from '@memberjunction/core';
import { CreateOAuthCorsMiddleware } from '../../coreRoutes.js';
import {
    OAuthCallbackHandler,
    MCP_OAUTH_BINDING_COOKIE_NAME,
    MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX,
    type OAuthCallbackHandlerOptions,
} from '../OAuthCallbackHandler.js';

interface HandlerInternals {
    handleCallback(req: express.Request, res: express.Response): Promise<void>;
    initiateFlow(req: express.Request, res: express.Response): Promise<void>;
    handleExchange(req: express.Request, res: express.Response): Promise<void>;
    getStatus(req: express.Request, res: express.Response): Promise<void>;
    parseAllowedFrontendReturnUrl(url: string): URL | null;
    computeBrowserBindingToken(state: string, userId: string, connectionId: string): string;
}

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_ID = '33333333-3333-4333-8333-333333333333';
const CONN_ID = '44444444-4444-4444-8444-444444444444';
const SERVER_ID = '55555555-5555-4555-8555-555555555555';
const TEST_SECRET = 'test-hmac-secret-for-mcp-oauth-hardening-32bytes!';

const ALICE_USER = { ID: ALICE_ID, Email: 'alice@example.com', Name: 'Alice' } as UserInfo;
const BOB_USER = { ID: BOB_ID, Email: 'bob@example.com', Name: 'Bob' } as UserInfo;
const SYSTEM_USER = { ID: SYSTEM_ID, Email: 'system@example.com', Name: 'System' } as UserInfo;

interface MockResponseState {
    statusCode: number;
    jsonBody: unknown;
    redirectStatus?: number;
    redirectUrl?: string;
    headers: Map<string, string[]>;
}

function makeMockRes(): { res: express.Response; state: MockResponseState } {
    const state: MockResponseState = {
        statusCode: 200,
        jsonBody: undefined,
        headers: new Map<string, string[]>(),
    };
    const res = {
        status(code: number) {
            state.statusCode = code;
            return res;
        },
        json(payload: unknown) {
            state.jsonBody = payload;
            return res;
        },
        redirect(code: number, url: string) {
            state.redirectStatus = code;
            state.redirectUrl = url;
            return res;
        },
        setHeader(name: string, value: string | string[]) {
            const key = name.toLowerCase();
            state.headers.set(key, Array.isArray(value) ? value : [String(value)]);
            return res;
        },
        append(name: string, value: string | string[]) {
            const key = name.toLowerCase();
            const existing = state.headers.get(key) ?? [];
            const incoming = Array.isArray(value) ? value : [String(value)];
            state.headers.set(key, [...existing, ...incoming]);
            return res;
        },
    };
    return { res: res as unknown as express.Response, state };
}

function makeHandler(overrides: Partial<OAuthCallbackHandlerOptions> = {}): HandlerInternals {
    const handler = new OAuthCallbackHandler({
        publicUrl: 'https://api.example.com',
        allowedFrontendOrigins: ['https://app.example.com'],
        StateHmacSecret: TEST_SECRET,
        ...overrides,
    });
    return handler as unknown as HandlerInternals;
}

describe('OAuthCallbackHandler — F-11 Security Hardening', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        systemUserRef.current = SYSTEM_USER;
        cacheUsers.current = [ALICE_USER, BOB_USER];
        getImpersonationSessionMock.mockReturnValue(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Browser-binding cookie (Login CSRF / account mix-up defense)', () => {
        it('sets an HttpOnly; SameSite=Lax; Secure binding cookie on POST /initiate over HTTPS', async () => {
            const handler = makeHandler();
            runViewMock
                .mockResolvedValueOnce({ Success: true, Results: [{ MCPServerID: SERVER_ID }] })
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [{ OAuthIssuerURL: 'https://idp.example.com', OAuthRequirePKCE: true }],
                });
            initiateAuthorizationFlowMock.mockResolvedValueOnce({
                success: true,
                authorizationUrl: 'https://idp.example.com/authorize?state=state-abc',
                stateParameter: 'state-abc',
                expiresAt: new Date(Date.now() + 300_000),
            });

            const req = {
                body: { connectionId: CONN_ID, frontendReturnUrl: 'https://app.example.com/mcp' },
                secure: true,
                headers: {},
                mjUser: ALICE_USER,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.initiateFlow(req, res);

            expect(state.statusCode).toBe(200);
            expect(initiateAuthorizationFlowMock).toHaveBeenCalledWith(
                CONN_ID,
                SERVER_ID,
                expect.any(Object),
                'https://api.example.com',
                ALICE_USER,
                expect.objectContaining({ cookieBound: true }),
            );
            const setCookies = state.headers.get('set-cookie') ?? [];
            expect(setCookies).toHaveLength(1);
            expect(setCookies[0]).toContain(`${MCP_OAUTH_BINDING_COOKIE_NAME}=`);
            expect(setCookies[0]).toContain('HttpOnly');
            expect(setCookies[0]).toContain('SameSite=Lax');
            expect(setCookies[0]).toContain('Secure');
            expect(state.headers.get('cache-control')).toEqual(['no-store']);
            expect(state.headers.get('referrer-policy')).toEqual(['no-referrer']);
        });

        it('rejects GET /callback when the browser-binding cookie is missing on a cb1. flow (Login CSRF) without calling completeAuthorizationFlow', async () => {
            const handler = makeHandler();
            const boundState = `${MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX}state-csrf-test`;
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: 'https://app.example.com/mcp',
                }],
            });

            const req = {
                query: { code: 'secret-auth-code-123', state: boundState },
                originalUrl: `/api/v1/oauth/callback?code=secret-auth-code-123&state=${boundState}`,
                headers: {},
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleCallback(req, res);

            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(state.redirectStatus).toBe(302);
            expect(state.redirectUrl).toContain('oauth=error');
            expect(state.redirectUrl).toContain('error=invalid_state');
        });

        it('rejects GET /callback when the cookie was minted for a different user or state (account mix-up)', async () => {
            const handler = makeHandler();
            const wrongUserToken = handler.computeBrowserBindingToken('state-victim', BOB_ID, CONN_ID);
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: 'https://app.example.com/mcp',
                }],
            });

            const req = {
                query: { code: 'victim-code', state: 'state-victim' },
                originalUrl: '/api/v1/oauth/callback?code=victim-code&state=state-victim',
                headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=${encodeURIComponent(wrongUserToken)}` },
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleCallback(req, res);

            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(state.redirectUrl).toContain('error=invalid_state');
        });

        it('succeeds on GET /callback with a valid matching cookie, clears the cookie, and never logs raw code or state', async () => {
            const handler = makeHandler();
            const rawState = 'state-secret-99999';
            const rawCode = 'auth-code-top-secret-88888';
            const validToken = handler.computeBrowserBindingToken(rawState, ALICE_ID, CONN_ID);
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: 'https://app.example.com/mcp',
                }],
            });
            completeAuthorizationFlowMock.mockResolvedValueOnce({ success: true });

            const req = {
                query: { code: rawCode, state: rawState },
                originalUrl: `/api/v1/oauth/callback?code=${rawCode}&state=${rawState}`,
                headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleCallback(req, res);

            expect(completeAuthorizationFlowMock).toHaveBeenCalledWith(rawState, rawCode, ALICE_USER);
            expect(notifyOAuthCompletedMock).toHaveBeenCalledWith(CONN_ID, expect.objectContaining({ stateParameter: rawState }));
            expect(state.redirectStatus).toBe(302);
            expect(state.redirectUrl).toContain('https://app.example.com/mcp');
            expect(state.redirectUrl).toContain('oauth=success');
            // Binding cookie must be cleared immediately on callback
            const setCookies = state.headers.get('set-cookie') ?? [];
            expect(setCookies.some((c) => c.includes(`${MCP_OAUTH_BINDING_COOKIE_NAME}=`) && c.includes('Max-Age=0'))).toBe(true);
            // Log redaction check: raw code and raw state must NEVER appear in LogStatus or LogError
            const allLogs = [
                ...logStatusMock.mock.calls.flat().map(String),
                ...logErrorMock.mock.calls.flat().map(String),
            ].join('\n');
            expect(allLogs).not.toContain(rawCode);
            expect(allLogs).not.toContain(rawState);
        });

        it('rejects already-consumed (Completed) state on GET /callback before touching upstream token endpoint', async () => {
            const handler = makeHandler();
            const rawState = 'state-replayed';
            const validToken = handler.computeBrowserBindingToken(rawState, ALICE_ID, CONN_ID);
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Completed',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: new Date(),
                    FrontendReturnURL: 'https://app.example.com/mcp',
                }],
            });

            const req = {
                query: { code: 'replayed-code', state: rawState },
                originalUrl: '/api/v1/oauth/callback?code=replayed-code&state=state-replayed',
                headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleCallback(req, res);

            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(state.redirectUrl).toContain('error=invalid_state');
        });
    });

    describe('Authenticated completion (/complete and /exchange) & principal enforcement', () => {
        it('rejects cross-user completion on POST /complete with 403', async () => {
            const handler = makeHandler();
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: null,
                }],
            });

            const req = {
                body: { code: 'alice-code', state: 'alice-state' },
                headers: {},
                mjUser: BOB_USER,
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleExchange(req, res);

            expect(state.statusCode).toBe(403);
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
        });

        it('rejects POST /complete when browser-binding cookie is present but forged', async () => {
            const handler = makeHandler();
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: null,
                }],
            });

            const req = {
                body: { code: 'alice-code', state: 'alice-state' },
                headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=forged-cookie-value` },
                mjUser: ALICE_USER,
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleExchange(req, res);

            expect(state.statusCode).toBe(403);
            expect(state.jsonBody).toMatchObject({ success: false, errorCode: 'browser_binding_mismatch' });
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
        });

        it('P1-9: rejects POST /exchange when state starts with cb1. and browser-binding cookie is missing, and succeeds with matching cookie', async () => {
            const handler = makeHandler();
            const boundState = `${MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX}exchange-state-1`;
            const pendingRow = {
                MCPServerConnectionID: CONN_ID,
                UserID: ALICE_ID,
                Status: 'Pending',
                ErrorCode: null,
                ErrorDescription: null,
                ExpiresAt: new Date(Date.now() + 300_000),
                CompletedAt: null,
                FrontendReturnURL: null,
            };

            // 1. Missing cookie on cb1. state -> MUST fail closed with 403 browser_binding_mismatch
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            const missingCookieRes = makeMockRes();
            await handler.handleExchange(
                {
                    body: { code: 'alice-code', state: boundState },
                    headers: {},
                    mjUser: ALICE_USER,
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                missingCookieRes.res,
            );
            expect(missingCookieRes.state.statusCode).toBe(403);
            expect(missingCookieRes.state.jsonBody).toMatchObject({ success: false, errorCode: 'browser_binding_mismatch' });
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();

            // 2. Valid matching cookie on cb1. state -> succeeds and clears cookie
            const validToken = handler.computeBrowserBindingToken(boundState, ALICE_ID, CONN_ID);
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            completeAuthorizationFlowMock.mockResolvedValueOnce({ success: true });
            const validCookieRes = makeMockRes();
            await handler.handleExchange(
                {
                    body: { code: 'alice-code', state: boundState },
                    headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=${encodeURIComponent(validToken)}` },
                    mjUser: ALICE_USER,
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                validCookieRes.res,
            );
            expect(validCookieRes.state.statusCode).toBe(200);
            expect(completeAuthorizationFlowMock).toHaveBeenCalledWith(boundState, 'alice-code', ALICE_USER);
            const setCookies = validCookieRes.state.headers.get('set-cookie') ?? [];
            expect(setCookies.some((c) => c.includes(`${MCP_OAUTH_BINDING_COOKIE_NAME}=`) && c.includes('Max-Age=0'))).toBe(true);
        });

        it('registers POST /complete on the authenticated router', () => {
            const handler = new OAuthCallbackHandler({
                publicUrl: 'https://api.example.com',
                allowedFrontendOrigins: ['https://app.example.com'],
                StateHmacSecret: TEST_SECRET,
            });
            const router = handler.GetAuthenticatedRouter() as unknown as {
                stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
            };
            const completeRoute = router.stack.find((layer) => layer.route?.path === '/complete');
            expect(completeRoute?.route?.methods?.['post']).toBe(true);
        });
    });

    describe('Scope-limited & impersonation session refusal', () => {
        it('rejects anonymous magic-link guest sessions on /initiate, /exchange, and /status', async () => {
            const handler = makeHandler();
            const anonUser = {
                ID: ALICE_ID,
                Email: 'guest@magic-link.local',
                IsMagicLinkAnonymous: true,
            } as UserInfo;

            const initiateRes = makeMockRes();
            await handler.initiateFlow(
                { body: { connectionId: CONN_ID }, headers: {}, mjUser: anonUser } as unknown as express.Request,
                initiateRes.res,
            );
            expect(initiateRes.state.statusCode).toBe(403);

            const exchangeRes = makeMockRes();
            await handler.handleExchange(
                { body: { code: 'c', state: 's' }, headers: {}, mjUser: anonUser } as unknown as express.Request,
                exchangeRes.res,
            );
            expect(exchangeRes.state.statusCode).toBe(403);

            const statusRes = makeMockRes();
            await handler.getStatus(
                { params: { stateParameter: 's' }, headers: {}, mjUser: anonUser } as unknown as express.Request,
                statusRes.res,
            );
            expect(statusRes.state.statusCode).toBe(403);
        });

        it('rejects impersonation sessions on /initiate and /exchange', async () => {
            const handler = makeHandler();
            getImpersonationSessionMock.mockReturnValue({
                isImpersonating: true,
                actorUserId: BOB_ID,
                targetUserId: ALICE_ID,
                mode: 'ViewAs',
                readOnly: true,
                apiKeyId: 'k-1',
            });

            const initiateRes = makeMockRes();
            await handler.initiateFlow(
                { body: { connectionId: CONN_ID }, headers: {}, mjUser: ALICE_USER } as unknown as express.Request,
                initiateRes.res,
            );
            expect(initiateRes.state.statusCode).toBe(403);

            const exchangeRes = makeMockRes();
            await handler.handleExchange(
                { body: { code: 'c', state: 's' }, headers: {}, mjUser: ALICE_USER } as unknown as express.Request,
                exchangeRes.res,
            );
            expect(exchangeRes.state.statusCode).toBe(403);
        });
    });

    describe('Strict redirect allowlist (no javascript:, no "*" wildcard open redirect)', () => {
        it('refuses external origins even when allowedFrontendOrigins contains "*"', () => {
            const handler = makeHandler({ allowedFrontendOrigins: ['*'] });
            expect(handler.parseAllowedFrontendReturnUrl('https://evil.test/steal')).toBeNull();
            expect(handler.parseAllowedFrontendReturnUrl('javascript:alert(1)')).toBeNull();
            expect(handler.parseAllowedFrontendReturnUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
            expect(handler.parseAllowedFrontendReturnUrl('https://user:pass@api.example.com/oauth/success')).toBeNull();
            // Built-in publicUrl/successRedirectUrl origin remains allowed
            expect(handler.parseAllowedFrontendReturnUrl('https://api.example.com/oauth/success')?.origin).toBe('https://api.example.com');
        });

        it('allows explicitly allowlisted origins and rejects non-allowlisted ones on POST /initiate', async () => {
            const handler = makeHandler({ allowedFrontendOrigins: ['https://app.example.com'] });
            expect(handler.parseAllowedFrontendReturnUrl('https://app.example.com/callback')?.origin).toBe('https://app.example.com');
            expect(handler.parseAllowedFrontendReturnUrl('https://evil.example.com/callback')).toBeNull();

            const { res, state } = makeMockRes();
            await handler.initiateFlow(
                {
                    body: { connectionId: CONN_ID, frontendReturnUrl: 'javascript:alert(1)' },
                    headers: {},
                    mjUser: ALICE_USER,
                } as unknown as express.Request,
                res,
            );
            expect(state.statusCode).toBe(400);
            expect(initiateAuthorizationFlowMock).not.toHaveBeenCalled();
        });

        it('P1-5: allows loopback origins only when AllowAnyLoopbackOrigin is enabled, while still refusing evil origins', () => {
            const devHandler = makeHandler({
                allowedFrontendOrigins: ['https://app.example.com'],
                AllowAnyLoopbackOrigin: true,
            });
            expect(devHandler.parseAllowedFrontendReturnUrl('http://localhost:4201/oauth/callback')?.origin).toBe('http://localhost:4201');
            expect(devHandler.parseAllowedFrontendReturnUrl('http://127.0.0.1:4201/cb')?.origin).toBe('http://127.0.0.1:4201');
            expect(devHandler.parseAllowedFrontendReturnUrl('https://evil.test/steal')).toBeNull();
            expect(devHandler.parseAllowedFrontendReturnUrl('javascript:alert(1)')).toBeNull();

            const prodHandler = makeHandler({
                allowedFrontendOrigins: ['https://app.example.com'],
                AllowAnyLoopbackOrigin: false,
            });
            expect(prodHandler.parseAllowedFrontendReturnUrl('http://localhost:4201/oauth/callback')).toBeNull();
        });
    });

    describe('P1-5: Cookie-bound vs server-initiated (cookie-less) callback flows', () => {
        it('cookie-bound state (cb1.) fails closed without matching cookie even if req.userPayload matches Alice', async () => {
            const handler = makeHandler();
            const boundState = `${MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX}state-bound-1`;
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    ErrorCode: null,
                    ErrorDescription: null,
                    ExpiresAt: new Date(Date.now() + 300_000),
                    CompletedAt: null,
                    FrontendReturnURL: 'https://app.example.com/mcp',
                }],
            });

            const req = {
                query: { code: 'alice-code', state: boundState },
                originalUrl: `/api/v1/oauth/callback?code=alice-code&state=${boundState}`,
                headers: {},
                userPayload: { email: ALICE_USER.Email, userRecord: ALICE_USER },
                secure: true,
                get: () => undefined,
            } as unknown as express.Request;
            const { res, state } = makeMockRes();

            await handler.handleCallback(req, res);

            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(state.redirectUrl).toContain('error=invalid_state');
        });

        it('P1-5 / P1-9: server-initiated (non-cb1.) callback succeeds without Authorization header or cookie (IdP redirect), while blocking mismatched cookie or wrong/restricted attachedUser', async () => {
            const handler = makeHandler();
            const serverState = 'server-initiated-state-1';
            const pendingRow = {
                MCPServerConnectionID: CONN_ID,
                UserID: ALICE_ID,
                Status: 'Pending',
                ErrorCode: null,
                ErrorDescription: null,
                ExpiresAt: new Date(Date.now() + 300_000),
                CompletedAt: null,
                FrontendReturnURL: 'https://app.example.com/mcp',
            };

            // 1. Cross-user req.userPayload (Bob) -> forbidden
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            const bobRes = makeMockRes();
            await handler.handleCallback(
                {
                    query: { code: 'c1', state: serverState },
                    originalUrl: `/api/v1/oauth/callback?code=c1&state=${serverState}`,
                    headers: {},
                    userPayload: { email: BOB_USER.Email, userRecord: BOB_USER },
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                bobRes.res,
            );
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(bobRes.state.redirectUrl).toContain('error=forbidden');

            // 2. Scope-limited req.userPayload -> forbidden
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            const anonRes = makeMockRes();
            await handler.handleCallback(
                {
                    query: { code: 'c1', state: serverState },
                    originalUrl: `/api/v1/oauth/callback?code=c1&state=${serverState}`,
                    headers: {},
                    userPayload: { email: ALICE_USER.Email, userRecord: { ...ALICE_USER, IsMagicLinkAnonymous: true } },
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                anonRes.res,
            );
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(anonRes.state.redirectUrl).toContain('error=forbidden');

            // 3. Mismatched browser-binding cookie on non-cb1. state -> invalid_state
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            const wrongCookieRes = makeMockRes();
            await handler.handleCallback(
                {
                    query: { code: 'c1', state: serverState },
                    originalUrl: `/api/v1/oauth/callback?code=c1&state=${serverState}`,
                    headers: { cookie: `${MCP_OAUTH_BINDING_COOKIE_NAME}=forged-cookie` },
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                wrongCookieRes.res,
            );
            expect(completeAuthorizationFlowMock).not.toHaveBeenCalled();
            expect(wrongCookieRes.state.redirectUrl).toContain('error=invalid_state');

            // 4. Matching authenticated owner (Alice) -> succeeds
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            completeAuthorizationFlowMock.mockResolvedValueOnce({ success: true });
            const aliceRes = makeMockRes();
            await handler.handleCallback(
                {
                    query: { code: 'c-alice', state: serverState },
                    originalUrl: `/api/v1/oauth/callback?code=c-alice&state=${serverState}`,
                    headers: {},
                    userPayload: { email: ALICE_USER.Email, userRecord: ALICE_USER },
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                aliceRes.res,
            );
            expect(completeAuthorizationFlowMock).toHaveBeenCalledWith(serverState, 'c-alice', ALICE_USER);
            expect(aliceRes.state.redirectUrl).toContain('oauth=success');

            // 5. Real external IdP redirect (pre-auth callbackRouter: NO Authorization header / NO attachedUser, NO cookie) -> succeeds via single-use Pending state + PKCE
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [pendingRow] });
            completeAuthorizationFlowMock.mockResolvedValueOnce({ success: true });
            const idpRedirectRes = makeMockRes();
            await handler.handleCallback(
                {
                    query: { code: 'c-idp-redirect', state: serverState },
                    originalUrl: `/api/v1/oauth/callback?code=c-idp-redirect&state=${serverState}`,
                    headers: {},
                    secure: true,
                    get: () => undefined,
                } as unknown as express.Request,
                idpRedirectRes.res,
            );
            expect(completeAuthorizationFlowMock).toHaveBeenCalledWith(serverState, 'c-idp-redirect', ALICE_USER);
            expect(idpRedirectRes.state.redirectUrl).toContain('oauth=success');
        });
    });

    describe('P1-9: CreateOAuthCorsMiddleware credentialed CORS for /oauth/initiate, /oauth/exchange, and /oauth/complete', () => {
        it('returns allowlisted credentialed CORS on /initiate, /exchange, and /complete and blocks disallowed origins', async () => {
            const app = expressRuntime();
            const oAuthCors = CreateOAuthCorsMiddleware(['https://app.example.com']);
            app.use('/oauth', oAuthCors, (_req, res) => {
                res.status(200).json({ ok: true });
            });

            const server = app.listen(0, '127.0.0.1');
            try {
                await new Promise<void>((resolve) => server.once('listening', () => resolve()));
                const { port } = server.address() as AddressInfo;

                for (const route of ['/oauth/initiate', '/oauth/exchange', '/oauth/complete']) {
                    const preflight = await fetch(`http://127.0.0.1:${port}${route}`, {
                        method: 'OPTIONS',
                        headers: {
                            Origin: 'https://app.example.com',
                            'Access-Control-Request-Method': 'POST',
                            'Access-Control-Request-Headers': 'Content-Type,Authorization',
                        },
                    });
                    expect(preflight.status, route).toBe(204);
                    expect(preflight.headers.get('access-control-allow-origin'), route).toBe('https://app.example.com');
                    expect(preflight.headers.get('access-control-allow-credentials'), route).toBe('true');

                    const evilPreflight = await fetch(`http://127.0.0.1:${port}${route}`, {
                        method: 'OPTIONS',
                        headers: {
                            Origin: 'https://evil.attacker.com',
                            'Access-Control-Request-Method': 'POST',
                        },
                    });
                    expect(evilPreflight.status, route).toBe(403);
                    expect(evilPreflight.headers.get('access-control-allow-origin'), route).toBeNull();
                    expect(evilPreflight.headers.get('access-control-allow-credentials'), route).toBeNull();
                }
            } finally {
                server.close();
            }
        });
    });
});
