import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    Metadata,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJCommunicationEndpointPrincipalEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, RegisterClass } from '@memberjunction/global';

/**
 * Async-local scope authorizing server-managed verification writes strictly for the exact
 * `MJCommunicationEndpointPrincipalEntity` instance undergoing a trusted verification workflow.
 */
const TRUSTED_ENDPOINT_VERIFICATION_STORAGE =
    new AsyncLocalStorage<MJCommunicationEndpointPrincipalEntity>();

const SERVER_ONLY_VERIFICATION_FIELDS = [
    'IsVerified',
    'VerifiedAt',
    'VerificationMethod',
    'VerificationCodeHash',
    'VerificationCodeExpiresAt',
] as const;

// Standard 10-minute TTL for one-time SMS/Email endpoint verification codes.
const DEFAULT_VERIFICATION_CODE_TTL_MINUTES = 10;
// Lower bound (inclusive) for 6-digit numeric OTP codes (100000..999999).
const OTP_CODE_MIN = 100000;
// Upper bound (exclusive) for 6-digit numeric OTP codes (100000..999999).
const OTP_CODE_MAX_EXCLUSIVE = 1000000;
// Lockout ceiling for 6-digit one-time verification challenges.
export const MAX_ENDPOINT_VERIFICATION_ATTEMPTS = 5;
const VERSIONED_HASH_PREFIX = 'v2:';
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
// Process-scoped CSPRNG fallback when no explicit server verification secret env var is configured.
// Never uses a static hardcoded literal.
const EPHEMERAL_VERIFICATION_HMAC_KEY: Buffer = crypto.randomBytes(32); // 256-bit HMAC key
let warnedEphemeralVerificationHmacKey = false;

function resolveEndpointVerificationHmacKey(secretOverride?: string): Buffer {
    const raw =
        secretOverride?.trim() ||
        process.env.MJ_COMMS_VERIFICATION_SECRET?.trim() ||
        process.env.MJ_COMMS_ATTESTATION_SECRET?.trim() ||
        process.env.MJ_COMMS_HMAC_SECRET?.trim() ||
        process.env.MJ_INGRESS_HMAC_SECRET?.trim();
    if (raw) {
        return Buffer.from(raw, 'utf8');
    }
    if (!warnedEphemeralVerificationHmacKey) {
        warnedEphemeralVerificationHmacKey = true;
        LogError(
            '[MJCommunicationEndpointPrincipalEntityServer] No MJ_COMMS_VERIFICATION_SECRET (or fallback MJ_COMMS_ATTESTATION_SECRET / MJ_COMMS_HMAC_SECRET / MJ_INGRESS_HMAC_SECRET) configured; using an ephemeral per-process verification HMAC key. Pending verification codes will not verify across restarts or multiple instances until a persistent secret is configured.'
        );
    }
    return EPHEMERAL_VERIFICATION_HMAC_KEY;
}

/** Per-principal in-process mutex map serializing concurrent OTP verification attempts. */
const PRINCIPAL_VERIFICATION_LOCKS = new Map<string, Promise<void>>();

async function withPrincipalVerificationLock<T>(
    principalId: string,
    fn: () => Promise<T>
): Promise<T> {
    const key = principalId.trim().toLowerCase();
    const prior = PRINCIPAL_VERIFICATION_LOCKS.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = prior.then(() => current);
    PRINCIPAL_VERIFICATION_LOCKS.set(key, tail);
    await prior;
    try {
        return await fn();
    } finally {
        release();
        if (PRINCIPAL_VERIFICATION_LOCKS.get(key) === tail) {
            PRINCIPAL_VERIFICATION_LOCKS.delete(key);
        }
    }
}

function buildVerificationSaveOptions(expectedHash: string): EntitySaveOptions {
    const options = new EntitySaveOptions();
    options.ConcurrencyCheck = 'enforce';
    options.ConcurrencyBaseline = { VerificationCodeHash: expectedHash };
    return options;
}

function asMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): IMetadataProvider | null {
    if (!provider || !('ProviderType' in provider)) {
        return null;
    }
    return provider;
}

function encodeChallengeHashWithAttempts(hashHex: string, attempts: number): string {
    return `${VERSIONED_HASH_PREFIX}${attempts}:${hashHex}`;
}

