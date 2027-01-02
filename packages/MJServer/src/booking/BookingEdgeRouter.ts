/**
 * @fileoverview `BookingEdgeRouter` — Public & Team Booking Links (`/book/:profile/:event`) and
 * public booking API (`/booking/v1/*`) + MJ Pages island script (`/booking/page-island.js`).
 *
 * Security invariants (non-negotiable):
 * 1. Route lives strictly at `/book/:profile/:event` — NEVER `/meet/*` (guest meeting join routes).
 * 2. Anonymous `GET /booking/v1/slots` reads EXCLUSIVELY from `MJ: Calendar Availability Projections`
 *    (Stored Busy Projection) via `AvailabilityProjectionService.ComputePublicEventSlotsFromProjection`
 *    — NEVER calls live Graph/Google APIs.
 * 3. Every request uses an isolated provider (`CreateIsolatedProvider`) and configured principal,
 *    NEVER the global `Metadata.Provider`.
 * 4. Zero-leak public responses: never expose event titles, internal emails, account IDs, or host
 *    unavailability reasons to anonymous callers.
 * 5. Per-request random-nonce strict CSP, `Cache-Control: private, no-store`, rate limiting,
 *    honeypot check, slug validation, and HMAC-SHA256 revision-bound single-use manage links.
 *
 * @module @memberjunction/server/booking
 */
import { randomBytes } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { EscapeSQLString } from '@memberjunction/global';
import {
    LogError,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJSchedulingBookingEntity, MJSchedulingEventTypeEntity } from '@memberjunction/core-entities';
import {
    AvailabilityProjectionService,
    BookingTransactionService,
    VerifySchedulingCapabilityToken,
} from '@memberjunction/inbox-server';
import {
    FormatLocalWallStart,
    IsValidIanaTimeZone,
    type SchedulingSlotCandidate,
} from '@memberjunction/scheduling-core';
import { ResolveConfiguredPrincipal } from '../auth/principals.js';
import { CreateIsolatedProvider } from '../isolatedProvider.js';
import {
    InMemoryPublicRateLimiter,
    type IPublicRateLimiter,
} from '../publicEdge/InMemoryPublicRateLimiter.js';
import {
    PublicClientIdentityResolver,
    ReadRequestHeader,
} from '../publicEdge/PublicClientIdentityResolver.js';
import { IsHoneypotTrapPopulated } from '../publicEdge/HoneypotValidator.js';
import { TurnstileVerifier } from '../publicEdge/TurnstileVerifier.js';
import { BuildFrameAncestorsCsp } from '../publicEdge/PublicEdgeGuard.js';
import { ResolveAllowedConnectedAccountOrigin } from '../oauth/connectedAccountOrigins.js';

/** Pre-auth SSR page mount path for public & team booking links (`/book/:profile/:event`). */
export const BOOKING_PAGE_MOUNT_PATH = '/book';

/** Pre-auth public booking API & MJ Pages island mount path (`/booking/v1/*`, `/booking/page-island.js`). */
export const BOOKING_API_MOUNT_PATH = '/booking';

/** Strict lowercase URL slug pattern for profile and event slugs (max 64 chars). */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Basic RFC-style email format validation for invitee inputs. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Maximum JSON body size for public booking mutations (64 KB prevents payload-flood DoS). */
const MAX_BOOKING_BODY_BYTES = '64kb';
/** Public read rate-limit window (60 seconds per IP bucket). */
const READ_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding window for anonymous slot/event reads
/** Maximum anonymous slot/event read requests per IP per minute. */
const READ_RATE_LIMIT_MAX_REQUESTS = 120; // Bounds anonymous read polling without throttling normal date paging
/** Public write rate-limit window (60 seconds per IP bucket). */
const WRITE_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding window for hold/booking creation
/** Maximum anonymous hold/booking write requests per IP per minute. */
const WRITE_RATE_LIMIT_MAX_REQUESTS = 20; // Mitigates hold-exhaustion and booking spam per client IP
/** Public OTP verification rate-limit window (60 seconds per IP bucket). */
const OTP_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding window for OTP verification attempts
/** Maximum OTP verification attempts per IP per minute. */
const OTP_RATE_LIMIT_MAX_REQUESTS = 10; // Mitigates brute-force guessing against 6-digit OTP codes
/** Default slot lookup window length in days when caller omits `end`. */
const DEFAULT_SLOT_WINDOW_DAYS = 14; // Two-week default availability horizon for booking calendars
/** Maximum allowed slot lookup span in days per single request. */
const MAX_SLOT_WINDOW_DAYS = 60; // Bounds per-request interval expansion work to 60 days max
/** Maximum allowed duration in minutes accepted from query/body parameters. */
const MAX_DURATION_MINUTES = 480; // 8-hour upper bound prevents pathological slot calculation inputs
/** Minimum allowed duration in minutes accepted from query/body parameters. */
const MIN_DURATION_MINUTES = 5; // 5-minute lower bound matches schema constraint
/** Maximum invitee display name length. */
const MAX_INVITEE_NAME_LENGTH = 200; // Matches SchedulingBooking.InviteeName NVARCHAR(200)
/** Maximum invitee notes length. */
const MAX_INVITEE_NOTES_LENGTH = 2000; // Bounds freeform invitee notes against oversized payloads
/** Nonce byte length for strict CSP script-src nonces (128 bits of entropy). */
const CSP_NONCE_BYTES = 16; // 128-bit cryptographic nonce per W3C CSP Level 3 recommendation
/** Default booking duration fallback when an event type has no durations configured. */
const FALLBACK_DURATION_MINUTES = 30; // Standard 30-minute default meeting duration
/** Default IANA timezone fallback when none is specified by caller. */
const DEFAULT_IANA_TIMEZONE = 'America/Chicago';
/** Milliseconds per day conversion constant. */
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Unit conversion: 86,400,000 ms per calendar day

/** Per-request isolated data context for the booking edge. */
export interface BookingRequestContext {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

/** Zero-leak public slot projection returned to anonymous callers. */
export interface PublicBookingSlotView {
    StartAt: string;
    EndAt: string;
    LocalStart: string;
    LocalDate: string;
    TimeZone: string;
}

/** Public-safe event metadata returned to anonymous callers (zero PII or internal IDs). */
export interface PublicBookingEventMetadata {
    EventTypeID: string;
    ProfileSlug: string;
    EventSlug: string;
    Name: string;
    Description: string | null;
    HostMode: 'OneOnOne' | 'Collective' | 'RoundRobin';
    AllowedDurationsMinutes: number[];
    DefaultDurationMinutes: number;
    DefaultTimeZone: string;
    MinimumNoticeMinutes: number;
    RollingHorizonDays: number;
    VerificationPolicy: 'RiskBased' | 'AlwaysVerify' | 'RequestOnly';
    LocationMode: string;
    LinkedFormID: string | null;
}

/** Options for {@link CreateBookingPageRouter} and {@link CreateBookingApiRouter}. */
export interface BookingEdgeRouterOptions {
    /** Builds the per-request isolated provider + principal (injectable for tests). */
    CreateRequestContext?: () => Promise<BookingRequestContext | null>;
    /** Optional `User.Name`/`User.Email` override for the booking read/write principal. */
    ContextUserForLookup?: string;
    /** Optional rate limiter (default: dedicated `InMemoryPublicRateLimiter`). */
    RateLimiter?: IPublicRateLimiter;
    /** Base URL for the booking API (default: `/booking`). */
    ApiBaseUrl?: string;
    /** Base URL for public booking pages (default: `/book`). */
    PublicBookingBaseUrl?: string;
    /** Optional allowed CORS origins for cross-origin Explorer & MJ Pages booking calls. */
    AllowedOrigins?: readonly string[];
    /**
     * When `true` (local wildcard dev mode only), allows any `http:` loopback origin
     * (`localhost`, `127.0.0.1`, `[::1]`, any port) without enabling credentials.
     */
    AllowAnyLoopbackOrigin?: boolean;
    /** Optional allowed iframe frame-ancestors domains for embeds. */
    AllowedFrameAncestors?: readonly string[];
    /** Optional trusted proxy CIDR list for client IP resolution. */
    TrustedProxyCIDRs?: readonly string[];
    /** Optional custom Projection service factory (for unit tests). */
    CreateProjectionService?: (provider: IMetadataProvider) => AvailabilityProjectionService;
    /** Optional custom Booking transaction service factory (for unit tests). */
    CreateBookingService?: (provider: IMetadataProvider) => BookingTransactionService;
    /** Optional signing secret override for capability tokens (for tests). */
    TokenSecret?: string;
    /** Optional Cloudflare Turnstile verifier for C1 bot defense on POST /v1/holds. */
    TurnstileVerifier?: TurnstileVerifier;
    /** Optional Turnstile secret key (defaults to env MJ_TURNSTILE_SECRET_KEY). */
    TurnstileSecretKey?: string;
    /** Optional Turnstile public site key rendered in the widget (defaults to env MJ_TURNSTILE_SITE_KEY). */
    TurnstileSiteKey?: string;
}

function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === '/') {
        end--;
    }
    return value.slice(0, end);
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isValidSlug(value: string | undefined): value is string {
    return typeof value === 'string' && SLUG_PATTERN.test(value);
}

