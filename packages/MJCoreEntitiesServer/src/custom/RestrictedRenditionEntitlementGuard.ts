import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsValidUUID } from '@memberjunction/global';
import {
    CollectDescendantCollectionArtifactIds,
    LoadArtifactIdsForVersionIds,
    LoadRestrictedRenditionsForArtifactIds,
    LoadRestrictedRenditionsForFileIds,
    MergeAudienceSnapshots,
    ResolveArtifactCurrentAudience,
    ResolveCollectionAncestryAudience
} from './RestrictedRenditionAudienceLoader';
import {
    EvaluateDirectRestrictedRenditionEntitlement,
    EvaluateRestrictedFileIdReuse,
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
    EvaluateRestrictedFileIdReuse,
    EvaluateRestrictedRenditionCreationAgainstExistingAudience,
    EvaluateRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionWideningForAudience,
    IsSharePermissionWidening,
    LoadArtifactIdsForVersionIds,
    LoadRestrictedRenditionsForArtifactIds,
    LoadRestrictedRenditionsForFileIds,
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
 * Options for verifying reuse of a `FileID` that may belong to an existing restricted rendition.
 */
export interface RestrictedFileIdReuseOptions {
    /** Saved rendition ID to exclude from self-collision when updating that same rendition row. */
    ExcludeRenditionID?: string | null;
    /** Extra concrete user UUIDs granted direct access by the record (e.g., `RequestedByUserID`). */
    AdditionalReaderUserIDs?: readonly string[];
    /** Diagnostic context label included in denial reasons. */
    ContextLabel?: string;
}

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

async function resolveCombinedAudienceForArtifacts(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    systemUser: UserInfo,
    excludeActorId: string | null,
    additionalReaderUserIds?: readonly string[]
): Promise<{ Ok: boolean; Audience?: ResolvedAudienceSnapshot; Reason?: string }> {
    const validAdditionalReaders: string[] = [];
    if (Array.isArray(additionalReaderUserIds) && additionalReaderUserIds.length > 0) {
        for (const candidateId of additionalReaderUserIds) {
            if (!candidateId || !IsValidUUID(candidateId)) {
                return {
                    Ok: false,
                    Reason: 'Cannot verify restricted-data entitlement for an invalid requester/reader user ID.'
                };
            }
            validAdditionalReaders.push(candidateId.trim());
        }
    }

    const audienceSnapshots: ResolvedAudienceSnapshot[] = [];
    for (const artifactId of artifactIds) {
        const snap = await ResolveArtifactCurrentAudience(provider, artifactId, systemUser, excludeActorId);
        if (!snap) {
            return {
                Ok: false,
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

    return {
        Ok: true,
        Audience: MergeAudienceSnapshots(audienceSnapshots, excludeActorId)
    };
}

async function loadRestrictedFileMatches(
    provider: IMetadataProvider,
    fileId: string | null | undefined,
    excludeRenditionId?: string | null
): Promise<{ Ok: boolean; Matches: RestrictedRenditionRow[]; Reason?: string }> {
    const trimmedFileId = typeof fileId === 'string' ? fileId.trim() : '';
    if (!trimmedFileId || !IsValidUUID(trimmedFileId)) {
        return { Ok: true, Matches: [] };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Ok: false,
            Matches: [],
            Reason: 'Cannot verify FileID restricted-data governance because the system user is unavailable.'
        };
    }

    const restrictedMatches = await LoadRestrictedRenditionsForFileIds(
        provider,
        [trimmedFileId],
        systemUser,
        excludeRenditionId
    );
    if (restrictedMatches === null) {
        return {
            Ok: false,
            Matches: [],
            Reason: 'Cannot verify FileID restricted-data governance; save refused.'
        };
    }
    return { Ok: true, Matches: restrictedMatches };
}

async function evaluateRestrictedFileMatchesForArtifacts(
    provider: IMetadataProvider,
    restrictedMatches: readonly RestrictedRenditionRow[],
    artifactIds: readonly string[],
    actor: UserInfo | null | undefined,
    options?: RestrictedFileIdReuseOptions
): Promise<RestrictedDataEntitlementResult> {
    if (restrictedMatches.length === 0) {
        return { Allowed: true };
    }
    if (!actor) {
        return {
            Allowed: false,
            Reason: 'Cannot reference a restricted rendition FileID without an authenticated calling user.'
        };
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify FileID restricted-data governance because the system user is unavailable.'
        };
    }
    if (artifactIds.length === 0 || artifactIds.some((id) => !IsValidUUID(id))) {
        return {
            Allowed: false,
            Reason: 'Cannot resolve valid owning artifact(s) when referencing a restricted FileID; save refused.'
        };
    }

    const audienceResult = await resolveCombinedAudienceForArtifacts(
        provider,
        artifactIds,
        systemUser,
        actor.ID,
        options?.AdditionalReaderUserIDs
    );
    if (!audienceResult.Ok || !audienceResult.Audience) {
        return {
            Allowed: false,
            Reason: audienceResult.Reason ?? 'Cannot inspect target artifact audience for restricted FileID reuse.'
        };
    }

    const contextLabel = options?.ContextLabel ?? 'target artifact readers';
    for (const existing of restrictedMatches) {
        const decision = EvaluateRestrictedFileIdReuse(
            existing.DataPolicyJSON,
            actor,
            provider,
            audienceResult.Audience,
            contextLabel
        );
        if (!decision.Allowed) {
            return decision;
        }
    }
    return { Allowed: true };
}

/**
 * Checks whether attaching `fileId` to a record linked to `artifactIds` (such as a File-mode
 * `MJ: Artifact Versions` row) violates the `DataPolicyJSON` of any existing restricted
 * `MJ: Artifact Renditions` row that already references `fileId`.
 *
 * Always evaluates `actor` against every matching restricted rendition policy even when
 * `artifactIds` currently have no other readers.
 */
export async function CheckRestrictedFileIdReuseForArtifacts(
    provider: IMetadataProvider,
    fileId: string | null | undefined,
    artifactIds: readonly string[],
    actor: UserInfo | null | undefined,
    options?: RestrictedFileIdReuseOptions
): Promise<RestrictedDataEntitlementResult> {
    const loaded = await loadRestrictedFileMatches(provider, fileId, options?.ExcludeRenditionID);
    if (!loaded.Ok) {
        return { Allowed: false, Reason: loaded.Reason };
    }
    return evaluateRestrictedFileMatchesForArtifacts(provider, loaded.Matches, artifactIds, actor, options);
}

/**
 * Checks whether saving an `MJ: Artifact Renditions` row referencing `fileId` on
 * `sourceArtifactVersionId` / `outputArtifactVersionId` violates the `DataPolicyJSON` of any
 * existing restricted rendition sharing `fileId`.
 */
export async function CheckRestrictedFileIdReuseForVersions(
    provider: IMetadataProvider,
    fileId: string | null | undefined,
    sourceArtifactVersionId: string,
    outputArtifactVersionId: string | null | undefined,
    actor: UserInfo | null | undefined,
    options?: RestrictedFileIdReuseOptions
): Promise<RestrictedDataEntitlementResult> {
    const loaded = await loadRestrictedFileMatches(provider, fileId, options?.ExcludeRenditionID);
    if (!loaded.Ok) {
        return { Allowed: false, Reason: loaded.Reason };
    }
    if (loaded.Matches.length === 0) {
        return { Allowed: true };
    }

    const versionIds: string[] = [];
    if (sourceArtifactVersionId && IsValidUUID(sourceArtifactVersionId)) {
        versionIds.push(sourceArtifactVersionId.trim());
    } else {
        return {
            Allowed: false,
            Reason: 'SourceArtifactVersionID must be a valid UUID when referencing a restricted FileID.'
        };
    }
    if (outputArtifactVersionId && outputArtifactVersionId.trim().length > 0) {
        if (!IsValidUUID(outputArtifactVersionId)) {
            return {
                Allowed: false,
                Reason: 'OutputArtifactVersionID must be a valid UUID when referencing a restricted FileID.'
            };
        }
        versionIds.push(outputArtifactVersionId.trim());
    }

    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify FileID restricted-data governance because the system user is unavailable.'
        };
    }
    const artifactIds = await LoadArtifactIdsForVersionIds(provider, versionIds, systemUser);
    if (artifactIds === null || artifactIds.length === 0) {
        return {
            Allowed: false,
            Reason: 'Cannot resolve owning artifact(s) when referencing a restricted FileID; save refused.'
        };
    }

    return evaluateRestrictedFileMatchesForArtifacts(provider, loaded.Matches, artifactIds, actor, {
        ...options,
        ContextLabel: options?.ContextLabel ?? 'rendition artifact readers'
    });
}
