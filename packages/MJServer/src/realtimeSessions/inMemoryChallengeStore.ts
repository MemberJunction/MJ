/**
 * @fileoverview Reference in-memory implementation of {@link VerificationChallengeStore} and an
 * executable conformance suite ({@link RunVerificationChallengeStoreConformanceSuite}) exported
 * from `@memberjunction/server/realtime-sessions` so downstream hosts can validate SQL/durable
 * stores against the exact same invariants.
 *
 * `InMemoryVerificationChallengeStore` is suitable for single-process deployments, development, and
 * automated tests. Multi-replica deployments requiring cross-process atomic CAS and durable lockout
 * should supply a database-backed store validated against
 * {@link RunVerificationChallengeStoreConformanceSuite}.
 *
 * @module @memberjunction/server/realtime-sessions
 */

import {
    type ChallengeStoreStatus,
    type RedeemCodeAtomicallyInput,
    type RedeemCodeAtomicallyResult,
    type RedeemTokenAtomicallyInput,
    type RedeemTokenAtomicallyResult,
    type ReserveChallengeInput,
    type ReserveChallengeResult,
    type StoredChallengeRecord,
    type VerificationChallengeStore,
    type VerificationQuotaBucket,
} from './verificationChallengeStore.js';
import type { VerificationChannel } from './verificationPolicy.js';

/** Default lockout duration (15 minutes) applied after exhausting `MaxCodeAttempts`. */
const DEFAULT_LOCKOUT_DURATION_MS = 15 * 60 * 1000;
/** Milliseconds per second for retry-after conversion. */
const MS_PER_SECOND = 1000;
/** Default challenge TTL (10 minutes) used inside the conformance suite. */
const CONFORMANCE_TTL_MS = 10 * 60 * 1000;
/** Default quota window (1 hour) used inside the conformance suite. */
const CONFORMANCE_QUOTA_WINDOW_MS = 60 * 60 * 1000;
/** Default cooldown (30 seconds) used inside the conformance suite. */
const CONFORMANCE_COOLDOWN_MS = 30 * 1000;
/** Default max code attempts used inside the conformance suite. */
const CONFORMANCE_MAX_ATTEMPTS = 3;
/** Time jump (20 minutes, strictly past the 15-minute lockout window) used to verify lockout expiry. */
const CONFORMANCE_LOCKOUT_STEP_MS = 20 * 60 * 1000;

interface InternalChallenge {
    ChallengeID: string;
    ReservedSeq: number;
    ReservedAtMs: number;
    ScopeKey: string;
    Channel: VerificationChannel;
    TokenHash: string;
    CodeHash: string;
    CodeSalt: string;
    DestinationHash?: string;
    Name: string;
    Email: string;
    PhoneLast4?: string;
    BoundAgentSessionID: string | null;
    ExpiresAtMs: number;
    Delivered: boolean;
    Voided: boolean;
    ConsumedAtMs?: number;
    SessionAppliedAtMs?: number;
    FailedAttempts: number;
    QuotaBucketKeys: string[];
}

interface QuotaEntry {
    ChallengeID: string;
    TimestampMs: number;
}

/** Options for {@link InMemoryVerificationChallengeStore}. */
export interface InMemoryChallengeStoreOptions {
    /** Lockout duration in milliseconds once `MaxCodeAttempts` is reached (default 15 minutes). */
    LockoutDurationMs?: number;
}

/**
 * Reference in-memory {@link VerificationChallengeStore} implementing every contract invariant:
 * - time-window-bounded quota checks with quota refund on {@link RollbackChallenge};
 * - delivery-safe superseding of strictly-earlier reservations (including unapplied consumed ones);
 * - two-phase bound-session apply with bounded recovery (`NowMs < ExpiresAtMs`), attempt counting
 *   during recovery, {@link MarkChallengeSessionApplied}, and {@link VoidChallenge};
 * - permanent voiding of the pending challenge (and its link) when `MaxCodeAttempts` is reached.
 */
export class InMemoryVerificationChallengeStore implements VerificationChallengeStore {
    private readonly challenges = new Map<string, InternalChallenge>();
    private readonly tokenIndex = new Map<string, string>();
    private readonly quotaLog = new Map<string, QuotaEntry[]>();
    private readonly scopeLastSendMs = new Map<string, { ChallengeID: string; TimestampMs: number }>();
    private readonly scopeLockedUntilMs = new Map<string, number>();
    private readonly lockoutDurationMs: number;
    private seq = 0;

    constructor(options: InMemoryChallengeStoreOptions = {}) {
        const duration = options.LockoutDurationMs ?? DEFAULT_LOCKOUT_DURATION_MS;
        this.lockoutDurationMs = Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : DEFAULT_LOCKOUT_DURATION_MS;
    }