function isValidEmail(value: string | undefined): value is string {
    return typeof value === 'string' && value.length <= 320 && EMAIL_PATTERN.test(value.trim());
}

function parseAllowedDurations(raw: string | null | undefined, fallback: number): number[] {
    if (!raw) {
        return [fallback];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            const nums = parsed
                .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
                .map((v) => Math.round(v))
                .filter((v) => v >= MIN_DURATION_MINUTES && v <= MAX_DURATION_MINUTES);
            if (nums.length > 0) {
                return [...new Set(nums)];
            }
        }
    } catch {
        // Malformed JSON falls back to default duration
    }
    return [fallback];
}

function toPublicEventMetadata(et: MJSchedulingEventTypeEntity): PublicBookingEventMetadata {
    const defaultDuration =
        typeof et.DefaultDurationMinutes === 'number' && et.DefaultDurationMinutes >= MIN_DURATION_MINUTES
            ? et.DefaultDurationMinutes
            : FALLBACK_DURATION_MINUTES;
    return {
        EventTypeID: et.ID,
        ProfileSlug: et.ProfileSlug,
        EventSlug: et.EventSlug,
        Name: et.Name,
        Description: et.Description ?? null,
        HostMode: et.HostMode,
        AllowedDurationsMinutes: parseAllowedDurations(et.AllowedDurationsJSON, defaultDuration),
        DefaultDurationMinutes: defaultDuration,
        DefaultTimeZone: DEFAULT_IANA_TIMEZONE,
        MinimumNoticeMinutes: et.MinimumNoticeMinutes,
        RollingHorizonDays: et.RollingHorizonDays,
        VerificationPolicy: et.VerificationPolicy,
        LocationMode: et.LocationMode,
        LinkedFormID: et.LinkedFormID ?? null,
    };
}

function toPublicSlotView(candidate: SchedulingSlotCandidate, timeZone: string): PublicBookingSlotView {
    const startMs = Number.isFinite(candidate.StartMs) ? candidate.StartMs : Date.parse(candidate.StartIso);
    const localStart = FormatLocalWallStart(startMs, timeZone);
    return {
        StartAt: candidate.StartIso,
        EndAt: candidate.EndIso,
        LocalStart: localStart,
        LocalDate: localStart.slice(0, 10),
        TimeZone: timeZone,
    };
}

function setSecurityHeaders(
    res: Response,
    nonce: string | null,
    frameAncestors?: readonly string[],
    allowTurnstile = false,
): void {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (nonce) {
        const frameDirective = BuildFrameAncestorsCsp(frameAncestors ? [...frameAncestors] : []);
        const tsOrigin = allowTurnstile ? ' https://challenges.cloudflare.com' : '';
        const csp = [
            "default-src 'none'",
            `script-src 'nonce-${nonce}'${tsOrigin}`,
            `style-src 'nonce-${nonce}'`,
            `connect-src 'self'${tsOrigin}`,
            ...(allowTurnstile ? ["frame-src https://challenges.cloudflare.com"] : []),
            "img-src 'self' data:",
            "font-src 'self' data:",
            "base-uri 'none'",
            "object-src 'none'",
            "form-action 'self'",
            frameDirective,
        ].join('; ');
        res.setHeader('Content-Security-Policy', csp);
    }
}

function applyPublicCors(
    req: Request,
    res: Response,
    allowedOrigins?: readonly string[],
    allowAnyLoopbackOrigin = false,
): boolean {
    const origin = ReadRequestHeader(req, 'origin');
    if (!origin) {
        return true;
    }
    const matchedOrigin = ResolveAllowedConnectedAccountOrigin(origin, allowedOrigins ?? [], {
        AllowAnyLoopbackOrigin: allowAnyLoopbackOrigin,
    });
    if (matchedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', matchedOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        return true;
    }
    return false;
}

async function resolveBookingContext(options: BookingEdgeRouterOptions): Promise<BookingRequestContext | null> {
    if (options.CreateRequestContext) {
        return options.CreateRequestContext();
    }
    const configuredLookup =
        options.ContextUserForLookup ??
        process.env['MJ_SCHEDULING_PUBLIC_USER'] ??
        process.env['MJ_PAGES_CONTEXT_USER'];
    const contextUser = ResolveConfiguredPrincipal(configuredLookup, 'Booking');
    if (!contextUser) {
        return null;
    }
    return {
        Provider: await CreateIsolatedProvider(),
        ContextUser: contextUser,
    };
}

async function loadActiveEventType(
    profileSlug: string,
    eventSlug: string,
    ctx: BookingRequestContext,
): Promise<MJSchedulingEventTypeEntity | null> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<MJSchedulingEventTypeEntity>(
        {
            EntityName: 'MJ: Scheduling Event Types',
            ExtraFilter: `LOWER(ProfileSlug) = '${EscapeSQLString(profileSlug.toLowerCase())}' AND LOWER(EventSlug) = '${EscapeSQLString(eventSlug.toLowerCase())}' AND Status = 'Published'`,
            ResultType: 'entity_object',
            MaxRows: 1,
        },
        ctx.ContextUser,
    );
    if (!res.Success || res.Results.length === 0) {
        return null;
    }
    return res.Results[0];
}

function buildManageUrls(
    apiBaseUrl: string,
    publicBookingBaseUrl: string,
    rescheduleToken: string | undefined,
    cancelToken: string | undefined,
): { RescheduleURL?: string; CancelURL?: string } {
    const cleanApi = trimTrailingSlashes(apiBaseUrl);
    const cleanPage = trimTrailingSlashes(publicBookingBaseUrl);
    return {
        ...(rescheduleToken ? { RescheduleURL: `${cleanPage}/manage/${encodeURIComponent(rescheduleToken)}` } : {}),
        ...(cancelToken ? { CancelURL: `${cleanPage}/manage/${encodeURIComponent(cancelToken)}` } : {}),
    };
}

/**
 * Renders the server-side HTML5 public booking page for `GET /book/:profile/:event`.
 * Strict per-request nonce CSP, semantic MJ design tokens, interactive slot selector,
 * timezone picker, duration pills, and Risk-Based OTP verification flow.
 */
