import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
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
 * Computes a salted SHA-256 hex digest for an endpoint verification OTP bound to `principalId`.
 */
export function HashEndpointVerificationCode(principalId: string, code: string): string {
    const salt = NormalizeUUID(principalId);
    return crypto.createHash('sha256').update(`${salt}:${code.trim()}`).digest('hex');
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
    principal.VerificationCodeHash = HashEndpointVerificationCode(principal.ID, code);
    principal.VerificationCodeExpiresAt = expiresAt;
    const saved = await RunWithTrustedEndpointVerification(principal, () => principal.Save());
    return { Code: code, ExpiresAt: expiresAt, Saved: saved };
}

/**
 * Verifies a user-supplied code against `principal.VerificationCodeHash` using a constant-time
 * digest comparison and expiry check. On success, stamps `IsVerified = true`, `VerifiedAt`, and
 * `VerificationMethod`, clears the one-time hash/expiry, and saves inside the trusted server scope.
 */
export async function CompleteEndpointVerificationChallenge(
    principal: MJCommunicationEndpointPrincipalEntity,
    code: string,
    method: NonNullable<MJCommunicationEndpointPrincipalEntity['VerificationMethod']>,
    now = new Date()
): Promise<{ Verified: boolean; Reason: string }> {
    const storedHash = principal.VerificationCodeHash?.trim();
    const expiresAt = principal.VerificationCodeExpiresAt;
    if (!storedHash || !expiresAt) {
        return { Verified: false, Reason: 'No active verification challenge exists for this endpoint.' };
    }
    const expiryDate = expiresAt instanceof Date ? expiresAt : new Date(String(expiresAt));
    if (Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() < now.getTime()) {
        return { Verified: false, Reason: 'Verification code has expired.' };
    }

    const candidateHash = HashEndpointVerificationCode(principal.ID, code);
    const storedBuf = Buffer.from(storedHash, 'utf8');
    const candidateBuf = Buffer.from(candidateHash, 'utf8');
    if (storedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(storedBuf, candidateBuf)) {
        return { Verified: false, Reason: 'Verification code does not match.' };
    }

    principal.IsVerified = true;
    principal.VerifiedAt = now;
    principal.VerificationMethod = method;
    principal.VerificationCodeHash = null;
    principal.VerificationCodeExpiresAt = null;
    const saved = await RunWithTrustedEndpointVerification(principal, () => principal.Save());
    if (!saved) {
        return {
            Verified: false,
            Reason:
                principal.LatestResult?.CompleteMessage ||
                principal.LatestResult?.Message ||
                'Failed to persist endpoint verification.',
        };
    }
    return { Verified: true, Reason: 'Endpoint verified.' };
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
            const provider =
                (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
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
            return null;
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
