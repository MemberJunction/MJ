/**
 * @fileoverview Tenant-neutral, pluggable challenge-storage contract for
 * {@link RealtimeSessionVerificationWorkflow}.
 *
 * By default, `RealtimeSessionVerificationWorkflow` stores email verification state inside
 * `AIAgentSession.Config` JSON (zero schema requirements, per-process serialisation). Applications
 * that require **multi-replica atomic compare-and-swap**, **persistent cross-channel lockout**,
 * **session-optional verification** (e.g. phone/IVR flows without an `AIAgentSession`), or
 * **multi-tenant quota isolation** supply a {@link VerificationChallengeStore} implementation on
 * `VerificationPorts.ChallengeStore`.
 *
 * ## Design Invariants (Enforced by Contract)
 *
 * 1. **Tenant-neutral core:** Core never assumes an `OrganizationID`, `PersonID`, or app-specific
 *    tenant column. Callers compose opaque {@link ReserveChallengeInput.ScopeKey} and
 *    {@link VerificationQuotaBucket.Key} strings (for example prefixing keys with a tenant id so
 *    one tenant cannot exhaust another tenant's budget on a shared destination).
 * 2. **Time-window-bounded quotas:** Every {@link VerificationQuotaBucket} MUST carry a finite,
 *    positive `WindowMs` (`> 0`). Store implementations MUST predicate quota queries by that time
 *    window and key — never run unbounded full-table scans or table-wide locks.
 * 3. **Delivery-safe superseding:** {@link VerificationChallengeStore.ReserveChallenge} MUST NOT
 *    void previously active challenges until {@link VerificationChallengeStore.ConfirmChallengeDelivered}
 *    is called after transport delivery succeeds. If delivery fails,
 *    {@link VerificationChallengeStore.RollbackChallenge} removes only the unsent challenge so any
 *    previously active code remains valid.
 * 4. **Atomic lockout + single-use consumption:** {@link VerificationChallengeStore.RedeemCodeAtomically}
 *    MUST check lockout state, verify the candidate code hash, consume the challenge (single-use
 *    CAS), or increment the failed-attempt counter inside one atomic unit so concurrent guesses
 *    cannot bypass lockout or consume a challenge twice.
 * 5. **Server-bound session routing:** `BoundAgentSessionID` and `BoundSessionRouting` are written
 *    ONLY at request time by {@link RealtimeSessionVerificationWorkflow} after authorizing the
 *    requesting principal. Redemption NEVER accepts a caller-supplied session id.
 *
 * @module @memberjunction/server/realtime-sessions
 */

import type { VerificationChannel } from './verificationPolicy.js';

/**
 * Time-window-bounded quota rule evaluated atomically by a {@link VerificationChallengeStore}.
 *
 * Every quota check MUST be bounded by a finite positive `WindowMs` so store queries remain
 * indexed and bounded in cost regardless of table history. `Key` is an opaque caller-supplied
 * string (apps compose their own tenant/scope prefix).
 */
export interface VerificationQuotaBucket {
    /** Opaque caller-defined bucket key (tenant-neutral — apps compose their own scope prefix). */
    Key: string;
    /** Maximum sends permitted within `WindowMs`. Must be a finite positive integer (`>= 1`). */
    Limit: number;
    /** Sliding or rolling time window in milliseconds. Must be finite and `> 0`. */
    WindowMs: number;
    /** Optional diagnostic label (e.g. `'per_interaction'`, `'per_destination'`). */
    Name?: string;
}

/**
 * Session routing snapshot captured by {@link RealtimeSessionVerificationWorkflow} at request time
 * ONLY after authorizing the requesting principal against the session.
 */
export interface BoundSessionRoutingSnapshot {
    /** `AIAgentSession.UserID` of the authorized session. */
    OwnerUserID: string;
    /** `Conversation.ExternalID` scope key, or `null` when unstamped. */
    ScopeKey: string | null;
}

/**
 * Input passed to {@link VerificationChallengeStore.ReserveChallenge}.
 * Contains hashes and masked metadata only — never raw codes, raw tokens, or raw phone numbers.
 */