export function RenderBookingPageHtml(params: {
    Event: PublicBookingEventMetadata;
    InitialSlots: readonly PublicBookingSlotView[];
    ApiBaseUrl: string;
    Nonce: string;
    TurnstileSiteKey?: string;
}): string {
    const { Event, InitialSlots, ApiBaseUrl, Nonce, TurnstileSiteKey } = params;
    const cleanApi = trimTrailingSlashes(ApiBaseUrl);
    const hostModeLabel =
        Event.HostMode === 'Collective'
            ? 'Collective Panel'
            : Event.HostMode === 'RoundRobin'
              ? 'Team Round-Robin'
              : 'One-on-One';
    const hasVideo =
        Event.LocationMode === 'AutoConference' ||
        Event.LocationMode === 'Teams' ||
        Event.LocationMode === 'GoogleMeet' ||
        Event.LocationMode === 'MJMeet';

    const bootstrapJson = JSON.stringify({
        event: Event,
        initialSlots: InitialSlots,
        apiBaseUrl: cleanApi,
    }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(Event.Name)} — Schedule Time</title>
<style nonce="${Nonce}">
:root {
  --mj-bg-page: #f4f6fa;
  --mj-bg-surface: #ffffff;
  --mj-bg-surface-sunken: #f8fafc;
  --mj-bg-surface-hover: #f1f5f9;
  --mj-text-primary: #0f172a;
  --mj-text-secondary: #475569;
  --mj-text-muted: #64748b;
  --mj-border-default: #e2e8f0;
  --mj-border-subtle: #eef2f6;
  --mj-brand-primary: #2563eb;
  --mj-brand-primary-hover: #1d4ed8;
  --mj-text-inverse: #ffffff;
  --mj-status-success: #16a34a;
  --mj-status-warning: #d97706;
  --mj-status-error: #dc2626;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif;
  background: var(--mj-bg-page);
  color: var(--mj-text-primary);
  min-height: 100vh;
  padding: 28px 16px;
}
.booking-shell {
  max-width: 1020px;
  margin: 0 auto;
  background: var(--mj-bg-surface);
  border: 1px solid var(--mj-border-default);
  border-radius: 16px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
  overflow: hidden;
  display: grid;
  grid-template-columns: 320px 1fr;
}
@media (max-width: 820px) {
  .booking-shell { grid-template-columns: 1fr; }
}
.booking-sidebar {
  background: var(--mj-bg-surface-sunken);
  border-right: 1px solid var(--mj-border-default);
  padding: 28px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.brand-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--mj-brand-primary);
}
.brand-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--mj-brand-primary);
}
.event-title {
  margin: 0;
  font-size: 22px;
  line-height: 1.25;
  font-weight: 700;
  color: var(--mj-text-primary);
}
.event-desc {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--mj-text-secondary);
}
.meta-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.meta-chip {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--mj-bg-surface);
  border: 1px solid var(--mj-border-default);
  color: var(--mj-text-secondary);
}
.privacy-shield {
  margin-top: auto;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--mj-bg-surface);
  border: 1px solid var(--mj-border-subtle);
  font-size: 12px;
  line-height: 1.45;
  color: var(--mj-text-muted);
}
.privacy-shield strong {
  display: block;
  color: var(--mj-text-primary);
  margin-bottom: 3px;
}
.booking-main {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.controls-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--mj-border-subtle);
}
.duration-pills {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.pill-btn {
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-secondary);
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.pill-btn.active {
  background: var(--mj-brand-primary);
  border-color: var(--mj-brand-primary);
  color: var(--mj-text-inverse);
}
.tz-select {
  border: 1px solid var(--mj-border-default);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 13px;
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
}
.picker-grid {
  display: grid;
  grid-template-columns: 200px 1fr;
  gap: 18px;
}
@media (max-width: 640px) {
  .picker-grid { grid-template-columns: 1fr; }
}
.day-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
}
.day-btn {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--mj-text-primary);
  cursor: pointer;
  text-align: left;
}
.day-btn:hover { background: var(--mj-bg-surface-hover); }
.day-btn.active {
  border-color: var(--mj-brand-primary);
  background: rgba(37, 99, 235, 0.08);
  color: var(--mj-brand-primary);
}
.day-count {
  font-size: 11px;
  color: var(--mj-text-muted);
}
.slot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
  align-content: start;
}
.slot-btn {
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-brand-primary);
  font-weight: 600;
  font-size: 13px;
  padding: 10px 8px;
  border-radius: 8px;
  cursor: pointer;
}
.slot-btn:hover {
  border-color: var(--mj-brand-primary);
  background: rgba(37, 99, 235, 0.06);
}
.slot-btn.selected {
  background: var(--mj-brand-primary);
  border-color: var(--mj-brand-primary);
  color: var(--mj-text-inverse);
}
.booking-form {
  display: grid;
  gap: 12px;
  padding-top: 14px;
  border-top: 1px solid var(--mj-border-subtle);
}
.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
@media (max-width: 640px) {
  .form-row { grid-template-columns: 1fr; }
}
.field label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--mj-text-secondary);
  margin-bottom: 4px;
}
.field input, .field textarea {
  width: 100%;
  border: 1px solid var(--mj-border-default);
  border-radius: 8px;
  padding: 9px 11px;
  font-size: 14px;
  color: var(--mj-text-primary);
  background: var(--mj-bg-surface);
}
.hp-field {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.primary-btn {
  border: none;
  border-radius: 10px;
  padding: 12px 18px;
  font-size: 14px;
  font-weight: 700;
  color: var(--mj-text-inverse);
  background: var(--mj-brand-primary);
  cursor: pointer;
}
.primary-btn:hover { background: var(--mj-brand-primary-hover); }
.primary-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.status-banner {
  padding: 12px 14px;
  border-radius: 10px;
  font-size: 13px;
  display: none;
}
.status-banner.visible { display: block; }
.status-banner.info { background: rgba(37, 99, 235, 0.08); color: var(--mj-brand-primary); }
.status-banner.success { background: rgba(22, 163, 74, 0.1); color: var(--mj-status-success); }
.status-banner.error { background: rgba(220, 38, 38, 0.1); color: var(--mj-status-error); }
.otp-panel {
  display: none;
  padding: 14px;
  border: 1px solid var(--mj-status-warning);
  border-radius: 10px;
  background: rgba(217, 119, 6, 0.06);
  gap: 10px;
}
.otp-panel.visible { display: grid; }
</style>
</head>
<body>
  <main class="booking-shell" data-booking-page="true" data-profile="${escapeHtml(Event.ProfileSlug)}" data-event="${escapeHtml(Event.EventSlug)}">
    <aside class="booking-sidebar">
      <div class="brand-kicker"><span class="brand-dot"></span> MemberJunction Booking</div>
      <h1 class="event-title">${escapeHtml(Event.Name)}</h1>
      <p class="event-desc">${escapeHtml(Event.Description || 'Choose a convenient time below. Availability reflects real-time multi-calendar free/busy windows without exposing private details.')}</p>
      <div class="meta-chips">
        <span class="meta-chip">${escapeHtml(hostModeLabel)}</span>
        <span class="meta-chip" id="duration-badge">${Event.DefaultDurationMinutes} min</span>
        ${hasVideo ? '<span class="meta-chip">Video link included</span>' : ''}
        <span class="meta-chip">${escapeHtml(Event.VerificationPolicy === 'AlwaysVerify' ? 'Email OTP Verified' : 'Smart Risk Protection')}</span>
      </div>
      <div class="privacy-shield">
        <strong>Zero-Leak Availability</strong>
        Computed exclusively from privacy-stripped free/busy projections across connected calendars. Event titles and attendees are never shared.
      </div>
    </aside>

    <section class="booking-main">
      <div class="controls-row">
        <div class="duration-pills" id="duration-pills" role="group" aria-label="Meeting duration"></div>
        <select class="tz-select" id="tz-select" aria-label="Timezone">
          <option value="America/Chicago">America/Chicago (CT)</option>
          <option value="America/New_York">America/New_York (ET)</option>
          <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
          <option value="Europe/London">Europe/London (UK)</option>
          <option value="Europe/Berlin">Europe/Berlin (CET)</option>
          <option value="Asia/Tokyo">Asia/Tokyo (JST)</option>
          <option value="UTC">UTC</option>
        </select>
      </div>

      <div class="picker-grid">
        <div class="day-list" id="day-list" role="listbox" aria-label="Available dates"></div>
        <div class="slot-grid" id="slot-grid" role="listbox" aria-label="Available times"></div>
      </div>

      <form class="booking-form" id="booking-form" novalidate>
        <input class="hp-field" type="text" name="_mj_hp_trap" id="hp-field" tabindex="-1" autocomplete="off" />
        <div class="form-row">
          <div class="field">
            <label for="invitee-name">Your Name</label>
            <input id="invitee-name" name="name" type="text" placeholder="Jordan Lee" required />
          </div>
          <div class="field">
            <label for="invitee-email">Work Email</label>
            <input id="invitee-email" name="email" type="email" placeholder="jordan@acmecorp.com" required />
          </div>
        </div>
        <div class="field">
          <label for="invitee-notes">Agenda / Notes (Optional)</label>
          <textarea id="invitee-notes" name="notes" rows="2" placeholder="Share any context or questions ahead of our meeting"></textarea>
        </div>
        ${TurnstileSiteKey ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(TurnstileSiteKey)}"></div>` : ''}
        <div class="otp-panel" id="otp-panel">
          <strong>Verify your email to complete booking</strong>
          <div class="field">
            <label for="otp-code">6-Digit Verification Code</label>
            <input id="otp-code" type="text" inputmode="numeric" maxlength="6" placeholder="123456" />
          </div>
          <button type="button" class="primary-btn" id="verify-otp-btn">Verify &amp; Confirm Booking</button>
        </div>
        <div class="status-banner" id="status-banner" role="status"></div>
        <button type="submit" class="primary-btn" id="submit-btn" disabled>Select a Time to Continue</button>
      </form>
    </section>
  </main>

  <script nonce="${Nonce}">
  (function() {
    var BOOT = ${bootstrapJson};
    var state = {
      duration: BOOT.event.DefaultDurationMinutes,
      timeZone: BOOT.event.DefaultTimeZone || 'America/Chicago',
      slots: BOOT.initialSlots || [],
      selectedDay: null,
      selectedSlot: null,
      pendingHoldId: null
    };

    var durationPills = document.getElementById('duration-pills');
    var durationBadge = document.getElementById('duration-badge');
    var tzSelect = document.getElementById('tz-select');
    var dayList = document.getElementById('day-list');
    var slotGrid = document.getElementById('slot-grid');
    var form = document.getElementById('booking-form');
    var submitBtn = document.getElementById('submit-btn');
    var statusBanner = document.getElementById('status-banner');
    var otpPanel = document.getElementById('otp-panel');
    var verifyOtpBtn = document.getElementById('verify-otp-btn');

    if (tzSelect) {
      tzSelect.value = state.timeZone;
    }

    function showStatus(msg, kind) {
      statusBanner.textContent = msg;
      statusBanner.className = 'status-banner visible ' + kind;
    }

    function formatTime(iso, tz) {
      try {
        return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso));
      } catch (e) {
        return iso.slice(11, 16);
      }
    }

    function formatDay(dateStr) {
      try {
        var d = new Date(dateStr + 'T12:00:00Z');
        return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
      } catch (e) {
        return dateStr;
      }
    }

    function renderDurations() {
      durationPills.innerHTML = '';
      BOOT.event.AllowedDurationsMinutes.forEach(function(mins) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pill-btn' + (mins === state.duration ? ' active' : '');
        btn.textContent = mins + ' min';
        btn.addEventListener('click', function() {
          state.duration = mins;
          durationBadge.textContent = mins + ' min';
          renderDurations();
          refreshSlots();
        });
        durationPills.appendChild(btn);
      });
    }

    function renderSlots() {
      var byDay = {};
      state.slots.forEach(function(s) {
        var dayKey = s.LocalDate || s.StartAt.slice(0, 10);
        if (!byDay[dayKey]) byDay[dayKey] = [];
        byDay[dayKey].push(s);
      });
      var days = Object.keys(byDay).sort();
      if (!state.selectedDay || !byDay[state.selectedDay]) {
        state.selectedDay = days.length > 0 ? days[0] : null;
      }
      dayList.innerHTML = '';
      slotGrid.innerHTML = '';
      if (days.length === 0) {
        slotGrid.textContent = 'No open times in this window. Try another duration or date range.';
        submitBtn.disabled = true;
        return;
      }
      days.forEach(function(day) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'day-btn' + (day === state.selectedDay ? ' active' : '');
        btn.innerHTML = '<span>' + formatDay(day) + '</span><span class="day-count">' + byDay[day].length + ' open</span>';
        btn.addEventListener('click', function() {
          state.selectedDay = day;
          state.selectedSlot = null;
          renderSlots();
        });
        dayList.appendChild(btn);
      });

      var daySlots = byDay[state.selectedDay] || [];
      daySlots.forEach(function(slot) {
        var btn = document.createElement('button');
        btn.type = 'button';
        var isSel = state.selectedSlot && state.selectedSlot.StartAt === slot.StartAt;
        btn.className = 'slot-btn' + (isSel ? ' selected' : '');
        btn.textContent = formatTime(slot.StartAt, state.timeZone);
        btn.addEventListener('click', function() {
          state.selectedSlot = slot;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Confirm ' + formatTime(slot.StartAt, state.timeZone) + ' (' + state.duration + ' min)';
          renderSlots();
        });
        slotGrid.appendChild(btn);
      });
    }

    function refreshSlots() {
      var startIso = new Date().toISOString();
      var endIso = new Date(Date.now() + 14 * 86400000).toISOString();
      var url = BOOT.apiBaseUrl + '/v1/slots?profile=' + encodeURIComponent(BOOT.event.ProfileSlug) +
        '&event=' + encodeURIComponent(BOOT.event.EventSlug) +
        '&duration=' + encodeURIComponent(String(state.duration)) +
        '&tz=' + encodeURIComponent(state.timeZone) +
        '&start=' + encodeURIComponent(startIso) +
        '&end=' + encodeURIComponent(endIso);
      fetch(url).then(function(r) { return r.json(); }).then(function(data) {
        state.slots = Array.isArray(data.Slots) ? data.Slots : [];
        state.selectedSlot = null;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Select a Time to Continue';
        renderSlots();
      }).catch(function() {
        showStatus('Unable to refresh available slots right now.', 'error');
      });
    }

    tzSelect.addEventListener('change', function() {
      state.timeZone = tzSelect.value;
      refreshSlots();
    });

    function confirmHold(holdId) {
      return fetch(BOOT.apiBaseUrl + '/v1/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ HoldID: holdId })
      }).then(function(r) { return r.json(); }).then(function(res) {
        if (!res.Success) {
          showStatus(res.ErrorMessage || 'Could not confirm booking.', 'error');
          return;
        }
        otpPanel.classList.remove('visible');
        statusBanner.innerHTML = '';
        statusBanner.className = 'status-banner visible success';
        var msgSpan = document.createElement('div');
        msgSpan.textContent = 'Confirmed! Calendar invite dispatched.';
        statusBanner.appendChild(msgSpan);
        var linksRow = document.createElement('div');
        linksRow.style.marginTop = '8px';
        linksRow.style.display = 'flex';
        linksRow.style.gap = '12px';
        linksRow.style.flexWrap = 'wrap';
        if (res.RescheduleURL) {
          var manageA = document.createElement('a');
          manageA.href = res.RescheduleURL;
          manageA.textContent = 'Reschedule or Cancel Booking';
          manageA.style.fontWeight = '600';
          linksRow.appendChild(manageA);
        }
        if (res.IcsContent) {
          var icsA = document.createElement('a');
          icsA.href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(res.IcsContent);
          icsA.download = 'meeting.ics';
          icsA.textContent = 'Download Calendar Invite (.ics)';
          icsA.style.fontWeight = '600';
          linksRow.appendChild(icsA);
        }
        if (linksRow.childNodes.length > 0) statusBanner.appendChild(linksRow);
        submitBtn.disabled = true;
        submitBtn.textContent = 'Booking Confirmed';
      });
    }

    verifyOtpBtn.addEventListener('click', function() {
      var code = (document.getElementById('otp-code').value || '').trim();
      if (!state.pendingHoldId || !code) {
        showStatus('Enter the 6-digit code sent to your email.', 'error');
        return;
      }
      fetch(BOOT.apiBaseUrl + '/v1/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ HoldID: state.pendingHoldId, Code: code })
      }).then(function(r) { return r.json(); }).then(function(v) {
        if (!v.Success) {
          showStatus(v.ErrorMessage || 'Verification failed.', 'error');
          return;
        }
        if (v.ApprovalRequired) {
          otpPanel.classList.remove('visible');
          showStatus('Email verified! Your booking request has been submitted and is pending host approval.', 'info');
          submitBtn.disabled = true;
          submitBtn.textContent = 'Pending Host Approval';
          return;
        }
        return confirmHold(state.pendingHoldId);
      });
    });

    form.addEventListener('submit', function(ev) {
      ev.preventDefault();
      if (!state.selectedSlot) return;
      var name = (document.getElementById('invitee-name').value || '').trim();
      var email = (document.getElementById('invitee-email').value || '').trim();
      var notes = (document.getElementById('invitee-notes').value || '').trim();
      var trap = (document.getElementById('hp-field').value || '').trim();
      if (!name || !email) {
        showStatus('Please provide your name and work email.', 'error');
        return;
      }
      submitBtn.disabled = true;
      fetch(BOOT.apiBaseUrl + '/v1/holds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ProfileSlug: BOOT.event.ProfileSlug,
          EventSlug: BOOT.event.EventSlug,
          StartAtIso: state.selectedSlot.StartAt,
          DurationMinutes: state.duration,
          InviteeName: name,
          InviteeEmail: email,
          InviteeTimeZone: state.timeZone,
          Notes: notes || undefined,
          TurnstileToken: (document.querySelector('[name="cf-turnstile-response"]') && document.querySelector('[name="cf-turnstile-response"]').value) || undefined,
          _mj_hp_trap: trap
        })
      }).then(function(r) { return r.json(); }).then(function(hold) {
        if (!hold.Success) {
          showStatus(hold.ErrorMessage || 'Slot could not be reserved.', 'error');
          submitBtn.disabled = false;
          return;
        }
        state.pendingHoldId = hold.HoldID;
        if (hold.VerificationRequired) {
          otpPanel.classList.add('visible');
          showStatus('A 6-digit verification code has been sent to ' + email + '.', 'info');
          return;
        }
        if (hold.ApprovalRequired) {
          showStatus('Booking request submitted and pending host approval. You will receive confirmation once approved.', 'info');
          submitBtn.textContent = 'Pending Host Approval';
          return;
        }
        return confirmHold(hold.HoldID);
      }).catch(function() {
        showStatus('Network error while reserving your slot.', 'error');
        submitBtn.disabled = false;
      });
    });

    renderDurations();
    renderSlots();
  })();
  </script>
  ${TurnstileSiteKey ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce="${Nonce}"></script>` : ''}
</body>
</html>`;
}

