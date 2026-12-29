/**
 * @fileoverview Derives `MJ: Artifact Renditions` restricted-data governance (`ContainsRestrictedData`
 * and `DataPolicyJSON`) from a `MediaProjectSpec`'s data bindings, source artifacts, referenced files,
 * and snapshots across Image, Audio, and Video productions.
 *
 * Fail-closed invariant:
 * - Never asserts `ContainsRestrictedData = false` when a source artifact, entity, query, or file
 *   cannot be verified against metadata or `MJ: Artifact Renditions`.
 * - When restriction state is indeterminate, sets `ContainsRestrictedData = true` with
 *   `Status = 'indeterminate'` and omits `DataPolicyJSON` (`null`) so downstream widening checks in
 *   `RestrictedRenditionEntitlementGuard` fail closed while `EvidenceJSON` records why.
 *
 * @module @memberjunction/video-studio
 */

import {
    GetIndexRestrictedFieldNames,
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type QueryInfo,
    type UserInfo,
} from '@memberjunction/core';
import {
    ParseRenditionDataPolicy,
    type RenditionDataPolicy,
    type RenditionPublisherPolicy,
    type RestrictedFieldRequirement,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MediaDataBindingRef,
    MediaProjectSpec,
    MediaSourceRef,
} from '@memberjunction/artifacts-core';

/** Classification of a Media rendition's restricted-data provenance. */
export type MediaDataRestrictionStatus = 'unrestricted' | 'restricted' | 'indeterminate';

/** Derived restricted-data governance metadata persisted on `MJ: Artifact Renditions` and `EvidenceJSON`. */
export interface MediaDataRestrictionAssessment {
    Status: MediaDataRestrictionStatus;
    /** `true` whenever restricted data is detected OR restriction status cannot be determined (fail closed). */
    ContainsRestrictedData: boolean;
    /** Valid `RenditionDataPolicy` JSON string when concrete entitlement rules were derived. */
    DataPolicyJSON?: string;
    /** Human-readable provenance notes recorded in `EvidenceJSON`. */
    Reasons: string[];
}

/** Input parameters for {@link ResolveMediaRenditionDataRestriction}. */
export interface ResolveMediaDataRestrictionParams {
    Spec: MediaProjectSpec;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    SourceVariantID?: string;
    MaskFileID?: string;
    AdditionalFileIDs?: readonly string[];
}

interface ArtifactVersionRestrictionRow {
    ID?: string | null;
    ArtifactID?: string | null;
    FileID?: string | null;
}

interface RestrictedRenditionPolicyRow {
    ID?: string | null;
    ContainsRestrictedData?: boolean;
    DataPolicyJSON?: string | null;
}

interface PolicyAccumulator {
    Restricted: boolean;
    Indeterminate: boolean;
    Reasons: string[];
    RestrictedFieldsByEntity: Map<string, { EntityName: string; WholeEntity: boolean; Fields: Map<string, string> }>;
    EntitledRoleNames: Set<string> | null;
    EntitledRoleIDs: UUIDSet | null;
    EntitledUserIDs: UUIDSet | null;
    ForbidWidening: boolean;
    RequireGranteeEntitlement: boolean;
}

const IN_CLAUSE_CHUNK = 100; // Batch size for SQL IN(...) filters safely under SQL Server parameter limits

function createAccumulator(): PolicyAccumulator {
    return {
        Restricted: false,
        Indeterminate: false,
        Reasons: [],
        RestrictedFieldsByEntity: new Map(),
        EntitledRoleNames: null,
        EntitledRoleIDs: null,
        EntitledUserIDs: null,
        ForbidWidening: false,
        RequireGranteeEntitlement: false,
    };
}

function addReason(acc: PolicyAccumulator, reason: string): void {
    if (!acc.Reasons.includes(reason)) {
        acc.Reasons.push(reason);
    }
}

function markIndeterminate(acc: PolicyAccumulator, reason: string): void {
    acc.Indeterminate = true;
    addReason(acc, reason);
}

