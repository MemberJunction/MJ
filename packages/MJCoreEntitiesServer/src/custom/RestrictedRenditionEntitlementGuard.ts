import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsValidUUID } from '@memberjunction/global';
import {
    CollectDescendantCollectionArtifactIds,
    LoadArtifactIdsForVersionIds,
    LoadRestrictedRenditionsForArtifactIds,
    MergeAudienceSnapshots,
    ResolveArtifactCurrentAudience,
    ResolveCollectionAncestryAudience
} from './RestrictedRenditionAudienceLoader';
import {
    EvaluateDirectRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionCreationAgainstExistingAudience,
    EvaluateRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionWideningForAudience,
    IsSharePermissionWidening,
    ParseRenditionDataPolicy,
    RecordRestrictedEntitlementDenial,
    type RenditionDataPolicy,
    type RenditionPublisherPolicy,
    type ResolvedAudienceSnapshot,
    type RestrictedDataEntitlementResult,
    type RestrictedFieldRequirement,
    type RestrictedRenditionRow
} from './RestrictedRenditionPolicyEvaluator';

export {
    CollectDescendantCollectionArtifactIds,
    EvaluateDirectRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionCreationAgainstExistingAudience,
    EvaluateRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionWideningForAudience,
    IsSharePermissionWidening,
    LoadArtifactIdsForVersionIds,
    LoadRestrictedRenditionsForArtifactIds,
    MergeAudienceSnapshots,
    ParseRenditionDataPolicy,
    RecordRestrictedEntitlementDenial,
    ResolveArtifactCurrentAudience,
    ResolveCollectionAncestryAudience,
    type RenditionDataPolicy,
    type RenditionPublisherPolicy,
    type ResolvedAudienceSnapshot,
    type RestrictedDataEntitlementResult,
    type RestrictedFieldRequirement,
    type RestrictedRenditionRow
};

/**
 * Checks whether `actor` may create or widen a single-grantee share (direct artifact share,
 * collection permission grant, or ownership transfer) covering `artifactIds`.
 */
export async function CheckRestrictedRenditionsWideningForSingleGrantee(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    actor: UserInfo,
    granteeUserId: string | null | undefined
): Promise<RestrictedDataEntitlementResult> {
    if (artifactIds.length === 0) {
        return { Allowed: true };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted-data rendition policies because the system user is unavailable.'
        };
    }

    const restrictedRenditions = await LoadRestrictedRenditionsForArtifactIds(provider, artifactIds, systemUser);
    if (restrictedRenditions === null) {
        return {
            Allowed: false,
            Reason: 'Cannot inspect restricted renditions for this artifact; widening grant refused.'
        };
    }
    if (restrictedRenditions.length === 0) {
        return { Allowed: true };
    }

    const grantee =
        granteeUserId && IsValidUUID(granteeUserId) ? UserCache.Instance.UserByID(granteeUserId) ?? null : null;
    for (const rendition of restrictedRenditions) {
        const decision = EvaluateRestrictedRenditionEntitlement(
            rendition.DataPolicyJSON,
            actor,
            provider,
            grantee
        );
        if (!decision.Allowed) {
            return decision;
        }
    }
    return { Allowed: true };
}

/**
 * Checks whether `actor` may expose `artifactIds` to `targetCollectionId` (and its ancestor
 * collections' owners, permission grantees, and grants), used by collection artifact adds and
 * collection reparenting.
 */
export async function CheckRestrictedRenditionsWideningForCollection(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    targetCollectionId: string,
    actor: UserInfo
): Promise<RestrictedDataEntitlementResult> {
    if (artifactIds.length === 0) {
        return { Allowed: true };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted-data rendition policies because the system user is unavailable.'
        };
    }

    const restrictedRenditions = await LoadRestrictedRenditionsForArtifactIds(provider, artifactIds, systemUser);
    if (restrictedRenditions === null) {
        return {
            Allowed: false,
            Reason: 'Cannot inspect restricted renditions for this artifact; collection access widening refused.'
        };
    }
    if (restrictedRenditions.length === 0) {
        return { Allowed: true };
    }

    const audience = await ResolveCollectionAncestryAudience(provider, targetCollectionId, systemUser, actor.ID);
    if (!audience) {
        return {
            Allowed: false,
            Reason: `Cannot verify readers of target collection '${targetCollectionId}' for restricted-data guard.`
        };
    }

    for (const rendition of restrictedRenditions) {
        const decision = EvaluateRestrictedRenditionWideningForAudience(
            rendition.DataPolicyJSON,
            actor,
            provider,
            audience,
            `collection '${targetCollectionId}'`
        );
        if (!decision.Allowed) {
            return decision;
        }
    }
    return { Allowed: true };
}