function parseStoredChallengeHash(stored: string): { attempts: number; hashHex: string } | null {
    const trimmed = stored.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.startsWith(VERSIONED_HASH_PREFIX)) {
        const parts = trimmed.split(':');
        if (parts.length !== 3) {
            return null;
        }
        const attempts = Number.parseInt(parts[1], 10);
        const hashHex = parts[2].trim();
        if (!Number.isInteger(attempts) || attempts < 0 || !SHA256_HEX_REGEX.test(hashHex)) {
            return null;
        }
        return { attempts, hashHex };
    }
    return null;
}

export function IsTrustedEndpointVerificationActive(
    principal: MJCommunicationEndpointPrincipalEntity
): boolean {
    return TRUSTED_ENDPOINT_VERIFICATION_STORAGE.getStore() === principal;
}

export function RunWithTrustedEndpointVerification<T>(
    principal: MJCommunicationEndpointPrincipalEntity,
    fn: () => Promise<T>
): Promise<T> {
    return TRUSTED_ENDPOINT_VERIFICATION_STORAGE.run(principal, fn);
}

/**
 * Computes a server-keyed HMAC-SHA256 hex digest for an endpoint verification OTP bound to
 * `principalId` (P1c). Uses `MJ_COMMS_VERIFICATION_SECRET` (falling back to
 * `MJ_COMMS_ATTESTATION_SECRET`, `MJ_COMMS_HMAC_SECRET`, `MJ_INGRESS_HMAC_SECRET`, or an
 * ephemeral 256-bit process CSPRNG key — never a hardcoded secret).
 */
export function HashEndpointVerificationCode(
    principalId: string,
    code: string,
    secretOverride?: string
): string {
    const key = resolveEndpointVerificationHmacKey(secretOverride);
    const salt = NormalizeUUID(principalId);
    return crypto
        .createHmac('sha256', key)
        .update(`mj-endpoint-verification-v2:${salt}:${code.trim()}`)
        .digest('hex');
}

/**
 * Generates a 6-digit verification challenge on `principal`, persists `VerificationCodeHash` and
 * `VerificationCodeExpiresAt` inside a trusted server scope, and returns the plaintext code
 * to be dispatched to the endpoint (never persisted in plaintext).
 */
export async function IssueEndpointVerificationChallenge(
    principal: MJCommunicationEndpointPrincipalEntity,
    ttlMinutes = DEFAULT_VERIFICATION_CODE_TTL_MINUTES
): Promise<{ Code: string; ExpiresAt: Date; Saved: boolean }> {
    const code = String(crypto.randomInt(OTP_CODE_MIN, OTP_CODE_MAX_EXCLUSIVE));
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
    const hashHex = HashEndpointVerificationCode(principal.ID, code);
    principal.VerificationCodeHash = encodeChallengeHashWithAttempts(hashHex, 0);
    principal.VerificationCodeExpiresAt = expiresAt;
    const saved = await RunWithTrustedEndpointVerification(principal, () => principal.Save());
    return { Code: code, ExpiresAt: expiresAt, Saved: saved };
}

/** Structured outcome returned by {@link CompleteEndpointVerificationChallenge}. */
export interface CompleteEndpointVerificationResult {
    readonly Verified: boolean;
    readonly Reason: string;
    readonly Code?: 'VERIFIED' | 'NO_ACTIVE_CHALLENGE' | 'CHALLENGE_EXPIRED' | 'INVALID_CODE' | 'CHALLENGE_LOCKED_OUT' | 'PERSIST_FAILED';
    readonly LockedOut?: boolean;
    readonly RemainingAttempts?: number;
}

/**
 * Verifies a user-supplied code against `principal.VerificationCodeHash` using a constant-time
 * digest comparison, expiry check, per-principal serialization, optimistic concurrency enforcement
 * on `VerificationCodeHash`, and strict durable attempt limit
 * ({@link MAX_ENDPOINT_VERIFICATION_ATTEMPTS}). Reaching the attempt limit invalidates the
 * challenge immediately (`VerificationCodeHash = null`, `VerificationCodeExpiresAt = null`).
 * On success, stamps `IsVerified = true`, `VerifiedAt`, and `VerificationMethod`, clears the
 * one-time hash/expiry, and saves inside the trusted server scope.
 */
