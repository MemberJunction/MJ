import {
    EntityInfo,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ArtifactPermissionEngine } from './ArtifactPermissionDelegate';
import {
    ExtractUuidFromFileRecordLinkKey,
    LoadArtifactIdsForVersionIds,
    LoadRestrictedRenditionsForArtifactIds,
    LoadRestrictedRenditionsForFileIds,
    MergeAudienceSnapshots,
    ResolveArtifactCurrentAudience,
    ResolveCollectionAncestryAudience
} from './RestrictedRenditionAudienceLoader';
import {
    EvaluateRestrictedFileIdReuse,
    EvaluateRestrictedRenditionForAnonymousRelease,
    EvaluateRestrictedRenditionCreationAgainstExistingAudience,
    EvaluateRestrictedRenditionEntitlement,
    EvaluateRestrictedRenditionWideningForAudience,
    ResolveRestrictedRenditionCachedSystemUser,
    ResolveRestrictedRenditionUserByID,
    type ResolvedAudienceSnapshot,
    type RestrictedDataEntitlementResult,
    type RestrictedRenditionRow
} from './RestrictedRenditionPolicyEvaluator';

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
    const systemUser = await resolveSystemUser(provider);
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
        granteeUserId && IsValidUUID(granteeUserId) ? ResolveRestrictedRenditionUserByID(granteeUserId) : null;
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
    const systemUser = await resolveSystemUser(provider);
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
    const systemUser = await resolveSystemUser(provider);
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
    const systemUser = await resolveSystemUser(provider);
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

/**
 * Input parameters for checking whether creating or updating an `MJ: File Entity Record Links`
 * row referencing a `FileID` violates any governing restricted rendition `DataPolicyJSON`.
 */
export interface RestrictedFileEntityRecordLinkCheckInput {
    /** The `MJ: Files` UUID being linked. */
    FileID: string | null | undefined;
    /** Target `MJ: Entities.ID` UUID (`FileEntityRecordLink.EntityID`). */
    TargetEntityID?: string | null;
    /** Optional canonical target entity name (used when `TargetEntityID` is omitted or as fallback). */
    TargetEntityName?: string | null;
    /** Target record key (`FileEntityRecordLink.RecordID`, raw UUID or `ID|<uuid>`). */
    TargetRecordID: string | null | undefined;
    /** Optional persisted `RecordUUID` from `FileEntityRecordLink.RecordUUID`. */
    TargetRecordUUID?: string | null;
    /** Authenticated calling user on whose behalf the link is being saved. */
    Actor: UserInfo | null | undefined;
    /** Optional diagnostic context label included in denial reasons. */
    ContextLabel?: string;
}

interface TargetRenditionLinkRow {
    ID?: string | null;
    SourceArtifactVersionID?: string | null;
    OutputArtifactVersionID?: string | null;
    RequestedByUserID?: string | null;
}

const ARTIFACT_RENDITIONS_ENTITY_NAME = 'MJ: Artifact Renditions';
const GLOBAL_KEY_ACTING_USER_BY_LINK = '__MJ_FILE_ENTITY_RECORD_LINK_ACTING_USER__';

function getFileLinkActingUserWeakMap(): WeakMap<object, UserInfo> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_ACTING_USER_BY_LINK];
        if (existing instanceof WeakMap) {
            return existing as WeakMap<object, UserInfo>;
        }
        const created = new WeakMap<object, UserInfo>();
        store[GLOBAL_KEY_ACTING_USER_BY_LINK] = created;
        return created;
    }
    return new WeakMap<object, UserInfo>();
}

/**
 * Associates the original authenticated calling user with an `MJ: File Entity Record Links`
 * entity instance that trusted server code is about to save under the MJ system user.
 * `MJFileEntityRecordLinkEntityServer.Save` consumes this association via
 * {@link ConsumeFileEntityRecordLinkActingUser} so restricted-data file reuse checks evaluate
 * the original caller even when `ContextCurrentUser` is System.
 */
export function SetFileEntityRecordLinkActingUser(entity: object, actingUser: UserInfo): void {
    if (entity && typeof entity === 'object' && actingUser) {
        getFileLinkActingUserWeakMap().set(entity, actingUser);
    }
}

/**
 * Returns and removes any delegated calling user previously attached to `entity` via
 * {@link SetFileEntityRecordLinkActingUser}.
 */
export function ConsumeFileEntityRecordLinkActingUser(entity: object): UserInfo | null {
    if (!entity || typeof entity !== 'object') {
        return null;
    }
    const map = getFileLinkActingUserWeakMap();
    const user = map.get(entity) ?? null;
    map.delete(entity);
    return user;
}