function addRestrictedFieldRequirement(acc: PolicyAccumulator, entityName: string, fields?: readonly string[]): void {
    const trimmed = entityName.trim();
    if (!trimmed) {
        markIndeterminate(acc, 'Restricted field requirement had an empty entity name.');
        return;
    }
    const key = trimmed.toLowerCase();
    let entry = acc.RestrictedFieldsByEntity.get(key);
    if (!entry) {
        entry = { EntityName: trimmed, WholeEntity: false, Fields: new Map() };
        acc.RestrictedFieldsByEntity.set(key, entry);
    }
    if (!fields || fields.length === 0) {
        entry.WholeEntity = true;
    } else {
        for (const f of fields) {
            const clean = f.trim();
            if (clean) {
                entry.Fields.set(clean.toLowerCase(), clean);
            }
        }
    }
    acc.Restricted = true;
}

function intersectRoleNames(acc: PolicyAccumulator, names: readonly string[]): void {
    const incoming = new Set(names.map((n) => n.trim()).filter((n) => n.length > 0));
    if (incoming.size === 0) {
        return;
    }
    if (acc.EntitledRoleNames === null) {
        acc.EntitledRoleNames = incoming;
        return;
    }
    const incomingLower = new Set(Array.from(incoming).map((n) => n.toLowerCase()));
    const kept = new Set<string>();
    for (const existing of acc.EntitledRoleNames) {
        if (incomingLower.has(existing.toLowerCase())) {
            kept.add(existing);
        }
    }
    acc.EntitledRoleNames = kept;
    if (kept.size === 0) {
        acc.ForbidWidening = true;
    }
}

function intersectUuidSet(current: UUIDSet | null, incomingIds: readonly string[]): { Next: UUIDSet | null; EmptyIntersection: boolean } {
    const valid = incomingIds.filter((id) => IsValidUUID(id));
    if (valid.length === 0) {
        return { Next: current, EmptyIntersection: false };
    }
    if (current === null) {
        return { Next: new UUIDSet(valid), EmptyIntersection: false };
    }
    const incomingSet = new UUIDSet(valid);
    const kept = new UUIDSet();
    for (const existing of current) {
        if (incomingSet.Has(existing)) {
            kept.Add(existing);
        }
    }
    return { Next: kept, EmptyIntersection: kept.Size === 0 };
}

function mergeParsedPolicy(acc: PolicyAccumulator, policy: RenditionDataPolicy): void {
    const hadPriorRoles =
        (acc.EntitledRoleNames !== null && acc.EntitledRoleNames.size > 0) ||
        (acc.EntitledRoleIDs !== null && acc.EntitledRoleIDs.Size > 0);
    const hadPriorUsers = acc.EntitledUserIDs !== null && acc.EntitledUserIDs.Size > 0;
    const incomingRoles = Boolean(policy.EntitledRoleNames?.length || policy.EntitledRoleIDs?.length);
    const incomingUsers = Boolean(policy.EntitledUserIDs?.length);
    // M1: Combining a user-allowlisted source with a role-allowlisted source must not widen via OR.
    if ((hadPriorUsers && incomingRoles && !incomingUsers) || (hadPriorRoles && incomingUsers && !incomingRoles)) {
        acc.ForbidWidening = true;
    }

    acc.Restricted = true;
    for (const req of policy.RestrictedFields ?? []) {
        addRestrictedFieldRequirement(acc, req.EntityName, req.Fields);
    }
    if (policy.EntitledRoleNames?.length) {
        intersectRoleNames(acc, policy.EntitledRoleNames);
    }
    if (policy.EntitledRoleIDs?.length) {
        const res = intersectUuidSet(acc.EntitledRoleIDs, policy.EntitledRoleIDs);
        acc.EntitledRoleIDs = res.Next;
        if (res.EmptyIntersection) acc.ForbidWidening = true;
    }
    if (policy.EntitledUserIDs?.length) {
        const res = intersectUuidSet(acc.EntitledUserIDs, policy.EntitledUserIDs);
        acc.EntitledUserIDs = res.Next;
        if (res.EmptyIntersection) acc.ForbidWidening = true;
    }
    if (policy.PublisherPolicy?.AllowWidening === false) {
        acc.ForbidWidening = true;
    }
    if (policy.PublisherPolicy?.RequireGranteeEntitlement === true) {
        acc.RequireGranteeEntitlement = true;
    }
}

