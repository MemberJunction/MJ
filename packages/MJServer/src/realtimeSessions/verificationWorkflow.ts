/**
 * @fileoverview The orchestration of mid-session identity verification, written against **ports** so the
 * whole policy surface (every refusal, every limit, deadline extension, single use) is unit-testable
 * without a database, a mail server or a PubSub.
 *
 * {@link RealtimeSessionVerificationWorkflow} owns the decisions and their order; the injected
 * {@link VerificationPorts} own the side effects (read the session, write its `Config`, send the email,
 * publish the event, write the audit row). `RealtimeSessionVerificationService` wires the real ports.
 *
 * ## Operations
 *
 * | Operation | Caller | What it does |
 * |---|---|---|
 * | {@link RealtimeSessionVerificationWorkflow.RequestVerification} | the session's own principal | validates, applies policy + limits, stores a pending verification, emails link + code |
 * | {@link RealtimeSessionVerificationWorkflow.SubmitCode} | the session's own principal | redeems the typed code |
 * | {@link RealtimeSessionVerificationWorkflow.RedeemLink} | anyone holding the emailed link (public route) | redeems the link token |
 * | {@link RealtimeSessionVerificationWorkflow.GetStatus} | the session's own principal | reads the current state (the durable backstop for a missed event) |
 *
 * ## What a successful verification does — and does not do
 *
 * It records the verified identity on the session, **extends the session's deadline** when policy says
 * to, publishes `identity.verified`, and writes an audit entry. It does **not** create an MJ user, swap
 * the session's principal, or link a Person/User: the principal never changes, so ownership and
 * row-level security are untouched. Linking the verified email to a record is an application decision,
 * made by a server-side subscriber to the event.
 *
 * ## Concurrency
 *
 * Operations on one session are serialised in-process (a per-session mutex) so two simultaneous
 * redemptions cannot both pass, and every write re-reads the session's current state first. Across
 * *replicas* the database offers no compare-and-swap on `Config`, so strict single-use and attempt
 * counting are exact per instance and best-effort across them: the worst a cross-replica race can do is
 * let two simultaneous redemptions of the same valid secret both succeed (they converge on the same
 * verified identity) or let a burst of parallel guesses count as one attempt. The per-session attempt
 * rate limiter and the code's 6-digit space bound the latter.
 *
 * @module @memberjunction/server/realtimeSessions
 */

import { LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import type { IdentityVerifiedEventPayload } from '@memberjunction/ai-core-plus';
import { AuthorizeSessionAccess } from './sessionAccess.js';
import { SlidingWindowRateLimiter } from './SlidingWindowRateLimiter.js';
import {
    EvaluateEmailDomainPolicy,
    ParseEmailAddress,
    ParsePhoneDestination,
    ReadIdentityVerificationPolicyLayer,
    ResolveIdentityVerificationPolicy,
    ValidatePublicBaseUrl,
    ValidateVerifyLinkPath,
    type IdentityVerificationPolicy,
    type ResolvedIdentityVerificationPolicy,
    type VerificationChannel,
} from './verificationPolicy.js';
import {
    ComputeVerifiedDeadline,
    EvaluateRedemption,
    GenerateOpaqueVerificationToken,
    GenerateVerificationCode,
    HashVerificationCode,
    HashVerificationDestination,
    HashVerificationToken,
    HashesEqual,
    IsWellFormedOpaqueVerificationToken,
    IssueVerification,
    NormalizeVerificationCode,
    ParseConfigObject,
    ParseVerificationToken,
    ReadIdentityVerificationState,
    RedactProviderErrorText,
    SanitizeVerificationName,
    WriteIdentityVerificationState,
    type IdentityVerificationState,
    type VerifiedIdentity,
} from './verificationCore.js';
import { randomBytes } from 'node:crypto';
import { BuildVerificationEmailAsync, BuildVerificationSms } from './verificationPages.js';
import type {
    ChallengeStoreStatus,
    RedeemCodeAtomicallyResult,
    RedeemTokenAtomicallyResult,
    ReserveChallengeResult,
    StoredChallengeRecord,
    VerificationChallengeStore,
    VerificationQuotaBucket,
} from './verificationChallengeStore.js';

// ───────────────────────── ports ─────────────────────────

/** Who is calling. A `principal` is an authenticated GraphQL caller; a `link` is the public verify route. */
export type VerificationCaller =
    | {
          Kind: 'principal';
          /** The authenticated user the server built from the caller's token — the source of truth for ownership. */
          ContextUser: UserInfo;
          /** The request-scoped provider. */
          Provider: IMetadataProvider;
          /** The caller's network address, for abuse limits only. */
          ClientIp?: string;
      }
    | { Kind: 'link'; ClientIp?: string };

/** The principal variant of {@link VerificationCaller}. */
export type PrincipalCaller = Extract<VerificationCaller, { Kind: 'principal' }>;

/** A read of a session, reduced to what verification needs. */
export interface SessionSnapshot {
    AgentSessionID: string;
    /** `AIAgentSession.UserID`. */
    OwnerUserID: string;
    /** `Conversation.ExternalID` (anonymous scope id), or null. */
    ConversationExternalID: string | null;
    /** Whether the caller could read the session's conversation. */
    ConversationReadable: boolean;
    Status: 'Active' | 'Idle' | 'Closed';
    /** `AIAgentSession.Config` as stored. */
    ConfigRaw: string | null;
    /** When the session started, epoch ms. */
    StartedAtMs: number;
}

/** A read-modify-write of a session's `Config`: given the CURRENT snapshot, decide what to write. */
export type ConfigMutation<T> = (current: SessionSnapshot) => { NextConfigRaw: string | null; Outcome: T };

/** Result of {@link VerificationPorts.MutateSessionConfig}. */
export interface ConfigMutationResult<T> {
    /** The session as read just before the mutation; undefined when it could not be read. */
    Session?: SessionSnapshot;
    /** What the mutation returned; undefined when it never ran. */
    Outcome?: T;
    /** True when a write was requested AND succeeded. */
    Persisted: boolean;
    /** True ONLY when the target session record itself does not exist (as opposed to a transient fault). */
    NotFound?: boolean;
    /** Why a requested write (or the read) failed. */
    ErrorMessage?: string;
}

/** An email to send. */
export interface OutboundEmail {
    To: string;
    Subject: string;
    Text: string;
    Html: string;
}

/** An SMS message to send. */
export interface OutboundSms {
    To: string;
    Body: string;
}

/** What the audit trail records for a completed verification. */
export interface VerificationAuditEntry {
    AgentSessionID: string;
    OwnerUserID: string;
    Email: string;
    Method: VerifiedIdentity['Method'];
    /** Delivery channel (`'email'` or `'sms'`). Absent on legacy email entries. */
    Channel?: VerificationChannel;
    /** Masked last 4 digits of the verified phone number when `Channel === 'sms'`. */
    PhoneLast4?: string;
    ClientIp?: string;
    /** The session's deadline after verification, when it was extended. */
    MaxSessionDeadlineIso?: string;
}

/** Settings the workflow reads (resolved from server config by the service). */
export interface VerificationSettings {
    /** Master switch. Must be false when no {@link VerificationSettings.CodeHashKey} is available. */
    Enabled: boolean;
    /** Whether email delivery is configured (defaults to `true` when omitted for backwards compatibility). */
    EmailEnabled?: boolean;
    /** Whether SMS delivery is configured (defaults to `true` when omitted for backwards compatibility). */
    SmsEnabled?: boolean;
    /**
     * Server-only key the typed code is HMAC'd under before it is stored. It must never reach a client or a
     * session row: the session owner can read their own `Config`, and without this key a six-digit code
     * hash cannot be reversed offline. See `HashVerificationCode`.
     */
    CodeHashKey: string;
    /** Base policy layer from server config. */
    PolicyDefaults: IdentityVerificationPolicy;
    /** Base URL for the emailed link, no trailing slash; undefined ⇒ the feature cannot send. */
    PublicBaseUrl: string | undefined;
    /** Limits applied in memory (0 disables a limit). */
    RateLimits: {
        SendWindowMs: number;
        PerIpSends: number;
        PerEmailDomainSends: number;
        PerEmailSends: number;
        CodeAttemptWindowMs: number;
        PerSessionCodeAttempts: number;
    };
}

/** Every side effect the workflow needs. */
export interface VerificationPorts {
    GetSettings(): VerificationSettings;
    /** Current time, epoch ms. */
    Now(): number;
    /**
     * Loads a session as the CALLER (so row-level security is the first gate). For a `link` caller there is
     * no identity to load as, so the real port reads as the configured service principal.
     */
    LoadSession(agentSessionId: string, caller: VerificationCaller): Promise<SessionSnapshot | null>;
    /** Re-reads the session fresh, runs `mutate` on it, and persists the returned `Config` (trusted write). */
    MutateSessionConfig<T>(agentSessionId: string, caller: VerificationCaller, mutate: ConfigMutation<T>): Promise<ConfigMutationResult<T>>;
    /** Sends an email. Must not throw; reports failure in the result. */
    SendEmail(email: OutboundEmail): Promise<{ Success: boolean; ErrorMessage?: string }>;
    /** Optional SMS transport for `'sms'` channel verifications. Must not throw; reports failure in the result. */
    SendSms?(sms: OutboundSms): Promise<{ Success: boolean; ErrorMessage?: string }>;
    /**
     * Optional pluggable, tenant-neutral challenge & lockout store for multi-replica atomic CAS,
     * session-optional flows, and persistent lockout. When omitted, the built-in `AIAgentSession.Config`
     * flow is used.
     */
    ChallengeStore?: VerificationChallengeStore;
    /**
     * Required scope-authorization guard whenever `ChallengeStore` is used. Invoked by
     * `RequestChallengeVerification`, `SubmitChallengeCode`, and `GetChallengeStatus` BEFORE
     * reading/mutating `ChallengeStore`, consuming rate limits, or dispatching messages.
     *
     * Return strict `true` iff `caller` is permitted to operate on `scopeKey`. Missing or throwing
     * authorizers fail closed.
     */
    AuthorizeScope?(scopeKey: string, caller: PrincipalCaller): Promise<boolean>;
    /** Publishes `identity.verified` to the session. Must not throw. */
    PublishVerified(
        routing: { AgentSessionID: string; OwnerUserID: string; ScopeKey: string | null },
        payload: IdentityVerifiedEventPayload,
    ): { Success: boolean; ErrorMessage?: string };
    /** Records the audit entry. Must not throw. */
    WriteAudit(entry: VerificationAuditEntry): Promise<void>;
}

// ───────────────────────── results ─────────────────────────

/** Machine-readable failure reasons. Stable: clients branch on these. */
export type VerificationErrorCode =
    | 'verification_unavailable' // feature off / not configured
    | 'invalid_input' // missing/blank name or malformed session id
    | 'invalid_email' // not an acceptable address
    | 'invalid_phone' // not an acceptable E.164 phone number
    | 'session_not_found' // no such session, or not yours (indistinguishable on purpose)
    | 'session_closed' // the session has ended
    | 'domain_blocked' // the address's domain is on the block list
    | 'consumer_domain' // policy requires a business address
    | 'send_limit_reached' // the session has used all its verification emails
    | 'rate_limited' // too many requests (IP / domain / address / attempts)
    | 'locked_out' // temporarily locked after too many failed attempts
    | 'email_send_failed' // the email could not be delivered; nothing was consumed
    | 'sms_send_failed' // the SMS could not be delivered; nothing was consumed
    | 'no_pending_verification' // nothing to redeem
    | 'code_expired' // the pending verification expired
    | 'invalid_code' // wrong code
    | 'attempts_exhausted' // too many wrong codes; request a new one
    | 'invalid_link' // the link token is not redeemable (uniformly: unknown, malformed, expired, used)
    | 'persist_failed'; // the server could not record the outcome

/** Where a session stands. */
export type VerificationStateName = 'unverified' | 'pending' | 'verified';

/** Result of every workflow operation. */
export interface VerificationOperationResult {
    Success: boolean;
    /** The session's verification state after the operation (best knowledge; `unverified` on early refusals). */
    VerificationState: VerificationStateName;
    ErrorCode?: VerificationErrorCode;
    /** A message safe to show a person. */
    Message?: string;
    /** Delivery channel (`'email'` or `'sms'`). */
    Channel?: VerificationChannel;
    /** When the pending link/code expires (ISO). */
    ExpiresAt?: string;
    /** Verification emails this session may still trigger. */
    SendsRemaining?: number;
    /** Wrong code entries left before the pending verification is voided. */
    AttemptsRemaining?: number;
    /** Seconds to wait before retrying, when rate limited or locked out. */
    RetryAfterSeconds?: number;
    /** The verified address, once verified. */
    VerifiedEmail?: string;
    /** Masked last 4 digits of the verified phone number (never the raw phone), once verified via SMS. */
    VerifiedPhoneLast4?: string;
    /** When verification completed (ISO). */
    VerifiedAt?: string;
    /** The session's deadline after verification, when it was extended (ISO). */
    MaxSessionDeadlineIso?: string;
}

/** Input for {@link RealtimeSessionVerificationWorkflow.RequestChallengeVerification}. */
export interface RequestChallengeVerificationInput {
    /**
     * Opaque caller-supplied scope key identifying the verification target (tenant-neutral).
     * Must be authorized via `ports.AuthorizeScope` or derived strictly server-side after caller auth.
     */
    ScopeKey: string;
    /** Delivery channel (`'email'` or `'sms'`). */
    Channel: VerificationChannel;
    /** Destination address: email address when `Channel === 'email'`, E.164 phone number when `Channel === 'sms'`. */
    Destination: string;
    /** Display name associated with the person being verified. */
    Name: string;
    /**
     * Optional live `AIAgentSession.ID` to bind at request time. The workflow authorizes access as
     * the **requesting** principal (`caller`), never as a system user. Only a session bound here
     * receives `identity.verified` (and session-config verification/deadline updates) on redemption.
     */
    AgentSessionID?: string | null;
    /** Optional public verify mount path (defaults to `'/realtime/verify'`). Pass `null` to send code-only SMS without a magic link. */
    VerifyLinkPath?: string | null;
    /** Optional override for `PublicBaseUrl` when constructing the magic link URL. */
    PublicBaseUrl?: string | null;
    /** Optional TTL override in minutes (clamped to policy bounds `1..1440`; defaults to policy `linkTtlMinutes`). */
    TtlMinutes?: number;
    /** Minimum cooldown between consecutive sends for `ScopeKey` in milliseconds (default `0`; must be finite `>= 0`). */
    ResendCooldownMs?: number;
    /**
     * Time-window-bounded quota buckets checked atomically by the store (every bucket MUST have
     * finite `WindowMs > 0` and `Limit >= 1`). For `'sms'`, a default per-destination bucket
     * (5 sends per hour, keyed by hashed phone) is always enforced automatically alongside any
     * caller-supplied buckets.
     */
    QuotaBuckets?: ReadonlyArray<VerificationQuotaBucket>;
    /** Optional short sender/brand label for SMS messages (URLs stripped, capped at 40 chars). */
    BrandName?: string;
}

/**
 * Input for {@link RealtimeSessionVerificationWorkflow.SubmitChallengeCode}.
 * Deliberately omits `AgentSessionID`: session binding happens exclusively at request time.
 */
export interface SubmitChallengeCodeInput {
    /**
     * Opaque scope key originally passed to {@link RequestChallengeVerificationInput.ScopeKey}.
     * Must be authorized via `ports.AuthorizeScope` or derived strictly server-side after caller auth.
     */
    ScopeKey: string;
    /** Six-digit code entered or spoken by the person. */
    Code: string;
    /** Optional override for maximum failed attempts before lockout (clamped `1..10`; defaults to policy `maxCodeAttempts`). */
    MaxCodeAttempts?: number;
}

/** Default per-destination SMS quota applied in addition to any caller buckets. */
export const DEFAULT_SMS_DESTINATION_QUOTA_LIMIT = 5;
/** Default sliding window (1 hour) for the built-in SMS per-destination quota. */
export const DEFAULT_SMS_DESTINATION_QUOTA_WINDOW_MS = 3_600_000;
/** Upper bound (signed 32-bit timer ceiling, ms) accepted for store quota bucket windows. */
const MAX_QUOTA_BUCKET_WINDOW_MS = 2_147_483_647;
/** Milliseconds per second for retry-after calculations. */
const MS_PER_SECOND = 1000;
/** Milliseconds per minute for challenge TTL calculation. */
const MS_PER_MINUTE = 60_000;

/** Builds a failure result. */
function failure(
    code: VerificationErrorCode,
    message: string,
    extra: Partial<VerificationOperationResult> = {},
): VerificationOperationResult {
    return { Success: false, VerificationState: 'unverified', ErrorCode: code, Message: message, ...extra };
}

/** Result for a session that is already verified (idempotent success). */
function alreadyVerified(state: IdentityVerificationState): VerificationOperationResult {
    const isSms = state.Verified?.Channel === 'sms';
    return {
        Success: true,
        VerificationState: 'verified',
        ...(state.Verified?.Channel ? { Channel: state.Verified.Channel } : {}),
        VerifiedEmail: isSms ? undefined : state.Verified?.Email || undefined,
        ...(state.Verified?.PhoneLast4 ? { VerifiedPhoneLast4: state.Verified.PhoneLast4 } : {}),
        VerifiedAt: state.Verified?.VerifiedAt,
        Message: isSms ? 'Your identity is already verified.' : 'Your email is already verified.',
    };
}

const SESSION_NOT_FOUND = 'Session not found.';
const UNAVAILABLE = 'Email verification is not available.';

// ───────────────────────── workflow ─────────────────────────

/** Mutation outcomes of the request step. */
type StoreOutcome = { Kind: 'stored'; SendCount: number } | { Kind: 'already_verified' } | { Kind: 'send_limit' };

/** Mutation outcome of a redemption: the engine's decision plus the deadline it wrote. */
interface RedemptionMutationOutcome {
    Decision: ReturnType<typeof EvaluateRedemption>;
    DeadlineIso: string | undefined;
}

/**
 * The decisions and their order. See the module header for the contract.
 */
export class RealtimeSessionVerificationWorkflow {
    private readonly ipLimiter: SlidingWindowRateLimiter;
    private readonly domainLimiter: SlidingWindowRateLimiter;
    private readonly emailLimiter: SlidingWindowRateLimiter;
    private readonly smsDestinationLimiter: SlidingWindowRateLimiter;
    private readonly codeLimiter: SlidingWindowRateLimiter;
    private readonly locks = new Map<string, Promise<void>>();

    constructor(private readonly ports: VerificationPorts) {
        const limits = ports.GetSettings().RateLimits;
        this.ipLimiter = new SlidingWindowRateLimiter({ Limit: limits.PerIpSends, WindowMs: limits.SendWindowMs });
        this.domainLimiter = new SlidingWindowRateLimiter({ Limit: limits.PerEmailDomainSends, WindowMs: limits.SendWindowMs });
        this.emailLimiter = new SlidingWindowRateLimiter({ Limit: limits.PerEmailSends, WindowMs: limits.SendWindowMs });
        this.smsDestinationLimiter = new SlidingWindowRateLimiter({
            Limit: DEFAULT_SMS_DESTINATION_QUOTA_LIMIT,
            WindowMs: DEFAULT_SMS_DESTINATION_QUOTA_WINDOW_MS,
        });
        this.codeLimiter = new SlidingWindowRateLimiter({ Limit: limits.PerSessionCodeAttempts, WindowMs: limits.CodeAttemptWindowMs });
    }

    /** Whether the feature is switched on. */
    public get IsEnabled(): boolean {
        return this.ports.GetSettings().Enabled;
    }

    /**
     * Asks to verify `Email` for the caller's session: validates, applies policy and limits, stores a
     * pending verification (hashes only) and emails a one-time link plus a typed code.
     *
     * Nothing is consumed unless the email is actually sent: a delivery failure rolls the stored state back.
     */
    public async RequestVerification(
        input: { AgentSessionID: string; Name: string; Email: string },
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        const settings = this.ports.GetSettings();
        if (!settings.Enabled || settings.EmailEnabled === false || !settings.PublicBaseUrl) {
            return failure('verification_unavailable', UNAVAILABLE);
        }
        const name = SanitizeVerificationName(input.Name);
        if (!name) {
            return failure('invalid_input', 'Please enter your name.');
        }
        const email = ParseEmailAddress(input.Email);
        if (!email.Ok) {
            return failure('invalid_email', 'Please enter a valid email address.');
        }
        return this.withSessionLock(input.AgentSessionID, async () => {
            const access = await this.authorize(input.AgentSessionID, caller, false);
            if (access.Ok === false) {
                return access.Result;
            }
            const state = ReadIdentityVerificationState(access.Session.ConfigRaw, ReadIdentityVerificationPolicyLayer);
            if (state.Verified) {
                return alreadyVerified(state);
            }
            const policy = ResolveIdentityVerificationPolicy([settings.PolicyDefaults, state.Policy]);
            const refusal = this.checkRequestRefusals(email, state, policy, caller);
            return refusal ?? this.issueAndSend(access.Session, { Email: email.Email, Name: name }, policy, caller, settings);
        });
    }

    /**
     * Redeems the typed code for the caller's session. Wrong entries are counted against the pending
     * verification and void it at `maxCodeAttempts`; submissions are also rate limited per session.
     */
    public async SubmitCode(
        input: { AgentSessionID: string; Code: string },
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        const settings = this.ports.GetSettings();
        if (!settings.Enabled) {
            return failure('verification_unavailable', UNAVAILABLE);
        }
        if (!IsValidUUID(input.AgentSessionID)) {
            return failure('session_not_found', SESSION_NOT_FOUND);
        }
        const gate = this.codeLimiter.TryConsume(input.AgentSessionID.toLowerCase(), this.ports.Now());
        if (!gate.Allowed) {
            return failure('rate_limited', 'Too many attempts. Please wait a moment and try again.', {
                RetryAfterSeconds: Math.ceil(gate.RetryAfterMs / 1000),
            });
        }
        const code = NormalizeVerificationCode(input.Code);
        if (!code) {
            // Cannot match any stored code, so it must not burn the person's attempts either.
            return failure('invalid_code', 'That code is not valid. Check it and try again.');
        }
        return this.withSessionLock(input.AgentSessionID, async () => {
            const access = await this.authorize(input.AgentSessionID, caller, false);
            if (access.Ok === false) {
                return access.Result;
            }
            return this.redeem(input.AgentSessionID, caller, { Kind: 'code', Code: code, AgentSessionID: input.AgentSessionID });
        });
    }

    /**
     * Redeems a verification link token. The capability IS the token, so there is no principal;
     * every failure — malformed, unknown, expired, used, voided — is the same result so the
     * response cannot be used to learn anything about a session or challenge.
     *
     * Routes session-bound tokens (`mj_rv_<session>_<rand>`) to the built-in `Session.Config` path
     * and opaque store tokens (`mj_rv_<64hex>`) to {@link RedeemChallengeLink} when `ChallengeStore`
     * is configured.
     */
    public async RedeemLink(token: string, caller: Extract<VerificationCaller, { Kind: 'link' }>): Promise<VerificationOperationResult> {
        if (!this.ports.GetSettings().Enabled) {
            return failure('verification_unavailable', UNAVAILABLE);
        }
        const parsed = ParseVerificationToken(token);
        if (parsed) {
            return this.withSessionLock(parsed.AgentSessionID, () =>
                this.redeem(parsed.AgentSessionID, caller, { Kind: 'token', Token: token }),
            );
        }
        if (this.ports.ChallengeStore && IsWellFormedOpaqueVerificationToken(token)) {
            return this.RedeemChallengeLink(token, caller);
        }
        return failure('invalid_link', 'This link is no longer valid.');
    }

    /**
     * Reads the session's verification state. This is the **durable** counterpart of the
     * `identity.verified` event: a subscriber that was disconnected when the event fired recovers by
     * asking here.
     */
    public async GetStatus(input: { AgentSessionID: string }, caller: PrincipalCaller): Promise<VerificationOperationResult> {
        const settings = this.ports.GetSettings();
        if (!settings.Enabled) {
            return failure('verification_unavailable', UNAVAILABLE);
        }
        const access = await this.authorize(input.AgentSessionID, caller, true);
        if (access.Ok === false) {
            return access.Result;
        }
        const state = ReadIdentityVerificationState(access.Session.ConfigRaw, ReadIdentityVerificationPolicyLayer);
        if (state.Verified) {
            return alreadyVerified(state);
        }
        const policy = ResolveIdentityVerificationPolicy([settings.PolicyDefaults, state.Policy]);
        const pendingLive = state.Pending && Date.parse(state.Pending.ExpiresAt) > this.ports.Now() ? state.Pending : undefined;
        return {
            Success: true,
            VerificationState: pendingLive ? 'pending' : 'unverified',
            ExpiresAt: pendingLive?.ExpiresAt,
            SendsRemaining: Math.max(0, policy.maxSendsPerSession - state.SendCount),
            AttemptsRemaining: pendingLive ? Math.max(0, policy.maxCodeAttempts - pendingLive.CodeAttempts) : undefined,
        };
    }

    // ───────────── store-backed multi-channel operations (Email + SMS) ─────────────

    /**
     * Issues a store-backed verification challenge over `'email'` or `'sms'`.
     *
     * - Requires `ports.ChallengeStore`, `ports.AuthorizeScope`, a usable `CodeHashKey`, and the
     *   requested channel's transport/configuration (checked BEFORE any limiter, reservation, or
     *   session write — fail-closed otherwise).
     * - On `'sms'`, `VerifiedEmail` is NEVER populated (always `''`); unproven caller-supplied
     *   email addresses are never accepted or emitted.
     * - On `'sms'`, ALWAYS enforces the built-in keyed per-destination bucket (`5` sends / hour)
     *   **in addition to** any caller-supplied `QuotaBuckets`, plus in-process rate-limit floors
     *   that count every attempt reaching transport without refunding failures.
     * - If `input.AgentSessionID` is supplied, runs under `withSessionLock`, authorizes the session
     *   as the requesting principal (`caller`), refuses if already verified, layers the session's
     *   `Policy` snapshot and `SendCount` budget, and increments `SendCount` only after confirmed
     *   delivery (matching the built-in rollback-on-failure behavior).
     * - Reserves the challenge atomically WITHOUT voiding prior active challenges; supersedes prior
     *   challenges only after delivery succeeds (retrying `ConfirmChallengeDelivered` once on fault
     *   and returning `pending` if the message was already sent), and rolls back only the unsent
     *   challenge on delivery failure (refunding store quota).
     * - Redacts exact secrets (`code`, `token`, `linkUrl`), phones, and emails from untrusted
     *   provider/store error logs; never redacts MJ's own internal UUID error strings.
     * - Session-less verifications (`AgentSessionID` omitted) log a server status line on completion;
     *   the calling host owns application-level audit persistence when no `AIAgentSession` is bound.
     */
    public async RequestChallengeVerification(
        input: RequestChallengeVerificationInput,
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        if (input.Channel !== 'email' && input.Channel !== 'sms') {
            return failure('invalid_input', 'Verification channel must be email or sms.');
        }
        const channel: VerificationChannel = input.Channel;
        const store = this.ports.ChallengeStore;
        const settings = this.ports.GetSettings();
        if (!store || !settings.Enabled || !settings.CodeHashKey) {
            return failure('verification_unavailable', 'Identity verification is not available.', { Channel: channel });
        }

        // Check requested channel availability BEFORE any rate limit, store reservation, or session write.
        const sendSms = this.ports.SendSms ? this.ports.SendSms.bind(this.ports) : undefined;
        if (channel === 'sms' && (settings.SmsEnabled === false || !sendSms)) {
            return failure('verification_unavailable', 'SMS verification is not available.', { Channel: 'sms' });
        }
        if (channel === 'email' && settings.EmailEnabled === false) {
            return failure('verification_unavailable', UNAVAILABLE, { Channel: 'email' });
        }

        const scopeKey = (input.ScopeKey ?? '').trim();
        if (!scopeKey) {
            return failure('invalid_input', 'Verification scope is required.', { Channel: channel });
        }
        const name = SanitizeVerificationName(input.Name);
        if (!name) {
            return failure('invalid_input', 'Please enter a valid name.', { Channel: channel });
        }
        if (input.TtlMinutes !== undefined && (typeof input.TtlMinutes !== 'number' || !Number.isInteger(input.TtlMinutes) || input.TtlMinutes < 1)) {
            return failure('invalid_input', 'TtlMinutes must be a positive integer.', { Channel: channel });
        }
        if (
            input.ResendCooldownMs !== undefined &&
            (typeof input.ResendCooldownMs !== 'number' ||
                !Number.isInteger(input.ResendCooldownMs) ||
                input.ResendCooldownMs < 0 ||
                input.ResendCooldownMs > Number.MAX_SAFE_INTEGER)
        ) {
            return failure('invalid_input', 'ResendCooldownMs must be a non-negative integer.', { Channel: channel });
        }
        const resendCooldownMs = input.ResendCooldownMs ?? 0;

        if (input.QuotaBuckets !== undefined && !Array.isArray(input.QuotaBuckets)) {
            return failure('invalid_input', 'QuotaBuckets must be an array.', { Channel: channel });
        }
        const callerBuckets = input.QuotaBuckets ?? [];
        for (const bucket of callerBuckets) {
            if (
                typeof bucket !== 'object' ||
                bucket === null ||
                typeof bucket.Key !== 'string' ||
                !bucket.Key.trim() ||
                typeof bucket.Limit !== 'number' ||
                !Number.isInteger(bucket.Limit) ||
                bucket.Limit < 1 ||
                typeof bucket.WindowMs !== 'number' ||
                !Number.isInteger(bucket.WindowMs) ||
                bucket.WindowMs < 1 ||
                bucket.WindowMs > MAX_QUOTA_BUCKET_WINDOW_MS
            ) {
                return failure(
                    'invalid_input',
                    'Every quota bucket must specify a non-empty key, positive integer limit, and positive integer WindowMs.',
                    { Channel: channel },
                );
            }
        }

        // Validate host-supplied link parts before authorization/store work.
        if (channel === 'email' && input.VerifyLinkPath === null) {
            return failure('invalid_input', 'Email verification requires a verify link path.', { Channel: 'email' });
        }
        let verifyPath = '/realtime/verify';
        if (input.VerifyLinkPath !== undefined && input.VerifyLinkPath !== null) {
            const pathCheck = ValidateVerifyLinkPath(input.VerifyLinkPath);
            if (pathCheck.Ok === false) {
                return failure('invalid_input', pathCheck.Reason, { Channel: channel });
            }
            verifyPath = pathCheck.Path;
        }
        const includeLink = input.VerifyLinkPath !== null;

        let effectiveBaseUrl: string | undefined;
        if (input.PublicBaseUrl !== undefined) {
            if (input.PublicBaseUrl !== null) {
                const urlCheck = ValidatePublicBaseUrl(input.PublicBaseUrl);
                if (urlCheck.Ok === false) {
                    return failure('invalid_input', urlCheck.Reason, { Channel: channel });
                }
                effectiveBaseUrl = urlCheck.Url;
            }
        } else if (settings.PublicBaseUrl) {
            const urlCheck = ValidatePublicBaseUrl(settings.PublicBaseUrl);
            if (urlCheck.Ok === false) {
                if (channel === 'email' || includeLink) {
                    return failure('verification_unavailable', UNAVAILABLE, { Channel: channel });
                }
            } else {
                effectiveBaseUrl = urlCheck.Url;
            }
        }
        if (channel === 'email' && !effectiveBaseUrl) {
            return failure('verification_unavailable', UNAVAILABLE, { Channel: 'email' });
        }

        const scopeCheck = await this.authorizeScope(scopeKey, caller);
        if (scopeCheck === 'missing_authorizer') {
            return failure('verification_unavailable', 'Identity verification is not available.', { Channel: channel });
        }
        if (scopeCheck === 'denied') {
            return failure('session_not_found', SESSION_NOT_FOUND, { Channel: channel });
        }

        const requestedSessionId =
            input.AgentSessionID !== undefined && input.AgentSessionID !== null && input.AgentSessionID.trim() !== ''
                ? input.AgentSessionID.trim()
                : null;

        const runRequest = async (boundSession: SessionSnapshot | null): Promise<VerificationOperationResult> => {
            const sessionState = boundSession
                ? ReadIdentityVerificationState(boundSession.ConfigRaw, ReadIdentityVerificationPolicyLayer)
                : undefined;
            if (sessionState?.Verified) {
                return alreadyVerified(sessionState);
            }

            const policy = ResolveIdentityVerificationPolicy([
                settings.PolicyDefaults,
                sessionState?.Policy,
                input.TtlMinutes !== undefined ? { linkTtlMinutes: input.TtlMinutes } : undefined,
            ]);

            let normalizedDestination: string;
            let emailDomain: string | undefined;
            let storedEmail = '';
            let phoneLast4: string | undefined;

            if (channel === 'sms') {
                const parsedPhone = ParsePhoneDestination(input.Destination);
                if (parsedPhone.Ok === false) {
                    return failure('invalid_phone', 'Please provide a valid phone number.', { Channel: 'sms' });
                }
                normalizedDestination = parsedPhone.Phone;
                phoneLast4 = parsedPhone.Last4;
                // SMS verification proves phone possession only; the result never carries an email address.
                storedEmail = '';
            } else {
                const parsedEmail = ParseEmailAddress(input.Destination);
                if (parsedEmail.Ok === false) {
                    return failure('invalid_email', 'Please enter a valid email address.', { Channel: 'email' });
                }
                const domainDecision = EvaluateEmailDomainPolicy(parsedEmail.Domain, policy);
                if (domainDecision.Allowed === false) {
                    return domainDecision.Reason === 'domain_blocked'
                        ? failure('domain_blocked', 'Email addresses from that domain cannot be used here.', { Channel: 'email' })
                        : failure('consumer_domain', 'Please use your work email address.', { Channel: 'email' });
                }
                normalizedDestination = parsedEmail.Email;
                emailDomain = parsedEmail.Domain;
                storedEmail = parsedEmail.Email;
            }

            if (sessionState && sessionState.SendCount >= policy.maxSendsPerSession) {
                return failure('send_limit_reached', 'The maximum number of verification messages has been reached.', {
                    Channel: channel,
                    SendsRemaining: 0,
                });
            }

            // Always compute the keyed destination HMAC server-side from the normalised destination so
            // callers cannot supply rotating hashes or reverse phone numbers offline.
            const destinationHash = HashVerificationDestination(normalizedDestination, settings.CodeHashKey);

            // In-process rate-limit floor: counts every attempt reaching reserve/transport and NEVER
            // refunds failed transport calls (preventing endless cycling of failing destinations).
            // Skip per-IP floor when ClientIp is absent (server-to-server callers) rather than bucketing
            // everyone under `undefined`.
            const nowMs = this.ports.Now();
            const floorRefusal = this.checkChallengeInProcessFloor(channel, destinationHash, normalizedDestination, emailDomain, caller.ClientIp, nowMs);
            if (floorRefusal) {
                return floorRefusal;
            }

            // On SMS, always enforce the built-in per-destination quota bucket in addition to
            // any caller-supplied buckets (caller buckets never displace it).
            const effectiveQuotaBuckets: ReadonlyArray<VerificationQuotaBucket> =
                channel === 'sms'
                    ? [
                          {
                              Key: `sms-dest:${destinationHash}`,
                              Limit: DEFAULT_SMS_DESTINATION_QUOTA_LIMIT,
                              WindowMs: DEFAULT_SMS_DESTINATION_QUOTA_WINDOW_MS,
                              Name: 'default_sms_per_destination',
                          },
                          ...callerBuckets,
                      ]
                    : callerBuckets;

            const expiresAtMs = nowMs + policy.linkTtlMinutes * MS_PER_MINUTE;
            const expiresAtIso = new Date(expiresAtMs).toISOString();
            const code = GenerateVerificationCode();
            const codeSalt = randomBytes(16).toString('base64url');
            const codeHash = HashVerificationCode(code, codeSalt, scopeKey, settings.CodeHashKey);
            const token = GenerateOpaqueVerificationToken();
            const tokenHash = HashVerificationToken(token);
            const linkUrl = includeLink && effectiveBaseUrl ? `${effectiveBaseUrl}${verifyPath}/${token}` : undefined;
            const secrets = [code, token, linkUrl];

            let reserved: ReserveChallengeResult;
            try {
                reserved = await store.ReserveChallenge({
                    ScopeKey: scopeKey,
                    Channel: channel,
                    TokenHash: tokenHash,
                    CodeHash: codeHash,
                    CodeSalt: codeSalt,
                    DestinationHash: destinationHash,
                    Name: name,
                    Email: storedEmail,
                    PhoneLast4: phoneLast4,
                    BoundAgentSessionID: boundSession?.AgentSessionID ?? null,
                    CallerUserID: caller.ContextUser.ID,
                    ClientIp: caller.ClientIp,
                    NowMs: nowMs,
                    ExpiresAtMs: expiresAtMs,
                    ResendCooldownMs: resendCooldownMs,
                    QuotaBuckets: effectiveQuotaBuckets,
                });
            } catch (err) {
                LogError(`RealtimeSessionVerification: ReserveChallenge threw: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err), secrets)}`);
                return failure('persist_failed', 'We could not start verification. Please try again.', { Channel: channel });
            }

            if (reserved.Kind === 'already_verified') {
                const verifiedChannel = reserved.Channel ?? channel;
                const isSms = verifiedChannel === 'sms' || (!!reserved.VerifiedPhoneLast4 && !reserved.Channel);
                return {
                    Success: true,
                    VerificationState: 'verified',
                    Channel: verifiedChannel,
                    VerifiedEmail: isSms ? undefined : reserved.VerifiedEmail || undefined,
                    VerifiedPhoneLast4: reserved.VerifiedPhoneLast4,
                    VerifiedAt: reserved.VerifiedAt,
                    Message: 'Identity is already verified.',
                };
            }
            if (reserved.Kind === 'locked_out') {
                return failure('locked_out', 'Verification is temporarily locked due to too many failed attempts.', {
                    Channel: channel,
                    RetryAfterSeconds: reserved.RetryAfterSeconds,
                });
            }
            if (reserved.Kind === 'rate_limited') {
                return failure('rate_limited', 'Too many verification requests. Please try again later.', {
                    Channel: channel,
                    RetryAfterSeconds: reserved.RetryAfterSeconds,
                });
            }
            if (reserved.Kind === 'send_limit') {
                return failure('send_limit_reached', 'The maximum number of verification messages has been reached.', {
                    Channel: channel,
                    SendsRemaining: 0,
                });
            }
            if (reserved.Kind !== 'reserved') {
                LogError(`RealtimeSessionVerification: reserve failed for scope: ${RedactProviderErrorText(reserved.ErrorMessage, secrets)}`);
                return failure('persist_failed', 'We could not start verification. Please try again.', { Channel: channel });
            }

            let delivery: { Success: boolean; ErrorMessage?: string };
            try {
                if (channel === 'sms' && sendSms) {
                    const body = BuildVerificationSms({
                        Code: code,
                        LinkUrl: linkUrl,
                        TtlMinutes: policy.linkTtlMinutes,
                        BrandName: input.BrandName,
                    });
                    delivery = await sendSms({ To: normalizedDestination, Body: body });
                } else {
                    const emailContent = await BuildVerificationEmailAsync({
                        Name: name,
                        Code: code,
                        LinkUrl: linkUrl ?? `${effectiveBaseUrl}${verifyPath}/${token}`,
                        TtlMinutes: policy.linkTtlMinutes,
                    });
                    delivery = await this.ports.SendEmail({
                        To: normalizedDestination,
                        Subject: emailContent.Subject,
                        Text: emailContent.Text,
                        Html: emailContent.Html,
                    });
                }
            } catch (err) {
                delivery = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
            }

            if (!delivery.Success) {
                LogError(
                    `RealtimeSessionVerification: ${channel} delivery failed: ${RedactProviderErrorText(delivery.ErrorMessage, secrets)}`,
                );
                try {
                    await store.RollbackChallenge(reserved.ChallengeID, scopeKey, this.ports.Now());
                } catch (rollbackErr) {
                    LogError(
                        `RealtimeSessionVerification: rollback failed for challenge ${reserved.ChallengeID}: ${RedactProviderErrorText(rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr), secrets)}`,
                    );
                }
                return channel === 'sms'
                    ? failure('sms_send_failed', 'We could not send the verification message. Please try again later.', { Channel: 'sms' })
                    : failure('email_send_failed', 'We could not send the email. Please check the address and try again.', { Channel: 'email' });
            }

            // Delivery already dispatched the code/link. Retry ConfirmChallengeDelivered once on fault;
            // if both attempts throw, keep the reserved challenge redeemable and return `pending` so
            // the delivered secret is never stranded.
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    await store.ConfirmChallengeDelivered(reserved.ChallengeID, scopeKey, this.ports.Now());
                    break;
                } catch (confirmErr) {
                    LogError(
                        `RealtimeSessionVerification: ConfirmChallengeDelivered attempt ${attempt + 1} threw after send for challenge ${reserved.ChallengeID}: ${RedactProviderErrorText(confirmErr instanceof Error ? confirmErr.message : String(confirmErr), secrets)}`,
                    );
                }
            }

            let sessionSendsRemaining: number | undefined;
            if (boundSession) {
                // Increment session SendCount only after delivery succeeded (matching built-in rollback
                // behavior where failed sends never burn session send budget).
                const counted = await this.ports.MutateSessionConfig<{ SendCount: number }>(
                    boundSession.AgentSessionID,
                    caller,
                    (current) => {
                        const currentState = ReadIdentityVerificationState(current.ConfigRaw, ReadIdentityVerificationPolicyLayer);
                        if (currentState.Verified) {
                            return { NextConfigRaw: null, Outcome: { SendCount: currentState.SendCount } };
                        }
                        const nextCount = currentState.SendCount + 1;
                        return {
                            NextConfigRaw: WriteIdentityVerificationState(current.ConfigRaw, { ...currentState, SendCount: nextCount }),
                            Outcome: { SendCount: nextCount },
                        };
                    },
                );
                if (counted.Persisted && counted.Outcome) {
                    sessionSendsRemaining = Math.max(0, policy.maxSendsPerSession - counted.Outcome.SendCount);
                } else if (!counted.Persisted && counted.ErrorMessage) {
                    LogError(
                        `RealtimeSessionVerification: failed to increment SendCount on session ${boundSession.AgentSessionID}: ${RedactProviderErrorText(counted.ErrorMessage, secrets)}`,
                    );
                }
            }

            const effectiveSendsRemaining =
                reserved.SendsRemaining !== undefined && sessionSendsRemaining !== undefined
                    ? Math.min(reserved.SendsRemaining, sessionSendsRemaining)
                    : (sessionSendsRemaining ?? reserved.SendsRemaining);

            return {
                Success: true,
                VerificationState: 'pending',
                Channel: channel,
                ExpiresAt: expiresAtIso,
                SendsRemaining: effectiveSendsRemaining,
                Message:
                    channel === 'sms'
                        ? linkUrl
                            ? 'We texted you a verification code and link.'
                            : 'We texted you a verification code.'
                        : 'We emailed you a link and a code.',
            };
        };

        if (requestedSessionId) {
            if (!IsValidUUID(requestedSessionId)) {
                return failure('session_not_found', SESSION_NOT_FOUND, { Channel: channel });
            }
            return this.withSessionLock(requestedSessionId, async () => {
                const access = await this.authorize(requestedSessionId, caller, false);
                if (access.Ok === false) {
                    return { ...access.Result, Channel: channel };
                }
                return runRequest(access.Session);
            });
        }

        return runRequest(null);
    }

    /**
     * Redeems a typed/spoken 6-digit code against `ports.ChallengeStore` atomically (checking
     * lockout and single-use CAS in one store operation).
     *
     * - Enforces mandatory `ports.AuthorizeScope` and an in-process per-scope attempt floor before
     *   touching the store.
     * - Session binding is read exclusively from the challenge row written at request time; any
     *   session id supplied at redeem time is ignored.
     */
    public async SubmitChallengeCode(
        input: SubmitChallengeCodeInput,
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        const store = this.ports.ChallengeStore;
        const settings = this.ports.GetSettings();
        if (!store || !settings.Enabled || !settings.CodeHashKey) {
            return failure('verification_unavailable', 'Identity verification is not available.');
        }
        const scopeKey = (input.ScopeKey ?? '').trim();
        if (!scopeKey) {
            return failure('invalid_input', 'Verification scope is required.');
        }
        if (
            input.MaxCodeAttempts !== undefined &&
            (typeof input.MaxCodeAttempts !== 'number' || !Number.isInteger(input.MaxCodeAttempts) || input.MaxCodeAttempts < 1)
        ) {
            return failure('invalid_input', 'MaxCodeAttempts must be a positive integer.');
        }
        const scopeCheck = await this.authorizeScope(scopeKey, caller);
        if (scopeCheck === 'missing_authorizer') {
            return failure('verification_unavailable', 'Identity verification is not available.');
        }
        if (scopeCheck === 'denied') {
            return failure('session_not_found', SESSION_NOT_FOUND);
        }
        const gate = this.codeLimiter.TryConsume(`scope:${scopeKey.toLowerCase()}`, this.ports.Now());
        if (!gate.Allowed) {
            return failure('rate_limited', 'Too many attempts. Please wait a moment and try again.', {
                RetryAfterSeconds: Math.ceil(gate.RetryAfterMs / MS_PER_SECOND),
            });
        }
        const code = NormalizeVerificationCode(input.Code);
        if (!code) {
            return failure('invalid_code', 'That code is not valid. Check it and try again.');
        }
        const policy = ResolveIdentityVerificationPolicy([
            settings.PolicyDefaults,
            input.MaxCodeAttempts !== undefined ? { maxCodeAttempts: input.MaxCodeAttempts } : undefined,
        ]);

        let redeemed: RedeemCodeAtomicallyResult;
        try {
            redeemed = await store.RedeemCodeAtomically({
                ScopeKey: scopeKey,
                NowMs: this.ports.Now(),
                MaxCodeAttempts: policy.maxCodeAttempts,
                VerifyCodeHash: (candidate) => {
                    const expected = HashVerificationCode(code, candidate.CodeSalt, scopeKey, settings.CodeHashKey);
                    return HashesEqual(expected, candidate.CodeHash);
                },
            });
        } catch (err) {
            LogError(`RealtimeSessionVerification: RedeemCodeAtomically threw: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err), [code])}`);
            return failure('persist_failed', 'We could not check that code. Please try again.');
        }

        switch (redeemed.Kind) {
            case 'verified':
                return this.completeChallengeVerification(redeemed.Challenge, 'code', caller);
            case 'already_verified': {
                const isSms = redeemed.Channel === 'sms' || (!!redeemed.VerifiedPhoneLast4 && !redeemed.Channel);
                return {
                    Success: true,
                    VerificationState: 'verified',
                    ...(redeemed.Channel ? { Channel: redeemed.Channel } : {}),
                    VerifiedEmail: isSms ? undefined : redeemed.VerifiedEmail || undefined,
                    VerifiedPhoneLast4: redeemed.VerifiedPhoneLast4,
                    VerifiedAt: redeemed.VerifiedAt,
                    Message: 'Identity is already verified.',
                };
            }
            case 'locked_out':
                return failure('locked_out', 'Verification is temporarily locked due to too many failed attempts.', {
                    RetryAfterSeconds: redeemed.RetryAfterSeconds,
                    AttemptsRemaining: 0,
                });
            case 'attempts_exhausted':
                return failure('attempts_exhausted', 'Too many incorrect codes. Request a new one.', {
                    AttemptsRemaining: 0,
                    RetryAfterSeconds: redeemed.RetryAfterSeconds,
                });
            case 'no_pending':
                return failure('no_pending_verification', 'There is no verification waiting. Request a new code.');
            case 'expired':
                return failure('code_expired', 'That code has expired. Request a new one.');
            case 'invalid_code':
                return failure('invalid_code', 'That code is not correct.', {
                    VerificationState: 'pending',
                    AttemptsRemaining: redeemed.AttemptsRemaining,
                });
            case 'error':
            default:
                LogError(`RealtimeSessionVerification: code redemption failed: ${RedactProviderErrorText(redeemed.ErrorMessage, [code])}`);
                return failure('persist_failed', 'We could not check that code. Please try again.');
        }
    }

    /**
     * Redeems an opaque 256-bit magic-link token against `ports.ChallengeStore` atomically.
     * Returns a uniform `invalid_link` refusal for malformed, unknown, expired, or used tokens.
     */
    public async RedeemChallengeLink(
        token: string,
        caller: Extract<VerificationCaller, { Kind: 'link' }>,
    ): Promise<VerificationOperationResult> {
        const store = this.ports.ChallengeStore;
        if (!store || !this.ports.GetSettings().Enabled) {
            return failure('verification_unavailable', 'Identity verification is not available.');
        }
        if (!IsWellFormedOpaqueVerificationToken(token)) {
            return failure('invalid_link', 'This link is no longer valid.');
        }
        let redeemed: RedeemTokenAtomicallyResult;
        try {
            redeemed = await store.RedeemTokenAtomically({
                TokenHash: HashVerificationToken(token),
                NowMs: this.ports.Now(),
            });
        } catch (err) {
            LogError(`RealtimeSessionVerification: RedeemTokenAtomically threw: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err), [token])}`);
            return failure('persist_failed', 'We could not record your verification. Please try again.');
        }
        if (redeemed.Kind === 'verified') {
            return this.completeChallengeVerification(redeemed.Challenge, 'link', caller);
        }
        if (redeemed.Kind === 'error') {
            LogError(`RealtimeSessionVerification: link redemption failed: ${RedactProviderErrorText(redeemed.ErrorMessage, [token])}`);
            return failure('persist_failed', 'We could not record your verification. Please try again.');
        }
        return failure('invalid_link', 'This link is no longer valid.');
    }

    /**
     * Reads durable verification and lockout state from `ports.ChallengeStore`.
     * Enforces mandatory `ports.AuthorizeScope` before reading the store.
     */
    public async GetChallengeStatus(
        input: { ScopeKey: string },
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        const store = this.ports.ChallengeStore;
        if (!store || !this.ports.GetSettings().Enabled) {
            return failure('verification_unavailable', 'Identity verification is not available.');
        }
        const scopeKey = (input.ScopeKey ?? '').trim();
        if (!scopeKey) {
            return failure('invalid_input', 'Verification scope is required.');
        }
        const scopeCheck = await this.authorizeScope(scopeKey, caller);
        if (scopeCheck === 'missing_authorizer') {
            return failure('verification_unavailable', 'Identity verification is not available.');
        }
        if (scopeCheck === 'denied') {
            return failure('session_not_found', SESSION_NOT_FOUND);
        }
        let status: ChallengeStoreStatus;
        try {
            status = await store.GetChallengeStatus(scopeKey, this.ports.Now());
        } catch (err) {
            LogError(`RealtimeSessionVerification: GetChallengeStatus threw: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err))}`);
            return failure('persist_failed', 'We could not read verification status. Please try again.');
        }
        if (status.LockedOut) {
            return failure('locked_out', 'Verification is temporarily locked due to too many failed attempts.', {
                Channel: status.Channel,
                RetryAfterSeconds: status.RetryAfterSeconds,
                AttemptsRemaining: 0,
            });
        }
        const isSms = status.Channel === 'sms' || (!!status.VerifiedPhoneLast4 && !status.Channel);
        return {
            Success: true,
            VerificationState: status.VerificationState,
            Channel: status.Channel,
            ExpiresAt: status.ExpiresAt,
            SendsRemaining: status.SendsRemaining,
            AttemptsRemaining: status.AttemptsRemaining,
            VerifiedEmail: isSms ? undefined : status.VerifiedEmail || undefined,
            VerifiedPhoneLast4: status.VerifiedPhoneLast4,
            VerifiedAt: status.VerifiedAt,
        };
    }

    /**
     * Enforces mandatory `ports.AuthorizeScope` fail-closed. Missing authorizer is a configuration
     * fault (`missing_authorizer` → `verification_unavailable`); any non-`true` return or thrown
     * exception is refused (`denied` → `session_not_found`).
     */
    private async authorizeScope(scopeKey: string, caller: PrincipalCaller): Promise<'allowed' | 'denied' | 'missing_authorizer'> {
        if (typeof this.ports.AuthorizeScope !== 'function') {
            LogError('RealtimeSessionVerification: ChallengeStore requires ports.AuthorizeScope; refusing request fail-closed.');
            return 'missing_authorizer';
        }
        try {
            return (await this.ports.AuthorizeScope(scopeKey, caller)) === true ? 'allowed' : 'denied';
        } catch (err) {
            LogError(
                `RealtimeSessionVerification: AuthorizeScope threw for user ${caller.ContextUser.ID}: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err))}`,
            );
            return 'denied';
        }
    }

    /**
     * In-process send-rate floor on the store path. Counts every attempt reaching reserve/transport
     * and refunds NOTHING on transport failure so callers cannot cycle failing destinations endlessly.
     * Skips the per-IP floor when `clientIp` is absent (server-to-server callers).
     */
    private checkChallengeInProcessFloor(
        channel: VerificationChannel,
        destinationHash: string,
        normalizedEmail: string,
        emailDomain: string | undefined,
        clientIp: string | undefined,
        nowMs: number,
    ): VerificationOperationResult | null {
        const trimmedIp = clientIp?.trim();
        const decisions = [
            trimmedIp ? this.ipLimiter.TryConsume(trimmedIp, nowMs) : { Allowed: true, RetryAfterMs: 0 },
            ...(channel === 'sms'
                ? [this.smsDestinationLimiter.TryConsume(destinationHash, nowMs)]
                : [
                      emailDomain ? this.domainLimiter.TryConsume(emailDomain, nowMs) : { Allowed: true, RetryAfterMs: 0 },
                      this.emailLimiter.TryConsume(normalizedEmail, nowMs),
                  ]),
        ];
        const refused = decisions.find((decision) => !decision.Allowed);
        if (!refused) {
            return null;
        }
        return failure('rate_limited', 'Too many verification requests. Please try again later.', {
            Channel: channel,
            RetryAfterSeconds: Math.ceil(refused.RetryAfterMs / MS_PER_SECOND),
        });
    }

    /**
     * Completes a store-backed verification:
     * 1. When a session was authorized & bound at request time, runs inside `withSessionLock`:
     *    - Reads the session fresh; deleted or closed sessions are terminal (challenge voided via
     *      `VoidChallenge`, non-retryable refusal).
     *    - If the session is already verified under a *different* identity, voids this challenge
     *      via `VoidChallenge` (never marks applied, never overwrites, never publishes/audits) and
     *      returns the session's existing verified identity (or `invalid_link` for link callers).
     *    - If the session already holds THIS challenge's verification (retry after a fault between
     *      `Config` write and `MarkChallengeSessionApplied`), provides **at-least-once publish**
     *      and **exactly-once audit** (no duplicate audit row), then calls `MarkChallengeSessionApplied`.
     *    - On fresh persistence, publishes `identity.verified` using fresh `sessionUpdate.Session`
     *      routing, writes the audit row once, and calls `MarkChallengeSessionApplied`.
     *    - On transient write failure (`!Persisted` on an open session), returns `persist_failed`
     *      WITHOUT marking applied or voiding so retry on the same code/link succeeds before expiry.
     * 2. When `BoundAgentSessionID === null` (session-less), logs a server status line and returns
     *    verified; the calling host owns application-level audit rows for session-less verifications.
     */
    private async completeChallengeVerification(
        challenge: StoredChallengeRecord,
        method: VerifiedIdentity['Method'],
        caller: VerificationCaller,
    ): Promise<VerificationOperationResult> {
        // SMS verification proves phone possession only; the result never carries an email address.
        const verifiedEmail = challenge.Channel === 'sms' ? '' : challenge.Email;
        const verifiedPhoneLast4 = challenge.Channel === 'sms' ? challenge.PhoneLast4 : undefined;
        const store = this.ports.ChallengeStore;

        if (!challenge.BoundAgentSessionID) {
            LogStatus(`RealtimeSessionVerification: session-less scope verified by ${challenge.Channel}/${method}.`);
            return {
                Success: true,
                VerificationState: 'verified',
                Channel: challenge.Channel,
                VerifiedEmail: verifiedEmail || undefined,
                VerifiedPhoneLast4: verifiedPhoneLast4,
                VerifiedAt: challenge.VerifiedAtIso,
                Message: "You're verified.",
            };
        }

        const boundSessionId = challenge.BoundAgentSessionID;
        // Compare against the challenge's consume instant (`ConsumedAtMs` / `VerifiedAtIso`).
        const consumedAtMs = challenge.ConsumedAtMs ?? Date.parse(challenge.VerifiedAtIso);

        type BoundSessionMutationOutcome =
            | { Kind: 'written'; DeadlineIso: string | undefined }
            | { Kind: 'already_matched_this_challenge'; DeadlineIso: string | undefined }
            | { Kind: 'already_verified_other'; ExistingState: IdentityVerificationState }
            | { Kind: 'session_closed' };

        // Note: a completion already under way for a challenge that gets superseded mid-flight still
        // verifies the session because the caller already proved possession of that valid code/link.
        return this.withSessionLock(boundSessionId, async () => {
            const settings = this.ports.GetSettings();
            const verifiedRecord: VerifiedIdentity = {
                Email: verifiedEmail,
                Name: challenge.Name,
                VerifiedAt: challenge.VerifiedAtIso,
                Method: method,
                Channel: challenge.Channel,
                ...(verifiedPhoneLast4 ? { PhoneLast4: verifiedPhoneLast4 } : {}),
            };
            const sessionUpdate = await this.ports.MutateSessionConfig<BoundSessionMutationOutcome>(
                boundSessionId,
                caller,
                (current) => {
                    if (current.Status === 'Closed') {
                        return { NextConfigRaw: null, Outcome: { Kind: 'session_closed' } };
                    }
                    const state = ReadIdentityVerificationState(current.ConfigRaw, ReadIdentityVerificationPolicyLayer);
                    if (state.Verified) {
                        const existingChannel = state.Verified.Channel ?? 'email';
                        const existingMs = Date.parse(state.Verified.VerifiedAt);
                        const destinationMatches =
                            challenge.Channel === 'sms'
                                ? !!verifiedPhoneLast4 && state.Verified.PhoneLast4 === verifiedPhoneLast4
                                : state.Verified.Email === verifiedEmail;
                        // Unparseable VerifiedAt fails the comparison and falls through to already_verified_other -> void.
                        const instantMatches =
                            Number.isFinite(existingMs) && Number.isFinite(consumedAtMs) && existingMs >= consumedAtMs;
                        if (existingChannel === challenge.Channel && destinationMatches && instantMatches) {
                            return {
                                NextConfigRaw: null,
                                Outcome: { Kind: 'already_matched_this_challenge', DeadlineIso: readDeadline(current.ConfigRaw) },
                            };
                        }
                        return {
                            NextConfigRaw: null,
                            Outcome: { Kind: 'already_verified_other', ExistingState: state },
                        };
                    }
                    const policy = ResolveIdentityVerificationPolicy([settings.PolicyDefaults, state.Policy]);
                    const nextDeadline = ComputeVerifiedDeadline({
                        CurrentDeadlineIso: readDeadline(current.ConfigRaw),
                        SessionStartedAtMs: current.StartedAtMs,
                        VerifiedMaxSeconds: policy.verifiedMaxSeconds,
                    });
                    const { Pending: _dropped, ...rest } = state;
                    const nextState: IdentityVerificationState = { ...rest, Verified: verifiedRecord };
                    return {
                        NextConfigRaw: WriteIdentityVerificationState(current.ConfigRaw, nextState, nextDeadline),
                        Outcome: { Kind: 'written', DeadlineIso: nextDeadline },
                    };
                },
            );

            // Terminal: bound session itself no longer exists (deleted between request and redemption).
            if (sessionUpdate.NotFound) {
                await this.voidChallengeBestEffort(store, challenge);
                return caller.Kind === 'link'
                    ? failure('invalid_link', 'This link is no longer valid.')
                    : failure('session_not_found', SESSION_NOT_FOUND, { Channel: challenge.Channel });
            }

            // Transient fault during session load/mutation (no service principal, DB timeout, thrown
            // exception): leave the consumed challenge unapplied so retrying completes verification.
            if (!sessionUpdate.Session || !sessionUpdate.Outcome) {
                LogError(
                    `RealtimeSessionVerification: transient failure loading/updating bound session ${boundSessionId}: ${RedactProviderErrorText(sessionUpdate.ErrorMessage)}`,
                );
                return failure('persist_failed', 'We could not record your verification on the session. Please try again.', {
                    Channel: challenge.Channel,
                });
            }

            // Terminal: bound session closed before redemption completed.
            if (sessionUpdate.Outcome.Kind === 'session_closed') {
                await this.voidChallengeBestEffort(store, challenge);
                return caller.Kind === 'link'
                    ? failure('invalid_link', 'This link is no longer valid.')
                    : failure('session_closed', 'This conversation has ended.', { Channel: challenge.Channel });
            }

            // Terminal: bound session was already verified under a different identity. Void this
            // challenge (never mark applied) so the scope is not falsely reported verified.
            if (sessionUpdate.Outcome.Kind === 'already_verified_other') {
                await this.voidChallengeBestEffort(store, challenge);
                return caller.Kind === 'link'
                    ? failure('invalid_link', 'This link is no longer valid.')
                    : alreadyVerified(sessionUpdate.Outcome.ExistingState);
            }

            const freshSession = sessionUpdate.Session;

            // Recovery retry after a fault between Config write and MarkChallengeSessionApplied:
            // at-least-once publish (clients tolerate repeated identity.verified) and per-process
            // exactly-once audit (only the attempt that performed the Config write writes the audit row).
            if (sessionUpdate.Outcome.Kind === 'already_matched_this_challenge') {
                const deadlineIso = sessionUpdate.Outcome.DeadlineIso;
                this.ports.PublishVerified(
                    {
                        AgentSessionID: boundSessionId,
                        OwnerUserID: freshSession.OwnerUserID,
                        ScopeKey: freshSession.ConversationExternalID,
                    },
                    {
                        VerifiedEmail: verifiedEmail,
                        VerifiedName: challenge.Name,
                        VerifiedAt: challenge.VerifiedAtIso,
                        Method: method,
                        Channel: challenge.Channel,
                        ...(verifiedPhoneLast4 ? { VerifiedPhoneLast4: verifiedPhoneLast4 } : {}),
                        ...(deadlineIso ? { MaxSessionDeadlineIso: deadlineIso } : {}),
                    },
                );
                const marked = await this.markChallengeApplied(store, challenge);
                if (!marked) {
                    return failure('persist_failed', 'We could not finalize your verification. Please try again.', {
                        Channel: challenge.Channel,
                    });
                }
                return {
                    Success: true,
                    VerificationState: 'verified',
                    Channel: challenge.Channel,
                    VerifiedEmail: verifiedEmail || undefined,
                    VerifiedPhoneLast4: verifiedPhoneLast4,
                    VerifiedAt: challenge.VerifiedAtIso,
                    MaxSessionDeadlineIso: deadlineIso,
                    Message: "You're verified.",
                };
            }

            // Transient DB/write failure on an open session: leave challenge unapplied so retry succeeds.
            if (!sessionUpdate.Persisted) {
                LogError(
                    `RealtimeSessionVerification: failed to update bound session ${boundSessionId} after challenge redemption: ${RedactProviderErrorText(sessionUpdate.ErrorMessage)}`,
                );
                return failure('persist_failed', 'We could not record your verification on the session. Please try again.', {
                    Channel: challenge.Channel,
                });
            }

            const deadlineIso = sessionUpdate.Outcome.DeadlineIso;
            this.ports.PublishVerified(
                {
                    AgentSessionID: boundSessionId,
                    OwnerUserID: freshSession.OwnerUserID,
                    ScopeKey: freshSession.ConversationExternalID,
                },
                {
                    VerifiedEmail: verifiedEmail,
                    VerifiedName: challenge.Name,
                    VerifiedAt: challenge.VerifiedAtIso,
                    Method: method,
                    Channel: challenge.Channel,
                    ...(verifiedPhoneLast4 ? { VerifiedPhoneLast4: verifiedPhoneLast4 } : {}),
                    ...(deadlineIso ? { MaxSessionDeadlineIso: deadlineIso } : {}),
                },
            );
            await this.ports.WriteAudit({
                AgentSessionID: boundSessionId,
                OwnerUserID: freshSession.OwnerUserID,
                Email: verifiedEmail,
                Method: method,
                Channel: challenge.Channel,
                PhoneLast4: verifiedPhoneLast4,
                ClientIp: caller.ClientIp,
                MaxSessionDeadlineIso: deadlineIso,
            });
            const marked = await this.markChallengeApplied(store, challenge);
            if (!marked) {
                return failure('persist_failed', 'We could not finalize your verification. Please try again.', {
                    Channel: challenge.Channel,
                });
            }
            LogStatus(
                `RealtimeSessionVerification: session ${boundSessionId} verified by ${challenge.Channel}/${method}${deadlineIso ? `; deadline extended to ${deadlineIso}` : ''}.`,
            );
            return {
                Success: true,
                VerificationState: 'verified',
                Channel: challenge.Channel,
                VerifiedEmail: verifiedEmail || undefined,
                VerifiedPhoneLast4: verifiedPhoneLast4,
                VerifiedAt: challenge.VerifiedAtIso,
                MaxSessionDeadlineIso: deadlineIso,
                Message: "You're verified.",
            };
        });
    }

    /** Finalizes a bound challenge in the store after session Config persistence; returns false on store error. */
    private async markChallengeApplied(
        store: VerificationChallengeStore | undefined,
        challenge: StoredChallengeRecord,
    ): Promise<boolean> {
        if (!store) {
            return true;
        }
        try {
            await store.MarkChallengeSessionApplied(challenge.ChallengeID, challenge.ScopeKey, this.ports.Now());
            return true;
        } catch (err) {
            LogError(
                `RealtimeSessionVerification: MarkChallengeSessionApplied failed for challenge ${challenge.ChallengeID}: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err))}`,
            );
            return false;
        }
    }

    /** Best-effort void on terminal bound-session refusal (deleted, closed, or already verified by another identity). */
    private async voidChallengeBestEffort(
        store: VerificationChallengeStore | undefined,
        challenge: StoredChallengeRecord,
    ): Promise<void> {
        if (!store) {
            return;
        }
        try {
            await store.VoidChallenge(challenge.ChallengeID, challenge.ScopeKey, this.ports.Now());
        } catch (err) {
            LogError(
                `RealtimeSessionVerification: VoidChallenge failed for challenge ${challenge.ChallengeID}: ${RedactProviderErrorText(err instanceof Error ? err.message : String(err))}`,
            );
        }
    }

    // ───────────── request internals ─────────────

    /** The policy and limit refusals of a request, in order; null when the request may proceed. */
    private checkRequestRefusals(
        email: { Email: string; Domain: string },
        state: IdentityVerificationState,
        policy: ResolvedIdentityVerificationPolicy,
        caller: PrincipalCaller,
    ): VerificationOperationResult | null {
        const domain = EvaluateEmailDomainPolicy(email.Domain, policy);
        if (domain.Allowed === false) {
            return domain.Reason === 'domain_blocked'
                ? failure('domain_blocked', 'Email addresses from that domain cannot be used here.')
                : failure('consumer_domain', 'Please use your work email address.');
        }
        if (state.SendCount >= policy.maxSendsPerSession) {
            return failure('send_limit_reached', 'The maximum number of verification emails for this conversation has been reached.', {
                SendsRemaining: 0,
            });
        }
        return this.checkSendRateLimits(email, caller.ClientIp);
    }

    /** Applies the per-IP, per-domain and per-address send limits; null when all admit the send. */
    private checkSendRateLimits(email: { Email: string; Domain: string }, clientIp: string | undefined): VerificationOperationResult | null {
        const now = this.ports.Now();
        const decisions = [
            clientIp ? this.ipLimiter.TryConsume(clientIp, now) : { Allowed: true, RetryAfterMs: 0 },
            this.domainLimiter.TryConsume(email.Domain, now),
            this.emailLimiter.TryConsume(email.Email, now),
        ];
        const refused = decisions.find((decision) => !decision.Allowed);
        if (!refused) {
            return null;
        }
        return failure('rate_limited', 'Too many verification requests. Please try again later.', {
            RetryAfterSeconds: Math.ceil(refused.RetryAfterMs / 1000),
        });
    }

    /** Stores the pending verification, emails it, and rolls the store back if the email cannot be sent. */
    private async issueAndSend(
        session: SessionSnapshot,
        recipient: { Email: string; Name: string },
        policy: ResolvedIdentityVerificationPolicy,
        caller: PrincipalCaller,
        settings: VerificationSettings,
    ): Promise<VerificationOperationResult> {
        const issued = IssueVerification({
            AgentSessionID: session.AgentSessionID,
            Email: recipient.Email,
            Name: recipient.Name,
            TtlMinutes: policy.linkTtlMinutes,
            NowMs: this.ports.Now(),
            CodeHashKey: settings.CodeHashKey,
        });
        const stored = await this.ports.MutateSessionConfig<StoreOutcome>(session.AgentSessionID, caller, (current) => {
            const state = ReadIdentityVerificationState(current.ConfigRaw, ReadIdentityVerificationPolicyLayer);
            if (state.Verified) {
                return { NextConfigRaw: null, Outcome: { Kind: 'already_verified' } };
            }
            if (state.SendCount >= policy.maxSendsPerSession) {
                return { NextConfigRaw: null, Outcome: { Kind: 'send_limit' } };
            }
            const next: IdentityVerificationState = { ...state, SendCount: state.SendCount + 1, Pending: issued.Pending };
            return { NextConfigRaw: WriteIdentityVerificationState(current.ConfigRaw, next), Outcome: { Kind: 'stored', SendCount: next.SendCount } };
        });
        const early = this.requestStoreRefusal(stored);
        if (early || stored.Outcome?.Kind !== 'stored') {
            return early ?? failure('persist_failed', 'We could not start verification. Please try again.');
        }
        const email = await BuildVerificationEmailAsync({
            Name: recipient.Name,
            Code: issued.Code,
            LinkUrl: `${settings.PublicBaseUrl}/realtime/verify/${issued.Token}`,
            TtlMinutes: policy.linkTtlMinutes,
        });
        const sent = await this.ports.SendEmail({ To: recipient.Email, Subject: email.Subject, Text: email.Text, Html: email.Html });
        if (!sent.Success) {
            LogError(`RealtimeSessionVerification: email to the verifier of session ${session.AgentSessionID} failed: ${RedactProviderErrorText(sent.ErrorMessage)}`);
            await this.rollbackPending(session.AgentSessionID, caller, issued.Pending.TokenHash);
            return failure('email_send_failed', 'We could not send the email. Please check the address and try again.');
        }
        return {
            Success: true,
            VerificationState: 'pending',
            ExpiresAt: issued.Pending.ExpiresAt,
            SendsRemaining: Math.max(0, policy.maxSendsPerSession - stored.Outcome.SendCount),
            Message: 'We emailed you a link and a code.',
        };
    }

    /** Maps a failed/short-circuited store into a result; null when the pending verification was stored. */
    private requestStoreRefusal(stored: ConfigMutationResult<StoreOutcome>): VerificationOperationResult | null {
        if (stored.Outcome?.Kind === 'already_verified') {
            return { Success: true, VerificationState: 'verified', Message: 'Your email is already verified.' };
        }
        if (stored.Outcome?.Kind === 'send_limit') {
            return failure('send_limit_reached', 'The maximum number of verification emails for this conversation has been reached.', {
                SendsRemaining: 0,
            });
        }
        if (!stored.Persisted) {
            return failure('persist_failed', 'We could not start verification. Please try again.');
        }
        return null;
    }

    /** Removes the pending verification (and the send it counted) if it is still the one we stored. */
    private async rollbackPending(agentSessionId: string, caller: PrincipalCaller, tokenHash: string): Promise<void> {
        const result = await this.ports.MutateSessionConfig<void>(agentSessionId, caller, (current) => {
            const state = ReadIdentityVerificationState(current.ConfigRaw, ReadIdentityVerificationPolicyLayer);
            if (state.Pending?.TokenHash !== tokenHash) {
                return { NextConfigRaw: null, Outcome: undefined };
            }
            const { Pending: _dropped, ...rest } = state;
            return { NextConfigRaw: WriteIdentityVerificationState(current.ConfigRaw, { ...rest, SendCount: Math.max(0, state.SendCount - 1) }), Outcome: undefined };
        });
        if (!result.Persisted && result.ErrorMessage) {
            LogError(`RealtimeSessionVerification: could not roll back the pending verification of session ${agentSessionId}: ${result.ErrorMessage}`);
        }
    }

    // ───────────── redemption internals ─────────────

    /**
     * Shared by the code and link paths: re-read the session, decide the redemption on its CURRENT
     * state, persist the resulting state (and the extended deadline on success), and on success
     * publish the event and write the audit entry.
     */
    private async redeem(
        agentSessionId: string,
        caller: VerificationCaller,
        credential: Parameters<typeof EvaluateRedemption>[1],
    ): Promise<VerificationOperationResult> {
        const settings = this.ports.GetSettings();
        const nowMs = this.ports.Now();
        const result = await this.ports.MutateSessionConfig<RedemptionMutationOutcome>(agentSessionId, caller, (current) => {
            const state = ReadIdentityVerificationState(current.ConfigRaw, ReadIdentityVerificationPolicyLayer);
            const policy = ResolveIdentityVerificationPolicy([settings.PolicyDefaults, state.Policy]);
            const decision = EvaluateRedemption(state, credential, nowMs, policy, settings.CodeHashKey);
            const deadlineIso =
                decision.Outcome === 'verified' && current.Status !== 'Closed'
                    ? ComputeVerifiedDeadline({
                          CurrentDeadlineIso: readDeadline(current.ConfigRaw),
                          SessionStartedAtMs: current.StartedAtMs,
                          VerifiedMaxSeconds: policy.verifiedMaxSeconds,
                      })
                    : undefined;
            const changed = decision.Next !== state;
            return {
                NextConfigRaw: changed ? WriteIdentityVerificationState(current.ConfigRaw, decision.Next, deadlineIso) : null,
                Outcome: { Decision: decision, DeadlineIso: deadlineIso },
            };
        });
        if (!result.Session || !result.Outcome) {
            // The session could not be read (or does not exist). For the link that is "invalid"; for the code
            // path the caller was already authorized, so it is a server fault.
            return caller.Kind === 'link'
                ? failure('invalid_link', 'This link is no longer valid.')
                : failure('persist_failed', 'We could not check that code. Please try again.');
        }
        const { Decision, DeadlineIso } = result.Outcome;
        if (Decision.Outcome === 'verified') {
            return this.completeVerification(result.Session, result.Persisted, result.ErrorMessage, Decision.Verified, DeadlineIso, caller);
        }
        return this.refusalResult(Decision, caller);
    }

    /** Success path: surface persistence failure, otherwise publish + audit and build the result. */
    private async completeVerification(
        session: SessionSnapshot,
        persisted: boolean,
        persistError: string | undefined,
        verified: VerifiedIdentity,
        deadlineIso: string | undefined,
        caller: VerificationCaller,
    ): Promise<VerificationOperationResult> {
        if (!persisted) {
            LogError(`RealtimeSessionVerification: verified session ${session.AgentSessionID} but could not persist it: ${persistError ?? 'unknown error'}`);
            return failure('persist_failed', 'We could not record your verification. Please try again.');
        }
        if (session.Status !== 'Closed') {
            this.ports.PublishVerified(
                { AgentSessionID: session.AgentSessionID, OwnerUserID: session.OwnerUserID, ScopeKey: session.ConversationExternalID },
                {
                    VerifiedEmail: verified.Email,
                    VerifiedName: verified.Name,
                    VerifiedAt: verified.VerifiedAt,
                    Method: verified.Method,
                    MaxSessionDeadlineIso: deadlineIso,
                },
            );
        }
        await this.ports.WriteAudit({
            AgentSessionID: session.AgentSessionID,
            OwnerUserID: session.OwnerUserID,
            Email: verified.Email,
            Method: verified.Method,
            ClientIp: caller.ClientIp,
            MaxSessionDeadlineIso: deadlineIso,
        });
        LogStatus(`RealtimeSessionVerification: session ${session.AgentSessionID} verified by ${verified.Method}${deadlineIso ? `; deadline extended to ${deadlineIso}` : ''}.`);
        return {
            Success: true,
            VerificationState: 'verified',
            VerifiedEmail: verified.Email,
            VerifiedAt: verified.VerifiedAt,
            MaxSessionDeadlineIso: deadlineIso,
            Message: "You're verified.",
        };
    }

    /** Maps a rejected redemption to a result (uniform for the link path). */
    private refusalResult(
        decision: Extract<ReturnType<typeof EvaluateRedemption>, { Outcome: 'rejected' }>,
        caller: VerificationCaller,
    ): VerificationOperationResult {
        if (caller.Kind === 'link') {
            return failure('invalid_link', 'This link is no longer valid.');
        }
        switch (decision.Reason) {
            case 'already_verified':
                return alreadyVerified(decision.Next);
            case 'no_pending':
                return failure('no_pending_verification', 'There is no verification waiting. Request a new email.');
            case 'expired':
                return failure('code_expired', 'That code has expired. Request a new email.');
            case 'attempts_exhausted':
                return failure('attempts_exhausted', 'Too many incorrect codes. Request a new email.', { AttemptsRemaining: 0 });
            case 'invalid':
            default:
                return failure('invalid_code', 'That code is not correct.', { VerificationState: 'pending', AttemptsRemaining: decision.AttemptsRemaining });
        }
    }

    // ───────────── shared internals ─────────────

    /**
     * Loads the session as the caller and applies {@link AuthorizeSessionAccess}. Not-found and
     * not-yours are the same result so a caller cannot enumerate other people's session ids; the real
     * reason is logged server-side.
     */
    private async authorize(
        agentSessionId: string,
        caller: PrincipalCaller,
        allowClosed: boolean,
    ): Promise<{ Ok: true; Session: SessionSnapshot } | { Ok: false; Result: VerificationOperationResult }> {
        const notFound = { Ok: false as const, Result: failure('session_not_found', SESSION_NOT_FOUND) };
        if (!IsValidUUID(agentSessionId)) {
            return notFound;
        }
        const session = await this.ports.LoadSession(agentSessionId, caller);
        if (!session) {
            return notFound;
        }
        const decision = AuthorizeSessionAccess(
            { SessionUserID: session.OwnerUserID, ConversationExternalID: session.ConversationExternalID, ConversationReadable: session.ConversationReadable },
            caller.ContextUser,
        );
        if (decision.Allowed === false) {
            LogError(`RealtimeSessionVerification: refused user ${caller.ContextUser.ID} on session ${agentSessionId} (${decision.Reason}).`);
            return notFound;
        }
        if (!allowClosed && session.Status === 'Closed') {
            return { Ok: false, Result: failure('session_closed', 'This conversation has ended.') };
        }
        return { Ok: true, Session: session };
    }

    /** Serialises operations on one session within this process (see the module header). */
    private async withSessionLock<T>(agentSessionId: string, work: () => Promise<T>): Promise<T> {
        const key = agentSessionId.toLowerCase();
        const previous = this.locks.get(key) ?? Promise.resolve();
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => gate);
        this.locks.set(key, tail);
        try {
            await previous;
            return await work();
        } finally {
            release();
            if (this.locks.get(key) === tail) {
                this.locks.delete(key);
            }
        }
    }
}

/** The stored `maxSessionDeadlineIso`, when it is a string. */
function readDeadline(configRaw: string | null): string | undefined {
    const value = ParseConfigObject(configRaw)['maxSessionDeadlineIso'];
    return typeof value === 'string' ? value : undefined;
}
