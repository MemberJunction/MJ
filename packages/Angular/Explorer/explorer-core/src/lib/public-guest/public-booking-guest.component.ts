import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  InjectionToken,
  Input,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { APP_BASE_HREF, CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { type Subscription } from 'rxjs';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Runtime endpoint configuration provided to the standalone public booking page outside Explorer shell. */
export interface PublicBookingEndpointConfig {
  /** Absolute or relative GraphQL endpoint URL (matching `MJ_ENVIRONMENT.GRAPHQL_URI`). */
  GRAPHQL_URI?: string;
  /** Optional explicit MJAPI root URL (matching `MJ_ENVIRONMENT.MJAPI_URI`). */
  MJAPI_URI?: string;
  /** Optional explicit booking API root URL (e.g. `https://api.example.com/booking`). */
  BOOKING_API_URL?: string;
}

/** Angular DI token supplying Explorer's runtime API endpoints to `/book/:profileSlug/:eventSlug`. */
export const PUBLIC_BOOKING_ENDPOINT_CONFIG = new InjectionToken<PublicBookingEndpointConfig>(
  'PUBLIC_BOOKING_ENDPOINT_CONFIG',
);

/** Zero-leak public event metadata returned by `GET /booking/v1/event/:profile/:event`. */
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

/** Zero-leak public slot projection returned by `GET /booking/v1/slots`. */
export interface PublicBookingSlotView {
  StartAt: string;
  EndAt: string;
  LocalStart: string;
  LocalDate: string;
  TimeZone: string;
}

/** Slots grouped by viewer-local calendar date (`YYYY-MM-DD`). */
export interface PublicBookingDateGroup {
  LocalDate: string;
  DateLabel: string;
  Slots: PublicBookingSlotView[];
}

/** Confirmed booking receipt returned by `POST /booking/v1/bookings`. */
export interface PublicBookingConfirmation {
  BookingID: string;
  Status: string;
  Revision: number;
  ConferenceURL: string | null;
  IcsContent: string | null;
  RescheduleURL: string | null;
  CancelURL: string | null;
}

/** Manage link summary returned by `GET /booking/v1/manage/:token`. */
export interface PublicBookingManageState {
  Status: string;
  StartAt: string;
  EndAt: string;
  TimeZone: string;
  Purpose: string;
}

/** UI phases of the standalone public booking page. */
export type PublicBookingPhase =
  | 'loading'
  | 'unavailable'
  | 'error'
  | 'ready'
  | 'verify-otp'
  | 'pending-approval'
  | 'confirmed'
  | 'manage';

/** Fetch implementation signature accepted for deterministic testing. */
export type PublicBookingFetchFn = typeof fetch;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_CODE_PATTERN = /^\d{6}$/;
const DEFAULT_TIMEZONE = 'America/Chicago';
const DEFAULT_SLOT_HORIZON_DAYS = 14; // Two-week initial availability horizon
const MAX_SLOT_HORIZON_DAYS = 60; // Mirrors BookingEdgeRouter's 60-day maximum slot window
const REQUEST_TIMEOUT_MS = 15_000; // Upper bound on public booking HTTP requests
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Milliseconds in one 24-hour calendar day

const COMMON_TIMEZONES: readonly string[] = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'UTC',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Australia/Sydney',
];

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end--;
  }
  return value.slice(0, end);
}

/** Validates a booking profile or event URL slug (lowercase alphanumeric + hyphens, max 64 chars). */
export function IsValidPublicBookingSlug(slug: string | null | undefined): slug is string {
  return typeof slug === 'string' && SLUG_PATTERN.test(slug.trim().toLowerCase());
}

/** Resolves the public `/booking` API root URL from explicit input or Explorer environment config. */
export function ResolvePublicBookingApiBaseUrl(options: {
  ExplicitApiBaseUrl?: string | null;
  EndpointConfig?: PublicBookingEndpointConfig | null;
  Origin?: string | null;
}): string {
  const explicit = options.ExplicitApiBaseUrl?.trim();
  if (explicit) {
    return trimTrailingSlashes(explicit);
  }
  const configuredBooking = options.EndpointConfig?.BOOKING_API_URL?.trim();
  if (configuredBooking) {
    return trimTrailingSlashes(configuredBooking);
  }
  const configuredMjApi = options.EndpointConfig?.MJAPI_URI?.trim();
  if (configuredMjApi) {
    return `${trimTrailingSlashes(configuredMjApi)}/booking`;
  }
  const configuredGraphql = options.EndpointConfig?.GRAPHQL_URI?.trim();
  if (configuredGraphql) {
    try {
      const baseOrigin = options.Origin?.trim() || 'http://localhost';
      const parsed = new URL(configuredGraphql, baseOrigin);
      // Match Explorer's origin-relative MJAPI resolution (`new URL('/booking', GRAPHQL_URI)`);
      // never derive API root by stripping `/graphql` (use `MJAPI_URI` for subpath deployments).
      return `${parsed.origin}/booking`;
    } catch {
      // Fall through to origin fallback
    }
  }
  const origin = options.Origin?.trim();
  if (origin) {
    return `${trimTrailingSlashes(origin)}/booking`;
  }
  return '/booking';
}

/** Formats a scheduling host mode enum into visitor-facing copy. */
export function FormatPublicBookingHostMode(hostMode: string): string {
  switch (hostMode) {
    case 'Collective':
      return 'Collective Panel';
    case 'RoundRobin':
      return 'Team Round-Robin';
    default:
      return 'One-on-One';
  }
}

/** Formats a scheduling location mode enum into visitor-facing copy. */
export function FormatPublicBookingLocationMode(locationMode: string): string {
  switch (locationMode) {
    case 'Teams':
      return 'Microsoft Teams';
    case 'GoogleMeet':
      return 'Google Meet';
    case 'MJMeet':
      return 'MJ Meet Video';
    case 'InPerson':
      return 'In Person';
    case 'Phone':
      return 'Phone Call';
    case 'Custom':
      return 'Custom Location';
    default:
      return 'Video Conference';
  }
}

/** Validates that an external/navigation link uses an explicit safe scheme (`http:`, `https:`, or safe relative `/`). */
export function SanitizePublicBookingHref(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

/** Formats a `YYYY-MM-DD` date string into a human-friendly label (e.g. `Wed, Jul 15`). */
export function FormatPublicBookingDateLabel(localDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) {
    return localDate;
  }
  const utcDate = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(utcDate);
  } catch {
    return localDate;
  }
}

/** Formats a slot's start timestamp in the requested IANA timezone (e.g. `10:00 AM`). */
export function FormatPublicBookingSlotTime(slot: PublicBookingSlotView): string {
  const parsedMs = Date.parse(slot.StartAt);
  if (Number.isFinite(parsedMs)) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: slot.TimeZone || DEFAULT_TIMEZONE,
      }).format(new Date(parsedMs));
    } catch {
      // Fall back to LocalStart slice below
    }
  }
  return slot.LocalStart.slice(11, 16) || slot.LocalStart;
}

