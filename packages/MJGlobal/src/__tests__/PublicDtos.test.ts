import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    DEFAULT_PUBLIC_RATE_LIMIT_MAX_REQUESTS,
    DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS,
    FilterAllowlistedRecord,
    NormalizePublicRateLimitPolicy,
    type PublicClientIdentity,
    type PublicRateLimitPolicy,
    type PublicSubmissionEnvelope,
    type PublicTrackingContext,
} from '../index';

describe('Public DTOs in @memberjunction/global', () => {
    it('exports PublicTrackingContext, PublicSubmissionEnvelope, and PublicRateLimitPolicy with full strong typing', () => {
        const identity: PublicClientIdentity = {
            ClientIp: '203.0.113.42',
            CountryCode: 'US',
            Region: 'TX',
            City: 'Austin',
            UserAgent: 'Mozilla/5.0',
            Locale: 'en-US',
            TrustedProxyHops: 1,
            ResolvedFromProxy: true,
        };

        const tracking: PublicTrackingContext = {
            VisitorKey: 'vis_abc123',
            SessionId: 'sid_xyz',
            EndpointKey: 'pk_live_form_1',
            PageUrl: 'https://example.com/signup',
            Referrer: 'https://search.example.com/',
            UtmSource: 'newsletter',
            UtmMedium: 'email',
            UtmCampaign: 'spring-launch',
            ClickIds: { gclid: 'g-123' },
            CapturedCookies: { _ga: 'GA1.1.123' },
            HiddenFields: { partner_code: 'P42' },
            ConsentState: 'Granted',
            ClientIdentity: identity,
            CapturedAtIso: '2026-12-13T12:00:00.000Z',
        };

        const policy: PublicRateLimitPolicy = {
            WindowMs: 30_000,
            MaxRequests: 10,
            KeyStrategy: 'ip_and_endpoint',
            BurstMax: 3,
            IncludeHeaders: true,
        };

        const envelope: PublicSubmissionEnvelope<{ email: string }> = {
            EndpointKey: 'pk_live_form_1',
            ResourceType: 'Form',
            Payload: { email: 'visitor@example.com' },
            TrackingContext: tracking,
            TurnstileToken: 'ts-token',
            Honeypot: {
                FieldName: '_mj_hp',
                Value: '',
                TimestampToken: 'signed-ts-token',
            },
            SessionToken: 'jwt-token',
            IdempotencyKey: 'idem-1',
            SubmittedAtIso: '2026-12-13T12:00:05.000Z',
        };

        expect(envelope.EndpointKey).toBe('pk_live_form_1');
        expect(envelope.Payload.email).toBe('visitor@example.com');
        expect(envelope.TrackingContext?.ClientIdentity?.CountryCode).toBe('US');
        expect(policy.MaxRequests).toBe(10);
    });

    it('normalizes partial PublicRateLimitPolicy safely without failing open', () => {
        const defaults = NormalizePublicRateLimitPolicy();
        expect(defaults.WindowMs).toBe(DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS);
        expect(defaults.MaxRequests).toBe(DEFAULT_PUBLIC_RATE_LIMIT_MAX_REQUESTS);
        expect(defaults.KeyStrategy).toBe('ip_and_endpoint');
        expect(defaults.IncludeHeaders).toBe(true);

        // Zero MaxRequests is preserved (explicit deny) rather than silently bumped to default
        const zeroMax = NormalizePublicRateLimitPolicy({ WindowMs: 5000, MaxRequests: 0 });
        expect(zeroMax.WindowMs).toBe(5000);
        expect(zeroMax.MaxRequests).toBe(0);

        // Negative or NaN window falls back to default positive window
        const badWindow = NormalizePublicRateLimitPolicy({ WindowMs: -10, MaxRequests: 5, CustomHeaderName: '  ' });
        expect(badWindow.WindowMs).toBe(DEFAULT_PUBLIC_RATE_LIMIT_WINDOW_MS);
        expect(badWindow.MaxRequests).toBe(5);
        expect(badWindow.CustomHeaderName).toBeUndefined();
    });

    it('filters cookies and hidden fields strictly against allowlists', () => {
        const cookies = {
            _ga: 'GA1.1.99',
            Authorization: 'Bearer secret',
            mj_session: 'sensitive-cookie',
            utm_ref: 'partner',
        };

        const filtered = FilterAllowlistedRecord(cookies, ['_ga', 'utm_ref']);
        expect(filtered).toEqual({ _ga: 'GA1.1.99', utm_ref: 'partner' });
        expect(filtered?.Authorization).toBeUndefined();
        expect(filtered?.mj_session).toBeUndefined();

        expect(FilterAllowlistedRecord(cookies, [])).toBeUndefined();
        expect(FilterAllowlistedRecord(cookies, null)).toBeUndefined();
        expect(FilterAllowlistedRecord(null, ['_ga'])).toBeUndefined();

        const caseInsensitive = FilterAllowlistedRecord({ X_Ref: 'abc' }, ['x_ref'], false);
        expect(caseInsensitive).toEqual({ x_ref: 'abc' });
    });

    it('has zero server, Node built-in, or framework imports in src/public/', () => {
        const publicTypesSource = readFileSync(resolve(__dirname, '../public/PublicTypes.ts'), 'utf8');
        const publicIndexSource = readFileSync(resolve(__dirname, '../public/index.ts'), 'utf8');
        for (const source of [publicTypesSource, publicIndexSource]) {
            expect(source).not.toMatch(/from\s+['"]node:/);
            expect(source).not.toMatch(/from\s+['"]express['"]/);
            expect(source).not.toMatch(/from\s+['"]@memberjunction\//);
            expect(source).not.toMatch(/from\s+['"]@angular\//);
        }
    });
});