    public async ReserveChallenge(input: ReserveChallengeInput): Promise<ReserveChallengeResult> {
        const applied = this.findAppliedForScope(input.ScopeKey);
        if (applied) {
            return {
                Kind: 'already_verified',
                Channel: applied.Channel,
                VerifiedEmail: applied.Channel === 'sms' ? undefined : applied.Email,
                VerifiedPhoneLast4: applied.PhoneLast4,
                VerifiedAt: new Date(applied.ConsumedAtMs ?? input.NowMs).toISOString(),
            };
        }

        const lockedUntil = this.scopeLockedUntilMs.get(input.ScopeKey);
        if (lockedUntil !== undefined && lockedUntil > input.NowMs) {
            return {
                Kind: 'locked_out',
                RetryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - input.NowMs) / MS_PER_SECOND)),
                LockedUntilIso: new Date(lockedUntil).toISOString(),
            };
        }

        if (input.ResendCooldownMs > 0) {
            const last = this.scopeLastSendMs.get(input.ScopeKey);
            if (last && input.NowMs - last.TimestampMs < input.ResendCooldownMs) {
                return {
                    Kind: 'rate_limited',
                    RetryAfterSeconds: Math.max(1, Math.ceil((input.ResendCooldownMs - (input.NowMs - last.TimestampMs)) / MS_PER_SECOND)),
                    BucketName: 'resend_cooldown',
                };
            }
        }

        let minRemaining: number | undefined;
        for (const bucket of input.QuotaBuckets) {
            const activeEntries = this.pruneBucket(bucket, input.NowMs);
            if (activeEntries.length >= bucket.Limit) {
                const oldest = activeEntries[0]?.TimestampMs ?? input.NowMs;
                const retryAfterMs = Math.max(MS_PER_SECOND, oldest + bucket.WindowMs - input.NowMs);
                return {
                    Kind: 'rate_limited',
                    RetryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / MS_PER_SECOND)),
                    BucketName: bucket.Name,
                };
            }
            const remainingAfterThis = Math.max(0, bucket.Limit - activeEntries.length - 1);
            minRemaining = minRemaining === undefined ? remainingAfterThis : Math.min(minRemaining, remainingAfterThis);
        }

        const seq = ++this.seq;
        const challengeId = `chg_${seq}`;
        const bucketKeys: string[] = [];
        for (const bucket of input.QuotaBuckets) {
            const entries = this.quotaLog.get(bucket.Key) ?? [];
            entries.push({ ChallengeID: challengeId, TimestampMs: input.NowMs });
            this.quotaLog.set(bucket.Key, entries);
            bucketKeys.push(bucket.Key);
        }

        const record: InternalChallenge = {
            ChallengeID: challengeId,
            ReservedSeq: seq,
            ReservedAtMs: input.NowMs,
            ScopeKey: input.ScopeKey,
            Channel: input.Channel,
            TokenHash: input.TokenHash,
            CodeHash: input.CodeHash,
            CodeSalt: input.CodeSalt,
            DestinationHash: input.DestinationHash,
            Name: input.Name,
            Email: input.Channel === 'sms' ? '' : input.Email,
            PhoneLast4: input.PhoneLast4,
            BoundAgentSessionID: input.BoundAgentSessionID,
            ExpiresAtMs: input.ExpiresAtMs,
            Delivered: false,
            Voided: false,
            FailedAttempts: 0,
            QuotaBucketKeys: bucketKeys,
        };
        this.challenges.set(challengeId, record);
        this.tokenIndex.set(input.TokenHash, challengeId);
        this.scopeLastSendMs.set(input.ScopeKey, { ChallengeID: challengeId, TimestampMs: input.NowMs });

        return { Kind: 'reserved', ChallengeID: challengeId, SendsRemaining: minRemaining };
    }

    public async ConfirmChallengeDelivered(challengeId: string, scopeKey: string, _nowMs: number): Promise<void> {
        const target = this.challenges.get(challengeId);
        if (!target || target.ScopeKey !== scopeKey || target.Voided) {
            return;
        }
        target.Delivered = true;
        // Supersede only challenges reserved strictly BEFORE `target` (never overlapping later reservations).
        // Includes earlier consumed-but-not-yet-applied bound-session challenges on the same scope.
        for (const other of this.challenges.values()) {
            if (other.ScopeKey !== scopeKey || other.ChallengeID === challengeId || other.Voided) {
                continue;
            }
            if (other.SessionAppliedAtMs !== undefined) {
                continue;
            }
            const isStrictlyEarlier =
                other.ReservedAtMs < target.ReservedAtMs ||
                (other.ReservedAtMs === target.ReservedAtMs && other.ReservedSeq < target.ReservedSeq);
            if (isStrictlyEarlier) {
                other.Voided = true;
            }
        }
    }

    public async RollbackChallenge(challengeId: string, scopeKey: string, _nowMs: number): Promise<void> {
        const target = this.challenges.get(challengeId);
        if (!target || target.ScopeKey !== scopeKey) {
            return;
        }
        target.Voided = true;
        // Refund quota entries reserved by the unsent challenge.
        for (const key of target.QuotaBucketKeys) {
            const entries = this.quotaLog.get(key);
            if (!entries) {
                continue;
            }
            const remaining = entries.filter((entry) => entry.ChallengeID !== challengeId);
            if (remaining.length > 0) {
                this.quotaLog.set(key, remaining);
            } else {
                this.quotaLog.delete(key);
            }
        }
        // Restore cooldown marker to the most recent non-voided challenge for this scope (if any).
        const currentLast = this.scopeLastSendMs.get(scopeKey);
        if (currentLast?.ChallengeID === challengeId) {
            const prior = this.findLatestActiveChallenge(scopeKey);
            if (prior) {
                this.scopeLastSendMs.set(scopeKey, { ChallengeID: prior.ChallengeID, TimestampMs: prior.ReservedAtMs });
            } else {
                this.scopeLastSendMs.delete(scopeKey);
            }
        }
    }

    public async RedeemCodeAtomically(input: RedeemCodeAtomicallyInput): Promise<RedeemCodeAtomicallyResult> {
        const applied = this.findAppliedForScope(input.ScopeKey);
        if (applied) {
            return {
                Kind: 'already_verified',
                Channel: applied.Channel,
                VerifiedEmail: applied.Channel === 'sms' ? undefined : applied.Email,
                VerifiedPhoneLast4: applied.PhoneLast4,
                VerifiedAt: new Date(applied.ConsumedAtMs ?? input.NowMs).toISOString(),
            };
        }

        const lockedUntil = this.scopeLockedUntilMs.get(input.ScopeKey);
        if (lockedUntil !== undefined && lockedUntil > input.NowMs) {
            return {
                Kind: 'locked_out',
                RetryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - input.NowMs) / MS_PER_SECOND)),
                LockedUntilIso: new Date(lockedUntil).toISOString(),
            };
        }

        const candidates = this.findRedeemableCandidates(input.ScopeKey);
        if (candidates.length === 0) {
            return { Kind: 'no_pending' };
        }

        const liveCandidates = candidates.filter((c) => input.NowMs < c.ExpiresAtMs);
        if (liveCandidates.length === 0) {
            for (const expired of candidates) {
                expired.Voided = true;
            }
            return { Kind: 'expired' };
        }

        for (const candidate of liveCandidates) {
            const matched = input.VerifyCodeHash({
                ChallengeID: candidate.ChallengeID,
                CodeHash: candidate.CodeHash,
                CodeSalt: candidate.CodeSalt,
                ExpiresAtMs: candidate.ExpiresAtMs,
            });
            if (matched) {
                const consumedAtMs = candidate.ConsumedAtMs ?? input.NowMs;
                candidate.ConsumedAtMs = consumedAtMs;
                candidate.FailedAttempts = 0;
                if (candidate.BoundAgentSessionID === null) {
                    candidate.SessionAppliedAtMs = consumedAtMs;
                }
                return { Kind: 'verified', Challenge: this.toStoredRecord(candidate, consumedAtMs) };
            }
        }

        // Wrong code: count against the active challenge (including during bound-session recovery).
        const primary = liveCandidates[0];
        primary.FailedAttempts += 1;
        if (primary.FailedAttempts >= input.MaxCodeAttempts) {
            // Mirror built-in flow: reaching the attempt cap voids the challenge permanently so
            // both the code and its link die until a fresh challenge is requested.
            for (const c of liveCandidates) {
                c.Voided = true;
            }
            const nextLockedUntil = input.NowMs + this.lockoutDurationMs;
            this.scopeLockedUntilMs.set(input.ScopeKey, nextLockedUntil);
            return {
                Kind: 'attempts_exhausted',
                RetryAfterSeconds: Math.max(1, Math.ceil(this.lockoutDurationMs / MS_PER_SECOND)),
                LockedUntilIso: new Date(nextLockedUntil).toISOString(),
            };
        }

        return {
            Kind: 'invalid_code',
            AttemptsRemaining: Math.max(0, input.MaxCodeAttempts - primary.FailedAttempts),
        };
    }

    public async RedeemTokenAtomically(input: RedeemTokenAtomicallyInput): Promise<RedeemTokenAtomicallyResult> {
        const challengeId = this.tokenIndex.get(input.TokenHash);
        if (!challengeId) {
            return { Kind: 'invalid' };
        }
        const challenge = this.challenges.get(challengeId);
        if (!challenge || challenge.Voided) {
            return { Kind: 'invalid' };
        }
        if (challenge.SessionAppliedAtMs !== undefined) {
            return { Kind: 'invalid' };
        }
        if (input.NowMs >= challenge.ExpiresAtMs) {
            challenge.Voided = true;
            return { Kind: 'invalid' };
        }
        const consumedAtMs = challenge.ConsumedAtMs ?? input.NowMs;
        challenge.ConsumedAtMs = consumedAtMs;
        if (challenge.BoundAgentSessionID === null) {
            challenge.SessionAppliedAtMs = consumedAtMs;
        }
        return { Kind: 'verified', Challenge: this.toStoredRecord(challenge, consumedAtMs) };
    }

    public async MarkChallengeSessionApplied(challengeId: string, scopeKey: string, nowMs: number): Promise<void> {
        const challenge = this.challenges.get(challengeId);
        if (!challenge || challenge.ScopeKey !== scopeKey || challenge.Voided) {
            return;
        }
        if (challenge.SessionAppliedAtMs === undefined) {
            challenge.SessionAppliedAtMs = nowMs;
        }
    }

    public async VoidChallenge(challengeId: string, scopeKey: string, _nowMs: number): Promise<void> {
        const challenge = this.challenges.get(challengeId);
        if (!challenge || challenge.ScopeKey !== scopeKey) {
            return;
        }
        challenge.Voided = true;
    }

    public async GetChallengeStatus(scopeKey: string, nowMs: number): Promise<ChallengeStoreStatus> {
        const applied = this.findAppliedForScope(scopeKey);
        if (applied) {
            return {
                VerificationState: 'verified',
                Channel: applied.Channel,
                VerifiedEmail: applied.Channel === 'sms' ? undefined : applied.Email,
                VerifiedPhoneLast4: applied.PhoneLast4,
                VerifiedAt: new Date(applied.ConsumedAtMs ?? nowMs).toISOString(),
            };
        }

        const lockedUntil = this.scopeLockedUntilMs.get(scopeKey);
        if (lockedUntil !== undefined && lockedUntil > nowMs) {
            return {
                VerificationState: 'unverified',
                LockedOut: true,
                RetryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - nowMs) / MS_PER_SECOND)),
                AttemptsRemaining: 0,
            };
        }

        const live = this.findRedeemableCandidates(scopeKey).filter((c) => nowMs < c.ExpiresAtMs);
        if (live.length > 0) {
            const latest = live[0];
            return {
                VerificationState: 'pending',
                Channel: latest.Channel,
                ExpiresAt: new Date(latest.ExpiresAtMs).toISOString(),
            };
        }

        return { VerificationState: 'unverified' };
    }

    /** Clears all in-memory state (useful between tests). */
    public Reset(): void {
        this.challenges.clear();
        this.tokenIndex.clear();
        this.quotaLog.clear();
        this.scopeLastSendMs.clear();
        this.scopeLockedUntilMs.clear();
        this.seq = 0;
    }

    private pruneBucket(bucket: VerificationQuotaBucket, nowMs: number): QuotaEntry[] {
        const entries = this.quotaLog.get(bucket.Key);
        if (!entries || entries.length === 0) {
            return [];
        }
        const cutoff = nowMs - bucket.WindowMs;
        const active = entries.filter((entry) => entry.TimestampMs > cutoff);
        if (active.length !== entries.length) {
            this.quotaLog.set(bucket.Key, active);
        }
        return active;
    }

    private findAppliedForScope(scopeKey: string): InternalChallenge | undefined {
        for (const c of this.challenges.values()) {
            if (c.ScopeKey === scopeKey && !c.Voided && c.SessionAppliedAtMs !== undefined) {
                return c;
            }
        }
        return undefined;
    }

    private findLatestActiveChallenge(scopeKey: string): InternalChallenge | undefined {
        let best: InternalChallenge | undefined;
        for (const c of this.challenges.values()) {
            if (c.ScopeKey !== scopeKey || c.Voided || c.SessionAppliedAtMs !== undefined) {
                continue;
            }
            if (!best || c.ReservedSeq > best.ReservedSeq) {
                best = c;
            }
        }
        return best;
    }

    private findRedeemableCandidates(scopeKey: string): InternalChallenge[] {
        const list: InternalChallenge[] = [];
        for (const c of this.challenges.values()) {
            if (c.ScopeKey === scopeKey && !c.Voided && c.SessionAppliedAtMs === undefined) {
                list.push(c);
            }
        }
        // Prefer most-recently-reserved challenge first.
        list.sort((a, b) => b.ReservedSeq - a.ReservedSeq);
        return list;
    }

    private toStoredRecord(c: InternalChallenge, consumedAtMs: number): StoredChallengeRecord {
        return {
            ChallengeID: c.ChallengeID,
            ScopeKey: c.ScopeKey,
            Channel: c.Channel,
            Name: c.Name,
            Email: c.Channel === 'sms' ? '' : c.Email,
            PhoneLast4: c.PhoneLast4,
            BoundAgentSessionID: c.BoundAgentSessionID,
            VerifiedAtIso: new Date(consumedAtMs).toISOString(),
            ConsumedAtMs: consumedAtMs,
        };
    }
}