export interface ReserveChallengeInput {
    /** Opaque caller-supplied scope key identifying the verification target. */
    ScopeKey: string;
    /** Delivery channel (`'email'` or `'sms'`). */
    Channel: VerificationChannel;
    /** SHA-256 (base64url) of the raw link token. */
    TokenHash: string;
    /** Salted, server-keyed HMAC-SHA-256 (base64url) of the 6-digit code. */
    CodeHash: string;
    /** Random per-challenge salt used when computing `CodeHash`. */
    CodeSalt: string;
    /** Optional SHA-256 hash of the normalised destination (phone/email) for indexed lookups. */
    DestinationHash?: string;
    /** Sanitised display name associated with this verification. */
    Name: string;
    /** Normalised email address associated with the subject (empty string when none). */
    Email: string;
    /** Masked last 4 digits of the phone number when `Channel === 'sms'` (never the raw phone). */
    PhoneLast4?: string;
    /** Server-authorized `AIAgentSession.ID` bound at request time, or `null` if session-less. */
    BoundAgentSessionID: string | null;
    /** Session routing snapshot captured at request time when `BoundAgentSessionID` is set. */
    BoundSessionRouting: BoundSessionRoutingSnapshot | null;
    /** Current server timestamp (epoch ms). */
    NowMs: number;
    /** Expiration timestamp (epoch ms). */
    ExpiresAtMs: number;
    /** Minimum cooldown between sends for `ScopeKey` in milliseconds (`0` disables). */
    ResendCooldownMs: number;
    /** Time-window-bounded quota buckets evaluated atomically before reserving the challenge. */
    QuotaBuckets: ReadonlyArray<VerificationQuotaBucket>;
}

/** Result of {@link VerificationChallengeStore.ReserveChallenge}. */
export type ReserveChallengeResult =
    | { Kind: 'reserved'; ChallengeID: string; SendsRemaining?: number }
    | { Kind: 'locked_out'; RetryAfterSeconds: number; LockedUntilIso?: string }
    | { Kind: 'rate_limited'; RetryAfterSeconds: number; BucketName?: string }
    | { Kind: 'send_limit' }
    | { Kind: 'already_verified'; VerifiedEmail?: string; VerifiedPhoneLast4?: string; VerifiedAt?: string }
    | { Kind: 'error'; ErrorMessage: string };

/** Minimal candidate challenge fields exposed to the workflow's constant-time code verifier. */
export interface StoredChallengeCandidate {
    /** Store-assigned challenge identifier. */
    ChallengeID: string;
    /** Stored HMAC-SHA-256 code digest. */
    CodeHash: string;
    /** Per-challenge salt paired with `CodeHash`. */
    CodeSalt: string;
    /** Expiration timestamp (epoch ms). */
    ExpiresAtMs: number;
}

/** Stored challenge metadata returned on successful atomic redemption. */
export interface StoredChallengeRecord {
    /** Store-assigned challenge identifier. */
    ChallengeID: string;
    /** Opaque scope key originally passed to {@link ReserveChallengeInput.ScopeKey}. */
    ScopeKey: string;
    /** Delivery channel of the redeemed challenge. */
    Channel: VerificationChannel;
    /** Sanitised display name stored on the challenge. */
    Name: string;
    /** Normalised email stored on the challenge (may be `''` for phone-only SMS verification). */
    Email: string;
    /** Masked last 4 digits of the phone destination when `Channel === 'sms'`. */
    PhoneLast4?: string;
    /** Server-authorized `AIAgentSession.ID` bound at request time, or `null` if none. */
    BoundAgentSessionID: string | null;
    /** Session routing snapshot captured at request time when `BoundAgentSessionID` is set. */
    BoundSessionRouting: BoundSessionRoutingSnapshot | null;
    /** ISO-8601 instant the challenge was consumed. */
    VerifiedAtIso: string;
}

/** Input passed to {@link VerificationChallengeStore.RedeemCodeAtomically}. */
export interface RedeemCodeAtomicallyInput {
    /** Opaque scope key identifying the verification target. */
    ScopeKey: string;
    /** Current server timestamp (epoch ms). */
    NowMs: number;
    /** Maximum consecutive failed attempts before lockout. */
    MaxCodeAttempts: number;
    /**
     * Constant-time predicate supplied by {@link RealtimeSessionVerificationWorkflow} so the store
     * never needs access to `CodeHashKey`. Returns `true` iff the candidate's `CodeHash`/`CodeSalt`
     * matches the presented code.
     */
    VerifyCodeHash: (candidate: StoredChallengeCandidate) => boolean;
}

