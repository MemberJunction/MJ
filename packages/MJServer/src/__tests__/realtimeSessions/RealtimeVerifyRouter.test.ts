import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const mockConfigState: {
    apiBasePath?: string;
    realtime?: { identityVerification?: { rateLimits?: { redeemWindowMs?: number; redeemPerIp?: number } } };
} = {
    apiBasePath: '',
    realtime: { identityVerification: { rateLimits: { redeemWindowMs: 60_000, redeemPerIp: 5 } } },
};

vi.mock('../../config.js', () => ({
    get configInfo() {
        return mockConfigState;
    },
}));
// The router only needs the service's RedeemLink; keep the heavy service module out of this test.
vi.mock('../../realtimeSessions/RealtimeSessionVerificationService.js', () => ({ RealtimeSessionVerificationService: { Instance: {} } }));

import { CreateRealtimeVerifyRouter, REALTIME_VERIFY_MOUNT_PATH } from '../../realtimeSessions/RealtimeVerifyRouter.js';
import type { VerificationOperationResult } from '../../realtimeSessions/verificationWorkflow.js';

const TOKEN = `mj_rv_${'a'.repeat(32)}_${'b'.repeat(64)}`;

describe('RealtimeVerifyRouter', () => {
    let server: Server;
    let base: string;
    const redeemLink = vi.fn<(token: string, clientIp?: string) => Promise<VerificationOperationResult>>();

    beforeEach(async () => {
        mockConfigState.apiBasePath = '';
        mockConfigState.realtime = { identityVerification: { rateLimits: { redeemWindowMs: 60_000, redeemPerIp: 5 } } };
        redeemLink.mockReset();
        const app = express();
        app.use(REALTIME_VERIFY_MOUNT_PATH, CreateRealtimeVerifyRouter({ RedeemLink: redeemLink }));
        await new Promise<void>((resolve) => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${REALTIME_VERIFY_MOUNT_PATH}`;
    });

    afterEach(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const post = (token: string) =>
        fetch(base, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() });

    describe('GET /:token', () => {
        it('renders the confirmation page and NEVER redeems (mail scanners GET every link)', async () => {
            const res = await fetch(`${base}/${TOKEN}`);
            expect(res.status).toBe(200);
            const html = await res.text();
            expect(html).toContain('Confirm your email address');
            expect(html).toContain(`name="token" value="${TOKEN}"`);
            expect(redeemLink).not.toHaveBeenCalled();
        });

        it('does the same for a garbage token — the page cannot tell a real link from a fake one', async () => {
            const real = await (await fetch(`${base}/${TOKEN}`)).text();
            const fake = await (await fetch(`${base}/not-a-token`)).text();
            expect(fake.replace('not-a-token', TOKEN)).toBe(real);
            expect(redeemLink).not.toHaveBeenCalled();
        });

        it('escapes a hostile token', async () => {
            const res = await fetch(`${base}/${encodeURIComponent('"><script>alert(1)</script>')}`);
            expect(await res.text()).not.toContain('<script>');
        });

        it('sends the hardening headers on every response', async () => {
            const res = await fetch(`${base}/${TOKEN}`);
            expect(res.headers.get('cache-control')).toBe('no-store');
            expect(res.headers.get('referrer-policy')).toBe('no-referrer');
            expect(res.headers.get('x-frame-options')).toBe('DENY');
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
            expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
            expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
            expect(res.headers.get('content-type')).toContain('text/html');
        });
    });

    describe('POST /', () => {
        it('redeems the token from the form body and renders the success page', async () => {
            redeemLink.mockResolvedValue({ Success: true, VerificationState: 'verified' });
            const res = await post(TOKEN);
            expect(res.status).toBe(200);
            expect(await res.text()).toContain("You're verified");
            expect(redeemLink).toHaveBeenCalledWith(TOKEN, expect.any(String));
        });

        it('renders ONE uniform 410 page for every refusal — the response reveals nothing about any session', async () => {
            const bodies: string[] = [];
            for (const code of ['invalid_link', 'verification_unavailable', 'session_not_found'] as const) {
                redeemLink.mockResolvedValueOnce({ Success: false, VerificationState: 'unverified', ErrorCode: code });
                const res = await post(TOKEN);
                expect(res.status).toBe(410);
                bodies.push(await res.text());
            }
            expect(new Set(bodies).size).toBe(1);
            expect(bodies[0]).toContain('no longer valid');
        });

        it('says "try again" (500) when a valid link could not be recorded', async () => {
            redeemLink.mockResolvedValue({ Success: false, VerificationState: 'unverified', ErrorCode: 'persist_failed' });
            const res = await post(TOKEN);
            expect(res.status).toBe(500);
            expect(await res.text()).toContain('open the link from your email again');
        });

        it('survives the service throwing', async () => {
            redeemLink.mockRejectedValue(new Error('db down'));
            const res = await post(TOKEN);
            expect(res.status).toBe(500);
            expect(await res.text()).not.toContain('db down');
        });

        it('passes an empty token through rather than inventing one, and ignores a query-string token', async () => {
            redeemLink.mockResolvedValue({ Success: false, VerificationState: 'unverified', ErrorCode: 'invalid_link' });
            await fetch(`${base}?token=${TOKEN}`, { method: 'POST' });
            expect(redeemLink).toHaveBeenCalledWith('', expect.any(String));
        });

        it('rejects an oversized body', async () => {
            const res = await post('x'.repeat(10_000));
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(redeemLink).not.toHaveBeenCalled();
        });
    });

    it('throttles per IP and answers with the failure page', async () => {
        redeemLink.mockResolvedValue({ Success: true, VerificationState: 'verified' });
        const statuses: number[] = [];
        for (let i = 0; i < 7; i++) {
            statuses.push((await post(TOKEN)).status);
        }
        expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
        expect(statuses.slice(5)).toEqual([429, 429]);
        expect(redeemLink).toHaveBeenCalledTimes(5);
    });

    it('binds form action path through ApiRoute when a base path is configured', async () => {
        mockConfigState.apiBasePath = '/api';
        const app = express();
        app.use('/api' + REALTIME_VERIFY_MOUNT_PATH, CreateRealtimeVerifyRouter({ RedeemLink: redeemLink }));
        const basePathServer = await new Promise<Server>((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
            const port = (basePathServer.address() as AddressInfo).port;
            const res = await fetch(`http://127.0.0.1:${port}/api${REALTIME_VERIFY_MOUNT_PATH}/${TOKEN}`);
            expect(res.status).toBe(200);
            expect(await res.text()).toContain(`action="/api${REALTIME_VERIFY_MOUNT_PATH}"`);
        } finally {
            await new Promise<void>((resolve) => basePathServer.close(() => resolve()));
        }
    });

    it('passes configured redeemWindowMs through to the limiter and rejects invalid config values', async () => {
        mockConfigState.realtime = { identityVerification: { rateLimits: { redeemWindowMs: 100, redeemPerIp: 1 } } };
        const app = express();
        app.use(REALTIME_VERIFY_MOUNT_PATH, CreateRealtimeVerifyRouter({ RedeemLink: redeemLink }));
        const shortWindowServer = await new Promise<Server>((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
            const port = (shortWindowServer.address() as AddressInfo).port;
            const url = `http://127.0.0.1:${port}${REALTIME_VERIFY_MOUNT_PATH}/${TOKEN}`;
            expect((await fetch(url)).status).toBe(200);
            expect((await fetch(url)).status).toBe(429);
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect((await fetch(url)).status).toBe(200);
        } finally {
            await new Promise<void>((resolve) => shortWindowServer.close(() => resolve()));
        }

        for (const badLimits of [
            { redeemWindowMs: 60_000, redeemPerIp: 0 },
            { redeemWindowMs: 60_000, redeemPerIp: -1 },
            { redeemWindowMs: 60_000, redeemPerIp: 0.5 },
            { redeemWindowMs: 60_000, redeemPerIp: 1.5 },
            { redeemWindowMs: 0, redeemPerIp: 30 },
            { redeemWindowMs: -1, redeemPerIp: 30 },
            { redeemWindowMs: 0.5, redeemPerIp: 30 },
            { redeemWindowMs: 2_147_483_648, redeemPerIp: 30 },
        ]) {
            mockConfigState.realtime = { identityVerification: { rateLimits: badLimits } };
            expect(() => CreateRealtimeVerifyRouter({ RedeemLink: redeemLink })).toThrow(RangeError);
        }
    });
});
