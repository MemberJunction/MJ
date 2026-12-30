import {
    CompositeKey,
    EntityInfo,
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    UserInfo
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual
} from '@memberjunction/global';
import type { MJArtifactRenditionEntity, MJPageEntity } from '../generated/entity_subclasses.js';
import { PAGE_EMBED_RECIPE_PREFIX, ParsePageEmbedRecipeKey, type ArtifactEmbedSnapshotEnvelope } from './ArtifactPublicationPolicy.js';
import { ArtifactPermissionEngine } from './ArtifactPermissionDelegate';
import type {
    ResolvedAudienceSnapshot,
    RestrictedRenditionRow
} from './RestrictedRenditionPolicyEvaluator';

function chunkUuidList(values: readonly string[], size: number): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < values.length; i += size) {
        out.push(values.slice(i, i + size));
    }
    return out;
}

const ARTIFACTS_ENTITY_NAME = 'MJ: Artifacts';
const ARTIFACT_VERSIONS_ENTITY_NAME = 'MJ: Artifact Versions';
const ARTIFACT_PERMISSIONS_ENTITY_NAME = 'MJ: Artifact Permissions';
const ARTIFACT_RENDITIONS_ENTITY_NAME = 'MJ: Artifact Renditions';
const ARTIFACT_GUEST_SHARE_LINKS_ENTITY_NAME = 'MJ: Artifact Guest Share Links';
const MAGIC_LINK_INVITES_ENTITY_NAME = 'MJ: Magic Link Invites';
const COLLECTIONS_ENTITY_NAME = 'MJ: Collections';
const COLLECTION_ARTIFACTS_ENTITY_NAME = 'MJ: Collection Artifacts';
const COLLECTION_PERMISSIONS_ENTITY_NAME = 'MJ: Collection Permissions';
const FILE_ENTITY_RECORD_LINKS_ENTITY_NAME = 'MJ: File Entity Record Links';
const RECORD_ACCESS_GRANTS_ENTITY_NAME = 'MJ: Record Access Grants';
const RECORD_HIERARCHY_CLOSURES_ENTITY_NAME = 'MJ: Record Hierarchy Closures';

const IN_CLAUSE_CHUNK = 100; // Batch size for SQL IN(...) clauses to stay safely below SQL Server parameter limits
const MAX_COLLECTION_TRAVERSAL_DEPTH = 16; // Matches ArtifactPermissionEngine ancestry/descendant ceiling (16 hops)

interface ArtifactVersionProjection {
    ID: string;
    ArtifactID?: string | null;
    FileID?: string | null;
}

interface FileLinkProjection {
    FileID?: string | null;
    RecordUUID?: string | null;
    RecordID?: string | null;
}