/** Groups strictly privacy-stripped slots by `LocalDate` in chronological order. */
export function GroupPublicBookingSlotsByDate(
  slots: readonly PublicBookingSlotView[],
): PublicBookingDateGroup[] {
  const map = new Map<string, PublicBookingSlotView[]>();
  for (const slot of slots) {
    if (!slot || typeof slot.StartAt !== 'string' || typeof slot.LocalDate !== 'string') {
      continue;
    }
    const cleanSlot: PublicBookingSlotView = {
      StartAt: slot.StartAt,
      EndAt: slot.EndAt,
      LocalStart: slot.LocalStart,
      LocalDate: slot.LocalDate,
      TimeZone: slot.TimeZone,
    };
    const bucket = map.get(cleanSlot.LocalDate);
    if (bucket) {
      bucket.push(cleanSlot);
    } else {
      map.set(cleanSlot.LocalDate, [cleanSlot]);
    }
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([localDate, dateSlots]) => ({
      LocalDate: localDate,
      DateLabel: FormatPublicBookingDateLabel(localDate),
      Slots: dateSlots.sort((a, b) => a.StartAt.localeCompare(b.StartAt)),
    }));
}

function detectViewerTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim().length > 0) {
      return tz;
    }
  } catch {
    // Non-browser runtimes may omit resolvedOptions().timeZone
  }
  return DEFAULT_TIMEZONE;
}

interface BookingEventApiResponse {
  Success?: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  Event?: PublicBookingEventMetadata;
}

interface BookingSlotsApiResponse {
  Success?: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  Slots?: PublicBookingSlotView[];
}

interface BookingHoldApiResponse {
  Success?: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  HoldID?: string;
  ApprovalRequired?: boolean;
  VerificationRequired?: boolean;
}

interface BookingConfirmApiResponse {
  Success?: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  BookingID?: string;
  Status?: string;
  Revision?: number;
  ConferenceURL?: string | null;
  IcsContent?: string | null;
  RescheduleURL?: string | null;
  CancelURL?: string | null;
}

interface BookingManageApiResponse {
  Success?: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  Status?: string;
  StartAt?: string;
  EndAt?: string;
  TimeZone?: string;
  Purpose?: string;
  Revision?: number;
  RescheduleURL?: string;
}

/**
 * Standalone public booking page mounted at `/book/:profileSlug/:eventSlug` and `/book/manage/:token`.
 *
 * Works identically for anonymous external visitors and already-signed-in MJ users without booting
 * Explorer chrome or requiring login. All requests use `credentials: 'omit'` against MJServer's
 * zero-leak `/booking/v1/*` endpoints (published booking links and privacy-stripped busy slots only).
 */