function resolveEntityFieldName(entityInfo: EntityInfo, fieldName: string): string | null {
    const trimmed = fieldName.trim();
    if (!trimmed) return null;
    if (typeof entityInfo.FieldByName === 'function') {
        const direct = entityInfo.FieldByName(trimmed);
        if (direct?.Name) return direct.Name;
    }
    const lower = trimmed.toLowerCase();
    const matched = (entityInfo.Fields ?? []).find(
        (f) => f.Name?.trim().toLowerCase() === lower || f.CodeName?.trim().toLowerCase() === lower,
    );
    return matched?.Name ?? null;
}

function entityHasRowLevelOrDenyRestrictions(entityInfo: EntityInfo): boolean {
    if (entityInfo.RecordAccessModel && entityInfo.RecordAccessModel !== 'Catalog') {
        return true;
    }
    const perms = Array.isArray(entityInfo.Permissions) ? entityInfo.Permissions : [];
    return perms.some((p) => (p.IsDeny && p.CanRead) || (!p.IsDeny && p.CanRead && Boolean(p.ReadRLSFilterID)));
}

function evaluateEntityRestriction(
    acc: PolicyAccumulator,
    entityName: string,
    requestedFields: readonly string[] | undefined,
    provider: IMetadataProvider,
): void {
    const entityInfo =
        typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName) : undefined;
    if (!entityInfo) {
        markIndeterminate(
            acc,
            `Entity "${entityName}" could not be resolved in metadata to verify FLS/RLS restrictions.`,
        );
        return;
    }

    const indexRestricted = GetIndexRestrictedFieldNames(entityInfo);
    const hasRlsOrDeny = entityHasRowLevelOrDenyRestrictions(entityInfo);
    const matchedFlsFields: string[] = [];

    if (requestedFields && requestedFields.length > 0) {
        for (const rawField of requestedFields) {
            const resolvedName = resolveEntityFieldName(entityInfo, rawField);
            if (!resolvedName) {
                markIndeterminate(
                    acc,
                    `Field "${rawField}" on entity "${entityInfo.Name}" could not be verified against metadata.`,
                );
                continue;
            }
            const fieldObj =
                typeof entityInfo.FieldByName === 'function' ? entityInfo.FieldByName(resolvedName) : undefined;
            const lowerName = resolvedName.trim().toLowerCase();
            const lowerCode = fieldObj?.CodeName?.trim().toLowerCase();
            if (indexRestricted.has(lowerName) || (lowerCode && indexRestricted.has(lowerCode))) {
                matchedFlsFields.push(resolvedName);
            }
        }
    } else if (indexRestricted.size > 0) {
        for (const f of entityInfo.Fields ?? []) {
            const lowerName = f.Name?.trim().toLowerCase();
            const lowerCode = f.CodeName?.trim().toLowerCase();
            if ((lowerName && indexRestricted.has(lowerName)) || (lowerCode && indexRestricted.has(lowerCode))) {
                matchedFlsFields.push(f.Name);
            }
        }
        if (matchedFlsFields.length === 0) {
            addRestrictedFieldRequirement(acc, entityInfo.Name);
            addReason(acc, `Entity "${entityInfo.Name}" has field-level security enabled.`);
        }
    }

    if (matchedFlsFields.length > 0) {
        addRestrictedFieldRequirement(acc, entityInfo.Name, matchedFlsFields);
        addReason(
            acc,
            `Entity "${entityInfo.Name}" exposes FLS-restricted field(s): ${matchedFlsFields.join(', ')}.`,
        );
    }
    if (hasRlsOrDeny) {
        addRestrictedFieldRequirement(acc, entityInfo.Name);
        acc.ForbidWidening = true;
        addReason(acc, `Entity "${entityInfo.Name}" enforces row-level security or read-deny permissions.`);
    }
}

