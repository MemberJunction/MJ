import crypto from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    EntityTransactionScope,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJCommunicationEndpointEntity,
    MJCommunicationEndpointPrincipalEntity,
} from '@memberjunction/core-entities';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import { NormalizeInboundAddress } from '@memberjunction/communication-engine';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { RunWithTrustedEndpointVerification } from './MJCommunicationEndpointPrincipalEntityServer.server';

/** Specific refusal codes emitted by {@link MJCommunicationEndpointEntityServer}. */
export const ENDPOINT_VALUE_REQUIRED = 'ENDPOINT_VALUE_REQUIRED';
export const ENDPOINT_VALUE_HASH_MISMATCH = 'ENDPOINT_VALUE_HASH_MISMATCH';
export const ENDPOINT_VALUE_HASH_IMMUTABLE = 'ENDPOINT_VALUE_HASH_IMMUTABLE';
export const ENDPOINT_CHANNEL_IMMUTABLE = 'ENDPOINT_CHANNEL_IMMUTABLE';
export const ENDPOINT_VALUE_CHANGE_REFUSED = 'ENDPOINT_VALUE_CHANGE_REFUSED';
export const ENDPOINT_VERIFICATION_REVOKE_FAILED = 'ENDPOINT_VERIFICATION_REVOKE_FAILED';

function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

type EntityTransactionCapableProvider = IMetadataProvider &
    Partial<IEntityDataProvider> & {
        SupportsEntityTransactions?: boolean;
        BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
    };

async function beginEndpointEntityTransaction(
    provider: IMetadataProvider
): Promise<EntityTransactionScope | null> {
    const txProvider = provider as EntityTransactionCapableProvider;
    if (
        txProvider.SupportsEntityTransactions === true &&
        typeof txProvider.BeginEntityTransaction === 'function'
    ) {
        return txProvider.BeginEntityTransaction();
    }
    return null;
}

function asMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): IMetadataProvider | null {
    if (!provider || !('ProviderType' in provider)) {
        return null;
    }
    return provider;
}

/**
 * Canonicalizes an endpoint value using the same channel-aware normalization as inbound
 * communications ingress (`NormalizeInboundAddress`) so `ValueHash` stays consistent across
 * endpoint creation, deduplication, suppression lookup, and owner verification.
 */
function canonicalizeEndpointValue(
    baseMessageTypeId: string | null | undefined,
    raw: string | null | undefined
): string {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) {
        return '';
    }
    if (baseMessageTypeId) {
        if (UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL)) {
            return NormalizeInboundAddress('Email', trimmed);
        }
        if (
            UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS) ||
            UUIDsEqual(baseMessageTypeId, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE)
        ) {
            return NormalizeInboundAddress('SMS', trimmed);
        }
    }
    return trimmed;
}

/**
 * Server-side subclass for `MJ: Communication Endpoints`.
 *
 * Enforces endpoint identity and verification integrity:
 * 1. `ValueHash` is strictly server-computed from the canonicalized `NormalizedValue` on create
 *    (never client-forged) and cannot be directly edited on update.
 * 2. `BaseMessageTypeID` is immutable after create.
 * 3. Non-system callers (and all direct client CRUD mutations) cannot alter `NormalizedValue` on an
 *    existing endpoint. When the System user legitimately updates `NormalizedValue` or erases an
 *    endpoint (`Status = 'Erased'`), `ValueHash` is recomputed when non-null (preserved on erasure)
 *    and all linked `MJ: Communication Endpoint Principals` have their verification state cleared
 *    (`IsVerified = false`, `VerifiedAt = null`, `VerificationMethod = null`,
 *    `VerificationCodeHash = null`, `VerificationCodeExpiresAt = null`) fail-closed before the
 *    endpoint save completes.
 */
