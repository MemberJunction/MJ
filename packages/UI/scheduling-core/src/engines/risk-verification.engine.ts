import type { RiskAssessmentInput, RiskAssessmentResult } from '../types/scheduling-models.js';

const ELEVATED_IP_VELOCITY_THRESHOLD = 4; // Escalate to 6-digit OTP after 4 recent booking requests from one IP
const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'dispostable.com',
]);

/** Evaluates abuse risk for a public booking request (Low / Elevated / High). */
export function AssessBookingRisk(input: RiskAssessmentInput): RiskAssessmentResult {
  const reasons: string[] = [];

  if (input.VerificationPolicy === 'RequestOnly') {
    reasons.push('Event type requires manual host approval (RequestOnly).');
    return {
      RiskLevel: 'High',
      RequiresOtp: true,
      RequiresApproval: true,
      DispatchMode: 'RequestApprovalOnly',
      Reasons: reasons,
    };
  }

  if (input.VerificationPolicy === 'AlwaysVerify' || input.IsExecutiveOrBoardEvent) {
    reasons.push('Event type mandates 6-digit email verification (AlwaysVerify / Exec).');
    return {
      RiskLevel: 'High',
      RequiresOtp: true,
      RequiresApproval: false,
      DispatchMode: 'OtpHoldThenPatchAttendees',
      Reasons: reasons,
    };
  }

  const domain = input.InviteeEmail.trim().toLowerCase().split('@')[1] ?? '';
  if (!domain || DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    reasons.push('Disposable or unverified email domain.');
  }
  if (!input.TurnstileVerified) {
    reasons.push('Turnstile verification absent or unverified.');
  }
  if (input.AdditionalGuestCount > 0) {
    reasons.push('Additional guests requested; requires email verification to prevent guest bombing.');
  }
  if (input.RecentRequestsFromIp >= ELEVATED_IP_VELOCITY_THRESHOLD) {
    reasons.push('Elevated request velocity from client IP.');
  }

  if (reasons.length > 0) {
    return {
      RiskLevel: 'Elevated',
      RequiresOtp: true,
      RequiresApproval: false,
      DispatchMode: 'OtpHoldThenPatchAttendees',
      Reasons: reasons,
    };
  }

  return {
    RiskLevel: 'Low',
    RequiresOtp: false,
    RequiresApproval: false,
    DispatchMode: 'HostOnlyPlusIcsEmail',
    Reasons: ['Low risk: instant host-only calendar event + neutral MJ ICS confirmation email.'],
  };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatIcsUtcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Generates a neutral RFC 5545 ICS attachment for low-risk public confirmations.
 * Deliberately excludes visitor-supplied free text from SUMMARY to prevent phishing relay.
 */
export function BuildNeutralBookingIcs(input: {
  ICalUID: string;
  EventTypeName: string;
  HostDisplayName: string;
  StartAtIso: string;
  EndAtIso: string;
  LocationOrConferenceUrl?: string | null;
  ManageUrl?: string | null;
  Sequence?: number;
}): string {
  const now = formatIcsUtcStamp(new Date());
  const start = formatIcsUtcStamp(new Date(input.StartAtIso));
  const end = formatIcsUtcStamp(new Date(input.EndAtIso));
  const summary = escapeIcsText(`${input.EventTypeName} with ${input.HostDisplayName}`);
  const descLines = [
    `Scheduled via MemberJunction Booking.`,
    input.LocationOrConferenceUrl ? `Join / Location: ${input.LocationOrConferenceUrl}` : null,
    input.ManageUrl ? `Reschedule or cancel: ${input.ManageUrl}` : null,
  ].filter((l): l is string => Boolean(l));

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MemberJunction//Unified Scheduling//EN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(input.ICalUID)}`,
    `DTSTAMP:${now}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SEQUENCE:${Math.max(0, input.Sequence ?? 0)}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${escapeIcsText(descLines.join('\n'))}`,
    input.LocationOrConferenceUrl ? `LOCATION:${escapeIcsText(input.LocationOrConferenceUrl)}` : null,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter((l): l is string => Boolean(l));

  return `${lines.join('\r\n')}\r\n`;
}
