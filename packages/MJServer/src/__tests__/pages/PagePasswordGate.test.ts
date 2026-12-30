import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { request as httpRequest, type Server } from 'node:http';
import { RunActionParams } from '@memberjunction/actions-base';
import { EntityPermissionType, UserInfo } from '@memberjunction/core';
import { PublicEdgeGuard } from '../../publicEdge/PublicEdgeGuard.js';
import { InMemoryPublicRateLimiter } from '../../publicEdge/InMemoryPublicRateLimiter.js';
import { PagesEdgeRouter, PAGES_MOUNT_PATH } from '../../pages/PagesEdgeRouter.js';
import { VerifyPassword } from '@memberjunction/encryption';
import { ConfigureRecordDataBroadcast, MayBroadcastRecordData } from '../../generic/CacheInvalidationResolver.js';
import { EnsurePagePasswordReadHookRegistered } from '@memberjunction/core-entities-server';
import { PagePasswordRateLimiter, PageUnlockCookieName } from '../../pages/pagePasswordCrypto.js';
import { SetPagePasswordAction } from '../../pages/actions/SetPagePasswordAction.js';
import { CreatePagesTestProvider, TEST_USER, type PagesTestProvider, type Row } from './pagesTestProvider.js';

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TEST_COOKIE_SECRET = 'test-pages-password-gate-secret-with-256-bits-of-entropy';
const SECRET_BODY_TEXT = 'CONFIDENTIAL_BOARD_PACKET_Q4_REVENUE_NUMBERS_987654';
const SECRET_VIDEO_URL = 'https://cdn.example.org/private/briefing-video-secret.mp4';
const SECRET_VARIANT_TEXT = 'SECRET_TREATMENT_OFFER_XYZ';

function protectedSpec(): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Blocks: [
            { ID: 'hero', Type: 'HeroBanner', Props: { Headline: SECRET_BODY_TEXT, CtaLabel: 'Watch Video', CtaHref: SECRET_VIDEO_URL } },
            { ID: 'body', Type: 'rich-text', Props: { Html: `<p>${SECRET_BODY_TEXT}</p>` } },
        ],
        VariantOverrides: {
            B: { Title: SECRET_VARIANT_TEXT, BlockPropOverrides: { hero: { Headline: SECRET_VARIANT_TEXT } } },
        },
    });
}

function makeActionParams(provider: PagesTestProvider, inputs: Record<string, unknown>, user: UserInfo | null = TEST_USER): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = user as UserInfo;
    params.Provider = provider;
    params.Params = Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' }));
    return params;
}

function readOutput(params: RunActionParams, name: string): unknown {
    return params.Params.find((p) => p.Type === 'Output' && p.Name === name)?.Value;
}

async function sendHttp(
    baseURL: string,
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(
            `${baseURL}${path}`,
            {
                method: options.method ?? 'GET',
                headers: { 'user-agent': BROWSER_UA, ...(options.headers ?? {}) },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => {
                    const out = new Headers();
                    for (const [name, value] of Object.entries(res.headers)) {
                        for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
                            out.append(name, item);
                        }
                    }
                    const status = res.statusCode ?? 0;
                    resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers: out }));
                });
            },
        );
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

function extractCsrf(html: string): string {
    const m = /name="_csrf"\s+value="([^"]+)"/.exec(html);
    if (!m) throw new Error('CSRF input not found in unlock HTML');
    return m[1];
}

function extractCookiePair(setCookieHeader: string | null, cookieName: string): string {
    if (!setCookieHeader) throw new Error('Missing Set-Cookie header');
    const m = new RegExp(`${cookieName}=([^;]+)`).exec(setCookieHeader);
    if (!m) throw new Error(`Cookie ${cookieName} not found in Set-Cookie: ${setCookieHeader}`);
    return `${cookieName}=${m[1]}`;
}

