/**
 * @fileoverview HMAC-signed timestamp and trap-field honeypot validator for
 * public write routes. Defends against bots filling hidden fields, instant
 * automated submissions, tampered timestamps, and expired/replayed challenges.
 *
 * @module @memberjunction/server/publicEdge
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Default hidden honeypot field name expected to remain empty on human submissions. */
export const DEFAULT_HONEYPOT_FIELD_NAME = '_mj_hp';

/** Default minimum elapsed time (ms) between challenge render and human submission. */
export const DEFAULT_HONEYPOT_MIN_FILL_MS = 1_500; // Tuning: 1.5s minimum completion time filters instant scripted posts without blocking fast humans

/** Default maximum lifetime (ms) of a signed honeypot timestamp challenge (1 hour). */
export const DEFAULT_HONEYPOT_MAX_AGE_MS = 3_600_000; // Tuning: 1h challenge validity balances form completion time with replay protection

/** Default tolerated forward clock skew (ms) between challenge mint and verification. */
export const DEFAULT_HONEYPOT_MAX_FUTURE_SKEW_MS = 5_000; // Tuning: 5s skew allowance across multi-replica server clocks

/** Number of random nonce bytes embedded into each honeypot timestamp challenge. */
const HONEYPOT_NONCE_BYTES = 12; // Security: 96-bit random nonce per challenge for single-use replay prevention

/** Default maximum consumed nonces held in {@link InMemoryHoneypotReplayStore}. */
export const DEFAULT_HONEYPOT_REPLAY_STORE_MAX_ENTRIES = 10_000; // ResourceGuard: bounds in-memory honeypot replay entries to prevent OOM

/** Interval (in `TryConsume` calls) between lazy expired-nonce sweeps. */
const HONEYPOT_REPLAY_SWEEP_INTERVAL = 256; // Tuning: amortizes expired nonce cleanup across TryConsume calls

/**
 * Signed payload embedded inside a honeypot timestamp token.
 */
interface HoneypotTokenClaims {
    v: 1;
    ts: number;
    n: string;
    ep?: string;
}

/**
 * Optional single-use nonce store for blocking honeypot challenge replay attacks.
 */
export interface HoneypotReplayStore {
    /** Returns `true` when `nonce` has not been consumed yet and records it for `ttlMs`. */
    TryConsume(nonce: string, ttlMs: number, nowMs?: number): Promise<boolean> | boolean;
}

/**
 * Constructor options for {@link InMemoryHoneypotReplayStore}.
 */
export interface InMemoryHoneypotReplayStoreOptions {
    /** Maximum consumed nonce entries tracked in process memory (defaults to `10_000`). */
    MaxEntries?: number;
}

/**
 * Bounded in-memory {@link HoneypotReplayStore} that prevents unlimited replay of
 * signed honeypot timestamp tokens while evicting expired entries and capping memory.
 */
export class InMemoryHoneypotReplayStore implements HoneypotReplayStore {
    private readonly consumed = new Map<string, number>();
    private readonly maxEntries: number;
    private callsSinceSweep = 0;

    constructor(options: InMemoryHoneypotReplayStoreOptions = {}) {
        this.maxEntries = Math.max(1, Math.floor(options.MaxEntries ?? DEFAULT_HONEYPOT_REPLAY_STORE_MAX_ENTRIES));
    }

    /** Number of nonce entries currently tracked in memory. */
    public get Size(): number {
        return this.consumed.size;
    }

    /** Records `nonce` for `ttlMs` and returns `true` only on first consumption. */
    public TryConsume(nonce: string, ttlMs: number, nowMs: number = Date.now()): boolean {
        this.callsSinceSweep++;
        if (this.callsSinceSweep >= HONEYPOT_REPLAY_SWEEP_INTERVAL) {
            this.callsSinceSweep = 0;
            this.pruneExpired(nowMs);
        }

        const existingExpiry = this.consumed.get(nonce);
        if (existingExpiry !== undefined) {
            if (nowMs < existingExpiry) {
                return false;
            }
            this.consumed.delete(nonce);
        }

        if (this.consumed.size >= this.maxEntries) {
            this.pruneExpired(nowMs);
            while (this.consumed.size >= this.maxEntries) {
                const oldest = this.consumed.keys().next().value;
                if (oldest === undefined) {
                    break;
                }
                this.consumed.delete(oldest);
            }
        }

        const safeTtlMs = Math.max(1, Math.floor(ttlMs));
        this.consumed.set(nonce, nowMs + safeTtlMs);
        return true;
    }

    /** Clears all tracked nonces. */
    public Clear(): void {
        this.consumed.clear();
        this.callsSinceSweep = 0;
    }

    private pruneExpired(nowMs: number): void {
        for (const [key, expiresAtMs] of this.consumed.entries()) {
            if (nowMs >= expiresAtMs) {
                this.consumed.delete(key);
            }
        }
    }
}

/**
 * Returns `true` when a submitted honeypot trap value is populated (non-empty string,
 * array containing any populated entry, or non-nullish non-string primitive/object).
 */
