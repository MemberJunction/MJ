import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo
} from '@memberjunction/core';
import { ArtifactPermissionEngine, MJArtifactRenditionEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';
import {
    CheckRestrictedRenditionAgainstExistingArtifactReaders,
    EvaluateRestrictedRenditionWideningForAudience,
    RecordRestrictedEntitlementDenial,
    type ResolvedAudienceSnapshot
} from './RestrictedRenditionEntitlementGuard';

const ARTIFACT_RENDITIONS_ENTITY_NAME = 'MJ: Artifact Renditions';

const EMPTY_AUDIENCE: ResolvedAudienceSnapshot = {
    ReaderUserIDs: [],
    HasBroadOrDynamicAudience: false,
    BroadAudienceReasons: []
};

const SENSITIVE_RENDITION_FIELDS = [
    'ContainsRestrictedData',
    'SourceArtifactVersionID',
    'OutputArtifactVersionID',
    'DataPolicyJSON',
    'FileID',
    'RequestedByUserID'
] as const;

type SensitiveRenditionFieldName = (typeof SENSITIVE_RENDITION_FIELDS)[number];

interface FieldOldValueState {
    HasOldValue: boolean;
    OldValue: unknown;
    CurrentValue: unknown;
    Dirty: boolean;
}

interface PersistedRestrictionState {
    Ok: boolean;
    WasRestricted: boolean;
    OldPolicyJson: string | null;
    Error?: string;
}

interface PersistedRenditionPolicyProjection {
    ID?: string;
    ContainsRestrictedData?: boolean;
    DataPolicyJSON?: string | null;
}

function readFieldOldValue(
    entity: MJArtifactRenditionEntity,
    fieldName: SensitiveRenditionFieldName
): FieldOldValueState {
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
    if (!field || field.OldValue === undefined) {
        return {
            HasOldValue: false,
            OldValue: undefined,
            CurrentValue: entity[fieldName],
            Dirty: true // Fail closed when field change tracking is unavailable
        };
    }
    const oldVal = field.OldValue;
    const curVal = entity[fieldName];
    if (fieldName === 'ContainsRestrictedData') {
        return {
            HasOldValue: true,
            OldValue: oldVal,
            CurrentValue: curVal,
            Dirty: Boolean(oldVal) !== Boolean(curVal)
        };
    }
    if (
        fieldName === 'SourceArtifactVersionID' ||
        fieldName === 'OutputArtifactVersionID' ||
        fieldName === 'FileID' ||
        fieldName === 'RequestedByUserID'
    ) {
        const oldStr = typeof oldVal === 'string' && oldVal.trim().length > 0 ? oldVal.trim() : null;
        const curStr = typeof curVal === 'string' && curVal.trim().length > 0 ? curVal.trim() : null;
        const same =
            oldStr === curStr ||
            (oldStr !== null && curStr !== null && IsValidUUID(oldStr) && IsValidUUID(curStr) && UUIDsEqual(oldStr, curStr));
        return {
            HasOldValue: true,
            OldValue: oldStr,
            CurrentValue: curStr,
            Dirty: !same
        };
    }
    const oldJson = typeof oldVal === 'string' ? oldVal : null;
    const curJson = typeof curVal === 'string' ? curVal : null;
    return {
        HasOldValue: true,
        OldValue: oldJson,
        CurrentValue: curJson,
        Dirty: oldJson !== curJson
    };
}

function isUuidLinkDetachedOrRepointed(fieldState: FieldOldValueState): boolean {
    if (!fieldState.Dirty) {
        return false;
    }
    if (!fieldState.HasOldValue) {
        return true; // Fail closed when prior link value cannot be verified
    }
    const oldStr = typeof fieldState.OldValue === 'string' && fieldState.OldValue.trim().length > 0
        ? fieldState.OldValue.trim()
        : null;
    return oldStr !== null;
}

function resolveEffectiveRenditionActor(
    actor: UserInfo | null | undefined,
    requestedByUserId: string | null | undefined
): { Ok: boolean; EffectiveActor: UserInfo | null; Error?: string } {
    if (!IsServerSystemUser(actor)) {
        if (!actor) {
            return {
                Ok: false,
                EffectiveActor: null,
                Error: 'Cannot save a restricted artifact rendition without an authenticated calling user.'
            };
        }
        return { Ok: true, EffectiveActor: actor };
    }

    // Background render pipelines may persist renditions as System on behalf of RequestedByUserID.
    if (!requestedByUserId || !IsValidUUID(requestedByUserId)) {
        return { Ok: true, EffectiveActor: null };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (systemUser && UUIDsEqual(requestedByUserId, systemUser.ID)) {
        return { Ok: true, EffectiveActor: null };
    }
    const requester = UserCache.Instance.UserByID(requestedByUserId) ?? null;
    if (!requester) {
        return {
            Ok: false,
            EffectiveActor: null,
            Error: `Cannot verify restricted-data rendition policy because RequestedByUserID '${requestedByUserId}' could not be resolved.`
        };
    }
    return { Ok: true, EffectiveActor: IsServerSystemUser(requester) ? null : requester };
}

/**
 * Server-side entity subclass for `MJ: Artifact Renditions`.
 *
 * Enforces restricted-data audience governance whenever a rendition carries
 * `ContainsRestrictedData = true`:
 * 1. Prevents non-system callers from clearing `ContainsRestrictedData`, altering `DataPolicyJSON`,
 *    detaching or re-pointing `SourceArtifactVersionID` / `OutputArtifactVersionID` away from a
 *    non-null link, changing `RequestedByUserID`, or deleting an existing restricted rendition
 *    without satisfying the prior `DataPolicyJSON`.
 * 2. When creating a restricted rendition or attaching/updating `ContainsRestrictedData`,
 *    `SourceArtifactVersionID`, `OutputArtifactVersionID`, `DataPolicyJSON`, `FileID`, or
 *    `RequestedByUserID` (including background `System` saves acting on behalf of `RequestedByUserID`),
 *    verifies all existing readers of the source and output artifacts plus any non-actor
 *    `RequestedByUserID` (which receives direct RLS read access to the rendition and its `FileID`)
 *    so restricted renditions cannot silently reach unentitled readers, requesters, collection
 *    members, delegates, or guest links.
 */
@RegisterClass(BaseEntity, 'MJ: Artifact Renditions')
export class MJArtifactRenditionEntityServer extends MJArtifactRenditionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNew = !this.IsSaved;
        const action: 'create' | 'update' = isNew ? 'create' : 'update';
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        const isRestricted = Boolean(this.ContainsRestrictedData);

        if (!isNew && !IsServerSystemUser(actor)) {
            const priorAllowed = await this.enforcePriorPolicyOnUpdate(provider, actor, isRestricted);
            if (!priorAllowed) {
                return false;
            }
        }

        if (isRestricted) {
            const needsExistingAudienceCheck =
                isNew ||
                SENSITIVE_RENDITION_FIELDS.some((fieldName) => readFieldOldValue(this, fieldName).Dirty);

            if (needsExistingAudienceCheck) {
                const audienceAllowed = await this.enforceRestrictedRenditionAudience(provider, actor, action);
                if (!audienceAllowed) {
                    return false;
                }
            }
        }

        if (!IsServerSystemUser(actor)) {
            const fileIdDirty = isNew || readFieldOldValue(this, 'FileID').Dirty || readFieldOldValue(this, 'RequestedByUserID').Dirty;
            if (fileIdDirty) {
                const reuseAllowed = await this.enforceRestrictedFileIdReuse(provider, actor, action);
                if (!reuseAllowed) {
                    return false;
                }
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType !== 'Database' || IsServerSystemUser(actor)) {
            return super.Delete(options);
        }

        const priorState = await this.resolvePersistedRestrictionState(provider);
        if (!priorState.Ok) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                priorState.Error ?? 'Unable to verify restricted-data governance state before deleting rendition.',
                'delete'
            );
        }

        if (priorState.WasRestricted) {
            const allowed = this.enforcePriorPolicy(
                provider,
                actor,
                priorState.OldPolicyJson,
                'delete',
                'deleting a restricted rendition',
                'Caller is not entitled to delete a restricted rendition.'
            );
            if (!allowed) {
                return false;
            }
        }

        return super.Delete(options);
    }

    private async enforcePriorPolicyOnUpdate(
        provider: IMetadataProvider,
        actor: UserInfo | null | undefined,
        isRestricted: boolean
    ): Promise<boolean> {
        const priorState = await this.resolvePersistedRestrictionState(provider);
        if (!priorState.Ok) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                priorState.Error ?? 'Unable to verify prior restricted-data governance state for this rendition.',
                'update'
            );
        }
        if (!priorState.WasRestricted) {
            return true;
        }

        const policyField = readFieldOldValue(this, 'DataPolicyJSON');
        const sourceVersionField = readFieldOldValue(this, 'SourceArtifactVersionID');
        const outputVersionField = readFieldOldValue(this, 'OutputArtifactVersionID');
        const requestedByField = readFieldOldValue(this, 'RequestedByUserID');

        const requiresPriorPolicy =
            !isRestricted ||
            policyField.Dirty ||
            isUuidLinkDetachedOrRepointed(sourceVersionField) ||
            isUuidLinkDetachedOrRepointed(outputVersionField) ||
            requestedByField.Dirty;

        if (!requiresPriorPolicy) {
            return true;
        }

        return this.enforcePriorPolicy(
            provider,
            actor,
            priorState.OldPolicyJson,
            'update',
            'modifying restricted rendition governance or links',
            'Caller is not entitled to clear, weaken, detach, or redirect restricted-data governance on this rendition.'
        );
    }

    private enforcePriorPolicy(
        provider: IMetadataProvider,
        actor: UserInfo | null | undefined,
        oldPolicyJson: string | null,
        action: 'update' | 'delete',
        operationDescription: string,
        defaultDenialReason: string
    ): boolean {
        if (!actor) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                `Authenticated user context is required when ${operationDescription}.`,
                action
            );
        }

        const decision = EvaluateRestrictedRenditionWideningForAudience(
            oldPolicyJson,
            actor,
            provider,
            EMPTY_AUDIENCE,
            operationDescription
        );
        if (!decision.Allowed) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                decision.Reason ?? defaultDenialReason,
                action
            );
        }
        return true;
    }

    private async enforceRestrictedRenditionAudience(
        provider: IMetadataProvider,
        actor: UserInfo | null | undefined,
        action: 'create' | 'update'
    ): Promise<boolean> {
        const resolvedActor = resolveEffectiveRenditionActor(actor, this.RequestedByUserID);
        if (!resolvedActor.Ok) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                resolvedActor.Error ?? 'Unable to resolve requesting user for restricted rendition.',
                action
            );
        }

        const additionalReaderUserIds: string[] = [];
        if (!IsServerSystemUser(actor)) {
            const requestedBy = typeof this.RequestedByUserID === 'string' ? this.RequestedByUserID.trim() : '';
            if (!requestedBy || !IsValidUUID(requestedBy)) {
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJArtifactRenditionEntityServer',
                    actor,
                    'RequestedByUserID must be a valid UUID when saving a restricted rendition.',
                    action
                );
            }
            if (actor && !UUIDsEqual(requestedBy, actor.ID)) {
                additionalReaderUserIds.push(requestedBy);
            }
        }

        const guardResult = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
            provider,
            this.SourceArtifactVersionID,
            this.OutputArtifactVersionID,
            this.DataPolicyJSON,
            resolvedActor.EffectiveActor,
            additionalReaderUserIds
        );
        if (!guardResult.Allowed) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                resolvedActor.EffectiveActor ?? actor,
                guardResult.Reason ??
                    'Cannot attach a restricted rendition to an artifact that already has unentitled readers.',
                action
            );
        }
        return true;
    }

    private async enforceRestrictedFileIdReuse(
        provider: IMetadataProvider,
        actor: UserInfo | null | undefined,
        action: 'create' | 'update'
    ): Promise<boolean> {
        const rawFileId = typeof this.FileID === 'string' ? this.FileID.trim() : '';
        if (!rawFileId || !IsValidUUID(rawFileId)) {
            return true;
        }
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                'Cannot verify FileID restricted-data governance because the system user is unavailable.',
                action
            );
        }
        const selfExclude = this.IsSaved && this.ID && IsValidUUID(this.ID)
            ? ` AND ID <> '${EscapeSQLString(this.ID.trim())}'`
            : '';
        const lookupParams: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter: `FileID = '${EscapeSQLString(rawFileId)}' AND ContainsRestrictedData = 1${selfExclude}`,
            Fields: ['ID', 'ContainsRestrictedData', 'DataPolicyJSON'],
            MaxRows: 25,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<PersistedRenditionPolicyProjection>(lookupParams, systemUser);
        if (!result.Success) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                `Cannot verify FileID restricted-data governance: ${result.ErrorMessage ?? 'query failed'}.`,
                action
            );
        }
        if (result.Results.length === 0) {
            return true;
        }
        const additionalReaderUserIds: string[] = [];
        const requestedBy = typeof this.RequestedByUserID === 'string' ? this.RequestedByUserID.trim() : '';
        if (!requestedBy || !IsValidUUID(requestedBy)) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJArtifactRenditionEntityServer',
                actor,
                'RequestedByUserID must be a valid UUID when referencing a restricted rendition FileID.',
                action
            );
        }
        if (actor && !UUIDsEqual(requestedBy, actor.ID)) {
            additionalReaderUserIds.push(requestedBy);
        }
        for (const existing of result.Results) {
            const guardResult = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
                provider,
                this.SourceArtifactVersionID,
                this.OutputArtifactVersionID,
                existing.DataPolicyJSON ?? null,
                actor ?? null,
                additionalReaderUserIds
            );
            if (!guardResult.Allowed) {
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJArtifactRenditionEntityServer',
                    actor,
                    guardResult.Reason ??
                        'Cannot reference a FileID owned by a restricted rendition without satisfying its DataPolicyJSON.',
                    action
                );
            }
        }
        return true;
    }

    private async resolvePersistedRestrictionState(
        provider: IMetadataProvider
    ): Promise<PersistedRestrictionState> {
        const restrictedField = readFieldOldValue(this, 'ContainsRestrictedData');
        const policyField = readFieldOldValue(this, 'DataPolicyJSON');

        if (restrictedField.HasOldValue) {
            const wasRestricted = Boolean(restrictedField.OldValue);
            if (!wasRestricted || policyField.HasOldValue) {
                return {
                    Ok: true,
                    WasRestricted: wasRestricted,
                    OldPolicyJson: typeof policyField.OldValue === 'string' ? policyField.OldValue : null
                };
            }
        }

        if (this.ID && IsValidUUID(this.ID)) {
            const systemUser = UserCache.Instance.GetSystemUser();
            if (!systemUser) {
                return {
                    Ok: false,
                    WasRestricted: true,
                    OldPolicyJson: null,
                    Error: 'Cannot verify prior restricted-data rendition state because the system user is unavailable.'
                };
            }
            const lookupParams: RunViewParams = {
                EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(this.ID.trim())}'`,
                Fields: ['ID', 'ContainsRestrictedData', 'DataPolicyJSON'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            };
            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<PersistedRenditionPolicyProjection>(lookupParams, systemUser);
            if (!res.Success) {
                return {
                    Ok: false,
                    WasRestricted: true,
                    OldPolicyJson: null,
                    Error: `Cannot verify prior restricted-data rendition state: ${res.ErrorMessage ?? 'query failed'}.`
                };
            }
            const persisted = res.Results?.[0];
            if (persisted) {
                return {
                    Ok: true,
                    WasRestricted: Boolean(persisted.ContainsRestrictedData),
                    OldPolicyJson: typeof persisted.DataPolicyJSON === 'string' ? persisted.DataPolicyJSON : null
                };
            }
        }

        const wasRestrictedFallback = restrictedField.HasOldValue
            ? Boolean(restrictedField.OldValue)
            : Boolean(this.ContainsRestrictedData);
        const oldPolicyFallback = policyField.HasOldValue
            ? (typeof policyField.OldValue === 'string' ? policyField.OldValue : null)
            : restrictedField.HasOldValue && wasRestrictedFallback
                ? null
                : (typeof this.DataPolicyJSON === 'string' ? this.DataPolicyJSON : null);

        return {
            Ok: true,
            WasRestricted: wasRestrictedFallback,
            OldPolicyJson: oldPolicyFallback
        };
    }
}

export function LoadMJArtifactRenditionEntityServer(): void {
    // Module registration helper
}
