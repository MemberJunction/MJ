import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { MJMeetingEntity } from '@memberjunction/core-entities';
import type { MagicLinkScopeEntry } from '../../auth/magicLink/types.js';

/** Unambiguous 32-character alphabet (omits `0/O`, `1/I/L`) for human-readable join codes. */
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Canonical length for generated meeting JoinCodes (32^10 ≈ 1.1e15 combinations). */
export const JOIN_CODE_LENGTH = 10; // 10-character join code provides ~50 bits of entropy

/** Maximum collision retries when sampling a unique JoinCode. */
const MAX_JOIN_CODE_GENERATION_ATTEMPTS = 6; // bounded retry loop before failing closed on collisions

/** Random salt length for salted scrypt meeting passcode hashes. */
const SCRYPT_SALT_BYTES = 16; // 128-bit per-passcode cryptographic salt

/** Derived key byte length for scrypt passcode verification. */
const SCRYPT_KEY_LENGTH = 64; // 512-bit scrypt digest length

/** Maximum failed passcode attempts per (ClientIp, MeetingID) within the sliding window. */
export const PASSCODE_CLIENT_MAX_ATTEMPTS = 5; // stop single-origin brute force after 5 bad attempts

/** Maximum aggregate failed passcode attempts across all IPs for a single meeting within the sliding window. */
export const PASSCODE_MEETING_MAX_ATTEMPTS = 25; // limit distributed multi-IP brute force on one room

/** Sliding rate-limit window duration in milliseconds (15 minutes). */
export const PASSCODE_RATE_WINDOW_MS = 900_000; // 15-minute (900,000 ms) sliding lockout window

/** Minimum length enforced on user-configured meeting passcodes when hashed. */
const MIN_PASSCODE_LENGTH = 4; // require at least 4 characters for meeting passcodes

/** Allowed AccessPolicy values matching CK_Meeting_AccessPolicy. */
export type MeetingAccessPolicyValue = MJMeetingEntity['AccessPolicy'];

/** Allowed ScreenSharePolicy values matching CK_Meeting_ScreenSharePolicy. */
export type MeetingScreenSharePolicyValue = MJMeetingEntity['ScreenSharePolicy'];

/** Allowed LockState values matching CK_Meeting_LockState. */
export type MeetingLockStateValue = MJMeetingEntity['LockState'];

/** Result of evaluating dual-key passcode rate limits. */
export interface PasscodeRateLimitCheck {
  Allowed: boolean;
  RetryAfterSeconds?: number;
  RemainingClientAttempts: number;
  RemainingMeetingAttempts: number;
  Reason?: 'client_rate_limited' | 'meeting_rate_limited';
}

interface AttemptBucket {
  timestamps: number[];
}

/**
 * Generates a collision-safe 10-character alphanumeric JoinCode and verifies uniqueness against
 * `MJ: Meetings` before returning. Fails closed (`undefined`) if collisions persist past the retry bound.
 */
export async function GenerateUniqueJoinCode(
  user: UserInfo,
  provider?: IMetadataProvider,
): Promise<string | undefined> {
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  for (let attempt = 0; attempt < MAX_JOIN_CODE_GENERATION_ATTEMPTS; attempt++) {
    let candidate = '';
    for (let i = 0; i < JOIN_CODE_LENGTH; i++) {
      candidate += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
    }
    const existing = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Meetings',
        ExtraFilter: `JoinCode = '${EscapeSQLString(candidate)}'`,
        Fields: ['ID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (existing.Success && (!existing.Results || existing.Results.length === 0)) {
      return candidate;
    }
  }
  return undefined;
}

/** Normalizes user-supplied join code inputs (uppercase, trimmed, strips hyphens/spaces). */
export function NormalizeJoinCode(rawCode: string): string {
  return rawCode.trim().toUpperCase().replace(/[\s-]+/g, '');
}

