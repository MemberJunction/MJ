import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const DEFAULT_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30-day default lifetime for signed Reschedule/Cancel links
const OTP_MIN_VALUE = 100_000; // Lower bound for 6-digit numeric verification code
const OTP_MAX_EXCLUSIVE = 1_000_000; // Exclusive upper bound for 6-digit numeric verification code
const OTP_MAX_ATTEMPTS = 5; // Maximum persisted wrong OTP guesses before the hold is locked out & cancelled (Opus 5.6 H3)
const EPHEMERAL_FALLBACK_KEY = randomBytes(32).toString('hex');

export type SchedulingTokenPurpose = 'reschedule' | 'cancel' | 'manage';

export interface SchedulingCapabilityClaims {
  Purpose: SchedulingTokenPurpose;
  BookingID: string;
  Revision: number;
  ExpiresAtEpochSec: number;
}

function resolveSigningSecret(explicitSecret?: string): string {
  const fromParam = explicitSecret?.trim();
  if (fromParam) {
    return fromParam;
  }
  const fromEnv =
    process.env.MJ_SCHEDULING_TOKEN_SECRET?.trim() ||
    process.env.MJ_PUBLIC_EDGE_HONEYPOT_SECRET?.trim() ||
    process.env.MJ_API_KEY?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('MJ_SCHEDULING_TOKEN_SECRET must be configured in production for multi-instance token/OTP verification.');
  }
  return EPHEMERAL_FALLBACK_KEY;
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

/**
 * Signs an opaque, single-use revision-bound HMAC-SHA256 booking capability token.
 * Incrementing `SchedulingBooking.Revision` automatically invalidates all prior tokens.
 */
export function SignSchedulingCapabilityToken(
  input: {
    Purpose: SchedulingTokenPurpose;
    BookingID: string;
    Revision: number;
    TtlSeconds?: number;
    NowMs?: number;
  },
  secret?: string,
): string {
  const nowSec = Math.floor((input.NowMs ?? Date.now()) / 1000);
  const claims: SchedulingCapabilityClaims = {
    Purpose: input.Purpose,
    BookingID: input.BookingID,
    Revision: input.Revision,
    ExpiresAtEpochSec: nowSec + Math.max(60, input.TtlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS),
  };
  const payloadB64 = base64UrlEncode(Buffer.from(JSON.stringify(claims), 'utf8'));
  const sig = createHmac('sha256', resolveSigningSecret(secret)).update(payloadB64).digest();
  return `${payloadB64}.${base64UrlEncode(sig)}`;
}

/** Verifies an opaque booking capability token using constant-time HMAC comparison and expiry checks. */
export function VerifySchedulingCapabilityToken(
  token: string,
  options: {
    ExpectedPurpose?: SchedulingTokenPurpose;
    ExpectedRevision?: number;
    NowMs?: number;
    Secret?: string;
  } = {},
): { Valid: true; Claims: SchedulingCapabilityClaims } | { Valid: false; Reason: string } {
  if (!token || typeof token !== 'string') {
    return { Valid: false, Reason: 'Missing token' };
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { Valid: false, Reason: 'Malformed token' };
  }
  const [payloadB64, sigB64] = parts;
  const expectedSig = createHmac('sha256', resolveSigningSecret(options.Secret)).update(payloadB64).digest();
  let suppliedSig: Buffer;
  try {
    suppliedSig = base64UrlDecode(sigB64);
  } catch {
    return { Valid: false, Reason: 'Invalid token encoding' };
  }
  if (suppliedSig.length !== expectedSig.length || !timingSafeEqual(suppliedSig, expectedSig)) {
    return { Valid: false, Reason: 'Invalid token signature' };
  }

  let claims: SchedulingCapabilityClaims;
  try {
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as SchedulingCapabilityClaims;
  } catch {
    return { Valid: false, Reason: 'Corrupted token payload' };
  }

  if (!claims || typeof claims.BookingID !== 'string' || typeof claims.Revision !== 'number') {
    return { Valid: false, Reason: 'Invalid token claims' };
  }
  if (options.ExpectedPurpose && claims.Purpose !== options.ExpectedPurpose && claims.Purpose !== 'manage') {
    return { Valid: false, Reason: `Token purpose '${claims.Purpose}' does not match '${options.ExpectedPurpose}'` };
  }
  if (options.ExpectedRevision !== undefined && claims.Revision !== options.ExpectedRevision) {
    return { Valid: false, Reason: 'Token has already been used or superseded by a newer booking revision' };
  }
  const nowSec = Math.floor((options.NowMs ?? Date.now()) / 1000);
  if (typeof claims.ExpiresAtEpochSec !== 'number' || nowSec > claims.ExpiresAtEpochSec) {
    return { Valid: false, Reason: 'Token has expired' };
  }
  return { Valid: true, Claims: claims };
}