describe('MJ Pages Native Password Protection (Action + Edge Router)', () => {
    let server: Server | null = null;
    let router: PagesEdgeRouter | null = null;

    afterEach(async () => {
        if (router) {
            await router.WhenIdle();
            router = null;
        }
        if (server) {
            await new Promise<void>((resolve) => server!.close(() => resolve()));
            server = null;
        }
    });

    async function startRouter(provider: PagesTestProvider, maxAttempts = 3): Promise<{ baseURL: string; hostHeader: string }> {
        router = new PagesEdgeRouter({
            CreateRequestContext: async () => ({ Provider: provider, ContextUser: TEST_USER }),
            Guard: new PublicEdgeGuard({ RateLimiter: new InMemoryPublicRateLimiter() }),
            BrandResolver: {
                Resolve: async () => ({
                    Style: {
                        Palette: [{ Name: 'Primary', Value: '#1b4965' }],
                        Typography: [{ Role: 'Headline', FontFamily: 'Georgia' }],
                    },
                    WebTokens: { BorderRadiusPx: 12 },
                    BrandKitVersionID: 'BKV-1',
                    BrandName: 'Executive Portal',
                }),
            },
            PasswordCookieSecret: TEST_COOKIE_SECRET,
            PasswordRateLimiter: new PagePasswordRateLimiter({ MaxAttempts: maxAttempts, WindowMs: 15 * 60 * 1000 }),
        });
        const app = express();
        app.use(PAGES_MOUNT_PATH, router.CreateRouter());
        server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        return { baseURL: `http://127.0.0.1:${port}`, hostHeader: `127.0.0.1:${port}` };
    }

    function seedProtectedPage(provider: PagesTestProvider): Row {
        const page = provider.Insert('MJ: Pages', {
            Name: 'Q4 Board Packet',
            Slug: 'board-packet',
            Status: 'Published',
            PageKind: 'Content',
            PageGoal: 'Custom',
            RobotsPolicy: 'Index, Follow',
            PageDomainID: null,
            ParentPageID: null,
            SplitTestID: null,
            BrandID: null,
            BrandKitID: null,
            Configuration: JSON.stringify({ ConsentMode: 'functional_only' }),
            IsPasswordProtected: false,
            PasswordHash: null,
            PasswordHint: null,
            PasswordUpdatedAt: null,
        });
        const version = provider.Insert('MJ: Page Versions', {
            PageID: page['ID'],
            VersionNumber: 1,
            Status: 'Published',
            Title: 'Confidential Q4 Board Packet',
            MetaDescription: SECRET_BODY_TEXT,
            SpecJSON: protectedSpec(),
            Configuration: JSON.stringify({ CacheTTLSeconds: 600 }),
            PinnedBrandKitVersionID: null,
        });
        page['CurrentPublishedVersionID'] = version['ID'];
        return page;
    }

    describe('SetPagePasswordAction', () => {
        it('requires ContextUser and enforces Update permission on the page', async () => {
            const provider = CreatePagesTestProvider();
            const page = seedProtectedPage(provider);
            const action = new SetPagePasswordAction();

            // Missing ContextUser
            const noUser = await action.Run(makeActionParams(provider, { PageID: page['ID'], Password: 'secret-code' }, null));
            expect(noUser.Success).toBe(false);

            // Simulate user lacking Update permission
            const origGetEntity = provider.GetEntityObject.bind(provider);
            provider.GetEntityObject = async (name: string, user?: UserInfo) => {
                const entity = (await origGetEntity(name, user)) as Record<string, unknown>;
                entity['CheckPermissions'] = (type: EntityPermissionType) => type !== EntityPermissionType.Update;
                return entity as never;
            };
            const denied = await action.Run(makeActionParams(provider, { PageID: page['ID'], Password: 'secret-code' }));
            expect(denied.Success).toBe(false);
            expect(denied.ResultCode).toBe('PERMISSION_DENIED');
        });

        it('validates custom password length up to 100 chars, generates memorable passwords in-memory only, and clears cleanly', async () => {
            const provider = CreatePagesTestProvider();
            const page = seedProtectedPage(provider);
            const action = new SetPagePasswordAction();

            // Reject > 100 chars
            const tooLong = await action.Run(makeActionParams(provider, { PageID: page['ID'], Password: 'x'.repeat(101) }));
            expect(tooLong.Success).toBe(false);
            expect(tooLong.ResultCode).toBe('INVALID_PARAMETER');

            // Accept exactly 100 chars
            const maxLenParams = makeActionParams(provider, { PageID: page['ID'], Password: 'a'.repeat(100), PasswordHint: '100-char test' });
            const maxLen = await action.Run(maxLenParams);
            expect(maxLen.Success).toBe(true);
            expect(readOutput(maxLenParams, 'GeneratedPassword')).toBeUndefined();
            const storedRow = provider.Rows('MJ: Pages')[0];
            expect(storedRow['IsPasswordProtected']).toBe(true);
            expect(String(storedRow['PasswordHash'])).toMatch(/^scrypt\$16384\$8\$1\$/);
            expect(String(storedRow['PasswordHash'])).not.toContain('aaaa');
            expect(await VerifyPassword('a'.repeat(100), String(storedRow['PasswordHash']))).toBe(true);

            // Generate memorable password — returned in transient output ONLY, hash stored in DB
            const genParams = makeActionParams(provider, { PageID: page['ID'], GenerateMemorable: true, PasswordHint: 'Printed invite card' });
            const genRes = await action.Run(genParams);
            expect(genRes.Success).toBe(true);
            const generated = String(readOutput(genParams, 'GeneratedPassword'));
            expect(generated).toMatch(/^[A-Z]+-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
            expect(String(provider.Rows('MJ: Pages')[0]['PasswordHash'])).not.toContain(generated);
            expect(await VerifyPassword(generated, String(provider.Rows('MJ: Pages')[0]['PasswordHash']))).toBe(true);

            // Clear password
            const clearParams = makeActionParams(provider, { PageID: page['ID'], ClearPassword: true });
            const clearRes = await action.Run(clearParams);
            expect(clearRes.Success).toBe(true);
            expect(provider.Rows('MJ: Pages')[0]['IsPasswordProtected']).toBe(false);
            expect(provider.Rows('MJ: Pages')[0]['PasswordHash']).toBeNull();
            expect(provider.Rows('MJ: Pages')[0]['PasswordHint']).toBeNull();
        });
    });

    describe('PagesEdgeRouter passcode gate lifecycle', () => {
        it('serves BrandKit lock page with ZERO content leakage, enforces CSRF/401/429, unlocks with HttpOnly cookie, and invalidates immediately on password rotation', async () => {
            const provider = CreatePagesTestProvider();
            const page = seedProtectedPage(provider);
            const action = new SetPagePasswordAction();

            // Set initial memorable password
            const setParams = makeActionParams(provider, {
                PageID: page['ID'],
                GenerateMemorable: true,
                PasswordHint: 'Check your printed welcome card',
            });
            expect((await action.Run(setParams)).Success).toBe(true);
            const passcode1 = String(readOutput(setParams, 'GeneratedPassword'));

            const { baseURL, hostHeader } = await startRouter(provider, 3);

            // 1. Locked GET must NOT leak ANY protected content, video URLs, meta description, or split-test strings
            const lockedRes = await sendHttp(baseURL, '/pages/board-packet');
            const lockedHtml = await lockedRes.text();
            expect(lockedRes.status).toBe(200);
            expect(lockedHtml).toContain('data-password-gate="true"');
            expect(lockedHtml).toContain('--mj-page-primary: #1b4965');
            expect(lockedHtml).toContain('Executive Portal');
            expect(lockedHtml).toContain('Check your printed welcome card');
            expect(lockedHtml).not.toContain(SECRET_BODY_TEXT);
            expect(lockedHtml).not.toContain(SECRET_VIDEO_URL);
            expect(lockedHtml).not.toContain(SECRET_VARIANT_TEXT);
            expect(lockedHtml).not.toContain(passcode1);
            expect(lockedHtml).not.toContain(String(provider.Rows('MJ: Pages')[0]['PasswordHash']));
            expect(lockedRes.headers.get('cache-control')).toBe('private, no-store, no-cache, must-revalidate');
            expect(lockedRes.headers.get('pragma')).toBe('no-cache');
            expect(lockedRes.headers.get('vary')).toContain('Cookie');
            expect(lockedRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
            expect(lockedRes.headers.get('content-security-policy')).toContain("script-src 'none'");

            const csrf = extractCsrf(lockedHtml);

            // 2. Cross-site Origin POST rejected with 403
            const crossSite = await sendHttp(baseURL, '/pages/board-packet/_unlock', {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: 'https://evil.example.com',
                },
                body: new URLSearchParams({ _csrf: csrf, passcode: passcode1 }).toString(),
            });
            expect(crossSite.status).toBe(403);

            // 3. Bad CSRF token rejected with 403
            const badCsrf = await sendHttp(baseURL, '/pages/board-packet/_unlock', {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: `http://${hostHeader}`,
                },
                body: new URLSearchParams({ _csrf: 'forged-token', passcode: passcode1 }).toString(),
            });
            expect(badCsrf.status).toBe(403);

            // 4. Wrong passcode returns 401 and rate-limits to 429 after maxAttempts (3)
            for (let attempt = 1; attempt <= 3; attempt++) {
                const wrong = await sendHttp(baseURL, '/pages/board-packet/_unlock', {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/x-www-form-urlencoded',
                        origin: `http://${hostHeader}`,
                    },
                    body: new URLSearchParams({ _csrf: csrf, passcode: `WRONG-${attempt}` }).toString(),
                });
                expect(wrong.status).toBe(401);
                const wrongHtml = await wrong.text();
                expect(wrongHtml).toContain('Invalid passcode. Please try again.');
                expect(wrongHtml).not.toContain(SECRET_BODY_TEXT);
            }

            const throttled = await sendHttp(baseURL, '/pages/board-packet/_unlock', {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: `http://${hostHeader}`,
                },
                body: new URLSearchParams({ _csrf: csrf, passcode: passcode1 }).toString(),
            });
            expect(throttled.status).toBe(429);
            expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);

            // 5. Fresh router (or reset limiter) unlocks cleanly with valid passcode
            await router!.WhenIdle();
            await new Promise<void>((resolve) => server!.close(() => resolve()));
            const fresh = await startRouter(provider, 10);
            const gate2 = await sendHttp(fresh.baseURL, '/pages/board-packet');
            const csrf2 = extractCsrf(await gate2.text());

            const unlockRes = await sendHttp(fresh.baseURL, '/pages/board-packet/_unlock', {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: `http://${fresh.hostHeader}`,
                },
                body: new URLSearchParams({ _csrf: csrf2, passcode: passcode1 }).toString(),
            });
            expect(unlockRes.status).toBe(303);
            expect(unlockRes.headers.get('location')).toBe('../board-packet');
            const setCookie = unlockRes.headers.get('set-cookie');
            const cookieName = PageUnlockCookieName(String(page['ID']));
            expect(setCookie).toContain(`${cookieName}=`);
            expect(setCookie).toContain('HttpOnly');
            expect(setCookie).toContain('SameSite=Lax');
            expect(setCookie).toContain('Path=/');

            const cookiePair = extractCookiePair(setCookie, cookieName);

            // 6. Unlocked GET renders full content AND keeps strict private/no-store + noindex headers
            const unlockedRes = await sendHttp(fresh.baseURL, '/pages/board-packet', {
                headers: { cookie: cookiePair },
            });
            const unlockedHtml = await unlockedRes.text();
            expect(unlockedRes.status).toBe(200);
            expect(unlockedHtml).toContain(SECRET_BODY_TEXT);
            expect(unlockedRes.headers.get('cache-control')).toBe('private, no-store, no-cache, must-revalidate');
            expect(unlockedRes.headers.get('vary')).toContain('Cookie');
            expect(unlockedRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
            expect(unlockedHtml).toContain('<meta name="robots" content="noindex, nofollow">');

            // 7. Rotating the password IMMEDIATELY invalidates the existing unlock cookie!
            await new Promise((r) => setTimeout(r, 15));
            const rotateParams = makeActionParams(provider, { PageID: page['ID'], Password: 'ROTATED-NEW-PASSCODE' });
            expect((await action.Run(rotateParams)).Success).toBe(true);

            const afterRotateRes = await sendHttp(fresh.baseURL, '/pages/board-packet', {
                headers: { cookie: cookiePair },
            });
            const afterRotateHtml = await afterRotateRes.text();
            expect(afterRotateRes.status).toBe(200);
            expect(afterRotateHtml).toContain('data-password-gate="true"');
            expect(afterRotateHtml).not.toContain(SECRET_BODY_TEXT);
        });

        it('enforces concurrent burst rate-limit cap, same-origin PublicEndpoint unlock, relative URLs, HTTPS iframe cookie, and broadcast opt-out (H2-H6, M2, M3)', async () => {
            const provider = CreatePagesTestProvider();
            const page = seedProtectedPage(provider);
            // Configure a fail-closed Public Endpoint row (AllowAnyOrigin: false, AllowedFrameDomains set)
            const endpointRow = provider.Insert('MJ: Public Endpoints', {
                Name: 'Board Packet Endpoint',
                ResourceType: 'Page',
                ResourceRecordID: page['ID'],
                AllowAnyOrigin: false,
                AllowedOrigins: null,
                AllowedFrameDomains: JSON.stringify(['https://portal.partner.example']),
                RateLimitPerMinute: 200,
                Status: 'Active',
                Configuration: JSON.stringify({}),
            });
            expect(endpointRow['ID']).toBeTruthy();

            const action = new SetPagePasswordAction();
            const setParams = makeActionParams(provider, { PageID: page['ID'], Password: 'BOARD-SAFE-PASS' });
            expect((await action.Run(setParams)).Success).toBe(true);

            const { baseURL, hostHeader } = await startRouter(provider, 3);

            // H4: Locked GET emits relative form action (`./board-packet/_unlock`) so custom-domain proxies never double `/pages`
            const lockedRes = await sendHttp(baseURL, '/pages/board-packet');
            const lockedHtml = await lockedRes.text();
            expect(lockedHtml).toContain('action="./board-packet/_unlock"');
            const csrf = extractCsrf(lockedHtml);

            // H6: 12 concurrent wrong-passcode POSTs against MaxAttempts=3 -> at most 3 get 401, remaining 9 get 429
            const burst = await Promise.all(
                Array.from({ length: 12 }, (_, idx) =>
                    sendHttp(baseURL, '/pages/board-packet/_unlock', {
                        method: 'POST',
                        headers: {
                            'content-type': 'application/x-www-form-urlencoded',
                            origin: `http://${hostHeader}`,
                        },
                        body: new URLSearchParams({ _csrf: csrf, passcode: `CONCURRENT-WRONG-${idx}` }).toString(),
                    }),
                ),
            );
            const statuses = burst.map((r) => r.status);
            expect(statuses.filter((s) => s === 401).length).toBe(3);
            expect(statuses.filter((s) => s === 429).length).toBe(9);

            // Fresh router to test H3 (same-host Origin with AllowAnyOrigin=false) + M2 (HTTPS framed cookie SameSite=None; Secure; Partitioned) + H4 relative redirect
            await router!.WhenIdle();
            await new Promise<void>((resolve) => server!.close(() => resolve()));
            const fresh = await startRouter(provider, 10);
            const gate2 = await sendHttp(fresh.baseURL, '/pages/board-packet');
            const csrf2 = extractCsrf(await gate2.text());

            const unlockHttps = await sendHttp(fresh.baseURL, '/pages/board-packet/_unlock', {
                method: 'POST',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    origin: `https://${fresh.hostHeader}`,
                    'x-forwarded-proto': 'https',
                },
                body: new URLSearchParams({ _csrf: csrf2, passcode: 'BOARD-SAFE-PASS' }).toString(),
            });
            expect(unlockHttps.status).toBe(303);
            expect(unlockHttps.headers.get('location')).toBe('../board-packet');
            const setCookie = unlockHttps.headers.get('set-cookie') ?? '';
            expect(setCookie).toContain('Path=/');
            expect(setCookie).toContain('SameSite=None');
            expect(setCookie).toContain('Secure');
            expect(setCookie).toContain('Partitioned');

            // M3: MJ: Pages must NEVER broadcast recordData even when '*' or 'MJ: Pages' is allowlisted
            EnsurePagePasswordReadHookRegistered();
            ConfigureRecordDataBroadcast(['*', 'MJ: Pages']);
            expect(MayBroadcastRecordData('MJ: Pages')).toBe(false);
            ConfigureRecordDataBroadcast([]);
        });
    });
});