/** Inspect every source, output and linked-file restriction using internal discovery and the actual publisher. */
export async function CheckRestrictedRenditionsForAnonymousRelease(
    provider: IMetadataProvider, artifactIds: readonly string[], actor: UserInfo | null, audienceReason: string
): Promise<RestrictedDataEntitlementResult> {
    if (actor?.IsActive !== true || !artifactIds.length || artifactIds.some(id => typeof id !== 'string' || !IsValidUUID(id))) {
        return { Allowed: false, Reason: 'Anonymous release requires an active publisher and valid artifact IDs.' };
    }
    try {
        const systemUser = await resolveSystemUser(provider);
        if (!systemUser?.IsActive) return { Allowed: false, Indeterminate: true, Reason: 'The system user is unavailable for policy discovery.' };
        const rows = await LoadRestrictedRenditionsForArtifactIds(provider, artifactIds, systemUser);
        if (rows === null) return { Allowed: false, Indeterminate: true, Reason: 'Cannot inspect restricted renditions for anonymous release.' };
        for (const row of rows) {
            const decision = EvaluateRestrictedRenditionForAnonymousRelease(row.DataPolicyJSON, actor, provider, audienceReason);
            if (!decision.Allowed) return decision;
        }
        return { Allowed: true };
    } catch {
        return { Allowed: false, Indeterminate: true, Reason: 'Unable to verify restricted rendition policies for anonymous release.' };
    }
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    const cached = ResolveRestrictedRenditionCachedSystemUser();
    if (cached) {
        return cached;
    }
    return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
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
    const systemUser = await resolveSystemUser(provider);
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
    const systemUser = await resolveSystemUser(provider);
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

    const systemUser = await resolveSystemUser(provider);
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

function resolveTargetEntityInfoForLink(
    provider: IMetadataProvider,
    targetEntityId?: string | null,
    targetEntityName?: string | null
): EntityInfo | null {
    if (targetEntityId && IsValidUUID(targetEntityId)) {
        const byId =
            typeof provider.EntityByID === 'function'
                ? provider.EntityByID(targetEntityId)
                : provider.Entities?.find((e) => UUIDsEqual(e.ID, targetEntityId));
        if (byId) {
            return byId;
        }
    }
    if (typeof targetEntityName === 'string' && targetEntityName.trim().length > 0) {
        return provider.EntityByName(targetEntityName.trim()) ?? null;
    }
    return null;
}

async function resolveTargetRenditionLinkAudienceContext(
    provider: IMetadataProvider,
    renditionId: string,
    actor: UserInfo,
    systemUser: UserInfo
): Promise<{ Ok: boolean; ArtifactIDs?: string[]; AdditionalReaderUserIDs?: string[]; Reason?: string }> {
    const rv = RunView.FromMetadataProvider(provider);
    const params: RunViewParams = {
        EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
        ExtraFilter: `ID = '${EscapeSQLString(renditionId)}'`,
        Fields: ['ID', 'SourceArtifactVersionID', 'OutputArtifactVersionID', 'RequestedByUserID'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple'
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
    const res = await rv.RunView<TargetRenditionLinkRow>(params, systemUser);
    if (!res.Success || !res.Results?.[0]) {
        return {
            Ok: false,
            Reason: `Cannot resolve target MJ: Artifact Renditions record '${renditionId}' when linking a restricted FileID; save refused.`
        };
    }

    const targetRow = res.Results[0];
    const versionIds: string[] = [];
    if (targetRow.SourceArtifactVersionID && IsValidUUID(targetRow.SourceArtifactVersionID)) {
        versionIds.push(targetRow.SourceArtifactVersionID.trim());
    } else {
        return {
            Ok: false,
            Reason: `Target rendition '${renditionId}' has an invalid SourceArtifactVersionID; linking restricted FileID refused.`
        };
    }
    if (targetRow.OutputArtifactVersionID && targetRow.OutputArtifactVersionID.trim().length > 0) {
        if (!IsValidUUID(targetRow.OutputArtifactVersionID)) {
            return {
                Ok: false,
                Reason: `Target rendition '${renditionId}' has an invalid OutputArtifactVersionID; linking restricted FileID refused.`
            };
        }
        versionIds.push(targetRow.OutputArtifactVersionID.trim());
    }

    const artifactIds = await LoadArtifactIdsForVersionIds(provider, versionIds, systemUser);
    if (artifactIds === null || artifactIds.length === 0) {
        return {
            Ok: false,
            Reason: `Cannot resolve owning artifact(s) for target rendition '${renditionId}' when linking a restricted FileID; save refused.`
        };
    }

    const additionalReaders: string[] = [];
    const requestedBy = typeof targetRow.RequestedByUserID === 'string' ? targetRow.RequestedByUserID.trim() : '';
    if (!requestedBy || !IsValidUUID(requestedBy)) {
        return {
            Ok: false,
            Reason: `Target rendition '${renditionId}' has an invalid RequestedByUserID; linking restricted FileID refused.`
        };
    }
    if (!UUIDsEqual(requestedBy, actor.ID)) {
        additionalReaders.push(requestedBy);
    }

    return {
        Ok: true,
        ArtifactIDs: artifactIds,
        AdditionalReaderUserIDs: additionalReaders
    };
}

/**
 * Filters restricted rendition matches down to those whose owning source artifact differs from
 * the single target artifact being linked (failing closed on empty/unknown targets or any
 * mismatch so cross-artifact reuse and widened outputs remain guarded).
 */
async function filterCrossArtifactFileMatches(
    provider: IMetadataProvider,
    matches: readonly RestrictedRenditionRow[],
    allowedArtifactIds: readonly string[],
    systemUser: UserInfo,
    rawFileId: string,
): Promise<{ Ok: boolean; Matches?: RestrictedRenditionRow[]; Reason?: string }> {
    const versionIdsToCheck = Array.from(
        new Set(
            matches
                .map((m) => (typeof m.SourceArtifactVersionID === 'string' ? m.SourceArtifactVersionID.trim() : ''))
                .filter((id) => IsValidUUID(id)),
        ),
    );
    const ownerArtifactByVersionId = new Map<string, string>();
    if (versionIdsToCheck.length > 0) {
        const rvOwn = RunView.FromMetadataProvider(provider);
        const inList = versionIdsToCheck.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const ownParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID', 'ArtifactID'],
            SkipTotalRowCount: true,
            ResultType: 'simple',
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(ownParams);
        const ownRes = await rvOwn.RunView<{ ID: string; ArtifactID: string }>(ownParams, systemUser);
        if (!ownRes.Success) {
            return {
                Ok: false,
                Reason: `Cannot verify owning artifact for restricted FileID '${rawFileId}' link; save refused.`,
            };
        }
        for (const row of ownRes.Results ?? []) {
            if (row?.ID && row?.ArtifactID) {
                ownerArtifactByVersionId.set(row.ID.trim().toLowerCase(), row.ArtifactID.trim());
            }
        }
    }

    const allowedSet = new UUIDSet(allowedArtifactIds);
    const crossArtifactMatches = matches.filter((m) => {
        const srcVerId =
            typeof m.SourceArtifactVersionID === 'string' ? m.SourceArtifactVersionID.trim().toLowerCase() : '';
        const ownerArtifactId = srcVerId ? ownerArtifactByVersionId.get(srcVerId) : undefined;
        if (!ownerArtifactId) {
            return true; // Fail closed when owning artifact cannot be verified
        }
        // Only exempt when EVERY target artifact equals this match's own source artifact
        // (so linking to a rendition that also targets a DIFFERENT published output artifact stays guarded!).
        return !(allowedSet.Size === 1 && allowedSet.Has(ownerArtifactId));
    });

    return { Ok: true, Matches: crossArtifactMatches };
}

/**
 * Checks whether creating or updating an `MJ: File Entity Record Links` row referencing `FileID`
 * violates the `DataPolicyJSON` of any restricted `MJ: Artifact Renditions` row that owns or
 * attaches `FileID` (directly via `ArtifactRendition.FileID` or as a linked sidecar file).
 *
 * Resolves the target artifact(s) for `MJ: Artifacts`, `MJ: Artifact Versions`, and
 * `MJ: Artifact Renditions` targets and evaluates {@link EvaluateRestrictedFileIdReuse} against
 * both `Actor` and every existing reader of the target artifact(s) (plus `RequestedByUserID` for
 * rendition targets). Fails closed when a restricted file is linked to any other entity type
 * whose reader audience cannot be resolved against `DataPolicyJSON`.
 */
export async function CheckRestrictedFileIdReuseForEntityRecordLink(
    provider: IMetadataProvider,
    input: RestrictedFileEntityRecordLinkCheckInput
): Promise<RestrictedDataEntitlementResult> {
    const rawFileId = typeof input.FileID === 'string' ? input.FileID.trim() : '';
    if (!rawFileId || !IsValidUUID(rawFileId)) {
        return { Allowed: true };
    }

    const targetEntityInfo = resolveTargetEntityInfoForLink(
        provider,
        input.TargetEntityID,
        input.TargetEntityName
    );
    const normalizedEntityName = (
        targetEntityInfo?.Name ??
        (typeof input.TargetEntityName === 'string' ? input.TargetEntityName : '')
    )
        .trim()
        .toLowerCase();
    const targetUuid = ExtractUuidFromFileRecordLinkKey(
        input.TargetRecordUUID,
        input.TargetRecordID,
        targetEntityInfo
    );
    const excludeRenditionId =
        normalizedEntityName === 'mj: artifact renditions' && targetUuid ? targetUuid : null;

    const loaded = await loadRestrictedFileMatches(provider, rawFileId, excludeRenditionId);
    if (!loaded.Ok) {
        return { Allowed: false, Reason: loaded.Reason };
    }
    if (loaded.Matches.length === 0) {
        return { Allowed: true };
    }

    if (!input.Actor) {
        return {
            Allowed: false,
            Reason: 'Authenticated user context is required when linking a restricted rendition FileID.'
        };
    }

    const systemUser = await resolveSystemUser(provider);
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted FileID record link because the system user is unavailable.'
        };
    }

    if (!targetUuid) {
        return {
            Allowed: false,
            Reason: `Cannot resolve target record UUID for restricted FileID '${rawFileId}' link; save refused.`
        };
    }

    if (normalizedEntityName === 'mj: artifacts') {
        const filtered = await filterCrossArtifactFileMatches(
            provider,
            loaded.Matches,
            [targetUuid],
            systemUser,
            rawFileId,
        );
        if (!filtered.Ok) {
            return { Allowed: false, Reason: filtered.Reason };
        }
        if (!filtered.Matches || filtered.Matches.length === 0) {
            return { Allowed: true };
        }
        return evaluateRestrictedFileMatchesForArtifacts(provider, filtered.Matches, [targetUuid], input.Actor, {
            ContextLabel: input.ContextLabel ?? `artifact '${targetUuid}' file link`
        });
    }

    if (normalizedEntityName === 'mj: artifact versions') {
        const artifactIds = await LoadArtifactIdsForVersionIds(provider, [targetUuid], systemUser);
        if (artifactIds === null || artifactIds.length === 0) {
            return {
                Allowed: false,
                Reason: `Cannot resolve owning artifact for target version '${targetUuid}' when linking restricted FileID '${rawFileId}'; save refused.`
            };
        }
        return evaluateRestrictedFileMatchesForArtifacts(provider, loaded.Matches, artifactIds, input.Actor, {
            ContextLabel: input.ContextLabel ?? `artifact version '${targetUuid}' file link`
        });
    }

    if (normalizedEntityName === 'mj: artifact renditions') {
        const renditionTarget = await resolveTargetRenditionLinkAudienceContext(
            provider,
            targetUuid,
            input.Actor,
            systemUser
        );
        if (!renditionTarget.Ok || !renditionTarget.ArtifactIDs) {
            return {
                Allowed: false,
                Reason:
                    renditionTarget.Reason ??
                    `Cannot resolve target rendition '${targetUuid}' when linking restricted FileID '${rawFileId}'.`
            };
        }
        // Pass3-H2 + Pass4-M1: Exempt sibling renditions belonging strictly to the SAME owning source
        // artifact ONLY when AdditionalReaderUserIDs is empty (if the target rendition has a different
        // RequestedByUserID, keep all matches so that requester is evaluated against DataPolicyJSON).
        let matchesToEvaluate = loaded.Matches;
        if (renditionTarget.AdditionalReaderUserIDs.length === 0) {
            const filtered = await filterCrossArtifactFileMatches(
                provider,
                loaded.Matches,
                renditionTarget.ArtifactIDs,
                systemUser,
                rawFileId,
            );
            if (!filtered.Ok) {
                return { Allowed: false, Reason: filtered.Reason };
            }
            if (!filtered.Matches || filtered.Matches.length === 0) {
                return { Allowed: true };
            }
            matchesToEvaluate = filtered.Matches;
        }
        return evaluateRestrictedFileMatchesForArtifacts(
            provider,
            matchesToEvaluate,
            renditionTarget.ArtifactIDs,
            input.Actor,
            {
                AdditionalReaderUserIDs: renditionTarget.AdditionalReaderUserIDs,
                ContextLabel: input.ContextLabel ?? `artifact rendition '${targetUuid}' file link`
            }
        );
    }

    const displayTarget =
        targetEntityInfo?.Name ??
        (typeof input.TargetEntityName === 'string' && input.TargetEntityName.trim().length > 0
            ? input.TargetEntityName.trim()
            : input.TargetEntityID ?? 'unknown');
    return {
        Allowed: false,
        Reason: `Cannot link restricted rendition FileID '${rawFileId}' to entity '${displayTarget}' because its reader audience cannot be verified against DataPolicyJSON.`
    };
}