export function IsHoneypotTrapPopulated(value: unknown): boolean {
    if (value === undefined || value === null) {
        return false;
    }
    if (typeof value === 'string') {
        return value.length > 0;
    }
    if (Array.isArray(value)) {
        return value.some((item) => IsHoneypotTrapPopulated(item));
    }
    return true;
}

/**
 * Server-generated honeypot challenge handed to public forms/embeds on render.
 */
export interface HoneypotChallenge {
    FieldName: string;
    TimestampToken: string;
    IssuedAtMs: number;
}

/**
 * Client submission values evaluated by {@link VerifyHoneypot}.
 */
export interface HoneypotVerifyInput {
    /** Value of the hidden honeypot trap field (must be empty/undefined/null). */
    TrapValue?: unknown;
    /** HMAC-signed timestamp token emitted on form/page render. */
    TimestampToken?: string | null;
    /** Optional endpoint key expected to match the signed token's endpoint binding. */
    EndpointKey?: string;
}

/**
 * Verification policy and secret configuration for {@link VerifyHoneypot}.
 */
export interface HoneypotVerifyOptions {
    /** HMAC-SHA256 secret used to sign and verify timestamp tokens. */
    Secret: string;
    /** Minimum completion duration in milliseconds (`0` disables the min-fill check). */
    MinFillDurationMs?: number;
    /** Maximum challenge age in milliseconds (defaults to 1 hour). */
    MaxAgeMs?: number;
    /** Maximum allowed future timestamp skew in milliseconds (defaults to 5s). */
    MaxFutureSkewMs?: number;
    /** Reference current epoch timestamp in milliseconds (defaults to `Date.now()`). */
    NowMs?: number;
    /** Optional expected endpoint key when bound at mint time. */
    ExpectedEndpointKey?: string;
    /** Optional replay store enforcing single-use consumption of each challenge nonce. */
    ReplayStore?: HoneypotReplayStore;
}

/**
 * Failure reason codes produced by {@link VerifyHoneypot}.
 */
export type HoneypotRejectReason =
    | 'trap_filled'
    | 'missing_secret'
    | 'missing_token'
    | 'malformed_token'
    | 'invalid_signature'
    | 'endpoint_mismatch'
    | 'future_timestamp'
    | 'submitted_too_fast'
    | 'expired_token'
    | 'replayed_token';

/**
 * Verification result returned by {@link VerifyHoneypot}.
 */
export interface HoneypotVerifyResult {
    Valid: boolean;
    Reason?: HoneypotRejectReason;
    IssuedAtMs?: number;
    ElapsedMs?: number;
}

/**
 * Creates an HMAC-SHA256 signed honeypot challenge token bound to `nowMs` and an optional `endpointKey`.
 */
export function CreateHoneypotChallenge(options: {
    Secret: string;
    EndpointKey?: string;
    FieldName?: string;
    NowMs?: number;
}): HoneypotChallenge {
    const secret = options.Secret?.trim();
    if (!secret) {
        throw new Error('CreateHoneypotChallenge requires a non-empty HMAC secret.');
    }
    const issuedAtMs = Math.floor(options.NowMs ?? Date.now());
    const claims: HoneypotTokenClaims = {
        v: 1,
        ts: issuedAtMs,
        n: randomBytes(HONEYPOT_NONCE_BYTES).toString('base64url'),
        ep: options.EndpointKey?.trim() || undefined,
    };
    const encodedPayload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const sig = signPayload(encodedPayload, secret);

    return {
        FieldName: options.FieldName?.trim() || DEFAULT_HONEYPOT_FIELD_NAME,
        TimestampToken: `${encodedPayload}.${sig}`,
        IssuedAtMs: issuedAtMs,
    };
}

/**
 * Validates a honeypot submission by checking that the trap field is empty,
 * verifying the HMAC-SHA256 signature with constant-time comparison, and
 * enforcing timestamp bounds (`MinFillDurationMs`, `MaxAgeMs`, `MaxFutureSkewMs`)
 * plus optional single-use nonce replay protection.
 */