export async function CompleteEndpointVerificationChallenge(
    principal: MJCommunicationEndpointPrincipalEntity,
    code: string,
    method: NonNullable<MJCommunicationEndpointPrincipalEntity['VerificationMethod']>,
    now = new Date()
): Promise<CompleteEndpointVerificationResult> {
    return withPrincipalVerificationLock(principal.ID || 'unknown', async () => {
        const storedHash = principal.VerificationCodeHash?.trim();
        const expiresAt = principal.VerificationCodeExpiresAt;
        if (!storedHash || !expiresAt) {
            return {
                Verified: false,
                Reason: 'No active verification challenge exists for this endpoint.',
                Code: 'NO_ACTIVE_CHALLENGE',
                LockedOut: false,
            };
        }

        const saveOptions = buildVerificationSaveOptions(storedHash);

        const parsed = parseStoredChallengeHash(storedHash);
        if (!parsed) {
            principal.VerificationCodeHash = null;
            principal.VerificationCodeExpiresAt = null;
            const cleared = await RunWithTrustedEndpointVerification(principal, () =>
                principal.Save(saveOptions)
            );
            if (!cleared) {
                return {
                    Verified: false,
                    Reason: 'Failed to invalidate malformed verification challenge.',
                    Code: 'PERSIST_FAILED',
                    LockedOut: false,
                };
            }
            return {
                Verified: false,
                Reason: 'Active verification challenge is malformed and has been invalidated.',
                Code: 'CHALLENGE_LOCKED_OUT',
                LockedOut: true,
                RemainingAttempts: 0,
            };
        }

        const expiryDate = expiresAt instanceof Date ? expiresAt : new Date(String(expiresAt));
        if (Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() < now.getTime()) {
            principal.VerificationCodeHash = null;
            principal.VerificationCodeExpiresAt = null;
            const cleared = await RunWithTrustedEndpointVerification(principal, () =>
                principal.Save(saveOptions)
            );
            if (!cleared) {
                return {
                    Verified: false,
                    Reason: 'Failed to clear expired verification challenge.',
                    Code: 'PERSIST_FAILED',
                    LockedOut: false,
                };
            }
            return {
                Verified: false,
                Reason: 'Verification code has expired.',
                Code: 'CHALLENGE_EXPIRED',
                LockedOut: false,
                RemainingAttempts: 0,
            };
        }

        if (parsed.attempts >= MAX_ENDPOINT_VERIFICATION_ATTEMPTS) {
            principal.VerificationCodeHash = null;
            principal.VerificationCodeExpiresAt = null;
            const cleared = await RunWithTrustedEndpointVerification(principal, () =>
                principal.Save(saveOptions)
            );
            if (!cleared) {
                return {
                    Verified: false,
                    Reason: 'Failed to invalidate locked-out verification challenge.',
                    Code: 'PERSIST_FAILED',
                    LockedOut: false,
                };
            }
            return {
                Verified: false,
                Reason: 'Maximum verification attempts exceeded; challenge invalidated. Request a new verification code.',
                Code: 'CHALLENGE_LOCKED_OUT',
                LockedOut: true,
                RemainingAttempts: 0,
            };
        }

        const candidateHash = HashEndpointVerificationCode(principal.ID, code);
        const storedBuf = Buffer.from(parsed.hashHex, 'utf8');
        const candidateBuf = Buffer.from(candidateHash, 'utf8');
        if (storedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(storedBuf, candidateBuf)) {
            const nextAttempts = parsed.attempts + 1;
            if (nextAttempts >= MAX_ENDPOINT_VERIFICATION_ATTEMPTS) {
                principal.VerificationCodeHash = null;
                principal.VerificationCodeExpiresAt = null;
                const lockedOutSaved = await RunWithTrustedEndpointVerification(principal, () =>
                    principal.Save(saveOptions)
                );
                if (!lockedOutSaved) {
                    return {
                        Verified: false,
                        Reason: 'Failed to persist verification challenge lockout.',
                        Code: 'PERSIST_FAILED',
                        LockedOut: false,
                    };
                }
                return {
                    Verified: false,
                    Reason: 'Maximum verification attempts exceeded; challenge invalidated. Request a new verification code.',
                    Code: 'CHALLENGE_LOCKED_OUT',
                    LockedOut: true,
                    RemainingAttempts: 0,
                };
            }
            principal.VerificationCodeHash = encodeChallengeHashWithAttempts(parsed.hashHex, nextAttempts);
            const attemptSaved = await RunWithTrustedEndpointVerification(principal, () =>
                principal.Save(saveOptions)
            );
            if (!attemptSaved) {
                return {
                    Verified: false,
                    Reason: 'Failed to record failed verification attempt.',
                    Code: 'PERSIST_FAILED',
                    LockedOut: false,
                };
            }
            return {
                Verified: false,
                Reason: 'Verification code does not match.',
                Code: 'INVALID_CODE',
                LockedOut: false,
                RemainingAttempts: MAX_ENDPOINT_VERIFICATION_ATTEMPTS - nextAttempts,
            };
        }

        principal.IsVerified = true;
        principal.VerifiedAt = now;
        principal.VerificationMethod = method;
        principal.VerificationCodeHash = null;
        principal.VerificationCodeExpiresAt = null;
        const saved = await RunWithTrustedEndpointVerification(principal, () =>
            principal.Save(saveOptions)
        );
        if (!saved) {
            return {
                Verified: false,
                Reason:
                    principal.LatestResult?.CompleteMessage ||
                    principal.LatestResult?.Message ||
                    'Failed to persist endpoint verification.',
                Code: 'PERSIST_FAILED',
                LockedOut: false,
            };
        }
        return { Verified: true, Reason: 'Endpoint verified.', Code: 'VERIFIED', LockedOut: false };
    });
}