function evaluateQueryRestriction(acc: PolicyAccumulator, queryId: string, provider: IMetadataProvider): void {
    const trimmed = queryId.trim();
    if (!trimmed || !IsValidUUID(trimmed)) {
        markIndeterminate(acc, `Query binding references invalid QueryID "${queryId}".`);
        return;
    }
    const queryInfo: QueryInfo | undefined = Array.isArray(provider.Queries)
        ? provider.Queries.find((q) => q?.ID && UUIDsEqual(q.ID, trimmed))
        : undefined;
    if (!queryInfo) {
        markIndeterminate(acc, `Query "${trimmed}" could not be resolved in metadata to verify data restrictions.`);
        return;
    }

    const perms = Array.isArray(queryInfo.Permissions) ? queryInfo.Permissions : [];
    if (perms.length > 0) {
        const roleNames = perms.map((p) => p.Role).filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
        const roleIds = perms.map((p) => p.RoleID).filter((id): id is string => typeof id === 'string' && IsValidUUID(id));
        if (roleNames.length > 0) intersectRoleNames(acc, roleNames);
        if (roleIds.length > 0) {
            const res = intersectUuidSet(acc.EntitledRoleIDs, roleIds);
            acc.EntitledRoleIDs = res.Next;
            if (res.EmptyIntersection) acc.ForbidWidening = true;
        }
        acc.Restricted = true;
        addReason(acc, `Query "${queryInfo.Name || trimmed}" is restricted by ${perms.length} role permission rule(s).`);
    }

    const entities = Array.isArray(queryInfo.Entities) ? queryInfo.Entities : [];
    if (entities.length === 0) {
        markIndeterminate(
            acc,
            `Query "${queryInfo.Name || trimmed}" has no extracted entity metadata to verify underlying FLS/RLS.`,
        );
        return;
    }

    const entitiesById = Array.isArray(provider.Entities)
        ? IndexByUUID(
              provider.Entities.filter((e): e is EntityInfo => Boolean(e?.ID)),
              (e) => e.ID,
          )
        : null;

    for (const qe of entities) {
        const entityInfo =
            (qe.EntityID && entitiesById ? entitiesById.Get(qe.EntityID) : undefined) ??
            (qe.Entity && typeof provider.EntityByName === 'function' ? provider.EntityByName(qe.Entity) : undefined);
        if (!entityInfo) {
            markIndeterminate(
                acc,
                `Entity "${qe.Entity || qe.EntityID || 'unknown'}" referenced by query "${queryInfo.Name || trimmed}" could not be resolved in metadata.`,
            );
            continue;
        }
        evaluateEntityRestriction(acc, entityInfo.Name, undefined, provider);
    }
}

function chunkList(values: readonly string[], size: number): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < values.length; i += size) {
        out.push(values.slice(i, i + size));
    }
    return out;
}

