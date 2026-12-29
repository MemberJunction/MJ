/**
 * @fileoverview Tenant-neutral, pluggable challenge-storage contract for
 * {@link RealtimeSessionVerificationWorkflow}.
 *
 * By default, `RealtimeSessionVerificationWorkflow` stores email verification state inside
 * `AIAgentSession.Config` JSON (zero schema requirements, per-process serialisation). Applications
 * that require **multi-replica atomic compare-and-swap**, **persistent cross-channel lockout**,
 * **session-optional verification** (e.g. phone/IVR flows without an `AIAgentSession`), or
 * **multi-tenant quota isolation** supply a {@link VerificationChallengeStore} implementation on
 * `VerificationPorts.ChallengeStore` (or via
 * {@link RealtimeSessionVerificationService.ConfigureChallengeStore}).
 *
 * ## Design Invariants (Enforced by Contract & Conformance Suite)
 *
 * 1. **Tenant-neutral core:** Core never assumes an `OrganizationID`, `PersonID`, or app-specific
 *    tenant column. Callers compose opaque {@link ReserveChallengeInput.ScopeKey} and
 *    {@link VerificationQuotaBucket.Key} strings (for example prefixing keys with a tenant id so
 *    one tenant cannot exhaust another tenant's budget on a shared destination).
 * 2. **Time-window-bounded quotas & rollback refunds:** Every {@link VerificationQuotaBucket} MUST
 *    carry a finite, positive integer `WindowMs` (`1..2_147_483_647`) and positive integer `Limit`.
 *    Store implementations MUST predicate quota queries by that time window and key — never run
 *    unbounded full-table scans or table-wide locks. {@link VerificationChallengeStore.RollbackChallenge}
 *    MUST release/exclude the quota slot charged to the rolled-back unsent challenge.
 * 3. **Delivery-safe superseding ("earlier" = reserved before):**
 *    {@link VerificationChallengeStore.ReserveChallenge} MUST NOT void previously active challenges
 *    until {@link VerificationChallengeStore.ConfirmChallengeDelivered} is called after transport
 *    delivery succeeds. `ConfirmChallengeDelivered` voids only challenges reserved strictly BEFORE
 *    the confirmed challenge (including any consumed-but-not-yet-applied challenge on the same
 *    scope), never overlapping reservations created later. If delivery fails,
 *    {@link VerificationChallengeStore.RollbackChallenge} removes only the unsent challenge so any
 *    previously active code remains valid.
 * 4. **Atomic lockout, single-use consumption & two-phase bound-session apply:**
 *    - {@link VerificationChallengeStore.RedeemCodeAtomically} invokes `VerifyCodeHash` as an
 *      in-process synchronous callback inside the store's atomic transaction/lock (designed for row-
 *      locked SQL Server / PostgreSQL transactions, not single-statement or Lua-script stores).
 *    - Reaching `MaxCodeAttempts` voids the pending challenge (in addition to locking the scope),
 *      so both its code and its link are permanently dead (`invalid` / 410) until a fresh challenge
 *      is requested — mirroring the built-in flow without toggling live links based on lockout state.
 *    - When `BoundAgentSessionID !== null`, redeeming marks the challenge consumed (`ConsumedAtMs`)
 *      while leaving `SessionAppliedAtMs` unset until
 *      {@link VerificationChallengeStore.MarkChallengeSessionApplied} (or
 *      {@link VerificationChallengeStore.VoidChallenge}) is called. While consumed-but-unapplied and
 *      still before `ExpiresAtMs`:
 *      - re-presenting the exact same valid code or token re-enters completion (`{ Kind: 'verified' }`);
 *      - wrong codes still count against `MaxCodeAttempts` and can terminally void the challenge;
 *      - `GetChallengeStatus` and `ReserveChallenge` do NOT treat the scope as `'verified'`;
 *      - past `ExpiresAtMs`, recovery ends (`expired` on code, `invalid` on token).
 * 5. **Server-bound session ID:** `BoundAgentSessionID` is written ONLY at request time by
 *    {@link RealtimeSessionVerificationWorkflow} after authorizing the requesting principal.
 *    Redemption NEVER accepts a caller-supplied session id, and session routing (`OwnerUserID`,
 *    `ConversationExternalID`) is read fresh from `MutateSessionConfig`.
 *
 * @module @memberjunction/server/realtime-sessions
 */

import type { VerificationChannel } from './verificationPolicy.js';

/**
 * Time-window-bounded quota rule evaluated atomically by a {@link VerificationChallengeStore}.
 *
 * Every quota check MUST be bounded by a finite positive integer `WindowMs` so store queries remain
 * indexed and bounded in cost regardless of table history. `Key` is an opaque caller-supplied
 * string (apps compose their own tenant/scope prefix).
 */
