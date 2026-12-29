import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as mjCore from '@memberjunction/core';
import {
    BuildVerificationEmail,
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    BuildVerifyFailureHtml,
    BuildVerifySuccessHtml,
    CreateVerifyLinkRouter,
    EscapeHtml,
    type VerifyLinkRedeemResult,
} from '../../realtimeSessions/core.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

interface TestServer {
    BaseUrl: string;
    Close: () => Promise<void>;
}

async function startRouterServer(
    mountPath: string,
    router: express.Router,
    afterMiddleware?: Array<express.RequestHandler | express.ErrorRequestHandler>,
): Promise<TestServer> {
    const app = express();
    app.use(mountPath, router);
    for (const mw of afterMiddleware ?? []) {
        app.use(mw);
    }
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral port');
    }
    return {
        BaseUrl: `http://127.0.0.1:${addr.port}`,
        Close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
}

function assertSecurityHeaders(headers: Headers): void {
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('content-security-policy')).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
}

describe('CreateVerifyLinkRouter', () => {
    const servers: TestServer[] = [];

    afterEach(async () => {
        while (servers.length > 0) {
            const s = servers.pop();
            if (s) {
                await s.Close();
            }
        }
    });

    it('GET /:token renders the confirmation form without invoking RedeemLink and sets security headers', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const srv = await startRouterServer(
            '/custom/verify',
            CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/custom/verify' }),
        );
        servers.push(srv);

        const res = await fetch(`${srv.BaseUrl}/custom/verify/tok_abc_123`);
        const body = await res.text();

        expect(res.status).toBe(200);
        assertSecurityHeaders(res.headers);
        expect(redeem).not.toHaveBeenCalled();
        expect(body).toBe(BuildVerifyConfirmHtml('tok_abc_123', '/custom/verify'));
    });

    it('POST / returns 200 on success, 410 on invalid/expired/used, 500 on persist_failed or thrown error', async () => {
        const outcomes: Array<VerifyLinkRedeemResult | Error> = [
            { Success: true },
            { Success: false, ErrorCode: 'invalid_link' },
            { Success: false, ErrorCode: 'persist_failed' },
            new Error('boom'),
        ];
        const seenTokens: string[] = [];
        const redeem = vi.fn(async (token: string): Promise<VerifyLinkRedeemResult> => {
            seenTokens.push(token);
            const next = outcomes.shift();
            if (next instanceof Error) {
                throw next;
            }
            return next ?? { Success: false, ErrorCode: 'invalid_link' };
        });

        const srv = await startRouterServer(
            '/realtime/verify',
            CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/realtime/verify' }),
        );
        servers.push(srv);

        const post = (token: string) =>
            fetch(`${srv.BaseUrl}/realtime/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token }).toString(),
            });

        const r1 = await post('good-token');
        expect(r1.status).toBe(200);
        assertSecurityHeaders(r1.headers);
        expect(await r1.text()).toBe(BuildVerifySuccessHtml());

        const r2 = await post('expired-token');
        expect(r2.status).toBe(410);
        assertSecurityHeaders(r2.headers);
        expect(await r2.text()).toBe(BuildVerifyFailureHtml());

        const r3 = await post('persist-err-token');
        expect(r3.status).toBe(500);
        assertSecurityHeaders(r3.headers);
        expect(await r3.text()).toBe(BuildVerifyErrorHtml());

        const r4 = await post('throw-token');
        expect(r4.status).toBe(500);
        assertSecurityHeaders(r4.headers);
        expect(await r4.text()).toBe(BuildVerifyErrorHtml());

        expect(seenTokens).toEqual(['good-token', 'expired-token', 'persist-err-token', 'throw-token']);
    });

    it('supports custom Pages overrides (using EscapeHtml) and enforces per-IP rate limiting with 429 failure page', async () => {
        const outcomes: VerifyLinkRedeemResult[] = [
            { Success: true },
            { Success: false, ErrorCode: 'persist_failed' },
        ];
        const redeem = vi.fn(async (): Promise<VerifyLinkRedeemResult> => outcomes.shift() ?? { Success: true });
        const srv = await startRouterServer(
            '/cc/verify',
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/cc/verify',
                RateLimitWindowMs: 60_000,
                RateLimitMaxRequests: 3,
                Pages: {
                    BuildConfirmHtml: (tok, act) => `<confirm tok="${EscapeHtml(tok)}" act="${EscapeHtml(act)}"/>`,
                    BuildSuccessHtml: () => '<custom-success/>',
                    BuildFailureHtml: () => '<custom-failure/>',
                    BuildErrorHtml: () => '<custom-error/>',
                },
            }),
        );
        servers.push(srv);

        const r1 = await fetch(`${srv.BaseUrl}/cc/verify/${encodeURIComponent('<b>t1</b>')}`);
        expect(r1.status).toBe(200);
        assertSecurityHeaders(r1.headers);
        expect(await r1.text()).toBe('<confirm tok="&lt;b&gt;t1&lt;/b&gt;" act="/cc/verify"/>');

        const r2 = await fetch(`${srv.BaseUrl}/cc/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: 't1' }).toString(),
        });
        expect(r2.status).toBe(200);
        assertSecurityHeaders(r2.headers);
        expect(await r2.text()).toBe('<custom-success/>');

        const r3 = await fetch(`${srv.BaseUrl}/cc/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: 't2' }).toString(),
        });
        expect(r3.status).toBe(500);
        assertSecurityHeaders(r3.headers);
        expect(await r3.text()).toBe('<custom-error/>');

        const r4 = await fetch(`${srv.BaseUrl}/cc/verify/t3`);
        expect(r4.status).toBe(429);
        assertSecurityHeaders(r4.headers);
        expect(await r4.text()).toBe('<custom-failure/>');
    });

    it('catches throwing custom BuildConfirmHtml inside GET without reaching downstream error handlers', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const downstreamErrorHandler = vi.fn((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
            res.status(500).json({ error: 'downstream-handler-reached' });
        });
        const srv = await startRouterServer(
            '/custom/verify',
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/custom/verify',
                Pages: {
                    BuildConfirmHtml: () => {
                        throw new Error('template render fault');
                    },
                    BuildErrorHtml: () => '<custom-error-page/>',
                },
            }),
            [downstreamErrorHandler],
        );
        servers.push(srv);

        const res = await fetch(`${srv.BaseUrl}/custom/verify/tok_should_stay_contained`);
        const body = await res.text();

        expect(res.status).toBe(500);
        assertSecurityHeaders(res.headers);
        expect(body).toBe('<custom-error-page/>');
        expect(downstreamErrorHandler).not.toHaveBeenCalled();
        expect(redeem).not.toHaveBeenCalled();
    });

    it('falls back to BuildVerifyErrorHtml when custom BuildErrorHtml also throws', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const srv = await startRouterServer(
            '/custom/verify',
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/custom/verify',
                Pages: {
                    BuildConfirmHtml: () => {
                        throw new Error('confirm threw');
                    },
                    BuildErrorHtml: () => {
                        throw new Error('error builder threw');
                    },
                },
            }),
        );
        servers.push(srv);

        const res = await fetch(`${srv.BaseUrl}/custom/verify/tok_fallback`);
        expect(res.status).toBe(500);
        assertSecurityHeaders(res.headers);
        expect(await res.text()).toBe(BuildVerifyErrorHtml());
    });

    it('falls back to BuildVerifySuccessHtml when custom BuildSuccessHtml throws after redemption succeeds', async () => {
        const redeem = vi.fn(async (): Promise<VerifyLinkRedeemResult> => ({ Success: true }));
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const srv = await startRouterServer(
                '/custom/verify',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    Pages: {
                        BuildSuccessHtml: () => {
                            throw new Error('success template boom');
                        },
                    },
                }),
            );
            servers.push(srv);

            const res = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token: 'secret_success_tok_987' }).toString(),
            });
            expect(res.status).toBe(200);
            assertSecurityHeaders(res.headers);
            expect(await res.text()).toBe(BuildVerifySuccessHtml());
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            expect(logErrorSpy.mock.calls.flat().join(' ')).not.toContain('secret_success_tok_987');
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('falls back to BuildVerifyFailureHtml when custom BuildFailureHtml throws', async () => {
        const redeem = vi.fn(async (): Promise<VerifyLinkRedeemResult> => ({ Success: false, ErrorCode: 'invalid_link' }));
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const srv = await startRouterServer(
                '/custom/verify',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    Pages: {
                        BuildFailureHtml: () => {
                            throw new Error('failure template boom');
                        },
                    },
                }),
            );
            servers.push(srv);

            const res = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token: 'secret_fail_tok_654' }).toString(),
            });
            expect(res.status).toBe(410);
            assertSecurityHeaders(res.headers);
            expect(await res.text()).toBe(BuildVerifyFailureHtml());
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            expect(logErrorSpy.mock.calls.flat().join(' ')).not.toContain('secret_fail_tok_654');
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('never logs the token or path segment when page builders throw or percent-decoding fails', async () => {
        const secretToken = 'SECRET_PATH_TOKEN_NEVER_LOG_12345';
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        const logStatusSpy = vi.spyOn(mjCore, 'LogStatus').mockImplementation(() => undefined);
        try {
            const srv = await startRouterServer(
                '/custom/verify',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    Pages: {
                        BuildConfirmHtml: () => {
                            throw new Error('confirm template fault');
                        },
                        BuildErrorHtml: () => {
                            throw new Error('error template fault');
                        },
                    },
                }),
            );
            servers.push(srv);

            const rConfirm = await fetch(`${srv.BaseUrl}/custom/verify/${secretToken}`);
            expect(rConfirm.status).toBe(500);
            assertSecurityHeaders(rConfirm.headers);

            const rMalformed = await fetch(`${srv.BaseUrl}/custom/verify/%E0%A4%A`);
            expect(rMalformed.status).toBe(400);
            assertSecurityHeaders(rMalformed.headers);

            const logged = [...logErrorSpy.mock.calls, ...logStatusSpy.mock.calls].flat().map(String).join('\n');
            expect(logged).not.toContain(secretToken);
            expect(logged).not.toContain('%E0%A4%A');
        } finally {
            logErrorSpy.mockRestore();
            logStatusSpy.mockRestore();
        }
    });

    it('rejects non-integer, non-positive, non-number, or overflowing rate-limit bounds at factory creation', () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const badCommon: unknown[] = [
            0,
            -1,
            0.5,
            2.5,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            null,
            '3',
            true,
        ];
        for (const bad of badCommon) {
            expect(() =>
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    RateLimitMaxRequests: bad as number,
                }),
            ).toThrow(RangeError);
            expect(() =>
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    RateLimitWindowMs: bad as number,
                }),
            ).toThrow(RangeError);
        }
        // Node.js clamps setTimeout delays above signed 32-bit int max (2**31 - 1) to 1 ms.
        expect(() =>
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/custom/verify',
                RateLimitWindowMs: 2_147_483_648,
            }),
        ).toThrow(RangeError);
        expect(() =>
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/custom/verify',
                RateLimitWindowMs: 2_147_483_647,
                RateLimitMaxRequests: 1,
            }),
        ).not.toThrow();
    });

    it('answers 415 for unsupported charset or content-encoding without logging request header text', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        const logStatusSpy = vi.spyOn(mjCore, 'LogStatus').mockImplementation(() => undefined);
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const srv = await startRouterServer(
                '/custom/verify',
                CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/custom/verify' }),
            );
            servers.push(srv);

            const badCharset = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=klingon' },
                body: 'token=abc',
            });
            expect(badCharset.status).toBe(415);
            assertSecurityHeaders(badCharset.headers);
            expect(await badCharset.text()).toBe(BuildVerifyFailureHtml());

            const badEncoding = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Encoding': 'br2',
                },
                body: 'token=abc',
            });
            expect(badEncoding.status).toBe(415);
            assertSecurityHeaders(badEncoding.headers);
            expect(await badEncoding.text()).toBe(BuildVerifyFailureHtml());

            const allLogs = [
                ...logErrorSpy.mock.calls,
                ...logStatusSpy.mock.calls,
                ...consoleErrorSpy.mock.calls,
                ...consoleWarnSpy.mock.calls,
            ]
                .flat()
                .map(String)
                .join('\n');
            expect(logErrorSpy).not.toHaveBeenCalled();
            expect(allLogs.toUpperCase()).not.toContain('KLINGON');
            expect(allLogs).not.toContain('br2');
            expect(redeem).not.toHaveBeenCalled();
        } finally {
            logErrorSpy.mockRestore();
            logStatusSpy.mockRestore();
            consoleErrorSpy.mockRestore();
            consoleWarnSpy.mockRestore();
        }
    });

    it('answers 500 with error page and headers when non-4xx or non-integer middleware errors reach the router error handler', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const router = CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/custom/verify' });
            const faultRouter = express.Router();
            faultRouter.use((req, _res, next) => {
                if (req.path === '/trigger-500') {
                    next(new Error('internal parser fault'));
                    return;
                }
                if (req.path === '/trigger-fractional-4xx') {
                    const err = new Error('fractional status fault') as Error & { status?: number };
                    err.status = 400.5;
                    next(err);
                    return;
                }
                next();
            });
            // Prepend the synthetic middleware fault layer so the router's own 4-arg error handler handles it.
            const routerStack = (router as unknown as { stack: unknown[] }).stack;
            const faultLayer = (faultRouter as unknown as { stack: unknown[] }).stack[0];
            routerStack.unshift(faultLayer);

            const srv = await startRouterServer('/custom/verify', router);
            servers.push(srv);

            const res = await fetch(`${srv.BaseUrl}/custom/verify/trigger-500`);
            expect(res.status).toBe(500);
            assertSecurityHeaders(res.headers);
            expect(await res.text()).toBe(BuildVerifyErrorHtml());

            const resFrac = await fetch(`${srv.BaseUrl}/custom/verify/trigger-fractional-4xx`);
            expect(resFrac.status).toBe(500);
            assertSecurityHeaders(resFrac.headers);
            expect(await resFrac.text()).toBe(BuildVerifyErrorHtml());

            expect(logErrorSpy).toHaveBeenCalledTimes(2);
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('answers 500 with error page, headers, and a log line when middleware passes an explicit 5xx status error', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const router = CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/custom/verify' });
            const faultRouter = express.Router();
            faultRouter.use((req, _res, next) => {
                if (req.path === '/trigger-500-status') {
                    const err = new Error('explicit internal error') as Error & { status?: number };
                    err.status = 500;
                    next(err);
                    return;
                }
                if (req.path === '/trigger-503') {
                    const err = new Error('upstream unavailable') as Error & { status?: number };
                    err.status = 503;
                    next(err);
                    return;
                }
                if (req.path === '/trigger-502') {
                    const err = new Error('bad gateway') as Error & { statusCode?: number };
                    err.statusCode = 502;
                    next(err);
                    return;
                }
                next();
            });
            const routerStack = (router as unknown as { stack: unknown[] }).stack;
            const faultLayer = (faultRouter as unknown as { stack: unknown[] }).stack[0];
            routerStack.unshift(faultLayer);

            const srv = await startRouterServer('/custom/verify', router);
            servers.push(srv);

            for (const p of ['/trigger-500-status', '/trigger-503', '/trigger-502']) {
                const res = await fetch(`${srv.BaseUrl}/custom/verify${p}`);
                expect(res.status).toBe(500);
                assertSecurityHeaders(res.headers);
                expect(await res.text()).toBe(BuildVerifyErrorHtml());
            }
            expect(logErrorSpy).toHaveBeenCalledTimes(3);
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('falls back to BuildVerifyFailureHtml with headers on 4xx middleware errors when custom BuildFailureHtml throws', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const srv = await startRouterServer(
                '/custom/verify',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/custom/verify',
                    Pages: {
                        BuildFailureHtml: () => {
                            throw new Error('custom failure builder boom');
                        },
                    },
                }),
            );
            servers.push(srv);

            const badCharset = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=klingon' },
                body: 'token=abc',
            });
            expect(badCharset.status).toBe(415);
            assertSecurityHeaders(badCharset.headers);
            expect(await badCharset.text()).toBe(BuildVerifyFailureHtml());

            const badPercent = await fetch(`${srv.BaseUrl}/custom/verify/%E0%A4%A`);
            expect(badPercent.status).toBe(400);
            assertSecurityHeaders(badPercent.headers);
            expect(await badPercent.text()).toBe(BuildVerifyFailureHtml());

            const oversized = await fetch(`${srv.BaseUrl}/custom/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: `token=${'x'.repeat(5_000)}`,
            });
            expect(oversized.status).toBe(413);
            assertSecurityHeaders(oversized.headers);
            expect(await oversized.text()).toBe(BuildVerifyFailureHtml());

            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            const logged = logErrorSpy.mock.calls.flat().map(String).join('\n');
            expect(logged.toUpperCase()).not.toContain('KLINGON');
            expect(logged).not.toContain('%E0%A4%A');
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('logs custom page-builder failures once per router instance across repeated requests', async () => {
        const redeem = vi.fn(async (token: string): Promise<VerifyLinkRedeemResult> => {
            if (token === 'ok') return { Success: true };
            if (token === 'fault') return { Success: false, ErrorCode: 'persist_failed' };
            return { Success: false, ErrorCode: 'invalid_link' };
        });
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            // 100 requests hitting a throwing BuildFailureHtml (including 410 refusals and 429 throttled hits) -> 1 log line
            const srvFailure = await startRouterServer(
                '/once-fail',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/once-fail',
                    RateLimitWindowMs: 60_000,
                    RateLimitMaxRequests: 10,
                    Pages: {
                        BuildFailureHtml: () => {
                            throw new Error('failure builder fault');
                        },
                    },
                }),
            );
            servers.push(srvFailure);

            for (let i = 0; i < 100; i++) {
                const res = await fetch(`${srvFailure.BaseUrl}/once-fail`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: 'token=bad',
                });
                expect(res.status).toBe(i < 10 ? 410 : 429);
                assertSecurityHeaders(res.headers);
                expect(await res.text()).toBe(BuildVerifyFailureHtml());
            }
            expect(logErrorSpy).toHaveBeenCalledTimes(1);

            // Separate router instance throwing from all four builders logs once per distinct builder kind within a window
            logErrorSpy.mockClear();
            const srvAllFour = await startRouterServer(
                '/once-all',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/once-all',
                    RateLimitWindowMs: 60_000,
                    RateLimitMaxRequests: 50,
                    Pages: {
                        BuildConfirmHtml: () => {
                            throw new Error('confirm builder fault');
                        },
                        BuildSuccessHtml: () => {
                            throw new Error('success builder fault');
                        },
                        BuildFailureHtml: () => {
                            throw new Error('failure builder fault');
                        },
                        BuildErrorHtml: () => {
                            throw new Error('error builder fault');
                        },
                    },
                }),
            );
            servers.push(srvAllFour);

            for (let i = 0; i < 4; i++) {
                const rFail = await fetch(`${srvAllFour.BaseUrl}/once-all`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: 'token=bad',
                });
                expect(rFail.status).toBe(410);
                expect(await rFail.text()).toBe(BuildVerifyFailureHtml());

                const rErr = await fetch(`${srvAllFour.BaseUrl}/once-all`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: 'token=fault',
                });
                expect(rErr.status).toBe(500);
                expect(await rErr.text()).toBe(BuildVerifyErrorHtml());

                const rOk = await fetch(`${srvAllFour.BaseUrl}/once-all`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: 'token=ok',
                });
                expect(rOk.status).toBe(200);
                expect(await rOk.text()).toBe(BuildVerifySuccessHtml());

                const rGet = await fetch(`${srvAllFour.BaseUrl}/once-all/tok_${i}`);
                expect(rGet.status).toBe(500);
                expect(await rGet.text()).toBe(BuildVerifyErrorHtml());
            }
            // Exactly 4 log lines: one each for failure, error, success, and confirm builders across 16 failing renders.
            expect(logErrorSpy).toHaveBeenCalledTimes(4);
            const allFourLogs = logErrorSpy.mock.calls.map((c) => String(c[0]));
            expect(allFourLogs.filter((m) => m.includes('failure builder fault'))).toHaveLength(1);
            expect(allFourLogs.filter((m) => m.includes('error builder fault'))).toHaveLength(1);
            expect(allFourLogs.filter((m) => m.includes('success builder fault'))).toHaveLength(1);
            expect(allFourLogs.filter((m) => m.includes('confirm builder fault'))).toHaveLength(1);
        } finally {
            logErrorSpy.mockRestore();
        }
    });

    it('re-logs custom page-builder failures in the next rate-limit window with the suppressed count so ongoing outages remain visible', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        let nowMs = 1_700_000_000_000;
        const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
        let confirmCalls = 0;
        try {
            const windowMs = 60_000;
            const srv = await startRouterServer(
                '/windowed-confirm',
                CreateVerifyLinkRouter({
                    RedeemLink: redeem,
                    ActionPath: '/windowed-confirm',
                    RateLimitWindowMs: windowMs,
                    RateLimitMaxRequests: 100,
                    Pages: {
                        BuildConfirmHtml: () => {
                            confirmCalls += 1;
                            if (confirmCalls === 1) {
                                throw new Error('unrelated first token error');
                            }
                            if (confirmCalls <= 7) {
                                throw new Error('ongoing confirm template outage');
                            }
                            throw new Error('still unavailable in third window');
                        },
                    },
                }),
            );
            servers.push(srv);

            // First window: 1 unrelated failure + 5 outage failures at the same mocked clock -> only 1 log line emitted
            for (let i = 0; i < 6; i++) {
                const res = await fetch(`${srv.BaseUrl}/windowed-confirm/tok_${i}`);
                expect(res.status).toBe(500);
                assertSecurityHeaders(res.headers);
                expect(await res.text()).toBe(BuildVerifyErrorHtml());
            }
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            expect(String(logErrorSpy.mock.calls[0][0])).toContain('unrelated first token error');

            // Step past the rate-limit window; the ongoing outage now logs with the 5 suppressed failures
            nowMs += windowMs;
            const nextWinRes = await fetch(`${srv.BaseUrl}/windowed-confirm/tok_outage`);
            expect(nextWinRes.status).toBe(500);
            assertSecurityHeaders(nextWinRes.headers);
            expect(await nextWinRes.text()).toBe(BuildVerifyErrorHtml());
            expect(logErrorSpy).toHaveBeenCalledTimes(2);
            const secondLog = String(logErrorSpy.mock.calls[1][0]);
            expect(secondLog).toContain('ongoing confirm template outage');
            expect(secondLog).toContain('5 additional failures suppressed since last log');

            // Third window with zero suppressed failures between logs omits the suppressed suffix
            nowMs += windowMs;
            const thirdWinRes = await fetch(`${srv.BaseUrl}/windowed-confirm/tok_third`);
            expect(thirdWinRes.status).toBe(500);
            expect(logErrorSpy).toHaveBeenCalledTimes(3);
            const thirdLog = String(logErrorSpy.mock.calls[2][0]);
            expect(thirdLog).toContain('still unavailable in third window');
            expect(thirdLog).not.toContain('suppressed');
        } finally {
            dateNowSpy.mockRestore();
            logErrorSpy.mockRestore();
        }
    });

    it('throttles unmatched methods under the mount using the same per-IP limiter', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const srv = await startRouterServer(
            '/custom/verify',
            CreateVerifyLinkRouter({
                RedeemLink: redeem,
                ActionPath: '/custom/verify',
                RateLimitWindowMs: 60_000,
                RateLimitMaxRequests: 2,
            }),
        );
        servers.push(srv);

        const r1 = await fetch(`${srv.BaseUrl}/custom/verify/tok_a`, { method: 'PUT' });
        const r2 = await fetch(`${srv.BaseUrl}/custom/verify/tok_b`, { method: 'PUT' });
        const r3 = await fetch(`${srv.BaseUrl}/custom/verify/tok_c`, { method: 'PUT' });
        expect(r1.status).toBe(404);
        expect(r2.status).toBe(404);
        expect(r3.status).toBe(429);
        assertSecurityHeaders(r3.headers);
        expect(await r3.text()).toBe(BuildVerifyFailureHtml());
    });

    it('applies default rate limit of 30 requests per window when rate-limit options are omitted', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const srv = await startRouterServer(
            '/default-limit',
            CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/default-limit' }),
        );
        servers.push(srv);

        for (let i = 0; i < 30; i++) {
            const res = await fetch(`${srv.BaseUrl}/default-limit/tok_${i}`);
            expect(res.status).toBe(200);
        }
        const throttled = await fetch(`${srv.BaseUrl}/default-limit/tok_30`);
        expect(throttled.status).toBe(429);
        assertSecurityHeaders(throttled.headers);
        expect(await throttled.text()).toBe(BuildVerifyFailureHtml());
    });

    it('sends security headers on unmatched methods/paths, malformed percent-encoding, and oversized POST bodies without falling through', async () => {
        const redeem = vi.fn<(_token: string, _ip?: string) => Promise<VerifyLinkRedeemResult>>();
        const downstreamFallback = vi.fn((_req: express.Request, res: express.Response) => {
            res.status(200).send('downstream-fallback-reached');
        });
        const downstreamError = vi.fn((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
            res.status(500).send('downstream-error-reached');
        });
        const srv = await startRouterServer(
            '/custom/verify',
            CreateVerifyLinkRouter({ RedeemLink: redeem, ActionPath: '/custom/verify' }),
            [downstreamFallback, downstreamError],
        );
        servers.push(srv);

        const wrongMethod = await fetch(`${srv.BaseUrl}/custom/verify/tok_abc`, { method: 'PUT' });
        expect(wrongMethod.status).toBe(404);
        assertSecurityHeaders(wrongMethod.headers);
        expect(await wrongMethod.text()).toBe(BuildVerifyFailureHtml());

        const postToToken = await fetch(`${srv.BaseUrl}/custom/verify/tok_abc`, { method: 'POST' });
        expect(postToToken.status).toBe(404);
        assertSecurityHeaders(postToToken.headers);
        expect(await postToToken.text()).toBe(BuildVerifyFailureHtml());

        const badPercent = await fetch(`${srv.BaseUrl}/custom/verify/%E0%A4%A`);
        expect(badPercent.status).toBe(400);
        assertSecurityHeaders(badPercent.headers);
        expect(await badPercent.text()).toBe(BuildVerifyFailureHtml());

        const oversized = await fetch(`${srv.BaseUrl}/custom/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `token=${'x'.repeat(5_000)}`,
        });
        expect(oversized.status).toBe(413);
        assertSecurityHeaders(oversized.headers);
        expect(await oversized.text()).toBe(BuildVerifyFailureHtml());

        expect(downstreamFallback).not.toHaveBeenCalled();
        expect(downstreamError).not.toHaveBeenCalled();
        expect(redeem).not.toHaveBeenCalled();
    });

    it('BuildVerifyConfirmHtml escapes HTML special characters in both token and actionPath', () => {
        const html = BuildVerifyConfirmHtml('"><img src=x>', '/api/"quoted"<verify>');
        expect(html).toContain('action="/api/&quot;quoted&quot;&lt;verify&gt;"');
        expect(html).toContain('value="&quot;&gt;&lt;img src=x&gt;"');
        expect(html).not.toContain('<img src=x>');
    });
});

describe('email verification HTML byte-identical baseline', () => {
    it('preserves exact email body and HTML pages byte-for-byte', () => {
        const email = BuildVerificationEmail({
            Name: 'Pat',
            Code: '123456',
            LinkUrl: 'https://api.example.com/realtime/verify/mj_rv_abc',
            TtlMinutes: 30,
        });
        expect(email).toEqual({
            Subject: 'Confirm your email address',
            Text:
                'Hi Pat,\n\n' +
                'Confirm your email address to continue your conversation. Open this link:\n\n' +
                'https://api.example.com/realtime/verify/mj_rv_abc\n\n' +
                'Or, if you opened this email on a different device, type this code into your conversation:\n\n' +
                '123456\n\n' +
                'The link and the code work once and expire in 30 minutes.\n\n' +
                'If you did not ask for this, you can ignore this email — nothing happens unless the link is opened or the code is entered.',
            Html:
                '<p>Hi Pat,</p>' +
                '<p>Confirm your email address to continue your conversation.</p>' +
                '<p><a href="https://api.example.com/realtime/verify/mj_rv_abc">Confirm my email address</a></p>' +
                '<p>Or, if you opened this email on a different device, type this code into your conversation:</p>' +
                '<p style="font-size:1.5em;letter-spacing:.15em"><strong>123456</strong></p>' +
                '<p>The link and the code work once and expire in 30 minutes.</p>' +
                '<p>If you did not ask for this, you can ignore this email — nothing happens unless the link is opened or the code is entered.</p>',
        });

        expect(BuildVerifyConfirmHtml('tok_123', '/realtime/verify')).toBe(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Confirm your email</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:#f5f5f5; margin:0; display:flex; min-height:100vh; align-items:center; justify-content:center; }
  .card { background:#fff; padding:2.5rem; border-radius:12px; box-shadow:0 1px 4px rgba(0,0,0,.12); max-width:24rem; text-align:center; margin:1rem; }
  h1 { font-size:1.25rem; margin:0 0 .5rem; color:#1f2937; }
  p { color:#4b5563; margin:0 0 1.5rem; font-size:.95rem; }
  p:last-child { margin-bottom:0; }
  button { background:#264FAF; color:#fff; border:0; border-radius:8px; padding:.75rem 1.5rem; font-size:1rem; cursor:pointer; width:100%; }
  button:hover { background:#1e3f8c; }
</style>
</head>
<body>
  <div class="card">
    <h1>Confirm your email address</h1>
    <p>Press the button to confirm. Then return to your conversation.</p>
    <form method="POST" action="/realtime/verify">
      <input type="hidden" name="token" value="tok_123">
      <button type="submit">Confirm my email address</button>
    </form>
  </div>
</body>
</html>`);

        expect(BuildVerifySuccessHtml()).toBe(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>You&#39;re verified</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:#f5f5f5; margin:0; display:flex; min-height:100vh; align-items:center; justify-content:center; }
  .card { background:#fff; padding:2.5rem; border-radius:12px; box-shadow:0 1px 4px rgba(0,0,0,.12); max-width:24rem; text-align:center; margin:1rem; }
  h1 { font-size:1.25rem; margin:0 0 .5rem; color:#1f2937; }
  p { color:#4b5563; margin:0 0 1.5rem; font-size:.95rem; }
  p:last-child { margin-bottom:0; }
  button { background:#264FAF; color:#fff; border:0; border-radius:8px; padding:.75rem 1.5rem; font-size:1rem; cursor:pointer; width:100%; }
  button:hover { background:#1e3f8c; }
</style>
</head>
<body>
  <div class="card">
    <h1>You're verified</h1>
    <p>Return to your conversation — it will carry on from where you left off. You can close this tab.</p>
  </div>
</body>
</html>`);

        expect(BuildVerifyFailureHtml()).toBe(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Link not valid</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:#f5f5f5; margin:0; display:flex; min-height:100vh; align-items:center; justify-content:center; }
  .card { background:#fff; padding:2.5rem; border-radius:12px; box-shadow:0 1px 4px rgba(0,0,0,.12); max-width:24rem; text-align:center; margin:1rem; }
  h1 { font-size:1.25rem; margin:0 0 .5rem; color:#1f2937; }
  p { color:#4b5563; margin:0 0 1.5rem; font-size:.95rem; }
  p:last-child { margin-bottom:0; }
  button { background:#264FAF; color:#fff; border:0; border-radius:8px; padding:.75rem 1.5rem; font-size:1rem; cursor:pointer; width:100%; }
  button:hover { background:#1e3f8c; }
</style>
</head>
<body>
  <div class="card">
    <h1>This link is no longer valid</h1>
    <p>It may have expired or already been used. Return to your conversation to request a new one.</p>
  </div>
</body>
</html>`);

        expect(BuildVerifyErrorHtml()).toBe(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Something went wrong</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:#f5f5f5; margin:0; display:flex; min-height:100vh; align-items:center; justify-content:center; }
  .card { background:#fff; padding:2.5rem; border-radius:12px; box-shadow:0 1px 4px rgba(0,0,0,.12); max-width:24rem; text-align:center; margin:1rem; }
  h1 { font-size:1.25rem; margin:0 0 .5rem; color:#1f2937; }
  p { color:#4b5563; margin:0 0 1.5rem; font-size:.95rem; }
  p:last-child { margin-bottom:0; }
  button { background:#264FAF; color:#fff; border:0; border-radius:8px; padding:.75rem 1.5rem; font-size:1rem; cursor:pointer; width:100%; }
  button:hover { background:#1e3f8c; }
</style>
</head>
<body>
  <div class="card">
    <h1>We could not complete this just now</h1>
    <p>Please open the link from your email again in a moment.</p>
  </div>
</body>
</html>`);
    });
});

describe('@memberjunction/server/realtime-sessions subpath export', () => {
    const builtCore = path.join(PACKAGE_ROOT, 'dist', 'realtimeSessions', 'core.js');
    it.skipIf(!existsSync(builtCore))('imports cleanly without DB_* env vars or config.js boot when dist is built', () => {
        const script = `
            const mod = await import('@memberjunction/server/realtime-sessions');
            const required = [
                'RealtimeSessionVerificationWorkflow',
                'RealtimeSessionEventService',
                'SessionVerificationPortsBase',
                'CreateVerifyLinkRouter',
                'SlidingWindowRateLimiter',
                'GenerateVerificationCode',
                'HashVerificationCode',
                'HashVerificationToken',
                'HashesEqual',
                'EscapeHtml',
                'BuildVerificationEmail',
                'BuildVerifyConfirmHtml',
                'BuildVerifySuccessHtml',
                'BuildVerifyFailureHtml',
                'BuildVerifyErrorHtml',
                'AuthorizeSessionAccess',
                'LoadOwnedRealtimeSession',
            ];
            const missing = required.filter((k) => !(k in mod));
            if (missing.length > 0) {
                console.error('MISSING:' + missing.join(','));
                process.exit(1);
            }
            console.log('SUBPATH_IMPORT_OK:' + required.length);
        `;
        const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
            cwd: PACKAGE_ROOT,
            env: { PATH: process.env.PATH ?? '' },
            encoding: 'utf8',
        });
        expect(stdout.trim()).toBe('SUBPATH_IMPORT_OK:17');
    });
});
