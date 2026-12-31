import { APP_BASE_HREF } from '@angular/common';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  GroupPublicBookingSlotsByDate,
  IsValidPublicBookingSlug,
  PUBLIC_BOOKING_ENDPOINT_CONFIG,
  PublicBookingGuestComponent,
  ResolvePublicBookingApiBaseUrl,
  SanitizePublicBookingHref,
  type PublicBookingFetchFn,
} from './public-booking-guest.component';

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('PublicBookingGuestComponent (/book/:profileSlug/:eventSlug)', () => {
  it('validates slugs, resolves API URLs cleanly, sanitizes links, and groups slots by date', () => {
    expect(IsValidPublicBookingSlug('claire-dubois')).toBe(true);
    expect(IsValidPublicBookingSlug('test')).toBe(true);
    expect(IsValidPublicBookingSlug('../etc/passwd')).toBe(false);
    expect(IsValidPublicBookingSlug('')).toBe(false);

    expect(
      ResolvePublicBookingApiBaseUrl({
        EndpointConfig: { GRAPHQL_URI: 'http://localhost:4000/' },
      }),
    ).toBe('http://localhost:4000/booking');

    expect(
      ResolvePublicBookingApiBaseUrl({
        EndpointConfig: {
          GRAPHQL_URI: 'https://app.example.com/api/graphql',
          MJAPI_URI: 'https://app.example.com/api/',
        },
      }),
    ).toBe('https://app.example.com/api/booking');

    expect(
      ResolvePublicBookingApiBaseUrl({
        EndpointConfig: {
          GRAPHQL_URI: 'https://app.example.com/api/graphql',
          BOOKING_API_URL: 'https://app.example.com/api/booking',
        },
      }),
    ).toBe('https://app.example.com/api/booking');

    expect(
      ResolvePublicBookingApiBaseUrl({
        EndpointConfig: { GRAPHQL_URI: 'https://app.example.com/gql' },
      }),
    ).toBe('https://app.example.com/booking');

    expect(SanitizePublicBookingHref('https://meet.example.com/room-1')).toBe('https://meet.example.com/room-1');
    expect(SanitizePublicBookingHref('/book/manage/tok123')).toBe('/book/manage/tok123');
    expect(SanitizePublicBookingHref('javascript:alert(1)')).toBeNull();
    expect(SanitizePublicBookingHref('//evil.example.com/phish')).toBeNull();
    expect(SanitizePublicBookingHref('/\\evil.example.com/phish')).toBeNull();

    const groups = GroupPublicBookingSlotsByDate([
      {
        StartAt: '2026-07-16T15:00:00.000Z',
        EndAt: '2026-07-16T15:30:00.000Z',
        LocalStart: '2026-07-16T10:00:00',
        LocalDate: '2026-07-16',
        TimeZone: 'America/Chicago',
      },
      {
        StartAt: '2026-07-15T14:00:00.000Z',
        EndAt: '2026-07-15T14:30:00.000Z',
        LocalStart: '2026-07-15T09:00:00',
        LocalDate: '2026-07-15',
        TimeZone: 'America/Chicago',
      },
    ]);
    expect(groups.map((g) => g.LocalDate)).toEqual(['2026-07-15', '2026-07-16']);
  });

  it('loads a valid published booking link and privacy-stripped slots anonymously (credentials: omit), then books a slot', async () => {
    const paramSubject = new BehaviorSubject(
      convertToParamMap({ profileSlug: 'claire-dubois', eventSlug: 'test' }),
    );
    const fetchSpy = vi.fn<PublicBookingFetchFn>(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('omit');
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBeNull();

      if (url.includes('/v1/event/claire-dubois/test')) {
        return jsonResponse({
          Success: true,
          Event: {
            EventTypeID: 'et-1',
            ProfileSlug: 'claire-dubois',
            EventSlug: 'test',
            Name: 'Intro Meeting with Claire',
            Description: 'Quick 30-minute intro chat.',
            HostMode: 'OneOnOne',
            AllowedDurationsMinutes: [15, 30],
            DefaultDurationMinutes: 30,
            DefaultTimeZone: 'America/Chicago',
            MinimumNoticeMinutes: 60,
            RollingHorizonDays: 14,
            VerificationPolicy: 'RiskBased',
            LocationMode: 'AutoConference',
            LinkedFormID: null,
          },
        });
      }
      if (url.includes('/v1/slots?')) {
        return jsonResponse({
          Success: true,
          Slots: [
            {
              StartAt: '2026-07-15T15:00:00.000Z',
              EndAt: '2026-07-15T15:30:00.000Z',
              LocalStart: '2026-07-15T10:00:00',
              LocalDate: '2026-07-15',
              TimeZone: 'America/Chicago',
            },
          ],
        });
      }
      if (url.includes('/v1/holds')) {
        return jsonResponse(
          {
            Success: true,
            HoldID: 'hold-123',
            VerificationRequired: false,
            ApprovalRequired: false,
          },
          201,
        );
      }
      if (url.includes('/v1/bookings')) {
        return jsonResponse({
          Success: true,
          BookingID: 'bk-999',
          Status: 'Confirmed',
          Revision: 1,
          ConferenceURL: 'https://meet.example.com/claire-test',
          RescheduleURL: '/book/manage/resched-tok',
          CancelURL: '/book/manage/cancel-tok',
        });
      }
      return jsonResponse({ Success: false }, 404);
    });

    const fixture = RenderComponentFixture(PublicBookingGuestComponent, {
      inputs: { FetchFn: fetchSpy },
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: paramSubject.asObservable() } },
        { provide: PUBLIC_BOOKING_ENDPOINT_CONFIG, useValue: { GRAPHQL_URI: 'http://localhost:4000/' } },
        { provide: APP_BASE_HREF, useValue: '/' },
      ],
    });

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="public-booking-shell"]')).toBeTruthy();
    expect(el.querySelector('[data-testid="public-booking-event-title"]')?.textContent).toContain(
      'Intro Meeting with Claire',
    );
    expect(el.querySelector('[data-testid="public-booking-slug"]')?.textContent).toContain(
      '/book/claire-dubois/test',
    );

    const slotBtn = el.querySelector('[data-testid="public-booking-slot-btn"]') as HTMLButtonElement;
    expect(slotBtn).toBeTruthy();
    slotBtn.click();
    fixture.detectChanges();

    fixture.componentInstance.InviteeName = 'Amith Nagarajan';
    fixture.componentInstance.InviteeEmail = 'amith@example.com';
    fixture.detectChanges();

    await fixture.componentInstance.SubmitBooking();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="public-booking-confirmed"]')).toBeTruthy();
    expect(el.textContent).toContain('Intro Meeting with Claire');
    expect(el.querySelector('a[href="https://meet.example.com/claire-test"]')).toBeTruthy();

    fixture.destroy();
  });

  it('renders a clean unavailable state for paused or nonexistent booking links (404)', async () => {
    const paramSubject = new BehaviorSubject(
      convertToParamMap({ profileSlug: 'claire-dubois', eventSlug: 'paused-link' }),
    );
    const fetchSpy = vi.fn<PublicBookingFetchFn>(async () =>
      jsonResponse({ Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Event not found.' }, 404),
    );

    const fixture = RenderComponentFixture(PublicBookingGuestComponent, {
      inputs: { FetchFn: fetchSpy, ApiBaseUrl: 'http://localhost:4000/booking' },
      providers: [{ provide: ActivatedRoute, useValue: { paramMap: paramSubject.asObservable() } }],
    });

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="public-booking-unavailable"]')).toBeTruthy();
    expect(el.textContent).toContain('Booking Link Unavailable');
    expect(el.querySelector('[data-testid="public-booking-shell"]')).toBeNull();

    fixture.destroy();
  });

  it('rejects malformed slugs locally without making network requests', async () => {
    const paramSubject = new BehaviorSubject(
      convertToParamMap({ profileSlug: "claire'OR'1'='1", eventSlug: 'test' }),
    );
    const fetchSpy = vi.fn<PublicBookingFetchFn>();

    const fixture = RenderComponentFixture(PublicBookingGuestComponent, {
      inputs: { FetchFn: fetchSpy, ApiBaseUrl: 'http://localhost:4000/booking' },
      providers: [{ provide: ActivatedRoute, useValue: { paramMap: paramSubject.asObservable() } }],
    });

    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="public-booking-unavailable"]')).toBeTruthy();

    fixture.destroy();
  });

  it('supports Elevated risk OTP verification flow before confirming booking', async () => {
    const paramSubject = new BehaviorSubject(
      convertToParamMap({ profileSlug: 'claire-dubois', eventSlug: 'test' }),
    );
    const fetchSpy = vi.fn<PublicBookingFetchFn>(async (input) => {
      const url = String(input);
      if (url.includes('/v1/event/')) {
        return jsonResponse({
          Success: true,
          Event: {
            EventTypeID: 'et-otp',
            ProfileSlug: 'claire-dubois',
            EventSlug: 'test',
            Name: 'Verified Intro',
            Description: null,
            HostMode: 'RoundRobin',
            AllowedDurationsMinutes: [30],
            DefaultDurationMinutes: 30,
            DefaultTimeZone: 'America/Chicago',
            MinimumNoticeMinutes: 30,
            RollingHorizonDays: 14,
            VerificationPolicy: 'AlwaysVerify',
            LocationMode: 'MJMeet',
            LinkedFormID: null,
          },
        });
      }
      if (url.includes('/v1/slots?')) {
        return jsonResponse({
          Success: true,
          Slots: [
            {
              StartAt: '2026-07-15T15:00:00.000Z',
              EndAt: '2026-07-15T15:30:00.000Z',
              LocalStart: '2026-07-15T10:00:00',
              LocalDate: '2026-07-15',
              TimeZone: 'America/Chicago',
            },
          ],
        });
      }
      if (url.includes('/v1/holds')) {
        return jsonResponse({ Success: true, HoldID: 'hold-otp', VerificationRequired: true, ApprovalRequired: false }, 201);
      }
      if (url.includes('/v1/verify-code')) {
        return jsonResponse({ Success: true });
      }
      if (url.includes('/v1/bookings')) {
        return jsonResponse({ Success: true, BookingID: 'bk-otp', Status: 'Confirmed', Revision: 1 });
      }
      return jsonResponse({ Success: false }, 404);
    });

    const fixture = RenderComponentFixture(PublicBookingGuestComponent, {
      inputs: { FetchFn: fetchSpy, ApiBaseUrl: 'http://localhost:4000/booking' },
      providers: [{ provide: ActivatedRoute, useValue: { paramMap: paramSubject.asObservable() } }],
    });

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-testid="public-booking-slot-btn"]') as HTMLButtonElement).click();
    fixture.componentInstance.InviteeName = 'Jordan Lee';
    fixture.componentInstance.InviteeEmail = 'jordan@gmail.com';
    await fixture.componentInstance.SubmitBooking();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="public-booking-otp-card"]')).toBeTruthy();

    fixture.componentInstance.OtpCode = '654321';
    await fixture.componentInstance.VerifyOtpAndConfirm();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="public-booking-confirmed"]')).toBeTruthy();
    fixture.destroy();
  });

  it('H1: approval-required bookings verify email OTP first, then transition to pending-approval without calling /v1/bookings', async () => {
    const paramSubject = new BehaviorSubject(
      convertToParamMap({ profileSlug: 'claire-dubois', eventSlug: 'approval-only' }),
    );
    const calledUrls: string[] = [];
    const fetchSpy = vi.fn<PublicBookingFetchFn>(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/v1/event/')) {
        return jsonResponse({
          Success: true,
          Event: {
            EventTypeID: 'et-approval',
            ProfileSlug: 'claire-dubois',
            EventSlug: 'approval-only',
            Name: 'Executive Review (Approval Required)',
            Description: null,
            HostMode: 'OneOnOne',
            AllowedDurationsMinutes: [30],
            DefaultDurationMinutes: 30,
            DefaultTimeZone: 'America/Chicago',
            MinimumNoticeMinutes: 60,
            RollingHorizonDays: 14,
            VerificationPolicy: 'RequestOnly',
            LocationMode: 'Teams',
            LinkedFormID: null,
          },
        });
      }
      if (url.includes('/v1/slots?')) {
        return jsonResponse({
          Success: true,
          Slots: [
            {
              StartAt: '2026-07-15T15:00:00.000Z',
              EndAt: '2026-07-15T15:30:00.000Z',
              LocalStart: '2026-07-15T10:00:00',
              LocalDate: '2026-07-15',
              TimeZone: 'America/Chicago',
            },
          ],
        });
      }
      if (url.includes('/v1/holds')) {
        return jsonResponse(
          {
            Success: true,
            HoldID: 'hold-approval',
            VerificationRequired: true,
            ApprovalRequired: true,
          },
          201,
        );
      }
      if (url.includes('/v1/verify-code')) {
        return jsonResponse({ Success: true, ApprovalRequired: true });
      }
      return jsonResponse({ Success: false }, 500);
    });

    const fixture = RenderComponentFixture(PublicBookingGuestComponent, {
      inputs: { FetchFn: fetchSpy, ApiBaseUrl: 'http://localhost:4000/booking' },
      providers: [{ provide: ActivatedRoute, useValue: { paramMap: paramSubject.asObservable() } }],
    });

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-testid="public-booking-slot-btn"]') as HTMLButtonElement).click();
    fixture.componentInstance.InviteeName = 'Sam Rivera';
    fixture.componentInstance.InviteeEmail = 'sam@example.com';
    await fixture.componentInstance.SubmitBooking();
    fixture.detectChanges();

    // Must require OTP verification FIRST before pending-approval
    expect(el.querySelector('[data-testid="public-booking-otp-card"]')).toBeTruthy();
    expect(el.querySelector('[data-testid="public-booking-pending-approval"]')).toBeNull();

    fixture.componentInstance.OtpCode = '123456';
    await fixture.componentInstance.VerifyOtpAndConfirm();
    fixture.detectChanges();

    // After OTP verification succeeds with ApprovalRequired, show pending-approval and NEVER call /v1/bookings
    expect(el.querySelector('[data-testid="public-booking-pending-approval"]')).toBeTruthy();
    expect(calledUrls.some((u) => u.includes('/v1/verify-code'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('/v1/bookings'))).toBe(false);

    fixture.destroy();
  });
});