@Component({
  selector: 'mj-public-booking-guest',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective],
  template: `
    <div class="mj-pub-book" data-testid="public-booking-guest-page">
      <header class="mj-pub-book__header">
        <div class="mj-pub-book__brand">
          <span class="mj-pub-book__badge">
            <i class="fa-regular fa-calendar-check" aria-hidden="true"></i>
            Public Booking
          </span>
          @if (EventMetadata) {
            <span class="mj-pub-book__slug" data-testid="public-booking-slug">
              /book/{{ EventMetadata.ProfileSlug }}/{{ EventMetadata.EventSlug }}
            </span>
          }
        </div>
        <a class="mj-pub-book__signin" [href]="SignInUrl" data-testid="public-booking-signin-link">
          <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i>
          Sign In
        </a>
      </header>

      <main class="mj-pub-book__main">
        @switch (Phase) {
          @case ('loading') {
            <section class="mj-pub-book__card mj-pub-book__card--centered" role="status" aria-live="polite" data-testid="public-booking-loading">
              <i class="fa-solid fa-spinner fa-spin mj-pub-book__spinner" aria-hidden="true"></i>
              <h1 class="mj-pub-book__title">Loading booking page&hellip;</h1>
              <p class="mj-pub-book__subtitle">Checking live availability.</p>
            </section>
          }

          @case ('unavailable') {
            <section class="mj-pub-book__card mj-pub-book__card--centered" role="status" data-testid="public-booking-unavailable">
              <div class="mj-pub-book__status-icon mj-pub-book__status-icon--muted">
                <i class="fa-solid fa-calendar-xmark" aria-hidden="true"></i>
              </div>
              <h1 class="mj-pub-book__title">Booking Link Unavailable</h1>
              <p class="mj-pub-book__subtitle">{{ ErrorMessage }}</p>
              <a class="mj-pub-book__action-link" [href]="SignInUrl">Return to Sign In</a>
            </section>
          }

          @case ('error') {
            <section class="mj-pub-book__card mj-pub-book__card--centered" role="alert" data-testid="public-booking-error">
              <div class="mj-pub-book__status-icon mj-pub-book__status-icon--error">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
              </div>
              <h1 class="mj-pub-book__title">Unable to Load Booking Page</h1>
              <p class="mj-pub-book__subtitle">{{ ErrorMessage }}</p>
              <div class="mj-pub-book__actions">
                <button mjButton type="button" Variant="primary" Size="sm" data-testid="public-booking-retry-btn" (click)="LoadBookingPage()">
                  Try Again
                </button>
              </div>
            </section>
          }

          @case ('ready') {
            @if (EventMetadata) {
              <section class="mj-pub-book__shell" data-testid="public-booking-shell">
                <aside class="mj-pub-book__sidebar">
                  <div class="mj-pub-book__eyebrow">{{ FormatHostMode(EventMetadata.HostMode) }}</div>
                  <h1 class="mj-pub-book__event-title" data-testid="public-booking-event-title">{{ EventMetadata.Name }}</h1>
                  @if (EventMetadata.Description) {
                    <p class="mj-pub-book__event-desc" data-testid="public-booking-event-desc">{{ EventMetadata.Description }}</p>
                  }

                  <div class="mj-pub-book__meta">
                    <div class="mj-pub-book__meta-item">
                      <i class="fa-regular fa-clock" aria-hidden="true"></i>
                      <span>{{ SelectedDurationMinutes }} minutes</span>
                    </div>
                    <div class="mj-pub-book__meta-item">
                      <i class="fa-solid fa-video" aria-hidden="true"></i>
                      <span>{{ FormatLocationMode(EventMetadata.LocationMode) }}</span>
                    </div>
                    @if (EventMetadata.MinimumNoticeMinutes > 0) {
                      <div class="mj-pub-book__meta-item">
                        <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                        <span>{{ MinimumNoticeLabel }}</span>
                      </div>
                    }
                  </div>

                  @if (EventMetadata.AllowedDurationsMinutes.length > 1) {
                    <div class="mj-pub-book__section">
                      <div class="mj-pub-book__label">Duration</div>
                      <div class="mj-pub-book__pill-row" role="group" aria-label="Select meeting duration">
                        @for (duration of EventMetadata.AllowedDurationsMinutes; track duration) {
                          <button
                            type="button"
                            class="mj-pub-book__pill"
                            [class.mj-pub-book__pill--active]="SelectedDurationMinutes === duration"
                            [attr.aria-pressed]="SelectedDurationMinutes === duration"
                            [attr.data-testid]="'public-booking-duration-' + duration"
                            (click)="SelectDuration(duration)"
                          >
                            {{ duration }} min
                          </button>
                        }
                      </div>
                    </div>
                  }

                  <div class="mj-pub-book__section">
                    <label class="mj-pub-book__field">
                      <span class="mj-pub-book__label">Time Zone</span>
                      <select
                        class="mj-pub-book__select"
                        data-testid="public-booking-tz-select"
                        [ngModel]="SelectedTimeZone"
                        (ngModelChange)="OnTimeZoneChanged($event)"
                      >
                        @for (tz of AvailableTimeZones; track tz) {
                          <option [value]="tz">{{ tz }}</option>
                        }
                      </select>
                    </label>
                  </div>
                </aside>

                <div class="mj-pub-book__workspace">
                  <div class="mj-pub-book__step">
                    <h2 class="mj-pub-book__section-title">Select a Date &amp; Time</h2>
                    @if (IsLoadingSlots) {
                      <div class="mj-pub-book__inline-status" role="status" aria-live="polite" data-testid="public-booking-slots-loading">
                        <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                        Loading available times&hellip;
                      </div>
                    } @else if (SlotsError) {
                      <div class="mj-pub-book__inline-error" role="alert" data-testid="public-booking-slots-error">
                        <span>{{ SlotsError }}</span>
                        <button mjButton type="button" Variant="outline" Size="sm" (click)="LoadSlots()">Retry</button>
                      </div>
                    } @else if (DateGroups.length === 0) {
                      <div class="mj-pub-book__empty-slots" data-testid="public-booking-no-slots">
                        <i class="fa-regular fa-calendar" aria-hidden="true"></i>
                        <p>No available times in the next {{ SlotHorizonDays }} days for this duration.</p>
                      </div>
                    } @else {
                      <div class="mj-pub-book__date-strip" role="listbox" aria-label="Available dates" data-testid="public-booking-date-strip">
                        @for (group of DateGroups; track group.LocalDate) {
                          <button
                            type="button"
                            class="mj-pub-book__date-btn"
                            [class.mj-pub-book__date-btn--active]="SelectedDate === group.LocalDate"
                            [attr.aria-selected]="SelectedDate === group.LocalDate"
                            [attr.data-testid]="'public-booking-date-' + group.LocalDate"
                            (click)="SelectDate(group.LocalDate)"
                          >
                            <span class="mj-pub-book__date-label">{{ group.DateLabel }}</span>
                            <span class="mj-pub-book__date-count">{{ group.Slots.length }} open</span>
                          </button>
                        }
                      </div>

                      <div class="mj-pub-book__slots-grid" data-testid="public-booking-slots-grid">
                        @for (slot of ActiveDateSlots; track slot.StartAt) {
                          <button
                            type="button"
                            class="mj-pub-book__slot-btn"
                            [class.mj-pub-book__slot-btn--selected]="SelectedSlot?.StartAt === slot.StartAt"
                            [attr.aria-pressed]="SelectedSlot?.StartAt === slot.StartAt"
                            data-testid="public-booking-slot-btn"
                            (click)="SelectSlot(slot)"
                          >
                            {{ FormatSlotTime(slot) }}
                          </button>
                        }
                      </div>
                    }
                  </div>

                  <form class="mj-pub-book__form" (ngSubmit)="SubmitBooking()" data-testid="public-booking-form">
                    <h2 class="mj-pub-book__section-title">Your Details</h2>

                    @if (FormError) {
                      <div class="mj-pub-book__inline-error" role="alert" data-testid="public-booking-form-error">
                        {{ FormError }}
                      </div>
                    }

                    <div class="mj-pub-book__field-grid">
                      <label class="mj-pub-book__field">
                        <span class="mj-pub-book__label">Full Name</span>
                        <input
                          type="text"
                          name="inviteeName"
                          class="mj-pub-book__input"
                          data-testid="public-booking-name-input"
                          placeholder="Your name"
                          autocomplete="name"
                          [(ngModel)]="InviteeName"
                        />
                      </label>

                      <label class="mj-pub-book__field">
                        <span class="mj-pub-book__label">Email Address</span>
                        <input
                          type="email"
                          name="inviteeEmail"
                          class="mj-pub-book__input"
                          data-testid="public-booking-email-input"
                          placeholder="you@example.com"
                          autocomplete="email"
                          [(ngModel)]="InviteeEmail"
                        />
                      </label>
                    </div>

                    <label class="mj-pub-book__field">
                      <span class="mj-pub-book__label">Notes (optional)</span>
                      <textarea
                        name="inviteeNotes"
                        rows="3"
                        class="mj-pub-book__textarea"
                        data-testid="public-booking-notes-input"
                        placeholder="Share any context or agenda items for this meeting."
                        [(ngModel)]="InviteeNotes"
                      ></textarea>
                    </label>

                    <!-- Honeypot trap: stays hidden from humans and screen readers -->
                    <input
                      type="text"
                      name="_mj_hp_trap"
                      tabindex="-1"
                      autocomplete="off"
                      aria-hidden="true"
                      class="mj-pub-book__honeypot"
                      [(ngModel)]="HoneypotValue"
                    />

                    <div class="mj-pub-book__actions">
                      <button
                        mjButton
                        type="submit"
                        Variant="primary"
                        data-testid="public-booking-submit-btn"
                        [disabled]="IsSubmitting || !SelectedSlot"
                      >
                        {{ IsSubmitting ? 'Booking…' : 'Confirm Booking' }}
                      </button>
                    </div>
                  </form>
                </div>
              </section>
            }
          }

          @case ('verify-otp') {
            <section class="mj-pub-book__card" data-testid="public-booking-otp-card">
              <h1 class="mj-pub-book__title">Verify Your Email</h1>
              <p class="mj-pub-book__subtitle">
                Enter the 6-digit verification code sent to <strong>{{ InviteeEmail }}</strong> to complete your booking.
              </p>

              @if (FormError) {
                <div class="mj-pub-book__inline-error" role="alert" data-testid="public-booking-otp-error">
                  {{ FormError }}
                </div>
              }

              <label class="mj-pub-book__field">
                <span class="mj-pub-book__label">6-Digit Code</span>
                <input
                  type="text"
                  inputmode="numeric"
                  maxlength="6"
                  class="mj-pub-book__input"
                  data-testid="public-booking-otp-input"
                  placeholder="123456"
                  [(ngModel)]="OtpCode"
                />
              </label>

              <div class="mj-pub-book__actions">
                <button mjButton type="button" Variant="primary" data-testid="public-booking-otp-submit-btn" [disabled]="IsSubmitting" (click)="VerifyOtpAndConfirm()">
                  {{ IsSubmitting ? 'Verifying…' : 'Verify & Confirm' }}
                </button>
                <button mjButton type="button" Variant="outline" (click)="ResetToReady()">
                  Back
                </button>
              </div>
            </section>
          }

          @case ('pending-approval') {
            <section class="mj-pub-book__card mj-pub-book__card--centered" data-testid="public-booking-pending-approval">
              <div class="mj-pub-book__status-icon mj-pub-book__status-icon--info">
                <i class="fa-regular fa-clock" aria-hidden="true"></i>
              </div>
              <h1 class="mj-pub-book__title">Booking Request Submitted</h1>
              <p class="mj-pub-book__subtitle">
                Your request for <strong>{{ EventMetadata?.Name }}</strong> has been sent to the host for approval.
                You will receive a confirmation email once approved.
              </p>
            </section>
          }

          @case ('confirmed') {
            <section class="mj-pub-book__card mj-pub-book__card--centered" data-testid="public-booking-confirmed">
              <div class="mj-pub-book__status-icon mj-pub-book__status-icon--success">
                <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
              </div>
              <h1 class="mj-pub-book__title">You&rsquo;re Booked!</h1>
              @if (EventMetadata && SelectedSlot) {
                <p class="mj-pub-book__subtitle">
                  <strong>{{ EventMetadata.Name }}</strong> &middot;
                  {{ FormatDateLabel(SelectedSlot.LocalDate) }} at {{ FormatSlotTime(SelectedSlot) }}
                  ({{ SelectedSlot.TimeZone }})
                </p>
              }
              @if (Confirmation) {
                <div class="mj-pub-book__receipt-links">
                  @if (Confirmation.ConferenceURL) {
                    <a class="mj-pub-book__action-link" [href]="Confirmation.ConferenceURL" target="_blank" rel="noopener noreferrer">
                      Join Video Link
                    </a>
                  }
                  @if (Confirmation.IcsContent) {
                    <button mjButton type="button" Variant="outline" Size="sm" (click)="DownloadIcs()">
                      Download .ics
                    </button>
                  }
                  @if (Confirmation.RescheduleURL) {
                    <a class="mj-pub-book__action-link" [href]="Confirmation.RescheduleURL">Reschedule</a>
                  }
                  @if (Confirmation.CancelURL) {
                    <a class="mj-pub-book__action-link" [href]="Confirmation.CancelURL">Cancel</a>
                  }
                </div>
              }
            </section>
          }

          @case ('manage') {
            <section class="mj-pub-book__card" data-testid="public-booking-manage-card">
              <h1 class="mj-pub-book__title">Manage Your Booking</h1>
              @if (ManageState) {
                <p class="mj-pub-book__subtitle">
                  Status: <strong>{{ ManageState.Status }}</strong> &middot;
                  {{ FormatManageStart(ManageState) }} ({{ ManageState.TimeZone }})
                </p>
              }
              @if (ManageFeedback) {
                <div class="mj-pub-book__inline-status" role="status" aria-live="polite" data-testid="public-booking-manage-status">
                  {{ ManageFeedback }}
                </div>
              }
              @if (FormError) {
                <div class="mj-pub-book__inline-error" role="alert" data-testid="public-booking-manage-error">
                  {{ FormError }}
                </div>
              }
              @if (CanRescheduleManaged) {
                <label class="mj-pub-book__field">
                  <span class="mj-pub-book__label">New Start Time</span>
                  <input
                    type="datetime-local"
                    class="mj-pub-book__input"
                    data-testid="public-booking-manage-reschedule-input"
                    [(ngModel)]="ManageRescheduleLocal"
                  />
                </label>
              }
              <div class="mj-pub-book__actions">
                @if (CanRescheduleManaged) {
                  <button
                    mjButton
                    type="button"
                    Variant="primary"
                    Size="sm"
                    data-testid="public-booking-manage-reschedule-btn"
                    [disabled]="IsSubmitting || ManageState?.Status === 'Cancelled'"
                    (click)="RescheduleManagedBooking()"
                  >
                    {{ IsSubmitting ? 'Rescheduling…' : 'Reschedule Booking' }}
                  </button>
                }
                @if (CanCancelManaged) {
                  <button
                    mjButton
                    type="button"
                    Variant="danger"
                    Size="sm"
                    data-testid="public-booking-manage-cancel-btn"
                    [disabled]="IsSubmitting || ManageState?.Status === 'Cancelled'"
                    (click)="CancelManagedBooking()"
                  >
                    {{ IsSubmitting ? 'Cancelling…' : 'Cancel Booking' }}
                  </button>
                }
              </div>
            </section>
          }
        }
      </main>
    </div>
  `,
  styles: [
    `
      .mj-pub-book {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        background: var(--mj-bg-page);
        color: var(--mj-text-primary);
      }

      .mj-pub-book__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 14px 24px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-default);
        flex-wrap: wrap;
      }

      .mj-pub-book__brand {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }

      .mj-pub-book__badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 28%, transparent);
      }

      .mj-pub-book__slug {
        font-size: 12px;
        color: var(--mj-text-muted);
        font-family: var(--mj-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
      }

      .mj-pub-book__signin,
      .mj-pub-book__action-link {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 13px;
        font-weight: 600;
        color: var(--mj-text-link);
        text-decoration: none;
      }

      .mj-pub-book__signin:hover,
      .mj-pub-book__action-link:hover {
        text-decoration: underline;
      }

      .mj-pub-book__main {
        flex: 1 1 auto;
        padding: 28px 16px 48px;
        max-width: 1040px;
        width: 100%;
        margin: 0 auto;
        box-sizing: border-box;
      }

      .mj-pub-book__card {
        max-width: 560px;
        margin: 24px auto;
        padding: 28px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 16px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .mj-pub-book__card--centered {
        align-items: center;
        text-align: center;
      }

      .mj-pub-book__status-icon {
        width: 52px;
        height: 52px;
        border-radius: 14px;
        display: grid;
        place-items: center;
        font-size: 22px;
      }

      .mj-pub-book__status-icon--muted {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
      }

      .mj-pub-book__status-icon--error {
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text, var(--mj-status-error));
      }

      .mj-pub-book__status-icon--info {
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text, var(--mj-status-info));
      }

      .mj-pub-book__status-icon--success {
        background: var(--mj-status-success-bg);
        color: var(--mj-status-success-text, var(--mj-status-success));
      }

      .mj-pub-book__spinner {
        font-size: 24px;
        color: var(--mj-brand-primary);
      }

      .mj-pub-book__title {
        margin: 0;
        font-size: 20px;
        font-weight: 700;
        color: var(--mj-text-primary);
      }

      .mj-pub-book__subtitle {
        margin: 0;
        font-size: 14px;
        color: var(--mj-text-secondary);
        line-height: 1.5;
      }

      .mj-pub-book__shell {
        display: grid;
        grid-template-columns: 320px minmax(0, 1fr);
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 16px;
        overflow: hidden;
      }

      .mj-pub-book__sidebar {
        padding: 24px;
        background: var(--mj-bg-surface-card);
        border-right: 1px solid var(--mj-border-default);
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .mj-pub-book__eyebrow {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--mj-brand-primary);
      }

      .mj-pub-book__event-title {
        margin: 0;
        font-size: 22px;
        font-weight: 700;
        color: var(--mj-text-primary);
      }

      .mj-pub-book__event-desc {
        margin: 0;
        font-size: 13.5px;
        color: var(--mj-text-secondary);
        line-height: 1.55;
      }

      .mj-pub-book__meta {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-top: 4px;
      }

      .mj-pub-book__meta-item {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--mj-text-secondary);
      }

      .mj-pub-book__section {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-top: 8px;
        border-top: 1px solid var(--mj-border-subtle);
      }

      .mj-pub-book__pill-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .mj-pub-book__pill {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 999px;
        padding: 5px 12px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }

      .mj-pub-book__pill--active {
        background: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
      }

      .mj-pub-book__workspace {
        padding: 24px;
        display: flex;
        flex-direction: column;
        gap: 22px;
        min-width: 0;
      }

      .mj-pub-book__step,
      .mj-pub-book__form {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .mj-pub-book__form {
        padding-top: 16px;
        border-top: 1px solid var(--mj-border-subtle);
      }

      .mj-pub-book__section-title {
        margin: 0;
        font-size: 15px;
        font-weight: 700;
        color: var(--mj-text-primary);
      }

      .mj-pub-book__date-strip {
        display: flex;
        gap: 8px;
        overflow-x: auto;
        padding-bottom: 4px;
      }

      .mj-pub-book__date-btn {
        flex: 0 0 auto;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        border-radius: 10px;
        padding: 8px 12px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        text-align: left;
        cursor: pointer;
      }

      .mj-pub-book__date-btn--active {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      }

      .mj-pub-book__date-label {
        font-size: 12.5px;
        font-weight: 600;
      }

      .mj-pub-book__date-count {
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-pub-book__slots-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
        gap: 8px;
      }

      .mj-pub-book__slot-btn {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 8px;
        padding: 9px 10px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }

      .mj-pub-book__slot-btn:hover {
        background: var(--mj-bg-surface-hover);
      }

      .mj-pub-book__slot-btn--selected {
        background: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
      }

      .mj-pub-book__field-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
      }

      .mj-pub-book__field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .mj-pub-book__label {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }

      .mj-pub-book__input,
      .mj-pub-book__select,
      .mj-pub-book__textarea {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        border-radius: 8px;
        padding: 8px 10px;
        font: inherit;
        font-size: 13px;
      }

      .mj-pub-book__input:focus-visible,
      .mj-pub-book__select:focus-visible,
      .mj-pub-book__textarea:focus-visible,
      .mj-pub-book__pill:focus-visible,
      .mj-pub-book__date-btn:focus-visible,
      .mj-pub-book__slot-btn:focus-visible {
        outline: 2px solid var(--mj-border-focus);
        outline-offset: 2px;
      }

      .mj-pub-book__inline-status {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--mj-text-secondary);
      }

      .mj-pub-book__inline-error {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 8px;
        font-size: 13px;
        background: var(--mj-status-error-bg);
        border: 1px solid var(--mj-status-error-border);
        color: var(--mj-status-error-text, var(--mj-status-error));
      }

      .mj-pub-book__empty-slots {
        padding: 20px;
        border-radius: 10px;
        border: 1px dashed var(--mj-border-strong);
        background: var(--mj-bg-surface-card);
        text-align: center;
        color: var(--mj-text-secondary);
        font-size: 13px;
      }

      .mj-pub-book__actions,
      .mj-pub-book__receipt-links {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }

      .mj-pub-book__honeypot {
        position: absolute;
        left: -9999px;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }

      @media (max-width: 820px) {
        .mj-pub-book__shell {
          grid-template-columns: 1fr;
        }
        .mj-pub-book__sidebar {
          border-right: none;
          border-bottom: 1px solid var(--mj-border-default);
        }
        .mj-pub-book__field-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class PublicBookingGuestComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly endpointConfig = inject(PUBLIC_BOOKING_ENDPOINT_CONFIG, { optional: true });
  private readonly appBaseHref = inject(APP_BASE_HREF, { optional: true });

  private _profileSlug: string | null = null;
  private _eventSlug: string | null = null;
  private _manageToken: string | null = null;
  private _apiBaseUrl: string | null = null;
  private _fetchFn: PublicBookingFetchFn | null = null;
  private initialized = false;
  private destroyed = false;
  private loadSeq = 0;
  private slotsSeq = 0;
  private pendingApprovalRequired = false;
  private readonly activeAbortControllers = new Set<AbortController>();
  private readonly subs: Subscription[] = [];

  @Input()
  public set ProfileSlug(value: string | null) {
    if (value !== this._profileSlug) {
      this._profileSlug = value;
      if (this.initialized) {
        void this.LoadBookingPage();
      }
    }
  }
  public get ProfileSlug(): string | null {
    return this._profileSlug;
  }

  @Input()
  public set EventSlug(value: string | null) {
    if (value !== this._eventSlug) {
      this._eventSlug = value;
      if (this.initialized) {
        void this.LoadBookingPage();
      }
    }
  }
  public get EventSlug(): string | null {
    return this._eventSlug;
  }

  @Input()
  public set ManageToken(value: string | null) {
    if (value !== this._manageToken) {
      this._manageToken = value;
      if (this.initialized) {
        void this.LoadBookingPage();
      }
    }
  }
  public get ManageToken(): string | null {
    return this._manageToken;
  }

  @Input()
  public set ApiBaseUrl(value: string | null) {
    this._apiBaseUrl = value;
  }
  public get ApiBaseUrl(): string | null {
    return this._apiBaseUrl;
  }

  @Input()
  public set FetchFn(value: PublicBookingFetchFn | null) {
    this._fetchFn = value;
  }
  public get FetchFn(): PublicBookingFetchFn | null {
    return this._fetchFn;
  }

  public Phase: PublicBookingPhase = 'loading';
  public ErrorMessage = '';
  public FormError = '';
  public SlotsError = '';
  public EventMetadata: PublicBookingEventMetadata | null = null;
  public DateGroups: PublicBookingDateGroup[] = [];
  public SelectedDate: string | null = null;
  public SelectedSlot: PublicBookingSlotView | null = null;
  public SelectedDurationMinutes = 30;
  public SelectedTimeZone = detectViewerTimeZone();
  public IsLoadingSlots = false;
  public IsSubmitting = false;

  public InviteeName = '';
  public InviteeEmail = '';
  public InviteeNotes = '';
  public HoneypotValue = '';
  public OtpCode = '';
  public PendingHoldID: string | null = null;
  public Confirmation: PublicBookingConfirmation | null = null;
  public ManageState: PublicBookingManageState | null = null;
  public ManageRescheduleLocal = '';
  public ManageFeedback = '';

  public get CanRescheduleManaged(): boolean {
    const purpose = this.ManageState?.Purpose?.toLowerCase() ?? '';
    return purpose === 'manage' || purpose === 'reschedule';
  }

  public get CanCancelManaged(): boolean {
    const purpose = this.ManageState?.Purpose?.toLowerCase() ?? '';
    return purpose === 'manage' || purpose === 'cancel';
  }

  public FormatManageStart(state: PublicBookingManageState): string {
    const parsedMs = Date.parse(state.StartAt);
    if (!Number.isFinite(parsedMs)) {
      return state.StartAt;
    }
    try {
      return new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: state.TimeZone || DEFAULT_TIMEZONE,
      }).format(new Date(parsedMs));
    } catch {
      return state.StartAt;
    }
  }

  public get AvailableTimeZones(): string[] {
    if (COMMON_TIMEZONES.includes(this.SelectedTimeZone)) {
      return [...COMMON_TIMEZONES];
    }
    return [this.SelectedTimeZone, ...COMMON_TIMEZONES];
  }

  public get ActiveDateSlots(): PublicBookingSlotView[] {
    if (!this.SelectedDate) {
      return [];
    }
    return this.DateGroups.find((g) => g.LocalDate === this.SelectedDate)?.Slots ?? [];
  }

  public get SlotHorizonDays(): number {
    const configured = this.EventMetadata?.RollingHorizonDays ?? DEFAULT_SLOT_HORIZON_DAYS;
    return Math.min(Math.max(configured, 1), MAX_SLOT_HORIZON_DAYS);
  }

  public get MinimumNoticeLabel(): string {
    const mins = this.EventMetadata?.MinimumNoticeMinutes ?? 0;
    if (mins >= 60 && mins % 60 === 0) {
      const hours = mins / 60;
      return `At least ${hours} ${hours === 1 ? 'hour' : 'hours'} notice`;
    }
    return `At least ${mins} minutes notice`;
  }

  public get SignInUrl(): string {
    return `${this.resolveBasePath()}/`;
  }

  public FormatHostMode(hostMode: string): string {
    return FormatPublicBookingHostMode(hostMode);
  }

  public FormatLocationMode(locationMode: string): string {
    return FormatPublicBookingLocationMode(locationMode);
  }

  public FormatDateLabel(localDate: string): string {
    return FormatPublicBookingDateLabel(localDate);
  }

  public FormatSlotTime(slot: PublicBookingSlotView): string {
    return FormatPublicBookingSlotTime(slot);
  }

  public ngOnInit(): void {
    this.initialized = true;
    if (!this.route?.paramMap) {
      void this.LoadBookingPage();
      return;
    }
    this.subs.push(
      this.route.paramMap.subscribe((params) => {
        const routeToken = params.get('token');
        const routeProfile = params.get('profileSlug');
        const routeEvent = params.get('eventSlug');
        if (routeToken !== null) {
          this._manageToken = routeToken;
        }
        if (routeProfile !== null) {
          this._profileSlug = routeProfile;
        }
        if (routeEvent !== null) {
          this._eventSlug = routeEvent;
        }
        void this.LoadBookingPage();
      }),
    );
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.abortInFlight();
    for (const sub of this.subs) {
      sub.unsubscribe();
    }
  }

  public async LoadBookingPage(): Promise<void> {
    this.abortInFlight();
    if (this._manageToken?.trim()) {
      await this.loadManageBooking(this._manageToken.trim());
      return;
    }
    const profile = this._profileSlug?.trim().toLowerCase() ?? '';
    const eventSlug = this._eventSlug?.trim().toLowerCase() ?? '';
    const seq = ++this.loadSeq;
    if (!IsValidPublicBookingSlug(profile) || !IsValidPublicBookingSlug(eventSlug)) {
      this.setUnavailable('This booking link is invalid, paused, or no longer accepting bookings.');
      return;
    }

    this.Phase = 'loading';
    this.ErrorMessage = '';
    this.FormError = '';
    this.EventMetadata = null;
    this.DateGroups = [];
    this.SelectedDate = null;
    this.SelectedSlot = null;
    this.cdr.markForCheck();

    const apiBase = this.resolveBookingApiBase();
    const url = `${apiBase}/v1/event/${encodeURIComponent(profile)}/${encodeURIComponent(eventSlug)}`;
    try {
      const response = await this.fetchJson<BookingEventApiResponse>(url, { method: 'GET' });
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      if (response.Status === 404 || response.Body?.ErrorCode === 'NOT_FOUND') {
        this.setUnavailable('This booking link does not exist, is paused, or is no longer accepting bookings.');
        return;
      }
      if (response.Status === 429) {
        this.setError('Too many requests. Please wait a moment and try again.');
        return;
      }
      if (!response.Ok || !response.Body?.Success || !response.Body.Event) {
        this.setError(response.Body?.ErrorMessage || 'Could not load this booking link right now.');
        return;
      }
      this.EventMetadata = response.Body.Event;
      this.SelectedDurationMinutes = response.Body.Event.DefaultDurationMinutes;
      this.Phase = 'ready';
      this.cdr.markForCheck();
      await this.LoadSlots();
    } catch {
      if (!this.destroyed && seq === this.loadSeq) {
        this.setError('Could not connect to the booking service. Please try again.');
      }
    }
  }

  public async LoadSlots(): Promise<void> {
    if (!this.EventMetadata) {
      return;
    }
    const expectedLoadSeq = this.loadSeq;
    const seq = ++this.slotsSeq;
    this.IsLoadingSlots = true;
    this.SlotsError = '';
    this.SelectedSlot = null;
    this.cdr.markForCheck();

    const nowMs = Date.now();
    const horizonDays = Math.min(this.SlotHorizonDays, DEFAULT_SLOT_HORIZON_DAYS);
    const params = new URLSearchParams({
      profile: this.EventMetadata.ProfileSlug,
      event: this.EventMetadata.EventSlug,
      tz: this.SelectedTimeZone,
      duration: String(this.SelectedDurationMinutes),
      start: new Date(nowMs).toISOString(),
      end: new Date(nowMs + horizonDays * MS_PER_DAY).toISOString(),
    });
    const url = `${this.resolveBookingApiBase()}/v1/slots?${params.toString()}`;

    try {
      const response = await this.fetchJson<BookingSlotsApiResponse>(url, { method: 'GET' });
      if (this.destroyed || seq !== this.slotsSeq || expectedLoadSeq !== this.loadSeq) {
        return;
      }
      if (response.Status === 404 || response.Body?.ErrorCode === 'NOT_FOUND') {
        this.setUnavailable('This booking link is paused or no longer accepting bookings.');
        return;
      }
      if (!response.Ok || !response.Body?.Success) {
        this.SlotsError = response.Body?.ErrorMessage || 'Unable to load available time slots.';
        this.DateGroups = [];
        this.SelectedDate = null;
      } else {
        this.DateGroups = GroupPublicBookingSlotsByDate(response.Body.Slots ?? []);
        this.SelectedDate = this.DateGroups[0]?.LocalDate ?? null;
      }
    } catch {
      if (!this.destroyed && seq === this.slotsSeq && expectedLoadSeq === this.loadSeq) {
        this.SlotsError = 'Could not load available time slots. Please retry.';
      }
    } finally {
      if (!this.destroyed && seq === this.slotsSeq && expectedLoadSeq === this.loadSeq) {
        this.IsLoadingSlots = false;
        this.cdr.markForCheck();
      }
    }
  }

  public SelectDuration(durationMinutes: number): void {
    if (durationMinutes === this.SelectedDurationMinutes) {
      return;
    }
    this.SelectedDurationMinutes = durationMinutes;
    this.cdr.markForCheck();
    void this.LoadSlots();
  }

  public OnTimeZoneChanged(timeZone: string): void {
    if (!timeZone || timeZone === this.SelectedTimeZone) {
      return;
    }
    this.SelectedTimeZone = timeZone;
    this.cdr.markForCheck();
    void this.LoadSlots();
  }

  public SelectDate(localDate: string): void {
    this.SelectedDate = localDate;
    this.SelectedSlot = null;
    this.cdr.markForCheck();
  }

  public SelectSlot(slot: PublicBookingSlotView): void {
    this.SelectedSlot = slot;
    this.FormError = '';
    this.cdr.markForCheck();
  }

  public ResetToReady(): void {
    this.Phase = 'ready';
    this.FormError = '';
    this.OtpCode = '';
    this.PendingHoldID = null;
    this.cdr.markForCheck();
  }

  public async SubmitBooking(): Promise<void> {
    if (!this.EventMetadata || !this.SelectedSlot || this.IsSubmitting) {
      return;
    }
    const name = this.InviteeName.trim();
    const email = this.InviteeEmail.trim();
    if (!name) {
      this.FormError = 'Please enter your name.';
      this.cdr.markForCheck();
      return;
    }
    if (!SIMPLE_EMAIL_PATTERN.test(email)) {
      this.FormError = 'Please enter a valid email address.';
      this.cdr.markForCheck();
      return;
    }

    this.IsSubmitting = true;
    this.FormError = '';
    this.cdr.markForCheck();
    try {
      const holdRes = await this.fetchJson<BookingHoldApiResponse>(`${this.resolveBookingApiBase()}/v1/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ProfileSlug: this.EventMetadata.ProfileSlug,
          EventSlug: this.EventMetadata.EventSlug,
          StartAtIso: this.SelectedSlot.StartAt,
          DurationMinutes: this.SelectedDurationMinutes,
          InviteeName: name,
          InviteeEmail: email,
          InviteeTimeZone: this.SelectedTimeZone,
          ...(this.InviteeNotes.trim() ? { Notes: this.InviteeNotes.trim() } : {}),
          ...(this.HoneypotValue ? { _mj_hp_trap: this.HoneypotValue } : {}),
        }),
      });
      if (this.destroyed) {
        return;
      }
      if (!holdRes.Ok || !holdRes.Body?.Success || !holdRes.Body.HoldID) {
        this.FormError = holdRes.Body?.ErrorMessage || 'Unable to reserve that time slot.';
        return;
      }
      this.PendingHoldID = holdRes.Body.HoldID;
      this.pendingApprovalRequired = Boolean(holdRes.Body.ApprovalRequired);
      // Always verify email OTP before notifying host for approval: BookingTransactionService.VerifyHoldOtp
      // extends the hold and dispatches SendApprovalRequest only after OTP verification succeeds.
      if (holdRes.Body.VerificationRequired) {
        this.Phase = 'verify-otp';
        return;
      }
      if (this.pendingApprovalRequired) {
        this.Phase = 'pending-approval';
        return;
      }
      await this.confirmHold(holdRes.Body.HoldID);
    } catch {
      if (!this.destroyed) {
        this.FormError = 'Network error while creating your booking. Please try again.';
      }
    } finally {
      if (!this.destroyed) {
        this.IsSubmitting = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async VerifyOtpAndConfirm(): Promise<void> {
    if (!this.PendingHoldID || this.IsSubmitting) {
      return;
    }
    const cleanCode = this.OtpCode.trim();
    if (!OTP_CODE_PATTERN.test(cleanCode)) {
      this.FormError = 'Enter the 6-digit numeric verification code.';
      this.cdr.markForCheck();
      return;
    }
    this.IsSubmitting = true;
    this.FormError = '';
    this.cdr.markForCheck();
    try {
      const verifyRes = await this.fetchJson<{
        Success?: boolean;
        ErrorMessage?: string;
        ApprovalRequired?: boolean;
      }>(
        `${this.resolveBookingApiBase()}/v1/verify-code`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ HoldID: this.PendingHoldID, Code: cleanCode }),
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!verifyRes.Ok || !verifyRes.Body?.Success) {
        this.FormError = verifyRes.Body?.ErrorMessage || 'Verification code was invalid or expired.';
        return;
      }
      if (verifyRes.Body.ApprovalRequired || this.pendingApprovalRequired) {
        this.Phase = 'pending-approval';
        return;
      }
      await this.confirmHold(this.PendingHoldID);
    } catch {
      if (!this.destroyed) {
        this.FormError = 'Unable to verify code. Please try again.';
      }
    } finally {
      if (!this.destroyed) {
        this.IsSubmitting = false;
        this.cdr.markForCheck();
      }
    }
  }

  public DownloadIcs(): void {
    const ics = this.Confirmation?.IcsContent;
    if (!ics || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `${this.EventMetadata?.EventSlug || 'booking'}.ics`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  }

  public async RescheduleManagedBooking(): Promise<void> {
    const token = this._manageToken?.trim();
    if (!token || this.IsSubmitting) {
      return;
    }
    const parsedMs = this.ManageRescheduleLocal ? Date.parse(this.ManageRescheduleLocal) : Number.NaN;
    if (!Number.isFinite(parsedMs)) {
      this.FormError = 'Select a valid new date and time first.';
      this.cdr.markForCheck();
      return;
    }
    this.IsSubmitting = true;
    this.FormError = '';
    this.ManageFeedback = '';
    this.cdr.markForCheck();
    try {
      const nextIso = new Date(parsedMs).toISOString();
      const res = await this.fetchJson<BookingManageApiResponse>(
        `${this.resolveBookingApiBase()}/v1/manage/${encodeURIComponent(token)}/reschedule`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ NewStartAtIso: nextIso }),
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!res.Ok || !res.Body?.Success) {
        this.FormError = res.Body?.ErrorMessage || 'Unable to reschedule this booking.';
        return;
      }
      if (this.ManageState) {
        this.ManageState = {
          ...this.ManageState,
          Status: res.Body.Status ?? this.ManageState.Status,
          StartAt: nextIso,
        };
      }
      this.ManageFeedback = `Booking rescheduled (Revision ${res.Body.Revision ?? 1}).`;
    } catch {
      if (!this.destroyed) {
        this.FormError = 'Network error while rescheduling your booking.';
      }
    } finally {
      if (!this.destroyed) {
        this.IsSubmitting = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async CancelManagedBooking(): Promise<void> {
    const token = this._manageToken?.trim();
    if (!token || this.IsSubmitting) {
      return;
    }
    this.IsSubmitting = true;
    this.FormError = '';
    this.ManageFeedback = '';
    this.cdr.markForCheck();
    try {
      const res = await this.fetchJson<BookingManageApiResponse>(
        `${this.resolveBookingApiBase()}/v1/manage/${encodeURIComponent(token)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ Reason: 'Cancelled via self-service link' }),
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!res.Ok || !res.Body?.Success) {
        this.FormError = res.Body?.ErrorMessage || 'Unable to cancel this booking.';
        return;
      }
      if (this.ManageState) {
        this.ManageState = { ...this.ManageState, Status: res.Body.Status ?? 'Cancelled' };
      }
      this.ManageFeedback = 'Your booking has been cancelled.';
    } catch {
      if (!this.destroyed) {
        this.FormError = 'Network error while cancelling your booking.';
      }
    } finally {
      if (!this.destroyed) {
        this.IsSubmitting = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async confirmHold(holdId: string): Promise<void> {
    const confirmRes = await this.fetchJson<BookingConfirmApiResponse>(
      `${this.resolveBookingApiBase()}/v1/bookings`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ HoldID: holdId }),
      },
    );
    if (this.destroyed) {
      return;
    }
    if (!confirmRes.Ok || !confirmRes.Body?.Success || !confirmRes.Body.BookingID) {
      this.FormError = confirmRes.Body?.ErrorMessage || 'Unable to confirm booking.';
      return;
    }
    this.Confirmation = {
      BookingID: confirmRes.Body.BookingID,
      Status: confirmRes.Body.Status ?? 'Confirmed',
      Revision: confirmRes.Body.Revision ?? 1,
      ConferenceURL: SanitizePublicBookingHref(confirmRes.Body.ConferenceURL),
      IcsContent: confirmRes.Body.IcsContent ?? null,
      RescheduleURL: SanitizePublicBookingHref(confirmRes.Body.RescheduleURL),
      CancelURL: SanitizePublicBookingHref(confirmRes.Body.CancelURL),
    };
    this.Phase = 'confirmed';
  }

  private async loadManageBooking(token: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.Phase = 'loading';
    this.ErrorMessage = '';
    this.FormError = '';
    this.ManageState = null;
    this.cdr.markForCheck();
    try {
      const res = await this.fetchJson<BookingManageApiResponse>(
        `${this.resolveBookingApiBase()}/v1/manage/${encodeURIComponent(token)}`,
        { method: 'GET' },
      );
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      if (res.Status === 403 || res.Status === 404 || !res.Ok || !res.Body?.Success) {
        this.setUnavailable(res.Body?.ErrorMessage || 'This manage link is invalid or has expired.');
        return;
      }
      this.ManageState = {
        Status: res.Body.Status ?? 'Confirmed',
        StartAt: res.Body.StartAt ?? '',
        EndAt: res.Body.EndAt ?? '',
        TimeZone: res.Body.TimeZone ?? DEFAULT_TIMEZONE,
        Purpose: res.Body.Purpose ?? 'manage',
      };
      this.Phase = 'manage';
      this.cdr.markForCheck();
    } catch {
      if (!this.destroyed && seq === this.loadSeq) {
        this.setError('Could not load this booking right now.');
      }
    }
  }

  private resolveBookingApiBase(): string {
    const origin = typeof window !== 'undefined' ? window.location?.origin : undefined;
    return ResolvePublicBookingApiBaseUrl({
      ExplicitApiBaseUrl: this._apiBaseUrl,
      EndpointConfig: this.endpointConfig,
      Origin: origin,
    });
  }

  private resolveBasePath(): string {
    const rawHref =
      this.appBaseHref?.trim() ||
      (typeof document !== 'undefined' ? document.querySelector('base')?.getAttribute('href')?.trim() : '') ||
      '/';
    try {
      const parsed =
        rawHref.startsWith('http://') || rawHref.startsWith('https://')
          ? new URL(rawHref).pathname
          : rawHref;
      const cleaned = trimTrailingSlashes(parsed);
      if (!cleaned || cleaned === '/') {
        return '';
      }
      return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
    } catch {
      return '';
    }
  }

  private setUnavailable(message: string): void {
    this.ErrorMessage = message;
    this.Phase = 'unavailable';
    this.cdr.markForCheck();
  }

  private setError(message: string): void {
    this.ErrorMessage = message;
    this.Phase = 'error';
    this.cdr.markForCheck();
  }

  private abortInFlight(): void {
    for (const controller of this.activeAbortControllers) {
      controller.abort();
    }
    this.activeAbortControllers.clear();
  }

  private async fetchJson<T>(
    url: string,
    init: RequestInit,
  ): Promise<{ Ok: boolean; Status: number; Body: T | null }> {
    const fetchImpl = this._fetchFn ?? globalThis.fetch;
    const controller = new AbortController();
    this.activeAbortControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        ...init,
        credentials: 'omit',
        signal: controller.signal,
      });
      let body: T | null = null;
      try {
        body = (await response.json()) as T;
      } catch {
        body = null;
      }
      return { Ok: response.ok, Status: response.status, Body: body };
    } finally {
      clearTimeout(timer);
      this.activeAbortControllers.delete(controller);
    }
  }
}