/**
 * Generates the standalone `<mj-page-island data-widget="mj-scheduling-embed">` hydration script
 * served at `GET /booking/page-island.js`.
 */
export function BuildSchedulingPageIslandScript(apiBaseUrl: string): string {
    const cleanApi = trimTrailingSlashes(apiBaseUrl);
    return `(function(){
  var API_BASE = ${JSON.stringify(cleanApi)};
  function hydrateIsland(el) {
    if (!el || el.dataset.mjHydrated === 'true') return;
    el.dataset.mjHydrated = 'true';
    var profile = el.getAttribute('data-profile') || '';
    var eventSlug = el.getAttribute('data-event') || '';
    if (!profile || !eventSlug) return;
    var frame = document.createElement('iframe');
    frame.src = API_BASE.replace(/\\/booking$/, '/book') + '/' + encodeURIComponent(profile) + '/' + encodeURIComponent(eventSlug);
    frame.title = 'Schedule Meeting';
    frame.style.width = '100%';
    frame.style.minHeight = '640px';
    frame.style.border = '1px solid var(--mj-border-default, #e2e8f0)';
    frame.style.borderRadius = '12px';
    frame.setAttribute('loading', 'lazy');
    el.innerHTML = '';
    el.appendChild(frame);
  }
  function boot() {
    var nodes = document.querySelectorAll('mj-page-island[data-widget="mj-scheduling-embed"], [data-mj-widget="mj-scheduling-embed"]');
    for (var i = 0; i < nodes.length; i++) hydrateIsland(nodes[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();\n`;
}

