import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { SignSchedulingCapabilityToken } from '@memberjunction/inbox-server';
import {
    BOOKING_API_MOUNT_PATH,
    BOOKING_PAGE_MOUNT_PATH,
    CreateBookingApiRouter,
    CreateBookingPageRouter,
    type BookingEdgeRouterOptions,
} from '../booking/BookingEdgeRouter.js';
import { InMemoryPublicRateLimiter } from '../publicEdge/InMemoryPublicRateLimiter.js';

function createStubUser(): UserInfo {
    return {
        ID: '00000000-0000-0000-0000-000000000099',
        Name: 'Public Booking Principal',
        Email: 'booking-public@internal.example',
    } as UserInfo;
}

function createMockEventType() {
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        ProfileSlug: 'claire',
        EventSlug: '30min',
        Name: '30-Minute Executive Intro',
        Description: 'Discuss partnership or product strategy with Claire Donovan.',
        HostMode: 'OneOnOne' as const,
        AllowedDurationsJSON: '[15,30,45]',
        DefaultDurationMinutes: 30,
        MinimumNoticeMinutes: 60,
        RollingHorizonDays: 30,
        VerificationPolicy: 'RiskBased' as const,
        LocationMode: 'AutoConference',
        LinkedFormID: null,
        Status: 'Published',
    };
}

async function withBookingServer(
    options: BookingEdgeRouterOptions,
    fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
    const app = express();
    app.use(BOOKING_PAGE_MOUNT_PATH, CreateBookingPageRouter(options));
    app.use(BOOKING_API_MOUNT_PATH, CreateBookingApiRouter(options));
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        server.close();
    }
}