/**
 * Checks whether `actor` may expose `artifactIds` to a broad or dynamic audience (e.g., attaching
 * a polymorphic delegate or issuing an anonymous external guest share link).
 */
export async function CheckRestrictedRenditionsWideningForBroadAudience(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    actor: UserInfo,
    audienceReason: string
): Promise<RestrictedDataEntitlementResult> {
    if (artifactIds.length === 0) {
        return { Allowed: true };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted-data rendition policies because the system user is unavailable.'
        };
    }

    const restrictedRenditions = await LoadRestrictedRenditionsForArtifactIds(provider, artifactIds, systemUser);
    if (restrictedRenditions === null) {
        return {
            Allowed: false,
            Reason: 'Cannot inspect restricted renditions for this artifact; widening grant refused.'
        };
    }
    if (restrictedRenditions.length === 0) {
        return { Allowed: true };
    }

    const broadAudience: ResolvedAudienceSnapshot = {
        ReaderUserIDs: [],
        HasBroadOrDynamicAudience: true,
        BroadAudienceReasons: [audienceReason]
    };

    for (const rendition of restrictedRenditions) {
        const decision = EvaluateRestrictedRenditionWideningForAudience(
            rendition.DataPolicyJSON,
            actor,
            provider,
            broadAudience,
            audienceReason
        );
        if (!decision.Allowed) {
            return decision;
        }
    }
    return { Allowed: true };
}

/**
 * Checks whether saving a restricted `MJ: Artifact Renditions` row (`ContainsRestrictedData = true`)
 * pointing at `sourceArtifactVersionId` / `outputArtifactVersionId` is permitted given the
 * existing readers of the owning artifact(s) and any additional direct readers granted by the
 * rendition row itself (such as a non-actor `RequestedByUserID`).
 */
export async function CheckRestrictedRenditionAgainstExistingArtifactReaders(
    provider: IMetadataProvider,
    sourceArtifactVersionId: string,
    outputArtifactVersionId: string | null | undefined,
    policyJson: string | null | undefined,
    effectiveActor: UserInfo | null,
    additionalReaderUserIds?: readonly string[]
): Promise<RestrictedDataEntitlementResult> {
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify existing artifact readers because the system user is unavailable.'
        };
    }

    const versionIds: string[] = [];
    if (sourceArtifactVersionId && IsValidUUID(sourceArtifactVersionId)) {
        versionIds.push(sourceArtifactVersionId.trim());
    } else {
        return {
            Allowed: false,
            Reason: 'SourceArtifactVersionID must be a valid UUID when saving a restricted rendition.'
        };
    }
    if (outputArtifactVersionId && outputArtifactVersionId.trim().length > 0) {
        if (!IsValidUUID(outputArtifactVersionId)) {
            return {
                Allowed: false,
                Reason: 'OutputArtifactVersionID must be a valid UUID when supplied on a restricted rendition.'
            };
        }
        versionIds.push(outputArtifactVersionId.trim());
    }

    const validAdditionalReaders: string[] = [];
    if (Array.isArray(additionalReaderUserIds) && additionalReaderUserIds.length > 0) {
        for (const candidateId of additionalReaderUserIds) {
            if (!candidateId || !IsValidUUID(candidateId)) {
                return {
                    Allowed: false,
                    Reason: 'Cannot verify restricted-data entitlement for an invalid rendition requester/reader user ID.'
                };
            }
            validAdditionalReaders.push(candidateId.trim());
        }
    }

    const artifactIds = await LoadArtifactIdsForVersionIds(provider, versionIds, systemUser);
    if (artifactIds === null || artifactIds.length === 0) {
        return {
            Allowed: false,
            Reason: 'Cannot resolve owning artifact(s) for this restricted rendition; save refused.'
        };
    }

    const audienceSnapshots: ResolvedAudienceSnapshot[] = [];
    for (const artifactId of artifactIds) {
        const snap = await ResolveArtifactCurrentAudience(
            provider,
            artifactId,
            systemUser,
            effectiveActor?.ID ?? null
        );
        if (!snap) {
            return {
                Allowed: false,
                Reason: `Cannot inspect existing readers of artifact '${artifactId}' for restricted-data guard.`
            };
        }
        audienceSnapshots.push(snap);
    }

    if (validAdditionalReaders.length > 0) {
        audienceSnapshots.push({
            ReaderUserIDs: validAdditionalReaders,
            HasBroadOrDynamicAudience: false,
            BroadAudienceReasons: []
        });
    }

    const combinedAudience = MergeAudienceSnapshots(audienceSnapshots, effectiveActor?.ID ?? null);
    return EvaluateRestrictedRenditionCreationAgainstExistingAudience(
        policyJson,
        effectiveActor,
        provider,
        combinedAudience
    );
}