/** Produces a salted scrypt hash (`scrypt$<saltHex>$<derivedHex>`) for `Meeting.PasscodeHash`. */
export function HashMeetingPasscode(passcode: string): string {
  const trimmed = passcode.trim();
  if (trimmed.length < MIN_PASSCODE_LENGTH) {
    throw new Error(`Meeting passcode must be at least ${MIN_PASSCODE_LENGTH} characters long.`);
  }
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = scryptSync(trimmed, salt, SCRYPT_KEY_LENGTH).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/** Verifies a plaintext passcode against a stored `scrypt$<salt>$<hash>` digest in constant time. */
export function VerifyMeetingPasscode(passcode: string, storedHash: string | null | undefined): boolean {
  if (!passcode || !storedHash) {
    return false;
  }
  const parts = storedHash.split('$');
  const expectedParts = 3; // scrypt$<salt>$<hash> format has 3 segments
  if (parts.length !== expectedParts || parts[0] !== 'scrypt') {
    return false;
  }
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) {
    return false;
  }
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(passcode.trim(), saltHex, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Computes a hex SHA-256 hash of a waiting-room session nonce (`MeetingWaitingRoomEntry.SessionNonceHash`). */
export function HashSessionNonce(nonce: string): string {
  return createHash('sha256').update(nonce, 'utf8').digest('hex');
}

/** Verifies a waiting-room session nonce against its SHA-256 hex digest in constant time. */
export function VerifySessionNonce(nonce: string, storedHash: string): boolean {
  if (!nonce || !storedHash) {
    return false;
  }
  try {
    const actual = Buffer.from(HashSessionNonce(nonce), 'hex');
    const expected = Buffer.from(storedHash, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Normalizes an optional AccessPolicy string to a valid schema enum value. */
export function NormalizeAccessPolicy(
  raw?: string | null,
  fallback: MeetingAccessPolicyValue = 'AuthenticatedOnly',
): MeetingAccessPolicyValue {
  switch (raw?.trim().toLowerCase()) {
    case 'authenticatedonly':
    case 'authenticated_only':
      return 'AuthenticatedOnly';
    case 'invitedonly':
    case 'invited_only':
      return 'InvitedOnly';
    case 'passcode':
      return 'Passcode';
    case 'magiclink':
    case 'magic_link':
      return 'MagicLink';
    case 'open':
      return 'Open';
    default:
      return fallback;
  }
}

/** Normalizes an optional ScreenSharePolicy string to a valid schema enum value. */
export function NormalizeScreenSharePolicy(
  raw?: string | null,
  fallback: MeetingScreenSharePolicyValue = 'Everyone',
): MeetingScreenSharePolicyValue {
  switch (raw?.trim().toLowerCase()) {
    case 'hostonly':
    case 'host_only':
    case 'host-only':
      return 'HostOnly';
    case 'disabled':
      return 'Disabled';
    case 'everyone':
      return 'Everyone';
    default:
      return fallback;
  }
}

/** Normalizes an optional LockState string to `'Unlocked'` or `'Locked'`. */
export function NormalizeLockState(raw?: string | null): MeetingLockStateValue {
  return raw?.trim().toLowerCase() === 'locked' ? 'Locked' : 'Unlocked';
}

/**
 * Dual-key sliding-window rate limiter protecting meeting passcodes against both
 * single-origin (`clientIp::meetingId`) and distributed (`meetingId`) brute-force attacks.
 */
export class PasscodeRateLimiter extends BaseSingleton<PasscodeRateLimiter> {
  private readonly clientBuckets = new Map<string, AttemptBucket>();
  private readonly meetingBuckets = new Map<string, AttemptBucket>();

  public constructor() {
    super();
  }

  public static get Instance(): PasscodeRateLimiter {
    return PasscodeRateLimiter.getInstance<PasscodeRateLimiter>();
  }

  /** Clears all rate-limit buckets (for isolated test setup/teardown). */
  public ResetForTesting(): void {
    this.clientBuckets.clear();
    this.meetingBuckets.clear();
  }

  /** Checks whether a passcode attempt from `(clientKey, meetingID)` is permitted without consuming an attempt. */
  public Check(clientKey: string, meetingID: string, nowMs = Date.now()): PasscodeRateLimitCheck {
    const normalizedMeeting = meetingID.trim().toLowerCase();
    const compositeKey = `${clientKey.trim().toLowerCase()}::${normalizedMeeting}`;

    const clientTimes = this.prune(this.clientBuckets.get(compositeKey), nowMs);
    const meetingTimes = this.prune(this.meetingBuckets.get(normalizedMeeting), nowMs);

    const remainingClient = Math.max(0, PASSCODE_CLIENT_MAX_ATTEMPTS - clientTimes.length);
    const remainingMeeting = Math.max(0, PASSCODE_MEETING_MAX_ATTEMPTS - meetingTimes.length);

    if (clientTimes.length >= PASSCODE_CLIENT_MAX_ATTEMPTS) {
      const oldest = clientTimes[0] ?? nowMs;
      return {
        Allowed: false,
        RetryAfterSeconds: this.retryAfterSeconds(oldest, nowMs),
        RemainingClientAttempts: 0,
        RemainingMeetingAttempts: remainingMeeting,
        Reason: 'client_rate_limited',
      };
    }

    if (meetingTimes.length >= PASSCODE_MEETING_MAX_ATTEMPTS) {
      const oldest = meetingTimes[0] ?? nowMs;
      return {
        Allowed: false,
        RetryAfterSeconds: this.retryAfterSeconds(oldest, nowMs),
        RemainingClientAttempts: remainingClient,
        RemainingMeetingAttempts: 0,
        Reason: 'meeting_rate_limited',
      };
    }

    return {
      Allowed: true,
      RemainingClientAttempts: remainingClient,
      RemainingMeetingAttempts: remainingMeeting,
    };
  }

  /** Records a failed passcode verification for both `(clientKey, meetingID)` and `meetingID`. */
  public RecordFailure(clientKey: string, meetingID: string, nowMs = Date.now()): PasscodeRateLimitCheck {
    const normalizedMeeting = meetingID.trim().toLowerCase();
    const compositeKey = `${clientKey.trim().toLowerCase()}::${normalizedMeeting}`;

    const cBucket = this.clientBuckets.get(compositeKey) ?? { timestamps: [] };
    cBucket.timestamps = this.prune(cBucket, nowMs);
    cBucket.timestamps.push(nowMs);
    this.clientBuckets.set(compositeKey, cBucket);

    const mBucket = this.meetingBuckets.get(normalizedMeeting) ?? { timestamps: [] };
    mBucket.timestamps = this.prune(mBucket, nowMs);
    mBucket.timestamps.push(nowMs);
    this.meetingBuckets.set(normalizedMeeting, mBucket);

    return this.Check(clientKey, meetingID, nowMs);
  }

  /** Clears per-client failures after a valid passcode verification while preserving aggregate audit history. */
  public RecordSuccess(clientKey: string, meetingID: string): void {
    const compositeKey = `${clientKey.trim().toLowerCase()}::${meetingID.trim().toLowerCase()}`;
    this.clientBuckets.delete(compositeKey);
  }

  private prune(bucket: AttemptBucket | undefined, nowMs: number): number[] {
    if (!bucket) {
      return [];
    }
    const cutoff = nowMs - PASSCODE_RATE_WINDOW_MS;
    const kept = bucket.timestamps.filter((t) => t > cutoff);
    bucket.timestamps = kept;
    return kept;
  }

  private retryAfterSeconds(oldestAttemptMs: number, nowMs: number): number {
    const msPerSec = 1000; // millisecond-to-second conversion factor
    return Math.max(1, Math.ceil((oldestAttemptMs + PASSCODE_RATE_WINDOW_MS - nowMs) / msPerSec));
  }
}

/** Canonical MagicLink ResourceType string scoping external meeting sessions. */
export const MEETING_MAGIC_LINK_RESOURCE_TYPE = 'MJ: Meetings';

/** Structured scope descriptor bound onto guest meeting sessions and Magic Links. */
export interface MeetingMagicLinkScope {
  ResourceType: 'MJ: Meetings';
  ResourceID: string;
}

/**
 * Verifies whether the supplied Magic Link scopes grant access to `{ ResourceType: 'MJ: Meetings', ResourceID: meetingID }`.
 * Fails closed whenever `scopes` is missing or points to any other resource type or meeting ID.
 */
export function HasMeetingResourceScope(
  scopes: readonly MagicLinkScopeEntry[] | undefined,
  meetingID: string,
): boolean {
  if (!scopes || scopes.length === 0 || !meetingID) {
    return false;
  }
  return scopes.some(
    (s) =>
      s.resourceType?.trim() === MEETING_MAGIC_LINK_RESOURCE_TYPE &&
      Boolean(s.resourceId) &&
      UUIDsEqual(s.resourceId!, meetingID),
  );
}

/** Resolves a scoped MagicLinkScope descriptor for a meeting ID. */
export function BuildMeetingMagicLinkScope(meetingID: string): MeetingMagicLinkScope {
  return {
    ResourceType: 'MJ: Meetings',
    ResourceID: meetingID,
  };
}