/** Generates a 6-digit numeric OTP code + persisted-attempt HMAC hash (`v1:0:<hmacHex>`). */
export function GenerateBookingOtpCode(bookingID: string, secret?: string): { Code: string; Hash: string } {
  const code = String(randomInt(OTP_MIN_VALUE, OTP_MAX_EXCLUSIVE));
  return { Code: code, Hash: HashBookingOtpCode(bookingID, code, secret, 0) };
}

function computeOtpDigestHex(bookingID: string, code: string, secret?: string): string {
  return createHmac('sha256', resolveSigningSecret(secret))
    .update(`otp:${bookingID.toLowerCase()}:${code.trim()}`)
    .digest('hex');
}

/**
 * Hashes a booking-bound 6-digit OTP code with persisted attempt tracking (`v1:<attempts>:<hmacHex>`).
 */
export function HashBookingOtpCode(bookingID: string, code: string, secret?: string, attempts = 0): string {
  return `v1:${Math.max(0, Math.floor(attempts))}:${computeOtpDigestHex(bookingID, code, secret)}`;
}

/** Parses persisted attempt count and hex digest from `VerificationCodeHash`. */
export function ParseOtpHashState(storedHash: string | null | undefined): { Attempts: number; DigestHex: string } | null {
  if (!storedHash || typeof storedHash !== 'string') {
    return null;
  }
  const match = storedHash.match(/^v1:(\d+):([a-f0-9]{64})$/i);
  if (match) {
    return { Attempts: Number(match[1]), DigestHex: match[2]!.toLowerCase() };
  }
  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    return { Attempts: 0, DigestHex: storedHash.toLowerCase() };
  }
  return null;
}

/** Returns maximum allowed OTP verification attempts before hold lockout. */
export function GetMaxOtpAttempts(): number {
  return OTP_MAX_ATTEMPTS;
}

/** Increments the persisted failed-attempt counter inside `VerificationCodeHash` without altering the digest. */
export function IncrementOtpHashAttempts(storedHash: string): { NextHash: string; Attempts: number; LockedOut: boolean } {
  const parsed = ParseOtpHashState(storedHash);
  if (!parsed) {
    return { NextHash: '', Attempts: OTP_MAX_ATTEMPTS, LockedOut: true };
  }
  const nextAttempts = parsed.Attempts + 1;
  return {
    NextHash: `v1:${nextAttempts}:${parsed.DigestHex}`,
    Attempts: nextAttempts,
    LockedOut: nextAttempts >= OTP_MAX_ATTEMPTS,
  };
}

/** Constant-time verification of a booking-bound 6-digit OTP code (respecting persisted lockout count). */
export function VerifyBookingOtpCode(
  bookingID: string,
  suppliedCode: string,
  storedHash: string | null | undefined,
  secret?: string,
): boolean {
  const parsed = ParseOtpHashState(storedHash);
  if (!parsed || parsed.Attempts >= OTP_MAX_ATTEMPTS || !suppliedCode) {
    return false;
  }
  const expectedHex = computeOtpDigestHex(bookingID, suppliedCode, secret);
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(parsed.DigestHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