const PREFIXED_ID_RECORD_KEY_RE =
    /^ID\|([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/i;

/**
 * Extracts a canonical UUID from an `MJ: File Entity Record Links` row's `RecordUUID` / `RecordID`
 * columns (supporting raw UUIDs, `ID|<uuid>` URL segments, and single-column `CompositeKey` segments).
 * Returns `null` when no valid UUID can be derived.
 */
export function ExtractUuidFromFileRecordLinkKey(
    recordUuid: string | null | undefined,
    recordId: string | null | undefined,
    targetEntityInfo?: EntityInfo | null
): string | null {
    if (typeof recordUuid === 'string' && IsValidUUID(recordUuid.trim())) {
        return recordUuid.trim();
    }
    const rawId = typeof recordId === 'string' ? recordId.trim() : '';
    if (!rawId) {
        return null;
    }
    if (IsValidUUID(rawId)) {
        return rawId;
    }
    const prefixedMatch = PREFIXED_ID_RECORD_KEY_RE.exec(rawId);
    if (prefixedMatch && IsValidUUID(prefixedMatch[1])) {
        return prefixedMatch[1];
    }
    if (targetEntityInfo && Array.isArray(targetEntityInfo.PrimaryKeys) && targetEntityInfo.PrimaryKeys.length === 1) {
        const parsed = CompositeKey.FromURLSegment(targetEntityInfo, rawId);
        const firstVal = parsed?.KeyValuePairs?.[0]?.Value;
        if (typeof firstVal === 'string' && IsValidUUID(firstVal.trim())) {
            return firstVal.trim();
        }
    }
    return null;
}

interface LoadedArtifactVersions {
    VersionIDs: string[];
    FileIDs: string[];
}

interface ArtifactRowProjection {
    ID: string;
    UserID?: string | null;
    DelegateEntityID?: string | null;
    DelegateRecordID?: string | null;
}

interface ShareGrantRowProjection {
    UserID?: string | null;
    CanRead?: boolean;
    CanEdit?: boolean;
    CanDelete?: boolean;
    CanShare?: boolean;
}

interface CollectionRowProjection {
    ID: string;
    OwnerID?: string | null;
    ParentID?: string | null;
}

interface CollectionArtifactProjection {
    CollectionID?: string | null;
    ArtifactVersionID?: string | null;
}

interface RecordAccessGrantProjection {
    PrincipalType?: string | null;
    PrincipalID?: string | null;
    CanRead?: boolean;
    ExpiresAt?: Date | string | null;
}

interface RecordHierarchyClosureProjection {
    AncestorUUID?: string | null;
}

interface GuestShareLinkProjection {
    ID?: string | null;
    MagicLinkInviteID?: string | null;
}

interface MagicLinkInviteProjection {
    ID?: string | null;
    Status?: string | null;
    ExpiresAt?: Date | string | null;
}

function isGrantExpired(expiresAt: Date | string | null | undefined): boolean {
    if (expiresAt === null || expiresAt === undefined) {
        return false;
    }
    const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
    return Number.isFinite(ms) && ms <= Date.now();
}

function addReaderUserId(
    target: string[],
    seen: UUIDSet,
    candidateUserId: string | null | undefined,
    excludeUserId?: string | null
): void {
    if (!candidateUserId || !IsValidUUID(candidateUserId)) {
        return;
    }
    if (excludeUserId && IsValidUUID(excludeUserId) && UUIDsEqual(candidateUserId, excludeUserId)) {
        return;
    }
    if (!seen.Has(candidateUserId)) {
        seen.Add(candidateUserId);
        target.push(candidateUserId.trim());
    }
}

/**
 * Merges multiple {@link ResolvedAudienceSnapshot} instances, deduplicating reader UUIDs and
 * broad-audience diagnostic reasons while optionally excluding an actor UUID.
 */
export function MergeAudienceSnapshots(
    snapshots: readonly ResolvedAudienceSnapshot[],
    excludeUserId?: string | null
): ResolvedAudienceSnapshot {
    const readerIds: string[] = [];
    const seen = new UUIDSet();
    let hasBroad = false;
    const reasons: string[] = [];
    const seenReasons = new Set<string>();

    for (const snap of snapshots) {
        for (const uid of snap.ReaderUserIDs) {
            addReaderUserId(readerIds, seen, uid, excludeUserId);
        }
        if (snap.HasBroadOrDynamicAudience) {
            hasBroad = true;
            for (const r of snap.BroadAudienceReasons) {
                if (!seenReasons.has(r)) {
                    seenReasons.add(r);
                    reasons.push(r);
                }
            }
        }
    }

    return {
        ReaderUserIDs: readerIds,
        HasBroadOrDynamicAudience: hasBroad,
        HasLivePageEmbed: snapshots.some(snapshot => snapshot.HasLivePageEmbed),
        BroadAudienceReasons: reasons
    };
}

/**
 * Resolves the owning `ArtifactID`s for a list of `MJ: Artifact Versions` UUIDs.
 * Returns `null` on query failure or when any requested version ID cannot be resolved.
 */
export async function LoadArtifactIdsForVersionIds(
    provider: IMetadataProvider,
    versionIds: readonly string[],
    systemUser: UserInfo
): Promise<string[] | null> {
    const uniqueVersionIds: string[] = [];
    const seenVersions = new UUIDSet();
    for (const vid of versionIds) {
        if (!IsValidUUID(vid)) {
            return null;
        }
        if (!seenVersions.Has(vid)) {
            seenVersions.Add(vid);
            uniqueVersionIds.push(vid.trim());
        }
    }
    if (uniqueVersionIds.length === 0) {
        return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const resolvedByVersion = new UUIDSet();
    const artifactIds: string[] = [];
    const seenArtifacts = new UUIDSet();

    for (const chunk of chunkUuidList(uniqueVersionIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const params: RunViewParams = {
            EntityName: ARTIFACT_VERSIONS_ENTITY_NAME,
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID', 'ArtifactID'],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<ArtifactVersionProjection>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed resolving ArtifactIDs for versions: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results ?? []) {
            if (row.ID && IsValidUUID(row.ID) && row.ArtifactID && IsValidUUID(row.ArtifactID)) {
                resolvedByVersion.Add(row.ID);
                if (!seenArtifacts.Has(row.ArtifactID)) {
                    seenArtifacts.Add(row.ArtifactID);
                    artifactIds.push(row.ArtifactID.trim());
                }
            }
        }
    }

    if (resolvedByVersion.Size < uniqueVersionIds.length) {
        return null;
    }

    return artifactIds;
}

function addUniqueUuid(
    target: string[],
    seen: UUIDSet,
    candidate: string | null | undefined
): void {
    if (!candidate || !IsValidUUID(candidate)) {
        return;
    }
    if (!seen.Has(candidate)) {
        seen.Add(candidate);
        target.push(candidate.trim());
    }
}

async function loadVersionsForArtifactIds(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    systemUser: UserInfo
): Promise<LoadedArtifactVersions | null> {
    const validArtifactIds: string[] = [];
    const seen = new UUIDSet();
    for (const id of artifactIds) {
        addUniqueUuid(validArtifactIds, seen, id);
    }
    if (validArtifactIds.length === 0) {
        return { VersionIDs: [], FileIDs: [] };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const versionIds: string[] = [];
    const seenVersions = new UUIDSet();
    const fileIds: string[] = [];
    const seenFiles = new UUIDSet();

    for (const chunk of chunkUuidList(validArtifactIds, IN_CLAUSE_CHUNK)) {
        const filter =
            chunk.length === 1
                ? `ArtifactID = '${EscapeSQLString(chunk[0])}'`
                : `ArtifactID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
        const params: RunViewParams = {
            EntityName: ARTIFACT_VERSIONS_ENTITY_NAME,
            ExtraFilter: filter,
            Fields: ['ID', 'FileID'],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<ArtifactVersionProjection>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading versions for restricted-data guard: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results) {
            if (!IsValidUUID(row.ID)) return null;
            addUniqueUuid(versionIds, seenVersions, row.ID);
            addUniqueUuid(fileIds, seenFiles, row.FileID);
        }
    }

    return { VersionIDs: versionIds, FileIDs: fileIds };
}

async function loadVersionIdsForArtifactIds(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    systemUser: UserInfo
): Promise<string[] | null> {
    const loaded = await loadVersionsForArtifactIds(provider, artifactIds, systemUser);
    return loaded ? loaded.VersionIDs : null;
}

async function collectLinkedFileIdsForRecords(
    provider: IMetadataProvider,
    targetEntityName: string,
    recordUuids: readonly string[],
    systemUser: UserInfo,
    targetFileIds: string[],
    seenFileIds: UUIDSet
): Promise<boolean> {
    if (recordUuids.length === 0) {
        return true;
    }
    const linksEntity = provider.EntityByName(FILE_ENTITY_RECORD_LINKS_ENTITY_NAME);
    const targetEntity = provider.EntityByName(targetEntityName);
    if (!linksEntity || !targetEntity) {
        return true;
    }

    const rv = RunView.FromMetadataProvider(provider);
    for (const chunk of chunkUuidList(recordUuids, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const params: RunViewParams = {
            EntityName: FILE_ENTITY_RECORD_LINKS_ENTITY_NAME,
            ExtraFilter: `EntityID = '${EscapeSQLString(targetEntity.ID)}' AND RecordUUID IN (${inList}) AND FileID IS NOT NULL`,
            Fields: ['FileID'],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<FileLinkProjection>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading FileEntityRecordLinks for ${targetEntityName}: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return false;
        }
        for (const row of res.Results ?? []) {
            addUniqueUuid(targetFileIds, seenFileIds, row.FileID);
        }
    }
    return true;
}

async function loadLinkedRenditionIdsForFileIds(
    provider: IMetadataProvider,
    uniqueFileIds: readonly string[],
    systemUser: UserInfo,
    excludeRenditionId?: string | null
): Promise<string[] | null> {
    const linksEntity = provider.EntityByName(FILE_ENTITY_RECORD_LINKS_ENTITY_NAME);
    const renditionsEntity = provider.EntityByName(ARTIFACT_RENDITIONS_ENTITY_NAME);
    if (!linksEntity || !renditionsEntity) {
        return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const renditionIds: string[] = [];
    const seenIds = new UUIDSet();
    const hasExclude = Boolean(excludeRenditionId && IsValidUUID(excludeRenditionId));

    for (const chunk of chunkUuidList(uniqueFileIds, IN_CLAUSE_CHUNK)) {
        const fileFilter =
            chunk.length === 1
                ? `FileID = '${EscapeSQLString(chunk[0])}'`
                : `FileID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
        const params: RunViewParams = {
            EntityName: FILE_ENTITY_RECORD_LINKS_ENTITY_NAME,
            ExtraFilter: `EntityID = '${EscapeSQLString(renditionsEntity.ID)}' AND ${fileFilter}`,
            Fields: ['FileID', 'RecordUUID', 'RecordID'],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<FileLinkProjection>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed querying FileEntityRecordLinks for rendition sidecar files: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results ?? []) {
            const renditionId = ExtractUuidFromFileRecordLinkKey(row.RecordUUID, row.RecordID, renditionsEntity);
            if (!renditionId) {
                LogError(
                    `RestrictedRenditionAudienceLoader: unable to parse rendition UUID from FileEntityRecordLink (RecordID='${
                        row.RecordID ?? ''
                    }'); failing closed.`
                );
                return null;
            }
            if (hasExclude && excludeRenditionId && UUIDsEqual(renditionId, excludeRenditionId)) {
                continue;
            }
            addUniqueUuid(renditionIds, seenIds, renditionId);
        }
    }

    return renditionIds;
}

async function appendRestrictedRenditionsByIds(
    provider: IMetadataProvider,
    renditionIds: readonly string[],
    systemUser: UserInfo,
    excludeClause: string,
    seenRenditions: UUIDSet,
    out: RestrictedRenditionRow[]
): Promise<boolean> {
    if (renditionIds.length === 0) {
        return true;
    }

    const rv = RunView.FromMetadataProvider(provider);
    for (const chunk of chunkUuidList(renditionIds, IN_CLAUSE_CHUNK)) {
        const idFilter =
            chunk.length === 1
                ? `ID = '${EscapeSQLString(chunk[0])}'`
                : `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
        const params: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter: `ContainsRestrictedData = 1 AND ${idFilter}${excludeClause}`,
            Fields: [
                'ID',
                'SourceArtifactVersionID',
                'OutputArtifactVersionID',
                'FileID',
                'ContainsRestrictedData',
                'DataPolicyJSON'
            ],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<RestrictedRenditionRow>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed querying restricted renditions by linked IDs: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return false;
        }
        for (const row of res.Results) {
            if (!IsValidUUID(row.ID) || row.ContainsRestrictedData !== true) return false;
            if (row.ContainsRestrictedData && row.ID && !seenRenditions.Has(row.ID)) {
                seenRenditions.Add(row.ID);
                out.push(row);
            }
        }
    }
    return true;
}

/**
 * Loads all `MJ: Artifact Renditions` rows with `ContainsRestrictedData = 1` that reference any
 * `FileID` in `fileIds` — either directly via `ArtifactRendition.FileID` OR as an attached
 * sidecar file (captions, posters, waveform peaks, masks) via `MJ: File Entity Record Links`
 * targeting `MJ: Artifact Renditions` — optionally excluding `excludeRenditionId`.
 * Returns `null` on query error (callers must fail closed).
 */
export async function LoadRestrictedRenditionsForFileIds(
    provider: IMetadataProvider,
    fileIds: readonly string[],
    systemUser: UserInfo,
    excludeRenditionId?: string | null
): Promise<RestrictedRenditionRow[] | null> {
    const uniqueFileIds: string[] = [];
    const seenFiles = new UUIDSet();
    for (const fid of fileIds) {
        addUniqueUuid(uniqueFileIds, seenFiles, fid);
    }
    if (uniqueFileIds.length === 0) {
        return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const out: RestrictedRenditionRow[] = [];
    const seenRenditions = new UUIDSet();
    const excludeClause =
        excludeRenditionId && IsValidUUID(excludeRenditionId)
            ? ` AND ID <> '${EscapeSQLString(excludeRenditionId.trim())}'`
            : '';

    for (const chunk of chunkUuidList(uniqueFileIds, IN_CLAUSE_CHUNK)) {
        const fileFilter =
            chunk.length === 1
                ? `FileID = '${EscapeSQLString(chunk[0])}'`
                : `FileID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
        const params: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter: `ContainsRestrictedData = 1 AND ${fileFilter}${excludeClause}`,
            Fields: [
                'ID',
                'SourceArtifactVersionID',
                'OutputArtifactVersionID',
                'FileID',
                'ContainsRestrictedData',
                'DataPolicyJSON'
            ],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<RestrictedRenditionRow>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed querying restricted renditions by FileID: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results) {
            if (!IsValidUUID(row.ID) || row.ContainsRestrictedData !== true) return null;
            if (row.ContainsRestrictedData && row.ID && !seenRenditions.Has(row.ID)) {
                seenRenditions.Add(row.ID);
                out.push(row);
            }
        }
    }

    const linkedRenditionIds = await loadLinkedRenditionIdsForFileIds(
        provider,
        uniqueFileIds,
        systemUser,
        excludeRenditionId
    );
    if (linkedRenditionIds === null) {
        return null;
    }

    const unresolvedLinkedIds = linkedRenditionIds.filter((id) => !seenRenditions.Has(id));
    if (unresolvedLinkedIds.length > 0) {
        const linkedOk = await appendRestrictedRenditionsByIds(
            provider,
            unresolvedLinkedIds,
            systemUser,
            excludeClause,
            seenRenditions,
            out
        );
        if (!linkedOk) {
            return null;
        }
    }

    return out;
}

/**
 * Loads all `MJ: Artifact Renditions` rows with `ContainsRestrictedData = 1` governing
 * `artifactIds` — both directly attached via `SourceArtifactVersionID` / `OutputArtifactVersionID`
 * AND indirectly implicated through any `FileID` referenced by the artifacts' versions, renditions
 * (including unflagged renditions), or `MJ: File Entity Record Links`.
 * Returns `null` on query error (callers must fail closed).
 */
export async function LoadRestrictedRenditionsForArtifactIds(
    provider: IMetadataProvider,
    artifactIds: readonly string[],
    systemUser: UserInfo
): Promise<RestrictedRenditionRow[] | null> {
    const validArtifactIds: string[] = [];
    const seenArtifacts = new UUIDSet();
    for (const id of artifactIds) {
        addUniqueUuid(validArtifactIds, seenArtifacts, id);
    }
    if (validArtifactIds.length === 0) {
        return [];
    }

    const loadedVersions = await loadVersionsForArtifactIds(provider, validArtifactIds, systemUser);
    if (loadedVersions === null) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const out: RestrictedRenditionRow[] = [];
    const seenRenditions = new UUIDSet();
    const linkedRenditionIds: string[] = [];
    const seenLinkedRenditions = new UUIDSet();
    const referencedFileIds: string[] = [];
    const seenFileIds = new UUIDSet();

    for (const fid of loadedVersions.FileIDs) {
        addUniqueUuid(referencedFileIds, seenFileIds, fid);
    }

    for (const chunk of chunkUuidList(loadedVersions.VersionIDs, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const params: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter: `SourceArtifactVersionID IN (${inList}) OR OutputArtifactVersionID IN (${inList})`,
            Fields: [
                'ID',
                'SourceArtifactVersionID',
                'OutputArtifactVersionID',
                'FileID',
                'ContainsRestrictedData',
                'DataPolicyJSON'
            ],
            ResultType: 'simple',
            BypassCache: true,
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<RestrictedRenditionRow>(params, systemUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed querying renditions for restricted-data guard: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results) {
            if (!IsValidUUID(row.ID) || typeof row.ContainsRestrictedData !== 'boolean') return null;
            addUniqueUuid(linkedRenditionIds, seenLinkedRenditions, row.ID);
            addUniqueUuid(referencedFileIds, seenFileIds, row.FileID);
            if (row.ContainsRestrictedData && row.ID && !seenRenditions.Has(row.ID)) {
                seenRenditions.Add(row.ID);
                out.push(row);
            }
        }
    }

    const artifactLinksOk = await collectLinkedFileIdsForRecords(
        provider,
        ARTIFACTS_ENTITY_NAME,
        validArtifactIds,
        systemUser,
        referencedFileIds,
        seenFileIds
    );
    const versionLinksOk =
        artifactLinksOk &&
        (await collectLinkedFileIdsForRecords(
            provider,
            ARTIFACT_VERSIONS_ENTITY_NAME,
            loadedVersions.VersionIDs,
            systemUser,
            referencedFileIds,
            seenFileIds
        ));
    const renditionLinksOk =
        versionLinksOk &&
        (await collectLinkedFileIdsForRecords(
            provider,
            ARTIFACT_RENDITIONS_ENTITY_NAME,
            linkedRenditionIds,
            systemUser,
            referencedFileIds,
            seenFileIds
        ));
    if (!renditionLinksOk) {
        return null;
    }

    if (referencedFileIds.length > 0) {
        const byFile = await LoadRestrictedRenditionsForFileIds(provider, referencedFileIds, systemUser);
        if (byFile === null) {
            return null;
        }
        for (const row of byFile) {
            if (row.ContainsRestrictedData && row.ID && !seenRenditions.Has(row.ID)) {
                seenRenditions.Add(row.ID);
                out.push(row);
            }
        }
    }

    return out;
}

/**
 * Collects all distinct `ArtifactID`s linked directly to `rootCollectionId` or any descendant
 * sub-collection (cycle-guarded up to {@link MAX_COLLECTION_TRAVERSAL_DEPTH} hops).
 * Returns `null` on query error (callers must fail closed).
 */
export async function CollectDescendantCollectionArtifactIds(
    provider: IMetadataProvider,
    rootCollectionId: string,
    systemUser: UserInfo
): Promise<string[] | null> {
    if (!IsValidUUID(rootCollectionId)) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const collectionIds: string[] = [rootCollectionId.trim()];
    const seenCollections = new UUIDSet([rootCollectionId]);
    let frontier: string[] = [rootCollectionId.trim()];

    for (let depth = 0; depth < MAX_COLLECTION_TRAVERSAL_DEPTH && frontier.length > 0; depth++) {
        const nextFrontier: string[] = [];
        for (const chunk of chunkUuidList(frontier, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const childParams: RunViewParams = {
                EntityName: COLLECTIONS_ENTITY_NAME,
                ExtraFilter: `ParentID IN (${inList})`,
                Fields: ['ID'],
                ResultType: 'simple',
                SkipTotalRowCount: true,
                IgnoreMaxRows: true
            };
            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(childParams);
            const res = await rv.RunView<CollectionRowProjection>(childParams, systemUser);
            if (!res.Success) {
                LogError(
                    `RestrictedRenditionAudienceLoader: failed loading descendant collections for '${rootCollectionId}': ${
                        res.ErrorMessage ?? 'unknown error'
                    }`
                );
                return null;
            }
            for (const row of res.Results ?? []) {
                if (row.ID && IsValidUUID(row.ID) && !seenCollections.Has(row.ID)) {
                    seenCollections.Add(row.ID);
                    collectionIds.push(row.ID.trim());
                    nextFrontier.push(row.ID.trim());
                }
            }
        }
        frontier = nextFrontier;
    }

    const versionIds: string[] = [];
    const seenVersions = new UUIDSet();
    for (const chunk of chunkUuidList(collectionIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const linkParams: RunViewParams = {
            EntityName: COLLECTION_ARTIFACTS_ENTITY_NAME,
            ExtraFilter: `CollectionID IN (${inList})`,
            Fields: ['ArtifactVersionID'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(linkParams);
        const res = await rv.RunView<CollectionArtifactProjection>(linkParams, systemUser);
        if (!res.Success) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading collection artifacts for '${rootCollectionId}': ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of res.Results ?? []) {
            if (row.ArtifactVersionID && IsValidUUID(row.ArtifactVersionID) && !seenVersions.Has(row.ArtifactVersionID)) {
                seenVersions.Add(row.ArtifactVersionID);
                versionIds.push(row.ArtifactVersionID.trim());
            }
        }
    }

    if (versionIds.length === 0) {
        return [];
    }

    return LoadArtifactIdsForVersionIds(provider, versionIds, systemUser);
}

async function queryRecordAccessGrantsAudience(
    provider: IMetadataProvider,
    targetEntityName: string,
    recordUuids: readonly string[],
    systemUser: UserInfo,
    excludeUserId: string | null | undefined,
    readerIds: string[],
    seenReaders: UUIDSet,
    broadReasons: string[]
): Promise<boolean> {
    if (recordUuids.length === 0) {
        return true;
    }
    const grantsEntity = provider.EntityByName(RECORD_ACCESS_GRANTS_ENTITY_NAME);
    const targetEntity = provider.EntityByName(targetEntityName);
    if (!grantsEntity || !targetEntity) {
        return true;
    }

    const rv = RunView.FromMetadataProvider(provider);
    for (const chunk of chunkUuidList(recordUuids, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const params: RunViewParams = {
            EntityName: RECORD_ACCESS_GRANTS_ENTITY_NAME,
            ExtraFilter: `EntityID = '${EscapeSQLString(targetEntity.ID)}' AND RecordUUID IN (${inList}) AND CanRead = 1`,
            Fields: ['PrincipalType', 'PrincipalID', 'CanRead', 'ExpiresAt'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<RecordAccessGrantProjection>(params, systemUser);
        if (!res.Success) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed querying RecordAccessGrants for ${targetEntityName}: ${
                    res.ErrorMessage ?? 'unknown error'
                }`
            );
            return false;
        }
        for (const grant of res.Results ?? []) {
            if (!grant.CanRead || isGrantExpired(grant.ExpiresAt)) {
                continue;
            }
            const principalType = typeof grant.PrincipalType === 'string' ? grant.PrincipalType.trim() : '';
            if (principalType === 'User' && grant.PrincipalID && IsValidUUID(grant.PrincipalID)) {
                addReaderUserId(readerIds, seenReaders, grant.PrincipalID, excludeUserId);
            } else if (principalType) {
                broadReasons.push(`${targetEntityName} has an active '${principalType}' RecordAccessGrant`);
            }
        }
    }
    return true;
}

/**
 * Resolves all principals currently holding read access to `collectionId` (including owners,
 * `MJ: Collection Permissions`, and active `MJ: Record Access Grants` along its ancestor chain).
 * Returns `null` on query failure (fail closed).
 */
export async function ResolveCollectionAncestryAudience(
    provider: IMetadataProvider,
    collectionId: string,
    systemUser: UserInfo,
    excludeUserId?: string | null
): Promise<ResolvedAudienceSnapshot | null> {
    if (!IsValidUUID(collectionId)) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const readerIds: string[] = [];
    const seenReaders = new UUIDSet();
    const broadReasons: string[] = [];

    const chainIds: string[] = [];
    const visited = new Set<string>();
    let currentId: string | null = collectionId.trim();

    for (let depth = 0; depth < MAX_COLLECTION_TRAVERSAL_DEPTH && currentId; depth++) {
        if (!IsValidUUID(currentId)) {
            return null;
        }
        const norm = NormalizeUUID(currentId);
        if (visited.has(norm)) {
            break;
        }
        visited.add(norm);
        chainIds.push(currentId);

        const colParams: RunViewParams = {
            EntityName: COLLECTIONS_ENTITY_NAME,
            ExtraFilter: `ID = '${EscapeSQLString(currentId)}'`,
            Fields: ['ID', 'OwnerID', 'ParentID'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(colParams);
        const colRes = await rv.RunView<CollectionRowProjection>(colParams, systemUser);
        if (!colRes.Success || !colRes.Results || colRes.Results.length === 0) {
            if (depth === 0) {
                return null;
            }
            break;
        }
        const colRow = colRes.Results[0];
        addReaderUserId(readerIds, seenReaders, colRow.OwnerID, excludeUserId);
        currentId = colRow.ParentID && colRow.ParentID.trim().length > 0 ? colRow.ParentID.trim() : null;
    }

    for (const chunk of chunkUuidList(chainIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const permParams: RunViewParams = {
            EntityName: COLLECTION_PERMISSIONS_ENTITY_NAME,
            ExtraFilter: `CollectionID IN (${inList})`,
            Fields: ['UserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(permParams);
        const permRes = await rv.RunView<ShareGrantRowProjection>(permParams, systemUser);
        if (!permRes.Success) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading collection permissions for '${collectionId}': ${
                    permRes.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of permRes.Results ?? []) {
            if (row.CanRead || row.CanEdit || row.CanDelete || row.CanShare) {
                addReaderUserId(readerIds, seenReaders, row.UserID, excludeUserId);
            }
        }
    }

    const grantsOk = await queryRecordAccessGrantsAudience(
        provider,
        COLLECTIONS_ENTITY_NAME,
        chainIds,
        systemUser,
        excludeUserId,
        readerIds,
        seenReaders,
        broadReasons
    );
    if (!grantsOk) {
        return null;
    }

    return {
        ReaderUserIDs: readerIds,
        HasBroadOrDynamicAudience: broadReasons.length > 0,
        BroadAudienceReasons: broadReasons
    };
}

async function resolveActiveGuestShareLinksForArtifact(
    provider: IMetadataProvider,
    artifactId: string,
    systemUser: UserInfo
): Promise<{ Ok: boolean; HasActiveGuestLink: boolean }> {
    if (!provider.EntityByName(ARTIFACT_GUEST_SHARE_LINKS_ENTITY_NAME)) {
        return { Ok: true, HasActiveGuestLink: false };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const linkParams: RunViewParams = {
        EntityName: ARTIFACT_GUEST_SHARE_LINKS_ENTITY_NAME,
        ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['ID', 'MagicLinkInviteID'],
        ResultType: 'simple',
        SkipTotalRowCount: true,
        IgnoreMaxRows: true
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(linkParams);
    const linkRes = await rv.RunView<GuestShareLinkProjection>(linkParams, systemUser);
    if (!linkRes.Success) {
        LogError(
            `RestrictedRenditionAudienceLoader: failed checking guest share links for artifact '${artifactId}': ${
                linkRes.ErrorMessage ?? 'unknown error'
            }`
        );
        return { Ok: false, HasActiveGuestLink: false };
    }
    const links = linkRes.Results ?? [];
    if (links.length === 0) {
        return { Ok: true, HasActiveGuestLink: false };
    }
    if (!provider.EntityByName(MAGIC_LINK_INVITES_ENTITY_NAME)) {
        return { Ok: true, HasActiveGuestLink: true };
    }
    const inviteIds = links
        .map((l) => l.MagicLinkInviteID)
        .filter((id): id is string => typeof id === 'string' && IsValidUUID(id));
    if (inviteIds.length === 0) {
        return { Ok: true, HasActiveGuestLink: true };
    }

    for (const chunk of chunkUuidList(inviteIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const inviteParams: RunViewParams = {
            EntityName: MAGIC_LINK_INVITES_ENTITY_NAME,
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID', 'Status', 'ExpiresAt'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(inviteParams);
        const inviteRes = await rv.RunView<MagicLinkInviteProjection>(inviteParams, systemUser);
        if (!inviteRes.Success) {
            return { Ok: false, HasActiveGuestLink: false };
        }
        for (const invite of inviteRes.Results ?? []) {
            const status = typeof invite.Status === 'string' ? invite.Status.trim() : '';
            if (status !== 'Revoked' && status !== 'Expired' && !isGrantExpired(invite.ExpiresAt)) {
                return { Ok: true, HasActiveGuestLink: true };
            }
        }
    }
    return { Ok: true, HasActiveGuestLink: false };
}

/**
 * Resolves all principals currently holding read access to `artifactId` across:
 * 1. Direct owner (`Artifact.UserID`) and polymorphic delegation (`DelegateEntityID`/`DelegateRecordID`),
 * 2. Direct `MJ: Artifact Permissions` rows,
 * 3. `MJ: Collection Artifacts` memberships (including collection ancestry owners, permissions, and grants),
 * 4. `MJ: Record Access Grants` (including containment ancestors via `MJ: Record Hierarchy Closures`), and
 * 5. Active `MJ: Artifact Guest Share Links`.
 *
 * Returns `null` on query failure (fail closed).
 */
export async function ResolveArtifactCurrentAudience(
    provider: IMetadataProvider,
    artifactId: string,
    systemUser: UserInfo,
    excludeUserId?: string | null
): Promise<ResolvedAudienceSnapshot | null> {
    if (!IsValidUUID(artifactId)) {
        return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const readerIds: string[] = [];
    const seenReaders = new UUIDSet();
    const broadReasons: string[] = [];

    const artParams: RunViewParams = {
        EntityName: ARTIFACTS_ENTITY_NAME,
        ExtraFilter: `ID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['ID', 'UserID', 'DelegateEntityID', 'DelegateRecordID'],
        ResultType: 'simple',
        SkipTotalRowCount: true,
        IgnoreMaxRows: true
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(artParams);
    const artRes = await rv.RunView<ArtifactRowProjection>(artParams, systemUser);
    if (!artRes.Success || !artRes.Results || artRes.Results.length === 0) {
        LogError(
            `RestrictedRenditionAudienceLoader: failed loading artifact '${artifactId}' for audience inspection: ${
                artRes.ErrorMessage ?? 'not found'
            }`
        );
        return null;
    }
    const artifact = artRes.Results[0];
    addReaderUserId(readerIds, seenReaders, artifact.UserID, excludeUserId);
    if (artifact.DelegateEntityID && artifact.DelegateRecordID) {
        broadReasons.push(
            `artifact '${artifactId}' delegates access via (${artifact.DelegateEntityID}, ${artifact.DelegateRecordID})`
        );
    }

    const permParams: RunViewParams = {
        EntityName: ARTIFACT_PERMISSIONS_ENTITY_NAME,
        ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['UserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
        ResultType: 'simple',
        SkipTotalRowCount: true,
        IgnoreMaxRows: true
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(permParams);
    const permRes = await rv.RunView<ShareGrantRowProjection>(permParams, systemUser);
    if (!permRes.Success) {
        LogError(
            `RestrictedRenditionAudienceLoader: failed loading ArtifactPermissions for '${artifactId}': ${
                permRes.ErrorMessage ?? 'unknown error'
            }`
        );
        return null;
    }
    for (const row of permRes.Results ?? []) {
        if (row.CanRead || row.CanEdit || row.CanDelete || row.CanShare) {
            addReaderUserId(readerIds, seenReaders, row.UserID, excludeUserId);
        }
    }

    const versionIds = await loadVersionIdsForArtifactIds(provider, [artifactId], systemUser);
    if (versionIds === null) {
        return null;
    }
    const collectionIds: string[] = [];
    const seenCollections = new UUIDSet();
    for (const chunk of chunkUuidList(versionIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const colArtParams: RunViewParams = {
            EntityName: COLLECTION_ARTIFACTS_ENTITY_NAME,
            ExtraFilter: `ArtifactVersionID IN (${inList})`,
            Fields: ['CollectionID'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(colArtParams);
        const colArtRes = await rv.RunView<CollectionArtifactProjection>(colArtParams, systemUser);
        if (!colArtRes.Success) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading CollectionArtifacts for '${artifactId}': ${
                    colArtRes.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of colArtRes.Results ?? []) {
            if (row.CollectionID && IsValidUUID(row.CollectionID) && !seenCollections.Has(row.CollectionID)) {
                seenCollections.Add(row.CollectionID);
                collectionIds.push(row.CollectionID.trim());
            }
        }
    }

    const snapshots: ResolvedAudienceSnapshot[] = [
        {
            ReaderUserIDs: readerIds,
            HasBroadOrDynamicAudience: broadReasons.length > 0,
            BroadAudienceReasons: broadReasons
        }
    ];
    for (const colId of collectionIds) {
        const colAudience = await ResolveCollectionAncestryAudience(provider, colId, systemUser, excludeUserId);
        if (!colAudience) {
            return null;
        }
        snapshots.push(colAudience);
    }

    const grantTargetIds: string[] = [artifactId];
    const seenTargets = new UUIDSet([artifactId]);
    const artifactsEntity = provider.EntityByName(ARTIFACTS_ENTITY_NAME);
    if (artifactsEntity && provider.EntityByName(RECORD_HIERARCHY_CLOSURES_ENTITY_NAME)) {
        const closureParams: RunViewParams = {
            EntityName: RECORD_HIERARCHY_CLOSURES_ENTITY_NAME,
            ExtraFilter:
                `EntityID = '${EscapeSQLString(artifactsEntity.ID)}' AND ` +
                `InheritanceScope = 'Containment' AND DescendantUUID = '${EscapeSQLString(artifactId)}' AND Depth > 0`,
            Fields: ['AncestorUUID'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(closureParams);
        const closureRes = await rv.RunView<RecordHierarchyClosureProjection>(closureParams, systemUser);
        if (!closureRes.Success) {
            LogError(
                `RestrictedRenditionAudienceLoader: failed loading RecordHierarchyClosure for artifact '${artifactId}': ${
                    closureRes.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const row of closureRes.Results ?? []) {
            if (row.AncestorUUID && IsValidUUID(row.AncestorUUID) && !seenTargets.Has(row.AncestorUUID)) {
                seenTargets.Add(row.AncestorUUID);
                grantTargetIds.push(row.AncestorUUID.trim());
            }
        }
    }

    const grantReaderIds: string[] = [];
    const seenGrantReaders = new UUIDSet();
    const grantBroadReasons: string[] = [];
    const grantsOk = await queryRecordAccessGrantsAudience(
        provider,
        ARTIFACTS_ENTITY_NAME,
        grantTargetIds,
        systemUser,
        excludeUserId,
        grantReaderIds,
        seenGrantReaders,
        grantBroadReasons
    );
    if (!grantsOk) {
        return null;
    }
    snapshots.push({
        ReaderUserIDs: grantReaderIds,
        HasBroadOrDynamicAudience: grantBroadReasons.length > 0,
        BroadAudienceReasons: grantBroadReasons
    });

    const guestCheck = await resolveActiveGuestShareLinksForArtifact(provider, artifactId, systemUser);
    if (!guestCheck.Ok) {
        return null;
    }
    if (guestCheck.HasActiveGuestLink) {
        snapshots.push({
            ReaderUserIDs: [],
            HasBroadOrDynamicAudience: true,
            BroadAudienceReasons: [`artifact '${artifactId}' has an active guest share link`]
        });
    }

    const hasPage = await hasLivePageEmbed(provider, artifactId, versionIds, systemUser);
    if (hasPage === null) return null;
    if (hasPage) {
        snapshots.push({
            ReaderUserIDs: [], HasBroadOrDynamicAudience: true, HasLivePageEmbed: true,
            BroadAudienceReasons: ['published MJ Page embed']
        });
    }
    return MergeAudienceSnapshots(snapshots, excludeUserId);
}

type PagePointer = Pick<MJPageEntity, 'ID' | 'CurrentPublishedVersionID'>;
type PageBinding = Pick<MJArtifactRenditionEntity, 'RecipeKey' | 'SourceArtifactVersionID' | 'Status' | 'EvidenceJSON'>;
type PageVerifier = (binding: PageBinding) => ArtifactEmbedSnapshotEnvelope | null;
const pageVerifiers = new WeakMap<IMetadataProvider, PageVerifier>();

/** Register the server's signature and binding verifier on the owning provider. */
export function RegisterPageEmbedEvidenceVerifier(provider: IMetadataProvider, verify: PageVerifier): void {
    pageVerifiers.set(provider, verify);
}

/** No unsigned JSON may exclude a potential public reader. A verification failure refuses the write. */
function matchesPageBinding(row: PageBinding, current: UUIDMap<string>, versions: UUIDSet, artifactId: string, verify?: PageVerifier): boolean | null {
    if (row.Status !== 'Published' && row.Status !== 'Ready') return false;
    const key = ParsePageEmbedRecipeKey(row.RecipeKey);
    if (!key) return null;
    if (!current.Has(key.PageVersionID)) return false;
    if (!verify) return versions.Has(row.SourceArtifactVersionID) || !!row.EvidenceJSON;
    const verified = verify(row);
    if (!verified) return null;
    const { Approval: approval, State: state, Media: media } = verified.Payload;
    if (!UUIDsEqual(approval.PageID, current.Get(key.PageVersionID)) ||
        !UUIDsEqual(approval.PageVersionID, key.PageVersionID) || approval.BlockID.toLowerCase() !== key.BlockID.toLowerCase() ||
        !UUIDsEqual(approval.Artifact.ArtifactVersionID, row.SourceArtifactVersionID)) return null;
    if (approval.Audience === 'Authenticated' || state === 'ReapprovalRequired') return false;
    if (state !== 'Approved' || (approval.Audience !== 'Public' && approval.Audience !== 'Both')) return null;
    return UUIDsEqual(approval.Artifact.ArtifactID, artifactId) ||
        approval.NestedArtifacts.some(item => UUIDsEqual(item.ArtifactID, artifactId)) ||
        media.some(item => UUIDsEqual(item.ArtifactID, artifactId));
}

/** Narrow, uncached reads. A direct reference is indexed by source version. Composite bindings
 * also contain the canonical nested artifact UUID in their signed EvidenceJSON. */
function pageAudienceQueries(artifactId: string, versionIds: string[]): RunViewParams[] {
    const filters = chunkUuidList(versionIds, IN_CLAUSE_CHUNK).map(chunk =>
        'SourceArtifactVersionID IN (' + chunk.map(id => "'" + EscapeSQLString(id) + "'").join(', ') + ')');
    filters.push("LOWER(EvidenceJSON) LIKE '%" + EscapeSQLString(NormalizeUUID(artifactId)) + "%'");
    const params: RunViewParams[] = [
        { EntityName: 'MJ: Pages', ExtraFilter: "Status = 'Published' AND CurrentPublishedVersionID IS NOT NULL",
            Fields: ['ID', 'CurrentPublishedVersionID'] },
        { EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME, Fields: ['RecipeKey', 'SourceArtifactVersionID', 'Status', 'EvidenceJSON'],
            ExtraFilter: "RecipeKey LIKE '" + PAGE_EMBED_RECIPE_PREFIX + "%' AND Status IN ('Published', 'Ready') AND (" + filters.join(' OR ') + ')' }
    ];
    for (const query of params) {
        query.BypassCache = true;
        query.ResultType = 'simple';
        query.IgnoreMaxRows = true;
        query.SkipTotalRowCount = true;
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(query);
    }
    return params;
}

async function hasLivePageEmbed(provider: IMetadataProvider, artifactId: string, versionIds: string[], user: UserInfo): Promise<boolean | null> {
    const versions = new UUIDSet(versionIds);
    const params = pageAudienceQueries(artifactId, versionIds);
    try {
        const [pages, bindings] = await RunView.FromMetadataProvider(provider).RunViews<PagePointer | PageBinding>(params, user);
        if (!pages.Success || !bindings.Success || !pages.Results || !bindings.Results) return null;
        const current = new UUIDMap<string>();
        for (const page of pages.Results) {
            if (!('CurrentPublishedVersionID' in page) || !page.CurrentPublishedVersionID ||
                !IsValidUUID(page.CurrentPublishedVersionID) || !IsValidUUID(page.ID)) return null;
            current.Set(page.CurrentPublishedVersionID, page.ID);
        }
        for (const row of bindings.Results) {
            if (!('RecipeKey' in row)) return null;
            const result = matchesPageBinding(row, current, versions, artifactId, pageVerifiers.get(provider));
            if (result !== false) return result;
        }
        return false;
    } catch {
        return null;
    }
}