/**
 * Server-side subclass for `MJ: Communication Endpoint Principals`.
 *
 * Security invariant (§6.3):
 * `IsVerified`, `VerifiedAt`, `VerificationMethod`, `VerificationCodeHash`, and
 * `VerificationCodeExpiresAt` are strictly server-managed fields. Non-system callers can NEVER
 * forge `IsVerified = true` (or tamper with verification timestamps/methods/hashes) directly
 * over GraphQL/REST — verification can only be stamped by the System user or inside
 * {@link RunWithTrustedEndpointVerification}.
 */
@RegisterClass(BaseEntity, 'MJ: Communication Endpoint Principals')
export class MJCommunicationEndpointPrincipalEntityServer extends MJCommunicationEndpointPrincipalEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = asMetadataProvider(this.ProviderToUse) ?? Metadata.Provider;
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isTrustedScope = IsTrustedEndpointVerificationActive(this);

            if (!isSystem && !isTrustedScope) {
                const forgedField = this.findForgedVerificationField(!this.IsSaved);
                if (forgedField) {
                    this.recordSaveDenied(
                        `Field '${forgedField}' on MJ: Communication Endpoint Principals is server-managed and cannot be set directly by client callers.`
                    );
                    return false;
                }
            }
        }

        return super.Save(options);
    }

    private findForgedVerificationField(wasNew: boolean): string | null {
        if (wasNew) {
            if (this.IsVerified === true) return 'IsVerified';
            if (this.VerifiedAt != null) return 'VerifiedAt';
            if (this.VerificationMethod != null) return 'VerificationMethod';
            if (this.VerificationCodeHash != null) return 'VerificationCodeHash';
            if (this.VerificationCodeExpiresAt != null) return 'VerificationCodeExpiresAt';
            return null;
        }
        if (typeof this.GetFieldByName !== 'function') {
            return 'IsVerified';
        }
        for (const fieldName of SERVER_ONLY_VERIFICATION_FIELDS) {
            if (this.GetFieldByName(fieldName)?.Dirty === true) {
                return fieldName;
            }
        }
        // Once verified, non-system callers may never re-point the principal to a different endpoint or user.
        const storedVerified = this.GetFieldByName('IsVerified')?.OldValue === true || this.IsVerified === true;
        if (storedVerified) {
            for (const keyField of ['CommunicationEndpointID', 'EntityID', 'RecordID'] as const) {
                if (this.GetFieldByName(keyField)?.Dirty === true) {
                    return keyField;
                }
            }
        }
        return null;
    }

    private recordSaveDenied(message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = this.IsSaved ? 'update' : 'create';
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