function collectMediaInputs(params: ResolveMediaDataRestrictionParams): {
    ViewBindings: Array<{ EntityName: string; Fields?: string[] }>;
    QueryIds: string[];
    SourceVersionIds: string[];
    SourceArtifactIds: string[];
    ReferencedFileIds: string[];
    ReferencedRenditionIds: string[];
    IndeterminateInputs: string[];
} {
    const { Spec } = params;
    const viewBindings: Array<{ EntityName: string; Fields?: string[] }> = [];
    const seenViewEntities = new Set<string>();
    const queryIds: string[] = [];
    const seenQueryIds = new UUIDSet();
    const versionIds: string[] = [];
    const seenVersionIds = new UUIDSet();
    const artifactIds: string[] = [];
    const seenArtifactIds = new UUIDSet();
    const fileIds: string[] = [];
    const seenFileIds = new UUIDSet();
    const renditionIds: string[] = [];
    const seenRenditionIds = new UUIDSet();
    const indeterminateInputs: string[] = [];

    const addUniqueUuid = (val: string | undefined | null, list: string[], seen: UUIDSet): boolean => {
        const trimmed = val?.trim();
        if (!trimmed || !IsValidUUID(trimmed)) return false;
        if (!seen.Has(trimmed)) {
            seen.Add(trimmed);
            list.push(trimmed);
        }
        return true;
    };

    const activeBindings: MediaDataBindingRef[] = Object.values(Spec.DataBindingsById ?? {}).filter(
        (b): b is MediaDataBindingRef => Boolean(b && !b.DeletedAt),
    );
    for (const binding of activeBindings) {
        if (binding.SourceKind === 'View') {
            if (!binding.EntityName?.trim()) {
                indeterminateInputs.push(`View data binding "${binding.Key}" is missing EntityName.`);
            } else {
                seenViewEntities.add(binding.EntityName.trim().toLowerCase());
                viewBindings.push({ EntityName: binding.EntityName.trim(), Fields: binding.Fields });
            }
        } else if (binding.SourceKind === 'Query') {
            if (!addUniqueUuid(binding.QueryID, queryIds, seenQueryIds)) {
                indeterminateInputs.push(`Query data binding "${binding.Key}" is missing a valid QueryID.`);
            }
        } else if (binding.SourceKind === 'Artifact') {
            if (!addUniqueUuid(binding.ArtifactVersionID, versionIds, seenVersionIds)) {
                indeterminateInputs.push(`Artifact data binding "${binding.Key}" is missing a valid ArtifactVersionID.`);
            }
        }
        if (binding.SnapshotFileID?.trim()) {
            addUniqueUuid(binding.SnapshotFileID, fileIds, seenFileIds);
        }
    }

    const activeSources: MediaSourceRef[] = Object.values(Spec.SourcesById ?? {}).filter(
        (s): s is MediaSourceRef => Boolean(s && !s.DeletedAt),
    );
    for (const src of activeSources) {
        if (src.ArtifactVersionID?.trim()) {
            if (!addUniqueUuid(src.ArtifactVersionID, versionIds, seenVersionIds)) {
                indeterminateInputs.push(`Source "${src.SourceID}" has invalid ArtifactVersionID "${src.ArtifactVersionID}".`);
            }
        } else if (src.Kind === 'artifact') {
            if (!addUniqueUuid(src.SourceID, artifactIds, seenArtifactIds)) {
                indeterminateInputs.push(`Artifact source "${src.SourceID}" has neither a valid ArtifactVersionID nor ArtifactID.`);
            }
        } else if (src.Kind === 'query') {
            if (!addUniqueUuid(src.SourceID, queryIds, seenQueryIds)) {
                indeterminateInputs.push(`Query source "${src.SourceID}" has no valid QueryID to verify restrictions.`);
            }
        } else if (src.Kind === 'view') {
            const label = src.Label?.trim();
            if (label && !seenViewEntities.has(label.toLowerCase())) {
                viewBindings.push({ EntityName: label });
                seenViewEntities.add(label.toLowerCase());
            } else if (!label) {
                indeterminateInputs.push(`View source "${src.SourceID}" has no entity name to verify restrictions.`);
            }
        }
        if (src.FileID?.trim()) {
            addUniqueUuid(src.FileID, fileIds, seenFileIds);
        }
    }

    if (Spec.MediaKind === 'video') {
        const snap = Spec.Video.DataSnapshot;
        if (snap) {
            if (snap.FileID?.trim()) addUniqueUuid(snap.FileID, fileIds, seenFileIds);
            for (const entry of snap.Sources ?? []) {
                if (entry.startsWith('View:')) {
                    const name = entry.slice('View:'.length).trim();
                    if (name && !seenViewEntities.has(name.toLowerCase())) {
                        viewBindings.push({ EntityName: name });
                        seenViewEntities.add(name.toLowerCase());
                    }
                } else if (entry.startsWith('Query:')) {
                    const qid = entry.slice('Query:'.length).trim();
                    if (!addUniqueUuid(qid, queryIds, seenQueryIds)) {
                        indeterminateInputs.push(`DataSnapshot source "${entry}" has no valid QueryID.`);
                    }
                } else if (entry.startsWith('Artifact:')) {
                    const vid = entry.slice('Artifact:'.length).trim();
                    if (!addUniqueUuid(vid, versionIds, seenVersionIds)) {
                        indeterminateInputs.push(`DataSnapshot source "${entry}" has no valid ArtifactVersionID.`);
                    }
                }
            }
        }
        for (const track of Object.values(Spec.Video.AudioTracksById ?? {})) {
            if (track && !track.DeletedAt && track.FileID?.trim()) {
                addUniqueUuid(track.FileID, fileIds, seenFileIds);
            }
        }
        for (const lineMeta of Object.values(Spec.Video.LineMetaById ?? {})) {
            if (lineMeta && !lineMeta.DeletedAt && lineMeta.AudioFileID?.trim()) {
                addUniqueUuid(lineMeta.AudioFileID, fileIds, seenFileIds);
            }
        }
    } else if (Spec.MediaKind === 'audio') {
        for (const track of Object.values(Spec.Audio.AudioTracksById ?? {})) {
            if (track && !track.DeletedAt && track.FileID?.trim()) {
                addUniqueUuid(track.FileID, fileIds, seenFileIds);
            }
        }
        for (const lineMeta of Object.values(Spec.Audio.LineMetaById ?? {})) {
            if (lineMeta && !lineMeta.DeletedAt && lineMeta.AudioFileID?.trim()) {
                addUniqueUuid(lineMeta.AudioFileID, fileIds, seenFileIds);
            }
        }
    } else if (Spec.MediaKind === 'image') {
        const srcVarId = params.SourceVariantID?.trim();
        if (srcVarId) {
            const variant = Spec.Image.VariantsById[srcVarId];
            if (variant?.FileID?.trim()) addUniqueUuid(variant.FileID, fileIds, seenFileIds);
            if (variant?.RenditionID?.trim()) addUniqueUuid(variant.RenditionID, renditionIds, seenRenditionIds);
        }
        if (params.MaskFileID?.trim()) addUniqueUuid(params.MaskFileID, fileIds, seenFileIds);
    }

    const specArchiveFileId = (Spec as { SourceArchiveFileID?: unknown }).SourceArchiveFileID;
    if (typeof specArchiveFileId === 'string' && specArchiveFileId.trim()) {
        addUniqueUuid(specArchiveFileId, fileIds, seenFileIds);
    }

    for (const extraId of params.AdditionalFileIDs ?? []) {
        addUniqueUuid(extraId, fileIds, seenFileIds);
    }

    return {
        ViewBindings: viewBindings,
        QueryIds: queryIds,
        SourceVersionIds: versionIds,
        SourceArtifactIds: artifactIds,
        ReferencedFileIds: fileIds,
        ReferencedRenditionIds: renditionIds,
        IndeterminateInputs: indeterminateInputs,
    };
}