export async function VerifyHoneypot(
    input: HoneypotVerifyInput,
    options: HoneypotVerifyOptions,
): Promise<HoneypotVerifyResult> {
    // 1. Filled trap check — any non-empty value indicates automated form filling
    if (IsHoneypotTrapPopulated(input.TrapValue)) {
        return { Valid: false, Reason: 'trap_filled' };
    }

    const secret = options.Secret?.trim();
    if (!secret) {
        return { Valid: false, Reason: 'missing_secret' };
    }

    const token = typeof input.TimestampToken === 'string' ? input.TimestampToken.trim() : '';
    if (!token) {
        return { Valid: false, Reason: 'missing_token' };
    }

    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { Valid: false, Reason: 'malformed_token' };
    }

    const [encodedPayload, providedSig] = parts;
    const expectedSig = signPayload(encodedPayload, secret);
    if (!constantTimeEquals(providedSig, expectedSig)) {
        return { Valid: false, Reason: 'invalid_signature' };
    }

    let claims: HoneypotTokenClaims;
    try {
        const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object') {
            return { Valid: false, Reason: 'malformed_token' };
        }
        const candidate = parsed as Partial<HoneypotTokenClaims>;
        if (
            candidate.v !== 1 ||
            typeof candidate.ts !== 'number' ||
            !Number.isFinite(candidate.ts) ||
            typeof candidate.n !== 'string' ||
            candidate.n.length === 0
        ) {
            return { Valid: false, Reason: 'malformed_token' };
        }
        claims = candidate as HoneypotTokenClaims;
    } catch {
        return { Valid: false, Reason: 'malformed_token' };
    }

    const expectedEndpoint = (options.ExpectedEndpointKey ?? input.EndpointKey)?.trim();
    if (expectedEndpoint) {
        // When an expected endpoint key is required, reject both mismatched AND unbound (missing claims.ep) tokens
        if (!claims.ep || claims.ep !== expectedEndpoint) {
            return { Valid: false, Reason: 'endpoint_mismatch', IssuedAtMs: claims.ts };
        }
    } else if (claims.ep) {
        return { Valid: false, Reason: 'endpoint_mismatch', IssuedAtMs: claims.ts };
    }

    const nowMs = options.NowMs ?? Date.now();
    const maxFutureSkewMs = Math.max(0, options.MaxFutureSkewMs ?? DEFAULT_HONEYPOT_MAX_FUTURE_SKEW_MS);
    if (claims.ts > nowMs + maxFutureSkewMs) {
        return { Valid: false, Reason: 'future_timestamp', IssuedAtMs: claims.ts };
    }

    const elapsedMs = nowMs - claims.ts;
    const minFillDurationMs = Math.max(0, options.MinFillDurationMs ?? DEFAULT_HONEYPOT_MIN_FILL_MS);
    if (elapsedMs < minFillDurationMs) {
        return { Valid: false, Reason: 'submitted_too_fast', IssuedAtMs: claims.ts, ElapsedMs: elapsedMs };
    }

    const maxAgeMs = Math.max(1, options.MaxAgeMs ?? DEFAULT_HONEYPOT_MAX_AGE_MS);
    if (elapsedMs > maxAgeMs) {
        return { Valid: false, Reason: 'expired_token', IssuedAtMs: claims.ts, ElapsedMs: elapsedMs };
    }

    if (options.ReplayStore) {
        const consumed = await options.ReplayStore.TryConsume(claims.n, maxAgeMs, nowMs);
        if (!consumed) {
            return { Valid: false, Reason: 'replayed_token', IssuedAtMs: claims.ts, ElapsedMs: elapsedMs };
        }
    }

    return {
        Valid: true,
        IssuedAtMs: claims.ts,
        ElapsedMs: elapsedMs,
    };
}

/**
 * Class wrapper around {@link CreateHoneypotChallenge} and {@link VerifyHoneypot}
 * holding server-level secret and default timing thresholds.
 */
export class HoneypotValidator {
    private readonly secret: string;
    private readonly defaultFieldName: string;
    private readonly defaultMinFillDurationMs: number;
    private readonly defaultMaxAgeMs: number;
    private readonly replayStore?: HoneypotReplayStore;

    constructor(options: {
        Secret: string;
        FieldName?: string;
        MinFillDurationMs?: number;
        MaxAgeMs?: number;
        ReplayStore?: HoneypotReplayStore;
    }) {
        this.secret = options.Secret;
        this.defaultFieldName = options.FieldName?.trim() || DEFAULT_HONEYPOT_FIELD_NAME;
        this.defaultMinFillDurationMs = options.MinFillDurationMs ?? DEFAULT_HONEYPOT_MIN_FILL_MS;
        this.defaultMaxAgeMs = options.MaxAgeMs ?? DEFAULT_HONEYPOT_MAX_AGE_MS;
        this.replayStore = options.ReplayStore;
    }

    /** Creates a signed challenge token for an endpoint form/page render. */
    public CreateChallenge(endpointKey?: string, nowMs?: number): HoneypotChallenge {
        return CreateHoneypotChallenge({
            Secret: this.secret,
            EndpointKey: endpointKey,
            FieldName: this.defaultFieldName,
            NowMs: nowMs,
        });
    }

    /** Validates a submitted honeypot trap and signed timestamp token. */
    public Verify(
        input: HoneypotVerifyInput,
        overrides?: Partial<Omit<HoneypotVerifyOptions, 'Secret'>>,
    ): Promise<HoneypotVerifyResult> {
        return VerifyHoneypot(input, {
            Secret: this.secret,
            MinFillDurationMs: overrides?.MinFillDurationMs ?? this.defaultMinFillDurationMs,
            MaxAgeMs: overrides?.MaxAgeMs ?? this.defaultMaxAgeMs,
            MaxFutureSkewMs: overrides?.MaxFutureSkewMs,
            NowMs: overrides?.NowMs,
            ExpectedEndpointKey: overrides?.ExpectedEndpointKey,
            ReplayStore: overrides?.ReplayStore ?? this.replayStore,
        });
    }
}

function signPayload(encodedPayload: string, secret: string): string {
    return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

function constantTimeEquals(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return timingSafeEqual(bufA, bufB);
}