export interface VerificationQuotaBucket {
    /** Opaque caller-defined bucket key (tenant-neutral — apps compose their own scope prefix). */
    Key: string;
    /** Maximum sends permitted within `WindowMs`. Must be a positive integer (`>= 1`). */
    Limit: number;
    /** Sliding or rolling time window in milliseconds. Must be a positive integer (`1..2_147_483_647`). */
    WindowMs: number;
    /** Optional diagnostic label (e.g. `'per_interaction'`, `'per_destination'`). */
    Name?: string;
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
    /** Keyed HMAC-SHA-256 digest of the normalised destination (phone/email) for indexed lookups. */
    DestinationHash?: string;
    /** Sanitised display name associated with this verification. */
    Name: string;
    /** Normalised email address associated with the subject (empty string on SMS). */
    Email: string;
    /** Masked last 4 digits of the phone number when `Channel === 'sms'` (never the raw phone). */
    PhoneLast4?: string;
    /** Server-authorized `AIAgentSession.ID` bound at request time, or `null` if session-less. */
    BoundAgentSessionID: string | null;
    /** Authenticated requesting principal's user ID, for optional cross-replica per-caller quotas. */
    CallerUserID?: string;
    /** Requesting caller's network address when available, for optional cross-replica per-IP quotas. */
    ClientIp?: string;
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
    | {
          Kind: 'already_verified';
          Channel?: VerificationChannel;
          VerifiedEmail?: string;
          VerifiedPhoneLast4?: string;
          VerifiedAt?: string;
      }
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
    /** Normalised email stored on the challenge (always `''` for SMS verification). */
    Email: string;
    /** Masked last 4 digits of the phone destination when `Channel === 'sms'`. */
    PhoneLast4?: string;
    /** Server-authorized `AIAgentSession.ID` bound at request time, or `null` if none. */
    BoundAgentSessionID: string | null;
    /**
     * ISO-8601 instant the challenge was first consumed (`ConsumedAt`). Preserved across retries of
     * a consumed-but-not-yet-applied bound-session challenge so idempotency checks compare against
     * the original consume instant.
     */
    VerifiedAtIso: string;
    /** Optional epoch ms matching {@link VerifiedAtIso} (the challenge's `ConsumedAt` instant). */
    ConsumedAtMs?: number;
}

/** Input passed to {@link VerificationChallengeStore.RedeemCodeAtomically}. */
export interface RedeemCodeAtomicallyInput {
    /** Opaque scope key identifying the verification target. */
    ScopeKey: string;
    /** Current server timestamp (epoch ms). */
    NowMs: number;
    /** Maximum consecutive failed attempts before voiding the challenge and locking out. */
    MaxCodeAttempts: number;
    /**
     * Synchronous constant-time predicate supplied by {@link RealtimeSessionVerificationWorkflow}
     * so the store never needs access to `CodeHashKey`. Invoked inside the store's atomic unit
     * (row-locked transaction); returns `true` iff the candidate's `CodeHash`/`CodeSalt` matches
     * the presented code.
     */
    VerifyCodeHash: (candidate: StoredChallengeCandidate) => boolean;
}

/** Result of {@link VerificationChallengeStore.RedeemCodeAtomically}. */
export type RedeemCodeAtomicallyResult =
    | { Kind: 'verified'; Challenge: StoredChallengeRecord }
    | {
          Kind: 'already_verified';
          Channel?: VerificationChannel;
          VerifiedEmail?: string;
          VerifiedPhoneLast4?: string;
          VerifiedAt?: string;
      }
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
    /** Verified email (if verified via email). */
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
     * delivered/active and supersedes any pending OR consumed-but-not-yet-applied challenges on
     * `scopeKey` that were reserved strictly BEFORE `challengeId` (never overlapping reservations
     * created later).
     *
     * **Failure guarantee:** If `ConfirmChallengeDelivered` throws AFTER transport delivery has
     * already dispatched the code/link, the workflow retries once and does NOT roll back the
     * challenge. Store implementations MUST keep reserved challenges redeemable until rolled back,
     * superseded, voided, or expired so a delivered code/link is not orphaned.
     */
    ConfirmChallengeDelivered(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /**
     * Called when transport delivery fails. Removes/voids ONLY the unsent `challengeId`, preserves
     * any previously active challenge for `scopeKey`, and releases/excludes the quota slot charged
     * to `challengeId` ("nothing was consumed").
     */
    RollbackChallenge(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /**
     * Atomically enforces lockout, checks expiry, evaluates `VerifyCodeHash` inside the atomic
     * transaction/lock, consumes the matched challenge (single-use CAS; for bound sessions enters
     * the consumed-but-not-applied recovery phase until {@link MarkChallengeSessionApplied} or
     * {@link VoidChallenge} is called) + resets failed attempts, OR increments failed attempts and
     * voids the challenge + locks out when `MaxCodeAttempts` is reached (including during recovery).
     */
    RedeemCodeAtomically(input: RedeemCodeAtomicallyInput): Promise<RedeemCodeAtomicallyResult>;

    /**
     * Atomically redeems a single-use opaque link token by `TokenHash` (checking expiry, voided/
     * superseded status, and single-use CAS). For bound sessions, re-presenting the same `TokenHash`
     * while consumed-but-not-applied and before `ExpiresAtMs` returns `{ Kind: 'verified' }` again.
     * Reaching `MaxCodeAttempts` on the code path voids the challenge permanently so its link
     * returns `{ Kind: 'invalid' }`; live links are never toggled off and back on by scope lockout.
     */
    RedeemTokenAtomically(input: RedeemTokenAtomicallyInput): Promise<RedeemTokenAtomicallyResult>;

    /**
     * Finalizes a consumed bound-session challenge after `AIAgentSession.Config` has been persisted.
     * Idempotent. Once called, the scope is reported as `'verified'` and further link redemptions
     * return `{ Kind: 'invalid' }`.
     */
    MarkChallengeSessionApplied(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /**
     * Terminally voids a challenge without marking the scope verified (used when a bound session
     * is deleted, closed, or already verified under a different identity so the challenge cannot
     * be re-presented and `GetChallengeStatus` never reports a false `'verified'` state). Idempotent.
     */
    VoidChallenge(challengeId: string, scopeKey: string, nowMs: number): Promise<void>;

    /** Reads durable verification and lockout state for `scopeKey`. */
    GetChallengeStatus(scopeKey: string, nowMs: number): Promise<ChallengeStoreStatus>;
}