describe('BookingEdgeRouter — Functional, Performance & Cyber Security', () => {
    it('exports /book and /booking mount paths (never colliding with /meet/*)', () => {
        expect(BOOKING_PAGE_MOUNT_PATH).toBe('/book');
        expect(BOOKING_API_MOUNT_PATH).toBe('/booking');
        expect(BOOKING_PAGE_MOUNT_PATH).not.toMatch(/^\/meet/);
    });

    it('renders SSR HTML at GET /book/:profile/:event with strict nonce CSP and zero private leakage', async () => {
        const mockEvent = createMockEventType();
        const mockProvider = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [mockEvent] }),
        } as unknown as IMetadataProvider;

        const mockProjectionService = {
            ComputePublicEventSlotsFromProjection: vi.fn().mockResolvedValue({
                Pool: null,
                ConsentedHostCount: 1,
                Slots: [
                    {
                        StartIso: '2026-07-15T15:00:00.000Z',
                        EndIso: '2026-07-15T15:30:00.000Z',
                        StartMs: Date.parse('2026-07-15T15:00:00.000Z'),
                        EndMs: Date.parse('2026-07-15T15:30:00.000Z'),
                        DurationMinutes: 30,
                        Score: 100,
                        Label: '10:00 AM',
                        Note: '',
                        EligibleHostUserIDs: ['internal-host-id'],
                    },
                ],
            }),
        };

        await withBookingServer(
            {
                CreateRequestContext: async () => ({ Provider: mockProvider, ContextUser: createStubUser() }),
                CreateProjectionService: () => mockProjectionService as never,
            },
            async (baseUrl) => {
                const res = await fetch(`${baseUrl}/book/claire/30min`);
                expect(res.status).toBe(200);
                expect(res.headers.get('cache-control')).toContain('no-store');
                expect(res.headers.get('x-content-type-options')).toBe('nosniff');
                const csp = res.headers.get('content-security-policy') ?? '';
                expect(csp).toContain("script-src 'nonce-");
                expect(csp).toContain("object-src 'none'");
                const html = await res.text();
                expect(html).toContain('30-Minute Executive Intro');
                expect(html).toContain('Zero-Leak Availability');
                expect(html).not.toContain('booking-public@internal.example');
                expect(html).not.toContain('internal-host-id');
            },
        );
    });

    it('GET /booking/v1/slots reads ONLY Stored Busy Projection and strips host IDs / internal fields', async () => {
        const mockEvent = createMockEventType();
        const mockProvider = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [mockEvent] }),
        } as unknown as IMetadataProvider;
        const mockProjectionService = {
            ComputePublicEventSlotsFromProjection: vi.fn().mockResolvedValue({
                Pool: null,
                ConsentedHostCount: 1,
                Slots: [
                    {
                        StartIso: '2026-07-15T15:00:00.000Z',
                        EndIso: '2026-07-15T15:30:00.000Z',
                        StartMs: Date.parse('2026-07-15T15:00:00.000Z'),
                        EndMs: Date.parse('2026-07-15T15:30:00.000Z'),
                        DurationMinutes: 30,
                        Score: 100,
                        Label: '10:00 AM',
                        Note: 'TOP SECRET BOARD M&A',
                        EligibleHostUserIDs: ['claire@icf.org'],
                    },
                ],
            }),
        };

        await withBookingServer(
            {
                CreateRequestContext: async () => ({ Provider: mockProvider, ContextUser: createStubUser() }),
                CreateProjectionService: () => mockProjectionService as never,
            },
            async (baseUrl) => {
                const res = await fetch(
                    `${baseUrl}/booking/v1/slots?profile=claire&event=30min&duration=30&tz=America/Chicago&start=2026-07-15T00:00:00Z&end=2026-07-20T00:00:00Z`,
                );
                expect(res.status).toBe(200);
                const raw = await res.text();
                expect(raw).not.toContain('TOP SECRET BOARD M&A');
                expect(raw).not.toContain('claire@icf.org');
                const body = JSON.parse(raw) as { Success: boolean; Slots: Array<Record<string, unknown>> };
                expect(body.Success).toBe(true);
                expect(body.Slots).toHaveLength(1);
                expect(Object.keys(body.Slots[0]).sort()).toEqual(['EndAt', 'LocalDate', 'LocalStart', 'StartAt', 'TimeZone']);
            },
        );
    });

    it('Cyber: rejects invalid slugs, invalid timezones, honeypot bots, and never leaks DevOtpCode', async () => {
        const mockEvent = createMockEventType();
        const mockProvider = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [mockEvent] }),
        } as unknown as IMetadataProvider;
        const mockBookingService = {
            CreatePublicHold: vi.fn().mockResolvedValue({
                Success: true,
                BookingID: '22222222-2222-4222-8222-222222222222',
                HoldExpiresAtIso: '2026-07-15T15:15:00.000Z',
                DevOtpCode: '654321',
                Risk: {
                    RiskLevel: 'Elevated',
                    RequiresOtp: true,
                    RequiresApproval: false,
                    DispatchMode: 'OtpHoldThenPatchAttendees',
                    Reasons: ['Freemail domain'],
                },
            }),
        };

        await withBookingServer(
            {
                CreateRequestContext: async () => ({ Provider: mockProvider, ContextUser: createStubUser() }),
                CreateBookingService: () => mockBookingService as never,
            },
            async (baseUrl) => {
                const badSlug = await fetch(`${baseUrl}/booking/v1/slots?profile=claire'OR'1'='1&event=30min`);
                expect(badSlug.status).toBe(400);

                const badTz = await fetch(`${baseUrl}/booking/v1/slots?profile=claire&event=30min&tz=Mars/Olympus`);
                expect(badTz.status).toBe(400);

                const botRes = await fetch(`${baseUrl}/booking/v1/holds`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ProfileSlug: 'claire',
                        EventSlug: '30min',
                        StartAtIso: '2026-07-15T15:00:00.000Z',
                        DurationMinutes: 30,
                        InviteeName: 'Bot User',
                        InviteeEmail: 'bot@spam.example',
                        InviteeTimeZone: 'America/Chicago',
                        _mj_hp_trap: 'i-am-a-bot',
                    }),
                });
                expect(botRes.status).toBe(400);

                const holdRes = await fetch(`${baseUrl}/booking/v1/holds`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ProfileSlug: 'claire',
                        EventSlug: '30min',
                        StartAtIso: '2026-07-15T15:00:00.000Z',
                        DurationMinutes: 30,
                        InviteeName: 'Jordan Lee',
                        InviteeEmail: 'jordan@gmail.com',
                        InviteeTimeZone: 'America/Chicago',
                    }),
                });
                expect(holdRes.status).toBe(201);
                const holdRaw = await holdRes.text();
                expect(holdRaw).not.toContain('654321');
                expect(holdRaw).not.toContain('DevOtpCode');
            },
        );
    });

    it('Cyber: rejects tampered HMAC manage tokens and stale revisions with 403', async () => {
        const secret = 'test-booking-secret-12345';
        const validToken = SignSchedulingCapabilityToken(
            {
                Purpose: 'reschedule',
                BookingID: '33333333-3333-4333-8333-333333333333',
                Revision: 1,
            },
            secret,
        );
        const mockProvider = {
            GetEntityObject: vi.fn().mockResolvedValue({
                ID: '33333333-3333-4333-8333-333333333333',
                Revision: 2,
                Load: vi.fn().mockResolvedValue(true),
            }),
        } as unknown as IMetadataProvider;

        await withBookingServer(
            {
                CreateRequestContext: async () => ({ Provider: mockProvider, ContextUser: createStubUser() }),
                TokenSecret: secret,
            },
            async (baseUrl) => {
                const tampered = await fetch(`${baseUrl}/booking/v1/manage/${encodeURIComponent(validToken + 'tamper')}`);
                expect(tampered.status).toBe(403);

                const stale = await fetch(`${baseUrl}/booking/v1/manage/${encodeURIComponent(validToken)}`);
                expect(stale.status).toBe(403);
            },
        );
    });

    it('H10: serves self-service manage page at GET /book/manage/:token BEFORE /:profile/:event', async () => {
        const secret = 'test-manage-page-secret';
        const token = SignSchedulingCapabilityToken(
            { Purpose: 'cancel', BookingID: '44444444-4444-4444-8444-444444444444', Revision: 1 },
            secret,
        );
        await withBookingServer({ TokenSecret: secret }, async (baseUrl) => {
            const okRes = await fetch(`${baseUrl}/book/manage/${encodeURIComponent(token)}`);
            expect(okRes.status).toBe(200);
            const html = await okRes.text();
            expect(html).toContain('Manage Your Booking');
            expect(okRes.headers.get('content-security-policy') ?? '').toContain("script-src 'nonce-");

            const badRes = await fetch(`${baseUrl}/book/manage/invalid-token`);
            expect(badRes.status).toBe(403);
        });
    });

    it('serves MJ Pages island hydration script at GET /booking/page-island.js', async () => {
        await withBookingServer(
            {
                RateLimiter: new InMemoryPublicRateLimiter(),
            },
            async (baseUrl) => {
                const res = await fetch(`${baseUrl}/booking/page-island.js`);
                expect(res.status).toBe(200);
                expect(res.headers.get('content-type')).toContain('application/javascript');
                const js = await res.text();
                expect(js).toContain('mj-scheduling-embed');
            },
        );
    });

    it('enforces fail-closed non-credentialed CORS for allowlisted Explorer origins and local dev loopback origins', async () => {
        const mockEvent = createMockEventType();
        const mockProvider = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [mockEvent] }),
        } as unknown as IMetadataProvider;

        await withBookingServer(
            {
                CreateRequestContext: async () => ({ Provider: mockProvider, ContextUser: createStubUser() }),
                AllowedOrigins: ['https://explorer.example.com'],
                AllowAnyLoopbackOrigin: true,
            },
            async (baseUrl) => {
                // Explicit allowlisted Explorer origin succeeds without credentials
                const allowedRes = await fetch(`${baseUrl}/booking/v1/event/claire/30min`, {
                    headers: { Origin: 'https://explorer.example.com' },
                });
                expect(allowedRes.status).toBe(200);
                expect(allowedRes.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
                expect(allowedRes.headers.get('access-control-allow-credentials')).toBeNull();

                // Local dev loopback Explorer origin (e.g. localhost:4285) succeeds in loopback dev mode
                const loopbackRes = await fetch(`${baseUrl}/booking/v1/event/claire/30min`, {
                    headers: { Origin: 'http://localhost:4285' },
                });
                expect(loopbackRes.status).toBe(200);
                expect(loopbackRes.headers.get('access-control-allow-origin')).toBe('http://localhost:4285');
                expect(loopbackRes.headers.get('access-control-allow-credentials')).toBeNull();

                // Unlisted third-party origin fails closed (403 on OPTIONS, no ACAO on GET)
                const evilPreflight = await fetch(`${baseUrl}/booking/v1/event/claire/30min`, {
                    method: 'OPTIONS',
                    headers: { Origin: 'https://evil.example.com' },
                });
                expect(evilPreflight.status).toBe(403);
                expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();

                const evilGet = await fetch(`${baseUrl}/booking/v1/event/claire/30min`, {
                    headers: { Origin: 'https://evil.example.com' },
                });
                expect(evilGet.headers.get('access-control-allow-origin')).toBeNull();
            },
        );
    });
});