/** Result of {@link RunVerificationChallengeStoreConformanceSuite}. */
export interface VerificationChallengeStoreConformanceResult {
    Passed: number;
    Checks: ReadonlyArray<{ Name: string; Passed: boolean }>;
}

/** Asserts a condition inside the conformance suite without depending on any test framework. */
function assertConformance(condition: boolean, checkName: string, detail: string): asserts condition {
    if (!condition) {
        throw new Error(`VerificationChallengeStore conformance check failed [${checkName}]: ${detail}`);
    }
}

/**
 * Framework-neutral conformance suite verifying every {@link VerificationChallengeStore} contract
 * invariant against a caller-supplied store factory (`createStore` should return an isolated, empty
 * store per check).
 *
 * Throws an `Error` naming the failing invariant if any check fails; otherwise returns the summary
 * of passed checks.
 */
export async function RunVerificationChallengeStoreConformanceSuite(
    createStore: () => VerificationChallengeStore | Promise<VerificationChallengeStore>,
    options: { BaseTimeMs?: number } = {},
): Promise<VerificationChallengeStoreConformanceResult> {
    const baseMs = options.BaseTimeMs ?? Date.UTC(2030, 0, 1, 0, 0, 0);
    const checks: Array<{ Name: string; Passed: boolean }> = [];

    const runCheck = async (name: string, fn: (store: VerificationChallengeStore) => Promise<void>): Promise<void> => {
        const store = await createStore();
        await fn(store);
        checks.push({ Name: name, Passed: true });
    };

    const baseReserve = (overrides: Partial<ReserveChallengeInput> = {}): ReserveChallengeInput => ({
        ScopeKey: 'scope:1',
        Channel: 'sms',
        TokenHash: 'tok_hash_1',
        CodeHash: 'code_hash_1',
        CodeSalt: 'salt_1',
        DestinationHash: 'dest_hash_1',
        Name: 'Pat Caller',
        Email: '',
        PhoneLast4: '4567',
        BoundAgentSessionID: null,
        NowMs: baseMs,
        ExpiresAtMs: baseMs + CONFORMANCE_TTL_MS,
        ResendCooldownMs: 0,
        QuotaBuckets: [{ Key: 'dest:1', Limit: 2, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS, Name: 'per_dest' }],
        ...overrides,
    });

    await runCheck('single-use code redemption for session-less challenge', async (store) => {
        const r = await store.ReserveChallenge(baseReserve());
        assertConformance(r.Kind === 'reserved', 'single-use code', `expected reserved, got ${r.Kind}`);
        await store.ConfirmChallengeDelivered(r.ChallengeID, 'scope:1', baseMs + 10);
        const redeemed = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:1',
            NowMs: baseMs + 100,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'code_hash_1',
        });
        assertConformance(redeemed.Kind === 'verified', 'single-use code', `expected verified, got ${redeemed.Kind}`);
        const second = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:1',
            NowMs: baseMs + 200,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'code_hash_1',
        });
        assertConformance(second.Kind === 'already_verified', 'single-use code', `expected already_verified, got ${second.Kind}`);
        const status = await store.GetChallengeStatus('scope:1', baseMs + 300);
        assertConformance(status.VerificationState === 'verified', 'single-use code', `expected status verified, got ${status.VerificationState}`);
    });

    await runCheck('single-use link token redemption', async (store) => {
        const r = await store.ReserveChallenge(baseReserve({ TokenHash: 'tok_link_1' }));
        assertConformance(r.Kind === 'reserved', 'single-use token', `expected reserved, got ${r.Kind}`);
        await store.ConfirmChallengeDelivered(r.ChallengeID, 'scope:1', baseMs + 10);
        const first = await store.RedeemTokenAtomically({ TokenHash: 'tok_link_1', NowMs: baseMs + 100 });
        assertConformance(first.Kind === 'verified', 'single-use token', `expected verified, got ${first.Kind}`);
        const second = await store.RedeemTokenAtomically({ TokenHash: 'tok_link_1', NowMs: baseMs + 200 });
        assertConformance(second.Kind === 'invalid', 'single-use token', `expected invalid on reuse, got ${second.Kind}`);
    });

    await runCheck('rollback preserves prior active challenge and refunds quota', async (store) => {
        const bucket: VerificationQuotaBucket = { Key: 'dest:rb', Limit: 1, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS };
        const r1 = await store.ReserveChallenge(baseReserve({ ScopeKey: 'scope:rb', TokenHash: 'tok_rb_1', CodeHash: 'c_rb_1', QuotaBuckets: [bucket] }));
        assertConformance(r1.Kind === 'reserved', 'rollback', `expected r1 reserved, got ${r1.Kind}`);
        await store.RollbackChallenge(r1.ChallengeID, 'scope:rb', baseMs + 10);

        // Quota must have been refunded so a retry succeeds immediately within the same window.
        const r2 = await store.ReserveChallenge(baseReserve({ ScopeKey: 'scope:rb', TokenHash: 'tok_rb_2', CodeHash: 'c_rb_2', NowMs: baseMs + 20, QuotaBuckets: [bucket] }));
        assertConformance(r2.Kind === 'reserved', 'rollback', `expected r2 reserved after rollback refund, got ${r2.Kind}`);
        await store.ConfirmChallengeDelivered(r2.ChallengeID, 'scope:rb', baseMs + 30);

        // Now reserve a 3rd challenge with higher limit, roll it back, and verify r2 still redeems.
        const r3 = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:rb',
            TokenHash: 'tok_rb_3',
            CodeHash: 'c_rb_3',
            NowMs: baseMs + 40,
            QuotaBuckets: [{ Key: 'dest:rb', Limit: 2, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(r3.Kind === 'reserved', 'rollback', `expected r3 reserved, got ${r3.Kind}`);
        await store.RollbackChallenge(r3.ChallengeID, 'scope:rb', baseMs + 50);

        const redeemR2 = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:rb',
            NowMs: baseMs + 60,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_rb_2',
        });
        assertConformance(redeemR2.Kind === 'verified', 'rollback', `expected r2 still redeemable after r3 rollback, got ${redeemR2.Kind}`);
    });

    await runCheck('ConfirmChallengeDelivered supersedes only strictly earlier reservations', async (store) => {
        const buckets: VerificationQuotaBucket[] = [{ Key: 'dest:ov', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }];
        const r1 = await store.ReserveChallenge(baseReserve({ ScopeKey: 'scope:ov', TokenHash: 'tok_ov_1', CodeHash: 'c_ov_1', NowMs: baseMs, QuotaBuckets: buckets }));
        const r2 = await store.ReserveChallenge(baseReserve({ ScopeKey: 'scope:ov', TokenHash: 'tok_ov_2', CodeHash: 'c_ov_2', NowMs: baseMs + 5, QuotaBuckets: buckets }));
        assertConformance(r1.Kind === 'reserved' && r2.Kind === 'reserved', 'overlapping', 'expected both reserved');

        // Confirm r2 first, then confirm r1 late: r2 must NOT be voided by r1.
        await store.ConfirmChallengeDelivered(r2.ChallengeID, 'scope:ov', baseMs + 10);
        await store.ConfirmChallengeDelivered(r1.ChallengeID, 'scope:ov', baseMs + 15);

        const tryR1 = await store.RedeemTokenAtomically({ TokenHash: 'tok_ov_1', NowMs: baseMs + 20 });
        assertConformance(tryR1.Kind === 'invalid', 'overlapping', `expected earlier r1 voided, got ${tryR1.Kind}`);
        const tryR2 = await store.RedeemTokenAtomically({ TokenHash: 'tok_ov_2', NowMs: baseMs + 25 });
        assertConformance(tryR2.Kind === 'verified', 'overlapping', `expected later r2 still redeemable, got ${tryR2.Kind}`);
    });

    await runCheck('attempt exhaustion voids pending challenge and permanently kills its link', async (store) => {
        const r = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:lock',
            TokenHash: 'tok_lock_1',
            CodeHash: 'c_lock_1',
            ExpiresAtMs: baseMs + CONFORMANCE_LOCKOUT_STEP_MS + CONFORMANCE_TTL_MS,
        }));
        assertConformance(r.Kind === 'reserved', 'lockout', `expected reserved, got ${r.Kind}`);
        await store.ConfirmChallengeDelivered(r.ChallengeID, 'scope:lock', baseMs + 10);

        for (let i = 1; i < CONFORMANCE_MAX_ATTEMPTS; i++) {
            const wrong = await store.RedeemCodeAtomically({
                ScopeKey: 'scope:lock',
                NowMs: baseMs + 100 + i,
                MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
                VerifyCodeHash: () => false,
            });
            assertConformance(wrong.Kind === 'invalid_code', 'lockout', `expected invalid_code on attempt ${i}, got ${wrong.Kind}`);
        }
        const exhausted = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:lock',
            NowMs: baseMs + 200,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: () => false,
        });
        assertConformance(exhausted.Kind === 'attempts_exhausted', 'lockout', `expected attempts_exhausted, got ${exhausted.Kind}`);

        const locked = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:lock',
            NowMs: baseMs + 250,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_lock_1',
        });
        assertConformance(locked.Kind === 'locked_out', 'lockout', `expected locked_out, got ${locked.Kind}`);

        const deadLinkDuringLock = await store.RedeemTokenAtomically({ TokenHash: 'tok_lock_1', NowMs: baseMs + 300 });
        assertConformance(deadLinkDuringLock.Kind === 'invalid', 'lockout', `expected voided link invalid during lockout, got ${deadLinkDuringLock.Kind}`);

        // Even after lockout lifts (before original expiry if TTL > lockout), the voided link stays permanently dead.
        const deadLinkLater = await store.RedeemTokenAtomically({ TokenHash: 'tok_lock_1', NowMs: baseMs + CONFORMANCE_LOCKOUT_STEP_MS });
        assertConformance(deadLinkLater.Kind === 'invalid', 'lockout', `expected voided link permanently invalid, got ${deadLinkLater.Kind}`);
    });

    await runCheck('bound-session two-phase recovery, expiry bound, wrong-code counting, apply, and supersede', async (store) => {
        const sessionId = '11111111-1111-4111-8111-111111111111';
        const r = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:2p',
            TokenHash: 'tok_2p_1',
            CodeHash: 'c_2p_1',
            BoundAgentSessionID: sessionId,
        }));
        assertConformance(r.Kind === 'reserved', 'two-phase', `expected reserved, got ${r.Kind}`);
        await store.ConfirmChallengeDelivered(r.ChallengeID, 'scope:2p', baseMs + 10);

        const firstRedeem = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:2p',
            NowMs: baseMs + 100,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_2p_1',
        });
        assertConformance(firstRedeem.Kind === 'verified', 'two-phase', `expected verified, got ${firstRedeem.Kind}`);

        // Before MarkChallengeSessionApplied, status must NOT report verified.
        const midStatus = await store.GetChallengeStatus('scope:2p', baseMs + 150);
        assertConformance(midStatus.VerificationState !== 'verified', 'two-phase', `status must not be verified before apply (got ${midStatus.VerificationState})`);

        // Wrong code during recovery still counts against attempts.
        const wrongDuringRecovery = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:2p',
            NowMs: baseMs + 160,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: () => false,
        });
        assertConformance(wrongDuringRecovery.Kind === 'invalid_code', 'two-phase', `expected invalid_code during recovery, got ${wrongDuringRecovery.Kind}`);

        // Re-presenting exact same code and token before ExpiresAt re-enters completion.
        const retryCode = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:2p',
            NowMs: baseMs + 170,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_2p_1',
        });
        assertConformance(retryCode.Kind === 'verified', 'two-phase', `expected retry code verified, got ${retryCode.Kind}`);

        const retryToken = await store.RedeemTokenAtomically({ TokenHash: 'tok_2p_1', NowMs: baseMs + 180 });
        assertConformance(retryToken.Kind === 'verified', 'two-phase', `expected retry token verified, got ${retryToken.Kind}`);

        // Finalizing with MarkChallengeSessionApplied locks single-use and reports verified.
        await store.MarkChallengeSessionApplied(r.ChallengeID, 'scope:2p', baseMs + 200);
        const afterApplyToken = await store.RedeemTokenAtomically({ TokenHash: 'tok_2p_1', NowMs: baseMs + 210 });
        assertConformance(afterApplyToken.Kind === 'invalid', 'two-phase', `expected invalid after apply, got ${afterApplyToken.Kind}`);
        const afterApplyCode = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:2p',
            NowMs: baseMs + 215,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_2p_1',
        });
        assertConformance(
            afterApplyCode.Kind === 'already_verified' && afterApplyCode.Channel === 'sms',
            'two-phase',
            `expected already_verified (sms) after apply, got ${afterApplyCode.Kind}`,
        );
        const afterApplyStatus = await store.GetChallengeStatus('scope:2p', baseMs + 220);
        assertConformance(afterApplyStatus.VerificationState === 'verified', 'two-phase', `expected status verified after apply, got ${afterApplyStatus.VerificationState}`);
    });

    await runCheck('two-phase recovery expires at ExpiresAt, supports VoidChallenge, voids on recovery lockout cap, and is superseded by a fresh challenge', async (store) => {
        const sessionId = '22222222-2222-4222-8222-222222222222';
        // 1. Expiry bound during recovery
        const rExp = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:exp',
            TokenHash: 'tok_exp_1',
            CodeHash: 'c_exp_1',
            BoundAgentSessionID: sessionId,
        }));
        assertConformance(rExp.Kind === 'reserved', 'two-phase-bounds', 'expected rExp reserved');
        await store.ConfirmChallengeDelivered(rExp.ChallengeID, 'scope:exp', baseMs + 10);
        const cExp = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:exp',
            NowMs: baseMs + 100,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_exp_1',
        });
        assertConformance(cExp.Kind === 'verified', 'two-phase-bounds', 'expected cExp verified');
        const pastExpiry = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:exp',
            NowMs: baseMs + CONFORMANCE_TTL_MS,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_exp_1',
        });
        assertConformance(pastExpiry.Kind === 'expired', 'two-phase-bounds', `expected expired at boundary, got ${pastExpiry.Kind}`);

        // 2. VoidChallenge permanently kills an unapplied challenge and leaves scope unverified
        const rVoid = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:void',
            TokenHash: 'tok_void_1',
            CodeHash: 'c_void_1',
            BoundAgentSessionID: sessionId,
            QuotaBuckets: [{ Key: 'dest:void', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(rVoid.Kind === 'reserved', 'two-phase-bounds', 'expected rVoid reserved');
        await store.ConfirmChallengeDelivered(rVoid.ChallengeID, 'scope:void', baseMs + 10);
        const cVoid = await store.RedeemTokenAtomically({ TokenHash: 'tok_void_1', NowMs: baseMs + 20 });
        assertConformance(cVoid.Kind === 'verified', 'two-phase-bounds', 'expected cVoid verified');
        await store.VoidChallenge(rVoid.ChallengeID, 'scope:void', baseMs + 30);
        // Marking a voided challenge as applied must be a no-op (scope stays non-verified).
        await store.MarkChallengeSessionApplied(rVoid.ChallengeID, 'scope:void', baseMs + 35);
        const afterVoidToken = await store.RedeemTokenAtomically({ TokenHash: 'tok_void_1', NowMs: baseMs + 40 });
        assertConformance(afterVoidToken.Kind === 'invalid', 'two-phase-bounds', `expected invalid after VoidChallenge, got ${afterVoidToken.Kind}`);
        const afterVoidStatus = await store.GetChallengeStatus('scope:void', baseMs + 50);
        assertConformance(afterVoidStatus.VerificationState !== 'verified', 'two-phase-bounds', `expected non-verified status after VoidChallenge, got ${afterVoidStatus.VerificationState}`);

        // Case 6: Hitting MaxCodeAttempts during recovery voids the consumed-but-unapplied challenge and locks out new reserves.
        const rRecLock = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:rec-lock',
            TokenHash: 'tok_reclock_1',
            CodeHash: 'c_reclock_1',
            BoundAgentSessionID: sessionId,
            QuotaBuckets: [{ Key: 'dest:reclock', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(rRecLock.Kind === 'reserved', 'two-phase-bounds', 'expected rRecLock reserved');
        await store.ConfirmChallengeDelivered(rRecLock.ChallengeID, 'scope:rec-lock', baseMs + 10);
        const cRecLock = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:rec-lock',
            NowMs: baseMs + 20,
            MaxCodeAttempts: 2,
            VerifyCodeHash: (c) => c.CodeHash === 'c_reclock_1',
        });
        assertConformance(cRecLock.Kind === 'verified', 'two-phase-bounds', 'expected cRecLock verified');
        const wrong1 = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:rec-lock',
            NowMs: baseMs + 25,
            MaxCodeAttempts: 2,
            VerifyCodeHash: () => false,
        });
        assertConformance(wrong1.Kind === 'invalid_code', 'two-phase-bounds', `expected invalid_code on recovery wrong1, got ${wrong1.Kind}`);
        const wrong2 = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:rec-lock',
            NowMs: baseMs + 30,
            MaxCodeAttempts: 2,
            VerifyCodeHash: () => false,
        });
        assertConformance(
            wrong2.Kind === 'attempts_exhausted' || wrong2.Kind === 'locked_out',
            'two-phase-bounds',
            `expected attempts_exhausted or locked_out on recovery cap, got ${wrong2.Kind}`,
        );
        const reservedWhileLocked = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:rec-lock',
            TokenHash: 'tok_reclock_2',
            CodeHash: 'c_reclock_2',
            BoundAgentSessionID: sessionId,
            NowMs: baseMs + 35,
            QuotaBuckets: [{ Key: 'dest:reclock', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(
            reservedWhileLocked.Kind === 'locked_out',
            'two-phase-bounds',
            `expected ReserveChallenge locked_out during active lockout, got ${reservedWhileLocked.Kind}`,
        );
        const afterCapToken = await store.RedeemTokenAtomically({ TokenHash: 'tok_reclock_1', NowMs: baseMs + 40 });
        assertConformance(
            afterCapToken.Kind === 'invalid',
            'two-phase-bounds',
            `expected voided challenge link invalid after recovery cap, got ${afterCapToken.Kind}`,
        );
        const afterUnlockRetry = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:rec-lock',
            NowMs: baseMs + CONFORMANCE_LOCKOUT_STEP_MS,
            MaxCodeAttempts: 2,
            VerifyCodeHash: (c) => c.CodeHash === 'c_reclock_1',
        });
        assertConformance(
            afterUnlockRetry.Kind === 'no_pending',
            'two-phase-bounds',
            `expected voided challenge permanently dead after lockout expiry, got ${afterUnlockRetry.Kind}`,
        );

        // 3. Fresh challenge supersedes a consumed-but-not-applied challenge
        const rOld = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:sup',
            TokenHash: 'tok_sup_old',
            CodeHash: 'c_sup_old',
            BoundAgentSessionID: sessionId,
            QuotaBuckets: [{ Key: 'dest:sup', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(rOld.Kind === 'reserved', 'two-phase-bounds', 'expected rOld reserved');
        await store.ConfirmChallengeDelivered(rOld.ChallengeID, 'scope:sup', baseMs + 10);
        await store.RedeemCodeAtomically({
            ScopeKey: 'scope:sup',
            NowMs: baseMs + 20,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_sup_old',
        });
        const rNew = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:sup',
            TokenHash: 'tok_sup_new',
            CodeHash: 'c_sup_new',
            BoundAgentSessionID: sessionId,
            NowMs: baseMs + 30,
            QuotaBuckets: [{ Key: 'dest:sup', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(rNew.Kind === 'reserved', 'two-phase-bounds', 'expected rNew reserved');
        await store.ConfirmChallengeDelivered(rNew.ChallengeID, 'scope:sup', baseMs + 40);
        const oldLink = await store.RedeemTokenAtomically({ TokenHash: 'tok_sup_old', NowMs: baseMs + 50 });
        assertConformance(oldLink.Kind === 'invalid', 'two-phase-bounds', `expected old unapplied link superseded, got ${oldLink.Kind}`);
    });

    await runCheck('quota window expiration, resend cooldown, and unconfirmed-challenge redeemability', async (store) => {
        const bucket: VerificationQuotaBucket = { Key: 'dest:q', Limit: 1, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS };
        const r1 = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:q',
            TokenHash: 'tok_q_1',
            CodeHash: 'c_q_1',
            ResendCooldownMs: CONFORMANCE_COOLDOWN_MS,
            QuotaBuckets: [bucket],
        }));
        assertConformance(r1.Kind === 'reserved', 'quota', 'expected r1 reserved');
        // Unconfirmed (ConfirmChallengeDelivered failed/skipped) must still be redeemable.
        const rCooldown = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:q',
            TokenHash: 'tok_q_2',
            CodeHash: 'c_q_2',
            NowMs: baseMs + 5_000,
            ResendCooldownMs: CONFORMANCE_COOLDOWN_MS,
            QuotaBuckets: [{ Key: 'dest:q', Limit: 5, WindowMs: CONFORMANCE_QUOTA_WINDOW_MS }],
        }));
        assertConformance(rCooldown.Kind === 'rate_limited', 'quota', `expected cooldown rate_limited, got ${rCooldown.Kind}`);

        const rQuota = await store.ReserveChallenge(baseReserve({
            ScopeKey: 'scope:q',
            TokenHash: 'tok_q_3',
            CodeHash: 'c_q_3',
            NowMs: baseMs + CONFORMANCE_COOLDOWN_MS + 1000,
            ResendCooldownMs: CONFORMANCE_COOLDOWN_MS,
            QuotaBuckets: [bucket],
        }));
        assertConformance(rQuota.Kind === 'rate_limited', 'quota', `expected bucket rate_limited, got ${rQuota.Kind}`);

        const redeemedUnconfirmed = await store.RedeemCodeAtomically({
            ScopeKey: 'scope:q',
            NowMs: baseMs + 100,
            MaxCodeAttempts: CONFORMANCE_MAX_ATTEMPTS,
            VerifyCodeHash: (c) => c.CodeHash === 'c_q_1',
        });
        assertConformance(redeemedUnconfirmed.Kind === 'verified', 'quota', `expected unconfirmed challenge redeemable, got ${redeemedUnconfirmed.Kind}`);
    });

    return { Passed: checks.length, Checks: checks };
}