/** Result of {@link VerificationChallengeStore.RedeemCodeAtomically}. */
export type RedeemCodeAtomicallyResult =
    | { Kind: 'verified'; Challenge: StoredChallengeRecord }
    | { Kind: 'already_verified'; VerifiedEmail?: string; VerifiedPhoneLast4?: string; VerifiedAt?: string }
    | { Kind: 'no_pending' }
    | { Kind: 'expired' }
    | { Kind: 'invalid_code'; AttemptsRemaining: number }
    | { Kind: 'attempts_exhausted'; RetryAfterSeconds?: number; LockedUntilIso?: string }
    | { Kind: 'locked_out'; RetryAfterSeconds: number; LockedUntilIso?: string }
    | { Kind: 'error'; ErrorMessage: string };

/** Input passed to {@link VerificationChallengeStore.RedeemTokenAtomically}. */
export interface RedeemTokenAtomicallyInput {
    /** SHA-256 (base64url) of the raw opaque token presented on the public verify route. */
    TokenHash: string;
    /** Current server timestamp (epoch ms). */
    NowMs: number;
}

/** Result of {@link VerificationChallengeStore.RedeemTokenAtomically}. */
export type RedeemTokenAtomicallyResult =
    | { Kind: 'verified'; Challenge: StoredChallengeRecord }
    | { Kind: 'invalid' }
    | { Kind: 'error'; ErrorMessage: string };

/** Durable status snapshot returned by {@link VerificationChallengeStore.GetChallengeStatus}. */
export interface ChallengeStoreStatus {
    /** Current verification state for the scope. */
    VerificationState: 'unverified' | 'pending' | 'verified';
    /** True when the scope is currently under a failed-attempt lockout. */
    LockedOut?: boolean;
    /** Seconds remaining in the active lockout, if `LockedOut` is true. */
    RetryAfterSeconds?: number;
    /** Expiration ISO timestamp of the active pending challenge, if any. */
    ExpiresAt?: string;
    /** Remaining sends allowed, if known. */
    SendsRemaining?: number;
    /** Remaining failed code attempts before lockout, if known. */
    AttemptsRemaining?: number;
    /** Verified email (if verified). */
    VerifiedEmail?: string;
    /** Masked last 4 digits of the verified phone number (if verified via SMS). */
    VerifiedPhoneLast4?: string;
    /** ISO-8601 instant verification completed (if verified). */
    VerifiedAt?: string;
    /** Delivery channel (if verified or pending). */
    Channel?: VerificationChannel;
}

/**
 * Pluggable, tenant-neutral challenge & lockout persistence port for
 * {@link RealtimeSessionVerificationWorkflow}.
 */
export interface VerificationChallengeStore {
    /**
     * Atomically checks lockout, resend cooldown, and every time-window-bounded quota bucket, then
     * persists a new pending challenge WITHOUT voiding previously active challenges yet.
     */
    ReserveChallenge(input: ReserveChallengeInput): Promise<ReserveChallengeResult>;

    /**
     * Called ONLY after transport delivery (`SendSms`/`SendEmail`) succeeds. Marks `challengeId`
     * delivered/active and supersedes any earlier pending challenges for `scopeKey`.
     *
     * **Failure guarantee:** If `ConfirmChallengeDelivered` throws or fails AFTER transport delivery
     * has already dispatched the code/link to the user, the workflow will NOT roll back the
     * challenge. Store implementations MUST either keep the reserved challenge redeemable or
     * recover idempotently so a delivered code/link is not silently orphaned.
     */
    ConfirmChallengeDelivered(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /**
     * Called when transport delivery fails. Removes/voids ONLY the unsent `challengeId` while
     * preserving any previously active challenge for `scopeKey`.
     */
    RollbackChallenge(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /**
     * Atomically enforces lockout, checks expiry, evaluates `VerifyCodeHash`, consumes the matched
     * challenge (single-use CAS) + resets failed attempts, OR increments failed attempts and locks
     * out when `MaxCodeAttempts` is reached.
     */
    RedeemCodeAtomically(input: RedeemCodeAtomicallyInput): Promise<RedeemCodeAtomicallyResult>;

    /**
     * Atomically redeems a single-use link token by `TokenHash` (checking expiry and single-use CAS).
     */
    RedeemTokenAtomically(input: RedeemTokenAtomicallyInput): Promise<RedeemTokenAtomicallyResult>;

    /** Reads durable verification and lockout state for `scopeKey`. */
    GetChallengeStatus(scopeKey: string, nowMs: number): Promise<ChallengeStoreStatus>;
}