async function inspectSourceArtifactsAndFiles(
    acc: PolicyAccumulator,
    inputs: ReturnType<typeof collectMediaInputs>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const allVersionIds: string[] = [];
    const seenVersionIds = new UUIDSet();
    const allArtifactIds: string[] = [];
    const seenArtifactIds = new UUIDSet();
    const allFileIds: string[] = [...inputs.ReferencedFileIds];
    const seenFileIds = new UUIDSet(inputs.ReferencedFileIds);

    const addUuid = (val: string | null | undefined, list: string[], seen: UUIDSet): void => {
        const trimmed = val?.trim();
        if (trimmed && IsValidUUID(trimmed) && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            list.push(trimmed);
        }
    };
    for (const id of inputs.SourceArtifactIds) addUuid(id, allArtifactIds, seenArtifactIds);
    for (const id of inputs.SourceVersionIds) addUuid(id, allVersionIds, seenVersionIds);

    const rv = new RunView(provider as unknown as IRunViewProvider);

    if (inputs.SourceVersionIds.length > 0) {
        const foundVersions = new UUIDSet();
        for (const chunk of chunkList(inputs.SourceVersionIds, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            try {
                const res = await rv.RunView<ArtifactVersionRestrictionRow>(
                    {
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ID IN (${inList})`,
                        Fields: ['ID', 'ArtifactID', 'FileID'],
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                    },
                    contextUser,
                );
                if (!res.Success) {
                    markIndeterminate(
                        acc,
                        `Failed reading source MJ: Artifact Versions to verify data restrictions: ${res.ErrorMessage ?? 'unknown error'}`,
                    );
                    return;
                }
                for (const row of res.Results ?? []) {
                    if (row.ID && IsValidUUID(row.ID)) foundVersions.Add(row.ID);
                    addUuid(row.ArtifactID, allArtifactIds, seenArtifactIds);
                    addUuid(row.FileID, allFileIds, seenFileIds);
                }
            } catch (err) {
                markIndeterminate(
                    acc,
                    `Error inspecting source MJ: Artifact Versions: ${err instanceof Error ? err.message : String(err)}`,
                );
                return;
            }
        }
        for (const reqVid of inputs.SourceVersionIds) {
            if (!foundVersions.Has(reqVid)) {
                markIndeterminate(
                    acc,
                    `Source artifact version "${reqVid}" could not be resolved to verify restricted-data status.`,
                );
            }
        }
    }

    if (allArtifactIds.length > 0) {
        const foundArtifacts = new UUIDSet();
        for (const chunk of chunkList(allArtifactIds, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            try {
                const res = await rv.RunView<ArtifactVersionRestrictionRow>(
                    {
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ArtifactID IN (${inList})`,
                        Fields: ['ID', 'ArtifactID', 'FileID'],
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                    },
                    contextUser,
                );
                if (!res.Success) {
                    markIndeterminate(
                        acc,
                        `Failed reading versions for source artifact(s): ${res.ErrorMessage ?? 'unknown error'}`,
                    );
                    return;
                }
                for (const row of res.Results ?? []) {
                    if (row.ArtifactID && IsValidUUID(row.ArtifactID)) foundArtifacts.Add(row.ArtifactID);
                    addUuid(row.ID, allVersionIds, seenVersionIds);
                    addUuid(row.FileID, allFileIds, seenFileIds);
                }
            } catch (err) {
                markIndeterminate(
                    acc,
                    `Error inspecting versions for source artifact(s): ${err instanceof Error ? err.message : String(err)}`,
                );
                return;
            }
        }
        for (const reqArtId of inputs.SourceArtifactIds) {
            if (!foundArtifacts.Has(reqArtId)) {
                markIndeterminate(
                    acc,
                    `Source artifact "${reqArtId}" has no accessible versions to verify restricted-data status.`,
                );
            }
        }
    }

    const predicates: string[] = [];
    if (allVersionIds.length > 0) {
        for (const chunk of chunkList(allVersionIds, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            predicates.push(`SourceArtifactVersionID IN (${inList}) OR OutputArtifactVersionID IN (${inList})`);
        }
    }
    if (allFileIds.length > 0) {
        for (const chunk of chunkList(allFileIds, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            predicates.push(`FileID IN (${inList})`);
        }
    }
    if (inputs.ReferencedRenditionIds.length > 0) {
        for (const chunk of chunkList(inputs.ReferencedRenditionIds, IN_CLAUSE_CHUNK)) {
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            predicates.push(`ID IN (${inList})`);
        }
    }

    for (const clause of predicates) {
        try {
            const res = await rv.RunView<RestrictedRenditionPolicyRow>(
                {
                    EntityName: 'MJ: Artifact Renditions',
                    ExtraFilter: `ContainsRestrictedData = 1 AND (${clause})`,
                    Fields: ['ID', 'ContainsRestrictedData', 'DataPolicyJSON'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!res.Success) {
                markIndeterminate(
                    acc,
                    `Failed checking restricted renditions on source artifact/file references: ${res.ErrorMessage ?? 'unknown error'}`,
                );
                return;
            }
            for (const row of res.Results ?? []) {
                if (!row.ContainsRestrictedData) continue;
                const parsed = ParseRenditionDataPolicy(row.DataPolicyJSON);
                if (!parsed) {
                    markIndeterminate(
                        acc,
                        `Source restricted rendition "${row.ID ?? 'unknown'}" lacks a valid DataPolicyJSON; propagating fail-closed restriction.`,
                    );
                } else {
                    mergeParsedPolicy(acc, parsed);
                    addReason(acc, `Inherited restricted-data policy from source rendition "${row.ID ?? 'unknown'}".`);
                }
            }
        } catch (err) {
            markIndeterminate(
                acc,
                `Error checking restricted renditions on source references: ${err instanceof Error ? err.message : String(err)}`,
            );
            return;
        }
    }
}

function finalizeAssessment(acc: PolicyAccumulator): MediaDataRestrictionAssessment {
    if (acc.Indeterminate) {
        return {
            Status: 'indeterminate',
            ContainsRestrictedData: true,
            Reasons: acc.Reasons,
        };
    }
    if (!acc.Restricted) {
        return {
            Status: 'unrestricted',
            ContainsRestrictedData: false,
            Reasons: [],
        };
    }

    const restrictedFields: RestrictedFieldRequirement[] = [];
    for (const entry of acc.RestrictedFieldsByEntity.values()) {
        if (entry.Fields.size > 0) {
            restrictedFields.push({
                EntityName: entry.EntityName,
                Fields: Array.from(entry.Fields.values()).sort(),
            });
        } else {
            restrictedFields.push({ EntityName: entry.EntityName });
        }
    }

    const policy: RenditionDataPolicy = {};
    if (restrictedFields.length > 0) policy.RestrictedFields = restrictedFields;
    if (acc.EntitledRoleNames && acc.EntitledRoleNames.size > 0) {
        policy.EntitledRoleNames = Array.from(acc.EntitledRoleNames).sort();
    }
    if (acc.EntitledRoleIDs && acc.EntitledRoleIDs.Size > 0) {
        policy.EntitledRoleIDs = Array.from(acc.EntitledRoleIDs).sort();
    }
    if (acc.EntitledUserIDs && acc.EntitledUserIDs.Size > 0) {
        policy.EntitledUserIDs = Array.from(acc.EntitledUserIDs).sort();
    }
    // H6: Every derived restricted policy enforces grantee entitlement on future shares.
    const pub: RenditionPublisherPolicy = {
        RequireGranteeEntitlement: true,
        ...(acc.ForbidWidening ? { AllowWidening: false } : {}),
    };
    policy.PublisherPolicy = pub;

    const serialized = JSON.stringify(policy);
    if (!ParseRenditionDataPolicy(serialized) || Object.keys(policy).length === 0) {
        return {
            Status: 'indeterminate',
            ContainsRestrictedData: true,
            Reasons: [...acc.Reasons, 'Derived restriction policy was empty or invalid; failing closed.'],
        };
    }

    return {
        Status: 'restricted',
        ContainsRestrictedData: true,
        DataPolicyJSON: serialized,
        Reasons: acc.Reasons,
    };
}

/**
 * Derives `ContainsRestrictedData` and `DataPolicyJSON` from a `MediaProjectSpec`'s data bindings,
 * source artifacts, referenced files, and snapshots across Image, Audio, and Video productions.
 * Fails closed (`ContainsRestrictedData = true`, `Status = 'indeterminate'`) whenever any source's
 * restriction state cannot be verified.
 */
export async function ResolveMediaRenditionDataRestriction(
    params: ResolveMediaDataRestrictionParams,
): Promise<MediaDataRestrictionAssessment> {
    const acc = createAccumulator();
    const inputs = collectMediaInputs(params);
    for (const msg of inputs.IndeterminateInputs) {
        markIndeterminate(acc, msg);
    }
    for (const vb of inputs.ViewBindings) {
        evaluateEntityRestriction(acc, vb.EntityName, vb.Fields, params.Provider);
    }
    for (const qid of inputs.QueryIds) {
        evaluateQueryRestriction(acc, qid, params.Provider);
    }
    if (
        inputs.SourceVersionIds.length > 0 ||
        inputs.SourceArtifactIds.length > 0 ||
        inputs.ReferencedFileIds.length > 0 ||
        inputs.ReferencedRenditionIds.length > 0
    ) {
        await inspectSourceArtifactsAndFiles(acc, inputs, params.ContextUser, params.Provider);
    }
    return finalizeAssessment(acc);
}