@RegisterClass(BaseEntity, 'MJ: Communication Endpoints')
export class MJCommunicationEndpointEntityServer extends MJCommunicationEndpointEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly) {
            return super.Save(options);
        }

        const provider = asMetadataProvider(this.ProviderToUse) ?? Metadata.Provider;
        const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
        const isClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();

        if (!this.IsSaved) {
            const createRefusal = this.validateAndStampCreate(isSystem, isClientCrud);
            if (createRefusal) {
                this.recordSaveDenied(createRefusal);
                return false;
            }
            return super.Save(options);
        }

        const updateCheck = this.evaluateUpdate(isSystem, isClientCrud);
        if (updateCheck.refusal) {
            this.recordSaveDenied(updateCheck.refusal);
            return false;
        }

        if (updateCheck.requiresPrincipalVerificationRevoke) {
            if (!provider || !contextUser) {
                this.recordSaveDenied(
                    `[${ENDPOINT_VERIFICATION_REVOKE_FAILED}] Cannot revoke linked principal verifications without an active provider and context user.`
                );
                return false;
            }
            // Wrap linked principal verification revocation + endpoint save inside an entity
            // transaction when the provider supports it so both commit or roll back atomically.
            // On non-transactional providers, revocation still executes BEFORE `super.Save()` so a
            // failure after revocation leaves the endpoint unverified (fail-safe) rather than
            // leaving an updated/erased endpoint with stale verified principals.
            const txScope = await beginEndpointEntityTransaction(provider);
            try {
                const revokeError = await this.revokeLinkedPrincipalVerifications(provider, contextUser);
                if (revokeError) {
                    await txScope?.Rollback();
                    this.recordSaveDenied(`[${ENDPOINT_VERIFICATION_REVOKE_FAILED}] ${revokeError}`);
                    return false;
                }
                const saved = await super.Save(options);
                if (!saved) {
                    await txScope?.Rollback();
                    return false;
                }
                await txScope?.Commit();
                return true;
            } catch (err) {
                await txScope?.Rollback().catch((rollbackErr: unknown) => {
                    LogError(
                        `MJCommunicationEndpointEntityServer: transaction rollback failed for endpoint '${this.ID}': ${
                            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                        }`
                    );
                });
                this.recordSaveDenied(
                    `[${ENDPOINT_VERIFICATION_REVOKE_FAILED}] ${err instanceof Error ? err.message : String(err)}`
                );
                return false;
            }
        }

        return super.Save(options);
    }

    private validateAndStampCreate(isSystem: boolean, isClientCrud: boolean): string | null {
        const normalized = canonicalizeEndpointValue(this.BaseMessageTypeID, this.NormalizedValue);
        if (!normalized) {
            if (isSystem && !isClientCrud && this.Status === 'Erased' && this.ValueHash?.trim()) {
                return null;
            }
            return `[${ENDPOINT_VALUE_REQUIRED}] NormalizedValue is required when creating MJ: Communication Endpoints.`;
        }

        const computedHash = sha256Hex(normalized);
        const suppliedHash = typeof this.ValueHash === 'string' ? this.ValueHash.trim().toLowerCase() : '';
        if (suppliedHash && suppliedHash !== computedHash) {
            return `[${ENDPOINT_VALUE_HASH_MISMATCH}] ValueHash on MJ: Communication Endpoints is server-computed and cannot be supplied with a value that does not match NormalizedValue.`;
        }

        this.NormalizedValue = normalized;
        this.ValueHash = computedHash;
        return null;
    }

    private evaluateUpdate(
        isSystem: boolean,
        isClientCrud: boolean
    ): { refusal: string | null; requiresPrincipalVerificationRevoke: boolean } {
        if (typeof this.GetFieldByName !== 'function') {
            return {
                refusal: `[${ENDPOINT_VALUE_CHANGE_REFUSED}] Cannot validate field changes on MJ: Communication Endpoints without field-level change tracking.`,
                requiresPrincipalVerificationRevoke: false,
            };
        }

        const baseTypeDirty = this.GetFieldByName('BaseMessageTypeID')?.Dirty === true;
        if (baseTypeDirty) {
            return {
                refusal: `[${ENDPOINT_CHANNEL_IMMUTABLE}] BaseMessageTypeID on MJ: Communication Endpoints cannot be changed after creation.`,
                requiresPrincipalVerificationRevoke: false,
            };
        }

        const valueHashField = this.GetFieldByName('ValueHash');
        const normalizedField = this.GetFieldByName('NormalizedValue');
        const statusField = this.GetFieldByName('Status');
        const valueHashDirty = valueHashField?.Dirty === true;
        const normalizedDirty = normalizedField?.Dirty === true;
        const transitionedToErased = statusField?.Dirty === true && this.Status === 'Erased';

        if (valueHashDirty && !normalizedDirty) {
            return {
                refusal: `[${ENDPOINT_VALUE_HASH_IMMUTABLE}] ValueHash on MJ: Communication Endpoints is server-computed and cannot be modified directly.`,
                requiresPrincipalVerificationRevoke: false,
            };
        }

        if (!normalizedDirty) {
            return {
                refusal: null,
                requiresPrincipalVerificationRevoke: transitionedToErased,
            };
        }

        // NormalizedValue changed: non-system or direct client CRUD updates are refused fail-closed.
        if (!isSystem || isClientCrud) {
            return {
                refusal: `[${ENDPOINT_VALUE_CHANGE_REFUSED}] NormalizedValue on an existing MJ: Communication Endpoints record cannot be changed by client callers.`,
                requiresPrincipalVerificationRevoke: false,
            };
        }

        // System update: allow erasure (NormalizedValue=null, Status='Erased', ValueHash preserved)
        // or System address update (recompute ValueHash), revoking any linked verified principals.
        const nextNormalized =
            typeof this.NormalizedValue === 'string'
                ? canonicalizeEndpointValue(this.BaseMessageTypeID, this.NormalizedValue)
                : null;
        if (nextNormalized === null || nextNormalized === '') {
            if (this.Status !== 'Erased') {
                return {
                    refusal: `[${ENDPOINT_VALUE_REQUIRED}] Clearing NormalizedValue is only permitted when Status is 'Erased'.`,
                    requiresPrincipalVerificationRevoke: false,
                };
            }
            if (valueHashDirty) {
                return {
                    refusal: `[${ENDPOINT_VALUE_HASH_IMMUTABLE}] ValueHash must be preserved when erasing MJ: Communication Endpoints.`,
                    requiresPrincipalVerificationRevoke: false,
                };
            }
            this.NormalizedValue = null;
            return { refusal: null, requiresPrincipalVerificationRevoke: true };
        }

        const recomputedHash = sha256Hex(nextNormalized);
        if (valueHashDirty) {
            const supplied = typeof this.ValueHash === 'string' ? this.ValueHash.trim().toLowerCase() : '';
            if (supplied !== recomputedHash) {
                return {
                    refusal: `[${ENDPOINT_VALUE_HASH_MISMATCH}] Supplied ValueHash does not match the updated NormalizedValue.`,
                    requiresPrincipalVerificationRevoke: false,
                };
            }
        }
        this.NormalizedValue = nextNormalized;
        this.ValueHash = recomputedHash;
        return { refusal: null, requiresPrincipalVerificationRevoke: true };
    }

    private async revokeLinkedPrincipalVerifications(
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJCommunicationEndpointPrincipalEntity>(
            {
                EntityName: 'MJ: Communication Endpoint Principals',
                ExtraFilter:
                    `CommunicationEndpointID='${EscapeSQLString(this.ID)}'` +
                    ` AND (IsVerified=1 OR VerificationCodeHash IS NOT NULL)`,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            return `Failed to query linked endpoint principals for verification revocation: ${
                res.ErrorMessage ?? 'unknown error'
            }`;
        }

        for (const principal of res.Results) {
            principal.IsVerified = false;
            principal.VerifiedAt = null;
            principal.VerificationMethod = null;
            principal.VerificationCodeHash = null;
            principal.VerificationCodeExpiresAt = null;
            const saved = await RunWithTrustedEndpointVerification(principal, () => principal.Save());
            if (!saved) {
                return `Failed to revoke verification on principal '${principal.ID}': ${
                    principal.LatestResult?.CompleteMessage ?? 'unknown error'
                }`;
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