/** Creates the pre-auth SSR public booking page router mounted at `ApiRoute(BOOKING_PAGE_MOUNT_PATH)` (`/book`). */
export function CreateBookingPageRouter(options: BookingEdgeRouterOptions = {}): Router {
    const router = express.Router();
    const expressPageLimiter = rateLimit({
        windowMs: READ_RATE_LIMIT_WINDOW_MS,
        limit: READ_RATE_LIMIT_MAX_REQUESTS,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
    });
    router.use(expressPageLimiter);
    const rateLimiter = options.RateLimiter ?? new InMemoryPublicRateLimiter();
    const identityResolver = new PublicClientIdentityResolver({
        TrustedProxyCIDRs: options.TrustedProxyCIDRs ? [...options.TrustedProxyCIDRs] : [],
    });
    const apiBaseUrl = options.ApiBaseUrl ?? BOOKING_API_MOUNT_PATH;


    /** H10: Working self-service Reschedule & Cancel page mounted BEFORE /:profile/:event so it never 404s. */
    router.get('/manage/:token', async (req: Request, res: Response) => {
        const nonce = randomBytes(CSP_NONCE_BYTES).toString('base64');
        setSecurityHeaders(res, nonce, options.AllowedFrameAncestors);

        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const decision = await rateLimiter.CheckAndConsume(`booking:manage:${clientIp}`, {
            WindowMs: READ_RATE_LIMIT_WINDOW_MS,
            MaxRequests: READ_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!decision.Allowed) {
            res.setHeader('Retry-After', String(decision.RetryAfterSeconds));
            res.status(429).send('Too many requests.');
            return;
        }

        const token = typeof req.params['token'] === 'string' ? req.params['token'] : '';
        const verified = VerifySchedulingCapabilityToken(token, { Secret: options.TokenSecret });
        if ('Reason' in verified) {
            res.status(403).send('This manage link is invalid or has expired.');
            return;
        }

        const cleanApi = trimTrailingSlashes(apiBaseUrl);
        const safePurpose = escapeHtml(verified.Claims.Purpose);
        const tokenJson = JSON.stringify(token).replace(/</g, '\\u003c');
        const apiJson = JSON.stringify(cleanApi).replace(/</g, '\\u003c');
        const canReschedule = verified.Claims.Purpose === 'manage' || verified.Claims.Purpose === 'reschedule';
        const canCancel = verified.Claims.Purpose === 'manage' || verified.Claims.Purpose === 'cancel';
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Manage Booking</title><style nonce="${nonce}">body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f4f6fa;color:#0f172a;padding:32px 16px;margin:0}.card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;box-shadow:0 8px 24px rgba(15,23,42,.06)}.row{margin:14px 0;display:grid;gap:8px}label{font-size:13px;font-weight:600;color:#475569}input{padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px}.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}.btn{border:none;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer}.btn-danger{background:#dc2626;color:#fff}.btn-primary{background:#2563eb;color:#fff}#meta{font-size:13px;color:#475569;margin-bottom:16px}#msg{margin-top:14px;font-size:14px;font-weight:500}</style></head><body><main class="card"><h1>Manage Your Booking</h1><p id="meta">Scope: <strong>${safePurpose}</strong></p>${canReschedule ? '<div class="row"><label for="new-start">New Start Time (ISO-8601 UTC or local)</label><input id="new-start" type="datetime-local" /></div>' : ''}<div class="actions">${canReschedule ? '<button id="reschedule-btn" class="btn btn-primary" type="button">Reschedule Booking</button>' : ''}${canCancel ? '<button id="cancel-btn" class="btn btn-danger" type="button">Cancel Booking</button>' : ''}</div><div id="msg" role="status"></div></main><script nonce="${nonce}">(function(){var t=${tokenJson};var api=${apiJson};var msg=document.getElementById('msg');var meta=document.getElementById('meta');fetch(api+'/v1/manage/'+encodeURIComponent(t)).then(function(r){return r.json();}).then(function(d){if(d.Success){meta.textContent='Current booking: '+d.StartAt+' ('+d.TimeZone+') — Status: '+d.Status;}}).catch(function(){});var resBtn=document.getElementById('reschedule-btn');if(resBtn){resBtn.addEventListener('click',function(){var inp=document.getElementById('new-start');var val=inp&&inp.value?new Date(inp.value).toISOString():'';if(!val){msg.textContent='Select a valid new date and time first.';return;}fetch(api+'/v1/manage/'+encodeURIComponent(t)+'/reschedule',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({NewStartAtIso:val})}).then(function(r){return r.json();}).then(function(d){if(d.Success){msg.textContent='Booking rescheduled (Revision '+d.Revision+').';if(d.RescheduleURL){var a=document.createElement('a');a.href=d.RescheduleURL;a.textContent=' Open updated manage link';msg.appendChild(a);}}else{msg.textContent=d.ErrorMessage||'Unable to reschedule booking.';}}).catch(function(){msg.textContent='Network error.';});});}var cancelBtn=document.getElementById('cancel-btn');if(cancelBtn){cancelBtn.addEventListener('click',function(){fetch(api+'/v1/manage/'+encodeURIComponent(t)+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({Reason:'Cancelled via self-service link'})}).then(function(r){return r.json();}).then(function(d){msg.textContent=d.Success?'Your booking has been cancelled.':(d.ErrorMessage||'Unable to cancel booking.');}).catch(function(){msg.textContent='Network error.';});});}})();</script></body></html>`;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.status(200).send(html);
    });

    const turnstileSiteKey = options.TurnstileSiteKey ?? process.env['MJ_TURNSTILE_SITE_KEY']?.trim() ?? undefined;

    router.get('/:profile/:event', async (req: Request, res: Response) => {
        const nonce = randomBytes(CSP_NONCE_BYTES).toString('base64');
        setSecurityHeaders(res, nonce, options.AllowedFrameAncestors, Boolean(turnstileSiteKey));

        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const decision = await rateLimiter.CheckAndConsume(`booking:page:${clientIp}`, {
            WindowMs: READ_RATE_LIMIT_WINDOW_MS,
            MaxRequests: READ_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!decision.Allowed) {
            res.setHeader('Retry-After', String(decision.RetryAfterSeconds));
            res.status(429).send('Too many requests.');
            return;
        }

        const profile = typeof req.params['profile'] === 'string' ? req.params['profile'].toLowerCase() : '';
        const eventSlug = typeof req.params['event'] === 'string' ? req.params['event'].toLowerCase() : '';
        if (!isValidSlug(profile) || !isValidSlug(eventSlug)) {
            res.status(404).send('Booking link not found.');
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).send('Booking service is not configured.');
                return;
            }
            const eventType = await loadActiveEventType(profile, eventSlug, ctx);
            if (!eventType) {
                res.status(404).send('Booking link not found.');
                return;
            }

            const projectionSvc = options.CreateProjectionService
                ? options.CreateProjectionService(ctx.Provider)
                : new AvailabilityProjectionService(ctx.Provider);
            const now = new Date();
            const windowEnd = new Date(now.getTime() + DEFAULT_SLOT_WINDOW_DAYS * MS_PER_DAY);
            const publicMeta = toPublicEventMetadata(eventType);

            const slotsResult = await projectionSvc.ComputePublicEventSlotsFromProjection({
                EventType: eventType,
                RangeStart: now,
                RangeEnd: windowEnd,
                DurationMinutes: publicMeta.DefaultDurationMinutes,
                ContextUser: ctx.ContextUser,
            });
            const initialSlots = slotsResult.Slots.map((c) => toPublicSlotView(c, publicMeta.DefaultTimeZone));

            const html = RenderBookingPageHtml({
                Event: publicMeta,
                InitialSlots: initialSlots,
                ApiBaseUrl: apiBaseUrl,
                Nonce: nonce,
                TurnstileSiteKey: turnstileSiteKey,
            });
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.status(200).send(html);
        } catch (error) {
            LogError(`[BookingPage] Error rendering /book/${profile}/${eventSlug}: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).send('Unable to load booking page.');
        }
    });

    return router;
}

/** Creates the pre-auth public booking API & island router mounted at `ApiRoute(BOOKING_API_MOUNT_PATH)` (`/booking`). */
export function CreateBookingApiRouter(options: BookingEdgeRouterOptions = {}): Router {
    const router = express.Router();
    const expressApiReadLimiter = rateLimit({
        windowMs: READ_RATE_LIMIT_WINDOW_MS,
        limit: READ_RATE_LIMIT_MAX_REQUESTS,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
    });
    const expressApiWriteLimiter = rateLimit({
        windowMs: WRITE_RATE_LIMIT_WINDOW_MS,
        limit: WRITE_RATE_LIMIT_MAX_REQUESTS,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
    });
    const expressApiOtpLimiter = rateLimit({
        windowMs: OTP_RATE_LIMIT_WINDOW_MS,
        limit: OTP_RATE_LIMIT_MAX_REQUESTS,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
    });
    const rateLimiter = options.RateLimiter ?? new InMemoryPublicRateLimiter();
    const identityResolver = new PublicClientIdentityResolver({
        TrustedProxyCIDRs: options.TrustedProxyCIDRs ? [...options.TrustedProxyCIDRs] : [],
    });
    const apiBaseUrl = options.ApiBaseUrl ?? BOOKING_API_MOUNT_PATH;
    const publicBookingBaseUrl = options.PublicBookingBaseUrl ?? BOOKING_PAGE_MOUNT_PATH;
    const turnstileSecret = options.TurnstileSecretKey ?? process.env['MJ_TURNSTILE_SECRET_KEY']?.trim();
    const turnstileVerifier = options.TurnstileVerifier ?? (turnstileSecret ? new TurnstileVerifier({ SecretKey: turnstileSecret }) : null);
    const ipRecentHoldTimestamps = new Map<string, number[]>();

    router.use(express.json({ limit: MAX_BOOKING_BODY_BYTES }));

    router.use((req: Request, res: Response, next) => {
        setSecurityHeaders(res, null);
        const originAllowed = applyPublicCors(
            req,
            res,
            options.AllowedOrigins,
            options.AllowAnyLoopbackOrigin === true,
        );
        if (req.method === 'OPTIONS') {
            if (!originAllowed) {
                res.setHeader('Vary', 'Origin');
                res.status(403).end();
                return;
            }
            res.status(204).end();
            return;
        }
        next();
    });

    /** Serves the MJ Pages `<mj-page-island data-widget="mj-scheduling-embed">` hydration script. */
    router.get('/page-island.js', (_req: Request, res: Response) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.status(200).send(BuildSchedulingPageIslandScript(apiBaseUrl));
    });

    /** Public event metadata (zero internal emails/IDs/schedules). */
    router.get('/v1/event/:profile/:event', expressApiReadLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const limit = await rateLimiter.CheckAndConsume(`booking:read:${clientIp}`, {
            WindowMs: READ_RATE_LIMIT_WINDOW_MS,
            MaxRequests: READ_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!limit.Allowed) {
            res.setHeader('Retry-After', String(limit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }

        const profile = typeof req.params['profile'] === 'string' ? req.params['profile'].toLowerCase() : '';
        const eventSlug = typeof req.params['event'] === 'string' ? req.params['event'].toLowerCase() : '';
        if (!isValidSlug(profile) || !isValidSlug(eventSlug)) {
            res.status(404).json({ Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Event not found.' });
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const eventType = await loadActiveEventType(profile, eventSlug, ctx);
            if (!eventType) {
                res.status(404).json({ Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Event not found.' });
                return;
            }
            res.status(200).json({ Success: true, Event: toPublicEventMetadata(eventType) });
        } catch (error) {
            LogError(`[BookingAPI] GET /v1/event failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Failed to load event.' });
        }
    });

    /**
     * Public slot availability endpoint — reads EXCLUSIVELY from Stored Busy Projection
     * (`MJ: Calendar Availability Projections`), NEVER calling Graph/Google APIs.
     * Returns strictly zero-leak slot objects `{ StartAt, EndAt, LocalStart, LocalDate, TimeZone }`.
     */
    router.get('/v1/slots', expressApiReadLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const limit = await rateLimiter.CheckAndConsume(`booking:slots:${clientIp}`, {
            WindowMs: READ_RATE_LIMIT_WINDOW_MS,
            MaxRequests: READ_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!limit.Allowed) {
            res.setHeader('Retry-After', String(limit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }

        const profile = typeof req.query['profile'] === 'string' ? req.query['profile'].toLowerCase() : '';
        const eventSlug = typeof req.query['event'] === 'string' ? req.query['event'].toLowerCase() : '';
        if (!isValidSlug(profile) || !isValidSlug(eventSlug)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_SLUG', ErrorMessage: 'Invalid profile or event slug.' });
            return;
        }

        const requestedTz = typeof req.query['tz'] === 'string' ? req.query['tz'] : DEFAULT_IANA_TIMEZONE;
        if (!IsValidIanaTimeZone(requestedTz)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_TIMEZONE', ErrorMessage: 'Invalid IANA timezone.' });
            return;
        }

        const nowMs = Date.now();
        const startIso = typeof req.query['start'] === 'string' ? req.query['start'] : new Date(nowMs).toISOString();
        const endIso =
            typeof req.query['end'] === 'string'
                ? req.query['end']
                : new Date(nowMs + DEFAULT_SLOT_WINDOW_DAYS * MS_PER_DAY).toISOString();
        const startMs = Date.parse(startIso);
        const endMs = Date.parse(endIso);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > MAX_SLOT_WINDOW_DAYS * MS_PER_DAY) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_WINDOW', ErrorMessage: 'Invalid slot date window.' });
            return;
        }

        const durationParam = typeof req.query['duration'] === 'string' ? Number(req.query['duration']) : undefined;
        if (durationParam !== undefined && (!Number.isFinite(durationParam) || durationParam < MIN_DURATION_MINUTES || durationParam > MAX_DURATION_MINUTES)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_DURATION', ErrorMessage: 'Invalid meeting duration.' });
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const eventType = await loadActiveEventType(profile, eventSlug, ctx);
            if (!eventType) {
                res.status(404).json({ Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Event not found.' });
                return;
            }
            const projectionSvc = options.CreateProjectionService
                ? options.CreateProjectionService(ctx.Provider)
                : new AvailabilityProjectionService(ctx.Provider);
            const result = await projectionSvc.ComputePublicEventSlotsFromProjection({
                EventType: eventType,
                RangeStart: new Date(startMs),
                RangeEnd: new Date(endMs),
                DurationMinutes: durationParam,
                ContextUser: ctx.ContextUser,
            });

            // Explicit zero-leak projection: never expose host IDs, titles, or internal metadata
            const safeSlots: PublicBookingSlotView[] = result.Slots.map((c) => toPublicSlotView(c, requestedTz));

            res.status(200).json({
                Success: true,
                EventTypeID: eventType.ID,
                TimeZone: requestedTz,
                DurationMinutes: durationParam ?? eventType.DefaultDurationMinutes,
                Slots: safeSlots,
            });
        } catch (error) {
            LogError(`[BookingAPI] GET /v1/slots failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Failed to compute available slots.' });
        }
    });

    /** Creates an atomic slot hold using sorted DB locks + risk-based verification assessment. */
    router.post('/v1/holds', expressApiWriteLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const limit = await rateLimiter.CheckAndConsume(`booking:write:${clientIp}`, {
            WindowMs: WRITE_RATE_LIMIT_WINDOW_MS,
            MaxRequests: WRITE_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!limit.Allowed) {
            res.setHeader('Retry-After', String(limit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        if (IsHoneypotTrapPopulated(body['_mj_hp_trap'])) {
            res.status(400).json({ Success: false, ErrorCode: 'BOT_REJECTED', ErrorMessage: 'Request rejected.' });
            return;
        }

        const profile = typeof body['ProfileSlug'] === 'string' ? body['ProfileSlug'].toLowerCase() : '';
        const eventSlug = typeof body['EventSlug'] === 'string' ? body['EventSlug'].toLowerCase() : '';
        const startAtIso = typeof body['StartAtIso'] === 'string' ? body['StartAtIso'] : '';
        const durationMinutes = typeof body['DurationMinutes'] === 'number' ? Math.round(body['DurationMinutes']) : 0;
        const inviteeName = typeof body['InviteeName'] === 'string' ? body['InviteeName'].trim() : '';
        const inviteeEmail = typeof body['InviteeEmail'] === 'string' ? body['InviteeEmail'].trim().slice(0, 255) : '';
        const inviteeTimeZone = typeof body['InviteeTimeZone'] === 'string' ? body['InviteeTimeZone'] : DEFAULT_IANA_TIMEZONE;
        const notes = typeof body['Notes'] === 'string' ? body['Notes'].slice(0, MAX_INVITEE_NOTES_LENGTH) : undefined;

        if (!isValidSlug(profile) || !isValidSlug(eventSlug)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_SLUG', ErrorMessage: 'Invalid profile or event slug.' });
            return;
        }
        if (!Number.isFinite(Date.parse(startAtIso))) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_START', ErrorMessage: 'Invalid StartAtIso.' });
            return;
        }
        if (durationMinutes < MIN_DURATION_MINUTES || durationMinutes > MAX_DURATION_MINUTES) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_DURATION', ErrorMessage: 'Invalid duration.' });
            return;
        }
        if (!inviteeName || inviteeName.length > MAX_INVITEE_NAME_LENGTH || !isValidEmail(inviteeEmail)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_INVITEE', ErrorMessage: 'Valid name and email are required.' });
            return;
        }
        if (!IsValidIanaTimeZone(inviteeTimeZone)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_TIMEZONE', ErrorMessage: 'Invalid IANA timezone.' });
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const eventType = await loadActiveEventType(profile, eventSlug, ctx);
            if (!eventType) {
                res.status(404).json({ Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Event not found.' });
                return;
            }
            // Opus 5.6 C1: Compute real per-IP hold velocity & verify Cloudflare Turnstile when configured (fail-closed -> Elevated OTP if unverified!)
            const nowTs = Date.now();
            const recentList = (ipRecentHoldTimestamps.get(clientIp) ?? []).filter((ts) => nowTs - ts < WRITE_RATE_LIMIT_WINDOW_MS);
            const recentIpCount = recentList.length;
            recentList.push(nowTs);
            ipRecentHoldTimestamps.set(clientIp, recentList);
            let turnstileVerified = false;
            const turnstileToken = typeof body['TurnstileToken'] === 'string' ? body['TurnstileToken'].trim() : '';
            if (turnstileVerifier) {
                const tv = await turnstileVerifier.Verify({ Token: turnstileToken, RemoteIp: clientIp });
                turnstileVerified = Boolean(tv.Valid);
            }
            const bookingSvc = options.CreateBookingService
                ? options.CreateBookingService(ctx.Provider)
                : new BookingTransactionService(ctx.Provider);
            const hold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: eventType.ID,
                    StartAtIso: startAtIso,
                    DurationMinutes: durationMinutes,
                    InviteeName: inviteeName,
                    InviteeEmail: inviteeEmail,
                    InviteeTimeZone: inviteeTimeZone,
                    IntakeAnswers: notes ? { Notes: notes } : undefined,
                    TurnstileVerified: turnstileVerified,
                    RecentRequestsFromIp: recentIpCount,
                },
                ctx.ContextUser,
            );
            if (!hold.Success) {
                const status = hold.ErrorCode === 'SLOT_CONFLICT' ? 409 : hold.ErrorCode === 'CONSENT_REQUIRED' ? 403 : 400;
                const safeMessage =
                    hold.ErrorCode === 'SLOT_CONFLICT'
                        ? 'The selected time slot is no longer available.'
                        : hold.ErrorCode === 'DAILY_CAP_REACHED'
                          ? 'No further bookings are available for this day.'
                          : 'Unable to reserve this time slot.';
                res.status(status).json({
                    Success: false,
                    ErrorCode: hold.ErrorCode,
                    ErrorMessage: safeMessage,
                });
                return;
            }
            // Never expose raw OTP code (`DevOtpCode`) in public HTTP response!
            res.status(201).json({
                Success: true,
                HoldID: hold.BookingID,
                RiskLevel: hold.Risk?.RiskLevel ?? 'Low',
                ApprovalRequired: Boolean(hold.Risk?.RequiresApproval),
                VerificationRequired: Boolean(hold.Risk?.RequiresOtp || hold.Risk?.RequiresApproval),
                HoldExpiresAt: hold.HoldExpiresAtIso ?? null,
            });
        } catch (error) {
            LogError(`[BookingAPI] POST /v1/holds failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Failed to create hold.' });
        }
    });

    /** Verifies a 6-digit email OTP for an Elevated/AlwaysVerify booking hold. */
    router.post('/v1/verify-code', expressApiOtpLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const limit = await rateLimiter.CheckAndConsume(`booking:otp:${clientIp}`, {
            WindowMs: OTP_RATE_LIMIT_WINDOW_MS,
            MaxRequests: OTP_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!limit.Allowed) {
            res.setHeader('Retry-After', String(limit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many verification attempts.' });
            return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        const holdId = typeof body['HoldID'] === 'string' ? body['HoldID'].trim() : '';
        const code = typeof body['Code'] === 'string' ? body['Code'].trim() : '';
        if (!holdId || !/^\d{6}$/.test(code)) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_OTP', ErrorMessage: 'HoldID and 6-digit Code are required.' });
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const bookingSvc = options.CreateBookingService
                ? options.CreateBookingService(ctx.Provider)
                : new BookingTransactionService(ctx.Provider);
            const verified = await bookingSvc.VerifyHoldOtp(holdId, code, ctx.ContextUser);
            res.status(verified.Success ? 200 : 400).json(verified);
        } catch (error) {
            LogError(`[BookingAPI] POST /v1/verify-code failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Verification failed.' });
        }
    });

    /** Confirms a verified or low-risk hold via two-phase booking dispatch. */
    router.post('/v1/bookings', expressApiWriteLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const limit = await rateLimiter.CheckAndConsume(`booking:write:${clientIp}`, {
            WindowMs: WRITE_RATE_LIMIT_WINDOW_MS,
            MaxRequests: WRITE_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!limit.Allowed) {
            res.setHeader('Retry-After', String(limit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }

        const body = (req.body ?? {}) as Record<string, unknown>;
        const holdId = typeof body['HoldID'] === 'string' ? body['HoldID'].trim() : '';
        if (!holdId) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_HOLD', ErrorMessage: 'HoldID is required.' });
            return;
        }

        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const bookingSvc = options.CreateBookingService
                ? options.CreateBookingService(ctx.Provider)
                : new BookingTransactionService(ctx.Provider);
            const confirmed = await bookingSvc.ConfirmPublicHold(holdId, ctx.ContextUser, publicBookingBaseUrl);
            if (!confirmed.Success) {
                const status =
                    confirmed.ErrorCode === 'SLOT_CONFLICT'
                        ? 409
                        : confirmed.ErrorCode === 'VERIFICATION_REQUIRED'
                          ? 403
                          : 400;
                res.status(status).json({
                    Success: false,
                    ErrorCode: confirmed.ErrorCode,
                    ErrorMessage: confirmed.ErrorMessage,
                });
                return;
            }
            const manageUrls = buildManageUrls(apiBaseUrl, publicBookingBaseUrl, confirmed.RescheduleToken, confirmed.CancelToken);
            res.status(200).json({
                Success: true,
                BookingID: confirmed.BookingID,
                Status: confirmed.Status,
                Revision: confirmed.Revision,
                ConferenceURL: confirmed.ConferenceURL ?? null,
                ConferenceStatus: confirmed.ConferenceStatus ?? null,
                IcsContent: confirmed.NeutralIcs ?? null,
                ...manageUrls,
            });
        } catch (error) {
            LogError(`[BookingAPI] POST /v1/bookings failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Booking confirmation failed.' });
        }
    });

    /** Inspects an opaque HMAC-signed single-use capability link without exposing internal host data. */
    router.get('/v1/manage/:token', expressApiReadLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const mLimit = await rateLimiter.CheckAndConsume(`booking:manage:${clientIp}`, {
            WindowMs: READ_RATE_LIMIT_WINDOW_MS,
            MaxRequests: READ_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!mLimit.Allowed) {
            res.setHeader('Retry-After', String(mLimit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }
        const token = typeof req.params['token'] === 'string' ? req.params['token'] : '';
        const verified = VerifySchedulingCapabilityToken(token, { Secret: options.TokenSecret });
        if ('Reason' in verified) {
            res.status(403).json({ Success: false, ErrorCode: 'INVALID_TOKEN', ErrorMessage: verified.Reason });
            return;
        }
        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const booking = await ctx.Provider.GetEntityObject<MJSchedulingBookingEntity>(
                'MJ: Scheduling Bookings',
                ctx.ContextUser,
            );
            if (!(await booking.Load(verified.Claims.BookingID)) || booking.Revision !== verified.Claims.Revision) {
                res.status(403).json({ Success: false, ErrorCode: 'STALE_TOKEN', ErrorMessage: 'This manage link is no longer valid.' });
                return;
            }
            res.status(200).json({
                Success: true,
                Status: booking.Status,
                StartAt: booking.StartAt instanceof Date ? booking.StartAt.toISOString() : String(booking.StartAt),
                EndAt: booking.EndAt instanceof Date ? booking.EndAt.toISOString() : String(booking.EndAt),
                TimeZone: booking.AnchorTimeZone,
                Purpose: verified.Claims.Purpose,
            });
        } catch (error) {
            LogError(`[BookingAPI] GET /v1/manage failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Could not load booking.' });
        }
    });

    /** Single-use HMAC-authenticated reschedule excluding the booking's own event to avoid self-conflict. */
    router.post('/v1/manage/:token/reschedule', expressApiWriteLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const mLimit = await rateLimiter.CheckAndConsume(`booking:write:${clientIp}`, {
            WindowMs: WRITE_RATE_LIMIT_WINDOW_MS,
            MaxRequests: WRITE_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!mLimit.Allowed) {
            res.setHeader('Retry-After', String(mLimit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }
        const token = typeof req.params['token'] === 'string' ? req.params['token'] : '';
        const body = (req.body ?? {}) as Record<string, unknown>;
        const newStartAtIso = typeof body['NewStartAtIso'] === 'string' ? body['NewStartAtIso'] : '';
        const newDurationMinutes = typeof body['NewDurationMinutes'] === 'number' ? Math.round(body['NewDurationMinutes']) : undefined;
        if (!Number.isFinite(Date.parse(newStartAtIso))) {
            res.status(400).json({ Success: false, ErrorCode: 'INVALID_START', ErrorMessage: 'Valid NewStartAtIso is required.' });
            return;
        }
        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const bookingSvc = options.CreateBookingService
                ? options.CreateBookingService(ctx.Provider)
                : new BookingTransactionService(ctx.Provider);
            const result = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: token,
                Operation: 'Reschedule',
                NewStartAtIso: newStartAtIso,
                NewDurationMinutes: newDurationMinutes,
                ContextUser: ctx.ContextUser,
            });
            if (!result.Success) {
                const status = result.ErrorCode === 'VERIFICATION_REQUIRED' ? 403 : result.ErrorCode === 'SLOT_CONFLICT' ? 409 : 400;
                res.status(status).json({ Success: false, ErrorCode: result.ErrorCode, ErrorMessage: result.ErrorMessage });
                return;
            }
            res.status(200).json({
                Success: true,
                BookingID: result.BookingID,
                Status: result.Status,
                Revision: result.Revision,
                ...buildManageUrls(apiBaseUrl, publicBookingBaseUrl, result.RescheduleToken, result.CancelToken),
            });
        } catch (error) {
            LogError(`[BookingAPI] POST /v1/manage/reschedule failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Reschedule failed.' });
        }
    });

    /** Single-use HMAC-authenticated cancellation. */
    router.post('/v1/manage/:token/cancel', expressApiWriteLimiter, async (req: Request, res: Response) => {
        const clientIp = identityResolver.Resolve(req).ClientIp ?? 'unknown';
        const mLimit = await rateLimiter.CheckAndConsume(`booking:write:${clientIp}`, {
            WindowMs: WRITE_RATE_LIMIT_WINDOW_MS,
            MaxRequests: WRITE_RATE_LIMIT_MAX_REQUESTS,
        });
        if (!mLimit.Allowed) {
            res.setHeader('Retry-After', String(mLimit.RetryAfterSeconds));
            res.status(429).json({ Success: false, ErrorCode: 'RATE_LIMITED', ErrorMessage: 'Too many requests.' });
            return;
        }
        const token = typeof req.params['token'] === 'string' ? req.params['token'] : '';
        const body = (req.body ?? {}) as Record<string, unknown>;
        const reason = typeof body['Reason'] === 'string' ? body['Reason'].slice(0, MAX_INVITEE_NOTES_LENGTH) : undefined;
        try {
            const ctx = await resolveBookingContext(options);
            if (!ctx) {
                res.status(503).json({ Success: false, ErrorCode: 'UNAVAILABLE', ErrorMessage: 'Booking service unavailable.' });
                return;
            }
            const bookingSvc = options.CreateBookingService
                ? options.CreateBookingService(ctx.Provider)
                : new BookingTransactionService(ctx.Provider);
            const result = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: token,
                Operation: 'Cancel',
                Reason: reason,
                ContextUser: ctx.ContextUser,
            });
            if (!result.Success) {
                const status = result.ErrorCode === 'VERIFICATION_REQUIRED' ? 403 : 400;
                res.status(status).json({ Success: false, ErrorCode: result.ErrorCode, ErrorMessage: result.ErrorMessage });
                return;
            }
            res.status(200).json({
                Success: true,
                BookingID: result.BookingID,
                Status: result.Status,
            });
        } catch (error) {
            LogError(`[BookingAPI] POST /v1/manage/cancel failed: ${error instanceof Error ? error.message : String(error)}`);
            res.status(500).json({ Success: false, ErrorCode: 'INTERNAL_ERROR', ErrorMessage: 'Cancel failed.' });
        }
    });

    return router;
}
