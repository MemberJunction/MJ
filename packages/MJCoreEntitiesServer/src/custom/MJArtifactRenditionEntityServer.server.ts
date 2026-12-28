import {
    BaseEntity,
    EntitySaveOptions,
    IMetadataProvider,
    UserInfo
} from '@memberjunction/core';
import { MJArtifactRenditionEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';
import {
    CheckRestrictedRenditionAgainstExistingArtifactReaders,
    EvaluateRestrictedRenditionWideningForAudience,
    RecordRestrictedEntitlementDenial,
    type ResolvedAudienceSnapshot
} from './RestrictedRenditionEntitlementGuard';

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
    'FileID'
] as const;

function readFieldOldValue(
    entity: MJArtifactRenditionEntity,
    fieldName: (typeof SENSITIVE_RENDITION_FIELDS)[number]
): { HasOldValue: boolean; OldValue: unknown; CurrentValue: unknown; Dirty: boolean } {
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
    if (fieldName === 'SourceArtifactVersionID' || fieldName === 'OutputArtifactVersionID' || fieldName === 'FileID') {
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
 * 1. Prevents non-system callers from clearing `ContainsRestrictedData` or replacing `DataPolicyJSON`
 *    on an existing restricted rendition without satisfying the prior policy.
 * 2. When creating a restricted rendition or attaching/updating `ContainsRestrictedData`,
 *    `SourceArtifactVersionID`, `OutputArtifactVersionID`, `DataPolicyJSON`, or `FileID`
 *    (including background `System` saves acting on behalf of `RequestedByUserID`), verifies all
 *    existing readers of the source and output artifacts so restricted renditions cannot silently
 *    reach pre-existing unentitled artifact readers, collection members, delegates, or guest links.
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

        const restrictedField = isNew ? null : readFieldOldValue(this, 'ContainsRestrictedData');
        const wasRestricted = Boolean(restrictedField?.HasOldValue ? restrictedField.OldValue : false);
        const isRestricted = Boolean(this.ContainsRestrictedData);

        // 1. Prevent non-system callers from stripping ContainsRestrictedData or altering DataPolicyJSON
        // on an already-restricted rendition without satisfying the existing policy.
        if (!isNew && wasRestricted && !IsServerSystemUser(actor)) {
            const policyField = readFieldOldValue(this, 'DataPolicyJSON');
            if (!isRestricted || policyField.Dirty) {
                if (!actor) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJArtifactRenditionEntityServer',
                        actor,
                        'Authenticated user context is required to modify restriction metadata on an existing restricted rendition.',
                        action
                    );
                }
                const oldPolicyJson =
                    policyField.HasOldValue && typeof policyField.OldValue === 'string'
                        ? policyField.OldValue
                        : null;
                const downgradeDecision = EvaluateRestrictedRenditionWideningForAudience(
                    oldPolicyJson,
                    actor,
                    provider,
                    EMPTY_AUDIENCE,
                    'modifying restricted rendition policy'
                );
                if (!downgradeDecision.Allowed) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJArtifactRenditionEntityServer',
                        actor,
                        downgradeDecision.Reason ??
                            'Caller is not entitled to clear or weaken restricted-data governance on this rendition.',
                        action
                    );
                }
            }
        }

        // 2. When saving a restricted rendition (new row, or sensitive links/flags/policy changed),
        // verify all existing readers of SourceArtifactVersionID and OutputArtifactVersionID.
        if (isRestricted) {
            const needsExistingAudienceCheck =
                isNew ||
                SENSITIVE_RENDITION_FIELDS.some((fieldName) => readFieldOldValue(this, fieldName).Dirty);

            if (needsExistingAudienceCheck) {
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

                const guardResult = await CheckRestrictedRenditionAgainstExistingArtifactReaders(
                    provider as IMetadataProvider,
                    this.SourceArtifactVersionID,
                    this.OutputArtifactVersionID,
                    this.DataPolicyJSON,
                    resolvedActor.EffectiveActor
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
            }
        }

        return super.Save(options);
    }
}

export function LoadMJArtifactRenditionEntityServer(): void {
    // Module registration helper
}
